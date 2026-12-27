# MiLa

![ci](https://github.com/jekjek53/MiLa/actions/workflows/ci.yml/badge.svg)
![face smoke](https://github.com/jekjek53/MiLa/actions/workflows/face.yml/badge.svg)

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
- **Лицо** — `client/src/face/`: у **Милы** `FrameRig` — 2D-рендер банка
  реальных кадров (963 webp в `public/bank/mila/`, выбор кадра —
  `bankSelector.ts` по фазе и виземе); у **Веры** `FaceRig` — WebGL-межа,
  собираемая из фотографий (`client/tools/build_face_rig.py`, приёмка целей —
  `check_rig.py`), `RobotRig` остался запасным путём для персонажа без бандла.
  Поза головы следует за фазой разговора; движение баллистическое (пружина),
  во время речи собеседника агент кивает и меняет характер взгляда.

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

| Команда | Что покрывает |
|---|---|
| `npm run typecheck` | типы клиента |
| `npm test` | 70 юнитов: геометрия поворота, `bankSelector`, `bargeIn` (в т. ч. эхо без boundary-событий), `chunkText`, дефолты настроек, фазы слушания |
| `npm run smoke` | полным контуром: страница, банк Милы (963 кадра), выбор кадра по фазе (~35 c) |
| `npm run smoke:switch` | переключение Мила ↔ Вера, WebGL-кадр Веры (~20 c) |
| `npm run smoke:barge` | перебивание голосом: эхо не прерывает, реплика прерывает (~30 c) |
| `npm run build` | `dist/`: один `index.html` (2.7 МБ) **плюс** `dist/bank/mila/` — лицо Милы больше не инлайнится, каталог обязателен |
| `python tools/measure_motion.py --bank public/bank/mila/bank.json` | амплитуда лица в тех же метриках, что и банк: размах p05..p95 = 1 z |
| `node tools/capture_rig.mjs 12 /tmp/frames` | снимает канвас рига под синтетической речью → тот же замер по файлам |
| `uv run ruff check .` | стиль сервера |
| `uv run pytest` | контракт `/api/*` и синхронизация памяти (`test_memory_sync.py`) |

Оба смоука умеют идти по уже запущенному dev-серверу:
`SMOKE_URL=http://127.0.0.1:5199 npm run smoke`.

### Что крутится само (GitHub Actions)

| workflow | когда | что проверяет |
|---|---|---|
| `.github/workflows/ci.yml` | каждый push и PR | `tsc`, юниты клиента, `ruff` и `pytest` сервера (~1 мин) |
| `.github/workflows/face.yml` | push в `main`, PR, вручную | все три смоука на Chromium Playwright; скриншоты — артефактом (~5 мин) |
| `.github/workflows/nightly.yml` | 03:30 UTC | амплитуда лица по банку и по живому ригу, сборка бандла с каталогом `bank/mila`, воспроизводимость билдера текстур |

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
    ├── src/face/           # FrameRig (банк кадров Милы, bankSelector), FaceRig
    │                       # (WebGL-межа Веры), RobotRig, выражения, поворот головы
    ├── src/agent/          # фаза разговора, микрофон, речь, обращение к серверу
    ├── src/assets/         # портреты; face/ (Вера), mila/ (base.jpg Милы)
    ├── public/bank/mila/   # 963 кадра Милы + bank.json (строится tools/bank_build.py)
    └── tools/              # сборка банка и ригов, смоук-тесты, пробники замеров
```

## Конфигурация

- `server/.env` — ключи и модель (см. `server/.env.example`).
- Настройки клиента — в `localStorage`: `mila-voice-v1` (голос, объём ответов) и
  `mila-character-v1` (выбранный персонаж). Старые ключи `vera-agent-*`
  читаются как fallback, чтобы настройки не сбросились при переименовании.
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
- Мила показывает живую речь не mesh-ригом, а банком реальных кадров: 963
  кадра из эталонных роликов (`client/tools/reference/`, сборка —
  `tools/bank_build.py`), mesh-путь для неё больше не используется. Mesh-риг
  остался у Веры (позы в `client/tools/vera/`; годность кадров —
  `tools/check_frames.py`, ригов — `check_rig.py`); задел по mesh-каналам
  (LUT-пластины рта, кадры взгляда) — `client/tools/EXPRESS-SHOTS.md`,
  см. `AGENTS.md`, §6.
- Перебивание голосом есть (`bargeIn.ts`), но **по умолчанию выключено**:
  включается переключателем «Слушать, пока говорю» в настройках. Строится на
  браузерном распознавании: фраза, дословно повторяющая кусок того, что агент
  сказал (или сказал — последние 5 с), считается эхом из колонок и речь не
  прерывает. Порог — два слова; «стоп» работает всегда.

## Лицензия

MIT — см. [LICENSE](LICENSE). Форки и модификации разрешены при сохранении
уведомления о копирайте.
