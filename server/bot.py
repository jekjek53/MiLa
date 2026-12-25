#
# Copyright (c) 2024–2025, Daily
#
# SPDX-License-Identifier: BSD 2-Clause License
#

"""digital-friend - Pipecat Voice Agent

Голосовой агент «Цифровая подружка»: cascade pipeline STT → LLM → TTS.

- STT: облачный elevenlabs/scribe-v2 через СпрутДок (~2 с, как в PrepSay)
- LLM: СпрутДок (OpenAI-совместимый шлюз, Claude)
- TTS: облачный elevenlabs/eleven-flash-v2.5 через СпрутДок (голос из TTS_VOICE)
- VAD: Silero (встроена в transport)

Run the bot using::

    uv run bot.py
"""

import os

from dotenv import load_dotenv
from loguru import logger
from pipecat.frames.frames import LLMRunFrame
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.runner.types import RunnerArguments
from pipecat.runner.utils import create_transport
from pipecat.services.openai.llm import OpenAILLMService
from pipecat.services.openai.stt import OpenAISTTService
from pipecat.services.openai.tts import VALID_VOICES, OpenAITTSService
from pipecat.transcriptions.language import Language
from pipecat.transports.base_transport import BaseTransport
from pipecat.workers.runner import WorkerRunner

import voice_config
from max_speech_vad import CappedSileroVADAnalyzer

load_dotenv(override=True)

# Pipecat валидирует голос по белому списку OpenAI, но СпрутДок отдаёт голоса
# ElevenLabs (lily, sarah, ...) — расширяем список, иначе TTS падает до запроса.
for _voice in ("lily", "sarah", "alice", "jessica", "bella"):
    VALID_VOICES.setdefault(_voice, _voice)

async def run_bot(transport: BaseTransport, runner_args: RunnerArguments) -> None:
    """Run the voice bot for this session.

    Args:
        transport: The transport for this session, built by ``create_transport``.
        runner_args: Runner session arguments.
    """
    logger.info("Starting bot")

    # Голос и объём ответов выбираются в панели над/под чатом (client_ui) и
    # применяются здесь — при старте сессии, то есть при (пере)подключении.
    config = voice_config.load_config()
    logger.info(
        f"Voice config: tts={config['tts_provider']} verbosity={config['verbosity']}"
    )

    key = os.getenv("SPRUTDOCK_API_KEY")
    base_url = os.getenv("SPRUTDOCK_BASE_URL") or "https://sprutdock.ru/v1"

    # Speech-to-Text: облачный scribe-v2 через СпрутДок (~2 с на фразу, как в PrepSay)
    stt = OpenAISTTService(
        api_key=key,
        base_url=base_url,
        model=os.getenv("STT_MODEL") or "elevenlabs/scribe-v2",
        language=Language.RU,
    )

    # Text-to-Speech — выбор провайдера из voice_config:
    #   yandex — Яндекс SpeechKit (алена/оксана, платно по символам)
    #   cloud  — ElevenLabs через СпрутДок (голос из TTS_VOICE)
    #   local  — Supertonic 3, бесплатно и офлайн
    provider = config["tts_provider"]
    if provider == "local":
        from supertonic_tts import SupertonicTTSService

        tts = SupertonicTTSService(voice=os.getenv("SUPERTONIC_VOICE") or "F2")
    elif provider == "yandex":
        from yandex_tts import YandexTTSService

        tts = YandexTTSService(
            api_key=os.getenv("YANDEX_API_KEY") or "",
            voice=os.getenv("YANDEX_VOICE") or "alena",
        )
    else:
        tts = OpenAITTSService(
            api_key=key,
            base_url=base_url,
            model=os.getenv("TTS_MODEL") or "elevenlabs/eleven-flash-v2.5",
            voice=os.getenv("TTS_VOICE") or "lily",
        )

    # LLM: СпрутДок (OpenAI-совместимый шлюз)
    llm = OpenAILLMService(
        api_key=key,
        base_url=base_url,
        settings=OpenAILLMService.Settings(
            model=os.getenv("SPRUTDOCK_MODEL") or "deepseek/deepseek-v4-flash",
            system_instruction=voice_config.system_prompt(config["verbosity"]),
            # deepseek-v4-flash — reasoning-модель; без этого флага думает
            # перед первым токеном (+~1 с TTFT)
            extra={"extra_body": {"enable_thinking": False}},
        ),
    )

    context = LLMContext()
    # VAD с потолком непрерывной реплики: без него фоновая музыка держит
    # Silero в состоянии SPEAKING, ход не закрывается и бот не отвечает.
    user_params = LLMUserAggregatorParams(
        vad_analyzer=CappedSileroVADAnalyzer(
            max_speech_secs=float(os.getenv("MAX_SPEECH_SECS") or 6.0),
            quiet_reset_secs=float(os.getenv("QUIET_RESET_SECS") or 1.0),
            quiet_hold_secs=float(os.getenv("QUIET_HOLD_SECS") or 1.5),
        )
    )
    user_aggregator, assistant_aggregator = LLMContextAggregatorPair(
        context, user_params=user_params
    )

    # Pipeline - assembled from reusable components
    pipeline = Pipeline(
        [
            transport.input(),
            stt,
            user_aggregator,
            llm,
            tts,
            transport.output(),
            assistant_aggregator,
        ]
    )

    worker = PipelineWorker(
        pipeline,
        observers=[],
    )

    runner = WorkerRunner(handle_sigint=runner_args.handle_sigint)

    await runner.add_workers(worker)

    @worker.rtvi.event_handler("on_client_ready")
    async def on_client_ready(rtvi):
        # Kick off the conversation
        context.add_message(
            {
                "role": "developer",
                "content": "Поздоровайся первым — одно короткое предложение в характере Ани.",
            }
        )
        await worker.queue_frames([LLMRunFrame()])

    @transport.event_handler("on_client_connected")
    async def on_client_connected(transport, client):
        logger.info("Client connected")

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(transport, client):
        logger.info("Client disconnected")
        await runner.cancel()

    await runner.run()


async def bot(runner_args: RunnerArguments):
    """Main bot entry point."""

    transport = await create_transport(runner_args)

    await run_bot(transport, runner_args)


if __name__ == "__main__":
    from pipecat.runner.run import app, main

    import client_ui
    import webapi

    # Панель голоса над/под чатом + портрет Ани: маршруты и вставка в HTML
    # клиента должны быть зарегистрированы до старта сервера.
    client_ui.install(app)
    # HTTP-API для веб-фронта (vera-ada-voice-agent): /api/chat и /api/tts
    webapi.install(app)

    main()
