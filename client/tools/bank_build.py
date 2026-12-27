"""Банк живых кадров Милы из эталонных видео.

    python bank_build.py --base src/assets/mila/base.jpg \
        --out public/bank/mila --limit 300 \
        --video muse=<path.mp4> --video mini=<path.mp4>

Что делает (всё локально, без генераций):
  1. Для каждого кадра видео считает 478 лендмарок MediaPipe и метрики
     состояния — ФОРМУЛАМИ ИЗ tools измерения (mouth, eye, brow, yaw,
     pitch, roll; плюс width/lift рта для улыбки).
  2. Выравнивает все кадры одного видео одним аффином так, чтобы средняя
     маска лица легла на кадрировку base.jpg — рамка банка совпадает с
     рамкой портрета Милы, голова на кадре садится туда же, куда в риге.
  3. Отбирает ~limit кадров методом дальней точки в нормированном
     пространстве состояний (покрытие всего диапазона референса, а не
     первые подряд).
  4. Пишет <out>/fNNNN.webp (как в видео, размер base.jpg) и bank.json:
     список кадров с метриками и исходной шкалой нормировки.

Константы оправданы: единицы метрик идентичны калибровочному замеру
эталонных видео (см. motion_calibration), нормировка отбора — p05..p95
самих кадров, никаких «на глаз» чисел.
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from pathlib import Path

import cv2
import mediapipe as mp
import numpy as np
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision as mp_vision

MODEL = Path.home() / "AppData/Local/Temp/frames_tool/f.task"
URL = (
    "https://storage.googleapis.com/mediapipe-models/face_landmarker/"
    "face_landmarker/float16/1/face_landmarker.task"
)

# индексы и формулы — дословно из калибровочного замера эталона
NOSE, CHIN, BROW_MID, EYE_T, EYE_B = 1, 152, 105, 159, 145
FACE_L, FACE_R = 234, 454
LIP_T, LIP_B = 13, 14
EYE_L_OUT, EYE_L_IN = 33, 133
EYE_R_IN, EYE_R_OUT = 362, 263
MOUTH_L, MOUTH_R = 61, 291
# овал лица MediaPipe — опора аффина выравнивания (средняя маска видео → base)
OVAL = [10, 333, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397,
        365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58,
        132, 93, 234, 127, 162, 21, 54, 103, 67, 109]

DIMS = ["open", "width", "lift", "asym", "eye", "brow", "yaw", "pitch", "roll"]


def imread_b(path: Path):
    """cv2.imread молча None на кириллице/ANSI в Windows — читаем байтами."""
    data = np.fromfile(str(path), dtype=np.uint8)
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None:
        raise SystemExit(f"не читается: {path}")
    return img


def metrics(p: np.ndarray) -> dict[str, float]:
    """Метрики состояния одного кадра. Единицы: доли ширины лица (w)."""
    w = float(np.linalg.norm(p[FACE_R] - p[FACE_L])) or 1.0
    span = float(p[CHIN][1] - p[BROW_MID][1]) or 1.0
    lip_mid = (p[LIP_T][1] + p[LIP_B][1]) / 2
    corner_mid = (p[MOUTH_L][1] + p[MOUTH_R][1]) / 2
    lift_l = (lip_mid - p[MOUTH_L][1]) / w
    lift_r = (lip_mid - p[MOUTH_R][1]) / w
    return {
        "open": float(np.linalg.norm(p[LIP_T] - p[LIP_B]) / w),
        "width": float(np.linalg.norm(p[MOUTH_R] - p[MOUTH_L]) / w),
        # подъём углов над центром губ: положительное = улыбка
        "lift": float((lip_mid - corner_mid) / w),
        # асимметрия углов (smirk): правый угол выше левого — положительно
        "asym": float(lift_r - lift_l),
        "eye": float(np.linalg.norm(p[EYE_T] - p[EYE_B]) / w),
        "brow": float((p[EYE_T][1] - p[BROW_MID][1]) / w),
        "yaw": float((p[NOSE][0] - (p[FACE_L][0] + p[FACE_R][0]) / 2) / w),
        "pitch": float((p[NOSE][1] - p[BROW_MID][1]) / span),
        "roll": float(np.degrees(np.arctan2(
            (p[EYE_R_OUT][1] - p[EYE_R_IN][1]) + (p[EYE_L_IN][1] - p[EYE_L_OUT][1]),
            (p[EYE_R_OUT][0] - p[EYE_R_IN][0]) + (p[EYE_L_IN][0] - p[EYE_L_OUT][0]),
        ))),
    }


def umeyama(src: np.ndarray, dst: np.ndarray) -> np.ndarray:
    """Симметричное подобие (сдвиг, поворот, масштаб) src → dst, 2x3."""
    mu_s, mu_d = src.mean(0), dst.mean(0)
    sc, dc = src - mu_s, dst - mu_d
    cov = dc.T @ sc / len(src)
    U, S, Vt = np.linalg.svd(cov)
    d = np.sign(np.linalg.det(U) * np.linalg.det(Vt))
    D = np.diag([1.0, d])
    R = U @ D @ Vt
    var_s = (sc ** 2).sum() / len(src)
    scale = float(np.trace(np.diag(S) @ D) / var_s) if var_s > 0 else 1.0
    t = mu_d - scale * R @ mu_s
    M = np.zeros((2, 3), np.float64)
    M[:, :2] = scale * R
    M[:, 2] = t
    return M


def landmarker():
    if not MODEL.exists():
        MODEL.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve(URL, str(MODEL))
    return mp_vision.FaceLandmarker.create_from_options(
        mp_vision.FaceLandmarkerOptions(
            base_options=mp_python.BaseOptions(model_asset_path=str(MODEL)),
            output_face_blendshapes=False,
            running_mode=mp_vision.RunningMode.VIDEO,
        )
    )


def lm_to_px(face, w: int, h: int) -> np.ndarray | None:
    if not face.face_landmarks:
        return None
    return np.array([[l.x * w, l.y * h] for l in face.face_landmarks[0]])


def scan_video(tracker, path: Path, label: str, step: int, t0: float = 0.0):
    """Все кадры видео: метрики + овал лица. Пропуски детекта не пишем.

    t0 — метка времени в мс, с которой продолжается общий ход: один
    трекер на все видео, его таймстемп обязан расти монотонно.
    """
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise SystemExit(f"видео не открылось: {path}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 24
    rows, ovals, idx = [], [], 0
    t_ms = t0
    misses = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        idx += 1
        t_ms += 1000.0 / fps
        if idx % step:
            continue
        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        res = tracker.detect_for_video(
            mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), int(t_ms)
        )
        p = lm_to_px(res, frame.shape[1], frame.shape[0])
        if p is None:
            misses += 1
            continue
        rows.append({"src": label, "i": idx - 1, **metrics(p)})
        ovals.append(p[OVAL])
    cap.release()
    print(f"  {label}: {len(rows)} кадров с лицом, пропусков {misses}, fps {fps:.2f}")
    return rows, np.array(ovals), fps, t_ms


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--limit", type=int, default=300)
    ap.add_argument("--video", action="append", required=True,
                    help="метка=путь (можно несколько)")
    ap.add_argument("--step", type=int, default=2,
                    help="шаг кандидатов по кадрам источника")
    args = ap.parse_args()

    base_img = imread_b(Path(args.base))
    BH, BW = base_img.shape[:2]
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    tracker = landmarker()
    rgb = cv2.cvtColor(base_img, cv2.COLOR_BGR2RGB)
    base_face = tracker.detect_for_video(
        mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), 0
    )
    base_lm = lm_to_px(base_face, BW, BH)
    if base_lm is None:
        raise SystemExit("на base.jpg лицо не найдено")
    base_oval = base_lm[OVAL]

    all_rows: list[dict] = []
    per_video_ovals: dict[str, np.ndarray] = {}
    per_video_paths: dict[str, Path] = {}
    colors: dict[str, list[float]] = {}
    clock = 0.0
    for spec in args.video:
        label, _, raw = spec.partition("=")
        path = Path(raw)
        rows, ovals, _, clock = scan_video(tracker, path, label, args.step, clock)
        if not rows:
            continue
        M = umeyama(ovals.mean(0), base_oval)
        per_video_ovals[label] = M
        per_video_paths[label] = path
        # контроль выравнивания: маска после аффина должна ложиться на base
        fitted = (M[:, :2] @ ovals.mean(0).T).T + M[:, 2]
        err = float(np.linalg.norm(fitted - base_oval, axis=1).mean())
        print(f"  {label}: аффин к base, средняя ошибка овала {err:.1f} px")
        # цвет лица до отбора — чтобы увидить, если два видео расходятся
        cap = cv2.VideoCapture(str(path))
        samples = []
        want = {r["i"] for r in rows[:: max(1, len(rows) // 40)]}
        cur = 0
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if cur in want:
                warped = cv2.warpAffine(frame, M, (BW, BH))
                samples.append(warped[BH // 4: BH // 2, BW // 4: 3 * BW // 4].mean())
            cur += 1
        cap.release()
        colors[label] = [round(float(np.mean(samples)), 1),
                         round(float(np.std(samples)), 1)]
        all_rows.extend(rows)

    print("  цвет лица (среднее/σ) после выравнивания:", colors)

    if not all_rows:
        raise SystemExit("ни одного кадра с лицом")

    # нормировка отбора: p05..p95 самих кандидатов
    scale = {}
    center = {}
    for d in DIMS:
        v = np.array([r[d] for r in all_rows])
        lo, hi = np.percentile(v, 5), np.percentile(v, 95)
        scale[d] = float(hi - lo) or 1.0
        center[d] = float(np.median(v))

    def z(r: dict) -> np.ndarray:
        return np.array([(r[d] - center[d]) / scale[d] for d in DIMS])

    # дальнейшая точка: жадное покрытие состояний
    zs = [z(r) for r in all_rows]
    chosen = [int(np.argmin([np.linalg.norm(zz - np.median(np.array(zs), 0))
                             for zz in zs]))]
    mind = [float(np.linalg.norm(zs[i] - zs[chosen[0]])) for i in range(len(zs))]
    while len(chosen) < args.limit:
        nxt = int(np.argmax(mind))
        if mind[nxt] <= 1e-9:
            break
        chosen.append(nxt)
        d = np.linalg.norm(np.array(zs) - zs[nxt], axis=1)
        mind = np.minimum(mind, d)
    chosen.sort()  # порядок — хронология источников (для прохода по шкале времени)

    # запись: выровненный кадр, размер base.jpg, webp
    written = 0
    frames = []
    caps = {lab: cv2.VideoCapture(str(p)) for lab, p in per_video_paths.items()}
    last_i = {lab: -1 for lab in caps}
    for n in chosen:
        r = all_rows[n]
        cap = caps[r["src"]]
        # дочитываем до нужного кадра (кадры читаем подряд, без перемотки)
        frame = None
        while last_i[r["src"]] < r["i"]:
            ok, frame = cap.read()
            if not ok:
                break
            last_i[r["src"]] += 1
        if frame is None or last_i[r["src"]] != r["i"]:
            print(f"  !! кадр {r['src']}#{r['i']} не дочитался", file=sys.stderr)
            continue
        warped = cv2.warpAffine(frame, per_video_ovals[r["src"]], (BW, BH))
        name = f"f{written:04d}.webp"
        ok, buf = cv2.imencode(".webp", warped, [cv2.IMWRITE_WEBP_QUALITY, 82])
        if not ok:
            continue
        buf.tofile(str(out / name))
        frames.append({
            "f": name, "src": r["src"], "i": r["i"],
            "v": [round(r[d], 5) for d in DIMS],
        })
        written += 1
    for cap in caps.values():
        cap.release()

    bank = {
        "dims": DIMS,
        "size": [BW, BH],
        "limit": args.limit,
        "center": [center[d] for d in DIMS],
        "scale": [scale[d] for d in DIMS],
        "videos": {lab: p.name for lab, p in per_video_paths.items()},
        "frames": frames,
    }
    (out / "bank.json").write_text(
        json.dumps(bank, ensure_ascii=False), encoding="utf-8"
    )
    total_kb = sum(f.stat().st_size for f in out.glob("*.webp")) // 1024
    print(f"=== банк: {written} кадров, {total_kb} КБ, {out}")
    print("    покрытие по осям (min/med/max отобранных):")
    for j, d in enumerate(DIMS):
        v = [f["v"][j] for f in frames]
        print(f"    {d:6s} {min(v):+.3f} / {np.median(v):+.3f} / {max(v):+.3f}")


if __name__ == "__main__":
    main()
