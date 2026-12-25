import baseUrl from "../assets/robot/base.webp";
import blinkUrl from "../assets/robot/blink.webp";
import smileEyesUrl from "../assets/robot/smileEyes.webp";
import smileMouthUrl from "../assets/robot/smileMouth.webp";
import concernEyesUrl from "../assets/robot/concernEyes.webp";
import concernMouthUrl from "../assets/robot/concernMouth.webp";
import surpriseEyesUrl from "../assets/robot/surpriseEyes.webp";
import mouthOhUrl from "../assets/robot/mouthOh.webp";
import mouthAhUrl from "../assets/robot/mouthAh.webp";
import patches from "../assets/robot/patches.json";
import type { FaceController } from "./FaceController";
import type { Mood, MouthShape } from "./expressions";

const SOURCES = {
  base: baseUrl,
  blink: blinkUrl,
  smileEyes: smileEyesUrl,
  smileMouth: smileMouthUrl,
  concernEyes: concernEyesUrl,
  concernMouth: concernMouthUrl,
  surpriseEyes: surpriseEyesUrl,
  mouthOh: mouthOhUrl,
  mouthAh: mouthAhUrl,
};
type ImageKey = keyof typeof SOURCES;
type PatchKey = keyof typeof patches;
type Look = { smile: number; concern: number; surprise: number };
const NEUTRAL: Look = { smile: 0, concern: 0, surprise: 0 };
const LOOKS: Record<Mood, Look> = {
  calm: { smile: .13, concern: 0, surprise: 0 },
  smile: { smile: 1, concern: 0, surprise: 0 },
  surprise: { smile: 0, concern: 0, surprise: 1 },
  concern: { smile: 0, concern: 1, surprise: 0 },
  think: { smile: 0, concern: .55, surprise: .10 },
  serious: { smile: 0, concern: .65, surprise: 0 },
  listen: { smile: .2, concern: 0, surprise: .45 },
  read: { smile: .14, concern: .18, surprise: 0 },
};

// Поза головы по фазе разговора. Без этого поворот остаётся случайным
// блужданием: «think» и «listen» ничем не отличались бы от «calm», и голова
// не читалась бы как часть реплики. yaw в радианах, dy в пикселях портрета.
const POSES: Record<Mood, { yaw: number; tilt: number; dy: number }> = {
  calm: { yaw: -0.022, tilt: -0.004, dy: 0 },
  smile: { yaw: 0.03, tilt: 0.006, dy: -2 },
  surprise: { yaw: 0.02, tilt: 0.012, dy: -6 },
  concern: { yaw: -0.055, tilt: -0.016, dy: 2 },
  think: { yaw: 0.19, tilt: 0.022, dy: 5 },
  serious: { yaw: -0.035, tilt: -0.006, dy: 0 },
  listen: { yaw: -0.1, tilt: -0.03, dy: 0 },
  read: { yaw: 0.075, tilt: 0.004, dy: 7 },
};

const load = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Не удалось загрузить изображение: ${src}`));
    image.src = src;
  });
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const ease = (from: number, to: number, speed: number, dt: number) => from + (to - from) * (1 - Math.exp(-speed * dt));
const smooth = (value: number) => {
  const x = clamp(value);
  return x * x * (3 - 2 * x);
};

// Псевдо-3D поворот головы: плоский портрет режется на вертикальные полосы,
// каждая получает перспективный масштаб от угла yaw — читается как поворот,
// а не как наклон картинки.
const HEAD_X = 448; // вертикальная ось поворота
const HEAD_Y = 560; // центр проекции по вертикали
// Дистанция точки зрения. 1400 давал разницу масштабов краёв ~1.4% (2-4 px) —
// глаз не считывал это как перспективу, лицо скользило картинкой. 1050 поднимает
// сжатие дальнего края до ~7%, и полоса ближе к виску заметно у́же дальней.
const PERSP = 1050;

function yawScale(x: number, yaw: number) {
  return PERSP / (PERSP - (x - HEAD_X) * Math.sin(yaw));
}
function yawX(x: number, yaw: number) {
  return HEAD_X + (x - HEAD_X) * Math.cos(yaw) * yawScale(x, yaw);
}
function yawY(y: number, k: number) {
  return HEAD_Y + (y - HEAD_Y) * k;
}

/**
 * The robot is animated with aligned, softly feathered photographic patches.
 * Only the eyes/brows and mouth are blended; the mechanical frame stays still.
 * This complements the original portrait's WebGL mesh without requiring WebGL.
 */
export class RobotRig implements FaceController {
  private ctx: CanvasRenderingContext2D;
  private images!: Record<ImageKey, HTMLImageElement>;
  private raf = 0;
  private last = 0;
  private dead = false;
  private mood: Mood = "calm";
  private mouth: MouthShape | null = null;
  private look: Look = { ...NEUTRAL };
  private open = 0;
  private round = 0;
  private accentLift = 0;
  private blinkAt = -1;
  private nextBlink = 1.8 + Math.random() * 1.3;
  private reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Поза головы: поворот в сторону (yaw), лёгкий крен, покачивание в такт речи.
  private bg = "#101312";
  private clock = Math.random() * 30;
  private talk = 0;
  private nod = 0;
  private gazeAt = 1.2;
  /** Случайная часть позы; к ней прибавляется удержание от текущей фазы. */
  private drift = { yaw: 0, roll: 0, x: 0, y: 0 };
  private poseBias = POSES.calm;
  private pose = { yaw: 0, roll: 0, x: 0, y: 0 };

  constructor(canvas: HTMLCanvasElement) {
    canvas.width = 896;
    canvas.height = 1200;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Canvas 2D недоступен");
    this.ctx = ctx;
    if (import.meta.env.DEV) (window as unknown as { robotRig: RobotRig }).robotRig = this;
  }

  async start() {
    const entries = await Promise.all(
      (Object.entries(SOURCES) as [ImageKey, string][]).map(async ([key, src]) => [key, await load(src)] as const),
    );
    if (this.dead) return;
    this.images = Object.fromEntries(entries) as Record<ImageKey, HTMLImageElement>;
    this.bg = cornerColor(this.images.base) ?? this.bg;
    this.draw();
    this.last = performance.now();
    const loop = (now: number) => {
      if (this.dead) return;
      // 30 fps is sufficient for facial movement and cheaper than redrawing a
      // full-resolution portrait at the display refresh rate.
      if (document.hidden) this.last = now;
      else if (now - this.last >= 30) {
        const dt = Math.min(.065, (now - this.last) / 1000);
        this.last = now;
        this.update(dt);
        this.draw();
      }
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  dispose() {
    this.dead = true;
    cancelAnimationFrame(this.raf);
  }

  setMood(mood: Mood) {
    this.mood = mood;
    this.poseBias = POSES[mood];
  }

  setMouth(shape: MouthShape | null) {
    // Начало реплики — лёгкий кивок, остальное время голова реагирует тактом.
    if (shape && !this.mouth) this.nod = Math.min(1, this.nod + 0.7);
    this.mouth = shape;
  }

  accent(power = 1) {
    this.accentLift = Math.min(.6, this.accentLift + .28 * power);
    this.nod = Math.min(1, this.nod + .45 * power);
  }

  private update(dt: number) {
    const target = LOOKS[this.mood];
    this.accentLift = ease(this.accentLift, 0, 4, dt);
    this.look.smile = ease(this.look.smile, target.smile, 5.2, dt);
    this.look.concern = ease(this.look.concern, target.concern, 5.4, dt);
    this.look.surprise = ease(this.look.surprise, target.surprise + this.accentLift, 7, dt);

    const m = this.mouth;
    // Рот ведём мягко: быстрые твины спрайтов читаются дёрганьем.
    const targetOpen = m
      ? clamp((m.open * 1.1 + m.pucker * .28 + m.upperLip * .10) * (1 - m.press * .88))
      : this.mood === "surprise" ? .20 : 0;
    this.open = ease(this.open, targetOpen, 10.5, dt);
    this.round = ease(this.round, m ? clamp(m.pucker * .95 - m.wide * .32) : 0, 7.5, dt);

    this.updatePose(dt);
    // Моргание оставляем и под prefers-reduced-motion: это локальное движение
    // вектора, а без него лицо читается как неподвижная фотография.
    this.nextBlink -= dt;
    if (this.nextBlink <= 0 && this.blinkAt < 0) this.blinkAt = 0;
    if (this.blinkAt < 0) return;
    this.blinkAt += dt;
    if (this.blinkAt > .3) {
      this.blinkAt = -1;
      this.nextBlink = 2.3 + Math.random() * 3.5;
    }
  }

  /** Поза головы: поворот в сторону, кивки в такт речи, дыхание. */
  private updatePose(dt: number) {
    this.clock += dt;
    this.talk = ease(this.talk, this.mouth ? 1 : 0, 6, dt);
    this.nod = ease(this.nod, 0, 3.2, dt);

    // Поза головы = удержание от фазы разговора + медленный случайный дрейф.
    // Дрейф держим отдельно и целимся суммой: иначе смена фазы попала бы в
    // позу только на следующем переприцеливании (раз в 1.8-4.6 с) и «think»
    // выглядел бы как «calm» ровно в те моменты, когда он и нужен.
    this.gazeAt -= dt;
    if (this.gazeAt <= 0) {
      const talking = this.mouth ? 1 : 0.75;
      const jitter = this.reduceMotion ? 0.35 : 1;
      this.gazeAt = 1.8 + Math.random() * 2.8;
      this.drift = {
        yaw: (Math.random() - .5) * .10 * talking * jitter,
        roll: (Math.random() - .5) * .014 * talking * jitter,
        x: (Math.random() - .5) * 12 * talking * jitter,
        y: (Math.random() - .5) * 10 * talking * jitter,
      };
    }
    // Поворот делаем медленно — голова не дёргается, а переходит.
    this.pose.yaw = ease(this.pose.yaw, this.poseBias.yaw + this.drift.yaw, 2.8, dt);
    this.pose.roll = ease(this.pose.roll, this.poseBias.tilt + this.drift.roll, 4.5, dt);
    this.pose.x = ease(this.pose.x, this.drift.x, 5, dt);
    this.pose.y = ease(this.pose.y, this.poseBias.dy + this.drift.y, 5, dt);
  }

  private blinkWeight() {
    if (this.blinkAt < 0) return 0;
    const t = this.blinkAt;
    return t < .09 ? smooth(t / .09) : t < .13 ? 1 : 1 - smooth((t - .13) / .17);
  }

  /** Кладёт спрайт в тот же участок повёрнутой плоскости, что и базовый портрет. */
  private patch(name: PatchKey, alpha: number, yaw: number) {
    if (alpha < .004) return;
    const { x, y, w, h } = patches[name];
    const img = this.images[name];
    this.ctx.globalAlpha = clamp(alpha);
    if (Math.abs(yaw) < .003) {
      this.ctx.drawImage(img, x, y, w, h);
    } else {
      const x0 = yawX(x, yaw);
      const x1 = yawX(x + w, yaw);
      const k = yawScale(x + w / 2, yaw);
      this.ctx.drawImage(img, 0, 0, img.width, img.height, x0, yawY(y, k), x1 - x0, h * k);
    }
    this.ctx.globalAlpha = 1;
  }

  /** Полосовая развёртка картинки: перспектива от угла yaw вместо плоского наклона. */
  private warp(image: HTMLImageElement, yaw: number) {
    if (Math.abs(yaw) < .003) {
      this.ctx.drawImage(image, 0, 0);
      return;
    }
    const W = image.width;
    const H = image.height;
    const N = 72;
    for (let i = 0; i < N; i++) {
      const x0 = (i * W) / N;
      const x1 = ((i + 1) * W) / N;
      const k = yawScale((x0 + x1) / 2, yaw);
      const top = yawY(0, k);
      this.ctx.drawImage(image, x0, 0, x1 - x0, H, yawX(x0, yaw), top - 1, yawX(x1, yaw) - yawX(x0, yaw), H * k + 2);
    }
  }

  private draw() {
    const ctx = this.ctx;
    const px = 448;
    const py = 560;
    // prefers-reduced-motion: убиваем непрерывное покачивание, но позу от фазы
    // оставляем — раньше обнуление амплитуды превращало портрет в фотографию.
    const idle = this.reduceMotion ? 0 : 1;
    const nodK = this.reduceMotion ? 0.35 : 1;
    const breath = Math.sin(this.clock * 1.05) * idle;
    const yaw = this.pose.yaw + Math.sin(this.clock * 2.9) * .014 * this.talk * idle;
    // Запас по масштабу: поворот и смещения не должны открывать пустоту по краям.
    // Дальний край при PERSP=1050 уезжает внутрь примерно на 45 px на каждые
    // 0.2 rad, поэтому запас растёт вместе с yaw — иначе по краям виден фон.
    const zoom = 1.06 + breath * .0012 + this.talk * .004 + Math.abs(yaw) * .22;
    const roll = this.pose.roll
      + this.nod * .014 * nodK
      + Math.sin(this.clock * 4.6) * .006 * this.talk * idle;
    const dx = this.pose.x + Math.sin(this.clock * 3.4) * 2.4 * this.talk * idle;
    const dy = this.pose.y + breath * 2 + this.nod * 7 * nodK + Math.sin(this.clock * 5.8) * 1.6 * this.talk * idle;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.bg;
    ctx.fillRect(0, 0, 896, 1200);
    ctx.save();
    ctx.translate(px + dx, py + dy);
    ctx.rotate(roll);
    ctx.scale(zoom, zoom);
    ctx.translate(-px, -py);

    this.warp(this.images.base, yaw);
    const { smile, concern, surprise } = this.look;
    this.patch("smileEyes", smile * .8, yaw);
    this.patch("concernEyes", concern, yaw);
    this.patch("surpriseEyes", surprise, yaw);
    // Smile and concern sprites affect the cheeks as well as the lips.
    this.patch("smileMouth", smile * (this.mouth ? .36 : 1), yaw);
    this.patch("concernMouth", concern * (this.mouth ? .30 : .8), yaw);
    const open = smooth(this.open);
    this.patch("mouthAh", open * (1 - this.round), yaw);
    this.patch("mouthOh", open * this.round, yaw);
    this.patch("blink", this.blinkWeight(), yaw);
    ctx.restore();
  }
}

/** Цвет угла портрета — им подмазываем фон, когда голова поворачивается. */
function cornerColor(image: HTMLImageElement): string | null {
  try {
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    const pctx = probe.getContext("2d");
    if (!pctx) return null;
    pctx.drawImage(image, 0, 0, 1, 1, 0, 0, 1, 1);
    const [r, g, b] = pctx.getImageData(0, 0, 1, 1).data;
    return `rgb(${r}, ${g}, ${b})`;
  } catch {
    return null;
  }
}
