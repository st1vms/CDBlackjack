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

    const badProfActive = await httpReq(serverUrl, 'PUT', '/api/scanner/infinite/profiles/_active', JSON.stringify({ id: '_active' }));
    assert.strictEqual(badProfActive.status, 400, 'Reserved _active profile ID rejected with 400');

    const badProfTrav = await httpReq(serverUrl, 'PUT', '/api/scanner/infinite/profiles/..%2Fhack', JSON.stringify({ id: 'x' }));
    assert(badProfTrav.status === 400 || badProfTrav.status === 404, 'Profile path traversal rejected');

    // Snapshot existing repo default configs & active profile before round-trip tests
    const origInfRaw = (await httpReq(serverUrl, 'GET', '/api/scanner/infinite/config')).body.toString();
    const origClsRaw = (await httpReq(serverUrl, 'GET', '/api/scanner/classic/config')).body.toString();
    const origInfProfs = JSON.parse((await httpReq(serverUrl, 'GET', '/api/scanner/infinite/profiles')).body.toString());

    try {
        // 3. Isolated Infinite vs Classic Repo Default config persistence round-trip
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

        // 3b. Local Profile CRUD, active-profile persistence & Repo Default isolation
        const profCfg = M.createDefaultConfig('infinite');
        profCfg.gameCrop = [0.1, 0.1, 0.8, 0.8];
        profCfg.colorCalib.paperLumMin = 166;
        const profPayload = { id: 'test_prof_1', name: 'Test YouTube Profile', modelType: 'infinite', config: profCfg };
        const pPut = await httpReq(serverUrl, 'PUT', '/api/scanner/infinite/profiles/test_prof_1', JSON.stringify(profPayload));
        assert.strictEqual(pPut.status, 200, 'Profile PUT succeeds');

        const actPut = await httpReq(serverUrl, 'PUT', '/api/scanner/infinite/active-profile', JSON.stringify({ activeProfileId: 'test_prof_1' }));
        assert.strictEqual(actPut.status, 200, 'Active profile PUT succeeds');

        const profListInf = JSON.parse((await httpReq(serverUrl, 'GET', '/api/scanner/infinite/profiles')).body.toString());
        assert.strictEqual(profListInf.activeProfileId, 'test_prof_1', 'Active profile persisted');
        const foundProf = profListInf.profiles.find(p => p.id === 'test_prof_1');
        assert(foundProf && foundProf.name === 'Test YouTube Profile' && foundProf.config.colorCalib.paperLumMin === 166, 'Profile payload round-tripped');

        const profListCls = JSON.parse((await httpReq(serverUrl, 'GET', '/api/scanner/classic/profiles')).body.toString());
        assert(!profListCls.profiles.some(p => p.id === 'test_prof_1'), 'Classic profiles strictly isolated from Infinite');

        // Verify Repo Default config.json was NEVER mutated by profile save/activation!
        const checkInfDef = JSON.parse((await httpReq(serverUrl, 'GET', '/api/scanner/infinite/config')).body.toString());
        assert.strictEqual(checkInfDef.colorCalib.paperLumMin, 191, 'Saving/activating a local profile must NOT modify Repo Default config.json');

        // Deleting active profile must clean up and reset activeProfileId to null
        const pDel = await httpReq(serverUrl, 'DELETE', '/api/scanner/infinite/profiles/test_prof_1');
        assert.strictEqual(pDel.status, 200, 'Profile DELETE succeeds');
        const pDelJson = JSON.parse(pDel.body.toString());
        assert.strictEqual(pDelJson.activeProfileId, null, 'Deleting active profile resets activeProfileId to null');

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

        // 5. Third-party ONNX binary/meta storage, YOLO frame export & vendored WASM MIME type
        const fakeOnnx = Buffer.from('ONNX_FAKE_HEADER_' + '0123456789ABCDEF'.repeat(8));
        const oPut = await httpReq(serverUrl, 'PUT', '/api/scanner/classic/onnx/model.onnx', fakeOnnx, 'application/octet-stream');
        assert.strictEqual(oPut.status, 200, 'ONNX binary PUT succeeds');
        const mPut = await httpReq(serverUrl, 'PUT', '/api/scanner/classic/onnx/meta', JSON.stringify({ mode: 'corner-52', inputW: 640, inputH: 320 }));
        assert.strictEqual(mPut.status, 200, 'ONNX meta PUT succeeds');

        const oStatus = JSON.parse((await httpReq(serverUrl, 'GET', '/api/scanner/classic/onnx')).body.toString());
        assert.strictEqual(oStatus.hasOnnx, true, 'ONNX status reports hasOnnx=true');
        assert.strictEqual(oStatus.onnxBytes, fakeOnnx.length, 'ONNX byte length matches');
        assert.strictEqual(oStatus.meta && oStatus.meta.mode, 'corner-52', 'ONNX meta round-tripped');

        const oBin = await httpReq(serverUrl, 'GET', '/api/scanner/classic/onnx/model.onnx');
        assert.strictEqual(oBin.status, 200);
        assert(oBin.body.equals(fakeOnnx), 'ONNX binary stream round-tripped byte-for-byte');

        const yfPutImg = await httpReq(serverUrl, 'PUT', '/api/scanner/classic/yolo-frames/test_frame_1.png', fakePng, 'image/png');
        const yfPutTxt = await httpReq(serverUrl, 'PUT', '/api/scanner/classic/yolo-frames/test_frame_1.txt', '0 0.5 0.5 0.1 0.1\n', 'text/plain');
        assert.strictEqual(yfPutImg.status, 200);
        assert.strictEqual(yfPutTxt.status, 200);
        const yfList = JSON.parse((await httpReq(serverUrl, 'GET', '/api/scanner/classic/yolo-frames')).body.toString());
        assert(yfList.files.includes('test_frame_1.png') && yfList.imageCount >= 1, 'YOLO frame listed cleanly');

        const wasmRes = await httpReq(serverUrl, 'GET', '/vendor/ort/ort.webgpu.min.js');
        assert.strictEqual(wasmRes.status, 200, 'Vendored onnxruntime-web bundle served by C++ server');
    } finally {
        // Restore original configs & active profile and remove temporary test files
        await httpReq(serverUrl, 'DELETE', '/api/scanner/classic/onnx').catch(() => {});
        await httpReq(serverUrl, 'DELETE', '/api/scanner/classic/yolo-frames/test_frame_1.png').catch(() => {});
        await httpReq(serverUrl, 'DELETE', '/api/scanner/classic/yolo-frames/test_frame_1.txt').catch(() => {});
        await httpReq(serverUrl, 'DELETE', '/api/scanner/infinite/profiles/test_prof_1').catch(() => {});
        await httpReq(serverUrl, 'DELETE', '/api/scanner/infinite/patches/test_patch_1.png').catch(() => {});
        await httpReq(serverUrl, 'DELETE', '/api/scanner/infinite/inbox').catch(() => {});
        if (origInfRaw && !origInfRaw.includes('"exists":false')) {
            await httpReq(serverUrl, 'PUT', '/api/scanner/infinite/config', origInfRaw).catch(() => {});
        }
        if (origClsRaw && !origClsRaw.includes('"exists":false')) {
            await httpReq(serverUrl, 'PUT', '/api/scanner/classic/config', origClsRaw).catch(() => {});
        }
        if (origInfProfs && origInfProfs.activeProfileId) {
            await httpReq(serverUrl, 'PUT', '/api/scanner/infinite/active-profile', JSON.stringify({ activeProfileId: origInfProfs.activeProfileId })).catch(() => {});
        }
    }
    console.log('  [PASS] Live HTTP persistence API, Repo Default vs Local Profile CRUD/isolation, binary patch storage & inbox NDJSON verified');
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

    // 2b. Desktop Evolution Betting UI (NO horizontal progress bar!):
    //     - Multi-color Casino Chip Tray (1, 5, 25, 100, 500, 1000, REPEAT) + "PLACE YOUR BETS" text
    //     - Hollow Circular Countdown Ring (12..1) + "PLACE YOUR BETS" text
    //     - Negative guard: "AUTO-DECISION: STAND" (white text + solid red '-' square) MUST NOT trigger!
    {
        const dw = 320, dh = 110;
        const drawCircle = (buf, w, h, cx, cy, rad, rgb, innerRad) => {
            for (let y = Math.max(0, cy - rad); y <= Math.min(h - 1, cy + rad); y++) {
                for (let x = Math.max(0, cx - rad); x <= Math.min(w - 1, cx + rad); x++) {
                    const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
                    if (d2 <= rad * rad && (!innerRad || d2 >= innerRad * innerRad)) {
                        const i = (y * w + x) * 4;
                        buf[i] = rgb[0]; buf[i + 1] = rgb[1]; buf[i + 2] = rgb[2]; buf[i + 3] = 255;
                    }
                }
            }
        };
        const drawPlaceBetsText = (buf, w, h, yTop) => {
            // 13 crisp white letters across center ("PLACE YOUR BETS")
            for (let k = 0; k < 14; k++) {
                fillRect(buf, w, h, 88 + k * 10, yTop, 5, 11, [242, 242, 244]);
            }
        };
        const makeDealerBg = () => {
            const b = createRgba(dw, dh, [92, 66, 48]); // warm wood wall
            fillRect(b, dw, dh, 0, 0, 55, dh, [32, 48, 98]); // dark navy studio lattice
            fillRect(b, dw, dh, 265, 0, 55, dh, [32, 48, 98]);
            fillRect(b, dw, dh, 105, 8, 110, 96, [188, 144, 122]); // dealer arms/torso
            return b;
        };

        // Desktop Chip Tray (exact layout from Evolution desktop UI screenshot!)
        const chipTray = makeDealerBg();
        drawPlaceBetsText(chipTray, dw, dh, 30);
        const chips = [
            { cx: 52, rgb: [135, 140, 148] },  // 1 (grey)
            { cx: 88, rgb: [192, 46, 42] },    // 5 (red)
            { cx: 124, rgb: [38, 152, 68] },   // 25 (green)
            { cx: 160, rgb: [54, 58, 66] },    // 100 (black)
            { cx: 196, rgb: [132, 76, 186] },  // 500 (purple)
            { cx: 232, rgb: [212, 166, 54] },  // 1000 (gold)
            { cx: 270, rgb: [176, 44, 46] }    // REPEAT (red)
        ];
        for (const ch of chips) {
            drawCircle(chipTray, dw, dh, ch.cx, 74, 15, ch.rgb, 0);
            fillRect(chipTray, dw, dh, ch.cx - 4, 70, 8, 8, [242, 242, 244]); // white denomination digit
        }
        const chipRes = M.detectInfiniteBettingPhase(chipTray, dw, dh, infCfg);
        assert.strictEqual(chipRes.active, true, `Desktop Evolution Chip Tray must trigger betting phase: ${JSON.stringify(chipRes)}`);
        assert.strictEqual(chipRes.uiMode, 'chips', `Expected uiMode=chips, got ${chipRes.uiMode}`);

        // Minimal 2-chip desktop tray (only 5 red + 25 green) + PLACE YOUR BETS text -> MUST trigger!
        const twoChipTray = makeDealerBg();
        drawPlaceBetsText(twoChipTray, dw, dh, 30);
        drawCircle(twoChipTray, dw, dh, 110, 74, 15, [192, 46, 42], 0);
        fillRect(twoChipTray, dw, dh, 106, 70, 8, 8, [242, 242, 244]);
        drawCircle(twoChipTray, dw, dh, 156, 74, 15, [38, 152, 68], 0);
        fillRect(twoChipTray, dw, dh, 152, 70, 8, 8, [242, 242, 244]);
        const twoChipRes = M.detectInfiniteBettingPhase(twoChipTray, dw, dh, infCfg);
        assert.strictEqual(twoChipRes.active, true, `2-hue Chip Tray + PLACE YOUR BETS text must trigger: ${JSON.stringify(twoChipRes)}`);

        // Hollow Circular Countdown Ring (12) + PLACE YOUR BETS text (no chips in box!) -> MUST trigger!
        const ringOnly = makeDealerBg();
        drawCircle(ringOnly, dw, dh, 160, 32, 22, [34, 38, 44], 0);       // dark translucent inner circle
        drawCircle(ringOnly, dw, dh, 160, 32, 22, [54, 206, 78], 17);     // hollow green countdown ring
        fillRect(ringOnly, dw, dh, 151, 24, 5, 16, [245, 245, 246]);      // white "1"
        fillRect(ringOnly, dw, dh, 160, 24, 9, 16, [245, 245, 246]);      // white "2"
        drawPlaceBetsText(ringOnly, dw, dh, 74);
        const ringRes = M.detectInfiniteBettingPhase(ringOnly, dw, dh, infCfg);
        assert.strictEqual(ringRes.active, true, `Hollow green countdown ring + PLACE YOUR BETS text must trigger: ${JSON.stringify(ringRes)}`);
        assert.strictEqual(ringRes.uiMode, 'ring', `Expected uiMode=ring, got ${ringRes.uiMode}`);

        // Negative guard: "AUTO-DECISION: STAND" (white text + solid red '-' button) MUST NOT trigger!
        const autoDecision = makeDealerBg();
        drawPlaceBetsText(autoDecision, dw, dh, 16);
        fillRect(autoDecision, dw, dh, 134, 42, 52, 48, [225, 62, 54]); // solid red square
        fillRect(autoDecision, dw, dh, 150, 64, 20, 4, [245, 245, 246]); // white '-' bar
        assert.strictEqual(M.detectInfiniteBettingPhase(autoDecision, dw, dh, infCfg).active, false, 'AUTO-DECISION: STAND solid red button must NOT trigger betting phase');

        // Negative guard: Plain live dealer over warm wood + navy studio lattice MUST NOT trigger!
        const plainStudio = makeDealerBg();
        assert.strictEqual(M.detectInfiniteBettingPhase(plainStudio, dw, dh, infCfg).active, false, 'Live dealer + warm wood + navy wall must NOT trigger betting phase');
    }

    // 2c. White-shirt + blue-tie + warm-hands + gold-rail false-trigger guard AND
    //     Language-Independent Round-Result Dark Banners ("DEALER WINS", "YOU WIN / $920", "PUSH")
    {
        const rw = 320, rh = 115;
        const makeWhiteShirtDealer = () => {
            const b = createRgba(rw, rh, [86, 62, 46]); // warm brown studio wood
            fillRect(b, rw, rh, 0, 0, 42, rh, [34, 52, 106]); // left blue studio lattice
            fillRect(b, rw, rh, 278, 0, 42, rh, [34, 52, 106]); // right blue studio lattice
            // Bright white dealer dress shirt spanning vertically across center
            fillRect(b, rw, rh, 84, 4, 152, 102, [224, 224, 228]);
            // Vertical navy/indigo-purple necktie running full height
            fillRect(b, rw, rh, 152, 4, 18, 102, [78, 82, 138]);
            // Dealer warm skin hands hovering near lower portion of BETS
            fillRect(b, rw, rh, 98, 84, 42, 24, [192, 134, 110]);
            fillRect(b, rw, rh, 182, 84, 44, 24, [192, 134, 110]);
            // Overlapping red card edge from DEALER zone on far left border (like J♥/K♦ in screenshot!)
            fillRect(b, rw, rh, 2, 46, 36, 46, [242, 242, 244]);
            fillRect(b, rw, rh, 8, 52, 12, 16, [212, 36, 42]);
            // Dull gold wooden table rail along the very bottom of BETS
            fillRect(b, rw, rh, 0, 106, rw, 9, [154, 124, 82]);
            return b;
        };

        const applyResultBanner = (buf, y0, y1, alpha, lines) => {
            // Horizontal semi-transparent dark veil (full opacity in center, soft fade at outer 12% wings)
            for (let y = y0; y <= y1; y++) {
                for (let x = 0; x < rw; x++) {
                    let fade = 1.0;
                    if (x < rw * 0.14) fade = Math.max(0, x / (rw * 0.14));
                    else if (x > rw * 0.86) fade = Math.max(0, (rw - 1 - x) / (rw * 0.14));
                    const a = alpha * fade;
                    const i = (y * rw + x) * 4;
                    buf[i]     = Math.round(buf[i]     * (1 - a) + 12 * a);
                    buf[i + 1] = Math.round(buf[i + 1] * (1 - a) + 12 * a);
                    buf[i + 2] = Math.round(buf[i + 2] * (1 - a) + 14 * a);
                }
            }
            for (const ln of lines) {
                const sw = ln.sw || 3, sh = ln.sh || 12, gap = ln.gap || 2, spGap = ln.wordGap || 9;
                const wordSizes = ln.words || [ln.strokes];
                let totalW = 0;
                for (let wi = 0; wi < wordSizes.length; wi++) {
                    totalW += wordSizes[wi] * (sw + gap) - gap;
                    if (wi < wordSizes.length - 1) totalW += spGap;
                }
                let cx = Math.round((rw - totalW) * 0.5);
                for (let wi = 0; wi < wordSizes.length; wi++) {
                    for (let k = 0; k < wordSizes[wi]; k++) {
                        fillRect(buf, rw, rh, cx, ln.y, sw, sh, ln.rgb);
                        cx += sw + gap;
                    }
                    cx = cx - gap + spGap;
                }
            }
        };

        // Negative guard (exact Screenshot #3): White shirt + tie + hands + overlapping red card + gold rail -> MUST NOT trigger!
        const liveWhiteShirt = makeWhiteShirtDealer();
        const wsLiveRes = M.detectInfiniteBettingPhase(liveWhiteShirt, rw, rh, infCfg);
        assert.strictEqual(wsLiveRes.active, false, `White shirt + tie + hands + gold rail must NEVER false-trigger BETS, got ${JSON.stringify(wsLiveRes)}`);

        // Negative guard (exact moving-dealer screenshot): Dealer extends pointing ruddy/warm hand horizontally
        // across white shirt + vertical navy tie + black chair back + dark wood wall (NO banner, NO bar!) -> MUST NOT trigger!
        const movingDealerHand = makeWhiteShirtDealer();
        fillRect(movingDealerHand, rw, rh, 206, 20, 34, 86, [26, 28, 30]); // dark chair back on right of shirt
        // Pointing warm/ruddy finger + dark knuckle crease horizontally across left side of white shirt
        fillRect(movingDealerHand, rw, rh, 36, 48, 44, 6, [156, 100, 86]);
        fillRect(movingDealerHand, rw, rh, 42, 54, 48, 3, [172, 114, 92]);
        // Even a bright red 18x2 stray cuff/card reflection right next to the white shirt must NOT bridge across white shirt!
        fillRect(movingDealerHand, rw, rh, 68, 50, 18, 2, [215, 52, 46]);
        const moveHandRes = M.detectInfiniteBettingPhase(movingDealerHand, rw, rh, infCfg);
        assert.strictEqual(moveHandRes.active, false, `Moving dealer hand/finger across white shirt + dark chair/tie must NEVER false-trigger BETS, got ${JSON.stringify(moveHandRes)}`);

        // Negative guards (exact DEALING screenshot + other 1-word status labels):
        // "DEALING" (7 letters, 1 word), "SHUFFLING" (9 letters, 1 word), "WAIT" (4 letters, 1 word) MUST NOT pause Hole!
        for (const [labelName, nLetters] of [['DEALING', 7], ['SHUFFLING', 9], ['INSURANCE', 9], ['WAIT', 4]]) {
            const oneWord = makeWhiteShirtDealer();
            applyResultBanner(oneWord, 66, 95, 0.58, [
                { words: [nLetters], sw: 4, gap: 2, y: 74, sh: 13, rgb: [244, 244, 246] }
            ]);
            const owRes = M.detectInfiniteBettingPhase(oneWord, rw, rh, infCfg);
            assert.strictEqual(owRes.active, false, `Single-word "${labelName}" banner must NOT pause Hole, got ${JSON.stringify(owRes)}`);
        }

        // Positive 1 (exact Screenshot #1 & #2): Multi-word "DEALER WINS" dark veil + centered white text
        const dealerWins = makeWhiteShirtDealer();
        applyResultBanner(dealerWins, 66, 95, 0.58, [
            { words: [6, 4], sw: 4, gap: 2, wordGap: 9, y: 74, sh: 13, rgb: [242, 242, 245] }
        ]);
        const dwRes = M.detectInfiniteBettingPhase(dealerWins, rw, rh, infCfg);
        assert.strictEqual(dwRes.active, true, `DEALER WINS banner over white shirt must trigger BETS pause: ${JSON.stringify(dwRes)}`);
        assert.strictEqual(dwRes.uiMode, 'result', `Expected uiMode=result for DEALER WINS, got ${dwRes.uiMode}`);

        // Positive 1b (localized 3-word result banner e.g. "VINCE IL BANCO" / "GANA LA BANCA")
        const localizedWins = makeWhiteShirtDealer();
        applyResultBanner(localizedWins, 66, 95, 0.58, [
            { words: [5, 2, 5], sw: 4, gap: 2, wordGap: 8, y: 74, sh: 13, rgb: [242, 242, 245] }
        ]);
        const locRes = M.detectInfiniteBettingPhase(localizedWins, rw, rh, infCfg);
        assert.strictEqual(locRes.active, true, `Localized multi-word result banner ("VINCE IL BANCO") must trigger BETS pause: ${JSON.stringify(locRes)}`);
        assert.strictEqual(locRes.uiMode, 'result', `Expected uiMode=result for localized result banner, got ${locRes.uiMode}`);

        // Positive 2 (exact Screenshot #5): Two-line "YOU WIN / $ 920" dark veil + pale-gold top line + white bottom line
        const youWinWhite = makeWhiteShirtDealer();
        applyResultBanner(youWinWhite, 42, 98, 0.60, [
            { words: [3, 3], sw: 4, gap: 2, wordGap: 9, y: 51, sh: 13, rgb: [242, 224, 126] }, // pale-gold "YOU WIN"
            { words: [1, 3], sw: 4, gap: 2, wordGap: 8, y: 72, sh: 15, rgb: [244, 244, 246] }  // white "$ 920"
        ]);
        const ywWhiteRes = M.detectInfiniteBettingPhase(youWinWhite, rw, rh, infCfg);
        assert.strictEqual(ywWhiteRes.active, true, `YOU WIN / $920 banner over white shirt must trigger BETS pause: ${JSON.stringify(ywWhiteRes)}`);
        assert.strictEqual(ywWhiteRes.uiMode, 'result', `Expected uiMode=result for YOU WIN (white shirt), got ${ywWhiteRes.uiMode}`);

        // Positive 3 (dark-dress dealer + flying gold coins over "YOU WIN / $ 705"!)
        const youWinDark = createRgba(rw, rh, [82, 58, 44]);
        fillRect(youWinDark, rw, rh, 108, 4, 104, 106, [44, 42, 46]); // dark dress
        fillRect(youWinDark, rw, rh, 128, 4, 64, 34, [196, 152, 134]); // pale chest/neck above banner
        fillRect(youWinDark, rw, rh, 106, 98, 108, 16, [186, 142, 122]); // arms/table below banner
        applyResultBanner(youWinDark, 38, 94, 0.62, [
            { words: [3, 3], sw: 4, gap: 2, wordGap: 9, y: 47, sh: 13, rgb: [242, 224, 126] },
            { words: [1, 3], sw: 4, gap: 2, wordGap: 8, y: 68, sh: 15, rgb: [244, 244, 246] }
        ]);
        // Scatter bright golden celebration coins across top/bottom banner borders
        fillRect(youWinDark, rw, rh, 72, 34, 12, 12, [244, 204, 58]);
        fillRect(youWinDark, rw, rh, 232, 88, 12, 12, [244, 196, 54]);
        const ywDarkRes = M.detectInfiniteBettingPhase(youWinDark, rw, rh, infCfg);
        assert.strictEqual(ywDarkRes.active, true, `YOU WIN / $705 over dark dress + gold coins must trigger BETS pause: ${JSON.stringify(ywDarkRes)}`);
        assert.strictEqual(ywDarkRes.uiMode, 'result', `Expected uiMode=result for YOU WIN (dark dress), got ${ywDarkRes.uiMode}`);

        // Positive 4 (exact Screenshot #2: lighter alpha=0.30 soft-feathered multi-word DEALER WINS veil over bright white shirt!)
        const softDealerWins = makeWhiteShirtDealer();
        for (let y = 64; y <= 96; y++) {
            const vFade = Math.min(1.0, (y - 63) / 4, (97 - y) / 4);
            for (let x = 0; x < rw; x++) {
                let hFade = 1.0;
                if (x < rw * 0.14) hFade = Math.max(0, x / (rw * 0.14));
                else if (x > rw * 0.86) hFade = Math.max(0, (rw - 1 - x) / (rw * 0.14));
                const a = 0.30 * vFade * hFade;
                const i = (y * rw + x) * 4;
                softDealerWins[i]     = Math.round(softDealerWins[i]     * (1 - a) + 12 * a);
                softDealerWins[i + 1] = Math.round(softDealerWins[i + 1] * (1 - a) + 12 * a);
                softDealerWins[i + 2] = Math.round(softDealerWins[i + 2] * (1 - a) + 14 * a);
            }
        }
        // Two words ("DEALER" 6 letters + 9px space + "WINS" 4 letters)
        for (let k = 0; k < 6; k++) fillRect(softDealerWins, rw, rh, 126 + k * 6, 74, 4, 13, [245, 245, 248]);
        for (let k = 0; k < 4; k++) fillRect(softDealerWins, rw, rh, 171 + k * 6, 74, 4, 13, [245, 245, 248]);
        const softDwRes = M.detectInfiniteBettingPhase(softDealerWins, rw, rh, infCfg);
        assert.strictEqual(softDwRes.active, true, `Soft-feathered alpha=0.30 DEALER WINS banner over white shirt must trigger BETS pause: ${JSON.stringify(softDwRes)}`);
        assert.strictEqual(softDwRes.uiMode, 'result', `Expected uiMode=result for soft DEALER WINS, got ${softDwRes.uiMode}`);

        // Tracker integration:
        //   (a) Single-frame spike MUST NOT jitter-activate;
        //   (b) "DEALING" banner MUST NOT pause Hole so dealt Card #1 (J♣) emits cleanly!
        //   (c) Persistent "DEALER WINS" (2+ ticks) immediately pauses Hole so scooped K♦ emits 0 cards!
        const trkRes = M.createInfiniteSlotTracker(() => infCfg, () => hydratedInf);
        const hwR = 90, hhR = 90;
        const emptyHR = createRgba(hwR, hhR, [22, 32, 28]);
        const dealJC = createRgba(hwR, hhR, [22, 32, 28]);
        drawInfiniteCard(dealJC, hwR, hhR, 18, 16, 46, 54, 'J', 'C', 240);
        const scoopKD = createRgba(hwR, hhR, [22, 32, 28]);
        drawInfiniteCard(scoopKD, hwR, hhR, 18, 16, 46, 54, 'K', 'D', 240);
        const dealingBanner = makeWhiteShirtDealer();
        applyResultBanner(dealingBanner, 66, 95, 0.58, [
            { words: [7], sw: 4, gap: 2, y: 74, sh: 13, rgb: [244, 244, 246] }
        ]);
        let tR = 1000;
        // 1-frame transient spike followed by plain white-shirt dealer must NEVER activate bettingActive!
        trkRes.stepBettingPhase(dealerWins, rw, rh, tR += 65, {});
        const afterOneSpike = trkRes.stepBettingPhase(liveWhiteShirt, rw, rh, tR += 65, {});
        assert.strictEqual(afterOneSpike.active, false, 'Single-frame BETS spike must NOT jitter-activate pause');
        // While DEALING is visible, J♣ sliding through Hole MUST emit cleanly (not paused!)
        const dealHoleEmits = [];
        for (let f = 0; f < 10; f++) {
            tR += 65;
            trkRes.stepBettingPhase(dealingBanner, rw, rh, tR, {});
            dealHoleEmits.push(...trkRes.stepHole(f < 2 ? emptyHR : dealJC, hwR, hhR, tR, {}));
        }
        for (let f = 0; f < 40; f++) {
            tR += 65;
            trkRes.stepBettingPhase(dealingBanner, rw, rh, tR, {});
            dealHoleEmits.push(...trkRes.stepHole(emptyHR, hwR, hhR, tR, {}));
        }
        assert.deepStrictEqual(
            dealHoleEmits.map(c => `${c.rank}${c.suit}`),
            ['JC'],
            `Dealt J♣ during DEALING banner must emit cleanly via Hole, got ${JSON.stringify(dealHoleEmits.map(c => c.rank + c.suit))}`
        );
        // Real persistent DEALER WINS (2+ ticks) immediately pauses Hole so scooped K♦ emits 0 cards!
        const resHoleEmits = [];
        for (let f = 0; f < 8; f++) {
            tR += 65;
            trkRes.stepBettingPhase(dealerWins, rw, rh, tR, {});
            resHoleEmits.push(...trkRes.stepHole(f < 2 ? emptyHR : scoopKD, hwR, hhR, tR, {}));
        }
        assert.strictEqual(trkRes.isBettingActive(), true, 'Persistent DEALER WINS must activate Hole pause');
        assert.strictEqual(resHoleEmits.length, 0, `Scooped K♦ during DEALER WINS must emit 0 Hole cards, got ${resHoleEmits.length}`);
    }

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

    // Regression test: Red digit ('6') touching BOTH top & left edges of Card #2 in a 2-card Player fan
    // walls off the top-left white triangle from cMask — walk-left MUST recover the full Card #2 width!
    {
        const s = createRgba(240, 140, [24, 28, 32]);
        drawInfiniteCard(s, 240, 140, 50, 62, 46, 54, '7', 'D', 240);
        // Card #2 (6♦) at (74, 42): stamp red '6' right near top-left border (y0+1, x0+1) to wall off the corner!
        fillRect(s, 240, 140, 74, 42, 46, 54, [242, 242, 244]);
        stampRank(s, 240, 140, 75, 43, '6', 2, [215, 34, 42]);
        // Extend red ink across top & left border 1px so 4-connected white mask walls off the corner just like real 6♦
        fillRect(s, 240, 140, 74, 48, 3, 4, [215, 34, 42]);
        fillRect(s, 240, 140, 79, 42, 4, 2, [215, 34, 42]);
        stampSuitPip(s, 240, 140, 74 + 46 * 0.72, 42 + 11, 6.2, 'D', [215, 34, 42]);

        const dets = M.detectInfinitePlayerZone(s, 240, 140, 800, 560, hydratedInf, infCfg, {});
        assert.strictEqual(dets.length, 2, `Expected 2 cards in [7D + top-edge 6D], got ${dets.length}`);
        const c6 = dets[1];
        assert(c6.box.x <= 76 && c6.box.w >= 43, `6♦ box must not clip top-left '6' (got x=${c6.box.x}, w=${c6.box.w})`);
        assert.strictEqual(`${c6.rank}${c6.suit}`, '6D', `Expected full 6D recognition, got ${c6.rank}${c6.suit}`);
        console.log('  [PASS] Top-left border-touching digit (6♦) corner recovery verified (full box, exact 6D)');
    }

    // Regression test: Single slanted left-split card (2♦ leaning '/') right after clicking Split
    // must stay ONE single card (never false-split into 2 boxes even when refGameH underestimates zoom!)
    {
        const s = createRgba(zw, zh, [24, 28, 32]);
        blitShearedCard(s, 48, 52, 46, 54, '2', 'D', 240, -0.20, 79);
        blitShearedCard(s, 200, 52, 46, 54, '2', 'S', 240, +0.20, 79);
        for (const testRefH of [560, 720, 920]) {
            const dets = M.detectInfinitePlayerZone(s, zw, zh, testRefH * 1.77, testRefH, hydratedInf, infCfg, {});
            assert.strictEqual(dets.length, 2, `Expected exactly 2 cards for 1-vs-1 Split [2D | 2S] at refH=${testRefH}, got ${dets.length}: ${JSON.stringify(dets.map(d => d.rank + d.suit))}`);
            assert.deepStrictEqual(dets.map(d => `${d.rank}${d.suit}`), ['2D', '2S'], `Expected [2D, 2S] at refH=${testRefH}`);
        }
        console.log('  [PASS] Single-card 1-vs-1 Split [2♦ | 2♠] never false-splits across zoom levels (refH 560..920)');
    }

    // Regression test: 4-card Right Split Hand with flat/small-step 4th card (exact user screenshot:
    // Left [2♦, 7♠] + Right [2♣, 2♦, 9♦, 10♣] where 10♣ steps almost horizontally right with dy = -3px!)
    {
        const s = createRgba(360, 170, [24, 28, 32]);
        const blitCard = (x0, y0, cw, ch, rank, suit, slope, yRef) => {
            const tmp = createRgba(cw, ch, [24, 28, 34]);
            drawInfiniteCard(tmp, cw, ch, 0, 0, cw, ch, rank, suit, 240);
            const isRed = (suit === 'H' || suit === 'D');
            const ink = isRed ? [215, 34, 42] : [24, 27, 33];
            // Subtle left card drop-shadow border (matching Evolution 2D overlay)
            for (let y = 1; y < ch - 1; y++) {
                const li = (y * cw + 0) * 4;
                tmp[li] = 178; tmp[li + 1] = 180; tmp[li + 2] = 184;
            }
            stampSuitPip(tmp, cw, ch, cw * 0.24, ch * 0.76, 5.2, suit, ink);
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
                if (ty < 0 || ty >= 170) continue;
                const sxShift = slope * (ty - yRef);
                for (let x = 0; x < cw; x++) {
                    const tx = Math.round(x0 + x + sxShift);
                    if (tx < 0 || tx >= 360) continue;
                    const si = (y * cw + x) * 4, di = (ty * 360 + tx) * 4;
                    s[di] = tmp[si]; s[di + 1] = tmp[si + 1]; s[di + 2] = tmp[si + 2]; s[di + 3] = 255;
                }
            }
        };
        // Left split hand (2 cards, '/' slope -0.18): 2♦ + 7♠
        blitCard(28, 86, 44, 48, '2', 'D', -0.18, 88);
        blitCard(48, 68, 44, 48, '7', 'S', -0.18, 88);
        // Right split hand (4 cards, '\' slope +0.18): 2♣, 2♦, 9♦, and flat-stepped 10♣ (dy = -3px!)
        blitCard(168, 92, 44, 48, '2', 'C', +0.18, 88);
        blitCard(188, 74, 44, 48, '2', 'D', +0.18, 88);
        blitCard(208, 56, 44, 48, '9', 'D', +0.18, 88);
        blitCard(228, 53, 44, 48, '10', 'C', +0.18, 88);

        const dets = M.detectInfinitePlayerZone(s, 360, 170, 1480, 920, hydratedInf, infCfg, {});
        const lbls = dets.map(d => `${d.rank}${d.suit}`);
        assert.strictEqual(dets.length, 6, `Expected 6 cards (2 Left + 4 Right with 10C tail), got ${dets.length}: ${JSON.stringify(lbls)}`);
        assert.deepStrictEqual(lbls, ['2D', '7S', '2C', '2D', '9D', '10C'], `Expected exact split 2+4 cards, got ${JSON.stringify(lbls)}`);

        // Regression test: 3+4 Split Hand [2♦, 7♠, 10♠ | 2♣, 2♦, 9♦, 10♣] (exact user screenshot)
        // Must NEVER over-split 10♠ on Left or shrink box width/height on either hand across zoom levels!
        blitCard(68, 50, 44, 48, '10', 'S', -0.18, 88);
        for (const testRefH of [720, 820, 920]) {
            const dets34 = M.detectInfinitePlayerZone(s, 360, 170, testRefH * 1.77, testRefH, hydratedInf, infCfg, {});
            const lbls34 = dets34.map(d => `${d.rank}${d.suit}`);
            assert.strictEqual(dets34.length, 7, `Expected 7 cards (3 Left + 4 Right) at refH=${testRefH}, got ${dets34.length}: ${JSON.stringify(lbls34)}`);
            assert.deepStrictEqual(lbls34, ['2D', '7S', '10S', '2C', '2D', '9D', '10C'], `Expected exact split 3+4 cards at refH=${testRefH}, got ${JSON.stringify(lbls34)}`);
            for (const d of dets34) {
                assert(d.box.w >= 38 && d.box.h >= 44, `Card ${d.rank}${d.suit} box must remain full-size at refH=${testRefH}, got ${d.box.w}x${d.box.h}`);
            }
        }
        console.log('  [PASS] Split 2+4 & 3+4 hands with horizontal-tail 4th card [2♦,7♠,10♠ | 2♣,2♦,9♦,10♣] verified (full-size boxes across zoom)');
    }

    // Regression test: Up to 6 cards (Six Card Charlie) on BOTH Left & Right Split hands AND Normal hand!
    {
        const drawShadowCard = (dst, W, H, x0, y0, cw, ch, rank, suit, slope, yRef) => {
            const tmp = createRgba(cw, ch, [24, 28, 34]);
            drawInfiniteCard(tmp, cw, ch, 0, 0, cw, ch, rank, suit, 240);
            const isRed = (suit === 'H' || suit === 'D');
            const ink = isRed ? [215, 34, 42] : [24, 27, 33];
            for (let y = 1; y < ch - 1; y++) {
                const li = (y * cw) * 4;
                tmp[li] = 176; tmp[li + 1] = 178; tmp[li + 2] = 182;
            }
            stampSuitPip(tmp, cw, ch, cw * 0.24, ch * 0.76, 5.2, suit, ink);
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
                if (ty < 0 || ty >= H) continue;
                const sxShift = slope ? slope * (ty - yRef) : 0;
                for (let x = 0; x < cw; x++) {
                    const tx = Math.round(x0 + x + sxShift);
                    if (tx < 0 || tx >= W) continue;
                    const si = (y * cw + x) * 4, di = (ty * W + tx) * 4;
                    dst[di] = tmp[si]; dst[di + 1] = tmp[si + 1]; dst[di + 2] = tmp[si + 2]; dst[di + 3] = 255;
                }
            }
        };

        // A. Normal 6-card hand (3 diagonal climb + 3 horizontal tail = 6 cards)
        const nw = 320, nh = 180;
        const norm6 = createRgba(nw, nh, [24, 28, 32]);
        const normSeq = [
            ['A', 'S', 40, 106], ['2', 'H', 61, 86], ['3', 'C', 82, 66],
            ['4', 'D', 103, 63], ['5', 'S', 124, 60], ['6', 'H', 145, 57]
        ];
        for (const [r, su, x, y] of normSeq) drawShadowCard(norm6, nw, nh, x, y, 46, 52, r, su, 0, 90);
        const detNorm6 = M.detectInfinitePlayerZone(norm6, nw, nh, 1280, 760, hydratedInf, infCfg, {});
        assert.strictEqual(detNorm6.length, 6, `Expected 6 cards in Normal 6-card fan, got ${detNorm6.length}: ${JSON.stringify(detNorm6.map(d => d.rank + d.suit))}`);
        assert.deepStrictEqual(detNorm6.map(d => `${d.rank}${d.suit}`), ['AS', '2H', '3C', '4D', '5S', '6H']);

        // B. Normal 6-card 2-row stack (3 cards on Row 1 + 3 cards on Row 2)
        const stack6 = createRgba(nw, nh, [24, 28, 32]);
        const row1 = [['2', 'C', 60, 96], ['3', 'D', 82, 96], ['4', 'H', 104, 96]];
        const row2 = [['5', 'S', 60, 42], ['A', 'D', 82, 42], ['6', 'C', 104, 42]];
        for (const [r, su, x, y] of row1) drawShadowCard(stack6, nw, nh, x, y, 46, 52, r, su, 0, 90);
        // Subtle horizontal seam shadow between Row 1 and Row 2
        fillRect(stack6, nw, nh, 60, 94, 92, 2, [130, 134, 140]);
        for (const [r, su, x, y] of row2) drawShadowCard(stack6, nw, nh, x, y, 46, 52, r, su, 0, 90);
        const detStack6 = M.detectInfinitePlayerZone(stack6, nw, nh, 1280, 760, hydratedInf, infCfg, {});
        assert.strictEqual(detStack6.length, 6, `Expected 6 cards in Normal 3+3 stacked hand, got ${detStack6.length}: ${JSON.stringify(detStack6.map(d => d.rank + d.suit))}`);
        assert.deepStrictEqual(detStack6.map(d => `${d.rank}${d.suit}`).sort(), ['2C', '3D', '4H', '5S', '6C', 'AD']);

        // C. Both Split Hands with 6 cards EACH (Left '/' 6 cards + Right '\' 6 cards = 12 cards!)
        const sw = 440, sh = 180;
        const split6x6 = createRgba(sw, sh, [24, 28, 32]);
        const left6 = [
            ['2', 'D', 20, 102], ['3', 'S', 40, 84], ['4', 'H', 60, 66],
            ['5', 'C', 80, 63], ['A', 'H', 100, 60], ['6', 'S', 120, 57]
        ];
        const right6 = [
            ['2', 'C', 220, 102], ['3', 'H', 240, 84], ['4', 'S', 260, 66],
            ['5', 'D', 280, 63], ['A', 'C', 300, 60], ['10', 'S', 320, 57]
        ];
        for (const [r, su, x, y] of left6) drawShadowCard(split6x6, sw, sh, x, y, 44, 48, r, su, -0.18, 90);
        for (const [r, su, x, y] of right6) drawShadowCard(split6x6, sw, sh, x, y, 44, 48, r, su, +0.18, 90);
        const detSplit6 = M.detectInfinitePlayerZone(split6x6, sw, sh, 1480, 920, hydratedInf, infCfg, {});
        assert.strictEqual(detSplit6.length, 12, `Expected 12 cards in 6-vs-6 Split hands, got ${detSplit6.length}: ${JSON.stringify(detSplit6.map(d => d.rank + d.suit))}`);
        assert.deepStrictEqual(
            detSplit6.map(d => `${d.rank}${d.suit}`),
            ['2D', '3S', '4H', '5C', 'AH', '6S', '2C', '3H', '4S', '5D', 'AC', '10S']
        );
        console.log('  [PASS] Up to 6-card hands verified: Normal 6-card fan, Normal 3+3 stack, and 6-vs-6 Left+Right Split (12/12 exact)');
    }

    // Regression test: Hard Min Box Conf cutoff drops <50% boxes in live play while keepLowConf preserves Tab 2 labeling
    {
        const s = createRgba(240, 140, [24, 28, 32]);
        // Draw a white card-sized rectangle containing a noisy non-rank blob (scores well below 50% rank conf)
        fillRect(s, 240, 140, 90, 40, 46, 52, [242, 242, 244]);
        fillRect(s, 240, 140, 96, 46, 12, 12, [24, 27, 33]);
        fillRect(s, 240, 140, 118, 48, 9, 9, [24, 27, 33]);

        const strictCfg = M.mergeConfig('infinite', { tracker: { minBoxConf: 0.50 } });
        const liveDets = M.detectInfinitePlayerZone(s, 240, 140, 1280, 760, hydratedInf, strictCfg, {});
        const labelDets = M.detectInfinitePlayerZone(s, 240, 140, 1280, 760, hydratedInf, strictCfg, { keepLowConf: true });
        assert(labelDets.length === 1, `Tab 2 keepLowConf must still show low-conf box for labeling, got ${labelDets.length}`);
        if (labelDets[0].rankConf < 0.50 || (labelDets[0].pipConf || labelDets[0].suitConf) < 0.50) {
            assert.strictEqual(liveDets.length, 0, `Live minBoxConf=0.50 must drop <50% box, got ${liveDets.length}`);
        }
        // Raising minBoxConf above a real card's confidence drops it; setting 0 disables cutoff
        const sReal = createRgba(240, 140, [24, 28, 32]);
        drawInfiniteCard(sReal, 240, 140, 90, 40, 46, 52, '7', 'H', 240);
        const ok50 = M.detectInfinitePlayerZone(sReal, 240, 140, 1280, 760, hydratedInf, strictCfg, {});
        assert.strictEqual(ok50.length, 1, 'Clean 7H must pass minBoxConf=0.50');
        const hiCfg = M.mergeConfig('infinite', { tracker: { minBoxConf: 0.999 } });
        const drop999 = M.detectInfinitePlayerZone(sReal, 240, 140, 1280, 760, hydratedInf, hiCfg, {});
        assert.strictEqual(drop999.length, 0, 'minBoxConf=0.999 must drop boxes below 99.9%');
        const keep999 = M.detectInfinitePlayerZone(sReal, 240, 140, 1280, 760, hydratedInf, hiCfg, { keepLowConf: true });
        assert.strictEqual(keep999.length, 1, 'keepLowConf=true must keep box even when minBoxConf=0.999');
        console.log('  [PASS] Min Box Conf live cutoff (drop < threshold, keepLowConf for Tab 2) verified');
    }

    // Regression test: Steady Hole lock-in, Flicker/Rejection Resistance (minBoxConf=0.80),
    // live card cropRgba snapshot & bidirectional Hole<->Player dedup (including Q♥,Q♥ pair)
    {
        const cfgFlicker = M.mergeConfig('infinite', {
            tracker: { confirmFrames: 5, minBoxConf: 0.80, rankConfMin: 0.80, suitConfMin: 0.82 }
        });
        const trk = M.createInfiniteSlotTracker(() => cfgFlicker, () => hydratedInf);
        const hw = 90, hh = 90;
        const emptyH = createRgba(hw, hh, [28, 26, 24]);
        const cardH = createRgba(hw, hh, [28, 26, 24]);
        drawInfiniteCard(cardH, hw, hh, 18, 16, 46, 54, 'Q', 'H', 240);
        // White card paper still present in Hole, but glyph area temporarily obscured/rejected (minBoxConf=0.80 dip!)
        const occludedCardH = createRgba(hw, hh, [28, 26, 24]);
        fillRect(occludedCardH, hw, hh, 18, 16, 46, 54, [238, 238, 240]);

        let now = 2000;
        const emitted = [];
        // Card sits in Hole for ~1.5s while flickering between crisp frames, rejected frames, and a brief 140ms shadow dip!
        // MUST commit ONLY ONCE (ZERO same-card duplicates!).
        for (let f = 0; f < 6; f++) { now += 55; emitted.push(...trk.stepHole(cardH, hw, hh, now, {})); }
        for (let f = 0; f < 4; f++) { now += 55; emitted.push(...trk.stepHole(occludedCardH, hw, hh, now, {})); }
        for (let f = 0; f < 6; f++) { now += 55; emitted.push(...trk.stepHole(cardH, hw, hh, now, {})); }
        // Brief 120ms empty dip (< holeEmptyClearMs=320ms) then card still there -> STILL MUST NOT re-trigger!
        for (let f = 0; f < 2; f++) { now += 60; emitted.push(...trk.stepHole(emptyH, hw, hh, now, {})); }
        for (let f = 0; f < 6; f++) { now += 55; emitted.push(...trk.stepHole(cardH, hw, hh, now, {})); }
        // Now card exits and hole stays empty for 2.4s -> single Hole emit releases at ~1.9s with live cropRgba!
        for (let f = 0; f < 40; f++) { now += 60; emitted.push(...trk.stepHole(emptyH, hw, hh, now, {})); }

        assert.strictEqual(emitted.length, 1, `Flickering/occluded card in Hole with minBoxConf=0.80 MUST emit exactly 1 card, got ${emitted.length}`);
        assert.strictEqual(`${emitted[0].rank}${emitted[0].suit}`, 'QH', `Expected QH from Hole, got ${emitted[0].rank}${emitted[0].suit}`);
        assert(emitted[0].cropRgba && emitted[0].cropW >= 40 && emitted[0].cropH >= 48, 'Hole emit must carry live card cropRgba snapshot');
        let whitePx = 0;
        for (let i = 0; i < emitted[0].cropRgba.length; i += 4) {
            if (emitted[0].cropRgba[i] > 200 && emitted[0].cropRgba[i + 1] > 200 && emitted[0].cropRgba[i + 2] > 200) whitePx++;
        }
        assert(whitePx >= 500, `Expected real card pixels in Hole cropRgba, got only ${whitePx} white px`);

        // Player overlay confirms THAT SAME Q♥ AFTER Hole already emitted -> ZERO duplicate!
        const pw = 220, ph = 160;
        const playerQH = createRgba(pw, ph, [28, 26, 24]);
        drawInfiniteCard(playerQH, pw, ph, 44, 68, 46, 54, 'Q', 'H', 240);
        for (let f = 0; f < 8; f++) {
            now += 70;
            const pr = trk.stepOverlayZone('player', playerQH, pw, ph, 800, 560, now, {});
            emitted.push(...pr.emitted);
        }
        assert.strictEqual(emitted.length, 1, `Delayed Player overlay for same Q♥ MUST NOT duplicate Hole emit, got ${emitted.length}: ${JSON.stringify(emitted.map(e => e.rank + e.suit))}`);

        // Real 2nd Q♥ (8-deck pair!) slides over Hole -> Player overlay confirms at ~1.1s (BEFORE 1.9s Hole delay expires!)
        // -> Overlay absorbs pending Hole emit and emits ONCE (total 2, ZERO duplicates!)
        for (let f = 0; f < 6; f++) {
            now += 55;
            emitted.push(...trk.stepHole(cardH, hw, hh, now, {}));
        }
        const playerPairQH = new Uint8ClampedArray(playerQH);
        drawInfiniteCard(playerPairQH, pw, ph, 68, 48, 46, 54, 'Q', 'H', 242);
        for (let f = 0; f < 36; f++) {
            now += 65;
            emitted.push(...trk.stepHole(emptyH, hw, hh, now, {}));
            if (f >= 8) {
                const pr = trk.stepOverlayZone('player', playerPairQH, pw, ph, 800, 560, now, {});
                emitted.push(...pr.emitted);
            }
        }
        assert.strictEqual(emitted.length, 2, `Real 2nd Q♥ pair (Hole -> Player absorbed before 1.9s) must emit total 2 cards (0 duplicates), got ${emitted.length}: ${JSON.stringify(emitted.map(e => e.rank + e.suit))}`);
        console.log('  [PASS] Steady Hole lock-in (0 flicker/minBoxConf duplicates), live cropRgba & bidirectional Hole<->Player dedup verified');
    }

    // 10. Tab 1 Calibration Controls Respected (paperLumMin, paperSatMax, rankConfMin, suitConfMin)
    {
        const pw = 220, ph = 160;
        // 10a. paperLumMin genuinely shifts Player zone luminance cutoff (no hard clamp at 176..206)
        const midCard = createRgba(pw, ph, [28, 26, 24]);
        drawInfiniteCard(midCard, pw, ph, 54, 58, 46, 54, '8', 'S', 188);
        const cfgLowLum = M.createDefaultConfig('infinite');
        cfgLowLum.colorCalib.paperLumMin = 150;
        cfgLowLum.tracker.minBoxConf = 0;
        const detLow = M.detectInfinitePlayerZone(midCard, pw, ph, 800, 560, ctx.infModel, cfgLowLum, {});
        assert.strictEqual(detLow.length, 1, `paperLumMin=150 should detect 188-lum Player card, got ${detLow.length}`);

        const cfgHighLum = M.createDefaultConfig('infinite');
        cfgHighLum.colorCalib.paperLumMin = 216;
        cfgHighLum.tracker.minBoxConf = 0;
        const detHigh = M.detectInfinitePlayerZone(midCard, pw, ph, 800, 560, ctx.infModel, cfgHighLum, {});
        assert.strictEqual(detHigh.length, 0, `paperLumMin=216 must reject 188-lum Player card, got ${detHigh.length}`);

        // 10b. paperSatMax genuinely controls Player zone saturation tolerance
        const warmCard = createRgba(pw, ph, [28, 26, 24]);
        drawInfiniteCard(warmCard, pw, ph, 54, 58, 46, 54, 'K', 'H', 230);
        // Tint white card paper slightly warm (saturation ~48)
        for (let i = 0; i < warmCard.length; i += 4) {
            if (warmCard[i] > 200 && warmCard[i + 1] > 200 && warmCard[i + 2] > 200) {
                warmCard[i + 1] = Math.max(0, warmCard[i + 1] - 12);
                warmCard[i + 2] = Math.max(0, warmCard[i + 2] - 48);
            }
        }
        const cfgStrictSat = M.createDefaultConfig('infinite');
        cfgStrictSat.colorCalib.paperSatMax = 24;
        cfgStrictSat.tracker.minBoxConf = 0;
        const detStrictSat = M.detectInfinitePlayerZone(warmCard, pw, ph, 800, 560, ctx.infModel, cfgStrictSat, {});
        assert.strictEqual(detStrictSat.length, 0, `paperSatMax=24 must reject sat=48 warm paper, got ${detStrictSat.length}`);

        const cfgWideSat = M.createDefaultConfig('infinite');
        cfgWideSat.colorCalib.paperSatMax = 68;
        cfgWideSat.tracker.minBoxConf = 0;
        const detWideSat = M.detectInfinitePlayerZone(warmCard, pw, ph, 800, 560, ctx.infModel, cfgWideSat, {});
        assert.strictEqual(detWideSat.length, 1, `paperSatMax=68 should accept sat=48 warm paper, got ${detWideSat.length}`);

        // 10c. rankConfMin & suitConfMin respected in classification & fallback
        const cfgStrictConf = M.createDefaultConfig('infinite');
        cfgStrictConf.tracker.minBoxConf = 0;
        cfgStrictConf.tracker.rankConfMin = 1.01;
        cfgStrictConf.tracker.suitConfMin = 1.01;
        const detStrictConf = M.detectInfinitePlayerZone(midCard, pw, ph, 800, 560, ctx.infModel, cfgStrictConf, {});
        assert.strictEqual(detStrictConf.length, 1, 'Card box stays detected when minBoxConf=0');
        assert.strictEqual(detStrictConf[0].rank, '', `rankConfMin=1.01 must withhold rank, got "${detStrictConf[0].rank}"`);
        assert.strictEqual(detStrictConf[0].suit, 'B', `suitConfMin=1.01 must fall back black suit to "B", got "${detStrictConf[0].suit}"`);

        console.log('  [PASS] Tab 1 calibration thresholds (paperLumMin, paperSatMax, rankConfMin, suitConfMin) respected end-to-end');
    }

    // 11. Split-Hand Relocation Anti-Duplicate Test (Center Pair -> Far Left/Right Split -> Hit -> Real 8-Deck Duplicate)
    {
        const cfgSplit = M.mergeConfig('infinite', {
            tracker: { confirmFrames: 3, emptyClearMs: 550, minBoxConf: 0.50 }
        });
        const trk = M.createInfiniteSlotTracker(() => cfgSplit, () => hydratedInf);
        const dw = 180, dh = 120;
        const dealerUp = createRgba(dw, dh, [24, 28, 34]);
        drawInfiniteCard(dealerUp, dw, dh, 28, 30, 44, 58, 'A', 'D', 240);

        const emptyP = createRgba(zw, zh, [24, 28, 34]);

        // Phase A: Initial center pair [2♦, 2♠] dealt in center of Player zone
        const centerPair = createRgba(zw, zh, [24, 28, 34]);
        blitShearedCard(centerPair, 126, 62, 46, 56, '2', 'D', 240, 0, 62);
        blitShearedCard(centerPair, 152, 44, 46, 56, '2', 'S', 242, 0, 44);

        let now = 1000;
        const playerEmits = [];
        for (let f = 0; f < 6; f++) {
            now += 70;
            trk.stepOverlayZone('dealer', dealerUp, dw, dh, 960, 720, now, {});
            playerEmits.push(...trk.stepOverlayZone('player', centerPair, zw, zh, 960, 720, now, {}).emitted);
        }
        assert.deepStrictEqual(
            playerEmits.map(c => `${c.rank}${c.suit}`).sort(),
            ['2D', '2S'],
            `Initial center pair must emit [2D, 2S], got ${JSON.stringify(playerEmits.map(c => c.rank + c.suit))}`
        );

        // Brief 800ms split transition gap while Dealer up-card is STILL active -> Player slots MUST survive!
        for (let f = 0; f < 12; f++) {
            now += 70;
            trk.stepOverlayZone('dealer', dealerUp, dw, dh, 960, 720, now, {});
            playerEmits.push(...trk.stepOverlayZone('player', emptyP, zw, zh, 960, 720, now, {}).emitted);
        }

        // Phase B: Player SPLITS! Both cards jump far apart to Left (slanted '/', smaller) & Right (slanted '\', smaller & dimmed)!
        const splitFrame = createRgba(zw, zh, [24, 28, 34]);
        blitShearedCard(splitFrame, 30, 88, 38, 42, '2', 'D', 238, -0.22, 88);
        blitShearedCard(splitFrame, 246, 88, 38, 42, '2', 'S', 148, +0.22, 88);
        for (let f = 0; f < 8; f++) {
            now += 70;
            trk.stepOverlayZone('dealer', dealerUp, dw, dh, 960, 720, now, {});
            playerEmits.push(...trk.stepOverlayZone('player', splitFrame, zw, zh, 960, 720, now, {}).emitted);
        }
        assert.strictEqual(
            playerEmits.length, 2,
            `Splitting [2D, 2S] far Left/Right MUST produce ZERO duplicates (expected 2 total), got ${playerEmits.length}: ${JSON.stringify(playerEmits.map(c => c.rank + c.suit))}`
        );

        // Phase C: Left split hand receives Hit #1 (7♠) -> MUST emit ONLY 7♠ (total 3)!
        const splitHit1 = createRgba(zw, zh, [24, 28, 34]);
        blitShearedCard(splitHit1, 30, 88, 38, 42, '2', 'D', 238, -0.22, 88);
        blitShearedCard(splitHit1, 56, 62, 38, 42, '7', 'S', 240, -0.22, 62);
        blitShearedCard(splitHit1, 246, 88, 38, 42, '2', 'S', 148, +0.22, 88);
        for (let f = 0; f < 8; f++) {
            now += 70;
            trk.stepOverlayZone('dealer', dealerUp, dw, dh, 960, 720, now, {});
            playerEmits.push(...trk.stepOverlayZone('player', splitHit1, zw, zh, 960, 720, now, {}).emitted);
        }
        assert.strictEqual(
            playerEmits.length, 3,
            `Hit 7♠ on split hand must emit exactly 1 new card (total 3), got ${playerEmits.length}: ${JSON.stringify(playerEmits.map(c => c.rank + c.suit))}`
        );
        assert.strictEqual(`${playerEmits[2].rank}${playerEmits[2].suit}`, '7S', '3rd emitted card must be 7♠');

        // Phase D: Left split hand receives a REAL 2nd 2♦ (8-deck shoe!) -> MUST emit 2♦ (total 4)!
        const splitHit2 = createRgba(zw, zh, [24, 28, 34]);
        blitShearedCard(splitHit2, 30, 88, 38, 42, '2', 'D', 238, -0.22, 88);
        blitShearedCard(splitHit2, 56, 62, 38, 42, '7', 'S', 240, -0.22, 62);
        blitShearedCard(splitHit2, 82, 36, 38, 42, '2', 'D', 242, -0.22, 36);
        blitShearedCard(splitHit2, 246, 88, 38, 42, '2', 'S', 148, +0.22, 88);
        for (let f = 0; f < 8; f++) {
            now += 70;
            trk.stepOverlayZone('dealer', dealerUp, dw, dh, 960, 720, now, {});
            playerEmits.push(...trk.stepOverlayZone('player', splitHit2, zw, zh, 960, 720, now, {}).emitted);
        }
        assert.strictEqual(
            playerEmits.length, 4,
            `Real 2nd 2♦ drawn onto split hand MUST emit (total 4), got ${playerEmits.length}: ${JSON.stringify(playerEmits.map(c => c.rank + c.suit))}`
        );
        assert.strictEqual(`${playerEmits[3].rank}${playerEmits[3].suit}`, '2D', '4th emitted card must be real 2nd 2♦');

        // Phase E: Identical same-suit pair split [8♥, 8♥] -> 0 duplicates on split!
        const trkSame = M.createInfiniteSlotTracker(() => cfgSplit, () => hydratedInf);
        const center8H = createRgba(zw, zh, [24, 28, 34]);
        blitShearedCard(center8H, 126, 62, 46, 56, '8', 'H', 240, 0, 62);
        blitShearedCard(center8H, 152, 44, 46, 56, '8', 'H', 242, 0, 44);
        const split8H = createRgba(zw, zh, [24, 28, 34]);
        blitShearedCard(split8H, 30, 88, 38, 42, '8', 'H', 238, -0.22, 88);
        blitShearedCard(split8H, 246, 88, 38, 42, '8', 'H', 148, +0.22, 88);
        const sameEmits = [];
        let t2 = 1000;
        for (let f = 0; f < 6; f++) {
            t2 += 70;
            sameEmits.push(...trkSame.stepOverlayZone('player', center8H, zw, zh, 960, 720, t2, {}).emitted);
        }
        for (let f = 0; f < 8; f++) {
            t2 += 70;
            sameEmits.push(...trkSame.stepOverlayZone('player', split8H, zw, zh, 960, 720, t2, {}).emitted);
        }
        assert.strictEqual(
            sameEmits.length, 2,
            `Identical-suit split [8H, 8H] MUST emit exactly 2 total (0 duplicates), got ${sameEmits.length}: ${JSON.stringify(sameEmits.map(c => c.rank + c.suit))}`
        );

        console.log('  [PASS] Split-hand relocation anti-duplicate ([2♦,2♠] & [8♥,8♥] split -> 0 dups, hits + real 8-deck 2♦ emitted)');
    }

    // 12. Dealer Displayed Card Anti-Duplicate (minBoxConf=0.80 dip + narrow-strip shift + same-color 9♦ reveal + round-end clear)
    {
        const cfgD = M.mergeConfig('infinite', {
            tracker: { confirmFrames: 4, emptyClearMs: 550, minBoxConf: 0.80, rankConfMin: 0.80, suitConfMin: 0.82 }
        });
        const trk = M.createInfiniteSlotTracker(() => cfgD, () => hydratedInf);
        const dw = 200, dh = 120;
        const emptyD = createRgba(dw, dh, [24, 28, 34]);
        const dealerAD = createRgba(dw, dh, [24, 28, 34]);
        drawInfiniteCard(dealerAD, dw, dh, 34, 28, 44, 62, 'A', 'D', 240);
        // Same physical card sitting in Dealer Overlay, but temporarily blurred/corrupted below minBoxConf=0.80!
        const dealerDip = createRgba(dw, dh, [24, 28, 34]);
        fillRect(dealerDip, dw, dh, 34, 28, 44, 62, [225, 225, 227]);
        fillRect(dealerDip, dw, dh, 40, 36, 12, 16, [185, 72, 76]); // blurry low-conf red smudge (physical card still there!)

        let now = 1000;
        const dealerEmits = [];
        // 1. Dealer displayed card A♦ confirms cleanly
        for (let f = 0; f < 7; f++) {
            now += 70;
            dealerEmits.push(...trk.stepOverlayZone('dealer', dealerAD, dw, dh, 960, 720, now, {}).emitted);
        }
        assert.deepStrictEqual(dealerEmits.map(c => `${c.rank}${c.suit}`), ['AD'], 'Initial Dealer up-card must emit [AD]');

        // 2. For 1.5 seconds (> emptyClearMs=550ms!), A♦ dips below minBoxConf=0.80 while still physically on screen -> MUST NOT clear or duplicate!
        for (let f = 0; f < 22; f++) {
            now += 70;
            dealerEmits.push(...trk.stepOverlayZone('dealer', dealerDip, dw, dh, 960, 720, now, {}).emitted);
        }
        // Returns to crisp A♦ -> MUST STILL BE 1 TOTAL (0 duplicates!)
        for (let f = 0; f < 8; f++) {
            now += 70;
            dealerEmits.push(...trk.stepOverlayZone('dealer', dealerAD, dw, dh, 960, 720, now, {}).emitted);
        }
        assert.strictEqual(
            dealerEmits.length, 1,
            `Dealer displayed A♦ dipping < minBoxConf for 1.5s MUST NOT duplicate, got ${dealerEmits.length}: ${JSON.stringify(dealerEmits.map(c => c.rank + c.suit))}`
        );

        // 3. Dealer reveals Card #2 = 9♦ (SAME COLOR RED!), shifting A♦ left into a narrower strip while 9♦ overlaps A♦'s old box!
        const dealerReveal = createRgba(dw, dh, [24, 28, 34]);
        drawInfiniteCard(dealerReveal, dw, dh, 18, 28, 44, 62, 'A', 'D', 240);
        // Subtle 1px seam + overlapping Card #2 (9♦) covering right half of A♦
        fillRect(dealerReveal, dw, dh, 42, 28, 2, 62, [165, 168, 172]);
        drawInfiniteCard(dealerReveal, dw, dh, 44, 28, 44, 62, '9', 'D', 242);
        for (let f = 0; f < 8; f++) {
            now += 70;
            dealerEmits.push(...trk.stepOverlayZone('dealer', dealerReveal, dw, dh, 960, 720, now, {}).emitted);
        }
        assert.deepStrictEqual(
            dealerEmits.map(c => `${c.rank}${c.suit}`),
            ['AD', '9D'],
            `Dealer reveal of same-color 9♦ next to shifted A♦ strip must emit ONLY [AD, 9D], got ${JSON.stringify(dealerEmits.map(c => c.rank + c.suit))}`
        );

        // 4. Round ends: Dealer overlay actually disappears into empty dark table for > 550ms -> clears -> next round A♦ emits cleanly!
        for (let f = 0; f < 12; f++) {
            now += 70;
            dealerEmits.push(...trk.stepOverlayZone('dealer', emptyD, dw, dh, 960, 720, now, {}).emitted);
        }
        for (let f = 0; f < 7; f++) {
            now += 70;
            dealerEmits.push(...trk.stepOverlayZone('dealer', dealerAD, dw, dh, 960, 720, now, {}).emitted);
        }
        assert.deepStrictEqual(
            dealerEmits.map(c => `${c.rank}${c.suit}`),
            ['AD', '9D', 'AD'],
            `After true round-end empty table, next round A♦ must emit cleanly, got ${JSON.stringify(dealerEmits.map(c => c.rank + c.suit))}`
        );
        console.log('  [PASS] Dealer displayed card anti-duplicate (1.5s minBoxConf dip + same-color 9♦ reveal shift + round-end clear)');
    }

    // 13. Fast Dealer Bust-Card Recognition (~66ms 2-frame lock-in + 1-frame flash bust flush with live cropRgba)
    {
        const cfgFastD = M.mergeConfig('infinite', {
            tracker: { confirmFrames: 5, dealerConfirmFrames: 2, emptyClearMs: 550, minBoxConf: 0.80, rankConfMin: 0.80, suitConfMin: 0.82 }
        });
        const trk = M.createInfiniteSlotTracker(() => cfgFastD, () => hydratedInf);
        const dw = 200, dh = 120;
        const emptyD = createRgba(dw, dh, [24, 28, 34]);
        const d1 = createRgba(dw, dh, [24, 28, 34]);
        drawInfiniteCard(d1, dw, dh, 18, 28, 44, 62, '7', 'H', 240);

        const d2Bust = createRgba(dw, dh, [24, 28, 34]);
        drawInfiniteCard(d2Bust, dw, dh, 18, 28, 44, 62, '7', 'H', 240);
        fillRect(d2Bust, dw, dh, 42, 28, 2, 62, [165, 168, 172]);
        drawInfiniteCard(d2Bust, dw, dh, 44, 28, 44, 62, 'K', 'S', 242);

        let now = 1000;
        const emits = [];
        // Card #1 (7♥) locks in within ONLY 2 crisp ticks at 33ms (~66ms, NOT 5 frames!)
        for (let f = 0; f < 3; f++) {
            now += 34;
            emits.push(...trk.stepOverlayZone('dealer', d1, dw, dh, 960, 720, now, {}).emitted);
        }
        assert.deepStrictEqual(emits.map(c => `${c.rank}${c.suit}`), ['7H'], `Dealer 7♥ must lock in <=3 ticks (2 confirmFrames), got ${JSON.stringify(emits.map(c => c.rank + c.suit))}`);

        // Now Dealer bust card K♠ flashes briefly for JUST 2 ticks (~68ms) (1 motion-settled + 1 crisp frame) before vanishing immediately!
        // Tick 1 (motion settling) + Tick 2 (1 crisp seenFrame) -> then immediately empty!
        now += 34;
        emits.push(...trk.stepOverlayZone('dealer', d2Bust, dw, dh, 960, 720, now, {}).emitted);
        now += 34;
        emits.push(...trk.stepOverlayZone('dealer', d2Bust, dw, dh, 960, 720, now, {}).emitted);
        for (let f = 0; f < 16; f++) {
            now += 40;
            emits.push(...trk.stepOverlayZone('dealer', emptyD, dw, dh, 960, 720, now, {}).emitted);
        }
        assert.deepStrictEqual(
            emits.map(c => `${c.rank}${c.suit}`),
            ['7H', 'KS'],
            `Fast Dealer bust card K♠ must emit even on brief flash before vanish, got ${JSON.stringify(emits.map(c => c.rank + c.suit))}`
        );
        assert(emits[1].cropRgba && emits[1].cropW >= 30 && emits[1].cropH >= 50, 'Dealer bust card must carry live cropRgba snapshot');
        console.log('  [PASS] Fast Dealer bust-card recognition (2-frame ~66ms lock-in + brief-flash bust flush w/ live cropRgba)');
    }

    // 14. Golden "YOU WIN" Coins & Orange-Gold Sparkle Filter (Motion Gate Immunity + Ink/Seam Immunity)
    {
        // 14a. Color predicate separation
        assert.strictEqual(M.isGoldCoinOrSparkle(245, 206, 62), true, 'Bright gold coin must be filtered');
        assert.strictEqual(M.isGoldCoinOrSparkle(175, 132, 40), true, 'Shaded gold coin must be filtered');
        assert.strictEqual(M.isGoldCoinOrSparkle(248, 158, 70), true, 'Orange-gold sparkle must be filtered');
        assert.strictEqual(M.isGoldCoinOrSparkle(250, 222, 148), true, 'Gold glow over white card must be filtered');
        assert.strictEqual(M.isGoldCoinOrSparkle(210, 42, 46), false, 'Crimson red card ink must NEVER be filtered');
        assert.strictEqual(M.isGoldCoinOrSparkle(222, 95, 90), false, 'Lighter compressed red ink must NEVER be filtered');
        assert.strictEqual(M.isGoldCoinOrSparkle(242, 242, 244), false, 'White card paper must NEVER be filtered');
        assert.strictEqual(M.isGoldCoinOrSparkle(26, 28, 32), false, 'Black card ink must NEVER be filtered');

        // 14b. Flying golden coins across Dealer zone must NOT freeze motion gate or slow/corrupt Dealer bust recognition!
        const cfgCoin = M.mergeConfig('infinite', {
            tracker: { confirmFrames: 5, dealerConfirmFrames: 2, motionMeanMax: 2.5, motionBlockMax: 12, minBoxConf: 0.50 }
        });
        const trk = M.createInfiniteSlotTracker(() => cfgCoin, () => hydratedInf);
        const dw = 200, dh = 120;
        const paintCoin = (buf, cx, cy, rad, rgb) => {
            for (let y = Math.max(0, cy - rad); y <= Math.min(dh - 1, cy + rad); y++) {
                for (let x = Math.max(0, cx - rad); x <= Math.min(dw - 1, cx + rad); x++) {
                    if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= rad * rad) {
                        const i = (y * dw + x) * 4;
                        buf[i] = rgb[0]; buf[i + 1] = rgb[1]; buf[i + 2] = rgb[2]; buf[i + 3] = 255;
                    }
                }
            }
        };
        const makeDealerCoinFrame = (stepIdx, withBust) => {
            const buf = createRgba(dw, dh, [24, 28, 34]);
            drawInfiniteCard(buf, dw, dh, 18, 28, 44, 62, '7', 'H', 240);
            if (withBust) {
                fillRect(buf, dw, dh, 42, 28, 2, 62, [165, 168, 172]);
                drawInfiniteCard(buf, dw, dh, 44, 28, 44, 62, 'K', 'S', 242);
                // Orange-gold starburst directly on the bottom/right of black K♠ (would fake red ink without filter!)
                paintCoin(buf, 80, 82, 7, [248, 162, 68]);
            }
            // 8 moving golden coins flying across the Dealer zone EVERY frame!
            for (let k = 0; k < 8; k++) {
                const cx = 14 + ((k * 27 + stepIdx * 17) % (dw - 28));
                const cy = (k % 2 === 0) ? (12 + ((stepIdx * 5 + k * 3) % 14)) : (98 + ((stepIdx * 3 + k * 4) % 14));
                paintCoin(buf, cx, cy, 8, (k % 2 === 0) ? [242, 204, 58] : [235, 178, 52]);
            }
            return buf;
        };

        // Direct motion-gate check: moving coins between step 0 and step 1 must yield ~0 motion!
        const f0 = makeDealerCoinFrame(0, true);
        const f1 = makeDealerCoinFrame(1, true);
        const m0 = M.measureFastMotion(null, f0, dw, dh, { ignoreGold: true });
        const m1 = M.measureFastMotion(m0.curSubLums, f1, dw, dh, { ignoreGold: true });
        assert(m1.meanDiff < 1.0 && m1.maxBlockDiff < 4.0,
            `Flying gold coins must yield ~0 motion when ignoreGold=true, got mean=${m1.meanDiff.toFixed(2)} maxBlock=${m1.maxBlockDiff.toFixed(2)}`);

        // End-to-end Dealer tracker under continuous rain of moving gold coins!
        let now = 1000;
        const coinEmits = [];
        for (let f = 0; f < 4; f++) {
            now += 34;
            coinEmits.push(...trk.stepOverlayZone('dealer', makeDealerCoinFrame(f, false), dw, dh, 960, 720, now, {}).emitted);
        }
        assert.deepStrictEqual(coinEmits.map(c => `${c.rank}${c.suit}`), ['7H'], `Dealer 7♥ must emit despite flying gold coins, got ${JSON.stringify(coinEmits.map(c => c.rank + c.suit))}`);

        // Dealer busts with black K♠ while 8 coins fly every frame AND orange-gold sparkle overlaps K♠!
        for (let f = 4; f < 8; f++) {
            now += 34;
            coinEmits.push(...trk.stepOverlayZone('dealer', makeDealerCoinFrame(f, true), dw, dh, 960, 720, now, {}).emitted);
        }
        assert.deepStrictEqual(
            coinEmits.map(c => `${c.rank}${c.suit}`),
            ['7H', 'KS'],
            `Dealer black bust card K♠ must lock in fast under flying gold coins & orange sparkle, got ${JSON.stringify(coinEmits.map(c => c.rank + c.suit))}`
        );
        console.log('  [PASS] Gold celebration coin & sparkle filter (0 motion freeze + 0 fake red ink on black bust card K♠)');
    }

    // 15. Cross-Zone Same-Card Regression: Player receives 7♦ first (Hole + Overlay), then Dealer receives 7♦ -> BOTH MUST EMIT!
    {
        const cfg7D = M.mergeConfig('infinite', {
            tracker: { confirmFrames: 4, dealerConfirmFrames: 2, minBoxConf: 0.50 }
        });
        const trk = M.createInfiniteSlotTracker(() => cfg7D, () => hydratedInf);
        const hw = 90, hh = 90, pw = 220, ph = 160, dw = 200, dh = 120;
        const emptyH = createRgba(hw, hh, [28, 26, 24]);
        const hole7D = createRgba(hw, hh, [28, 26, 24]);
        drawInfiniteCard(hole7D, hw, hh, 18, 16, 46, 54, '7', 'D', 240);
        const player7D = createRgba(pw, ph, [28, 26, 24]);
        drawInfiniteCard(player7D, pw, ph, 44, 68, 46, 54, '7', 'D', 240);
        const dealer7D = createRgba(dw, dh, [24, 28, 34]);
        drawInfiniteCard(dealer7D, dw, dh, 28, 28, 44, 62, '7', 'D', 240);

        let now = 2000;
        const allEmits = [];
        // 1. Player's 7♦ slides through FAST HOLE and releases at 1.9s -> Chip #1 (7D from hole)
        for (let f = 0; f < 6; f++) {
            now += 55;
            for (const c of trk.stepHole(hole7D, hw, hh, now, {})) allEmits.push({ zone: 'hole', card: `${c.rank}${c.suit}` });
        }
        for (let f = 0; f < 38; f++) {
            now += 60;
            for (const c of trk.stepHole(emptyH, hw, hh, now, {})) allEmits.push({ zone: 'hole', card: `${c.rank}${c.suit}` });
        }
        assert.deepStrictEqual(allEmits, [{ zone: 'hole', card: '7D' }], 'Player 7♦ emitted via Hole first');

        // 2. 0.2s later, Dealer receives a SECOND 7♦ in DEALER OVERLAY -> MUST NOT be suppressed by Player's Hole 7♦!
        for (let f = 0; f < 4; f++) {
            now += 35;
            for (const c of trk.stepOverlayZone('dealer', dealer7D, dw, dh, 960, 720, now, {}).emitted) {
                allEmits.push({ zone: 'dealer', card: `${c.rank}${c.suit}` });
            }
        }
        assert.deepStrictEqual(
            allEmits,
            [{ zone: 'hole', card: '7D' }, { zone: 'dealer', card: '7D' }],
            `Dealer 7♦ MUST emit even right after Player 7♦ via Hole, got ${JSON.stringify(allEmits)}`
        );

        // 3. Player Overlay then confirms Player's 7♦ -> STILL deduplicated against Hole (total stays 2: 1 Player + 1 Dealer)!
        for (let f = 0; f < 8; f++) {
            now += 65;
            for (const c of trk.stepOverlayZone('player', player7D, pw, ph, 800, 560, now, {}).emitted) {
                allEmits.push({ zone: 'player', card: `${c.rank}${c.suit}` });
            }
        }
        assert.strictEqual(allEmits.length, 2, `Player Overlay must still dedup against Hole (total 2: Player 7♦ + Dealer 7♦), got ${JSON.stringify(allEmits)}`);

        // 4. Also test reverse timing: Player 7♦ pending in Hole -> Dealer 7♦ confirms at 0.3s -> Dealer does NOT steal Player's pending Hole 7♦!
        const trk2 = M.createInfiniteSlotTracker(() => cfg7D, () => hydratedInf);
        const emits2 = [];
        let t2 = 5000;
        for (let f = 0; f < 6; f++) {
            t2 += 55;
            for (const c of trk2.stepHole(hole7D, hw, hh, t2, {})) emits2.push({ zone: 'hole', card: `${c.rank}${c.suit}` });
        }
        for (let f = 0; f < 4; f++) {
            t2 += 35;
            for (const c of trk2.stepOverlayZone('dealer', dealer7D, dw, dh, 960, 720, t2, {}).emitted) {
                emits2.push({ zone: 'dealer', card: `${c.rank}${c.suit}` });
            }
            for (const c of trk2.stepHole(emptyH, hw, hh, t2, {})) emits2.push({ zone: 'hole', card: `${c.rank}${c.suit}` });
        }
        for (let f = 0; f < 38; f++) {
            t2 += 60;
            for (const c of trk2.stepHole(emptyH, hw, hh, t2, {})) emits2.push({ zone: 'hole', card: `${c.rank}${c.suit}` });
        }
        assert.deepStrictEqual(
            emits2,
            [{ zone: 'dealer', card: '7D' }, { zone: 'hole', card: '7D' }],
            `Dealer 7♦ confirming while Player 7♦ is pending in Hole must emit BOTH cards, got ${JSON.stringify(emits2)}`
        );
        console.log('  [PASS] Cross-zone identical card (Player 7♦ + Dealer 7♦): both emit cleanly with 0 false suppression');
    }

    // 16. Dealer Wearing Bright White Shirt / Sleeve Inside DEALER Box (Standalone + Dimmed + Touching Cards)
    {
        const cfgShirt = M.mergeConfig('infinite', { tracker: { minBoxConf: 0.50 } });
        const dw = 220, dh = 120;
        const paintWhiteSleeve = (buf, xStart) => {
            // Slanted bright white dress shirt sleeve touching top, right & bottom borders (with subtle fabric folds)
            for (let y = 0; y < dh; y++) {
                const lx0 = Math.max(0, xStart + Math.round((y - 20) * 0.14));
                const lx1 = Math.min(dw - 1, lx0 + 68);
                for (let x = lx0; x <= lx1; x++) {
                    const fold = ((x + y) % 19 < 2) ? -14 : 0;
                    const i = (y * dw + x) * 4;
                    buf[i] = 232 + fold; buf[i + 1] = 231 + fold; buf[i + 2] = 234 + fold; buf[i + 3] = 255;
                }
            }
        };

        // 16a. Exact screenshot scenario: Dealer 7♥ (h=48) on left + tall white shirt sleeve (h=120) on right
        const s1 = createRgba(dw, dh, [34, 30, 28]);
        drawInfiniteCard(s1, dw, dh, 38, 28, 36, 48, '7', 'H', 240);
        paintWhiteSleeve(s1, 152);
        const det1 = M.detectInfiniteDealerZone(s1, dw, dh, 960, 720, hydratedInf, cfgShirt, {});
        assert.deepStrictEqual(
            det1.map(c => `${c.rank}${c.suit}`),
            ['7H'],
            `Dealer 7♥ alongside tall white shirt sleeve must still detect [7H], got ${JSON.stringify(det1.map(c => c.rank + c.suit))}`
        );

        // 16b. Dimmed Dealer 7♥ (sitting out, lum=154) + bright white shirt sleeve (lum=232) on right -> dimmed fallback must still trigger!
        const s2 = createRgba(dw, dh, [34, 30, 28]);
        drawInfiniteCard(s2, dw, dh, 38, 28, 36, 48, '7', 'H', 154);
        paintWhiteSleeve(s2, 152);
        const det2 = M.detectInfiniteDealerZone(s2, dw, dh, 960, 720, hydratedInf, cfgShirt, {});
        assert.deepStrictEqual(
            det2.map(c => `${c.rank}${c.suit}`),
            ['7H'],
            `Dimmed Dealer 7♥ alongside bright white shirt sleeve must trigger dimmed fallback & detect [7H], got ${JSON.stringify(det2.map(c => c.rank + c.suit))}`
        );

        // 16c. 2-card Dealer hand [A♦, K♠] physically TOUCHING the white shirt sleeve on the right!
        const s3 = createRgba(dw, dh, [34, 30, 28]);
        paintWhiteSleeve(s3, 108);
        drawInfiniteCard(s3, dw, dh, 36, 28, 44, 62, 'A', 'D', 240);
        // Add real Evolution bottom-left diamond pip on A♦ (visible when Card #2 overlaps right half!)
        stampSuitPip(s3, dw, dh, 47, 72, 6.2, 'D', [215, 34, 42]);
        // Realistic light-grey card overlap seam (lum ~196 -> single white component touching white sleeve!)
        fillRect(s3, dw, dh, 62, 28, 2, 62, [196, 198, 202]);
        drawInfiniteCard(s3, dw, dh, 64, 28, 44, 62, 'K', 'S', 242);
        const det3 = M.detectInfiniteDealerZone(s3, dw, dh, 960, 720, hydratedInf, cfgShirt, {});
        assert.deepStrictEqual(
            det3.map(c => `${c.rank}${c.suit}`),
            ['AD', 'KS'],
            `Dealer hand [A♦, K♠] physically touching white shirt sleeve must separate cleanly, got ${JSON.stringify(det3.map(c => c.rank + c.suit))}`
        );

        // 16d. Dealer's shaded white dress shirt (lum ~206) DIRECTLY BEHIND 7♥ (lum=244) on all 4 sides!
        const s4 = createRgba(dw, dh, [206, 205, 210]);
        drawInfiniteCard(s4, dw, dh, 38, 28, 36, 48, '7', 'H', 244);
        const det4 = M.detectInfiniteDealerZone(s4, dw, dh, 960, 720, hydratedInf, cfgShirt, {});
        assert.deepStrictEqual(
            det4.map(c => `${c.rank}${c.suit}`),
            ['7H'],
            `Dealer 7♥ directly in front of shaded white dress shirt must separate via high-luma pass, got ${JSON.stringify(det4.map(c => c.rank + c.suit))}`
        );

        // 16e. Moving bright white sleeve waving back & forth on the right side of DEALER box every frame
        // must NEVER freeze or stall stationary 7♥ on the left!
        const cfgShirtWave = M.mergeConfig('infinite', {
            tracker: { dealerConfirmFrames: 2, motionMeanMax: 2.5, motionBlockMax: 12.0, minBoxConf: 0.50 }
        });
        const trkShirt = M.createInfiniteSlotTracker(() => cfgShirtWave, () => hydratedInf);
        let tS = 1000;
        const shirtEmits = [];
        for (let f = 0; f < 5; f++) {
            const frame = createRgba(dw, dh, [34, 30, 28]);
            drawInfiniteCard(frame, dw, dh, 38, 28, 36, 48, '7', 'H', 242);
            // Oscillate bright white sleeve wildly by 26px across the right side every single frame!
            paintWhiteSleeve(frame, (f % 2 === 0) ? 132 : 158);
            tS += 34;
            const res = trkShirt.stepOverlayZone('dealer', frame, dw, dh, 960, 720, tS, {});
            for (const c of res.emitted) shirtEmits.push(`${c.rank}${c.suit}`);
        }
        assert.deepStrictEqual(
            shirtEmits,
            ['7H'],
            `Stationary Dealer 7♥ must still lock in & emit while bright white shirt sleeve waves on right, got ${JSON.stringify(shirtEmits)}`
        );
        console.log('  [PASS] Dealer white-shirt immunity verified (tall sleeve, dimmed card, touching [A♦,K♠], shirt-behind-card, waving sleeve)');
    }

    // 17. Player LOSE / BUST Indicator Obscuring Card #1 (Normal Hands + Left/Right Split Hands + Live Tracker)
    {
        // Paints Evolution's dark semi-transparent "(X) LOSE" / "(X) BUST" outcome indicator directly to the left
        // of Card #1 and overlapping Card #1's top-left corner (either clipping paper below growLum or darkening it).
        const paintOutcomeBadge = (buf, cardX0, cardY0, cardW, cardH, overlapAlpha, overlapWFrac) => {
            const pillX0 = Math.max(0, cardX0 - Math.round(cardW * 0.95));
            const pillY0 = Math.max(0, cardY0 - 2);
            const pillY1 = Math.min(zh - 1, cardY0 + Math.round(cardH * 0.48));
            const pillSolidX1 = Math.min(zw - 1, cardX0 - 1);
            const fadeX1 = Math.min(zw - 1, cardX0 + Math.round(cardW * (overlapWFrac || 0.48)));

            // 1. Solid dark charcoal pill left of Card #1 + crisp white letters ("LOSE" / "BUST")
            fillRect(buf, zw, zh, pillX0, pillY0, Math.max(1, pillSolidX1 - pillX0 + 1), pillY1 - pillY0 + 1, [16, 16, 18]);
            // White uppercase text strokes inside the dark pill
            for (let gx = pillX0 + 4; gx < pillSolidX1 - 3; gx += 6) {
                fillRect(buf, zw, zh, gx, pillY0 + 4, 3, Math.max(6, (pillY1 - pillY0) - 8), [226, 226, 228]);
            }
            // 2. Semi-transparent dark shadow overlapping Card #1's top-left corner (right over the rank glyph!)
            for (let y = pillY0; y <= pillY1; y++) {
                for (let x = cardX0; x <= fadeX1; x++) {
                    const t = (x - cardX0) / Math.max(1, fadeX1 - cardX0);
                    const a = overlapAlpha * (1.0 - 0.35 * t);
                    const i = (y * zw + x) * 4;
                    buf[i]     = Math.round(buf[i]     * (1 - a) + 18 * a);
                    buf[i + 1] = Math.round(buf[i + 1] * (1 - a) + 18 * a);
                    buf[i + 2] = Math.round(buf[i + 2] * (1 - a) + 20 * a);
                }
            }
        };

        const feltBg = [72, 62, 54]; // Evolution warm brown felt

        // 17a. Exact user screenshot scenario: Normal hand [7♣, 8♦] -> clean first, then obscured by LOSE!
        const nClean = createRgba(zw, zh, feltBg);
        blitShearedCard(nClean, 118, 66, 46, 52, '7', 'C', 242, 0, 90);
        blitShearedCard(nClean, 144, 42, 46, 52, '8', 'D', 242, 0, 90);
        const detNClean = M.detectInfinitePlayerZone(nClean, zw, zh, 1280, 720, hydratedInf, infCfg, {});
        assert.deepStrictEqual(
            detNClean.map(c => `${c.rank}${c.suit}`),
            ['7C', '8D'],
            `Unobscured normal hand [7♣, 8♦] must detect both cards, got ${JSON.stringify(detNClean.map(c => c.rank + c.suit))}`
        );

        // Heavy top-clip LOSE overlay (alpha=0.72 -> top half of 7♣ falls below growLum, clipping box height!)
        const nLoseClip = new Uint8ClampedArray(nClean);
        paintOutcomeBadge(nLoseClip, 118, 66, 46, 52, 0.72, 0.55);
        const detNLoseClip = M.detectInfinitePlayerZone(nLoseClip, zw, zh, 1280, 720, hydratedInf, infCfg, {});
        assert.deepStrictEqual(
            detNLoseClip.map(c => `${c.rank}${c.suit}`),
            ['8D'],
            `LOSE top-clipped 7♣ must NEVER produce a false 9♣/misread; only unobscured [8D] should detect, got ${JSON.stringify(detNLoseClip.map(c => c.rank + c.suit))}`
        );

        // Milder translucent LOSE overlay (alpha=0.40 -> growLum keeps box near full height, darkens top-left!)
        const nLoseDark = new Uint8ClampedArray(nClean);
        paintOutcomeBadge(nLoseDark, 118, 66, 46, 52, 0.40, 0.46);
        const detNLoseDark = M.detectInfinitePlayerZone(nLoseDark, zw, zh, 1280, 720, hydratedInf, infCfg, {});
        assert.deepStrictEqual(
            detNLoseDark.map(c => `${c.rank}${c.suit}`),
            ['8D'],
            `LOSE darkened-top-left 7♣ must be rejected cleanly while keeping [8D], got ${JSON.stringify(detNLoseDark.map(c => c.rank + c.suit))}`
        );

        // 17b. Normal 3-card BUST hand [7♣, 8♦, K♠]: BUST indicator obscures Card #1 (7♣) while bust card K♠ stays crisp!
        const nBust = createRgba(zw, zh, feltBg);
        blitShearedCard(nBust, 102, 74, 46, 52, '7', 'C', 242, 0, 90);
        blitShearedCard(nBust, 128, 50, 46, 52, '8', 'D', 242, 0, 90);
        blitShearedCard(nBust, 154, 26, 46, 52, 'K', 'S', 242, 0, 90);
        paintOutcomeBadge(nBust, 102, 74, 46, 52, 0.72, 0.54);
        const detNBust = M.detectInfinitePlayerZone(nBust, zw, zh, 1280, 720, hydratedInf, infCfg, {});
        assert.deepStrictEqual(
            detNBust.map(c => `${c.rank}${c.suit}`),
            ['8D', 'KS'],
            `3-card BUST hand with BUST badge over 7♣ must still read [8D, KS] cleanly with 0 misreads, got ${JSON.stringify(detNBust.map(c => c.rank + c.suit))}`
        );

        // 17c. SPLIT HANDS (Left '/' + Right '\'):
        //   Left Split [7♣, 8♦, K♠] busts (BUST indicator obscures Left Card #1 7♣, both bright & dimmed!),
        //   Right Split [7♦, 9♥] first active unobscured, then finished with LOSE obscuring Right Card #1 7♦!
        for (const leftLum of [240, 162]) {
            const spBustL = createRgba(zw, zh, feltBg);
            blitShearedCard(spBustL, 42, 74, 44, 48, '7', 'C', leftLum, -0.18, 74);
            blitShearedCard(spBustL, 64, 52, 44, 48, '8', 'D', leftLum, -0.18, 74);
            blitShearedCard(spBustL, 86, 30, 44, 48, 'K', 'S', leftLum, -0.18, 74);
            // Right Split unobscured
            blitShearedCard(spBustL, 198, 66, 44, 48, '7', 'D', 240, +0.18, 74);
            blitShearedCard(spBustL, 220, 44, 44, 48, '9', 'H', 240, +0.18, 74);
            // Paint BUST badge over Left Split Card #1 (7♣)
            paintOutcomeBadge(spBustL, 42, 74, 44, 48, 0.72, 0.52);

            const detSp1 = M.detectInfinitePlayerZone(spBustL, zw, zh, 1480, 920, hydratedInf, infCfg, {});
            assert.deepStrictEqual(
                detSp1.map(c => `${c.rank}${c.suit}`),
                ['8D', 'KS', '7D', '9H'],
                `Split Left BUST (leftLum=${leftLum}) must reject obscured Left 7♣ while keeping [8D, KS, 7D, 9H], got ${JSON.stringify(detSp1.map(c => c.rank + c.suit))}`
            );

            // Now Right Split ALSO finishes with LOSE badge over Right Split Card #1 (7♦)!
            const spBothLose = new Uint8ClampedArray(spBustL);
            paintOutcomeBadge(spBothLose, 198, 66, 44, 48, 0.72, 0.52);
            const detSp2 = M.detectInfinitePlayerZone(spBothLose, zw, zh, 1480, 920, hydratedInf, infCfg, {});
            assert.deepStrictEqual(
                detSp2.map(c => `${c.rank}${c.suit}`),
                ['8D', 'KS', '9H'],
                `Split Left BUST + Right LOSE (leftLum=${leftLum}) must reject BOTH obscured Card #1s while keeping [8D, KS, 9H], got ${JSON.stringify(detSp2.map(c => c.rank + c.suit))}`
            );
        }

        // 17d. End-to-end live stepOverlayZone('player') round progression:
        //      Normal [7♣, 8♦] emits cleanly -> LOSE appears over 7♣ for 10 frames -> 0 false emissions!
        //      Then Split round: [7♣, 8♦] | [7♦, 9♥] -> Left busts with K♠ + BUST badge -> Right draws Q♣ + LOSE badge -> 0 false emissions!
        const cfgOutcome = M.mergeConfig('infinite', { tracker: { confirmFrames: 3, minBoxConf: 0.50 } });
        const trkOut = M.createInfiniteSlotTracker(() => cfgOutcome, () => hydratedInf);
        let tO = 1000;
        const nEmits = [];
        for (let f = 0; f < 6; f++) {
            tO += 60;
            nEmits.push(...trkOut.stepOverlayZone('player', nClean, zw, zh, 1280, 720, tO, {}).emitted.map(c => `${c.rank}${c.suit}`));
        }
        assert.deepStrictEqual(nEmits, ['7C', '8D'], `Normal clean deal must emit [7C, 8D], got ${JSON.stringify(nEmits)}`);
        for (let f = 0; f < 10; f++) {
            tO += 60;
            nEmits.push(...trkOut.stepOverlayZone('player', nLoseClip, zw, zh, 1280, 720, tO, {}).emitted.map(c => `${c.rank}${c.suit}`));
        }
        assert.deepStrictEqual(nEmits, ['7C', '8D'], `LOSE overlay after deal must emit ZERO bogus cards, got ${JSON.stringify(nEmits)}`);

        // Split live tracker round
        const trkSpOut = M.createInfiniteSlotTracker(() => cfgOutcome, () => hydratedInf);
        const spStart = createRgba(zw, zh, feltBg);
        blitShearedCard(spStart, 42, 74, 44, 48, '7', 'C', 240, -0.18, 74);
        blitShearedCard(spStart, 64, 52, 44, 48, '8', 'D', 240, -0.18, 74);
        blitShearedCard(spStart, 198, 66, 44, 48, '7', 'D', 162, +0.18, 74);
        blitShearedCard(spStart, 220, 44, 44, 48, '9', 'H', 162, +0.18, 74);

        const spStep2 = createRgba(zw, zh, feltBg);
        blitShearedCard(spStep2, 42, 74, 44, 48, '7', 'C', 162, -0.18, 74);
        blitShearedCard(spStep2, 64, 52, 44, 48, '8', 'D', 162, -0.18, 74);
        blitShearedCard(spStep2, 86, 30, 44, 48, 'K', 'S', 162, -0.18, 74);
        paintOutcomeBadge(spStep2, 42, 74, 44, 48, 0.72, 0.52);
        blitShearedCard(spStep2, 198, 66, 44, 48, '7', 'D', 240, +0.18, 74);
        blitShearedCard(spStep2, 220, 44, 44, 48, '9', 'H', 240, +0.18, 74);

        const spStep3 = new Uint8ClampedArray(spStep2);
        blitShearedCard(spStep3, 242, 22, 44, 48, 'Q', 'C', 240, +0.18, 74);
        paintOutcomeBadge(spStep3, 198, 66, 44, 48, 0.72, 0.52);

        const spEmits = [];
        for (const frame of [spStart, spStep2, spStep3]) {
            for (let f = 0; f < 6; f++) {
                tO += 60;
                spEmits.push(...trkSpOut.stepOverlayZone('player', frame, zw, zh, 1480, 920, tO, {}).emitted.map(c => `${c.rank}${c.suit}`));
            }
        }
        assert.deepStrictEqual(
            spEmits,
            ['7C', '8D', '7D', '9H', 'KS', 'QC'],
            `Split live tracker with Left BUST & Right LOSE badges must emit exact 6 cards with 0 bogus misreads, got ${JSON.stringify(spEmits)}`
        );
        console.log('  [PASS] Player LOSE/BUST Card #1 obscuration immunity verified (Normal, 3-card BUST, Left/Right Split + Live Tracker)');
    }

    // 19. Covered Dealer Card Anti-Duplicate (10♣ covered by 3♠ -> narrowed strip misread as K♣ -> ZERO duplicates!
    //     + Real 2nd 10♣ on right MUST NOT steal S0 and MUST emit cleanly, both when strip is detected & when strip dips!)
    {
        const dw = 220, dh = 120;
        const bg = [24, 28, 34];

        const f1_up = createRgba(dw, dh, bg);
        drawInfiniteCard(f1_up, dw, dh, 22, 26, 44, 62, '10', 'C', 240);
        // Grey face-down hole card sitting to the right of 10♣
        fillRect(f1_up, dw, dh, 66, 26, 42, 62, [136, 138, 142]);

        const f2_cov = createRgba(dw, dh, bg);
        // Narrowed left strip at exact same left edge x=22, deliberately distorted to read as K♣,
        // joined to right card 3♠ by a realistic Evolution light-grey 1px card border seam (~196 lum)!
        drawInfiniteCard(f2_cov, dw, dh, 22, 26, 44, 62, 'K', 'C', 240);
        fillRect(f2_cov, dw, dh, 46, 26, 2, 62, [196, 198, 202]);
        drawInfiniteCard(f2_cov, dw, dh, 48, 26, 44, 62, '3', 'S', 242);

        const f3_cov = createRgba(dw, dh, bg);
        drawInfiniteCard(f3_cov, dw, dh, 22, 26, 44, 62, 'K', 'C', 240);
        fillRect(f3_cov, dw, dh, 46, 26, 2, 62, [196, 198, 202]);
        // Narrowed Card #2 strip at x=48 distorted to read as 8♠, covered on right by new Card #3 = 5♣!
        drawInfiniteCard(f3_cov, dw, dh, 48, 26, 44, 62, '8', 'S', 242);
        fillRect(f3_cov, dw, dh, 72, 26, 2, 62, [196, 198, 202]);
        drawInfiniteCard(f3_cov, dw, dh, 74, 26, 44, 62, '5', 'C', 242);

        const fB_cov = createRgba(dw, dh, bg);
        drawInfiniteCard(fB_cov, dw, dh, 22, 26, 44, 62, 'K', 'C', 240);
        fillRect(fB_cov, dw, dh, 46, 26, 2, 62, [196, 198, 202]);
        drawInfiniteCard(fB_cov, dw, dh, 48, 26, 44, 62, '10', 'C', 242);

        // Verify the distorted K♣ strip IS actively detected at minBoxConf=0.45 so the test genuinely exercises covered-strip locking!
        const cfgDet = M.mergeConfig('infinite', {
            tracker: { dealerConfirmFrames: 2, emptyClearMs: 550, minBoxConf: 0.45, rankConfMin: 0.50, suitConfMin: 0.65 }
        });
        const detF2 = M.detectInfiniteDealerZone(f2_cov, dw, dh, 960, 720, hydratedInf, cfgDet, { minInk: 24.0, minWhitePx: 60 });
        assert(detF2.length === 2 && detF2[0].rank === 'K' && detF2[1].rank === '3',
            `Expected distorted left strip KC + right card 3S both detected, got ${JSON.stringify(detF2.map(c => c.rank + c.suit))}`);

        for (const minBc of [0.45, 0.72]) {
            const cfgCov = M.mergeConfig('infinite', {
                tracker: { dealerConfirmFrames: 2, emptyClearMs: 550, minBoxConf: minBc, rankConfMin: 0.50, suitConfMin: 0.65 }
            });
            // Scenario A: 10♣ -> covered (misread K♣) + 3♠ -> covered (misread 8♠) + 5♣ => MUST emit exact ['10C', '3S', '5C']!
            const trkA = M.createInfiniteSlotTracker(() => cfgCov, () => hydratedInf);
            let nowA = 1000;
            const emitsA = [];
            for (const frame of [f1_up, f2_cov, f3_cov]) {
                for (let f = 0; f < 5; f++) {
                    nowA += 34;
                    emitsA.push(...trkA.stepOverlayZone('dealer', frame, dw, dh, 960, 720, nowA, {}).emitted.map(c => `${c.rank}${c.suit}`));
                }
            }
            assert.deepStrictEqual(
                emitsA,
                ['10C', '3S', '5C'],
                `Covered Dealer strips (minBoxConf=${minBc}) MUST NOT duplicate; expected [10C, 3S, 5C], got ${JSON.stringify(emitsA)}`
            );

            // Scenario B: 10♣ -> covered (misread K♣) + REAL 2nd 10♣ on right => MUST emit exact ['10C', '10C']!
            const trkB = M.createInfiniteSlotTracker(() => cfgCov, () => hydratedInf);
            let nowB = 1000;
            const emitsB = [];
            for (const frame of [f1_up, fB_cov]) {
                for (let f = 0; f < 5; f++) {
                    nowB += 34;
                    emitsB.push(...trkB.stepOverlayZone('dealer', frame, dw, dh, 960, 720, nowB, {}).emitted.map(c => `${c.rank}${c.suit}`));
                }
            }
            assert.deepStrictEqual(
                emitsB,
                ['10C', '10C'],
                `Real 2nd Dealer 10C (minBoxConf=${minBc}) next to distorted covered 1st strip MUST emit [10C, 10C], got ${JSON.stringify(emitsB)}`
            );
        }
        console.log('  [PASS] Covered Dealer card anti-duplicate verified (10♣->K♣ & 3♠->8♠ distorted strips + real 2nd 10♣)');
    }

    // 20. Fast Center Hole Recognition Speed & Back-to-Back Resilience (even with legacy holeSettleMs=260 saved config!)
    {
        // Replicate exact saved config parameters (motionMeanMax=2.5, holeConfirmFrames=2, legacy holeSettleMs=260)
        const cfgFastHole = M.mergeConfig('infinite', {
            tracker: {
                motionMeanMax: 2.5,
                holeConfirmFrames: 2,
                holeSettleMs: 260,
                holeEmptyClearMs: 320,
                holeEmitDelayMs: 900,
                minBoxConf: 0.72,
                rankConfMin: 0.72,
                suitConfMin: 0.78
            }
        });
        const trk = M.createInfiniteSlotTracker(() => cfgFastHole, () => hydratedInf);
        const hw = 90, hh = 90;
        const emptyH = createRgba(hw, hh, [24, 28, 26]);
        const makeHoleCard = (r, s, ox, oy) => {
            const b = createRgba(hw, hh, [24, 28, 26]);
            drawInfiniteCard(b, hw, hh, ox, oy, 46, 54, r, s, 240);
            return b;
        };

        let now = 2000;
        const holeEmits = [];
        const tick = (frame, dt) => {
            now += dt;
            holeEmits.push(...trk.stepHole(frame, hw, hh, now, {}).map(c => `${c.rank}${c.suit}`));
        };

        // 1. Rapid sliding 3-frame pass (~90ms total!) of J♦ shifting slightly while sliding over scanner
        tick(emptyH, 30);
        tick(makeHoleCard('J', 'D', 15, 16), 30);
        tick(makeHoleCard('J', 'D', 17, 16), 30);
        tick(makeHoleCard('J', 'D', 18, 16), 30);
        for (let i = 0; i < 42; i++) tick(emptyH, 30);
        assert.deepStrictEqual(holeEmits, ['JD'], `Fast 90ms sliding Hole pass must emit [JD], got ${JSON.stringify(holeEmits)}`);

        // 2. Ultra-fast single crisp frame swipe (~30ms peak!) of A♠ -> rescued cleanly on exit!
        tick(makeHoleCard('A', 'S', 18, 16), 30);
        for (let i = 0; i < 42; i++) tick(emptyH, 30);
        assert.deepStrictEqual(holeEmits, ['JD', 'AS'], `Ultra-fast 1-frame crisp Hole swipe must emit [JD, AS], got ${JSON.stringify(holeEmits)}`);

        // 3. Rapid back-to-back distinct cards: 6♥ followed ONLY 90ms later (< holeEmptyClearMs!) by K♣!
        tick(makeHoleCard('6', 'H', 18, 16), 30);
        tick(makeHoleCard('6', 'H', 18, 16), 30);
        tick(makeHoleCard('6', 'H', 18, 16), 30);
        tick(emptyH, 30);
        tick(emptyH, 30);
        tick(emptyH, 30); // only 90ms empty gap!
        //Wait 250ms total past 6H commit so distinct-card gap >= 300ms
        tick(makeHoleCard('K', 'C', 18, 16), 120);
        tick(makeHoleCard('K', 'C', 18, 16), 60);
        tick(makeHoleCard('K', 'C', 18, 16), 60);
        tick(makeHoleCard('K', 'C', 18, 16), 60);
        tick(makeHoleCard('K', 'C', 18, 16), 60);
        for (let i = 0; i < 42; i++) tick(emptyH, 30);
        assert.deepStrictEqual(
            holeEmits,
            ['JD', 'AS', '6H', 'KC'],
            `Back-to-back distinct Hole cards (6H -> 90ms gap -> KC) must emit BOTH, got ${JSON.stringify(holeEmits)}`
        );
        console.log('  [PASS] Fast Center Hole recognition verified (90ms slide, 1-frame crisp rescue, 90ms back-to-back distinct card)');
    }

    // 21. Dealer Finger Occlusion Immunity on Physical Hole Cards (5♦, 10♦, 9♣ + Clean Card Non-Regression + Live stepHole)
    {
        // 21a. Color predicate separation across cool-lit rosy skin, warm peach/tan/brown skin, crimson ink, paper, felt, black ink
        assert.strictEqual(M.isDealerFingerSkin(206, 145, 142), true, 'Cool-lit rosy dealer skin must match');
        assert.strictEqual(M.isDealerFingerSkin(208, 131, 131), true, 'Rosy studio fingertip must match');
        assert.strictEqual(M.isDealerFingerSkin(145, 81, 78), true, 'Shaded rosy dealer finger must match');
        assert.strictEqual(M.isDealerFingerSkin(196, 148, 128), true, 'Warm peach dealer skin must match');
        assert.strictEqual(M.isDealerFingerSkin(120, 82, 66), true, 'Darker brown dealer skin must match');
        assert.strictEqual(M.isDealerFingerSkin(210, 38, 42), false, 'Crimson red card ink must NEVER match');
        assert.strictEqual(M.isDealerFingerSkin(170, 58, 60), false, 'Dimmed crimson red ink must NEVER match');
        assert.strictEqual(M.isDealerFingerSkin(242, 242, 244), false, 'White card paper must NEVER match');
        assert.strictEqual(M.isDealerFingerSkin(236, 232, 222), false, 'Warm off-white paper must NEVER match');
        assert.strictEqual(M.isDealerFingerSkin(220, 201, 190), false, 'Warm-tinted card paper edge must NEVER match');
        assert.strictEqual(M.isDealerFingerSkin(85, 77, 72), false, 'Dark table felt must NEVER match');
        assert.strictEqual(M.isDealerFingerSkin(106, 77, 73), false, 'Warm dark felt border must NEVER match');
        assert.strictEqual(M.isDealerFingerSkin(115, 100, 90), false, 'Light brown felt border must NEVER match');
        assert.strictEqual(M.isDealerFingerSkin(28, 30, 34), false, 'Black card ink must NEVER match');

        // Helper: draw 4-corner physical Hole card (upright top-left rank + top-right suit, 180°-rotated bottom-right rank + bottom-left suit)
        const stampRank180 = (rgba, w, h, x0, y0, rank, scale, col) => {
            const drawRotBmp = (bmp, ox, oy) => {
                const rows = bmp.length, cols = bmp[0].length;
                for (let r = 0; r < rows; r++) {
                    for (let c = 0; c < cols; c++) {
                        if (bmp[rows - 1 - r][cols - 1 - c] === '1') {
                            fillRect(rgba, w, h, ox + c * scale, oy + r * scale, scale, scale, col);
                        }
                    }
                }
            };
            if (rank === '10') {
                // Upright '10' has '1' left, '0' right -> rotated 180° has '0' left, '1' right!
                drawRotBmp(GLYPH_5X7['0'], x0, y0);
                drawRotBmp(GLYPH_5X7['1'], x0 + 5 * scale, y0);
            } else {
                drawRotBmp(GLYPH_5X7[rank], x0, y0);
            }
        };
        const stampSuitPip180 = (rgba, w, h, cx, cy, radius, suit, col) => {
            const tmpS = Math.ceil(radius * 2 + 6);
            const tmp = createRgba(tmpS, tmpS, [0, 0, 0]);
            const half = Math.floor(tmpS / 2);
            stampSuitPip(tmp, tmpS, tmpS, half, half, radius, suit, [255, 255, 255]);
            for (let y = 0; y < tmpS; y++) {
                for (let x = 0; x < tmpS; x++) {
                    if (tmp[(y * tmpS + x) * 4] > 128) {
                        const px = Math.round(cx + (half - x));
                        const py = Math.round(cy + (half - y));
                        if (px >= 0 && px < w && py >= 0 && py < h) {
                            const i = (py * w + px) * 4;
                            rgba[i] = col[0]; rgba[i + 1] = col[1]; rgba[i + 2] = col[2]; rgba[i + 3] = 255;
                        }
                    }
                }
            }
        };
        const makePhysicalHoleCard = (rank, suit, fingerOpts) => {
            const hw = 96, hh = 96;
            const buf = createRgba(hw, hh, [76, 66, 58]); // realistic warm dark-brown Evolution table felt
            const cx = 24, cy = 20, cw = 46, ch = 56;
            fillRect(buf, hw, hh, cx, cy, cw, ch, [238, 236, 234]);
            const isRed = (suit === 'H' || suit === 'D');
            const ink = isRed ? [208, 36, 42] : [26, 28, 34];
            if (!fingerOpts || !fingerOpts.hideTopLeft) {
                stampRank(buf, hw, hh, cx + 4, cy + 4, rank, 2, ink);
            }
            stampSuitPip(buf, hw, hh, cx + cw - 11, cy + 12, 5.8, suit, ink);
            if (!fingerOpts || !fingerOpts.hideBottom) {
                stampSuitPip180(buf, hw, hh, cx + 11, cy + ch - 12, 5.8, suit, ink);
                const brW = rank === '10' ? 18 : 10;
                stampRank180(buf, hw, hh, cx + cw - brW - 4, cy + ch - 18, rank, 2, ink);
            }
            if (fingerOpts && fingerOpts.fingerOverTopLeft) {
                // Dealer finger shaft entering from above the top card border (y = 0..cy+18)
                fillRect(buf, hw, hh, cx + 2, 0, 18, cy + 16, [206, 145, 142]);
                // Rosy studio fingertip + paler pink nail tip covering the top-left rank!
                fillRect(buf, hw, hh, cx + 4, cy + 14, 15, 7, [212, 156, 154]);
                fillRect(buf, hw, hh, cx + 6, cy + 19, 10, 4, [218, 174, 172]);
            }
            if (fingerOpts && fingerOpts.partialFingerOverTopLeft) {
                // Covers upper 75% of top-left rank, leaving a corrupted bottom sliver peeking out
                fillRect(buf, hw, hh, cx + 2, 0, 19, cy + 12, [204, 140, 138]);
                fillRect(buf, hw, hh, cx + 5, cy + 11, 14, 4, [214, 160, 158]);
            }
            return { rgba: buf, w: hw, h: hh };
        };

        const cfgFinger = M.mergeConfig('infinite', {
            tracker: { holeConfirmFrames: 2, holeSettleMs: 50, holeEmptyClearMs: 180, holeCooldownMs: 600, holeEmitDelayMs: 600, motionMeanMax: 2.5 }
        });

        // 21b. Exact user scenario: 5♦ with dealer fingertip covering top-left -> MUST detect exact 5D via bottom-right 180° fallback!
        const f5D = makePhysicalHoleCard('5', 'D', { fingerOverTopLeft: true });
        const d5D = M.detectInfiniteHoleZone(f5D.rgba, f5D.w, f5D.h, hydratedInf, cfgFinger, {});
        assert(d5D && d5D.card, 'Finger-occluded 5♦ in Hole must still detect a valid card');
        assert.strictEqual(`${d5D.card.rank}${d5D.card.suit}`, '5D', `Finger-occluded 5♦ must classify as 5D (not 10D!), got ${d5D.card.rank}${d5D.card.suit}`);
        assert.strictEqual(d5D.card.feats.rankInverted, true, 'Finger-occluded 5♦ must fall back to bottom-right 180°-rotated rank');

        // 21c. 10♦ with dealer finger partially covering top-left (leaving a sliver of '10' peeking out) -> MUST still classify exact 10D via bottom-right!
        const f10D = makePhysicalHoleCard('10', 'D', { partialFingerOverTopLeft: true });
        const d10D = M.detectInfiniteHoleZone(f10D.rgba, f10D.w, f10D.h, hydratedInf, cfgFinger, {});
        assert(d10D && d10D.card, 'Partially finger-occluded 10♦ in Hole must detect a valid card');
        assert.strictEqual(`${d10D.card.rank}${d10D.card.suit}`, '10D', `Partially finger-occluded 10♦ must classify as 10D, got ${d10D.card.rank}${d10D.card.suit}`);
        assert.strictEqual(d10D.card.feats.rankInverted, true, 'Partially finger-occluded 10♦ must fall back to bottom-right 180°-rotated rank');

        // 21d. Black card (9♣) with dealer finger covering top-left -> MUST classify exact 9C via bottom-right 180° fallback!
        const f9C = makePhysicalHoleCard('9', 'C', { fingerOverTopLeft: true });
        const d9C = M.detectInfiniteHoleZone(f9C.rgba, f9C.w, f9C.h, hydratedInf, cfgFinger, {});
        assert(d9C && d9C.card, 'Finger-occluded black 9♣ in Hole must detect a valid card');
        assert.strictEqual(`${d9C.card.rank}${d9C.card.suit}`, '9C', `Finger-occluded 9♣ must classify as 9C, got ${d9C.card.rank}${d9C.card.suit}`);
        assert.strictEqual(d9C.card.feats.rankInverted, true, 'Finger-occluded 9♣ must fall back to bottom-right 180°-rotated rank');

        // 21e. Clean cards (5♦ & 7♠) on warm brown felt WITHOUT finger -> MUST keep upright top-left rank (rankInverted=false)!
        const c5D = makePhysicalHoleCard('5', 'D', {});
        const dc5D = M.detectInfiniteHoleZone(c5D.rgba, c5D.w, c5D.h, hydratedInf, cfgFinger, {});
        assert(dc5D && dc5D.card && `${dc5D.card.rank}${dc5D.card.suit}` === '5D' && dc5D.card.feats.rankInverted === false,
            `Clean 5♦ must use top-left upright rank, got ${dc5D && dc5D.card ? dc5D.card.rank + dc5D.card.suit + ' inv=' + dc5D.card.feats.rankInverted : 'null'}`);
        const c7S = makePhysicalHoleCard('7', 'S', {});
        const dc7S = M.detectInfiniteHoleZone(c7S.rgba, c7S.w, c7S.h, hydratedInf, cfgFinger, {});
        assert(dc7S && dc7S.card && `${dc7S.card.rank}${dc7S.card.suit}` === '7S' && dc7S.card.feats.rankInverted === false,
            `Clean 7♠ must use top-left upright rank, got ${dc7S && dc7S.card ? dc7S.card.rank + dc7S.card.suit + ' inv=' + dc7S.card.feats.rankInverted : 'null'}`);

        // 21f. Half-slid card where finger covers top-left AND bottom-right is not yet visible -> MUST NOT hallucinate rank from suit pip!
        const halfOccl = makePhysicalHoleCard('5', 'D', { fingerOverTopLeft: true, hideBottom: true });
        const dHalf = M.detectInfiniteHoleZone(halfOccl.rgba, halfOccl.w, halfOccl.h, hydratedInf, cfgFinger, {});
        assert(!dHalf || !dHalf.card, `Half-slid card with both rank corners hidden must not hallucinate rank from ♦ pip, got ${dHalf && dHalf.card ? dHalf.card.rank + dHalf.card.suit : 'null'}`);

        // 21g. Live stepHole() sequence: 5♦ enters with finger on top-left -> finger lifts off -> card exits => emits ONLY ['5D'] (0 phantom 10D, 0 duplicate!)
        const trkF = M.createInfiniteSlotTracker(() => cfgFinger, () => hydratedInf);
        const emptyF = createRgba(96, 96, [76, 66, 58]);
        let tNow = 2000;
        const fEmits = [];
        const stepF = (buf, dt) => {
            tNow += dt;
            const res = trkF.stepHole(buf, 96, 96, tNow, {});
            if (Array.isArray(res) && res.length) fEmits.push(...res.map(c => `${c.rank}${c.suit}`));
        };
        stepF(emptyF, 30);
        stepF(emptyF, 30);
        // Finger covers top-left of 5♦ on initial entry frames
        for (let i = 0; i < 4; i++) stepF(f5D.rgba, 30);
        // Dealer lifts finger -> clean 5♦ visible
        for (let i = 0; i < 4; i++) stepF(c5D.rgba, 30);
        // Card leaves Hole -> empty felt + delay flush
        for (let i = 0; i < 30; i++) stepF(emptyF, 30);
        assert.deepStrictEqual(
            fEmits,
            ['5D'],
            `Live stepHole() across finger-entry -> finger-lift of 5♦ must emit ONLY ['5D'], got ${JSON.stringify(fEmits)}`
        );
        console.log('  [PASS] Dealer finger occlusion immunity verified (5♦/10♦/9♣ 180° bottom-right fallback, clean card non-regression, live stepHole 0 phantom/dup)');
    }

    // 22. Rapid 2-Cards-in-2s Hole+Player Anti-Duplicate (Covered/Shifted Player Card #1 Lock, Confirmed-First Matching, Orphan Guard & FIFO Hole Dedup)
    {
        const cfg2s = M.mergeConfig('infinite', {
            tracker: {
                confirmFrames: 4,
                motionMeanMax: 2.5,
                motionBlockMax: 12,
                emptyClearMs: 550,
                minBoxConf: 0.50,
                holeConfirmFrames: 2,
                holeSettleMs: 90,
                holeEmptyClearMs: 180,
                holeCooldownMs: 1200,
                holeEmitDelayMs: 1500,
                holeDedupWindowMs: 3800
            }
        });

        const hw = 90, hh = 90;
        const emptyH = createRgba(hw, hh, [24, 28, 26]);
        const makeHoleBuf = (r, s) => {
            const b = createRgba(hw, hh, [24, 28, 26]);
            drawInfiniteCard(b, hw, hh, 18, 16, 46, 54, r, s, 240);
            return b;
        };

        // Helper: draw 4-corner Infinite Player card (upright top-left rank + top-right suit, 180°-inverted bottom-left suit)
        const drawPlayer4Corner = (rgba, w, h, x0, y0, cw, ch, rank, suit, paperLum) => {
            drawInfiniteCard(rgba, w, h, x0, y0, cw, ch, rank, suit, paperLum || 242);
            const isRed = (suit === 'H' || suit === 'D');
            const ink = isRed ? [215, 34, 42] : [24, 27, 33];
            const tmpS = 18;
            const tmp = createRgba(tmpS, tmpS, [0, 0, 0]);
            stampSuitPip(tmp, tmpS, tmpS, 9, 9, 5.8, suit, [255, 255, 255]);
            const cx = x0 + 11, cy = y0 + ch - 11;
            for (let yy = 0; yy < tmpS; yy++) {
                for (let xx = 0; xx < tmpS; xx++) {
                    if (tmp[(yy * tmpS + xx) * 4] > 128) {
                        const px = Math.round(cx + (9 - xx));
                        const py = Math.round(cy + (9 - yy));
                        if (px >= 0 && px < w && py >= 0 && py < h) {
                            const i = (py * w + px) * 4;
                            rgba[i] = ink[0]; rgba[i + 1] = ink[1]; rgba[i + 2] = ink[2]; rgba[i + 3] = 255;
                        }
                    }
                }
            }
        };

        // 22a. 5♦ confirms alone at center -> ~1.8s later K♠ enters Hole & overlaps 5♦'s top-right as 5♦ shifts left
        //      with a 1-frame rank/suit flicker on 5♦ during transition -> MUST emit ONLY ['5D', 'KS'] (0 duplicate 5D!)
        {
            const trk = M.createInfiniteSlotTracker(() => cfg2s, () => hydratedInf);
            const emits = [];
            let now = 1000;
            const stepBoth = (hBuf, pBuf, dt) => {
                now += dt;
                const he = trk.stepHole(hBuf, hw, hh, now, {});
                if (he.length) emits.push(...he.map(c => ({ src: 'H', card: `${c.rank}${c.suit}`, box: c.box })));
                const pe = trk.stepOverlayZone('player', pBuf, zw, zh, 960, 720, now, {}).emitted;
                if (pe.length) emits.push(...pe.map(c => ({ src: 'P', card: `${c.rank}${c.suit}`, box: c.box })));
            };

            const emptyP = createRgba(zw, zh, [24, 28, 34]);
            const p1Alone = createRgba(zw, zh, [24, 28, 34]);
            drawPlayer4Corner(p1Alone, zw, zh, 146, 74, 46, 56, '5', 'D', 240);

            // Frame with 1-frame flicker on shifted 5♦ (looks like 5♥/6♥ for 1 frame right as K♠ overlaps top-right!)
            const p2Flicker = createRgba(zw, zh, [24, 28, 34]);
            drawPlayer4Corner(p2Flicker, zw, zh, 124, 78, 46, 56, '6', 'H', 240);
            drawPlayer4Corner(p2Flicker, zw, zh, 150, 52, 46, 56, 'K', 'S', 242);

            // Settled 2-card hand: shifted 5♦ (lower-left) + K♠ (upper-right overlapping 5♦'s top-right)
            const p2Clean = createRgba(zw, zh, [24, 28, 34]);
            drawPlayer4Corner(p2Clean, zw, zh, 124, 78, 46, 56, '5', 'D', 240);
            drawPlayer4Corner(p2Clean, zw, zh, 150, 52, 46, 56, 'K', 'S', 242);

            const h5D = makeHoleBuf('5', 'D');
            const hKS = makeHoleBuf('K', 'S');

            // t = 0..240ms: 5♦ enters Hole
            for (let i = 0; i < 4; i++) stepBoth(h5D, emptyP, 60);
            // t = 240..1200ms: 5♦ leaves Hole and confirms on Player overlay
            for (let i = 0; i < 14; i++) stepBoth(emptyH, p1Alone, 65);
            assert.deepStrictEqual(emits.map(e => e.card), ['5D'], `Expected initial [5D], got ${JSON.stringify(emits)}`);

            // t = ~1.8s: K♠ enters Hole
            for (let i = 0; i < 4; i++) stepBoth(hKS, p1Alone, 60);
            // K♠ appears on Player overlay with 1-frame flicker on shifted 5♦, then settles cleanly!
            for (let i = 0; i < 3; i++) stepBoth(emptyH, p2Flicker, 65);
            for (let i = 0; i < 14; i++) stepBoth(emptyH, p2Clean, 65);
            // Let Hole timers fully drain
            for (let i = 0; i < 25; i++) stepBoth(emptyH, p2Clean, 65);

            assert.deepStrictEqual(
                emits.map(e => e.card),
                ['5D', 'KS'],
                `Shifted/covered Player Card #1 (5♦) with transition flicker after 2nd card (K♠) MUST NOT duplicate, got ${JSON.stringify(emits)}`
            );
        }

        // 22b. Identical-suit pair [8♥, 8♥] dealt ~1.8s apart: Card #1 shifts left & covered while Card #2 lands up-right
        //      -> Card #2 MUST NOT steal Card #1's slot; total emits MUST be ['8H', '8H'] with Card #2's upper-right box!
        {
            const trk = M.createInfiniteSlotTracker(() => cfg2s, () => hydratedInf);
            const emits = [];
            let now = 5000;
            const stepBoth = (hBuf, pBuf, dt) => {
                now += dt;
                const he = trk.stepHole(hBuf, hw, hh, now, {});
                if (he.length) emits.push(...he.map(c => ({ src: 'H', card: `${c.rank}${c.suit}`, box: c.box })));
                const pe = trk.stepOverlayZone('player', pBuf, zw, zh, 960, 720, now, {}).emitted;
                if (pe.length) emits.push(...pe.map(c => ({ src: 'P', card: `${c.rank}${c.suit}`, box: c.box })));
            };

            const emptyP = createRgba(zw, zh, [24, 28, 34]);
            const p1 = createRgba(zw, zh, [24, 28, 34]);
            drawPlayer4Corner(p1, zw, zh, 146, 74, 46, 56, '8', 'H', 240);

            const p2 = createRgba(zw, zh, [24, 28, 34]);
            drawPlayer4Corner(p2, zw, zh, 126, 78, 46, 56, '8', 'H', 240);
            drawPlayer4Corner(p2, zw, zh, 152, 50, 46, 56, '8', 'H', 242);

            const h8H = makeHoleBuf('8', 'H');
            for (let i = 0; i < 4; i++) stepBoth(h8H, emptyP, 60);
            for (let i = 0; i < 16; i++) stepBoth(emptyH, p1, 65);
            // ~1.8s later: 2nd 8♥ enters Hole -> lands up-right on Player overlay
            for (let i = 0; i < 8; i++) stepBoth(emptyH, p1, 65);
            for (let i = 0; i < 4; i++) stepBoth(h8H, p1, 60);
            for (let i = 0; i < 28; i++) stepBoth(emptyH, p2, 65);

            assert.deepStrictEqual(
                emits.map(e => e.card),
                ['8H', '8H'],
                `Pair [8H, 8H] dealt ~1.8s apart must emit exactly ['8H', '8H'], got ${JSON.stringify(emits)}`
            );
            assert(
                emits[1].src === 'P' && emits[1].box && emits[1].box.x >= 145 && emits[1].box.y <= 58,
                `2nd 8H emit must be the new upper-right Card #2 box (not stolen Card #1!), got ${JSON.stringify(emits[1])}`
            );
        }

        // 22c. FIFO Hole<->Player dedup: 5♦ enters Hole at t=0 -> expires into recentHoleEmits at t=1.6s before Player settles ->
        //      5♦ #2 enters Hole at t=1.8s (in pendingHoleEmits) -> Player settles [5♦, 5♦] at t=2.2s => MUST emit ONLY 2 cards (0 dup!)
        {
            const trk = M.createInfiniteSlotTracker(() => cfg2s, () => hydratedInf);
            const emits = [];
            let now = 10000;
            const stepBoth = (hBuf, pBuf, dt) => {
                now += dt;
                const he = trk.stepHole(hBuf, hw, hh, now, {});
                if (he.length) emits.push(...he.map(c => ({ src: 'H', card: `${c.rank}${c.suit}` })));
                const pe = trk.stepOverlayZone('player', pBuf, zw, zh, 960, 720, now, {}).emitted;
                if (pe.length) emits.push(...pe.map(c => ({ src: 'P', card: `${c.rank}${c.suit}` })));
            };

            const emptyP = createRgba(zw, zh, [24, 28, 34]);
            const pBoth = createRgba(zw, zh, [24, 28, 34]);
            drawPlayer4Corner(pBoth, zw, zh, 126, 78, 46, 56, '5', 'D', 240);
            drawPlayer4Corner(pBoth, zw, zh, 152, 50, 46, 56, '5', 'D', 242);

            const h5D = makeHoleBuf('5', 'D');
            // t=0..240ms: 1st 5♦ enters Hole
            for (let i = 0; i < 4; i++) stepBoth(h5D, emptyP, 60);
            // t=240..1740ms: Player overlay delayed/animating -> 1st 5♦ emits from Hole into recentHoleEmits!
            for (let i = 0; i < 25; i++) stepBoth(emptyH, emptyP, 60);
            assert.deepStrictEqual(emits.map(e => e.card), ['5D'], '1st 5♦ should emit from Hole at ~1.6s');
            // t=1800ms: 2nd 5♦ enters Hole (sits in pendingHoleEmits!)
            for (let i = 0; i < 4; i++) stepBoth(h5D, emptyP, 60);
            // t=2100ms+: Player overlay settles showing BOTH [5♦, 5♦] simultaneously!
            for (let i = 0; i < 30; i++) stepBoth(emptyH, pBoth, 65);

            assert.deepStrictEqual(
                emits.map(e => e.card),
                ['5D', '5D'],
                `FIFO Hole<->Player dedup across 2 rapid cards in ~2s must emit ONLY ['5D', '5D'] (0 dup!), got ${JSON.stringify(emits)}`
            );
        }

        // 22d. Rapid 2-card burst on existing 1-card hand (1 card [3♥] -> 3-card diagonal [3♥, A♦, K♣] shifting 3♥ far left in ~2s)
        {
            const trk = M.createInfiniteSlotTracker(() => cfg2s, () => hydratedInf);
            const emits = [];
            let now = 20000;
            const stepBoth = (hBuf, pBuf, dt) => {
                now += dt;
                const he = trk.stepHole(hBuf, hw, hh, now, {});
                if (he.length) emits.push(...he.map(c => `${c.rank}${c.suit}`));
                const pe = trk.stepOverlayZone('player', pBuf, zw, zh, 960, 720, now, {}).emitted;
                if (pe.length) emits.push(...pe.map(c => `${c.rank}${c.suit}`));
            };

            const emptyP = createRgba(zw, zh, [24, 28, 34]);
            const p1 = createRgba(zw, zh, [24, 28, 34]);
            drawPlayer4Corner(p1, zw, zh, 150, 82, 46, 56, '3', 'H', 240);

            // 3♥ shifted 46px left as A♦ and K♣ stack up-right in rapid succession!
            const p3 = createRgba(zw, zh, [24, 28, 34]);
            drawPlayer4Corner(p3, zw, zh, 104, 82, 46, 56, '3', 'H', 240);
            drawPlayer4Corner(p3, zw, zh, 130, 56, 46, 56, 'A', 'D', 242);
            drawPlayer4Corner(p3, zw, zh, 156, 30, 46, 56, 'K', 'C', 242);

            const h3H = makeHoleBuf('3', 'H');
            const hAD = makeHoleBuf('A', 'D');
            const hKC = makeHoleBuf('K', 'C');

            for (let i = 0; i < 4; i++) stepBoth(h3H, emptyP, 60);
            for (let i = 0; i < 12; i++) stepBoth(emptyH, p1, 65);
            // Rapid A♦ then K♣ in ~1.5s into Hole while Player transitions directly to 3-card fan!
            for (let i = 0; i < 4; i++) stepBoth(hAD, p1, 60);
            for (let i = 0; i < 8; i++) stepBoth(emptyH, p1, 60);
            for (let i = 0; i < 4; i++) stepBoth(hKC, p1, 60);
            for (let i = 0; i < 32; i++) stepBoth(emptyH, p3, 65);

            assert.deepStrictEqual(
                emits.slice().sort(),
                ['3H', 'AD', 'KC'],
                `Rapid 1->3 card fan shifting Card #1 (3♥) far left must emit ONLY [3H, AD, KC], got ${JSON.stringify(emits)}`
            );
        }

        console.log('  [PASS] Rapid 2-cards-in-2s Hole+Player anti-duplicate verified (covered Card #1 lock, no pair steal, FIFO Hole dedup, 1->3 far shift)');
    }

    // 23. Hole Fragmented Bottom-Right Rank + Foreshortened Suit Pip + Progressive In-Hole Refinement + Dealer Mid-Slide Anti-Duplicate
    {
        // 23a. Fragmented bottom-right 5♣ (middle stroke faded by video compression) + wide foreshortened ♣ pip (aspect ~1.85) + dealer finger over top-left
        const hw = 96, hh = 96;
        const buf5C = createRgba(hw, hh, [76, 66, 58]);
        const cx = 24, cy = 22, cw = 48, ch = 54;
        fillRect(buf5C, hw, hh, cx, cy, cw, ch, [236, 235, 233]);
        const blk = [28, 30, 34];
        // Dealer rosy finger covering top-left corner
        fillRect(buf5C, hw, hh, cx + 2, 0, 18, cy + 17, [206, 145, 142]);
        fillRect(buf5C, hw, hh, cx + 4, cy + 15, 15, 6, [214, 160, 158]);
        // Perspective-foreshortened wide ♣ pip (width ~14, height ~8 -> aspect ~1.75 > 1.65!)
        const drawWideClub = (ox, oy, invert) => {
            const tmpS = 18;
            const tmp = createRgba(tmpS, tmpS, [0, 0, 0]);
            stampSuitPip(tmp, tmpS, tmpS, 9, 9, 6.2, 'C', [255, 255, 255]);
            for (let y = 0; y < 9; y++) {
                for (let x = 0; x < 16; x++) {
                    const sx = Math.min(tmpS - 1, Math.floor((x / 16) * tmpS));
                    const sy = Math.min(tmpS - 1, Math.floor(((invert ? (8 - y) : y) / 9) * tmpS));
                    if (tmp[(sy * tmpS + sx) * 4] > 128) {
                        fillRect(buf5C, hw, hh, ox + x, oy + y, 1, 1, blk);
                    }
                }
            }
        };
        drawWideClub(cx + cw - 19, cy + 6, false);
        drawWideClub(cx + 4, cy + ch - 14, true);
        // Bottom-right 180°-rotated '5', with thin middle horizontal bar washed out to light grey (splitting '5' into 2 ink blobs!)
        const bmp5 = GLYPH_5X7['5'];
        const bx = cx + cw - 14, by = cy + ch - 18;
        for (let r = 0; r < bmp5.length; r++) {
            for (let c = 0; c < bmp5[0].length; c++) {
                if (bmp5[bmp5.length - 1 - r][bmp5[0].length - 1 - c] === '1') {
                    // Break row 3 (middle horizontal bar) into faint compression grey [194,194,194] (> binBlkCut=192, <= inkLumCutoff=196) so bin[p] splits the '5'!
                    const col = (r === 3) ? [194, 194, 194] : blk;
                    fillRect(buf5C, hw, hh, bx + c * 2, by + r * 2, 2, 2, col);
                }
            }
        }
        const cfgHoleFix = M.mergeConfig('infinite', {
            tracker: { holeConfirmFrames: 2, holeSettleMs: 55, holeEmptyClearMs: 180, holeEmitDelayMs: 900, minBoxConf: 0.50, rankConfMin: 0.55, suitConfMin: 0.60 }
        });
        const det5C = M.detectInfiniteHoleZone(buf5C, hw, hh, hydratedInf, cfgHoleFix, {});
        assert(det5C && det5C.card, 'Fragmented finger-occluded 5♣ in Hole must detect cleanly');
        assert.strictEqual(det5C.card.feats.rankInverted, true, 'Fragmented 5♣ must extract bottom-right inverted rank');
        assert(det5C.card.feats.rankBox.w >= 0.16 && det5C.card.feats.rankBox.h >= 0.22,
            `Fragmented 5♣ must merge both halves into full rankBox, got ${JSON.stringify(det5C.card.feats.rankBox)}`);
        assert(det5C.card.feats.suitBox, 'Perspective-foreshortened wide ♣ pip (aspect ~1.75) must be located');
        assert.strictEqual(`${det5C.card.rank}${det5C.card.suit}`, '5C',
            `Fragmented 5♣ with wide ♣ pip must classify as exact 5C, got ${det5C.card.rank}${det5C.card.suit}`);

        // 23b. Progressive in-Hole refinement + rawSuitGuess voting (no 'B'/'R' vote poisoning!):
        //      Entry frames 1-2 show finger-occluded K♣ -> locks fast -> frames 3-5 finger lifts & card settles crisp ->
        //      pendingHoleEmits upgrades in-place and emits exact ['KC'] (0 dup, exact 4-suit!)
        const trkRef = M.createInfiniteSlotTracker(() => cfgHoleFix, () => hydratedInf);
        const emptyH = createRgba(hw, hh, [76, 66, 58]);
        const makeHoleKC = (withFinger) => {
            const b = createRgba(hw, hh, [76, 66, 58]);
            fillRect(b, hw, hh, cx, cy, cw, ch, [238, 238, 238]);
            if (!withFinger) stampRank(b, hw, hh, cx + 4, cy + 4, 'K', 2, blk);
            stampSuitPip(b, hw, hh, cx + cw - 11, cy + 11, 5.8, 'C', blk);
            // Inverted bottom-right K + bottom-left ♣
            const bmpK = GLYPH_5X7['K'];
            for (let r = 0; r < bmpK.length; r++) {
                for (let c = 0; c < bmpK[0].length; c++) {
                    if (bmpK[bmpK.length - 1 - r][bmpK[0].length - 1 - c] === '1') {
                        fillRect(b, hw, hh, cx + cw - 14 + c * 2, cy + ch - 18 + r * 2, 2, 2, blk);
                    }
                }
            }
            if (withFinger) {
                fillRect(b, hw, hh, cx + 2, 0, 18, cy + 18, [206, 145, 142]);
                // Slightly blur bottom-right K on entry frames so settled frames are sharper
                fillRect(b, hw, hh, cx + cw - 10, cy + ch - 12, 2, 2, [195, 195, 195]);
            }
            return b;
        };
        const hKCEntry = makeHoleKC(true);
        const hKCCrisp = makeHoleKC(false);
        let tRef = 1000;
        const refEmits = [];
        const tickRef = (buf, dt) => {
            tRef += dt;
            const e = trkRef.stepHole(buf, hw, hh, tRef, {});
            if (e.length) refEmits.push(...e.map(c => `${c.rank}${c.suit}`));
        };
        tickRef(emptyH, 30);
        tickRef(hKCEntry, 30);
        tickRef(hKCEntry, 30);
        tickRef(hKCEntry, 30); // locks fast (~60ms)
        tickRef(hKCCrisp, 30); // finger lifts -> progressive in-Hole refinement upgrades pending card!
        tickRef(hKCCrisp, 30);
        tickRef(hKCCrisp, 30);
        for (let i = 0; i < 40; i++) tickRef(emptyH, 30);
        assert.deepStrictEqual(refEmits, ['KC'], `Progressive in-Hole refinement must emit exact ['KC'] once, got ${JSON.stringify(refEmits)}`);

        // 23c. Dealer half-animated mid-slide card (Q♣ sliding in with changing x & distorted mid-slide rank) ->
        //      MUST NOT emit false positive mid-slide (e.g. 5♠) or duplicate when Q♣ settles!
        const cfgDealSlide = M.mergeConfig('infinite', {
            tracker: { dealerConfirmFrames: 2, motionMeanMax: 2.5, minBoxConf: 0.72, rankConfMin: 0.72, suitConfMin: 0.74 }
        });
        const trkD = M.createInfiniteSlotTracker(() => cfgDealSlide, () => hydratedInf);
        const dw = 200, dh = 120;
        const emptyD = createRgba(dw, dh, [24, 28, 34]);
        const slideFrames = [
            // Sliding/growing mid-animation frames that briefly look like a distorted 5♠ shifting right
            (() => { const b = createRgba(dw, dh, [24, 28, 34]); drawInfiniteCard(b, dw, dh, 20, 28, 32, 62, '5', 'S', 236); return b; })(),
            (() => { const b = createRgba(dw, dh, [24, 28, 34]); drawInfiniteCard(b, dw, dh, 28, 28, 38, 62, '5', 'S', 238); return b; })(),
            (() => { const b = createRgba(dw, dh, [24, 28, 34]); drawInfiniteCard(b, dw, dh, 36, 28, 44, 62, 'Q', 'C', 242); return b; })()
        ];
        const settledQC = createRgba(dw, dh, [24, 28, 34]);
        drawInfiniteCard(settledQC, dw, dh, 36, 28, 44, 62, 'Q', 'C', 242);
        let tD = 1000;
        const dEmits = [];
        const tickD = (buf, dt) => {
            tD += dt;
            const r = trkD.stepOverlayZone('dealer', buf, dw, dh, 960, 720, tD, {});
            if (r.emitted.length) dEmits.push(...r.emitted.map(c => `${c.rank}${c.suit}`));
        };
        tickD(emptyD, 33);
        for (const sf of slideFrames) tickD(sf, 33);
        // Settles still for 3 ticks (~99ms) -> locks cleanly in 2 settled frames!
        for (let i = 0; i < 4; i++) tickD(settledQC, 33);
        assert.deepStrictEqual(
            dEmits,
            ['QC'],
            `Sliding Dealer card Q♣ must emit ONLY ['QC'] (no mid-slide 5♠ false positive or duplicate!), got ${JSON.stringify(dEmits)}`
        );
        console.log('  [PASS] Hole fragmented rank + wide pip + progressive refinement & Dealer mid-slide anti-duplicate verified');
    }

    // 24. Physical Dealer Card Intrusion Immunity Inside Virtual Dealer Recognition Zone
    {
        const dw = 220, dh = 120;
        const emptyD = createRgba(dw, dh, [24, 28, 34]);
        const drawPhysicalCardWithBarcode = (buf, x0, y0, cw, ch, rank, suit) => {
            drawInfiniteCard(buf, dw, dh, x0, y0, cw, ch, rank, suit, 232);
            // Evolution neutral-grey optical scanner barcode in the card's exact center band (y 42%..58%)
            fillRect(buf, dw, dh, x0 + Math.round(cw * 0.32), y0 + Math.round(ch * 0.42),
                Math.round(cw * 0.38), Math.round(ch * 0.16), [176, 174, 172]);
        };

        // 24a. Barcode predicate separation: clean virtual card (+ gold coin) = false; physical card w/ barcode = true
        const virtBuf = createRgba(dw, dh, [24, 28, 34]);
        drawInfiniteCard(virtBuf, dw, dh, 24, 28, 44, 62, 'Q', 'C', 242);
        fillRect(virtBuf, dw, dh, 40, 52, 12, 12, [242, 200, 62]); // bright gold coin over center -> still NOT a barcode!
        assert.strictEqual(M.hasPhysicalCardBarcode(virtBuf, dw, dh, { x: 24, y: 28, w: 44, h: 62 }), false, 'Virtual 2D Dealer card (+ gold coin) must NOT trigger physical barcode guard');

        const physOnly = createRgba(dw, dh, [24, 28, 34]);
        drawPhysicalCardWithBarcode(physOnly, 126, 30, 44, 58, 'Q', 'C');
        assert.strictEqual(M.hasPhysicalCardBarcode(physOnly, dw, dh, { x: 126, y: 30, w: 44, h: 58 }), true, 'Physical Dealer card with center grey barcode MUST be detected');

        const cfgPhys = M.mergeConfig('infinite', {
            tracker: { dealerConfirmFrames: 2, emptyClearMs: 320, motionMeanMax: 2.5, minBoxConf: 0.72, rankConfMin: 0.72, suitConfMin: 0.74 }
        });

        // 24b. Exact user scenario: Dealer moves physical Q♣ (with barcode) into the DEALER zone & pauses briefly
        //      BEFORE the virtual 2D Q♣ appears on the left -> MUST emit ONLY virtual ['QC'] (0 physical duplicate!)
        const detPhysOnly = M.detectInfiniteDealerZone(physOnly, dw, dh, 960, 720, hydratedInf, cfgPhys, {});
        assert.strictEqual(detPhysOnly.length, 0, `Physical card w/ barcode inside DEALER zone must be rejected (0 dets), got ${detPhysOnly.length}`);

        const trkP = M.createInfiniteSlotTracker(() => cfgPhys, () => hydratedInf);
        const emitsP = [];
        let tP = 1000;
        const tickP = (buf, dt) => {
            tP += dt;
            const r = trkP.stepOverlayZone('dealer', buf, dw, dh, 960, 720, tP, {});
            if (r.emitted.length) emitsP.push(...r.emitted.map(c => `${c.rank}${c.suit}`));
        };
        const virtQC = createRgba(dw, dh, [24, 28, 34]);
        drawInfiniteCard(virtQC, dw, dh, 24, 28, 44, 62, 'Q', 'C', 242);

        tickP(emptyD, 33);
        // Physical Q♣ pauses motionless for 5 ticks inside DEALER box BEFORE virtual Q♣ arrives
        for (let i = 0; i < 5; i++) tickP(physOnly, 33);
        // Virtual Q♣ appears on left while physical Q♣ is still visible on right
        const bothPhysAndVirt = new Uint8ClampedArray(virtQC);
        drawPhysicalCardWithBarcode(bothPhysAndVirt, 126, 30, 44, 58, 'Q', 'C');
        for (let i = 0; i < 5; i++) tickP(bothPhysAndVirt, 33);
        assert.deepStrictEqual(emitsP, ['QC'], `Physical Q♣ entering DEALER box before/during virtual Q♣ must emit ONLY ['QC'], got ${JSON.stringify(emitsP)}`);

        // 24c. Even a glare-washed physical card WITHOUT a visible barcode entering the right side of the DEALER box
        //      (both while virtual Q♣ is active AND on the next round before virtual Card #1 arrives!) MUST be ignored!
        const virtPlusGlaredPhys = new Uint8ClampedArray(virtQC);
        drawInfiniteCard(virtPlusGlaredPhys, dw, dh, 134, 30, 44, 58, '5', 'S', 236); // disconnected far-right intruder, no barcode!
        for (let i = 0; i < 6; i++) tickP(virtPlusGlaredPhys, 33);
        assert.deepStrictEqual(emitsP, ['QC'], `Disconnected far-right physical card while virtual Q♣ is active must be ignored, got ${JSON.stringify(emitsP)}`);

        // Round ends -> clears slots (keeping learned virtualRow at leftX=24, y=28, h=62!)
        for (let i = 0; i < 14; i++) tickP(emptyD, 35);
        // Next round: a glare-washed physical card (no barcode!) briefly rests for 4 frames (~132ms) on right side (x=134)
        // before virtual 7♥ appears at leftX=24 -> off-row/far-right guard blocks it and emits ONLY ['QC', '7H']!
        const rightOnlyNoBarcode = createRgba(dw, dh, [24, 28, 34]);
        drawInfiniteCard(rightOnlyNoBarcode, dw, dh, 134, 30, 44, 58, '5', 'S', 236);
        for (let i = 0; i < 4; i++) tickP(rightOnlyNoBarcode, 33);
        const virt7H = createRgba(dw, dh, [24, 28, 34]);
        drawInfiniteCard(virt7H, dw, dh, 24, 28, 44, 62, '7', 'H', 242);
        for (let i = 0; i < 5; i++) tickP(virt7H, 33);
        assert.deepStrictEqual(
            emitsP,
            ['QC', '7H'],
            `Brief far-right glare-washed physical card before Round 2 virtual 7♥ must be ignored, got ${JSON.stringify(emitsP)}`
        );
        console.log('  [PASS] Physical Dealer card intrusion immunity inside virtual Dealer zone verified (barcode filter, contiguous cluster & learned virtualRow guard)');
    }
}

async function testBackgroundLiveFrameBridge() {
    // 18. Background-tab / Minimized-window / Occluded-window Live Frame Bridge Resilience
    const origDoc = global.document;
    const origProc = global.MediaStreamTrackProcessor;
    const origPerf = global.performance;
    let fakeNow = 1000;
    try {
        global.performance = { now: () => fakeNow };
        const makeMockCanvas = () => {
            const cv = { width: 0, height: 0, _luma: 0 };
            cv.getContext = () => ({
                clearRect: () => { cv._luma = 0; },
                drawImage: (src) => {
                    cv._luma = (src && typeof src._luma === 'number') ? src._luma : 120;
                },
                createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
                putImageData: (img) => { cv._luma = img && img.data && img.data.length ? img.data[0] : 0; },
                getImageData: (x, y, w, h) => {
                    const data = new Uint8ClampedArray(w * h * 4);
                    for (let i = 0; i < data.length; i += 4) {
                        data[i] = cv._luma; data[i + 1] = cv._luma; data[i + 2] = cv._luma; data[i + 3] = 255;
                    }
                    return { data };
                }
            });
            return cv;
        };
        global.document = {
            hidden: true, // Simulate switched tab / minimized Chrome window!
            createElement: (tag) => (tag === 'canvas' ? makeMockCanvas() : {})
        };

        let nextResolve = null;
        let closedFrames = 0;
        let pushedFrames = 0;
        const pushVideoFrame = (luma, advanceMs) => {
            fakeNow += advanceMs;
            pushedFrames++;
            const vf = {
                displayWidth: 1280,
                displayHeight: 720,
                codedWidth: 1280,
                codedHeight: 720,
                _luma: luma,
                close: () => { closedFrames++; }
            };
            const r = nextResolve;
            nextResolve = null;
            if (r) r({ value: vf, done: false });
        };

        global.MediaStreamTrackProcessor = function MockProcessor() {
            this.readable = {
                getReader: () => ({
                    read: () => new Promise((res) => { nextResolve = res; }),
                    cancel: () => {
                        if (nextResolve) { const r = nextResolve; nextResolve = null; r({ done: true }); }
                    }
                })
            };
        };

        const bridge = M.createLiveFrameBridge();
        assert(bridge, 'createLiveFrameBridge created');
        const frameEvents = [];
        bridge.setOnFrame((ts) => frameEvents.push(ts));

        // Simulate Chrome auto-pausing hidden <video> element in a minimized/background tab!
        const pausedHiddenVideo = { paused: true, readyState: 1, videoWidth: 0, videoHeight: 0 };
        const fakeStream = { getVideoTracks: () => [{ readyState: 'live', muted: false }] };
        bridge.attach(fakeStream, pausedHiddenVideo);

        // Wait one microtask so trackReader.read() is awaiting
        await Promise.resolve();
        // Frame 1 arrives -> must immediately switch to track-draw & fire onFrame even while document.hidden && video.paused!
        pushVideoFrame(185, 35);
        await new Promise(r => setImmediate(r));
        // Frame 2 arrives 10ms later (high-Hz 100fps burst) -> must be rate-limited & closed cleanly (0 leaks!)
        pushVideoFrame(190, 10);
        await new Promise(r => setImmediate(r));
        // Frame 3 arrives 35ms later -> must rasterize & fire onFrame!
        pushVideoFrame(200, 35);
        await new Promise(r => setImmediate(r));

        assert.strictEqual(closedFrames, pushedFrames, `Every VideoFrame must be closed immediately (0 leaks), closed=${closedFrames} vs pushed=${pushedFrames}`);
        assert.strictEqual(frameEvents.length, 2, `Expected 2 rate-limited onFrame callbacks (skipping 10ms intermediate frame), got ${frameEvents.length}`);

        const dr = bridge.getDrawable();
        assert(dr && dr.mode === 'track-draw' && dr.w === 1280 && dr.h === 720, `Drawable must use live track-draw canvas while <video> is paused/hidden, got ${JSON.stringify(dr)}`);

        const healthLive = bridge.checkHealth(fakeNow);
        assert.strictEqual(healthLive.isBlack, false, 'Live TrackProcessor stream must NOT report black while hidden <video> is paused');
        assert.strictEqual(healthLive.playBlocked, false, 'Live TrackProcessor stream must NOT report playBlocked while hidden <video> is paused');
        assert.strictEqual(healthLive.trackStalled, false, 'Active stream must NOT report trackStalled');

        const diagLive = bridge.getDiagnostics();
        assert.strictEqual(diagLive.bgSafe, true, 'Diagnostics must confirm bgSafe=true');
        assert.strictEqual(diagLive.paused, false, 'Diagnostics must report paused=false while track is pumping');

        // Simulate captured OS window minimized for 3.2s -> trackStalled reports true, then recovers automatically on next frame!
        fakeNow += 3200;
        assert.strictEqual(bridge.checkHealth(fakeNow).trackStalled, true, 'Stalled track (>2.8s without frames) must report trackStalled=true');
        pushVideoFrame(195, 35);
        await new Promise(r => setImmediate(r));
        assert.strictEqual(bridge.checkHealth(fakeNow).trackStalled, false, 'Track must auto-recover trackStalled=false on resumed frame');

        bridge.stop();
        console.log('  [PASS] Background-tab / minimized-window LiveFrameBridge verified (proactive TrackProcessor, hidden+paused <video> immunity, 0 frame leaks, stall recovery)');
    } finally {
        global.document = origDoc;
        global.MediaStreamTrackProcessor = origProc;
        global.performance = origPerf;
    }
}

function testInfiniteBottomPipFlipAaBorderAndCausalHoleDedup(ctx) {
    const { infCfg, hydratedInf: infModel } = ctx;
    const cfg = JSON.parse(JSON.stringify(infCfg));
    cfg.tracker.confirmFrames = 2;
    cfg.tracker.holeConfirmFrames = 2;
    cfg.tracker.holeEmitDelayMs = 1200;
    cfg.tracker.holeDedupWindowMs = 4500;
    cfg.tracker.minBoxConf = 0.50;

    // Helper: draw 180°-inverted suit pip directly into a buffer
    const stampInvertedPip = (rgba, w, h, cx, cy, radius, suit, col) => {
        const tmp = createRgba(w, h, [255, 255, 255]);
        stampSuitPip(tmp, w, h, cx, cy, radius, suit, col);
        const r0 = Math.ceil(radius) + 1;
        for (let dy = -r0; dy <= r0; dy++) {
            for (let dx = -r0; dx <= r0; dx++) {
                const sx = Math.round(cx - dx), sy = Math.round(cy - dy);
                const tx = Math.round(cx + dx), ty = Math.round(cy + dy);
                if (sx < 0 || sx >= w || sy < 0 || sy >= h || tx < 0 || tx >= w || ty < 0 || ty >= h) continue;
                const si = (sy * w + sx) * 4;
                if (tmp[si] < 245 || tmp[si + 1] < 245 || tmp[si + 2] < 245) {
                    const ti = (ty * w + tx) * 4;
                    rgba[ti] = tmp[si]; rgba[ti + 1] = tmp[si + 1]; rgba[ti + 2] = tmp[si + 2]; rgba[ti + 3] = 255;
                }
            }
        }
    };

    // --- 25A: Anti-aliased 1px grey top card edge (lum=178) touching top of 6 + top-right ♣ ---
    // Previously lum=178 passed BOTH whiteMask (>=178) and binBlkCut (206), gluing 6 and ♣ into a wide '10'!
    {
        const w = 70, h = 76;
        const buf = createRgba(w, h, [38, 34, 30]);
        // Draw card paper starting at (12, 11) with 1px grey AA top border at y=10 (lum=178)
        fillRect(buf, w, h, 12, 10, 46, 1, [178, 178, 178]);
        fillRect(buf, w, h, 12, 11, 46, 53, [244, 244, 246]);
        // Place '6' and '♣' right against y=11 (1px from AA top border)
        stampRank(buf, w, h, 16, 11, '6', 2, [22, 24, 28]);
        stampSuitPip(buf, w, h, 12 + 46 * 0.72, 17, 6.2, 'C', [22, 24, 28]);
        const feat = M.extractCardFeatures(buf, w, h, { x: 12, y: 10, w: 46, h: 54 }, { config: cfg, zoneKey: 'player' });
        assert(feat && feat.rankBox, '25A: 6C with AA top edge must extract features');
        assert(feat.rankBox.w < 0.42, `25A: AA top border must NOT bridge 6+♣ into a wide box (got rankBox.w=${feat.rankBox.w.toFixed(3)})`);
        const pred = M.classifyCardFeatures(feat, infModel, cfg, { zoneKey: 'player', keepLowConf: true });
        assert.strictEqual(pred.rawRankGuess, '6', `25A: AA top border 6C must classify as 6 (got ${pred.rawRankGuess}, rej=${pred.rejected})`);
        assert.strictEqual(pred.rawSuitGuess, 'C', `25A: AA top border 6C must classify as C (got ${pred.rawSuitGuess})`);
    }

    // --- 25B: Evolution Infinite bottom-left 180°-inverted suit pip at y=0.50..0.54 (♣ -> ♣ not ♠, ♥ -> ♥ not ♦) ---
    for (const [rank, suit, col] of [['6', 'C', [22, 24, 28]], ['3', 'H', [215, 34, 42]]]) {
        const w = 70, h = 76;
        const buf = createRgba(w, h, [38, 34, 30]);
        fillRect(buf, w, h, 12, 10, 46, 54, [244, 244, 246]);
        stampRank(buf, w, h, 16, 12, rank, 2, col);
        // Only bottom-left 180°-inverted pip visible (top-right covered by next card) with top edge y=28/54 (~0.51 < 0.55!)
        stampInvertedPip(buf, w, h, 24, 10 + 34, 6.0, suit, col);
        const feat = M.extractCardFeatures(buf, w, h, { x: 12, y: 10, w: 46, h: 54 }, { config: cfg, zoneKey: 'player' });
        assert(feat && feat.suitBox, `25B: ${rank}${suit} must detect bottom-left suit pip`);
        assert.strictEqual(feat.suitInverted, true, `25B: Infinite bottom-left pip at y=${feat.suitBox.y.toFixed(2)} MUST be 180°-flipped`);
        const pred = M.classifyCardFeatures(feat, infModel, cfg, { zoneKey: 'player', keepLowConf: true });
        assert.strictEqual(pred.rawSuitGuess, suit, `25B: Infinite inverted ${suit} pip must classify as ${suit} (got ${pred.rawSuitGuess}, rej=${pred.rejected})`);
    }

    // --- 25C: Causal Hole -> Player anti-duplicate even when Player misreads rank (6♣ in Hole -> 10♣ in Player) ---
    {
        const tracker = M.createInfiniteSlotTracker(() => cfg, () => infModel);
        const hW = 90, hH = 76;
        const pW = 240, pH = 140;
        const emptyHole = createRgba(hW, hH, [34, 30, 26]);
        const emptyPlayer = createRgba(pW, pH, [34, 30, 26]);

        const hole6C = createRgba(hW, hH, [34, 30, 26]);
        drawInfiniteCard(hole6C, hW, hH, 16, 10, 56, 56, '6', 'C');

        const player10C = createRgba(pW, pH, [34, 30, 26]);
        drawInfiniteCard(player10C, pW, pH, 92, 36, 56, 62, '10', 'C');

        // Case 1: 6♣ enters Hole at t=100, emits from Hole at t=1400 (after holeEmitDelayMs=1200),
        // then Player overlay confirms as misread 10♣ at t=1900 -> MUST emit 0 duplicates (only the 1 Hole emit)!
        let holeEmits = [], playerEmits = [];
        let t = 100;
        for (let f = 0; f < 4; f++) {
            holeEmits.push(...tracker.stepHole(hole6C, hW, hH, t));
            t += 45;
        }
        // Card leaves Hole; Hole timer fires at t=1450
        for (let k = 0; k < 5; k++) {
            t += 260;
            holeEmits.push(...tracker.stepHole(emptyHole, hW, hH, t));
        }
        assert.strictEqual(holeEmits.length, 1, `25C-1: Hole should emit 1 card (6C), got ${holeEmits.length}`);
        assert.strictEqual(holeEmits[0].rank, '6', `25C-1: Hole emitted rank 6 (got ${holeEmits[0].rank})`);

        // Now Player overlay settles with misread '10♣' at t=1900..2150
        for (let f = 0; f < 5; f++) {
            t += 80;
            playerEmits.push(...tracker.stepOverlayZone('player', player10C, pW, pH, 1280, 720, t).emitted);
        }
        assert.strictEqual(playerEmits.length, 0,
            `25C-1: Misread Player 10♣ arriving after causal Hole 6♣ must NOT emit a duplicate (got ${playerEmits.map(c => c.rank + c.suit)})`);

        // Case 2: 6♣ enters Hole at t=8000, Player settles as misread 10♣ at t=8500 BEFORE Hole timer fires (1200ms)
        // -> Player absorbs pendingHoleEmits so total emits across Hole + Player = 1 (0 duplicates)!
        tracker.reset();
        holeEmits = []; playerEmits = [];
        t = 8000;
        for (let f = 0; f < 4; f++) {
            holeEmits.push(...tracker.stepHole(hole6C, hW, hH, t));
            t += 45;
        }
        t = 8450;
        for (let f = 0; f < 5; f++) {
            playerEmits.push(...tracker.stepOverlayZone('player', player10C, pW, pH, 1280, 720, t).emitted);
            t += 70;
        }
        // Advance past holeEmitDelayMs -> pending Hole emit must have been absorbed!
        for (let k = 0; k < 6; k++) {
            t += 300;
            holeEmits.push(...tracker.stepHole(emptyHole, hW, hH, t));
        }
        assert.strictEqual(playerEmits.length + holeEmits.length, 1,
            `25C-2: Pending Hole 6♣ + misread Player 10♣ must emit exactly 1 card total (got P=${playerEmits.length}, H=${holeEmits.length})`);

        // Case 3: Non-regression — two rapid distinct same-color cards (5♠ then 6♣) both emit 2/2 cleanly!
        tracker.reset();
        holeEmits = []; playerEmits = [];
        const hole5S = createRgba(hW, hH, [34, 30, 26]);
        drawInfiniteCard(hole5S, hW, hH, 16, 10, 56, 56, '5', 'S');
        const player5S = createRgba(pW, pH, [34, 30, 26]);
        drawInfiniteCard(player5S, pW, pH, 40, 36, 56, 62, '5', 'S');
        const player5S6C = createRgba(pW, pH, [34, 30, 26]);
        drawInfiniteCard(player5S6C, pW, pH, 40, 36, 56, 62, '5', 'S');
        drawInfiniteCard(player5S6C, pW, pH, 118, 36, 56, 62, '6', 'C');

        t = 15000;
        for (let f = 0; f < 4; f++) { holeEmits.push(...tracker.stepHole(hole5S, hW, hH, t)); t += 45; }
        for (let f = 0; f < 5; f++) { holeEmits.push(...tracker.stepHole(emptyHole, hW, hH, t)); t += 45; }
        for (let f = 0; f < 4; f++) { playerEmits.push(...tracker.stepOverlayZone('player', player5S, pW, pH, 1280, 720, t).emitted); t += 70; }
        t += 400;
        for (let f = 0; f < 4; f++) { holeEmits.push(...tracker.stepHole(hole6C, hW, hH, t)); t += 45; }
        for (let f = 0; f < 5; f++) { holeEmits.push(...tracker.stepHole(emptyHole, hW, hH, t)); t += 45; }
        for (let f = 0; f < 4; f++) { playerEmits.push(...tracker.stepOverlayZone('player', player5S6C, pW, pH, 1280, 720, t).emitted); t += 70; }
        for (let k = 0; k < 6; k++) { t += 300; holeEmits.push(...tracker.stepHole(emptyHole, hW, hH, t)); }
        const allCards = playerEmits.concat(holeEmits).map(c => c.rank + c.suit);
        assert.strictEqual(allCards.length, 2, `25C-3: Two distinct black cards (5S, 6C) must emit 2 cards, got ${JSON.stringify(allCards)}`);
        assert(allCards.includes('5S') && allCards.includes('6C'), `25C-3: Expected [5S, 6C], got ${JSON.stringify(allCards)}`);
    }

    console.log('  [PASS] Infinite bottom-left 180° pip flip, AA top-border rank bridge immunity & causal Hole->Player rank-mismatch dedup verified');
}

function testGlossyFingernailSkinAndHoleFingerLiftAntiDup(ctx) {
    const { infCfg, hydratedInf } = ctx;
    const cfg = JSON.parse(JSON.stringify(infCfg));
    cfg.tracker.holeConfirmFrames = 2;
    cfg.tracker.holeEmitDelayMs = 1200;
    cfg.tracker.holeDedupWindowMs = 4500;
    cfg.tracker.minBoxConf = 0.50;

    // Helper: draw 180°-rotated rank glyph at bottom-right
    const stampInvertedRank = (rgba, w, h, x0, y0, rank, scale, col) => {
        const tmp = createRgba(w, h, [255, 255, 255]);
        stampRank(tmp, w, h, x0, y0, rank, scale, col);
        const rw = (rank === '10' ? 9 : 5) * scale;
        const rh = 7 * scale;
        for (let dy = 0; dy < rh; dy++) {
            for (let dx = 0; dx < rw; dx++) {
                const si = ((y0 + rh - 1 - dy) * w + (x0 + rw - 1 - dx)) * 4;
                if (tmp[si] < 245 || tmp[si + 1] < 245 || tmp[si + 2] < 245) {
                    const ti = ((y0 + dy) * w + (x0 + dx)) * 4;
                    rgba[ti] = tmp[si]; rgba[ti + 1] = tmp[si + 1]; rgba[ti + 2] = tmp[si + 2]; rgba[ti + 3] = 255;
                }
            }
        }
    };

    // --- 26A: Glossy pink manicured fingernail over top-left of Q♦ must be masked AND must NOT leak down felt edge to bottom-right Q ---
    {
        const w = 96, h = 74;
        // Warm brown studio felt around card (previously caused BFS to crawl around felt edge into bottom-right Q!)
        const buf = createRgba(w, h, [110, 82, 74]);
        // Slightly warm studio card paper (lum ~222)
        fillRect(buf, w, h, 10, 0, 76, 58, [238, 220, 220]);
        // 1px warm-brown anti-aliased transition border around left, right, bottom of card
        fillRect(buf, w, h, 9, 0, 1, 59, [152, 118, 118]);
        fillRect(buf, w, h, 86, 0, 1, 59, [152, 118, 118]);
        fillRect(buf, w, h, 9, 58, 78, 1, [152, 118, 118]);

        // Dealer finger entering from top border (y=0..18) + bright glossy pink fingernail tip (y=19..27)
        fillRect(buf, w, h, 22, 0, 24, 19, [218, 148, 149]);
        fillRect(buf, w, h, 26, 19, 18, 7, [246, 196, 202]); // bright glossy pink nail (lum=211 > paperLum-6!)
        fillRect(buf, w, h, 24, 26, 20, 3, [216, 174, 180]); // pink nail rim (redness=36, whiteMask-like!)

        // Top-right ♦, bottom-left ♦, and unobstructed 180°-rotated bottom-right Q
        stampSuitPip(buf, w, h, 70, 11, 6.2, 'D', [215, 34, 42]);
        stampSuitPip(buf, w, h, 24, 45, 6.2, 'D', [215, 34, 42]);
        stampInvertedRank(buf, w, h, 64, 40, 'Q', 2, [215, 34, 42]);

        const feat = M.extractCardFeatures(buf, w, h, { x: 0, y: 0, w, h }, { config: cfg, zoneKey: 'hole' });
        assert(feat && feat.rankBox, '26A: Q♦ with glossy pink fingernail must extract features');
        assert(feat.skinCount > 100 && feat.topLeftSkinFrac >= 0.14,
            `26A: Glossy fingernail must be detected as top-left skin (skinCount=${feat.skinCount}, tlFrac=${feat.topLeftSkinFrac.toFixed(2)})`);
        assert.strictEqual(feat.rankInverted, true,
            `26A: Must fall back to clean bottom-right inverted Q (got rBox=${JSON.stringify(feat.rankBox)})`);
        assert(feat.rankBox.x >= 0.50 && feat.rankBox.y >= 0.45,
            `26A: rankBox must sit on bottom-right Q, NOT fingernail tip (got ${JSON.stringify(feat.rankBox)})`);
        const pred = M.classifyCardFeatures(feat, hydratedInf, cfg, { keepLowConf: true });
        assert.strictEqual(pred.rawRankGuess, 'Q', `26A: Finger-occluded Q♦ must classify as Q (got ${pred.rawRankGuess})`);
        assert.strictEqual(pred.rawSuitGuess, 'D', `26A: Finger-occluded Q♦ must classify as D (got ${pred.rawSuitGuess})`);
    }

    // --- 26B: Finger-lift in-place Hole upgrade (same color+suit 10♦ -> Q♦ without leaving Hole must emit ONLY 1 card: Q♦!) ---
    {
        const tracker = M.createInfiniteSlotTracker(() => cfg, () => hydratedInf);
        const hW = 90, hH = 76;
        const emptyHole = createRgba(hW, hH, [34, 30, 26]);
        const hole10D = createRgba(hW, hH, [34, 30, 26]);
        drawInfiniteCard(hole10D, hW, hH, 16, 10, 56, 56, '10', 'D');
        const holeQD = createRgba(hW, hH, [34, 30, 26]);
        drawInfiniteCard(holeQD, hW, hH, 16, 10, 56, 56, 'Q', 'D');

        let emits = [];
        let t = 100;
        // Frames 1-3: card locks in as 10♦ (simulating brief finger misread before finger lifts)
        for (let f = 0; f < 4; f++) { emits.push(...tracker.stepHole(hole10D, hW, hH, t)); t += 45; }
        // 240ms later, card NEVER left the Hole -> dealer lifts finger revealing crisp Q♦!
        t += 240;
        for (let f = 0; f < 4; f++) { emits.push(...tracker.stepHole(holeQD, hW, hH, t)); t += 45; }
        // Card leaves Hole; advance past holeEmitDelayMs=1200 -> MUST emit ONLY 1 upgraded Q♦ (0 duplicates, no 10♦)!
        for (let k = 0; k < 7; k++) { t += 260; emits.push(...tracker.stepHole(emptyHole, hW, hH, t)); }
        assert.strictEqual(emits.length, 1, `26B: Finger-lift refinement 10♦ -> Q♦ must emit ONLY 1 card (got ${emits.map(c => c.rank + c.suit)})`);
        assert.strictEqual(emits[0].rank, 'Q', `26B: Upgraded Hole card must be Q (got ${emits[0].rank})`);
        assert.strictEqual(emits[0].suit, 'D', `26B: Upgraded Hole card suit must be D (got ${emits[0].suit})`);

        // Also test uncommitted 1-frame 10♦ -> Q♦ transition (must NOT flush 10♦ as a separate card!)
        tracker.reset();
        emits = [];
        t = 5000;
        emits.push(...tracker.stepHole(hole10D, hW, hH, t)); t += 45;
        for (let f = 0; f < 4; f++) { emits.push(...tracker.stepHole(holeQD, hW, hH, t)); t += 45; }
        for (let k = 0; k < 7; k++) { t += 260; emits.push(...tracker.stepHole(emptyHole, hW, hH, t)); }
        assert.strictEqual(emits.length, 1, `26B-uncommitted: 1-frame 10♦ -> Q♦ must emit ONLY 1 card (got ${emits.map(c => c.rank + c.suit)})`);
        assert.strictEqual(emits[0].rank, 'Q', `26B-uncommitted: Expected Q, got ${emits[0].rank}`);

        // Non-regression: genuine rapid back-to-back distinct suit/color (10♦ -> 5♠) STILL emits BOTH cards!
        tracker.reset();
        emits = [];
        const hole5S = createRgba(hW, hH, [34, 30, 26]);
        drawInfiniteCard(hole5S, hW, hH, 16, 10, 56, 56, '5', 'S');
        t = 10000;
        for (let f = 0; f < 4; f++) { emits.push(...tracker.stepHole(hole10D, hW, hH, t)); t += 45; }
        t += 260;
        for (let f = 0; f < 5; f++) { emits.push(...tracker.stepHole(hole5S, hW, hH, t)); t += 45; }
        for (let k = 0; k < 8; k++) { t += 260; emits.push(...tracker.stepHole(emptyHole, hW, hH, t)); }
        assert.strictEqual(emits.length, 2, `26B-nonreg: Distinct rapid 10♦ -> 5♠ must still emit 2 cards (got ${emits.map(c => c.rank + c.suit)})`);
    }

    console.log('  [PASS] Glossy pink fingernail skin mask (no felt-border leak) & Hole finger-lift in-place upgrade verified');
}

function testHalfEnteredHoleSuitAndSameRankRefinement(ctx) {
    const { infCfg, hydratedInf } = ctx;
    const cfg = JSON.parse(JSON.stringify(infCfg));
    cfg.tracker.holeConfirmFrames = 2;
    cfg.tracker.holeEmitDelayMs = 1200;
    cfg.tracker.holeDedupWindowMs = 4500;
    cfg.tracker.minBoxConf = 0.50;

    // Helpers to stamp 180°-rotated rank and suit pip
    const stampInvertedRank = (rgba, w, h, x0, y0, rank, scale, col) => {
        const tmp = createRgba(w, h, [255, 255, 255]);
        stampRank(tmp, w, h, x0, y0, rank, scale, col);
        const rw = (rank === '10' ? 9 : 5) * scale;
        const rh = 7 * scale;
        for (let dy = 0; dy < rh; dy++) {
            for (let dx = 0; dx < rw; dx++) {
                const si = ((y0 + rh - 1 - dy) * w + (x0 + rw - 1 - dx)) * 4;
                if (tmp[si] < 245 || tmp[si + 1] < 245 || tmp[si + 2] < 245) {
                    const ti = ((y0 + dy) * w + (x0 + dx)) * 4;
                    rgba[ti] = tmp[si]; rgba[ti + 1] = tmp[si + 1]; rgba[ti + 2] = tmp[si + 2]; rgba[ti + 3] = 255;
                }
            }
        }
    };
    const stampInvertedPip = (rgba, w, h, cx, cy, radius, suit, col) => {
        const tmp = createRgba(w, h, [255, 255, 255]);
        stampSuitPip(tmp, w, h, cx, cy, radius, suit, col);
        const r0 = Math.ceil(radius) + 1;
        for (let dy = -r0; dy <= r0; dy++) {
            for (let dx = -r0; dx <= r0; dx++) {
                const sx = Math.round(cx - dx), sy = Math.round(cy - dy);
                const tx = Math.round(cx + dx), ty = Math.round(cy + dy);
                if (sx < 0 || sx >= w || sy < 0 || sy >= h || tx < 0 || tx >= w || ty < 0 || ty >= h) continue;
                const si = (sy * w + sx) * 4;
                if (tmp[si] < 245 || tmp[si + 1] < 245 || tmp[si + 2] < 245) {
                    const ti = (ty * w + tx) * 4;
                    rgba[ti] = tmp[si]; rgba[ti + 1] = tmp[si + 1]; rgba[ti + 2] = tmp[si + 2]; rgba[ti + 3] = 255;
                }
            }
        }
    };

    // --- 27A: Half-entered physical Hole cards (Q♣ & 10♠) with grey center barcode + top-border speck ---
    // Only bottom half of card is in the crop: inverted bottom-left pip sits at y≈0.40 (< 0.46!), paired with
    // bottom-right inverted rank at y≈0.37. Must pick real bottom-left pip (suitInverted=true), NEVER the barcode!
    for (const [rank, suit] of [['Q', 'C'], ['10', 'S']]) {
        const w = 96, h = 62;
        const buf = createRgba(w, h, [76, 66, 58]); // warm brown table felt
        // Half-entered card entering from top (y=0..46), left/right margins on felt
        fillRect(buf, w, h, 8, 0, 80, 46, [238, 236, 234]);
        // Dealer fingertip sliding the card in from the top-left border (matches real half-entered Hole patches!)
        fillRect(buf, w, h, 14, 0, 26, 15, [214, 146, 146]);
        // Grey optical center barcode square at x≈0.46..0.56, y≈0.14..0.28 (previously mis-picked as suit pip!)
        fillRect(buf, w, h, 44, 9, 10, 8, [145, 145, 148]);
        // Small top-border noise speck at x≈0.45, y=1..5 (previously mis-picked on 10♠!)
        fillRect(buf, w, h, 43, 1, 7, 5, [118, 118, 122]);
        // Real 180°-inverted bottom-left suit pip at x≈24 (0.25*w), y≈31 (0.50*h -> by0≈0.40!)
        stampInvertedPip(buf, w, h, 24, 31, 6.4, suit, [24, 26, 30]);
        // Real 180°-inverted bottom-right rank paired horizontally with bottom-left pip (rCy ≈ 0.49*h!)
        const rx0 = rank === '10' ? 56 : 64;
        stampInvertedRank(buf, w, h, rx0, 24, rank, 2, [24, 26, 30]);

        const feat = M.extractCardFeatures(buf, w, h, { x: 0, y: 0, w, h }, { config: cfg, zoneKey: 'hole' });
        assert(feat && feat.rankBox && feat.suitBox, `27A: Half-entered ${rank}${suit} must extract rank+suit features`);
        assert.strictEqual(feat.rankInverted, true, `27A: Half-entered ${rank}${suit} must use 180°-inverted bottom-right rank`);
        assert.strictEqual(feat.suitInverted, true, `27A: Half-entered ${rank}${suit} bottom-left pip must be 180°-flipped`);
        assert(feat.suitBox.x < 0.35 && feat.suitBox.y >= 0.32,
            `27A: Half-entered ${rank}${suit} must lock onto bottom-left pip, NOT center barcode/speck (got sBox=${JSON.stringify(feat.suitBox)})`);
        const pred = M.classifyCardFeatures(feat, hydratedInf, cfg, { keepLowConf: true });
        assert.strictEqual(pred.rawRankGuess, rank, `27A: Half-entered ${rank}${suit} must classify rank=${rank} (got ${pred.rawRankGuess})`);
        assert.strictEqual(pred.rawSuitGuess, suit, `27A: Half-entered ${rank}${suit} must classify suit=${suit} (got ${pred.rawSuitGuess})`);
    }

    // --- 27B: Same-rank suit-refinement in-place Hole upgrade (Q♠ -> Q♣ without leaving Hole = ONLY 1 card: Q♣!) ---
    {
        const tracker = M.createInfiniteSlotTracker(() => cfg, () => hydratedInf);
        const hW = 90, hH = 76;
        const emptyHole = createRgba(hW, hH, [34, 30, 26]);
        const holeQS = createRgba(hW, hH, [34, 30, 26]);
        drawInfiniteCard(holeQS, hW, hH, 16, 10, 56, 56, 'Q', 'S');
        const holeQC = createRgba(hW, hH, [34, 30, 26]);
        drawInfiniteCard(holeQC, hW, hH, 16, 10, 56, 56, 'Q', 'C');
        const hole9C = createRgba(hW, hH, [34, 30, 26]);
        drawInfiniteCard(hole9C, hW, hH, 16, 10, 56, 56, '9', 'C');

        // 1) Committed pending upgrade: half-entered Q♠ locks in, 240ms later clearer Q♣ arrives -> upgrades in-place to 1 Q♣!
        let emits = [];
        let t = 100;
        for (let f = 0; f < 4; f++) { emits.push(...tracker.stepHole(holeQS, hW, hH, t)); t += 45; }
        t += 240;
        for (let f = 0; f < 4; f++) { emits.push(...tracker.stepHole(holeQC, hW, hH, t)); t += 45; }
        for (let k = 0; k < 7; k++) { t += 260; emits.push(...tracker.stepHole(emptyHole, hW, hH, t)); }
        assert.strictEqual(emits.length, 1, `27B-1: Same-rank suit refinement Q♠ -> Q♣ must emit ONLY 1 card (got ${emits.map(c => c.rank + c.suit)})`);
        assert.strictEqual(`${emits[0].rank}${emits[0].suit}`, 'QC', `27B-1: Upgraded Hole card must be QC (got ${emits[0].rank}${emits[0].suit})`);

        // 2) Uncommitted 1-frame Q♠ -> Q♣ transition: must NOT flush Q♠ as a separate card!
        tracker.reset();
        emits = [];
        t = 5000;
        emits.push(...tracker.stepHole(holeQS, hW, hH, t)); t += 45;
        for (let f = 0; f < 4; f++) { emits.push(...tracker.stepHole(holeQC, hW, hH, t)); t += 45; }
        for (let k = 0; k < 7; k++) { t += 260; emits.push(...tracker.stepHole(emptyHole, hW, hH, t)); }
        assert.strictEqual(emits.length, 1, `27B-2: Uncommitted 1-frame Q♠ -> Q♣ must emit ONLY 1 card (got ${emits.map(c => c.rank + c.suit)})`);
        assert.strictEqual(`${emits[0].rank}${emits[0].suit}`, 'QC', `27B-2: Expected QC, got ${emits[0].rank}${emits[0].suit}`);

        // 3) Post-emit resting card: Q♠ rests past holeEmitDelayMs=1200 (emits once), then clarifies to Q♣ without leaving -> NO duplicate!
        tracker.reset();
        emits = [];
        t = 10000;
        for (let f = 0; f < 4; f++) { emits.push(...tracker.stepHole(holeQS, hW, hH, t)); t += 45; }
        t += 1300; // exceeds emitDelay=1200 while card stays in Hole
        emits.push(...tracker.stepHole(holeQS, hW, hH, t)); t += 45;
        for (let f = 0; f < 4; f++) { emits.push(...tracker.stepHole(holeQC, hW, hH, t)); t += 45; }
        for (let k = 0; k < 7; k++) { t += 260; emits.push(...tracker.stepHole(emptyHole, hW, hH, t)); }
        assert.strictEqual(emits.length, 1, `27B-3: Post-emit resting card Q♠ -> Q♣ without leaving Hole must NOT duplicate (got ${emits.map(c => c.rank + c.suit)})`);

        // 4) Non-regression: rapid distinct same-color card (Q♠ -> 9♣, diff rank + diff suit) STILL emits BOTH cards!
        tracker.reset();
        emits = [];
        t = 20000;
        for (let f = 0; f < 4; f++) { emits.push(...tracker.stepHole(holeQS, hW, hH, t)); t += 45; }
        t += 260;
        for (let f = 0; f < 5; f++) { emits.push(...tracker.stepHole(hole9C, hW, hH, t)); t += 45; }
        for (let k = 0; k < 8; k++) { t += 260; emits.push(...tracker.stepHole(emptyHole, hW, hH, t)); }
        assert.strictEqual(emits.length, 2, `27B-4: Rapid distinct Q♠ -> 9♣ must still emit 2 cards (got ${emits.map(c => c.rank + c.suit)})`);

        // 5) Non-regression: distinct Q♠ -> empty felt -> next deal Q♣ (>1.2s later) STILL emits BOTH cards!
        tracker.reset();
        emits = [];
        t = 30000;
        for (let f = 0; f < 4; f++) { emits.push(...tracker.stepHole(holeQS, hW, hH, t)); t += 45; }
        for (let f = 0; f < 6; f++) { emits.push(...tracker.stepHole(emptyHole, hW, hH, t)); t += 210; } // 1.26s inter-card gap
        for (let f = 0; f < 4; f++) { emits.push(...tracker.stepHole(holeQC, hW, hH, t)); t += 45; }
        for (let k = 0; k < 8; k++) { t += 260; emits.push(...tracker.stepHole(emptyHole, hW, hH, t)); }
        assert.strictEqual(emits.length, 2, `27B-5: Separated Q♠ -> empty -> Q♣ must still emit 2 cards (got ${emits.map(c => c.rank + c.suit)})`);
    }

    console.log('  [PASS] Half-entered Hole bottom-left pip selection (barcode/speck immunity) & same-rank suit-refinement anti-duplicate verified');
}

function testClassic7LabelingPatchAlignmentAndDeskew() {
    const clsCfg = M.createDefaultConfig('classic');

    // Helper: render a tilted foreshortened Classic 7 4-corner card (wide aspect like real Evolution Classic 7 seats)
    const renderTiltedClassic4Corner = (w, h, cx, cy, cw, ch, rank, suit, angleDeg, extraRedCorner) => {
        const tmpW = cw + 40, tmpH = ch + 40;
        const cardBuf = createRgba(tmpW, tmpH, [26, 98, 56]);
        const ox = 20, oy = 20;
        fillRect(cardBuf, tmpW, tmpH, ox, oy, cw, ch, [238, 240, 242]);
        const isRed = (suit === 'H' || suit === 'D');
        const ink = isRed ? [210, 34, 42] : [22, 25, 31];
        // Top-left upright rank
        stampRank(cardBuf, tmpW, tmpH, ox + 4, oy + 4, rank, 2, ink);
        // Top-right upright suit pip
        stampSuitPip(cardBuf, tmpW, tmpH, ox + cw - 11, oy + 11, 6.0, suit, ink);
        // Center grey optical barcode
        fillRect(cardBuf, tmpW, tmpH, ox + Math.round(cw * 0.36), oy + Math.round(ch * 0.44), Math.round(cw * 0.28), Math.round(ch * 0.14), [145, 148, 152]);
        // Optional large overlapping red neighbor card in top-right (like red K♥ overlapping black 10♠)
        if (extraRedCorner) {
            fillRect(cardBuf, tmpW, tmpH, ox + Math.round(cw * 0.50), oy + 1, Math.round(cw * 0.48), Math.round(ch * 0.48), [240, 240, 242]);
            fillRect(cardBuf, tmpW, tmpH, ox + Math.round(cw * 0.54), oy + 3, Math.round(cw * 0.40), Math.round(ch * 0.40), [212, 32, 42]);
        }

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
    };

    // 1. Wide foreshortened tilted Seat 1 (-26 deg) & Seat 7 (+26 deg) cards:
    //    - Must NOT clip top-left rank or top-right suit corners during deskew
    //    - Custom anchors drawn in feats.patchRgba space (cvInspCard) must capture the exact rank & suit
    //    - Re-extracting on saved patchRgba with deskewAngle=0 (Tab 3 editor) must match Tab 2 bit-for-bit!
    for (const deg of [-26, 26]) {
        const angRad = (deg * Math.PI) / 180;
        const { scene: refScene, box: refBox } = renderTiltedClassic4Corner(160, 120, 80, 60, 62, 42, '7', 'H', 0, false);
        const refFeats = M.extractCardFeatures(refScene, 160, 120, refBox, {
            config: clsCfg, modelType: 'classic', zoneKey: 'seat', deskewAngle: 0,
            customAnchors: { rank: [0.03, 0.04, 0.28, 0.42], suit: [0.70, 0.05, 0.28, 0.44] },
            forceExtract: true, includePatchRgba: true
        });
        assert(refFeats && refFeats.patchRgba, 'Reference upright card extracted');

        const { scene, box } = renderTiltedClassic4Corner(160, 120, 80, 60, 62, 42, '7', 'H', deg, false);
        const initFeats = M.extractCardFeatures(scene, 160, 120, box, {
            config: clsCfg, modelType: 'classic', zoneKey: 'seat', deskewAngle: angRad,
            forceExtract: true, includePatchRgba: true
        });
        assert(initFeats && initFeats.patchRgba, `Deskewed patchRgba returned at ${deg}deg`);
        assert(Math.abs(initFeats.deskewAngle - angRad) < 1e-6, 'deskewAngle metadata preserved');
        assert.strictEqual(initFeats.patchRgba.length, initFeats.rw * initFeats.rh * 4, 'patchRgba matches rw*rh*4');

        // User draws Rank & Suit sub-boxes on cvInspCard (showing initFeats.patchRgba)
        const custom = { rank: [0.03, 0.04, 0.28, 0.42], suit: [0.70, 0.05, 0.28, 0.44] };
        const tab2 = M.extractCardFeatures(scene, 160, 120, box, {
            config: clsCfg, modelType: 'classic', zoneKey: 'seat', deskewAngle: angRad,
            customAnchors: custom, forceExtract: true, includePatchRgba: true
        });
        assert(tab2 && tab2.patchRgba, `Tab 2 custom extraction succeeded at ${deg}deg`);

        // Verify captured Rank 20x24 & Suit 16x16 genuinely match the upright reference glyph/pip (not shifted/barcode!)
        const rankSim = M.nccScore(tab2.rankFeat.subarray(0, 480), refFeats.rankFeat.subarray(0, 480));
        const suitSim = M.nccScore(tab2.suitFeat.subarray(0, 256), refFeats.suitFeat.subarray(0, 256));
        assert(rankSim >= 0.72, `Classic ${deg}deg custom Rank box must match drawn rank (NCC=${rankSim.toFixed(3)})`);
        assert(suitSim >= 0.75, `Classic ${deg}deg custom Suit box must match drawn suit (NCC=${suitSim.toFixed(3)})`);

        // Simulate Tab 3 Sample Editor: re-extract directly from saved deskewed patchRgba with deskewAngle=0
        const tab3 = M.extractCardFeatures(tab2.patchRgba, tab2.rw, tab2.rh, { x: 0, y: 0, w: tab2.rw, h: tab2.rh }, {
            config: clsCfg, modelType: 'classic', zoneKey: 'seat', deskewAngle: 0,
            customAnchors: custom, forceExtract: true
        });
        assert(tab3, `Tab 3 re-extraction succeeded at ${deg}deg`);
        for (let i = 0; i < 480; i++) {
            assert(Math.abs(tab2.rank20x24[i] - tab3.rank20x24[i]) < 1e-6, `Tab 2 vs Tab 3 rank20x24 mismatch at px ${i}`);
        }
        for (let i = 0; i < 256; i++) {
            assert(Math.abs(tab2.suit16x16[i] - tab3.suit16x16[i]) < 1e-6, `Tab 2 vs Tab 3 suit16x16 mismatch at px ${i}`);
        }
    }

    // 2. Wide horizontal Classic dealerFelt card (w > h):
    //    detectClassicFeltZone MUST keep deskewAngle === 0 (never falsely rotate ±48.7° due to wide-blob PCA!)
    {
        const w = 120, h = 80;
        const scene = createRgba(w, h, [26, 98, 56]);
        fillRect(scene, w, h, 26, 20, 62, 40, [238, 240, 242]); // aspect 1.55 (wider than tall!)
        stampRank(scene, w, h, 30, 24, '5', 2, [210, 34, 42]);
        stampSuitPip(scene, w, h, 76, 30, 5.5, 'H', [210, 34, 42]);
        const { solid } = M.buildClassicFeltSolidMask(scene, w, h, null, clsCfg);
        const dets = M.detectClassicFeltZone(scene, w, h, 800, 600, solid, null, clsCfg, {
            isDealerFelt: true, keepLowConf: true, includePatchRgba: true
        });
        assert(dets.length >= 1, 'Wide dealerFelt card detected');
        for (const d of dets) {
            assert.strictEqual(d.deskewAngle, 0, `Horizontal dealerFelt card must NOT be PCA-rotated (got ${d.deskewAngle})`);
            assert(d.cropRgba && d.cropW > 0 && d.cropH > 0, 'Classic detection includes cropRgba when requested');
        }
    }

    // 3. Mixed-color overlap explicit-anchor color isolation (black 10♠ overlapped by large red corner):
    //    Explicit Rank & Suit boxes drawn over the black card must capture crisp black ink (color='B', max >= 0.70)
    {
        const angRad = (-17 * Math.PI) / 180;
        const { scene, box } = renderTiltedClassic4Corner(160, 120, 80, 60, 66, 44, '10', 'S', -17, true);
        // Add a bottom-left black spade in the unobstructed corner via upright scene first (or test top-left rank + unobstructed black ink)
        const baseFeats = M.extractCardFeatures(scene, 160, 120, box, {
            config: clsCfg, modelType: 'classic', zoneKey: 'seat', deskewAngle: angRad,
            forceExtract: true, includePatchRgba: true
        });
        assert.strictEqual(baseFeats.color, 'R', 'Overlapping large red corner pollutes whole-patch color to R');

        const expFeats = M.extractCardFeatures(scene, 160, 120, box, {
            config: clsCfg, modelType: 'classic', zoneKey: 'seat', deskewAngle: angRad,
            customAnchors: { rank: [0.02, 0.04, 0.34, 0.42], suit: null },
            forceExtract: true, includePatchRgba: true
        });
        assert.strictEqual(expFeats.color, 'B', 'Explicit Rank anchor over black 10 must override overlapping red neighbor to color B');
        let rankMax = 0;
        for (let i = 0; i < 480; i++) if (expFeats.rank20x24[i] > rankMax) rankMax = expFeats.rank20x24[i];
        assert(rankMax >= 0.90, `Explicit black rank must have crisp ink (max=${rankMax.toFixed(2)})`);
    }

    console.log('  [PASS] Classic 7-Seat WYSIWYG deskewed patch alignment, non-clipping rotation, wide dealerFelt 0° guard & mixed-color explicit anchor verified');
}

function testClassic7BorderCleanupAndMultiAnglePiles() {
    const clsCfg = M.createDefaultConfig('classic');

    // Helper: stamp a rotated Classic card (with optional beveled AA border + inter-card shadow) onto a purple felt scene
    const stampClassicCard = (scene, W, H, cx, cy, cw, ch, rank, suit, angleDeg, opts) => {
        const o = opts || {};
        const local = createRgba(cw, ch, [238, 240, 242]);
        const isRed = (suit === 'H' || suit === 'D');
        const ink = isRed ? [212, 34, 42] : [26, 26, 30];
        stampRank(local, cw, ch, 4, 4, rank, 2, ink);
        stampSuitPip(local, cw, ch, 10, 25, 4.8, suit, ink);
        if (o.bevelBorder) {
            for (let x = 0; x < cw; x++) {
                const top = x * 4, bot = ((ch - 1) * cw + x) * 4;
                local[top] = 132; local[top + 1] = 116; local[top + 2] = 122;
                local[bot] = 132; local[bot + 1] = 116; local[bot + 2] = 122;
            }
            for (let y = 0; y < ch; y++) {
                const l = (y * cw) * 4, r = (y * cw + cw - 1) * 4;
                local[l] = 132; local[l + 1] = 116; local[l + 2] = 122;
                local[r] = 132; local[r + 1] = 116; local[r + 2] = 122;
            }
        }
        const rad = (angleDeg * Math.PI) / 180;
        const cos = Math.cos(rad), sin = Math.sin(rad);
        const radBox = Math.ceil(Math.hypot(cw, ch) * 0.5) + 4;
        if (o.borderShadow) {
            for (let dy = -radBox; dy <= radBox; dy++) {
                for (let dx = -radBox; dx <= radBox; dx++) {
                    const gx = Math.round(cx + dx), gy = Math.round(cy + dy);
                    if (gx < 0 || gx >= W || gy < 0 || gy >= H) continue;
                    const lx = dx * cos + dy * sin + cw * 0.5;
                    const ly = -dx * sin + dy * cos + ch * 0.5;
                    if (lx >= -2 && lx <= cw + 2 && ly >= -2 && ly <= ch + 2 && (lx < 0 || lx >= cw || ly < 0 || ly >= ch)) {
                        const di = (gy * W + gx) * 4;
                        if (scene[di] > 200 && scene[di + 1] > 200 && scene[di + 2] > 200) {
                            scene[di] = o.borderShadow; scene[di + 1] = o.borderShadow; scene[di + 2] = o.borderShadow;
                        }
                    }
                }
            }
        }
        for (let dy = -radBox; dy <= radBox; dy++) {
            for (let dx = -radBox; dx <= radBox; dx++) {
                const gx = Math.round(cx + dx), gy = Math.round(cy + dy);
                if (gx < 0 || gx >= W || gy < 0 || gy >= H) continue;
                const lx = dx * cos + dy * sin + cw * 0.5;
                const ly = -dx * sin + dy * cos + ch * 0.5;
                if (lx >= 0 && lx < cw - 1 && ly >= 0 && ly < ch - 1) {
                    const ix = Math.floor(lx), iy = Math.floor(ly);
                    const fx = lx - ix, fy = ly - iy;
                    const i00 = (iy * cw + ix) * 4, i10 = i00 + 4, i01 = i00 + cw * 4, i11 = i01 + 4;
                    const di = (gy * W + gx) * 4;
                    for (let c = 0; c < 3; c++) {
                        scene[di + c] = Math.round(
                            (local[i00 + c] * (1 - fx) + local[i10 + c] * fx) * (1 - fy) +
                            (local[i01 + c] * (1 - fx) + local[i11 + c] * fx) * fy
                        );
                    }
                    scene[di + 3] = 255;
                }
            }
        }
    };

    // --- 1. Non-green (purple/burgundy + gold trim + beveled border) felt cleanup ---
    {
        // Sanity check isTableFeltColor: hits purple/green/brown-gold/blue felt, NEVER hits crimson red or neutral black ink
        assert.strictEqual(M.isTableFeltColor(58, 28, 41, 38, 10), true, 'Purple/burgundy Evolution felt recognized');
        assert.strictEqual(M.isTableFeltColor(127, 90, 40, 95, 10), true, 'Dark gold/brown table trim recognized');
        assert.strictEqual(M.isTableFeltColor(22, 92, 46, 65, 10), true, 'Green table felt recognized');
        assert.strictEqual(M.isTableFeltColor(26, 48, 96, 47, 10), true, 'Blue/navy table felt recognized');
        assert.strictEqual(M.isTableFeltColor(205, 34, 42, 86, 10), false, 'Crimson red suit/rank ink NEVER masked as felt');
        assert.strictEqual(M.isTableFeltColor(138, 44, 52, 73, 10), false, 'Darker crimson red ink NEVER masked as felt');
        assert.strictEqual(M.isTableFeltColor(38, 36, 38, 37, 10), false, 'Neutral black card ink NEVER masked as felt');

        // Render tilted 10♣ & Q♥ on dark purple Evolution felt with gold table trim and beveled border,
        // and draw explicit Rank/Suit boxes that overshoot into the exterior purple felt + gold trim + card bevel!
        for (const spec of [
            { r: '10', s: 'C', col: 'B', deg: -24 },
            { r: 'Q',  s: 'H', col: 'R', deg: 22 }
        ]) {
            const W = 160, H = 140;
            // Clean upright reference on green felt (tight inside card)
            const refScene = createRgba(W, H, [26, 98, 56]);
            stampClassicCard(refScene, W, H, 80, 70, 56, 66, spec.r, spec.s, 0, { bevelBorder: false });
            const refFeats = M.extractCardFeatures(refScene, W, H, { x: 52, y: 37, w: 56, h: 66 }, {
                config: clsCfg, modelType: 'classic', zoneKey: 'seat', deskewAngle: 0, forceExtract: true
            });
            assert(refFeats, `Reference ${spec.r}${spec.s} extracted`);

            // Dirty tilted scene: dark purple felt + gold trim stripe + beveled card border + overshooting explicit boxes
            const scene = createRgba(W, H, [58, 28, 41]);
            fillRect(scene, W, H, 0, 26, W, 16, [127, 90, 40]); // gold table trim right next to card edge!
            fillRect(scene, W, H, 10, 44, 18, 8, [225, 224, 220]); // bright white felt lettering outside card!
            stampClassicCard(scene, W, H, 80, 70, 56, 66, spec.r, spec.s, spec.deg, { bevelBorder: true });

            const box = { x: 34, y: 20, w: 92, h: 100 };
            const estRad = M.estimateClassicCardAngle(scene, W, H, box, 0, clsCfg);
            const estDeg = (estRad * 180) / Math.PI;
            assert(
                Math.abs(estDeg - spec.deg) <= 3.5,
                `estimateClassicCardAngle for ${spec.r}${spec.s} @ ${spec.deg}° must be within 3.5° (got ${estDeg.toFixed(1)}°)`
            );

            // Explicit boxes that deliberately overshoot the top-left border onto purple felt & gold trim
            const feats = M.extractCardFeatures(scene, W, H, box, {
                config: clsCfg, modelType: 'classic', zoneKey: 'seat', deskewAngle: estRad,
                customAnchors: {
                    rank: [0.00, 0.00, 0.44, 0.29],
                    suit: [0.00, 0.28, 0.34, 0.28]
                },
                forceExtract: true
            });
            assert(feats, `Dirty purple-felt ${spec.r}${spec.s} extracted`);
            assert.strictEqual(feats.color, spec.col, `Color preserved for ${spec.r}${spec.s} on purple+gold felt`);
            const rankNcc = M.nccScore(M.normalizeVec(refFeats.rank20x24), M.normalizeVec(feats.rank20x24));
            const suitNcc = M.nccScore(M.normalizeVec(refFeats.suit16x16), M.normalizeVec(feats.suit16x16));
            assert(rankNcc >= 0.78, `Border-cleaned explicit Rank for ${spec.r}${spec.s} must match clean ref (NCC=${rankNcc.toFixed(3)})`);
            assert(suitNcc >= 0.78, `Border-cleaned explicit Suit for ${spec.r}${spec.s} must match clean ref (NCC=${suitNcc.toFixed(3)})`);

            // Also verify auto-detected extraction (no customAnchors) on purple felt + gold trim + beveled border!
            const autoFeats = M.extractCardFeatures(scene, W, H, box, {
                config: clsCfg, modelType: 'classic', zoneKey: 'seat', deskewAngle: estRad,
                forceExtract: true
            });
            assert(autoFeats, `Auto-detected purple-felt ${spec.r}${spec.s} extracted`);
            assert.strictEqual(autoFeats.color, spec.col, `Auto color preserved for ${spec.r}${spec.s}`);
            const autoRankNcc = M.nccScore(M.normalizeVec(refFeats.rank20x24), M.normalizeVec(autoFeats.rank20x24));
            const autoSuitNcc = M.nccScore(M.normalizeVec(refFeats.suit16x16), M.normalizeVec(autoFeats.suit16x16));
            assert(autoRankNcc >= 0.78, `Auto-detected Rank for ${spec.r}${spec.s} on purple+gold felt must match clean ref (NCC=${autoRankNcc.toFixed(3)})`);
            assert(autoSuitNcc >= 0.78, `Auto-detected Suit for ${spec.r}${spec.s} on purple+gold felt must match clean ref (NCC=${autoSuitNcc.toFixed(3)})`);

            // Verify outer corner pixel (0,0) of rank20x24 is zero (no purple felt / bevel border pollution!)
            assert(feats.rank20x24[0] < 0.05, `Rank top-left corner must be clean of felt/border dirt (got ${feats.rank20x24[0].toFixed(2)})`);
            if (spec.r === '10') {
                let leftM = 0, totM = 0;
                for (let y = 0; y < 24; y++) {
                    for (let x = 0; x < 20; x++) {
                        const v = feats.rank20x24[y * 20 + x];
                        totM += v;
                        if (x < 9) leftM += v;
                    }
                }
                assert(leftM / Math.max(1e-4, totM) >= 0.18, `Edge-near '1' of '10' must remain intact (leftFrac=${(leftM / Math.max(1e-4, totM)).toFixed(2)})`);
            }
        }
    }

    // --- 2. Multi-angle piled-card bounding box detection & per-card individual angles ---
    const runPileCheck = (label, W, H, refW, refH, isDealer, specs, checks) => {
        const scene = createRgba(W, H, [58, 28, 41]);
        for (const c of specs) {
            stampClassicCard(scene, W, H, c.cx, c.cy, c.cw, c.ch, c.r, c.s, c.ang, { borderShadow: c.sh || 0 });
        }
        const { solid } = M.buildClassicFeltSolidMask(scene, W, H, null, clsCfg);
        const dets = M.detectClassicFeltZone(scene, W, H, refW, refH, solid, null, clsCfg, {
            isDealerFelt: isDealer, keepLowConf: true, includePatchRgba: true
        });
        assert.strictEqual(
            dets.length, specs.length,
            `${label}: expected ${specs.length} cards, got ${dets.length} (${JSON.stringify(dets.map(d => d.box))})`
        );
        checks(dets);
    };

    // 2A. 2 cards piled at DIFFERENT angles (+28° & +4°) with dark shadow seam
    runPileCheck('2-card diff-angle (+28°,+4°) w/ shadow', 260, 180, 960, 720, false, [
        { cx: 100, cy: 100, cw: 46, ch: 60, r: 'K', s: 'S', ang: 28 },
        { cx: 138, cy: 76,  cw: 46, ch: 60, r: '7', s: 'H', ang: 4, sh: 120 }
    ], (dets) => {
        const sorted = dets.slice().sort((a, b) => a.box.x - b.box.x);
        const deg0 = (sorted[0].deskewAngle * 180) / Math.PI;
        const deg1 = (sorted[1].deskewAngle * 180) / Math.PI;
        assert(sorted[0].box.h >= 60, `Occluded Card 1 must keep full visible height (got ${sorted[0].box.h})`);
        assert(Math.abs(deg0 - 28) <= 4.0, `Card 1 angle must match +28° within 4° (got ${deg0.toFixed(1)}°)`);
        assert(Math.abs(deg1 - 4) <= 5.0, `Card 2 angle must match +4° within 5° (got ${deg1.toFixed(1)}°)`);
        assert.strictEqual(sorted[0].color, 'B');
        assert.strictEqual(sorted[1].color, 'R');
    });

    // 2B. 2 cards piled at DIFFERENT angles (-26° & +14°) with ZERO shadow seam (completely fused white)
    runPileCheck('2-card diff-angle (-26°,+14°) ZERO shadow', 260, 180, 960, 720, false, [
        { cx: 96,  cy: 100, cw: 46, ch: 60, r: 'Q', s: 'D', ang: -26 },
        { cx: 140, cy: 78,  cw: 46, ch: 60, r: '4', s: 'C', ang: 14, sh: 0 }
    ], (dets) => {
        const sorted = dets.slice().sort((a, b) => a.box.x - b.box.x);
        const deg0 = (sorted[0].deskewAngle * 180) / Math.PI;
        const deg1 = (sorted[1].deskewAngle * 180) / Math.PI;
        assert(Math.abs(deg0 - (-26)) <= 4.0, `Zero-shadow Card 1 must match -26° (got ${deg0.toFixed(1)}°)`);
        assert(Math.abs(deg1 - 14) <= 4.0, `Zero-shadow Card 2 must match +14° (got ${deg1.toFixed(1)}°)`);
        assert.strictEqual(sorted[0].color, 'R');
        assert.strictEqual(sorted[1].color, 'B');
    });

    // 2C. 3 cards piled diagonally at 3 DIFFERENT angles (+26°, +12°, -5°), both WITH shadow & ZERO shadow
    for (const sh of [130, 0]) {
        runPileCheck(`3-card diff-angle (+26°,+12°,-5°) sh=${sh}`, 320, 200, 960, 720, false, [
            { cx: 90,  cy: 122, cw: 46, ch: 60, r: '9', s: 'S', ang: 26 },
            { cx: 130, cy: 96,  cw: 46, ch: 60, r: '5', s: 'H', ang: 12, sh },
            { cx: 170, cy: 72,  cw: 46, ch: 60, r: 'A', s: 'C', ang: -5, sh }
        ], (dets) => {
            const sorted = dets.slice().sort((a, b) => a.box.x - b.box.x);
            const expDegs = [26, 12, -5];
            const expCols = ['B', 'R', 'B'];
            for (let i = 0; i < 3; i++) {
                const deg = (sorted[i].deskewAngle * 180) / Math.PI;
                assert(
                    Math.abs(deg - expDegs[i]) <= 4.5,
                    `3-card pile (sh=${sh}) card ${i} angle must match ${expDegs[i]}° within 4.5° (got ${deg.toFixed(1)}°)`
                );
                assert.strictEqual(sorted[i].color, expCols[i], `3-card pile (sh=${sh}) card ${i} color`);
            }
        });
    }

    // 2D. 2 foreshortened wide cards (-22°, -6°) with subtle L=198 shadow (above paperLumMin=186!)
    runPileCheck('2 foreshortened wide cards (-22°,-6°) subtle L=198', 260, 180, 960, 720, false, [
        { cx: 100, cy: 102, cw: 58, ch: 40, r: '4', s: 'C', ang: -22 },
        { cx: 132, cy: 78,  cw: 58, ch: 40, r: '8', s: 'H', ang: -6, sh: 198 }
    ], (dets) => {
        const sorted = dets.slice().sort((a, b) => a.box.x - b.box.x);
        const deg0 = (sorted[0].deskewAngle * 180) / Math.PI;
        const deg1 = (sorted[1].deskewAngle * 180) / Math.PI;
        assert(Math.abs(deg0 - (-22)) <= 4.0, `Wide Card 1 angle must match -22° (got ${deg0.toFixed(1)}°)`);
        assert(Math.abs(deg1 - (-6)) <= 4.0, `Wide Card 2 angle must match -6° (got ${deg1.toFixed(1)}°)`);
        assert.strictEqual(sorted[0].color, 'B');
        assert.strictEqual(sorted[1].color, 'R');
    });

    // 2E. Single wide foreshortened tilted card (64x42 @ +26°) with black 10♠: NEVER falsely split!
    runPileCheck('Single wide foreshortened tilted card (64x42 @ +26°)', 200, 150, 960, 720, false, [
        { cx: 100, cy: 75, cw: 64, ch: 42, r: '10', s: 'S', ang: 26 }
    ], (dets) => {
        const d = dets[0];
        const deg = (d.deskewAngle * 180) / Math.PI;
        assert(d.box.w >= 66 && d.box.h >= 56, `Single wide tilted card must keep full unsplit bbox (got ${d.box.w}x${d.box.h})`);
        assert(Math.abs(deg - 26) <= 3.0, `Single wide tilted card angle must match +26° (got ${deg.toFixed(1)}°)`);
        assert.strictEqual(d.color, 'B');
    });

    // 2F. 3-card horizontal dealerFelt fan: exact 3 boxes with 0° deskewAngle
    runPileCheck('3-card horizontal dealerFelt fan', 240, 100, 960, 720, true, [
        { cx: 70,  cy: 50, cw: 40, ch: 46, r: 'K', s: 'H', ang: 0 },
        { cx: 100, cy: 50, cw: 40, ch: 46, r: '6', s: 'C', ang: 0, sh: 165 },
        { cx: 130, cy: 50, cw: 40, ch: 46, r: '3', s: 'D', ang: 0, sh: 165 }
    ], (dets) => {
        const sorted = dets.slice().sort((a, b) => a.box.x - b.box.x);
        assert.deepStrictEqual(sorted.map(d => d.color), ['R', 'B', 'R']);
        for (const d of sorted) {
            assert.strictEqual(d.deskewAngle, 0, `dealerFelt fan card must keep 0° deskew (got ${d.deskewAngle})`);
        }
    });

    console.log('  [PASS] Classic 7-Seat border/purple-felt cleanup & multi-angle piled-card watershed segmentation verified');
}

function testClassic7Chroma420RedInkAndTiltTraining() {
    const clsCfg = M.createDefaultConfig('classic');
    clsCfg.tracker.suitConfMin = 0.0;
    clsCfg.tracker.rankConfMin = 0.0;
    clsCfg.tracker.minBoxConf = 0.0;

    const setPx = (buf, w, h, x, y, rgb) => {
        if (x < 0 || x >= w || y < 0 || y >= h) return;
        const i = (y * w + x) * 4;
        buf[i] = rgb[0]; buf[i + 1] = rgb[1]; buf[i + 2] = rgb[2]; buf[i + 3] = 255;
    };

    // --- 1. 4:2:0 Chroma-subsampled red heart (♥): bright-paper pink bleed MUST NOT fill cleft or grow tip tail ---
    {
        const W = 72, H = 84;
        const makeCard = (withBleed) => {
            const buf = createRgba(W, H, [58, 28, 41]);
            fillRect(buf, W, H, 6, 6, 60, 72, [232, 232, 234]);
            stampRank(buf, W, H, 12, 11, '7', 2, [188, 36, 44]);
            stampSuitPip(buf, W, H, 20, 40, 7.0, 'H', [188, 36, 44]);
            if (withBleed) {
                // Inject 4:2:0 bright-paper pink chroma bleed (lum≈210, red≈52) into the top heart cleft
                // AND 3px below the bottom tip (exact artifact from real Evolution Classic 7 sample #53 7♥)
                for (let y = 32; y <= 37; y++) {
                    for (let x = 18; x <= 22; x++) {
                        const i = (y * W + x) * 4;
                        if (buf[i] > 210 && buf[i + 1] > 210) setPx(buf, W, H, x, y, [246, 193, 196]);
                    }
                }
                for (let y = 47; y <= 50; y++) {
                    for (let x = 18; x <= 22; x++) {
                        const i = (y * W + x) * 4;
                        if (buf[i] > 210 && buf[i + 1] > 210) setPx(buf, W, H, x, y, [246, 194, 196]);
                    }
                }
            }
            return buf;
        };
        const cleanF = M.extractCardFeatures(makeCard(false), W, H, { x: 6, y: 6, w: 60, h: 72 }, {
            config: clsCfg, modelType: 'classic', zoneKey: 'seat', forceExtract: true
        });
        const bleedF = M.extractCardFeatures(makeCard(true), W, H, { x: 6, y: 6, w: 60, h: 72 }, {
            config: clsCfg, modelType: 'classic', zoneKey: 'seat', forceExtract: true
        });
        assert(cleanF && bleedF && cleanF.suitBox && bleedF.suitBox, '4:2:0 heart features extracted');
        assert.strictEqual(bleedF.color, 'R', '4:2:0 heart card detected as Red');
        // Heart cleft must remain clearly recessed (lobes stronger than center cleft valley)
        let midTop = 0, lobeTop = 0;
        for (let y = 0; y < 3; y++) {
            midTop += (bleedF.suit16x16[y * 16 + 7] + bleedF.suit16x16[y * 16 + 8]) * 0.5;
            lobeTop += (bleedF.suit16x16[y * 16 + 3] + bleedF.suit16x16[y * 16 + 4] +
                        bleedF.suit16x16[y * 16 + 11] + bleedF.suit16x16[y * 16 + 12]) * 0.25;
        }
        assert(
            lobeTop > midTop + 0.15,
            `4:2:0 pink bleed must NOT fill heart cleft (lobeTop=${lobeTop.toFixed(2)}, midTop=${midTop.toFixed(2)})`
        );
        // Bottom bleed tail must NOT inflate suitBox height
        assert(
            Math.abs(bleedF.suitBox.h - cleanF.suitBox.h) <= 0.03,
            `4:2:0 bottom pink tail must NOT inflate suitBox.h (clean=${cleanF.suitBox.h.toFixed(3)}, bleed=${bleedF.suitBox.h.toFixed(3)})`
        );
    }

    // --- 2. 4:2:0 Chroma-weak dark-red '3' arch rescue + neutral-black smudge/barcode rejection ---
    {
        const W = 72, H = 84;
        const make3Card = (chromaWeakTopArch, withBlackBarcode) => {
            const buf = createRgba(W, H, [58, 28, 41]);
            fillRect(buf, W, H, 6, 6, 60, 72, [232, 232, 234]);
            stampRank(buf, W, H, 12, 11, '3', 2, [186, 34, 42]);
            stampSuitPip(buf, W, H, 20, 40, 6.5, 'H', [186, 34, 42]);
            if (chromaWeakTopArch) {
                // Weaken chroma on the top-left arch of '3' (lum≈77, red≈21 < 28) while keeping dark red core
                for (let y = 11; y <= 14; y++) {
                    for (let x = 12; x <= 19; x++) {
                        const i = (y * W + x) * 4;
                        if (buf[i] > 140 && buf[i + 1] < 80) setPx(buf, W, H, x, y, [94, 72, 74]);
                    }
                }
            }
            if (withBlackBarcode) {
                // Place a neutral-black barcode/smudge bar right beside the rank inside the custom box
                fillRect(buf, W, H, 25, 13, 4, 10, [42, 42, 42]);
            }
            return buf;
        };
        const ref3 = M.extractCardFeatures(make3Card(false, false), W, H, { x: 6, y: 6, w: 60, h: 72 }, {
            config: clsCfg, modelType: 'classic', zoneKey: 'seat',
            customAnchors: { rank: [0.06, 0.05, 0.42, 0.28], suit: [0.08, 0.34, 0.34, 0.28] },
            forceExtract: true
        });
        const weak3 = M.extractCardFeatures(make3Card(true, true), W, H, { x: 6, y: 6, w: 60, h: 72 }, {
            config: clsCfg, modelType: 'classic', zoneKey: 'seat',
            customAnchors: { rank: [0.06, 0.05, 0.42, 0.28], suit: [0.08, 0.34, 0.34, 0.28] },
            forceExtract: true
        });
        assert(ref3 && weak3, '4:2:0 chroma-weak 3♥ extracted');
        assert.strictEqual(weak3.color, 'R', 'Chroma-weak 3♥ stays Red');
        let dot = 0, na = 0, nb = 0;
        for (let i = 0; i < ref3.rank20x24.length; i++) {
            dot += ref3.rank20x24[i] * weak3.rank20x24[i];
            na += ref3.rank20x24[i] * ref3.rank20x24[i];
            nb += weak3.rank20x24[i] * weak3.rank20x24[i];
        }
        const cosSim = dot / (Math.sqrt(na * nb) + 1e-9);
        assert(
            cosSim >= 0.85,
            `Chroma-weak dark-red '3' arch must be rescued while rejecting adjacent black barcode (cos=${cosSim.toFixed(3)})`
        );
    }

    // --- 3. 3D Table-Plane Canonical Alignment: biased-angle Classic 7 training generalizes to opposite seat tilts ---
    // Render foreshortened table-plane cards (s=0.58) rotated on the flat felt at angleDeg!
    const renderForeshortenedClassicCard = (rank, suit, angleDeg) => {
        const cw = 48, ch = 64, tmpW = 76, tmpH = 88;
        const cardBuf = createRgba(tmpW, tmpH, [58, 28, 41]);
        fillRect(cardBuf, tmpW, tmpH, 14, 12, cw, ch, [234, 235, 237]);
        const isRed = (suit === 'H' || suit === 'D');
        const ink = isRed ? [196, 34, 42] : [26, 28, 32];
        stampRank(cardBuf, tmpW, tmpH, 18, 16, rank, 2, ink);
        stampSuitPip(cardBuf, tmpW, tmpH, 24, 42, 6.4, suit, ink);

        const W = 96, H = 80, s = 0.58;
        const scene = createRgba(W, H, [58, 28, 41]);
        const rad = (angleDeg * Math.PI) / 180;
        const c = Math.cos(rad), sn = Math.sin(rad);
        let bx0 = W, by0 = H, bx1 = 0, by1 = 0;
        for (let y = 0; y < H; y++) {
            const ry = (y - H * 0.5) / s;
            for (let x = 0; x < W; x++) {
                const rx = x - W * 0.5;
                const sx = tmpW * 0.5 + rx * c + ry * sn;
                const sy = tmpH * 0.5 - rx * sn + ry * c;
                if (sx >= 0 && sx <= tmpW - 1 && sy >= 0 && sy <= tmpH - 1) {
                    const ix = Math.floor(sx), iy = Math.floor(sy);
                    const ix1 = Math.min(tmpW - 1, ix + 1), iy1 = Math.min(tmpH - 1, iy + 1);
                    const fx = sx - ix, fy = sy - iy;
                    const i00 = (iy * tmpW + ix) * 4, i10 = i00 + 4, i01 = i00 + tmpW * 4, i11 = i01 + 4;
                    const di = (y * W + x) * 4;
                    for (let chI = 0; chI < 3; chI++) {
                        scene[di + chI] = Math.round(
                            (cardBuf[i00 + chI] * (1 - fx) + cardBuf[i10 + chI] * fx) * (1 - fy) +
                            (cardBuf[i01 + chI] * (1 - fx) + cardBuf[i11 + chI] * fx) * fy
                        );
                    }
                    if (scene[di] > 180 && scene[di + 1] > 180) {
                        if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
                        if (y < by0) by0 = y; if (y > by1) by1 = y;
                    }
                }
            }
        }
        return M.extractCardFeatures(scene, W, H, { x: bx0, y: by0, w: bx1 - bx0 + 1, h: by1 - by0 + 1 }, {
            config: clsCfg, modelType: 'classic', zoneKey: 'seat', forceExtract: true
        });
    };

    const samples = [];
    let sid = 1;
    // Deliberately bias training seat angles: ALL '3's tilted CCW (-28°..-8°), ALL 'J's tilted CW (+10°..+30°)!
    for (const [rank, angles] of [
        ['3', [-28, -22, -16, -10, -8]],
        ['J', [10, 14, 18, 24, 30]],
        ['7', [-18, -8, 0, 10, 18]]
    ]) {
        for (const suit of ['H', 'D']) {
            for (const ang of angles) {
                const f = renderForeshortenedClassicCard(rank, suit, ang);
                assert(f && f.rankBox && f.suitBox, `Rendered training ${rank}${suit} @ ${ang}°`);
                samples.push({
                    id: `tilt_${sid++}`,
                    isNegative: false,
                    rank,
                    suit,
                    zone: 'seat',
                    rank20x24: Array.from(f.rank20x24),
                    suit16x16: Array.from(f.suit16x16),
                    rankFeat: Array.from(f.rankFeat),
                    suitFeat: Array.from(f.suitFeat),
                    validFeat: Array.from(f.validFeat)
                });
            }
        }
    }
    const rawModel = M.trainScannerModel(samples, { modelType: 'classic', preset: 'fast', seed: 20261202 });
    assert.strictEqual(rawModel.rankCanonical3D, true, 'Classic model enables 3D-canonical rank alignment');
    const hydrated = M.hydrateModel(rawModel);

    // Evaluate on completely UNSEEN opposite-angle 3D-foreshortened cards!
    const unseenCases = [
        { rank: '3', suit: 'H', ang: 24 },   // Opposite of ALL training '3's (matches 'J' seat tilt!)
        { rank: 'J', suit: 'D', ang: -24 },  // Opposite of ALL training 'J's (matches '3' seat tilt!)
        { rank: '7', suit: 'H', ang: 22 }    // Tilted 7♥ must stay 7♥ (not 7♦!)
    ];
    for (const tc of unseenCases) {
        const f = renderForeshortenedClassicCard(tc.rank, tc.suit, tc.ang);
        assert(f, `Rendered unseen ${tc.rank}${tc.suit} @ ${tc.ang}°`);
        const pred = M.classifyCardFeatures(f, hydrated, clsCfg, { ignoreValidator: true, keepLowConf: true, rawRank: true });
        assert.strictEqual(
            pred.rank, tc.rank,
            `Opposite-seat unseen ${tc.rank}${tc.suit} @ ${tc.ang}° must predict rank=${tc.rank} (got ${pred.rank} conf=${pred.rankConf.toFixed(2)})`
        );
        assert.strictEqual(
            pred.suit, tc.suit,
            `Opposite-seat unseen ${tc.rank}${tc.suit} @ ${tc.ang}° must predict suit=${tc.suit} (got ${pred.suit} conf=${pred.suitConf.toFixed(2)})`
        );
    }

    console.log('  [PASS] Classic 7-Seat 4:2:0 red-ink extraction (♥ cleft/tip + dark-red 3 rescue) & 3D-canonical cross-seat 3/J + ♥/♦ generalization verified');
}

function testClassic7TightPilesAndDealerShadowRecognition(ctx) {
    const clsCfg = M.createDefaultConfig('classic');
    clsCfg.tracker.suitConfMin = 0.0;
    clsCfg.tracker.rankConfMin = 0.0;
    clsCfg.tracker.minBoxConf = 0.0;

    // Render a realistic 4-corner Classic 7 card (top-left rank + below/top-right pip, plus optional
    // 180°-inverted bottom-right rank & bottom-left pip, thin 1px bevel edge, and full/half dealer shadow)
    const stampRealisticCard = (scene, W, H, cx, cy, cw, ch, rank, suit, deg, opts = {}) => {
        const lp = opts.paperLum || 234;
        const bl = opts.bevelLum || 0;
        const shadowHalf = opts.shadowHalf || 0;
        const isRed = (suit === 'H' || suit === 'D');
        const local = createRgba(cw, ch, [lp, lp, lp + 2]);
        const scL = lp / 234;
        const ink = isRed
            ? [Math.round(205 * scL), Math.round(34 * scL), Math.round(42 * scL)]
            : [Math.round(24 * scL), Math.round(26 * scL), Math.round(30 * scL)];

        if (opts.fourCorner) {
            // Evolution 4-corner Classic layout (rank top-left & 180° bottom-right; suit top-right & 180° bottom-left)
            stampRank(local, cw, ch, 4, 4, rank, 2, ink);
            stampSuitPip(local, cw, ch, cw - 9, 9, 4.8, suit, ink);
            // 180°-inverted bottom-right rank + bottom-left suit pip via temporary flipped buffer
            const inv = createRgba(cw, ch, [lp, lp, lp + 2]);
            stampRank(inv, cw, ch, 4, 4, rank, 2, ink);
            stampSuitPip(inv, cw, ch, cw - 9, 9, 4.8, suit, ink);
            for (let y = Math.floor(ch * 0.55); y < ch; y++) {
                for (let x = 0; x < cw; x++) {
                    const si = ((ch - 1 - y) * cw + (cw - 1 - x)) * 4;
                    if (inv[si] < lp - 25 || inv[si + 1] < lp - 25) {
                        const di = (y * cw + x) * 4;
                        local[di] = inv[si]; local[di + 1] = inv[si + 1]; local[di + 2] = inv[si + 2];
                    }
                }
            }
        } else {
            // Standard Classic index corner matching ctx.hydratedCls training layout (rank top-left, pip below rank)
            stampRank(local, cw, ch, 4, 4, rank, 2, ink);
            stampSuitPip(local, cw, ch, 10, 28, 6.2, suit, ink);
        }

        if (shadowHalf > 0) {
            // Smooth dealer hand shadow across top half (covering rank & suit!) with 5px soft penumbra
            for (let y = 0; y < ch; y++) {
                const t = Math.max(0, Math.min(1, (y - ch * 0.54) / 5));
                const f = (shadowHalf / lp) * (1 - t) + 1.0 * t;
                for (let x = 0; x < cw; x++) {
                    const i = (y * cw + x) * 4;
                    local[i] = Math.round(local[i] * f);
                    local[i + 1] = Math.round(local[i + 1] * f);
                    local[i + 2] = Math.round(local[i + 2] * f);
                }
            }
        }
        if (bl > 0) {
            for (let x = 0; x < cw; x++) {
                for (const y of [0, ch - 2, ch - 1]) {
                    const i = (y * cw + x) * 4;
                    local[i] = bl; local[i + 1] = bl; local[i + 2] = bl;
                }
            }
            for (let y = 0; y < ch; y++) {
                for (const x of [0, cw - 2, cw - 1]) {
                    const i = (y * cw + x) * 4;
                    local[i] = bl; local[i + 1] = bl; local[i + 2] = bl;
                }
            }
        }

        const rad = (deg * Math.PI) / 180;
        const c = Math.cos(rad), s = Math.sin(rad);
        const R = Math.ceil(Math.hypot(cw, ch) * 0.55) + 2;
        for (let dy = -R; dy <= R; dy++) {
            const gy = Math.round(cy + dy);
            if (gy < 0 || gy >= H) continue;
            for (let dx = -R; dx <= R; dx++) {
                const gx = Math.round(cx + dx);
                if (gx < 0 || gx >= W) continue;
                const lx = dx * c + dy * s + cw * 0.5;
                const ly = -dx * s + dy * c + ch * 0.5;
                if (lx >= 0 && lx <= cw - 1.001 && ly >= 0 && ly <= ch - 1.001) {
                    const ix = Math.floor(lx), iy = Math.floor(ly), fx = lx - ix, fy = ly - iy;
                    const i00 = (iy * cw + ix) * 4, i10 = i00 + 4, i01 = i00 + cw * 4, i11 = i01 + 4;
                    const di = (gy * W + gx) * 4;
                    for (let chI = 0; chI < 3; chI++) {
                        scene[di + chI] = Math.round(
                            (local[i00 + chI] * (1 - fx) + local[i10 + chI] * fx) * (1 - fy) +
                            (local[i01 + chI] * (1 - fx) + local[i11 + chI] * fx) * fy
                        );
                    }
                    scene[di + 3] = 255;
                }
            }
        }
    };

    // --- 1. Full dealer hand shadow (paperLum=128 < paperLumMin=186) + nearby 2px white felt text ---
    for (const tc of [
        { rank: '9', suit: 'S', isDealer: true, deg: 0 },
        { rank: '3', suit: 'H', isDealer: false, deg: 14 }
    ]) {
        const W = 200, H = 120;
        const sc = createRgba(W, H, [22, 62, 42]);
        // Draw thin 2px felt lettering ("PRAGA") nearby to prove shadow recovery NEVER triggers on felt text
        for (let k = 0; k < 5; k++) fillRect(sc, W, H, 16 + k * 11, 96, 8, 2, [166, 168, 166]);
        stampRealisticCard(sc, W, H, 108, 54, 44, 58, tc.rank, tc.suit, tc.deg, { paperLum: 128 });
        const { solid } = M.buildClassicFeltSolidMask(sc, W, H, null, clsCfg);
        const dets = M.detectClassicFeltZone(sc, W, H, 960, 720, solid, ctx.hydratedCls, clsCfg, {
            isDealerFelt: tc.isDealer, keepLowConf: true, rawRank: true
        });
        assert.strictEqual(dets.length, 1, `Full dealer shadow ${tc.rank}${tc.suit} must yield 1 exact card (0 felt text), got ${dets.length}`);
        assert.strictEqual(dets[0].rank, tc.rank, `Full dealer shadow rank must be ${tc.rank} (got ${dets[0].rank})`);
        assert.strictEqual(dets[0].suit, tc.suit, `Full dealer shadow suit must be ${tc.suit} (got ${dets[0].suit})`);
    }

    // --- 2. Half-shadowed single tilted card (top half over rank+suit lum=132, bottom half lum=234 @ -16°) ---
    {
        const W = 180, H = 140;
        const sc = createRgba(W, H, [28, 86, 56]);
        stampRealisticCard(sc, W, H, 90, 70, 46, 60, 'K', 'D', -16, { paperLum: 234, shadowHalf: 132 });
        const { solid } = M.buildClassicFeltSolidMask(sc, W, H, null, clsCfg);
        const dets = M.detectClassicFeltZone(sc, W, H, 960, 720, solid, ctx.hydratedCls, clsCfg, {
            keepLowConf: true, rawRank: true
        });
        assert.strictEqual(dets.length, 1, `Half-shadowed single K♦ must NEVER false-split (got ${dets.length})`);
        assert(dets[0].box.h >= 54, `Half-shadowed K♦ must preserve full card height including shadowed half (got ${dets[0].box.h})`);
        assert.strictEqual(dets[0].rank, 'K', `Half-shadowed K♦ rank must be K (got ${dets[0].rank})`);
        assert.strictEqual(dets[0].suit, 'D', `Half-shadowed K♦ suit must be D (got ${dets[0].suit})`);
    }

    // --- 3. Dealer 9♠ touching grey-lavender face-down hole card (0px gap!) ---
    {
        const W = 220, H = 90;
        const sc = createRgba(W, H, [28, 86, 56]);
        fillRect(sc, W, H, 114, 18, 40, 52, [176, 178, 196]); // grey-lavender face-down card back
        stampRealisticCard(sc, W, H, 94, 44, 40, 52, '9', 'S', 0, { paperLum: 234 });
        const { solid } = M.buildClassicFeltSolidMask(sc, W, H, null, clsCfg);
        const dets = M.detectClassicFeltZone(sc, W, H, 960, 720, solid, ctx.hydratedCls, clsCfg, {
            isDealerFelt: true, keepLowConf: true, rawRank: true
        });
        assert.strictEqual(dets.length, 1, `Dealer 9♠ + touching face-down hole card must emit only 9♠ (got ${dets.length})`);
        assert(dets[0].box.w <= 46, `Dealer 9♠ box must NOT swallow face-down hole card (got w=${dets[0].box.w})`);
        assert.strictEqual(dets[0].rank, '9', `Dealer card rank must be 9 (got ${dets[0].rank})`);
        assert.strictEqual(dets[0].suit, 'S', `Dealer card suit must be S (got ${dets[0].suit})`);
    }

    // --- 4. Tight 2-card angled stack (Seat 6 J♠ + K♦ @ +24°, 18px offset, subtle bevel L=204) ---
    {
        const W = 200, H = 160;
        const sc = createRgba(W, H, [28, 86, 56]);
        stampRealisticCard(sc, W, H, 100, 96, 52, 42, 'J', 'S', 24, { paperLum: 224, bevelLum: 204, fourCorner: true });
        stampRealisticCard(sc, W, H, 106, 79, 52, 42, 'K', 'D', 24, { paperLum: 236, bevelLum: 204, fourCorner: true });
        const { solid } = M.buildClassicFeltSolidMask(sc, W, H, null, clsCfg);
        const dets = M.detectClassicFeltZone(sc, W, H, 1280, 720, solid, null, clsCfg, { keepLowConf: true });
        assert.strictEqual(dets.length, 2, `Tight angled Seat 6 J♠+K♦ pile must split into 2 cards (got ${dets.length})`);
        const cols = dets.map(d => d.color).sort();
        assert.deepStrictEqual(cols, ['B', 'R'], `Seat 6 J♠+K♦ must cleanly separate Black & Red without ink bleed (${JSON.stringify(cols)})`);
    }

    // --- 5. Tight 4-card vertical stack (Seat 4 3♥ + 2♥ + 4♠ + 10♥, 17px offset each, subtle bevel L=204) ---
    {
        const W = 200, H = 180;
        const sc = createRgba(W, H, [28, 86, 56]);
        stampRealisticCard(sc, W, H, 100, 124, 52, 42, '3', 'H', 0,  { paperLum: 226, bevelLum: 204, fourCorner: true });
        stampRealisticCard(sc, W, H, 103, 107, 52, 42, '2', 'H', 2,  { paperLum: 230, bevelLum: 204, fourCorner: true });
        stampRealisticCard(sc, W, H, 101, 90,  52, 42, '4', 'S', -2, { paperLum: 232, bevelLum: 204, fourCorner: true });
        stampRealisticCard(sc, W, H, 100, 73,  52, 42, '10','H', 0,  { paperLum: 236, bevelLum: 204, fourCorner: true });
        const { solid } = M.buildClassicFeltSolidMask(sc, W, H, null, clsCfg);
        const dets = M.detectClassicFeltZone(sc, W, H, 1280, 720, solid, null, clsCfg, { keepLowConf: true });
        assert.strictEqual(dets.length, 4, `Tight 4-card vertical pile [3♥,2♥,4♠,10♥] must split into 4 cards (got ${dets.length})`);
        const byY = dets.slice().sort((a, b) => b.box.y - a.box.y);
        assert.deepStrictEqual(byY.map(d => d.color), ['R', 'R', 'B', 'R'], '4-card pile colors bottom->top must be [R, R, B, R]');
        // Lower exposed strips (3♥, 2♥, 4♠) have top-left occluded -> automatically extract 180°-inverted bottom corner!
        assert.strictEqual(byY[0].feats.rankInverted, true, 'Exposed bottom strip 3♥ must auto-flip 180° inverted rank');
        assert.strictEqual(byY[0].feats.suitInverted, true, 'Exposed bottom strip 3♥ must auto-flip 180° inverted suit');
    }

    // --- 6. Zero-bevel pure brightness-step 2-card pile (Seat 5 9♠ lum=210 + J♠ lum=236, 0 bevel) ---
    {
        const W = 200, H = 160;
        const sc = createRgba(W, H, [28, 86, 56]);
        stampRealisticCard(sc, W, H, 100, 96, 52, 42, '9', 'S', 0, { paperLum: 210, bevelLum: 0, fourCorner: true });
        stampRealisticCard(sc, W, H, 100, 76, 52, 42, 'J', 'S', 0, { paperLum: 236, bevelLum: 0, fourCorner: true });
        const { solid } = M.buildClassicFeltSolidMask(sc, W, H, null, clsCfg);
        const dets = M.detectClassicFeltZone(sc, W, H, 1280, 720, solid, null, clsCfg, { keepLowConf: true });
        assert.strictEqual(dets.length, 2, `Zero-bevel brightness-step 2-card pile (9♠+J♠) must split into 2 cards (got ${dets.length})`);
        const byY = dets.slice().sort((a, b) => b.box.y - a.box.y);
        assert.strictEqual(byY[0].feats.rankInverted, true, 'Zero-bevel bottom strip 9♠ must auto-flip 180° inverted rank');
    }

    console.log('  [PASS] Classic 7-Seat tight 2/4-card pile Radon+T-junction splitting, dealer hole-card separation & full/half shadow recognition verified');
}

function testClassic7ZeroShadowPilesAndFlushDealerFans(ctx) {
    const clsCfg = M.createDefaultConfig('classic');
    clsCfg.colorCalib.paperLumMin = 186;
    clsCfg.colorCalib.paperSatMax = 38;
    clsCfg.geometry.dealerCardRelH = 0.056;
    clsCfg.geometry.seatCardRelH = 0.068;
    clsCfg.geometry.cardAspect = 0.70;

    // Realistic overexposed zero-shadow Play Lounge Blackjack Praga card stamper (uniform lum=242, bevel=0,
    // 180°-mirrored bottom-right indices, and realistic grey horizontal center barcode!)
    const stampZeroShadowCard = (rgba, W, H, cx, cy, cw, ch, rank, suit, angDeg, opts = {}) => {
        const card = createRgba(cw, ch, [242, 242, 242]);
        drawInfiniteCard(card, cw, ch, 0, 0, cw, ch, rank, suit, 242);
        for (let y = 0; y < Math.floor(ch * 0.48); y++) {
            for (let x = 0; x < Math.floor(cw * 0.48); x++) {
                const si = (y * cw + x) * 4;
                if (0.299 * card[si] + 0.587 * card[si + 1] + 0.114 * card[si + 2] < 210) {
                    const di = ((ch - 1 - y) * cw + (cw - 1 - x)) * 4;
                    card[di] = card[si]; card[di + 1] = card[si + 1]; card[di + 2] = card[si + 2]; card[di + 3] = 255;
                }
            }
        }
        if (opts.barcode !== false) {
            const by0 = Math.floor(ch * 0.44), by1 = Math.ceil(ch * 0.56);
            const bx0 = Math.floor(cw * 0.26), bx1 = Math.ceil(cw * 0.74);
            for (let y = by0; y <= by1; y++) {
                for (let x = bx0; x <= bx1; x++) {
                    const st = ((x + y) % 3 === 0) ? 132 : 168;
                    const di = (y * cw + x) * 4;
                    card[di] = st; card[di + 1] = st; card[di + 2] = st; card[di + 3] = 255;
                }
            }
        }
        const rad = (angDeg * Math.PI) / 180;
        const cosA = Math.cos(rad), sinA = Math.sin(rad);
        const radMax = Math.ceil(Math.hypot(cw, ch) * 0.65);
        for (let y = Math.max(0, Math.floor(cy - radMax)); y <= Math.min(H - 1, Math.ceil(cy + radMax)); y++) {
            for (let x = Math.max(0, Math.floor(cx - radMax)); x <= Math.min(W - 1, Math.ceil(cx + radMax)); x++) {
                const dx = x - cx, dy = y - cy;
                const lx = dx * cosA + dy * sinA + cw * 0.5;
                const ly = -dx * sinA + dy * cosA + ch * 0.5;
                if (lx >= 0 && lx < cw && ly >= 0 && ly < ch) {
                    const si = (Math.floor(ly) * cw + Math.floor(lx)) * 4;
                    const di = (y * W + x) * 4;
                    rgba[di] = card[si]; rgba[di + 1] = card[si + 1]; rgba[di + 2] = card[si + 2]; rgba[di + 3] = 255;
                }
            }
        }
    };

    const runZeroShadow = (label, W, H, refW, refH, isDealer, cards, extraCheck) => {
        const sc = createRgba(W, H, [28, 72, 46]);
        for (const c of cards) stampZeroShadowCard(sc, W, H, c.cx, c.cy, c.cw, c.ch, c.r, c.s, c.ang || 0, c);
        const { solid } = M.buildClassicFeltSolidMask(sc, W, H, null, clsCfg);
        const dets = M.detectClassicFeltZone(sc, W, H, refW, refH, solid, null, clsCfg, {
            isDealerFelt: isDealer, keepLowConf: true
        });
        assert.strictEqual(
            dets.length, cards.length,
            `${label}: expected ${cards.length} tight boxes, got ${dets.length} (${JSON.stringify(dets.map(d => d.box))})`
        );
        if (extraCheck) extraCheck(dets);
    };

    // 1. Seat 6 zero-shadow mixed-color staircase (K♠ + 5♥ @ +30°, dw=640 live scale)
    runZeroShadow('Seat 6 K♠+5♥ (0-shadow, +30°)', 180, 120, 825, 462, false, [
        { cx: 102, cy: 68, cw: 34, ch: 28, r: 'K', s: 'S', ang: 30 },
        { cx: 82,  cy: 52, cw: 34, ch: 28, r: '5', s: 'H', ang: 30 }
    ], (dets) => {
        assert.deepStrictEqual(dets.map(d => d.color).sort(), ['B', 'R'], 'Seat 6 K♠+5♥ must cleanly split into [B, R]');
    });

    // 2. Seat 7 zero-shadow flush-shifted 3-card pile (2♠ + J♥ + 4♦ @ +36°)
    runZeroShadow('Seat 7 2♠+J♥+4♦ (0-shadow, +36°)', 200, 130, 825, 462, false, [
        { cx: 120, cy: 76, cw: 34, ch: 28, r: '2', s: 'S', ang: 36 },
        { cx: 100, cy: 60, cw: 34, ch: 28, r: 'J', s: 'H', ang: 36 },
        { cx: 80,  cy: 45, cw: 34, ch: 28, r: '4', s: 'D', ang: 36 }
    ], (dets) => {
        assert.deepStrictEqual(dets.map(d => d.color).sort(), ['B', 'R', 'R'], 'Seat 7 2♠+J♥+4♦ must yield [B, R, R]');
    });

    // 3. Seat 5 zero-shadow 3-card pile with heavy center barcodes (2♦ + 3♥ + J♠ @ +12°): NO barcode shards!
    runZeroShadow('Seat 5 2♦+3♥+J♠ (0-shadow, heavy barcode)', 180, 125, 825, 462, false, [
        { cx: 92, cy: 82, cw: 36, ch: 28, r: '2', s: 'D', ang: 12 },
        { cx: 86, cy: 64, cw: 36, ch: 28, r: '3', s: 'H', ang: 12 },
        { cx: 79, cy: 46, cw: 36, ch: 28, r: 'J', s: 'S', ang: 12 }
    ], (dets) => {
        const byY = dets.slice().sort((a, b) => a.box.y - b.box.y);
        assert.deepStrictEqual(byY.map(d => d.color), ['B', 'R', 'R'], 'Seat 5 top->bottom must be [B(J♠), R(3♥), R(2♦)]');
        for (const d of byY) assert(d.box.w >= 32, `Seat 5 sub-card must remain full-width (got w=${d.box.w})`);
    });

    // 4. Same-color zero-shadow 2-card & 3-card piles (Seat 1 10♠+J♠, Seat 6 K♦+8♦, Seat 5 4♥+Q♦+3♦)
    runZeroShadow('Seat 1 10♠+J♠ (0-shadow flush B+B)', 180, 120, 825, 462, false, [
        { cx: 76, cy: 68, cw: 34, ch: 28, r: '10', s: 'S', ang: -34 },
        { cx: 96, cy: 52, cw: 34, ch: 28, r: 'J',  s: 'S', ang: -34 }
    ]);
    runZeroShadow('Seat 6 K♦+8♦ (0-shadow staircase R+R)', 180, 120, 825, 462, false, [
        { cx: 102, cy: 68, cw: 34, ch: 28, r: 'K', s: 'D', ang: 28 },
        { cx: 83,  cy: 52, cw: 34, ch: 28, r: '8', s: 'D', ang: 28 }
    ]);
    runZeroShadow('Seat 5 4♥+Q♦+3♦ (0-shadow 3x RED staircase)', 180, 130, 825, 462, false, [
        { cx: 96, cy: 84, cw: 36, ch: 28, r: '4', s: 'H', ang: 12 },
        { cx: 88, cy: 66, cw: 36, ch: 28, r: 'Q', s: 'D', ang: 12 },
        { cx: 80, cy: 48, cw: 36, ch: 28, r: '3', s: 'D', ang: 12 }
    ], (dets) => {
        for (const d of dets) assert(d.box.w >= 32, `Seat 5 3xRed card must remain full-width (got w=${d.box.w})`);
    });

    // 5. 4-card staircase (Seat 2 7♦+3♠+4♠+4♠) & 3-card R-B-R sandwich (Seat 3 9♦+6♠+2♥) & 0-notch flush R+B
    runZeroShadow('Seat 2 7♦+3♠+4♠+4♠ (0-shadow 4-card)', 220, 140, 825, 462, false, [
        { cx: 66,  cy: 92, cw: 34, ch: 28, r: '7', s: 'D', ang: -24 },
        { cx: 86,  cy: 76, cw: 34, ch: 28, r: '3', s: 'S', ang: -24 },
        { cx: 106, cy: 60, cw: 34, ch: 28, r: '4', s: 'S', ang: -24 },
        { cx: 126, cy: 44, cw: 34, ch: 28, r: '4', s: 'S', ang: -24 }
    ], (dets) => {
        assert.deepStrictEqual(dets.map(d => d.color).sort(), ['B', 'B', 'B', 'R'], 'Seat 2 4-card must yield [B,B,B,R]');
    });
    runZeroShadow('Seat 3 9♦+6♠+2♥ (0-shadow R-B-R)', 200, 130, 825, 462, false, [
        { cx: 82,  cy: 86, cw: 36, ch: 28, r: '9', s: 'D', ang: -14 },
        { cx: 92,  cy: 66, cw: 36, ch: 28, r: '6', s: 'S', ang: -14 },
        { cx: 102, cy: 46, cw: 36, ch: 28, r: '2', s: 'H', ang: -14 }
    ]);
    runZeroShadow('Pure 0-notch 0-shadow flush K♠+5♥ (Step 3D)', 180, 120, 825, 462, false, [
        { cx: 96, cy: 68, cw: 34, ch: 28, r: 'K', s: 'S', ang: 0 },
        { cx: 96, cy: 46, cw: 34, ch: 28, r: '5', s: 'H', ang: 0 }
    ], (dets) => {
        assert.deepStrictEqual(dets.map(d => d.color).sort(), ['B', 'R'], 'Flush 0-notch R+B must separate cleanly');
    });

    // 6. Zero-shadow flush Dealer fans (8♦|2♦|4♦ and 8♦|2♦) split at ink-free white column valleys!
    runZeroShadow('Dealer flush 3-card 8♦|2♦|4♦ (0-shadow)', 180, 60, 800, 565, true, [
        { cx: 52, cy: 30, cw: 26, ch: 28, r: '8', s: 'D', ang: 0, barcode: false },
        { cx: 68, cy: 30, cw: 26, ch: 28, r: '2', s: 'D', ang: 0, barcode: false },
        { cx: 84, cy: 30, cw: 26, ch: 28, r: '4', s: 'D', ang: 0, barcode: false }
    ], (dets) => {
        const byX = dets.slice().sort((a, b) => a.box.x - b.box.x);
        assert(byX[2].box.w >= 22, `Rightmost full dealer card 4♦ must stay intact (got w=${byX[2].box.w})`);
    });
    runZeroShadow('Dealer flush 2-card 8♦|2♦ (0-shadow)', 180, 60, 800, 565, true, [
        { cx: 52, cy: 30, cw: 26, ch: 28, r: '8', s: 'D', ang: 0, barcode: false },
        { cx: 68, cy: 30, cw: 26, ch: 28, r: '2', s: 'D', ang: 0, barcode: false }
    ]);

    // 7. Single-card barcode + white-felt-text immunity (NEVER false split!)
    runZeroShadow('Single 2♦ with heavy barcode (+12°)', 140, 100, 825, 462, false, [
        { cx: 70, cy: 50, cw: 36, ch: 28, r: '2', s: 'D', ang: 12 }
    ]);
    runZeroShadow('Single wide 3♥ with heavy barcode (+26°)', 140, 100, 825, 462, false, [
        { cx: 70, cy: 50, cw: 44, ch: 32, r: '3', s: 'H', ang: 26 }
    ]);
    runZeroShadow('Single Dealer 10♠ (0°)', 140, 60, 800, 565, true, [
        { cx: 70, cy: 30, cw: 26, ch: 28, r: '10', s: 'S', ang: 0, barcode: false }
    ]);
    {
        const W = 160, H = 110;
        const sc = createRgba(W, H, [28, 72, 46]);
        for (let x = 10; x < 150; x++) {
            if ((x % 9) < 6) {
                for (let dy = 0; dy < 2; dy++) {
                    const i1 = ((50 + dy) * W + x) * 4, i2 = ((60 + dy) * W + x) * 4;
                    sc[i1] = 230; sc[i1 + 1] = 232; sc[i1 + 2] = 230; sc[i1 + 3] = 255;
                    sc[i2] = 230; sc[i2 + 1] = 232; sc[i2 + 2] = 230; sc[i2 + 3] = 255;
                }
            }
        }
        drawInfiniteCard(sc, W, H, 62, 40, 36, 28, '2', 'D', 240);
        const { solid } = M.buildClassicFeltSolidMask(sc, W, H, null, clsCfg);
        const dets = M.detectClassicFeltZone(sc, W, H, 825, 462, solid, null, clsCfg, { keepLowConf: true });
        assert.strictEqual(dets.length, 1, `White 2px felt text touching single card must not false-split (got ${dets.length})`);
        assert(dets[0].box.w <= 40 && dets[0].box.h <= 32, `White felt text must not expand card box (got ${dets[0].box.w}x${dets[0].box.h})`);
    }

    console.log('  [PASS] Classic 7-Seat zero-shadow concave-notch/mixed-color/flush-pile splitting, ink-valley dealer fans & barcode/felt-text immunity verified');
}

function testClassic7OnnxYoloIntegration(ctx) {
    const { clsCfg, hydratedCls } = ctx;

    // 1. Class-label normalizer across Roboflow / Ultralytics / verbose third-party naming conventions
    assert.strictEqual(M.DEFAULT_YOLO_52_CLASSES.length, 52, 'DEFAULT_YOLO_52_CLASSES has 52 cards');
    assert.deepStrictEqual(M.normalizeCardClassName('10C'), { kind: 'card', rank: '10', suit: 'C', color: 'B', inverted: false });
    assert.deepStrictEqual(M.normalizeCardClassName('tc'), { kind: 'card', rank: '10', suit: 'C', color: 'B', inverted: false });
    assert.deepStrictEqual(M.normalizeCardClassName('KH'), { kind: 'card', rank: 'K', suit: 'H', color: 'R', inverted: false });
    assert.deepStrictEqual(M.normalizeCardClassName('Ace of Spades'), { kind: 'card', rank: 'A', suit: 'S', color: 'B', inverted: false });
    assert.deepStrictEqual(M.normalizeCardClassName('queen-diamonds'), { kind: 'card', rank: 'Q', suit: 'D', color: 'R', inverted: false });
    assert.deepStrictEqual(M.normalizeCardClassName('7♥'), { kind: 'card', rank: '7', suit: 'H', color: 'R', inverted: false });
    assert.deepStrictEqual(M.normalizeCardClassName('s10'), { kind: 'card', rank: '10', suit: 'S', color: 'B', inverted: false });
    assert.strictEqual(M.normalizeCardClassName('card_back').kind, 'back');
    assert.strictEqual(M.normalizeCardClassName('card').kind, 'generic');
    assert.strictEqual(M.normalizeCardClassName('card_inverted').inverted, true);

    // 2. Rectangular letterbox RGBA -> NCHW Float32 [1, 3, 320, 640]
    const srcW = 320, srcH = 100;
    const dummyRgba = createRgba(srcW, srcH, [255, 128, 0]);
    const lb = M.letterboxRgbaToNchw(dummyRgba, srcW, srcH, 640, 320, 114);
    assert.deepStrictEqual(lb.dims, [1, 3, 320, 640]);
    assert.strictEqual(lb.scale, 2);
    assert.strictEqual(lb.padX, 0);
    assert.strictEqual(lb.padY, 60);
    // Center pixel at (320, 160) should be pure orange [1.0, ~0.502, 0.0]
    const midOff = 160 * 640 + 320;
    const plane = 640 * 320;
    assert(Math.abs(lb.data[midOff] - 1.0) < 0.02, 'R channel preserved in letterbox');
    assert(Math.abs(lb.data[plane + midOff] - 128 / 255) < 0.02, 'G channel preserved in letterbox');
    assert(Math.abs(lb.data[2 * plane + midOff]) < 0.02, 'B channel preserved in letterbox');
    // Top letterbox padding pixel at (10, 10) should be padVal 114/255
    assert(Math.abs(lb.data[10 * 640 + 10] - 114 / 255) < 0.01, 'Top letterbox padding = 114/255');

    // 3. YOLOv8/YOLO11 [1, 4+53, N] tensor decode + NMS + card_back suppression + un-letterbox
    const numAnchors = 4;
    const stride = 4 + 53; // 52 cards + card_back (idx 52)
    const yoloBuf = new Float32Array(stride * numAnchors);
    const setAnchor = (aIdx, cx, cy, bw, bh, clsId, score) => {
        yoloBuf[0 * numAnchors + aIdx] = cx;
        yoloBuf[1 * numAnchors + aIdx] = cy;
        yoloBuf[2 * numAnchors + aIdx] = bw;
        yoloBuf[3 * numAnchors + aIdx] = bh;
        yoloBuf[(4 + clsId) * numAnchors + aIdx] = score;
    };
    const cidKS = M.DEFAULT_YOLO_52_CLASSES.indexOf('KS');
    const cid5H = M.DEFAULT_YOLO_52_CLASSES.indexOf('5H');
    // Anchor 0: K♠ at src (100, 50, w=30, h=24) -> in letterboxed 640x320: cx=200, cy=160, w=60, h=48
    setAnchor(0, 200, 160, 60, 48, cidKS, 0.91);
    // Anchor 1: Duplicate slightly shifted K♠ (should be suppressed by NMS!)
    setAnchor(1, 204, 162, 60, 48, cidKS, 0.68);
    // Anchor 2: 5♥ at src (160, 45, w=30, h=24) -> cx=320, cy=150, w=60, h=48
    setAnchor(2, 320, 150, 60, 48, cid5H, 0.87);
    // Anchor 3: face-down dealer card_back (idx 52) -> must be dropped cleanly!
    setAnchor(3, 460, 150, 60, 48, 52, 0.95);

    const decoded = M.decodeYoloTensor(yoloBuf, [1, stride, numAnchors], {
        mode: 'box-52', layout: 'yolov8', classes: M.DEFAULT_YOLO_52_CLASSES.concat(['card_back'])
    }, lb, srcW, srcH, { confThresh: 0.35, iouThresh: 0.45 });
    assert.strictEqual(decoded.length, 2, `Expected 2 cards after NMS & card_back drop (got ${decoded.length})`);
    assert.strictEqual(decoded[0].cls.rank + decoded[0].cls.suit, 'KS');
    assert(Math.abs(decoded[0].box.x - 85) <= 1 && Math.abs(decoded[0].box.y - 38) <= 1, `Un-letterboxed K♠ box exact (${JSON.stringify(decoded[0].box)})`);
    assert.strictEqual(decoded[1].cls.rank + decoded[1].cls.suit, '5H');

    // 4. YOLO-OBB [1, 5+2, N] angle decoding & baked-NMS [1, K, 6] decoding
    const obbBuf = new Float32Array(7 * 1);
    obbBuf[0] = 200; obbBuf[1] = 160; obbBuf[2] = 60; obbBuf[3] = 48; obbBuf[4] = 0.88; obbBuf[5] = 0.02; obbBuf[6] = 0.35;
    const obbDets = M.decodeYoloTensor(obbBuf, [1, 7, 1], { mode: 'obb-hybrid', isObb: true, classes: ['card', 'card_back'] }, lb, srcW, srcH);
    assert.strictEqual(obbDets.length, 1);
    assert(Math.abs(obbDets[0].angleRad - 0.35) < 1e-4, 'OBB angleRad decoded accurately');

    const nmsBuf = new Float32Array([170, 136, 230, 184, 0.92, cidKS]);
    const nmsDets = M.decodeYoloTensor(nmsBuf, [1, 1, 6], { mode: 'box-52', layout: 'nms', classes: M.DEFAULT_YOLO_52_CLASSES }, lb, srcW, srcH);
    assert.strictEqual(nmsDets.length, 1);
    assert.strictEqual(nmsDets[0].cls.rank + nmsDets[0].cls.suit, 'KS');

    // 5. Dual-corner merger (`corner-52`): merges 2 diagonal corners of ONE card, preserves 3 corners of a stacked PAIR!
    const mkCorner = (x, y, r, s, conf) => ({
        box: { x, y, w: 14, h: 16 },
        conf,
        classId: M.DEFAULT_YOLO_52_CLASSES.indexOf(r + s),
        angleRad: 0,
        cls: M.normalizeCardClassName(r + s)
    });
    const singleTwoCorners = [mkCorner(80, 40, 'K', 'S', 0.80), mkCorner(102, 58, 'K', 'S', 0.75)];
    const mergedSingle = M.mergeDualCornerDetections(singleTwoCorners, 32, 36, 640, false);
    assert.strictEqual(mergedSingle.length, 1, '2 opposite corners of single uncovered K♠ merge into 1 card');
    assert(mergedSingle[0].conf > 0.90, `Combined dual-corner confidence boosted (got ${mergedSingle[0].conf.toFixed(3)})`);

    // Stacked pair [4♠, 4♠]: bottom 4♠ exposes 1 corner, top 4♠ exposes 2 corners = 3 corners -> MUST yield 2 cards!
    const stackedPairCorners = [
        mkCorner(80, 72, '4', 'S', 0.82), // bottom 4♠ exposed corner
        mkCorner(84, 42, '4', 'S', 0.88), // top 4♠ TL corner
        mkCorner(102, 56, '4', 'S', 0.84) // top 4♠ BR corner
    ];
    const mergedPair = M.mergeDualCornerDetections(stackedPairCorners, 32, 36, 640, false);
    assert.strictEqual(mergedPair.length, 2, `Stacked pair [4♠,4♠] (3 corners) must remain 2 distinct cards (got ${mergedPair.length})`);

    // 6. Hybrid mode (`onnx-hybrid`): external tight YOLO boxes classified via trained Classic 7 MLP+Prototype model
    {
        const s1 = renderClassicRotatedCardScene(180, 140, 62, 70, 44, 60, 'K', 'S', 12);
        const s2 = renderClassicRotatedCardScene(180, 140, 126, 70, 44, 60, '5', 'H', 12);
        // Composite both non-overlapping tilted cards onto one felt canvas
        const scene = new Uint8ClampedArray(s1.scene);
        for (let p = 0; p < 180 * 140; p++) {
            const i = p * 4;
            if (s2.scene[i] > 80 || s2.scene[i + 1] > 140 || s2.scene[i + 2] > 80) {
                scene[i] = s2.scene[i]; scene[i + 1] = s2.scene[i + 1]; scene[i + 2] = s2.scene[i + 2]; scene[i + 3] = 255;
            }
        }
        const extBoxes = [
            { box: s1.box, conf: 0.94, angleRad: (12 * Math.PI) / 180, cls: { kind: 'generic' } },
            { box: s2.box, conf: 0.91, angleRad: (12 * Math.PI) / 180, cls: { kind: 'generic' } }
        ];
        const hybridCards = M.classifyClassicExternalBoxes(scene, 180, 140, 960, 720, extBoxes, hydratedCls, clsCfg, { isDealerFelt: false });
        assert.strictEqual(hybridCards.length, 2, `onnx-hybrid must classify both external YOLO boxes (got ${hybridCards.length})`);
        const tags = hybridCards.map(c => c.rank + c.suit).sort();
        assert.deepStrictEqual(tags, ['5H', 'KS'], `onnx-hybrid exact cards expected ['5H','KS'], got ${JSON.stringify(tags)}`);
    }

    // 7. Classic 7 Tracker ONNX path (`shouldRunDetector` motion gate + `stepZoneWithDetections` 2-frame consensus & 0 dups)
    {
        const trCfg = M.mergeConfig('classic', { visionBackend: 'onnx-52' });
        trCfg.tracker.confirmFrames = 2;
        const tr = M.createClassicSeatTracker(() => trCfg, () => hydratedCls);
        const felt = createRgba(240, 120, [28, 72, 46]);
        const cardFrame = new Uint8ClampedArray(felt);
        drawInfiniteCard(cardFrame, 240, 120, 90, 36, 40, 50, 'Q', 'D', 240);
        // Frame 1 (motion jump from empty -> card): shouldRunDetector returns run=false
        const g0 = tr.shouldRunDetector('playerArc', felt, 240, 120, 100);
        assert.strictEqual(g0.run, false, 'Empty felt must not run ONNX');
        const g1 = tr.shouldRunDetector('playerArc', cardFrame, 240, 120, 200);
        assert.strictEqual(g1.run, false, 'Motion transition frame must gate ONNX');
        const g2 = tr.shouldRunDetector('playerArc', cardFrame, 240, 120, 300);
        assert.strictEqual(g2.run, false, 'Settling frame 1 of 2 must still gate ONNX');
        const g3 = tr.shouldRunDetector('playerArc', cardFrame, 240, 120, 400);
        assert.strictEqual(g3.run, true, 'Settled card frame must trigger ONNX');

        const detGhost = M.buildClassicDetectionsFromYolo52(cardFrame, 240, 120, 825, 462, [mkCorner(20, 20, '2', 'C', 0.60)], trCfg, {});
        const detReal = M.buildClassicDetectionsFromYolo52(cardFrame, 240, 120, 825, 462, [{
            box: { x: 90, y: 36, w: 40, h: 50 }, conf: 0.92, classId: 0, angleRad: 0, cls: M.normalizeCardClassName('QD')
        }], trCfg, {});

        // Frame A: Real QD (vote 1) + 1-frame transient ghost 2C (vote 1) -> neither emits yet!
        const rA = tr.stepZoneWithDetections('playerArc', cardFrame, 240, 120, detReal.concat(detGhost), 400, { solidCount: g3.solidCount });
        assert.strictEqual(rA.emitted.length, 0, '1-frame detections wait for 2-frame consensus');
        // Frame B: Real QD confirmed (vote 2), ghost vanished -> ONLY QD emits!
        const rB = tr.stepZoneWithDetections('playerArc', cardFrame, 240, 120, detReal, 500, { solidCount: g3.solidCount });
        assert.strictEqual(rB.emitted.length, 1, 'Confirmed 2-frame QD emits once');
        assert.strictEqual(rB.emitted[0].rank + rB.emitted[0].suit, 'QD');
        // Frame C: Slightly nudged QD box -> 0 duplicates!
        const detNudged = M.buildClassicDetectionsFromYolo52(cardFrame, 240, 120, 825, 462, [{
            box: { x: 93, y: 38, w: 40, h: 50 }, conf: 0.90, classId: 0, angleRad: 0, cls: M.normalizeCardClassName('QD')
        }], trCfg, {});
        const rC = tr.stepZoneWithDetections('playerArc', cardFrame, 240, 120, detNudged, 700, { solidCount: g3.solidCount });
        assert.strictEqual(rC.emitted.length, 0, 'Nudged QD must emit 0 duplicates');
    }

    console.log('  [PASS] Classic 7 ONNX/YOLO decode (v8/11/OBB/NMS), dual-corner pair merge, hybrid MLP classification & motion-gated 2-frame tracker verified');
}

async function main() {
    console.log('=== Running Scanner Vision, ML, Anti-Duplicate & Persistence Suite ===');
    testExportsAndFeatureExtraction();
    const ctx = testSeparateInfiniteAndClassicModelTraining();
    testAntiDuplicateTrackersAndLatency(ctx);
    testBettingPhaseHoleSuppression(ctx);
    testSplitHandShearAndDimmedPeer(ctx);
    testInfiniteBottomPipFlipAaBorderAndCausalHoleDedup(ctx);
    testGlossyFingernailSkinAndHoleFingerLiftAntiDup(ctx);
    testHalfEnteredHoleSuitAndSameRankRefinement(ctx);
    testClassic7LabelingPatchAlignmentAndDeskew();
    testClassic7BorderCleanupAndMultiAnglePiles();
    testClassic7Chroma420RedInkAndTiltTraining();
    testClassic7TightPilesAndDealerShadowRecognition(ctx);
    testClassic7ZeroShadowPilesAndFlushDealerFans(ctx);
    testClassic7OnnxYoloIntegration(ctx);
    await testBackgroundLiveFrameBridge();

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
