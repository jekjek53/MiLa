import { MOODS, type Channel, type Mood, type MouthShape, type Pose } from "./expressions";
import { applyHeadRot, HEAD_FOCAL, makeHeadRot } from "./headTurn";
import { springStep } from "./spring";
import { VERA, type Rig, type RigBundle } from "./rigBundle";

const VERT = `#version 300 es
in vec2 aFinal; in vec2 aRest; in vec2 aBase; in vec2 aUvA; in vec2 aUvK; in float aWA; in float aWK;
in vec2 aL0; in vec2 aL1; in vec2 aL2; in vec2 aL3; in vec2 aL4; in vec2 aL5; in vec2 aL6; in vec2 aL7; in vec2 aL8;
uniform vec2 uSize; uniform float uZoom; uniform vec2 uBlink; uniform float uEyeSplit;
out vec2 vRest; out vec2 vB; out vec2 vA; out vec2 vK; out float vWA; out float vWK; out vec2 vL[9];
void main(){
  vRest=aRest; vB=aBase; vA=aUvA; vK=aUvK; vWA=aWA;
  // массив in-атрибутов в ESSL 3.00 запрещён — девять скаляров в массив varying
  vec2 lut9[9];
  lut9[0]=aL0; lut9[1]=aL1; lut9[2]=aL2; lut9[3]=aL3; lut9[4]=aL4; lut9[5]=aL5; lut9[6]=aL6; lut9[7]=aL7; lut9[8]=aL8;
  for (int i = 0; i < 9; i++) vL[i]=lut9[i];
  vWK=aWK*(aBase.x<uEyeSplit ? uBlink.x : uBlink.y);
  vec2 c=(aFinal/uSize*2.-1.)*uZoom;
  gl_Position=vec4(c.x,-c.y,0.,1.);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vRest; in vec2 vB; in vec2 vA; in vec2 vK; in float vWA; in float vWK; in vec2 vL[9];
uniform int uMode; uniform vec2 uSize; uniform float uOpenMix; uniform float uOpen;
uniform vec4 uCropA; uniform vec4 uCropK; uniform vec4 uCropE; uniform vec4 uCropM;
uniform vec2 uGaze; uniform vec2 uIrisL; uniform vec2 uIrisR; uniform vec2 uJaw; uniform float uEyeSplit;
uniform sampler2D tBase; uniform sampler2D tA; uniform sampler2D tK; uniform sampler2D tE; uniform sampler2D tM; uniform sampler2D tT;
uniform sampler2D tLUT; uniform float uW[9]; uniform vec4 uCropL; uniform int uHasLut;
out vec4 o;
vec2 cuv(vec2 p, vec4 c){ return (p-c.xy)/(c.zw-c.xy); }
void main(){
  if(uMode==0){
    vec3 col=texture(tBase,vB/uSize).rgb;
    if(uHasLut==1 && vWA>0.004){
      // Губы — сетка настоящих фотографий: клетка i (состояние) берётся по
      // своему UV vL[i] (= покой + цель состояния), смешанные весом uW[i].
      // Одна пластина «aa» на весь рот растягивала улыбку в «У» — это и была
      // «резина» на губах.
      vec3 acc=vec3(0.0);
      for(int i=0;i<9;i++){
        if(uW[i]>0.003){
          vec2 uv=clamp(cuv(vL[i],uCropL),0.0,1.0);
          acc+=texture(tLUT,(vec2(float(i-(i/3)*3),float(i/3))+uv)/3.0).rgb*uW[i];
        }
      }
      col=mix(col,acc,vWA);
    } else {
      col=mix(col,texture(tA,cuv(vA,uCropA)).rgb,vWA*uOpenMix);
    }
    col=mix(col,texture(tK,cuv(vK,uCropK)).rgb,vWK);
    o=vec4(col,1.);
  } else if(uMode==1){
    vec2 c = vRest.x<uEyeSplit ? uIrisL : uIrisR;
    vec2 d=vRest-c-uGaze;
    float k=1.-smoothstep(20.,46.,abs(d.x));
    o=vec4(texture(tE,cuv(vRest-uGaze*k,uCropE)).rgb,1.);
  } else {
    vec3 low=texture(tM,cuv(vRest+uJaw*(1.-uOpen),uCropM)).rgb*(.42+.58*smoothstep(0.,.75,uOpen));
    vec4 t=texture(tT,cuv(vRest,uCropM));
    o=vec4(mix(low,t.rgb*(.7+.3*smoothstep(.05,.6,uOpen)),t.a),1.);
  }
}`;

const load = (src: string) =>
  new Promise<HTMLImageElement>((ok, fail) => {
    const im = new Image();
    im.onload = () => ok(im);
    im.onerror = fail;
    im.src = src;
  });

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (v: number, a: number, b: number) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

const ZERO_MOUTH: MouthShape = { open: 0, wide: 0, pucker: 0, press: 0, upperLip: 0 };
const FAST: Channel[] = ["open", "wide", "pucker", "press", "upperLip"];

/**
 * Лицо агента. Снаружи управляется тремя вещами:
 *   setMood(mood)   — эмоция (набор каналов из expressions.ts)
 *   setMouth(shape) — форма рта в текущий момент речи, null — молчит
 *   setChannel(...) — прямое управление любым каналом мимики
 */
export class FaceRig {
  private bundle: RigBundle;
  private rig: Rig;
  private W: number;
  private H: number;
  private N: number;
  /** внутренний край нижней губы: точка 14, начало вектора челюсти */
  private jaw: number[];
  private channels: Channel[];
  private gl: WebGL2RenderingContext;
  private prog!: WebGLProgram;
  private raf = 0;
  private dead = false;
  private last = 0;
  private time = Math.random() * 20;
  private rest: Float32Array;
  private final: Float32Array;
  private bufRest!: WebGLBuffer;
  private bufFinal!: WebGLBuffer;
  private uni: Record<string, WebGLUniformLocation | null> = {};
  private buffers: WebGLBuffer[] = [];
  private textures: WebGLTexture[] = [];
  private shaders: WebGLShader[] = [];

  /** Пружинные состояния мимических каналов: x — значение, v — скорость. */
  private sp: Record<string, { x: number; v: number }> = {};
  private cur: Record<string, number> = {};
  private manual: Partial<Record<Channel, number>> = {};
  private mood: Mood = "calm";
  private mouth: MouthShape | null = null;
  private pose: Pose = { yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0 };
  private turn = new Float32Array(2);
  /** Перспектива поворота: больше число — плосче (подбирается по рендеру). */
  private focal = HEAD_FOCAL;
  private blinkT = -1;
  private nextBlink = 1.6;
  private saccade = [0, 0];
  private nextSaccade = 1;
  private nod = 0;
  private nodV = 0;
  private lift = 0;
  private liftSp = { x: 0, v: 0 };
  private calmMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  /**
   * Дрейф головы: не сумма синусов (метроном, который глаз считывает как
   * «оживший портрет»), а медленное случайное блуждание с отражением от края
   * диапазона. Три независимых оси, разная инерция.
   */
  private drift = [0, 0, 0];
  private driftV = [0, 0, 0];
  private driftT = 0;
  /** Активное слушание: очередь микрокивков «угу», пока говорит собеседник. */
  private nextAck = 2.4;
  /** Микросаккады: глаз никогда не стоит идеально ровно. */
  private micro = [0, 0];
  private microT = 0;
  private hySp = { x: 0, v: 0 };
  private hpSp = { x: 0, v: 0 };
  private hrSp = { x: 0, v: 0 };
  private gzSp = { x: 0, v: 0 };
  private gySp = { x: 0, v: 0 };
  private userTalkT = 0;
  /** Веса клеток LUT рта (нормированные), индекс = позиция в lut.states. */
  private lutW: Float32Array | null = null;
  private lutStates: string[] = [];
  readonly stats = { nods: 0 };

  constructor(canvas: HTMLCanvasElement, bundle: RigBundle = VERA) {
    this.bundle = bundle;
    this.rig = bundle.rig;
    [this.W, this.H] = bundle.rig.size;
    this.N = bundle.rig.count;
    this.jaw = [bundle.rig.targets.open[28], bundle.rig.targets.open[29]];
    this.channels = Object.keys(bundle.rig.targets).filter((c) => !c.startsWith("blink")) as Channel[];
    this.rest = new Float32Array(this.N * 2);
    this.final = new Float32Array(this.N * 2);
    canvas.width = this.W;
    canvas.height = this.H;
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
    if (!gl) throw new Error("WebGL2 недоступен");
    this.gl = gl;
    if (import.meta.env.DEV) (window as unknown as { faceRig: FaceRig }).faceRig = this;
  }

  async start() {
    const imgs = await Promise.all(this.bundle.images.map(load));
    if (this.dead) return;
    this.setup(imgs);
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
  }

  dispose() {
    if (this.dead) return;
    this.dead = true;
    cancelAnimationFrame(this.raf);
    // Release GPU objects, but don't lose the canvas context: React StrictMode
    // can reuse this same canvas immediately after the effect cleanup.
    for (const b of this.buffers) this.gl.deleteBuffer(b);
    for (const t of this.textures) this.gl.deleteTexture(t);
    for (const s of this.shaders) this.gl.deleteShader(s);
    if (this.prog) this.gl.deleteProgram(this.prog);
  }

  setMood(mood: Mood) {
    if (mood === this.mood) return;
    this.mood = mood;
    if (this.blinkT < 0 && Math.random() < 0.6) this.blinkT = 0;
  }
  setMouth(shape: MouthShape | null) {
    this.mouth = shape;
  }
  setChannel(channel: Channel, value: number | null) {
    if (value === null) delete this.manual[channel];
    else this.manual[channel] = value;
  }
  /** Лёгкий кивок и движение бровей на ударном слове */
  accent(power = 1) {
    this.nodV += 0.11 * power;
    this.lift = Math.min(0.5, this.lift + 0.28 * power);
  }
  /**
   * Собеседник говорит (interim-результат распознавания). Риг сам решает,
   * когда отреагировать кивком; вызывается на каждое обновление текста.
   */
  /**
   * Веса девяти состояний губ из текущих каналов: при открытом рте
   * улыбочные/трубочные клетки гасятся (их фото — закрытый рот, нащупать
   * им открытый нельзя), при закрытом доминирует снятое выражение.
   */
  lutWeights(out?: Float32Array): Float32Array {
    const w = out ?? new Float32Array(9);
    w.fill(0);
    if (!this.lutStates.length) return w;
    const c = this.cur as Record<string, number>;
    const open = Math.max(0, c.open ?? 0);
    const wide = Math.max(0, c.wide ?? 0);
    const pucker = Math.max(0, c.pucker ?? 0);
    const press = Math.max(0, c.press ?? 0);
    const lip = Math.max(0, c.upperLip ?? 0);
    const smile = Math.max(0, c.smile ?? 0);
    const smirk = Math.max(0, c.smirk ?? 0);
    const mOpen = smooth(open, 0.12, 0.85);
    const score: Record<string, number> = {
      rest: Math.max(0, 1 - open - smile * 0.9 - pucker - press - wide - lip - smirk),
      aa: open * open,
      open: open * (1 - open) * 1.2,
      smile: smile * (1 - mOpen) * 0.9,
      ee: wide * (1 - mOpen * 0.6),
      pucker: pucker * (1 - mOpen),
      press: press * (1 - mOpen),
      fv: lip * (1 - mOpen),
      smirk: smirk * (1 - mOpen),
    };
    let sum = 0;
    this.lutStates.forEach((n, i) => {
      const v = Math.max(0, score[n] ?? 0);
      w[i] = v;
      sum += v;
    });
    if (sum < 1e-4) {
      w[Math.max(0, this.lutStates.indexOf("rest"))] = 1;
      return w;
    }
    for (let i = 0; i < w.length; i++) w[i] /= sum;
    return w;
  }
  userActivity() {
    this.userTalkT = this.time;
  }
  blink() {
    if (this.blinkT < 0) this.blinkT = 0;
  }

  private setup(imgs: HTMLImageElement[]) {
    const gl = this.gl;
    const rig = this.rig, W = this.W, H = this.H, JAW = this.jaw,
      ZOOM = this.bundle.zoom, EYE_SPLIT = this.bundle.eyeSplit;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      this.shaders.push(s);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(p);
    gl.useProgram(p);
    this.prog = p;

    const attr = (name: string, data: Float32Array | number[], size: number, dynamic = false) => {
      const b = gl.createBuffer()!;
      this.buffers.push(b);
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data instanceof Float32Array ? data : new Float32Array(data), dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(p, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      return b;
    };
    this.bufFinal = attr("aFinal", this.final, 2, true);
    this.bufRest = attr("aRest", this.rest, 2, true);
    attr("aBase", rig.pos, 2);
    attr("aUvA", rig.uvA, 2);
    attr("aUvK", rig.uvK, 2);
    attr("aWA", rig.wA, 1);
    attr("aWK", rig.wK, 1);
    const lut = (rig as unknown as { lut?: { states: string[]; uvTargets: string[]; box: number[] } }).lut;
    const hasLut = !!lut && !!lut.states.length && !!imgs[6];
    if (lut) {
      const data = new Float32Array(this.N * 18);
      for (let s = 0; s < Math.min(9, lut.states.length); s++) {
        const tgt = lut.uvTargets[s] ? (rig.targets as Record<string, number[]>)[lut.uvTargets[s]] : null;
        for (let i = 0; i < this.N; i++) {
          data[i * 18 + s * 2] = rig.pos[i * 2] + (tgt ? tgt[i * 2] : 0);
          data[i * 18 + s * 2 + 1] = rig.pos[i * 2 + 1] + (tgt ? tgt[i * 2 + 1] : 0);
        }
      }
      const b = gl.createBuffer()!;
      this.buffers.push(b);
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      for (let i = 0; i < 9; i++) {
        const loc = gl.getAttribLocation(p, "aL" + i);
        if (loc < 0) continue;
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 72, i * 8);
      }
    }

    const indices = gl.createBuffer()!;
    this.buffers.push(indices);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([...rig.skin, ...rig.eyes, ...rig.mouth]), gl.STATIC_DRAW);

    ["uSize", "uZoom", "uBlink", "uMode", "uOpenMix", "uOpen", "uCropA", "uCropK", "uCropE", "uCropM", "uGaze", "uIrisL", "uIrisR", "uJaw", "uEyeSplit", "uW", "uCropL", "uHasLut"].forEach(
      (n) => (this.uni[n] = gl.getUniformLocation(p, n)),
    );
    gl.uniform1i(this.uni.uHasLut, hasLut ? 1 : 0);
    if (lut) {
      gl.uniform4fv(this.uni.uCropL, lut.box);
      this.lutW = new Float32Array(9);
      this.lutStates = lut.states.slice(0, 9);
    }
    gl.uniform2f(this.uni.uSize, W, H);
    gl.uniform1f(this.uni.uZoom, ZOOM);
    gl.uniform1f(this.uni.uEyeSplit, EYE_SPLIT);
    gl.uniform4fv(this.uni.uCropA, rig.crop.aa);
    gl.uniform4fv(this.uni.uCropK, rig.crop.blink);
    gl.uniform4fv(this.uni.uCropE, rig.crop.eyes);
    gl.uniform4fv(this.uni.uCropM, rig.crop.mouth);
    gl.uniform2fv(this.uni.uIrisL, rig.iris[0]);
    gl.uniform2fv(this.uni.uIrisR, rig.iris[1]);
    gl.uniform2fv(this.uni.uJaw, JAW);

    ["tBase", "tA", "tK", "tE", "tM", "tT", "tLUT"].forEach((n, i) => {
      if (!imgs[i]) return;
      gl.activeTexture(gl.TEXTURE0 + i);
      const texture = gl.createTexture()!;
      this.textures.push(texture);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, imgs[i]);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.uniform1i(gl.getUniformLocation(p, n), i);
    });
  }

  private update(dt: number) {
    const rig = this.rig, N = this.N, PIVOT = this.bundle.pivot, CHANNELS = this.channels;
    this.time += dt;
    const t = this.time;
    const { channels, pose } = MOODS[this.mood];
    const m = this.mouth ?? ZERO_MOUTH;
    const talking = this.mouth !== null;
    const ease = (from: number, to: number, rate: number) => from + (to - from) * (1 - Math.exp(-rate * dt));

    // lift (ударное слово) — пружина с перелётом на возврате
    this.liftSp = springStep(this.liftSp, 0, 4.2, 0.75, dt);
    this.lift = this.liftSp.x;
    for (const c of CHANNELS) {
      let v = channels[c] ?? 0;
      if (talking && c === "smile") v *= 0.62;
      if (FAST.includes(c)) v = talking ? m[c as keyof MouthShape] : v;
      if (c === "browUp") v += this.lift;
      v = this.manual[c] ?? v;
      // Рот во время речи остаётся экспонентой (виземы идут кадр в кадр,
      // пружина добавила бы «желе»); брови/веки/щёки — недодемпфированная
      // пружина: рывок, перелёт ~5%, короткая доводка. Это «баллистика».
      const sp = this.sp[c] ?? { x: v, v: 0 };
      if (talking && FAST.includes(c)) {
        this.cur[c] = ease(sp.x, v, 20);
        sp.x = this.cur[c];
        sp.v = 0;
      } else {
        const r = springStep(sp, v, c.startsWith("brow") ? 11 : c === "lidUp" || c === "squint" ? 9 : 7.5, c.startsWith("brow") ? 0.72 : 0.9, dt);
        this.sp[c] = r;
        this.cur[c] = r.x;
      }
    }

    // моргание
    this.nextBlink -= dt;
    if (this.nextBlink <= 0 && this.blinkT < 0) this.blinkT = 0;
    let bl = 0;
    if (this.blinkT >= 0) {
      this.blinkT += dt;
      const b = this.blinkT;
      bl = b < 0.085 ? smooth(b, 0, 0.085) : b < 0.125 ? 1 : 1 - smooth(b, 0.125, 0.31);
      if (b > 0.31) {
        this.blinkT = -1;
        this.nextBlink = Math.random() < 0.14 ? 0.18 : 2.2 + Math.random() * 3.4;
      }
    }

    // взгляд: крупные саккады зависят от поведения — думающий смотрит в
    // сторону и блуждает чаще, слушающий фиксируется на лице собеседника.
    this.nextSaccade -= dt;
    if (this.nextSaccade <= 0) {
      const thinky = this.mood === "think" || this.mood === "read";
      const a = thinky ? 6.5 : this.mood === "listen" ? 1.6 : 2.6;
      this.saccade = [(Math.random() - 0.5) * a * 2, (Math.random() - 0.5) * a * 1.2];
      this.nextSaccade = thinky ? 0.5 + Math.random() * 1.4 : 0.9 + Math.random() * 2.6;
    }
    this.microT -= dt;
    if (this.microT <= 0) {
      this.micro = [(Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 0.5];
      this.microT = 0.08 + Math.random() * 0.22;
    }
    const p = this.pose;
    const gz = springStep(this.gzSp, pose.gazeX + this.saccade[0] + this.micro[0], 15, 1, dt);
    const gy = springStep(this.gySp, pose.gazeY + this.saccade[1] + this.micro[1], 12, 1, dt);
    this.gzSp = gz; this.gySp = gy;
    p.gazeX = gz.x;
    p.gazeY = gy.x;

    // голова: блуждание вместо синусов. Шаги — слабые случайные импульсы,
    // отражение от ±1 держит амплитуду, инерция по осям разная — ритма нет.
    const k = this.calmMotion ? 0.25 : 1;
    this.driftT -= dt;
    if (this.driftT <= 0) {
      for (let i = 0; i < 3; i++) this.driftV[i] += (Math.random() - 0.5) * 2.4;
      this.driftT = 0.3 + Math.random() * 0.5;
    }
    const dk = [1.15, 1.0, 0.85];
    for (let i = 0; i < 3; i++) {
      this.driftV[i] += (this.drift[i] < -0.92 || this.drift[i] > 0.92 ? -this.drift[i] * 6 : -this.drift[i] * 0.7) * dt;
      this.driftV[i] *= Math.exp(-1.6 * dk[i] * dt);
      this.drift[i] = Math.max(-1.15, Math.min(1.15, this.drift[i] + this.driftV[i] * dt * dk[i]));
    }
    this.nodV += (-this.nod * 90 - this.nodV * 13) * dt;
    this.nod += this.nodV * dt * 6;
    // Активное слушание: пока говорит собеседник, агент каждые ~2–5 c делает
    // микрокивок «угу» с поднятием бровей. Считаем в stats — смоук проверяет
    // именно счётчик, иначе «кивок без причины» прошёл бы как зелёный.
    if (this.userTalkT > 0 && this.time - this.userTalkT < 1.5 && this.mood === "listen") {
      this.nextAck -= dt;
      if (this.nextAck <= 0) {
        this.nodV -= 0.34 + Math.random() * 0.2;
        this.liftSp.v += 1.6;
        this.stats.nods++;
        this.nextAck = 1.8 + Math.random() * 3.4;
      }
    } else {
      this.nextAck = Math.min(this.nextAck, 1.6 + Math.random() * 2.2);
    }
    const live = talking ? 1.7 : 1;
    // ω 5.5–6: 90% позы за ~0.55 c вместо 1.05 c у экспоненты rate 2.2,
    // ζ 0.72 — перелёт ~4.5%, тот самый «мышечный» щелчок вместо доплывания
    const hy = springStep(this.hySp, pose.yaw + k * live * (this.drift[0] * 0.05 + this.drift[1] * 0.017), 5.5, 0.72, dt);
    const hp = springStep(this.hpSp, pose.pitch + k * live * (this.drift[1] * 0.026 + this.drift[2] * 0.009), 6.0, 0.8, dt);
    const hr = springStep(this.hrSp, pose.roll + k * live * this.drift[2] * 0.022, 4.5, 0.85, dt);
    this.hySp = hy; this.hpSp = hp; this.hrSp = hr;
    p.yaw = hy.x;
    p.pitch = hp.x;
    p.roll = hr.x;
    // связь челюсть↔голова: на широком открытом роте голова чуть кланяется
    const pitch = p.pitch + this.nod * 0.35 * k + (talking ? this.cur.open * 0.012 : 0);
    const breath = (Math.sin(t * 1.5) * 0.5 + 0.5) * k;

    // сумма форм мимики
    const rest = this.rest;
    rest.set(rig.pos);
    const add = (name: string, w: number) => {
      if (Math.abs(w) < 0.002) return;
      const d = rig.targets[name];
      for (let i = 0; i < d.length; i++) rest[i] += d[i] * w;
    };
    for (const c of CHANNELS) add(c, this.cur[c] * (c === "lidUp" || c === "squint" ? 1 - bl : 1));
    add("blinkL", bl);
    add("blinkR", bl);

    const rot = makeHeadRot({ yaw: p.yaw, pitch, roll: p.roll }, this.focal);
    const dv = this.turn; // в update() уже есть t — это время кадра
    const fin = this.final;
    for (let i = 0; i < N; i++) {
      const x = rest[i * 2];
      const y = rest[i * 2 + 1];
      const h = rig.wHead[i];
      applyHeadRot(rot, x - PIVOT[0], y - PIVOT[1], rig.z[i], dv);
      fin[i * 2] = x + dv[0] * h;
      fin[i * 2 + 1] = y + (dv[1] - breath * 1.1) * h - breath * 3.2 * rig.wBody[i];
    }

    const gl = this.gl;
    gl.uniform2f(this.uni.uBlink, smooth(bl, 0.05, 0.85), smooth(bl, 0.05, 0.85));
    gl.uniform1f(this.uni.uOpen, clamp(this.cur.open));
    gl.uniform1f(this.uni.uOpenMix, smooth(this.cur.open, 0.02, 0.5));
    if (this.lutW) gl.uniform1fv(this.uni.uW, this.lutWeights(this.lutW));
    gl.uniform2f(this.uni.uGaze, p.gazeX, p.gazeY);
  }

  private draw() {
    const gl = this.gl;
    gl.useProgram(this.prog);
    gl.viewport(0, 0, this.W, this.H);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufFinal);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.final);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufRest);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.rest);
    let off = 0;
    const rig = this.rig;
    [rig.skin, rig.eyes, rig.mouth].forEach((idx, mode) => {
      gl.uniform1i(this.uni.uMode, mode);
      gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, off * 2);
      off += idx.length;
    });
  }
}
