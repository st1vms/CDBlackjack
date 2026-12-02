#!/usr/bin/env node
// tests/test_scanner.js — Automated Verification Suite for Scanner Vision, ML Models, Anti-Duplicate Trackers & Server Persistence
'use strict';

const assert = require('assert');
const http = require('http');
const M = require('../static/scanner_model.js');
const ScannerPkg = require('../static/scanner.js');

// 5x7 crisp bitmap font for all single-char glyphs + '1'+'0' for '10'
const GLYPH_5X7 = {
    'A': [
        '01110',
        '10001',
        '10001',
        '11111',
        '10001',
        '10001',
        '10001'
    ],
    '2': [
        '01110',
        '10001',
        '00001',
        '00110',
        '01000',
        '10000',
        '11111'
    ],
    '3': [
        '11110',
        '00001',
        '00001',
        '01110',
        '00001',
        '00001',
        '11110'
    ],
    '4': [
        '10010',
        '10010',
        '10010',
        '11111',
        '00010',
        '00010',
        '00010'
    ],
    '5': [
        '11111',
        '10000',
        '11110',
        '00001',
        '00001',
        '10001',
        '01110'
    ],
    '6': [
        '01110',
        '10000',
        '10000',
        '11110',
        '10001',
        '10001',
        '01110'
    ],
    '7': [
        '11111',
        '00001',
        '00010',
        '00100',
        '01000',
        '01000',
        '01000'
    ],
    '8': [
        '01110',
        '10001',
        '10001',
        '01110',
        '10001',
        '10001',
        '01110'
    ],
    '9': [
        '01110',
        '10001',
        '10001',
        '01111',
        '00001',
        '00001',
        '01110'
    ],
    '1': [
        '010',
        '110',
        '010',
        '010',
        '010',
        '010',
        '111'
    ],
    '0': [
        '01110',
        '10001',
        '10001',
        '10001',
        '10001',
        '10001',
        '01110'
    ],
    'J': [
        '00111',
        '00010',
        '00010',
        '00010',
        '10010',
        '10010',
        '01100'
    ],
    'Q': [
        '01110',
        '10001',
        '10001',
        '10001',
        '10101',
        '10010',
        '01101'
    ],
    'K': [
        '10001',
        '10010',
        '10100',
        '11000',
        '10100',
        '10010',
        '10001'
    ]
};

function createRgba(w, h, bg) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
        out[i * 4] = bg[0];
        out[i * 4 + 1] = bg[1];
        out[i * 4 + 2] = bg[2];
        out[i * 4 + 3] = 255;
    }
    return out;
}

function fillRect(rgba, w, h, x0, y0, rw, rh, col) {
    const sx = Math.max(0, Math.round(x0)), sy = Math.max(0, Math.round(y0));
    const ex = Math.min(w, Math.round(x0 + rw)), ey = Math.min(h, Math.round(y0 + rh));
    for (let y = sy; y < ey; y++) {
        for (let x = sx; x < ex; x++) {
            const i = (y * w + x) * 4;
            rgba[i] = col[0]; rgba[i + 1] = col[1]; rgba[i + 2] = col[2]; rgba[i + 3] = 255;
        }
    }
}

function stampRank(rgba, w, h, x0, y0, rank, scale, col) {
    const drawBmp = (bmp, ox, oy) => {
        for (let r = 0; r < bmp.length; r++) {
            const row = bmp[r];
            for (let c = 0; c < row.length; c++) {
                if (row[c] === '1') {
                    fillRect(rgba, w, h, ox + c * scale, oy + r * scale, scale, scale, col);
                }
            }
        }
    };
    if (rank === '10') {
        drawBmp(GLYPH_5X7['1'], x0, y0);
        drawBmp(GLYPH_5X7['0'], x0 + 4 * scale, y0);
    } else {
        drawBmp(GLYPH_5X7[rank], x0, y0);
    }
}

function stampSuitPip(rgba, w, h, cx, cy, radius, suit, col) {
    const r0 = Math.ceil(radius);
    for (let dy = -r0; dy <= r0; dy++) {
        for (let dx = -r0; dx <= r0; dx++) {
            const nx = dx / radius;
            const ny = dy / radius;
            const ax = Math.abs(nx);
            let hit = false;
            if (suit === 'D') {
                hit = Math.pow(ax, 0.92) + Math.pow(Math.abs(ny), 0.92) <= 0.95;
            } else if (suit === 'H') {
                const ldx = ax - 0.46, ldy = ny + 0.44;
                if (ldx * ldx + ldy * ldy <= 0.25) hit = true;
                else if (ny >= -0.35 && ny <= 0.96) {
                    const t = (0.96 - ny) / 1.31;
                    if (!(ny < -0.22 && ax < 0.16 * (-0.22 - ny) / 0.13)) {
                        hit = ax <= 0.94 * Math.pow(Math.max(0, t), 0.88);
                    }
                }
            } else if (suit === 'S') {
                if (ny >= 0.40 && ny <= 0.96) {
                    const st = (ny - 0.40) / 0.56;
                    if (ax <= 0.14 + 0.24 * st * st) hit = true;
                }
                const ldx = ax - 0.45, ldy = ny - 0.22;
                if (ldx * ldx + ldy * ldy <= 0.21 && ny <= 0.62) hit = true;
                if (ny >= -0.96 && ny <= 0.22) {
                    const t = (ny + 0.96) / 1.18;
                    if (ax <= 0.90 * Math.pow(Math.max(0, t), 0.88)) hit = true;
                }
            } else if (suit === 'C') {
                if (nx * nx + (ny + 0.55) * (ny + 0.55) <= 0.12) hit = true;
                if ((ax - 0.52) * (ax - 0.52) + (ny - 0.14) * (ny - 0.14) <= 0.185) hit = true;
                if (ax <= 0.20 && ny >= -0.32 && ny <= 0.36) hit = true;
                if (ny >= 0.32 && ny <= 0.96) {
                    const st = (ny - 0.32) / 0.64;
                    if (ax <= 0.13 + 0.22 * st * st) hit = true;
                }
            }
            if (hit) {
                const px = Math.round(cx + dx), py = Math.round(cy + dy);
                if (px >= 0 && px < w && py >= 0 && py < h) {
                    const i = (py * w + px) * 4;
                    rgba[i] = col[0]; rgba[i + 1] = col[1]; rgba[i + 2] = col[2]; rgba[i + 3] = 255;
                }
            }
        }
    }
}

// Render Infinite 2D Overlay Card into a target scene at (cx0, cy0, cw, ch)
function drawInfiniteCard(rgba, w, h, x0, y0, cw, ch, rank, suit, paperLum) {
    const pLum = paperLum || 242;
    fillRect(rgba, w, h, x0, y0, cw, ch, [pLum, pLum, pLum + 2]);
    const isRed = (suit === 'H' || suit === 'D');
    const ink = isRed ? [215, 34, 42] : [24, 27, 33];
    stampRank(rgba, w, h, x0 + 4, y0 + 4, rank, 2, ink);
    // Top-right upright suit pip on Infinite 2D overlay
    stampSuitPip(rgba, w, h, x0 + cw * 0.72, y0 + 11, 6.2, suit, ink);
}

// Render Classic Physical Card (rank top-left, suit pip directly below rank, optionally rotated!)
function renderClassicRotatedCardScene(w, h, cx, cy, cw, ch, rank, suit, angleDeg) {
    const tmpW = cw + 24, tmpH = ch + 24;
    const cardBuf = createRgba(tmpW, tmpH, [26, 98, 56]); // green felt
    fillRect(cardBuf, tmpW, tmpH, 12, 12, cw, ch, [238, 240, 242]);
    const isRed = (suit === 'H' || suit === 'D');
    const ink = isRed ? [210, 34, 42] : [22, 25, 31];
    stampRank(cardBuf, tmpW, tmpH, 16, 16, rank, 2, ink);
    stampSuitPip(cardBuf, tmpW, tmpH, 22, 40, 6.2, suit, ink);

    const scene = createRgba(w, h, [26, 98, 56]);
    const rad = (angleDeg * Math.PI) / 180;
    const cosA = Math.cos(rad), sinA = Math.sin(rad);
    let bx0 = w, by0 = h, bx1 = 0, by1 = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const dx = x - cx, dy = y - cy;
            const sx = tmpW * 0.5 + dx * cosA + dy * sinA;
            const sy = tmpH * 0.5 - dx * sinA + dy * cosA;
            if (sx >= 0 && sx <= tmpW - 1 && sy >= 0 && sy <= tmpH - 1) {
                const ix = Math.floor(sx), iy = Math.floor(sy);
                const ix1 = Math.min(tmpW - 1, ix + 1), iy1 = Math.min(tmpH - 1, iy + 1);
                const fx = sx - ix, fy = sy - iy;
                const i00 = (iy * tmpW + ix) * 4, i10 = (iy * tmpW + ix1) * 4;
                const i01 = (iy1 * tmpW + ix) * 4, i11 = (iy1 * tmpW + ix1) * 4;
                const di = (y * w + x) * 4;
                for (let c = 0; c < 3; c++) {
                    scene[di + c] = Math.round(
                        (cardBuf[i00 + c] * (1 - fx) + cardBuf[i10 + c] * fx) * (1 - fy) +
                        (cardBuf[i01 + c] * (1 - fx) + cardBuf[i11 + c] * fx) * fy
                    );
                }
                if (scene[di] > 180 && scene[di + 1] > 180) {
                    if (x < bx0) bx0 = x;
                    if (x > bx1) bx1 = x;
                    if (y < by0) by0 = y;
                    if (y > by1) by1 = y;
                }
            }
        }
    }
    return { scene, box: { x: bx0, y: by0, w: bx1 - bx0 + 1, h: by1 - by0 + 1 } };
}

function testExportsAndFeatureExtraction() {
    assert.strictEqual(ScannerPkg.RANKS.length, 13, '13 ranks exported');
    assert.strictEqual(ScannerPkg.SUITS.length, 4, '4 suits exported');

    const w = 80, h = 80;
    const scene = createRgba(w, h, [20, 26, 34]);
    drawInfiniteCard(scene, w, h, 10, 10, 46, 54, '10', 'H', 242);
    const feats = M.extractCardFeatures(scene, w, h, { x: 10, y: 10, w: 46, h: 54 }, { zoneKey: 'player' });
    assert(feats, 'extractCardFeatures succeeded on 10♥');
    assert.strictEqual(feats.color, 'R', '10♥ detected as Red');
    assert.strictEqual(feats.rankBlobCount, 2, '10♥ detected as 2-blob rank ("1" + "0")');
    assert(feats.suitBox !== null, '10♥ suit pip localized');
    console.log('  [PASS] Feature extraction & topological rank/suit localization (10♥ 2-blob)');
}

function testSeparateInfiniteAndClassicModelTraining() {
    // 1. Build Infinite training dataset (all 13 ranks x 4 suits x 2 jitter variants + negatives)
    const infCfg = M.createDefaultConfig('infinite');
    const infSamples = [];
    let idCounter = 1;

    for (const r of M.RANKS) {
        for (const s of M.SUITS) {
            for (let v = 0; v < 2; v++) {
                const scene = createRgba(90, 90, [18, 22, 30]);
                const cw = 44 + v * 3, ch = 52 + v * 3;
                drawInfiniteCard(scene, 90, 90, 12 + v, 10 + v, cw, ch, r, s, 238 + v * 4);
                const f = M.extractCardFeatures(scene, 90, 90, { x: 12 + v, y: 10 + v, w: cw, h: ch }, { config: infCfg, zoneKey: 'player' });
                assert(f, `Infinite sample extraction for ${r}${s}`);
                infSamples.push({
                    id: `inf_${idCounter++}`,
                    isNegative: false,
                    rank: r,
                    suit: s,
                    zone: 'player',
                    rank20x24: f.rank20x24,
                    suit16x16: f.suit16x16,
                    rankFeat: f.rankFeat,
                    suitFeat: f.suitFeat,
                    validFeat: f.validFeat
                });
            }
        }
    }
    // Add Infinite NOT_A_CARD negatives (score badge / WIN banner / noise)
    for (let n = 0; n < 16; n++) {
        const scene = createRgba(80, 60, [30, 35, 42]);
        // Grey/green badge with no enclosed card paper + glyph structure
        fillRect(scene, 80, 60, 8, 12, 54, 24, [150 + (n % 3) * 15, 165, 155]);
        fillRect(scene, 80, 60, 18, 18, 30, 3, [40, 50, 45]);
        const f = M.extractCardFeatures(scene, 80, 60, { x: 8, y: 12, w: 54, h: 24 }, {
            config: infCfg, zoneKey: 'player', forceExtract: true
        });
        infSamples.push({
            id: `inf_neg_${n}`,
            isNegative: true,
            rank: '',
            suit: '',
            zone: 'player',
            validFeat: f.validFeat
        });
    }

    const t0 = Date.now();
    const rawInfModel = M.trainScannerModel(infSamples, { modelType: 'infinite', preset: 'fast', seed: 101 });
    const infTrainMs = Date.now() - t0;
    assert(rawInfModel.trained, 'Infinite model marked trained');
    assert.strictEqual(rawInfModel.modelType, 'infinite');

    // Verify JSON persistence round-trip
    const hydratedInf = M.hydrateModel(JSON.parse(JSON.stringify(rawInfModel)));

    // Evaluate on unseen shifted Infinite test cards across all 52 cards!
    let infRankOk = 0, infSuitOk = 0;
    for (const r of M.RANKS) {
        for (const s of M.SUITS) {
            const scene = createRgba(96, 96, [20, 24, 32]);
            drawInfiniteCard(scene, 96, 96, 15, 14, 46, 55, r, s, 236);
            const f = M.extractCardFeatures(scene, 96, 96, { x: 15, y: 14, w: 46, h: 55 }, { config: infCfg, zoneKey: 'player' });
            const pred = M.classifyCardFeatures(f, hydratedInf, infCfg, {});
            assert(!pred.rejected, `Real card ${r}${s} must not be rejected`);
            if (pred.rank === r) infRankOk++;
            if (pred.suit === s) infSuitOk++;
        }
    }
    assert(infRankOk >= 50, `Expected >=50/52 Infinite rank accuracy, got ${infRankOk}/52`);
    assert(infSuitOk >= 50, `Expected >=50/52 Infinite suit accuracy, got ${infSuitOk}/52`);
    console.log(`  [PASS] Infinite Model trained in ${infTrainMs}ms -> Unseen 52-card accuracy: Rank ${infRankOk}/52, Suit ${infSuitOk}/52`);

    // 2. Build Classic 7-Seat training dataset (rotated physical cards on green felt, independent model!)
    const clsCfg = M.createDefaultConfig('classic');
    const clsSamples = [];
    const trainAngles = [-20, 0, 20];
    for (const r of M.RANKS) {
        for (const s of M.SUITS) {
            for (const ang of trainAngles) {
                const { scene, box } = renderClassicRotatedCardScene(120, 130, 60, 65, 44, 60, r, s, ang);
                const f = M.extractCardFeatures(scene, 120, 130, box, {
                    config: clsCfg,
                    modelType: 'classic',
                    zoneKey: 'seat',
                    deskewAngle: (ang * Math.PI) / 180
                });
                assert(f, `Classic rotated sample extraction for ${r}${s} @ ${ang}deg`);
                clsSamples.push({
                    id: `cls_${idCounter++}`,
                    isNegative: false,
                    rank: r,
                    suit: s,
                    zone: 'seat',
                    rank20x24: f.rank20x24,
                    suit16x16: f.suit16x16,
                    rankFeat: f.rankFeat,
                    suitFeat: f.suitFeat,
                    validFeat: f.validFeat
                });
            }
        }
    }

    const rawClsModel = M.trainScannerModel(clsSamples, { modelType: 'classic', preset: 'fast', seed: 202 });
    const hydratedCls = M.hydrateModel(JSON.parse(JSON.stringify(rawClsModel)));
    assert.strictEqual(hydratedCls.modelType, 'classic');

    // Evaluate Classic model at an unseen intermediate seat angle (+12 deg) across all 52 cards!
    let clsRankOk = 0, clsSuitOk = 0;
    for (const r of M.RANKS) {
        for (const s of M.SUITS) {
            const ang = 12;
            const { scene, box } = renderClassicRotatedCardScene(120, 130, 60, 65, 44, 60, r, s, ang);
            const f = M.extractCardFeatures(scene, 120, 130, box, {
                config: clsCfg,
                modelType: 'classic',
                zoneKey: 'seat',
                deskewAngle: (ang * Math.PI) / 180
            });
            const pred = M.classifyCardFeatures(f, hydratedCls, clsCfg, {});
            if (pred.rank === r) clsRankOk++;
            if (pred.suit === s) clsSuitOk++;
        }
    }
    assert(clsRankOk >= 49, `Expected >=49/52 Classic tilted rank accuracy, got ${clsRankOk}/52`);
    assert(clsSuitOk >= 49, `Expected >=49/52 Classic tilted suit accuracy, got ${clsSuitOk}/52`);
    console.log(`  [PASS] Classic 7-Seat Model (tilted +12°) -> Unseen 52-card accuracy: Rank ${clsRankOk}/52, Suit ${clsSuitOk}/52`);

    return { infCfg, hydratedInf, clsCfg, hydratedCls };
}

function testAntiDuplicateTrackersAndLatency(ctx) {
    const { infCfg, hydratedInf, clsCfg, hydratedCls } = ctx;

    // --- A. Infinite Slot Tracker Stress Test (Hole + Overlay + Badge Occlusion + Fan Shift) ---
    const infTracker = M.createInfiniteSlotTracker(() => infCfg, () => hydratedInf);
    const emitted = [];
    const zw = 220, zh = 160;
    const hw = 90, hh = 90;

    let nowMs = 1000;
    const stepSim = (playerScene, holeScene, frames) => {
        for (let f = 0; f < frames; f++) {
            nowMs += 70;
            for (const hc of infTracker.stepHole(holeScene, hw, hh, nowMs, {})) {
                emitted.push({ src: 'hole', rank: hc.rank, suit: hc.suit });
            }
            const res = infTracker.stepOverlayZone('player', playerScene, zw, zh, 800, 560, nowMs, {});
            for (const c of res.emitted) {
                emitted.push({ src: 'player', rank: c.rank, suit: c.suit });
            }
        }
    };

    const emptyPlayer = createRgba(zw, zh, [22, 32, 28]);
    const emptyHole = createRgba(hw, hh, [22, 32, 28]);

    // 1. Card 1 (K♠) slides over Hole AND appears on Player overlay -> MUST emit ONLY ONCE!
    const holeKS = createRgba(hw, hh, [22, 32, 28]);
    drawInfiniteCard(holeKS, hw, hh, 18, 16, 46, 54, 'K', 'S', 240);
    const player1 = createRgba(zw, zh, [22, 32, 28]);
    drawInfiniteCard(player1, zw, zh, 40, 70, 46, 54, 'K', 'S', 240);
    stepSim(player1, holeKS, 6);
    stepSim(player1, emptyHole, 4);

    // 2. Card 2 (6♥) added in staircase next to K♠ -> MUST emit ONLY 6♥ (not K♠ again!)
    const player2 = createRgba(zw, zh, [22, 32, 28]);
    drawInfiniteCard(player2, zw, zh, 40, 70, 46, 54, 'K', 'S', 210); // dimmed bottom card!
    drawInfiniteCard(player2, zw, zh, 62, 50, 46, 54, '6', 'H', 242);
    stepSim(player2, emptyHole, 6);

    // 3. Dark badge temporarily occludes K♠ for 5 frames, then disappears -> ZERO duplicate emissions!
    const playerOccluded = new Uint8ClampedArray(player2);
    fillRect(playerOccluded, zw, zh, 36, 68, 25, 58, [25, 30, 35]);
    stepSim(playerOccluded, emptyHole, 5);
    stepSim(player2, emptyHole, 5);

    // 4. Hit Card 3 (10♦) while existing stack shifts 3px left -> MUST emit ONLY 10♦!
    const player3 = createRgba(zw, zh, [22, 32, 28]);
    drawInfiniteCard(player3, zw, zh, 37, 70, 46, 54, 'K', 'S', 210);
    drawInfiniteCard(player3, zw, zh, 59, 50, 46, 54, '6', 'H', 212);
    drawInfiniteCard(player3, zw, zh, 82, 30, 46, 54, '10', 'D', 242);
    stepSim(player3, emptyHole, 6);

    // Wait past Hole dedup window to verify pendingHoleEmits was cleanly absorbed!
    stepSim(emptyPlayer, emptyHole, 55);

    assert.strictEqual(emitted.length, 3, `Expected exactly 3 Infinite cards (0 duplicates), got ${emitted.length}: ${JSON.stringify(emitted)}`);
    assert.deepStrictEqual(
        emitted.map(e => `${e.rank}${e.suit}`),
        ['KS', '6H', '10D'],
        'Exact K♠, 6♥, 10♦ sequence with zero Hole/Overlay duplicates'
    );
    console.log('  [PASS] Infinite Slot Tracker stress test: 3/3 exact cards (KS, 6H, 10D), 0 duplicates across Hole+Overlay+Occlusion+Shift');

    // --- B. Classic 7-Seat Tracker Stress Test (Deal + Nudge/Rearrange + Hit + Sweep) + Latency ---
    const clsTracker = M.createClassicSeatTracker(() => clsCfg, () => hydratedCls);
    const clsEmitted = [];
    const fw = 360, fh = 130;
    const feltEmpty = createRgba(fw, fh, [26, 98, 56]);

    let cMs = 5000;
    let totalFrameTimeMs = 0;
    let totalFrames = 0;

    const stepClassic = (scene, frames) => {
        for (let i = 0; i < frames; i++) {
            cMs += 70;
            const tStart = process.hrtime.bigint();
            const r = clsTracker.stepZone('playerArc', scene, fw, fh, 720, 540, cMs, {});
            totalFrameTimeMs += Number(process.hrtime.bigint() - tStart) / 1e6;
            totalFrames++;
            for (const c of r.emitted) clsEmitted.push(`${c.rank}${c.suit}`);
        }
    };

    stepClassic(feltEmpty, 6); // Establish empty felt

    const stampClassicSeatCard = (buf, x0, y0, rank, suit) => {
        fillRect(buf, fw, fh, x0, y0, 44, 60, [238, 240, 242]);
        const ink = (suit === 'H' || suit === 'D') ? [210, 34, 42] : [22, 25, 31];
        stampRank(buf, fw, fh, x0 + 4, y0 + 4, rank, 2, ink);
        stampSuitPip(buf, fw, fh, x0 + 10, y0 + 28, 6.2, suit, ink);
    };

    // Deal A♣ on Seat 4 (center, 0 deg)
    const felt1 = createRgba(fw, fh, [26, 98, 56]);
    stampClassicSeatCard(felt1, 160, 38, 'A', 'C');
    stepClassic(felt1, 6);

    // Dealer nudges A♣ by 4px right (pixel conservation: vanished ~= new -> MUST NOT re-emit!)
    const felt1Nudged = createRgba(fw, fh, [26, 98, 56]);
    stampClassicSeatCard(felt1Nudged, 164, 38, 'A', 'C');
    stepClassic(felt1Nudged, 8);

    // Deal second seat card Q♦ on Seat 4/3 (upright 0 deg zone)
    const felt2 = new Uint8ClampedArray(felt1Nudged);
    stampClassicSeatCard(felt2, 214, 38, 'Q', 'D');
    stepClassic(felt2, 6);

    // Sweep table clean
    stepClassic(feltEmpty, 6);

    const avgMs = totalFrameTimeMs / Math.max(1, totalFrames);
    assert.deepStrictEqual(clsEmitted, ['AC', 'QD'], `Expected ['AC', 'QD'] with 0 nudge duplicates, got ${JSON.stringify(clsEmitted)}`);
    assert(avgMs < 3.0, `Expected <3.0ms per Classic frame, got ${avgMs.toFixed(3)}ms`);
    console.log(`  [PASS] Classic 7-Seat Tracker stress test: ['AC', 'QD'], 0 nudge duplicates, avg latency ${avgMs.toFixed(3)} ms/frame`);
}

function httpReq(baseUrl, method, path, body, contentType) {
    return new Promise((resolve, reject) => {
        const u = new URL(path, baseUrl);
        const req = http.request({
            hostname: u.hostname,
            port: u.port,
            path: u.pathname + u.search,
            method,
            headers: body ? {
                'Content-Type': contentType || 'application/json',
                'Content-Length': Buffer.byteLength(body)
            } : {}
        }, (res) => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                resolve({
                    status: res.statusCode,
                    headers: res.headers,
                    body: Buffer.concat(chunks)
                });
            });
        });
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
    });
}

async function testServerPersistence(serverUrl) {
    // 1. Static Trainer Studio & Dashboard HTML
    const trHtml = await httpReq(serverUrl, 'GET', '/trainer.html');
    assert.strictEqual(trHtml.status, 200, '/trainer.html served with 200');
    assert(trHtml.body.toString().includes('Scanner Trainer Studio'), 'trainer.html title present');

    const idxHtml = await httpReq(serverUrl, 'GET', '/');
    assert.strictEqual(idxHtml.status, 200, '/ served with 200');
    assert(idxHtml.body.toString().includes('scanner_model.js'), 'index.html loads scanner_model.js');

    // 2. Path traversal / invalid model security checks
    const badMod = await httpReq(serverUrl, 'GET', '/api/scanner/evil_model/config');
    assert.strictEqual(badMod.status, 400, 'Invalid model name rejected with 400');

    const badPatch = await httpReq(serverUrl, 'PUT', '/api/scanner/infinite/patches/..%2Fhack.png', Buffer.from('x'), 'image/png');
    assert(badPatch.status === 400 || badPatch.status === 404, 'Path traversal rejected');

    // 3. Isolated Infinite vs Classic persistence round-trip
    const infCfg = M.createDefaultConfig('infinite');
    infCfg.colorCalib.paperLumMin = 191;
    const clsCfg = M.createDefaultConfig('classic');
    clsCfg.colorCalib.paperLumMin = 183;

    await httpReq(serverUrl, 'PUT', '/api/scanner/infinite/config', JSON.stringify(infCfg));
    await httpReq(serverUrl, 'PUT', '/api/scanner/classic/config', JSON.stringify(clsCfg));

    const gotInfCfg = JSON.parse((await httpReq(serverUrl, 'GET', '/api/scanner/infinite/config')).body.toString());
    const gotClsCfg = JSON.parse((await httpReq(serverUrl, 'GET', '/api/scanner/classic/config')).body.toString());
    assert.strictEqual(gotInfCfg.colorCalib.paperLumMin, 191, 'Infinite config persisted independently');
    assert.strictEqual(gotClsCfg.colorCalib.paperLumMin, 183, 'Classic config persisted independently');

    // 4. Patch upload, Inbox append/read/clear, Dataset & Model round-trip
    const fakePng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const pUp = await httpReq(serverUrl, 'PUT', '/api/scanner/infinite/patches/test_patch_1.png', fakePng, 'image/png');
    assert.strictEqual(pUp.status, 200);
    const pGet = await httpReq(serverUrl, 'GET', '/api/scanner/infinite/patches/test_patch_1.png');
    assert.strictEqual(pGet.status, 200);
    assert(pGet.body.equals(fakePng), 'Binary PNG patch round-tripped identically');

    await httpReq(serverUrl, 'POST', '/api/scanner/infinite/inbox', JSON.stringify({ id: 'inb_1', rank: 'K', suit: 'S' }));
    await httpReq(serverUrl, 'POST', '/api/scanner/infinite/inbox', JSON.stringify({ id: 'inb_2', isNegative: true }));
    const inbList = JSON.parse((await httpReq(serverUrl, 'GET', '/api/scanner/infinite/inbox')).body.toString());
    assert.strictEqual(inbList.length, 2, '2 NDJSON inbox items retrieved');

    const summary = JSON.parse((await httpReq(serverUrl, 'GET', '/api/scanner/models')).body.toString());
    assert.strictEqual(summary.infinite.inboxCount, 2);
    assert.strictEqual(summary.classic.inboxCount, 0, 'Classic inbox strictly isolated from Infinite');

    // Clean up test files so workspace starts spotless
    await httpReq(serverUrl, 'DELETE', '/api/scanner/infinite/patches/test_patch_1.png');
    await httpReq(serverUrl, 'DELETE', '/api/scanner/infinite/inbox');
    console.log('  [PASS] Live HTTP persistence API, binary patch storage, inbox NDJSON, and model isolation verified');
}

function testBettingPhaseHoleSuppression(ctx) {
    const { infCfg, hydratedInf } = ctx;
    const bw = 180, bh = 72;

    const makeBetsFrame = (barRgb, fillFrac, withText) => {
        // Warm dealer skin + brown wood background (realistic Evolution studio)
        const buf = createRgba(bw, bh, [118, 86, 66]);
        fillRect(buf, bw, bh, 48, 8, 84, 58, [196, 148, 128]); // dealer skin/chest
        if (withText) {
            // Bright white "PLACE YOUR BETS" text strokes above bar
            for (let k = 0; k < 12; k++) {
                fillRect(buf, bw, bh, 32 + k * 10, 14, 6, 8, [242, 244, 246]);
            }
        }
        if (barRgb && fillFrac > 0) {
            const barX0 = 16, barW = 148, barY = 38, barH = 6;
            const fillW = Math.round(barW * fillFrac);
            // Dark grey track across full bar width
            fillRect(buf, bw, bh, barX0, barY, barW, barH, [64, 66, 70]);
            // Colored progress bar fill on left
            fillRect(buf, bw, bh, barX0, barY, fillW, barH, barRgb);
            // Centered white countdown digit crossing the bar (e.g. "5")
            fillRect(buf, bw, bh, 86, 33, 8, 14, [248, 248, 250]);
        }
        return buf;
    };

    // 1. Positive checks: Green (80%), Yellow/Gold ("5", 46%), Red ("LAST BETS", 14%)
    const greenRes = M.detectInfiniteBettingPhase(makeBetsFrame([62, 206, 74], 0.80, true), bw, bh, infCfg);
    assert.strictEqual(greenRes.active, true, `Green PLACE YOUR BETS bar must trigger: ${JSON.stringify(greenRes)}`);
    assert.strictEqual(greenRes.barColor, 'green');

    const yellowRes = M.detectInfiniteBettingPhase(makeBetsFrame([218, 198, 52], 0.46, true), bw, bh, infCfg);
    assert.strictEqual(yellowRes.active, true, `Yellow PLACE YOUR BETS bar must trigger: ${JSON.stringify(yellowRes)}`);
    assert.strictEqual(yellowRes.barColor, 'yellow');

    const redRes = M.detectInfiniteBettingPhase(makeBetsFrame([225, 52, 46], 0.14, true), bw, bh, infCfg);
    assert.strictEqual(redRes.active, true, `Red LAST BETS low-fill bar must trigger: ${JSON.stringify(redRes)}`);
    assert.strictEqual(redRes.barColor, 'red');

    // 1b. Exact user-reported edge case: WIDE bets box (320x96), thin 4px bar at countdown "2" (~10% yellow fill)
    //     and "1" (~5% red fill) where the semi-transparent dark track sits directly over bright pale dealer arms!
    {
        const ww = 320, wh = 96;
        const makeWideArmScene = (barRgb, fillFrac) => {
            const buf = createRgba(ww, wh, [105, 76, 56]);
            // Bright pale moving dealer arms & chest directly behind the semi-transparent bar track!
            fillRect(buf, ww, wh, 40, 6, 240, 86, [215, 172, 150]);
            // White "PLACE YOUR BETS" text above bar
            for (let k = 0; k < 14; k++) {
                fillRect(buf, ww, wh, 72 + k * 12, 26, 7, 11, [242, 242, 244]);
            }
            if (barRgb && fillFrac > 0) {
                const bx0 = 42, bSpan = 205, by = 60, bH = 4;
                // Semi-transparent black track (alpha 0.45 over bright skin -> RGB ~(118, 95, 83), warm tint!)
                for (let y = by; y < by + bH; y++) {
                    for (let x = bx0; x < bx0 + bSpan; x++) {
                        const i = (y * ww + x) * 4;
                        buf[i] = Math.round(buf[i] * 0.56);
                        buf[i + 1] = Math.round(buf[i + 1] * 0.56);
                        buf[i + 2] = Math.round(buf[i + 2] * 0.56);
                    }
                }
                fillRect(buf, ww, wh, bx0, by, Math.round(bSpan * fillFrac), bH, barRgb);
                // Small white countdown digit "2"
                fillRect(buf, ww, wh, 141, 56, 7, 10, [246, 246, 248]);
            }
            return buf;
        };
        const cd2 = M.detectInfiniteBettingPhase(makeWideArmScene([198, 184, 58], 0.11), ww, wh, infCfg);
        assert.strictEqual(cd2.active, true, `Wide box countdown "2" over pale dealer arms must stay locked: ${JSON.stringify(cd2)}`);
        const cd1 = M.detectInfiniteBettingPhase(makeWideArmScene([206, 62, 54], 0.06), ww, wh, infCfg);
        assert.strictEqual(cd1.active, true, `Wide box countdown "1" over pale dealer arms must stay locked: ${JSON.stringify(cd1)}`);

        // Live play (outstretched bright arms + pale dress + dark purple waist ribbon, NO betting bar)
        const livePlay = makeWideArmScene(null, 0);
        // Clear white text and add a dark purple dress ribbon at bottom
        fillRect(livePlay, ww, wh, 40, 6, 240, 86, [212, 168, 146]);
        fillRect(livePlay, ww, wh, 110, 82, 95, 8, [74, 58, 96]);
        assert.strictEqual(M.detectInfiniteBettingPhase(livePlay, ww, wh, infCfg).active, false, 'Live dealer arms + purple ribbon must NOT trigger betting phase');
    }

    // 2. Negative checks: Dealer skin/wood, solid red/green dress, neutral WAIT FOR NEXT GAME banner
    const plainDealer = makeBetsFrame(null, 0, false);
    assert.strictEqual(M.detectInfiniteBettingPhase(plainDealer, bw, bh, infCfg).active, false, 'Plain dealer skin/wood must NOT trigger betting phase');

    const redDress = createRgba(bw, bh, [110, 78, 60]);
    fillRect(redDress, bw, bh, 35, 10, 110, 56, [205, 42, 48]);
    assert.strictEqual(M.detectInfiniteBettingPhase(redDress, bw, bh, infCfg).active, false, 'Solid red dress must NOT trigger betting phase');

    const waitNextGame = makeBetsFrame(null, 0, true);
    fillRect(waitNextGame, bw, bh, 16, 38, 148, 6, [72, 74, 78]); // neutral dark bar only, no color fill
    assert.strictEqual(M.detectInfiniteBettingPhase(waitNextGame, bw, bh, infCfg).active, false, 'Neutral grey WAIT FOR NEXT GAME banner must NOT pause Hole');

    // 3. Tracker integration: Hole MUST suppress scooped dealer cards throughout betting (even 8s later!) and resume after betting closes
    const tracker = M.createInfiniteSlotTracker(() => infCfg, () => hydratedInf);
    const hw = 90, hh = 90;
    const emptyHole = createRgba(hw, hh, [22, 32, 28]);
    const holeScoop1 = createRgba(hw, hh, [22, 32, 28]);
    drawInfiniteCard(holeScoop1, hw, hh, 18, 16, 46, 54, 'Q', 'S', 240);
    const holeScoop2 = createRgba(hw, hh, [22, 32, 28]);
    drawInfiniteCard(holeScoop2, hw, hh, 18, 16, 46, 54, '9', 'H', 240);
    const holeNextRound = createRgba(hw, hh, [22, 32, 28]);
    drawInfiniteCard(holeNextRound, hw, hh, 18, 16, 46, 54, '10', 'C', 240);

    const yellowBets = makeBetsFrame([218, 198, 52], 0.46, true);
    let nowMs = 1000;
    const holeEmitted = [];

    // Activate PLACE YOUR BETS (2 debounce ticks)
    for (let f = 0; f < 3; f++) {
        nowMs += 70;
        const b = tracker.stepBettingPhase(yellowBets, bw, bh, nowMs, {});
        for (const c of tracker.stepHole(emptyHole, hw, hh, nowMs, {})) holeEmitted.push(c);
        if (f >= 1) assert.strictEqual(b.active, true, 'Betting phase active after 2 ticks');
    }

    // Dealer scoops Q♠ and 9♥ through the center hole 4–8 seconds into PLACE YOUR BETS -> MUST emit ZERO cards!
    nowMs += 4000;
    for (let f = 0; f < 8; f++) {
        nowMs += 70;
        tracker.stepBettingPhase(yellowBets, bw, bh, nowMs, {});
        for (const c of tracker.stepHole(holeScoop1, hw, hh, nowMs, {})) holeEmitted.push(c);
    }
    for (let f = 0; f < 6; f++) {
        nowMs += 70;
        tracker.stepBettingPhase(yellowBets, bw, bh, nowMs, {});
        for (const c of tracker.stepHole(emptyHole, hw, hh, nowMs, {})) holeEmitted.push(c);
    }
    nowMs += 3500;
    for (let f = 0; f < 8; f++) {
        nowMs += 70;
        tracker.stepBettingPhase(yellowBets, bw, bh, nowMs, {});
        for (const c of tracker.stepHole(holeScoop2, hw, hh, nowMs, {})) holeEmitted.push(c);
    }
    assert.strictEqual(holeEmitted.length, 0, `Expected 0 Hole emissions during PLACE YOUR BETS, got ${holeEmitted.length}`);

    // Betting closes (plain dealer frame, 6-tick off hysteresis) + wait past 1400ms grace period -> next round's 10♣ MUST emit cleanly!
    for (let f = 0; f < 8; f++) {
        nowMs += 70;
        tracker.stepBettingPhase(plainDealer, bw, bh, nowMs, {});
        for (const c of tracker.stepHole(emptyHole, hw, hh, nowMs, {})) holeEmitted.push(c);
    }
    assert.strictEqual(tracker.isBettingActive(), false, 'Betting phase exited cleanly');
    nowMs += 1600;
    for (let f = 0; f < 8; f++) {
        nowMs += 70;
        tracker.stepBettingPhase(plainDealer, bw, bh, nowMs, {});
        for (const c of tracker.stepHole(holeNextRound, hw, hh, nowMs, {})) holeEmitted.push(c);
    }
    for (let f = 0; f < 55; f++) {
        nowMs += 70;
        for (const c of tracker.stepHole(emptyHole, hw, hh, nowMs, {})) holeEmitted.push(c);
    }
    assert.strictEqual(holeEmitted.length, 1, `Expected 1 Hole emission after betting ended, got ${holeEmitted.length}`);
    assert.strictEqual(`${holeEmitted[0].rank}${holeEmitted[0].suit}`, '10C', 'Post-betting Hole card 10♣ detected cleanly');
    console.log('  [PASS] PLACE YOUR BETS phase detector (green/yellow/red + false-positive guards) & Hole discard pause verified');
}

function testSplitHandShearAndDimmedPeer(ctx) {
    const { infCfg, hydratedInf } = ctx;
    const zw = 320, zh = 150;

    // Render an upright synthetic Infinite card (with both top-right & bottom-left pips like real Evolution)
    // into a temp patch, then blit it with perspective shear!
    const blitShearedCard = (dst, x0, y0, cw, ch, rank, suit, paperLum, slope, yRef) => {
        const tmp = createRgba(cw, ch, [24, 28, 34]);
        drawInfiniteCard(tmp, cw, ch, 0, 0, cw, ch, rank, suit, paperLum);
        const isRed = (suit === 'H' || suit === 'D');
        const ink = isRed ? [215, 34, 42] : [24, 27, 33];
        // Bottom-left suit pip (180°-rotated on real Evolution cards; visible on covered Card #1!)
        stampSuitPip(tmp, cw, ch, cw * 0.24, ch * 0.76, 5.4, suit, ink);
        // Flip bottom-left pip 180° vertically inside its bounding patch so extractCardFeatures un-flips it cleanly
        const py0 = Math.max(0, Math.floor(ch * 0.76 - 6)), py1 = Math.min(ch - 1, Math.ceil(ch * 0.76 + 6));
        const px0 = Math.max(0, Math.floor(cw * 0.24 - 6)), px1 = Math.min(cw - 1, Math.ceil(cw * 0.24 + 6));
        const subCopy = new Uint8ClampedArray(tmp);
        for (let py = py0; py <= py1; py++) {
            for (let px = px0; px <= px1; px++) {
                const si = ((py1 - (py - py0)) * cw + (px1 - (px - px0))) * 4;
                const di = (py * cw + px) * 4;
                tmp[di] = subCopy[si]; tmp[di + 1] = subCopy[si + 1]; tmp[di + 2] = subCopy[si + 2];
            }
        }
        for (let y = 0; y < ch; y++) {
            const ty = y0 + y;
            if (ty < 0 || ty >= zh) continue;
            const sxShift = slope * (ty - yRef);
            for (let x = 0; x < cw; x++) {
                const tx = Math.round(x0 + x + sxShift);
                if (tx < 0 || tx >= zw) continue;
                const si = (y * cw + x) * 4, di = (ty * zw + tx) * 4;
                dst[di] = tmp[si]; dst[di + 1] = tmp[si + 1]; dst[di + 2] = tmp[si + 2]; dst[di + 3] = 255;
            }
        }
    };

    // Split scenario matching Evolution Infinite Blackjack:
    //   Left Split Hand  (active bright): 9♥ + 10♣ leaning '/' (slope = -0.20) at ~75% scale
    //   Right Split Hand (waiting dimmed): 9♣ + K♠ leaning '\' (slope = +0.20) at ~75% scale
    for (const rightLum of [240, 162]) {
        const scene = createRgba(zw, zh, [24, 28, 32]);
        blitShearedCard(scene, 36, 62, 44, 48, '9', 'H', 240, -0.20, 72);
        blitShearedCard(scene, 58, 40, 44, 48, '10', 'C', 240, -0.20, 72);
        blitShearedCard(scene, 192, 62, 44, 48, '9', 'C', rightLum, +0.20, 72);
        blitShearedCard(scene, 214, 40, 44, 48, 'K', 'S', rightLum, +0.20, 72);

        const dets = M.detectInfinitePlayerZone(scene, zw, zh, 1480, 920, hydratedInf, infCfg, {});
        const labels = dets.map(d => `${d.rank}${d.suit}`);
        assert.strictEqual(dets.length, 4, `Expected 4 split cards (rightLum=${rightLum}), got ${dets.length}: ${JSON.stringify(labels)}`);
        assert.deepStrictEqual(
            labels,
            ['9H', '10C', '9C', 'KS'],
            `Expected exact split hands [9H, 10C, 9C, KS] (rightLum=${rightLum}), got ${JSON.stringify(labels)}`
        );
        assert(dets[0].shearSlope < -0.10 && dets[1].shearSlope < -0.10, 'Left split hand un-sheared negatively');
        assert(dets[2].shearSlope > 0.10 && dets[3].shearSlope > 0.10, 'Right split hand un-sheared positively');
    }
    console.log('  [PASS] Split-hand perspective un-shear (Left / vs Right \\), smaller split scale & bright+dimmed peer detection verified');
}

async function main() {
    console.log('=== Running Scanner Vision, ML, Anti-Duplicate & Persistence Suite ===');
    testExportsAndFeatureExtraction();
    const ctx = testSeparateInfiniteAndClassicModelTraining();
    testAntiDuplicateTrackersAndLatency(ctx);
    testBettingPhaseHoleSuppression(ctx);
    testSplitHandShearAndDimmedPeer(ctx);

    const srvArgIdx = process.argv.indexOf('--server-url');
    if (srvArgIdx >= 0 && process.argv[srvArgIdx + 1]) {
        await testServerPersistence(process.argv[srvArgIdx + 1]);
    }
    console.log('=== ALL SCANNER TESTS PASSED ===');
}

main().catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
});
