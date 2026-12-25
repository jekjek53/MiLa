/* Панель управления голосом Ани — вшивается страницу клиента Pipecat. */

const CFG_URL = "/api/voice-config";

const PROVIDER_OPTIONS = [
  ["yandex", "Яндекс · Алёна"],
  ["cloud", "ElevenLabs · lily"],
  ["local", "Supertonic · F2 (офлайн)"],
];

let config = { tts_provider: "yandex", verbosity: "short" };
let hintTimer = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function showHint(node, message) {
  if (!node) return;
  node.textContent = message;
  node.classList.add("anya-hint-on");
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => {
    node.textContent = "";
    node.classList.remove("anya-hint-on");
  }, 6000);
}

async function loadConfig() {
  try {
    const response = await fetch(CFG_URL, { cache: "no-store" });
    if (response.ok) config = await response.json();
  } catch (error) {
    /* сервер ещё поднимается — значения останутся по умолчанию */
  }
}

async function saveConfig(patch, hint) {
  try {
    const response = await fetch(CFG_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!response.ok) throw new Error(String(response.status));
    config = await response.json();
    syncControls();
    showHint(hint, "Применится при следующем подключении");
  } catch (error) {
    showHint(hint, "Не удалось сохранить настройку");
  }
}

/* --- переключатель голоса над чатом --- */

function mountProviderSwitch() {
  const header =
    document.querySelector("header") || document.querySelector('[role="banner"]');
  if (!header || header.querySelector(".anya-tts")) return;

  const wrap = el("div", "anya-tts flex items-center gap-2");
  wrap.appendChild(el("span", "text-sm text-muted-foreground", "Голос:"));

  const select = el("select", "anya-select text-sm");
  for (const [value, label] of PROVIDER_OPTIONS) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.appendChild(option);
  }
  select.value = config.tts_provider;
  select.addEventListener("change", () =>
    saveConfig({ tts_provider: select.value }, wrap.querySelector(".anya-hint"))
  );
  wrap.appendChild(select);
  wrap.appendChild(el("span", "anya-hint text-xs text-muted-foreground"));

  header.appendChild(wrap);
}

/* --- объём ответов под чатом --- */

function findMessageInput() {
  // Поле ввода меняет placeholder при реконнекте: «Connect to send» ↔ «Type message…»
  return (
    [...document.querySelectorAll("input, textarea")].find((node) =>
      /message|сообщен|send/i.test(node.getAttribute("placeholder") || ""),
    ) || null
  );
}

function mountVerbositySwitch() {
  const input = findMessageInput();
  if (!input || document.querySelector(".anya-verbosity")) return;

  // Ставим переключатель сразу под строкой ввода, внутри панели чата.
  const group = input.closest('[role="group"]');
  const anchor = group || input;
  if (!anchor.parentElement) return;

  const wrap = el("div", "anya-verbosity flex flex-wrap items-center gap-2 text-sm");
  wrap.appendChild(el("span", "text-muted-foreground", "Ответы:"));

  const segmented = el("div", "anya-segmented flex overflow-hidden rounded-md border border-input");
  for (const [value, label] of [
    ["short", "Коротко"],
    ["detailed", "Подробно"],
  ]) {
    const button = el("button", "anya-segment", label);
    button.type = "button";
    button.dataset.value = value;
    button.addEventListener("click", () =>
      saveConfig({ verbosity: value }, wrap.querySelector(".anya-hint"))
    );
    segmented.appendChild(button);
  }
  wrap.appendChild(segmented);
  wrap.appendChild(el("span", "anya-hint text-xs text-muted-foreground"));

  anchor.insertAdjacentElement("afterend", wrap);
}

/* --- портрет Ани в панели бота --- */

function mountPortrait() {
  const panel = document.querySelector('[data-slot="console-bot-video-panel"]');
  if (!panel || panel.querySelector(".anya-portrait")) return;

  // Плейсхолдер «No video» лежит в контейнере с aspect-video: тот задаёт
  // высоту от ширины и не даёт портрету тянуться за окном. Убираем его
  // целиком и занимаем место контента панели.
  let host = null;
  for (const node of panel.querySelectorAll("div,span")) {
    if (node.children.length === 0 && node.textContent.trim() === "No video") {
      const placeholder = node.parentElement;
      const content = placeholder.parentElement;
      if (content && content !== panel) {
        placeholder.remove();
        host = content;
      } else {
        host = placeholder;
      }
      break;
    }
  }
  host = host || panel;
  if (host !== panel) host.replaceChildren();

  const box = el("div", "anya-portrait");
  const image = document.createElement("img");
  image.src = "/anya.png";
  image.alt = "Аня";
  box.appendChild(image);
  box.appendChild(el("span", "anya-name", "Аня"));
  host.appendChild(box);
}

function syncControls() {
  const select = document.querySelector(".anya-select");
  if (select) select.value = config.tts_provider;
  const active = config.verbosity === "detailed" ? "detailed" : "short";
  for (const button of document.querySelectorAll(".anya-segment")) {
    button.classList.toggle("is-active", button.dataset.value === active);
  }
}

function mountAll() {
  mountProviderSwitch();
  mountVerbositySwitch();
  mountPortrait();
  syncControls();
}

async function boot() {
  await loadConfig();
  mountAll();
  const observer = new MutationObserver(() => mountAll());
  observer.observe(document.body, { childList: true, subtree: true });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
