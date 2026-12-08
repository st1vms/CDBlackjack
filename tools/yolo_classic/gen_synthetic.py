#!/usr/bin/env python3
"""
gen_synthetic.py — Generate a photorealistic Classic 7-Seat YOLO dataset bootstrapped from your
already-collected real card glyph/pip crops (data/scanner/classic/dataset.json + patches/*.png)
plus any real Tab 2 exported frames (data/scanner/classic/yolo_frames/).

Why real-glyph card synthesis beats raw patch pasting:
  Raw Classic 7 patches often contain fragments of neighboring piled cards or residual perspective
  shear. Extracting the verified cyan `rankBox` and orange `suitBox` crops from your 260 real
  samples (undoing 180° inversion via rankInverted/suitInverted) lets us render 100% clean,
  real-font Play Lounge 4-corner cards (Rank TL, Suit TR, grey center barcode, Suit 180° BL,
  Rank 180° BR) at exact 7-seat arc angles & dealer upright geometry — with ZERO foreign card
  bleed, ZERO ragged borders, and strict visibility verification (every labeled card is guaranteed
  to expose at least one readable Rank AND one readable Suit!).

Supports three training modes matching static/scanner_onnx_worker.js:
  - box-52     (default, recommended): tight visible exposed card/strip boxes (52 cards + card_back)
  - corner-52  : exposed full-width top/bottom index strips on seats & left strip on dealer
  - box-hybrid : 2-class universal detector (0=card, 1=card_back) for in-browser classifier

All outputs are written strictly inside tools/yolo_classic/dataset_out/.
"""

import argparse
import json
import math
import random
import shutil
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np

# Exact Roboflow / Ultralytics alphabetical 52-card order matching DEFAULT_YOLO_52_CLASSES in scanner_model.js
YOLO_52_CLASSES: List[str] = [
    f"{r}{s}"
    for r in ["10", "2", "3", "4", "5", "6", "7", "8", "9", "A", "J", "K", "Q"]
    for s in ["C", "D", "H", "S"]
]
CLASS_TO_ID: Dict[str, int] = {name: i for i, name in enumerate(YOLO_52_CLASSES)}


def get_class_list(mode: str) -> List[str]:
    if mode in ("box-hybrid", "obb-hybrid"):
        return ["card", "card_back"]
    return YOLO_52_CLASSES + ["card_back"]


def extract_clean_ink_sprite(
    patch_bgr: np.ndarray,
    norm_box: dict,
    is_red: bool,
    invert_180: bool,
    is_ten: bool = False,
) -> Optional[Tuple[np.ndarray, np.ndarray]]:
    """
    Crop a real rankBox or suitBox from a labeled patch, un-rotate 180° if inverted,
    strip card-border dark shadow lines and neighbor card fragments via connected-component
    filtering, separate crisp foreground ink from white paper / felt, and return (tight_bgr, tight_alpha_0_1).
    """
    H, W = patch_bgr.shape[:2]
    x0 = max(0, int(round(norm_box["x"] * W)))
    y0 = max(0, int(round(norm_box["y"] * H)))
    x1 = min(W, int(round((norm_box["x"] + norm_box["w"]) * W)))
    y1 = min(H, int(round((norm_box["y"] + norm_box["h"]) * H)))
    if (x1 - x0) < 5 or (y1 - y0) < 5:
        return None
    crop = patch_bgr[y0:y1, x0:x1].copy()
    if invert_180:
        crop = cv2.rotate(crop, cv2.ROTATE_180)
    ch, cw = crop.shape[:2]

    b = crop[:, :, 0].astype(np.float32)
    g = crop[:, :, 1].astype(np.float32)
    r = crop[:, :, 2].astype(np.float32)
    lum = 0.114 * b + 0.587 * g + 0.299 * r
    max_gb = np.maximum(g, b)
    redness = r - max_gb
    is_felt = (g > r + 8.0) & (g > b + 6.0) & (lum < 180.0)

    # Estimate local paper luminance inside this glyph box (85th percentile of bright non-felt pixels)
    paper_cands = lum[(~is_felt) & (lum >= 150.0) & (redness < 22.0)]
    paper_lum = float(np.percentile(paper_cands, 85)) if paper_cands.size >= 8 else 225.0

    if is_red:
        # Soft anti-aliased alpha for crimson red strokes (captures dark-red 4:2:0 cores + bright red edges)
        red_alpha = np.clip((redness - 16.0) / 52.0, 0.0, 1.0)
        dark_red_core = np.clip((paper_lum - 30.0 - lum) / 75.0, 0.0, 1.0) * np.clip((redness - 9.0) / 22.0, 0.0, 1.0)
        alpha = np.maximum(red_alpha, dark_red_core)
        alpha[is_felt] = 0.0
        # Reject crops heavily contaminated with neutral dark black ink
        blk_leak = ((lum < paper_lum - 95.0) & (redness < 10.0) & (~is_felt)).sum()
        if blk_leak > max(12, int(ch * cw * 0.12)):
            return None
    else:
        # Soft anti-aliased alpha for jet-black strokes (ignoring any crimson red bleed or green felt)
        alpha = np.clip((paper_lum - 36.0 - lum) / 92.0, 0.0, 1.0)
        alpha[redness >= 22.0] = 0.0
        alpha[is_felt] = 0.0

    # Connected-component cleanup: strip thin dark border shadow lines & stray neighbor fragments
    fg = (alpha >= 0.28).astype(np.uint8)
    n_cc, labels, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
    if n_cc <= 1:
        return None
    areas = []
    for cid in range(1, n_cc):
        cx, cy, ccw, cch, ca = stats[cid]
        top_bot_bar = (cy <= 1 or cy + cch >= ch - 1) and cch <= max(3, int(ch * 0.22)) and ccw >= cch * 2.0
        left_right_bar = (cx <= 1 or cx + ccw >= cw - 1) and ccw <= max(3, int(cw * 0.22)) and cch >= ccw * 2.0
        if top_bot_bar or left_right_bar:
            continue
        areas.append((int(ca), cid))
    if not areas:
        return None
    areas.sort(reverse=True)
    max_ca = areas[0][0]
    if max_ca < 10:
        return None

    keep = np.zeros(n_cc, dtype=bool)
    min_rel = 0.14 if is_ten else 0.32
    for ca, cid in areas:
        if ca >= max_ca * min_rel:
            if not is_ten and cid != areas[0][1]:
                continue
            keep[cid] = True
    keep_mask = keep[labels].astype(np.uint8)
    halo = cv2.dilate(keep_mask, np.ones((3, 3), np.uint8), iterations=1)
    alpha = alpha * halo.astype(np.float32)

    ys, xs = np.where(alpha >= 0.28)
    if ys.size < 10:
        return None
    ty0, ty1 = max(0, int(ys.min()) - 1), min(ch, int(ys.max()) + 2)
    tx0, tx1 = max(0, int(xs.min()) - 1), min(cw, int(xs.max()) + 2)
    tight_a = alpha[ty0:ty1, tx0:tx1]
    if tight_a.shape[0] < 4 or tight_a.shape[1] < 4:
        return None
    ink_bgr = np.full((tight_a.shape[0], tight_a.shape[1], 3), (40, 26, 188) if is_red else (28, 28, 30), dtype=np.uint8)
    return ink_bgr, tight_a.astype(np.float32)


def estimate_patch_tilt_deg(patch_bgr: np.ndarray) -> float:
    """Estimate residual tilt angle (in [-45, +45] deg) of a patch's white card body."""
    b = patch_bgr[:, :, 0].astype(np.int16)
    g = patch_bgr[:, :, 1].astype(np.int16)
    r = patch_bgr[:, :, 2].astype(np.int16)
    lum = 0.114 * b + 0.587 * g + 0.299 * r
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    wmask = ((lum >= 155) & ((mx - mn) <= 42) & ~((g > r + 9) & (g > b + 6))).astype(np.uint8) * 255
    cnts, _ = cv2.findContours(wmask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return 0.0
    c = max(cnts, key=cv2.contourArea)
    if cv2.contourArea(c) < 60:
        return 0.0
    (_, _), (_, _), ang = cv2.minAreaRect(c)
    if ang > 45.0:
        ang -= 90.0
    if ang < -45.0:
        ang += 90.0
    return float(ang)


def rotate_sprite_upright(bgr: np.ndarray, alpha: np.ndarray, tilt_deg: float) -> Tuple[np.ndarray, np.ndarray]:
    """Gently counter-rotate a slightly slanted glyph sprite back to 0° upright."""
    if abs(tilt_deg) < 4.0:
        return bgr, alpha
    h, w = bgr.shape[:2]
    diag = int(math.ceil(math.hypot(w, h))) + 4
    M = cv2.getRotationMatrix2D((w * 0.5, h * 0.5), tilt_deg, 1.0)
    M[0, 2] += (diag * 0.5 - w * 0.5)
    M[1, 2] += (diag * 0.5 - h * 0.5)
    rb = cv2.warpAffine(bgr, M, (diag, diag), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    ra = cv2.warpAffine(alpha, M, (diag, diag), flags=cv2.INTER_LINEAR, borderValue=0.0)
    ys, xs = np.where(ra >= 0.28)
    if ys.size < 8:
        return bgr, alpha
    y0, y1 = max(0, int(ys.min()) - 1), min(diag, int(ys.max()) + 2)
    x0, x1 = max(0, int(xs.min()) - 1), min(diag, int(xs.max()) + 2)
    return rb[y0:y1, x0:x1], ra[y0:y1, x0:x1]


def _select_consensus_alphas(
    cands: List[Tuple[np.ndarray, float]],
    size: int,
    cos_thresh: float,
    max_keep: int,
) -> List[np.ndarray]:
    """
    Pick the cleanest upright consensus cluster from candidate glyph alpha masks.
    Anchors the medoid toward dealerFelt & 0°-tilt candidates via weights, automatically
    rejecting mislabeled boxes, upside-down outliers, and slanted outer-seat crops.
    """
    if not cands:
        return []
    if len(cands) == 1:
        return [cands[0][0]]
    vecs = []
    for a, _ in cands:
        r = cv2.resize(a, (size, size), interpolation=cv2.INTER_AREA).reshape(-1).astype(np.float32)
        vecs.append(r / (float(np.linalg.norm(r)) + 1e-6))
    V = np.stack(vecs, axis=0)
    S = V @ V.T
    ws = np.array([c[1] for c in cands], dtype=np.float32)
    k_top = max(2, min(len(cands), max(2, int(math.ceil(len(cands) * 0.5)))))
    scores = []
    for i in range(len(cands)):
        top_idx = np.argsort(S[i])[::-1][:k_top]
        sim_mean = float((S[i, top_idx] * ws[top_idx]).sum() / (ws[top_idx].sum() + 1e-6))
        scores.append(sim_mean * (0.75 + 0.25 * ws[i]))
    medoid = int(np.argmax(scores))
    sims = S[medoid]
    kept: List[np.ndarray] = []
    for idx in np.argsort(sims)[::-1]:
        if len(kept) >= max_keep:
            break
        if float(sims[idx]) >= cos_thresh or len(kept) < 2:
            kept.append(cands[int(idx)][0])
    return kept


def load_real_glyph_library(classic_dir: Path) -> Tuple[
    Dict[Tuple[str, str], List[Tuple[np.ndarray, np.ndarray]]],
    Dict[str, List[Tuple[np.ndarray, np.ndarray]]],
]:
    """
    Build clean upright real Play Lounge glyph banks from data/scanner/classic/dataset.json:
      - Pools red & black samples per rank (identical Play Lounge font, tinted accurately
        at render time) so every rank has abundant dead-upright dealerFelt / center-seat crops.
      - Runs consensus medoid filtering to automatically reject mislabeled boxes, upside-down
        crops, and tilted outer-seat fragments.
    """
    ds_path = classic_dir / "dataset.json"
    patch_dir = classic_dir / "patches"
    if not ds_path.is_file():
        raise FileNotFoundError(f"Dataset not found: {ds_path}")

    data = json.loads(ds_path.read_text(encoding="utf-8"))
    samples = data.get("samples", []) if isinstance(data, dict) else []
    rank_upright: Dict[str, List[Tuple[np.ndarray, float]]] = {}
    rank_fallback: Dict[str, List[Tuple[float, float, np.ndarray]]] = {}
    suit_upright: Dict[str, List[Tuple[np.ndarray, float]]] = {}
    suit_fallback: Dict[str, List[Tuple[float, float, np.ndarray]]] = {}

    for s in samples:
        if s.get("isNegative"):
            continue
        rank = str(s.get("rank", "")).upper().strip()
        suit = str(s.get("suit", "")).upper().strip()
        if not rank or suit not in ("S", "C", "H", "D"):
            continue
        pf = s.get("patchFile")
        if not pf:
            continue
        p = patch_dir / pf
        if not p.is_file():
            continue
        img = cv2.imread(str(p), cv2.IMREAD_COLOR)
        if img is None:
            continue
        tilt_deg = estimate_patch_tilt_deg(img)
        zone = str(s.get("zone", "seat"))
        is_red = suit in ("H", "D")
        is_upright = (zone == "dealerFelt") or (abs(tilt_deg) <= 10.5)
        w_up = 1.6 if zone == "dealerFelt" else (1.3 if abs(tilt_deg) <= 3.0 else 0.9)

        rbox = s.get("rankBox")
        if isinstance(rbox, dict):
            sp = extract_clean_ink_sprite(img, rbox, is_red, bool(s.get("rankInverted")), is_ten=(rank == "10"))
            if sp is not None:
                if is_upright:
                    rank_upright.setdefault(rank, []).append((sp[1], w_up))
                else:
                    rank_fallback.setdefault(rank, []).append((abs(tilt_deg), tilt_deg, sp[1]))

        sbox = s.get("suitBox")
        if isinstance(sbox, dict):
            sp = extract_clean_ink_sprite(img, sbox, is_red, bool(s.get("suitInverted")), is_ten=False)
            if sp is not None:
                if is_upright:
                    suit_upright.setdefault(suit, []).append((sp[1], w_up))
                else:
                    suit_fallback.setdefault(suit, []).append((abs(tilt_deg), tilt_deg, sp[1]))

    rank_bank: Dict[Tuple[str, str], List[Tuple[np.ndarray, np.ndarray]]] = {}
    for rk in set(rank_upright.keys()) | set(rank_fallback.keys()):
        cands = list(rank_upright.get(rk, []))
        if len(cands) < 2 and rk in rank_fallback:
            for abs_td, signed_td, sa in sorted(rank_fallback[rk], key=lambda x: x[0])[:4]:
                _, ra = rotate_sprite_upright(
                    np.zeros((sa.shape[0], sa.shape[1], 3), np.uint8),
                    sa,
                    signed_td if abs_td <= 28.0 else 0.0,
                )
                cands.append((ra, 0.7))
        clean_alphas = _select_consensus_alphas(cands, size=24, cos_thresh=0.86, max_keep=8)
        if clean_alphas:
            rank_bank[(rk, "R")] = [(np.full((a.shape[0], a.shape[1], 3), (40, 26, 188), np.uint8), a) for a in clean_alphas]
            rank_bank[(rk, "B")] = [(np.full((a.shape[0], a.shape[1], 3), (28, 28, 30), np.uint8), a) for a in clean_alphas]

    suit_bank: Dict[str, List[Tuple[np.ndarray, np.ndarray]]] = {}
    for su in set(suit_upright.keys()) | set(suit_fallback.keys()):
        cands = list(suit_upright.get(su, []))
        if len(cands) < 4 and su in suit_fallback:
            for abs_td, signed_td, sa in sorted(suit_fallback[su], key=lambda x: x[0])[:6]:
                _, ra = rotate_sprite_upright(
                    np.zeros((sa.shape[0], sa.shape[1], 3), np.uint8),
                    sa,
                    signed_td if abs_td <= 28.0 else 0.0,
                )
                cands.append((ra, 0.7))
        clean_alphas = _select_consensus_alphas(cands, size=20, cos_thresh=0.91, max_keep=10)
        if clean_alphas:
            base_bgr = (40, 26, 188) if su in ("H", "D") else (28, 28, 30)
            suit_bank[su] = [(np.full((a.shape[0], a.shape[1], 3), base_bgr, np.uint8), a) for a in clean_alphas]

    return rank_bank, suit_bank


def blend_sprite(
    card: np.ndarray,
    sprite_bgr: np.ndarray,
    sprite_a: np.ndarray,
    x0: int,
    y0: int,
    tw: int,
    th: int,
    rotate_180: bool = False,
):
    """Alpha-blend a real Play Lounge glyph sprite cleanly onto a white card surface."""
    if tw < 3 or th < 3:
        return
    bgr = cv2.rotate(sprite_bgr, cv2.ROTATE_180) if rotate_180 else sprite_bgr
    alp = cv2.rotate(sprite_a, cv2.ROTATE_180) if rotate_180 else sprite_a
    rbgr = cv2.resize(bgr, (tw, th), interpolation=cv2.INTER_AREA).astype(np.float32)
    ralp = cv2.resize(alp, (tw, th), interpolation=cv2.INTER_AREA)[:, :, None]
    H, W = card.shape[:2]
    dx0, dy0 = max(0, x0), max(0, y0)
    dx1, dy1 = min(W, x0 + tw), min(H, y0 + th)
    if dx1 <= dx0 or dy1 <= dy0:
        return
    sx0, sy0 = dx0 - x0, dy0 - y0
    sx1, sy1 = sx0 + (dx1 - dx0), sy0 + (dy1 - dy0)
    roi = card[dy0:dy1, dx0:dx1].astype(np.float32)
    a = ralp[sy0:sy1, sx0:sx1]
    card[dy0:dy1, dx0:dx1] = np.clip(roi * (1.0 - a) + rbgr[sy0:sy1, sx0:sx1] * a, 0, 255).astype(np.uint8)


def render_clean_playlounge_card(
    rank: str,
    suit: str,
    cw: int,
    ch: int,
    rank_bank: Dict[Tuple[str, str], List[Tuple[np.ndarray, np.ndarray]]],
    suit_bank: Dict[str, List[Tuple[np.ndarray, np.ndarray]]],
    add_bevel: bool,
    rng: random.Random,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Render a crisp, real-font Play Lounge Blackjack Praga 4-corner playing card:
      - Top-left: real upright Rank glyph
      - Top-right: real upright Suit pip
      - Center: realistic subtle grey barcode
      - Bottom-left: real 180°-rotated Suit pip
      - Bottom-right: real 180°-rotated Rank glyph
      - Rounded white card silhouette mask (ZERO green felt artifacts!)
    """
    p_lum = rng.randint(226, 248)
    tint_b = rng.randint(-4, 4)
    tint_r = rng.randint(-3, 4)
    card = np.zeros((ch, cw, 3), dtype=np.uint8)
    card[:, :, 0] = np.clip(p_lum + tint_b, 195, 255)
    card[:, :, 1] = np.clip(p_lum, 195, 255)
    card[:, :, 2] = np.clip(p_lum + tint_r, 195, 255)

    # Subtle paper lighting gradient across the card face
    grad = np.linspace(rng.uniform(0.96, 1.02), rng.uniform(0.95, 1.01), ch, dtype=np.float32)[:, None, None]
    card = np.clip(card.astype(np.float32) * grad, 0, 255).astype(np.uint8)

    col_key = "R" if suit in ("H", "D") else "B"
    r_pool = rank_bank.get((rank, col_key)) or rank_bank.get((rank, "B")) or rank_bank.get((rank, "R"))
    s_pool = suit_bank.get(suit)
    _, r_a = rng.choice(r_pool)
    _, s_a = rng.choice(s_pool)
    # Realistic Play Lounge per-card ink variation (deep crimson red vs dark charcoal)
    if col_key == "R":
        ink_col = (rng.randint(28, 56), rng.randint(18, 42), rng.randint(160, 206))
    else:
        v = rng.randint(18, 46)
        ink_col = (v + rng.randint(-3, 3), v + rng.randint(-3, 3), v + rng.randint(-3, 4))
    r_bgr = np.full((r_a.shape[0], r_a.shape[1], 3), np.clip(ink_col, 8, 225), dtype=np.uint8)
    s_bgr = np.full((s_a.shape[0], s_a.shape[1], 3), np.clip(ink_col, 8, 225), dtype=np.uint8)

    # Margin & corner sizing matching Play Lounge's jumbo 4-corner cards (wide '10' vs narrow 'A..K')
    pad_x = max(2, int(round(cw * rng.uniform(0.06, 0.09))))
    pad_y = max(2, int(round(ch * rng.uniform(0.06, 0.10))))
    rank_w_frac = rng.uniform(0.40, 0.48) if rank == "10" else rng.uniform(0.32, 0.40)
    rank_h_frac = rng.uniform(0.34, 0.42)
    suit_w_frac = rng.uniform(0.28, 0.36)
    suit_h_frac = rng.uniform(0.30, 0.38)

    rw = max(6, int(round(cw * rank_w_frac)))
    rh = max(6, int(round(ch * rank_h_frac)))
    sw = max(6, int(round(cw * suit_w_frac)))
    sh = max(6, int(round(ch * suit_h_frac)))

    # 1. Top-left upright Rank + Top-right upright Suit
    blend_sprite(card, r_bgr, r_a, pad_x, pad_y, rw, rh, rotate_180=False)
    blend_sprite(card, s_bgr, s_a, cw - pad_x - sw, pad_y, sw, sh, rotate_180=False)

    # 2. Bottom-left 180° Suit + Bottom-right 180° Rank
    blend_sprite(card, s_bgr, s_a, pad_x, ch - pad_y - sh, sw, sh, rotate_180=True)
    blend_sprite(card, r_bgr, r_a, cw - pad_x - rw, ch - pad_y - rh, rw, rh, rotate_180=True)

    # 3. Realistic subtle grey horizontal center barcode (85% of Play Lounge cards!)
    if rng.random() < 0.85:
        by0 = int(round(ch * 0.44))
        by1 = max(by0 + 2, int(round(ch * 0.56)))
        bx0 = int(round(cw * 0.34))
        bx1 = max(bx0 + 4, int(round(cw * 0.66)))
        bar_lo = rng.randint(135, 165)
        bar_hi = rng.randint(185, 212)
        for bx in range(bx0, bx1):
            v = bar_lo if ((bx - bx0) % 2 == 0) else bar_hi
            card[by0:by1, bx] = (v, v, v)

    # Crisp slightly rounded rectangular alpha mask
    mask = np.zeros((ch, cw), dtype=np.uint8)
    rad = max(2, min(cw, ch) // 10)
    cv2.rectangle(mask, (rad, 0), (cw - 1 - rad, ch - 1), 255, -1)
    cv2.rectangle(mask, (0, rad), (cw - 1, ch - 1 - rad), 255, -1)
    for cx_r, cy_r in [(rad, rad), (cw - 1 - rad, rad), (rad, ch - 1 - rad), (cw - 1 - rad, ch - 1 - rad)]:
        cv2.circle(mask, (cx_r, cy_r), rad, 255, -1)

    if add_bevel:
        bevel_col = rng.randint(168, 206)
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        cv2.drawContours(card, contours, -1, (bevel_col, bevel_col, bevel_col), 1)

    return card, mask


def render_felt_background(w: int, h: int, is_dealer: bool, rng: random.Random) -> np.ndarray:
    """
    Render realistic Play Lounge Blackjack Praga dark emerald green felt:
      - dealerFelt: clean uncluttered green felt strip (NO chips, NO giant text under dealer cards!)
      - playerArc : emerald felt with single crisp betting arc, realistic felt lettering, and lower chips
    """
    palettes = [
        (46, 76, 30),   # Play Lounge Praga dark emerald (BGR)
        (50, 84, 33),   # Slightly brighter emerald
        (42, 68, 28),   # Deep studio green
        (54, 88, 38),   # Classic Evolution green
    ]
    base_b, base_g, base_r = rng.choice(palettes)
    bg = np.zeros((h, w, 3), dtype=np.float32)
    bg[:, :, 0] = base_b + rng.uniform(-5, 5)
    bg[:, :, 1] = base_g + rng.uniform(-6, 6)
    bg[:, :, 2] = base_r + rng.uniform(-5, 5)

    # Natural overhead studio spotlight gradient
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    cx = w * rng.uniform(0.40, 0.60)
    cy = h * rng.uniform(0.10, 0.45)
    dist = np.sqrt(((xx - cx) / max(1.0, w * 0.65)) ** 2 + ((yy - cy) / max(1.0, h * 0.90)) ** 2)
    vig = np.clip(1.14 - 0.30 * dist, 0.72, 1.18)[:, :, None]
    bg *= vig

    noise = np.random.default_rng(rng.randint(0, 1 << 30)).normal(0, 2.2, (h, w, 3)).astype(np.float32)
    canvas = np.clip(bg + noise, 0, 255).astype(np.uint8)

    if is_dealer:
        # Clean dealer zone: optional faint top wood/gold rail edge at y=0..6 and faint PLAYLOUNGE bottom edge
        if rng.random() < 0.55:
            rail_h = rng.randint(2, 6)
            canvas[0:rail_h, :] = np.clip(canvas[0:rail_h, :].astype(np.int16) + 25, 0, 255).astype(np.uint8)
        if rng.random() < 0.45:
            col_l = rng.randint(155, 195)
            cv2.putText(
                canvas, "PLAYLOUNGE", (int(w * 0.30), h - 3),
                cv2.FONT_HERSHEY_SIMPLEX, 0.42, (col_l, col_l, col_l), 1, cv2.LINE_AA
            )
        return canvas

    # playerArc: realistic curved white betting arc & clean Play Lounge felt lettering
    arc_col = (min(255, int(base_b + 78)), min(255, int(base_g + 92)), min(255, int(base_r + 78)))
    cv2.ellipse(
        canvas, (w // 2, int(-h * 1.15)), (int(w * 0.72), int(h * 1.65)),
        0, 62, 118, arc_col, thickness=1, lineType=cv2.LINE_AA
    )
    cv2.ellipse(
        canvas, (w // 2, int(-h * 1.15)), (int(w * 0.72), int(h * 1.88)),
        0, 64, 116, arc_col, thickness=1, lineType=cv2.LINE_AA
    )
    if rng.random() < 0.85:
        col_l = rng.randint(168, 214)
        cv2.putText(canvas, "PLAYLOUNGE PRAGA", (int(w * 0.35), int(h * 0.14)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.46, (col_l, col_l, col_l), 1, cv2.LINE_AA)
        cv2.putText(canvas, "IL BLACKJACK PAGA 3 A 2", (int(w * 0.27), int(h * 0.34)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.50, (col_l, col_l, col_l), 1, cv2.LINE_AA)
        cv2.putText(canvas, "L'ASSICURAZIONE PAGA 2 A 1", (int(w * 0.28), int(h * 0.54)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.44, (col_l, col_l, col_l), 1, cv2.LINE_AA)

    # Realistic chips strictly along the bottom betting spots (y = 78%..93%, below player cards!)
    for spot_frac in [0.16, 0.28, 0.41, 0.54, 0.67, 0.79]:
        if rng.random() < 0.55:
            cx_i = int(w * spot_frac + rng.uniform(-10, 10))
            cy_i = int(h * rng.uniform(0.80, 0.91))
            rad = rng.randint(10, 14)
            chip_col = rng.choice([(45, 45, 195), (175, 85, 200), (45, 138, 45), (50, 50, 54)])
            cv2.circle(canvas, (cx_i, cy_i), rad, chip_col, -1, lineType=cv2.LINE_AA)
            cv2.circle(canvas, (cx_i, cy_i), rad, (215, 215, 215), 1, lineType=cv2.LINE_AA)
    return canvas


def make_card_back(cw: int, ch: int, rng: random.Random) -> Tuple[np.ndarray, np.ndarray]:
    """Create a realistic face-down dealer hole card (grey/crimson/navy Play Lounge card back)."""
    card = np.full((ch, cw, 3), rng.randint(215, 240), dtype=np.uint8)
    pad = max(2, min(cw, ch) // 10)
    back_col = rng.choice([
        (165, 165, 168),  # Play Lounge neutral grey back
        (115, 92, 168),   # Play Lounge dusty pink/burgundy back
        (150, 122, 98),   # Slate blue back
    ])
    card[pad:ch - pad, pad:cw - pad] = back_col
    for y in range(pad, ch - pad, 3):
        card[y, pad:cw - pad] = np.clip(card[y, pad:cw - pad].astype(np.int16) - 16, 0, 255).astype(np.uint8)
    mask = np.full((ch, cw), 255, dtype=np.uint8)
    return card, mask


def composite_card_with_corners(
    canvas: np.ndarray,
    owner_map: np.ndarray,
    card_img: np.ndarray,
    card_mask: np.ndarray,
    card_uid: int,
    cx: float,
    cy: float,
    angle_deg: float,
) -> Dict[str, np.ndarray]:
    """
    Rotate & paste a clean card onto `canvas`, recording `card_uid` in `owner_map`.
    Returns exact polygons for the full card + all 4 corner index regions (TL rank, TR suit, BL suit, BR rank).
    """
    H, W = canvas.shape[:2]
    ch, cw = card_img.shape[:2]
    diag = int(math.ceil(math.hypot(cw, ch))) + 6
    # Standard screen rotation: positive angle_deg tilts CW (matching Play Lounge right-hand seats!)
    M = cv2.getRotationMatrix2D((cw * 0.5, ch * 0.5), -angle_deg, 1.0)
    M[0, 2] += (diag * 0.5 - cw * 0.5)
    M[1, 2] += (diag * 0.5 - ch * 0.5)

    warped = cv2.warpAffine(card_img, M, (diag, diag), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    wmask = cv2.warpAffine(card_mask, M, (diag, diag), flags=cv2.INTER_NEAREST, borderValue=0)

    x0 = int(round(cx - diag * 0.5))
    y0 = int(round(cy - diag * 0.5))
    sx0, sy0 = max(0, -x0), max(0, -y0)
    dx0, dy0 = max(0, x0), max(0, y0)
    copy_w = min(diag - sx0, W - dx0)
    copy_h = min(diag - sy0, H - dy0)
    if copy_w > 0 and copy_h > 0:
        sub_m = wmask[sy0:sy0 + copy_h, sx0:sx0 + copy_w] > 127
        roi = canvas[dy0:dy0 + copy_h, dx0:dx0 + copy_w]
        roi[sub_m] = warped[sy0:sy0 + copy_h, sx0:sx0 + copy_w][sub_m]
        own_roi = owner_map[dy0:dy0 + copy_h, dx0:dx0 + copy_w]
        own_roi[sub_m] = card_uid

    def xform(rx0: float, ry0: float, rx1: float, ry1: float) -> np.ndarray:
        pts = np.array([[rx0, ry0, 1.0], [rx1, ry0, 1.0], [rx1, ry1, 1.0], [rx0, ry1, 1.0]], dtype=np.float32)
        out = pts @ M.T
        out[:, 0] += x0
        out[:, 1] += y0
        return out

    return {
        "full": xform(0, 0, cw, ch),
        "tl_rank": xform(0, 0, cw * 0.48, ch * 0.48),
        "tr_suit": xform(cw * 0.52, 0, cw, ch * 0.48),
        "bl_suit": xform(0, ch * 0.52, cw * 0.48, ch),
        "br_rank": xform(cw * 0.52, ch * 0.52, cw, ch),
        "top_strip": xform(0, 0, cw, ch * 0.52),
        "bot_strip": xform(0, ch * 0.48, cw, ch),
    }


def poly_vis_fraction(poly: np.ndarray, owner_map: np.ndarray, card_uid: int) -> Tuple[float, Optional[Tuple[int, int, int, int]]]:
    """Return (visible_fraction, tight_visible_bbox) for `poly` pixels still owned by `card_uid`."""
    H, W = owner_map.shape
    x0 = max(0, int(math.floor(poly[:, 0].min())))
    y0 = max(0, int(math.floor(poly[:, 1].min())))
    x1 = min(W - 1, int(math.ceil(poly[:, 0].max())))
    y1 = min(H - 1, int(math.ceil(poly[:, 1].max())))
    if x1 - x0 < 5 or y1 - y0 < 5:
        return 0.0, None
    pmask = np.zeros((y1 - y0 + 1, x1 - x0 + 1), dtype=np.uint8)
    shifted = np.round(poly - np.array([[x0, y0]], dtype=np.float32)).astype(np.int32)
    cv2.fillConvexPoly(pmask, shifted, 1)
    tot = int(pmask.sum())
    if tot < 16:
        return 0.0, None
    vis = (pmask > 0) & (owner_map[y0:y1 + 1, x0:x1 + 1] == card_uid)
    vcnt = int(vis.sum())
    if vcnt < 10:
        return 0.0, None
    ys, xs = np.where(vis)
    vx0, vx1 = x0 + int(xs.min()), x0 + int(xs.max())
    vy0, vy1 = y0 + int(ys.min()), y0 + int(ys.max())
    if (vx1 - vx0) < 6 or (vy1 - vy0) < 6:
        return 0.0, None
    return vcnt / float(tot), (vx0, vy0, vx1, vy1)


def apply_shadow_and_codec(canvas: np.ndarray, rng: random.Random) -> np.ndarray:
    """Apply realistic half/full dealer hand shadows + 4:2:0 JPEG live-stream compression."""
    out = canvas.copy()
    H, W = out.shape[:2]
    if rng.random() < 0.32:
        sx = rng.uniform(0.15, 0.85) * W
        sy = rng.uniform(0.05, 0.65) * H
        rx = rng.uniform(0.16, 0.40) * W
        ry = rng.uniform(0.28, 0.65) * H
        yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
        d = ((xx - sx) / max(1.0, rx)) ** 2 + ((yy - sy) / max(1.0, ry)) ** 2
        sh = 1.0 - rng.uniform(0.26, 0.48) * np.exp(-d * 1.4)
        out = np.clip(out.astype(np.float32) * sh[:, :, None], 0, 255).astype(np.uint8)

    if rng.random() < 0.85:
        q = rng.randint(60, 90)
        ok, enc = cv2.imencode(".jpg", out, [int(cv2.IMWRITE_JPEG_QUALITY), q])
        if ok:
            dec = cv2.imdecode(enc, cv2.IMREAD_COLOR)
            if dec is not None:
                out = dec
    return out


def generate_scene(
    rank_bank: Dict[Tuple[str, str], List[Tuple[np.ndarray, np.ndarray]]],
    suit_bank: Dict[str, List[Tuple[np.ndarray, np.ndarray]]],
    mode: str,
    is_dealer_scene: bool,
    rng: random.Random,
) -> Tuple[np.ndarray, List[Tuple[int, float, float, float, float]]]:
    """Render one clean synthetic Play Lounge scene (playerArc 640x256 or dealerFelt 320x112)."""
    class_list = get_class_list(mode)
    back_cid = len(class_list) - 1

    if is_dealer_scene:
        W, H = 320, 112
        canvas = render_felt_background(W, H, True, rng)
        owner = np.zeros((H, W), dtype=np.int32)
        placed = []
        n_cards = rng.choices([1, 2, 3, 4], weights=[0.30, 0.34, 0.24, 0.12])[0]
        has_hole = (n_cards <= 2 and rng.random() < 0.58)
        cw = rng.randint(30, 42)
        ch = int(round(cw * rng.uniform(0.95, 1.18)))
        # Left-to-right flush fan: exposes left ~54-66% of each buried card (Rank TL + Suit 180° BL!)
        step_x = int(round(cw * rng.uniform(0.54, 0.66)))
        total_w = cw + step_x * (n_cards - 1 + (1 if has_hole else 0))
        start_x = rng.randint(20, max(21, W - total_w - 20))
        base_y = rng.randint(int(H * 0.36), int(H * 0.62))
        add_bevel = rng.random() < 0.35

        uid = 1
        for k in range(n_cards):
            cname = rng.choice(YOLO_52_CLASSES)
            r_str, s_str = cname[:-1], cname[-1]
            cimg, cmask = render_clean_playlounge_card(r_str, s_str, cw, ch, rank_bank, suit_bank, add_bevel, rng)
            cx = start_x + cw * 0.5 + k * step_x
            cy = base_y + rng.uniform(-1.5, 1.5)
            polys = composite_card_with_corners(canvas, owner, cimg, cmask, uid, cx, cy, rng.uniform(-2.0, 2.0))
            placed.append((uid, cname, False, polys))
            uid += 1
        if has_hole:
            bk, bmask = make_card_back(cw, ch, rng)
            cx = start_x + cw * 0.5 + n_cards * step_x
            polys = composite_card_with_corners(canvas, owner, bk, bmask, uid, cx, base_y, rng.uniform(-2.0, 2.0))
            placed.append((uid, "card_back", True, polys))
    else:
        W, H = 640, 256
        canvas = render_felt_background(W, H, False, rng)
        owner = np.zeros((H, W), dtype=np.int32)
        placed = []
        uid = 1
        # Exact 7-seat arc geometry matching Play Lounge Blackjack Praga
        seat_xs = [int(W * f) for f in [0.12, 0.24, 0.37, 0.50, 0.63, 0.76, 0.88]]
        seat_ys = [int(H * f) for f in [0.46, 0.55, 0.61, 0.64, 0.61, 0.55, 0.46]]
        seat_angs = [-30.0, -21.0, -11.0, 0.0, 11.0, 21.0, 30.0]

        n_active = rng.randint(2, 6)
        chosen_seats = sorted(rng.sample(range(7), n_active))
        for si in chosen_seats:
            n_pile = rng.choices([1, 2, 3, 4], weights=[0.20, 0.40, 0.26, 0.14])[0]
            cw = rng.randint(40, 52)
            ch = int(round(cw * rng.uniform(0.72, 0.84)))  # Real Play Lounge perspective wide card (~1.3x)
            ang_base = seat_angs[si] + rng.uniform(-4.0, 4.0)
            rad = math.radians(ang_base)
            # Local card-frame step vector: step UP by 50-65% of ch (so lower card's entire bottom strip
            # with BL suit + BR rank stays 100% readable!) + staircase lateral shift!
            du_lat = rng.uniform(-0.34, -0.14) * cw if si >= 4 else (
                rng.uniform(0.14, 0.34) * cw if si <= 2 else rng.uniform(-0.18, 0.18) * cw
            )
            dv_up = -rng.uniform(0.50, 0.66) * ch
            # Rotate local (du_lat, dv_up) by card angle `ang_base` (CW positive)
            dx_step = du_lat * math.cos(rad) - dv_up * math.sin(rad)
            dy_step = du_lat * math.sin(rad) + dv_up * math.cos(rad)

            bx = seat_xs[si] + rng.uniform(-10.0, 10.0)
            by = seat_ys[si] + rng.uniform(-8.0, 12.0)
            add_bevel = rng.random() < 0.32
            reverse_z = rng.random() < 0.18  # Occasionally bottom card on top (Evolution style!)
            indices = list(range(n_pile))
            if reverse_z:
                indices.reverse()

            for k in indices:
                cname = rng.choice(YOLO_52_CLASSES)
                r_str, s_str = cname[:-1], cname[-1]
                cimg, cmask = render_clean_playlounge_card(r_str, s_str, cw, ch, rank_bank, suit_bank, add_bevel, rng)
                cx = bx + k * dx_step + rng.uniform(-1.0, 1.0)
                cy = by + k * dy_step + rng.uniform(-1.0, 1.0)
                if cx < cw * 0.55 or cx > W - cw * 0.55 or cy < ch * 0.55 or cy > H - ch * 0.55:
                    continue
                ang = ang_base + rng.uniform(-3.5, 3.5)
                polys = composite_card_with_corners(canvas, owner, cimg, cmask, uid, cx, cy, ang)
                placed.append((uid, cname, False, polys))
                uid += 1

    canvas = apply_shadow_and_codec(canvas, rng)

    # Strict label quality check: ONLY emit a card label if BOTH a Rank AND a Suit are clearly readable (>= 62% visible)!
    labels: List[Tuple[int, float, float, float, float]] = []
    for uid, cname, is_back, polys in placed:
        if is_back:
            vf, vb = poly_vis_fraction(polys["full"], owner, uid)
            if vf >= 0.45 and vb:
                vx0, vy0, vx1, vy1 = vb
                labels.append((back_cid, (vx0 + vx1) * 0.5 / W, (vy0 + vy1) * 0.5 / H, (vx1 - vx0) / W, (vy1 - vy0) / H))
            continue

        tl_r, _ = poly_vis_fraction(polys["tl_rank"], owner, uid)
        br_r, _ = poly_vis_fraction(polys["br_rank"], owner, uid)
        tr_s, _ = poly_vis_fraction(polys["tr_suit"], owner, uid)
        bl_s, _ = poly_vis_fraction(polys["bl_suit"], owner, uid)
        if max(tl_r, br_r) < 0.62 or max(tr_s, bl_s) < 0.62:
            continue  # Never train YOLO on unreadable buried slivers!

        cid = 0 if mode in ("box-hybrid", "obb-hybrid") else CLASS_TO_ID[cname]
        if mode == "corner-52" and not is_dealer_scene:
            for strip_key, r_vis, s_vis in [("top_strip", tl_r, tr_s), ("bot_strip", br_r, bl_s)]:
                if r_vis >= 0.65 and s_vis >= 0.65:
                    vf, vb = poly_vis_fraction(polys[strip_key], owner, uid)
                    if vf >= 0.62 and vb:
                        vx0, vy0, vx1, vy1 = vb
                        labels.append((cid, (vx0 + vx1) * 0.5 / W, (vy0 + vy1) * 0.5 / H, (vx1 - vx0) / W, (vy1 - vy0) / H))
        else:
            vf, vb = poly_vis_fraction(polys["full"], owner, uid)
            if vf >= 0.28 and vb:
                vx0, vy0, vx1, vy1 = vb
                labels.append((cid, (vx0 + vx1) * 0.5 / W, (vy0 + vy1) * 0.5 / H, (vx1 - vx0) / W, (vy1 - vy0) / H))

    return canvas, labels


def write_yolo_sample(img_dir: Path, lbl_dir: Path, stem: str, img: np.ndarray, labels: List[Tuple[int, float, float, float, float]]):
    cv2.imwrite(str(img_dir / f"{stem}.jpg"), img, [int(cv2.IMWRITE_JPEG_QUALITY), 93])
    lines = [
        f"{cid} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}"
        for (cid, cx, cy, bw, bh) in labels
        if bw > 0.005 and bh > 0.005
    ]
    (lbl_dir / f"{stem}.txt").write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")


def ingest_real_yolo_frames(
    classic_dir: Path,
    mode: str,
    train_img: Path,
    train_lbl: Path,
    val_img: Path,
    val_lbl: Path,
    rng: random.Random,
) -> Tuple[int, int]:
    """Mix any real labeled frames exported from Trainer Studio Tab 2 (data/scanner/classic/yolo_frames/)."""
    yf_dir = classic_dir / "yolo_frames"
    if not yf_dir.is_dir():
        return 0, 0
    json_files = sorted(yf_dir.glob("*.json"))
    if not json_files:
        return 0, 0
    rng.shuffle(json_files)
    n_val = max(1, int(round(len(json_files) * 0.2))) if len(json_files) >= 5 else 0
    tr_cnt, va_cnt = 0, 0
    for idx, jf in enumerate(json_files):
        png_path = jf.with_suffix(".png")
        if not png_path.is_file():
            continue
        meta = json.loads(jf.read_text(encoding="utf-8"))
        W = max(1, int(meta.get("width", 1)))
        H = max(1, int(meta.get("height", 1)))
        img = cv2.imread(str(png_path), cv2.IMREAD_COLOR)
        if img is None:
            continue
        labels = []
        for b in meta.get("boxes", []):
            cname = f"{str(b.get('rank', '')).upper()}{str(b.get('suit', '')).upper()}"
            if mode in ("box-hybrid", "obb-hybrid"):
                cid = 0
            elif cname in CLASS_TO_ID:
                cid = CLASS_TO_ID[cname]
            else:
                continue
            bx, by, bw, bh = float(b["x"]), float(b["y"]), float(b["w"]), float(b["h"])
            labels.append((cid, (bx + bw * 0.5) / W, (by + bh * 0.5) / H, bw / W, bh / H))
        if not labels:
            continue
        if idx < n_val:
            write_yolo_sample(val_img, val_lbl, f"real_{jf.stem}", img, labels)
            va_cnt += 1
        else:
            for rep in range(4):
                write_yolo_sample(train_img, train_lbl, f"real_{jf.stem}_r{rep}", img, labels)
            tr_cnt += 1
    return tr_cnt, va_cnt


def main():
    parser = argparse.ArgumentParser(description="Generate clean real-font synthetic + real Classic 7 YOLO dataset")
    parser.add_argument("--classic-dir", default="data/scanner/classic", help="Path to data/scanner/classic")
    parser.add_argument("--out-dir", default="tools/yolo_classic/dataset_out", help="Output dataset directory")
    parser.add_argument("--mode", choices=["box-52", "corner-52", "box-hybrid"], default="box-52")
    parser.add_argument("--train-count", type=int, default=2400, help="Number of synthetic training scenes")
    parser.add_argument("--val-count", type=int, default=300, help="Number of synthetic validation scenes")
    parser.add_argument("--seed", type=int, default=20261207)
    args = parser.parse_args()

    rng = random.Random(args.seed)
    classic_dir = Path(args.classic_dir).resolve()
    out_dir = Path(args.out_dir).resolve()

    rank_bank, suit_bank = load_real_glyph_library(classic_dir)
    n_ranks = sum(len(v) for v in rank_bank.values())
    n_suits = sum(len(v) for v in suit_bank.values())
    if len(rank_bank) < 13 or len(suit_bank) < 4:
        raise RuntimeError(f"Insufficient clean glyph crops in {classic_dir} (ranks={len(rank_bank)}, suits={len(suit_bank)})")
    print(f"Extracted {n_ranks} clean real rank sprites ({len(rank_bank)} rank×color keys) & {n_suits} real suit sprites.")

    if out_dir.exists():
        shutil.rmtree(out_dir)
    train_img = out_dir / "images" / "train"
    val_img = out_dir / "images" / "val"
    train_lbl = out_dir / "labels" / "train"
    val_lbl = out_dir / "labels" / "val"
    for d in (train_img, val_img, train_lbl, val_lbl):
        d.mkdir(parents=True, exist_ok=True)

    for split_name, count, i_dir, l_dir in [
        ("train", args.train_count, train_img, train_lbl),
        ("val", args.val_count, val_img, val_lbl),
    ]:
        written = 0
        attempts = 0
        while written < count and attempts < count * 3:
            is_dealer = (written % 4 == 0)  # 25% dealerFelt flush fans/hole cards, 75% 7-seat playerArc piles
            img, labels = generate_scene(rank_bank, suit_bank, args.mode, is_dealer, rng)
            attempts += 1
            if not labels:
                continue  # Guarantee 0 empty frames
            write_yolo_sample(i_dir, l_dir, f"syn_{split_name}_{written:05d}", img, labels)
            written += 1

    real_tr, real_va = ingest_real_yolo_frames(classic_dir, args.mode, train_img, train_lbl, val_img, val_lbl, rng)
    print(f"Generated {args.train_count} train + {args.val_count} val clean scenes (plus {real_tr} train / {real_va} val real Tab 2 frames).")

    class_list = get_class_list(args.mode)
    yaml_lines = [
        f"path: {out_dir}",
        "train: images/train",
        "val: images/val",
        f"nc: {len(class_list)}",
        "names:",
    ] + [f"  {i}: {name}" for i, name in enumerate(class_list)]
    (out_dir / "data.yaml").write_text("\n".join(yaml_lines) + "\n", encoding="utf-8")
    (out_dir / "dataset_meta.json").write_text(
        json.dumps({"mode": args.mode, "classes": class_list, "realTrain": real_tr, "realVal": real_va}, indent=2),
        encoding="utf-8",
    )
    print(f"Wrote {out_dir / 'data.yaml'} ({len(class_list)} classes, mode={args.mode}).")


if __name__ == "__main__":
    main()
