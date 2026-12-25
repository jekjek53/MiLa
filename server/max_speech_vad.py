"""Silero VAD с потолком непрерывной реплики.

Фоновая музыка держит VAD в состоянии SPEAKING: Silero видит речеподобную
акустику, ``stop_secs`` не достигается, ``VADUserStoppedSpeakingFrame`` не
приходит — агрегатор не завершает ход и бот молчит, хотя человек договорил.
Ограничитель ``max_speech_secs`` заставляет VAD замолчать и закрыть ход,
после чего STT успевает распознать сказанное.

Паузы QUIET короче ``quiet_reset_secs`` не сбрасывают таймер: в живой речи
Silero уходит в QUIET на 0.1–0.5 с между словами, и без гистерезиса потолок
никогда не срабатывал бы — ни на музыке, ни на самой речи.
"""

from __future__ import annotations

import time

from loguru import logger
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADState


class CappedSileroVADAnalyzer(SileroVADAnalyzer):
    """Silero, у которого непрерывная «речь» не длится дольше лимита.

    Args:
        max_speech_secs: Максимум непрерывной реплики (с учётом коротких
            пауз). Дальше VAD принудительно молчит, чтобы ход завершился.
        quiet_reset_secs: Сколько секунд подряд надо промолчать, чтобы
            таймер реплики начался заново.
        quiet_hold_secs: Сколько секунд после форсированного конца VAD
            игнорирует речеподобный шум — иначе музыка тут же начала бы
            новый ход и бот отвечал бы на песни без остановки.
    """

    def __init__(
        self,
        *,
        max_speech_secs: float = 6.0,
        quiet_reset_secs: float = 1.0,
        quiet_hold_secs: float = 1.5,
        **kwargs,
    ):
        super().__init__(**kwargs)
        self._max_speech_secs = max_speech_secs
        self._quiet_reset_secs = quiet_reset_secs
        self._quiet_hold_secs = quiet_hold_secs
        self._speech_since: float | None = None
        self._quiet_since: float | None = None
        self._hold_until: float = 0.0

    def voice_confidence(self, buffer: bytes) -> float:
        if time.monotonic() < self._hold_until:
            return 0.0
        return super().voice_confidence(buffer)

    def _run_analyzer(self, buffer: bytes) -> VADState:
        state = super()._run_analyzer(buffer)
        now = time.monotonic()

        if state == VADState.QUIET:
            if self._quiet_since is None:
                self._quiet_since = now
            elif now - self._quiet_since >= self._quiet_reset_secs:
                self._speech_since = None
        else:
            self._quiet_since = None
            if self._speech_since is None:
                self._speech_since = now
            elif now - self._speech_since >= self._max_speech_secs:
                self._speech_since = None
                self._quiet_since = now
                self._hold_until = now + self._quiet_hold_secs
                logger.warning(
                    f"{self}: непрерывная речь дольше {self._max_speech_secs} с "
                    f"(вероятно, фоновая музыка) — форсирую конец хода"
                )

        return state
