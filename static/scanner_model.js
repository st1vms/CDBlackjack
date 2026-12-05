// scanner_model.js — Persistent Trainable Card Vision, Neural+Prototype Classifier & Anti-Duplicate Trackers
// Supports two strictly isolated models:
//   - "infinite": Evolution Infinite Blackjack (2D Digital Overlays + Optional Fast Center Hole)
//   - "classic" : Evolution Classic 7-Seat Blackjack (Physical Felt Cards + 7-Seat Arc Deskew)
// Zero external dependencies. Runs identically in Browser Main Thread, Web Worker, and Node.js tests.
(function (root, factory) {
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = factory();
    } else {
        root.BJScannerModel = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
    const SUITS = ['S', 'C', 'H', 'D'];
    const SUIT_GLYPHS = {
        S: '\u2660',
        C: '\u2663',
        H: '\u2665',
        D: '\u2666',
        B: '\u25CF B',
        R: '\u25CF R'
    };

    const RANK_W = 20;
    const RANK_H = 24;
    const RANK_PIXELS = RANK_W * RANK_H; // 480
    const RANK_EXTRA_DIMS = 10;
    const RANK_FEAT_DIM = RANK_PIXELS + RANK_EXTRA_DIMS; // 490

    const SUIT_N = 16;
    const SUIT_PIXELS = SUIT_N * SUIT_N; // 256
    const CHROMA_N = 8;
    const CHROMA_PIXELS = CHROMA_N * CHROMA_N; // 64
    const SUIT_EXTRA_DIMS = 12;
    const SUIT_FEAT_DIM = SUIT_PIXELS + CHROMA_PIXELS + SUIT_EXTRA_DIMS; // 332

    const VALID_N = 16;
    const VALID_PIXELS = VALID_N * VALID_N; // 256
    const VALID_EXTRA_DIMS = 12;
    const VALID_FEAT_DIM = VALID_PIXELS + VALID_EXTRA_DIMS; // 268

    function buildDefaultClassicSeats() {
        // 7 seats arranged left-to-right (Seat 7 leftmost -> Seat 1 rightmost) along the table arc
        // Each entry: { seat: 7..1, rect: [x, y, w, h] in gameCrop coords, angleDeg }
        const angles = [26, 17, 9, 0, -9, -17, -26];
        const yArc = [0.635, 0.665, 0.690, 0.700, 0.690, 0.665, 0.635];
        const seats = [];
        for (let i = 0; i < 7; i++) {
            const seatNum = 7 - i;
            const x = 0.225 + i * 0.078;
            seats.push({
                seat: seatNum,
                rect: [Number(x.toFixed(4)), yArc[i], 0.074, 0.145],
                angleDeg: angles[i]
            });
        }
        return seats;
    }

    function createDefaultConfig(modelType) {
        if (modelType === 'classic') {
            return {
                version: 2,
                modelType: 'classic',
                gameCrop: [0, 0, 1, 1],
                zones: {
                    dealerFelt: [0.440, 0.575, 0.155, 0.075],
                    playerArc:  [0.235, 0.635, 0.535, 0.230]
                },
                seats: buildDefaultClassicSeats(),
                useExplicitSeats: false,
                colorCalib: {
                    paperLumMin: 186,
                    paperSatMax: 38,
                    feltGreenDelta: 10,
                    skinWarmDelta: 14,
                    redMinR: 100,
                    rednessMin: 28,
                    redSatMin: 0.22,
                    blackLumOffset: 46,
                    redRatioRed: 0.38,
                    redRatioBlack: 0.24
                },
                geometry: {
                    dealerCardRelH: 0.056,
                    seatCardRelH: 0.068,
                    cardAspect: 0.70,
                    minCardAreaFrac: 0.0018
                },
                anchors: {
                    dealerFelt: null,
                    seat: null
                },
                tracker: {
                    confirmFrames: 3,
                    motionMeanMax: 2.8,
                    motionBlockMax: 10.5,
                    emptyQuietTicks: 4,
                    sameSlotNccMin: 0.58,
                    sameSlotIoUMin: 0.32,
                    sameCardCooldownMs: 1100,
                    conservationRatio: 0.40,
                    cardConfMin: 0.50,
                    suitConfMin: 0.66,
                    rankConfMin: 0.50,
                    minBoxConf: 0.50
                }
            };
        }
        return {
            version: 2,
            modelType: 'infinite',
            gameCrop: [0, 0, 1, 1],
            zones: {
                dealer: [0.278, 0.478, 0.145, 0.132],
                player: [0.435, 0.705, 0.215, 0.205],
                hole:   [0.464, 0.632, 0.076, 0.092],
                bets:   [0.380, 0.345, 0.230, 0.105]
            },
            monitorHole: true,
            pauseHoleOnBets: true,
            colorCalib: {
                paperLumMin: 178,
                paperSatMax: 44,
                feltGreenDelta: 14,
                skinWarmDelta: 26,
                redMinR: 100,
                rednessMin: 30,
                redSatMin: 0.22,
                blackLumOffset: 44,
                redRatioRed: 0.38,
                redRatioBlack: 0.24
            },
            geometry: {
                dealerFullAspect: 0.68,
                dealerStripAspect: 0.385,
                playerCardRelH: 0.066,
                playerCardAspect: 0.90
            },
            anchors: {
                dealer: null,
                player: null,
                hole: null
            },
            tracker: {
                confirmFrames: 3,
                dealerConfirmFrames: 2,
                motionMeanMax: 3.5,
                motionBlockMax: 12.0,
                emptyClearMs: 550,
                sameSlotNccMin: 0.60,
                sameSlotIoUMin: 0.35,
                sameCardCooldownMs: 900,
                cardConfMin: 0.50,
                suitConfMin: 0.65,
                rankConfMin: 0.50,
                minBoxConf: 0.50,
                holeConfirmFrames: 2,
                holeSettleMs: 90,
                holeEmptyClearMs: 180,
                holeCooldownMs: 1200,
                holeEmitDelayMs: 1300,
                holeDedupWindowMs: 3800,
                bettingHoleGraceMs: 1400
            }
        };
    }

    function mergeConfig(modelType, partial) {
        const base = createDefaultConfig(modelType);
        if (!partial || typeof partial !== 'object') return base;
        if (Array.isArray(partial.gameCrop) && partial.gameCrop.length === 4) {
            base.gameCrop = partial.gameCrop.map(Number);
        }
        if (typeof partial.monitorHole === 'boolean') base.monitorHole = partial.monitorHole;
        if (typeof partial.pauseHoleOnBets === 'boolean') base.pauseHoleOnBets = partial.pauseHoleOnBets;
        if (typeof partial.useExplicitSeats === 'boolean') base.useExplicitSeats = partial.useExplicitSeats;
        if (partial.zones && typeof partial.zones === 'object') {
            for (const k of Object.keys(base.zones)) {
                if (Array.isArray(partial.zones[k]) && partial.zones[k].length === 4) {
                    base.zones[k] = partial.zones[k].map(Number);
                }
            }
        }
        if (Array.isArray(partial.seats) && partial.seats.length === 7) {
            base.seats = partial.seats.map((s, idx) => ({
                seat: s.seat || (7 - idx),
                rect: Array.isArray(s.rect) && s.rect.length === 4 ? s.rect.map(Number) : base.seats[idx].rect,
                angleDeg: typeof s.angleDeg === 'number' ? s.angleDeg : base.seats[idx].angleDeg
            }));
        }
        for (const sec of ['colorCalib', 'geometry', 'tracker']) {
            if (partial[sec] && typeof partial[sec] === 'object') {
                Object.assign(base[sec], partial[sec]);
            }
        }
        if (partial.anchors && typeof partial.anchors === 'object') {
            Object.assign(base.anchors, partial.anchors);
        }
        return base;
    }

    // -----------------------------------------------------------------------
    // 1. Reusable Typed-Array Scratch Pool & Prefix-Sum Integral Images
    // -----------------------------------------------------------------------
    function createScratchPool() {
        const bufs = new Map();
        return {
            u8(key, len) {
                let b = bufs.get(key);
                if (!b || !(b instanceof Uint8Array) || b.length < len) {
                    b = new Uint8Array(Math.max(len, 1024));
                    bufs.set(key, b);
                }
                b.fill(0, 0, len);
                return b;
            },
            i32(key, len) {
                let b = bufs.get(key);
                if (!b || !(b instanceof Int32Array) || b.length < len) {
                    b = new Int32Array(Math.max(len, 1024));
                    bufs.set(key, b);
                }
                b.fill(0, 0, len);
                return b;
            },
            f32(key, len) {
                let b = bufs.get(key);
                if (!b || !(b instanceof Float32Array) || b.length < len) {
                    b = new Float32Array(Math.max(len, 1024));
                    bufs.set(key, b);
                }
                b.fill(0, 0, len);
                return b;
            }
        };
    }

    const sharedScratch = createScratchPool();

    // Build (w+1) x (h+1) integral image for O(1) rectangle sum queries
    function buildIntegralU8(mask, w, h, outInt32) {
        const stride = w + 1;
        for (let x = 0; x <= w; x++) outInt32[x] = 0;
        for (let y = 1; y <= h; y++) {
            let rowSum = 0;
            const prevOff = (y - 1) * stride;
            const curOff = y * stride;
            const mOff = (y - 1) * w;
            outInt32[curOff] = 0;
            for (let x = 1; x <= w; x++) {
                rowSum += mask[mOff + x - 1];
                outInt32[curOff + x] = outInt32[prevOff + x] + rowSum;
            }
        }
    }

    // Inclusive rectangle sum [x0..x1, y0..y1] clamped to [0..w-1, 0..h-1]
    function rectSumIntegral(intBuf, w, h, x0, y0, x1, y1) {
        const ax0 = x0 < 0 ? 0 : (x0 > w ? w : x0);
        const ay0 = y0 < 0 ? 0 : (y0 > h ? h : y0);
        const ax1 = (x1 + 1) < 0 ? 0 : ((x1 + 1) > w ? w : (x1 + 1));
        const ay1 = (y1 + 1) < 0 ? 0 : ((y1 + 1) > h ? h : (y1 + 1));
        if (ax1 <= ax0 || ay1 <= ay0) return 0;
        const stride = w + 1;
        return intBuf[ay1 * stride + ax1] - intBuf[ay0 * stride + ax1] -
               intBuf[ay1 * stride + ax0] + intBuf[ay0 * stride + ax0];
    }

    // Fast 2x2 subsampled motion estimator (< 0.08ms on 640x240)
    // When opts.ignoreGold is true, Evolution "YOU WIN" golden celebration coins & sparkles
    // carry forward the pre-coin background luma so flying coins NEVER freeze card recognition!
    function measureFastMotion(prevSubLums, rgba, w, h, opts) {
        const ignoreGold = !!(opts && opts.ignoreGold);
        const sw = (w >> 1) || 1;
        const sh = (h >> 1) || 1;
        const subLen = sw * sh;
        const curSub = new Uint8Array(subLen);
        const hasPrev = !!(prevSubLums && prevSubLums.length === subLen);
        let idx = 0;
        for (let sy = 0; sy < sh; sy++) {
            const y = sy << 1;
            const rowOff = y * w * 4;
            for (let sx = 0; sx < sw; sx++) {
                const i = rowOff + (sx << 1) * 4;
                const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                if (ignoreGold && isGoldCoinOrSparkle(r, g, b)) {
                    curSub[idx] = (hasPrev && prevSubLums[idx] !== 255) ? prevSubLums[idx] : 255;
                } else {
                    const lum = (0.299 * r + 0.587 * g + 0.114 * b) | 0;
                    curSub[idx] = lum >= 255 ? 254 : lum;
                }
                idx++;
            }
        }
        if (!hasPrev) {
            return { curSubLums: curSub, meanDiff: 99, maxBlockDiff: 99 };
        }
        let totalDiff = 0;
        let validPx = 0;
        let maxBlockDiff = 0;
        const B = 8; // 8x8 in 2x-subsampled space == 16x16 in full space
        for (let by = 0; by < sh; by += B) {
            const yEnd = Math.min(sh, by + B);
            for (let bx = 0; bx < sw; bx += B) {
                const xEnd = Math.min(sw, bx + B);
                let bSum = 0, bCnt = 0;
                for (let y = by; y < yEnd; y++) {
                    const rOff = y * sw;
                    for (let x = bx; x < xEnd; x++) {
                        const c = curSub[rOff + x];
                        const p = prevSubLums[rOff + x];
                        if (c === 255 || p === 255) continue;
                        bSum += Math.abs(c - p);
                        bCnt++;
                    }
                }
                totalDiff += bSum;
                validPx += bCnt;
                if (bCnt >= 16) {
                    const bm = bSum / bCnt;
                    if (bm > maxBlockDiff) maxBlockDiff = bm;
                }
            }
        }
        return {
            curSubLums: curSub,
            meanDiff: totalDiff / Math.max(1, validPx),
            maxBlockDiff
        };
    }

    // Per-card local luma diff in 2x-subsampled space so moving dealer clothes/arms elsewhere
    // inside the DEALER box never freeze stationary cards!
    function measureBoxSubLumDiff(prevSubLums, curSubLums, w, h, box) {
        if (!prevSubLums || !curSubLums || !box) return 99;
        const sw = (w >> 1) || 1;
        const sh = (h >> 1) || 1;
        if (prevSubLums.length !== sw * sh || curSubLums.length !== sw * sh) return 99;
        const sx0 = Math.max(0, Math.floor(box.x / 2));
        const sy0 = Math.max(0, Math.floor(box.y / 2));
        const sx1 = Math.min(sw - 1, Math.floor((box.x + box.w - 1) / 2));
        const sy1 = Math.min(sh - 1, Math.floor((box.y + box.h - 1) / 2));
        let sum = 0, cnt = 0;
        for (let sy = sy0; sy <= sy1; sy++) {
            const rowOff = sy * sw;
            for (let sx = sx0; sx <= sx1; sx++) {
                const c = curSubLums[rowOff + sx];
                const p = prevSubLums[rowOff + sx];
                if (c === 255 || p === 255) continue;
                sum += Math.abs(c - p);
                cnt++;
            }
        }
        return cnt > 0 ? (sum / cnt) : 99;
    }

    // -----------------------------------------------------------------------
    // 2. Canonical Suit Templates & Raster Utilities
    // -----------------------------------------------------------------------
    function pixelLum(r, g, b) {
        return 0.299 * r + 0.587 * g + 0.114 * b;
    }

    // Filters Evolution "YOU WIN" golden celebration coins and warm amber/orange starburst sparkles:
    // Yellow/gold/orange-amber hues (high R & G with G significantly above B) are strictly disjoint
    // from playing card colors (neutral white paper, neutral black ink, and crimson ♥/♦ red ink where G ≈ B).
    function isGoldCoinOrSparkle(r, g, b) {
        if (r < 120 || g < 88) return false;
        const rb = r - b;
        const gb = g - b;
        if (rb < 30 || gb < 24) return false;
        return (gb / Math.max(1, rb)) >= 0.34;
    }

    // Detects non-card table felt & table trim hues across Classic/Infinite studio tables:
    //   - Green felt & deskew padding (G dominates R & B)
    //   - Dark purple / burgundy / maroon felt (e.g. Evolution Classic 7 tables: R & B both above G, R-B small, dark)
    //   - Dark brown / tan / gold felt trim (e.g. "ACES" / "PAYS 3 TO 2" lettering & rail trim)
    //   - Blue / navy / teal felt (B dominates R & G)
    // Strictly disjoint from neutral white card paper, neutral black ink, and crimson ♥/♦ red ink!
    function isTableFeltColor(r, g, b, lum, feltGreenDelta) {
        const gd = typeof feltGreenDelta === 'number' ? feltGreenDelta : 10;
        // 1. Green felt & deskew padding
        if (g > r + gd && g > b + 6) return true;
        // 2. Dark purple / burgundy / maroon felt (real crimson red ink has r >= 110 or r - b >= 28)
        if (r < 110 && lum < 98 && r > g + 10 && b > g + 6 && (r - b) < 28) return true;
        // 3. Dark brown / tan / dark gold table trim (crimson red ink has r - g > 58 and g ≈ b)
        if (lum < 160 && r > b + 16 && g >= b + 6 && (r - g) <= 58 && (g - b) >= (r - b) * 0.26) return true;
        // 4. Blue / navy / teal felt (playing cards have no blue ink)
        if (lum < 160 && b > r + 12 && b > g + 6) return true;
        return false;
    }

    // Filters dealer fingers/hands/skin entering physical felt cards (covers both cool-lit fair/rosy
    // studio skin where G ≈ B and warm peach/tan/olive/brown skin where G > B), while strictly
    // rejecting dark table felt (R < 112, Lum < 86, or redness < 32), white/warm card paper
    // (redness < 32 or Lum > 205), black card ink (R < 112), and deep crimson ink (G/R < 0.50 or redness > 88).
    function isDealerFingerSkin(r, g, b) {
        if (r < 112) return false;
        const maxGB = g > b ? g : b;
        const redness = r - maxGB;
        if (redness < 30 || redness > 88) return false;
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (lum < 86 || lum > 224) return false;
        if (g < r * 0.50 || b < r * 0.42) return false;
        if (g < b - 14) return false;
        return true;
    }

    // Detects Evolution's neutral-grey rectangular optical-scanner barcode printed in the exact
    // center of physical playing cards (y in 42%..58%, x in 34%..72%). Virtual 2D Dealer overlay
    // cards NEVER have this center barcode (100% solid white center, skipping golden win coins),
    // so this cleanly rejects physical Dealer cards moved across the virtual Dealer zone!
    function hasPhysicalCardBarcode(rgba, w, h, box, minFracOverride) {
        if (!rgba || !box || box.w < 12 || box.h < 16) return false;
        if (box.w / Math.max(1, box.h) < 0.52) return false;
        const bx0 = Math.max(0, Math.floor(box.x));
        const by0 = Math.max(0, Math.floor(box.y));
        const bx1 = Math.min(w - 1, Math.ceil(box.x + box.w) - 1);
        const by1 = Math.min(h - 1, Math.ceil(box.y + box.h) - 1);
        const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
        if (bw < 12 || bh < 16) return false;

        const wLums = [];
        const wy0 = by0 + Math.floor(bh * 0.10), wy1 = by0 + Math.floor(bh * 0.90);
        const wx0 = bx0 + Math.floor(bw * 0.10), wx1 = bx0 + Math.floor(bw * 0.90);
        for (let y = wy0; y < wy1; y++) {
            const ro = y * w;
            for (let x = wx0; x < wx1; x++) {
                const i = (ro + x) * 4;
                const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
                const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
                if ((mx - mn) <= 24) {
                    const lum = pixelLum(r, g, b);
                    if (lum >= 145) wLums.push(lum);
                }
            }
        }
        if (wLums.length < 16) return false;
        wLums.sort((a, b) => a - b);
        const paperLum = wLums[Math.min(wLums.length - 1, Math.floor(wLums.length * 0.85))];

        const cy0 = by0 + Math.floor(bh * 0.42), cy1 = by0 + Math.floor(bh * 0.58);
        const cx0 = bx0 + Math.floor(bw * 0.34), cx1 = bx0 + Math.floor(bw * 0.72);
        let greyPx = 0, tot = 0, sumDrop = 0;
        for (let y = cy0; y <= cy1; y++) {
            const ro = y * w;
            for (let x = cx0; x <= cx1; x++) {
                const i = (ro + x) * 4;
                const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                tot++;
                if (isGoldCoinOrSparkle(r, g, b)) continue;
                const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
                const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
                if ((mx - mn) > 22) continue;
                const lum = pixelLum(r, g, b);
                const drop = paperLum - lum;
                if (drop >= 24 && drop <= 125 && lum >= 85) {
                    greyPx++;
                    sumDrop += drop;
                }
            }
        }
        if (tot < 8) return false;
        const minFrac = typeof minFracOverride === 'number' ? minFracOverride : 0.16;
        return (greyPx / tot) >= minFrac && (greyPx > 0 ? (sumDrop / greyPx) : 0) >= 28;
    }

    function isWhitePaper(r, g, b, lumMin, satMax) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (lum < lumMin) return false;
        const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
        return (mx - mn) <= satMax;
    }

    function normalizeVec(arr) {
        const n = arr.length;
        let mean = 0;
        for (let i = 0; i < n; i++) mean += arr[i];
        mean /= Math.max(1, n);
        let norm2 = 0;
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            const d = arr[i] - mean;
            out[i] = d;
            norm2 += d * d;
        }
        const inv = norm2 > 1e-8 ? 1 / Math.sqrt(norm2) : 0;
        for (let i = 0; i < n; i++) out[i] *= inv;
        return out;
    }

    function l2Normalize(arr) {
        let s = 0;
        for (let i = 0; i < arr.length; i++) s += arr[i] * arr[i];
        const out = new Float32Array(arr.length);
        const inv = s > 1e-8 ? 1 / Math.sqrt(s) : 0;
        for (let i = 0; i < arr.length; i++) out[i] = arr[i] * inv;
        return out;
    }

    function nccScore(a, b) {
        if (!a || !b || a.length !== b.length) return 0;
        let dot = 0;
        for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
        return dot;
    }

    // Stretch-resize tight mask bbox to outW x outH (used for 16x16 suit pips)
    function cropResizeStretch(mask, w, h, outW, outH) {
        let x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                if (mask[y * w + x] > 0.22) {
                    if (x < x0) x0 = x;
                    if (x > x1) x1 = x;
                    if (y < y0) y0 = y;
                    if (y > y1) y1 = y;
                }
            }
        }
        const out = new Float32Array(outW * outH);
        if (x1 < x0 || y1 < y0) return out;
        const bw = x1 - x0 + 1;
        const bh = y1 - y0 + 1;
        for (let oy = 0; oy < outH; oy++) {
            const sy = y0 + ((oy + 0.5) / outH) * bh - 0.5;
            const iy = Math.max(y0, Math.min(y1, Math.floor(sy)));
            const iy1 = Math.min(y1, iy + 1);
            const fy = Math.max(0, sy - iy);
            for (let ox = 0; ox < outW; ox++) {
                const sx = x0 + ((ox + 0.5) / outW) * bw - 0.5;
                const ix = Math.max(x0, Math.min(x1, Math.floor(sx)));
                const ix1 = Math.min(x1, ix + 1);
                const fx = Math.max(0, sx - ix);
                const v00 = mask[iy * w + ix];
                const v10 = mask[iy * w + ix1];
                const v01 = mask[iy1 * w + ix];
                const v11 = mask[iy1 * w + ix1];
                out[oy * outW + ox] = (v00 * (1 - fx) + v10 * fx) * (1 - fy) +
                                      (v01 * (1 - fx) + v11 * fx) * fy;
            }
        }
        return out;
    }

    // Aspect-preserving resize into outW x outH with `pad` px margin (crucial for ranks: '1' vs '10' vs '8')
    function cropResizePreserveAspect(mask, w, h, outW, outH, pad) {
        let x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                if (mask[y * w + x] > 0.20) {
                    if (x < x0) x0 = x;
                    if (x > x1) x1 = x;
                    if (y < y0) y0 = y;
                    if (y > y1) y1 = y;
                }
            }
        }
        const out = new Float32Array(outW * outH);
        if (x1 < x0 || y1 < y0) return out;
        const bw = x1 - x0 + 1;
        const bh = y1 - y0 + 1;
        const m = typeof pad === 'number' ? pad : 2;
        const availW = Math.max(4, outW - 2 * m);
        const availH = Math.max(4, outH - 2 * m);
        const scale = Math.min(availW / bw, availH / bh);
        const dw = Math.max(1, bw * scale);
        const dh = Math.max(1, bh * scale);
        const offX = (outW - dw) * 0.5;
        const offY = (outH - dh) * 0.5;

        let maxVal = 0;
        for (let oy = 0; oy < outH; oy++) {
            const relY = (oy + 0.5 - offY) / dw * bw; // wait: use dh for Y!
            void relY;
        }
        for (let oy = 0; oy < outH; oy++) {
            const fyNorm = (oy + 0.5 - offY) / dh;
            if (fyNorm < 0 || fyNorm > 1) continue;
            const sy = y0 + fyNorm * bh - 0.5;
            const iy = Math.max(y0, Math.min(y1, Math.floor(sy)));
            const iy1 = Math.min(y1, iy + 1);
            const fy = Math.max(0, sy - iy);
            for (let ox = 0; ox < outW; ox++) {
                const fxNorm = (ox + 0.5 - offX) / dw;
                if (fxNorm < 0 || fxNorm > 1) continue;
                const sx = x0 + fxNorm * bw - 0.5;
                const ix = Math.max(x0, Math.min(x1, Math.floor(sx)));
                const ix1 = Math.min(x1, ix + 1);
                const fx = Math.max(0, sx - ix);
                const v00 = mask[iy * w + ix];
                const v10 = mask[iy * w + ix1];
                const v01 = mask[iy1 * w + ix];
                const v11 = mask[iy1 * w + ix1];
                const val = (v00 * (1 - fx) + v10 * fx) * (1 - fy) +
                            (v01 * (1 - fx) + v11 * fx) * fy;
                out[oy * outW + ox] = val;
                if (val > maxVal) maxVal = val;
            }
        }
        if (maxVal > 1e-4) {
            const inv = 1 / maxVal;
            for (let i = 0; i < out.length; i++) out[i] = Math.min(1, out[i] * inv);
        }
        return out;
    }

    function buildCanonicalSuitTemplates() {
        const N = 16;
        const makeGrid = (fn) => {
            const arr = new Float32Array(N * N);
            for (let y = 0; y < N; y++) {
                for (let x = 0; x < N; x++) {
                    let sum = 0;
                    for (let sy = 0; sy < 3; sy++) {
                        for (let sx = 0; sx < 3; sx++) {
                            const nx = ((x + (sx + 0.5) / 3) / N) * 2 - 1;
                            const ny = ((y + (sy + 0.5) / 3) / N) * 2 - 1;
                            if (fn(nx, ny)) sum += 1;
                        }
                    }
                    arr[y * N + x] = sum / 9;
                }
            }
            return normalizeVec(cropResizeStretch(arr, N, N, N, N));
        };
        const D = makeGrid((x, y) => Math.pow(Math.abs(x), 0.92) + Math.pow(Math.abs(y), 0.92) <= 0.98);
        const H = makeGrid((x, y) => {
            const ax = Math.abs(x);
            const dx = ax - 0.46, dy = y + 0.44;
            if (dx * dx + dy * dy <= 0.25) return true;
            if (y >= -0.35 && y <= 0.98) {
                const t = (0.98 - y) / 1.33;
                const maxX = 0.95 * Math.pow(Math.max(0, t), 0.88);
                if (y < -0.22 && ax < 0.16 * (-0.22 - y) / 0.13) return false;
                return ax <= maxX;
            }
            return false;
        });
        const S = makeGrid((x, y) => {
            const ax = Math.abs(x);
            if (y >= 0.40 && y <= 0.98) {
                const st = (y - 0.40) / 0.58;
                if (ax <= 0.13 + 0.24 * st * st) return true;
            }
            const dx = ax - 0.45, dy = y - 0.22;
            if (dx * dx + dy * dy <= 0.2116 && y <= 0.62) return true;
            if (y >= -0.98 && y <= 0.22) {
                const t = (y + 0.98) / 1.20;
                return ax <= 0.91 * Math.pow(Math.max(0, t), 0.88);
            }
            return false;
        });
        const C = makeGrid((x, y) => {
            const ax = Math.abs(x);
            if (x * x + (y + 0.56) * (y + 0.56) <= 0.1156) return true;
            if ((ax - 0.52) * (ax - 0.52) + (y - 0.14) * (y - 0.14) <= 0.1849) return true;
            if (ax <= 0.20 && y >= -0.32 && y <= 0.36) return true;
            if (y >= 0.32 && y <= 0.98) {
                const st = (y - 0.32) / 0.66;
                if (ax <= 0.12 + 0.22 * st * st) return true;
            }
            return false;
        });
        return { S, C, H, D };
    }

    const CANONICAL_SUITS = buildCanonicalSuitTemplates();

    // Count enclosed background holes inside a binary component (0, 1, 2+)
    function countComponentHoles(pixels, bx0, by0, bw, bh) {
        const w = bw + 2, h = bh + 2;
        const n = w * h;
        const ext = new Uint8Array(n);
        for (let k = 0; k < pixels.length; k += 2) {
            ext[(pixels[k + 1] - by0 + 1) * w + (pixels[k] - bx0 + 1)] = 1;
        }
        const vis = new Uint8Array(n);
        const q = new Int32Array(n);
        let head = 0, tail = 0;
        for (let x = 0; x < w; x++) {
            vis[x] = 1; q[tail++] = x;
            const bot = (h - 1) * w + x;
            vis[bot] = 1; q[tail++] = bot;
        }
        for (let y = 1; y < h - 1; y++) {
            const l = y * w, r = y * w + (w - 1);
            vis[l] = 1; q[tail++] = l;
            vis[r] = 1; q[tail++] = r;
        }
        const d4x = [-1, 1, 0, 0];
        const d4y = [0, 0, -1, 1];
        while (head < tail) {
            const cur = q[head++];
            const cx = cur % w, cy = (cur / w) | 0;
            for (let d = 0; d < 4; d++) {
                const nx = cx + d4x[d], ny = cy + d4y[d];
                if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
                const ni = ny * w + nx;
                if (!ext[ni] && !vis[ni]) {
                    vis[ni] = 1;
                    q[tail++] = ni;
                }
            }
        }
        // Count distinct unvisited background connected components with >= 3 pixels
        const minHolePx = Math.max(2, Math.min(6, Math.floor((bw * bh) * 0.025)));
        let holes = 0;
        for (let s = 0; s < n; s++) {
            if (ext[s] || vis[s]) continue;
            let hHead = 0, hTail = 0;
            q[hTail++] = s;
            vis[s] = 1;
            let hArea = 0;
            while (hHead < hTail) {
                const cur = q[hHead++];
                hArea++;
                const cx = cur % w, cy = (cur / w) | 0;
                for (let d = 0; d < 4; d++) {
                    const nx = cx + d4x[d], ny = cy + d4y[d];
                    if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
                    const ni = ny * w + nx;
                    if (!ext[ni] && !vis[ni]) {
                        vis[ni] = 1;
                        q[hTail++] = ni;
                    }
                }
            }
            if (hArea >= minHolePx) holes++;
        }
        return holes;
    }

    // Conservatively cleans border-touching edge slivers, specks, and disconnected corner-intruders
    // from an extracted rank or suit sub-box mask while strictly preserving multi-part glyphs
    // ('1' + '0' of '10', split strokes of '5'/'8'/'Q', and centered detached spade/club stems).
    function cleanSubBoxComponents(sub, gw, gh, isSuit, extSub) {
        const n = gw * gh;
        if (n < 16 || gw < 4 || gh < 4) return;
        const vis = new Uint8Array(n);
        const q = new Int32Array(n);
        const comps = [];
        const dx8 = [-1, 0, 1, -1, 1, -1, 0, 1];
        const dy8 = [-1, -1, -1, 0, 0, 1, 1, 1];

        for (let sy = 0; sy < gh; sy++) {
            for (let sx = 0; sx < gw; sx++) {
                const s = sy * gw + sx;
                if (sub[s] <= 0.22 || vis[s]) continue;
                let head = 0, tail = 0;
                q[tail++] = s;
                vis[s] = 1;
                let x0 = sx, x1 = sx, y0 = sy, y1 = sy;
                let area = 0, mass = 0, sumX = 0, sumY = 0, edgePx = 0, touchesExt = false;
                const px = [];
                while (head < tail) {
                    const cur = q[head++];
                    const cx = cur % gw, cy = (cur / gw) | 0;
                    const v = sub[cur];
                    px.push(cur);
                    area++;
                    mass += v;
                    sumX += cx * v;
                    sumY += cy * v;
                    if (cx < x0) x0 = cx;
                    if (cx > x1) x1 = cx;
                    if (cy < y0) y0 = cy;
                    if (cy > y1) y1 = cy;
                    let onEdge = (cx === 0 || cx === gw - 1 || cy === 0 || cy === gh - 1);
                    for (let d = 0; d < 8; d++) {
                        const nx = cx + dx8[d], ny = cy + dy8[d];
                        if (nx < 0 || nx >= gw || ny < 0 || ny >= gh) continue;
                        const ni = ny * gw + nx;
                        if (extSub && extSub[ni]) { touchesExt = true; onEdge = true; }
                        if (sub[ni] > 0.22 && !vis[ni]) {
                            vis[ni] = 1;
                            q[tail++] = ni;
                        }
                    }
                    if (onEdge) edgePx++;
                }
                const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
                const touchesEdge = touchesExt || (x0 === 0 || y0 === 0 || x1 === gw - 1 || y1 === gh - 1);
                comps.push({
                    x0, y0, x1, y1, cw, ch, area, mass, px,
                    cx: mass > 1e-4 ? sumX / mass : (x0 + x1) * 0.5,
                    cy: mass > 1e-4 ? sumY / mass : (y0 + y1) * 0.5,
                    touchesEdge,
                    touchesExt,
                    edgeFrac: edgePx / Math.max(1, area)
                });
            }
        }
        if (comps.length <= 1) return;

        // Identify the primary glyph/pip component (prefer large centered mass over thin border stripes)
        let main = comps[0];
        let bestMainScore = -1;
        for (const c of comps) {
            const isThinBorderBar = c.touchesEdge && (
                (c.cw <= 2 && (c.touchesExt || c.x0 === 0 || c.x1 === gw - 1)) ||
                (c.ch <= 2 && (c.touchesExt || c.y0 === 0 || c.y1 === gh - 1))
            );
            const sc = c.mass * (isThinBorderBar ? 0.20 : 1.0);
            if (sc > bestMainScore) {
                bestMainScore = sc;
                main = c;
            }
        }

        const dropped = [];
        const keptMask = new Uint8Array(n);
        for (const c of comps) {
            let drop = false;
            if (c !== main && c.touchesEdge) {
                const gapX = Math.max(0, Math.max(c.x0 - main.x1, main.x0 - c.x1));
                const gapY = Math.max(0, Math.max(c.y0 - main.y1, main.y0 - c.y1));
                const gapToMain = Math.max(gapX, gapY);

                // Rule 1: Thin 1-2px edge/exterior-glued border stripe (never matches tall '1' of '10' in rank boxes)
                const isFlatEdgeStripe = (
                    (c.cw <= 2 && (c.touchesExt || c.x0 === 0 || c.x1 === gw - 1) && (isSuit || c.ch < gh * 0.55 || c.edgeFrac >= 0.70)) ||
                    (c.ch <= 2 && (c.touchesExt || c.y0 === 0 || c.y1 === gh - 1))
                );
                if (isFlatEdgeStripe && c.mass < main.mass * (c.touchesExt ? 0.40 : 0.24)) {
                    drop = true;
                }
                // Rule 2: Tiny edge-touching speck or corner artifact
                if (!drop && c.mass < main.mass * 0.16 &&
                    c.area <= Math.max(6, Math.round(n * 0.045)) &&
                    (gapToMain >= 2 || c.edgeFrac >= 0.45)) {
                    drop = true;
                }
                if (!drop && isSuit) {
                    // Rule 3: Suit box corner/edge intruder from adjacent rank or border
                    // (strictly preserve centered detached spade/club stems near main!)
                    const isCenteredStem = (!c.touchesExt && c.cx >= gw * 0.26 && c.cx <= gw * 0.74 && gapToMain <= 2);
                    const inOuterMargin = (c.touchesExt || c.cx < gw * 0.24 || c.cx > gw * 0.76 || c.cy < gh * 0.20 || c.cy > gh * 0.80);
                    if (!isCenteredStem && c.mass < main.mass * 0.36 && (inOuterMargin || gapToMain >= 2)) {
                        drop = true;
                    }
                } else if (!drop && !isSuit) {
                    // Rule 4: Rank box corner intruder (e.g. suit pip tip) well below main digit height
                    // ('1' of '10' has c.ch >= 0.65 * main.ch, so it is NEVER dropped!)
                    if (c.mass < main.mass * 0.28 && c.ch < main.ch * 0.52 && gapToMain >= 2) {
                        drop = true;
                    }
                }
            }
            if (drop) {
                dropped.push(c);
            } else {
                for (let k = 0; k < c.px.length; k++) keptMask[c.px[k]] = 1;
            }
        }
        if (dropped.length === 0) return;

        // Dilate keptMask by 1px so we never erase soft AA halos belonging to kept strokes
        const keepHalo = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
            if (!keptMask[i]) continue;
            keepHalo[i] = 1;
            const cx = i % gw, cy = (i / gw) | 0;
            for (let d = 0; d < 8; d++) {
                const nx = cx + dx8[d], ny = cy + dy8[d];
                if (nx >= 0 && nx < gw && ny >= 0 && ny < gh) keepHalo[ny * gw + nx] = 1;
            }
        }
        for (const c of dropped) {
            for (let k = 0; k < c.px.length; k++) {
                const idx = c.px[k];
                sub[idx] = 0;
                const cx = idx % gw, cy = (idx / gw) | 0;
                for (let d = 0; d < 8; d++) {
                    const nx = cx + dx8[d], ny = cy + dy8[d];
                    if (nx < 0 || nx >= gw || ny < 0 || ny >= gh) continue;
                    const ni = ny * gw + nx;
                    if (!keepHalo[ni] && sub[ni] <= 0.22) sub[ni] = 0;
                }
            }
        }
    }

    // Rotate RGBA patch around its center so tilted Classic seat cards become upright
    function deskewRgbaPatch(rgba, imgW, imgH, box, angleRad, config) {
        const bx0 = Math.max(0, Math.floor(box.x));
        const by0 = Math.max(0, Math.floor(box.y));
        const bx1 = Math.min(imgW - 1, Math.ceil(box.x + box.w) - 1);
        const by1 = Math.min(imgH - 1, Math.ceil(box.y + box.h) - 1);
        const bw = Math.max(8, bx1 - bx0 + 1);
        const bh = Math.max(10, by1 - by0 + 1);
        const cx = bx0 + bw * 0.5;
        const cy = by0 + bh * 0.5;
        const cosA = Math.cos(angleRad);
        const sinA = Math.sin(angleRad);
        const absC = Math.abs(cosA);
        const absS = Math.abs(sinA);
        // Expand rotation buffer to full rotated bounding box so wide/foreshortened
        // Classic seat cards never clip off top/bottom rank or suit corners!
        const outW = Math.max(bw, Math.ceil(bw * absC + bh * absS));
        const outH = Math.max(bh, Math.ceil(bw * absS + bh * absC));
        const out = new Uint8ClampedArray(outW * outH * 4);
        const cc = (config && config.colorCalib) || {};
        const trimLumMin = Math.min(172, Math.max(140, (typeof cc.paperLumMin === 'number' ? cc.paperLumMin : 186) - 14));
        const trimSatMax = Math.max(46, (typeof cc.paperSatMax === 'number' ? cc.paperSatMax : 38) + 8);
        const feltGreenDelta = typeof cc.feltGreenDelta === 'number' ? cc.feltGreenDelta : 10;

        let wx0 = outW, wy0 = outH, wx1 = -1, wy1 = -1;
        let vx0 = outW, vy0 = outH, vx1 = -1, vy1 = -1;
        for (let oy = 0; oy < outH; oy++) {
            const dy = oy - outH * 0.5 + 0.5;
            for (let ox = 0; ox < outW; ox++) {
                const dx = ox - outW * 0.5 + 0.5;
                const sx = cx + dx * cosA - dy * sinA;
                const sy = cy + dx * sinA + dy * cosA;
                const di = (oy * outW + ox) * 4;
                if (sx >= bx0 && sx <= bx1 && sy >= by0 && sy <= by1) {
                    const ix = Math.floor(sx), iy = Math.floor(sy);
                    const ix1 = Math.min(bx1, ix + 1), iy1 = Math.min(by1, iy + 1);
                    const fx = sx - ix, fy = sy - iy;
                    const i00 = (iy * imgW + ix) * 4;
                    const i10 = (iy * imgW + ix1) * 4;
                    const i01 = (iy1 * imgW + ix) * 4;
                    const i11 = (iy1 * imgW + ix1) * 4;
                    const r = Math.round((rgba[i00] * (1 - fx) + rgba[i10] * fx) * (1 - fy) +
                                         (rgba[i01] * (1 - fx) + rgba[i11] * fx) * fy);
                    const g = Math.round((rgba[i00 + 1] * (1 - fx) + rgba[i10 + 1] * fx) * (1 - fy) +
                                         (rgba[i01 + 1] * (1 - fx) + rgba[i11 + 1] * fx) * fy);
                    const b = Math.round((rgba[i00 + 2] * (1 - fx) + rgba[i10 + 2] * fx) * (1 - fy) +
                                         (rgba[i01 + 2] * (1 - fx) + rgba[i11 + 2] * fx) * fy);
                    out[di] = r; out[di + 1] = g; out[di + 2] = b; out[di + 3] = 255;
                    if (ox < vx0) vx0 = ox;
                    if (ox > vx1) vx1 = ox;
                    if (oy < vy0) vy0 = oy;
                    if (oy > vy1) vy1 = oy;
                    if (!isTableFeltColor(r, g, b, pixelLum(r, g, b), feltGreenDelta) && isWhitePaper(r, g, b, trimLumMin, trimSatMax)) {
                        if (ox < wx0) wx0 = ox;
                        if (ox > wx1) wx1 = ox;
                        if (oy < wy0) wy0 = oy;
                        if (oy > wy1) wy1 = oy;
                    }
                } else {
                    // Pure green-felt padding outside rotated source box (ignored by felt & white filters)
                    out[di] = 20; out[di + 1] = 90; out[di + 2] = 40; out[di + 3] = 255;
                }
            }
        }
        // Trim outer felt corners left by rotating an axis-aligned bounding box (keep 1px pad for edge ink)
        let tx0 = 0, ty0 = 0, tx1 = outW - 1, ty1 = outH - 1;
        if (wx1 - wx0 >= 8 && wy1 - wy0 >= 10) {
            tx0 = Math.max(vx0 <= vx1 ? vx0 : 0, wx0 - 1);
            ty0 = Math.max(vy0 <= vy1 ? vy0 : 0, wy0 - 1);
            tx1 = Math.min(vx0 <= vx1 ? vx1 : outW - 1, wx1 + 1);
            ty1 = Math.min(vy0 <= vy1 ? vy1 : outH - 1, wy1 + 1);
        } else if (vx1 - vx0 >= 8 && vy1 - vy0 >= 10) {
            tx0 = vx0; ty0 = vy0; tx1 = vx1; ty1 = vy1;
        }
        const tw = tx1 - tx0 + 1, th = ty1 - ty0 + 1;
        if (tx0 > 0 || ty0 > 0 || tw !== outW || th !== outH) {
            const trimmed = new Uint8ClampedArray(tw * th * 4);
            for (let y = 0; y < th; y++) {
                const srcOff = ((ty0 + y) * outW + tx0) * 4;
                const dstOff = y * tw * 4;
                trimmed.set(out.subarray(srcOff, srcOff + tw * 4), dstOff);
            }
            return { rgba: trimmed, w: tw, h: th };
        }
        return { rgba: out, w: outW, h: outH };
    }

    // -----------------------------------------------------------------------
    // 3. Standardized Card Patch & Rank/Suit Feature Extractor
    // -----------------------------------------------------------------------
    function extractCardFeatures(rgba, imgW, imgH, box, opts) {
        const o = opts || {};
        const cfg = o.config || createDefaultConfig(o.modelType || 'infinite');
        const cc = cfg.colorCalib || {};
        const zoneKey = o.zoneKey || o.zone || 'player';
        const isInfiniteFourCorner = (cfg.modelType !== 'classic' && (zoneKey === 'dealer' || zoneKey === 'player' || zoneKey === 'hole'));
        const excludeBox = o.excludeBox || null;
        const deskewAngle = typeof o.deskewAngle === 'number' ? o.deskewAngle : 0;

        let localRgba = rgba;
        let lw = imgW, lh = imgH;
        let x0 = Math.max(0, Math.floor(box.x));
        let y0 = Math.max(0, Math.floor(box.y));
        let x1 = Math.min(imgW - 1, Math.ceil(box.x + box.w) - 1);
        let y1 = Math.min(imgH - 1, Math.ceil(box.y + box.h) - 1);
        let localExcl = excludeBox;

        let appliedDeskewAngle = 0;
        if (Math.abs(deskewAngle) >= 0.055) {
            const rot = deskewRgbaPatch(rgba, imgW, imgH, box, deskewAngle, cfg);
            localRgba = rot.rgba;
            lw = rot.w;
            lh = rot.h;
            x0 = 0; y0 = 0; x1 = lw - 1; y1 = lh - 1;
            localExcl = null;
            appliedDeskewAngle = deskewAngle;
        }

        const rw = x1 - x0 + 1;
        const rh = y1 - y0 + 1;
        if (rw < 6 || rh < 8) return null;
        const area = rw * rh;

        const paperLumMin = typeof cc.paperLumMin === 'number' ? cc.paperLumMin : 178;
        const paperSatMax = typeof cc.paperSatMax === 'number' ? cc.paperSatMax : 44;
        const feltGreenDelta = typeof cc.feltGreenDelta === 'number' ? cc.feltGreenDelta : 12;

        const whiteMask = sharedScratch.u8('ef_white', area);
        const inkMap = sharedScratch.f32('ef_ink', area);
        const redChromaMap = sharedScratch.f32('ef_rchr', area);
        const lums = sharedScratch.f32('ef_lums', area);
        const intWhite = sharedScratch.i32('ef_intw', (rw + 1) * (rh + 1));
        const neutHist = new Uint32Array(256);

        let whiteCount = 0, brightSum = 0;
        let borderWhite = 0, borderTot = 0;
        let neutCount = 0;
        const dimSatMax = Math.max(38, paperSatMax);

        for (let ly = 0; ly < rh; ly++) {
            const y = y0 + ly;
            for (let lx = 0; lx < rw; lx++) {
                const x = x0 + lx;
                const p = ly * rw + lx;
                if (localExcl &&
                    x >= localExcl.x && x < localExcl.x + localExcl.w &&
                    y >= localExcl.y && y < localExcl.y + localExcl.h) {
                    lums[p] = 235;
                    continue;
                }
                const idx = (y * lw + x) * 4;
                const r = localRgba[idx], g = localRgba[idx + 1], b = localRgba[idx + 2];
                const lum = pixelLum(r, g, b);
                lums[p] = lum;
                if (isWhitePaper(r, g, b, paperLumMin, paperSatMax)) {
                    whiteMask[p] = 1;
                    whiteCount++;
                    brightSum += lum;
                }
                if (lum >= 112) {
                    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
                    const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
                    const isFelt = isTableFeltColor(r, g, b, lum, feltGreenDelta);
                    const isSkin = (r > g + 16 && (r - b) > 30 && lum < 205);
                    if ((mx - mn) <= dimSatMax && !isFelt && !isSkin) {
                        const binL = Math.max(0, Math.min(255, Math.round(lum)));
                        neutHist[binL]++;
                        neutCount++;
                    }
                }
                if (lx <= 1 || lx >= rw - 2 || ly <= 1 || ly >= rh - 2) {
                    borderTot++;
                    if (whiteMask[p]) borderWhite++;
                }
            }
        }

        // Adaptive local paper normalization for dimmed / sitting-out cards ("WAIT FOR NEXT GAME")
        // where card paper is dimmed to lum ~140-176 instead of bright ~235 white.
        let whiteFrac = whiteCount / Math.max(1, area);
        if (whiteFrac < 0.24 && (neutCount / Math.max(1, area)) >= 0.22) {
            const targetRank = Math.max(1, Math.floor(neutCount * 0.78));
            let acc = 0, dimPaperLum = 0;
            for (let b = 112; b < 256; b++) {
                acc += neutHist[b];
                if (acc >= targetRank) { dimPaperLum = b; break; }
            }
            if (dimPaperLum >= 124) {
                const effPaperLumMin = Math.max(112, Math.round(dimPaperLum - 22));
                whiteMask.fill(0, 0, area);
                whiteCount = 0;
                brightSum = 0;
                borderWhite = 0;
                for (let ly = 0; ly < rh; ly++) {
                    const y = y0 + ly;
                    for (let lx = 0; lx < rw; lx++) {
                        const x = x0 + lx;
                        const p = ly * rw + lx;
                        if (localExcl &&
                            x >= localExcl.x && x < localExcl.x + localExcl.w &&
                            y >= localExcl.y && y < localExcl.y + localExcl.h) {
                            continue;
                        }
                        const idx = (y * lw + x) * 4;
                        const r = localRgba[idx], g = localRgba[idx + 1], b = localRgba[idx + 2];
                        const lum = lums[p];
                        const isFelt = isTableFeltColor(r, g, b, lum, feltGreenDelta);
                        const isSkin = (r > g + 16 && (r - b) > 30 && lum < 205);
                        if (!isFelt && !isSkin && isWhitePaper(r, g, b, effPaperLumMin, dimSatMax)) {
                            whiteMask[p] = 1;
                            whiteCount++;
                            brightSum += lum;
                        }
                        if ((lx <= 1 || lx >= rw - 2 || ly <= 1 || ly >= rh - 2) && whiteMask[p]) {
                            borderWhite++;
                        }
                    }
                }
                whiteFrac = whiteCount / Math.max(1, area);
            }
        }

        // Heal bright gold celebration coin/sparkle patches over an already-verified white card
        // (only if real neutral card paper exists, so standalone gold coins on dark felt are NEVER accepted!)
        if (whiteCount >= Math.max(20, Math.round(area * 0.12))) {
            const goldBridgeLum = Math.max(158, paperLumMin - 14);
            let healed = 0;
            for (let ly = 0; ly < rh; ly++) {
                const y = y0 + ly;
                for (let lx = 0; lx < rw; lx++) {
                    const p = ly * rw + lx;
                    if (whiteMask[p]) continue;
                    const x = x0 + lx;
                    const idx = (y * lw + x) * 4;
                    if (lums[p] >= goldBridgeLum && isGoldCoinOrSparkle(localRgba[idx], localRgba[idx + 1], localRgba[idx + 2])) {
                        whiteMask[p] = 1;
                        healed++;
                    }
                }
            }
            if (healed > 0) {
                whiteFrac = (whiteCount + healed) / Math.max(1, area);
            }
        }

        if (!o.forceExtract) {
            const minWPx = typeof o.minWhitePx === 'number' ? o.minWhitePx : 36;
            const minWFrac = typeof o.minWhiteFrac === 'number' ? o.minWhiteFrac : 0.20;
            if (whiteCount < Math.max(20, Math.round(minWPx * 0.65)) || whiteFrac < minWFrac) return null;
        }

        const paperLum = whiteCount > 0 ? (brightSum / whiteCount) : 232;
        const dimScale = Math.min(1.0, Math.max(0.55, paperLum / 225));
        const blackLumOff = typeof cc.blackLumOffset === 'number' ? cc.blackLumOffset : 44;
        const effBlackOff = Math.max(24, Math.round(blackLumOff * dimScale));
        const inkLumCutoff = Math.min(196, paperLum - Math.max(20, Math.round((blackLumOff - 8) * dimScale)));
        const darkInkCutoff = Math.min(154, paperLum - Math.max(32, Math.round((blackLumOff + 14) * dimScale)));
        const baseRedMinR = typeof cc.redMinR === 'number' ? cc.redMinR : 100;
        const baseRednessMin = typeof cc.rednessMin === 'number' ? cc.rednessMin : 28;
        const redMinR = Math.max(66, Math.round(baseRedMinR * dimScale));
        const rednessMin = Math.max(16, Math.round(baseRednessMin * dimScale));
        const redSatMin = Math.max(0.16, (typeof cc.redSatMin === 'number' ? cc.redSatMin : 0.21) * Math.max(0.82, dimScale));
        const redLumMax = paperLum - Math.max(11, Math.round(16 * dimScale));
        const redNormDenom = Math.max(44, 80 * dimScale);

        const isPhysicalZone = (zoneKey === 'hole' || zoneKey === 'dealerFelt' || zoneKey === 'seat' || zoneKey === 'playerArc');

        // Leak-proof 2D exterior felt & card-border flood-fill:
        // Seeds from table felt (green, purple/burgundy, brown/gold trim, blue) and dark card-border
        // perimeter runs, stopping at white card paper, crimson red ink, AND (when colored felt is present)
        // pure neutral black ink so edge-touching digits ('1' of '10', '3', '5') are NEVER eroded while
        // exterior table felt, felt gaps across adjacent cards/text, and 1px AA card borders are 100% masked!
        const exteriorMask = sharedScratch.u8('ef_ext', area);
        let extCount = 0;
        {
            const blockFlood = sharedScratch.u8('ef_bfl', area);
            const isFeltPx = sharedScratch.u8('ef_felt', area);
            const whiteWallLumMin = Math.max(152, Math.round(paperLum - 56));
            const whiteWallSatMax = Math.max(46, paperSatMax + 6);
            const pureBlkLumMax = Math.min(118, Math.round(paperLum * 0.56));

            for (let ly = 0; ly < rh; ly++) {
                const y = y0 + ly;
                const ro = ly * rw;
                for (let lx = 0; lx < rw; lx++) {
                    const p = ro + lx;
                    const x = x0 + lx;
                    const idx = (y * lw + x) * 4;
                    const r = localRgba[idx], g = localRgba[idx + 1], b = localRgba[idx + 2];
                    const lum = lums[p];
                    const felt = isTableFeltColor(r, g, b, lum, feltGreenDelta) || isGoldCoinOrSparkle(r, g, b);
                    if (felt) {
                        isFeltPx[p] = 1;
                        continue;
                    }
                    const maxGB = g > b ? g : b;
                    const redness = r - maxGB;
                    const mx = r > maxGB ? r : maxGB;
                    const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
                    const chr = mx - mn;
                    const isCrimsonRed = (r >= redMinR && redness >= rednessMin && lum < redLumMax);
                    const isWhiteWall = whiteMask[p] === 1 || (lum >= whiteWallLumMin && chr <= whiteWallSatMax);
                    if (isWhiteWall || isCrimsonRed) {
                        blockFlood[p] = 1;
                    } else if (lum < pureBlkLumMax && chr <= 14) {
                        blockFlood[p] = 2;
                    }
                }
            }

            let feltSeedCnt = 0;
            for (let lx = 0; lx < rw; lx++) {
                if (isFeltPx[lx]) feltSeedCnt++;
                if (rh > 1 && isFeltPx[(rh - 1) * rw + lx]) feltSeedCnt++;
            }
            for (let ly = 1; ly < rh - 1; ly++) {
                if (isFeltPx[ly * rw]) feltSeedCnt++;
                if (rw > 1 && isFeltPx[ly * rw + rw - 1]) feltSeedCnt++;
            }
            const hasColoredFeltOnBorder = (feltSeedCnt >= 4);

            const eqx = sharedScratch.i32('ef_eqx', area);
            const eqy = sharedScratch.i32('ef_eqy', area);
            let eHead = 0, eTail = 0;
            const pushExtSeed = (lx, ly) => {
                const p = ly * rw + lx;
                if (!exteriorMask[p]) {
                    exteriorMask[p] = 1;
                    eqx[eTail] = lx; eqy[eTail] = ly; eTail++;
                }
            };

            // Always seed colored table felt pixels on the outer perimeter
            for (let lx = 0; lx < rw; lx++) {
                if (isFeltPx[lx]) pushExtSeed(lx, 0);
                if (rh > 1 && isFeltPx[(rh - 1) * rw + lx]) pushExtSeed(lx, rh - 1);
            }
            for (let ly = 1; ly < rh - 1; ly++) {
                if (isFeltPx[ly * rw]) pushExtSeed(0, ly);
                if (rw > 1 && isFeltPx[ly * rw + rw - 1]) pushExtSeed(rw - 1, ly);
            }

            // On physical felt zones (Classic 7 / Hole), also seed contiguous non-card perimeter runs
            // (handles dark beveled card borders, dark inter-card shadow gaps, and neutral charcoal tables)
            if (isPhysicalZone) {
                const seedBorderRun = (coords, isAllowed) => {
                    const minRun = hasColoredFeltOnBorder ? 4 : Math.max(5, Math.round(Math.min(rw, rh) * 0.14));
                    let runStart = -1;
                    for (let i = 0; i <= coords.length; i++) {
                        const ok = i < coords.length && isAllowed(coords[i][0], coords[i][1]);
                        if (ok) {
                            if (runStart < 0) runStart = i;
                        } else if (runStart >= 0) {
                            const runLen = i - runStart;
                            let touchesFelt = false;
                            if (runLen < minRun && hasColoredFeltOnBorder) {
                                if (runStart > 0 && isFeltPx[coords[runStart - 1][1] * rw + coords[runStart - 1][0]]) touchesFelt = true;
                                if (i < coords.length && isFeltPx[coords[i][1] * rw + coords[i][0]]) touchesFelt = true;
                            }
                            if (runLen >= minRun || touchesFelt) {
                                for (let k = runStart; k < i; k++) pushExtSeed(coords[k][0], coords[k][1]);
                            }
                            runStart = -1;
                        }
                    }
                };
                const topEdge = [], botEdge = [], leftEdge = [], rightEdge = [];
                for (let lx = 0; lx < rw; lx++) { topEdge.push([lx, 0]); botEdge.push([lx, rh - 1]); }
                for (let ly = 0; ly < rh; ly++) { leftEdge.push([0, ly]); rightEdge.push([rw - 1, ly]); }
                const allowedFn = hasColoredFeltOnBorder
                    ? ((lx, ly) => {
                        const p = ly * rw + lx;
                        return blockFlood[p] === 0 && (isFeltPx[p] === 1 || lums[p] < paperLum - 28);
                    })
                    : ((lx, ly) => {
                        const p = ly * rw + lx;
                        return blockFlood[p] !== 1 && lums[p] < 105;
                    });
                seedBorderRun(topEdge, allowedFn);
                seedBorderRun(botEdge, allowedFn);
                seedBorderRun(leftEdge, allowedFn);
                seedBorderRun(rightEdge, allowedFn);
            }

            // 4-connected exterior BFS
            const edx = [-1, 1, 0, 0];
            const edy = [0, 0, -1, 1];
            while (eHead < eTail) {
                const cx = eqx[eHead], cy = eqy[eHead]; eHead++;
                for (let d = 0; d < 4; d++) {
                    const nx = cx + edx[d], ny = cy + edy[d];
                    if (nx < 0 || nx >= rw || ny < 0 || ny >= rh) continue;
                    const np = ny * rw + nx;
                    if (exteriorMask[np]) continue;
                    if (hasColoredFeltOnBorder) {
                        if (blockFlood[np] !== 0) continue;
                    } else {
                        if (blockFlood[np] === 1 || lums[np] >= 132) continue;
                    }
                    exteriorMask[np] = 1;
                    eqx[eTail] = nx; eqy[eTail] = ny; eTail++;
                }
            }
            extCount = eTail;

            // Absorb 1px anti-aliased card-edge fringe (colored or medium-grey transition pixels)
            // immediately touching exterior felt/shadow while strictly sparing deep neutral black ink!
            if (extCount > 0) {
                const extRing = sharedScratch.u8('ef_ering', area);
                const aaLumMin = Math.min(105, Math.round(paperLum * 0.48));
                for (let ly = 0; ly < rh; ly++) {
                    const ro = ly * rw;
                    const y = y0 + ly;
                    for (let lx = 0; lx < rw; lx++) {
                        const p = ro + lx;
                        if (exteriorMask[p] || whiteMask[p] || blockFlood[p] === 1) continue;
                        const touchesExt = (lx > 0 && exteriorMask[p - 1]) ||
                            (lx + 1 < rw && exteriorMask[p + 1]) ||
                            (ly > 0 && exteriorMask[p - rw]) ||
                            (ly + 1 < rh && exteriorMask[p + rw]);
                        if (!touchesExt) continue;
                        const idx = (y * lw + (x0 + lx)) * 4;
                        const r = localRgba[idx], g = localRgba[idx + 1], b = localRgba[idx + 2];
                        const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
                        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
                        const chr = mx - mn;
                        if (lums[p] >= aaLumMin || chr >= 12) {
                            extRing[p] = 1;
                        }
                    }
                }
                for (let p = 0; p < area; p++) {
                    if (extRing[p]) {
                        exteriorMask[p] = 1;
                        extCount++;
                    }
                }
            }
        }

        // O(1) integral-image white-paper enclosure check (replaces O(W*H*span) directional loops!)
        buildIntegralU8(whiteMask, rw, rh, intWhite);
        const cardInterior = sharedScratch.u8('ef_int', area);
        const spanX = Math.min(12, Math.max(5, Math.round(rw * 0.44)));
        const spanY = Math.min(14, Math.max(6, Math.round(rh * 0.38)));
        let interiorCount = 0;

        for (let ly = 0; ly < rh; ly++) {
            for (let lx = 0; lx < rw; lx++) {
                const p = ly * rw + lx;
                if (exteriorMask[p]) continue;
                if (whiteMask[p]) {
                    cardInterior[p] = 1;
                    interiorCount++;
                    continue;
                }
                const wL = rectSumIntegral(intWhite, rw, rh, lx - spanX, ly, lx - 1, ly) > 0;
                const wR = wL && rectSumIntegral(intWhite, rw, rh, lx + 1, ly, lx + spanX, ly) > 0;
                if (wL && wR) {
                    cardInterior[p] = 1;
                    interiorCount++;
                    continue;
                }
                const wU = rectSumIntegral(intWhite, rw, rh, lx, ly - spanY, lx, ly - 1) > 0;
                const wD = wU && rectSumIntegral(intWhite, rw, rh, lx, ly + 1, lx, ly + spanY) > 0;
                if (wU && wD) {
                    cardInterior[p] = 1;
                    interiorCount++;
                }
            }
        }

        // Build border-entering dealer-finger / skin occlusion mask on physical felt zones (Hole, Classic felt)
        // so a dealer's fingertip entering from the top/left/right edge over the top-left corner of a card
        // (e.g. sliding a 5♦, 10♦, 3♥, or 9♣ into the center Hole) is NEVER mistaken for red or black card ink,
        // allowing automatic 180° fallback to the unobstructed bottom-right corner — while strictly NEVER firing
        // on clean cards' interior blurred red digits, warm paper, or dark brown table felt!
        const skinOccluded = sharedScratch.u8('ef_skin', area);
        let skinCount = 0;
        let topLeftSkinCount = 0;
        let wX0 = rw, wY0 = rh, wX1 = -1, wY1 = -1;
        if (isPhysicalZone) {
            for (let ly = 0; ly < rh; ly++) {
                const ro = ly * rw;
                for (let lx = 0; lx < rw; lx++) {
                    if (whiteMask[ro + lx]) {
                        if (lx < wX0) wX0 = lx;
                        if (lx > wX1) wX1 = lx;
                        if (ly < wY0) wY0 = ly;
                        if (ly > wY1) wY1 = ly;
                    }
                }
            }
            if (wX1 < wX0) { wX0 = 0; wY0 = 0; wX1 = rw - 1; wY1 = rh - 1; }

            // Seed ONLY from dealer fingers entering across the top or upper left/right outer borders
            // (never the lower half where clean Hole cards have bottom-right inverted red digits or brown felt edges!)
            const sqx = sharedScratch.i32('ef_sqx', area);
            const sqy = sharedScratch.i32('ef_sqy', area);
            let sHead = 0, sTail = 0;
            const sideSeedMaxY = wY0 + Math.round((wY1 - wY0) * 0.45);
            for (let ly = 0; ly < rh; ly++) {
                const isTopBorder = (ly <= 2);
                if (!isTopBorder && ly > sideSeedMaxY) continue;
                const y = y0 + ly;
                for (let lx = 0; lx < rw; lx++) {
                    if (!isTopBorder && lx > 1 && lx < rw - 2) continue;
                    const p = ly * rw + lx;
                    if (whiteMask[p]) continue;
                    const idx = (y * lw + (x0 + lx)) * 4;
                    const r = localRgba[idx], g = localRgba[idx + 1], b = localRgba[idx + 2];
                    if (isDealerFingerSkin(r, g, b)) {
                        skinOccluded[p] = 1;
                        sqx[sTail] = lx; sqy[sTail] = ly; sTail++;
                    }
                }
            }
            const minBorderSeeds = Math.max(4, Math.min(8, Math.round(Math.min(rw, rh) * 0.14)));
            if (sTail >= minBorderSeeds) {
                skinCount = sTail;
                // 8-connected BFS flood-fill from verified border-entering finger skin into contiguous
                // fleshy skin + bright glossy pink fingernails/tips.
                // Stay bounded to the upper ~62% of the card height and strictly inside [wX0+3, wX1-3]
                // below row 4 so the flood NEVER crawls down the exterior card-to-felt brown border and
                // corrupts the clean bottom-right inverted rank corner!
                const maxFloodY = Math.min(rh, wY0 + Math.round(Math.max(12, wY1 - wY0) * 0.62));
                const innerX0 = Math.min(rw - 1, wX0 + 3);
                const innerX1 = Math.max(0, wX1 - 3);
                const sdx = [-1, 0, 1, -1, 1, -1, 0, 1];
                const sdy = [-1, -1, -1, 0, 0, 1, 1, 1];
                while (sHead < sTail) {
                    const cx = sqx[sHead], cy = sqy[sHead]; sHead++;
                    for (let d = 0; d < 8; d++) {
                        const nx = cx + sdx[d], ny = cy + sdy[d];
                        if (nx < 0 || nx >= rw || ny < 0 || ny >= maxFloodY) continue;
                        if (ny > 4 && (nx < innerX0 || nx > innerX1)) continue;
                        const np = ny * rw + nx;
                        if (skinOccluded[np]) continue;
                        const idx = ((y0 + ny) * lw + (x0 + nx)) * 4;
                        const r = localRgba[idx], g = localRgba[idx + 1], b = localRgba[idx + 2];
                        const maxGB = g > b ? g : b;
                        const redness = r - maxGB;
                        const isFlesh = !whiteMask[np] && isDealerFingerSkin(r, g, b);
                        // Bright glossy pink fingernails (e.g. [244,196,200], [205,167,174]) can exceed paperLum
                        // or pass whiteMask while still having redness 22..82 and high G/R, B/R ratios;
                        // clean white card paper stops at redness < 22 and crimson card ink stops at g < 0.64*r!
                        const isGlossyNail = (r >= 165 && g >= r * 0.64 && b >= r * 0.62 &&
                            g >= b - 14 && redness >= 22 && redness <= 82);
                        const isWarmTip = (!whiteMask[np] && r >= 132 && g >= r * 0.54 && b >= r * 0.48 &&
                            g >= b - 14 && redness >= 22 && redness <= 88 && lums[np] < paperLum - 4);
                        if (isFlesh || isGlossyNail || isWarmTip) {
                            skinOccluded[np] = 1;
                            skinCount++;
                            sqx[sTail] = nx; sqy[sTail] = ny; sTail++;
                        }
                    }
                }
                const cardW = Math.max(1, wX1 - wX0 + 1);
                const cardH = Math.max(1, wY1 - wY0 + 1);
                const tlX1 = Math.min(rw, wX0 + Math.max(1, Math.floor(cardW * 0.52)));
                const tlY1 = Math.min(rh, wY0 + Math.max(1, Math.floor(cardH * 0.48)));
                for (let ly = wY0; ly < tlY1; ly++) {
                    const ro = ly * rw;
                    for (let lx = wX0; lx < tlX1; lx++) {
                        if (skinOccluded[ro + lx]) topLeftSkinCount++;
                    }
                }
            } else if (sTail > 0) {
                for (let k = 0; k < sTail; k++) skinOccluded[sqy[k] * rw + sqx[k]] = 0;
            }
        }
        const tlCardArea = Math.max(1, Math.floor(Math.max(1, wX1 - wX0 + 1) * 0.52) * Math.floor(Math.max(1, wY1 - wY0 + 1) * 0.48));
        const topLeftSkinFrac = skinCount > 0 ? (topLeftSkinCount / tlCardArea) : 0;

        // Measure ink & chroma
        let redInk = 0, blackInk = 0, sumRedness = 0, sumSat = 0, inkPxCount = 0;
        let edgeGradSum = 0;

        for (let ly = 0; ly < rh; ly++) {
            const y = y0 + ly;
            for (let lx = 0; lx < rw; lx++) {
                const p = ly * rw + lx;
                if (lx > 0 && ly > 0) {
                    edgeGradSum += Math.abs(lums[p] - lums[p - 1]) + Math.abs(lums[p] - lums[p - rw]);
                }
                if (!cardInterior[p]) continue;
                if (isPhysicalZone && skinOccluded[p]) continue;
                const x = x0 + lx;
                if (localExcl &&
                    x >= localExcl.x && x < localExcl.x + localExcl.w &&
                    y >= localExcl.y && y < localExcl.y + localExcl.h) {
                    continue;
                }
                const idx = (y * lw + x) * 4;
                const r = localRgba[idx], g = localRgba[idx + 1], b = localRgba[idx + 2];
                const lum = lums[p];
                if (isTableFeltColor(r, g, b, lum, feltGreenDelta)) continue;
                if (isGoldCoinOrSparkle(r, g, b)) continue;

                const maxGB = g > b ? g : b;
                const redness = r - maxGB;
                const mx = r > maxGB ? r : maxGB;
                const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
                const sat = mx > 0 ? (mx - mn) / mx : 0;

                const isRed = (r >= redMinR && redness >= rednessMin && sat >= redSatMin && lum < redLumMax);
                const isBlk = (lum <= inkLumCutoff && redness < rednessMin - 4);

                if (isRed) {
                    const w = Math.min(1.0, Math.max(0.35, (redness - (rednessMin - 10)) / redNormDenom));
                    redInk += w;
                    inkMap[p] = w;
                    redChromaMap[p] = Math.min(1.0, redness / Math.max(55, 95 * dimScale));
                    sumRedness += redness;
                    sumSat += sat;
                    inkPxCount++;
                } else if (isBlk) {
                    const w = Math.min(1.0, Math.max(0.25, (paperLum - lum) / Math.max(36, paperLum - 28)));
                    if (lum <= darkInkCutoff) blackInk += w;
                    inkMap[p] = w;
                    redChromaMap[p] = Math.max(-1.0, (redness - 10) / 50);
                    sumRedness += redness;
                    sumSat += sat;
                    inkPxCount++;
                }
            }
        }

        const totalInk = redInk + blackInk;
        const minInk = typeof o.minInk === 'number' ? o.minInk : 12.0;
        if (!o.forceExtract && totalInk < minInk) return null;

        let redRatio = totalInk > 1e-4 ? (redInk / totalInk) : 0;
        const redThresh = typeof cc.redRatioRed === 'number' ? cc.redRatioRed : 0.38;
        const blkThresh = typeof cc.redRatioBlack === 'number' ? cc.redRatioBlack : 0.24;
        let color = null;
        let colorConf = 0.5;
        if (redRatio >= redThresh) {
            color = 'R';
            colorConf = Math.min(0.999, 0.58 + (redRatio - redThresh) / Math.max(0.15, 1 - redThresh) * 0.42);
        } else if (redRatio <= blkThresh) {
            color = 'B';
            colorConf = Math.min(0.999, 0.58 + (blkThresh - redRatio) / Math.max(0.10, blkThresh) * 0.42);
        } else if (o.forceExtract) {
            color = redRatio >= 0.31 ? 'R' : 'B';
            colorConf = 0.52;
        } else {
            return null;
        }

        // Binarize ink for connected-component glyph/pip isolation
        const bin = sharedScratch.u8('ef_bin', area);
        const binBlkCut = paperLum - Math.max(24, effBlackOff);
        // On the 1px outer perimeter of the white card (where bright paper anti-aliases into dark felt),
        // grey transition pixels (lum ~165-205) can otherwise pass whiteMask AND binBlkCut simultaneously,
        // forming a fake 1px dark bar across y=0 that bridges the top-left rank into the top-right suit
        // (turning e.g. '6♣' or '3♣' into a wide '10'!). Require true dark ink on card-perimeter pixels.
        const borderBlkCut = Math.min(binBlkCut, darkInkCutoff);
        for (let ly = 0; ly < rh; ly++) {
            const y = y0 + ly;
            const atYEdge = (ly === 0 || ly === rh - 1);
            for (let lx = 0; lx < rw; lx++) {
                const p = ly * rw + lx;
                if (!cardInterior[p]) continue;
                if (isPhysicalZone && skinOccluded[p]) continue;
                const x = x0 + lx;
                if (localExcl &&
                    x >= localExcl.x && x < localExcl.x + localExcl.w &&
                    y >= localExcl.y && y < localExcl.y + localExcl.h) {
                    continue;
                }
                const idx = (y * lw + x) * 4;
                const r = localRgba[idx], g = localRgba[idx + 1], b = localRgba[idx + 2];
                const lum = lums[p];
                if (isTableFeltColor(r, g, b, lum, feltGreenDelta)) continue;
                if (isGoldCoinOrSparkle(r, g, b)) continue;
                const redness = r - (g > b ? g : b);
                if (color === 'R') {
                    if (r >= redMinR && redness >= rednessMin && lum < redLumMax) bin[p] = 1;
                } else {
                    const isCardPerimeter = atYEdge || lx === 0 || lx === rw - 1 ||
                        !cardInterior[p - rw] || !cardInterior[p + rw] || !cardInterior[p - 1] || !cardInterior[p + 1];
                    const cut = isCardPerimeter ? borderBlkCut : binBlkCut;
                    if (lum <= cut && redness < rednessMin) bin[p] = 1;
                }
            }
        }

        const vis = sharedScratch.u8('ef_vis', area);
        const qx = sharedScratch.i32('ef_qx', area);
        const qy = sharedScratch.i32('ef_qy', area);
        const blobs = [];
        const dx8 = [-1, 0, 1, -1, 1, -1, 0, 1];
        const dy8 = [-1, -1, -1, 0, 0, 1, 1, 1];

        for (let sy = 0; sy < rh; sy++) {
            for (let sx = 0; sx < rw; sx++) {
                const sIdx = sy * rw + sx;
                if (!bin[sIdx] || vis[sIdx]) continue;
                let head = 0, tail = 0;
                qx[tail] = sx; qy[tail] = sy; tail++;
                vis[sIdx] = 1;
                let bx0 = sx, bx1 = sx, by0 = sy, by1 = sy, bArea = 0;
                const pixels = [];
                while (head < tail) {
                    const cx = qx[head], cy = qy[head]; head++;
                    bArea++;
                    pixels.push(cx, cy);
                    if (cx < bx0) bx0 = cx;
                    if (cx > bx1) bx1 = cx;
                    if (cy < by0) by0 = cy;
                    if (cy > by1) by1 = cy;
                    for (let d = 0; d < 8; d++) {
                        const nx = cx + dx8[d], ny = cy + dy8[d];
                        if (nx < 0 || nx >= rw || ny < 0 || ny >= rh) continue;
                        const nIdx = ny * rw + nx;
                        if (bin[nIdx] && !vis[nIdx]) {
                            vis[nIdx] = 1;
                            qx[tail] = nx; qy[tail] = ny; tail++;
                        }
                    }
                }
                const bw = bx1 - bx0 + 1;
                const bh = by1 - by0 + 1;
                // Ignore 1-2px anti-aliased dark card-edge stripes glued to the outer left/right border
                // (common on perspective-sheared Split cards after bilinear un-shearing!)
                const isOuterEdgeStripe = ((bx0 === 0 || bx1 === rw - 1) && bw <= 2);
                if (!isOuterEdgeStripe && bArea >= 5 && bw >= 2 && bh >= 4) {
                    const holes = countComponentHoles(pixels, bx0, by0, bw, bh);
                    blobs.push({ bx0, by0, bx1, by1, bw, bh, area: bArea, holes, pixels });
                }
            }
        }

        if (!o.forceExtract && blobs.length === 0) return null;

        const skinTouchPad = Math.max(2, Math.min(5, Math.round(Math.min(rw, rh) * 0.08)));
        const blobTouchesSkin = (b) => {
            if (!isPhysicalZone || skinCount === 0 || !b) return false;
            const sx0 = Math.max(wX0, b.bx0 - skinTouchPad);
            const sy0 = Math.max(wY0, b.by0 - skinTouchPad);
            const sx1 = Math.min(wX1, b.bx1 + skinTouchPad);
            const sy1 = Math.min(wY1, b.by1 + skinTouchPad);
            for (let ly = sy0; ly <= sy1; ly++) {
                const ro = ly * rw;
                for (let lx = sx0; lx <= sx1; lx++) {
                    if (skinOccluded[ro + lx]) return true;
                }
            }
            return false;
        };

        const zoneAnchor = o.customAnchors || (cfg.anchors && cfg.anchors[zoneKey]) || null;
        const isNarrowStrip = (rw < rh * 0.58);

        // Split fused Rank+Suit wide blobs (common on Evolution '10♠', '10♣', '10♥' where '0' and the
        // top-right suit pip bridge via anti-aliasing, OR where bottom-left '♣' bridges into the
        // bottom-right inverted '0' — including on narrow dealer strips and excludeBox-clipped cards!).
        if (blobs.length > 0) {
            const unsplit = [];
            const makeBlobFromPixels = (pxList) => {
                if (pxList.length < 10) return null; // 5 pixels * 2 coords
                let bx0 = rw, by0 = rh, bx1 = -1, by1 = -1;
                for (let k = 0; k < pxList.length; k += 2) {
                    const cx = pxList[k], cy = pxList[k + 1];
                    if (cx < bx0) bx0 = cx;
                    if (cx > bx1) bx1 = cx;
                    if (cy < by0) by0 = cy;
                    if (cy > by1) by1 = cy;
                }
                const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
                if (bw < 2 || bh < 4) return null;
                const holes = countComponentHoles(pxList, bx0, by0, bw, bh);
                return { bx0, by0, bx1, by1, bw, bh, area: pxList.length >> 1, holes, pixels: pxList };
            };
            const evalValleyCol = (b, x, preferX) => {
                let inkSum = 0, darkCnt = 0;
                let firstInkY = -1, lastInkY = -1;
                for (let y = b.by0; y <= b.by1; y++) {
                    const p = y * rw + x;
                    if (bin[p]) {
                        inkSum += inkMap[p];
                        if (lums[p] <= darkInkCutoff || (color === 'R' && inkMap[p] >= 0.72)) darkCnt++;
                        if (firstInkY < 0) firstInkY = y;
                        lastInkY = y;
                    }
                }
                let whiteInside = 0;
                if (firstInkY >= 0 && lastInkY > firstInkY + 1) {
                    for (let y = firstInkY + 1; y < lastInkY; y++) {
                        if (!bin[y * rw + x]) whiteInside++;
                    }
                }
                // Strongly penalize cutting vertically through an enclosed digit loop (e.g. hollow middle of '0', '8', 'Q')
                const nearTop = firstInkY >= 0 && firstInkY <= b.by0 + Math.max(2, Math.round(b.bh * 0.30));
                const nearBot = lastInkY >= 0 && lastInkY >= b.by1 - Math.max(2, Math.round(b.bh * 0.30));
                const cutsLoop = (whiteInside >= 2 && nearTop && nearBot);
                const fullVertStroke = (firstInkY >= 0 && (lastInkY - firstInkY + 1) >= b.bh * 0.68 && whiteInside === 0);
                const cost = inkSum * 10 + darkCnt * 6 + (cutsLoop ? 60 : 0) + (fullVertStroke ? 14 : 0) + Math.abs(x - preferX) * 0.20;
                return { cost, darkCnt, cutsLoop };
            };
            for (const b of blobs) {
                const inTop = (0.5 * (b.by0 + b.by1)) < rh * 0.50;
                const isTopFused = (
                    !isNarrowStrip && inTop &&
                    b.bw > rw * 0.56 && b.bw >= b.bh * 1.48 &&
                    b.bx0 < rw * 0.35 && b.bx1 > rw * 0.65 && b.bh <= rh * 0.65
                );
                const isBotFullFused = (
                    !isNarrowStrip && !inTop &&
                    b.bw > rw * 0.55 && b.bw >= b.bh * 1.38 &&
                    b.bx0 < rw * 0.35 && b.bx1 > rw * 0.65 && b.bh <= rh * 0.55
                );
                // Partial bottom fusion: bottom-left pip (e.g. '♣') bridged into the left vertical arc of
                // bottom-right '0' on excludeBox-clipped player cards (bw/bh >= 1.38) or narrow dealer strips.
                // Requiring rb.bh >= 0.72 * b.bh below prevents ever slicing off a standalone '♣' right lobe!
                const isBotPartialFused = (
                    !isBotFullFused && !inTop &&
                    b.by0 >= rh * 0.46 && b.bh >= 6 && b.bh <= rh * 0.50 &&
                    b.bx0 < rw * 0.38 &&
                    (b.bw >= b.bh * 1.38 || (isNarrowStrip && b.bx1 >= rw - 2 && b.bw >= b.bh * 1.15))
                );

                if (isTopFused || isBotFullFused || isBotPartialFused) {
                    let srchLo, srchHi, preferX;
                    if (isTopFused) {
                        srchLo = Math.max(b.bx0 + Math.max(4, Math.round(b.bh * 0.45)), Math.round(rw * 0.42));
                        srchHi = Math.min(b.bx1 - 2, Math.round(rw * 0.88));
                        preferX = Math.min(rw * 0.60, Math.max(rw * 0.52, b.bx0 + b.bh * 1.15));
                    } else if (isBotFullFused) {
                        srchLo = Math.max(b.bx0 + Math.max(4, Math.round(b.bh * 0.55)), Math.round(rw * 0.28));
                        srchHi = Math.min(b.bx1 - 3, Math.round(rw * 0.65));
                        preferX = Math.min(rw * 0.46, b.bx0 + b.bh * 0.92);
                    } else {
                        srchLo = Math.max(b.bx0 + Math.round(b.bh * 0.68), b.bx0 + 5);
                        srchHi = Math.min(b.bx1 - 2, Math.round(b.bx0 + b.bh * 1.22));
                        preferX = b.bx0 + b.bh * 0.92;
                    }
                    if (srchLo <= srchHi) {
                        let bestX = Math.round(preferX);
                        let bestEval = { cost: 1e18, darkCnt: 999, cutsLoop: true };
                        for (let x = srchLo; x <= srchHi; x++) {
                            const ev = evalValleyCol(b, x, preferX);
                            if (ev.cost < bestEval.cost) {
                                bestEval = ev;
                                bestX = x;
                            }
                        }
                        // For partial bottom fusion, require a genuine thin bridge (not a solid single glyph!)
                        const partialOk = !isBotPartialFused || (!bestEval.cutsLoop && bestEval.darkCnt <= Math.max(3, Math.floor(b.bh * 0.52)));
                        if (partialOk) {
                            const leftPx = [], rightPx = [];
                            for (let k = 0; k < b.pixels.length; k += 2) {
                                const cx = b.pixels[k], cy = b.pixels[k + 1];
                                if (cx < bestX) { leftPx.push(cx, cy); }
                                else if (cx > bestX) { rightPx.push(cx, cy); }
                            }
                            const lb = makeBlobFromPixels(leftPx);
                            const rb = makeBlobFromPixels(rightPx);
                            // For partial bottom fusion, ensure the right half is a tall intruding digit stroke (e.g. '0'),
                            // NOT the short middle right lobe of a standalone '♣'!
                            const partialRbOk = !isBotPartialFused || (rb && rb.bh >= Math.round(b.bh * 0.60) && rb.by0 <= b.by0 + Math.max(2, Math.round(b.bh * 0.28)));
                            if (lb && rb && partialRbOk) {
                                unsplit.push(lb, rb);
                                continue;
                            } else if (lb && isTopFused &&
                                       lb.bw >= Math.max(4, Math.round(b.bh * 0.65)) && b.bx1 >= rw - 2) {
                                // Cleanly shed a tiny 1-2px right-edge intruder sliver fused to the right edge
                                unsplit.push(lb);
                                continue;
                            }
                        }
                    }
                }
                unsplit.push(b);
            }
            blobs.length = 0;
            for (const b of unsplit) blobs.push(b);
        }
        blobs.sort((a, b) => (a.by0 - b.by0) || (a.bx0 - b.bx0));

        // When an explicit user/zone anchor is drawn over a card overlapped by an opposite-color
        // neighbor (common on fanned Classic 7-Seat hands, e.g. black 10♠ overlapped by red K♥),
        // determine ink color directly inside the explicit anchor box(es) so dark/red glyphs
        // aren't suppressed by the overlapping neighbor card's ink color or skin mask.
        let explicitTargetColor = color;
        let explicitColorStats = null;
        const hasExpRankAnchor = !!(zoneAnchor && Array.isArray(zoneAnchor.rank) && zoneAnchor.rank.length === 4);
        const hasExpSuitAnchor = !!(zoneAnchor && Array.isArray(zoneAnchor.suit) && zoneAnchor.suit.length === 4);
        if (hasExpRankAnchor || hasExpSuitAnchor) {
            let expRed = 0, expBlk = 0;
            const scanExpAnchor = (arr) => {
                const ex0 = Math.max(0, Math.min(rw - 2, Math.floor(arr[0] * rw)));
                const ey0 = Math.max(0, Math.min(rh - 2, Math.floor(arr[1] * rh)));
                const ex1 = Math.min(rw - 1, Math.max(ex0 + 1, Math.ceil((arr[0] + arr[2]) * rw) - 1));
                const ey1 = Math.min(rh - 1, Math.max(ey0 + 1, Math.ceil((arr[1] + arr[3]) * rh) - 1));
                for (let ly = ey0; ly <= ey1; ly++) {
                    const y = y0 + ly;
                    for (let lx = ex0; lx <= ex1; lx++) {
                        const x = x0 + lx;
                        const p = ly * rw + lx;
                        if (exteriorMask[p]) continue;
                        const idx = (y * lw + x) * 4;
                        const r = localRgba[idx], g = localRgba[idx + 1], b = localRgba[idx + 2];
                        const lum = lums[p];
                        if (isTableFeltColor(r, g, b, lum, feltGreenDelta)) continue;
                        if (isGoldCoinOrSparkle(r, g, b)) continue;
                        const maxGB = g > b ? g : b;
                        const redness = r - maxGB;
                        const mx = r > maxGB ? r : maxGB;
                        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
                        const sat = mx > 0 ? (mx - mn) / mx : 0;
                        if (r >= redMinR && redness >= rednessMin && sat >= redSatMin && lum < redLumMax) {
                            expRed += Math.min(1.0, Math.max(0.35, (redness - (rednessMin - 10)) / redNormDenom));
                        } else if (lum <= darkInkCutoff && redness < rednessMin - 4) {
                            expBlk += Math.min(1.0, Math.max(0.25, (paperLum - lum) / Math.max(36, paperLum - 28)));
                        }
                    }
                }
            };
            if (hasExpRankAnchor) scanExpAnchor(zoneAnchor.rank);
            if (hasExpSuitAnchor) scanExpAnchor(zoneAnchor.suit);
            const expTot = expRed + expBlk;
            if (expTot >= 3.0) {
                const expRatio = expRed / expTot;
                if (expRatio >= redThresh) {
                    explicitTargetColor = 'R';
                    explicitColorStats = {
                        color: 'R',
                        redInk: expRed,
                        blackInk: expBlk,
                        redRatio: expRatio,
                        colorConf: Math.min(0.999, 0.58 + (expRatio - redThresh) / Math.max(0.15, 1 - redThresh) * 0.42)
                    };
                } else if (expRatio <= blkThresh) {
                    explicitTargetColor = 'B';
                    explicitColorStats = {
                        color: 'B',
                        redInk: expRed,
                        blackInk: expBlk,
                        redRatio: expRatio,
                        colorConf: Math.min(0.999, 0.58 + (blkThresh - expRatio) / Math.max(0.10, blkThresh) * 0.42)
                    };
                }
            }
        }

        // Helper used only when an explicit user/zone anchor box covers edge-touching ink
        // that cardInterior clipped off (e.g., top-edge rank digits or bottom-edge stacked pips),
        // or when an overlapping neighbor card polluted the whole-patch ink color.
        const sampleExplicitPixel = (lx, ly, allowAnyInk) => {
            const p = ly * rw + lx;
            if (exteriorMask[p]) return { ink: 0, chr: 0 };
            const x = x0 + lx, y = y0 + ly;
            const idx = (y * lw + x) * 4;
            const r = localRgba[idx], g = localRgba[idx + 1], b = localRgba[idx + 2];
            const lum = lums[p];
            if (isTableFeltColor(r, g, b, lum, feltGreenDelta)) return { ink: 0, chr: 0 };
            if (isGoldCoinOrSparkle(r, g, b)) return { ink: 0, chr: 0 };
            const maxGB = g > b ? g : b;
            const redness = r - maxGB;
            const mx = r > maxGB ? r : maxGB;
            const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
            const sat = mx > 0 ? (mx - mn) / mx : 0;
            const isRedPx = (r >= redMinR && redness >= rednessMin && sat >= redSatMin && lum < redLumMax);
            const touchesExt = (lx > 0 && exteriorMask[p - 1]) || (lx + 1 < rw && exteriorMask[p + 1]) ||
                (ly > 0 && exteriorMask[p - rw]) || (ly + 1 < rh && exteriorMask[p + rw]);
            const blkCut = touchesExt ? darkInkCutoff : inkLumCutoff;
            const isBlkPx = (lum <= blkCut && redness < rednessMin);
            if ((explicitTargetColor === 'R' || allowAnyInk) && isRedPx) {
                return {
                    ink: Math.min(1.0, Math.max(0.65, (redness - (rednessMin - 10)) / redNormDenom)),
                    chr: Math.min(1.0, redness / Math.max(55, 95 * dimScale))
                };
            }
            if ((explicitTargetColor === 'B' || allowAnyInk) && isBlkPx) {
                const w = Math.min(1.0, Math.max(0.25, (paperLum - lum) / Math.max(36, paperLum - 28)));
                const strong = lum <= binBlkCut;
                return {
                    ink: strong ? Math.max(0.70, w) : (w * 0.45),
                    chr: Math.max(-1.0, (redness - 10) / 50)
                };
            }
            return { ink: 0, chr: explicitTargetColor === 'R' ? Math.min(1.0, redness / Math.max(55, 95 * dimScale)) : Math.max(-1.0, (redness - 10) / 50) };
        };

        // --- A. Locate Rank Sub-Box & Extract 20x24 Rank Features ---
        let rankBox = null;
        let usedExplicitRankAnchor = false;
        let rankBlobCount = 0;
        let rankHoleCount = 0;
        let rankBlobs = [];

        if (zoneAnchor && Array.isArray(zoneAnchor.rank) && zoneAnchor.rank.length === 4) {
            const ar = zoneAnchor.rank;
            const rx0 = Math.max(0, Math.min(rw - 2, Math.floor(ar[0] * rw)));
            const ry0 = Math.max(0, Math.min(rh - 2, Math.floor(ar[1] * rh)));
            const rx1 = Math.min(rw - 1, Math.max(rx0 + 1, Math.ceil((ar[0] + ar[2]) * rw) - 1));
            const ry1 = Math.min(rh - 1, Math.max(ry0 + 1, Math.ceil((ar[1] + ar[3]) * rh) - 1));
            if (rx1 > rx0 && ry1 > ry0) {
                rankBox = { x0: rx0, y0: ry0, x1: rx1, y1: ry1 };
                usedExplicitRankAnchor = true;
                for (const b of blobs) {
                    const cx = 0.5 * (b.bx0 + b.bx1), cy = 0.5 * (b.by0 + b.by1);
                    if (cx >= rx0 && cx <= rx1 && cy >= ry0 && cy <= ry1) {
                        rankBlobCount++;
                        rankHoleCount += b.holes;
                    }
                }
            }
        }

        if (!rankBox && blobs.length > 0) {
            // Check whether a clean unobstructed bottom-right 180°-rotated rank exists (including
            // compressed physical Hole digits like 5, 8, 9, K, J split into 2-3 nearby ink fragments!)
            // so a finger-occluded top-left corner automatically falls back to the clean bottom-right corner!
            let brUnionY0 = rh, brUnionY1 = -1, brUnionX0 = rw, brUnionX1 = -1;
            const brMinBh = (isPhysicalZone && skinCount > 0) ? Math.max(4, Math.round(rh * 0.10)) : Math.max(5, Math.round(rh * 0.12));
            for (const b of blobs) {
                const cx = 0.5 * (b.bx0 + b.bx1), cy = 0.5 * (b.by0 + b.by1);
                if (cx >= rw * 0.45 && cy >= rh * 0.46 && b.bh <= rh * 0.68 && !blobTouchesSkin(b)) {
                    if (b.bx0 < brUnionX0) brUnionX0 = b.bx0;
                    if (b.bx1 > brUnionX1) brUnionX1 = b.bx1;
                    if (b.by0 < brUnionY0) brUnionY0 = b.by0;
                    if (b.by1 > brUnionY1) brUnionY1 = b.by1;
                }
            }
            const brUnionH = brUnionY1 >= brUnionY0 ? (brUnionY1 - brUnionY0 + 1) : 0;
            const hasCleanBottomRight = isPhysicalZone && !isNarrowStrip && skinCount > 0 &&
                brUnionH >= Math.max(5, Math.round(rh * 0.12)) && brUnionH <= rh * 0.68;

            // Find primary top-left rank glyph blob (allowing narrow '1' of '10' with bw >= 2!)
            let primary = null;
            let bestScore = -1e9;
            if (!(hasCleanBottomRight && topLeftSkinFrac >= 0.14)) {
                for (const b of blobs) {
                    if (b.by0 > rh * 0.48) continue;
                    if (!isNarrowStrip && (b.bx0 > rw * 0.48 || 0.5 * (b.bx0 + b.bx1) > rw * 0.54)) continue;
                    if (b.bh < Math.max(5, rh * 0.12) || b.bh > rh * 0.68) continue;
                    if (hasCleanBottomRight && blobTouchesSkin(b)) continue;
                    const sc = -b.by0 * 1.8 - b.bx0 * 1.3 + Math.min(18, b.bh) * 0.9;
                    if (sc > bestScore) {
                        bestScore = sc;
                        primary = b;
                    }
                }
            }
            if (!primary && !isNarrowStrip) {
                // Top-left is covered (e.g., dealer finger or hit/bust card above-left):
                // fall back to the bottom-right 180°-rotated rank corner before picking a top-right suit pip!
                let brScore = -1e9;
                for (const b of blobs) {
                    const cx = 0.5 * (b.bx0 + b.bx1), cy = 0.5 * (b.by0 + b.by1);
                    if (cx < rw * 0.45 || cy < rh * 0.46) continue;
                    if (b.bh < brMinBh || b.bh > rh * 0.68) continue;
                    const skinPen = blobTouchesSkin(b) ? -20 : 0;
                    const sc = b.by1 * 1.5 + b.bx1 * 1.2 + Math.min(18, b.bh) * 0.9 + skinPen;
                    if (sc > brScore) {
                        brScore = sc;
                        primary = b;
                    }
                }
            }
            if (!primary) {
                // If a dealer finger covered the top-left corner AND no unobstructed bottom-right rank
                // exists yet (e.g. card only halfway into the Hole), do NOT hallucinate a rank from a suit pip!
                if (isPhysicalZone && !isNarrowStrip && skinCount > 0 && !o.forceExtract) return null;
                primary = blobs[0];
            }
            let rx0 = primary.bx0, ry0 = primary.by0, rx1 = primary.bx1, ry1 = primary.by1;
            rankBlobCount = 1;
            rankHoleCount = primary.holes;
            rankBlobs = [primary];

            const primaryInTopHalf = (0.5 * (primary.by0 + primary.by1)) < rh * 0.50 &&
                (isNarrowStrip || (0.5 * (primary.bx0 + primary.bx1)) < rw * 0.48);
            if (!primaryInTopHalf && isPhysicalZone && !isNarrowStrip) {
                // Physical Hole/Classic bottom-right inverted rank corner:
                // Reconstruct digits split into 2-3 nearby ink fragments by 4:2:0 video compression
                // (e.g. '5', '8', '9', 'K', 'J') as well as inverted '10', while strictly excluding
                // the bottom-left suit pip (< 42% width) and top-right suit pip!
                const merged = new Set([primary]);
                const maxFragGapX = Math.max(3, Math.round(rw * 0.13));
                const maxFragGapY = Math.max(3, Math.round(rh * 0.16));
                const brMinY = Math.max(rh * 0.32, Math.min(rh * 0.46, primary.by0 - Math.max(4, Math.round(rh * 0.08))));
                let changed = true;
                while (changed) {
                    changed = false;
                    for (const nb of blobs) {
                        if (merged.has(nb) || blobTouchesSkin(nb)) continue;
                        if (nb.bx0 < rw * 0.42 || nb.by0 < brMinY) continue;
                        // Skip faint center barcode blobs sitting in the middle of physical Hole cards
                        if (nb.bx1 < rw * 0.58 && nb.by1 < rh * 0.62) continue;
                        const gapX = Math.max(0, Math.max(nb.bx0 - rx1, rx0 - nb.bx1));
                        const gapY = Math.max(0, Math.max(nb.by0 - ry1, ry0 - nb.by1));
                        if (gapX > maxFragGapX || gapY > maxFragGapY) continue;
                        const nx0 = Math.min(rx0, nb.bx0);
                        const ny0 = Math.min(ry0, nb.by0);
                        const nx1 = Math.max(rx1, nb.bx1);
                        const ny1 = Math.max(ry1, nb.by1);
                        const nW = nx1 - nx0 + 1;
                        const nH = ny1 - ny0 + 1;
                        if (nW <= Math.max(rw * 0.46, nH * 2.15) && nH <= rh * 0.46) {
                            rx0 = nx0; ry0 = ny0; rx1 = nx1; ry1 = ny1;
                            merged.add(nb);
                            rankBlobs.push(nb);
                            rankHoleCount += nb.holes;
                            changed = true;
                        }
                    }
                }
                // Count distinct side-by-side full-height digits (so a broken single '5' keeps rankBlobCount=1 while '10' gets 2!)
                let tallSiblings = 0;
                const boxH = Math.max(1, ry1 - ry0 + 1);
                for (const mb of merged) {
                    if (mb.bh >= boxH * 0.68) tallSiblings++;
                }
                rankBlobCount = Math.max(1, Math.min(2, tallSiblings));
            } else {
                // Group adjacent second digit for '10' (either immediately right for upright '10',
                // or left if primary landed on '0' or bottom-right inverted '10'), while refusing
                // to merge with the top-right / bottom-left suit pip!
                for (const nb of blobs) {
                    if (nb === primary) continue;
                    const topAlign = Math.abs(nb.by0 - primary.by0) <= Math.max(4, primary.bh * 0.32);
                    const botAlign = Math.abs(nb.by1 - primary.by1) <= Math.max(4, primary.bh * 0.32);
                    const hMatch = Math.abs(nb.bh - primary.bh) <= Math.max(5, primary.bh * 0.40);
                    if (!(topAlign || botAlign) || !hMatch) continue;

                    const gapRight = nb.bx0 - rx1;
                    const gapLeft = rx0 - nb.bx1;
                    const maxGap = Math.max(5, Math.round(primary.bh * 0.40));
                    const isRight = (gapRight >= -1 && gapRight <= maxGap);
                    const isLeft = (gapLeft >= -1 && gapLeft <= maxGap);
                    if (!isRight && !isLeft) continue;

                    // Never merge a top-left rank with the top-right suit pip (which sits past 68% width)
                    // or a bottom-right inverted rank with the bottom-left suit pip (before 32% width)
                    if (!isNarrowStrip) {
                        if (primaryInTopHalf && isRight && nb.bx1 > rw * 0.68) continue;
                        if (!primaryInTopHalf && isLeft && nb.bx0 < rw * 0.32) continue;
                    }

                    const totalW = Math.max(rx1, nb.bx1) - Math.min(rx0, nb.bx0) + 1;
                    const refH = Math.max(primary.bh, nb.bh);
                    if (totalW <= refH * 2.15) {
                        rx0 = Math.min(rx0, nb.bx0);
                        ry0 = Math.min(ry0, nb.by0);
                        rx1 = Math.max(rx1, nb.bx1);
                        ry1 = Math.max(ry1, nb.by1);
                        rankBlobs.push(nb);
                        rankBlobCount++;
                        rankHoleCount += nb.holes;
                        break;
                    }
                }
            }
            rankBox = { x0: rx0, y0: ry0, x1: rx1, y1: ry1 };
        }

        const rank20x24 = new Float32Array(RANK_PIXELS);
        const rankFeat = new Float32Array(RANK_FEAT_DIM);
        let rankInverted = false;
        if (rankBox) {
            const rCx = 0.5 * (rankBox.x0 + rankBox.x1);
            const rCy = 0.5 * (rankBox.y0 + rankBox.y1);
            if (typeof o.rankFlip180 === 'boolean') {
                rankInverted = o.rankFlip180;
            } else {
                rankInverted = !o.noBottomFlip && !isNarrowStrip && (rCx >= rw * 0.48) && (rCy >= rh * 0.44);
            }
            const pad = usedExplicitRankAnchor ? 0 : 1;
            const sx0 = Math.max(0, rankBox.x0 - pad);
            const sy0 = Math.max(0, rankBox.y0 - pad);
            const sx1 = Math.min(rw - 1, rankBox.x1 + pad);
            const sy1 = Math.min(rh - 1, rankBox.y1 + pad);
            const gw = sx1 - sx0 + 1, gh = sy1 - sy0 + 1;
            const sub = new Float32Array(gw * gh);
            let subMass = 0;
            // Exclude pixels belonging to OTHER neighboring blobs (e.g. adjacent suit pip corner)
            // intruding into the axis-aligned auto-detected rankBox!
            let rankForeign = null;
            if (!usedExplicitRankAnchor && rankBlobs.length > 0 && blobs.length > rankBlobs.length) {
                const ownM = new Uint8Array(gw * gh);
                for (const rb of rankBlobs) {
                    const px = rb.pixels;
                    for (let k = 0; k < px.length; k += 2) {
                        const xx = px[k] - sx0, yy = px[k + 1] - sy0;
                        if (xx >= 0 && xx < gw && yy >= 0 && yy < gh) ownM[yy * gw + xx] = 1;
                    }
                }
                const fM = new Uint8Array(gw * gh);
                let hasF = false;
                for (const ob of blobs) {
                    if (rankBlobs.includes(ob)) continue;
                    if (ob.bx1 < sx0 - 1 || ob.bx0 > sx1 + 1 || ob.by1 < sy0 - 1 || ob.by0 > sy1 + 1) continue;
                    // Only mask truly EXTERNAL neighboring glyphs (e.g. adjacent suit pip whose centroid
                    // sits outside rankBox); never erase internal fragmented strokes of the rank itself!
                    const obCx = 0.5 * (ob.bx0 + ob.bx1);
                    const obCy = 0.5 * (ob.by0 + ob.by1);
                    if (obCx >= rankBox.x0 && obCx <= rankBox.x1 && obCy >= rankBox.y0 && obCy <= rankBox.y1) continue;
                    const px = ob.pixels;
                    for (let k = 0; k < px.length; k += 2) {
                        const bx = px[k] - sx0, by = px[k + 1] - sy0;
                        for (let dy = -1; dy <= 1; dy++) {
                            const yy = by + dy;
                            if (yy < 0 || yy >= gh) continue;
                            for (let dx = -1; dx <= 1; dx++) {
                                const xx = bx + dx;
                                if (xx < 0 || xx >= gw) continue;
                                const idx = yy * gw + xx;
                                if (!ownM[idx]) { fM[idx] = 1; hasF = true; }
                            }
                        }
                    }
                }
                if (hasF) rankForeign = fM;
            }
            for (let yy = 0; yy < gh; yy++) {
                for (let xx = 0; xx < gw; xx++) {
                    const subIdx = yy * gw + xx;
                    if (rankForeign && rankForeign[subIdx]) continue;
                    const lx = sx0 + xx, ly = sy0 + yy;
                    const p = ly * rw + lx;
                    const softScale = isPhysicalZone ? 0.68 : 0.40;
                    const val = usedExplicitRankAnchor
                        ? sampleExplicitPixel(lx, ly, false).ink
                        : (bin[p] ? Math.max(0.72, inkMap[p]) : Math.min(0.82, inkMap[p] * softScale));
                    sub[subIdx] = val;
                    subMass += val;
                }
            }
            if (usedExplicitRankAnchor && subMass < 2.0) {
                for (let yy = 0; yy < gh; yy++) {
                    for (let xx = 0; xx < gw; xx++) {
                        sub[yy * gw + xx] = sampleExplicitPixel(sx0 + xx, sy0 + yy, true).ink;
                    }
                }
            }
            if (isPhysicalZone || usedExplicitRankAnchor) {
                const extSub = extCount > 0 ? new Uint8Array(gw * gh) : null;
                if (extSub) {
                    for (let yy = 0; yy < gh; yy++) {
                        const rOff = (sy0 + yy) * rw + sx0;
                        const sOff = yy * gw;
                        for (let xx = 0; xx < gw; xx++) extSub[sOff + xx] = exteriorMask[rOff + xx];
                    }
                }
                cleanSubBoxComponents(sub, gw, gh, false, extSub);
            }
            let resized = cropResizePreserveAspect(sub, gw, gh, RANK_W, RANK_H, 2);
            if (rankInverted) {
                const flip = new Float32Array(RANK_PIXELS);
                for (let y = 0; y < RANK_H; y++) {
                    for (let x = 0; x < RANK_W; x++) {
                        flip[y * RANK_W + x] = resized[(RANK_H - 1 - y) * RANK_W + (RANK_W - 1 - x)];
                    }
                }
                resized = flip;
            }
            rank20x24.set(resized);
            const normR = normalizeVec(resized);
            rankFeat.set(normR, 0);

            // Compute 10 topological & geometric rank descriptors
            let topM = 0, leftM = 0, midM = 0, totM = 0, symDiff = 0;
            for (let y = 0; y < RANK_H; y++) {
                for (let x = 0; x < RANK_W; x++) {
                    const v = rank20x24[y * RANK_W + x];
                    totM += v;
                    if (y < (RANK_H >> 1)) topM += v;
                    if (x < (RANK_W >> 1)) leftM += v;
                    if (y >= 9 && y <= 14) midM += v;
                    if (x < (RANK_W >> 1)) {
                        symDiff += Math.abs(v - rank20x24[y * RANK_W + (RANK_W - 1 - x)]);
                    }
                }
            }
            const rawW = rankBox.x1 - rankBox.x0 + 1;
            const rawH = Math.max(1, rankBox.y1 - rankBox.y0 + 1);
            const off = RANK_PIXELS;
            const auxScale = 0.14; // Balanced with unit-norm 480-px glyph vector
            rankFeat[off + 0] = (Math.min(2.2, rawW / rawH) / 2.2) * auxScale;
            rankFeat[off + 1] = (rankBlobCount >= 2 ? 1.0 : 0.0) * auxScale * 0.6;
            rankFeat[off + 2] = (rankHoleCount === 1 ? 1.0 : 0.0) * auxScale;
            rankFeat[off + 3] = (rankHoleCount >= 2 ? 1.0 : 0.0) * auxScale;
            rankFeat[off + 4] = (rankHoleCount === 0 ? 1.0 : 0.0) * auxScale;
            rankFeat[off + 5] = (totM > 1e-4 ? (topM / totM) : 0.5) * auxScale;
            rankFeat[off + 6] = (totM > 1e-4 ? (leftM / totM) : 0.5) * auxScale;
            rankFeat[off + 7] = (totM > 1e-4 ? (midM / totM) : 0.25) * auxScale;
            rankFeat[off + 8] = (totM / RANK_PIXELS) * auxScale;
            rankFeat[off + 9] = (totM > 1e-4 ? Math.max(0, 1 - symDiff / totM) : 0.5) * auxScale;
        }

        // --- B. Locate Suit Pip Sub-Box & Extract 16x16 Suit + Chroma Features ---
        // Supports ALL card layouts:
        //   1. Below-rank pip (Classic physical cards + Infinite narrow Dealer strips)
        //   2. Top-right upright pip (Infinite full 2D overlay cards)
        //   3. Bottom-left / bottom-half 180°-inverted pip (covered top corners)
        let suitBox = null;
        let usedExplicitSuitAnchor = false;
        let suitInverted = false;
        let bestPip = null;
        const minPipPx = typeof o.minPipPx === 'number' ? o.minPipPx : 5;

        if (zoneAnchor && Array.isArray(zoneAnchor.suit) && zoneAnchor.suit.length === 4) {
            const as = zoneAnchor.suit;
            const sx0 = Math.max(0, Math.min(rw - 2, Math.floor(as[0] * rw)));
            const sy0 = Math.max(0, Math.min(rh - 2, Math.floor(as[1] * rh)));
            const sx1 = Math.min(rw - 1, Math.max(sx0 + 1, Math.ceil((as[0] + as[2]) * rw) - 1));
            const sy1 = Math.min(rh - 1, Math.max(sy0 + 1, Math.ceil((as[1] + as[3]) * rh) - 1));
            if (sx1 > sx0 && sy1 > sy0) {
                suitBox = { x0: sx0, y0: sy0, x1: sx1, y1: sy1 };
                usedExplicitSuitAnchor = true;
                const expSCx = (sx0 + sx1) * 0.5;
                const expSCy = (sy0 + sy1) * 0.5;
                suitInverted = !o.noBottomFlip && (
                    expSCy >= rh * (isInfiniteFourCorner ? 0.50 : 0.56) ||
                    (isInfiniteFourCorner && !isNarrowStrip && expSCx < rw * 0.48)
                );
            }
        }

        if (!suitBox && blobs.length > 0) {
            let bestPipScore = -1e9;
            // Scale minimum pip size with patch resolution so tiny 5% border specks on 96x85/90x120
            // crops never outscore real 20% suit pips, and allow wider aspect on perspective-foreshortened
            // overhead physical Hole cards (where ♣/♥/♦ pips reach aspect ~1.7-2.0)!
            const effMinPip = Math.max(minPipPx, Math.round(Math.min(rw, rh) * 0.085));
            const maxPipAspect = isPhysicalZone ? 2.15 : 1.65;
            const idealPipAspect = isPhysicalZone ? 1.15 : 0.96;
            const cardArea = Math.max(1, rw * rh);
            for (const b of blobs) {
                if (b.bw < effMinPip || b.bh < effMinPip) continue;
                // Skip blobs that belong to the extracted rankBox!
                if (rankBox) {
                    const cx = 0.5 * (b.bx0 + b.bx1), cy = 0.5 * (b.by0 + b.by1);
                    if (cx >= rankBox.x0 - 1 && cx <= rankBox.x1 + 1 &&
                        cy >= rankBox.y0 - 1 && cy <= rankBox.y1 + 1) {
                        continue;
                    }
                }
                const aspect = b.bw / b.bh;
                if (aspect < 0.52 || aspect > maxPipAspect) continue;
                const fill = b.area / (b.bw * b.bh);
                if (fill < 0.30 || fill > 0.94) continue;
                if (b.holes >= 2) continue;

                let posScore = -10;
                const bCx = 0.5 * (b.bx0 + b.bx1);
                const bCy = 0.5 * (b.by0 + b.by1);
                const rankCy = rankBox ? 0.5 * (rankBox.y0 + rankBox.y1) : 0;
                const rankInTopHalf = rankBox && (rankCy < rh * 0.50);
                // Case 0: Bottom-left 180°-inverted suit pip horizontally paired with bottom-right inverted rank
                // (critical on half-entered physical Hole cards like Q♣ / 10♠ where the bottom row sits at y~0.36..0.46!)
                const pairedBottomLeft = !isNarrowStrip && isInfiniteFourCorner && rankBox && rankInverted &&
                    bCx < rw * 0.48 && b.bx1 <= rankBox.x0 + 4 &&
                    Math.abs(bCy - rankCy) <= Math.max(8, rh * 0.22);
                if (pairedBottomLeft) {
                    posScore = 2.85;
                } else if (rankBox && b.by0 >= rankBox.y1 - 2 && b.by0 <= Math.min(rh * 0.72, rankBox.y1 + rankBox.y1 - rankBox.y0 + 18) &&
                    Math.abs(bCx - 0.5 * (rankBox.x0 + rankBox.x1)) <= Math.max(8, rw * 0.28)) {
                    // Case 1: Directly below rankBox (Classic index corner OR Infinite narrow strip!)
                    posScore = 2.6;
                } else if (isNarrowStrip && b.by0 >= rh * 0.38) {
                    posScore = 2.4;
                } else if (!isNarrowStrip && b.bx0 >= rw * 0.42 && b.by0 <= rh * 0.24 &&
                           (!rankInTopHalf || Math.abs(b.by0 - rankBox.y0) <= Math.max(5, rh * 0.16))) {
                    // Case 2a: True top-right upright corner pip (aligned with top-left rank)
                    posScore = 2.4;
                } else if (!isNarrowStrip && b.bx0 <= rw * 0.48 &&
                           (b.by0 >= rh * 0.46 || (isPhysicalZone && b.by0 >= rh * 0.34 && (rankInverted || skinCount > 0)))) {
                    // Case 3: Bottom-left inverted pip (preferred over mid-right intruder from overlapping Card #2!)
                    posScore = 2.1;
                } else if (!isNarrowStrip && b.bx0 >= rw * 0.34 && b.by0 <= rh * 0.44) {
                    // Case 2b: Mid-right fallback pip (only if no top-right or bottom-left pip exists)
                    posScore = 1.4;
                }
                if (posScore < 0) continue;

                const holePen = b.holes === 1 ? -0.6 : 0;
                const skinPipPen = blobTouchesSkin(b) ? -5.0 : 0;
                const edgeSpeckPen = (!isNarrowStrip && (b.by0 <= 1 || b.bx0 <= 1 || b.bx1 >= rw - 2 || b.by1 >= rh - 2) && (b.area / cardArea) < 0.025) ? -1.8 : 0;
                // Penalize faint grey optical center-barcode rectangles on half-entered physical Hole cards
                const barcodePen = (isPhysicalZone && !isNarrowStrip &&
                    bCx >= rw * 0.38 && bCx <= rw * 0.64 && bCy <= rh * 0.48 &&
                    (b.area / cardArea) < 0.04 && (fill >= 0.76 || b.by0 <= 3)) ? -2.2 : 0;
                const sqScore = 1.0 - Math.abs(aspect - idealPipAspect) * (isPhysicalZone ? 0.65 : 1.0);
                const relAreaScore = Math.min(1.2, (b.area / cardArea) * 24);
                const sc = posScore + sqScore + relAreaScore + holePen + skinPipPen + edgeSpeckPen + barcodePen;
                if (sc > bestPipScore) {
                    bestPipScore = sc;
                    bestPip = b;
                }
            }
            if (bestPip) {
                suitBox = { x0: bestPip.bx0, y0: bestPip.by0, x1: bestPip.bx1, y1: bestPip.by1 };
                // On Evolution Infinite 4-corner cards (Dealer, Player, Hole), the bottom-left pip is
                // ALWAYS 180° inverted (both when pipCy >= 0.50*rh AND on half-entered Hole cards where
                // the bottom-left pip sits in the left half pipCx < 0.48*rw!).
                const pipCx = (bestPip.bx0 + bestPip.bx1) * 0.5;
                const pipCy = (bestPip.by0 + bestPip.by1) * 0.5;
                if (isInfiniteFourCorner) {
                    suitInverted = !o.noBottomFlip && (pipCy >= rh * 0.50 || (!isNarrowStrip && pipCx < rw * 0.48));
                } else {
                    // Classic 7-Seat: bottom-half pip (not immediately under top-left rank) is 180° inverted
                    const isDirectlyUnderRank = rankBox && bestPip.by0 <= (rankBox.y1 + Math.max(10, (rankBox.y1 - rankBox.y0) * 1.15)) && bestPip.by0 < rh * 0.55;
                    suitInverted = !o.noBottomFlip && !isDirectlyUnderRank && (bestPip.by0 >= rh * 0.48);
                }
            }
        }

        let suit16x16 = new Float32Array(SUIT_PIXELS);
        const chroma8x8 = new Float32Array(CHROMA_PIXELS);
        const suitFeat = new Float32Array(SUIT_FEAT_DIM);

        if (suitBox) {
            const pad = usedExplicitSuitAnchor ? 0 : 1;
            const sx0 = Math.max(0, suitBox.x0 - pad);
            const sy0 = Math.max(0, suitBox.y0 - pad);
            const sx1 = Math.min(rw - 1, suitBox.x1 + pad);
            const sy1 = Math.min(rh - 1, suitBox.y1 + pad);
            const sw = sx1 - sx0 + 1, sh = sy1 - sy0 + 1;
            const sub = new Float32Array(sw * sh);
            const subChr = new Float32Array(sw * sh);
            let suitSubMass = 0;
            // Exclude pixels belonging to OTHER neighboring blobs intruding into auto-detected suitBox
            let suitForeign = null;
            if (!usedExplicitSuitAnchor && bestPip && blobs.length > 1) {
                const ownM = new Uint8Array(sw * sh);
                const px = bestPip.pixels;
                for (let k = 0; k < px.length; k += 2) {
                    const xx = px[k] - sx0, yy = px[k + 1] - sy0;
                    if (xx >= 0 && xx < sw && yy >= 0 && yy < sh) ownM[yy * sw + xx] = 1;
                }
                const fM = new Uint8Array(sw * sh);
                let hasF = false;
                for (const ob of blobs) {
                    if (ob === bestPip) continue;
                    if (ob.bx1 < sx0 - 1 || ob.bx0 > sx1 + 1 || ob.by1 < sy0 - 1 || ob.by0 > sy1 + 1) continue;
                    const obCx = 0.5 * (ob.bx0 + ob.bx1);
                    const obCy = 0.5 * (ob.by0 + ob.by1);
                    if (obCx >= suitBox.x0 && obCx <= suitBox.x1 && obCy >= suitBox.y0 && obCy <= suitBox.y1) continue;
                    const opx = ob.pixels;
                    for (let k = 0; k < opx.length; k += 2) {
                        const bx = opx[k] - sx0, by = opx[k + 1] - sy0;
                        for (let dy = -1; dy <= 1; dy++) {
                            const yy = by + dy;
                            if (yy < 0 || yy >= sh) continue;
                            for (let dx = -1; dx <= 1; dx++) {
                                const xx = bx + dx;
                                if (xx < 0 || xx >= sw) continue;
                                const idx = yy * sw + xx;
                                if (!ownM[idx]) { fM[idx] = 1; hasF = true; }
                            }
                        }
                    }
                }
                if (hasF) suitForeign = fM;
            }
            for (let yy = 0; yy < sh; yy++) {
                for (let xx = 0; xx < sw; xx++) {
                    const subIdx = yy * sw + xx;
                    const lx = sx0 + xx, ly = sy0 + yy;
                    const p = ly * rw + lx;
                    if (suitForeign && suitForeign[subIdx]) {
                        subChr[subIdx] = redChromaMap[p];
                        continue;
                    }
                    if (usedExplicitSuitAnchor) {
                        const sp = sampleExplicitPixel(lx, ly, false);
                        sub[subIdx] = sp.ink;
                        subChr[subIdx] = sp.chr;
                        suitSubMass += sp.ink;
                    } else {
                        const val = bin[p] ? Math.max(0.65, inkMap[p]) : (inkMap[p] * 0.45);
                        sub[subIdx] = val;
                        subChr[subIdx] = redChromaMap[p];
                        suitSubMass += val;
                    }
                }
            }
            if (usedExplicitSuitAnchor && suitSubMass < 1.5) {
                for (let yy = 0; yy < sh; yy++) {
                    for (let xx = 0; xx < sw; xx++) {
                        const sp = sampleExplicitPixel(sx0 + xx, sy0 + yy, true);
                        sub[yy * sw + xx] = sp.ink;
                        subChr[yy * sw + xx] = sp.chr;
                    }
                }
            }
            if (isPhysicalZone || usedExplicitSuitAnchor) {
                const extSub = extCount > 0 ? new Uint8Array(sw * sh) : null;
                if (extSub) {
                    for (let yy = 0; yy < sh; yy++) {
                        const rOff = (sy0 + yy) * rw + sx0;
                        const sOff = yy * sw;
                        for (let xx = 0; xx < sw; xx++) extSub[sOff + xx] = exteriorMask[rOff + xx];
                    }
                }
                cleanSubBoxComponents(sub, sw, sh, true, extSub);
            }
            if (suitBox && typeof o.suitFlip180 === 'boolean') {
                suitInverted = o.suitFlip180;
            }
            suit16x16 = cropResizeStretch(sub, sw, sh, SUIT_N, SUIT_N);
            if (suitInverted) {
                const flip = new Float32Array(SUIT_PIXELS);
                for (let y = 0; y < SUIT_N; y++) {
                    for (let x = 0; x < SUIT_N; x++) {
                        flip[y * SUIT_N + x] = suit16x16[(SUIT_N - 1 - y) * SUIT_N + (SUIT_N - 1 - x)];
                    }
                }
                suit16x16 = flip;
            }
            for (let cy = 0; cy < CHROMA_N; cy++) {
                const sy = Math.min(sh - 1, Math.floor(((cy + 0.5) / CHROMA_N) * sh));
                for (let cx = 0; cx < CHROMA_N; cx++) {
                    const sx = Math.min(sw - 1, Math.floor(((cx + 0.5) / CHROMA_N) * sw));
                    chroma8x8[cy * CHROMA_N + cx] = subChr[sy * sw + sx] * 0.08;
                }
            }
        }

        if (explicitColorStats && (usedExplicitRankAnchor || usedExplicitSuitAnchor)) {
            color = explicitColorStats.color;
            redInk = explicitColorStats.redInk;
            blackInk = explicitColorStats.blackInk;
            redRatio = explicitColorStats.redRatio;
            colorConf = explicitColorStats.colorConf;
        }

        // Compute geometric suit features on suit16x16
        const rowW = new Float32Array(16);
        let topMass = 0, suitMass = 0;
        for (let y = 0; y < 16; y++) {
            let left = 16, right = -1;
            for (let x = 0; x < 16; x++) {
                const v = suit16x16[y * 16 + x];
                suitMass += v;
                if (y < 8) topMass += v;
                if (v >= 0.38) {
                    if (x < left) left = x;
                    if (x > right) right = x;
                }
            }
            rowW[y] = right >= left ? (right - left + 1) : 0;
        }
        const maxRW = Math.max(8, rowW[7], rowW[8], rowW[9], rowW[10]);
        const topW = (rowW[1] + rowW[2] + rowW[3]) / 48;
        const topFrac = suitMass > 1e-4 ? (topMass / suitMass) : 0.5;
        let midTop = 0, lobeTop = 0;
        for (let y = 0; y < 3; y++) {
            midTop += (suit16x16[y * 16 + 7] + suit16x16[y * 16 + 8]) * 0.5;
            lobeTop += (suit16x16[y * 16 + 3] + suit16x16[y * 16 + 4] +
                        suit16x16[y * 16 + 11] + suit16x16[y * 16 + 12]) * 0.25;
        }
        const cleftAdv = (lobeTop - midTop) / 3;
        const neckW = ((rowW[3] + rowW[4] + rowW[5]) / 3) / maxRW;
        const flareJump = (Math.max(rowW[8], rowW[9], rowW[10]) - (rowW[4] + rowW[5]) * 0.5) / maxRW;
        const apexW = ((rowW[0] + rowW[1]) * 0.5) / maxRW;

        suitFeat.set(normalizeVec(suit16x16), 0);
        suitFeat.set(chroma8x8, SUIT_PIXELS);
        const sOff = SUIT_PIXELS + CHROMA_PIXELS;
        const pipW = suitBox ? (suitBox.x1 - suitBox.x0 + 1) : 0;
        const pipH = suitBox ? Math.max(1, suitBox.y1 - suitBox.y0 + 1) : 1;
        const sAux = 0.16;
        suitFeat[sOff + 0] = redRatio * sAux * 1.5;
        suitFeat[sOff + 1] = (inkPxCount > 0 ? Math.max(-1, Math.min(1, (sumRedness / inkPxCount) / 80)) : 0) * sAux;
        suitFeat[sOff + 2] = (inkPxCount > 0 ? Math.min(1, sumSat / inkPxCount) : 0) * sAux;
        suitFeat[sOff + 3] = (suitBox ? Math.min(2, pipW / pipH) * 0.5 : 0.5) * sAux;
        suitFeat[sOff + 4] = (suitMass / 256) * sAux;
        suitFeat[sOff + 5] = topW * sAux;
        suitFeat[sOff + 6] = topFrac * sAux;
        suitFeat[sOff + 7] = cleftAdv * sAux;
        suitFeat[sOff + 8] = neckW * sAux;
        suitFeat[sOff + 9] = flareJump * sAux;
        suitFeat[sOff + 10] = apexW * sAux;
        suitFeat[sOff + 11] = (suitBox ? 1.0 : 0.0) * sAux;

        // --- C. Card Validator Vector (268 dims) & 12x12 Appearance Fingerprint ---
        const validFeat = new Float32Array(VALID_FEAT_DIM);
        const validPatch = new Float32Array(VALID_PIXELS);
        for (let vy = 0; vy < VALID_N; vy++) {
            const sy = Math.min(rh - 1, Math.floor(((vy + 0.5) / VALID_N) * rh));
            for (let vx = 0; vx < VALID_N; vx++) {
                const sx = Math.min(rw - 1, Math.floor(((vx + 0.5) / VALID_N) * rw));
                validPatch[vy * VALID_N + vx] = (paperLum - lums[sy * rw + sx]) / 255;
            }
        }
        validFeat.set(normalizeVec(validPatch), 0);
        const vOff = VALID_PIXELS;
        validFeat[vOff + 0] = whiteFrac;
        validFeat[vOff + 1] = interiorCount / Math.max(1, area);
        validFeat[vOff + 2] = Math.min(1, totalInk / Math.max(20, area * 0.25));
        validFeat[vOff + 3] = redRatio;
        validFeat[vOff + 4] = Math.min(1, paperLum / 255);
        validFeat[vOff + 5] = Math.min(2, rw / Math.max(1, rh)) * 0.5;
        validFeat[vOff + 6] = Math.min(1, blobs.length / 8);
        validFeat[vOff + 7] = rankBox ? 1.0 : 0.0;
        validFeat[vOff + 8] = suitBox ? 1.0 : 0.0;
        validFeat[vOff + 9] = borderTot > 0 ? (borderWhite / borderTot) : 0;
        validFeat[vOff + 10] = Math.min(1, rh / 120);
        validFeat[vOff + 11] = Math.min(1, (edgeGradSum / Math.max(1, area)) / 60);

        const app12 = new Float32Array(144);
        const cornerH = Math.max(8, Math.min(rh, Math.round(rh * 0.65)));
        const cornerW = Math.max(6, Math.min(rw, Math.round(rw * 0.75)));
        for (let ty = 0; ty < 12; ty++) {
            const sy = Math.min(rh - 1, Math.floor(((ty + 0.5) / 12) * cornerH));
            for (let tx = 0; tx < 12; tx++) {
                const sx = Math.min(rw - 1, Math.floor(((tx + 0.5) / 12) * cornerW));
                app12[ty * 12 + tx] = inkMap[sy * rw + sx] * 180 + (255 - lums[sy * rw + sx]) * 0.35;
            }
        }
        const appearanceHash = normalizeVec(app12);

        let patchRgba = null;
        if (o.includePatchRgba) {
            if (x0 === 0 && y0 === 0 && rw === lw && rh === lh) {
                patchRgba = new Uint8ClampedArray(localRgba);
            } else {
                patchRgba = new Uint8ClampedArray(rw * rh * 4);
                for (let ly = 0; ly < rh; ly++) {
                    const srcOff = ((y0 + ly) * lw + x0) * 4;
                    patchRgba.set(localRgba.subarray(srcOff, srcOff + rw * 4), ly * rw * 4);
                }
            }
        }

        return {
            rw,
            rh,
            deskewAngle: appliedDeskewAngle,
            patchRgba,
            color,
            colorConf,
            redInk,
            blackInk,
            redRatio,
            whiteFrac,
            rankBox: rankBox ? {
                x: rankBox.x0 / rw,
                y: rankBox.y0 / rh,
                w: (rankBox.x1 - rankBox.x0 + 1) / rw,
                h: (rankBox.y1 - rankBox.y0 + 1) / rh
            } : null,
            suitBox: suitBox ? {
                x: suitBox.x0 / rw,
                y: suitBox.y0 / rh,
                w: (suitBox.x1 - suitBox.x0 + 1) / rw,
                h: (suitBox.y1 - suitBox.y0 + 1) / rh
            } : null,
            rankBlobCount,
            rankHoleCount,
            rankInverted,
            suitInverted,
            skinCount,
            topLeftSkinFrac,
            rank20x24,
            suit16x16,
            rankFeat,
            suitFeat,
            validFeat,
            appearanceHash
        };
    }

    // Canonical fallback suit classifier (used before a model is trained or blended at very low sample count)
    function classifySuitCanonical(suit16x16, color) {
        const norm = normalizeVec(suit16x16);
        const rowW = new Float32Array(16);
        let topMass = 0, totalMass = 0;
        for (let y = 0; y < 16; y++) {
            let left = 16, right = -1;
            for (let x = 0; x < 16; x++) {
                const v = suit16x16[y * 16 + x];
                totalMass += v;
                if (y < 8) topMass += v;
                if (v >= 0.38) {
                    if (x < left) left = x;
                    if (x > right) right = x;
                }
            }
            rowW[y] = right >= left ? (right - left + 1) : 0;
        }
        if (totalMass < 16) return { suit: color, conf: 0.40 };

        if (color === 'R') {
            const sH = nccScore(norm, CANONICAL_SUITS.H);
            const sD = nccScore(norm, CANONICAL_SUITS.D);
            const nccDiff = sH - sD;
            const topW = (rowW[1] + rowW[2] + rowW[3]) / 48;
            const topFrac = topMass / totalMass;
            let midTop = 0, lobeTop = 0;
            for (let y = 0; y < 3; y++) {
                midTop += (suit16x16[y * 16 + 7] + suit16x16[y * 16 + 8]) * 0.5;
                lobeTop += (suit16x16[y * 16 + 3] + suit16x16[y * 16 + 4] +
                            suit16x16[y * 16 + 11] + suit16x16[y * 16 + 12]) * 0.25;
            }
            const cleftAdv = (lobeTop - midTop) / 3;
            const geo = (topW - 0.54) * 1.8 + (topFrac - 0.535) * 3.2 + cleftAdv * 1.1;
            const comb = nccDiff * 1.5 + geo;
            const suit = comb >= 0 ? 'H' : 'D';
            const agree = (nccDiff >= -0.03 && geo >= 0) || (nccDiff <= 0.03 && geo < 0);
            const conf = Math.min(0.99, 0.55 + Math.abs(comb) * 0.42 * (agree ? 1.0 : 0.55));
            return { suit, conf };
        } else {
            const sS = nccScore(norm, CANONICAL_SUITS.S);
            const sC = nccScore(norm, CANONICAL_SUITS.C);
            const nccDiff = sS - sC;
            const maxRW = Math.max(8, rowW[7], rowW[8], rowW[9], rowW[10]);
            const neckW = ((rowW[3] + rowW[4] + rowW[5]) / 3) / maxRW;
            const flareJump = (Math.max(rowW[8], rowW[9], rowW[10]) - (rowW[4] + rowW[5]) * 0.5) / maxRW;
            const apexW = ((rowW[0] + rowW[1]) * 0.5) / maxRW;
            const geo = (neckW - 0.58) * 2.6 + (0.36 - flareJump) * 2.2 + (0.31 - apexW) * 0.8;
            const comb = nccDiff * 1.4 + geo;
            const suit = comb >= 0 ? 'S' : 'C';
            const agree = (nccDiff >= -0.05 && geo >= -0.04) || (nccDiff <= 0.05 && geo <= 0.04);
            const conf = Math.min(0.99, 0.56 + Math.abs(comb) * 0.45 * (agree ? 1.0 : 0.60));
            return { suit, conf };
        }
    }

    // -----------------------------------------------------------------------
    // 4. Compact Pure-JS MLP + Multi-Prototype Ensemble (Inference & Training)
    // -----------------------------------------------------------------------
    function createPrng(seed) {
        let s = (seed >>> 0) || 0x9e3779b9;
        return function () {
            s ^= s << 13; s >>>= 0;
            s ^= s >>> 17;
            s ^= s << 5; s >>>= 0;
            return s / 4294967296;
        };
    }

    function createMlp(inDim, hidDim, outDim, rng) {
        const rand = rng || createPrng(1337);
        const s1 = Math.sqrt(2.0 / inDim);
        const s2 = Math.sqrt(2.0 / hidDim);
        const w1 = new Float32Array(hidDim * inDim);
        const b1 = new Float32Array(hidDim);
        const w2 = new Float32Array(outDim * hidDim);
        const b2 = new Float32Array(outDim);
        for (let i = 0; i < w1.length; i++) w1[i] = (rand() * 2 - 1) * s1;
        for (let i = 0; i < w2.length; i++) w2[i] = (rand() * 2 - 1) * s2;
        return { inDim, hidDim, outDim, w1, b1, w2, b2 };
    }

    function mlpForward(mlp, x, hidBuf) {
        const { inDim, hidDim, outDim, w1, b1, w2, b2 } = mlp;
        const h = hidBuf || new Float32Array(hidDim);
        for (let j = 0; j < hidDim; j++) {
            let sum = b1[j];
            const off = j * inDim;
            for (let i = 0; i < inDim; i++) sum += w1[off + i] * x[i];
            h[j] = sum > 0 ? sum : 0.1 * sum; // LeakyReLU
        }
        const probs = new Float32Array(outDim);
        let maxLogit = -1e30;
        for (let k = 0; k < outDim; k++) {
            let sum = b2[k];
            const off = k * hidDim;
            for (let j = 0; j < hidDim; j++) sum += w2[off + j] * h[j];
            probs[k] = sum;
            if (sum > maxLogit) maxLogit = sum;
        }
        let denom = 0;
        for (let k = 0; k < outDim; k++) {
            const e = Math.exp(Math.max(-40, probs[k] - maxLogit));
            probs[k] = e;
            denom += e;
        }
        const inv = denom > 0 ? 1 / denom : 1 / outDim;
        for (let k = 0; k < outDim; k++) probs[k] *= inv;
        return probs;
    }

    function serializeMlp(mlp) {
        const roundArr = (a) => Array.from(a, v => Math.round(v * 100000) / 100000);
        return {
            inDim: mlp.inDim,
            hidDim: mlp.hidDim,
            outDim: mlp.outDim,
            w1: roundArr(mlp.w1),
            b1: roundArr(mlp.b1),
            w2: roundArr(mlp.w2),
            b2: roundArr(mlp.b2)
        };
    }

    function deserializeMlp(obj) {
        if (!obj || !Array.isArray(obj.w1)) return null;
        return {
            inDim: obj.inDim,
            hidDim: obj.hidDim,
            outDim: obj.outDim,
            w1: new Float32Array(obj.w1),
            b1: new Float32Array(obj.b1),
            w2: new Float32Array(obj.w2),
            b2: new Float32Array(obj.b2)
        };
    }

    function hydrateModel(raw) {
        if (!raw || !raw.trained) return null;
        const m = Object.assign({}, raw);
        m.validatorMlp = deserializeMlp(raw.validatorMlp);
        m.suitMlp = deserializeMlp(raw.suitMlp);
        m.rankMlp = deserializeMlp(raw.rankMlp);
        m._suitProtos = {};
        if (raw.suitPrototypes) {
            for (const k of Object.keys(raw.suitPrototypes)) {
                m._suitProtos[k] = raw.suitPrototypes[k].map(a => new Float32Array(a));
            }
        }
        m._rankProtos = {};
        if (raw.rankPrototypes) {
            for (const k of Object.keys(raw.rankPrototypes)) {
                m._rankProtos[k] = raw.rankPrototypes[k].map(a => new Float32Array(a));
            }
        }
        return m;
    }

    function protoSoftmax(feat, protoMap, classes, temp) {
        const normX = l2Normalize(feat);
        const logits = new Float32Array(classes.length);
        let any = false;
        let maxL = -1e30;
        for (let c = 0; c < classes.length; c++) {
            const list = protoMap && protoMap[classes[c]];
            if (!list || list.length === 0) {
                logits[c] = -6.0;
                continue;
            }
            any = true;
            let bestSim = -1;
            for (let p = 0; p < list.length; p++) {
                const sim = nccScore(normX, list[p]);
                if (sim > bestSim) bestSim = sim;
            }
            logits[c] = bestSim * temp;
            if (logits[c] > maxL) maxL = logits[c];
        }
        if (!any) return null;
        const out = new Float32Array(classes.length);
        let sum = 0;
        for (let c = 0; c < classes.length; c++) {
            const e = Math.exp(Math.max(-30, logits[c] - maxL));
            out[c] = e;
            sum += e;
        }
        for (let c = 0; c < classes.length; c++) out[c] /= Math.max(1e-9, sum);
        return out;
    }

    // Run full inference on extracted card features
    function classifyCardFeatures(feats, model, config, opts) {
        if (!feats) return null;
        const o = opts || {};
        const cfg = config || createDefaultConfig('infinite');
        const tr = cfg.tracker || {};
        const m = (model && model.trained && !model._rankProtos) ? hydrateModel(model) : model;

        // 1. Card Validator
        let cardProb = 0.92;
        if (m && m.trained && m.validatorMlp && m.hasNegativeSamples) {
            const vp = mlpForward(m.validatorMlp, feats.validFeat);
            cardProb = vp[1];
            const minCardConf = typeof o.cardConfMin === 'number'
                ? o.cardConfMin
                : (typeof tr.cardConfMin === 'number' ? tr.cardConfMin : 0.50);
            if (!o.ignoreValidator && cardProb < minCardConf) {
                return {
                    rejected: true,
                    cardProb,
                    color: feats.color,
                    suit: feats.color,
                    rank: '',
                    rankConf: 0,
                    suitConf: 0
                };
            }
        }

        if (o.colorOnly) {
            return {
                rejected: false,
                cardProb,
                color: feats.color,
                colorConf: feats.colorConf,
                suit: feats.color,
                suitConf: feats.colorConf,
                rank: '',
                rankConf: 0,
                appearanceHash: feats.appearanceHash
            };
        }

        // 2. 4-Suit Classification (Ensemble: MLP + Multi-Prototype + Canonical Prior + Color Guard)
        const canRes = classifySuitCanonical(feats.suit16x16, feats.color);
        let suit = canRes.suit;
        let suitConf = canRes.conf;
        let rawSuitGuess = canRes.suit;

        if (m && m.trained && (m.suitMlp || m._suitProtos)) {
            const mlpP = m.suitMlp ? mlpForward(m.suitMlp, feats.suitFeat) : null;
            const prP = protoSoftmax(feats.suitFeat, m._suitProtos, SUITS, 9.0);
            const totalSuitSamples = (m.stats && m.stats.suitSamples) || 0;
            const wMlp = (mlpP && totalSuitSamples >= 8) ? Math.min(0.80, totalSuitSamples / 40) : 0.0;
            const wProto = prP ? (1.0 - wMlp) * 0.85 : 0.0;
            const wCan = Math.max(0.05, 1.0 - wMlp - wProto);

            const comb = new Float32Array(4);
            for (let c = 0; c < 4; c++) {
                let p = 0;
                if (mlpP) p += wMlp * mlpP[c];
                if (prP) p += wProto * prP[c];
                const isCanMatch = SUITS[c] === canRes.suit;
                const sameCol = (feats.color === 'R') ? (c >= 2) : (c < 2);
                p += wCan * (isCanMatch ? canRes.conf : (sameCol ? (1 - canRes.conf) : 0.01));
                // Strong color guard when ink color is unambiguous
                if (feats.colorConf >= 0.82 && !sameCol) p *= 0.05;
                comb[c] = p;
            }
            let sum = comb[0] + comb[1] + comb[2] + comb[3];
            let bestC = 0;
            for (let c = 0; c < 4; c++) {
                comb[c] /= Math.max(1e-8, sum);
                if (comb[c] > comb[bestC]) bestC = c;
            }
            rawSuitGuess = SUITS[bestC];
            suitConf = comb[bestC];
            const suitThresh = typeof o.suitConfThreshold === 'number'
                ? o.suitConfThreshold
                : (typeof tr.suitConfMin === 'number' ? tr.suitConfMin : 0.65);
            suit = suitConf >= suitThresh ? rawSuitGuess : feats.color;
        } else {
            const suitThresh = typeof o.suitConfThreshold === 'number'
                ? o.suitConfThreshold
                : (typeof tr.suitConfMin === 'number' ? tr.suitConfMin : 0.68);
            suit = canRes.conf >= suitThresh ? canRes.suit : feats.color;
        }

        // 3. 13-Rank Classification (MLP + Multi-Prototype)
        let rank = '';
        let rawRankGuess = '';
        let rankConf = 0;
        let top2Rank = '';
        let top2Conf = 0;

        if (m && m.trained && (m.rankMlp || m._rankProtos) && feats.rankBox) {
            const mlpR = m.rankMlp ? mlpForward(m.rankMlp, feats.rankFeat) : null;
            const prR = protoSoftmax(feats.rankFeat, m._rankProtos, RANKS, 11.0);
            const totalRankSamples = (m.stats && m.stats.rankSamples) || 0;
            const wMlp = (mlpR && totalRankSamples >= 16) ? Math.min(0.82, totalRankSamples / 65) : 0.0;
            const wProto = prR ? (1.0 - wMlp) : 0.0;

            const comb = new Float32Array(RANKS.length);
            let sum = 0;
            for (let c = 0; c < RANKS.length; c++) {
                let p = 0;
                if (mlpR) p += wMlp * mlpR[c];
                if (prR) p += wProto * prR[c];
                comb[c] = p;
                sum += p;
            }
            if (sum > 1e-8) {
                let best1 = 0, best2 = 1;
                for (let c = 0; c < RANKS.length; c++) comb[c] /= sum;
                if (comb[1] > comb[0]) { best1 = 1; best2 = 0; }
                for (let c = 2; c < RANKS.length; c++) {
                    if (comb[c] > comb[best1]) { best2 = best1; best1 = c; }
                    else if (comb[c] > comb[best2]) { best2 = c; }
                }
                rawRankGuess = RANKS[best1];
                rankConf = comb[best1];
                top2Rank = RANKS[best2];
                top2Conf = comb[best2];
                const rankThresh = typeof o.rankConfThreshold === 'number'
                    ? o.rankConfThreshold
                    : (typeof tr.rankConfMin === 'number' ? tr.rankConfMin : 0.45);
                rank = (o.rawRank || rankConf >= rankThresh) ? rawRankGuess : '';
            }
        }

        // 4. Hard Minimum Recognition Cutoff (live play / Tab 1 preview):
        // Drop detections below minBoxConf on either Rank or Suit so low-confidence boxes are not drawn or tracked.
        // Bypassed in colorOnly mode, untrained models, when minBoxConf <= 0, or in Tab 2/3 labeling (keepLowConf).
        const minBoxConf = typeof o.minBoxConf === 'number'
            ? o.minBoxConf
            : (typeof tr.minBoxConf === 'number' ? tr.minBoxConf : 0.50);
        if (!o.keepLowConf && !o.colorOnly && minBoxConf > 0 && m && m.trained && (m.rankMlp || m._rankProtos)) {
            if (rankConf < minBoxConf || suitConf < minBoxConf) {
                return {
                    rejected: true,
                    lowConfRejected: true,
                    cardProb,
                    color: feats.color,
                    colorConf: feats.colorConf,
                    suit,
                    rawSuitGuess,
                    suitConf: SUITS.includes(suit) ? suitConf : feats.colorConf,
                    pipConf: suitConf,
                    rank,
                    rawRankGuess,
                    rankConf,
                    top2Rank,
                    top2Conf
                };
            }
        }

        return {
            rejected: false,
            cardProb,
            color: feats.color,
            colorConf: feats.colorConf,
            suit,
            rawSuitGuess,
            suitConf: SUITS.includes(suit) ? suitConf : feats.colorConf,
            pipConf: suitConf,
            rank,
            rawRankGuess,
            rankConf,
            top2Rank,
            top2Conf,
            redInk: feats.redInk,
            blackInk: feats.blackInk,
            rankBox: feats.rankBox,
            suitBox: feats.suitBox,
            rank20x24: feats.rank20x24,
            suit16x16: feats.suit16x16,
            appearanceHash: feats.appearanceHash
        };
    }

    // -----------------------------------------------------------------------
    // 5. Data Augmentation & Adam Neural/Prototype Trainer
    // -----------------------------------------------------------------------
    function shiftScaleRotateGrid(src, w, h, dx, dy, scale, angleRad, noiseAmp, contrast, rng) {
        const out = new Float32Array(w * h);
        const cx = (w - 1) * 0.5, cy = (h - 1) * 0.5;
        const cosA = Math.cos(angleRad) / scale;
        const sinA = Math.sin(angleRad) / scale;
        for (let oy = 0; oy < h; oy++) {
            const ry = oy - cy - dy;
            for (let ox = 0; ox < w; ox++) {
                const rx = ox - cx - dx;
                const sx = cx + rx * cosA + ry * sinA;
                const sy = cy - rx * sinA + ry * cosA;
                let val = 0;
                if (sx >= 0 && sx <= w - 1 && sy >= 0 && sy <= h - 1) {
                    const ix = Math.floor(sx), iy = Math.floor(sy);
                    const ix1 = Math.min(w - 1, ix + 1), iy1 = Math.min(h - 1, iy + 1);
                    const fx = sx - ix, fy = sy - iy;
                    val = (src[iy * w + ix] * (1 - fx) + src[iy * w + ix1] * fx) * (1 - fy) +
                          (src[iy1 * w + ix] * (1 - fx) + src[iy1 * w + ix1] * fx) * fy;
                }
                val = val * contrast + (rng() * 2 - 1) * noiseAmp;
                out[oy * w + ox] = Math.max(0, Math.min(1, val));
            }
        }
        return out;
    }

    function augmentRankFeat(baseRank20x24, baseRankFeat, isClassic, rng) {
        const dx = (rng() * 2 - 1) * (isClassic ? 1.6 : 1.1);
        const dy = (rng() * 2 - 1) * (isClassic ? 1.6 : 1.1);
        const scale = 1.0 + (rng() * 2 - 1) * (isClassic ? 0.11 : 0.07);
        const rot = (rng() * 2 - 1) * (isClassic ? 0.24 : 0.07);
        const contrast = 0.85 + rng() * 0.30;
        const grid = shiftScaleRotateGrid(baseRank20x24, RANK_W, RANK_H, dx, dy, scale, rot, 0.035, contrast, rng);
        // Randomly mask a small 3x3..4x4 sparkle/coin occlusion patch (~22% of augmented copies)
        // so the trained model stays confident even when a filtered gold coin overlaps part of a digit!
        if (rng() < 0.22) {
            const mw = 3 + (rng() < 0.45 ? 1 : 0);
            const mh = 3 + (rng() < 0.45 ? 1 : 0);
            const mx0 = Math.floor(rng() * (RANK_W - mw));
            const my0 = Math.floor(rng() * (RANK_H - mh));
            for (let yy = my0; yy < my0 + mh; yy++) {
                for (let xx = mx0; xx < mx0 + mw; xx++) grid[yy * RANK_W + xx] = 0;
            }
        }
        const out = new Float32Array(RANK_FEAT_DIM);
        out.set(normalizeVec(grid), 0);
        for (let k = RANK_PIXELS; k < RANK_FEAT_DIM; k++) {
            const jitter = (k === RANK_PIXELS + 1 || k === RANK_PIXELS + 2 || k === RANK_PIXELS + 3 || k === RANK_PIXELS + 4)
                ? 0 // keep discrete topological flags stable
                : (rng() * 2 - 1) * 0.004;
            out[k] = Math.max(0, baseRankFeat[k] + jitter);
        }
        return out;
    }

    function augmentSuitFeat(baseSuit16x16, baseSuitFeat, isClassic, rng) {
        const dx = (rng() * 2 - 1) * (isClassic ? 1.4 : 1.0);
        const dy = (rng() * 2 - 1) * (isClassic ? 1.4 : 1.0);
        const scale = 1.0 + (rng() * 2 - 1) * (isClassic ? 0.12 : 0.07);
        const rot = (rng() * 2 - 1) * (isClassic ? 0.26 : 0.08);
        const contrast = 0.85 + rng() * 0.30;
        const grid = shiftScaleRotateGrid(baseSuit16x16, SUIT_N, SUIT_N, dx, dy, scale, rot, 0.035, contrast, rng);
        if (rng() < 0.22) {
            const mw = 3;
            const mh = 3;
            const mx0 = Math.floor(rng() * (SUIT_N - mw));
            const my0 = Math.floor(rng() * (SUIT_N - mh));
            for (let yy = my0; yy < my0 + mh; yy++) {
                for (let xx = mx0; xx < mx0 + mw; xx++) grid[yy * SUIT_N + xx] = 0;
            }
        }
        const out = new Float32Array(SUIT_FEAT_DIM);
        out.set(normalizeVec(grid), 0);
        for (let k = SUIT_PIXELS; k < SUIT_FEAT_DIM; k++) {
            out[k] = baseSuitFeat[k] + (rng() * 2 - 1) * 0.004;
        }
        return out;
    }

    function buildClassPrototypes(vectorsByClass, maxK) {
        const result = {};
        for (const cls of Object.keys(vectorsByClass)) {
            const list = vectorsByClass[cls];
            if (!list || list.length === 0) continue;
            const normList = list.map(l2Normalize);
            const k = Math.min(maxK || 4, normList.length);
            if (normList.length <= k) {
                result[cls] = normList.map(v => Array.from(v, x => Math.round(x * 10000) / 10000));
                continue;
            }
            // Farthest-first seeding + 6 iterations spherical k-means
            const centers = [normList[0]];
            while (centers.length < k) {
                let worstIdx = 0, worstSim = 2;
                for (let i = 0; i < normList.length; i++) {
                    let bestSim = -2;
                    for (const c of centers) {
                        const s = nccScore(normList[i], c);
                        if (s > bestSim) bestSim = s;
                    }
                    if (bestSim < worstSim) {
                        worstSim = bestSim;
                        worstIdx = i;
                    }
                }
                centers.push(normList[worstIdx]);
            }
            const dim = normList[0].length;
            for (let it = 0; it < 6; it++) {
                const sums = centers.map(() => new Float32Array(dim));
                const cnts = new Int32Array(k);
                for (const v of normList) {
                    let bestC = 0, bestS = -2;
                    for (let c = 0; c < k; c++) {
                        const s = nccScore(v, centers[c]);
                        if (s > bestS) { bestS = s; bestC = c; }
                    }
                    cnts[bestC]++;
                    const acc = sums[bestC];
                    for (let d = 0; d < dim; d++) acc[d] += v[d];
                }
                for (let c = 0; c < k; c++) {
                    if (cnts[c] > 0) centers[c] = l2Normalize(sums[c]);
                }
            }
            result[cls] = centers.map(v => Array.from(v, x => Math.round(x * 10000) / 10000));
        }
        return result;
    }

    function trainMlpHead(trainItems, inDim, hidDim, outDim, opts) {
        const epochs = opts.epochs || 45;
        const lrInit = opts.lr || 0.0035;
        const wd = opts.weightDecay || 1e-4;
        const rng = opts.rng || createPrng(42);
        const mlp = createMlp(inDim, hidDim, outDim, rng);

        if (trainItems.length === 0) return { mlp, lossHistory: [] };

        // Adam moment buffers
        const mW1 = new Float32Array(mlp.w1.length), vW1 = new Float32Array(mlp.w1.length);
        const mB1 = new Float32Array(mlp.b1.length), vB1 = new Float32Array(mlp.b1.length);
        const mW2 = new Float32Array(mlp.w2.length), vW2 = new Float32Array(mlp.w2.length);
        const mB2 = new Float32Array(mlp.b2.length), vB2 = new Float32Array(mlp.b2.length);

        const gW1 = new Float32Array(mlp.w1.length);
        const gB1 = new Float32Array(mlp.b1.length);
        const gW2 = new Float32Array(mlp.w2.length);
        const gB2 = new Float32Array(mlp.b2.length);
        const hBuf = new Float32Array(hidDim);
        const dH = new Float32Array(hidDim);
        const dOut = new Float32Array(outDim);

        const order = new Int32Array(trainItems.length);
        for (let i = 0; i < order.length; i++) order[i] = i;

        const batchSize = Math.min(32, Math.max(8, Math.floor(trainItems.length / 6)));
        let stepNum = 0;
        const beta1 = 0.9, beta2 = 0.999, eps = 1e-8;
        const lossHistory = [];

        function adamUpdate(param, grad, m, v, lr, decay) {
            const bc1 = 1 - Math.pow(beta1, stepNum);
            const bc2 = 1 - Math.pow(beta2, stepNum);
            const stepLr = lr * Math.sqrt(bc2) / bc1;
            for (let i = 0; i < param.length; i++) {
                const g = grad[i] + (decay ? decay * param[i] : 0);
                m[i] = beta1 * m[i] + (1 - beta1) * g;
                v[i] = beta2 * v[i] + (1 - beta2) * g * g;
                param[i] -= stepLr * m[i] / (Math.sqrt(v[i]) + eps);
            }
        }

        for (let ep = 0; ep < epochs; ep++) {
            // Shuffle
            for (let i = order.length - 1; i > 0; i--) {
                const j = Math.floor(rng() * (i + 1));
                const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
            }
            const cosScale = 0.15 + 0.85 * 0.5 * (1 + Math.cos(Math.PI * ep / epochs));
            const lr = lrInit * cosScale;
            let epLoss = 0;

            for (let bStart = 0; bStart < order.length; bStart += batchSize) {
                const bEnd = Math.min(order.length, bStart + batchSize);
                const invB = 1.0 / (bEnd - bStart);
                gW1.fill(0); gB1.fill(0); gW2.fill(0); gB2.fill(0);

                for (let bi = bStart; bi < bEnd; bi++) {
                    const item = trainItems[order[bi]];
                    const x = item.x;
                    const y = item.y;
                    const probs = mlpForward(mlp, x, hBuf);
                    epLoss += -Math.log(Math.max(1e-7, probs[y]));

                    // Label smoothing 0.03
                    for (let k = 0; k < outDim; k++) {
                        const target = (k === y) ? 0.97 : (0.03 / Math.max(1, outDim - 1));
                        dOut[k] = (probs[k] - target) * invB;
                    }
                    for (let j = 0; j < hidDim; j++) dH[j] = 0;
                    for (let k = 0; k < outDim; k++) {
                        const dk = dOut[k];
                        gB2[k] += dk;
                        const off = k * hidDim;
                        for (let j = 0; j < hidDim; j++) {
                            gW2[off + j] += dk * hBuf[j];
                            dH[j] += dk * mlp.w2[off + j];
                        }
                    }
                    for (let j = 0; j < hidDim; j++) {
                        const dj = dH[j] * (hBuf[j] > 0 ? 1.0 : 0.1);
                        gB1[j] += dj;
                        const off = j * inDim;
                        for (let i = 0; i < inDim; i++) {
                            gW1[off + i] += dj * x[i];
                        }
                    }
                }
                stepNum++;
                adamUpdate(mlp.w1, gW1, mW1, vW1, lr, wd);
                adamUpdate(mlp.b1, gB1, mB1, vB1, lr, 0);
                adamUpdate(mlp.w2, gW2, mW2, vW2, lr, wd);
                adamUpdate(mlp.b2, gB2, mB2, vB2, lr, 0);
            }
            lossHistory.push(epLoss / order.length);
            if (opts.onEpoch) opts.onEpoch(ep + 1, epochs, lossHistory[lossHistory.length - 1]);
        }

        return { mlp, lossHistory };
    }

    // Train full Scanner Model (`infinite` or `classic`) from labeled sample records
    // Each sample in `samples`:
    //   { id, isNegative, rank, suit, zone, rank20x24, suit16x16, rankFeat, suitFeat, validFeat }
    function trainScannerModel(samples, options, onProgress) {
        const opts = options || {};
        const modelType = opts.modelType === 'classic' ? 'classic' : 'infinite';
        const isClassic = modelType === 'classic';
        const preset = opts.preset || 'balanced'; // 'fast' | 'balanced' | 'thorough'
        const epochs = preset === 'fast' ? 28 : (preset === 'thorough' ? 70 : 45);
        const augPerSample = preset === 'fast' ? 4 : (preset === 'thorough' ? 12 : 7);
        const rng = createPrng(opts.seed || 20261202);

        const posSamples = [];
        const negSamples = [];
        for (const s of (samples || [])) {
            if (!s) continue;
            const rf = s.rankFeat ? new Float32Array(s.rankFeat) : null;
            const sf = s.suitFeat ? new Float32Array(s.suitFeat) : null;
            const vf = s.validFeat ? new Float32Array(s.validFeat) : null;
            const r20 = s.rank20x24 ? new Float32Array(s.rank20x24) : null;
            const s16 = s.suit16x16 ? new Float32Array(s.suit16x16) : null;
            const item = { id: s.id, isNegative: !!s.isNegative, rank: s.rank || '', suit: s.suit || '', zone: s.zone || '', rf, sf, vf, r20, s16 };
            if (item.isNegative) negSamples.push(item);
            else posSamples.push(item);
        }

        // Stratified 80/20 train/val split (when class has >= 4 samples; otherwise include in train AND val for diagnostics)
        function splitByClass(items, getKey) {
            const byCls = {};
            for (const it of items) {
                const k = getKey(it);
                if (!k) continue;
                if (!byCls[k]) byCls[k] = [];
                byCls[k].push(it);
            }
            const train = [], val = [];
            for (const k of Object.keys(byCls)) {
                const arr = byCls[k].slice();
                for (let i = arr.length - 1; i > 0; i--) {
                    const j = Math.floor(rng() * (i + 1));
                    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
                }
                if (arr.length >= 4) {
                    const nVal = Math.max(1, Math.round(arr.length * 0.2));
                    for (let i = 0; i < arr.length - nVal; i++) train.push(arr[i]);
                    for (let i = arr.length - nVal; i < arr.length; i++) val.push(arr[i]);
                } else {
                    for (const x of arr) { train.push(x); val.push(x); }
                }
            }
            return { train, val, byCls };
        }

        const rankLabeled = posSamples.filter(s => RANKS.includes(s.rank) && s.rf && s.rf.length === RANK_FEAT_DIM);
        const suitLabeled = posSamples.filter(s => SUITS.includes(s.suit) && s.sf && s.sf.length === SUIT_FEAT_DIM);
        const validPos = posSamples.filter(s => s.vf && s.vf.length === VALID_FEAT_DIM);
        const validNeg = negSamples.filter(s => s.vf && s.vf.length === VALID_FEAT_DIM);

        const rankSplit = splitByClass(rankLabeled, s => s.rank);
        const suitSplit = splitByClass(suitLabeled, s => s.suit);

        // Build Multi-Prototypes on ALL clean labeled vectors per class
        const rankVecMap = {};
        for (const s of rankLabeled) {
            if (!rankVecMap[s.rank]) rankVecMap[s.rank] = [];
            rankVecMap[s.rank].push(s.rf);
        }
        const suitVecMap = {};
        for (const s of suitLabeled) {
            if (!suitVecMap[s.suit]) suitVecMap[s.suit] = [];
            suitVecMap[s.suit].push(s.sf);
        }
        const rankPrototypes = buildClassPrototypes(rankVecMap, 5);
        const suitPrototypes = buildClassPrototypes(suitVecMap, 5);

        // Class-balanced augmented training arrays
        const rankTrainAug = [];
        const maxRankCls = Math.max(1, ...Object.values(rankSplit.byCls).map(a => a.length));
        for (const r of RANKS) {
            const clsTrain = rankSplit.train.filter(s => s.rank === r);
            if (clsTrain.length === 0) continue;
            const clsIdx = RANKS.indexOf(r);
            const targetCount = Math.max(clsTrain.length * (augPerSample + 1), Math.min(maxRankCls * (augPerSample + 1), 90));
            for (const s of clsTrain) rankTrainAug.push({ x: s.rf, y: clsIdx });
            while (rankTrainAug.filter(z => z.y === clsIdx).length < targetCount) {
                const src = clsTrain[Math.floor(rng() * clsTrain.length)];
                const ax = src.r20 ? augmentRankFeat(src.r20, src.rf, isClassic, rng) : src.rf;
                rankTrainAug.push({ x: ax, y: clsIdx });
            }
        }

        const suitTrainAug = [];
        const maxSuitCls = Math.max(1, ...Object.values(suitSplit.byCls).map(a => a.length));
        for (const su of SUITS) {
            const clsTrain = suitSplit.train.filter(s => s.suit === su);
            if (clsTrain.length === 0) continue;
            const clsIdx = SUITS.indexOf(su);
            const targetCount = Math.max(clsTrain.length * (augPerSample + 1), Math.min(maxSuitCls * (augPerSample + 1), 90));
            for (const s of clsTrain) suitTrainAug.push({ x: s.sf, y: clsIdx });
            while (suitTrainAug.filter(z => z.y === clsIdx).length < targetCount) {
                const src = clsTrain[Math.floor(rng() * clsTrain.length)];
                const ax = src.s16 ? augmentSuitFeat(src.s16, src.sf, isClassic, rng) : src.sf;
                suitTrainAug.push({ x: ax, y: clsIdx });
            }
        }

        const validTrainAug = [];
        const hasNegativeSamples = validNeg.length > 0 && validPos.length > 0;
        if (hasNegativeSamples) {
            const nTarget = Math.max(validPos.length, validNeg.length) * 3;
            for (let i = 0; i < nTarget; i++) {
                const p = validPos[i % validPos.length];
                const n = validNeg[i % validNeg.length];
                const px = new Float32Array(p.vf);
                const nx = new Float32Array(n.vf);
                if (i >= validPos.length) {
                    for (let d = 0; d < px.length; d++) px[d] += (rng() * 2 - 1) * 0.03;
                }
                if (i >= validNeg.length) {
                    for (let d = 0; d < nx.length; d++) nx[d] += (rng() * 2 - 1) * 0.03;
                }
                validTrainAug.push({ x: px, y: 1 });
                validTrainAug.push({ x: nx, y: 0 });
            }
        }

        const history = { rankLoss: [], suitLoss: [], validLoss: [] };

        if (onProgress) onProgress({ stage: 'validator', pct: 5 });
        const validTrained = hasNegativeSamples
            ? trainMlpHead(validTrainAug, VALID_FEAT_DIM, 32, 2, {
                epochs: Math.max(20, Math.round(epochs * 0.75)),
                lr: 0.004,
                rng
            })
            : null;
        if (validTrained) history.validLoss = validTrained.lossHistory;

        if (onProgress) onProgress({ stage: 'suit', pct: 25 });
        const suitTrained = suitTrainAug.length > 0
            ? trainMlpHead(suitTrainAug, SUIT_FEAT_DIM, 48, 4, {
                epochs,
                lr: 0.0035,
                rng,
                onEpoch: (ep, tot, loss) => {
                    if (onProgress && (ep % 5 === 0 || ep === tot)) {
                        onProgress({ stage: 'suit', pct: 25 + Math.round((ep / tot) * 30), epoch: ep, totalEpochs: tot, loss });
                    }
                }
            })
            : null;
        if (suitTrained) history.suitLoss = suitTrained.lossHistory;

        if (onProgress) onProgress({ stage: 'rank', pct: 55 });
        const rankTrained = rankTrainAug.length > 0
            ? trainMlpHead(rankTrainAug, RANK_FEAT_DIM, 64, 13, {
                epochs,
                lr: 0.0032,
                rng,
                onEpoch: (ep, tot, loss) => {
                    if (onProgress && (ep % 5 === 0 || ep === tot)) {
                        onProgress({ stage: 'rank', pct: 55 + Math.round((ep / tot) * 40), epoch: ep, totalEpochs: tot, loss });
                    }
                }
            })
            : null;
        if (rankTrained) history.rankLoss = rankTrained.lossHistory;

        // Assemble serializable model object
        const modelObj = {
            version: 2,
            trained: true,
            modelType,
            trainedAt: new Date().toISOString(),
            hasNegativeSamples,
            stats: {
                totalSamples: samples ? samples.length : 0,
                positiveSamples: posSamples.length,
                negativeSamples: negSamples.length,
                rankSamples: rankLabeled.length,
                suitSamples: suitLabeled.length,
                rankCounts: Object.fromEntries(RANKS.map(r => [r, (rankVecMap[r] || []).length])),
                suitCounts: Object.fromEntries(SUITS.map(s => [s, (suitVecMap[s] || []).length]))
            },
            validatorMlp: validTrained ? serializeMlp(validTrained.mlp) : null,
            suitMlp: suitTrained ? serializeMlp(suitTrained.mlp) : null,
            rankMlp: rankTrained ? serializeMlp(rankTrained.mlp) : null,
            suitPrototypes,
            rankPrototypes,
            history: {
                rankLoss: history.rankLoss.map(v => Math.round(v * 10000) / 10000),
                suitLoss: history.suitLoss.map(v => Math.round(v * 10000) / 10000),
                validLoss: history.validLoss.map(v => Math.round(v * 10000) / 10000)
            }
        };

        // Evaluate Validation Accuracy & Confusion Matrices using exact runtime ensemble!
        const hydrated = hydrateModel(modelObj);
        const evalCfg = createDefaultConfig(modelType);
        evalCfg.tracker.suitConfMin = 0.0; // Evaluate raw top-1 4-suit accuracy in confusion matrix
        evalCfg.tracker.minBoxConf = 0.0;

        const rankConfMat = Array.from({ length: 13 }, () => new Array(13).fill(0));
        let rankCorrect = 0, rankEvalTotal = 0;
        const misclassifiedIds = [];

        for (const s of rankSplit.val) {
            const fakeFeats = {
                color: (s.suit === 'H' || s.suit === 'D') ? 'R' : 'B',
                colorConf: 0.95,
                rankBox: { x: 0, y: 0, w: 1, h: 1 },
                suit16x16: s.s16 || new Float32Array(256),
                rank20x24: s.r20 || new Float32Array(480),
                rankFeat: s.rf,
                suitFeat: s.sf || new Float32Array(SUIT_FEAT_DIM),
                validFeat: s.vf || new Float32Array(VALID_FEAT_DIM),
                appearanceHash: new Float32Array(144)
            };
            const pred = classifyCardFeatures(fakeFeats, hydrated, evalCfg, { ignoreValidator: true, keepLowConf: true });
            const trueIdx = RANKS.indexOf(s.rank);
            const predIdx = RANKS.indexOf(pred.rank);
            if (trueIdx >= 0 && predIdx >= 0) {
                rankConfMat[trueIdx][predIdx]++;
                rankEvalTotal++;
                if (trueIdx === predIdx) rankCorrect++;
                else if (s.id) misclassifiedIds.push(s.id);
            }
        }

        const suitConfMat = Array.from({ length: 4 }, () => new Array(4).fill(0));
        let suitCorrect = 0, suitEvalTotal = 0;
        for (const s of suitSplit.val) {
            const fakeFeats = {
                color: (s.suit === 'H' || s.suit === 'D') ? 'R' : 'B',
                colorConf: 0.95,
                rankBox: null,
                suit16x16: s.s16 || new Float32Array(256),
                rank20x24: new Float32Array(480),
                rankFeat: new Float32Array(RANK_FEAT_DIM),
                suitFeat: s.sf,
                validFeat: s.vf || new Float32Array(VALID_FEAT_DIM),
                appearanceHash: new Float32Array(144)
            };
            const pred = classifyCardFeatures(fakeFeats, hydrated, evalCfg, { ignoreValidator: true, keepLowConf: true });
            const trueIdx = SUITS.indexOf(s.suit);
            const predIdx = SUITS.indexOf(pred.rawSuitGuess || pred.suit);
            if (trueIdx >= 0 && predIdx >= 0) {
                suitConfMat[trueIdx][predIdx]++;
                suitEvalTotal++;
                if (trueIdx === predIdx) suitCorrect++;
                else if (s.id && !misclassifiedIds.includes(s.id)) misclassifiedIds.push(s.id);
            }
        }

        let validCorrect = 0, validEvalTotal = 0;
        if (hasNegativeSamples && hydrated.validatorMlp) {
            for (const s of validPos) {
                const p = mlpForward(hydrated.validatorMlp, s.vf)[1];
                validEvalTotal++;
                if (p >= 0.5) validCorrect++;
            }
            for (const s of validNeg) {
                const p = mlpForward(hydrated.validatorMlp, s.vf)[1];
                validEvalTotal++;
                if (p < 0.5) validCorrect++;
            }
        }

        modelObj.metrics = {
            rankValAcc: rankEvalTotal > 0 ? Number((rankCorrect / rankEvalTotal).toFixed(4)) : null,
            suitValAcc: suitEvalTotal > 0 ? Number((suitCorrect / suitEvalTotal).toFixed(4)) : null,
            validAcc: validEvalTotal > 0 ? Number((validCorrect / validEvalTotal).toFixed(4)) : null,
            rankEvalTotal,
            suitEvalTotal,
            validEvalTotal,
            rankConfusion: rankConfMat,
            suitConfusion: suitConfMat,
            misclassifiedIds
        };

        if (onProgress) onProgress({ stage: 'done', pct: 100 });
        return modelObj;
    }

    // -----------------------------------------------------------------------
    // 6. Zone Candidate Segmentation (Infinite 2D Overlays + Classic 7-Seat Felt)
    // -----------------------------------------------------------------------
    function boxIoU(a, b) {
        const x0 = Math.max(a.x, b.x);
        const y0 = Math.max(a.y, b.y);
        const x1 = Math.min(a.x + a.w, b.x + b.w);
        const y1 = Math.min(a.y + a.h, b.y + b.h);
        if (x1 <= x0 || y1 <= y0) return 0;
        const inter = (x1 - x0) * (y1 - y0);
        const union = a.w * a.h + b.w * b.h - inter;
        return union > 0 ? (inter / union) : 0;
    }

    function findWhiteComponents(rgba, w, h, lumMin, satMax, minCardH, minArea) {
        const areaTot = w * h;
        const mask = sharedScratch.u8('fwc_mask', areaTot);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 4;
                if (isWhitePaper(rgba[i], rgba[i + 1], rgba[i + 2], lumMin, satMax)) {
                    mask[y * w + x] = 1;
                }
            }
        }
        const vis = sharedScratch.u8('fwc_vis', areaTot);
        const q = sharedScratch.i32('fwc_q', areaTot);
        const comps = [];
        for (let sy = 0; sy < h; sy++) {
            for (let sx = 0; sx < w; sx++) {
                const s = sy * w + sx;
                if (!mask[s] || vis[s]) continue;
                let head = 0, tail = 0;
                q[tail++] = s; vis[s] = 1;
                let x0 = sx, x1 = sx, y0 = sy, y1 = sy, area = 0;
                while (head < tail) {
                    const cur = q[head++];
                    const cx = cur % w, cy = (cur / w) | 0;
                    area++;
                    if (cx < x0) x0 = cx;
                    if (cx > x1) x1 = cx;
                    if (cy < y0) y0 = cy;
                    if (cy > y1) y1 = cy;
                    if (cx > 0 && mask[cur - 1] && !vis[cur - 1]) { vis[cur - 1] = 1; q[tail++] = cur - 1; }
                    if (cx < w - 1 && mask[cur + 1] && !vis[cur + 1]) { vis[cur + 1] = 1; q[tail++] = cur + 1; }
                    if (cy > 0 && mask[cur - w] && !vis[cur - w]) { vis[cur - w] = 1; q[tail++] = cur - w; }
                    if (cy < h - 1 && mask[cur + w] && !vis[cur + w]) { vis[cur + w] = 1; q[tail++] = cur + w; }
                }
                const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
                if (ch >= minCardH && cw >= Math.max(11, minCardH * 0.24) && area >= minArea) {
                    comps.push({ x0, y0, x1, y1, w: cw, h: ch, area });
                }
            }
        }
        comps.sort((a, b) => a.x0 - b.x0);
        return comps;
    }

    function detectInfiniteDealerZone(rgba, w, h, refGameW, refGameH, model, config, opts) {
        const cfg = config || createDefaultConfig('infinite');
        const geo = cfg.geometry || {};
        const cc = cfg.colorCalib || {};
        const gH = refGameH || h * 7.5;
        // Tolerate both tightly cropped 16:9 game frames AND full-window ("Full Frame") YouTube captures
        const minCardH = Math.max(15, Math.round(gH * 0.028));
        const maxBadgeH = Math.max(13, Math.round(gH * 0.025));
        // Real 2D Dealer overlay cards sit at ~0.045..0.095*gH (never taller than ~0.115*gH)
        const maxCardH = Math.max(minCardH + 18, Math.round(gH * 0.115));
        const baseLum = typeof cc.paperLumMin === 'number' ? cc.paperLumMin : 178;
        const baseSat = typeof cc.paperSatMax === 'number' ? cc.paperSatMax : 42;

        // Separate/reject dealer white shirt sleeves (e.g. tall or slanted white cuff/arm touching
        // the borders of the DEALER box, either standalone or physically touching the rightmost card!).
        let hadOversizedWhite = false;
        const cleanWhiteShirtFromComp = (rawComp, lumMin, satMax) => {
            const touchesTop = rawComp.y0 <= 1;
            const touchesBot = rawComp.y1 >= h - 2;
            const touchesSide = rawComp.x0 <= 1 || rawComp.x1 >= w - 2;
            const spansFullH = touchesTop && touchesBot;
            const tooTall = rawComp.h > maxCardH;
            const tallBorderBlob = (touchesTop || touchesBot || touchesSide) && rawComp.h > Math.round(gH * 0.088);
            const sideTouchingWide = touchesSide && rawComp.w > Math.round(maxCardH * 1.05);
            if (!tooTall && !spansFullH && !tallBorderBlob && !sideTouchingWide) {
                return rawComp;
            }
            hadOversizedWhite = true;
            // Scan per-column white vertical span and isolate the dominant flat-topped horizontal
            // rectangular card band (rejecting slanted or border-spanning white shirt sleeves cleanly!).
            const rw = rawComp.w;
            const cTop = new Int16Array(rw);
            const cBot = new Int16Array(rw);
            const isCardCol = new Uint8Array(rw);
            const candCols = [];
            for (let lx = 0; lx < rw; lx++) {
                const x = rawComp.x0 + lx;
                let t = -1, b = -1;
                for (let y = rawComp.y0; y <= rawComp.y1; y++) {
                    const i = (y * w + x) * 4;
                    if (isWhitePaper(rgba[i], rgba[i + 1], rgba[i + 2], lumMin, satMax)) {
                        if (t < 0) t = y;
                        b = y;
                    }
                }
                cTop[lx] = t;
                cBot[lx] = b;
                if (t >= 0) {
                    const colH = b - t + 1;
                    const colSpansBorder = (t <= 1 && b >= h - 2);
                    const colShirtTall = (t <= 1 && colH > Math.round(maxCardH * 0.85));
                    if (colH >= minCardH && colH <= maxCardH && !colSpansBorder && !colShirtTall) {
                        candCols.push(lx);
                    }
                }
            }
            const minCardW = Math.max(10, Math.round(minCardH * 0.42));
            if (candCols.length < minCardW) {
                return null; // Pure white shirt sleeve — no rectangular card body inside!
            }
            // Vote for the dominant flat horizontal (top, bot) band in 3px buckets:
            // upright 2D overlay cards all share identical (top, bot), whereas slanted sleeves drift!
            let bestBandCnt = 0, modeTop = -1, modeBot = -1;
            const bandMap = new Map();
            for (let i = 0; i < candCols.length; i++) {
                const lx = candCols[i];
                const kt = Math.round(cTop[lx] / 3);
                const kb = Math.round(cBot[lx] / 3);
                for (let dt = -1; dt <= 1; dt++) {
                    for (let db = -1; db <= 1; db++) {
                        const key = ((kt + dt) << 12) | ((kb + db) & 0xfff);
                        const cnt = (bandMap.get(key) || 0) + 1;
                        bandMap.set(key, cnt);
                        if (cnt > bestBandCnt) {
                            bestBandCnt = cnt;
                            modeTop = (kt + dt) * 3;
                            modeBot = (kb + db) * 3;
                        }
                    }
                }
            }
            if (bestBandCnt < minCardW) return null;
            for (let i = 0; i < candCols.length; i++) {
                const lx = candCols[i];
                if (Math.abs(cTop[lx] - modeTop) <= 4 && Math.abs(cBot[lx] - modeBot) <= 4) {
                    isCardCol[lx] = 1;
                }
            }
            // Find widest contiguous matching column run (allowing 2px gap for vertical rank/suit ink)
            let bestX0 = -1, bestX1 = -1, bestRunW = 0;
            let curX0 = -1, curX1 = -1, gap = 0;
            const flushRun = () => {
                if (curX0 >= 0) {
                    const rwRun = curX1 - curX0 + 1;
                    if (rwRun > bestRunW) { bestRunW = rwRun; bestX0 = curX0; bestX1 = curX1; }
                }
                curX0 = -1; curX1 = -1; gap = 0;
            };
            for (let lx = 0; lx < rw; lx++) {
                if (isCardCol[lx]) {
                    if (curX0 < 0) curX0 = lx;
                    curX1 = lx;
                    gap = 0;
                } else if (curX0 >= 0) {
                    gap++;
                    if (gap > 2) flushRun();
                }
            }
            flushRun();
            if (bestRunW < Math.max(12, Math.round(minCardH * 0.45))) {
                return null;
            }
            const tops = [], bots = [];
            for (let lx = bestX0; lx <= bestX1; lx++) {
                if (isCardCol[lx]) { tops.push(cTop[lx]); bots.push(cBot[lx]); }
            }
            if (tops.length < 8) return null;
            tops.sort((a, b) => a - b);
            bots.sort((a, b) => a - b);
            const medTop = tops[tops.length >> 1];
            const medBot = bots[bots.length >> 1];
            const medH = medBot - medTop + 1;
            if (medH < minCardH || medH > maxCardH) return null;
            let flatCols = 0;
            for (let lx = bestX0; lx <= bestX1; lx++) {
                if (isCardCol[lx] && Math.abs(cTop[lx] - medTop) <= 4 && Math.abs(cBot[lx] - medBot) <= 4) {
                    flatCols++;
                }
            }
            if (flatCols < tops.length * 0.65) return null;
            return {
                x0: rawComp.x0 + bestX0,
                x1: rawComp.x0 + bestX1,
                y0: medTop,
                y1: medBot,
                w: bestRunW,
                h: medH,
                area: bestRunW * medH
            };
        };

        const runDealerPass = (lumMin, satMax) => {
            const comps = findWhiteComponents(rgba, w, h, lumMin, satMax, minCardH, minCardH * 6);
            const passCards = [];

            for (const origComp of comps) {
                if (origComp.h <= maxBadgeH) continue;
                // Reject small wide score oval (e.g. "16") whether standalone or sitting below real dealer cards
                if (origComp.h < Math.round(gH * 0.032) && origComp.w > origComp.h * 1.40) continue;

                const rawComp = cleanWhiteShirtFromComp(origComp, lumMin, satMax);
                if (!rawComp || rawComp.h <= maxBadgeH) continue;

                // Measure component's own peak paper brightness so dimmed cards aren't falsely trimmed
                const rawW = rawComp.w;
                let peakLum = 180;
                {
                    const hist = new Uint32Array(256);
                    let nCnt = 0;
                    for (let y = rawComp.y0 + 2; y <= rawComp.y1 - 2; y++) {
                        for (let x = rawComp.x0; x <= rawComp.x1; x++) {
                            const i = (y * w + x) * 4;
                            const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                            const sat = Math.max(r, g, b) - Math.min(r, g, b);
                            if (sat <= 36) {
                                const l = Math.max(0, Math.min(255, Math.round(pixelLum(r, g, b))));
                                hist[l]++;
                                nCnt++;
                            }
                        }
                    }
                    if (nCnt > 0) {
                        const tgt = Math.max(1, Math.floor(nCnt * 0.85));
                        let acc = 0;
                        for (let l = 0; l < 256; l++) {
                            acc += hist[l];
                            if (acc >= tgt) { peakLum = l; break; }
                        }
                    }
                }
                const colBrightCut = Math.max(132, Math.min(206, Math.round(peakLum * 0.86)));
                const compDimScale = Math.min(1.0, Math.max(0.58, peakLum / 225));

                // Trim face-down grey hole card on right
                const colBrightFrac = new Float32Array(rawW);
                for (let lx = 0; lx < rawW; lx++) {
                    const x = rawComp.x0 + lx;
                    let bwCnt = 0, tot = 0;
                    for (let y = rawComp.y0 + 3; y <= rawComp.y1 - 3; y++) {
                        const i = (y * w + x) * 4;
                        const lum = pixelLum(rgba[i], rgba[i + 1], rgba[i + 2]);
                        const sat = Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) - Math.min(rgba[i], rgba[i + 1], rgba[i + 2]);
                        tot++;
                        if (lum >= colBrightCut && (sat <= 36 || isGoldCoinOrSparkle(rgba[i], rgba[i + 1], rgba[i + 2]))) bwCnt++;
                    }
                    colBrightFrac[lx] = tot > 0 ? (bwCnt / tot) : 0;
                }

                let trimW = rawW;
                const approxHoleW = Math.max(14, Math.round(rawComp.h * 0.62));
                if (rawW >= Math.round(rawComp.h * 1.15)) {
                    const hi = Math.max(1, rawW - 2);
                    const lo = Math.max(0, hi - approxHoleW + 2);
                    let sumF = 0;
                    for (let lx = lo; lx < hi; lx++) sumF += colBrightFrac[lx];
                    if ((sumF / Math.max(1, hi - lo)) < 0.34) {
                        let cutLx = lo;
                        for (let lx = Math.min(rawW - 3, lo + 6); lx >= Math.round(rawComp.h * 0.45); lx--) {
                            if (colBrightFrac[lx - 1] >= 0.52 && colBrightFrac[lx + 1] < 0.36) {
                                cutLx = lx;
                                break;
                            }
                        }
                        trimW = cutLx;
                    }
                }

                const cw = trimW, ch = rawComp.h;
                if (cw < Math.round(ch * 0.42)) continue;
                const expFullW = ch * (geo.dealerFullAspect || 0.68);
                const expStripW = ch * (geo.dealerStripAspect || 0.385);

                const evalBox = (box) => {
                    // Reject physical felt cards carrying Evolution's center optical barcode that
                    // occasionally pass across the virtual 2D Dealer overlay recognition zone!
                    if (hasPhysicalCardBarcode(rgba, w, h, box)) return;
                    const feats = extractCardFeatures(rgba, w, h, box, Object.assign({}, opts, {
                        config: cfg,
                        zoneKey: 'dealer',
                        minPipPx: 5
                    }));
                    if (!feats) return;
                    const cls = classifyCardFeatures(feats, model, cfg, opts);
                    if (cls && !cls.rejected) passCards.push(Object.assign({ box, feats }, cls));
                };

                if (cw <= expFullW * 1.28) {
                    evalBox({ x: rawComp.x0, y: rawComp.y0, w: cw, h: ch });
                    continue;
                }
                // Reject a standalone landscape physical card (aspect ~0.92..1.40 with strong center barcode)
                // before attempting multi-card vertical slicing!
                if (cw <= ch * 1.40 && hasPhysicalCardBarcode(rgba, w, h, { x: rawComp.x0, y: rawComp.y0, w: cw, h: ch }, 0.24)) {
                    continue;
                }

                const colMidLum = new Float32Array(cw);
                const colHasInk = new Uint8Array(cw);
                const colInkLumCut = Math.min(150, Math.round(peakLum * 0.66));
                const colRedCut = Math.max(20, Math.round(36 * compDimScale));
                const colRedRMin = Math.max(80, Math.round(120 * compDimScale));
                for (let lx = 0; lx < cw; lx++) {
                    const x = rawComp.x0 + lx;
                    let sumMid = 0, cntMid = 0, inkPx = 0;
                    for (let y = rawComp.y0 + 2; y <= rawComp.y1 - 2; y++) {
                        const idx = (y * w + x) * 4;
                        const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
                        const lum = pixelLum(r, g, b);
                        const relY = (y - rawComp.y0) / ch;
                        if (relY >= 0.42 && relY <= 0.64) { sumMid += lum; cntMid++; }
                        if (!isGoldCoinOrSparkle(r, g, b) &&
                            (lum < colInkLumCut || (r > colRedRMin && (r - Math.max(g, b)) > colRedCut))) inkPx++;
                    }
                    colMidLum[lx] = cntMid > 0 ? sumMid / cntMid : 255;
                    if (inkPx >= 2) colHasInk[lx] = 1;
                }

                const minStep = Math.max(9, Math.round(expStripW * 0.74));
                const maxStep = Math.round(expStripW * 1.34);
                const cuts = [0];
                let curX = 0;
                while (cw - curX > expFullW * 1.18) {
                    const searchLo = curX + minStep;
                    const searchHi = Math.min(cw - Math.round(expFullW * 0.72), curX + maxStep);
                    if (searchLo > searchHi) break;
                    let bestX = Math.round(curX + expStripW);
                    let bestScore = -1e9;
                    for (let lx = searchLo; lx <= searchHi; lx++) {
                        const dip = 0.5 * (colMidLum[Math.max(0, lx - 2)] + colMidLum[Math.min(cw - 1, lx + 2)]) - colMidLum[lx];
                        const sc = dip * 2.5 + (colHasInk[lx] ? -10.0 : 6.0) - Math.abs((lx - curX) - expStripW) * 0.75;
                        if (sc > bestScore) { bestScore = sc; bestX = lx; }
                    }
                    cuts.push(bestX);
                    curX = bestX;
                }
                cuts.push(cw);

                for (let i = 0; i < cuts.length - 1; i++) {
                    evalBox({ x: rawComp.x0 + cuts[i], y: rawComp.y0, w: cuts[i + 1] - cuts[i], h: ch });
                }
            }

            // Reject tiny residual score ovals ONLY relative to actually validated cards (never relative to a tall white shirt!)
            if (passCards.length > 1) {
                const maxValidH = passCards.reduce((m, c) => (c.box.h > m ? c.box.h : m), 0);
                let filtered = (maxValidH >= 20)
                    ? passCards.filter(c => c.box.h >= maxValidH * 0.65)
                    : passCards.slice();
                // Virtual 2D Dealer overlay cards ALWAYS form ONE contiguous horizontal row anchored on the
                // left of the Dealer widget (overlapping/touching side-by-side). If a disconnected physical
                // felt card also entered the right side or another vertical row of the DEALER box, keep only
                // the single leftmost contiguous virtual cluster!
                if (filtered.length > 1) {
                    filtered.sort((a, b) => a.box.x - b.box.x);
                    const clusters = [];
                    for (const c of filtered) {
                        let placed = false;
                        for (const cl of clusters) {
                            const gapX = c.box.x - cl.maxX;
                            const sameY = Math.abs(c.box.y - cl.y) <= Math.max(10, cl.h * 0.22) &&
                                Math.abs(c.box.h - cl.h) <= Math.max(10, cl.h * 0.24);
                            if (sameY && gapX <= Math.max(16, cl.h * 0.42)) {
                                cl.items.push(c);
                                cl.maxX = Math.max(cl.maxX, c.box.x + c.box.w);
                                placed = true;
                                break;
                            }
                        }
                        if (!placed) {
                            clusters.push({
                                minX: c.box.x,
                                maxX: c.box.x + c.box.w,
                                y: c.box.y,
                                h: c.box.h,
                                items: [c]
                            });
                        }
                    }
                    if (clusters.length > 1) {
                        // Prefer the leftmost contiguous cluster (where virtual Dealer cards anchor & grow right);
                        // break ties by more cards / larger height.
                        clusters.sort((a, b) => {
                            if (Math.abs(a.minX - b.minX) > Math.max(16, Math.max(a.h, b.h) * 0.45)) {
                                return a.minX - b.minX;
                            }
                            return (b.items.length - a.items.length) || (b.h - a.h);
                        });
                        return clusters[0].items;
                    }
                }
                return filtered;
            }
            return passCards;
        };

        let cards = runDealerPass(baseLum, baseSat);
        // If Pass 1 saw an oversized white shirt blob and returned 0 cards (e.g. dealer's shaded white shirt
        // sat directly behind/around the 2D overlay card and swallowed it), peel pure-white 2D overlay cards
        // off the shaded studio shirt using tighter neutral-white paper thresholds!
        if (cards.length === 0 && hadOversizedWhite) {
            const hiLum = Math.min(232, Math.max(baseLum + 32, 222));
            if (hiLum > baseLum + 8) {
                cards = runDealerPass(hiLum, Math.min(22, baseSat));
            }
            if (cards.length === 0 && hiLum < 235) {
                cards = runDealerPass(235, Math.min(16, baseSat));
            }
        }
        // Automatic dimmed-card fallback when sitting out ("WAIT FOR NEXT GAME") — triggers even if
        // bright white dealer clothes were present in the box during the bright pass!
        if (cards.length === 0 && baseLum <= 195) {
            const dimLum = Math.max(122, baseLum - 46);
            cards = runDealerPass(dimLum, Math.min(34, baseSat));
        }
        return cards;
    }

    function estimateComponentShearSlope(maskBuf, bw, comp) {
        // Estimate horizontal shear slope (dx / dy) by splitting both outer edges (left & right)
        // at any horizontal step jump (|dx| >= 4 between adjacent rows) so every card's own
        // straight edge is measured cleanly with zero staircase-step contamination!
        // Left Split Hand leans '/' (slope < 0, ~-0.18..-0.24); Right Split Hand leans '\' (slope > 0).
        const extractStraightRuns = (isRight) => {
            const yPad = Math.max(2, Math.round(comp.h * 0.05));
            const y0 = comp.y0 + yPad, y1 = comp.y1 - yPad;
            const runs = [];
            let curY = [], curX = [];
            const flushRun = () => {
                const n = curY.length;
                if (n >= 7) {
                    // Reject runs clipped flat against zone boundary (x <= 1 or x >= bw - 2)
                    let clipped = 0;
                    for (let i = 0; i < n; i++) {
                        if ((!isRight && curX[i] <= 1) || (isRight && curX[i] >= bw - 2)) clipped++;
                    }
                    if (clipped <= n * 0.40) {
                        // Trim 1px at each end of the run to ignore rounded card corners
                        const iLo = n >= 10 ? 1 : 0;
                        const iHi = n >= 10 ? n - 1 : n;
                        const slopes = [];
                        const step = Math.max(2, Math.floor((iHi - iLo) / 4));
                        for (let i = iLo; i < iHi - step; i++) {
                            for (let j = i + step; j < iHi; j++) {
                                const dy = curY[j] - curY[i];
                                if (dy >= 4) slopes.push((curX[j] - curX[i]) / dy);
                            }
                        }
                        if (slopes.length > 0) {
                            slopes.sort((a, b) => a - b);
                            const med = slopes[slopes.length >> 1];
                            const mid = (iLo + iHi) >> 1;
                            const res = [];
                            for (let i = iLo; i < iHi; i++) {
                                res.push(Math.abs(curX[i] - (curX[mid] + med * (curY[i] - curY[mid]))));
                            }
                            res.sort((a, b) => a - b);
                            const mad = res[res.length >> 1];
                            if (mad <= 1.25) runs.push({ slope: med, mad, n: iHi - iLo });
                        }
                    }
                }
                curY = []; curX = [];
            };

            let prevX = -1;
            for (let y = y0; y <= y1; y++) {
                const rowOff = y * bw;
                let found = -1;
                if (!isRight) {
                    for (let x = comp.x0; x <= comp.x1; x++) {
                        if (maskBuf[rowOff + x]) { found = x; break; }
                    }
                } else {
                    for (let x = comp.x1; x >= comp.x0; x--) {
                        if (maskBuf[rowOff + x]) { found = x; break; }
                    }
                }
                if (found < 0 || (prevX >= 0 && Math.abs(found - prevX) >= 4)) {
                    flushRun();
                }
                if (found >= 0) {
                    curY.push(y);
                    curX.push(found);
                }
                prevX = found;
            }
            flushRun();
            return runs;
        };

        const segs = extractStraightRuns(false).concat(extractStraightRuns(true));
        if (segs.length < 2) return 0;

        // Ignore steep corner/ink-notch runs (|slope| > 0.34); real table-perspective card edges stay within +-0.32
        const validSegs = segs.filter(s => Math.abs(s.slope) <= 0.34);
        if (validSegs.length < 2) return 0;

        const weightedMedian = (arr) => {
            const sorted = arr.slice().sort((a, b) => a.slope - b.slope);
            let totW = 0;
            for (const s of sorted) totW += s.n;
            let acc = 0;
            for (const s of sorted) {
                acc += s.n;
                if (acc >= totW * 0.5) return s.slope;
            }
            return sorted[sorted.length >> 1].slope;
        };

        const neg = validSegs.filter(s => s.slope <= -0.07);
        const pos = validSegs.filter(s => s.slope >= 0.07);
        const flat = validSegs.filter(s => Math.abs(s.slope) < 0.07);

        // Require at least 2 agreeing slanted edges with no contradicting opposite-sign edges
        if (neg.length >= 2 && pos.length === 0 && neg.length >= flat.length) {
            const med = weightedMedian(neg);
            return Math.abs(med) >= 0.09 ? Math.max(-0.26, med) : 0;
        }
        if (pos.length >= 2 && neg.length === 0 && pos.length >= flat.length) {
            const med = weightedMedian(pos);
            return Math.abs(med) >= 0.09 ? Math.min(0.26, med) : 0;
        }
        return 0;
    }

    function unshearComponentPatch(srcRgba, srcMask, sw, sh, comp, slope) {
        const pad = 4;
        const yMid = 0.5 * (comp.y0 + comp.y1);
        const cornersX = [
            comp.x0 - slope * (comp.y0 - yMid),
            comp.x1 - slope * (comp.y0 - yMid),
            comp.x0 - slope * (comp.y1 - yMid),
            comp.x1 - slope * (comp.y1 - yMid)
        ];
        let uMinX = cornersX[0], uMaxX = cornersX[0];
        for (let k = 1; k < 4; k++) {
            if (cornersX[k] < uMinX) uMinX = cornersX[k];
            if (cornersX[k] > uMaxX) uMaxX = cornersX[k];
        }
        const uOriginX = Math.floor(uMinX) - pad;
        const uW = Math.max(16, Math.ceil(uMaxX) - uOriginX + pad + 1);
        const uH = Math.max(16, comp.h + pad * 2);
        const uRgba = new Uint8ClampedArray(uW * uH * 4);
        const uMask = new Uint8Array(uW * uH);

        // Precompute per-row horizontal extent of srcMask so bilinear interpolation NEVER bleeds
        // exterior dark table background into a card's left/right border (prevents false black edge bars!).
        const rowMinX = new Int16Array(comp.h);
        const rowMaxX = new Int16Array(comp.h);
        for (let ry = 0; ry < comp.h; ry++) {
            const sy = comp.y0 + ry;
            const ro = sy * sw;
            let lo = sw, hi = -1;
            for (let x = comp.x0; x <= comp.x1; x++) {
                if (srcMask[ro + x]) {
                    if (x < lo) lo = x;
                    hi = x;
                }
            }
            rowMinX[ry] = lo;
            rowMaxX[ry] = hi;
        }

        let ux0 = uW, uy0 = uH, ux1 = -1, uy1 = -1, uArea = 0;
        for (let uy = 0; uy < uH; uy++) {
            const srcY = comp.y0 + uy - pad;
            const syInt = Math.round(srcY);
            const inY = (syInt >= 0 && syInt < sh);
            const inCompY = (syInt >= comp.y0 && syInt <= comp.y1);
            const rMin = inCompY ? rowMinX[syInt - comp.y0] : sw;
            const rMax = inCompY ? rowMaxX[syInt - comp.y0] : -1;
            const shearDx = slope * (srcY - yMid);
            for (let ux = 0; ux < uW; ux++) {
                const srcX = uOriginX + ux + shearDx;
                const di = (uy * uW + ux) * 4;
                if (inY && srcX >= 0 && srcX <= sw - 1) {
                    const ix = Math.floor(srcX);
                    const ix1 = Math.min(sw - 1, ix + 1);
                    const fx = srcX - ix;
                    const sxNear = Math.round(srcX);
                    const ext0 = (ix < rMin || ix > rMax);
                    const ext1 = (ix1 < rMin || ix1 > rMax);
                    const i0 = (syInt * sw + ix) * 4;
                    const i1 = (syInt * sw + ix1) * 4;
                    if (ext0 && !ext1 && sxNear === ix1) {
                        uRgba[di] = srcRgba[i1]; uRgba[di + 1] = srcRgba[i1 + 1]; uRgba[di + 2] = srcRgba[i1 + 2];
                    } else if (!ext0 && ext1 && sxNear === ix) {
                        uRgba[di] = srcRgba[i0]; uRgba[di + 1] = srcRgba[i0 + 1]; uRgba[di + 2] = srcRgba[i0 + 2];
                    } else {
                        uRgba[di]     = Math.round(srcRgba[i0]     * (1 - fx) + srcRgba[i1]     * fx);
                        uRgba[di + 1] = Math.round(srcRgba[i0 + 1] * (1 - fx) + srcRgba[i1 + 1] * fx);
                        uRgba[di + 2] = Math.round(srcRgba[i0 + 2] * (1 - fx) + srcRgba[i1 + 2] * fx);
                    }
                    uRgba[di + 3] = 255;
                    if (inCompY && sxNear >= comp.x0 && sxNear <= comp.x1 && srcMask[syInt * sw + sxNear]) {
                        uMask[uy * uW + ux] = 1;
                        uArea++;
                        if (ux < ux0) ux0 = ux;
                        if (ux > ux1) ux1 = ux;
                        if (uy < uy0) uy0 = uy;
                        if (uy > uy1) uy1 = uy;
                    }
                } else {
                    uRgba[di] = 24; uRgba[di + 1] = 26; uRgba[di + 2] = 28; uRgba[di + 3] = 255;
                }
            }
        }
        if (uArea < 20 || ux1 <= ux0 || uy1 <= uy0) return null;
        const uComp = { x0: ux0, y0: uy0, x1: ux1, y1: uy1, w: ux1 - ux0 + 1, h: uy1 - uy0 + 1, area: uArea };
        const mapBoxBack = (uBox) => {
            const boxCenterY = comp.y0 + (uBox.y + uBox.h * 0.5) - pad;
            const origCx = uOriginX + (uBox.x + uBox.w * 0.5) + slope * (boxCenterY - yMid);
            return {
                x: Math.max(0, Math.min(sw - 4, Math.round(origCx - uBox.w * 0.5))),
                y: Math.max(0, Math.min(sh - 4, Math.round(comp.y0 + uBox.y - pad))),
                w: Math.min(sw, uBox.w),
                h: Math.min(sh, uBox.h)
            };
        };
        return { rgba: uRgba, mask: uMask, w: uW, h: uH, comp: uComp, mapBoxBack };
    }

    function detectInfinitePlayerZone(rgba, w, h, refGameW, refGameH, model, config, opts) {
        const cfg = config || createDefaultConfig('infinite');
        const geo = cfg.geometry || {};
        const cc = cfg.colorCalib || {};
        const minCardH = Math.max(16, Math.round((refGameH || h * 5.0) * 0.030));
        const areaTot = w * h;
        const seed = sharedScratch.u8('ip_seed', areaTot);
        const grow = sharedScratch.u8('ip_grow', areaTot);
        const vis = sharedScratch.u8('ip_vis', areaTot);
        const mask = sharedScratch.u8('ip_mask', areaTot);
        const q = sharedScratch.i32('ip_q', areaTot);

        const collectPlayerComps = (seedLum, seedSat, growLum, growSat, strictNeutral, targetMask) => {
            const dstMask = targetMask || mask;
            seed.fill(0, 0, areaTot);
            grow.fill(0, 0, areaTot);
            vis.fill(0, 0, areaTot);
            dstMask.fill(0, 0, areaTot);
            for (let p = 0; p < areaTot; p++) {
                const i = p * 4;
                const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                if (strictNeutral) {
                    if (g > r + 12 && g > b + 6) continue;
                    if (r > g + 16 && (r - b) > 28 && pixelLum(r, g, b) < 205) continue;
                }
                if (isWhitePaper(r, g, b, seedLum, seedSat)) {
                    seed[p] = 1; grow[p] = 1;
                } else if (isWhitePaper(r, g, b, growLum, growSat)) {
                    grow[p] = 1;
                }
            }
            const out = [];
            for (let sy = 0; sy < h; sy++) {
                for (let sx = 0; sx < w; sx++) {
                    const s = sy * w + sx;
                    if (!seed[s] || vis[s]) continue;
                    let head = 0, tail = 0;
                    q[tail++] = s; vis[s] = 1;
                    let x0 = sx, x1 = sx, y0 = sy, y1 = sy, area = 0, brightArea = 0;
                    while (head < tail) {
                        const cur = q[head++];
                        const cx = cur % w, cy = (cur / w) | 0;
                        area++;
                        if (seed[cur]) brightArea++;
                        if (cx < x0) x0 = cx;
                        if (cx > x1) x1 = cx;
                        if (cy < y0) y0 = cy;
                        if (cy > y1) y1 = cy;
                        if (cx > 0 && grow[cur - 1] && !vis[cur - 1]) { vis[cur - 1] = 1; q[tail++] = cur - 1; }
                        if (cx < w - 1 && grow[cur + 1] && !vis[cur + 1]) { vis[cur + 1] = 1; q[tail++] = cur + 1; }
                        if (cy > 0 && grow[cur - w] && !vis[cur - w]) { vis[cur - w] = 1; q[tail++] = cur - w; }
                        if (cy < h - 1 && grow[cur + w] && !vis[cur + w]) { vis[cur + w] = 1; q[tail++] = cur + w; }
                    }
                    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
                    if (ch >= minCardH && cw >= Math.round(minCardH * 0.62) && brightArea >= minCardH * 6) {
                        for (let k = 0; k < tail; k++) dstMask[q[k]] = 1;
                        out.push({ x0, y0, x1, y1, w: cw, h: ch, area });
                    }
                }
            }
            return out;
        };

        const baseLum = typeof cc.paperLumMin === 'number' ? cc.paperLumMin : 178;
        const baseSat = typeof cc.paperSatMax === 'number' ? cc.paperSatMax : 44;
        const seedSat = Math.max(16, Math.min(75, Math.round(baseSat * 0.85)));
        const growSat = Math.max(14, Math.min(75, Math.round(baseSat * 0.80)));
        const dimSeedSat = Math.max(14, Math.min(60, Math.round(baseSat * 0.72)));
        const dimGrowSat = Math.max(14, Math.min(62, Math.round(baseSat * 0.75)));
        const brightSeed = Math.max(130, Math.min(238, baseLum + 18));
        let comps = collectPlayerComps(brightSeed, seedSat, Math.max(112, brightSeed - 48), growSat, false, mask);
        // Automatic dimmed-card fallback when sitting out ("WAIT FOR NEXT GAME") OR during a split
        // when one split hand is active (bright) and the waiting split hand is dimmed!
        if (baseLum <= 195 && comps.length === 0) {
            const dimSeed = Math.max(118, baseLum - 44);
            comps = collectPlayerComps(dimSeed, dimSeedSat, Math.max(106, dimSeed - 16), dimGrowSat, true, mask);
        } else if (baseLum <= 195 && comps.length === 1) {
            const dimSeed = Math.max(118, baseLum - 44);
            const dimMask = new Uint8Array(areaTot);
            const dimComps = collectPlayerComps(dimSeed, dimSeedSat, Math.max(106, dimSeed - 16), dimGrowSat, true, dimMask);
            const c0 = comps[0];
            for (const dc of dimComps) {
                const horizGap = Math.max(dc.x0 - c0.x1, c0.x0 - dc.x1);
                const yOverlap = Math.min(c0.y1, dc.y1) - Math.max(c0.y0, dc.y0);
                const minH = Math.min(c0.h, dc.h);
                if (horizGap >= Math.max(8, Math.round(w * 0.05)) &&
                    yOverlap >= minH * 0.45 &&
                    dc.h >= Math.round(c0.h * 0.62) &&
                    dc.w >= Math.round(c0.w * 0.50)) {
                    for (let y = dc.y0; y <= dc.y1; y++) {
                        const rowOff = y * w;
                        for (let x = dc.x0; x <= dc.x1; x++) {
                            if (dimMask[rowOff + x]) mask[rowOff + x] = 1;
                        }
                    }
                    comps.push(dc);
                }
            }
        }
        comps.sort((a, b) => a.x0 - b.x0);

        // Detect Evolution Split layout: two horizontally separated card clusters at similar vertical band
        let isSplitLayout = false;
        if (comps.length >= 2) {
            for (let a = 0; a < comps.length && !isSplitLayout; a++) {
                for (let b = a + 1; b < comps.length; b++) {
                    const ca = comps[a], cb = comps[b];
                    const horizGap = cb.x0 - ca.x1;
                    const yOverlap = Math.min(ca.y1, cb.y1) - Math.max(ca.y0, cb.y0);
                    const minH = Math.min(ca.h, cb.h);
                    if (horizGap >= Math.max(8, Math.round(w * 0.05)) && yOverlap >= minH * 0.45) {
                        isSplitLayout = true;
                        break;
                    }
                }
            }
        }

        const cards = [];
        const singleCardH = Math.max(26, Math.round((refGameH || h * 5.0) * (geo.playerCardRelH || 0.066)));
        const singleCardW = Math.round(singleCardH * (geo.playerCardAspect || 0.90));
        const seamWhiteLum = Math.max(120, Math.min(185, baseLum - 12));

        // Find vertical card left-edge cuts across a horizontally fanned span [x0..x1] at vertical band [y0..y1]
        // (supports 2..6 horizontally fanned cards in both Split hands and Normal hands, e.g. 9♦ + 10♣ tail!).
        const findHorizontalCardCuts = (bufRgba, bw, bh, x0, x1, y0, y1, rawTopY, compX0, expCardW, expCardH, prefStepDx, maxCuts) => {
            const spanW = x1 - x0 + 1;
            const bandH = y1 - y0 + 1;
            const refH = Math.max(16, expCardH || Math.round(expCardW / 0.90));
            const stopSpanW = Math.max(Math.round(expCardW * 1.32), Math.round(refH * 1.27));
            const cutLimit = Math.max(2, Math.min(6, maxCuts || 6));
            if (spanW <= stopSpanW || bandH < 12) return [x0];

            // Estimate local peak paper brightness so dimmed cards cut identically to bright cards
            let peakLum = 185;
            {
                const hist = new Uint32Array(256);
                let nCnt = 0;
                const yA = Math.max(0, y0 + 2), yB = Math.min(bh - 1, y1 - 2);
                const xA = Math.max(0, x0), xB = Math.min(bw - 1, x1);
                for (let y = yA; y <= yB; y += 2) {
                    for (let x = xA; x <= xB; x += 2) {
                        const i = (y * bw + x) * 4;
                        const r = bufRgba[i], g = bufRgba[i + 1], b = bufRgba[i + 2];
                        const sat = Math.max(r, g, b) - Math.min(r, g, b);
                        if (sat <= 36) {
                            hist[Math.max(0, Math.min(255, Math.round(pixelLum(r, g, b))))]++;
                            nCnt++;
                        }
                    }
                }
                if (nCnt > 0) {
                    const tgt = Math.max(1, Math.floor(nCnt * 0.85));
                    let acc = 0;
                    for (let l = 0; l < 256; l++) {
                        acc += hist[l];
                        if (acc >= tgt) { peakLum = l; break; }
                    }
                }
            }
            const dimScale = Math.min(1.0, Math.max(0.58, peakLum / 225));
            const inkLumCut = Math.min(155, Math.round(peakLum * 0.68));
            const redCut = Math.max(20, Math.round(34 * dimScale));
            const redRMin = Math.max(80, Math.round(115 * dimScale));

            const colMidLum = new Float32Array(spanW);
            const colHasInk = new Uint8Array(spanW);
            const yB = Math.min(bh - 1, y1 - 2);
            for (let lx = 0; lx < spanW; lx++) {
                const x = Math.max(0, Math.min(bw - 1, x0 + lx));
                const ck = (x0 - compX0) + lx;
                const colTopY = (rawTopY && ck >= 0 && ck < rawTopY.length) ? Math.max(y0, rawTopY[ck]) : y0;
                const yStart = Math.max(0, colTopY + 2);
                const colBandH = Math.max(1, y1 - colTopY + 1);
                let sumMid = 0, cntMid = 0, inkPx = 0;
                for (let y = yStart; y <= yB; y++) {
                    const i = (y * bw + x) * 4;
                    const r = bufRgba[i], g = bufRgba[i + 1], b = bufRgba[i + 2];
                    const lum = pixelLum(r, g, b);
                    const relY = (y - colTopY) / colBandH;
                    if (relY >= 0.36 && relY <= 0.64) { sumMid += lum; cntMid++; }
                    if (relY <= 0.62 && (lum < inkLumCut || (r > redRMin && (r - (g > b ? g : b)) > redCut))) inkPx++;
                }
                colMidLum[lx] = cntMid > 0 ? (sumMid / cntMid) : 240;
                if (inkPx >= 2) colHasInk[lx] = 1;
            }

            const minStepK = Math.max(10, Math.round(refH * 0.39));
            const rawMaxStepK = Math.max(minStepK + 4, Math.round(refH * 0.68));
            const hasPrefStep = (typeof prefStepDx === 'number' && prefStepDx >= minStepK && prefStepDx <= rawMaxStepK);
            const maxStepK = hasPrefStep
                ? Math.max(minStepK + 4, Math.min(rawMaxStepK, Math.round(prefStepDx * 1.42)))
                : rawMaxStepK;
            const minLastW = Math.max(14, Math.round(Math.max(expCardW * 0.90, refH * 0.85)));

            let bestCuts = null;
            let bestTotalSc = -1e9;
            for (let K = 2; K <= cutLimit; K++) {
                if (spanW < minLastW + (K - 1) * minStepK) break;
                if (spanW > stopSpanW + (K - 1) * maxStepK) continue;

                // Estimate ideal rightmost card width & uniform step for this candidate K
                let idealLastW = Math.max(minLastW, Math.min(Math.round(refH * 1.14), Math.round(refH * 0.98)));
                if (hasPrefStep) {
                    const impliedLastW = spanW - (K - 1) * prefStepDx;
                    if (impliedLastW >= minLastW && impliedLastW <= stopSpanW) {
                        idealLastW = Math.round(0.55 * impliedLastW + 0.45 * idealLastW);
                    }
                }
                const idealStep = Math.max(minStepK, Math.min(maxStepK, (spanW - idealLastW) / (K - 1)));
                const snapWin = Math.max(5, Math.min(8, Math.round(idealStep * 0.32)));

                const candCuts = [x0];
                let curLx = 0;
                let seamSum = 0;
                let stepMin = 1e9, stepMax = 0;
                let validK = true;
                for (let j = 1; j < K; j++) {
                    const targetLx = Math.round(j * idealStep);
                    const remMin = minLastW + (K - 1 - j) * minStepK;
                    const remMax = stopSpanW + (K - 1 - j) * maxStepK;
                    const searchLo = Math.max(curLx + minStepK, spanW - remMax, targetLx - snapWin);
                    const searchHi = Math.min(spanW - remMin, curLx + maxStepK, targetLx + snapWin);
                    if (searchLo > searchHi) { validK = false; break; }
                    let bestLx = Math.min(searchHi, Math.max(searchLo, targetLx));
                    let bestCutSc = -1e9;
                    let bestRawSeam = -35;
                    for (let lx = searchLo; lx <= searchHi; lx++) {
                        const rawDip = 0.5 * (colMidLum[Math.max(0, lx - 2)] + colMidLum[Math.min(spanW - 1, lx + 2)]) - colMidLum[lx];
                        // Card-edge shadow dip is a subtle gray trough on white paper (NEVER a black ink stroke!)
                        const seamDip = colHasInk[lx] ? 0 : Math.max(0, Math.min(38, rawDip));
                        let topStep = 0;
                        if (rawTopY) {
                            const ck = (x0 - compX0) + lx;
                            if (ck >= 2 && ck + 2 < rawTopY.length) {
                                topStep = Math.max(0, Math.min(8, rawTopY[ck - 2] - rawTopY[ck + 2]));
                            }
                        }
                        const rawSeam = seamDip * 1.6 + topStep * 5.5 + (colHasInk[lx] ? -38.0 : 14.0);
                        const sc = rawSeam - Math.abs(lx - targetLx) * 1.1;
                        if (sc > bestCutSc) { bestCutSc = sc; bestLx = lx; bestRawSeam = rawSeam; }
                    }
                    const thisStep = bestLx - curLx;
                    if (thisStep < stepMin) stepMin = thisStep;
                    if (thisStep > stepMax) stepMax = thisStep;
                    candCuts.push(x0 + bestLx);
                    seamSum += bestRawSeam;
                    curLx = bestLx;
                }
                if (!validK || candCuts.length !== K) continue;

                const finalLastW = spanW - curLx;
                if (finalLastW < minLastW || finalLastW > stopSpanW) continue;

                const meanSeam = seamSum / (K - 1);
                const lastAspect = finalLastW / refH;
                const meanStepRel = (curLx / (K - 1)) / refH;
                // Parsimony (Occam) + uniform-step + aspect priors: prevents skipping cards or squeezing K+1 cards
                let geomPen = (K - 2) * 14;
                if (K >= 3) geomPen += ((stepMax - stepMin) / refH) * 95;
                if (lastAspect < 0.88) geomPen += (0.88 - lastAspect) * 90;
                else if (lastAspect > 1.18) geomPen += (lastAspect - 1.18) * 90;
                if (meanStepRel < 0.40) geomPen += (0.40 - meanStepRel) * 120;
                else if (meanStepRel > 0.65) geomPen += (meanStepRel - 0.65) * 90;
                if (hasPrefStep) {
                    const stepErrRel = Math.abs((curLx / (K - 1)) - prefStepDx) / refH;
                    geomPen += stepErrRel * 55;
                }
                const totalSc = meanSeam - geomPen;
                if (totalSc > bestTotalSc) {
                    bestTotalSc = totalSc;
                    bestCuts = candCuts;
                }
            }
            return bestCuts || [x0];
        };

        const findHorizontalSeamY = (bufRgba, bw, bh, xStart, xEnd, yGuess, yMin, yMax) => {
            const lo = Math.max(0, yMin);
            const hi = Math.min(bh - 1, yMax);
            if (lo > hi) return yGuess;
            let bestY = Math.max(lo, Math.min(hi, yGuess));
            let bestScore = -1e9;
            const spanW = Math.max(1, xEnd - xStart + 1);
            for (let y = lo; y <= hi; y++) {
                let sumLum = 0, wCnt = 0;
                for (let x = xStart; x <= xEnd; x++) {
                    const i = (y * bw + x) * 4;
                    const r = bufRgba[i], g = bufRgba[i + 1], b = bufRgba[i + 2];
                    const lum = pixelLum(r, g, b);
                    sumLum += lum;
                    if (isWhitePaper(r, g, b, seamWhiteLum, baseSat)) wCnt++;
                }
                const meanLum = sumLum / spanW;
                const wFrac = wCnt / spanW;
                const sc = (1.0 - wFrac) * 55 + (225 - meanLum) * 0.35 - Math.abs(y - yGuess) * 1.4;
                if (sc > bestScore) {
                    bestScore = sc;
                    bestY = y;
                }
            }
            return bestY;
        };

        const compSlopes = comps.map(rc => estimateComponentShearSlope(mask, w, rc));
        // On a 2-hand Split layout, left & right hands sit symmetrically toward the table vanishing point:
        // if the active (bright) hand gives a clean shear slope while the dimmed waiting hand returns 0, mirror it!
        if (isSplitLayout && comps.length === 2) {
            if (compSlopes[0] <= -0.10 && compSlopes[1] === 0) compSlopes[1] = -compSlopes[0];
            else if (compSlopes[1] >= 0.10 && compSlopes[0] === 0) compSlopes[0] = -compSlopes[1];
        }

        for (let compIdx = 0; compIdx < comps.length; compIdx++) {
            const rawComp = comps[compIdx];
            const slope = compSlopes[compIdx];
            const isSlantedSplit = isSplitLayout || Math.abs(slope) >= 0.10;
            const effCardH = isSlantedSplit ? Math.max(18, Math.round(singleCardH * 0.76)) : singleCardH;
            const effCardW = isSlantedSplit ? Math.max(16, Math.round(singleCardW * 0.76)) : singleCardW;

            let cRgba = rgba, cMask = mask, cW = w, cH = h, comp = rawComp;
            let mapBoxBack = (b) => b;
            if (Math.abs(slope) >= 0.085) {
                const rect = unshearComponentPatch(rgba, mask, w, h, rawComp, slope);
                if (rect) {
                    cRgba = rect.rgba;
                    cMask = rect.mask;
                    cW = rect.w;
                    cH = rect.h;
                    comp = rect.comp;
                    mapBoxBack = rect.mapBoxBack;
                }
            }

            // Detect Evolution's dark semi-transparent outcome badge ("LOSE" / "BUST" / "STAND" / "WIN" / "PUSH")
            // sitting immediately to the left of a Player card's upper half in full-zone `rgba`
            // (works on Normal hands AND both Left '/' & Right '\' Split hands!).
            const hasLeftOutcomeBadge = (mBox, refH) => {
                const fullH = Math.max(mBox.h, refH || mBox.h);
                const fullBotY = mBox.y + mBox.h;
                const fullTopY = fullBotY - fullH;
                const scanX1 = Math.min(w - 1, mBox.x - 1);
                const scanX0 = Math.max(0, mBox.x - Math.max(18, Math.round(fullH * 1.15)));
                const scanY0 = Math.max(0, fullTopY - Math.round(fullH * 0.14));
                const scanY1 = Math.min(h - 1, fullTopY + Math.round(fullH * 0.56));
                if (scanX1 - scanX0 < 8 || scanY1 - scanY0 < 6) return false;

                let tot = 0, darkPillPx = 0, whiteTxtPx = 0;
                for (let y = scanY0; y <= scanY1; y++) {
                    const ro = y * w;
                    for (let x = scanX0; x <= scanX1; x++) {
                        const i = (ro + x) * 4;
                        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                        const lum = pixelLum(r, g, b);
                        const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
                        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
                        const sat = mx - mn;
                        tot++;
                        if (lum <= 44 && sat <= 28) darkPillPx++;
                        else if (lum >= 135 && sat <= 38) whiteTxtPx++;
                    }
                }
                if (tot < 36) return false;
                const darkFrac = darkPillPx / tot;
                const txtFrac = whiteTxtPx / tot;
                return darkFrac >= 0.22 && whiteTxtPx >= 5 && txtFrac >= 0.012 && txtFrac <= 0.45;
            };

            // Reject a Player card (Normal OR Left/Right Split!) when Evolution's LOSE/BUST/outcome
            // indicator clips or heavily darkens its top-left rank corner, which otherwise causes
            // high-confidence false rank predictions (e.g. 7♣ misread as 9♣!).
            const isPlayerCardTopLeftObscured = (box, excludeBox, boxMeta) => {
                const meta = boxMeta || {};
                const refH = meta.refCardH || effCardH;
                const tailH = meta.tailHValid || 0;
                const isFirstMulti = !!meta.isFirstInMultiCard;
                const mBox = mapBoxBack(box);

                // 1. Top-clipped Card #1 in a 2+ card hand (Normal or Split):
                //    Unobscured Card #1 matches (or slightly exceeds) upper-right card height `tailH`.
                if (isFirstMulti && tailH >= minCardH) {
                    if (box.h < Math.round(tailH * 0.78)) return true;
                    if (box.h < Math.round(tailH * 0.85) && hasLeftOutcomeBadge(mBox, tailH)) return true;
                }

                // 2. Single-card hand (Normal or 1-card Split) whose top was clipped short by an outcome pill
                if (!isFirstMulti && !meta.isStackedRow1 && refH >= minCardH &&
                    box.h < Math.round(refH * 0.76) && hasLeftOutcomeBadge(mBox, refH)) {
                    return true;
                }

                // 3. Top-left rank corner darkened by semi-transparent LOSE/BUST banner while the lower half
                //    of the SAME card stays crisp paper (catches even non-clipped / dimmed split hands!).
                const bx0 = Math.max(0, Math.floor(box.x));
                const by0 = Math.max(0, Math.floor(box.y));
                const bx1 = Math.min(cW - 1, Math.ceil(box.x + box.w) - 1);
                const by1 = Math.min(cH - 1, Math.ceil(box.y + box.h) - 1);
                const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
                if (bw < 12 || bh < 14) return false;

                const botLums = [];
                const tlLums = [];
                const cornerLums = [];
                const tlMaxLx = Math.max(4, Math.floor(bw * 0.44));
                const tlMaxLy = Math.max(5, Math.floor(bh * 0.42));
                const cnMaxLx = Math.max(3, Math.floor(bw * 0.30));
                const cnMaxLy = Math.max(4, Math.floor(bh * 0.36));
                const botMinLy = Math.floor(bh * 0.54);
                const satLim = Math.max(42, baseSat);

                for (let ly = botMinLy; ly < bh; ly++) {
                    const y = by0 + ly;
                    for (let lx = 0; lx < bw; lx++) {
                        const x = bx0 + lx;
                        if (excludeBox &&
                            x >= excludeBox.x && x < excludeBox.x + excludeBox.w &&
                            y >= excludeBox.y && y < excludeBox.y + excludeBox.h) continue;
                        const i = (y * cW + x) * 4;
                        const r = cRgba[i], g = cRgba[i + 1], b = cRgba[i + 2];
                        if (isGoldCoinOrSparkle(r, g, b)) continue;
                        botLums.push(pixelLum(r, g, b));
                    }
                }
                if (botLums.length < 16) return false;
                botLums.sort((a, b) => a - b);
                const botPaperQ85 = botLums[Math.min(botLums.length - 1, Math.floor(botLums.length * 0.85))];
                if (botPaperQ85 < 128) return false;

                const whiteFloor = botPaperQ85 - 32;
                const darkCeil = botPaperQ85 - 42;
                let tlBright = 0, cornerDark = 0;

                for (let ly = 0; ly <= tlMaxLy && ly < bh; ly++) {
                    const y = by0 + ly;
                    for (let lx = 0; lx <= tlMaxLx && lx < bw; lx++) {
                        const x = bx0 + lx;
                        if (excludeBox &&
                            x >= excludeBox.x && x < excludeBox.x + excludeBox.w &&
                            y >= excludeBox.y && y < excludeBox.y + excludeBox.h) continue;
                        const i = (y * cW + x) * 4;
                        const r = cRgba[i], g = cRgba[i + 1], b = cRgba[i + 2];
                        if (isGoldCoinOrSparkle(r, g, b)) continue;
                        const lum = pixelLum(r, g, b);
                        const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
                        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
                        tlLums.push(lum);
                        if (lum >= whiteFloor && (mx - mn) <= satLim) tlBright++;
                        if (lx <= cnMaxLx && ly <= cnMaxLy) {
                            cornerLums.push(lum);
                            if (lum <= darkCeil) cornerDark++;
                        }
                    }
                }
                if (tlLums.length < 16) return false;
                tlLums.sort((a, b) => a - b);
                const tlQ85 = tlLums[Math.min(tlLums.length - 1, Math.floor(tlLums.length * 0.85))];
                const tlWhiteFrac = tlBright / tlLums.length;

                const dropReq = Math.max(32, Math.round(botPaperQ85 * 0.17));
                if ((botPaperQ85 - tlQ85) >= dropReq && tlWhiteFrac < 0.22) {
                    return true;
                }
                if (cornerLums.length >= 10) {
                    cornerLums.sort((a, b) => a - b);
                    const cornerQ85 = cornerLums[Math.min(cornerLums.length - 1, Math.floor(cornerLums.length * 0.85))];
                    const cornerDarkFrac = cornerDark / cornerLums.length;
                    if ((botPaperQ85 - cornerQ85) >= Math.max(36, Math.round(botPaperQ85 * 0.18)) &&
                        cornerDarkFrac >= 0.68 && hasLeftOutcomeBadge(mBox, refH)) {
                        return true;
                    }
                }
                return false;
            };

            const evalBox = (box, excludeBox, boxMeta) => {
                if (isPlayerCardTopLeftObscured(box, excludeBox, boxMeta)) return;
                const feats = extractCardFeatures(cRgba, cW, cH, box, Object.assign({}, opts, {
                    config: cfg,
                    zoneKey: 'player',
                    excludeBox,
                    minPipPx: isSlantedSplit ? 4 : 5
                }));
                if (!feats) return;
                const cls = classifyCardFeatures(feats, model, cfg, opts);
                if (cls && !cls.rejected) {
                    cards.push(Object.assign({ box: mapBoxBack(box), feats, shearSlope: slope }, cls));
                }
            };

            if (comp.w <= effCardW * 1.22 && comp.h <= effCardH * 1.22) {
                evalBox({ x: comp.x0, y: comp.y0, w: comp.w, h: comp.h }, null, { refCardH: effCardH });
                continue;
            }

            const rawTopY = new Int16Array(comp.w);
            const rawBotY = new Int16Array(comp.w);
            for (let lx = 0; lx < comp.w; lx++) {
                const x = comp.x0 + lx;
                let ty = comp.y1, by = comp.y0;
                for (let y = comp.y0; y <= comp.y1; y++) {
                    if (cMask[y * cW + x]) { ty = y; break; }
                }
                for (let y = comp.y1; y >= comp.y0; y--) {
                    if (cMask[y * cW + x]) { by = y; break; }
                }
                rawTopY[lx] = ty;
                rawBotY[lx] = by;
            }
            const topY = new Int16Array(comp.w);
            for (let lx = 0; lx < comp.w; lx++) {
                let best = rawTopY[lx];
                for (let d = -3; d <= 3; d++) {
                    const k = Math.max(0, Math.min(comp.w - 1, lx + d));
                    if (rawTopY[k] < best) best = rawTopY[k];
                }
                topY[lx] = best;
            }

            const minStepDx = Math.max(9, Math.round(effCardW * 0.34));
            const minDropUp = Math.max(9, Math.round(effCardH * 0.26));
            let initTop = comp.y1;
            const initScanEnd = Math.min(comp.w - 1, Math.max(8, minStepDx - 1));
            for (let k = 1; k <= initScanEnd; k++) {
                if (rawTopY[k] < initTop) initTop = rawTopY[k];
            }
            // Recover Card #1 top edge if a red top-left rank digit (e.g. 2♦, 6♦) touched the top border
            {
                const rMinR = typeof cc.redMinR === 'number' ? cc.redMinR : 100;
                const rDelta = typeof cc.rednessMin === 'number' ? cc.rednessMin : 30;
                const redEnd = Math.min(comp.w - 1, Math.max(6, Math.round(minStepDx * 0.80)));
                const maxLift = Math.min(5, Math.max(0, initTop - comp.y0));
                for (let lift = 1; lift <= maxLift; lift++) {
                    const y = initTop - 1;
                    let rPx = 0;
                    for (let k = 1; k <= redEnd; k++) {
                        const pi = (y * cW + (comp.x0 + k)) * 4;
                        const rr = cRgba[pi], gg = cRgba[pi + 1], bb = cRgba[pi + 2];
                        if (rr >= rMinR && (rr - (gg > bb ? gg : bb)) >= rDelta) rPx++;
                    }
                    if (rPx >= 2) initTop = y;
                    else break;
                }
            }
            const corners = [{ x: comp.x0, y: initTop }];
            const maxDiagGap = Math.max(Math.round(effCardW * 1.12), Math.round(effCardH * 1.05));
            const minLocalStep = Math.max(6, Math.round(minDropUp * 0.62));
            let lastCornerLx = 0;

            for (let lx = minStepDx; lx < comp.w - Math.round(effCardW * 0.52); lx++) {
                if (lx - lastCornerLx < minStepDx) continue;
                // Stop diagonal search once > 1 card width past the last staircase corner so we NEVER
                // jump across flat horizontal-tail cards (e.g. Cards #4..#5 in a 6-card fan)!
                if (lx - lastCornerLx > maxDiagGap) break;
                const lastCornerY = corners[corners.length - 1].y;
                const nextY = topY[Math.min(comp.w - 1, lx + 3)];
                const localTransition = topY[Math.max(0, lx - 3)] - nextY;
                if (lastCornerY - nextY >= minDropUp && localTransition >= minLocalStep) {
                    // Align to the actual step rising edge first (since topY[lx+3] looks ~6px ahead),
                    // then scan the flat top plateau ONLY over this card's own top-left corner (< minStepDx)
                    // so we clear top-left digit notches (e.g. 6♦) WITHOUT walking into the next stepped card!
                    let edgeLx = lx;
                    for (let k = lx; k <= Math.min(comp.w - 1, lx + 7); k++) {
                        if (rawTopY[k] <= nextY + 3) { edgeLx = k; break; }
                    }
                    const platEnd = Math.min(comp.w - 1, edgeLx + Math.max(9, minStepDx - 1));
                    let plateauY = nextY;
                    let flatRun = 0;
                    const nextCardJump = Math.max(7, Math.round(minDropUp * 0.75));
                    for (let k = edgeLx; k <= platEnd; k++) {
                        // Once we already have a flat >=4px top plateau on this card, stop immediately
                        // if topY (or rawTopY) jumps sharply higher (Card #3 rising edge starting early!)
                        if (flatRun >= 4 && (plateauY - Math.min(rawTopY[k], topY[k])) >= nextCardJump) break;
                        if (rawTopY[k] < plateauY) {
                            plateauY = rawTopY[k];
                            flatRun = 1;
                        } else if (rawTopY[k] <= plateauY + 2) {
                            flatRun++;
                        }
                    }
                    let stepLx = edgeLx;
                    for (let k = Math.max(lastCornerLx + minStepDx, edgeLx - 2); k <= platEnd; k++) {
                        if (rawTopY[k] <= plateauY + 4) { stepLx = k; break; }
                    }
                    // Walk left over top-left rank digits (e.g. red '6', '8', '9' touching the top/left border)
                    // that wall off the top-left white corner from cMask and otherwise shift stepLx right past the rank!
                    const dropH = lastCornerY - plateauY;
                    const elevCutY = lastCornerY - Math.max(6, Math.round(dropH * 0.40));
                    const walkLo = Math.max(lastCornerLx + minStepDx, stepLx - Math.round(effCardW * 0.48));
                    const rMinR = typeof cc.redMinR === 'number' ? cc.redMinR : 100;
                    const rDelta = typeof cc.rednessMin === 'number' ? cc.rednessMin : 30;
                    const bandTop = Math.max(0, plateauY);
                    const bandBot = Math.min(cH - 1, Math.min(lastCornerY - 4, plateauY + Math.max(5, Math.round(dropH * 0.55))));
                    let walkLx = stepLx;
                    for (let k = stepLx - 1; k >= walkLo; k--) {
                        if (rawTopY[k] <= elevCutY) {
                            walkLx = k;
                            continue;
                        }
                        // Also check for card white corner or red rank ink directly above Card #1's top edge
                        let cardPx = 0;
                        const cx = comp.x0 + k;
                        for (let y = bandTop; y <= bandBot; y++) {
                            const pi = (y * cW + cx) * 4;
                            const rr = cRgba[pi], gg = cRgba[pi + 1], bb = cRgba[pi + 2];
                            if (!isGoldCoinOrSparkle(rr, gg, bb) &&
                                (isWhitePaper(rr, gg, bb, seamWhiteLum, baseSat) ||
                                (rr >= rMinR && (rr - (gg > bb ? gg : bb)) >= rDelta))) {
                                cardPx++;
                            }
                        }
                        if (cardPx >= 2) {
                            walkLx = k;
                        } else {
                            break;
                        }
                    }
                    stepLx = walkLx;

                    // Anti-single-card false-split guard: a single '/' slanted card (e.g. left-split 2♦)
                    // or a card with a top-left red digit notch can create a fake top-edge step up,
                    // whereas a REAL UP-and-RIGHT 2+ card staircase ALSO steps up on the BOTTOM edge
                    // (empty dark table under the upper-right card's bottom-right corner)!
                    let leftBotY = comp.y0;
                    for (let k = 2; k <= Math.min(comp.w - 1, stepLx + 2); k++) {
                        if (rawBotY[k] > leftBotY) leftBotY = rawBotY[k];
                    }
                    let rightBotY = comp.y0;
                    const rBotStart = Math.max(stepLx + 4, comp.w - Math.max(7, Math.round(effCardW * 0.28)));
                    for (let k = rBotStart; k <= comp.w - 2; k++) {
                        if (rawBotY[k] > rightBotY) rightBotY = rawBotY[k];
                    }
                    const botStepUp = leftBotY - rightBotY;
                    // Cap dropH so top-clipped Card #1 (under LOSE/BUST on compact Split hands!)
                    // never inflates the required bottom step above a genuine 2-card staircase step!
                    const effDropForBot = Math.min(dropH, Math.round(effCardH * 0.72));
                    const hasRealBotStep = botStepUp >= Math.max(6, Math.round(effDropForBot * 0.35));
                    if (!hasRealBotStep) {
                        continue;
                    }

                    corners.push({ x: comp.x0 + stepLx, y: plateauY });
                    lastCornerLx = stepLx;
                }
            }

            // Case A: 2-row stacked Player hand (3+ cards where the newest hit/bust card sits at
            // top-left above Card #1 and overlaps Card #2's top-left corner, e.g. K♣ over 3♥ + A♦).
            let dropLx = -1;
            if (corners.length === 1 && initTop <= comp.y0 + Math.max(7, Math.round(effCardH * 0.24))) {
                const minDropDown = Math.max(8, Math.round(effCardH * 0.22));
                const srchStart = Math.max(10, Math.round(effCardW * 0.58));
                const srchEnd = Math.min(comp.w - 4, Math.round(Math.max(effCardW * 1.35, comp.w * 0.80)));
                for (let lx = srchStart; lx <= srchEnd; lx++) {
                    if (rawTopY[lx] - initTop >= minDropDown &&
                        rawTopY[Math.min(comp.w - 1, lx + 2)] - initTop >= minDropDown) {
                        dropLx = lx;
                        break;
                    }
                }
            }
            const isVerticalPillar = (
                corners.length === 1 &&
                dropLx < 0 &&
                comp.h >= Math.round(comp.w * 1.48) &&
                comp.h >= Math.round(effCardH * 1.55)
            );
            const isTopLeftStack = (dropLx > 0 && comp.h >= Math.round(dropLx * 1.32)) || isVerticalPillar;

            // Helper to evaluate a horizontally fanned row of 1..6 cards with proper overlap excludeBoxes
            const evalHorizontalRow = (rowX0, rowX1, rowY0, rowY1, refCardW, rowTopY, rowExcl) => {
                const rowH = Math.max(16, rowY1 - rowY0 + 1);
                const cuts = findHorizontalCardCuts(cRgba, cW, cH, rowX0, rowX1, rowY0, rowY1, rowTopY, comp.x0, refCardW, rowH, null);
                const lastW = (rowX1 + 1) - cuts[cuts.length - 1];
                const cardW = Math.max(12, Math.min(Math.round(Math.max(refCardW * 1.24, rowH * 1.24)), Math.max(refCardW, lastW)));
                const exclPad = Math.max(2, Math.round(cardW * 0.04));
                for (let ci = 0; ci < cuts.length; ci++) {
                    const cx = cuts[ci];
                    const isLast = (ci === cuts.length - 1);
                    const cRight = isLast ? (rowX1 + 1) : Math.min(rowX1 + 1, cx + cardW);
                    const box = { x: cx, y: rowY0, w: Math.max(12, cRight - cx), h: rowH };
                    let excl = rowExcl || null;
                    if (!isLast) {
                        const ex = cuts[ci + 1] + exclPad;
                        if (ex < rowX1) {
                            excl = { x: ex, y: rowY0 - 1, w: rowX1 - ex + 2, h: rowH + 2 };
                        }
                    }
                    evalBox(box, excl, {
                        refCardH: Math.max(effCardH, rowH),
                        tailHValid: rowH,
                        isFirstInMultiCard: (ci === 0 && cuts.length >= 2),
                        isStackedRow1: !!rowExcl
                    });
                }
            };

            if (isTopLeftStack) {
                const topW = dropLx > 0 ? dropLx : comp.w;
                // Infer true single-card height directly from measured topW (or effCardH if top row holds 2+ cards)
                const singleTopW = (topW > Math.round(effCardW * 1.32) && !isVerticalPillar)
                    ? Math.round(effCardW * 1.05)
                    : topW;
                const estCardH = Math.max(
                    Math.round(effCardH * 0.82),
                    Math.min(Math.round(comp.h * 0.68), Math.round(singleTopW * 1.08))
                );
                const estCardW = Math.max(14, Math.round(estCardH * (geo.playerCardAspect || 0.90)));
                const seamY = findHorizontalSeamY(
                    cRgba, cW, cH,
                    comp.x0 + 2,
                    Math.min(comp.x1 - 2, comp.x0 + topW - 2),
                    initTop + estCardH,
                    initTop + Math.round(estCardH * 0.78),
                    Math.min(comp.y1 - 8, initTop + Math.round(estCardH * 1.18))
                );
                const topBox = {
                    x: comp.x0,
                    y: initTop,
                    w: Math.max(12, topW),
                    h: Math.max(16, seamY - initTop)
                };
                if (topW > Math.round(estCardW * 1.26)) {
                    evalHorizontalRow(comp.x0, comp.x0 + topW - 1, initTop, seamY - 1, estCardW, rawTopY, null);
                } else {
                    evalBox(topBox, null);
                }

                // Exposed middle-right card(s) (e.g. Card #2 A♦ with top-left covered by K♣, or 2+ cards!)
                let midRightBox = null;
                if (dropLx > 0 && (comp.x1 + 1 - (comp.x0 + topW)) >= Math.round(singleTopW * 0.22)) {
                    let droppedTopY = comp.y1;
                    for (let k = Math.min(comp.w - 1, topW + 2); k <= Math.min(comp.w - 1, topW + 10); k++) {
                        if (rawTopY[k] < droppedTopY) droppedTopY = rawTopY[k];
                    }
                    if (droppedTopY >= comp.y1 - 6) droppedTopY = initTop;
                    const rightSpan = (comp.x1 + 1) - (comp.x0 + topW);
                    if (rightSpan > Math.round(estCardW * 1.10)) {
                        evalHorizontalRow(
                            Math.max(comp.x0, comp.x0 + topW - Math.round(estCardW * 0.25)),
                            comp.x1,
                            droppedTopY,
                            Math.min(comp.y1, droppedTopY + Math.round(estCardH * 1.08) - 1),
                            estCardW,
                            rawTopY,
                            { x: topBox.x - 1, y: topBox.y - 1, w: topBox.w + 2, h: topBox.h + 2 }
                        );
                    } else {
                        const ax0 = Math.max(comp.x0, (comp.x1 + 1) - Math.min(comp.w, Math.round(singleTopW * 1.04)));
                        const aw = (comp.x1 + 1) - ax0;
                        const ah = Math.min((comp.y1 + 1) - droppedTopY, Math.round(estCardH * 1.08));
                        if (aw >= 14 && ah >= 16) {
                            midRightBox = { x: ax0, y: droppedTopY, w: aw, h: ah };
                            evalBox(midRightBox, {
                                x: topBox.x - 1,
                                y: topBox.y - 1,
                                w: topBox.w + 2,
                                h: topBox.h + 2
                            });
                        }
                    }
                }

                // Lower row (Row 1: 1..3 cards underneath Row 2, e.g. 3♥ under K♣ or 3 cards in a 6-card stack!)
                const lowH = (comp.y1 + 1) - seamY;
                if (lowH >= Math.round(estCardH * 0.55)) {
                    const lowEndY = Math.min(comp.y1, seamY + Math.round(estCardH * 1.18) - 1);
                    if (topW > Math.round(estCardW * 1.26) && !midRightBox) {
                        evalHorizontalRow(comp.x0, comp.x0 + topW - 1, seamY, lowEndY, estCardW, null, null);
                    } else {
                        const lowW = Math.min(comp.w, topW);
                        const lowBox = {
                            x: comp.x0,
                            y: seamY,
                            w: Math.max(12, lowW),
                            h: Math.min(lowH, Math.round(estCardH * 1.18))
                        };
                        const lowExcl = midRightBox ? {
                            x: midRightBox.x - 1,
                            y: midRightBox.y - 1,
                            w: midRightBox.w + 2,
                            h: midRightBox.h + 2
                        } : null;
                        evalBox(lowBox, lowExcl, { refCardH: estCardH, isStackedRow1: true });
                    }
                }
                continue;
            }

            // Case B: Single card, Flat horizontal 2..6 card fan, or Diagonal (+ Horizontal tail) 2..6 card fan
            if (corners.length === 1) {
                const flatCardW = Math.max(14, Math.min(Math.round(effCardW * 1.22), Math.round(comp.h * 0.96)));
                if (comp.w >= Math.round(comp.h * 1.32) && comp.w >= Math.round(flatCardW * 1.38)) {
                    // Wide flat horizontal fan (2..6 cards at roughly the same top Y)
                    evalHorizontalRow(comp.x0, comp.x1, comp.y0, comp.y1, flatCardW, rawTopY, null);
                } else {
                    evalBox({ x: comp.x0, y: comp.y0, w: comp.w, h: comp.h }, null, { refCardH: effCardH });
                }
                continue;
            }

            // Measure true single-card height cleanly from BOTH:
            // (a) Card #1's vertical span (100% shear-invariant, rejects 2-row stacks > 1.60*effCardH), AND
            // (b) The non-overlapping rightmost body of the top card (strictly past the previous card's
            //     right edge and 4px inside the right border so rounded tips never underestimate height!).
            const firstH = (comp.y1 + 1) - corners[0].y;
            const firstHValid = (firstH >= Math.round(effCardH * 0.76) && firstH <= Math.round(effCardH * 1.60)) ? firstH : 0;
            const tailColSpan = Math.max(6, Math.round(effCardW * 0.36));
            const tailLo = Math.max(corners[corners.length - 1].x - comp.x0 + 2, comp.w - tailColSpan - 3);
            const tailHi = Math.max(tailLo, comp.w - 4);
            const tailColHs = [];
            for (let k = tailLo; k <= tailHi; k++) {
                if (k >= 0 && k < comp.w) tailColHs.push(rawBotY[k] - rawTopY[k] + 1);
            }
            let tailHValid = 0;
            if (tailColHs.length >= 3) {
                tailColHs.sort((a, b) => a - b);
                const q75 = tailColHs[Math.min(tailColHs.length - 1, Math.floor(tailColHs.length * 0.75))];
                if (q75 >= Math.round(effCardH * 0.76) && q75 <= Math.round(effCardH * 1.55)) {
                    tailHValid = q75;
                }
            }
            const trueCardH = Math.max(firstHValid, tailHValid) || effCardH;
            const trueCardW = Math.max(Math.round(effCardW * 0.85), Math.round(trueCardH * (geo.playerCardAspect || 0.90)));
            const tailStopW = Math.max(Math.round(trueCardW * 1.32), Math.round(trueCardH * 1.27));

            // Check if the rightmost staircase corner genuinely contains 2+ horizontally fanned cards
            // (e.g. 9♦ + 10♣ on a 4..6 card Split or Normal hand where vertical climb flattens out).
            const lastCorner = corners[corners.length - 1];
            const lastSpanW = (comp.x1 + 1) - lastCorner.x;
            if (lastSpanW > tailStopW && corners.length < 6) {
                let prevDx = null;
                if (corners.length >= 2) {
                    const dxs = [];
                    for (let ci = 1; ci < corners.length; ci++) dxs.push(corners[ci].x - corners[ci - 1].x);
                    dxs.sort((a, b) => a - b);
                    prevDx = (dxs.length % 2 === 0)
                        ? Math.round(0.5 * (dxs[(dxs.length >> 1) - 1] + dxs[dxs.length >> 1]))
                        : dxs[dxs.length >> 1];
                }
                const tailCuts = findHorizontalCardCuts(
                    cRgba, cW, cH,
                    lastCorner.x, comp.x1,
                    comp.y0, Math.min(comp.y1, lastCorner.y + Math.round(trueCardH * 1.08)),
                    rawTopY, comp.x0,
                    trueCardW, trueCardH, prevDx, Math.max(2, 7 - corners.length)
                );
                for (let ti = 1; ti < tailCuts.length && corners.length < 6; ti++) {
                    const cx = tailCuts[ti];
                    const ck0 = Math.max(0, cx - comp.x0);
                    const ck1 = Math.min(comp.w - 1, ck0 + Math.max(6, Math.round(trueCardW * 0.55)));
                    let cy = lastCorner.y;
                    for (let k = ck0; k <= ck1; k++) {
                        if (rawTopY[k] < cy) cy = rawTopY[k];
                    }
                    corners.push({ x: cx, y: Math.min(lastCorner.y, cy) });
                }
            }

            const finalTailW = (comp.x1 + 1) - corners[corners.length - 1].x;
            const estW = Math.max(trueCardW, Math.min(Math.round(trueCardH * 1.28), finalTailW));
            const estH = Math.max(trueCardH, Math.min(Math.round(estW * 1.35), firstH));
            const cardBoxH = Math.max(trueCardH, Math.min(estH, Math.round(trueCardH * 1.12)));
            for (let i = 0; i < corners.length; i++) {
                const c = corners[i];
                const isTopCard = (i === corners.length - 1);
                const cardRight = isTopCard ? (comp.x1 + 1) : Math.min(comp.x1 + 1, c.x + estW);
                const cardBot = (i === 0) ? Math.min(comp.y1 + 1, c.y + Math.round(cardBoxH * 1.12)) : Math.min(comp.y1 + 1, c.y + cardBoxH + 2);
                const box = {
                    x: c.x,
                    y: c.y,
                    w: Math.max(12, cardRight - c.x),
                    h: Math.max(16, cardBot - c.y)
                };
                const exclPad = Math.max(2, Math.round(estW * 0.04));
                const exclX = !isTopCard ? (corners[i + 1].x + exclPad) : comp.x1;
                const excludeBox = (!isTopCard && exclX < comp.x1) ? {
                    x: exclX,
                    y: corners[i + 1].y - 1,
                    w: comp.x1 - exclX + 2,
                    h: Math.max(12, cardBoxH - 1)
                } : null;
                evalBox(box, excludeBox, {
                    refCardH: trueCardH,
                    tailHValid,
                    isFirstInMultiCard: (i === 0 && corners.length >= 2)
                });
            }

            // Multi-row stack (4..6 cards) where Row 2 fanned UP-and-RIGHT above 1..3 Row-1 cards underneath corners[0]
            if ((comp.y1 + 1) - (corners[0].y + trueCardH) >= Math.round(trueCardH * 0.55)) {
                const seamY = findHorizontalSeamY(
                    cRgba, cW, cH,
                    comp.x0 + 2,
                    Math.min(comp.x1 - 2, comp.x0 + estW - 2),
                    corners[0].y + trueCardH,
                    corners[0].y + Math.round(trueCardH * 0.78),
                    Math.min(comp.y1 - 8, corners[0].y + Math.round(trueCardH * 1.18))
                );
                // Find full exposed horizontal white extent of Row 1 so 1, 2, or 3 cards on Row 1 are ALL recovered!
                let r1X0 = comp.x1, r1X1 = comp.x0;
                for (let y = Math.min(comp.y1, seamY + 2); y <= Math.max(seamY, comp.y1 - 2); y++) {
                    const rowOff = y * cW;
                    for (let x = comp.x0; x <= comp.x1; x++) {
                        if (cMask[rowOff + x]) {
                            if (x < r1X0) r1X0 = x;
                            if (x > r1X1) r1X1 = x;
                        }
                    }
                }
                const row1EndY = Math.min(comp.y1, seamY + Math.round(trueCardH * 1.18) - 1);
                if (r1X1 > r1X0 + 12) {
                    const r1W = r1X1 - r1X0 + 1;
                    if (r1W > Math.round(estW * 1.26)) {
                        evalHorizontalRow(r1X0, r1X1, seamY, row1EndY, estW, null, null);
                    } else {
                        evalBox({
                            x: r1X0,
                            y: seamY,
                            w: Math.min(r1W, estW),
                            h: Math.max(16, row1EndY - seamY + 1)
                        }, null, { refCardH: trueCardH, isStackedRow1: true });
                    }
                }
            }
        }
        return cards;
    }

    // Detect Evolution Infinite Blackjack's "PLACE YOUR BETS" / "LAST BETS" countdown progress bar
    // inside the configurable `bets` zone so Hole detection pauses while the dealer scoops cards.
    // Uses background-invariant local vertical darkening for the semi-transparent dark track so
    // bright moving dealer arms behind the bar never break tracking!
    function detectInfiniteBettingPhase(rgba, w, h, config) {
        if (!rgba || w < 24 || h < 12) {
            return { active: false, barColor: 'none', barFrac: 0, confidence: 0, barRowY: -1, barH: 0 };
        }

        const area = w * h;
        const lumBuf = new Float32Array(area);
        const satBuf = new Uint8Array(area);
        for (let p = 0; p < area; p++) {
            const i = p * 4;
            const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
            lumBuf[p] = pixelLum(r, g, b);
            const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
            const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
            satBuf[p] = mx - mn;
        }

        // Offset (in rows) to sample background directly above & below the thin horizontal track
        const vertOff = Math.max(4, Math.min(14, Math.round(h * 0.11)));

        const rowG = new Uint16Array(h);
        const rowY = new Uint16Array(h);
        const rowR = new Uint16Array(h);
        const rowDark = new Uint16Array(h);
        const rowWhite = new Uint16Array(h);
        const rowMeanLum = new Float32Array(h);
        const rowDomCol = new Uint8Array(h); // 0=none, 1=green, 2=yellow, 3=red
        const rowDomCnt = new Uint16Array(h);
        const rowDomRun = new Uint16Array(h);
        const rowBarSpan = new Uint16Array(h);
        const rowSpanX0 = new Int16Array(h);
        const rowSpanX1 = new Int16Array(h);
        const rowThinWhiteRuns = new Uint16Array(h);
        const trackMask = sharedScratch.u8('bp_tmask', area);
        trackMask.fill(0, 0, area);
        const rowType = new Uint8Array(w); // 0=bg, 1=G, 2=Y, 3=R, 4=track, 5=white
        const maxWhiteBridge = Math.max(12, Math.round(w * 0.12));

        for (let y = 0; y < h; y++) {
            let gCnt = 0, yCnt = 0, rCnt = 0, dCnt = 0, wCnt = 0, lumSum = 0;
            let thinWRuns = 0, wRunLen = 0;
            const rowOff = y * w;
            const yUp = y >= vertOff ? (y - vertOff) : -1;
            const yDn = (y + vertOff < h) ? (y + vertOff) : -1;
            for (let x = 0; x < w; x++) {
                const p = rowOff + x;
                const i = p * 4;
                const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                const lum = lumBuf[p];
                const sat = satBuf[p];
                lumSum += lum;

                // Strictly vivid progress-bar fill colors:
                // rejects warm/ruddy dealer fingers (g/r > 0.56), gold table rails, and tan wood walls!
                const isGreen = (g >= 104 && (g - r) >= 18 && (g - b) >= 26);
                const isYellow = !isGreen && (
                    r >= 152 && g >= 132 && b <= 104 &&
                    (r - b) >= 56 && (g - b) >= 44 && Math.abs(r - g) <= 44
                );
                const isRed = !isGreen && !isYellow && (
                    r >= 156 && (r - g) >= 72 && (r - b) >= 78 && g <= 104 && b <= 98
                );

                // Background-invariant semi-transparent dark bar track:
                // either dark neutral (over wood/hair) OR locally darkened vs pixels directly above & below
                // (stays unbroken even when bright warm dealer arms move right behind the bar!)
                let isRelDark = false;
                if (yUp >= 0 && yDn >= 0 && lum <= 165) {
                    const upLum = lumBuf[yUp * w + x];
                    const dnLum = lumBuf[yDn * w + x];
                    if ((upLum - lum) >= 20 && (dnLum - lum) >= 18) {
                        isRelDark = true;
                    }
                }
                const isAbsDark = (lum >= 10 && lum <= 116 && sat <= 34);
                const isTrack = !isGreen && !isYellow && !isRed && (isAbsDark || isRelDark);
                const isWhite = !isGreen && !isYellow && !isRed && !isTrack && (lum >= 182 && sat <= 36);

                if (isGreen) { gCnt++; rowType[x] = 1; }
                else if (isYellow) { yCnt++; rowType[x] = 2; }
                else if (isRed) { rCnt++; rowType[x] = 3; }
                else if (isTrack) { dCnt++; rowType[x] = 4; trackMask[p] = 1; }
                else if (isWhite) { wCnt++; rowType[x] = 5; }
                else { rowType[x] = 0; }

                // Count thin horizontal white lettering strokes (1..10px wide); ignores wide white shirts!
                if (isWhite) {
                    wRunLen++;
                } else if (wRunLen > 0) {
                    if (wRunLen <= 10) thinWRuns++;
                    wRunLen = 0;
                }
            }
            if (wRunLen > 0 && wRunLen <= 10) thinWRuns++;
            rowThinWhiteRuns[y] = thinWRuns;
            rowG[y] = gCnt;
            rowY[y] = yCnt;
            rowR[y] = rCnt;
            rowDark[y] = dCnt;
            rowWhite[y] = wCnt;
            rowMeanLum[y] = lumSum / w;

            let dom = 0, domC = 0;
            if (gCnt >= yCnt && gCnt >= rCnt && gCnt > 0) { dom = 1; domC = gCnt; }
            else if (yCnt >= rCnt && yCnt > 0) { dom = 2; domC = yCnt; }
            else if (rCnt > 0) { dom = 3; domC = rCnt; }
            rowDomCol[y] = dom;
            rowDomCnt[y] = domC;

            // Measure longest contiguous bar-color run and full bar+digit+track span.
            // White pixels (t===5) may ONLY bridge a compact centered countdown digit (<= maxWhiteBridge px),
            // NEVER walk across a dealer's bright white dress shirt!
            let bestDomRun = 0, curDomRun = 0, domGap = 0;
            let curSpan = 0, curSpanStart = -1, curSpanWhite = 0, curWhiteRun = 0, spanGap = 0;
            let spanHasDom = false, bestSpanWithDom = 0, bestSX0 = 0, bestSX1 = 0;
            const maxSpanGap = Math.max(3, Math.round(w * 0.022));
            for (let x = 0; x < w; x++) {
                const t = rowType[x];
                if (dom > 0 && t === dom) {
                    curDomRun += (curDomRun > 0 ? domGap : 0) + 1;
                    domGap = 0;
                    if (curDomRun > bestDomRun) bestDomRun = curDomRun;
                } else {
                    domGap++;
                    if (domGap > 2) { curDomRun = 0; domGap = 0; }
                }

                const isSolidBarPx = (dom > 0 && t === dom) || t === 4;
                const isDigitBridge = (t === 5 && curSpan > 0 && curWhiteRun < maxWhiteBridge);
                if (isSolidBarPx) {
                    if (dom > 0 && t === dom) spanHasDom = true;
                    if (curSpan === 0) curSpanStart = x;
                    curSpan += (curSpan > 0 ? spanGap : 0) + 1;
                    spanGap = 0;
                    curWhiteRun = 0;
                    if (spanHasDom && curSpan > bestSpanWithDom && curSpanWhite <= curSpan * 0.28) {
                        bestSpanWithDom = curSpan;
                        bestSX0 = curSpanStart;
                        bestSX1 = x;
                    }
                } else if (isDigitBridge) {
                    curSpan += spanGap + 1;
                    curSpanWhite += spanGap + 1;
                    curWhiteRun++;
                    spanGap = 0;
                } else {
                    spanGap++;
                    if (spanGap > maxSpanGap) {
                        curSpan = 0; curSpanStart = -1; curSpanWhite = 0; curWhiteRun = 0;
                        spanGap = 0; spanHasDom = false;
                    }
                }
            }
            rowDomRun[y] = bestDomRun;
            rowBarSpan[y] = bestSpanWithDom;
            rowSpanX0[y] = bestSX0;
            rowSpanX1[y] = bestSX1;
        }

        // Tolerate both wide user-drawn boxes and short low-countdown bars (3, 2, 1s left!)
        const minDomRun = Math.max(4, Math.round(w * 0.025));
        const minDomCnt = Math.max(5, Math.round(w * 0.028));
        const minBarSpan = Math.max(22, Math.round(w * 0.30));
        const minBandH = h >= 64 ? 2 : 1;
        const maxBandH = Math.max(14, Math.round(h * 0.25));

        const colNames = ['none', 'green', 'yellow', 'red'];
        let bestBand = null;

        let y = 1;
        while (y < h - 1) {
            const dom = rowDomCol[y];
            const okRow = dom > 0 &&
                rowDomRun[y] >= minDomRun &&
                rowDomCnt[y] >= minDomCnt &&
                rowBarSpan[y] >= minBarSpan;
            if (!okRow) { y++; continue; }

            const y0 = y;
            while (y < h - 1 && rowDomCol[y] === dom &&
                   rowDomRun[y] >= Math.max(3, Math.floor(minDomRun * 0.70)) &&
                   rowBarSpan[y] >= Math.floor(minBarSpan * 0.82)) {
                y++;
            }
            const y1 = y - 1;
            const bandH = y1 - y0 + 1;

            if (bandH >= minBandH && bandH <= maxBandH) {
                let sumDom = 0, sumSpan = 0, sumDark = 0, sumLumIn = 0;
                for (let ry = y0; ry <= y1; ry++) {
                    sumDom += rowDomCnt[ry];
                    sumSpan += rowBarSpan[ry];
                    sumDark += rowDark[ry];
                    sumLumIn += rowMeanLum[ry];
                }
                const inDomFrac = sumDom / (bandH * w);
                const inSpanFrac = sumSpan / (bandH * w);
                const inDarkFrac = sumDark / (bandH * w);

                // Sharp vertical isolation check: bar color must drop sharply 2..5px above & below the bar
                let outDomSum = 0, outRows = 0, outLumSum = 0;
                const checkRow = (ry) => {
                    if (ry < 0 || ry >= h) return;
                    const c = dom === 1 ? rowG[ry] : (dom === 2 ? rowY[ry] : rowR[ry]);
                    outDomSum += c / w;
                    outLumSum += rowMeanLum[ry];
                    outRows++;
                };
                for (let d = 2; d <= 5; d++) { checkRow(y0 - d); checkRow(y1 + d); }
                const outDomFrac = outRows > 0 ? (outDomSum / outRows) : 0;

                if (outDomFrac <= Math.max(0.015, inDomFrac * 0.38) && outDomFrac <= 0.065) {
                    // Verify crisp thin-stroke white UI lettering ("PLACE YOUR BETS" / "LAST BETS") above bar:
                    // uses narrow stroke counts (1..10px wide) so bright white dealer shirts NEVER fake UI text!
                    const textTop = Math.max(0, y0 - Math.round(h * 0.62));
                    let thinTxtRows = 0, peakThinTxt = 0;
                    for (let ry = textTop; ry <= y1; ry++) {
                        if (rowThinWhiteRuns[ry] >= 5) {
                            thinTxtRows++;
                            if (rowThinWhiteRuns[ry] > peakThinTxt) peakThinTxt = rowThinWhiteRuns[ry];
                        }
                    }
                    const hasWhiteUiText = thinTxtRows >= 3 && peakThinTxt >= 5;

                    // Verify real horizontal dark-track vertical contrast inside the bar's own [spanX0..spanX1]:
                    // rejects vertical neckties, black chair backs & dark walls that continue unchanged above & below!
                    let bSX0 = w, bSX1 = 0;
                    for (let ry = y0; ry <= y1; ry++) {
                        if (rowSpanX1[ry] > rowSpanX0[ry]) {
                            if (rowSpanX0[ry] < bSX0) bSX0 = rowSpanX0[ry];
                            if (rowSpanX1[ry] > bSX1) bSX1 = rowSpanX1[ry];
                        }
                    }
                    let trPx = 0, trDropSum = 0, trDarkerPx = 0;
                    const yRefAbv = Math.max(0, y0 - 4);
                    const yRefBel = Math.min(h - 1, y1 + 4);
                    if (bSX1 > bSX0) {
                        for (let ry = y0; ry <= y1; ry++) {
                            const ro = ry * w;
                            for (let x = bSX0; x <= bSX1; x++) {
                                if (!trackMask[ro + x]) continue;
                                const inL = lumBuf[ro + x];
                                const outL = 0.5 * (lumBuf[yRefAbv * w + x] + lumBuf[yRefBel * w + x]);
                                const diff = outL - inL;
                                trPx++;
                                trDropSum += diff;
                                if (diff >= 10) trDarkerPx++;
                            }
                        }
                    }
                    const trackVertDark = trPx >= Math.max(10, Math.round(bandH * w * 0.08)) &&
                        (trDropSum / trPx) >= 12 &&
                        (trDarkerPx / trPx) >= 0.45;

                    const hasStrongFill = inDomFrac >= 0.16;
                    const hasTrackContrast = inDarkFrac >= 0.14 && inSpanFrac >= 0.34 && trackVertDark;

                    if (hasStrongFill || (hasTrackContrast && hasWhiteUiText) || (inDomFrac >= 0.07 && inSpanFrac >= 0.45 && hasTrackContrast)) {
                        const barFrac = Math.min(1.0, Math.max(0.03, inDomFrac / Math.max(0.30, inSpanFrac)));
                        const conf = Math.min(0.99,
                            0.55 +
                            Math.min(0.22, inSpanFrac * 0.30) +
                            Math.min(0.14, inDomFrac * 0.30) +
                            (hasWhiteUiText ? 0.09 : 0)
                        );
                        if (!bestBand || conf > bestBand.confidence) {
                            bestBand = {
                                active: true,
                                barColor: colNames[dom],
                                barFrac: Number(barFrac.toFixed(3)),
                                confidence: Number(conf.toFixed(3)),
                                barRowY: y0,
                                barH: bandH
                            };
                        }
                    }
                }
            }
        }

        if (bestBand) return bestBand;

        // -------------------------------------------------------------------
        // Desktop Evolution Betting UI Detectors (no horizontal progress bar):
        //   Variant 2: Multi-color horizontal Casino Chip Tray (1, 5, 25, 100, 500, 1000, REPEAT)
        //   Variant 3: Hollow Circular Countdown Ring (12..1) + crisp white "PLACE YOUR BETS" text
        // Strictly rejects live-play dealer arms/dresses, blue/gold studio wall, "WAIT FOR NEXT GAME",
        // and "AUTO-DECISION: STAND" (which has only a single solid filled red '-' square).
        // -------------------------------------------------------------------
        const totalPx = w * h;
        const whiteMask = sharedScratch.u8('bp_wmask', totalPx);
        const chipHue = sharedScratch.u8('bp_chue', totalPx); // 0=none,1=red,2=green,3=purple,4=gold,5=blue
        const rowWTrans = sharedScratch.i32('bp_wtr', h);

        for (let y = 0; y < h; y++) {
            const ro = y * w;
            let trans = 0;
            let prevW = 0;
            for (let x = 0; x < w; x++) {
                const i = (ro + x) * 4;
                const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
                const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
                const sat = mx - mn;
                const lum = lumBuf[ro + x];

                const isW = (lum >= 184 && sat <= 38) ? 1 : 0;
                whiteMask[ro + x] = isW;
                if (isW && !prevW) trans++;
                prevW = isW;

                let ch = 0;
                if (r >= 142 && (r - g) >= 54 && (r - b) >= 60 && g <= 108 && b <= 104) ch = 1;       // Vivid Red chip (5 / REPEAT)
                else if (g >= 96 && (g - r) >= 24 && (g - b) >= 20) ch = 2;                           // Vivid Green chip (25)
                else if (b >= 118 && r >= 88 && (b - g) >= 26 && (r - g) >= 14 && g <= 122) ch = 3;   // Vivid Purple chip (500)
                else if (r >= 165 && g >= 125 && b <= 78 && (r - b) >= 88 && (g - b) >= 50 && (r - g) <= 56) ch = 4; // Vivid Gold chip (1000)
                else if (b >= 150 && (b - r) >= 52 && (b - g) >= 22 && r <= 108) ch = 5;              // Vivid Bright Blue chip (0.5 / 10)
                chipHue[ro + x] = ch;
            }
            rowWTrans[y] = trans;
        }

        // Helper: detect crisp uppercase white UI text band ("PLACE YOUR BETS" / "LAST BETS")
        // Real lettering has high horizontal white rising transitions (>= 8/row) unlike smooth white arms/dresses.
        let textBand = null;
        {
            const minTxtH = Math.max(3, Math.round(h * 0.035));
            const maxTxtH = Math.max(22, Math.round(h * 0.28));
            let ty = 1;
            while (ty < h - 1) {
                const okTxtRow = rowWTrans[ty] >= 6 && rowWhite[ty] >= Math.max(6, Math.round(w * 0.02)) && rowWhite[ty] <= Math.round(w * 0.55);
                if (!okTxtRow) { ty++; continue; }
                const ty0 = ty;
                let sumTr = 0, peakTr = 0, sumW = 0;
                while (ty < h - 1 && rowWTrans[ty] >= 4 && rowWhite[ty] >= 4 && rowWhite[ty] <= Math.round(w * 0.58)) {
                    sumTr += rowWTrans[ty];
                    if (rowWTrans[ty] > peakTr) peakTr = rowWTrans[ty];
                    sumW += rowWhite[ty];
                    ty++;
                }
                const ty1 = ty - 1;
                const th = ty1 - ty0 + 1;
                if (th >= minTxtH && th <= maxTxtH) {
                    const meanTr = sumTr / th;
                    const inWFrac = sumW / (th * w);
                    let outW = 0, outCnt = 0;
                    for (let d = 2; d <= 5; d++) {
                        if (ty0 - d >= 0) { outW += rowWhite[ty0 - d] / w; outCnt++; }
                        if (ty1 + d < h) { outW += rowWhite[ty1 + d] / w; outCnt++; }
                    }
                    const outWFrac = outCnt > 0 ? (outW / outCnt) : 0;
                    if (meanTr >= 6.5 && peakTr >= 8 && sumW >= 22 && inWFrac >= 0.016 && inWFrac <= 0.44 &&
                        outWFrac <= Math.max(0.02, inWFrac * 0.48)) {
                        if (!textBand || peakTr > textBand.peakTr) {
                            textBand = { found: true, y0: ty0, y1: ty1, peakTr, meanTr };
                        }
                    }
                }
            }
        }

        // Variant 2: Horizontal Multi-Color Betting Chip Tray
        if (h >= 24 && w >= 60) {
            const chipBandH = Math.max(10, Math.min(Math.round(h * 0.40), Math.round(h * 0.28)));
            const stepY = Math.max(2, Math.round(h * 0.05));
            const minChipW = Math.max(5, Math.round(w * 0.025));
            const maxChipW = Math.max(16, Math.round(w * 0.23));
            const minChipPx = Math.max(14, Math.round(chipBandH * w * 0.0042));
            const gapBridge = Math.max(3, Math.round(w * 0.018));
            const minSepX = Math.max(8, w * 0.05);
            const colCnt = sharedScratch.i32('bp_ccnt', w);

            let bestChipRes = null;
            for (let y0 = 0; y0 <= h - chipBandH; y0 += stepY) {
                const y1 = y0 + chipBandH - 1;
                let bandWhitePx = 0;
                for (let ry = y0; ry <= y1; ry++) bandWhitePx += rowWhite[ry];
                const bandWhiteFrac = bandWhitePx / (chipBandH * w);
                if (bandWhiteFrac < 0.010) continue;

                const foundClusters = [];
                for (let hueId = 1; hueId <= 5; hueId++) {
                    colCnt.fill(0, 0, w);
                    for (let ry = y0; ry <= y1; ry++) {
                        const ro = ry * w;
                        for (let x = 0; x < w; x++) {
                            if (chipHue[ro + x] === hueId) colCnt[x]++;
                        }
                    }
                    // Find best compact, vertically-bounded round chip cluster for this hue
                    // (rejects tall vertical neckties, studio walls, wide table rails, bare skin hands, and white cards!)
                    let bestCl = null;
                    let sx = -1, ex = -1, gap = 0, pxTot = 0;
                    const flushCl = () => {
                        if (sx >= 0) {
                            const cw = ex - sx + 1;
                            const boxArea = cw * chipBandH;
                            const inHueFrac = pxTot / Math.max(1, boxArea);
                            if (cw >= minChipW && cw <= maxChipW && pxTot >= minChipPx && inHueFrac >= 0.20) {
                                // Trace the cluster's ACTUAL contiguous vertical span [clY0..clY1] across the full BETS box:
                                // real casino chips are compact round discs (aspect ~1.0, height <= 56% of BETS),
                                // whereas dealer neckties & studio walls span vertically across the whole box!
                                let clY0 = y0, clY1 = y1;
                                const minRowPx = Math.max(2, Math.round(cw * 0.14));
                                // Trim inward to actual top/bottom inside [y0..y1], then expand outward while hue persists
                                let topIn = y1, botIn = y0;
                                for (let ry = y0; ry <= y1; ry++) {
                                    const ro = ry * w;
                                    let rc = 0;
                                    for (let x = sx; x <= ex; x++) if (chipHue[ro + x] === hueId) rc++;
                                    if (rc >= minRowPx) {
                                        if (ry < topIn) topIn = ry;
                                        if (ry > botIn) botIn = ry;
                                    }
                                }
                                clY0 = topIn; clY1 = botIn;
                                for (let ry = clY0 - 1; ry >= 0; ry--) {
                                    const ro = ry * w;
                                    let rc = 0;
                                    for (let x = sx; x <= ex; x++) if (chipHue[ro + x] === hueId) rc++;
                                    if (rc >= minRowPx) clY0 = ry;
                                    else break;
                                }
                                for (let ry = clY1 + 1; ry < h; ry++) {
                                    const ro = ry * w;
                                    let rc = 0;
                                    for (let x = sx; x <= ex; x++) if (chipHue[ro + x] === hueId) rc++;
                                    if (rc >= minRowPx) clY1 = ry;
                                    else break;
                                }
                                const clH = clY1 - clY0 + 1;
                                const aspect = cw / Math.max(1, clH);
                                const isRoundDisc = clH >= Math.max(7, Math.round(h * 0.09)) &&
                                    clH <= Math.round(h * 0.56) &&
                                    aspect >= 0.52 && aspect <= 1.78;
                                if (isRoundDisc) {
                                    // Check crisp internal white chip marking (denomination digit / white dashed rim)
                                    // AND reject mostly-white objects (like red playing cards overlapping the left border!)
                                    let cWhite = 0;
                                    for (let ry = clY0; ry <= clY1; ry++) {
                                        const ro = ry * w;
                                        for (let x = sx; x <= ex; x++) {
                                            if (whiteMask[ro + x]) cWhite++;
                                        }
                                    }
                                    if (cWhite >= 3 && cWhite <= cw * clH * 0.55) {
                                        if (!bestCl || pxTot > bestCl.px) {
                                            bestCl = { hueId, cx: (sx + ex) * 0.5, cy: (clY0 + clY1) * 0.5, cw, clH, px: pxTot };
                                        }
                                    }
                                }
                            }
                        }
                        sx = -1; ex = -1; gap = 0; pxTot = 0;
                    };
                    for (let x = 0; x < w; x++) {
                        if (colCnt[x] >= 2) {
                            if (sx < 0) sx = x;
                            ex = x;
                            gap = 0;
                            pxTot += colCnt[x];
                        } else if (sx >= 0) {
                            gap++;
                            if (gap > gapBridge) flushCl();
                        }
                    }
                    flushCl();
                    if (bestCl) foundClusters.push(bestCl);
                }

                // Deduplicate horizontally overlapping hues so one mixed-color object can't count twice
                foundClusters.sort((a, b) => b.px - a.px);
                const distinct = [];
                for (const cl of foundClusters) {
                    if (!distinct.some(d => Math.abs(d.cx - cl.cx) < minSepX)) {
                        distinct.push(cl);
                    }
                }

                // Require at least one non-warm casino anchor hue (Green 25, Purple 500, or Bright Blue)
                // so red card ink + warm dealer hands/gold rail can NEVER conspire to fake a chip tray!
                const hasAnchorHue = distinct.some(d => d.hueId === 2 || d.hueId === 3 || d.hueId === 5);
                const hasText = !!(textBand && textBand.found);
                const strongTray = hasAnchorHue && distinct.length >= 3;
                const textPlusTray = hasAnchorHue && distinct.length >= 2 && hasText;
                if (strongTray || textPlusTray) {
                    const conf = Math.min(0.99,
                        0.62 +
                        Math.min(0.24, distinct.length * 0.08) +
                        (hasText ? 0.12 : 0)
                    );
                    if (!bestChipRes || conf > bestChipRes.confidence) {
                        bestChipRes = {
                            active: true,
                            barColor: 'chips',
                            barFrac: Number(Math.min(1.0, distinct.length / 4).toFixed(3)),
                            confidence: Number(conf.toFixed(3)),
                            barRowY: y0,
                            barH: chipBandH,
                            uiMode: 'chips'
                        };
                    }
                }
            }
            if (bestChipRes) return bestChipRes;
        }

        // Variant 3: Hollow Circular Countdown Timer Ring (12..1) above crisp "PLACE YOUR BETS" text
        if (textBand && textBand.found && textBand.y0 >= 6) {
            const scanMaxY = Math.min(h - 1, textBand.y0 + 1);
            const colTotals = [0, 0, 0, 0];
            for (let y = 0; y <= scanMaxY; y++) {
                colTotals[1] += rowG[y];
                colTotals[2] += rowY[y];
                colTotals[3] += rowR[y];
            }
            let ringDom = 0, ringMax = 0;
            for (let c = 1; c <= 3; c++) {
                if (colTotals[c] > ringMax) { ringMax = colTotals[c]; ringDom = c; }
            }
            if (ringDom > 0 && ringMax >= 18) {
                let rx0 = w, rx1 = -1, ry0 = h, ry1 = -1;
                const matchRing = (r, g, b) => {
                    if (ringDom === 1) return (g >= 102 && (g - r) >= 12 && (g - b) >= 24) || (g >= 118 && r >= 92 && (g - b) >= 38 && (r - b) >= 18 && (g - r) >= -10);
                    if (ringDom === 2) return r >= 122 && g >= 104 && b <= 116 && (r - b) >= 34 && (g - b) >= 26 && Math.abs(r - g) <= 58;
                    return r >= 138 && (r - g) >= 46 && (r - b) >= 54 && g <= 112 && b <= 108;
                };
                for (let y = 0; y <= scanMaxY; y++) {
                    const ro = y * w;
                    for (let x = 0; x < w; x++) {
                        const i = (ro + x) * 4;
                        if (matchRing(rgba[i], rgba[i + 1], rgba[i + 2])) {
                            if (x < rx0) rx0 = x;
                            if (x > rx1) rx1 = x;
                            if (y < ry0) ry0 = y;
                            if (y > ry1) ry1 = y;
                        }
                    }
                }
                const rw = rx1 - rx0 + 1;
                const rh = ry1 - ry0 + 1;
                const minRingW = Math.max(10, Math.round(h * 0.14));
                const maxRingW = Math.min(Math.round(w * 0.44), Math.round(h * 1.15));
                if (rw >= minRingW && rw <= maxRingW && rh >= Math.max(6, Math.round(h * 0.08)) && rh <= Math.round(h * 0.72)) {
                    // Hollow interior check: rejects solid filled red '-' AUTO-DECISION square!
                    const ix0 = rx0 + Math.round(rw * 0.26);
                    const ix1 = rx1 - Math.round(rw * 0.26);
                    const iy0 = ry0 + Math.round(rh * 0.22);
                    const iy1 = ry1 - Math.round(rh * 0.22);
                    let coreTot = 0, coreRing = 0, coreContent = 0;
                    for (let y = iy0; y <= iy1; y++) {
                        const ro = y * w;
                        for (let x = ix0; x <= ix1; x++) {
                            const i = (ro + x) * 4;
                            const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                            coreTot++;
                            if (matchRing(r, g, b)) coreRing++;
                            else if (whiteMask[ro + x] || lumBuf[ro + x] <= 125) coreContent++;
                        }
                    }
                    const coreRingFrac = coreTot > 0 ? (coreRing / coreTot) : 1;
                    const coreContentFrac = coreTot > 0 ? (coreContent / coreTot) : 0;
                    if (coreTot >= 9 && coreRingFrac <= 0.24 && coreContentFrac >= 0.22) {
                        return {
                            active: true,
                            barColor: 'ring:' + colNames[ringDom],
                            barFrac: 1.0,
                            confidence: 0.90,
                            barRowY: ry0,
                            barH: rh,
                            uiMode: 'ring'
                        };
                    }
                }
            }
        }

        // Variant 4: Language-Independent Round-Result Dark Translucent Banner
        // Detects Evolution's end-of-round banners ("DEALER WINS", "YOU WIN / $920", "PUSH", "DEALER BUST",
        // in ANY language!) so Hole detection pauses BEFORE the dealer scoops finished cards into the hole:
        //   1. Razor-straight horizontal semi-transparent dark veil (uniform column-wise darkening step at y0
        //      and brightening step at y1 across the central 64% of BETS, ignoring flying gold coins!)
        //   2. Darkened veil interior (even over a bright white shirt)
        //   3. Centered crisp thin-stroke white and/or pale-gold lettering strictly padded inside [y0..y1].
        if (h >= 28 && w >= 72) {
            const cx0 = Math.floor(w * 0.18);
            const cx1 = Math.ceil(w * 0.82) - 1;
            const cSpan = cx1 - cx0 + 1;
            const minResH = Math.max(14, Math.round(h * 0.14));
            const maxResH = Math.round(h * 0.78);

            const isGoldIdx = (idx4) => isGoldCoinOrSparkle(rgba[idx4], rgba[idx4 + 1], rgba[idx4 + 2]);
            const topStepFrac = new Float32Array(h);
            const botStepFrac = new Float32Array(h);

            for (let y = 5; y <= h - 6; y++) {
                let tElig = 0, tDrop = 0;
                let bElig = 0, bRise = 0;
                const roU5 = (y - 5) * w, roU3 = (y - 3) * w, roU2 = (y - 2) * w, roU1 = (y - 1) * w;
                const ro0 = y * w, roD1 = (y + 1) * w, roD2 = (y + 2) * w, roD3 = (y + 3) * w, roD5 = (y + 5) * w;
                for (let x = cx0; x <= cx1; x++) {
                    if (isGoldIdx((roU3 + x) * 4) || isGoldIdx((roD3 + x) * 4)) continue;
                    // Top darkening edge (supports both crisp 1px edges and 4..6px soft-feathered veils!)
                    const lU2 = lumBuf[roU2 + x], l0 = lumBuf[ro0 + x];
                    const upT = 0.5 * (lumBuf[roU5 + x] + lumBuf[roU3 + x]);
                    const dnT = 0.5 * (lumBuf[roD1 + x] + lumBuf[roD3 + x]);
                    if (upT >= 36) {
                        tElig++;
                        if ((upT - dnT) >= 12 && dnT <= upT * 0.86 && (lU2 - l0) >= 4) tDrop++;
                    }
                    // Bottom brightening edge (supports both crisp 1px edges and soft-feathered veils!)
                    const lD2 = lumBuf[roD2 + x];
                    const upB = 0.5 * (lumBuf[roU3 + x] + lumBuf[roU1 + x]);
                    const dnB = 0.5 * (lumBuf[roD3 + x] + lumBuf[roD5 + x]);
                    if (dnB >= 36) {
                        bElig++;
                        if ((dnB - upB) >= 11 && upB <= dnB * 0.87 && (lD2 - l0) >= 4) bRise++;
                    }
                }
                if (tElig >= cSpan * 0.30) topStepFrac[y] = tDrop / tElig;
                if (bElig >= cSpan * 0.30) botStepFrac[y] = bRise / bElig;
            }

            // Collect local peak top-edge candidates (pick the innermost tied row so feathered edges stay inside full veil!)
            const topPeaks = [];
            for (let y = 5; y <= h - minResH - 3; y++) {
                const v = topStepFrac[y];
                if (v < 0.52) continue;
                let isPeak = true;
                for (let d = -4; d <= 4; d++) {
                    if (d === 0) continue;
                    const ny = y + d;
                    if (ny >= 5 && ny <= h - 6 && (topStepFrac[ny] > v || (topStepFrac[ny] === v && d > 0))) {
                        isPeak = false;
                        break;
                    }
                }
                if (isPeak) topPeaks.push(y);
            }

            let bestResBanner = null;
            const txtScanX0 = Math.floor(w * 0.12);
            const txtScanX1 = Math.ceil(w * 0.88) - 1;
            const txtScanW = txtScanX1 - txtScanX0 + 1;
            const wingW = Math.max(6, Math.round(cSpan * 0.18));

            for (const y0 of topPeaks) {
                const topFrac = topStepFrac[y0];
                const y1Min = y0 + minResH;
                const y1Max = Math.min(h - 3, y0 + maxResH);
                // Collect best bottom edge(s) for this top edge (strict `>` picks innermost tied row inside full veil!)
                const candY1s = [];
                let bestBotY = -1, bestBotV = 0;
                for (let y1 = y1Min; y1 <= Math.min(h - 6, y1Max); y1++) {
                    const bv = botStepFrac[y1];
                    if (bv >= 0.42 && bv > bestBotV) {
                        bestBotV = bv;
                        bestBotY = y1;
                    }
                }
                if (bestBotY >= 0) candY1s.push({ y1: bestBotY, botFrac: bestBotV, clippedBot: false });
                if (bestBotY < 0 && y1Max >= h - 5 && topFrac >= 0.66) {
                    candY1s.push({ y1: h - 3, botFrac: 0.45, clippedBot: true });
                }

                for (const cand of candY1s) {
                    const y1 = cand.y1;
                    const bandH = y1 - y0 + 1;

                    // 1. Interior dark veil luminance check (both absolute & relative to row directly above y0,
                    //    so even a lighter alpha~0.30 feathered DEALER WINS band over a bright white shirt passes!)
                    const bgHist = new Uint32Array(256);
                    const abvHist = new Uint32Array(256);
                    let bgCnt = 0, abvCnt = 0;
                    const yAbvA = Math.max(0, y0 - 6), yAbvB = Math.max(0, y0 - 3);
                    for (let y = yAbvA; y <= yAbvB; y++) {
                        const ro = y * w;
                        for (let x = cx0; x <= cx1; x++) {
                            const p = ro + x;
                            if (isGoldIdx(p * 4)) continue;
                            abvHist[Math.max(0, Math.min(255, Math.round(lumBuf[p])))]++;
                            abvCnt++;
                        }
                    }
                    for (let y = y0 + 2; y <= y1 - 2; y++) {
                        const ro = y * w;
                        for (let x = cx0; x <= cx1; x++) {
                            const p = ro + x;
                            const lum = lumBuf[p];
                            if (lum >= 198) continue; // skip bright white/gold lettering
                            if (isGoldIdx(p * 4)) continue;
                            bgHist[Math.max(0, Math.min(255, Math.round(lum)))]++;
                            bgCnt++;
                        }
                    }
                    if (bgCnt < cSpan * Math.max(4, bandH * 0.25)) continue;
                    const bgTgt = bgCnt >> 1;
                    let bgAcc = 0, medBgLum = 128;
                    for (let l = 0; l < 256; l++) {
                        bgAcc += bgHist[l];
                        if (bgAcc >= bgTgt) { medBgLum = l; break; }
                    }
                    let medAbvLum = 180;
                    if (abvCnt > 0) {
                        const abvTgt = abvCnt >> 1;
                        let abvAcc = 0;
                        for (let l = 0; l < 256; l++) {
                            abvAcc += abvHist[l];
                            if (abvAcc >= abvTgt) { medAbvLum = l; break; }
                        }
                    }
                    if (medBgLum > 168) continue;
                    if (medBgLum > 125 && ((medAbvLum - medBgLum) < 16 || medBgLum > medAbvLum * 0.85)) continue;

                    // 2. Left & right wing darkening consistency (must span horizontally, not one localized blob)
                    let wingElig = 0, wingDark = 0, wingLumSum = 0, wingPx = 0;
                    const yRefUp = Math.max(0, y0 - 5);
                    const yMidIn = Math.min(h - 1, y0 + Math.max(3, bandH >> 1));
                    for (let side = 0; side < 2; side++) {
                        const wx0 = side === 0 ? cx0 : (cx1 - wingW + 1);
                        const wx1 = side === 0 ? (cx0 + wingW - 1) : cx1;
                        for (let x = wx0; x <= wx1; x++) {
                            if (isGoldIdx((yMidIn * w + x) * 4)) continue;
                            const lUp = lumBuf[yRefUp * w + x];
                            const lIn = lumBuf[yMidIn * w + x];
                            wingLumSum += lIn;
                            wingPx++;
                            if (lUp >= 36) {
                                wingElig++;
                                if ((lUp - lIn) >= 11 && lIn <= lUp * 0.87) wingDark++;
                            }
                        }
                    }
                    const wingMeanLum = wingPx > 0 ? (wingLumSum / wingPx) : 200;
                    const wingDarkFrac = wingElig > 0 ? (wingDark / wingElig) : 0;
                    if (wingDarkFrac < 0.40 && wingMeanLum > 112) continue;

                    // 3. Centered crisp thin-stroke white and/or pale-gold lettering strictly inside [y0..y1],
                    //    using per-column veil background luminance (from the dark top/bottom padding rows)
                    //    so bright veiled white shirts behind DEALER WINS / YOU WIN are cleanly subtracted out!
                    const colBgLum = sharedScratch.f32('bp_cbg', w);
                    const yPadTop = Math.min(y1 - 1, y0 + 1);
                    const yPadBot = Math.max(y0 + 1, y1 - 1);
                    for (let x = txtScanX0; x <= txtScanX1; x++) {
                        const lTop = lumBuf[yPadTop * w + x];
                        const lBot = cand.clippedBot ? lTop : lumBuf[yPadBot * w + x];
                        // Use max of top/bottom padding so any bright vertical shirt sleeve stays subtracted
                        colBgLum[x] = Math.max(lTop, lBot);
                    }
                    const whiteTxtMin = Math.max(158, medBgLum + 48);
                    const goldRMin = Math.max(162, medBgLum + 48);
                    const goldGMin = Math.max(142, medBgLum + 38);
                    const goldLMin = Math.max(148, medBgLum + 40);
                    const maxStrokeW = Math.min(10, Math.max(6, Math.round(bandH * 0.24)));

                    let textRows = 0, peakThinRuns = 0, sumThinRuns = 0;
                    let totalThinPx = 0, totalWidePx = 0;
                    let txtX0 = w, txtX1 = -1;
                    let topPadClean = false;
                    const rowThinFlags = new Uint8Array(bandH);
                    const rowGoldPxArr = new Uint16Array(bandH);
                    const rowWhitePxArr = new Uint16Array(bandH);

                    for (let y = y0 + 1; y <= y1 - 1; y++) {
                        const ro = y * w;
                        let thinRuns = 0, rowThin = 0, rowWide = 0;
                        let rowGoldThin = 0, rowWhiteThin = 0;
                        let runLen = 0, runStart = -1, runGold = 0, runWhite = 0;
                        const finishRun = (endX) => {
                            if (runLen <= 0) return;
                            if (runLen <= maxStrokeW) {
                                thinRuns++;
                                rowThin += runLen;
                                rowGoldThin += runGold;
                                rowWhiteThin += runWhite;
                                if (runStart < txtX0) txtX0 = runStart;
                                if (endX > txtX1) txtX1 = endX;
                            } else {
                                rowWide += runLen;
                            }
                            runLen = 0; runStart = -1; runGold = 0; runWhite = 0;
                        };
                        for (let x = txtScanX0; x <= txtScanX1; x++) {
                            const p = ro + x;
                            const i = p * 4;
                            const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                            const lum = lumBuf[p];
                            const sat = satBuf[p];
                            const localLift = lum - colBgLum[x];
                            const isWhiteTxt = (lum >= whiteTxtMin && sat <= 46 && localLift >= 38);
                            const isGoldTxt = !isWhiteTxt && (
                                r >= goldRMin && g >= goldGMin && lum >= goldLMin && localLift >= 32 &&
                                (r - b) >= 24 && (g - b) >= 16 && (r - g) <= 52
                            );
                            if (isWhiteTxt || isGoldTxt) {
                                if (runLen === 0) runStart = x;
                                runLen++;
                                if (isGoldTxt) runGold++; else runWhite++;
                            } else {
                                finishRun(x - 1);
                            }
                        }
                        finishRun(txtScanX1);

                        if (y <= y0 + 2 && thinRuns <= 3 && rowWide <= txtScanW * 0.12) {
                            topPadClean = true;
                        }
                        if (y >= y0 + 2 && y <= y1 - 2) {
                            const ly = y - y0;
                            rowGoldPxArr[ly] = rowGoldThin;
                            rowWhitePxArr[ly] = rowWhiteThin;
                            totalThinPx += rowThin;
                            totalWidePx += rowWide;
                            if (thinRuns >= 3) rowThinFlags[ly] = 1;
                            if (thinRuns >= 4) {
                                textRows++;
                                sumThinRuns += thinRuns;
                                if (thinRuns > peakThinRuns) peakThinRuns = thinRuns;
                            }
                        }
                    }

                    const minTxtRows = Math.max(4, Math.round(bandH * 0.16));
                    const meanThinRuns = textRows > 0 ? (sumThinRuns / textRows) : 0;
                    const thinDensity = totalThinPx / Math.max(1, bandH * txtScanW);
                    const txtCxNorm = txtX1 > txtX0 ? (0.5 * (txtX0 + txtX1) / w) : 0;

                    if (topPadClean &&
                        textRows >= minTxtRows &&
                        peakThinRuns >= 6 &&
                        meanThinRuns >= 4.8 &&
                        totalWidePx <= totalThinPx * 0.65 &&
                        thinDensity >= 0.012 && thinDensity <= 0.38 &&
                        txtCxNorm >= 0.22 && txtCxNorm <= 0.78) {
                        // Exclude 1-word status banners (e.g. "DEALING", "SHUFFLING", "INSURANCE", "WAIT"):
                        // Accept ONLY:
                        //   (A) 2-line pale-gold + white payout banners ("YOU WIN / $920", "HAI VINTO / €50"), OR
                        //   (B) Multi-word (>=2 distinct words separated by a clear inter-word space gap) banners
                        //       ("DEALER WINS", "DEALER BUST", "VINCE IL BANCO", "YOU WIN", etc.)!
                        const txtLines = [];
                        let curLy0 = -1, curLy1 = -1, lGap = 0;
                        const pushLine = () => {
                            if (curLy0 >= 0) {
                                const lh = curLy1 - curLy0 + 1;
                                if (lh >= 4) {
                                    let gSum = 0, wSum = 0;
                                    for (let k = curLy0; k <= curLy1; k++) { gSum += rowGoldPxArr[k]; wSum += rowWhitePxArr[k]; }
                                    txtLines.push({ ly0: y0 + curLy0, ly1: y0 + curLy1, lh, goldPx: gSum, whitePx: wSum });
                                }
                            }
                            curLy0 = -1; curLy1 = -1; lGap = 0;
                        };
                        for (let ly = 2; ly <= bandH - 3; ly++) {
                            if (rowThinFlags[ly]) {
                                if (curLy0 < 0) curLy0 = ly;
                                curLy1 = ly;
                                lGap = 0;
                            } else if (curLy0 >= 0) {
                                lGap++;
                                if (lGap > 1) pushLine();
                            }
                        }
                        pushLine();

                        let isTwoLineWinBanner = false;
                        if (txtLines.length >= 2) {
                            const l0 = txtLines[0], l1 = txtLines[1];
                            const lineGap = l1.ly0 - l0.ly1 - 1;
                            const hasGoldTop = l0.goldPx >= 18 && l0.goldPx >= l0.whitePx * 0.45;
                            const hasBrightBot = (l1.whitePx + l1.goldPx) >= 14;
                            if (lineGap >= 2 && hasGoldTop && hasBrightBot) {
                                isTwoLineWinBanner = true;
                            }
                        }

                        let isMultiWordBanner = false;
                        if (!isTwoLineWinBanner && txtLines.length >= 1) {
                            // Inspect primary text line for >= 2 substantial words separated by a clear space gap
                            let mainLine = txtLines[0];
                            for (let k = 1; k < txtLines.length; k++) {
                                if ((txtLines[k].goldPx + txtLines[k].whitePx) > (mainLine.goldPx + mainLine.whitePx)) {
                                    mainLine = txtLines[k];
                                }
                            }
                            const colTxt = sharedScratch.u8('bp_ctxt', w);
                            colTxt.fill(0, txtScanX0, txtScanX1 + 1);
                            for (let y = mainLine.ly0; y <= mainLine.ly1; y++) {
                                const ro = y * w;
                                let rLen = 0, rSt = -1;
                                const markRun = (rEnd) => {
                                    if (rLen > 0 && rLen <= maxStrokeW) {
                                        for (let rx = rSt; rx <= rEnd; rx++) colTxt[rx] = 1;
                                    }
                                    rLen = 0; rSt = -1;
                                };
                                for (let x = txtScanX0; x <= txtScanX1; x++) {
                                    const p = ro + x;
                                    const i = p * 4;
                                    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                                    const lum = lumBuf[p];
                                    const sat = satBuf[p];
                                    const localLift = lum - colBgLum[x];
                                    const isW = (lum >= whiteTxtMin && sat <= 46 && localLift >= 38);
                                    const isG = !isW && (
                                        r >= goldRMin && g >= goldGMin && lum >= goldLMin && localLift >= 32 &&
                                        (r - b) >= 24 && (g - b) >= 16 && (r - g) <= 52
                                    );
                                    if (isW || isG) {
                                        if (rLen === 0) rSt = x;
                                        rLen++;
                                    } else {
                                        markRun(x - 1);
                                    }
                                }
                                markRun(txtScanX1);
                            }

                            const blocks = [];
                            let bx0 = -1;
                            for (let x = txtScanX0; x <= txtScanX1; x++) {
                                if (colTxt[x]) {
                                    if (bx0 < 0) bx0 = x;
                                } else if (bx0 >= 0) {
                                    blocks.push({ x0: bx0, x1: x - 1 });
                                    bx0 = -1;
                                }
                            }
                            if (bx0 >= 0) blocks.push({ x0: bx0, x1: txtScanX1 });

                            if (blocks.length >= 2) {
                                const gaps = [];
                                for (let k = 1; k < blocks.length; k++) {
                                    gaps.push(blocks[k].x0 - blocks[k - 1].x1 - 1);
                                }
                                const sortedGaps = gaps.slice().sort((a, b) => a - b);
                                const lh = mainLine.lh;
                                let wordGapMin = Math.max(5, Math.round(lh * 0.38));
                                if (sortedGaps.length >= 3) {
                                    const baseLetterGap = Math.min(Math.round(lh * 0.32), sortedGaps[Math.floor(sortedGaps.length * 0.35)]);
                                    wordGapMin = Math.max(wordGapMin, Math.round(baseLetterGap * 1.9));
                                }
                                // Group blocks into words split at gaps >= wordGapMin
                                const words = [];
                                let wx0 = blocks[0].x0, wx1 = blocks[0].x1;
                                let wInk = blocks[0].x1 - blocks[0].x0 + 1;
                                for (let k = 1; k < blocks.length; k++) {
                                    const g = gaps[k - 1];
                                    if (g >= wordGapMin) {
                                        words.push({ w: wx1 - wx0 + 1, ink: wInk });
                                        wx0 = blocks[k].x0;
                                        wx1 = blocks[k].x1;
                                        wInk = blocks[k].x1 - blocks[k].x0 + 1;
                                    } else {
                                        wx1 = blocks[k].x1;
                                        wInk += (blocks[k].x1 - blocks[k].x0 + 1);
                                    }
                                }
                                words.push({ w: wx1 - wx0 + 1, ink: wInk });

                                const minWordW = Math.max(10, Math.round(lh * 0.85));
                                const minWordInk = Math.max(5, Math.round(lh * 0.45));
                                const substWords = words.filter(wd => wd.w >= minWordW && wd.ink >= minWordInk);
                                const lineSpanW = blocks[blocks.length - 1].x1 - blocks[0].x0 + 1;
                                if (substWords.length >= 2 && lineSpanW >= Math.max(46, Math.round(lh * 4.5))) {
                                    isMultiWordBanner = true;
                                }
                            }
                        }

                        if (!isTwoLineWinBanner && !isMultiWordBanner) continue;

                        const conf = Math.min(0.98,
                            0.60 +
                            Math.min(0.16, topFrac * 0.18) +
                            Math.min(0.12, cand.botFrac * 0.14) +
                            Math.min(0.10, (peakThinRuns - 5) * 0.012)
                        );
                        if (!bestResBanner || conf > bestResBanner.confidence) {
                            bestResBanner = {
                                active: true,
                                barColor: 'result',
                                barFrac: 1.0,
                                confidence: Number(conf.toFixed(3)),
                                barRowY: y0,
                                barH: bandH,
                                uiMode: 'result'
                            };
                        }
                    }
                }
            }
            if (bestResBanner) return bestResBanner;
        }

        return { active: false, barColor: 'none', barFrac: 0, confidence: 0, barRowY: -1, barH: 0 };
    }

    function detectInfiniteHoleZone(rgba, w, h, model, config, opts) {
        const cfg = config || createDefaultConfig('infinite');
        const cc = cfg.colorCalib || {};
        const areaTot = w * h;
        const mask = sharedScratch.u8('ih_mask', areaTot);
        const holeLumMin = typeof cc.paperLumMin === 'number' ? cc.paperLumMin : 178;
        const holeSatMax = typeof cc.paperSatMax === 'number' ? cc.paperSatMax : 44;
        for (let y = 1; y < h - 1; y++) {
            for (let x = 1; x < w - 1; x++) {
                const i = (y * w + x) * 4;
                const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                const lum = pixelLum(r, g, b);
                if (r > g && (r - b) > 28 && lum < 208) continue;
                if (isDealerFingerSkin(r, g, b)) continue;
                if (isGoldCoinOrSparkle(r, g, b)) continue;
                if (isWhitePaper(r, g, b, holeLumMin, holeSatMax)) {
                    mask[y * w + x] = 1;
                }
            }
        }
        const vis = sharedScratch.u8('ih_vis', areaTot);
        const q = sharedScratch.i32('ih_q', areaTot);
        let bestComp = null;
        for (let sy = 1; sy < h - 1; sy++) {
            for (let sx = 1; sx < w - 1; sx++) {
                const s = sy * w + sx;
                if (!mask[s] || vis[s]) continue;
                let head = 0, tail = 0;
                q[tail++] = s; vis[s] = 1;
                let x0 = sx, x1 = sx, y0 = sy, y1 = sy, area = 0;
                while (head < tail) {
                    const cur = q[head++];
                    const cx = cur % w, cy = (cur / w) | 0;
                    area++;
                    if (cx < x0) x0 = cx;
                    if (cx > x1) x1 = cx;
                    if (cy < y0) y0 = cy;
                    if (cy > y1) y1 = cy;
                    if (cx > 0 && mask[cur - 1] && !vis[cur - 1]) { vis[cur - 1] = 1; q[tail++] = cur - 1; }
                    if (cx < w - 1 && mask[cur + 1] && !vis[cur + 1]) { vis[cur + 1] = 1; q[tail++] = cur + 1; }
                    if (cy > 0 && mask[cur - w] && !vis[cur - w]) { vis[cur - w] = 1; q[tail++] = cur - w; }
                    if (cy < h - 1 && mask[cur + w] && !vis[cur + w]) { vis[cur + w] = 1; q[tail++] = cur + w; }
                }
                const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
                const aspect = cw / Math.max(1, ch);
                const fillRatio = area / Math.max(1, cw * ch);
                if (area >= 110 && cw >= 13 && ch >= 14 && aspect >= 0.42 && aspect <= 2.35 && fillRatio >= 0.36 &&
                    (!bestComp || area > bestComp.area)) {
                    bestComp = { x: x0, y: y0, w: cw, h: ch, area };
                }
            }
        }
        const whiteFrac = bestComp ? (bestComp.area / Math.max(1, (w - 2) * (h - 2))) : 0;
        if (!bestComp || whiteFrac < 0.055) return { present: false, whiteFrac, card: null };
        const box = {
            x: Math.max(1, bestComp.x - 2),
            y: Math.max(1, bestComp.y - 3),
            w: Math.min(w - 2, bestComp.w + 4),
            h: Math.min(h - 2, bestComp.h + 5)
        };
        const feats = extractCardFeatures(rgba, w, h, box, Object.assign({}, opts, {
            config: cfg,
            zoneKey: 'hole',
            minWhitePx: 75,
            minWhiteFrac: 0.22,
            minInk: 18.0
        }));
        if (!feats) return { present: whiteFrac >= 0.065, whiteFrac, card: null, box };
        const cls = classifyCardFeatures(feats, model, cfg, opts);
        // Keep present=true whenever physical white card paper still occupies the Hole,
        // even if this single blurred/shadowed frame failed minBoxConf/validator —
        // otherwise stepHole resets after a 2-frame dip and re-emits the SAME card repeatedly!
        if (!cls || cls.rejected) return { present: whiteFrac >= 0.065, whiteFrac, card: null, box };
        // Snapshot the exact card pixels while the card is actually visible in the hole
        // so delayed dedup emits NEVER show a stale thumbnail of the empty hole!
        const cx0 = Math.max(0, box.x - 2), cy0 = Math.max(0, box.y - 2);
        const cx1 = Math.min(w, box.x + box.w + 2), cy1 = Math.min(h, box.y + box.h + 2);
        const cropW = Math.max(1, cx1 - cx0), cropH = Math.max(1, cy1 - cy0);
        const cropRgba = new Uint8ClampedArray(cropW * cropH * 4);
        for (let ry = 0; ry < cropH; ry++) {
            const srcOff = ((cy0 + ry) * w + cx0) * 4;
            cropRgba.set(rgba.subarray(srcOff, srcOff + cropW * 4), ry * cropW * 4);
        }
        return {
            present: true,
            whiteFrac,
            box,
            card: Object.assign({
                box,
                feats,
                cropRgba,
                cropW,
                cropH,
                clarity: bestComp.area * (feats.redInk + feats.blackInk)
            }, cls)
        };
    }

    // Classic 7-Seat Felt Solid Mask using O(1) Integral Image 5x5 density opening
    function buildClassicFeltSolidMask(rgba, w, h, bgRgba, config) {
        const cfg = config || createDefaultConfig('classic');
        const cc = cfg.colorCalib || {};
        const lumMin = typeof cc.paperLumMin === 'number' ? cc.paperLumMin : 186;
        const satMax = typeof cc.paperSatMax === 'number' ? cc.paperSatMax : 38;
        const greenDelta = typeof cc.feltGreenDelta === 'number' ? cc.feltGreenDelta : 10;
        const skinDelta = typeof cc.skinWarmDelta === 'number' ? cc.skinWarmDelta : 14;

        const n = w * h;
        const rawWhite = sharedScratch.u8('cf_raw', n);
        const intRaw = sharedScratch.i32('cf_int', (w + 1) * (h + 1));

        for (let p = 0; p < n; p++) {
            const i = p * 4;
            const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            if (isTableFeltColor(r, g, b, lum, greenDelta)) continue;
            if (r > g + skinDelta && r > b + (skinDelta - 2) && lum < 218) continue;
            const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
            const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
            if (lum < lumMin || (mx - mn) > satMax) continue;
            if (bgRgba && bgRgba.length === rgba.length) {
                const bgLum = 0.299 * bgRgba[i] + 0.587 * bgRgba[i + 1] + 0.114 * bgRgba[i + 2];
                if (bgLum >= 165 && Math.abs(lum - bgLum) < 28) continue;
            }
            rawWhite[p] = 1;
        }

        buildIntegralU8(rawWhite, w, h, intRaw);
        const coreWhite = sharedScratch.u8('cf_core', n);
        for (let y = 2; y < h - 2; y++) {
            for (let x = 2; x < w - 2; x++) {
                if (!rawWhite[y * w + x]) continue;
                if (rectSumIntegral(intRaw, w, h, x - 2, y - 2, x + 2, y + 2) >= 13) {
                    coreWhite[y * w + x] = 1;
                }
            }
        }

        buildIntegralU8(coreWhite, w, h, intRaw);
        const solid = new Uint8Array(n);
        let solidCount = 0;
        for (let y = 1; y < h - 1; y++) {
            for (let x = 1; x < w - 1; x++) {
                if (!rawWhite[y * w + x]) continue;
                // 3x3 reconstruction dilation prevents bridging across narrow 2px card-to-card shadow seams
                if (rectSumIntegral(intRaw, w, h, x - 1, y - 1, x + 1, y + 1) > 0) {
                    solid[y * w + x] = 1;
                    solidCount++;
                }
            }
        }
        return { solid, solidCount };
    }

    // Hole-fills a binary local mask (cw x ch) using padded 4-connected exterior BFS
    function holeFillLocalMask(mask, cw, ch) {
        const pw = cw + 2, ph = ch + 2;
        const pn = pw * ph;
        const ext = new Uint8Array(pn);
        const q = new Int32Array(pn);
        let head = 0, tail = 0;
        for (let x = 0; x < pw; x++) {
            ext[x] = 1; q[tail++] = x;
            const b = (ph - 1) * pw + x;
            ext[b] = 1; q[tail++] = b;
        }
        for (let y = 1; y < ph - 1; y++) {
            const l = y * pw, r = y * pw + pw - 1;
            ext[l] = 1; q[tail++] = l;
            ext[r] = 1; q[tail++] = r;
        }
        while (head < tail) {
            const cur = q[head++];
            const cx = cur % pw, cy = (cur / pw) | 0;
            const tryPush = (nx, ny) => {
                if (nx < 0 || nx >= pw || ny < 0 || ny >= ph) return;
                const np = ny * pw + nx;
                if (ext[np]) return;
                if (nx >= 1 && nx <= cw && ny >= 1 && ny <= ch && mask[(ny - 1) * cw + (nx - 1)]) return;
                ext[np] = 1;
                q[tail++] = np;
            };
            tryPush(cx - 1, cy);
            tryPush(cx + 1, cy);
            tryPush(cx, cy - 1);
            tryPush(cx, cy + 1);
        }
        const filled = new Uint8Array(cw * ch);
        let filledArea = 0;
        for (let y = 0; y < ch; y++) {
            const mOff = y * cw;
            const eOff = (y + 1) * pw + 1;
            for (let x = 0; x < cw; x++) {
                if (!ext[eOff + x]) {
                    filled[mOff + x] = 1;
                    filledArea++;
                }
            }
        }
        return { filled, filledArea };
    }

    // Estimates a single Classic card's deskew angle (radians, exact sign convention of deskewRgbaPatch)
    // using 5x5 Gaussian-smoothed Sobel orientation over clean outer card-to-felt boundary pixels:
    //   - 4-fold cos(4*phi) recovers ±1.5° accuracy on rectangular cards at ANY angle (even wider-than-tall!)
    //   - 2-fold side-edge cos(2*phi) recovers perspective-sheared Evolution Classic 7 cards where top & side aren't 90°!
    // When `owner` is supplied (segmented pile), only pixels of `cardId` exposed to exterior felt (and not touching
    // another card in 3x3) are measured so each card in a multi-angle pile gets its OWN independent deskew angle!
    function measureClassicCardAngle(filled, cw, ch, owner, cardId, nomAngle, compLabels, compId, gx0, gy0, fullW, fullH) {
        const wG = [1, 4, 6, 4, 1];
        const wD = [-1, -2, 0, 2, 1];
        let c4 = 0, s4 = 0, w4 = 0;
        let c2 = 0, s2 = 0, w2 = 0;

        for (let y = 0; y < ch; y++) {
            const ro = y * cw;
            for (let x = 0; x < cw; x++) {
                const p = ro + x;
                if (!filled[p]) continue;
                if (owner && owner[p] !== cardId) continue;

                // Must lie on an exposed outer card-to-felt boundary
                const onOuterEdge = (
                    x === 0 || x === cw - 1 || y === 0 || y === ch - 1 ||
                    !filled[p - 1] || !filled[p + 1] || !filled[p - cw] || !filled[p + cw]
                );
                if (!onOuterEdge) continue;

                // Skip boundary junctions immediately touching a different card in the same pile
                if (owner) {
                    let nearOther = false;
                    for (let dy = -1; dy <= 1 && !nearOther; dy++) {
                        const ny = y + dy;
                        if (ny < 0 || ny >= ch) continue;
                        const nro = ny * cw;
                        for (let dx = -1; dx <= 1; dx++) {
                            const nx = x + dx;
                            if (nx < 0 || nx >= cw) continue;
                            const ov = owner[nro + nx];
                            if (ov > 0 && ov !== cardId) { nearOther = true; break; }
                        }
                    }
                    if (nearOther) continue;
                }

                // Skip occlusion edges immediately bordering a DIFFERENT nearby card component
                // (e.g. Card #2's edge biting into Card #1 at a different angle!) so only true felt edges vote
                if (compLabels && compId > 0) {
                    let nearOtherComp = false;
                    const gx = gx0 + x, gy = gy0 + y;
                    for (let dy = -3; dy <= 3 && !nearOtherComp; dy++) {
                        const ngy = gy + dy;
                        if (ngy < 0 || ngy >= fullH) continue;
                        const gro = ngy * fullW;
                        for (let dx = -3; dx <= 3; dx++) {
                            const ngx = gx + dx;
                            if (ngx < 0 || ngx >= fullW) continue;
                            const lbl = compLabels[gro + ngx];
                            if (lbl > 0 && lbl !== compId) { nearOtherComp = true; break; }
                        }
                    }
                    if (nearOtherComp) continue;
                }

                // 5x5 Gaussian-smoothed Sobel gradient on hole-filled card silhouette
                let gx = 0, gy = 0;
                for (let dy = -2; dy <= 2; dy++) {
                    const ny = y + dy;
                    if (ny < 0 || ny >= ch) continue;
                    const wgY = wG[dy + 2], wdY = wD[dy + 2];
                    const nro = ny * cw;
                    for (let dx = -2; dx <= 2; dx++) {
                        const nx = x + dx;
                        if (nx < 0 || nx >= cw) continue;
                        if (filled[nro + nx]) {
                            gx += wD[dx + 2] * wgY;
                            gy += wG[dx + 2] * wdY;
                        }
                    }
                }
                const mag = Math.hypot(gx, gy);
                if (mag < 8) continue;
                const phi = Math.atan2(gy, gx);
                c4 += mag * Math.cos(4 * phi);
                s4 += mag * Math.sin(4 * phi);
                w4 += mag;

                if (Math.abs(gx) >= Math.abs(gy) * 0.85) {
                    c2 += mag * Math.cos(2 * phi);
                    s2 += mag * Math.sin(2 * phi);
                    w2 += mag;
                }
            }
        }

        const nom = typeof nomAngle === 'number' ? nomAngle : 0;
        const coh4 = w4 > 0 ? Math.hypot(c4, s4) / w4 : 0;
        const coh2 = w2 > 0 ? Math.hypot(c2, s2) / w2 : 0;

        if (w4 >= 900 && coh4 >= 0.42) {
            const base = 0.25 * Math.atan2(s4, c4);
            const cands = [base, base + Math.PI * 0.5, base - Math.PI * 0.5];
            let best = base;
            let bestDist = 1e9;
            for (const a of cands) {
                if (Math.abs(a) > 0.84) continue;
                const d = Math.abs(a - nom);
                if (d < bestDist) { bestDist = d; best = a; }
            }
            return { angle: Math.max(-0.785, Math.min(0.785, best)), confident: true, coh4, coh2 };
        }
        if (w2 >= 800 && coh2 >= 0.52) {
            const ang2 = 0.5 * Math.atan2(s2, c2);
            return { angle: Math.max(-0.785, Math.min(0.785, ang2)), confident: true, coh4, coh2 };
        }
        return { angle: nom, confident: false, coh4, coh2 };
    }

    // Public helper for Trainer Studio manual draws: estimates a Classic card's deskew angle from RGBA + box
    function estimateClassicCardAngle(rgba, imgW, imgH, box, nomAngle, config) {
        const nom = typeof nomAngle === 'number' ? nomAngle : 0;
        if (!rgba || !box || imgW <= 0 || imgH <= 0) return nom;
        const bx0 = Math.max(0, Math.floor(box.x));
        const by0 = Math.max(0, Math.floor(box.y));
        const bx1 = Math.min(imgW - 1, Math.ceil(box.x + box.w) - 1);
        const by1 = Math.min(imgH - 1, Math.ceil(box.y + box.h) - 1);
        const cw = bx1 - bx0 + 1, ch = by1 - by0 + 1;
        if (cw < 12 || ch < 12) return nom;

        const cfg = config || createDefaultConfig('classic');
        const cc = cfg.colorCalib || {};
        const lumMin = Math.min(182, typeof cc.paperLumMin === 'number' ? cc.paperLumMin : 186);
        const satMax = Math.max(40, typeof cc.paperSatMax === 'number' ? cc.paperSatMax : 38);
        const greenDelta = typeof cc.feltGreenDelta === 'number' ? cc.feltGreenDelta : 10;

        const raw = new Uint8Array(cw * ch);
        let rawCnt = 0;
        for (let ly = 0; ly < ch; ly++) {
            const y = by0 + ly;
            const ro = ly * cw;
            for (let lx = 0; lx < cw; lx++) {
                const idx = (y * imgW + (bx0 + lx)) * 4;
                const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
                const lum = pixelLum(r, g, b);
                if (isTableFeltColor(r, g, b, lum, greenDelta)) continue;
                if (isWhitePaper(r, g, b, lumMin, satMax)) {
                    raw[ro + lx] = 1;
                    rawCnt++;
                }
            }
        }
        if (rawCnt < 45) return nom;

        // Keep only the largest connected white card component inside the drawn box
        const vis = new Uint8Array(cw * ch);
        const q = new Int32Array(cw * ch);
        let bestPx = null;
        for (let s = 0; s < cw * ch; s++) {
            if (!raw[s] || vis[s]) continue;
            let head = 0, tail = 0;
            q[tail++] = s; vis[s] = 1;
            const px = [];
            while (head < tail) {
                const cur = q[head++];
                px.push(cur);
                const cx = cur % cw, cy = (cur / cw) | 0;
                if (cx > 0 && raw[cur - 1] && !vis[cur - 1]) { vis[cur - 1] = 1; q[tail++] = cur - 1; }
                if (cx + 1 < cw && raw[cur + 1] && !vis[cur + 1]) { vis[cur + 1] = 1; q[tail++] = cur + 1; }
                if (cy > 0 && raw[cur - cw] && !vis[cur - cw]) { vis[cur - cw] = 1; q[tail++] = cur - cw; }
                if (cy + 1 < ch && raw[cur + cw] && !vis[cur + cw]) { vis[cur + cw] = 1; q[tail++] = cur + cw; }
            }
            if (!bestPx || px.length > bestPx.length) bestPx = px;
        }
        if (!bestPx || bestPx.length < 40) return nom;
        const mainMask = new Uint8Array(cw * ch);
        for (let i = 0; i < bestPx.length; i++) mainMask[bestPx[i]] = 1;

        const { filled } = holeFillLocalMask(mainMask, cw, ch);
        const res = measureClassicCardAngle(filled, cw, ch, null, 0, nom);
        return res.confident ? res.angle : nom;
    }

    function estimateMaskOrientation(mask, w, comp) {
        let sumX = 0, sumY = 0, n = 0;
        for (let y = comp.y0; y <= comp.y1; y++) {
            for (let x = comp.x0; x <= comp.x1; x++) {
                if (mask[y * w + x]) { sumX += x; sumY += y; n++; }
            }
        }
        if (n < 25) return 0;
        const mx = sumX / n, my = sumY / n;
        let u20 = 0, u02 = 0, u11 = 0;
        for (let y = comp.y0; y <= comp.y1; y++) {
            for (let x = comp.x0; x <= comp.x1; x++) {
                if (mask[y * w + x]) {
                    const dx = x - mx, dy = y - my;
                    u20 += dx * dx; u02 += dy * dy; u11 += dx * dy;
                }
            }
        }
        // Only estimate vertical-axis tilt when the white card silhouette is clearly taller than wide;
        // perspective-foreshortened wider-than-tall cards (u20 >= u02) would otherwise flip the PCA
        // major axis ~90° and falsely spin upright/tilted cards by ±49°!
        if (u02 <= u20 * 1.15) return 0;
        const theta = 0.5 * Math.atan2(2 * u11, u20 - u02);
        let dev = theta - (theta >= 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
        if (dev > Math.PI * 0.5) dev -= Math.PI;
        if (dev < -Math.PI * 0.5) dev += Math.PI;
        return Math.max(-0.85, Math.min(0.85, dev));
    }

    function mapArcXToSeat(normX) {
        const idx = Math.max(0, Math.min(6, Math.floor(normX * 7)));
        return 7 - idx;
    }

    function seatNominalAngleRad(seatNum, config) {
        if (config && Array.isArray(config.seats)) {
            const found = config.seats.find(s => s.seat === seatNum);
            if (found && typeof found.angleDeg === 'number') {
                return (found.angleDeg * Math.PI) / 180;
            }
        }
        const deg = (seatNum - 4) * 8.5;
        return (deg * Math.PI) / 180;
    }

    // Seam-aware 2D Chamfer Distance-Transform + Bucket-Dijkstra Watershed pile segmenter for Classic 7:
    // Cleanly separates 2-5 cards piled horizontally, vertically, diagonally, or at differing angles,
    // returning tight per-card bounding boxes + pixel owner map + individual deskew angles while
    // never falsely splitting single upright, tilted, or foreshortened wide cards.
    function segmentClassicPileComponent(rgba, w, h, compLabels, comp, expCardW, expCardH, singleCardRefArea, minArea, isDealer, nomAngle) {
        const cw = comp.w, ch = comp.h;
        const cn = cw * ch;
        const compMask = new Uint8Array(cn);
        const lums = new Float32Array(cn);
        const lumHist = new Uint32Array(256);
        let whiteCnt = 0;

        for (let ly = 0; ly < ch; ly++) {
            const gy = comp.y0 + ly;
            const lOff = ly * cw;
            const gOff = gy * w + comp.x0;
            for (let lx = 0; lx < cw; lx++) {
                const idx = (gOff + lx) * 4;
                const lum = pixelLum(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
                lums[lOff + lx] = lum;
                if (compLabels[gOff + lx] === comp.id) {
                    compMask[lOff + lx] = 1;
                    lumHist[Math.max(0, Math.min(255, Math.round(lum)))]++;
                    whiteCnt++;
                }
            }
        }

        // Local paper luminance (~80th percentile of compMask white pixels)
        let localPaperLum = 232;
        if (whiteCnt > 0) {
            const target = Math.max(1, Math.floor(whiteCnt * 0.80));
            let acc = 0;
            for (let b = 0; b < 256; b++) {
                acc += lumHist[b];
                if (acc >= target) { localPaperLum = b; break; }
            }
        }

        // 1. Hole-fill interior card ink & barcodes to obtain solid silhouette `filled`
        const { filled, filledArea } = holeFillLocalMask(compMask, cw, ch);

        // 2. PCA Oriented Bounding Box on `filled`
        let sumX = 0, sumY = 0;
        for (let ly = 0; ly < ch; ly++) {
            const ro = ly * cw;
            for (let lx = 0; lx < cw; lx++) {
                if (filled[ro + lx]) { sumX += lx; sumY += ly; }
            }
        }
        const mx = sumX / Math.max(1, filledArea);
        const my = sumY / Math.max(1, filledArea);
        let u20 = 0, u02 = 0, u11 = 0;
        for (let ly = 0; ly < ch; ly++) {
            const ro = ly * cw;
            const dy = ly - my;
            for (let lx = 0; lx < cw; lx++) {
                if (filled[ro + lx]) {
                    const dx = lx - mx;
                    u20 += dx * dx; u02 += dy * dy; u11 += dx * dy;
                }
            }
        }
        const pcaTheta = 0.5 * Math.atan2(2 * u11, u20 - u02);
        const uX = Math.cos(pcaTheta), uY = Math.sin(pcaTheta);
        const vX = -uY, vY = uX;
        let minU = 1e9, maxU = -1e9, minV = 1e9, maxV = -1e9;
        for (let ly = 0; ly < ch; ly++) {
            const ro = ly * cw;
            const dy = ly - my;
            for (let lx = 0; lx < cw; lx++) {
                if (!filled[ro + lx]) continue;
                const dx = lx - mx;
                const pu = dx * uX + dy * uY;
                const pv = dx * vX + dy * vY;
                if (pu < minU) minU = pu;
                if (pu > maxU) maxU = pu;
                if (pv < minV) minV = pv;
                if (pv > maxV) maxV = pv;
            }
        }
        const obbL = Math.max(1, maxU - minU + 1);
        const obbS = Math.max(1, maxV - minV + 1);
        const obbFill = filledArea / Math.max(1, obbL * obbS);

        // Quick-exit for unambiguously small single cards (preserves <1.5ms/frame latency!)
        const minCardDim = Math.min(expCardW, expCardH);
        const maxCardDim = Math.max(expCardW, expCardH);
        const compAspect = cw / Math.max(1, ch);
        const definitelySingleFast = (
            !isDealer &&
            filledArea < singleCardRefArea * 1.32 &&
            obbL < maxCardDim * 1.48 &&
            obbFill >= 0.78
        );
        if (definitelySingleFast) {
            const meas = measureClassicCardAngle(filled, cw, ch, null, 0, nomAngle, compLabels, comp.id, comp.x0, comp.y0, w, h);
            return {
                owner: null,
                filled,
                subCards: [{
                    id: 1,
                    box: { x: comp.x0, y: comp.y0, w: cw, h: ch },
                    angle: meas.angle,
                    angleConfident: meas.confident
                }]
            };
        }

        // 3. Detect long, thin, boundary-connected card-to-card shadow seams inside `filled`
        //    (covers both dark inter-card gaps and subtle L~203 valleys between L~235 overlapping white cards!)
        const seamRaw = new Uint8Array(cn);
        const darkSeamCut = localPaperLum - 20;
        const valleySeamCut = localPaperLum - 15;
        const valleySideMin = localPaperLum - 16;
        const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
        for (let ly = 1; ly < ch - 1; ly++) {
            const ro = ly * cw;
            const gy = comp.y0 + ly;
            for (let lx = 1; lx < cw - 1; lx++) {
                const p = ro + lx;
                if (!filled[p]) continue;
                const lum = lums[p];
                if (lum > valleySeamCut) continue;
                const idx = (gy * w + (comp.x0 + lx)) * 4;
                const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
                const maxGB = g > b ? g : b;
                // Skip bright crimson red card ink (digits/pips)
                if (r >= 98 && (r - maxGB) >= 26) continue;
                if (!compMask[p] && lum < darkSeamCut) {
                    seamRaw[p] = 1;
                    continue;
                }
                // Subtle luminance valley between two overlapping white card sheets
                const mxC = r > maxGB ? r : maxGB;
                const mnC = r < g ? (r < b ? r : b) : (g < b ? g : b);
                if ((mxC - mnC) <= 30) {
                    let isValley = false;
                    for (let d = 0; d < 4; d++) {
                        const dx = dirs[d][0], dy = dirs[d][1];
                        const ax = lx - dx * 3, ay = ly - dy * 3;
                        const bx = lx + dx * 3, by = ly + dy * 3;
                        if (ax < 0 || ax >= cw || ay < 0 || ay >= ch || bx < 0 || bx >= cw || by < 0 || by >= ch) continue;
                        const ap = ay * cw + ax, bp = by * cw + bx;
                        if (!filled[ap] || !filled[bp]) continue;
                        if (lums[ap] >= valleySideMin && lums[bp] >= valleySideMin &&
                            (lums[ap] - lum) >= 18 && (lums[bp] - lum) >= 18) {
                            isValley = true;
                            break;
                        }
                    }
                    if (isValley) seamRaw[p] = 1;
                }
            }
        }

        // Filter seamRaw connected components using the Jordan Curve property of overlapping cards:
        // Any true card-over-card edge seam inside `filled` is a thin curve entering & exiting the outer
        // silhouette of the pile at two boundary points separated by >= minSpan (or a super-thin, straight
        // grey shadow half-seam starting directly at dist<=1px from exterior felt).
        // This mathematically rejects printed black digits ('10','K','4'), suit pips, and center barcodes!
        const seam = new Uint8Array(cn);
        let seamCount = 0;
        {
            const sVis = new Uint8Array(cn);
            const sQ = new Int32Array(cn);
            const dx8 = [-1, 0, 1, -1, 1, -1, 0, 1];
            const dy8 = [-1, -1, -1, 0, 0, 1, 1, 1];
            const minSpan = Math.max(12, Math.round(minCardDim * 0.42));
            const minDistToOutside = (px, py) => {
                // Fast check for dist <= 1 or dist <= 2 to exterior (!filled or box edge)
                if (px === 0 || px === cw - 1 || py === 0 || py === ch - 1) return 1;
                if (!filled[py * cw + px - 1] || !filled[py * cw + px + 1] ||
                    !filled[(py - 1) * cw + px] || !filled[(py + 1) * cw + px]) return 1;
                for (let oy = -2; oy <= 2; oy++) {
                    const ny = py + oy;
                    if (ny < 0 || ny >= ch) return 2;
                    const nro = ny * cw;
                    for (let ox = -2; ox <= 2; ox++) {
                        const nx = px + ox;
                        if (nx < 0 || nx >= cw || !filled[nro + nx]) return 2;
                    }
                }
                return 9;
            };
            for (let s = 0; s < cn; s++) {
                if (!seamRaw[s] || sVis[s]) continue;
                let head = 0, tail = 0;
                sQ[tail++] = s; sVis[s] = 1;
                let sx0 = cw, sx1 = -1, sy0 = ch, sy1 = -1;
                let sumX = 0, sumY = 0, sumLum = 0;
                let touchesExt1 = false;
                const bndPts = [];
                const pxList = [];
                while (head < tail) {
                    const cur = sQ[head++];
                    pxList.push(cur);
                    const cx = cur % cw, cy = (cur / cw) | 0;
                    sumX += cx; sumY += cy; sumLum += lums[cur];
                    if (cx < sx0) sx0 = cx;
                    if (cx > sx1) sx1 = cx;
                    if (cy < sy0) sy0 = cy;
                    if (cy > sy1) sy1 = cy;
                    const dOut = minDistToOutside(cx, cy);
                    if (dOut <= 2) {
                        bndPts.push(cx, cy);
                        if (dOut <= 1) touchesExt1 = true;
                    }
                    for (let d = 0; d < 8; d++) {
                        const nx = cx + dx8[d], ny = cy + dy8[d];
                        if (nx < 0 || nx >= cw || ny < 0 || ny >= ch) continue;
                        const ni = ny * cw + nx;
                        if (seamRaw[ni] && !sVis[ni]) {
                            sVis[ni] = 1;
                            sQ[tail++] = ni;
                        }
                    }
                }
                if (bndPts.length === 0) continue;
                const span = Math.hypot(sx1 - sx0, sy1 - sy0);
                if (span < minSpan) continue;
                const avgThick = pxList.length / Math.max(1, span);
                if (avgThick > 3.5) continue;

                // Measure max separation between boundary-contact points (Jordan Curve check)
                let maxBndSpan = 0;
                for (let i = 0; i < bndPts.length; i += 2) {
                    const ax = bndPts[i], ay = bndPts[i + 1];
                    for (let j = i + 2; j < bndPts.length; j += 2) {
                        const d = Math.hypot(bndPts[j] - ax, bndPts[j + 1] - ay);
                        if (d > maxBndSpan) maxBndSpan = d;
                    }
                }
                let acceptSeam = (maxBndSpan >= minSpan && avgThick <= 3.4);

                // Also allow a broken half-seam if it is a super-thin straight grey shadow line starting
                // directly at the outer edge (dist<=1px, meanLum>=78 so jet-black digits NEVER match!)
                if (!acceptSeam && touchesExt1 && avgThick <= 2.4 && (sumLum / pxList.length) >= 78) {
                    const pmx = sumX / pxList.length, pmy = sumY / pxList.length;
                    let s20 = 0, s02 = 0, s11 = 0;
                    for (let k = 0; k < pxList.length; k++) {
                        const dx = (pxList[k] % cw) - pmx;
                        const dy = ((pxList[k] / cw) | 0) - pmy;
                        s20 += dx * dx; s02 += dy * dy; s11 += dx * dy;
                    }
                    const tr = s20 + s02;
                    const disc = Math.sqrt(Math.max(0, (s20 - s02) * (s20 - s02) + 4 * s11 * s11));
                    const lam1 = (tr + disc) * 0.5;
                    const lam2 = Math.max(0.25, (tr - disc) * 0.5);
                    if (lam1 / lam2 >= 20) acceptSeam = true;
                }

                if (acceptSeam) {
                    seamCount++;
                    for (let k = 0; k < pxList.length; k++) seam[pxList[k]] = 1;
                }
            }
        }

        // 4. 2-pass Chamfer 3-4 Distance Transform on `carved = (filled && !seam)`
        const INF = 0x3fffffff;
        const dt = new Int32Array(cn);
        for (let p = 0; p < cn; p++) {
            dt[p] = (filled[p] && !seam[p]) ? INF : 0;
        }
        // Forward pass
        for (let y = 0; y < ch; y++) {
            const ro = y * cw;
            for (let x = 0; x < cw; x++) {
                const p = ro + x;
                if (dt[p] === 0) continue;
                let v = (x === 0 || y === 0) ? 3 : dt[p];
                if (x > 0 && dt[p - 1] + 3 < v) v = dt[p - 1] + 3;
                if (y > 0 && dt[p - cw] + 3 < v) v = dt[p - cw] + 3;
                if (x > 0 && y > 0 && dt[p - cw - 1] + 4 < v) v = dt[p - cw - 1] + 4;
                if (x + 1 < cw && y > 0 && dt[p - cw + 1] + 4 < v) v = dt[p - cw + 1] + 4;
                dt[p] = v;
            }
        }
        // Backward pass
        for (let y = ch - 1; y >= 0; y--) {
            const ro = y * cw;
            for (let x = cw - 1; x >= 0; x--) {
                const p = ro + x;
                if (dt[p] === 0) continue;
                let v = (x === cw - 1 || y === ch - 1) ? Math.min(dt[p], 3) : dt[p];
                if (x + 1 < cw && dt[p + 1] + 3 < v) v = dt[p + 1] + 3;
                if (y + 1 < ch && dt[p + cw] + 3 < v) v = dt[p + cw] + 3;
                if (x + 1 < cw && y + 1 < ch && dt[p + cw + 1] + 4 < v) v = dt[p + cw + 1] + 4;
                if (x > 0 && y + 1 < ch && dt[p + cw - 1] + 4 < v) v = dt[p + cw - 1] + 4;
                dt[p] = v;
            }
        }

        // 5. Find local maxima of `dt` with non-max suppression + saddle-depth check
        const minPeakDt = Math.max(15, Math.round(minCardDim * 0.24 * 3));
        const rawPeaks = [];
        for (let y = 2; y < ch - 2; y++) {
            const ro = y * cw;
            for (let x = 2; x < cw - 2; x++) {
                const v = dt[ro + x];
                if (v < minPeakDt) continue;
                let isMax = true;
                for (let dy = -2; dy <= 2 && isMax; dy++) {
                    const nro = (y + dy) * cw;
                    for (let dx = -2; dx <= 2; dx++) {
                        if (dt[nro + x + dx] > v) { isMax = false; break; }
                    }
                }
                if (isMax) rawPeaks.push({ x, y, dt: v });
            }
        }
        rawPeaks.sort((a, b) => b.dt - a.dt);

        const minPeakDist = Math.max(12, Math.round(minCardDim * 0.58));
        const peaks = [];
        const lineMinDt = (ax, ay, bx, by) => {
            const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
            let m = INF;
            for (let i = 0; i <= steps; i++) {
                const t = i / steps;
                const ix = Math.round(ax + (bx - ax) * t);
                const iy = Math.round(ay + (by - ay) * t);
                const dv = dt[iy * cw + ix];
                if (dv < m) m = dv;
                if (m === 0) break;
            }
            return m;
        };
        for (const cand of rawPeaks) {
            let ok = true;
            for (const pk of peaks) {
                const dist = Math.hypot(cand.x - pk.x, cand.y - pk.y);
                if (dist < minPeakDist) { ok = false; break; }
                const sad = lineMinDt(cand.x, cand.y, pk.x, pk.y);
                if (sad > 0 && sad > Math.min(cand.dt, pk.dt) * 0.86) {
                    ok = false;
                    break;
                }
            }
            if (ok) {
                peaks.push(cand);
                if (peaks.length >= 5) break;
            }
        }

        // 6. Select watershed seeds (or confirm single card)
        let seeds = [];
        if (peaks.length >= 2) {
            seeds = peaks;
        } else if (seamCount >= 1) {
            // Check if carved seams cleanly disconnected `filled && !seam` into >= 2 card-sized regions
            const cVis = new Uint8Array(cn);
            const cQ = new Int32Array(cn);
            const carvedSeeds = [];
            for (let s = 0; s < cn; s++) {
                if (!filled[s] || seam[s] || cVis[s]) continue;
                let head = 0, tail = 0;
                cQ[tail++] = s; cVis[s] = 1;
                let cArea = 0, bestP = s, bestD = -1;
                while (head < tail) {
                    const cur = cQ[head++];
                    cArea++;
                    if (dt[cur] > bestD) { bestD = dt[cur]; bestP = cur; }
                    const cx = cur % cw, cy = (cur / cw) | 0;
                    if (cx > 0 && filled[cur - 1] && !seam[cur - 1] && !cVis[cur - 1]) { cVis[cur - 1] = 1; cQ[tail++] = cur - 1; }
                    if (cx + 1 < cw && filled[cur + 1] && !seam[cur + 1] && !cVis[cur + 1]) { cVis[cur + 1] = 1; cQ[tail++] = cur + 1; }
                    if (cy > 0 && filled[cur - cw] && !seam[cur - cw] && !cVis[cur - cw]) { cVis[cur - cw] = 1; cQ[tail++] = cur - cw; }
                    if (cy + 1 < ch && filled[cur + cw] && !seam[cur + cw] && !cVis[cur + cw]) { cVis[cur + cw] = 1; cQ[tail++] = cur + cw; }
                }
                if (cArea >= minArea && bestD >= Math.max(9, Math.round(minPeakDt * 0.6))) {
                    carvedSeeds.push({ x: bestP % cw, y: (bestP / cw) | 0, dt: bestD, area: cArea });
                }
            }
            if (carvedSeeds.length >= 2) {
                carvedSeeds.sort((a, b) => b.area - a.area);
                seeds = carvedSeeds.slice(0, 5);
            }
        }

        // Single-card guard & flush-fan fallback when neither DT peaks nor carved components split
        if (seeds.length < 2) {
            const obbAspect = obbL / Math.max(1, obbS);
            // A solid un-seamed single-peak rectangle with card-like aspect (<= 1.72) is ALWAYS a single card
            // regardless of camera zoom level; true flush multi-card piles have obbAspect > 1.72, notches (obbFill < 0.84),
            // a shadow seam (seamCount >= 1), or >= 2 DT peaks!
            const isPureSingleCardRect = (seamCount === 0 && obbFill >= 0.84 && obbAspect <= 1.72);
            const looksSingleSeat = !isDealer && seamCount === 0 && (
                isPureSingleCardRect ||
                (obbFill >= 0.78 && obbAspect <= 1.85 && filledArea <= singleCardRefArea * 3.6) ||
                (filledArea < singleCardRefArea * 1.38 && obbL < maxCardDim * 1.55)
            );
            const looksSingleDealer = isDealer && seamCount === 0 && (
                isPureSingleCardRect || cw < expCardW * 1.90 || compAspect < 1.80
            );
            if (!looksSingleSeat && !looksSingleDealer) {
                const isFlushDealerFan = isDealer && cw >= expCardW * 1.90 && compAspect >= 1.80;
                // Only treat a 0-seam, 1-peak component as a flush multi-card pile when it is genuinely
                // elongated (obbL >= 1.58*maxCardDim && obbAspect >= 1.72); a compact L-shaped component
                // with low obbFill is a single card partially covered by a separate adjacent card!
                const isFlushPile = !isDealer && filledArea >= singleCardRefArea * 1.55 && (
                    (obbL >= maxCardDim * 1.58 && obbAspect >= 1.72) ||
                    (seamCount >= 1 && obbL >= maxCardDim * 1.38)
                );
                if (isFlushDealerFan) {
                    const nEst = Math.max(2, Math.min(5, Math.round(cw / Math.max(16, expCardW * 0.95))));
                    for (let k = 0; k < nEst; k++) {
                        const bx0 = Math.floor((k / nEst) * cw);
                        const bx1 = Math.min(cw - 1, Math.floor(((k + 1) / nEst) * cw) - 1);
                        let bestP = -1, bestD = -1;
                        for (let ly = 0; ly < ch; ly++) {
                            const ro = ly * cw;
                            for (let lx = bx0; lx <= bx1; lx++) {
                                if (filled[ro + lx] && dt[ro + lx] > bestD) {
                                    bestD = dt[ro + lx];
                                    bestP = ro + lx;
                                }
                            }
                        }
                        if (bestP >= 0) seeds.push({ x: bestP % cw, y: (bestP / cw) | 0, dt: bestD });
                    }
                } else if (isFlushPile) {
                    const nEst = Math.max(2, Math.min(5, Math.round(Math.max(
                        filledArea / Math.max(1, singleCardRefArea * 1.15),
                        obbL / Math.max(16, maxCardDim * 0.85)
                    ))));
                    const spanU = Math.max(1, maxU - minU);
                    for (let k = 0; k < nEst; k++) {
                        const loU = minU + (k / nEst) * spanU;
                        const hiU = minU + ((k + 1) / nEst) * spanU;
                        let bestP = -1, bestD = -1;
                        for (let ly = 0; ly < ch; ly++) {
                            const ro = ly * cw;
                            const dy = ly - my;
                            for (let lx = 0; lx < cw; lx++) {
                                if (!filled[ro + lx]) continue;
                                const pu = (lx - mx) * uX + dy * uY;
                                if (pu >= loU && pu <= hiU && dt[ro + lx] > bestD) {
                                    bestD = dt[ro + lx];
                                    bestP = ro + lx;
                                }
                            }
                        }
                        if (bestP >= 0) seeds.push({ x: bestP % cw, y: (bestP / cw) | 0, dt: bestD });
                    }
                }
            }
        }

        // Single card result
        if (seeds.length < 2) {
            const meas = isDealer
                ? { angle: 0, confident: true }
                : measureClassicCardAngle(filled, cw, ch, null, 0, nomAngle, compLabels, comp.id, comp.x0, comp.y0, w, h);
            return {
                owner: null,
                filled,
                subCards: [{
                    id: 1,
                    box: { x: comp.x0, y: comp.y0, w: cw, h: ch },
                    angle: meas.angle,
                    angleConfident: meas.confident
                }]
            };
        }

        // 7. Linear-time O(cw * ch) Bucket-Dijkstra Watershed over `filled` (high cost across `seam`)
        const dist = new Int32Array(cn);
        dist.fill(INF);
        const owner = new Uint8Array(cn);
        const BUCKETS = 32;
        const buckets = new Array(BUCKETS);
        for (let b = 0; b < BUCKETS; b++) buckets[b] = [];
        let activeCnt = 0;

        for (let k = 0; k < seeds.length; k++) {
            const sp = seeds[k].y * cw + seeds[k].x;
            dist[sp] = 0;
            owner[sp] = k + 1;
            buckets[0].push(sp);
            activeCnt++;
        }

        const dx4 = [-1, 1, 0, 0];
        const dy4 = [0, 0, -1, 1];
        let curD = 0;
        const valleyCostCut = localPaperLum - 26;
        while (activeCnt > 0) {
            const bIdx = curD & 31;
            const bucket = buckets[bIdx];
            if (bucket.length === 0) {
                curD++;
                continue;
            }
            for (let bi = 0; bi < bucket.length; bi++) {
                const p = bucket[bi];
                activeCnt--;
                if (dist[p] < curD) continue;
                const ow = owner[p];
                const cx = p % cw, cy = (p / cw) | 0;
                const fromSeam = seam[p];
                for (let d = 0; d < 4; d++) {
                    const nx = cx + dx4[d], ny = cy + dy4[d];
                    if (nx < 0 || nx >= cw || ny < 0 || ny >= ch) continue;
                    const np = ny * cw + nx;
                    if (!filled[np]) continue;
                    const step = (seam[np] || fromSeam) ? 18 : (lums[np] < valleyCostCut ? 4 : 1);
                    const nd = curD + step;
                    if (nd < dist[np]) {
                        dist[np] = nd;
                        owner[np] = ow;
                        buckets[nd & 31].push(np);
                        activeCnt++;
                    }
                }
            }
            bucket.length = 0;
            curD++;
        }

        // 8. Compute tight per-card bounding boxes + individual card angles
        const numCards = seeds.length;
        const x0s = new Int32Array(numCards + 1).fill(cw);
        const y0s = new Int32Array(numCards + 1).fill(ch);
        const x1s = new Int32Array(numCards + 1).fill(-1);
        const y1s = new Int32Array(numCards + 1).fill(-1);
        const areas = new Int32Array(numCards + 1);

        for (let ly = 0; ly < ch; ly++) {
            const ro = ly * cw;
            for (let lx = 0; lx < cw; lx++) {
                const ow = owner[ro + lx];
                if (ow <= 0) continue;
                areas[ow]++;
                if (lx < x0s[ow]) x0s[ow] = lx;
                if (lx > x1s[ow]) x1s[ow] = lx;
                if (ly < y0s[ow]) y0s[ow] = ly;
                if (ly > y1s[ow]) y1s[ow] = ly;
            }
        }

        const subCards = [];
        for (let k = 1; k <= numCards; k++) {
            if (areas[k] < minArea || x1s[k] < x0s[k] || y1s[k] < y0s[k]) continue;
            const kw = x1s[k] - x0s[k] + 1;
            const kh = y1s[k] - y0s[k] + 1;
            if (kw < 11 || kh < 12) continue;
            const bx0 = Math.max(0, comp.x0 + x0s[k] - 1);
            const by0 = Math.max(0, comp.y0 + y0s[k] - 1);
            const bx1 = Math.min(w - 1, comp.x0 + x1s[k] + 1);
            const by1 = Math.min(h - 1, comp.y0 + y1s[k] + 1);
            const meas = isDealer
                ? { angle: 0, confident: true }
                : measureClassicCardAngle(filled, cw, ch, owner, k, nomAngle, compLabels, comp.id, comp.x0, comp.y0, w, h);
            subCards.push({
                id: k,
                box: { x: bx0, y: by0, w: bx1 - bx0 + 1, h: by1 - by0 + 1 },
                angle: meas.angle,
                angleConfident: meas.confident
            });
        }

        // Fallback if all shards were rejected
        if (subCards.length === 0) {
            const meas = isDealer
                ? { angle: 0, confident: true }
                : measureClassicCardAngle(filled, cw, ch, null, 0, nomAngle, compLabels, comp.id, comp.x0, comp.y0, w, h);
            return {
                owner: null,
                filled,
                subCards: [{
                    id: 1,
                    box: { x: comp.x0, y: comp.y0, w: cw, h: ch },
                    angle: meas.angle,
                    angleConfident: meas.confident
                }]
            };
        }

        subCards.sort((a, b) => (a.box.x - b.box.x) || ((b.box.y + b.box.h) - (a.box.y + a.box.h)));
        return { owner, filled, subCards };
    }

    // Resolution-invariant Classic Felt card detector
    function detectClassicFeltZone(rgba, w, h, refGameW, refGameH, solidMask, model, config, opts) {
        const cfg = config || createDefaultConfig('classic');
        const o = opts || {};
        const isDealer = !!o.isDealerFelt;
        const geo = cfg.geometry || {};
        const gH = refGameH || (isDealer ? h * 13.0 : h * 4.3);
        const expCardH = Math.max(20, gH * (isDealer ? (geo.dealerCardRelH || 0.056) : (geo.seatCardRelH || 0.068)));
        const expCardW = Math.max(14, expCardH * (geo.cardAspect || 0.70));
        const singleCardRefArea = Math.max(240, expCardW * expCardH * 0.82);
        const minArea = Math.max(90, Math.round(singleCardRefArea * 0.18));

        const n = w * h;
        const compLabels = sharedScratch.i32('dcf_lbl', n);
        const q = sharedScratch.i32('dcf_q', n);
        const rawComps = [];
        let nextCompId = 1;

        for (let sy = 0; sy < h; sy++) {
            for (let sx = 0; sx < w; sx++) {
                const s = sy * w + sx;
                if (!solidMask[s] || compLabels[s]) continue;
                const cid = nextCompId++;
                let head = 0, tail = 0;
                q[tail++] = s; compLabels[s] = cid;
                let x0 = sx, x1 = sx, y0 = sy, y1 = sy, area = 0;
                while (head < tail) {
                    const cur = q[head++];
                    const cx = cur % w, cy = (cur / w) | 0;
                    area++;
                    if (cx < x0) x0 = cx;
                    if (cx > x1) x1 = cx;
                    if (cy < y0) y0 = cy;
                    if (cy > y1) y1 = cy;
                    if (cx > 0 && solidMask[cur - 1] && !compLabels[cur - 1]) { compLabels[cur - 1] = cid; q[tail++] = cur - 1; }
                    if (cx < w - 1 && solidMask[cur + 1] && !compLabels[cur + 1]) { compLabels[cur + 1] = cid; q[tail++] = cur + 1; }
                    if (cy > 0 && solidMask[cur - w] && !compLabels[cur - w]) { compLabels[cur - w] = cid; q[tail++] = cur - w; }
                    if (cy < h - 1 && solidMask[cur + w] && !compLabels[cur + w]) { compLabels[cur + w] = cid; q[tail++] = cur + w; }
                }
                const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
                if (area >= minArea && cw >= 11 && ch >= 12) {
                    rawComps.push({ id: cid, x0, y0, x1, y1, w: cw, h: ch, area });
                }
            }
        }
        rawComps.sort((a, b) => (a.x0 - b.x0) || (a.y1 - b.y1));

        const zoneKey = isDealer ? 'dealerFelt' : 'seat';
        const cards = [];

        const evalSub = (box, measuredAngle, angleConfident, seatEst, srcRgba, srcW, srcH, srcBox) => {
            const nomAngle = isDealer ? 0 : (typeof o.fixedAngleRad === 'number' ? o.fixedAngleRad : seatNominalAngleRad(seatEst, cfg));
            let deskewAngle = nomAngle;
            if (!isDealer && typeof o.fixedAngleRad !== 'number') {
                if (angleConfident) {
                    deskewAngle = Math.abs(measuredAngle) >= 0.055 ? measuredAngle : 0;
                } else if (Math.abs(measuredAngle) > 0.06 && Math.abs(measuredAngle - nomAngle) <= 0.35) {
                    deskewAngle = measuredAngle;
                }
            }
            const feats = extractCardFeatures(srcRgba || rgba, srcW || w, srcH || h, srcBox || box, Object.assign({}, o, {
                config: cfg,
                modelType: 'classic',
                zoneKey,
                deskewAngle,
                minPipPx: 5
            }));
            if (!feats) return;
            const cls = classifyCardFeatures(feats, model, cfg, o);
            if (cls && !cls.rejected) {
                cards.push(Object.assign({
                    box,
                    feats,
                    deskewAngle: feats.deskewAngle || 0,
                    cropRgba: feats.patchRgba || null,
                    cropW: feats.patchRgba ? feats.rw : 0,
                    cropH: feats.patchRgba ? feats.rh : 0,
                    seatEstimate: isDealer ? null : seatEst
                }, cls));
            }
        };

        // Helper: isolate a sub-card from neighboring piled cards (>2px inside another card -> green felt)
        // so overlapping cards at different angles never pollute each other's color, rank, or deskew trim!
        const buildIsolatedSubRgba = (subBox, comp, owner, cardId) => {
            const sw = subBox.w, sh = subBox.h;
            const out = new Uint8ClampedArray(sw * sh * 4);
            const cw = comp.w, ch = comp.h;
            for (let sy = 0; sy < sh; sy++) {
                const gy = subBox.y + sy;
                const ly = gy - comp.y0;
                const dstRow = sy * sw;
                const srcRow = gy * w;
                for (let sx = 0; sx < sw; sx++) {
                    const gx = subBox.x + sx;
                    const lx = gx - comp.x0;
                    const di = (dstRow + sx) * 4;
                    let maskForeign = false;
                    if (owner && lx >= 0 && lx < cw && ly >= 0 && ly < ch) {
                        const ow = owner[ly * cw + lx];
                        if (ow > 0 && ow !== cardId) {
                            // Keep a 2px grace margin along the shared seam so card's own edge strokes aren't clipped
                            let nearOwn = false;
                            for (let dy = -2; dy <= 2 && !nearOwn; dy++) {
                                const ny = ly + dy;
                                if (ny < 0 || ny >= ch) continue;
                                const nro = ny * cw;
                                for (let dx = -2; dx <= 2; dx++) {
                                    const nx = lx + dx;
                                    if (nx >= 0 && nx < cw && owner[nro + nx] === cardId) {
                                        nearOwn = true;
                                        break;
                                    }
                                }
                            }
                            if (!nearOwn) maskForeign = true;
                        }
                    } else if (!owner) {
                        const lbl = compLabels[srcRow + gx];
                        if (lbl > 0 && lbl !== comp.id) maskForeign = true;
                    }
                    if (maskForeign) {
                        out[di] = 20; out[di + 1] = 90; out[di + 2] = 40; out[di + 3] = 255;
                    } else {
                        const si = (srcRow + gx) * 4;
                        out[di] = rgba[si]; out[di + 1] = rgba[si + 1]; out[di + 2] = rgba[si + 2]; out[di + 3] = rgba[si + 3];
                    }
                }
            }
            return out;
        };

        for (const comp of rawComps) {
            const seatEst = o.fixedSeat || mapArcXToSeat((comp.x0 + comp.x1) * 0.5 / w);
            const nomAngle = isDealer ? 0 : (typeof o.fixedAngleRad === 'number' ? o.fixedAngleRad : seatNominalAngleRad(seatEst, cfg));
            const seg = segmentClassicPileComponent(
                rgba, w, h, compLabels, comp,
                expCardW, expCardH, singleCardRefArea, minArea, isDealer, nomAngle
            );

            if (seg.subCards.length === 1 && !seg.owner) {
                const sc = seg.subCards[0];
                // Check if another disconnected card intrudes into this single card's axis-aligned bbox
                let hasForeignComp = false;
                if (rawComps.length > 1) {
                    for (const other of rawComps) {
                        if (other === comp) continue;
                        if (other.x0 <= sc.box.x + sc.box.w - 1 && other.x1 >= sc.box.x &&
                            other.y0 <= sc.box.y + sc.box.h - 1 && other.y1 >= sc.box.y) {
                            hasForeignComp = true;
                            break;
                        }
                    }
                }
                if (hasForeignComp) {
                    const iso = buildIsolatedSubRgba(sc.box, comp, null, 1);
                    evalSub(sc.box, sc.angle, sc.angleConfident, seatEst, iso, sc.box.w, sc.box.h, { x: 0, y: 0, w: sc.box.w, h: sc.box.h });
                } else {
                    evalSub(sc.box, sc.angle, sc.angleConfident, seatEst);
                }
            } else {
                for (const sc of seg.subCards) {
                    const sSeat = o.fixedSeat || mapArcXToSeat((sc.box.x + sc.box.w * 0.5) / w);
                    const iso = buildIsolatedSubRgba(sc.box, comp, seg.owner, sc.id);
                    evalSub(sc.box, sc.angle, sc.angleConfident, sSeat, iso, sc.box.w, sc.box.h, { x: 0, y: 0, w: sc.box.w, h: sc.box.h });
                }
            }
        }
        return cards;
    }

    // -----------------------------------------------------------------------
    // 7. Anti-Duplicate Persistent Temporal Trackers (Infinite & Classic)
    // -----------------------------------------------------------------------
    function addVote(votesObj, key, weight, rawConf) {
        if (!key) return;
        const w = Math.max(1e-4, weight || 1);
        const c = Math.max(0, Math.min(0.99, typeof rawConf === 'number' ? rawConf : 0.7));
        if (!votesObj[key] || typeof votesObj[key] !== 'object') {
            votesObj[key] = { w: 0, confW: 0 };
        }
        votesObj[key].w += w;
        votesObj[key].confW += w * c;
    }

    function aggregateVoteDistribution(votesObj, fallbackKey, fallbackConf) {
        let bestK = fallbackKey || '';
        let bestW = -1;
        let bestConfW = 0;
        let totW = 0;
        for (const k of Object.keys(votesObj)) {
            const entry = votesObj[k];
            const w = (entry && typeof entry === 'object') ? entry.w : entry;
            const cw = (entry && typeof entry === 'object') ? entry.confW : (w * (fallbackConf || 0.85));
            totW += w;
            if (w > bestW) { bestW = w; bestConfW = cw; bestK = k; }
        }
        if (totW <= 0) return { key: bestK, conf: fallbackConf || 0 };
        const voteShare = bestW / totW;
        const avgRawConf = bestW > 0 ? (bestConfW / bestW) : (fallbackConf || 0);
        const conf = Math.min(0.99, voteShare * avgRawConf);
        return { key: bestK, conf };
    }

    function createInfiniteSlotTracker(getConfig, getModel) {
        const zoneState = {
            dealer: { slots: [], prevSubLums: null, stableFrames: 0, emptySince: 0, recentCommitted: [], virtualRow: null },
            player: { slots: [], prevSubLums: null, stableFrames: 0, emptySince: 0, recentCommitted: [] }
        };
        const holeState = {
            active: false,
            committed: false,
            firstSeenMs: 0,
            emptySinceMs: 0,
            validFrames: 0,
            absentFrames: 0,
            diffStreak: 0,
            prevSubLums: null,
            rankVotes: {},
            suitVotes: {},
            colorVotes: { R: 0, B: 0 },
            bestCard: null,
            pendingRef: null,
            lastCommitMs: -1e9,
            lastCommitHash: null,
            lastCommitColor: null,
            lastCommitCard: null
        };
        let pendingHoleEmits = [];
        let recentHoleEmits = [];
        let recentPlayerCommits = [];
        let holeSuppressUntilMs = 0;
        let bettingActive = false;
        let bettingOnStreak = 0;
        let bettingOffStreak = 0;
        let bettingLastInfo = { active: false, barColor: 'none', barFrac: 0, confidence: 0 };

        function clearHoleState() {
            holeState.active = false;
            holeState.committed = false;
            holeState.firstSeenMs = 0;
            holeState.emptySinceMs = 0;
            holeState.validFrames = 0;
            holeState.absentFrames = 0;
            holeState.diffStreak = 0;
            holeState.rankVotes = {};
            holeState.suitVotes = {};
            holeState.colorVotes = { R: 0, B: 0 };
            holeState.bestCard = null;
            holeState.pendingRef = null;
        }

        function reset() {
            for (const k of ['dealer', 'player']) {
                zoneState[k] = { slots: [], prevSubLums: null, stableFrames: 0, emptySince: 0, recentCommitted: [], virtualRow: null };
            }
            clearHoleState();
            holeState.prevSubLums = null;
            holeState.lastCommitMs = -1e9;
            holeState.lastCommitHash = null;
            holeState.lastCommitColor = null;
            holeState.lastCommitCard = null;
            pendingHoleEmits = [];
            recentHoleEmits = [];
            recentPlayerCommits = [];
            holeSuppressUntilMs = 0;
            bettingActive = false;
            bettingOnStreak = 0;
            bettingOffStreak = 0;
            bettingLastInfo = { active: false, barColor: 'none', barFrac: 0, confidence: 0 };
        }

        function setBettingPhase(isActive, nowMs) {
            const cfg = getConfig ? getConfig() : createDefaultConfig('infinite');
            const tr = cfg.tracker || {};
            const graceMs = typeof tr.bettingHoleGraceMs === 'number' ? tr.bettingHoleGraceMs : 1400;
            bettingActive = !!isActive;
            if (bettingActive) {
                bettingOnStreak = 2;
                bettingOffStreak = 0;
                holeSuppressUntilMs = Math.max(holeSuppressUntilMs, nowMs + graceMs);
                clearHoleState();
                pendingHoleEmits = [];
            } else {
                bettingOnStreak = 0;
                bettingOffStreak = 6;
            }
            return {
                active: bettingActive,
                rawActive: bettingActive,
                barColor: bettingLastInfo.barColor,
                barFrac: bettingLastInfo.barFrac,
                confidence: bettingLastInfo.confidence,
                holePaused: bettingActive || nowMs < holeSuppressUntilMs
            };
        }

        function stepBettingPhase(rgba, w, h, nowMs, opts) {
            const cfg = getConfig ? getConfig() : createDefaultConfig('infinite');
            const tr = cfg.tracker || {};
            const graceMs = typeof tr.bettingHoleGraceMs === 'number' ? tr.bettingHoleGraceMs : 1400;
            const info = detectInfiniteBettingPhase(rgba, w, h, cfg);
            bettingLastInfo = info;

            if (info.active) {
                bettingOnStreak++;
                bettingOffStreak = 0;
                if (bettingOnStreak >= 2) {
                    bettingActive = true;
                }
            } else {
                bettingOffStreak++;
                bettingOnStreak = 0;
                if (bettingOffStreak >= 6) {
                    bettingActive = false;
                }
            }

            if (bettingActive) {
                holeSuppressUntilMs = Math.max(holeSuppressUntilMs, nowMs + graceMs);
                clearHoleState();
                pendingHoleEmits = [];
            }

            return {
                active: bettingActive,
                rawActive: info.active,
                barColor: info.barColor,
                barFrac: info.barFrac,
                confidence: info.confidence,
                holePaused: bettingActive || nowMs < holeSuppressUntilMs
            };
        }

        function doesCardMatchHole(a, b, relaxSuitOnSameRank) {
            if (!a || !b || a.color !== b.color) return false;
            const sameRank = !!(a.rank && b.rank && a.rank === b.rank);
            if (SUITS.includes(a.suit) && SUITS.includes(b.suit) && a.suit !== b.suit) {
                if (!(relaxSuitOnSameRank && sameRank && Math.min(a.suitConf || 0, b.suitConf || 0) < 0.92)) {
                    return false;
                }
            }
            if (a.rank && b.rank && a.rankConf >= 0.72 && b.rankConf >= 0.72 && a.rank !== b.rank) return false;
            return true;
        }

        function stepHole(rgba, w, h, nowMs, opts) {
            const cfg = getConfig ? getConfig() : createDefaultConfig('infinite');
            const tr = cfg.tracker || {};
            const o = opts || {};
            const model = getModel ? getModel() : null;
            const emitted = [];

            const mot = measureFastMotion(holeState.prevSubLums, rgba, w, h, { ignoreGold: true });
            holeState.prevSubLums = mot.curSubLums;

            // While PLACE YOUR BETS / LAST BETS UI is displayed, the dealer is scooping finished
            // cards into the center hole — completely pause Hole detection & emissions!
            if (bettingActive) {
                const graceMs = typeof tr.bettingHoleGraceMs === 'number' ? tr.bettingHoleGraceMs : 1400;
                holeSuppressUntilMs = Math.max(holeSuppressUntilMs, nowMs + graceMs);
                clearHoleState();
                pendingHoleEmits = [];
                return [];
            }

            const obs = detectInfiniteHoleZone(rgba, w, h, model, cfg, opts);
            const holeConfirmFrames = Math.max(1, typeof tr.holeConfirmFrames === 'number' ? tr.holeConfirmFrames : 2);
            const rawSettleMs = typeof tr.holeSettleMs === 'number' ? tr.holeSettleMs : 90;
            // Scale effective settle window with holeConfirmFrames so lowering Hole Frames speeds up lock-in immediately!
            const holeSettleMs = Math.max(25, Math.min(rawSettleMs, Math.max(25, (holeConfirmFrames - 1) * 50)));
            const rawEmptyClearMs = typeof tr.holeEmptyClearMs === 'number' ? tr.holeEmptyClearMs : 180;
            const holeEmptyClearMs = Math.max(135, Math.min(rawEmptyClearMs, 200));
            const holeCooldownMs = Math.max(500, typeof tr.holeCooldownMs === 'number' ? tr.holeCooldownMs : Math.max(1200, tr.sameCardCooldownMs || 900));
            const holeMotionLockMax = Math.max(9.0, (tr.motionMeanMax || 3.5) * 2.5);
            const holeMotionVoteMax = Math.max(18.0, (tr.motionMeanMax || 3.5) * 4.5);

            const buildHoleAggCard = () => {
                if (!holeState.bestCard) return null;
                const suitThresh = typeof tr.suitConfMin === 'number' ? tr.suitConfMin : 0.65;
                const rankThresh = typeof tr.rankConfMin === 'number' ? tr.rankConfMin : 0.50;
                const col = holeState.colorVotes.R >= holeState.colorVotes.B ? 'R' : 'B';
                const fbSuit = SUITS.includes(holeState.bestCard.rawSuitGuess) ? holeState.bestCard.rawSuitGuess : holeState.bestCard.suit;
                const fbRank = holeState.bestCard.rank || holeState.bestCard.rawRankGuess || '';
                const sv = aggregateVoteDistribution(holeState.suitVotes, fbSuit, holeState.bestCard.pipConf || holeState.bestCard.suitConf);
                const rv = aggregateVoteDistribution(holeState.rankVotes, fbRank, holeState.bestCard.rankConf);
                let suit = sv.key || col;
                if (col === 'R' && (suit === 'S' || suit === 'C' || suit === 'B')) suit = 'R';
                if (col === 'B' && (suit === 'H' || suit === 'D' || suit === 'R')) suit = 'B';
                const aggSuitConf = sv.conf || holeState.bestCard.pipConf || holeState.bestCard.suitConf || 0;
                if (SUITS.includes(suit) && aggSuitConf < suitThresh) suit = col;
                const aggRankConf = rv.conf || holeState.bestCard.rankConf || 0;
                const finalRank = (rv.key && aggRankConf >= rankThresh) ? rv.key : '';
                if (model && model.trained && !o.colorOnly && !finalRank) {
                    return null;
                }
                return Object.assign({}, holeState.bestCard, {
                    color: col,
                    suit,
                    suitConf: SUITS.includes(suit) ? aggSuitConf : (holeState.bestCard.colorConf || 0.95),
                    pipConf: aggSuitConf,
                    rank: finalRank,
                    rankConf: aggRankConf
                });
            };

            const finalizeHole = (onExit) => {
                if (!holeState.bestCard) return null;
                const bestRC = holeState.bestCard.rankConf || 0;
                const bestSC = holeState.bestCard.pipConf || holeState.bestCard.suitConf || 0;
                // Rescue fast single-frame crisp passes on exit so rapid dealer swipes never get dropped!
                const exitMinFrames = (bestRC >= 0.80 && bestSC >= 0.80)
                    ? 1
                    : Math.max(1, Math.min(2, holeConfirmFrames));
                const minFrames = onExit ? exitMinFrames : holeConfirmFrames;
                if (holeState.validFrames < minFrames) return null;
                const card = buildHoleAggCard();
                if (!card) return null;
                const sinceLastCommit = nowMs - holeState.lastCommitMs;
                // Hard physical gap: prevent sub-300ms double-triggers while allowing fast consecutive cards
                if (sinceLastCommit < 300) {
                    return null;
                }
                if (sinceLastCommit < holeCooldownMs) {
                    const prevL = holeState.lastCommitCard;
                    const clearlyDistinctCard = !!(prevL &&
                        prevL.rank && card.rank && prevL.rank !== card.rank &&
                        (prevL.rankConf || 0) >= 0.78 && (card.rankConf || 0) >= 0.78 &&
                        SUITS.includes(prevL.suit) && SUITS.includes(card.suit) && prevL.suit !== card.suit &&
                        (prevL.pipConf || prevL.suitConf || 0) >= 0.80 && (card.pipConf || card.suitConf || 0) >= 0.80);
                    const nccGate = Math.max(0.45, (tr.sameSlotNccMin || 0.60) - 0.12);
                    const sameAppearance = !clearlyDistinctCard && holeState.lastCommitColor === card.color &&
                        holeState.lastCommitHash && card.appearanceHash &&
                        nccScore(holeState.lastCommitHash, card.appearanceHash) >= nccGate;
                    const sameIdentity = prevL && doesCardMatchHole(prevL, card, true);
                    if (sameAppearance || sameIdentity) {
                        return null;
                    }
                }
                holeState.lastCommitMs = nowMs;
                holeState.lastCommitHash = card.appearanceHash;
                holeState.lastCommitColor = card.color;
                holeState.lastCommitCard = card;
                return card;
            };

            if (!obs.present) {
                holeState.diffStreak = 0;
                if (holeState.active) {
                    holeState.absentFrames++;
                    if (!holeState.emptySinceMs) holeState.emptySinceMs = nowMs;
                    if ((nowMs - holeState.emptySinceMs) >= holeEmptyClearMs && holeState.absentFrames >= 2) {
                        if (!holeState.committed && nowMs >= holeSuppressUntilMs) {
                            const c = finalizeHole(true);
                            if (c) emitted.push(c);
                        }
                        clearHoleState();
                    }
                }
            } else {
                holeState.absentFrames = 0;
                holeState.emptySinceMs = 0;

                if (!holeState.active) {
                    holeState.active = true;
                    holeState.committed = false;
                    holeState.firstSeenMs = nowMs;
                    holeState.validFrames = 0;
                    holeState.diffStreak = 0;
                    holeState.rankVotes = {};
                    holeState.suitVotes = {};
                    holeState.colorVotes = { R: 0, B: 0 };
                    holeState.bestCard = null;
                }

                // Helper to cast clean 4-suit/13-rank votes using rawSuitGuess/rawRankGuess so
                // threshold-fallback 'R'/'B' tokens NEVER split voteShare and poison 4-suit confidence!
                const castHoleVote = (cardObs, wgt) => {
                    const skinScale = (cardObs.feats && cardObs.feats.skinCount > 0) ? 0.55 : 1.0;
                    const effWgt = wgt * skinScale;
                    holeState.colorVotes[cardObs.color] = (holeState.colorVotes[cardObs.color] || 0) + effWgt;
                    const voteSuit = SUITS.includes(cardObs.rawSuitGuess) ? cardObs.rawSuitGuess : cardObs.suit;
                    const voteSuitConf = cardObs.pipConf || cardObs.suitConf || 0.7;
                    if (voteSuit) addVote(holeState.suitVotes, voteSuit, effWgt, voteSuitConf);
                    const voteRank = cardObs.rank || cardObs.rawRankGuess || '';
                    if (voteRank) addVote(holeState.rankVotes, voteRank, effWgt, cardObs.rankConf || 0.6);
                    const obsScore = effWgt * (0.5 + (cardObs.rankConf || 0) + voteSuitConf);
                    if (!holeState.bestCard || obsScore > (holeState.bestCard._qScore || 0)) {
                        holeState.bestCard = Object.assign({ _wgt: effWgt, _qScore: obsScore }, cardObs);
                    }
                };

                // Back-to-back distinct card replacement vs. same-card finger-lift refinement:
                //   (a) Uncommitted card: only flush Card 1 on genuine color/suit change (e.g. 5♠ -> 9♥).
                //       If rank changes on the SAME color & suit (e.g. finger lifts revealing Q♦ after 10♦),
                //       NEVER flush the finger-occluded frame as a separate card!
                //   (b) Committed card: if still waiting in pendingHoleEmits and the card NEVER left the Hole,
                //       upgrade the pending entry IN-PLACE on same-color/same-suit rank reveal instead of
                //       unlocking and emitting a duplicate card!
                const isCrispObs = !!(obs.card && obs.card.rank &&
                    (obs.card.rankConf || 0) >= 0.78 &&
                    (obs.card.pipConf || obs.card.suitConf || 0) >= 0.78);
                if (!holeState.committed && obs.card && holeState.bestCard && holeState.validFrames >= 1 &&
                    (mot.meanDiff <= holeMotionVoteMax || isCrispObs)) {
                    const prevB = holeState.bestCard;
                    const diffColorB = !!(obs.card.color && prevB.color && obs.card.color !== prevB.color);
                    const sameRankB = !!(obs.card.rank && prevB.rank && obs.card.rank === prevB.rank);
                    const prevSuitB = SUITS.includes(prevB.rawSuitGuess) ? prevB.rawSuitGuess : prevB.suit;
                    const curSuitB = SUITS.includes(obs.card.rawSuitGuess) ? obs.card.rawSuitGuess : obs.card.suit;
                    const diffStrongSuitB = !!(SUITS.includes(prevSuitB) && SUITS.includes(curSuitB) && prevSuitB !== curSuitB &&
                        (obs.card.pipConf || obs.card.suitConf || 0) >= 0.82 && (prevB.pipConf || prevB.suitConf || 0) >= 0.82);
                    const diffStrongRankB = !!(obs.card.rank && prevB.rank &&
                        (obs.card.rankConf || 0) >= 0.78 && (prevB.rankConf || 0) >= 0.78 &&
                        obs.card.rank !== prevB.rank);
                    if (diffColorB || (diffStrongSuitB && !sameRankB)) {
                        if (nowMs >= holeSuppressUntilMs) {
                            const flushed = finalizeHole(true);
                            if (flushed) emitted.push(flushed);
                        }
                        holeState.committed = false;
                        holeState.firstSeenMs = nowMs;
                        holeState.validFrames = 0;
                        holeState.diffStreak = 0;
                        holeState.rankVotes = {};
                        holeState.suitVotes = {};
                        holeState.colorVotes = { R: 0, B: 0 };
                        holeState.bestCard = null;
                        holeState.pendingRef = null;
                    } else if (diffStrongRankB || (sameRankB && diffStrongSuitB)) {
                        const prevHadSkinB = !!(prevB.feats && prevB.feats.skinCount > 0);
                        const curHasSkinB = !!(obs.card.feats && obs.card.feats.skinCount > 0);
                        const clearlyFullCardB = (obs.card.clarity || 0) > (prevB.clarity || 0) * 1.25 ||
                            ((obs.card.pipConf || obs.card.suitConf || 0) > (prevB.pipConf || prevB.suitConf || 0) + 0.05);
                        if ((prevHadSkinB && !curHasSkinB) || (sameRankB && diffStrongSuitB && clearlyFullCardB)) {
                            // Finger lifted or half-entered card slid fully in -> discard occluded votes & lock cleanly onto crisp card!
                            holeState.firstSeenMs = nowMs;
                            holeState.validFrames = 0;
                            holeState.diffStreak = 0;
                            holeState.rankVotes = {};
                            holeState.suitVotes = {};
                            holeState.colorVotes = { R: 0, B: 0 };
                            holeState.bestCard = null;
                        }
                    }
                } else if (holeState.committed && obs.card && holeState.lastCommitCard &&
                    (nowMs - holeState.lastCommitMs) >= 200 && (mot.meanDiff <= holeMotionVoteMax || isCrispObs)) {
                    const prevC = holeState.lastCommitCard;
                    const diffColor = !!(obs.card.color && prevC.color && obs.card.color !== prevC.color);
                    const sameRankC = !!(obs.card.rank && prevC.rank && obs.card.rank === prevC.rank);
                    const prevSuitC = SUITS.includes(prevC.rawSuitGuess) ? prevC.rawSuitGuess : prevC.suit;
                    const curSuitC = SUITS.includes(obs.card.rawSuitGuess) ? obs.card.rawSuitGuess : obs.card.suit;
                    const diffStrongSuit = !!(SUITS.includes(prevSuitC) && SUITS.includes(curSuitC) && prevSuitC !== curSuitC &&
                        (obs.card.pipConf || obs.card.suitConf || 0) >= 0.82 && (prevC.pipConf || prevC.suitConf || 0) >= 0.82);
                    const diffStrongRank = !!(obs.card.rank && prevC.rank &&
                        (obs.card.rankConf || 0) >= 0.78 && (prevC.rankConf || 0) >= 0.78 &&
                        obs.card.rank !== prevC.rank);
                    const pendingStillWaiting = !!(holeState.pendingRef && pendingHoleEmits.includes(holeState.pendingRef));
                    const prevHadSkin = !!(prevC.feats && prevC.feats.skinCount > 0);
                    const curHasSkin = !!(obs.card.feats && obs.card.feats.skinCount > 0);
                    // Same-card refinement while card NEVER left the Hole (e.g. finger lifts 10♦ -> Q♦, OR
                    // half-entered card slides fully into view Q♠ -> Q♣): NEVER emit a duplicate card!
                    const isSameCardRefinement = !diffColor && pendingStillWaiting &&
                        ((prevHadSkin && !curHasSkin) || (nowMs - holeState.lastCommitMs) < 1100 || (sameRankC && diffStrongSuit)) &&
                        ((!diffStrongSuit && diffStrongRank) || (sameRankC && diffStrongSuit));
                    const suppressPostEmitSameCardDup = !diffColor && !pendingStillWaiting &&
                        ((sameRankC && diffStrongSuit) || (prevHadSkin && !curHasSkin && !diffStrongSuit && diffStrongRank));

                    if (diffColor ||
                        (diffStrongSuit && !isSameCardRefinement && !suppressPostEmitSameCardDup) ||
                        (diffStrongRank && !isSameCardRefinement && !suppressPostEmitSameCardDup)) {
                        holeState.diffStreak++;
                        if (holeState.diffStreak >= 2) {
                            holeState.committed = false;
                            holeState.firstSeenMs = nowMs;
                            holeState.validFrames = 0;
                            holeState.diffStreak = 0;
                            holeState.rankVotes = {};
                            holeState.suitVotes = {};
                            holeState.colorVotes = { R: 0, B: 0 };
                            holeState.bestCard = null;
                            holeState.pendingRef = null;
                        }
                    } else if (isSameCardRefinement) {
                        holeState.diffStreak++;
                        if (holeState.diffStreak >= 2) {
                            // Upgrade waiting pendingHoleEmits entry in-place to the clearer finger-free card!
                            const wgt = (obs.card.clarity || 100) / (1.0 + Math.min(mot.meanDiff, 24) * 0.25);
                            holeState.rankVotes = {};
                            holeState.suitVotes = {};
                            holeState.colorVotes = { R: 0, B: 0 };
                            holeState.bestCard = null;
                            castHoleVote(obs.card, wgt);
                            const upgraded = buildHoleAggCard();
                            if (upgraded) {
                                holeState.pendingRef.card = upgraded;
                                holeState.lastCommitCard = upgraded;
                                holeState.lastCommitColor = upgraded.color;
                                if (upgraded.appearanceHash) holeState.lastCommitHash = upgraded.appearanceHash;
                            }
                            holeState.diffStreak = 0;
                        }
                    } else {
                        holeState.diffStreak = 0;
                    }
                } else {
                    holeState.diffStreak = 0;
                }

                if (obs.card && !holeState.committed && (mot.meanDiff <= holeMotionVoteMax || isCrispObs)) {
                    holeState.validFrames++;
                    const wgt = (obs.card.clarity || 100) / (1.0 + Math.min(mot.meanDiff, 24) * 0.25);
                    castHoleVote(obs.card, wgt);
                    const calmLock = (holeState.validFrames >= holeConfirmFrames && mot.meanDiff <= holeMotionLockMax);
                    const steadySlideLock = (holeState.validFrames >= holeConfirmFrames + 1 && (mot.meanDiff <= holeMotionVoteMax || isCrispObs));
                    if ((calmLock || steadySlideLock) && (nowMs - holeState.firstSeenMs) >= holeSettleMs) {
                        holeState.committed = true;
                        if (nowMs >= holeSuppressUntilMs) {
                            const c = finalizeHole(false);
                            if (c) emitted.push(c);
                        }
                    }
                } else if (obs.card && holeState.committed && holeState.diffStreak === 0 &&
                    holeState.pendingRef && pendingHoleEmits.includes(holeState.pendingRef) &&
                    (mot.meanDiff <= holeMotionVoteMax || isCrispObs)) {
                    // Progressive in-Hole refinement: while the SAME card remains resting in the Hole
                    // (e.g. dealer finishes lifting her finger or card settles 60-300ms after fast lock),
                    // continue voting & upgrade the waiting pendingHoleEmits entry in-place for sharper
                    // rank, exact 4-suit, and cleaner thumbnail at zero extra latency!
                    const prevCol = holeState.lastCommitColor;
                    if (!prevCol || obs.card.color === prevCol) {
                        const wgt = (obs.card.clarity || 100) / (1.0 + Math.min(mot.meanDiff, 24) * 0.25);
                        castHoleVote(obs.card, wgt);
                        const refined = buildHoleAggCard();
                        if (refined) {
                            holeState.pendingRef.card = refined;
                            holeState.lastCommitCard = refined;
                            if (refined.appearanceHash) holeState.lastCommitHash = refined.appearanceHash;
                        }
                    }
                }
            }

            // Dedup Hole emits against recent Player & Dealer overlay commits, or hold for holeEmitDelayMs
            // so crisp 2D overlays settle first and absorb duplicates cleanly!
            const dedupWin = tr.holeDedupWindowMs || 3800;
            const emitDelay = Math.max(400, Math.min(dedupWin, typeof tr.holeEmitDelayMs === 'number' ? tr.holeEmitDelayMs : 1300));
            recentPlayerCommits = recentPlayerCommits.filter(p => (nowMs - p.ts) <= dedupWin);
            for (const hc of emitted) {
                const pIdx = recentPlayerCommits.findIndex(p => doesCardMatchHole(p.card, hc, true));
                if (pIdx >= 0) {
                    recentPlayerCommits.splice(pIdx, 1);
                    continue;
                }
                const dupPending = pendingHoleEmits.some(ph =>
                    (nowMs - ph.ts) < holeCooldownMs && doesCardMatchHole(ph.card, hc, true)
                );
                if (dupPending) continue;
                const entry = { card: hc, ts: nowMs };
                pendingHoleEmits.push(entry);
                if (holeState.committed) holeState.pendingRef = entry;
            }

            const readyHole = [];
            const keepHole = [];
            for (const ph of pendingHoleEmits) {
                if (nowMs - ph.ts >= emitDelay) {
                    readyHole.push(ph.card);
                    recentHoleEmits.push({ card: ph.card, ts: nowMs, seenTs: ph.ts });
                } else {
                    keepHole.push(ph);
                }
            }
            pendingHoleEmits = keepHole;
            const holeMemWin = Math.max(4800, dedupWin);
            recentHoleEmits = recentHoleEmits.filter(rh => (nowMs - rh.ts) <= holeMemWin);
            return readyHole;
        }

        function isConfirmedSlotPhysicallyPresent(rgba, w, h, box, cc) {
            if (!box || box.w < 6 || box.h < 8) return false;
            const x0 = Math.max(0, Math.floor(box.x));
            const y0 = Math.max(0, Math.floor(box.y));
            const x1 = Math.min(w - 1, Math.ceil(box.x + box.w));
            const y1 = Math.min(h - 1, Math.ceil(box.y + box.h));
            const area = (x1 - x0) * (y1 - y0);
            if (area < 30) return false;
            const baseLum = typeof cc.paperLumMin === 'number' ? cc.paperLumMin : 178;
            const baseSat = typeof cc.paperSatMax === 'number' ? cc.paperSatMax : 44;
            const whiteLumCut = Math.max(110, baseLum - 58);
            const whiteSatMax = Math.max(40, baseSat + 4);
            const redMinR = typeof cc.redMinR === 'number' ? cc.redMinR : 100;
            const rednessMin = typeof cc.rednessMin === 'number' ? cc.rednessMin : 28;
            let whitePx = 0, whiteLumSum = 0, redPx = 0;
            for (let y = y0; y < y1; y++) {
                const ro = y * w;
                for (let x = x0; x < x1; x++) {
                    const i = (ro + x) * 4;
                    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                    const lum = pixelLum(r, g, b);
                    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
                    const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
                    if (lum >= whiteLumCut && (mx - mn) <= whiteSatMax) {
                        whitePx++;
                        whiteLumSum += lum;
                    } else if (!isGoldCoinOrSparkle(r, g, b) && r >= redMinR && (r - (g > b ? g : b)) >= rednessMin && lum < 215) {
                        redPx++;
                    }
                }
            }
            const whiteFrac = whitePx / area;
            if (whiteFrac < 0.24) return false;
            const meanWhite = whiteLumSum / Math.max(1, whitePx);
            const darkInkCut = Math.max(60, meanWhite - 46);
            let darkPx = 0;
            for (let y = y0; y < y1; y++) {
                const ro = y * w;
                for (let x = x0; x < x1; x++) {
                    const i = (ro + x) * 4;
                    const lum = pixelLum(rgba[i], rgba[i + 1], rgba[i + 2]);
                    if (lum <= darkInkCut) darkPx++;
                }
            }
            return ((redPx + darkPx) / area) >= 0.015;
        }

        function snapshotBoxRgba(rgba, w, h, box) {
            if (!rgba || !box || box.w < 4 || box.h < 4) return null;
            const cx0 = Math.max(0, Math.floor(box.x) - 2);
            const cy0 = Math.max(0, Math.floor(box.y) - 2);
            const cx1 = Math.min(w, Math.ceil(box.x + box.w) + 2);
            const cy1 = Math.min(h, Math.ceil(box.y + box.h) + 2);
            const cropW = Math.max(1, cx1 - cx0);
            const cropH = Math.max(1, cy1 - cy0);
            const cropRgba = new Uint8ClampedArray(cropW * cropH * 4);
            for (let ry = 0; ry < cropH; ry++) {
                const srcOff = ((cy0 + ry) * w + cx0) * 4;
                cropRgba.set(rgba.subarray(srcOff, srcOff + cropW * 4), ry * cropW * 4);
            }
            return { cropRgba, cropW, cropH };
        }

        function stepOverlayZone(zoneKey, rgba, w, h, refGameW, refGameH, nowMs, opts) {
            const cfg = getConfig ? getConfig() : createDefaultConfig('infinite');
            const tr = cfg.tracker || {};
            const model = getModel ? getModel() : null;
            const st = zoneState[zoneKey];
            const isDealerZone = (zoneKey === 'dealer');
            const emitted = [];

            const cooldownMs = tr.sameCardCooldownMs || 900;
            const nccMin = tr.sameSlotNccMin || 0.60;

            const commitOverlaySlot = (sl, cardRef, activeUsedSlotIdx, activeCardsCount) => {
                if (!sl || sl.confirmed) return;
                const suitThresh = typeof tr.suitConfMin === 'number' ? tr.suitConfMin : 0.65;
                const rankThresh = typeof tr.rankConfMin === 'number' ? tr.rankConfMin : 0.50;
                let emitSuit = sl.suit;
                if (SUITS.includes(emitSuit) && (sl.suitConf || 0) < suitThresh) emitSuit = sl.color || emitSuit;
                const emitRank = (sl.rank && (sl.rankConf || 0) >= rankThresh) ? sl.rank : '';

                // Orphaned-confirmed-slot anti-duplicate guard:
                // If an already-confirmed slot of the EXACT same card is currently UNMATCHED in st.slots
                // (e.g. Player Card #1 shifted left/down when Card #2/#3 arrived in rapid succession and
                // temporarily missed a frame), relocate that confirmed slot instead of emitting a duplicate!
                if (activeUsedSlotIdx) {
                    const cc = cfg.colorCalib || {};
                    let bestOrphanIdx = -1;
                    let bestOrphanScore = -1e9;
                    for (let oi = 0; oi < st.slots.length; oi++) {
                        if (activeUsedSlotIdx.has(oi)) continue;
                        const orp = st.slots[oi];
                        if (!orp || orp === sl || !orp.confirmed || orp.color !== sl.color) continue;
                        if (isDealerZone && sl.box.x > orp.box.x + Math.max(12, orp.box.w * 0.35)) continue;
                        const bothR = !!(orp.rank && emitRank);
                        const sameR = !!(bothR && orp.rank === emitRank);
                        if (bothR && !sameR) continue;
                        const orpFour = SUITS.includes(orp.suit);
                        const slFour = SUITS.includes(emitSuit);
                        const sameS = (orpFour && slFour && orp.suit === emitSuit);
                        const compatS = sameS || !orpFour || !slFour ||
                            (sameR && Math.min(orp.suitConf || 0, sl.suitConf || 0) < 0.90);
                        if (!compatS) continue;

                        const iouOrp = boxIoU(orp.box, sl.box);
                        const shiftedOrNear = (
                            iouOrp >= 0.08 ||
                            (sl.box.x <= orp.box.x + Math.max(14, sl.box.w * 0.40) &&
                             Math.abs(sl.box.y - orp.box.y) <= Math.max(24, sl.box.h * 1.25))
                        );
                        const orpPhysGone = !isConfirmedSlotPhysicallyPresent(rgba, w, h, orp.box, cc);
                        if (!shiftedOrNear && !orpPhysGone) continue;

                        const sc = (sameR ? 3.0 : 0) + (sameS ? 2.0 : 0.5) + iouOrp * 2.0 + (orpPhysGone ? 1.0 : 0);
                        if (sc > bestOrphanScore) {
                            bestOrphanScore = sc;
                            bestOrphanIdx = oi;
                        }
                    }
                    if (bestOrphanIdx >= 0) {
                        const orp = st.slots[bestOrphanIdx];
                        orp.box = sl.box;
                        if (sl.appearanceHash) orp.appearanceHash = sl.appearanceHash;
                        orp.lastSeenMs = nowMs;
                        orp.latestCard = cardRef || sl.latestCard || orp.latestCard;
                        activeUsedSlotIdx.add(bestOrphanIdx);
                        sl._mergedIntoOrphan = true;
                        return;
                    }
                }

                sl.confirmed = true;
                const isDup = st.recentCommitted.some(rc =>
                    (nowMs - rc.ts) < cooldownMs &&
                    rc.color === sl.color &&
                    boxIoU(rc.box, sl.box) >= 0.45 &&
                    rc.appearanceHash && sl.appearanceHash &&
                    nccScore(rc.appearanceHash, sl.appearanceHash) >= nccMin
                );
                if (isDup) return;

                const finalCard = Object.assign({}, cardRef || sl.latestCard || {}, {
                    box: sl.box,
                    color: sl.color,
                    suit: emitSuit,
                    suitConf: sl.suitConf,
                    rank: emitRank,
                    rankConf: sl.rankConf
                });
                let alreadyEmittedByHole = false;
                if (zoneKey === 'player') {
                    // FAST HOLE is exclusively the center Player barcode scanner (Dealer cards stay on the
                    // dealer's own upper felt row and never go through FAST HOLE during dealing).
                    // Scoping Hole dedup strictly to 'player' guarantees a Player 7♦ never suppresses a Dealer 7♦!
                    // Check in strict FIFO / exact-first order (recentHoleEmits are older already-emitted cards,
                    // pendingHoleEmits are newer waiting cards) so when 2 cards enter the Hole in ~2 seconds,
                    // Card #1 confirming in Player consumes its own already-emitted recentHoleEmits entry
                    // instead of stealing Card #2's pendingHoleEmits slot and duplicating Card #1!
                    const holeMemWin = Math.max(4800, tr.holeDedupWindowMs || 3800);
                    recentHoleEmits = recentHoleEmits.filter(rh => (nowMs - rh.ts) <= holeMemWin);
                    const isCausalHoleMismatch = (overlayCard, holeCard, holeSeenTs) => {
                        if (!overlayCard || !holeCard || overlayCard.color !== holeCard.color) return false;
                        const seenAge = nowMs - holeSeenTs;
                        if (seenAge < 180 || seenAge > holeMemWin) return false;
                        const bothFour = SUITS.includes(overlayCard.suit) && SUITS.includes(holeCard.suit);
                        if (!bothFour || overlayCard.suit === holeCard.suit) return true;
                        const ovUltra = (overlayCard.rankConf || 0) >= 0.92 && (overlayCard.suitConf || 0) >= 0.92;
                        const hlUltra = (holeCard.rankConf || 0) >= 0.92 && (holeCard.suitConf || 0) >= 0.92;
                        return !(ovUltra && hlUltra);
                    };
                    let rIdx = recentHoleEmits.findIndex(rh => doesCardMatchHole(finalCard, rh.card, false));
                    if (rIdx >= 0) {
                        recentHoleEmits.splice(rIdx, 1);
                        alreadyEmittedByHole = true;
                    } else {
                        let hIdx = pendingHoleEmits.findIndex(ph => doesCardMatchHole(finalCard, ph.card, false));
                        if (hIdx >= 0) {
                            // Overlay confirmed before Hole timer expired -> absorb pending Hole emit (1-to-1 paired!)
                            pendingHoleEmits.splice(hIdx, 1);
                        } else {
                            rIdx = recentHoleEmits.findIndex(rh => doesCardMatchHole(finalCard, rh.card, true));
                            if (rIdx >= 0) {
                                recentHoleEmits.splice(rIdx, 1);
                                alreadyEmittedByHole = true;
                            } else {
                                hIdx = pendingHoleEmits.findIndex(ph => doesCardMatchHole(finalCard, ph.card, true));
                                if (hIdx >= 0) {
                                    pendingHoleEmits.splice(hIdx, 1);
                                } else {
                                    // Pass 3 (Causal FIFO same-color fallback):
                                    // In Evolution Infinite, every Player overlay card passes through the center Hole
                                    // ~0.2-4.0s BEFORE appearing in Player. If one side misread the rank (e.g. Hole 6♣
                                    // vs Player 10♣), still pair 1-to-1 FIFO with the older causal Hole card so the
                                    // exact same physical card is NEVER emitted twice!
                                    rIdx = recentHoleEmits.findIndex(rh =>
                                        isCausalHoleMismatch(finalCard, rh.card, typeof rh.seenTs === 'number' ? rh.seenTs : rh.ts)
                                    );
                                    if (rIdx >= 0) {
                                        recentHoleEmits.splice(rIdx, 1);
                                        alreadyEmittedByHole = true;
                                    } else {
                                        hIdx = pendingHoleEmits.findIndex(ph => isCausalHoleMismatch(finalCard, ph.card, ph.ts));
                                        if (hIdx >= 0) {
                                            pendingHoleEmits.splice(hIdx, 1);
                                        } else {
                                            // Only record in recentPlayerCommits if NOT already paired with a Hole scan,
                                            // so a real 2nd 7♦ arriving shortly after in Hole is never falsely dropped!
                                            recentPlayerCommits.push({ card: finalCard, ts: nowMs });
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                st.recentCommitted.push({
                    box: sl.box,
                    color: sl.color,
                    appearanceHash: sl.appearanceHash,
                    ts: nowMs
                });
                if (isDealerZone && sl.box && sl.box.h >= 16) {
                    const confDealerCount = st.slots.filter(s => s.confirmed).length;
                    if (!st.virtualRow || confDealerCount <= 1) {
                        st.virtualRow = { y: sl.box.y, h: sl.box.h, leftX: sl.box.x };
                    } else {
                        st.virtualRow.y = 0.5 * (st.virtualRow.y + sl.box.y);
                        st.virtualRow.h = 0.5 * (st.virtualRow.h + sl.box.h);
                        st.virtualRow.leftX = Math.min(st.virtualRow.leftX, sl.box.x);
                    }
                }
                if (!alreadyEmittedByHole) {
                    emitted.push(finalCard);
                }
            };

            const prevSubLums = st.prevSubLums;
            const mot = measureFastMotion(prevSubLums, rgba, w, h, { ignoreGold: true });
            st.prevSubLums = mot.curSubLums;

            if (!isDealerZone) {
                const motMeanMax = tr.motionMeanMax || 3.5;
                const motBlockMax = tr.motionBlockMax || 12.0;
                if (mot.meanDiff > motMeanMax || mot.maxBlockDiff > motBlockMax) {
                    st.stableFrames = 0;
                    return { emitted, activeCards: [] };
                }
                st.stableFrames++;
                if (st.stableFrames < 2) return { emitted, activeCards: [] };
            } else {
                // Dealer overlay is crisp 2D upright UI often overlapping the dealer's moving white shirt/arm
                // on the right side of the DEALER box: gate each card on its own local stability instead of
                // letting high-contrast white sleeve movement elsewhere in the box stall stationary cards!
                if (!prevSubLums || prevSubLums.length !== mot.curSubLums.length) {
                    st.stableFrames = 0;
                    return { emitted, activeCards: [] };
                }
                if (mot.meanDiff > 55) {
                    st.stableFrames = 0;
                    return { emitted, activeCards: [] };
                }
                st.stableFrames++;
            }

            const detOpts = Object.assign({}, opts, { minInk: 24.0, minWhitePx: 60 });
            let cards = isDealerZone
                ? detectInfiniteDealerZone(rgba, w, h, refGameW, refGameH, model, cfg, detOpts)
                : detectInfinitePlayerZone(rgba, w, h, refGameW, refGameH, model, cfg, detOpts);
            // Keep unfiltered detected cards so a covered Dealer strip knows a newly-arriving card sits
            // immediately to its right even on Tick 1 while that new card is still motion-settling!
            const allDetectedCards = cards;

            if (isDealerZone && cards.length > 0) {
                // Active-round contiguous virtual Dealer row filter: once virtual Dealer Card #1 is on screen,
                // any additional card MUST sit on the exact same vertical row and touch/overlap contiguously
                // (never floating off-row or across a dark felt gap to the right like a passing physical card!).
                const confD = st.slots.filter(s => s.confirmed);
                if (confD.length > 0) {
                    let rowY = 0, rowH = 0, maxRight = 0;
                    for (const s of confD) {
                        rowY += s.box.y;
                        rowH += s.box.h;
                        const rx = s.box.x + s.box.w;
                        if (rx > maxRight) maxRight = rx;
                    }
                    rowY /= confD.length;
                    rowH /= confD.length;
                    const rowCards = cards.filter(c =>
                        Math.abs(c.box.y - rowY) <= Math.max(8, rowH * 0.20) &&
                        Math.abs(c.box.h - rowH) <= Math.max(8, rowH * 0.22) &&
                        c.box.x <= maxRight + Math.max(16, rowH * 0.42)
                    );
                    if (rowCards.length > 0) cards = rowCards;
                }
                // Tighten per-card local motion cutoff so sliding physical cards / half-animated Dealer cards
                // wait until they land completely still, while staying 100% immune to waving sleeves elsewhere!
                const cardMotMax = Math.max(4.0, (tr.motionMeanMax || 3.5) * 1.55);
                const stableCards = cards.filter(c =>
                    measureBoxSubLumDiff(prevSubLums, mot.curSubLums, w, h, c.box) <= cardMotMax
                );
                if (stableCards.length === 0) {
                    // Cards are physically present but transitioning/appearing on this tick — do not trigger emptyClear!
                    st.emptySince = 0;
                    return { emitted, activeCards: [] };
                }
                cards = stableCards;
            }

            const peerKey = (zoneKey === 'player') ? 'dealer' : 'player';
            const peerStillActive = (!bettingActive && zoneState[peerKey].slots.some(s => s.confirmed));
            const emptyClearMs = peerStillActive
                ? Math.max(1600, tr.emptyClearMs || 550)
                : (tr.emptyClearMs || 550);
            if (cards.length === 0) {
                // If any confirmed card is STILL physically sitting inside its box (e.g. a single
                // Dealer displayed card temporarily dipped below minBoxConf=0.80 due to compression/dimming),
                // do NOT treat the zone as empty or wipe st.slots mid-round!
                const cc = cfg.colorCalib || {};
                const physicallyStillThere = st.slots.some(sl =>
                    sl.confirmed && isConfirmedSlotPhysicallyPresent(rgba, w, h, sl.box, cc)
                );
                if (physicallyStillThere) {
                    st.emptySince = 0;
                    return { emitted, activeCards: [] };
                }
                if (!st.emptySince) st.emptySince = nowMs;
                else if (nowMs - st.emptySince >= emptyClearMs && st.slots.length > 0) {
                    // Fast Dealer BUST flush: if the Dealer hand suddenly vanished right after a crisp
                    // high-confidence bust card flashed for 1+ frames, emit it before wiping st.slots!
                    if (isDealerZone && st.slots.some(s => s.confirmed)) {
                        const flushRankMin = Math.max(0.75, typeof tr.rankConfMin === 'number' ? tr.rankConfMin : 0.50);
                        const flushSuitMin = Math.max(0.75, typeof tr.suitConfMin === 'number' ? tr.suitConfMin : 0.65);
                        for (const sl of st.slots) {
                            if (!sl.confirmed && sl.rank && (sl.rankConf || 0) >= flushRankMin && (sl.suitConf || 0) >= flushSuitMin) {
                                commitOverlaySlot(sl, sl.latestCard);
                            }
                        }
                    }
                    st.slots = [];
                    st.recentCommitted = [];
                    if (isDealerZone) {
                        holeSuppressUntilMs = nowMs + 2000;
                    }
                }
                return { emitted, activeCards: [] };
            }
            st.emptySince = 0;

            // Prune recentCommitted cooldown list
            st.recentCommitted = st.recentCommitted.filter(rc => (nowMs - rc.ts) <= Math.max(cooldownMs, 4000));

            // Match detected `cards` to existing persistent `st.slots`!
            // Pass 1A (CONFIRMED slots first) -> Pass 2 (CONFIRMED slot large-shift relocation) ->
            // Pass 3 (UNCONFIRMED slots only for remaining cards):
            // Matching confirmed slots strictly BEFORE unconfirmed slots guarantees that a transient
            // 1-frame flicker on a shifted/covered Card #1 can NEVER spawn an unconfirmed slot that
            // hijacks Card #1 away from its confirmed slot and re-emits a duplicate!
            const usedSlotIdx = new Set();
            const matchedSlotForCard = new Int32Array(cards.length).fill(-1);

            const dealerHasRightCard = new Uint8Array(cards.length);
            if (isDealerZone && allDetectedCards.length > 1) {
                for (let ci = 0; ci < cards.length; ci++) {
                    const c = cards[ci];
                    for (let oi = 0; oi < allDetectedCards.length; oi++) {
                        const o = allDetectedCards[oi];
                        if (o === c) continue;
                        if (o.box.x >= c.box.x + c.box.w * 0.50 &&
                            o.box.x <= c.box.x + c.box.w + Math.max(14, c.box.h * 0.30) &&
                            Math.abs(o.box.y - c.box.y) <= Math.max(10, c.box.h * 0.28)) {
                            dealerHasRightCard[ci] = 1;
                            break;
                        }
                    }
                }
            }

            // On Player overlay, detect underneath cards (e.g. Card #1 whose top-right or top edge is
            // overlapped by Card #2/#3) and unobstructed newly-dealt top-right cards of the same color,
            // so Card #1 stays locked to its confirmed slot when it shifts left/down and Card #2 never steals it!
            const playerHasOverlapCard = new Uint8Array(cards.length);
            const playerIsTopRightOverSameColor = new Uint8Array(cards.length);
            if (!isDealerZone && cards.length > 1) {
                for (let ci = 0; ci < cards.length; ci++) {
                    const c = cards[ci];
                    for (let oi = 0; oi < cards.length; oi++) {
                        if (oi === ci) continue;
                        const o = cards[oi];
                        const rightOrDiagOverlap = (
                            o.box.x > c.box.x + c.box.w * 0.14 &&
                            o.box.x < c.box.x + c.box.w * 1.15 &&
                            o.box.y < c.box.y + c.box.h * 0.55 &&
                            (o.box.y + o.box.h) > c.box.y - c.box.h * 0.30
                        );
                        const topStackOverlap = (
                            Math.abs(o.box.x - c.box.x) <= c.box.w * 0.55 &&
                            o.box.y < c.box.y - c.box.h * 0.20 &&
                            (o.box.y + o.box.h) >= c.box.y - Math.max(8, c.box.h * 0.25)
                        );
                        if (rightOrDiagOverlap || topStackOverlap) {
                            playerHasOverlapCard[ci] = 1;
                            break;
                        }
                    }
                }
                for (let ci = 0; ci < cards.length; ci++) {
                    if (playerHasOverlapCard[ci]) continue;
                    const c = cards[ci];
                    for (let oi = 0; oi < cards.length; oi++) {
                        if (oi === ci || !playerHasOverlapCard[oi]) continue;
                        const o = cards[oi];
                        if (o.color !== c.color) continue;
                        if (c.box.x > o.box.x + o.box.w * 0.14 &&
                            c.box.x < o.box.x + o.box.w * 1.25 &&
                            c.box.y < o.box.y + o.box.h * 0.35) {
                            playerIsTopRightOverSameColor[ci] = 1;
                            break;
                        }
                    }
                }
            }

            const pass1Pairs = [];
            const clippedSlotMatchFlags = new Uint8Array(cards.length);
            const dealerCoveredMatchFlags = new Uint8Array(cards.length);
            const playerCoveredMatchFlags = new Uint8Array(cards.length);
            for (let ci = 0; ci < cards.length; ci++) {
                const c = cards[ci];
                for (let si = 0; si < st.slots.length; si++) {
                    const sl = st.slots[si];
                    if (!sl.confirmed || sl.color !== c.color) continue;
                    // Confirmed Dealer cards only stay in place or shift LEFT as new cards append on the right —
                    // a newly dealt card sitting >= 35% of card width to the RIGHT of sl (even an identical 8-deck card!)
                    // can NEVER claim sl's slot!
                    if (isDealerZone && c.box.x > sl.box.x + Math.max(12, sl.box.w * 0.35)) continue;

                    const iou = boxIoU(sl.box, c.box);
                    const dxNorm = Math.abs((sl.box.x + sl.box.w * 0.5) - (c.box.x + c.box.w * 0.5)) / Math.max(1, w);
                    const dyNorm = Math.abs((sl.box.y + sl.box.h * 0.5) - (c.box.y + c.box.h * 0.5)) / Math.max(1, h);
                    const maxDxNorm = ((isDealerZone && dealerHasRightCard[ci]) || (!isDealerZone && playerHasOverlapCard[ci])) ? 0.48 : 0.34;
                    // Allow horizontal shift up to 34% (or 48% for covered Dealer/Player cards) and vertical up to 28%
                    if (iou < 0.05 && (dxNorm > maxDxNorm || dyNorm > 0.28)) continue;

                    // Detect a top-clipped or in-place occluded sub-box sitting inside an already-confirmed
                    // Player card slot (e.g. LOSE/BUST overlay clipping top of Card #1 on Normal or Split hands):
                    // lock it to the existing confirmed slot instead of spawning a phantom duplicate card!
                    const ix0 = Math.max(sl.box.x, c.box.x);
                    const iy0 = Math.max(sl.box.y, c.box.y);
                    const ix1 = Math.min(sl.box.x + sl.box.w, c.box.x + c.box.w);
                    const iy1 = Math.min(sl.box.y + sl.box.h, c.box.y + c.box.h);
                    const interArea = (ix1 > ix0 && iy1 > iy0) ? (ix1 - ix0) * (iy1 - iy0) : 0;
                    const cInsideSl = interArea / Math.max(1, c.box.w * c.box.h);
                    const sameBottomLeft = Math.abs(c.box.x - sl.box.x) <= Math.max(8, sl.box.w * 0.28) &&
                        Math.abs((c.box.y + c.box.h) - (sl.box.y + sl.box.h)) <= Math.max(8, sl.box.h * 0.24);
                    const isClippedSameSlot = (!isDealerZone && (
                        (cInsideSl >= 0.72 && sameBottomLeft && c.box.h < sl.box.h * 0.88) ||
                        (iou >= 0.76 && sameBottomLeft)
                    ));

                    // Detect an already-confirmed Dealer card whose right half was just covered by the next
                    // Dealer card (e.g. full 10♣ narrowed into a left strip when 3♠ overlaps its right half):
                    // Dealer cards NEVER reorder or appear on the left, so lock this covered strip to its
                    // existing confirmed slot even if the tight strip cut alters its rank prediction!
                    const sameRowY = Math.abs(c.box.y - sl.box.y) <= Math.max(10, sl.box.h * 0.26) &&
                        Math.abs(c.box.h - sl.box.h) <= Math.max(10, sl.box.h * 0.26);
                    const sameLeftEdge = Math.abs(c.box.x - sl.box.x) <= Math.max(10, sl.box.w * 0.30);
                    const inPlaceNarrowed = cInsideSl >= 0.70 && sameLeftEdge &&
                        c.box.w < sl.box.w * 0.95 &&
                        (c.box.x + c.box.w) <= (sl.box.x + sl.box.w + Math.max(8, sl.box.w * 0.16));
                    const shiftedLeftStrip = !!dealerHasRightCard[ci] &&
                        c.box.x <= sl.box.x + Math.max(8, sl.box.w * 0.20) &&
                        (sl.box.x - c.box.x) <= Math.max(40, sl.box.w * 1.25) &&
                        (c.box.w < sl.box.w * 0.94 || Math.abs(c.box.w - sl.box.w) <= sl.box.w * 0.30);
                    const inPlaceCoveredStrip = !!dealerHasRightCard[ci] && iou >= 0.62 && sameLeftEdge;
                    const isDealerCoveredSlot = isDealerZone && sameRowY && (
                        inPlaceNarrowed || shiftedLeftStrip || inPlaceCoveredStrip
                    );

                    // Detect an already-confirmed Player card (e.g. Card #1) that shifted left/down and now has
                    // Card #2/#3 overlapping its top-right or top edge (switching it from top-right pip to
                    // bottom-left pip): lock it to its confirmed slot so suit/rank flicker never duplicates it!
                    const sameRank = (sl.rank && c.rank && sl.rank === c.rank) ? 1 : 0;
                    const playerShiftedLeftOrDown = (
                        !isDealerZone && !!playerHasOverlapCard[ci] &&
                        c.box.x <= sl.box.x + Math.max(10, sl.box.w * 0.25) &&
                        (sl.box.x - c.box.x) <= Math.max(48, sl.box.w * 1.45) &&
                        c.box.y >= sl.box.y - Math.max(10, sl.box.h * 0.24) &&
                        c.box.y <= sl.box.y + Math.max(52, sl.box.h * 1.15)
                    );
                    const isPlayerCoveredSlot = playerShiftedLeftOrDown && (
                        sameRank === 1 ||
                        (iou >= 0.20 && Math.abs(c.box.y - sl.box.y) <= Math.max(18, sl.box.h * 0.45)) ||
                        (Math.abs(c.box.x - sl.box.x) <= Math.max(14, sl.box.w * 0.35) && c.box.y >= sl.box.y && c.box.y <= sl.box.y + Math.max(42, sl.box.h * 0.95))
                    );
                    const isSlotLocked = isClippedSameSlot || isDealerCoveredSlot || isPlayerCoveredSlot;

                    const appSim = (sl.appearanceHash && c.appearanceHash) ? nccScore(sl.appearanceHash, c.appearanceHash) : 0;
                    const diffStrongRank = (sl.rank && c.rank && sl.rankConf >= 0.78 && c.rankConf >= 0.78 && sl.rank !== c.rank);
                    if (!isSlotLocked && diffStrongRank && (iou < 0.78 || appSim < 0.75)) continue;

                    const sameSuit = (SUITS.includes(sl.suit) && SUITS.includes(c.suit) && sl.suit === c.suit) ? 1 : 0;
                    const diffStrongSuit = (SUITS.includes(sl.suit) && SUITS.includes(c.suit) &&
                                            sl.suitConf >= 0.80 && c.suitConf >= 0.80 && sl.suit !== c.suit);
                    if (!isSlotLocked && diffStrongSuit && (iou < 0.78 || appSim < 0.75)) continue;

                    // Confirmed cards only stay in place or shift LEFT/DOWN as new cards append on the right/up-right:
                    // penalize rightward/up-right steals so a newly dealt card (even an identical 8-deck card!)
                    // can NEVER steal a confirmed lower-left slot away from its shifted/covered Card #1!
                    const dealerRightJumpPen = (isDealerZone &&
                        c.box.x > sl.box.x + Math.max(10, sl.box.w * 0.32)) ? 2.8 : 0;
                    const playerTopRightStealPen = (!isDealerZone && playerIsTopRightOverSameColor[ci] &&
                        c.box.x > sl.box.x + Math.max(6, sl.box.w * 0.12) &&
                        c.box.y <= sl.box.y + Math.max(6, sl.box.h * 0.12)) ? 2.6 : 0;
                    const lockedBonus = isDealerCoveredSlot
                        ? (inPlaceNarrowed ? 4.4 : 3.6)
                        : (isPlayerCoveredSlot ? 2.8 : (isClippedSameSlot ? 1.4 : 0));
                    const score = iou * 2.2 + appSim * 1.8 + sameRank * 1.6 + sameSuit * 1.0 + lockedBonus - dxNorm * 1.5 - dyNorm * 1.5 - dealerRightJumpPen - playerTopRightStealPen;
                    if (isSlotLocked || iou >= 0.18 || appSim >= nccMin || (sameRank && dxNorm < 0.34)) {
                        pass1Pairs.push({ ci, si, score, isClippedSameSlot, isDealerCoveredSlot, isPlayerCoveredSlot });
                    }
                }
            }
            pass1Pairs.sort((a, b) => b.score - a.score);
            for (const p of pass1Pairs) {
                if (matchedSlotForCard[p.ci] >= 0 || usedSlotIdx.has(p.si)) continue;
                matchedSlotForCard[p.ci] = p.si;
                usedSlotIdx.add(p.si);
                if (p.isClippedSameSlot) clippedSlotMatchFlags[p.ci] = 1;
                if (p.isDealerCoveredSlot) dealerCoveredMatchFlags[p.ci] = 1;
                if (p.isPlayerCoveredSlot) playerCoveredMatchFlags[p.ci] = 1;
            }

            // Pass 2 (Split / Rapid Multi-Card Fanning Large-Shift Relocation Match — CONFIRMED slots):
            // Handles BOTH:
            //   - Player SPLIT: 2 confirmed center cards jump far Left ('/') & Right ('\', dimmed).
            //   - Rapid 2-card/3-card Player shift or Dealer reveal: confirmed card shifts far left/down.
            // Runs BEFORE Pass 3 (unconfirmed slots) so an unconfirmed slot can NEVER steal a confirmed card!
            if (zoneKey === 'player' || zoneKey === 'dealer') {
                const confirmedSlotsList = st.slots.filter(s => s.confirmed);
                const relocPairs = [];
                for (let ci = 0; ci < cards.length; ci++) {
                    if (matchedSlotForCard[ci] >= 0) continue;
                    const c = cards[ci];
                    const cRank = c.rank || ((c.rankConf || 0) >= 0.45 ? (c.rawRankGuess || '') : '');
                    const cSuit = SUITS.includes(c.suit) ? c.suit : ((c.pipConf || c.suitConf || 0) >= 0.55 ? (c.rawSuitGuess || c.suit) : c.suit);
                    for (let si = 0; si < st.slots.length; si++) {
                        if (usedSlotIdx.has(si)) continue;
                        const sl = st.slots[si];
                        if (!sl.confirmed || sl.color !== c.color) continue;
                        if (isDealerZone && c.box.x > sl.box.x + Math.max(12, sl.box.w * 0.35)) continue;

                        const dxNorm = Math.abs((sl.box.x + sl.box.w * 0.5) - (c.box.x + c.box.w * 0.5)) / Math.max(1, w);
                        const dyNorm = Math.abs((sl.box.y + sl.box.h * 0.5) - (c.box.y + c.box.h * 0.5)) / Math.max(1, h);
                        if (dxNorm > 0.78 || dyNorm > 0.62) continue;

                        const appSim = (sl.appearanceHash && c.appearanceHash) ? nccScore(sl.appearanceHash, c.appearanceHash) : 0;
                        const sameRank = !!(sl.rank && cRank && sl.rank === cRank);
                        const bothRanked = !!(sl.rank && cRank);
                        if (bothRanked && !sameRank) continue;

                        const slFour = SUITS.includes(sl.suit);
                        const cFour = SUITS.includes(cSuit);
                        const sameSuit = (slFour && cFour && sl.suit === cSuit);
                        const compatSuit = sameSuit || !slFour || !cFour ||
                            (sameRank && Math.min(sl.suitConf || 0, c.pipConf || c.suitConf || 0) < 0.88);
                        if (!compatSuit) continue;

                        const validReloc = sameRank ||
                            (!bothRanked && (appSim >= Math.max(0.45, nccMin - 0.15) || (sameSuit && cards.length <= confirmedSlotsList.length)));
                        if (!validReloc) continue;

                        const stealPen = (!isDealerZone && playerIsTopRightOverSameColor[ci] &&
                            c.box.x > sl.box.x + Math.max(6, sl.box.w * 0.12)) ? 2.2 : 0;
                        const score = (sameRank ? 3.0 : 0) + (sameSuit ? 2.0 : 0.6) + appSim * 1.5 - dxNorm * 0.8 - dyNorm * 0.6 - stealPen;
                        relocPairs.push({ ci, si, score });
                    }
                }
                relocPairs.sort((a, b) => b.score - a.score);
                for (const rp of relocPairs) {
                    if (matchedSlotForCard[rp.ci] >= 0 || usedSlotIdx.has(rp.si)) continue;
                    matchedSlotForCard[rp.ci] = rp.si;
                    usedSlotIdx.add(rp.si);
                }
            }

            // Detect edited video jump-cut: ALL previously confirmed slots physically disappeared AND completely incompatible cards appeared
            const confirmedSlots = st.slots.filter(s => s.confirmed);
            if (confirmedSlots.length > 0 && usedSlotIdx.size === 0 && cards.length <= confirmedSlots.length) {
                let anyColorOverlap = false;
                for (const c of cards) {
                    if (confirmedSlots.some(s => s.color === c.color)) { anyColorOverlap = true; break; }
                }
                const cc = cfg.colorCalib || {};
                const anyConfirmedStillVisible = confirmedSlots.some(sl =>
                    isConfirmedSlotPhysicallyPresent(rgba, w, h, sl.box, cc)
                );
                if (!anyColorOverlap && !anyConfirmedStillVisible) {
                    st.jumpCutTicks = (st.jumpCutTicks || 0) + 1;
                    if (st.jumpCutTicks >= 6) {
                        st.slots = [];
                        st.jumpCutTicks = 0;
                    } else {
                        return { emitted, activeCards: cards };
                    }
                } else {
                    st.jumpCutTicks = 0;
                }
            } else {
                st.jumpCutTicks = 0;
            }

            // Pass 3: Match remaining unmatched cards against UNCONFIRMED pending slots only!
            {
                const unconfPairs = [];
                for (let ci = 0; ci < cards.length; ci++) {
                    if (matchedSlotForCard[ci] >= 0) continue;
                    const c = cards[ci];
                    for (let si = 0; si < st.slots.length; si++) {
                        if (usedSlotIdx.has(si)) continue;
                        const sl = st.slots[si];
                        if (sl.confirmed || sl.color !== c.color) continue;
                        const iou = boxIoU(sl.box, c.box);
                        const dxNorm = Math.abs((sl.box.x + sl.box.w * 0.5) - (c.box.x + c.box.w * 0.5)) / Math.max(1, w);
                        const dyNorm = Math.abs((sl.box.y + sl.box.h * 0.5) - (c.box.y + c.box.h * 0.5)) / Math.max(1, h);
                        if (iou < 0.05 && (dxNorm > 0.34 || dyNorm > 0.24)) continue;
                        const appSim = (sl.appearanceHash && c.appearanceHash) ? nccScore(sl.appearanceHash, c.appearanceHash) : 0;
                        const sameRank = (sl.rank && c.rank && sl.rank === c.rank) ? 1 : 0;
                        const sameSuit = (SUITS.includes(sl.suit) && SUITS.includes(c.suit) && sl.suit === c.suit) ? 1 : 0;
                        const score = iou * 2.2 + appSim * 1.8 + sameRank * 1.6 + sameSuit * 1.0 - dxNorm * 1.5 - dyNorm * 1.5;
                        if (iou >= 0.18 || appSim >= nccMin || (sameRank && dxNorm < 0.34)) {
                            unconfPairs.push({ ci, si, score });
                        }
                    }
                }
                unconfPairs.sort((a, b) => b.score - a.score);
                for (const up of unconfPairs) {
                    if (matchedSlotForCard[up.ci] >= 0 || usedSlotIdx.has(up.si)) continue;
                    matchedSlotForCard[up.ci] = up.si;
                    usedSlotIdx.add(up.si);
                }
            }

            const needConfirmFrames = isDealerZone
                ? Math.max(1, typeof tr.dealerConfirmFrames === 'number' ? tr.dealerConfirmFrames : 2)
                : Math.max(2, tr.confirmFrames || 3);

            for (let ci = 0; ci < cards.length; ci++) {
                const c = cards[ci];
                const si = matchedSlotForCard[ci];
                if (si >= 0) {
                    const sl = st.slots[si];
                    const prevBox = sl.box;
                    const isClippedLock = !!(clippedSlotMatchFlags[ci] && sl.confirmed);
                    const isCoveredLock = !!((dealerCoveredMatchFlags[ci] || playerCoveredMatchFlags[ci]) && sl.confirmed);
                    if (isCoveredLock) {
                        // Covered Dealer strip or shifted-left/overlapped Player Card #1: track its new bounds
                        // while preserving the card's original confirmed rank & suit identity!
                        sl.box = c.box;
                        if (c.appearanceHash) sl.appearanceHash = c.appearanceHash;
                        if (sl.rank) { c.rank = sl.rank; c.rankConf = sl.rankConf; }
                        if (sl.suit) { c.suit = sl.suit; c.suitConf = sl.suitConf; }
                    } else if (!isClippedLock) {
                        sl.box = c.box;
                        if (c.appearanceHash) sl.appearanceHash = c.appearanceHash;
                    } else {
                        // Preserve full confirmed slot identity & bounds when top-left is shadowed/clipped
                        c.box = sl.box;
                        if (sl.rank) { c.rank = sl.rank; c.rankConf = sl.rankConf; }
                        if (sl.suit) { c.suit = sl.suit; c.suitConf = sl.suitConf; }
                    }
                    sl.lastSeenMs = nowMs;
                    // On an unconfirmed Dealer slot, if the card box is still actively sliding/expanding
                    // mid-animation, restart confirmation cleanly so a half-slid smudge never emits early!
                    const dealerStillSliding = isDealerZone && !sl.confirmed && prevBox && (
                        Math.abs(c.box.x - prevBox.x) > 3 ||
                        Math.abs(c.box.y - prevBox.y) > 3 ||
                        Math.abs(c.box.w - prevBox.w) > 4 ||
                        Math.abs(c.box.h - prevBox.h) > 4
                    );
                    if (dealerStillSliding) {
                        sl.seenFrames = 1;
                        sl.suitVotes = {};
                        sl.rankVotes = {};
                    } else {
                        sl.seenFrames++;
                    }
                    if (!sl.confirmed) {
                        const voteSuit = SUITS.includes(c.rawSuitGuess) ? c.rawSuitGuess : c.suit;
                        const voteSuitConf = c.pipConf || c.suitConf || 0.7;
                        const voteRank = c.rank || c.rawRankGuess || '';
                        if (voteSuit) addVote(sl.suitVotes, voteSuit, 1.0, voteSuitConf);
                        if (voteRank) addVote(sl.rankVotes, voteRank, 1.0, c.rankConf || 0.6);
                        const sv = aggregateVoteDistribution(sl.suitVotes, voteSuit, voteSuitConf);
                        const rv = aggregateVoteDistribution(sl.rankVotes, voteRank, c.rankConf);
                        sl.suit = sv.key || voteSuit;
                        sl.suitConf = sv.conf || voteSuitConf;
                        sl.rank = rv.key || voteRank;
                        sl.rankConf = rv.conf || c.rankConf;
                        if (isDealerZone) {
                            const snap = snapshotBoxRgba(rgba, w, h, c.box);
                            if (snap) Object.assign(c, snap);
                        }
                    }
                    sl.latestCard = c;

                    const isOffLearnedDealerRow = isDealerZone && !sl.confirmed && confirmedSlots.length === 0 && st.virtualRow && (
                        Math.abs(c.box.y - st.virtualRow.y) > Math.max(10, st.virtualRow.h * 0.22) ||
                        Math.abs(c.box.h - st.virtualRow.h) > Math.max(10, st.virtualRow.h * 0.24) ||
                        (cards.length === 1 && c.box.x > st.virtualRow.leftX + Math.max(28, st.virtualRow.h * 0.80))
                    );
                    const slotNeedConfirm = isOffLearnedDealerRow ? Math.max(needConfirmFrames, 8) : needConfirmFrames;
                    if (!sl.confirmed && sl.seenFrames >= slotNeedConfirm) {
                        commitOverlaySlot(sl, c, usedSlotIdx, cards.length);
                    }
                } else {
                    const suitVotes = {};
                    const rankVotes = {};
                    const voteSuit = SUITS.includes(c.rawSuitGuess) ? c.rawSuitGuess : c.suit;
                    const voteSuitConf = c.pipConf || c.suitConf || 0.7;
                    const voteRank = c.rank || c.rawRankGuess || '';
                    if (voteSuit) addVote(suitVotes, voteSuit, 1.0, voteSuitConf);
                    if (voteRank) addVote(rankVotes, voteRank, 1.0, c.rankConf || 0.6);
                    if (isDealerZone) {
                        const snap = snapshotBoxRgba(rgba, w, h, c.box);
                        if (snap) Object.assign(c, snap);
                    }
                    const newSlot = {
                        box: c.box,
                        color: c.color,
                        suit: voteSuit,
                        suitConf: voteSuitConf,
                        rank: voteRank,
                        rankConf: c.rankConf || 0,
                        suitVotes,
                        rankVotes,
                        appearanceHash: c.appearanceHash,
                        firstSeenMs: nowMs,
                        lastSeenMs: nowMs,
                        seenFrames: 1,
                        confirmed: false,
                        latestCard: c
                    };
                    st.slots.push(newSlot);
                    if (needConfirmFrames <= 1) {
                        commitOverlaySlot(newSlot, c, usedSlotIdx, cards.length);
                    }
                }
            }

            // Drop merged orphan duplicates and unconfirmed ephemeral noise slots that disappeared for > 350ms
            st.slots = st.slots.filter(sl => !sl._mergedIntoOrphan && (sl.confirmed || (nowMs - sl.lastSeenMs) <= 350));

            return { emitted, activeCards: cards };
        }

        return {
            stepHole,
            stepOverlayZone,
            stepBettingPhase,
            setBettingPhase,
            isBettingActive: () => bettingActive,
            isHolePaused: (nowMs) => bettingActive || (typeof nowMs === 'number' && nowMs < holeSuppressUntilMs),
            reset
        };
    }

    function createClassicSeatTracker(getConfig, getModel) {
        const zones = {
            dealerFelt: {
                slots: [],
                settledSolid: null,
                settledW: 0,
                settledH: 0,
                settledCount: 0,
                peakSolid: 0,
                collecting: false,
                bgRgba: null,
                prevSubLums: null,
                quietFrames: 0,
                emptyTicks: 0
            },
            playerArc: {
                slots: [],
                settledSolid: null,
                settledW: 0,
                settledH: 0,
                settledCount: 0,
                peakSolid: 0,
                collecting: false,
                bgRgba: null,
                prevSubLums: null,
                quietFrames: 0,
                emptyTicks: 0
            }
        };

        function reset(keepBg) {
            for (const k of ['dealerFelt', 'playerArc']) {
                const bg = keepBg ? zones[k].bgRgba : null;
                zones[k] = {
                    slots: [],
                    settledSolid: null,
                    settledW: 0,
                    settledH: 0,
                    settledCount: 0,
                    peakSolid: 0,
                    collecting: false,
                    bgRgba: bg,
                    prevSubLums: null,
                    quietFrames: 0,
                    emptyTicks: 0
                };
            }
        }

        function setEmptyFeltBg(zoneKey, rgba) {
            if (zones[zoneKey] && rgba) {
                zones[zoneKey].bgRgba = new Uint8ClampedArray(rgba);
                zones[zoneKey].settledSolid = null;
                zones[zoneKey].slots = [];
            }
        }

        function stepZone(zoneKey, rgba, w, h, refGameW, refGameH, nowMs, opts) {
            const cfg = getConfig ? getConfig() : createDefaultConfig('classic');
            const tr = cfg.tracker || {};
            const model = getModel ? getModel() : null;
            const st = zones[zoneKey];
            const isDealer = (zoneKey === 'dealerFelt');
            const emitted = [];

            const mot = measureFastMotion(st.prevSubLums, rgba, w, h, { ignoreGold: true });
            st.prevSubLums = mot.curSubLums;

            if (mot.meanDiff > (tr.motionMeanMax || 2.8) || mot.maxBlockDiff > (tr.motionBlockMax || 10.5)) {
                st.quietFrames = 0;
                return { emitted, cleared: false };
            }
            st.quietFrames++;
            const needFrames = Math.max(2, tr.confirmFrames || 3);
            if (st.quietFrames < needFrames) {
                return { emitted, cleared: false };
            }

            const { solid, solidCount } = buildClassicFeltSolidMask(rgba, w, h, st.bgRgba, cfg);
            const minPresent = Math.max(85, Math.round(w * h * 0.0022));

            if (solidCount < minPresent) {
                st.emptyTicks++;
                if (!st.bgRgba || st.bgRgba.length !== rgba.length) {
                    st.bgRgba = new Uint8ClampedArray(rgba);
                }
                if (st.emptyTicks >= (tr.emptyQuietTicks || 4)) {
                    const hadCards = st.slots.length > 0 || st.settledSolid !== null;
                    st.slots = [];
                    st.settledSolid = null;
                    st.settledCount = 0;
                    st.peakSolid = 0;
                    st.collecting = false;
                    return { emitted, cleared: hadCards };
                }
                return { emitted, cleared: false };
            }
            st.emptyTicks = 0;

            if (isDealer && st.peakSolid >= 280 && solidCount < st.peakSolid * 0.62) {
                st.collecting = true;
            }
            if (st.collecting || (!isDealer && zones.dealerFelt.collecting)) {
                return { emitted, cleared: false };
            }

            // Pixel-conservation check when previous settled mask exists:
            // If cards were merely straightened, nudged, or swept, vanished pixels balance new pixels -> update mask silently!
            let candidateMask = solid;
            if (st.settledSolid && st.settledW === w && st.settledH === h) {
                const prev = st.settledSolid;
                let newArea = 0, vanishedArea = 0;
                const newMask = new Uint8Array(w * h);
                for (let y = 1; y < h - 1; y++) {
                    const rOff = y * w;
                    for (let x = 1; x < w - 1; x++) {
                        const p = rOff + x;
                        if (solid[p]) {
                            const was = prev[p] || prev[p - 1] || prev[p + 1] || prev[p - w] || prev[p + w];
                            if (!was) { newMask[p] = 1; newArea++; }
                        } else if (prev[p]) {
                            const still = solid[p] || solid[p - 1] || solid[p + 1] || solid[p - w] || solid[p + w];
                            if (!still) vanishedArea++;
                        }
                    }
                }
                const minNewGain = Math.max(80, Math.round(w * h * (isDealer ? 0.0055 : 0.0018)));
                const consRatio = tr.conservationRatio || 0.40;
                if (vanishedArea >= Math.max(70, newArea * consRatio)) {
                    // Rearranged or busted seat collected -> relocate existing slots silently, never emit!
                    if (st.quietFrames >= needFrames + 2) {
                        st.settledSolid = solid;
                        st.settledCount = solidCount;
                    }
                    return { emitted, cleared: false };
                }
                if (newArea < minNewGain || (solidCount - st.settledCount) < minNewGain * 0.75) {
                    return { emitted, cleared: false };
                }
                // Dilate genuinely new regions by 3px into current solid mask so full card corner is readable
                const intNew = sharedScratch.i32('cst_inew', (w + 1) * (h + 1));
                buildIntegralU8(newMask, w, h, intNew);
                candidateMask = new Uint8Array(w * h);
                for (let y = 2; y < h - 2; y++) {
                    for (let x = 2; x < w - 2; x++) {
                        if (solid[y * w + x] && rectSumIntegral(intNew, w, h, x - 3, y - 3, x + 3, y + 3) >= 4) {
                            candidateMask[y * w + x] = 1;
                        }
                    }
                }
            }

            const detCards = detectClassicFeltZone(rgba, w, h, refGameW, refGameH, candidateMask, model, cfg,
                Object.assign({ isDealerFelt: isDealer }, opts));

            const nccMin = tr.sameSlotNccMin || 0.58;
            const iouMin = tr.sameSlotIoUMin || 0.32;
            const cooldownMs = tr.sameCardCooldownMs || 1100;

            for (const c of detCards) {
                // Dedup against all already-confirmed slots in this round!
                const dup = st.slots.some(sl => {
                    const iou = boxIoU(sl.box, c.box);
                    const appSim = (sl.appearanceHash && c.appearanceHash) ? nccScore(sl.appearanceHash, c.appearanceHash) : 0;
                    const sameSeat = sl.seatEstimate === c.seatEstimate;
                    if (iou >= iouMin && sl.color === c.color && (appSim >= nccMin || (sl.rank && sl.rank === c.rank))) {
                        return true;
                    }
                    if (sameSeat && (nowMs - sl.ts) < cooldownMs && sl.color === c.color && appSim >= nccMin + 0.08) {
                        return true;
                    }
                    return false;
                });
                if (dup) continue;

                st.slots.push({
                    box: c.box,
                    color: c.color,
                    suit: c.suit,
                    rank: c.rank,
                    seatEstimate: c.seatEstimate,
                    appearanceHash: c.appearanceHash,
                    ts: nowMs
                });
                emitted.push(c);
            }

            if (emitted.length > 0 || !st.settledSolid) {
                st.settledSolid = solid;
                st.settledW = w;
                st.settledH = h;
                st.settledCount = solidCount;
                if (solidCount > st.peakSolid) st.peakSolid = solidCount;
            }

            return { emitted, cleared: false };
        }

        return { stepZone, reset, setEmptyFeltBg, getBg: (k) => zones[k] ? zones[k].bgRgba : null };
    }

    // -----------------------------------------------------------------------
    // 8. Browser Live Screen-Capture Playback & Pixel-Readback Bridge
    //    Handles Brave/Chromium Flatpak autoplay user-gesture blocking,
    //    visible <video controls> playback, and automatic MediaStreamTrackProcessor
    //    + VideoFrame.copyTo() fallback when GPU drawImage(video) reads black!
    // -----------------------------------------------------------------------
    function createLiveFrameBridge() {
        if (typeof document === 'undefined') return null;

        const probeCanvas = document.createElement('canvas');
        probeCanvas.width = 32;
        probeCanvas.height = 18;
        const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });

        const fallbackCanvas = document.createElement('canvas');
        const fallbackCtx = fallbackCanvas.getContext('2d', { willReadFrequently: true });

        let activeStream = null;
        let activeVideo = null;
        let trackReader = null;
        let pumpRunning = false;
        let fallbackActive = false;
        let fallbackHasNonBlack = false;
        let fallbackMode = 'video'; // 'video' | 'track-draw' | 'track-copy' | 'image-capture'
        let lastMaxLuma = 0;
        let lastVideoNonBlackAt = 0;
        let startedAtMs = 0;
        let playBlocked = false;
        let lastPlayError = '';
        let copyBuf = null;
        let copyImgData = null;
        let onFrameCb = null;
        let lastTrackFrameMs = 0;
        let lastTrackDrawMs = 0;
        let lastNonBlackProbeMs = 0;
        let trackFrameCount = 0;
        let imageCaptureObj = null;
        let imageCaptureBusy = false;
        const nowFn = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

        function probeDrawableNonBlack(drawable) {
            try {
                probeCtx.clearRect(0, 0, 32, 18);
                probeCtx.drawImage(drawable, 0, 0, 32, 18);
                const d = probeCtx.getImageData(0, 0, 32, 18).data;
                let mx = 0;
                for (let i = 0; i < d.length; i += 4) {
                    if (d[i] > mx) mx = d[i];
                    if (d[i + 1] > mx) mx = d[i + 1];
                    if (d[i + 2] > mx) mx = d[i + 2];
                    if (mx >= 8) break;
                }
                lastMaxLuma = mx;
                return mx >= 8;
            } catch (_) {
                return false;
            }
        }

        function unpackVideoFrameToImageData(vf, buf, layout, outRgba) {
            const w = vf.codedWidth || vf.displayWidth;
            const h = vf.codedHeight || vf.displayHeight;
            const fmt = vf.format;
            if (!layout || layout.length === 0) return false;

            if (fmt === 'RGBA' || fmt === 'RGBX') {
                const off0 = layout[0].offset, st0 = layout[0].stride;
                for (let y = 0; y < h; y++) {
                    const src = off0 + y * st0;
                    const dst = y * w * 4;
                    for (let x = 0; x < w; x++) {
                        const s = src + x * 4, d = dst + x * 4;
                        outRgba[d] = buf[s]; outRgba[d + 1] = buf[s + 1]; outRgba[d + 2] = buf[s + 2]; outRgba[d + 3] = 255;
                    }
                }
                return true;
            }
            if (fmt === 'BGRA' || fmt === 'BGRX') {
                const off0 = layout[0].offset, st0 = layout[0].stride;
                for (let y = 0; y < h; y++) {
                    const src = off0 + y * st0;
                    const dst = y * w * 4;
                    for (let x = 0; x < w; x++) {
                        const s = src + x * 4, d = dst + x * 4;
                        outRgba[d] = buf[s + 2]; outRgba[d + 1] = buf[s + 1]; outRgba[d + 2] = buf[s]; outRgba[d + 3] = 255;
                    }
                }
                return true;
            }
            if ((fmt === 'I420' || fmt === 'I420A') && layout.length >= 3) {
                const yOff = layout[0].offset, ySt = layout[0].stride;
                const uOff = layout[1].offset, uSt = layout[1].stride;
                const vOff = layout[2].offset, vSt = layout[2].stride;
                for (let y = 0; y < h; y++) {
                    const yRow = yOff + y * ySt;
                    const uvRow = (y >> 1);
                    const uRow = uOff + uvRow * uSt;
                    const vRow = vOff + uvRow * vSt;
                    const dRow = y * w * 4;
                    for (let x = 0; x < w; x++) {
                        const Y = buf[yRow + x] - 16;
                        const U = buf[uRow + (x >> 1)] - 128;
                        const V = buf[vRow + (x >> 1)] - 128;
                        const c = 1.164383 * Y;
                        const r = c + 1.596027 * V;
                        const g = c - 0.391762 * U - 0.812968 * V;
                        const b = c + 2.017232 * U;
                        const d = dRow + x * 4;
                        outRgba[d] = r < 0 ? 0 : (r > 255 ? 255 : r);
                        outRgba[d + 1] = g < 0 ? 0 : (g > 255 ? 255 : g);
                        outRgba[d + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
                        outRgba[d + 3] = 255;
                    }
                }
                return true;
            }
            if (fmt === 'NV12' && layout.length >= 2) {
                const yOff = layout[0].offset, ySt = layout[0].stride;
                const uvOff = layout[1].offset, uvSt = layout[1].stride;
                for (let y = 0; y < h; y++) {
                    const yRow = yOff + y * ySt;
                    const uvRow = uvOff + (y >> 1) * uvSt;
                    const dRow = y * w * 4;
                    for (let x = 0; x < w; x++) {
                        const Y = buf[yRow + x] - 16;
                        const uvIdx = uvRow + ((x >> 1) << 1);
                        const U = buf[uvIdx] - 128;
                        const V = buf[uvIdx + 1] - 128;
                        const c = 1.164383 * Y;
                        const r = c + 1.596027 * V;
                        const g = c - 0.391762 * U - 0.812968 * V;
                        const b = c + 2.017232 * U;
                        const d = dRow + x * 4;
                        outRgba[d] = r < 0 ? 0 : (r > 255 ? 255 : r);
                        outRgba[d + 1] = g < 0 ? 0 : (g > 255 ? 255 : g);
                        outRgba[d + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
                        outRgba[d + 3] = 255;
                    }
                }
                return true;
            }
            return false;
        }

        async function startTrackProcessorFallback(preferTrackOnly) {
            if (pumpRunning || !activeStream) return;
            const [track] = activeStream.getVideoTracks();
            if (!track || track.readyState !== 'live') return;

            if (typeof MediaStreamTrackProcessor === 'function') {
                pumpRunning = true;
                fallbackActive = true;
                let useCopyTo = false;
                let initialBlackCount = 0;
                const minFrameIntervalMs = 28; // ~35 FPS cap (matches 30 FPS Dealer path, drops excess 60/144Hz frames cleanly)
                try {
                    const proc = new MediaStreamTrackProcessor({ track });
                    trackReader = proc.readable.getReader();
                    while (pumpRunning) {
                        const { value: vf, done } = await trackReader.read();
                        if (done || !vf) break;
                        try {
                            const now = nowFn();
                            lastTrackFrameMs = now;
                            // Close intermediate high-refresh frames immediately (0ms) once verified live
                            if (fallbackHasNonBlack && (now - lastTrackDrawMs) < minFrameIntervalMs) {
                                continue;
                            }
                            const fw = vf.displayWidth || vf.codedWidth;
                            const fh = vf.displayHeight || vf.codedHeight;
                            if (fw > 0 && fh > 0) {
                                if (fallbackCanvas.width !== fw || fallbackCanvas.height !== fh) {
                                    fallbackCanvas.width = fw;
                                    fallbackCanvas.height = fh;
                                    copyImgData = fallbackCtx.createImageData(fw, fh);
                                }
                                let frameReady = false;
                                if (!useCopyTo) {
                                    fallbackCtx.drawImage(vf, 0, 0, fw, fh);
                                    const needProbe = !fallbackHasNonBlack || (now - lastNonBlackProbeMs) >= 1500;
                                    if (!needProbe) {
                                        frameReady = true;
                                    } else {
                                        lastNonBlackProbeMs = now;
                                        if (probeDrawableNonBlack(fallbackCanvas)) {
                                            fallbackHasNonBlack = true;
                                            fallbackMode = 'track-draw';
                                            frameReady = true;
                                        } else if (!fallbackHasNonBlack) {
                                            initialBlackCount++;
                                            if (initialBlackCount >= 1) useCopyTo = true;
                                        } else {
                                            // Already verified track-draw works; allow transient dark scene frame
                                            frameReady = true;
                                        }
                                    }
                                }
                                if (useCopyTo && typeof vf.copyTo === 'function' && typeof vf.allocationSize === 'function') {
                                    const need = vf.allocationSize();
                                    if (!copyBuf || copyBuf.length < need) copyBuf = new Uint8Array(need);
                                    const layout = await vf.copyTo(copyBuf);
                                    const cw = vf.codedWidth || fw;
                                    const ch = vf.codedHeight || fh;
                                    if (fallbackCanvas.width !== cw || fallbackCanvas.height !== ch) {
                                        fallbackCanvas.width = cw;
                                        fallbackCanvas.height = ch;
                                        copyImgData = fallbackCtx.createImageData(cw, ch);
                                    }
                                    if (unpackVideoFrameToImageData(vf, copyBuf, layout, copyImgData.data)) {
                                        fallbackCtx.putImageData(copyImgData, 0, 0);
                                        const needProbe = !fallbackHasNonBlack || (now - lastNonBlackProbeMs) >= 1500;
                                        if (!needProbe) {
                                            frameReady = true;
                                        } else {
                                            lastNonBlackProbeMs = now;
                                            if (probeDrawableNonBlack(fallbackCanvas)) {
                                                fallbackHasNonBlack = true;
                                                fallbackMode = 'track-copy:' + (vf.format || 'raw');
                                                frameReady = true;
                                            }
                                        }
                                    }
                                }
                                if (frameReady) {
                                    lastTrackDrawMs = now;
                                    trackFrameCount++;
                                    if (onFrameCb) {
                                        try { onFrameCb(now); } catch (_) {}
                                    }
                                }
                            }
                        } finally {
                            vf.close();
                        }
                    }
                } catch (_) {
                    // Track closed or unsupported format
                } finally {
                    pumpRunning = false;
                }
                return;
            }

            if (preferTrackOnly) return;

            // Secondary fallback: ImageCapture.grabFrame() (also pumpable from Worker heartbeat!)
            if (typeof ImageCapture === 'function') {
                pumpRunning = true;
                fallbackActive = true;
                try {
                    imageCaptureObj = new ImageCapture(track);
                    while (pumpRunning && track.readyState === 'live') {
                        await grabImageCaptureFrame(nowFn());
                        await new Promise(r => setTimeout(r, 45));
                    }
                } finally {
                    imageCaptureObj = null;
                    pumpRunning = false;
                }
            }
        }

        async function grabImageCaptureFrame(nowMs) {
            if (imageCaptureBusy || !activeStream || typeof ImageCapture !== 'function') return false;
            const [track] = activeStream.getVideoTracks();
            if (!track || track.readyState !== 'live') return false;
            if (!imageCaptureObj) {
                try { imageCaptureObj = new ImageCapture(track); } catch (_) { return false; }
            }
            imageCaptureBusy = true;
            try {
                const bmp = await imageCaptureObj.grabFrame();
                if (bmp && bmp.width > 0 && bmp.height > 0) {
                    if (fallbackCanvas.width !== bmp.width || fallbackCanvas.height !== bmp.height) {
                        fallbackCanvas.width = bmp.width;
                        fallbackCanvas.height = bmp.height;
                    }
                    fallbackCtx.drawImage(bmp, 0, 0);
                    if (bmp.close) bmp.close();
                    lastTrackFrameMs = nowMs;
                    lastTrackDrawMs = nowMs;
                    trackFrameCount++;
                    if (!fallbackHasNonBlack || (nowMs - lastNonBlackProbeMs) >= 1500) {
                        lastNonBlackProbeMs = nowMs;
                        if (probeDrawableNonBlack(fallbackCanvas)) {
                            fallbackActive = true;
                            fallbackHasNonBlack = true;
                            fallbackMode = 'image-capture';
                        }
                    }
                    return fallbackHasNonBlack;
                }
            } catch (_) {
            } finally {
                imageCaptureBusy = false;
            }
            return false;
        }

        // Driven by unthrottled Web Worker heartbeat on browsers without MediaStreamTrackProcessor
        // when the tab is hidden/minimized (so ImageCapture keeps delivering fresh frames!)
        function pumpFromHeartbeat(nowMs) {
            if (!activeStream) return;
            if (typeof MediaStreamTrackProcessor === 'function') {
                if (!pumpRunning) startTrackProcessorFallback(true);
                return;
            }
            const hidden = (typeof document !== 'undefined' && document.hidden);
            if ((hidden || fallbackActive) && !imageCaptureBusy && (nowMs - lastTrackDrawMs) >= 35) {
                grabImageCaptureFrame(nowMs).then((ok) => {
                    if (ok && onFrameCb) {
                        try { onFrameCb(nowFn()); } catch (_) {}
                    }
                });
            }
        }

        function stopFallback() {
            pumpRunning = false;
            fallbackActive = false;
            fallbackHasNonBlack = false;
            fallbackMode = 'video';
            imageCaptureObj = null;
            imageCaptureBusy = false;
            lastTrackFrameMs = 0;
            lastTrackDrawMs = 0;
            lastNonBlackProbeMs = 0;
            trackFrameCount = 0;
            if (trackReader) {
                try { trackReader.cancel(); } catch (_) {}
                trackReader = null;
            }
        }

        function attach(stream, videoEl) {
            stopFallback();
            activeStream = stream || null;
            activeVideo = videoEl || null;
            startedAtMs = nowFn();
            lastVideoNonBlackAt = 0;
            lastMaxLuma = 0;
            playBlocked = false;
            lastPlayError = '';
            // Proactively start MediaStreamTrackProcessor on live display streams so frame capture
            // runs directly from the MediaStreamTrack (immune to hidden/minimized/occluded <video> freezing!)
            if (activeStream && typeof MediaStreamTrackProcessor === 'function') {
                startTrackProcessorFallback(true);
            }
        }

        function setOnFrame(cb) {
            onFrameCb = typeof cb === 'function' ? cb : null;
        }

        async function tryPlay(videoEl) {
            const v = videoEl || activeVideo;
            if (!v) return false;
            try {
                v.muted = true;
                v.defaultMuted = true;
                await v.play();
                playBlocked = false;
                lastPlayError = '';
                return true;
            } catch (err) {
                playBlocked = true;
                lastPlayError = (err && err.name ? `${err.name}: ${err.message || ''}` : String(err));
                console.warn('[BJScanner] video.play() requires user gesture:', lastPlayError);
                return false;
            }
        }

        function checkHealth(nowMs) {
            if (!activeVideo && !activeStream) return { isBlack: false, playBlocked: false };
            // If MediaStreamTrackProcessor / ImageCapture is actively delivering live non-black frames,
            // keep capture healthy EVEN IF Chrome auto-paused the hidden <video> element in a minimized/background tab!
            if (fallbackActive && fallbackHasNonBlack && fallbackCanvas.width > 0) {
                const trackStalled = (lastTrackFrameMs > 0 && (nowMs - lastTrackFrameMs) > 2800);
                return { isBlack: false, playBlocked: false, mode: fallbackMode, trackStalled };
            }
            if (!activeVideo) return { isBlack: false, playBlocked: false };
            if (!activeVideo.paused && playBlocked) {
                playBlocked = false;
                lastPlayError = '';
            }
            if (activeVideo.paused) {
                playBlocked = true;
                return { isBlack: true, playBlocked: true, mode: 'paused', trackStalled: false };
            }
            if (activeVideo.videoWidth > 0 && activeVideo.videoHeight > 0 && activeVideo.readyState >= 2) {
                if (probeDrawableNonBlack(activeVideo)) {
                    lastVideoNonBlackAt = nowMs;
                    fallbackMode = 'video';
                    return { isBlack: false, playBlocked: false, mode: 'video', trackStalled: false };
                }
                // Video is playing with valid dimensions, yet drawImage(video) returned black -> engage TrackProcessor/copyTo fallback!
                if (activeStream && !pumpRunning && (nowMs - startedAtMs) >= 600) {
                    startTrackProcessorFallback(false);
                }
                return {
                    isBlack: (nowMs - startedAtMs) >= 900 && (nowMs - lastVideoNonBlackAt) >= 900,
                    playBlocked: false,
                    mode: pumpRunning ? 'probing-fallback' : 'video-black',
                    trackStalled: false
                };
            }
            return {
                isBlack: (nowMs - startedAtMs) >= 1600,
                playBlocked: activeVideo.paused,
                mode: 'waiting',
                trackStalled: false
            };
        }

        function getDrawable() {
            if (fallbackActive && fallbackHasNonBlack && fallbackCanvas.width > 0 && fallbackCanvas.height > 0) {
                return { el: fallbackCanvas, w: fallbackCanvas.width, h: fallbackCanvas.height, mode: fallbackMode };
            }
            if (activeVideo && activeVideo.videoWidth > 0 && activeVideo.videoHeight > 0) {
                return { el: activeVideo, w: activeVideo.videoWidth, h: activeVideo.videoHeight, mode: 'video' };
            }
            return null;
        }

        function getDiagnostics() {
            const v = activeVideo;
            const tracks = activeStream ? activeStream.getVideoTracks() : [];
            const tr = tracks[0] || null;
            const usingTrack = !!(fallbackActive && fallbackHasNonBlack && fallbackCanvas.width > 0);
            const now = nowFn();
            const trackStalled = !!(usingTrack && lastTrackFrameMs > 0 && (now - lastTrackFrameMs) > 2800);
            return {
                width: usingTrack ? fallbackCanvas.width : (v ? (v.videoWidth || fallbackCanvas.width || 0) : 0),
                height: usingTrack ? fallbackCanvas.height : (v ? (v.videoHeight || fallbackCanvas.height || 0) : 0),
                paused: usingTrack ? false : (v ? !!v.paused : true),
                readyState: v ? v.readyState : 0,
                playBlocked: usingTrack ? false : playBlocked,
                lastPlayError,
                trackState: tr ? tr.readyState : 'none',
                trackMuted: tr ? !!tr.muted : false,
                mode: usingTrack ? fallbackMode : (v && !v.paused ? 'video' : 'paused'),
                bgSafe: usingTrack,
                trackStalled,
                trackFrameCount,
                lastTrackFrameMs,
                lastMaxLuma
            };
        }

        return {
            attach,
            setOnFrame,
            pumpFromHeartbeat,
            tryPlay,
            checkHealth,
            getDrawable,
            getDiagnostics,
            stop: () => {
                stopFallback();
                activeStream = null;
                activeVideo = null;
                playBlocked = false;
                lastPlayError = '';
            }
        };
    }

    return {
        RANKS,
        SUITS,
        SUIT_GLYPHS,
        RANK_W,
        RANK_H,
        SUIT_N,
        RANK_FEAT_DIM,
        SUIT_FEAT_DIM,
        VALID_FEAT_DIM,
        CANONICAL_SUITS,
        createDefaultConfig,
        mergeConfig,
        createScratchPool,
        buildIntegralU8,
        rectSumIntegral,
        measureFastMotion,
        isGoldCoinOrSparkle,
        isTableFeltColor,
        isDealerFingerSkin,
        hasPhysicalCardBarcode,
        normalizeVec,
        l2Normalize,
        nccScore,
        boxIoU,
        cropResizeStretch,
        cropResizePreserveAspect,
        extractCardFeatures,
        classifySuitCanonical,
        hydrateModel,
        classifyCardFeatures,
        trainScannerModel,
        detectInfiniteDealerZone,
        detectInfinitePlayerZone,
        detectInfiniteHoleZone,
        detectInfiniteBettingPhase,
        buildClassicFeltSolidMask,
        estimateClassicCardAngle,
        detectClassicFeltZone,
        createInfiniteSlotTracker,
        createClassicSeatTracker,
        createLiveFrameBridge
    };
});
