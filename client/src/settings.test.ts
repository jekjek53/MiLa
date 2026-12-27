import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadSettings } from "./settings";

/** loadSettings читает localStorage и не должен стрелять на битом хранилище. */
class Store {
  private map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
}

const withStored = (value: string | null) => {
  const store = new Store();
  if (value !== null) store.setItem("mila-voice-v1", value);
  (globalThis as unknown as { localStorage: unknown }).localStorage = store;
};

describe("loadSettings — перебивание по включению", () => {
  beforeEach(() => withStored(null));
  afterEach(() => {
    delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
  });

  it("без сохранённых настроек микрофон при озвучке глушится", () => {
    expect(loadSettings().bargeIn).toBe(false);
  });

  it("старый профиль без ключа bargeIn тоже выключен", () => {
    withStored(JSON.stringify({ ttsProvider: "browser", verbosity: "short" }));
    expect(loadSettings().bargeIn).toBe(false);
  });

  it("включается только явным true", () => {
    withStored(JSON.stringify({ ttsProvider: "browser", verbosity: "short", bargeIn: true }));
    const s = loadSettings();
    expect(s.bargeIn).toBe(true);
    expect(s.ttsProvider).toBe("browser");
    expect(s.verbosity).toBe("short");
  });

  it("битое хранилище не роняет приложение", () => {
    withStored("{не json");
    expect(loadSettings().bargeIn).toBe(false);
  });
});
