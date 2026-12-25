import { MOODS, type Channel, type Mood, type MouthShape, type Pose } from "./expressions";
import { applyHeadRot, HEAD_FOCAL, makeHeadRot } from "./headTurn";
import { VERA, type Rig, type RigBundle } from "./rigBundle";

const VERT = `#version 300 es
in vec2 aFinal; in vec2 aRest; in vec2 aBase; in vec2 aUvA; in vec2 aUvK; in float aWA; in float aWK;
uniform vec2 uSize; uniform float uZoom; uniform vec2 uBlink; uniform float uEyeSplit;
out vec2 vRest; out vec2 vB; out vec2 vA; out vec2 vK; out float vWA; out float vWK;
void main(){
  vRest=aRest; vB=aBase; vA=aUvA; vK=aUvK; vWA=aWA;
  vWK=aWK*(aBase.x<uEyeSplit ? uBlink.x : uBlink.y);
  vec2 c=(aFinal/uSize*2.-1.)*uZoom;
  gl_Position=vec4(c.x,-c.y,0.,1.);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vRest; in vec2 vB; in vec2 vA; in vec2 vK; in float vWA; in float vWK;
uniform int uMode; uniform vec2 uSize; uniform float uOpenMix; uniform float uOpen;
uniform vec4 uCropA; uniform vec4 uCropK; uniform vec4 uCropE; uniform vec4 uCropM;
uniform vec2 uGaze; uniform vec2 uIrisL; uniform vec2 uIrisR; uniform vec2 uJaw; uniform float uEyeSplit;
uniform sampler2D tBase; uniform sampler2D tA; uniform sampler2D tK; uniform sampler2D tE; uniform sampler2D tM; uniform sampler2D tT;
out vec4 o;
vec2 cuv(vec2 p, vec4 c){ return (p-c.xy)/(c.zw-c.xy); }
void main(){
  if(uMode==0){
    vec3 col=texture(tBase,vB/uSize).rgb;
    col=mix(col,texture(tA,cuv(vA,uCropA)).rgb,vWA*uOpenMix);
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
  private calmMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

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

    const indices = gl.createBuffer()!;
    this.buffers.push(indices);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([...rig.skin, ...rig.eyes, ...rig.mouth]), gl.STATIC_DRAW);

    ["uSize", "uZoom", "uBlink", "uMode", "uOpenMix", "uOpen", "uCropA", "uCropK", "uCropE", "uCropM", "uGaze", "uIrisL", "uIrisR", "uJaw", "uEyeSplit"].forEach(
      (n) => (this.uni[n] = gl.getUniformLocation(p, n)),
    );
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

    ["tBase", "tA", "tK", "tE", "tM", "tT"].forEach((n, i) => {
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

    this.lift = ease(this.lift, 0, 3.2);
    for (const c of CHANNELS) {
      let v = channels[c] ?? 0;
      if (talking && c === "smile") v *= 0.62;
      if (FAST.includes(c)) v = talking ? m[c as keyof MouthShape] : v;
      if (c === "browUp") v += this.lift;
      v = this.manual[c] ?? v;
      this.cur[c] = ease(this.cur[c] ?? 0, v, FAST.includes(c) && talking ? 20 : c === "lidUp" || c.startsWith("brow") ? 8 : 5.5);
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

    // взгляд: мелкие саккады вокруг точки внимания
    this.nextSaccade -= dt;
    if (this.nextSaccade <= 0) {
      this.saccade = [(Math.random() - 0.5) * 2.6, (Math.random() - 0.5) * 1.6];
      this.nextSaccade = 0.7 + Math.random() * 2.2;
    }
    const p = this.pose;
    p.gazeX = ease(p.gazeX, pose.gazeX + this.saccade[0], 22);
    p.gazeY = ease(p.gazeY, pose.gazeY + this.saccade[1], 22);

    // голова: медленный дрейф + кивки
    const k = this.calmMotion ? 0.25 : 1;
    this.nodV += (-this.nod * 90 - this.nodV * 13) * dt;
    this.nod += this.nodV * dt * 6;
    const live = talking ? 1.7 : 1;
    p.yaw = ease(p.yaw, pose.yaw + k * live * (Math.sin(t * 0.53) * 0.038 + Math.sin(t * 1.13 + 1.3) * 0.022), 2.2);
    p.pitch = ease(p.pitch, pose.pitch + k * live * (Math.sin(t * 0.71 + 2) * 0.018 + Math.sin(t * 1.57) * 0.008), 2.2);
    p.roll = ease(p.roll, pose.roll + k * live * Math.sin(t * 0.39 + 0.7) * 0.016, 1.8);
    const pitch = p.pitch + this.nod * 0.35 * k;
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
