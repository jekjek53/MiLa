import { MOODS, type Mood, type MouthShape } from "./expressions";
import { springStep } from "./spring";
import type { FaceController } from "./FaceController";
import {
  desiredZ,
  pick,
  prepare,
  type Bank,
  type PreparedBank,
} from "./bankSelector";

/**
 * Риг Милы на банке живых кадров: вместо репроекции одной фотографии —
 * реальные кадры эталонного видео (tools/bank_build.py), из которых риг
 * выбирает ближайший к желаемому состоянию и переходит кроссфейдом.
 *
 * Внешний контракт — FaceController, как у FaceRig: setMood/setMouth/
 * accent/userActivity. Поза (`pose`) в радианах — чтобы смоук-проверка
 * «фаза дошла до рига» работала на обоих ригах одинаково.
 *
 * Движение берётся из самих кадров: селектор шагает по шкале времени видео
 * (окно ±10), поэтому микровыражения, моргания и повороты — настоящие, а не
 * синтетические. Синтетика только управляет ЦЕЛЬЮ: настроение, речь, дрейф.
 */
export class FrameRig implements FaceController {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private bank: PreparedBank | null = null;
  private base = "/bank/mila";
  private raf = 0;
  private dead = false;
  private started = false;
  private last = 0;
  time = 0;
  stats = {
    nods: 0, blinkPicks: 0,
    /** смена кадра отложена: картинка ещё грузилась и подменить нечем */ miss: 0,
    /** ротовых побегов за сессию */ escapes: 0,
    /** точный кадр ещё грузился: показан лучший уже загруженный рядом */ fallbacks: 0,
  };
  /** флаг для смоука: гасит случайный дрейф при замере позы */
  calmMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  private mood: Mood = "calm";
  private mouth: MouthShape | null = null;
  private pose = { yaw: 0, pitch: 0, roll: 0 };
  private spYaw = { x: 0, v: 0 };
  private spPitch = { x: 0, v: 0 };
  private spRoll = { x: 0, v: 0 };

  /** сглаженные z-состояние и его цель */
  private zCur: number[] = [];
  private zSp: { x: number; v: number }[] = [];
  private drift: [number, number, number] = [0, 0, 0];
  private driftV: [number, number, number] = [0, 0, 0];
  private driftT = 0;
  private lift = 0;
  private liftSp = { x: 0, v: 0 };

  private blinkT = -1;
  private nextBlink = 1.6;
  private nod = 0;
  private nodSp = { x: 0, v: 0 };
  private nextAck = 2.4;
  private userTalkT = 0;

  private cur = 0;
  private prev = -1;
  private fade = 1;
  private nextSelect = 0;
  /** гистерезис дальних прыжков: кандидат должен выигрывать подряд */
  private farCandidate = -1;
  private farVotes = 0;
  /** ротовой побег: как долго цель open не накрывается кадром и когда был прыжок */
  private mouthLag = 0;
  private lastFarJump = -1;
  private cache = new Map<string, HTMLImageElement>();
  /** незавершённые загрузки: повторный запрос ждёт тот же промис, а не отказывает */
  private loading = new Map<string, Promise<boolean>>();
  /** догрузка идёт одним циклом (см. prefetch) */
  private prefetching = false;
  /**
   * Веса осей при выборе во время речи: рот (и ширина — трубочка/улыбка)
   * первичен, поза/брови могут «плыть» без ущерба — а вот губы не в такт с
   * озвучкой видны сразу. Поза при этом продолжает считаться и сглаживаться.
   */
  private static TALK_WEIGHTS = [3, 2, 1, 1, 1, 1, 0.7, 0.7, 0.7];
  /** Во время моргания решают глаза: цель «закрыто» должна перепрыгивать порог. */
  private static BLINK_WEIGHTS = [1, 1, 1, 1, 5, 1, 0.7, 0.7, 0.7];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("2d-контекст недоступен");
    this.ctx = ctx;
    if (import.meta.env.DEV) (window as unknown as { faceRig: FrameRig }).faceRig = this;
  }

  async start() {
    const res = await fetch(`${this.base}/bank.json`);
    if (!res.ok) throw new Error(`банк не загрузился: ${res.status}`);
    const bank = (await res.json()) as Bank;
    this.bank = prepare(bank);
    this.canvas.width = bank.size[0];
    this.canvas.height = bank.size[1];
    this.zCur = new Array(bank.dims.length).fill(0);
    this.zSp = this.zCur.map((x) => ({ x, v: 0 }));
    await this.ensure(0);
    if (this.dead) return;
    this.started = true;
    this.last = performance.now();
    const loop = (now: number) => {
      if (this.dead) return;
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.last = now;
      this.update(dt);
      this.draw();
      this.raf = requestAnimationFrame(loop);
    };
    this.update(0.016);
    this.draw();
    this.raf = requestAnimationFrame(loop);
    void this.prefetch();
  }

  dispose() {
    if (this.dead) return;
    this.dead = true;
    cancelAnimationFrame(this.raf);
    for (const img of this.cache.values()) img.src = "";
    this.cache.clear();
  }

  setMood(mood: Mood) {
    if (mood === this.mood) return;
    this.mood = mood;
    if (this.blinkT < 0 && Math.random() < 0.6) this.blinkT = 0;
  }
  setMouth(shape: MouthShape | null) {
    this.mouth = shape;
  }
  accent(power = 1) {
    this.lift = Math.min(0.6, this.lift + 0.3 * power);
  }
  userActivity() {
    this.userTalkT = this.time;
  }
  blink() {
    if (this.blinkT < 0) this.blinkT = 0;
  }

  /** z-цель текущего момента — отдельно, чтобы смоук мог её прочитать. */
  desired(): number[] {
    const k = this.calmMotion ? 0.25 : 1;
    return desiredZ({
      mood: this.mood,
      mouth: this.mouth,
      pose: this.pose,
      blink: this.blinkAmount(),
      nod: this.nod,
      lift: this.lift,
      drift: [this.drift[0] * 0.35 * k, this.drift[1] * 0.3 * k, this.drift[2] * 0.4 * k],
    });
  }

  private blinkAmount(): number {
    if (this.blinkT < 0) return 0;
    const b = this.blinkT;
    return b < 0.085 ? smooth(b, 0, 0.085) : b < 0.125 ? 1 : 1 - smooth(b, 0.125, 0.31);
  }

  private update(dt: number) {
    if (!this.bank) return;
    this.time += dt;
    const talking = this.mouth !== null;
    const { pose } = MOODS[this.mood];

    // поза головы: пружина к цели фазы (та же баллистика, что у FaceRig)
    const hy = springStep(this.spYaw, pose.yaw, 5.5, 0.72, dt);
    const hp = springStep(this.spPitch, pose.pitch, 6.0, 0.8, dt);
    const hr = springStep(this.spRoll, pose.roll, 4.5, 0.85, dt);
    this.spYaw = hy; this.spPitch = hp; this.spRoll = hr;
    this.pose.yaw = hy.x;
    this.pose.pitch = hp.x;
    this.pose.roll = hr.x;

    // случайный дрейф цели: импульсы раз в 0.3–0.8 с, отражение от края
    this.driftT -= dt;
    if (this.driftT <= 0) {
      for (let i = 0; i < 3; i++) this.driftV[i] += (Math.random() - 0.5) * 2.2;
      this.driftT = 0.3 + Math.random() * 0.5;
    }
    for (let i = 0; i < 3; i++) {
      this.driftV[i] += (Math.abs(this.drift[i]) > 0.9 ? -this.drift[i] * 6 : -this.drift[i] * 0.7) * dt;
      this.driftV[i] *= Math.exp(-1.6 * dt);
      this.drift[i] = clamp(this.drift[i] + this.driftV[i] * dt, -1, 1);
    }

    // моргание
    this.nextBlink -= dt;
    if (this.nextBlink <= 0 && this.blinkT < 0) this.blinkT = 0;
    if (this.blinkT >= 0) {
      this.blinkT += dt;
      if (this.blinkT > 0.31) {
        this.blinkT = -1;
        this.nextBlink = Math.random() < 0.14 ? 0.18 : 2.2 + Math.random() * 3.4;
      }
    }

    // микрокивок слушания — счётчик нужен смоуку и статистике
    this.liftSp = springStep(this.liftSp, 0, 4.2, 0.75, dt);
    this.lift = this.liftSp.x;
    this.nodSp = springStep(this.nodSp, 0, 6.5, 0.8, dt);
    this.nod = this.nodSp.x;
    if (this.userTalkT > 0 && this.time - this.userTalkT < 1.5 && this.mood === "listen") {
      this.nextAck -= dt;
      if (this.nextAck <= 0) {
        this.nodSp.v -= 3.2;
        this.liftSp.v += 1.6;
        this.stats.nods++;
        this.nextAck = 1.8 + Math.random() * 3.4;
      }
    } else {
      this.nextAck = Math.min(this.nextAck, 1.6 + Math.random() * 2.2);
    }

    // сглаживание z: рот во время речи — почти мгновенная экспонента (визема
    // кадр в кадр, форма меняется каждые ~80 мс: при τ=50 мс срез амплитуды
    // вдвое и рот не раскрывается шире ~0.06 px против 0.10+ у эталона).
    // Глаза при моргании — прежние τ=50 мс: быстрее (τ=20 мс) zCur выходит
    // из порога −0.8 раньше, чем асинхронный switchTo подгрузит кадр, и
    // статистика морганий промахивается. Остальное — пружина, чтобы смена
    // настроения не «прыгала».
    const want = this.desired();
    const blinking = this.blinkT >= 0;
    for (let j = 0; j < want.length; j++) {
      const k = talking && j <= 3 ? 50 : blinking && j === 4 ? 20 : 0;
      if (k) {
        const x = this.zCur[j] + (want[j] - this.zCur[j]) * (1 - Math.exp(-k * dt));
        this.zSp[j] = { x, v: 0 };
        this.zCur[j] = x;
      } else {
        const r = springStep(this.zSp[j] ?? { x: 0, v: 0 }, want[j], 7, 0.75, dt);
        this.zSp[j] = r;
        this.zCur[j] = r.x;
      }
    }

    // выбор кадра ~18 раз в секунду: чаще — метание, реже — вязнет.
    // margin 0.55, а не 0.25: замер прыжков (probe_jumps) показал 5.7 смены/с
    // и прыжки туда-обратно на 500+ кадров каждые ~150 мс — при низком пороге
    // два далёких кадра по очереди «выигрывают» у обоих, и лицо рвётся.
    this.nextSelect -= dt;
    if (this.nextSelect <= 0) {
      this.nextSelect = 0.055;
      const weights = this.blinkT >= 0
        ? FrameRig.BLINK_WEIGHTS
        : talking
          ? FrameRig.TALK_WEIGHTS
          : undefined;
      const next = pick(this.bank, this.cur, this.zCur, 10, 0.55, weights);
      if (next !== this.cur) {
        const d = this.bank.dims.length;
        const far = Math.abs(next - this.cur) > 10;
        // Рот не должен ждать трёх одинаковых голосов (≈165 мс): виземы
        // меняются каждые ~80 мс, и за время голосования цель уже другая,
        // поэтому во время речи дальние прыжки не набирались никогда. Замер
        // (A/B на живой сцене): при стабильной цели риг выходил на кадр с
        // open z=0.70 и держал, при чередующейся — скатывался 0.70 → 0.22 →
        // −0.03 и залипал на закрытом рту на десятки секунд.
        // Отсюда побег: если цель open не дотягивается ≥0.45 z дольше 110 мс,
        // а прыгающий кадр открыт заметно лучше текущего — идём сразу, но не
        // чаще, чем раз в 150 мс (метание +527/−524 именно этим порогом и
        // было снято). Моргание не трогаем: там решают глаза, и побег
        // сбивал бы статистику blinkPicks.
        const dzOpen = this.zCur[0] - this.bank.zs[this.cur * d];
        const openGain = this.bank.zs[next * d] - this.bank.zs[this.cur * d];
        if (talking && this.blinkT < 0 && dzOpen > 0.45) this.mouthLag += dt;
        else this.mouthLag = 0;
        const escape = far
          && this.mouthLag >= 0.11
          && openGain > 0.2
          && this.time - this.lastFarJump > 0.15;
        if (!far || escape) {
          this.farVotes = 0;
          this.mouthLag = 0;
          if (far) {
            this.lastFarJump = this.time;
            this.stats.escapes++;
          }
          void this.switchTo(next, this.zCur, weights);
        } else {
          // Прыжок дальше окна должен быть устойчивым решением: замер
          // (probe_jumps) показал паттерн +527 → −524 каждые ~150 мс —
          // два далёких кадра по очереди выигрывают у обоих. Три подряд
          // одинаковых выбора (≈165 мс) такое метание не набирает,
          // а смена фазы или виземы — набирает.
          if (this.farCandidate === next) this.farVotes++;
          else {
            this.farCandidate = next;
            this.farVotes = 1;
          }
          if (this.farVotes >= 3) {
            this.farVotes = 0;
            void this.switchTo(next, this.zCur, weights);
          }
        }
      } else {
        this.farVotes = 0;
      }
    }
    // счётчик для смоука: пока цель глаз «закрыто», выбор обязан держать
    // кадр моргания. Пороги по замеру банка: минимум eye-z = −0.98,
    // кадров моргания (≤ −0.8) — 46 из 963, обычные кадры не глубже −0.79.
    if (this.zCur[4] <= -0.8) {
      const eye = this.bank.zs[this.cur * this.bank.dims.length + 4];
      if (eye <= -0.85) this.stats.blinkPicks++;
    }
    if (this.fade < 1) this.fade = Math.min(1, this.fade + dt / 0.11);
  }

  /**
   * Смена кадра. Если точный кадр уже в кэше — показываем его сразу. Если нет,
   * не ждём сеть (в Edge загрузка кадра 130–240 мс — столько рот стоял бы на
   * старом кадре): догружаем точный в фоне и показываем лучший уже декодированный
   * кадр рядом с текущим. Следующий выбор (55 мс) заберёт точный, когда он
   * придёт. Моргание не трогаем: там решают глаза, а подмена открытым кадром
   * сорвала бы blinkPicks.
   */
  private async switchTo(i: number, z: number[] = this.zCur, weights?: number[]) {
    if (!this.bank || this.dead) return;
    const exact = this.cache.has(this.bank.frames[i].f);
    if (!exact && this.blinkT < 0) {
      const alt = this.bestCached(z, weights);
      if (alt >= 0) {
        this.stats.fallbacks++;
        void this.ensure(i, "high"); // точный кадр — в фоне, в следующий выбор его возьмём
        this.show(alt);
        return;
      }
    }
    const ok = await this.ensure(i, "high");
    if (!ok || this.dead) {
      if (!ok) this.stats.miss++; // кадр не сменился — мимика залипла
      return;
    }
    this.show(i);
  }

  private show(i: number) {
    if (i === this.cur) return;
    this.prev = this.cur;
    this.cur = i;
    this.fade = 0;
    void this.prefetch();
  }

  /**
   * Лучший уже загруженный кадр в окне ±10 вокруг текущего (то же видео — как в
   * pick), если он лучше текущего по тем же весам. -1 — подменить нечем.
   */
  private bestCached(z: number[], weights?: number[]): number {
    const bank = this.bank;
    if (!bank) return -1;
    const d = bank.dims.length;
    const score = (i: number) => {
      let s = 0;
      for (let j = 0; j < d; j++) {
        const dz = bank.zs[i * d + j] - z[j];
        s += dz * dz * (weights?.[j] ?? 1);
      }
      return s;
    };
    const src = bank.frames[this.cur]?.src;
    let best = -1;
    let bestS = score(this.cur);
    const from = Math.max(0, this.cur - 10);
    const to = Math.min(bank.frames.length - 1, this.cur + 10);
    for (let i = from; i <= to; i++) {
      if (i === this.cur || bank.frames[i].src !== src) continue;
      if (!this.cache.has(bank.frames[i].f)) continue;
      const s = score(i);
      if (s < bestS) {
        bestS = s;
        best = i;
      }
    }
    return best;
  }

  /**
   * Кадр для показа. `prio` — приоритет сети: нужный сейчас кадр «high»,
   * догрузка «low». Причина: догрузка и смена кадра шли одной очередью сетевых
   * запросов; при шести соединениях HTTP/1.1 нужный кадр ждал в хвосте
   * (замер probe_stall: смена кадра p95 36–92 мс, максимум 109 мс — рот
   * залипал на кадре).
   */
  private async ensure(i: number, prio: "high" | "low" = "high"): Promise<boolean> {
    const bank = this.bank;
    if (!bank || !bank.frames[i]) return false;
    const name = bank.frames[i].f;
    const cached = this.cache.get(name);
    if (cached) {
      // LRU: недавно использованный кадр уходит в конец, вытесняется старое
      this.cache.delete(name);
      this.cache.set(name, cached);
      this.evict();
      return true;
    }
    // Уже грузится (догрузкой): ждём тот же промис. Раньше тут возвращали
    // false — смена срывалась, мимика залипала до следующего выбора (~55 мс).
    const pending = this.loading.get(name);
    if (pending) return pending;
    const job = this.load(name, prio);
    this.loading.set(name, job);
    try {
      return await job;
    } finally {
      this.loading.delete(name);
    }
  }

  private async load(name: string, prio: "high" | "low"): Promise<boolean> {
    const img = new Image();
    img.decoding = "async";
    img.fetchPriority = prio;
    const loaded = new Promise<boolean>((ok) => {
      img.onload = () => ok(true);
      img.onerror = () => ok(false);
    });
    img.src = `${this.base}/${name}`;
    if (!(await loaded)) return false;
    // decode() до зачисления в кэш: иначе первый drawImage декодирует кадр
    // прямо в кадре анимации — это и есть видимое «рот опоздал на полслова».
    // Но ждём не больше 8 мс: моргание живёт ~40 мс, и полное ожидание
    // декодирования сдвигало смену кадра за окно, из-за чего статистика
    // blinkPicks промахивалась (smoke «моргание выбирает кадр закрытых
    // глаз» падал). Декодирование продолжается в фоне.
    const decoded = img.decode().catch(() => undefined);
    await Promise.race([decoded, new Promise((r) => setTimeout(r, 8))]);
    this.cache.set(name, img);
    this.evict();
    return true;
  }

  /** Не держим больше 64 декодированных кадров (~274 МБ пикселей): при 32
   *  выбор постоянно промахивался мимо кэша (71 загрузка за 13 с), а
   *  switchTo ждёт картинку — мимика залипала на десятки-сотни мс. */
  private evict() {
    while (this.cache.size > 64) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) return;
      const img = this.cache.get(oldest);
      this.cache.delete(oldest);
      if (img) img.src = "";
    }
  }

  /**
   * Догрузка вокруг текущего кадра. Один цикл за раз: раньше каждая смена
   * кадра запускала свой (до 6 параллельных циклов и 12 картинок в полёте,
   * замер probe_stall), и они забивали сеть, из которой ждал нужный кадр.
   * Цикл сам перечитывает `cur`, если тот сдвинулся во время загрузки.
   */
  private async prefetch() {
    if (!this.bank || this.prefetching) return;
    this.prefetching = true;
    try {
      let warmed = -1;
      while (this.bank && !this.dead && warmed !== this.cur) {
        warmed = this.cur;
        await this.warm(warmed);
      }
    } finally {
      this.prefetching = false;
    }
  }

  /** Ближние к центру кадры — первыми (выбор шагает на соседние), по два за раз. */
  private async warm(center: number) {
    const bank = this.bank;
    if (!bank) return;
    const todo: number[] = [];
    for (let d = 0; d <= 16; d++) {
      for (const i of d === 0 ? [center] : [center + d, center - d]) {
        if (i < 0 || i >= bank.frames.length) continue;
        if (i > center + 16 || i < center - 14) continue;
        if (!this.cache.has(bank.frames[i].f)) todo.push(i);
      }
    }
    let k = 0;
    const worker = async () => {
      // смена центра — цикл выходит, prefetch запустит новый проход
      while (k < todo.length && !this.dead && center === this.cur) {
        await this.ensure(todo[k++], "low");
      }
    };
    await Promise.all([worker(), worker()]);
  }

  private draw() {
    if (!this.bank || !this.started) return;
    const ctx = this.ctx;
    const { width: W, height: H } = this.canvas;
    const cur = this.cache.get(this.bank.frames[this.cur]?.f ?? "");
    const prevImg = this.prev >= 0 ? this.cache.get(this.bank.frames[this.prev]?.f ?? "") : undefined;
    ctx.fillStyle = "#101014";
    ctx.fillRect(0, 0, W, H);
    if (this.fade < 1 && prevImg?.complete && prevImg.naturalWidth) {
      ctx.globalAlpha = 1;
      ctx.drawImage(prevImg, 0, 0, W, H);
      ctx.globalAlpha = smooth(this.fade, 0, 1);
    } else {
      ctx.globalAlpha = 1;
    }
    if (cur?.complete && cur.naturalWidth) ctx.drawImage(cur, 0, 0, W, H);
    ctx.globalAlpha = 1;
  }
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const smooth = (v: number, a: number, b: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
