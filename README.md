# MiLa

Разговорный агент с живыми портретами: веб-клиент на React, сервер на FastAPI,
память в SQLite. Два персонажа — **Вера** и **Мила** — отличаются и лицом, и
манерой речи; реплика озвучивается, портрет реагирует на фазу разговора
(слушает, думает, говорит).

## Как это устроено

Два независимых контура, общего у них только формат HTTP-контракта:

```
браузер: Web Speech API (STT)  ->  client (React)  ->  POST /api/chat, /api/tts
                                                             |
сервер:  FastAPI (app.py)  ->  webapi.py  ->  LLM (СпрутДок, OpenAI-совместимый)
                                 |  \->  TTS: elevenlabs | yandex | supertonic
                                 \----->  memory.py (SQLite: реплики, факты, компакция)
```

- **STT** — браузерный `SpeechRecognition`; на сервере распознавания нет.
- **LLM** — `SPRUTDOCK_MODEL` через OpenAI-совместимый шлюз (`webapi._llm`).
- **TTS** — три бэкенда на выбор клиента: облачный ElevenLabs, Яндекс SpeechKit,
  Supertonic 3 офлайн.
- **Память** — `server/memory.py`: диалог, вытащенные факты, «обида» на грубость.
  Компакция включается на `COMPACT_AT = 42` реплики, последние
  `KEEP_VERBATIM = 18` хранятся дословно, жёсткий потолок `HARD_MESSAGES_CAP = 400`.
- **Лицо** — `client/src/face/`: WebGL-меж Веры строится из фотографий
  (`tools/build_rig.py`), Мила рисуется фотографическими патчами на 2D-канвасе.
  Поза головы следует за фазой разговора, не за случайным блужданием.

## Запуск

### Сервер

```bash
cd server
cp .env.example .env      # ключи: SPRUTDOCK_API_KEY и, при нужде, YANDEX_API_KEY
uv sync
uv run uvicorn app:app --host 0.0.0.0 --port 7860
```

### Клиент

```bash
cd vera-ada-voice-agent
npm install
npm run dev               # http://localhost:5173, сервер ищется на VITE_API_BASE
```

`VITE_API_BASE` по умолчанию `http://localhost:7860` (`src/settings.ts`).

## Проверки

| Команда | Что покрывает |
|---|---|
| `npm run typecheck` | типы клиента |
| `npm test` | юнит-тесты геометрии поворота головы (`src/face/headTurn.test.ts`) |
| `npm run smoke` | полным контуром: страница, риг Милы, поворот головы по фазе (~35 c) |
| `npm run smoke:switch` | переключение Мила ↔ Вера, WebGL-кадр Веры (~20 c) |
| `npm run build` | продакшн-бандл (single-file) |
| `uv run ruff check .` | стиль сервера |
| `uv run pytest` | контракт `/api/*` и синхронизация памяти (`test_memory_sync.py`) |

Оба смоука умеют идти по уже запущенному dev-серверу:
`SMOKE_URL=http://127.0.0.1:5199 npm run smoke`.

## Структура

```
MiLa/
├── server/                 # Python: FastAPI, память, LLM/TTS
│   ├── app.py              # точка входа (собирает приложение, грузит .env)
│   ├── webapi.py           # /api/chat, /api/tts, /api/memory
│   ├── memory.py           # SQLite: реплики, факты, компакция
│   ├── voice_config.py     # провайдер TTS и объём ответов
│   └── pyproject.toml      # зависимости (uv)
└── vera-ada-voice-agent/   # React-клиент (vite)
    ├── src/face/           # риг Веры (WebGL), риг Милы (2D-патчи), выражения
    ├── src/agent/          # фаза разговора, микрофон, речь, обращение к серверу
    ├── src/assets/         # портреты, rig.json, патчи
    └── tools/              # сборка ригов из фотографий, смоук-тесты
```

## Конфигурация

- `server/.env` — ключи и модель (см. `server/.env.example`).
- `server/voice_config.json` — выбранный в панели голос и объём ответов;
  файл в репозитории, это состояние рантайма.
- Настройки клиента — в `localStorage` (`vera-agent-voice-v1`,
  `vera-agent-character-v1`).

## Известные расхождения

- Клиент выбирает голос значениями `local | yandex | cloud`, сервер ждёт ключи
  бэкенда (`supertonic | yandex | elevenlabs`) — соответствие наводится в
  `webapi.TTS_BACKENDS`, но названия различаются.
- `/api/memory/clear` и CORS `allow_origins=["*"]`: сервер задуман как локальный,
  наружу без аутентификации выставлять нельзя.
