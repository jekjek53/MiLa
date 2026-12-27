"""Один и тот же замер движения на любом видеоряде: кадры банка, эталонное
видео, запись рига.

    python tools/measure_motion.py <видео | папка с png> [метка] [--every N]
    python tools/measure_motion.py --bank public/bank/mila/bank.json

Метрики — те же функции, что строили банк (bank_build.metrics/DIMS), поэтому
числа сравниваются напрямую: доли ширины лица, open = зазор между губами.
Размах p05..p95 — это ровно то, что в банке нормируется в 1 z, так что по
этой таблице видно, какой амплитуды риг может достичь физически.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request
from pathlib import Path

import cv2
import numpy as np
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision as mp_vision

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bank_build as bb
from bank_build import DIMS, imread_b, metrics

# bank_build точит f.task из AppData (та машина, где строился банк); локально и
# на Linux — путь из tools/landmarks.py.
TASK = Path(os.environ.get("LM_MODEL", "/tmp/f.task"))


def landmarker() -> mp_vision.FaceLandmarker:
    if not TASK.exists():
        TASK.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve(bb.URL, str(TASK))
    return mp_vision.FaceLandmarker.create_from_options(
        mp_vision.FaceLandmarkerOptions(
            base_options=mp_python.BaseOptions(model_asset_path=str(TASK)),
            output_face_blendshapes=False,
            running_mode=mp_vision.RunningMode.IMAGE,
        )
    )


def detect(model, img: np.ndarray) -> np.ndarray | None:
    import mediapipe as mp

    rgb = np.ascontiguousarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    res = model.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb))
    if not res.face_landmarks:
        return None
    h, w = img.shape[:2]
    return np.array([[l.x * w, l.y * h] for l in res.face_landmarks[0]])


def frames(path: Path, every: int):
    if path.is_dir():
        files = sorted(path.glob("*.png")) + sorted(path.glob("*.jpg"))
        yield from (imread_b(f) for i, f in enumerate(files) if i % every == 0)
        return
    cap = cv2.VideoCapture(str(path))
    i = 0
    while True:
        ok, img = cap.read()
        if not ok:
            break
        if i % every == 0:
            yield img
        i += 1
    cap.release()


def run(model, path: Path, label: str, every: int) -> list[dict[str, float]]:
    rows = []
    lost = 0
    for n, img in enumerate(frames(path, every), 1):
        p = detect(model, img)
        if p is None:
            lost += 1
            continue
        rows.append(metrics(p))
        if n % 100 == 0:
            print(f"  ...{n} кадров", file=sys.stderr, flush=True)
    print(f"{label}: размечено {len(rows)}, без лица {lost}", file=sys.stderr, flush=True)
    return rows


def report(label: str, rows: list[dict[str, float]], scale: np.ndarray | None = None) -> None:
    if not rows:
        print(f"{label}: лендмарок нет")
        return
    a = {d: np.array([r[d] for r in rows], float) for d in DIMS}
    print(f"\n=== {label} ({len(rows)} кадров) ===")
    print(f"{'ось':7s} {'p05':>7s} {'медиана':>8s} {'p95':>7s} {'макс':>7s} "
          f"{'p05..p95':>9s}{'1 z эталона':>13s}")
    for i, d in enumerate(DIMS):
        v = a[d]
        lo, md, hi = np.percentile(v, 5), np.percentile(v, 50), np.percentile(v, 95)
        s = f"{scale[i]:13.3f}" if scale is not None else ""
        print(f"{d:7s} {lo:7.3f} {md:8.3f} {hi:7.3f} {v.max():7.3f} {hi - lo:9.3f}{s}")
    o = a["open"]
    print(f"рот: open>0.08 в {(o > 0.08).mean():.1%} кадров, >0.12 в {(o > 0.12).mean():.1%}, "
          f"максимальный зазор {o.max() * 100:.1f}% ширины лица")
    if scale is not None and scale[0]:
        print(f"в z-единицах банка: размах {o.max() / scale[0]:.2f} z "
              f"(p95 {np.percentile(o, 95) / scale[0]:.2f} z)")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("path", nargs="?", default="")
    ap.add_argument("label", nargs="?", default="запись")
    ap.add_argument("--every", type=int, default=1, help="брать каждый N-й кадр")
    ap.add_argument("--bank", default="", help="bank.json вместо видео")
    args = ap.parse_args()

    if args.bank:
        b = json.loads(Path(args.bank).read_text(encoding="utf-8"))
        c = np.array(b["center"], float)
        s = np.array(b["scale"], float)
        v = np.array([f["v"] for f in b["frames"]], float)
        print(f"банк {args.bank}: {len(v)} кадров, оси {b['dims']}")
        report("эталон (кадры банка)", [dict(zip(DIMS, r, strict=True)) for r in v], s)
        z = (v - c) / s
        print(f"  кадров с open z>1: {(z[:, 0] > 1).sum()}, z>1.25: {(z[:, 0] > 1.25).sum()}, "
              f"макс z {z[:, 0].max():.2f}")
        return

    if not args.path:
        ap.error("нужен путь к видео/папке или --bank")
    model = landmarker()
    rows = run(model, Path(args.path), args.label, args.every)
    scale = None
    bank = Path("public/bank/mila/bank.json")
    if bank.exists():
        scale = np.array(json.loads(bank.read_text(encoding="utf-8"))["scale"], float)
    report(args.label, rows, scale)


if __name__ == "__main__":
    main()
