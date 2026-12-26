"""Универсальная сборка mesh-рига из фотографий лица.

    python3 tools/build_face_rig.py tools/robot src/assets/mila

Вход: каталог кадров персонажа с `lm.json`/`lmz.json` (делает `landmarks.py`).
Выход: `rig.json` и шесть картинок в порядке, которого требует `RigBundle`
(`base, aa, blink, eyes, mouth, teeth`).

Отличие от `build_rig.py` (Вера): здесь нет ни одной пиксельной константы,
выведенной под конкретное лицо. Всё считается из лендмарок, поэтому второй
персонаж — это таблица поз и запуск скрипта, а не неделя ручной подгонки.

  * сетка — 468 точек лица + решётка вне овала, триангуляция по *раскрытому*
    рту, чтобы губы расходились без выворачивания треугольников;
  * **цели выражений — остаток между кадром и `base`** после жёсткой посадки по
    кости, разлитый на соседние вершины гауссовым ядром: один снятый кадр =
    одна цель, ничего не додумывается чужой позой;
  * `blinkL`/`blinkR` — один кадр `blink`, поделённый по центрам глаз;
  * `pucker`/`press`/`upperLip`/`wide` снятых кадров нет — они выведены
    геометрией кольца губ и помечены ниже как «геометрия»;
  * кропы, эллипсы век и рта, центр поворота головы, граница глаз — оттуда же.

Кадры, которых нет, просто не участвуют: `FaceRig` берёт список каналов из
`rig.targets`, а `expressions.MOODS` молча игнорирует отсутствующие.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import cv2
import numpy as np
from scipy.spatial import Delaunay

# --- кантуры MediaPipe ---
OVAL = [
    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379,
    378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127,
    162, 21, 54, 103, 67, 109,
]
# единственное, что не двигается ни на одном выражении: нос, верх овала, лоб
RIGID = [1, 2, 3, 4, 5, 6, 195, 197, 10, 127, 162, 21, 54, 103, 67, 109, 454, 323, 361, 288]
# Кантуры взяты из build_rig.py (Вера) — там они проверены рендером. Порядок
# важен: это замкнутые кольца, и лишний индекс превращает полигон в «звезду»
# (первая версия брала для нижнего кантура губ 10 — это лоб, и пластина рта
# перекрывала половину лица).
LID_UP_L = [246, 161, 160, 159, 158, 157, 173]
LID_LO_L = [7, 163, 144, 145, 153, 154, 155]
LID_UP_R = [466, 388, 387, 386, 385, 384, 398]
LID_LO_R = [249, 390, 373, 374, 380, 381, 382]
LIP_UP = [191, 80, 81, 82, 13, 312, 311, 310, 415]
LIP_LO = [95, 88, 178, 87, 14, 317, 402, 318, 324]
BROW = [70, 65, 55, 52, 46, 45, 300, 295, 285, 282, 276, 275]
JAW = [152, 176, 149, 150, 136, 172, 58, 132, 93, 134, 361, 323]
CHEEK = [50, 101, 205, 425, 116, 345]
EYE_L = [33] + LID_UP_L + [133] + LID_LO_L[::-1]
EYE_R = [263] + LID_UP_R + [362] + LID_LO_R[::-1]
LIP_RING = [78] + LIP_UP + [308] + LIP_LO[::-1]
# внешний кантур губ — только для кропа пластины; за треугольники отвечает LIP_RING
LIPS_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146]

# снятый кадр -> цель рига; имена каналов совпадают с expressions.ts
# кадр → канал. Имя файла = ключ в tools/<персонаж>/ (png + строка в lm.json).
# Кадр опционален: если его нет, канал собирается геометрией (см. ниже), но в
# BUILD.md он честно помечается как «не кадр». 16 кадров — спека EXPRESS-SHOTS.md.
POSE_TARGETS = {
    "aa": "open", "smile": "smile", "surprise": "browUp", "concern": "browInner", "open": "openSoft",
    "pucker": "pucker", "press": "press", "ee": "wide", "browdown": "browDown",
    "squint": "squint", "lidup": "lidUp", "fv": "upperLip", "smirk": "smirk",
}
REQUIRED = ("open", "blinkL", "blinkR")

# Клетки LUT рта: (имя, кадр-фото, цель, чьим смещением сдвигаем UV при выборке).
# rest — сама база: её клетка нужна, чтобы в покое LUT смешивался в ноль без
# скачка. Кадр не снят — клетка выпадает (см. states в rig.json).
LUT_STATES = [
    ("rest", None, None), ("smile", "smile", "smile"), ("ee", "ee", "wide"),
    ("open", "open", "openSoft"), ("aa", "aa", "open"), ("pucker", "pucker", "pucker"),
    ("press", "press", "press"), ("fv", "fv", "upperLip"), ("smirk", "smirk", "smirk"),
]
STEP = 30  # шаг решётки фона, px


def ss(x, e0, e1):
    t = np.clip((np.asarray(x, float) - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def gauss(points, center, rx, ry):
    return np.exp(-0.5 * (((points[:, 0] - center[0]) / rx) ** 2 + ((points[:, 1] - center[1]) / ry) ** 2))


def spread(grid, anchors, deltas, radius=22.0, falloff=55.0):
    """Сдвиг точек фона: среднее ближайших якорей, затухающее с расстоянием."""
    D = np.linalg.norm(grid[:, None] - anchors[None], axis=2)
    w = np.exp(-(D / radius)) + 1e-12
    return ((w @ deltas) / w.sum(1, keepdims=True)) * np.exp(-((D.min(1) / falloff) ** 2))[:, None]


def eye_contours(pts):
    out = {}
    for side, ring_idx in (("L", EYE_L), ("R", EYE_R)):
        ring = pts[ring_idx]
        out[side] = {
            "ring": ring,
            "center": ring.mean(0),
            "rx": max(4.0, (ring[:, 0].max() - ring[:, 0].min()) / 2),
            "ry": max(2.0, (ring[:, 1].max() - ring[:, 1].min()) / 2),
        }
    return out


# cv2.imread/imwrite на Windows отдают путь в ANSI-кодировке и молча
# возвращают None на кириллице — читаем и пишем через bytes.
def imread(path):
    try:
        data = np.fromfile(str(path), dtype=np.uint8)
    except OSError:
        return None
    return cv2.imdecode(data, cv2.IMREAD_COLOR)


def imwrite(path, img, params=()):
    ok, buf = cv2.imencode(Path(path).suffix, img, params)
    if ok:
        buf.tofile(str(path))
    return ok


def build(root: Path, out: Path) -> int:
    lm = {k: np.array(v, float) for k, v in json.loads((root / "lm.json").read_text()).items()}
    depth = np.array(json.loads((root / "lmz.json").read_text()), float)
    if "base" not in lm:
        print(f"в {root / 'lm.json'} нет base")
        return 2
    B = imread(str(root / "base.png"))
    if B is None:
        print(f"не читается {root / 'base.png'}")
        return 2
    H, W = B.shape[:2]
    base = lm["base"][:468]

    # --- кадры приводятся в систему координат base ---
    poses = {"base": (B, lm["base"])}  # 478 точек: 468 лица + радужки
    for name, pts in lm.items():
        if name == "base":
            continue
        img = imread(str(root / f"{name}.png"))
        if img is None:
            print(f"  пропуск {name}: кадр не читается")
            continue
        m, _ = cv2.estimateAffinePartial2D(pts[:468][RIGID].astype(np.float32), base[RIGID].astype(np.float32), ransacReprojThreshold=4)
        if m is None:
            print(f"  пропуск {name}: кадр не совмещается с base")
            continue
        warped = cv2.warpAffine(img, m, (W, H), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        poses[name] = (warped, pts @ m[:, :2].T + m[:, 2])
    for src in list(POSE_TARGETS):
        if src not in poses:
            print(f"  нет кадра {src} — цель {POSE_TARGETS[src]} не будет")

    b = base.copy()
    g = cv2.GaussianBlur(cv2.cvtColor(B, cv2.COLOR_BGR2GRAY), (0, 0), 1.2).astype(float)
    E = eye_contours(b)
    mouth_c = np.vstack([b[61], b[291], b[13], b[14], b[17]]).mean(0)
    mouth_rx = max(10.0, float(b[291, 0] - b[61, 0]) / 2)

    # --- шов: истинная линия смыкания губ (самая тёмная строка над ней) ---
    xs = np.linspace(b[61, 0], b[291, 0], len(LIP_UP))
    line = []
    for x in xs:
        col = np.arange(max(0, int(b[13, 1] - 8)), min(H, int(b[13, 1] + 10)))
        # int() здесь обязателен: np.argmin возвращает numpy-integer, который
        # json.dumps не принимает, хотя ruff (RUF046) считает его «уже целым»
        line.append(col[int(np.argmin(g[col, int(round(x))] + 0.6 * np.abs(col - b[13, 1] + 1)))])  # noqa: RUF046
    line = np.convolve(np.pad(line, 1, mode="edge"), [0.25, 0.5, 0.25], "valid")
    for i, (u, l) in enumerate(zip(LIP_UP, LIP_LO)):
        b[u] = b[l] = (b[u][0], line[i])

    # --- сетка ---
    aa_pts = poses["aa"][1][:468] if "aa" in poses else b
    hull = cv2.convexHull(np.vstack([b[OVAL], b[OVAL] + (aa_pts - base)[OVAL]]).astype(np.float32))
    grid = np.array(
        [
            [x, y]
            for y in np.arange(0, H + 1, STEP)
            for x in np.linspace(0, W, 31)
            if cv2.pointPolygonTest(hull, (float(x), float(y)), True) < -13
        ],
        float,
    )
    n0 = 468
    V = np.vstack([b, grid])
    N = len(V)
    oval_pts = b[OVAL]

    def pose_target(name, ramp=None):
        """Остаток кадра относительно base + та же волна на фоне."""
        pts = poses[name][1][:468] - b
        if ramp is not None:
            pts = pts * ramp[:n0, None]
        return np.vstack([pts, spread(grid, oval_pts, pts[OVAL])])

    T = {}
    jaw_ramp = np.clip(ss(V[:, 1], b[0, 1] - 14, b[0, 1] + 18), 0, 1)
    if "aa" in poses:
        T["open"] = pose_target("aa", jaw_ramp)
    if "blink" in poses:
        d = pose_target("blink")
        wl = gauss(V, E["L"]["center"], E["L"]["rx"] * 1.8, E["L"]["ry"] * 3.2)
        wr = gauss(V, E["R"]["center"], E["R"]["rx"] * 1.8, E["R"]["ry"] * 3.2)
        T["blinkL"] = np.vstack([d[:n0] * wl[:n0, None], grid * 0])
        T["blinkR"] = np.vstack([d[:n0] * wr[:n0, None], grid * 0])
        T["_wl"], T["_wr"] = wl, wr
    if "open" in poses:
        T["openSoft"] = pose_target("open", jaw_ramp)
    for src, chan in POSE_TARGETS.items():
        if src in ("aa", "open") or chan in T or src not in poses:
            continue
        T[chan] = pose_target(src)

    # Остаток кадра двигает всё, что сдвинулось вместе с кожей, — включая
    # линию роста волос. Для бровей это видно как второй контур над бровью:
    # кожа лба уезжает вверх, а волосами двигать нечем. Гасим цель над бровью
    # и подрезаем пик, чтобы канал оставался узнаваемым, но не растягивал лоб.
    brow_top = float(np.mean([b[BROW].mean(0)[1], b[10, 1]]))

    def calm_forehead(vec, limit=14.0):
        ramp = np.where(V[:, 1] < brow_top, 0.35, 1.0)
        out = vec * ramp[:, None]
        mag = np.hypot(out[:, 0], out[:, 1])
        return out * np.minimum(1.0, limit / np.maximum(mag, 1e-6))[:, None]

    for chan in ("browUp", "browInner", "browDown", "lidUp", "squint"):
        if chan in T:
            T[chan] = calm_forehead(T[chan], 14.0 if chan.startswith("brow") else 10.0)

    # каналы, собранные из фотографий (для BUILD.md): POSE_TARGETS + пары век
    FROM_FRAMES = {POSE_TARGETS[src] for src in poses if src in POSE_TARGETS} | ({"blinkL", "blinkR"} if "blink" in poses else set())

    # --- производные каналы ---
    if "surprise" in poses and "browUp" in T:
        s = pose_target("surprise")
        w = np.clip(gauss(V, E["L"]["center"], E["L"]["rx"] * 2.4, E["L"]["ry"] * 3.4), 0, 1) + np.clip(
            gauss(V, E["R"]["center"], E["R"]["rx"] * 2.4, E["R"]["ry"] * 3.4), 0, 1
        )
        if "lidup" not in poses:
            T["lidUp"] = np.vstack([s[:n0] * np.clip(w[:n0], 0, 1)[:, None], grid * 0])
        if "browdown" not in poses:
            T["browDown"] = -0.85 * T["browUp"]
        # прищур без кадра: нижнее веко вверх, верхнее чуть вниз — кантурами
        # век этого же лица: центр нижнего века = середина кантура, амплитуда —
        # от высоты глазной щели. С кадром «squint» эта ветка не нужна.
        if "squint" not in poses:
            sq = np.zeros((N, 2))
            for side in ("L", "R"):
                lid = b[LID_LO_L if side == "L" else LID_LO_R]
                h = max(3.0, E[side]["ry"] * 2.0)
                sq[:n0] += gauss(V[:n0], lid.mean(0), E[side]["rx"] * 1.5, h)[:, None] * np.array([0.0, -5.0])
                sq[:n0] += gauss(V[:n0], E[side]["center"], E[side]["rx"] * 1.5, h * 1.4)[:, None] * np.array([0.0, 2.4])
            T["squint"] = sq
    if "smile" in T:
        T["frown"] = np.c_[T["smile"][:, 0] * -0.5, T["smile"][:, 1] * -0.9]
        if "ee" not in poses:
            T["wide"] = np.c_[T["smile"][:, 0] * 0.7, np.zeros(N)]
    # геометрия, не кадр: кольцо губ стягивается к центру
    r = np.hypot((V[:, 0] - mouth_c[0]) / (mouth_rx * 1.25), (V[:, 1] - mouth_c[1]) / (mouth_rx * 0.62))
    if "pucker" not in poses:
        T["pucker"] = (1 - ss(r, 0.75, 1.6))[:, None] * np.c_[(V[:, 0] - mouth_c[0]) * -0.4, (V[:, 1] - mouth_c[1]) * 0.08]
    # сжатые губы: кольцо подтягивается к линии смыкания. В покое губы уже
    # сомкнуты, поэтому брать расстояние до шва бессмысленно (цель выходит
    # нулевой) — толкаем верхнюю губу вниз, нижнюю вверх на фиксированную силу.
    press = np.zeros((N, 2))
    cu = b[LIP_UP].mean(0)
    cl = b[LIP_LO].mean(0)
    press[:n0] += gauss(V[:n0], cu, mouth_rx * 0.9, 12.0)[:, None] * np.array([0.0, 5.5])
    press[:n0] += gauss(V[:n0], cl, mouth_rx * 0.9, 12.0)[:, None] * np.array([0.0, -5.5])
    # углы губ слегка внутрь — иначе «сжатие» читается только по центру
    for corner in (61, 291):
        press[:n0] += gauss(V[:n0], b[corner], 22.0, 16.0)[:, None] * np.array([(mouth_c[0] - b[corner][0]) * 0.05, 0.0])
    if "press" not in poses:
        T["press"] = press
    if "fv" not in poses:
        T["upperLip"] = -6.0 * gauss(V, (mouth_c[0], b[13, 1]), mouth_rx * 0.6, 12.0)[:, None] * np.c_[np.zeros(N), np.ones(N)]

    # --- фон не едет от мимики (кроме рта: там движение и есть) ---
    inHead = np.concatenate([np.ones(n0), np.exp(-(np.linalg.norm(grid[:, None] - b[None], axis=2).min(1) / 40) ** 2)])[:, None]
    for n in list(T):
        if n not in ("open", "_wl", "_wr"):
            T[n] = T[n] * inHead
    wl, wr = T.pop("_wl"), T.pop("_wr")

    missing = [n for n in REQUIRED if n not in T]
    if missing:
        print(f"нет обязательных целей {missing} — без этих кадров риг не собирается")
        return 1

    # --- маски пластин ---
    mw = np.hypot((V[:, 0] - mouth_c[0]) / (mouth_rx * 1.25), np.where(V[:, 1] < mouth_c[1], (V[:, 1] - mouth_c[1]) / (mouth_rx * 0.85), (V[:, 1] - mouth_c[1]) / (mouth_rx * 1.15)))
    wA = 1 - ss(mw, 0.85, 1.35)
    wK = np.maximum(wl, wr)

    # Кроп пластины обязан покрывать всё, куда смотрят UV этой пластины:
    # за крапом текстура берётся с края (CLAMP_TO_EDGE), а край — тёмная
    # заполнитель полости рта. Поэтому рамка считается по uv, а не по кантуру.
    def box_of(mask_sel, points, pad=6, fallback=None):
        q = points[mask_sel]
        if len(q) == 0:
            return list(fallback)
        return [
            int(max(0, q[:, 0].min() - pad)),
            int(max(0, q[:, 1].min() - pad)),
            int(min(W, q[:, 0].max() + pad)),
            int(min(H, q[:, 1].max() + pad)),
        ]

    uv_a = V + T["open"]
    uv_k = V + np.maximum(T["blinkL"], T["blinkR"])

    # --- глубина ---
    z0 = depth[:468] * W
    zo = np.array([z0[OVAL][int(np.argmin(np.linalg.norm(oval_pts - p, axis=1)))] for p in grid])
    zc = np.concatenate([z0, zo])
    zc = np.where(zc > 20, 20 + 30 * np.tanh((zc - 20) / 30), zc)
    DD = np.linalg.norm(V[:, None] - V[None], axis=2)
    KK = np.exp(-((DD / 34) ** 2))
    # keepdims здесь ловушка: (N,) / (N,1) разворачивается в (N,N), и rig.json
    # вырастает до 12 МБ вместо 20 КБ
    zs = (KK @ zc) / KK.sum(1)
    near_oval = np.linalg.norm(V[:, None] - oval_pts[None], axis=2).min(1)
    mixz = np.exp(-((near_oval / 45) ** 2))
    mixz[n0:] = 1
    zc = zc * (1 - mixz) + zs * mixz

    # --- голова и тело ---
    top_y, chin_y = float(b[10, 1]), float(b[152, 1])
    # 234 — правый край овала в пиксельных координатах, поэтому модуль
    face_w = abs(float(b[234, 0] - b[454, 0]))
    hcy = (top_y + chin_y) / 2
    hr = np.hypot((V[:, 0] - mouth_c[0]) / (face_w * 0.8), np.where(V[:, 1] < hcy, (V[:, 1] - hcy) / (face_w * 1.0), (V[:, 1] - hcy) / (face_w * 0.92)))
    wHead = (1 - ss(hr, 0.78, 1.38)) * (1 - 0.85 * ss(V[:, 1], chin_y + face_w * 0.5, chin_y + face_w * 1.15))
    wHead *= ss(V[:, 0], 0, W * 0.06) * (1 - ss(V[:, 0], W * 0.94, W))
    wBody = ss(V[:, 1], chin_y + face_w * 0.4, chin_y + face_w * 1.0)

    # --- триангуляция ---
    P = V + T["open"]
    tri = Delaunay(P).simplices
    cen = P[tri].mean(1)

    def in_ring(ring_pts):
        poly = ring_pts.astype(np.float32)
        return np.array([cv2.pointPolygonTest(poly, (float(x), float(y)), False) > 0 for x, y in cen])

    mouth_tri = in_ring(P[LIP_RING])
    eyes_tri = in_ring(P[EYE_L]) | in_ring(P[EYE_R])
    skin = tri[~(mouth_tri | eyes_tri)]

    # --- пластина глаз ---
    band = np.vstack([E["L"]["ring"], E["R"]["ring"]])
    ex0, ey0 = np.maximum(band.min(0) - [16, 14], 0).astype(int)
    ex1, ey1 = np.minimum(band.max(0) + [16, 18], [W, H]).astype(int)
    eyes_img = B[ey0:ey1, ex0:ex1].copy()
    soft = np.ones((*eyes_img.shape[:2], 1), float)
    ys, xs2 = np.mgrid[ey0:ey1, ex0:ex1]
    for side in ("L", "R"):
        c = E[side]["center"] - np.array([ex0, ey0])
        near = np.exp(-0.5 * (((xs2 - c[0]) / (E[side]["rx"] * 2.0)) ** 2))
        depth_line = np.clip((ys - (c[1] - E[side]["ry"] * 1.2)) / (E[side]["ry"] * 2.4), 0, 1)
        soft *= 1 - 0.16 * near[..., None] * (1 - depth_line[..., None])
    eyes_img = np.clip(eyes_img * soft, 0, 255).astype(np.uint8)

    # --- пластина рта: фотография полости из кадра aa ---
    # раньше здесь собиралась синтетика: «зубы» как светлые колонки внутри
    # кантура (teeth[top:bottom, x] = 255), а полость заливалась медианой тёмных
    # пикселей. На наших кадрах это давало пластину с ~4% альфы и 0% светлых
    # пикселей и mouth.jpg со средней яркостью 4.4 — то есть чёрный рот.
    # LIP_RING в кадре aa — настоящая граница полости (растяжение 52 px у Милы,
    # 59 px у Веры), а кадр приведён в систему base аффинной подгонкой, так что
    # фотография ложится на mesh ровно туда, где шейдер её и рисует.
    A, apts = poses["aa"]
    mring = apts[LIP_RING]
    span = np.vstack([apts[LIPS_OUTER], b[LIPS_OUTER]])
    m0, m1 = np.maximum(span.min(0) - [30, 20], 0).astype(int)
    m2, m3 = np.minimum(span.max(0) + [30, 28], [W, H]).astype(int)
    mm = np.zeros((H, W), np.uint8)
    cv2.fillPoly(mm, [np.round(mring).astype(np.int32)], 255)
    mm = cv2.erode(mm, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
    # край смягается на 1.8 px: с бинарной альфой по кантру губ читается «вырез»
    a = (cv2.GaussianBlur(mm, (0, 0), 1.8).astype(np.float32) / 255.0)[..., None]
    f32 = A.astype(np.float32)
    base32 = B.astype(np.float32)  # не skin! это имя — массив индексов треугольников кожи
    # полость снята вчетверо темнее лица, а шейдер ещё и множит пластину;
    # гамма 0.62 поднимает тени, не выбивая зубы (200 -> 222)
    cav = np.clip(np.power(np.clip(f32 / 255.0, 0.0, 1.0), 0.62) * 255.0, 0.0, 255.0)
    # «пол» под пластиной — та же фотография, но с тёплой тенью зева вместо
    # черноты: при малом открытии виден именно он, и чёрным он быть не должен
    warm = np.array([26.0, 20.0, 44.0], np.float32)  # BGR
    floor = np.clip(0.55 * f32 + 0.45 * warm, 0.0, 255.0)
    # вне кантура — кожа с base: полуоткрытый mesh доезжает до линии смыкания
    # губ, и там должны быть губы, а не фотография раскрытого рта
    plate = np.clip(cav * a + base32 * (1.0 - a), 0.0, 255.0).astype(np.uint8)
    low = np.clip(floor * a + base32 * (1.0 - a), 0.0, 255.0).astype(np.uint8)
    teeth = np.dstack([plate, np.clip(a[..., 0] * 255.0, 0.0, 255.0).astype(np.uint8)])

    out.mkdir(parents=True, exist_ok=True)
    mouth_box = box_of(wA > 0.05, uv_a, 8, [m0, m1, m2, m3])
    mouth_box = [min(mouth_box[0], m0), min(mouth_box[1], m1), max(mouth_box[2], m2), max(mouth_box[3], m3)]
    blink_box = box_of(wK > 0.05, uv_k, 8, [ex0, ey0, ex1, ey1])
    m0, m1, m2, m3 = mouth_box
    bx0, by0, bx1, by1 = blink_box
    # --- LUT рта: сетка 3x3 настоящих фотографий состояний губ ---
    # Клетка state кропается из выровненного по кости кадра общим боксом, а
    # сэмплируется шейдером по UV, смещённому целью state: фото губ лежат там,
    # куда mesh уехал в этом состоянии.
    lut_src = {n: (f, t) for n, f, t in LUT_STATES}
    lut_names = []
    lut_uvs = {}
    for n, f, t in LUT_STATES:
        if f is not None and f not in poses:
            continue
        if t is not None and t not in T:
            continue
        lut_names.append(n)
        lut_uvs[n] = V.copy() if t is None else V + T[t]
    lut_box = None
    for n in lut_names:
        bx = box_of(wA > 0.05, lut_uvs[n], 8, [m0, m1, m2, m3])
        lut_box = bx if lut_box is None else [min(lut_box[0], bx[0]), min(lut_box[1], bx[1]), max(lut_box[2], bx[2]), max(lut_box[3], bx[3])]
    lut_box = [int(lut_box[0]), int(lut_box[1]), int(lut_box[2]), int(lut_box[3])]
    lx0, ly0, lx1, ly1 = lut_box
    cw, ch = lx1 - lx0, ly1 - ly0
    grid = np.zeros((ch * 3, cw * 3, 3), np.uint8)
    for i, n in enumerate(lut_names):
        f = lut_src[n][0]
        img = B if f is None else poses[f][0]
        x, y = (i % 3) * cw, (i // 3) * ch
        grid[y : y + ch, x : x + cw] = img[ly0:ly1, lx0:lx1]
    imwrite(str(out / "lut.jpg"), grid, [cv2.IMWRITE_JPEG_QUALITY, 92])

    crop = {"aa": mouth_box, "blink": blink_box, "eyes": [int(ex0), int(ey0), int(ex1), int(ey1)], "mouth": mouth_box}
    q = [cv2.IMWRITE_JPEG_QUALITY, 95]
    imwrite(str(out / "base.jpg"), B, [cv2.IMWRITE_JPEG_QUALITY, 93])
    imwrite(str(out / "aa.jpg"), A[m1:m3, m0:m2], q)
    if "blink" in poses:
        imwrite(str(out / "blink.jpg"), poses["blink"][0][by0:by1, bx0:bx1], q)
    imwrite(str(out / "eyes.jpg"), eyes_img, q)
    imwrite(str(out / "mouth.jpg"), low[m1:m3, m0:m2], q)
    imwrite(str(out / "teeth.png"), teeth[m1:m3, m0:m2])

    R = lambda x, n=1: np.round(np.asarray(x, float).ravel(), n).tolist()
    rig = {
        "size": [W, H],
        "crop": crop,
        "count": N,
        "pos": R(V),
        "uvA": R(V + T["open"]),
        "uvK": R(V + np.maximum(T["blinkL"], T["blinkR"])),
        "z": R(zc, 0),
        "wA": R(wA, 3),
        "wK": R(wK, 3),
        "wHead": R(wHead, 3),
        "wBody": R(wBody, 3),
        "iris": [R(poses["base"][1][468]), R(poses["base"][1][473])],
        "targets": {n: R(t, 2) for n, t in T.items()},
        "skin": skin.ravel().tolist(),
        "eyes": tri[eyes_tri].ravel().tolist(),
        "mouth": tri[mouth_tri].ravel().tolist(),
        "lut": {
            "states": lut_names,
            # cell[s] фоткается из кадра state, но сэмплируется по V + T[uvTargets[s]];
            # пустая строка = без смещения (rest)
            "uvTargets": [lut_src[n][1] or "" for n in lut_names],
            "cell": [cw, ch],
            "box": lut_box,
            "grid": [3, 3],
        },
    }

    (out / "rig.json").write_text(json.dumps(rig, separators=(",", ":")))
    # write_text без encoding на Windows пишет ANSI — markdown ломается на Linux
    (out / "BUILD.md").write_text(
        f"""# {out.name}: как это собрано

`python3 tools/build_face_rig.py tools/{root.name} src/assets/{out.name}`

Кадров: {len(poses)} ({', '.join(sorted(poses))}). Целей: {len(T)} — {', '.join(sorted(T))}.
Снято и потому достоверно: {', '.join(sorted(FROM_FRAMES)) or '—'}.
Выведено геометрией (кадра нет): {', '.join(sorted(set(T) - FROM_FRAMES)) or '—'}.
""",
    )
    print(f"вершин {N}; треугольники: кожа {len(skin)}, глаза {len(tri[eyes_tri])}, рот {len(tri[mouth_tri])}")
    print(f"цели ({len(T)}): {', '.join(sorted(T))}")
    print(f"pivot [{round(mouth_c[0])}, {round(chin_y + face_w * 0.42)}], eyeSplit {round((E['L']['center'][0] + E['R']['center'][0]) / 2)}")
    for name in ("base", "aa", "blink", "eyes", "mouth", "teeth", "lut"):
        p = out / (name + (".png" if name == "teeth" else ".jpg"))
        print(f"  {p.name}: {p.stat().st_size // 1024} КБ" if p.exists() else f"  {p.name}: НЕТ")
    return 0


if __name__ == "__main__":
    args = sys.argv[1:]
    sys.exit(build(Path(args[0]) if args else Path("tools/robot"), Path(args[1]) if len(args) > 1 else Path("src/assets/mila")))
