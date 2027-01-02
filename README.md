# MiLa

![ci](https://github.com/jekjek53/MiLa/actions/workflows/ci.yml/badge.svg)
![face smoke](https://github.com/jekjek53/MiLa/actions/workflows/face.yml/badge.svg)

Разговорный агент с живым портретом: веб-клиент на React, сервер на FastAPI,
память в SQLite. Персонаж один — **Мила**. Реплика озвучивается, портрет
реагирует на фазу разговора (слушает, думает, говорит).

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
  Supertonic 3 офлайн. Если клиент выбрал `browser`, озвучивает сам
  `speechSynthesis`, сервер не вызывается.
- **Память** — `server/memory.py`: диалог, вытащенные факты, «обида» на грубость.
  Компакция включается на `COMPACT_AT = 42` реплики, последние
  `KEEP_VERBATIM = 18` хранятся дословно, жёсткий потолок `HARD_MESSAGES_CAP = 2000`.
- **Лицо** — `client/src/face/`: `AgentFace` строит `FrameRig`, 2D-рендер банка
  реальных кадров (963 webp в `public/bank/mila/`). Выбор кадра по фазе и
  виземе делает `bankSelector.ts` (чистые функции, тесты в `bankSelector.test.ts`).
  Поза головы следует за фазой разговора, переходы идут пружиной (`spring.ts`),
  во время речи собеседника агент кивает. Mesh-путь (WebGL-риг прежнего
  персонажа, `RobotRig`) удалён из клиента; его инструменты остались в `client/tools/`.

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
cd client
npm install
npm run dev               # http://localhost:5173, сервер ищется на VITE_API_BASE
```

`VITE_API_BASE` по умолчанию `http://localhost:7860` (`src/settings.ts`).

## Проверки

Обязательны перед коммитом: `npm run typecheck`, `npm test`, `npm run smoke`
и `npm run smoke:barge`. Серверные проверки (`ruff`, `pytest`) — тоже обязательны
при правках сервера.

| Команда | Что покрывает |
|---|---|
| `npm run typecheck` | **обязательно.** типы клиента (`tsc --noEmit`) |
| `npm test` | **обязательно.** vitest, 70 юнитов: `bankSelector`, `bargeIn` (в т. ч. эхо), `spring`, `headTurn`, `listen`, `speech`, настройки |
| `npm run smoke` | **обязательно.** 19 проверок в Chromium: страница, банк Милы (963 кадра), выбор кадра по фазе, визема и моргание, баллистика и кивки |
| `npm run smoke:barge` | **обязательно.** 13 проверок: перебивание голосом, эхо не прерывает, реплика и слово «стоп» прерывают, выключатель в настройках |
| `npm run build` | `dist/`: один `index.html` (около 0.5 МБ) **плюс** каталог `dist/bank/mila/` — кадры банка отдаются отдельными файлами, каталог обязателен |
| `python tools/measure_motion.py --bank public/bank/mila/bank.json` | амплитуда лица в тех же метриках, что и банк: размах p05..p95 = 1 z |
| `node tools/capture_rig.mjs 12 /tmp/frames` | снимает канвас рига под синтетической речью → тот же замер по файлам |
| `uv run ruff check .` | стиль сервера |
| `uv run pytest` | контракт `/api/*`, синхронизация памяти (`test_memory_sync.py`), провайдеры TTS |

Оба смоука умеют идти по уже запущенному dev-серверу:
`SMOKE_URL=http://127.0.0.1:5199 npm run smoke`.
Смоуки не завершаются сами после строки `итог:`, результат читается из вывода.
Запускайте их, когда машина не загружена другими тяжёлыми процессами: на слабой
машине два сервера и два vite одновременно приводят к свопу и таймаутам `page.goto`.

### Что крутится само (GitHub Actions)

| workflow | когда | что проверяет |
|---|---|---|
| `.github/workflows/ci.yml` | каждый push и PR | `tsc`, юниты клиента, `ruff` и `pytest` сервера (~1 мин) |
| `.github/workflows/face.yml` | push в `main`, PR, вручную | смоуки на Chromium Playwright: лицо и перебивание; скриншоты — артефактом |
| `.github/workflows/nightly.yml` | 03:30 UTC | амплитуда рта по банку и сборка бандла с каталогом `bank/mila` |

Репозиторий публичный, поэтому раннеры GitHub бесплатны и без лимита минут.
Ночной контур — это способ не спорить «живая она или нет» на глаз: он пишет в
summary, чего достигает рот на экране против разброса кадров в банке.

Настроить защиту ветки и установить ботов из маркетплейса может только владелец
репозитория через веб-интерфейс — в файлах этого нет.

## Структура

```
MiLa/
├── server/                 # Python: FastAPI, память, LLM/TTS
│   ├── app.py              # точка входа (собирает приложение, грузит .env)
│   ├── webapi.py           # /api/chat, /api/tts, /api/memory
│   ├── memory.py           # SQLite: реплики, факты, компакция
│   ├── voice_config.py     # системный промпт персонажа, объём ответов
│   └── pyproject.toml      # зависимости (uv)
└── client/                 # React-клиент (vite)
    ├── src/face/           # FrameRig (банк кадров Милы), bankSelector, выражения,
    │                       # пружина, поворот головы (headTurn — только тесты)
    ├── src/agent/          # фаза разговора, микрофон, речь, обращение к серверу
    ├── src/assets/         # robot/base.webp — портрет Милы; mila/ — ассеты
    │                       # старого mesh-пути, в сборку не импортируются
    ├── public/bank/mila/   # 963 кадра Милы + bank.json (строится tools/bank_build.py)
    └── tools/              # сборка банка и ригов, смоук-тесты, пробники замеров
```

## Конфигурация

- `server/.env` — ключи и модель (см. `server/.env.example`).
- Настройки клиента — в `localStorage`, ключ `mila-voice-v1` (движок озвучки,
  объём ответов, перебивание голосом). Старый ключ `vera-agent-voice-v1`
  читается как fallback, чтобы настройки не сбросились при переименовании.
- Голос выбирает клиент в каждом запросе (`/api/tts` → `supertonic | yandex |
  elevenlabs`, см. `webapi.TTS_BACKENDS`); `browser` озвучивает сам, через
  `speechSynthesis`, не обращаясь к серверу. Если поля нет — берётся
  `TTS_PROVIDER` из `.env`, а по умолчанию бесплатный офлайн `supertonic`.
  Оговорены и старые имена (`local` → `supertonic`, `cloud` → `elevenlabs`),
  покрыто `server/test_tts_provider.py`.

## Известные ограничения

- Сервер задуман как локальный: CORS `allow_origins=["*"]`, `/api/memory/clear`
  без аутентификации, имя персонажа приходит из тела запроса (чистится до одной
  короткой строки в `voice_config.clean_name`). Наружу в таком виде выставлять
  нельзя.
- Каскад STT → LLM → TTS удалён из основной ветки; его код — в `archive/pipecat`.
- В истории git остался API-ключ, который раньше был вписан в
  `server/make_samples.py` литералом. В коде он берётся из `SPRUTDOCK_API_KEY`,
  но ключ нужно отозвать: удаление файла историю не чистит.
- Живая речь Милы — банк реальных кадров: 963 кадра из эталонных роликов
  (`client/tools/reference/`, сборка — `tools/bank_build.py`). Mesh-путь удалён
  из клиента; его инструменты (`tools/build_face_rig.py`, `check_rig.py`, позы в
  `tools/vera/`) оставлены для справки, см. `AGENTS.md`, §2.
- Перебивание голосом есть (`bargeIn.ts`), но **по умолчанию выключено**:
  включается переключателем «Слушать, пока говорю» в настройках. Строится на
  браузерном распознавании: фраза, дословно повторяющая кусок того, что агент
  сказал (или сказал — последние 5 с), считается эхом из колонок и речь не
  прерывает. Порог — два слова; «стоп» работает всегда.

## Лицензия

MIT — см. [LICENSE](LICENSE). Форки и модификации разрешены при сохранении
уведомления о копирайте.
