// app.js — CD Blackjack Advantage Dashboard frontend (Play-All + Live Deviations).
(function () {
    'use strict';

    const KEY_MAP = {
        '1': 'A', '2': '2', '3': '3', '4': '4', '5': '5',
        '6': '6', '7': '7', '8': '8', '9': '9', '0': '10',
        '/': 'J', '*': 'Q', '-': 'K',
        'a': 'A', 'A': 'A',
        't': '10', 'T': '10',
        'j': 'J', 'J': 'J',
        'q': 'Q', 'Q': 'Q',
        'k': 'K', 'K': 'K'
    };

    const LABELS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
    const MODE_ORDER = ['SHARED', 'DEALER', 'MY_HIT', 'DEALER_DRAW', 'TABLE_HIT'];
    const DIRECT_MODE_KEYS = {
        'b': 'SHARED', 'B': 'SHARED',
        'd': 'DEALER', 'D': 'DEALER',
        'h': 'MY_HIT', 'H': 'MY_HIT',
        'r': 'DEALER_DRAW', 'R': 'DEALER_DRAW',
        'o': 'TABLE_HIT', 'O': 'TABLE_HIT'
    };

    let workflow = localStorage.getItem('bj_workflow') || 'stream';
    let pinnedCol = null;
    let lastGridData = null;
    let activeDevsExpanded = false;
    let gridPreDeal = localStorage.getItem('bj_grid_predeal') === 'true';
    let activeMode = 'SHARED';
    let autoFlow = localStorage.getItem('bj_autoflow') !== 'false';
    let prevSharedCount = 0;
    let prevDealerUp = '';
    let lastSplitState = { active: false, activeIdx: 0, count: 0 };

    // 7-seat table map: index 0 = Seat 1 (rightmost / first dealt), index 6 = Seat 7 (leftmost / last dealt).
    // 0 = neutral (empty), 1 = player (green), 2 = other player (blue).
    let seats = [1, 0, 0, 0, 0, 0, 0];
    const savedSeatsStr = localStorage.getItem('bj_seats');
    if (savedSeatsStr && /^[012]{7}$/.test(savedSeatsStr)) {
        seats = savedSeatsStr.split('').map(ch => parseInt(ch, 10));
    }

    const DEALER_COLS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'A'];

    const $ = (id) => document.getElementById(id);
    const rcDisplay = $('rcDisplay');
    const tcDisplay = $('tcDisplay');
    const decksDisplay = $('decksDisplay');
    const penPlayedDisplay = $('penPlayedDisplay');
    const cardsDisplay = $('cardsDisplay');
    const densityDisplay = $('densityDisplay');
    const shoeEdgeDisplay = $('shoeEdgeDisplay');
    const wongThreshSub = $('wongThreshSub');
    const wongBox = $('wongBox');
    const signalBoxLabel = $('signalBoxLabel');
    const wongDisplay = $('wongDisplay');
    const signalBetSub = $('signalBetSub');

    const skipBar = $('skipBar');
    const skipStatusBadge = $('skipStatusBadge');
    const skipBarHint = $('skipBarHint');
    const btnRoundPlayed = $('btnRoundPlayed');
    const btnRoundSkipped = $('btnRoundSkipped');
    const btnMicroPreset = $('btnMicroPreset');
    const settleBar = $('settleBar');
    const seatBetRows = [];  // Persistent per-seat row state & DOM refs (0..6)
    let lastSuggestedSeatBet = 5.0;
    let pendingSyncBankroll = false;

    const splitTabs = $('splitTabs');
    const handTotalBadge = $('handTotalBadge');
    const playerHandEl = $('playerHand');
    const dealerUpEl = $('dealerUp');
    const optimalMoveEl = $('optimalMove');
    const deviationBanner = $('deviationBanner');
    const insuranceBanner = $('insuranceBanner');
    const bonus21Banner = $('bonus21Banner');
    const charlieBanner = $('charlieBanner');
    const basicRef = $('basicRef');
    const exactHoleBox = $('exactHoleBox');

    const evHit = $('evHit');
    const evStand = $('evStand');
    const evDouble = $('evDouble');
    const evTriple = $('evTriple');
    const evQuadruple = $('evQuadruple');
    const evSplit = $('evSplit');
    const evSurrender = $('evSurrender');
    const lblDouble = $('lblDouble');
    const lblSplit = $('lblSplit');
    const rowHit = $('row-hit');
    const rowStand = $('row-stand');
    const rowDouble = $('row-double');
    const rowTriple = $('row-triple');
    const rowQuadruple = $('row-quadruple');
    const rowSplit = $('row-split');
    const rowSurrender = $('row-surrender');

    const playAllMetaDisplay = $('playAllMetaDisplay');
    const seatPaceDisplay = $('seatPaceDisplay');
    const seatSummary = $('seatSummary');
    const seatHintBadge = $('seatHintBadge');
    const bestSideBetBanner = $('bestSideBetBanner');
    const sideBetPortfolioSummary = $('sideBetPortfolioSummary');
    const sideBetMinInput = $('sideBetMinInput');
    const sideBetMaxInput = $('sideBetMaxInput');
    const connStatus = $('connStatus');
    const deckLegend = $('deckLegend');
    const bankrollInput = $('bankrollInput');
    const minBetInput = $('minBetInput');
    const maxBetInput = $('maxBetInput');
    const bettingModeSelect = $('bettingModeSelect');
    const skipPolicySelect = $('skipPolicySelect');
    const wongOutSelect = $('wongOutSelect');
    const chipStepSelect = $('chipStepSelect');
    const penetrationSelect = $('penetrationSelect');
    const dynamicSpreadSelect = $('dynamicSpreadSelect');
    const chkCombineBustIt = $('chkCombineBustIt');
    const bustItCombinedRow = $('bustItCombinedRow');
    const bustItCombinedDisplay = $('bustItCombinedDisplay');
    const sliderTitleLabel = $('sliderTitleLabel');
    const kellySlider = $('kellySlider');
    const kellyFracLabel = $('kellyFracLabel');
    const chkRiskAverse = $('chkRiskAverse');
    const recBetLabel = $('recBetLabel');
    const kellyBetDisplay = $('kellyBetDisplay');
    const rampSummaryDisplay = $('rampSummaryDisplay');
    const microMetaDisplay = $('microMetaDisplay');
    const profileAdviceBanner = $('profileAdviceBanner');
    const kellyMetaDisplay = $('kellyMetaDisplay');
    let currentBettingMode = 'kelly';

    const cardLog = $('cardLog');
    const recentCardsCount = $('recentCardsCount');
    const initialDealPanel = $('initialDealPanel');
    const idModePill = $('idModePill');
    const idHeaderSummary = $('idHeaderSummary');
    const btnToggleInitDeal = $('btnToggleInitDeal');
    const idHotColdBox = $('idHotColdBox');
    const idHiLoDrawBox = $('idHiLoDrawBox');
    const idSuitOddsRow = $('idSuitOddsRow');
    const idPlayerGrid = $('idPlayerGrid');
    const idPairFooter = $('idPairFooter');
    const idDealerList = $('idDealerList');
    const idDealerFooter = $('idDealerFooter');
    const idHolePeekBadge = $('idHolePeekBadge');
    const idHoleUpBar = $('idHoleUpBar');
    const idHoleList = $('idHoleList');
    const idHoleOutcomes = $('idHoleOutcomes');
    const idHoleFooter = $('idHoleFooter');
    const classicHolePeekBadge = $('classicHolePeekBadge');
    const classicHoleSummary = $('classicHoleSummary');
    const classicHoleUpBar = $('classicHoleUpBar');
    const classicHoleList = $('classicHoleList');
    const classicHoleOutcomes = $('classicHoleOutcomes');
    const classicHoleFooter = $('classicHoleFooter');
    const idRankStrip = $('idRankStrip');
    let initDealCollapsed = localStorage.getItem('bj_initdeal_collapsed') === 'true';
    let holeManualCol = undefined;  // undefined = auto (dealerUp -> pinnedCol -> Any), -1 = Any, 0..9 = 2..A
    let lastDealerHoleData = null;
    let lastRulesData = null;
    const dealerDrawsLog = $('dealerDrawsLog');
    const tableHitsLog = $('tableHitsLog');
    let lastRecentCardsKey = null;
    const btnSplitHand = $('btnSplitHand');
    const btnAutoFlow = $('btnAutoFlow');
    const btnNextMode = $('btnNextMode');
    const btnGridPreDeal = $('btnGridPreDeal');
    const mainGrid = $('mainGrid');
    const bottomGrid = $('bottomGrid');
    const panelGrid = $('panelGrid');
    const panelDeck = $('panelDeck');
    const panelSideKelly = $('panelSideKelly');
    const panelLogs = $('panelLogs');
    const gridInsurance = $('gridInsurance');
    const gridDevCount = $('gridDevCount');
    const gridCellInfo = $('gridCellInfo');
    const activeDevsBox = $('activeDevsBox');
    const tblHard = $('tblHard');
    const tblSoft = $('tblSoft');
    const tblPairs = $('tblPairs');
    const charlieGridBlock = $('charlieGridBlock');
    const tblCharlie = $('tblCharlie');
    const freeHandGridBlock = $('freeHandGridBlock');
    const tblFreeHand = $('tblFreeHand');
    const bonus21GridBlock = $('bonus21GridBlock');
    const tblBonus21 = $('tblBonus21');
    const lgChipPower = $('lgChipPower');
    const lgChipFree = $('lgChipFree');

    // --- Canvas chart ---
    const canvas = $('deckChart');
    const ctx = canvas.getContext('2d');
    const deckSuitBadge = $('deckSuitBadge');
    const deckSuitWrap = $('deckSuitWrap');
    const deckSuitTable = $('deckSuitTable');
    let deckData = LABELS.map(() => 0);
    let deckRankSuits = null;  // 13 x [S, C, H, D]
    let deckRankExact = null;  // 13 x bool
    let deckDecksCount = 8;
    let deckNo910 = false;
    let deckNo10 = false;
    let powerMultActive = false;
    let lastDeckSuitsInfo = null;
    let scannerBarOpen = localStorage.getItem('bj_scanner_open') === 'true';

    const SUIT_CHART_META = [
        { code: 'S', sym: '♠', name: 'Spades',   fill: 'rgba(148, 163, 184, 0.78)', stroke: '#cbd5e1', cls: 'ds-s' },
        { code: 'C', sym: '♣', name: 'Clubs',    fill: 'rgba(20, 184, 166, 0.78)',  stroke: '#2dd4bf', cls: 'ds-c' },
        { code: 'H', sym: '♥', name: 'Hearts',   fill: 'rgba(239, 68, 68, 0.78)',   stroke: '#f87171', cls: 'ds-h' },
        { code: 'D', sym: '♦', name: 'Diamonds', fill: 'rgba(245, 158, 11, 0.80)',  stroke: '#fbbf24', cls: 'ds-d' }
    ];

    function isDeckSuitEnriched() {
        const st = (window.BJScanner && window.BJScanner.getState) ? window.BJScanner.getState() : null;
        return !!(scannerBarOpen || (st && (st.streaming || st.running)));
    }

    function getEffectiveRankSuits() {
        if (Array.isArray(deckRankSuits) && deckRankSuits.length === LABELS.length) {
            return deckRankSuits;
        }
        return deckData.map(v => {
            const q = (v || 0) * 0.25;
            return [q, q, q, q];
        });
    }

    function fmtSuitCount(v, exact) {
        if (!isFinite(v)) return '0';
        const r = Math.round(v * 10) / 10;
        if (exact || Math.abs(r - Math.round(r)) < 0.05) {
            return String(Math.round(r));
        }
        return r.toFixed(1);
    }

    function resizeCanvas() {
        const rect = canvas.parentElement.getBoundingClientRect();
        canvas.width = Math.max(200, rect.width);
        canvas.height = Math.max(180, rect.height);
        drawChart();
    }
    window.addEventListener('resize', resizeCanvas);

    function drawChart() {
        const w = canvas.width, h = canvas.height;
        ctx.clearRect(0, 0, w, h);
        const n = deckData.length;
        const maxVal = Math.max(1, ...deckData);
        const pad = 30;
        const chartW = w - pad * 2;
        const chartH = h - pad * 2;
        const barW = (chartW / n) * 0.72;
        const gap = (chartW / n) * 0.28;
        const enriched = isDeckSuitEnriched();
        const rSuits = enriched ? getEffectiveRankSuits() : null;

        ctx.strokeStyle = '#2c3340';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 4; i++) {
            const y = pad + chartH - (chartH * i / 4);
            ctx.beginPath();
            ctx.moveTo(pad, y);
            ctx.lineTo(w - pad, y);
            ctx.stroke();
            ctx.fillStyle = '#98a2b3';
            ctx.font = '10px monospace';
            ctx.textAlign = 'right';
            ctx.fillText(String(Math.round(maxVal * i / 4)), pad - 4, y + 3);
        }

        if (enriched) {
            // Compact 4-suit color key at top-right of chart
            ctx.font = 'bold 10px monospace';
            ctx.textAlign = 'left';
            let kx = w - pad - 126;
            for (let s = 0; s < 4; s++) {
                const sm = SUIT_CHART_META[s];
                ctx.fillStyle = sm.fill;
                ctx.fillRect(kx, 8, 9, 9);
                ctx.strokeStyle = sm.stroke;
                ctx.strokeRect(kx, 8, 9, 9);
                ctx.fillStyle = sm.stroke;
                ctx.fillText(sm.sym, kx + 12, 16);
                kx += 31;
            }
        }

        for (let i = 0; i < n; i++) {
            const val = deckData[i];
            const barH = (val / maxVal) * chartH;
            const x = pad + i * (barW + gap) + gap / 2;
            const y = pad + chartH - barH;

            if (enriched && rSuits) {
                const sv = rSuits[i] || [0, 0, 0, 0];
                const sumS = (sv[0] || 0) + (sv[1] || 0) + (sv[2] || 0) + (sv[3] || 0);
                let curY = pad + chartH;
                if (val > 0 && sumS > 1e-6) {
                    for (let s = 0; s < 4; s++) {
                        const segVal = Math.max(0, sv[s] || 0);
                        if (segVal <= 1e-6) continue;
                        const segH = (segVal / sumS) * barH;
                        const segY = curY - segH;
                        ctx.fillStyle = SUIT_CHART_META[s].fill;
                        ctx.fillRect(x, segY, barW, segH);
                        ctx.strokeStyle = 'rgba(13, 17, 23, 0.55)';
                        ctx.lineWidth = 0.8;
                        ctx.strokeRect(x, segY, barW, segH);
                        curY = segY;
                    }
                    ctx.strokeStyle = 'rgba(232, 236, 242, 0.28)';
                    ctx.lineWidth = 1;
                    ctx.strokeRect(x, y, barW, barH);
                }
            } else {
                const isLow = (i >= 1 && i <= 5);
                const isHigh = (i === 0 || (i >= 10) || (!deckNo10 && i === 9) || (deckNo910 && i === 7));
                ctx.fillStyle = isLow
                    ? 'rgba(0, 230, 118, 0.55)'
                    : (isHigh ? 'rgba(255, 71, 87, 0.55)' : 'rgba(56, 189, 248, 0.55)');
                ctx.fillRect(x, y, barW, barH);
                ctx.strokeStyle = isLow ? '#00e676' : (isHigh ? '#ff4757' : '#38bdf8');
                ctx.strokeRect(x, y, barW, barH);
            }

            ctx.fillStyle = '#e8ecf2';
            ctx.font = '11px monospace';
            ctx.textAlign = 'center';
            ctx.fillText(LABELS[i], x + barW / 2, h - pad + 14);
            if (val > 0) {
                ctx.fillText(String(val), x + barW / 2, y - 4);
            }
        }
    }

    function renderDeckComposition() {
        const enriched = isDeckSuitEnriched();
        drawChart();
        if (deckSuitBadge) {
            deckSuitBadge.style.display = enriched ? '' : 'none';
            if (enriched) {
                const tracked = (lastDeckSuitsInfo && lastDeckSuitsInfo.scannedCount) || 0;
                const cpd = deckNo910 ? 44 : (deckNo10 ? 48 : 52);
                deckSuitBadge.textContent = tracked > 0
                    ? `${cpd}-Card Suit View · ${tracked} tracked`
                    : `${cpd}-Card Suit View`;
            }
        }
        if (deckLegend) {
            deckLegend.style.display = enriched ? 'none' : '';
            if (!enriched) {
                deckLegend.innerHTML = LABELS.map((l, i) => `<span>${l}: ${deckData[i]}</span>`).join('');
            }
        }
        if (deckSuitWrap && deckSuitTable) {
            deckSuitWrap.style.display = enriched ? '' : 'none';
            if (enriched) {
                const rSuits = getEffectiveRankSuits();
                const maxPerSuit = Math.max(1, deckDecksCount || 8);
                const totalRem = deckData.reduce((a, b) => a + (b || 0), 0);
                const cpd = deckNo910 ? 44 : (deckNo10 ? 48 : 52);
                const dealtAny = totalRem < maxPerSuit * cpd;

                let html = '<thead><tr><th class="ds-suit-hdr">Suit</th>';
                for (let i = 0; i < LABELS.length; i++) {
                    const isHi = (i === 0 || i >= 10 || (!deckNo10 && i === 9) || (deckNo910 && i === 7));
                    const cls = (i >= 1 && i <= 5) ? 'ds-lo' : (isHi ? 'ds-hi' : 'ds-mid');
                    html += `<th class="${cls}">${LABELS[i]}</th>`;
                }
                html += '<th class="ds-tot-col">Tot</th></tr></thead><tbody>';

                for (let s = 0; s < 4; s++) {
                    const sm = SUIT_CHART_META[s];
                    let rowSum = 0;
                    let rowAllExact = true;
                    html += `<tr><td class="ds-suit-hdr ${sm.cls}" title="${sm.name}">${sm.sym}</td>`;
                    for (let r = 0; r < LABELS.length; r++) {
                        const rankMax = ((deckNo910 && (r === 8 || r === 9)) || (deckNo10 && r === 9)) ? 0 : maxPerSuit;
                        const val = (rSuits[r] && isFinite(rSuits[r][s])) ? rSuits[r][s] : 0;
                        const isEx = !Array.isArray(deckRankExact) || deckRankExact[r] !== false;
                        if (!isEx) rowAllExact = false;
                        rowSum += val;
                        const rankAvg = (deckData[r] || 0) * 0.25;
                        const dealt = Math.max(0, rankMax - val);
                        let cls = 'ds-cell';
                        if (val <= 0.05) cls += ' cell-zero';
                        else if (rankMax > 0 && val <= rankMax * 0.45 && dealtAny) cls += ' cell-low';
                        else if (rankMax > 0 && dealtAny && (val - rankAvg >= 1.15 || (val >= rankMax - 0.05 && rankAvg <= rankMax - 1.25))) cls += ' cell-rich';
                        if (!isEx && Math.abs(val - Math.round(val)) >= 0.05) cls += ' cell-est';
                        const txt = fmtSuitCount(val, isEx);
                        const dealtTxt = fmtSuitCount(dealt, isEx);
                        const tip = `${LABELS[r]}${sm.sym}: ${txt} / ${rankMax} remaining (${dealtTxt} dealt${isEx ? '' : ', est.'})`;
                        html += `<td class="${cls}" title="${escHtml(tip)}">${txt}</td>`;
                    }
                    html += `<td class="ds-tot-col" title="${sm.name} remaining across shoe">${fmtSuitCount(rowSum, rowAllExact)}</td></tr>`;
                }

                html += '<tr class="ds-tot-row"><td class="ds-suit-hdr">TOT</td>';
                for (let r = 0; r < LABELS.length; r++) {
                    const rankMax = ((deckNo910 && (r === 8 || r === 9)) || (deckNo10 && r === 9)) ? 0 : maxPerSuit;
                    html += `<td title="All ${LABELS[r]} remaining: ${deckData[r]} / ${rankMax * 4}">${deckData[r]}</td>`;
                }
                html += `<td class="ds-tot-col" title="Total cards remaining in shoe">${totalRem}</td></tr></tbody>`;
                deckSuitTable.innerHTML = html;
            }
        }
    }

    // --- WebSocket ---
    let ws = null;
    let reconnectTimer = null;
    let pendingTelemetry = null;
    let renderScheduled = false;

    function wsUrl() {
        const proto = location.protocol === 'https:' ? 'wss' : 'ws';
        return `${proto}://${location.host}/ws`;
    }

    function send(obj) {
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(obj));
        }
    }

    function wongOutOptionValue(edge, adaptive) {
        if (!isFinite(edge) || edge <= -0.20) return 'fixed:-1.0000';
        return (adaptive ? 'adaptive:' : 'fixed:') + edge.toFixed(4);
    }

    function parseWongOutOption(val) {
        const s = String(val || 'fixed:-1.0000');
        if (s.startsWith('adaptive:')) {
            return { wongOutEdge: parseFloat(s.slice(9)), wongOutAdaptive: true };
        }
        if (s.startsWith('fixed:')) {
            return { wongOutEdge: parseFloat(s.slice(6)), wongOutAdaptive: false };
        }
        const num = parseFloat(s);
        return { wongOutEdge: isFinite(num) ? num : -1.0, wongOutAdaptive: false };
    }

    function connect() {
        ws = new WebSocket(wsUrl());
        ws.onopen = () => {
            connStatus.textContent = 'connected';
            connStatus.className = 'conn ok';
            if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
            const initPayload = { type: 'kelly' };
            let hasSaved = false;
            const savedBr = parseFloat(localStorage.getItem('bj_bankroll'));
            if (isFinite(savedBr) && savedBr >= 0) {
                bankrollInput.value = savedBr;
                initPayload.bankroll = savedBr;
                hasSaved = true;
            }
            const savedMin = parseFloat(localStorage.getItem('bj_minbet'));
            if (isFinite(savedMin) && savedMin > 0) {
                minBetInput.value = savedMin;
                initPayload.minBet = savedMin;
                hasSaved = true;
            }
            const savedMax = parseFloat(localStorage.getItem('bj_maxbet'));
            if (isFinite(savedMax) && savedMax > 0) {
                maxBetInput.value = savedMax;
                initPayload.maxBet = savedMax;
                hasSaved = true;
            }
            const savedPen = parseFloat(localStorage.getItem('bj_penetration'));
            const validPens = [0.45, 0.50, 0.55, 0.60];
            if (isFinite(savedPen) && validPens.some(p => Math.abs(p - savedPen) < 0.005)) {
                penetrationSelect.value = savedPen.toFixed(2);
                initPayload.penetration = savedPen;
                hasSaved = true;
            } else {
                penetrationSelect.value = '0.50';
                localStorage.setItem('bj_penetration', '0.50');
                initPayload.penetration = 0.50;
                hasSaved = true;
            }
            const savedBm = localStorage.getItem('bj_bettingMode');
            if (savedBm && ['kelly', 'ramp', 'step'].includes(savedBm)) {
                bettingModeSelect.value = savedBm;
                initPayload.bettingMode = savedBm;
                hasSaved = true;
            }
            const savedSp = localStorage.getItem('bj_skipPolicy');
            if (savedSp && ['playall', '1in2', '1in3', 'wongin'].includes(savedSp)) {
                skipPolicySelect.value = savedSp;
                initPayload.skipPolicy = savedSp;
                hasSaved = true;
            }
            const savedWo = parseFloat(localStorage.getItem('bj_wongOutEdge'));
            const savedWoa = localStorage.getItem('bj_wongOutAdaptive');
            if (isFinite(savedWo) && savedWo >= -1.0 && savedWo <= 0.0) {
                const woaBool = (savedWoa === 'true');
                initPayload.wongOutEdge = savedWo;
                initPayload.wongOutAdaptive = woaBool;
                if (wongOutSelect) {
                    const woKey = wongOutOptionValue(savedWo, woaBool);
                    if ([...wongOutSelect.options].some(o => o.value === woKey)) wongOutSelect.value = woKey;
                }
                hasSaved = true;
            }
            const savedDsm = parseInt(localStorage.getItem('bj_dynamicSpreadMax'), 10);
            if (isFinite(savedDsm) && savedDsm >= 1 && savedDsm <= 3) {
                if (dynamicSpreadSelect) dynamicSpreadSelect.value = String(savedDsm);
                initPayload.dynamicSpreadMax = savedDsm;
                hasSaved = true;
            }
            const savedCbi = localStorage.getItem('bj_combineBustIt');
            if (savedCbi === 'true' || savedCbi === 'false') {
                const cbiBool = (savedCbi === 'true');
                if (chkCombineBustIt) chkCombineBustIt.checked = cbiBool;
                initPayload.combineBustIt = cbiBool;
                hasSaved = true;
            }
            const savedCs = parseFloat(localStorage.getItem('bj_chipStep'));
            if (isFinite(savedCs) && savedCs >= 0.0) {
                initPayload.chipStep = savedCs;
                hasSaved = true;
            }
            const savedSbMin = parseFloat(localStorage.getItem('bj_sbMin'));
            if (isFinite(savedSbMin) && savedSbMin > 0.0) {
                if (sideBetMinInput) sideBetMinInput.value = savedSbMin;
                initPayload.sideBetMin = savedSbMin;
                hasSaved = true;
            }
            const savedSbMax = parseFloat(localStorage.getItem('bj_sbMax'));
            if (isFinite(savedSbMax) && savedSbMax > 0.0) {
                if (sideBetMaxInput) sideBetMaxInput.value = savedSbMax;
                initPayload.sideBetMax = savedSbMax;
                hasSaved = true;
            }
            const savedKf = parseFloat(localStorage.getItem('bj_kellyFrac'));
            if (isFinite(savedKf) && savedKf >= 0.0 && savedKf <= 1.0) {
                kellySlider.value = savedKf;
                initPayload.fraction = savedKf;
                hasSaved = true;
            }
            const savedRa = localStorage.getItem('bj_riskAverse');
            if (savedRa === 'true' || savedRa === 'false') {
                const raBool = (savedRa === 'true');
                chkRiskAverse.checked = raBool;
                initPayload.riskAverse = raBool;
                hasSaved = true;
            }
            const savedPreset = localStorage.getItem('bj_preset');
            if (savedPreset === 'infinite' || savedPreset === 'classic' ||
                savedPreset === 'power' || savedPreset === 'freebet' ||
                savedPreset === 'funfun21') {
                send({ type: 'preset', name: savedPreset });
            }
            send({ type: 'grid_mode', preDeal: gridPreDeal });
            send({ type: 'seats', state: seats.join('') });
            if (hasSaved) send(initPayload);
            else send({ type: 'ping' });
        };
        ws.onmessage = (e) => {
            try {
                pendingTelemetry = JSON.parse(e.data);
                if (!renderScheduled) {
                    renderScheduled = true;
                    requestAnimationFrame(() => {
                        renderScheduled = false;
                        if (pendingTelemetry) {
                            render(pendingTelemetry);
                            pendingTelemetry = null;
                        }
                    });
                }
            } catch (err) {
                console.error('Bad telemetry', err);
            }
        };
        ws.onclose = () => {
            connStatus.textContent = 'disconnected';
            connStatus.className = 'conn err';
            reconnectTimer = setTimeout(connect, 2000);
        };
        ws.onerror = () => {
            connStatus.textContent = 'error';
            connStatus.className = 'conn err';
        };
    }

    // --- Formatting & helpers ---
    function fmt(v, digits) {
        if (v === null || v === undefined || !isFinite(v)) return '—';
        return v.toFixed(digits === undefined ? 4 : digits);
    }

    function fmtPct(v, digits) {
        if (v === null || v === undefined || !isFinite(v)) return '—';
        const p = v * 100;
        return (p >= 0 ? '+' : '') + p.toFixed(digits === undefined ? 2 : digits) + '%';
    }

    function escHtml(s) {
        return String(s || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function setEv(el, v) {
        if (v === null || v === undefined || !isFinite(v)) {
            el.textContent = '—';
            el.className = 'ev-val';
            return;
        }
        el.textContent = (v >= 0 ? '+' : '') + v.toFixed(4);
        el.className = 'ev-val ' + (v >= 0 ? 'ev-pos' : 'ev-neg');
    }

    const SIDEBET_WARM_THRESH = -0.015;

    function fmtStakeEur(v) {
        if (!isFinite(v) || v <= 0) return '€0';
        if (Math.abs(v - Math.round(v)) < 1e-6) return '€' + Math.round(v);
        if (Math.abs(v * 10 - Math.round(v * 10)) < 1e-6) return '€' + v.toFixed(1);
        return '€' + v.toFixed(2);
    }

    function setLightBySignal(el, sig, ev) {
        if (!el) return;
        if (sig === 'SNIPE') { el.className = 'light snipe'; return; }
        if (sig === 'BET') { el.className = 'light green'; return; }
        if (sig === 'HOLD') { el.className = 'light hold'; return; }
        if (sig === 'WARM') { el.className = 'light warm'; return; }
        if (ev === null || ev === undefined || !isFinite(ev)) { el.className = 'light'; return; }
        el.className = 'light ' + (ev > 0 ? 'hold' : (ev > SIDEBET_WARM_THRESH ? 'warm' : 'red'));
    }

    function syncInitDealCollapsed() {
        if (!initialDealPanel) return;
        initialDealPanel.classList.toggle('collapsed', initDealCollapsed);
        if (btnToggleInitDeal) {
            btnToggleInitDeal.textContent = initDealCollapsed ? 'Show ▾' : 'Hide ▴';
            btnToggleInitDeal.setAttribute('aria-expanded', initDealCollapsed ? 'false' : 'true');
        }
    }

    function fmtDeltaSpan(delta, digits) {
        const d = (digits === undefined) ? 1 : digits;
        const pct = (isFinite(delta) ? delta : 0) * 100;
        const eps = 0.5 * Math.pow(10, -d);
        if (Math.abs(pct) < eps) {
            return `<span class="id-delta flat">0.${'0'.repeat(d)}%</span>`;
        }
        const cls = pct > 0 ? 'up' : 'dn';
        const txt = (pct > 0 ? '+' : '') + pct.toFixed(d) + '%';
        return `<span class="id-delta ${cls}">${txt}</span>`;
    }

    function fmtDeltaPlain(delta, digits) {
        const d = (digits === undefined) ? 2 : digits;
        const pct = (isFinite(delta) ? delta : 0) * 100;
        const eps = 0.5 * Math.pow(10, -d);
        if (Math.abs(pct) < eps) return `0.${'0'.repeat(d)}%`;
        return (pct > 0 ? '+' : '') + pct.toFixed(d) + '%';
    }

    function rankHiLoClass(hl) {
        if (hl > 0) return 'tag-low';
        if (hl < 0) return 'tag-high';
        return 'tag-neu';
    }

    function renderInitialDealForecast(f, rules, suits) {
        if (!initialDealPanel || !f || !f.applicable) return;
        const rl = rules || {};
        const isNo910 = !!rl.noNinesAndTens;
        const isNo10 = !!rl.noTens;
        const isFreeDbl = !!rl.freeDouble;
        const isFreeSplit = !!rl.freeSplit;

        if (idModePill) {
            idModePill.textContent = rl.preset === 'power'
                ? 'Power 44c · Shared Hand'
                : (rl.preset === 'freebet' ? 'Free Bet · Shared Hand'
                : (rl.preset === 'funfun21' ? 'Fun Fun 21 · 48c' : 'Infinite · Shared Hand'));
        }

        if (!f.valid) {
            if (idHeaderSummary) idHeaderSummary.textContent = 'Shoe empty — Reset Shoe to forecast next deal';
            if (idHotColdBox) idHotColdBox.innerHTML = '<div class="id-uniform-note">No cards remaining in shoe.</div>';
            if (idHiLoDrawBox) idHiLoDrawBox.innerHTML = '';
            if (idSuitOddsRow) idSuitOddsRow.style.display = 'none';
            if (idPlayerGrid) idPlayerGrid.innerHTML = '';
            if (idPairFooter) idPairFooter.innerHTML = '';
            if (idDealerList) idDealerList.innerHTML = '';
            if (idDealerFooter) idDealerFooter.innerHTML = '';
            if (idRankStrip) idRankStrip.innerHTML = '';
            return;
        }

        const ranksArr = Array.isArray(f.ranks) ? f.ranks : [];
        const enabledRanks = ranksArr.filter(r => r && r.en);
        const hotArr = Array.isArray(f.hottest) ? f.hottest : [];
        const coldArr = Array.isArray(f.coldest) ? f.coldest : [];

        // Compact 1-line header summary (useful even when collapsed)
        if (idHeaderSummary) {
            const bjTxt = f.hasTwoCard && f.playerBj
                ? `BJ <strong>${(f.playerBj.p * 100).toFixed(2)}%</strong>`
                : 'BJ —';
            const dWeakTxt = f.dealerWeak2_6 ? `${(f.dealerWeak2_6.p * 100).toFixed(1)}%` : '—';
            const dStrongTxt = f.dealerStrong10A ? `${(f.dealerStrong10A.p * 100).toFixed(1)}%` : '—';
            if (f.uniform) {
                idHeaderSummary.innerHTML = `Uniform shoe · ${bjTxt} · Dlr 2–6: <strong>${dWeakTxt}</strong> · 10/A: <strong>${dStrongTxt}</strong>`;
            } else {
                const topHot = hotArr.slice(0, 2)
                    .map(r => `<strong>${escHtml(r.l)}</strong> ${(r.p * 100).toFixed(1)}%`)
                    .join(', ');
                const hotLead = topHot ? `Hot: ${topHot} · ` : '';
                idHeaderSummary.innerHTML = `${hotLead}${bjTxt} · Dlr 2–6: <strong>${dWeakTxt}</strong> · 10/A: <strong>${dStrongTxt}</strong>`;
            }
        }

        // Column 1: Hottest / Coldest Ranks + Hi-Lo Draw Odds (+ optional Suit Odds)
        if (idHotColdBox) {
            if (f.uniform) {
                const baseP = enabledRanks.length > 0 ? (enabledRanks[0].p * 100).toFixed(2) : '7.69';
                idHotColdBox.innerHTML = `<div class="id-uniform-note">Uniform shoe — even odds (${baseP}% / rank)</div>`;
            } else {
                const renderRankPills = (arr, deltaCls) => arr.map(r => {
                    const hlCls = rankHiLoClass(r.hl);
                    const hlTxt = r.hl > 0 ? `+${r.hl}` : String(r.hl);
                    const tip = `${r.l}: ${r.rem}/${r.fresh} left · ${(r.p * 100).toFixed(2)}% (${fmtDeltaPlain(r.d, 2)} vs fresh ${(r.f * 100).toFixed(2)}%) · Hi-Lo ${hlTxt}`;
                    return `<span class="id-rank-pill ${hlCls}" title="${escHtml(tip)}">${escHtml(r.l)} <span class="id-rp-pct">${(r.p * 100).toFixed(1)}%</span> <span class="id-rp-delta id-delta ${deltaCls}">${fmtDeltaPlain(r.d, 1)}</span></span>`;
                }).join('');

                let hcHtml = '';
                if (hotArr.length > 0) {
                    hcHtml += `<div class="id-hc-row"><span class="id-hc-lbl hot">Hot</span>${renderRankPills(hotArr, 'up')}</div>`;
                }
                if (coldArr.length > 0) {
                    hcHtml += `<div class="id-hc-row"><span class="id-hc-lbl cold">Cold</span>${renderRankPills(coldArr, 'dn')}</div>`;
                }
                idHotColdBox.innerHTML = hcHtml || '<div class="id-uniform-note">Balanced remaining ranks</div>';
            }
        }

        if (idHiLoDrawBox && f.drawLow && f.drawMid && f.drawHigh) {
            const pLo = Math.max(0, f.drawLow.p * 100);
            const pMid = Math.max(0, f.drawMid.p * 100);
            const pHi = Math.max(0, f.drawHigh.p * 100);
            const midLbl = isNo910 ? '0 (7)' : '0 (7–9)';
            const hiLbl = isNo910 ? '−1 (8/J–A)' : (isNo10 ? '−1/−2 (J–A)' : '−1 (10–A)');
            const hiTipLbl = isNo910 ? '8,J,Q,K,A' : (isNo10 ? 'J,Q,K=-1, A=-2' : '10,J,Q,K,A');
            idHiLoDrawBox.innerHTML =
                `<div class="id-hilo-bar" title="Next-card Hi-Lo draw mix: Low ${pLo.toFixed(1)}% · Mid ${pMid.toFixed(1)}% · High ${pHi.toFixed(1)}%">` +
                    `<div class="id-seg-low" style="width:${pLo.toFixed(2)}%"></div>` +
                    `<div class="id-seg-mid" style="width:${pMid.toFixed(2)}%"></div>` +
                    `<div class="id-seg-high" style="width:${pHi.toFixed(2)}%"></div>` +
                `</div>` +
                `<div class="id-hilo-legend">` +
                    `<span class="id-hilo-item hl-low" title="Next card Hi-Lo +1 (2–6): fresh ${(f.drawLow.f * 100).toFixed(2)}%"><b>+1</b> ${pLo.toFixed(1)}% ${fmtDeltaSpan(f.drawLow.d, 1)}</span>` +
                    `<span class="id-hilo-item hl-mid" title="Next card Hi-Lo 0 (${isNo910 ? '7' : '7–9'}): fresh ${(f.drawMid.f * 100).toFixed(2)}%"><b>${midLbl}</b> ${pMid.toFixed(1)}% ${fmtDeltaSpan(f.drawMid.d, 1)}</span>` +
                    `<span class="id-hilo-item hl-high" title="Next card Hi-Lo high (${hiTipLbl}): fresh ${(f.drawHigh.f * 100).toFixed(2)}%"><b>${hiLbl}</b> ${pHi.toFixed(1)}% ${fmtDeltaSpan(f.drawHigh.d, 1)}</span>` +
                `</div>`;
        }

        if (idSuitOddsRow) {
            const remS = suits && suits.active && suits.remaining ? suits.remaining : null;
            const totS = remS ? ((remS.S || 0) + (remS.C || 0) + (remS.H || 0) + (remS.D || 0)) : 0;
            if (remS && totS > 0.5) {
                const suitMeta = [
                    { k: 'S', sym: '♠', cls: 'st-b' },
                    { k: 'C', sym: '♣', cls: 'st-b' },
                    { k: 'H', sym: '♥', cls: 'st-r' },
                    { k: 'D', sym: '♦', cls: 'st-r' }
                ];
                idSuitOddsRow.style.display = 'flex';
                idSuitOddsRow.innerHTML = suitMeta.map(sm => {
                    const p = (remS[sm.k] || 0) / totS;
                    return `<span class="id-suit-item" title="Next-card ${sm.sym} odds vs 25.0% fresh"><span class="${sm.cls}">${sm.sym}</span> <strong>${(p * 100).toFixed(1)}%</strong> ${fmtDeltaSpan(p - 0.25, 1)}</span>`;
                }).join('');
            } else {
                idSuitOddsRow.style.display = 'none';
                idSuitOddsRow.innerHTML = '';
            }
        }

        // Helper for metric rows with proportional bars
        const renderMetricRow = (name, bucket, barCls, scaleMax, digits, enabled, extraTip) => {
            const pctStr = (enabled && bucket) ? `${(bucket.p * 100).toFixed(digits)}%` : '—';
            const deltaHtml = (enabled && bucket) ? fmtDeltaSpan(bucket.d, digits) : '<span class="id-delta flat">—</span>';
            const widthPct = (enabled && bucket) ? Math.min(100, Math.max(0, (bucket.p / scaleMax) * 100)) : 0;
            const tip = (enabled && bucket)
                ? `${name}: ${(bucket.p * 100).toFixed(2)}% (fresh ${(bucket.f * 100).toFixed(2)}%, Δ ${fmtDeltaPlain(bucket.d, 2)})${extraTip ? ' — ' + extraTip : ''}`
                : `${name}: need at least 2 cards remaining`;
            return `<div class="id-metric" title="${escHtml(tip)}">` +
                `<div class="id-metric-top"><span class="id-m-name">${escHtml(name)}</span>` +
                `<span class="id-m-vals"><span class="id-m-pct">${pctStr}</span>${deltaHtml}</span></div>` +
                `<div class="id-bar-track"><div class="id-bar-fill ${barCls}" style="width:${widthPct.toFixed(1)}%"></div></div>` +
                `</div>`;
        };

        // Column 2: Player Initial 2-Card Hand (P1 + P2)
        if (idPlayerGrid) {
            const ok2 = !!f.hasTwoCard;
            const dblLabel = isFreeDbl ? 'Free Dbl 9–11' : 'Double 9–11';
            const pairTip = ok2 && f.playerSplitPair
                ? `Splittable pairs: ${(f.playerSplitPair.p * 100).toFixed(2)}% (${fmtDeltaPlain(f.playerSplitPair.d, 2)})`
                : '';
            idPlayerGrid.innerHTML = [
                renderMetricRow('BJ (21)', f.playerBj, 'bf-good', 0.45, 2, ok2, 'Ace + 10-value'),
                renderMetricRow('Hard 20', f.playerHard20, 'bf-good', 0.45, 2, ok2, 'Two 10-value cards'),
                renderMetricRow('Pat 17–19', f.playerPat17_19, 'bf-mid', 0.45, 1, ok2, 'Standing hard totals 17–19'),
                renderMetricRow(dblLabel, f.playerDouble9_11, 'bf-good', 0.45, 1, ok2, isFreeDbl ? 'House-funded Free Double zone' : 'Hard totals 9, 10, 11'),
                renderMetricRow('Stiff 12–16', f.playerStiff12_16, 'bf-bad', 0.45, 1, ok2, 'Hard stiff totals 12–16'),
                renderMetricRow('Low 4–8', f.playerLow4_8, 'bf-warn', 0.45, 1, ok2, 'Hard totals 4–8'),
                renderMetricRow('Soft 12–20', f.playerSoft12_20, 'bf-mid', 0.45, 1, ok2, 'Ace + A..9 (non-BJ)'),
                renderMetricRow('Rank Pair', f.playerRankPair, 'bf-purp', 0.45, 2, ok2, pairTip)
            ].join('');
        }

        if (idPairFooter) {
            if (f.hasTwoCard && f.playerSplitPair && f.playerRankPair) {
                if (isFreeSplit && f.playerFreeSplitPair) {
                    idPairFooter.innerHTML =
                        `<span>Free Split (A–9): <strong>${(f.playerFreeSplitPair.p * 100).toFixed(2)}%</strong> ${fmtDeltaSpan(f.playerFreeSplitPair.d, 2)}</span>` +
                        `<span>All Splits: <strong>${(f.playerSplitPair.p * 100).toFixed(1)}%</strong> ${fmtDeltaSpan(f.playerSplitPair.d, 1)}</span>`;
                } else {
                    idPairFooter.innerHTML =
                        `<span>Splittable Pairs: <strong>${(f.playerSplitPair.p * 100).toFixed(1)}%</strong> ${fmtDeltaSpan(f.playerSplitPair.d, 1)}</span>` +
                        `<span>Exact Rank Pair: <strong>${(f.playerRankPair.p * 100).toFixed(2)}%</strong> ${fmtDeltaSpan(f.playerRankPair.d, 2)}</span>`;
                }
            } else {
                idPairFooter.innerHTML = '<span>Need ≥ 2 cards left for 2-card hand odds</span>';
            }
        }

        // Column 3: Dealer Up-Card (D1) & Dealer Natural BJ
        if (idDealerList) {
            idDealerList.innerHTML = [
                renderMetricRow('Weak (2–6)', f.dealerWeak2_6, 'bf-good', 0.50, 1, true, 'Dealer bust-prone up-cards'),
                renderMetricRow(isNo910 ? 'Mid (7–8)' : 'Mid (7–9)', f.dealerMid7_9, 'bf-mid', 0.50, 1, true, 'Dealer pat-building up-cards'),
                renderMetricRow((isNo910 || isNo10) ? 'Ten (J–K)' : 'Ten (10–K)', f.dealerTen, 'bf-bad', 0.50, 1, true, 'Dealer 10-value up-card'),
                renderMetricRow('Ace (A)', f.dealerAce, 'bf-warn', 0.50, 2, true, 'Dealer Ace up-card (Insurance trigger)')
            ].join('');
        }

        if (idDealerFooter) {
            const strongHtml = f.dealerStrong10A
                ? `<span>Strong (10/A): <strong>${(f.dealerStrong10A.p * 100).toFixed(1)}%</strong> ${fmtDeltaSpan(f.dealerStrong10A.d, 1)}</span>`
                : '';
            const dBjHtml = (f.hasTwoCard && f.dealerBj)
                ? `<span>Dealer BJ: <strong>${(f.dealerBj.p * 100).toFixed(2)}%</strong> ${fmtDeltaSpan(f.dealerBj.d, 2)}</span>`
                : '<span>Dealer BJ: —</span>';
            idDealerFooter.innerHTML = strongHtml + dBjHtml;
        }

        // Bottom All-Active-Ranks Probability Strip
        if (idRankStrip) {
            idRankStrip.innerHTML = enabledRanks.map(r => {
                const hlCls = rankHiLoClass(r.hl);
                const hlTxt = r.hl > 0 ? `+${r.hl}` : String(r.hl);
                let stateCls = '';
                if (r.rem <= 0) stateCls = ' is-empty';
                else if (r.d >= 0.004) stateCls = ' is-hot';
                else if (r.d <= -0.004) stateCls = ' is-cold';
                const tip = `${r.l}: ${r.rem}/${r.fresh} left · ${(r.p * 100).toFixed(2)}% (${fmtDeltaPlain(r.d, 2)} vs fresh ${(r.f * 100).toFixed(2)}%) · Hi-Lo ${hlTxt}`;
                return `<div class="id-rs-cell${stateCls}" title="${escHtml(tip)}">` +
                    `<div class="id-rs-top"><span class="id-rs-rank ${hlCls}">${escHtml(r.l)}</span></div>` +
                    `<div class="id-rs-pct">${(r.p * 100).toFixed(1)}%</div>` +
                    `<div class="id-rs-delta">${fmtDeltaSpan(r.d, 1)}</div>` +
                    `</div>`;
            }).join('');
        }
    }

    function resolveHoleCol(dh) {
        if (!dh) return -1;
        if (holeManualCol !== undefined) {
            if (holeManualCol >= 0 && holeManualCol < 10 &&
                Array.isArray(dh.byUpCard) && dh.byUpCard[holeManualCol] && !dh.byUpCard[holeManualCol].en) {
                return -1;
            }
            return holeManualCol;
        }
        if (typeof dh.activeUpCol === 'number' && dh.activeUpCol >= 0 && dh.activeUpCol < 10) {
            return dh.activeUpCol;
        }
        if (pinnedCol !== null && pinnedCol >= 0 && pinnedCol < 10) {
            if (!Array.isArray(dh.byUpCard) || !dh.byUpCard[pinnedCol] || dh.byUpCard[pinnedCol].en) {
                return pinnedCol;
            }
        }
        return -1;
    }

    function renderHoleMetricRow(name, bucket, barCls, scaleMax, digits, enabled, extraTip) {
        const pctStr = (enabled && bucket) ? `${(bucket.p * 100).toFixed(digits)}%` : '—';
        const deltaHtml = (enabled && bucket) ? fmtDeltaSpan(bucket.d, digits) : '<span class="id-delta flat">—</span>';
        const widthPct = (enabled && bucket) ? Math.min(100, Math.max(0, (bucket.p / scaleMax) * 100)) : 0;
        const tip = (enabled && bucket)
            ? `${name}: ${(bucket.p * 100).toFixed(2)}% (fresh ${(bucket.f * 100).toFixed(2)}%, Δ ${fmtDeltaPlain(bucket.d, 2)})${extraTip ? ' — ' + extraTip : ''}`
            : `${name}: unavailable`;
        return `<div class="id-metric" title="${escHtml(tip)}">` +
            `<div class="id-metric-top"><span class="id-m-name">${escHtml(name)}</span>` +
            `<span class="id-m-vals"><span class="id-m-pct">${pctStr}</span>${deltaHtml}</span></div>` +
            `<div class="id-bar-track"><div class="id-bar-fill ${barCls}" style="width:${widthPct.toFixed(1)}%"></div></div>` +
            `</div>`;
    }

    function renderDealerHoleTarget(dh, rules, els) {
        if (!els || !els.listEl || !dh) return;
        const rl = rules || {};
        const isNo910 = !!rl.noNinesAndTens;
        const isNo10 = !!rl.noTens;
        const col = resolveHoleCol(dh);
        const isAuto = (holeManualCol === undefined);
        const v = (col >= 0 && col < 10 && Array.isArray(dh.byUpCard) && dh.byUpCard[col])
            ? dh.byUpCard[col]
            : dh.unconditional;

        // Render interactive up-card selector strip (Any | 2..10, A)
        if (els.upBarEl) {
            const pills = [{ col: -1, lbl: 'Any', en: true }];
            for (let c = 0; c < 10; c++) {
                const en = !(Array.isArray(dh.byUpCard) && dh.byUpCard[c] && !dh.byUpCard[c].en);
                pills.push({ col: c, lbl: DEALER_COLS[c], en });
            }
            els.upBarEl.innerHTML = pills.map(p => {
                const activeCls = (col === p.col) ? ' active' : '';
                const autoCls = (isAuto && col === p.col && p.col >= 0) ? ' is-auto' : '';
                const tip = p.col === -1
                    ? 'Unconditional Dealer Hidden Card odds across all possible up-cards'
                    : (p.en ? `Condition Dealer Hidden Card (D2) on Dealer Up-Card ${p.lbl}` : `${p.lbl} disabled in 44-card Power shoe`);
                return `<button type="button" class="id-hole-pill${activeCls}${autoCls}" data-hcol="${p.col}"${p.en ? '' : ' disabled'} title="${escHtml(tip)}">${p.lbl}</button>`;
            }).join('');
            els.upBarEl.querySelectorAll('.id-hole-pill').forEach(btn => {
                btn.addEventListener('click', () => {
                    const c = parseInt(btn.dataset.hcol, 10);
                    holeManualCol = (holeManualCol === c) ? undefined : c;
                    if (lastDealerHoleData) renderDealerHoleForecast(lastDealerHoleData, lastRulesData);
                });
            });
        }

        if (!v || !v.valid) {
            if (els.peekEl) { els.peekEl.className = 'id-hole-peek'; els.peekEl.textContent = 'Empty'; }
            if (els.summaryEl) els.summaryEl.textContent = 'Shoe empty';
            els.listEl.innerHTML = '<div class="id-uniform-note">No cards remaining for hidden-card forecast.</div>';
            if (els.outcomesEl) els.outcomesEl.innerHTML = '';
            if (els.footerEl) els.footerEl.innerHTML = '';
            return;
        }

        if (els.peekEl) {
            if (v.peek) {
                const excl = v.up === 'A' ? 'No 10s' : 'No As';
                els.peekEl.className = 'id-hole-peek peek-on';
                els.peekEl.textContent = `Peek (${excl}) · BJ ${(v.bjRisk.p * 100).toFixed(1)}%`;
                els.peekEl.title = `American Peek active vs ${v.up}: pre-peek Dealer BJ risk ${(v.bjRisk.p * 100).toFixed(2)}% (${fmtDeltaPlain(v.bjRisk.d, 2)} vs fresh). Remaining hidden-card odds conditioned on no Dealer BJ (${v.validDenom}/${v.unseen} valid cards).`;
            } else if (!dh.americanPeek && (v.up === 'A' || v.up === '10')) {
                els.peekEl.className = 'id-hole-peek peek-enhc';
                els.peekEl.textContent = `ENHC · BJ ${(v.bjRisk.p * 100).toFixed(1)}%`;
                els.peekEl.title = `ENHC (No Peek) vs ${v.up}: Dealer BJ ${(v.bjRisk.p * 100).toFixed(2)}% (${fmtDeltaPlain(v.bjRisk.d, 2)} vs fresh).`;
            } else if (v.up === 'Any') {
                els.peekEl.className = 'id-hole-peek';
                els.peekEl.textContent = `Any D1 · ${dh.h17 ? 'H17' : 'S17'}${dh.dealerPush22 ? ' · P22' : ''}`;
                els.peekEl.title = `Marginal Dealer Hidden Card (D2) odds before Dealer Up-Card is revealed (${dh.preDeal ? 'Pre-Deal' : 'Post-Deal'}).`;
            } else {
                els.peekEl.className = 'id-hole-peek';
                els.peekEl.textContent = `vs ${v.up} · ${dh.preDeal ? 'Pre-Deal' : 'Post-Deal'}`;
                els.peekEl.title = `Conditioned on Dealer Up-Card ${v.up} (${v.validDenom} valid unseen hole cards).`;
            }
        }

        const tenLbl = (v.peek && v.up === 'A')
            ? 'Hole Ten (Peek: 0%)'
            : ((isNo910 || isNo10) ? 'Hole Ten (J–K)' : 'Hole Ten (10–K)');
        const midLbl = isNo910 ? 'Hole Mid (7–8)' : 'Hole Mid (7–9)';
        const aceLbl = (v.peek && v.up === '10') ? 'Hole Ace (Peek: 0%)' : 'Hole Ace (A)';

        els.listEl.innerHTML = [
            renderHoleMetricRow(tenLbl, v.ten, 'bf-bad', 0.50, 1, true, 'Dealer hidden 10-value card'),
            renderHoleMetricRow(midLbl, v.mid, 'bf-mid', 0.50, 1, true, 'Dealer hidden 7–9 card'),
            renderHoleMetricRow('Hole Low (2–6)', v.low, 'bf-good', 0.50, 1, true, 'Dealer hidden 2–6 card'),
            renderHoleMetricRow(aceLbl, v.ace, 'bf-warn', 0.35, 1, true, 'Dealer hidden Ace')
        ].join('');

        if (els.outcomesEl) {
            const topTag = v.topLbl ? ` · Top <strong>${escHtml(v.topLbl)}</strong> (${(v.topP * 100).toFixed(0)}%)` : '';
            const p22Tag = dh.dealerPush22 && v.bust22
                ? ` · P22 <strong>${(v.bust22.p * 100).toFixed(1)}%</strong>`
                : '';
            els.outcomesEl.innerHTML =
                `<div>Start: Pat <strong>${(v.pat.p * 100).toFixed(1)}%</strong> ${fmtDeltaSpan(v.pat.d, 1)} · Stiff <strong>${(v.stiff.p * 100).toFixed(1)}%</strong>${topTag}</div>` +
                `<div>Final: Bust <strong>${(v.bust.p * 100).toFixed(1)}%</strong> ${fmtDeltaSpan(v.bust.d, 1)}${p22Tag} · 20–21 <strong>${(v.f20_21.p * 100).toFixed(1)}%</strong></div>`;
        }

        if (els.footerEl) {
            const hotArr = Array.isArray(v.hot) ? v.hot : [];
            if (!v.uniform && hotArr.length > 0) {
                const hotTxt = hotArr.slice(0, 2)
                    .map(r => `<strong class="${rankHiLoClass(r.hl)}">${escHtml(r.l)}</strong> ${(r.p * 100).toFixed(1)}% ${fmtDeltaSpan(r.d, 1)}`)
                    .join(' · ');
                els.footerEl.innerHTML = `<span>Hot D2: ${hotTxt}</span><span>E[D2] <strong>${fmt(v.expVal, 2)}</strong></span>`;
            } else {
                els.footerEl.innerHTML = `<span>Uniform hole odds</span><span>E[D2] <strong>${fmt(v.expVal, 2)}</strong></span>`;
            }
        }

        if (els.summaryEl) {
            els.summaryEl.innerHTML =
                `vs <strong>${escHtml(v.up)}</strong> · Ten <strong>${(v.ten.p * 100).toFixed(1)}%</strong> · Pat <strong>${(v.pat.p * 100).toFixed(1)}%</strong> · Bust <strong>${(v.bust.p * 100).toFixed(1)}%</strong>`;
        }
    }

    function renderDealerHoleForecast(dh, rules) {
        if (!dh) return;
        lastDealerHoleData = dh;
        lastRulesData = rules || lastRulesData;
        renderDealerHoleTarget(dh, rules, {
            peekEl: idHolePeekBadge,
            upBarEl: idHoleUpBar,
            listEl: idHoleList,
            outcomesEl: idHoleOutcomes,
            footerEl: idHoleFooter
        });
        renderDealerHoleTarget(dh, rules, {
            peekEl: classicHolePeekBadge,
            summaryEl: classicHoleSummary,
            upBarEl: classicHoleUpBar,
            listEl: classicHoleList,
            outcomesEl: classicHoleOutcomes,
            footerEl: classicHoleFooter
        });
    }

    function renderExactHoleBox(t) {
        if (!exactHoleBox) return;
        const dh = t.dealerHole;
        const ev = t.ev || {};
        if (!dh || !dh.valid) {
            exactHoleBox.style.display = 'none';
            exactHoleBox.innerHTML = '';
            return;
        }
        const col = (typeof dh.activeUpCol === 'number' && dh.activeUpCol >= 0 && dh.activeUpCol < 10)
            ? dh.activeUpCol : -1;
        const v = (col >= 0 && Array.isArray(dh.byUpCard) && dh.byUpCard[col]) ? dh.byUpCard[col] : dh.unconditional;
        if (!v || !v.valid) {
            exactHoleBox.style.display = 'none';
            exactHoleBox.innerHTML = '';
            return;
        }
        const hasHand = !!(t.playerHand && t.dealerUp);
        const peekTxt = v.peek
            ? `Peek (No ${v.up === 'A' ? '10s' : 'As'} · BJ ${(v.bjRisk.p * 100).toFixed(1)}%)`
            : (v.up === 'Any' ? 'Unconditional' : `vs ${v.up}`);
        const p22Txt = dh.dealerPush22 && v.bust22 ? ` · P22 <strong>${(v.bust22.p * 100).toFixed(1)}%</strong>` : '';
        const hotTxt = (!v.uniform && Array.isArray(v.hot) && v.hot.length > 0)
            ? ' · Hot D2: ' + v.hot.slice(0, 2).map(r => `<strong>${escHtml(r.l)}</strong> ${(r.p * 100).toFixed(1)}%`).join(', ')
            : '';
        const nextRow = hasHand
            ? `<div class="eh-row"><span>Your Next Draw: Bust <strong>${((ev.nextBustProb || 0) * 100).toFixed(1)}%</strong> ${fmtDeltaSpan(ev.nextBustDelta || 0, 1)}</span><span>Make 17–21: <strong>${((ev.nextPatProb || 0) * 100).toFixed(1)}%</strong> ${fmtDeltaSpan(ev.nextPatDelta || 0, 1)}</span></div>`
            : '';
        exactHoleBox.style.display = 'flex';
        exactHoleBox.innerHTML =
            `<div class="eh-hdr"><span>Next Card &amp; Dealer Hidden Card (D2)</span><span>${escHtml(peekTxt)}</span></div>` +
            nextRow +
            `<div class="eh-row"><span>D2 Hole: Ten <strong>${(v.ten.p * 100).toFixed(1)}%</strong> ${fmtDeltaSpan(v.ten.d, 1)} · Mid <strong>${(v.mid.p * 100).toFixed(1)}%</strong> · Low <strong>${(v.low.p * 100).toFixed(1)}%</strong> · A <strong>${(v.ace.p * 100).toFixed(1)}%</strong></span></div>` +
            `<div class="eh-row"><span>Dlr Start: Pat <strong>${(v.pat.p * 100).toFixed(1)}%</strong> · Stiff <strong>${(v.stiff.p * 100).toFixed(1)}%</strong> · Final Bust <strong>${(v.bust.p * 100).toFixed(1)}%</strong>${p22Txt}${hotTxt}</span></div>`;
    }

    function renderCardChips(el, list, opts) {
        if (!el) return;
        const autoScroll = !!(opts && opts.autoScroll);
        const wasAtRightEnd = autoScroll && ((el.scrollWidth - el.clientWidth - el.scrollLeft) <= 24);
        if (!Array.isArray(list) || list.length === 0) {
            el.innerHTML = '<span class="card-log-empty">—</span>';
            if (autoScroll) el.scrollLeft = 0;
            return;
        }
        el.innerHTML = list.map((lbl, idx) => {
            const raw = String(lbl || '');
            const m = raw.match(/^(10|[2-9AJQK])(.*)$/);
            const rankPart = m ? m[1] : raw;
            const suitPart = m ? m[2] : '';
            let cls = 'tag-neu';
            let hiLoTxt = '0';
            if (['2', '3', '4', '5', '6'].includes(rankPart)) {
                cls = 'tag-low';
                hiLoTxt = '+1';
            } else if (deckNo10 && rankPart === 'A') {
                cls = 'tag-high';
                hiLoTxt = '-2';
            } else if (['10', 'J', 'Q', 'K', 'A'].includes(rankPart) || (deckNo910 && rankPart === '8')) {
                cls = 'tag-high';
                hiLoTxt = '-1';
            }
            let suitHtml = '';
            if (suitPart) {
                const isRedSuit = suitPart.includes('\u2665') || suitPart.includes('\u2666') || suitPart.includes('R');
                suitHtml = `<span class="${isRedSuit ? 'card-suit-red' : 'card-suit-blk'}">${escHtml(suitPart)}</span>`;
            }
            const tip = `#${idx + 1}: ${raw} (Hi-Lo ${hiLoTxt})`;
            return `<span class="card-chip ${cls}" title="${escHtml(tip)}">${escHtml(rankPart)}${suitHtml}</span>`;
        }).join('');
        if (autoScroll && wasAtRightEnd) {
            el.scrollLeft = el.scrollWidth;
        }
    }

    function kellyLabel(f, mode) {
        if (mode === 'ramp') {
            if (f <= 0.05) return `Min-RoR (${f.toFixed(2)})`;
            if (Math.abs(f - 0.25) < 0.06) return `Balanced (${f.toFixed(2)})`;
            if (Math.abs(f - 0.5) < 0.06) return `Max-SCORE (${f.toFixed(2)})`;
            if (f >= 0.95) return `High-EV (${f.toFixed(2)})`;
            return `Ramp (${f.toFixed(2)})`;
        }
        if (mode === 'step') return 'Instant Max-EV Step';
        if (f <= 0.01) return 'Flat Min (0)';
        if (Math.abs(f - 0.25) < 0.01) return 'Quarter-Kelly (0.25)';
        if (Math.abs(f - 0.5) < 0.01) return 'Half-Kelly (0.50)';
        if (Math.abs(f - 1.0) < 0.01) return 'Full-Kelly (1.00)';
        return f.toFixed(2);
    }

    function setMode(mode) {
        activeMode = mode;
        document.querySelectorAll('.mode-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.mode === mode);
        });
    }

    function stepMode(delta) {
        const idx = MODE_ORDER.indexOf(activeMode);
        const cur = idx >= 0 ? idx : 0;
        const next = (cur + delta + MODE_ORDER.length) % MODE_ORDER.length;
        setMode(MODE_ORDER[next]);
    }

    function renderAutoFlowBtn() {
        if (!btnAutoFlow) return;
        btnAutoFlow.textContent = autoFlow ? 'Auto-Flow: ON (F)' : 'Auto-Flow: OFF (F)';
        btnAutoFlow.classList.toggle('on', autoFlow);
    }

    function toggleAutoFlow() {
        autoFlow = !autoFlow;
        localStorage.setItem('bj_autoflow', String(autoFlow));
        renderAutoFlowBtn();
    }

    function setSeatRowLocked(row, locked) {
        row.locked = !!locked;
        row.input.classList.toggle('bet-locked', row.locked);
        row.btnLock.textContent = row.locked ? 'Locked' : 'Lock';
        row.btnLock.classList.toggle('locked', row.locked);
    }

    function submitSeatOutcome(rowIdx, result) {
        const row = seatBetRows[rowIdx];
        if (!row) return;
        const amt = parseFloat(row.input.value);
        if (!isFinite(amt) || amt <= 0) {
            row.input.focus();
            row.input.select();
            return;
        }
        row.input.blur();
        setSeatRowLocked(row, false);
        pendingSyncBankroll = true;
        send({ type: 'round_outcome', result: result, amount: Math.round(amt * 100) / 100 });
        if (workflow === 'hand') setMode('SHARED');
    }

    function submitHotkeyOutcome(result) {
        // Settle first locked visible row (if any), else row 0
        let targetIdx = 0;
        for (let i = 0; i < seatBetRows.length; i++) {
            if (seatBetRows[i].visible && seatBetRows[i].locked) {
                targetIdx = i;
                break;
            }
        }
        submitSeatOutcome(targetIdx, result);
    }

    function ensureSeatBetRow(idx) {
        if (seatBetRows[idx]) return seatBetRows[idx];
        const wrap = document.createElement('div');
        wrap.className = 'settle-row';

        const lbl = document.createElement('span');
        lbl.className = 'seat-bar-label';
        lbl.textContent = 'Round Bet (€):';

        const inp = document.createElement('input');
        inp.type = 'number';
        inp.min = '0';
        inp.step = '0.5';
        inp.value = lastSuggestedSeatBet.toFixed(2);
        inp.className = 'bankroll-input round-bet-input';
        inp.title = 'Default = suggested per-seat bet. Edit, Lock, or 2× to lock until Win or Loss is clicked.';

        const btnLock = document.createElement('button');
        btnLock.type = 'button';
        btnLock.className = 'act-btn act-lock';
        btnLock.textContent = 'Lock';
        btnLock.title = 'Lock this seat bet so streamed cards don\'t overwrite it (click again to unlock)';

        const btnDbl = document.createElement('button');
        btnDbl.type = 'button';
        btnDbl.className = 'act-btn act-double-bet';
        btnDbl.textContent = '2×';
        btnDbl.title = 'Double this seat bet (2×) and lock it until Win or Loss is clicked';

        const btnTri = document.createElement('button');
        btnTri.type = 'button';
        btnTri.className = 'act-btn act-double-bet';
        btnTri.textContent = '3×';
        btnTri.style.display = powerMultActive ? '' : 'none';
        btnTri.title = 'Triple this seat bet (3× Power BJ) and lock it until Win or Loss is clicked';

        const btnQuad = document.createElement('button');
        btnQuad.type = 'button';
        btnQuad.className = 'act-btn act-double-bet';
        btnQuad.textContent = '4×';
        btnQuad.style.display = powerMultActive ? '' : 'none';
        btnQuad.title = 'Quadruple this seat bet (4× Power BJ) and lock it until Win or Loss is clicked';

        const btnWin = document.createElement('button');
        btnWin.type = 'button';
        btnWin.className = 'act-btn act-win';
        btnWin.textContent = idx === 0 ? 'Win (W)' : 'Win';
        btnWin.title = 'Add this seat bet to Bankroll and unlock next suggestion';

        const btnLoss = document.createElement('button');
        btnLoss.type = 'button';
        btnLoss.className = 'act-btn act-loss';
        btnLoss.textContent = idx === 0 ? 'Loss (L)' : 'Loss';
        btnLoss.title = 'Subtract this seat bet from Bankroll and unlock next suggestion';

        wrap.append(lbl, inp, btnLock, btnDbl, btnTri, btnQuad, btnWin, btnLoss);
        if (settleBar) settleBar.appendChild(wrap);

        const row = {
            idx,
            el: wrap,
            label: lbl,
            input: inp,
            btnLock,
            btnDouble: btnDbl,
            btnTriple: btnTri,
            btnQuad: btnQuad,
            btnWin,
            btnLoss,
            locked: false,
            visible: true
        };
        seatBetRows[idx] = row;

        inp.addEventListener('input', () => setSeatRowLocked(row, true));
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
        btnLock.addEventListener('click', () => {
            if (row.locked) {
                setSeatRowLocked(row, false);
                row.input.value = lastSuggestedSeatBet.toFixed(2);
            } else {
                setSeatRowLocked(row, true);
            }
        });
        const applyMult = (mult) => {
            const cur = parseFloat(row.input.value);
            const base = (isFinite(cur) && cur >= 0) ? cur : lastSuggestedSeatBet;
            row.input.value = (Math.round(base * mult * 100) / 100).toFixed(2);
            setSeatRowLocked(row, true);
        };
        btnDbl.addEventListener('click', () => applyMult(2));
        btnTri.addEventListener('click', () => applyMult(3));
        btnQuad.addEventListener('click', () => applyMult(4));
        btnWin.addEventListener('click', () => submitSeatOutcome(idx, 'win'));
        btnLoss.addEventListener('click', () => submitSeatOutcome(idx, 'loss'));

        return row;
    }

    function syncSeatBetRows(actSeats, recPerSeat, isInf) {
        if (!settleBar) return;
        lastSuggestedSeatBet = Math.round(Math.max(0, recPerSeat) * 100) / 100;

        // Preserve any row that is currently locked or actively focused so mid-hand drops never erase it
        let needed = Math.max(1, actSeats);
        for (let i = 0; i < seatBetRows.length; i++) {
            const r = seatBetRows[i];
            if (r && (r.locked || document.activeElement === r.input)) {
                needed = Math.max(needed, i + 1);
            }
        }
        needed = Math.min(7, needed);

        // Build per-row seat labels from active green seats (1st base -> 3rd base) in Classic mode
        const greenSeatNums = [];
        if (!isInf) {
            for (let s = 0; s < seats.length; s++) {
                if (seats[s] === 1) greenSeatNums.push(s + 1);
            }
        }

        for (let i = 0; i < needed; i++) {
            const row = ensureSeatBetRow(i);
            row.visible = true;
            row.el.style.display = 'flex';
            if (isInf) {
                row.label.textContent = 'Round Bet (€):';
            } else if (i < greenSeatNums.length) {
                row.label.textContent = `Seat ${greenSeatNums[i]} (€):`;
            } else if (needed === 1) {
                row.label.textContent = 'Seat 1 (€):';
            } else {
                row.label.textContent = `Seat ${i + 1} (€):`;
            }
            if (!row.locked && document.activeElement !== row.input) {
                row.input.value = lastSuggestedSeatBet.toFixed(2);
            }
        }
        for (let i = needed; i < seatBetRows.length; i++) {
            const row = seatBetRows[i];
            if (row) {
                row.visible = false;
                row.el.style.display = 'none';
            }
        }
    }

    function renderGridModeBtn() {
        if (!btnGridPreDeal) return;
        btnGridPreDeal.textContent = gridPreDeal ? 'Mode: Pre-Deal' : 'Mode: Post-Deal';
        btnGridPreDeal.classList.toggle('predeal', gridPreDeal);
    }

    function renderSeatButtons() {
        document.querySelectorAll('.seat-btn').forEach(btn => {
            const seatNum = parseInt(btn.dataset.seat, 10);
            const state = seats[seatNum - 1] || 0;
            btn.classList.toggle('seat-player', state === 1);
            btn.classList.toggle('seat-other', state === 2);
        });
    }

    function sendSeats() {
        const s = seats.join('');
        localStorage.setItem('bj_seats', s);
        renderSeatButtons();
        send({ type: 'seats', state: s });
    }

    function setWorkflow(wf) {
        workflow = (wf === 'hand') ? 'hand' : 'stream';
        localStorage.setItem('bj_workflow', workflow);
        document.body.classList.toggle('wf-stream', workflow === 'stream');
        document.body.classList.toggle('wf-hand', workflow === 'hand');
        document.querySelectorAll('.wf-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.wf === workflow);
        });
        if (workflow === 'stream') {
            if (panelGrid && panelDeck) panelGrid.appendChild(panelDeck);
        } else {
            mainGrid.insertBefore(panelDeck, panelSideKelly);
        }
        requestAnimationFrame(resizeCanvas);
    }

    function setPinnedCol(col) {
        pinnedCol = col;
        holeManualCol = undefined;
        if (lastGridData) renderGrid(lastGridData);
        if (lastDealerHoleData) renderDealerHoleForecast(lastDealerHoleData, lastRulesData);
        if (pinnedCol === null) {
            gridCellInfo.textContent = 'Click dealer column (2–A) to highlight';
        } else {
            gridCellInfo.textContent = `Locked column: Dealer ${DEALER_COLS[pinnedCol]} (Esc to clear)`;
        }
    }

    function renderGridTable(tableEl, rows) {
        if (!tableEl || !Array.isArray(rows)) return;
        let html = '<thead><tr><th></th>';
        for (let c = 0; c < 10; c++) {
            const pCls = (pinnedCol === c) ? ' col-pinned' : '';
            html += `<th class="col-hdr${pCls}" data-col="${c}">${DEALER_COLS[c]}</th>`;
        }
        html += '</tr></thead><tbody>';
        for (const row of rows) {
            html += `<tr><th class="row-hdr">${row.l}</th>`;
            for (let c = 0; c < 10; c++) {
                const cell = row.c[c];
                const isNa = (cell.a === '—');
                const gcCls = isNa ? 'gc-na' : `gc-${cell.a}`;
                const devCls = (!isNa && cell.d) ? (cell.ra ? ' is-dev is-ra' : ' is-dev') : '';
                const pinCls = (pinnedCol === c) ? ' col-pinned' : (pinnedCol !== null ? ' col-dim' : '');
                const label = cell.a + ((!isNa && cell.d) ? '*' : '');
                const hsStr = (!isNa && cell.hs !== null && cell.hs !== undefined && isFinite(cell.hs))
                    ? ` | Δ(S-H): ${cell.hs >= 0 ? '+' : ''}${(cell.hs * 100).toFixed(2)}%`
                    : '';
                const gainStr = (!isNa && cell.d) ? ` | Basic: ${cell.b} (+${(cell.g * 100).toFixed(2)}% ${cell.ra ? 'CE' : 'EV'})` : '';
                const noteStr = cell.n ? ` — ${cell.n}` : '';
                const ncParts = [];
                if (!isNa && isFinite(cell.nb) && isFinite(cell.np) && (cell.nb > 0 || cell.np > 0)) {
                    ncParts.push(`Next: Bust ${(cell.nb * 100).toFixed(1)}% (${fmtDeltaPlain(cell.nbd || 0, 1)}), Pat ${(cell.np * 100).toFixed(1)}% (${fmtDeltaPlain(cell.npd || 0, 1)})`);
                }
                if (!isNa && isFinite(cell.dhp) && isFinite(cell.db) && (cell.dhp > 0 || cell.db > 0)) {
                    const p22S = (lastRulesData && lastRulesData.dealerPush22 && isFinite(cell.dp22))
                        ? `, P22 ${(cell.dp22 * 100).toFixed(1)}%` : '';
                    ncParts.push(`D2 Pat ${(cell.dhp * 100).toFixed(1)}%, Dlr Bust ${(cell.db * 100).toFixed(1)}%${p22S}`);
                }
                const ncStr = ncParts.length ? ` | ${ncParts.join(' · ')}` : '';
                const tip = isNa
                    ? `${row.l} vs ${DEALER_COLS[c]} — Not present in 44-card shoe (no 9s/10s)`
                    : `${row.l} vs ${DEALER_COLS[c]} → ${cell.a} (EV ${cell.ev.toFixed(4)}${hsStr}${gainStr})${noteStr}${ncStr}`;
                html += `<td class="cell ${gcCls}${devCls}${pinCls}" data-col="${c}" data-tip="${escHtml(tip)}" title="${escHtml(tip)}">${label}</td>`;
            }
            html += '</tr>';
        }
        html += '</tbody>';
        tableEl.innerHTML = html;

        tableEl.querySelectorAll('th.col-hdr').forEach(th => {
            th.addEventListener('click', () => {
                const c = parseInt(th.dataset.col, 10);
                setPinnedCol(pinnedCol === c ? null : c);
            });
        });
        tableEl.querySelectorAll('td.cell').forEach(td => {
            td.addEventListener('mouseenter', () => {
                gridCellInfo.textContent = td.dataset.tip;
            });
        });
    }

    function renderActiveDevs(devs) {
        if (!activeDevsBox) return;
        if (!Array.isArray(devs) || devs.length === 0) {
            activeDevsBox.style.display = 'none';
            activeDevsBox.innerHTML = '';
            return;
        }
        const limit = activeDevsExpanded ? devs.length : 12;
        const shown = devs.slice(0, limit);
        const chips = shown.map((d) => {
            const cat = d.cat || '';
            let cls = 'dev-chip';
            if (cat === 'ins' || d.hand === 'INS' || String(d.hand || '').startsWith('INS(')) {
                cls = 'dev-chip dev-ins';
            } else if (d.ra || cat === 'ra') {
                cls = 'dev-chip dev-ra';
            } else if (cat === 'charlie') {
                cls = 'dev-chip dev-charlie';
            } else if (cat === 'free_hand') {
                cls = 'dev-chip dev-free';
            } else if (cat === 'bonus21') {
                cls = 'dev-chip dev-bonus21';
            } else if (cat === 'cd_split') {
                cls = 'dev-chip dev-cd';
            }
            const gainTxt = `+${(d.gain * 100).toFixed(2)}%`;
            const baseTip = d.note || `${d.hand} vs ${d.dealer}: ${d.basic} → ${d.cd}`;
            const drv = [];
            if (isFinite(d.nb) && isFinite(d.np) && (d.nb > 0 || d.np > 0)) {
                drv.push(`Next Bust ${(d.nb * 100).toFixed(1)}% (${fmtDeltaPlain(d.nbd || 0, 1)}), Pat ${(d.np * 100).toFixed(1)}% (${fmtDeltaPlain(d.npd || 0, 1)})`);
            }
            if (isFinite(d.dhp) && isFinite(d.db) && (d.dhp > 0 || d.db > 0)) {
                const p22S = (lastRulesData && lastRulesData.dealerPush22 && isFinite(d.dp22))
                    ? `, P22 ${(d.dp22 * 100).toFixed(1)}%` : '';
                drv.push(`D2 Pat ${(d.dhp * 100).toFixed(1)}%, Dlr Bust ${(d.db * 100).toFixed(1)}%${p22S}`);
            }
            const tip = drv.length ? `${baseTip} | ${drv.join(' · ')}` : baseTip;
            return `<span class="${cls}" title="${escHtml(tip)}"><strong>${escHtml(d.hand)}v${escHtml(d.dealer)}</strong> ${escHtml(d.basic)}→<b>${escHtml(d.cd)}</b> <em>${gainTxt}</em></span>`;
        }).join('');
        let toggleHtml = '';
        if (devs.length > 12) {
            toggleHtml = activeDevsExpanded
                ? `<button type="button" class="dev-more" id="btnToggleDevs">Show less</button>`
                : `<button type="button" class="dev-more" id="btnToggleDevs">+${devs.length - shown.length} more</button>`;
        }
        activeDevsBox.style.display = 'flex';
        activeDevsBox.innerHTML = `<span class="dev-title">Active (${devs.length}):</span>${chips}${toggleHtml}`;
        const btnToggle = $('btnToggleDevs');
        if (btnToggle) {
            btnToggle.addEventListener('click', () => {
                activeDevsExpanded = !activeDevsExpanded;
                if (lastGridData) renderActiveDevs(lastGridData.activeDeviations);
            });
        }
    }

    function renderGrid(grid) {
        if (!grid) return;
        lastGridData = grid;
        gridPreDeal = !!grid.preDeal;
        renderGridModeBtn();

        const bjPct = (grid.dealerBjProb * 100).toFixed(2);
        const tens = typeof grid.insuranceTens === 'number' ? grid.insuranceTens : 0;
        const denom = typeof grid.insuranceDenom === 'number' ? grid.insuranceDenom : 0;
        const margin = typeof grid.insuranceMargin === 'number' ? grid.insuranceMargin : 0;
        const ratioTxt = denom > 0 ? `${tens}/${denom} · ${bjPct}%` : `${bjPct}%`;
        const marginTxt = margin > 0 ? `+${margin}` : String(margin);
        const condSplit = !!(grid.preDeal && grid.insCondSplit);

        if (grid.takeInsurance) {
            gridInsurance.className = 'grid-ins pos';
            const skipTag = condSplit ? ((grid.insEv1Ten <= 0) ? ' · 1T+:NO' : ' · 2T:NO') : '';
            gridInsurance.textContent = `INS vs A: TAKE +EV (${fmtPct(grid.insuranceEv, 2)} | ${ratioTxt}${skipTag})`;
        } else if (grid.evenMoneyRaOverride) {
            gridInsurance.className = 'grid-ins ra-em';
            gridInsurance.textContent = `INS: NO · EVEN$ [RA] (${fmtPct(grid.insuranceEv, 2)} | ${ratioTxt})`;
        } else if (condSplit && grid.insEv0Tens > 0) {
            gridInsurance.className = 'grid-ins ra-em';
            const tag0 = (grid.insEv1Ten > 0) ? '0-1T:TAKE' : '0T:TAKE';
            gridInsurance.textContent = `INS vs A: ${tag0} / 2T:NO (${fmtPct(grid.insuranceEv, 2)} | ${ratioTxt})`;
        } else {
            gridInsurance.className = 'grid-ins neg';
            gridInsurance.textContent = `INS vs A: NO (${fmtPct(grid.insuranceEv, 2)} | ${ratioTxt})`;
        }

        const condTip = grid.preDeal
            ? ` | If your 2c hold 0T: ${fmtPct(grid.insEv0Tens, 2)}, 1T: ${fmtPct(grid.insEv1Ten, 2)}, 2T: ${fmtPct(grid.insEv2Tens, 2)}`
            : '';
        gridInsurance.title = `Exact Dealer BJ prob: ${ratioTxt} | 3×10s − N = ${marginTxt} (>0 is +EV)${condTip}`;

        const insDevCount = (grid.takeInsurance || grid.evenMoneyRaOverride || (condSplit && grid.insEv0Tens > 0)) ? 1 : 0;
        const totalDevs = grid.deviationCount + insDevCount;
        gridDevCount.className = 'grid-dev-count' + (totalDevs > 0 ? ' has-dev' : '');
        gridDevCount.textContent = `CD Deviations: ${totalDevs}`;

        renderActiveDevs(grid.activeDeviations);
        renderGridTable(tblHard, grid.hard);
        renderGridTable(tblSoft, grid.soft);
        renderGridTable(tblPairs, grid.pairs);

        if (charlieGridBlock && tblCharlie) {
            if (Array.isArray(grid.charlie) && grid.charlie.length > 0) {
                charlieGridBlock.style.display = 'block';
                renderGridTable(tblCharlie, grid.charlie);
            } else {
                charlieGridBlock.style.display = 'none';
                tblCharlie.innerHTML = '';
            }
        }
        if (freeHandGridBlock && tblFreeHand) {
            if (Array.isArray(grid.freeHand) && grid.freeHand.length > 0) {
                freeHandGridBlock.style.display = 'block';
                renderGridTable(tblFreeHand, grid.freeHand);
            } else {
                freeHandGridBlock.style.display = 'none';
                tblFreeHand.innerHTML = '';
            }
        }
        if (bonus21GridBlock && tblBonus21) {
            if (Array.isArray(grid.bonus21) && grid.bonus21.length > 0) {
                bonus21GridBlock.style.display = 'block';
                renderGridTable(tblBonus21, grid.bonus21);
            } else {
                bonus21GridBlock.style.display = 'none';
                tblBonus21.innerHTML = '';
            }
        }
    }

    // --- Main render ---
    function render(t) {
        // Top stats
        rcDisplay.textContent = (t.rc > 0 ? '+' : '') + t.rc;
        rcDisplay.style.color = t.rc > 0 ? 'var(--green)' : (t.rc < 0 ? 'var(--red)' : 'var(--text)');

        const ftc = t.flooredTc;
        tcDisplay.innerHTML = `${ftc > 0 ? '+' : ''}${ftc} <span class="stat-sub">(${fmt(t.tc, 2)})</span>`;
        tcDisplay.style.color = t.tc > 0 ? 'var(--green)' : (t.tc < 0 ? 'var(--red)' : 'var(--text)');

        decksDisplay.textContent = fmt(t.decksRemaining, 2);
        if (penPlayedDisplay) {
            penPlayedDisplay.textContent = `${fmt(t.penetrationPlayed, 1)}% dealt`;
        }
        cardsDisplay.textContent = t.totalRemaining;
        densityDisplay.textContent = `10s: ${fmt(t.tenDensity, 1)}% · As: ${fmt(t.aceDensity, 1)}%`;

        const pr = t.preRound || {};
        const sbTop = t.sideBets || {};
        const spPolicy = t.skipPolicy || 'playall';
        const bMode = t.bettingMode || 'kelly';
        currentBettingMode = bMode;

        shoeEdgeDisplay.textContent = fmtPct(pr.edge, 2);
        shoeEdgeDisplay.style.color = (pr.edge > 0) ? 'var(--green)' : 'var(--red)';

        if (signalBoxLabel) {
            signalBoxLabel.textContent = spPolicy === '1in2' ? '1-in-2 Signal'
                : (spPolicy === '1in3' ? '1-in-3 Signal'
                : (spPolicy === 'wongin' ? 'Wong-In Signal' : 'Play-All Signal'));
        }

        const isLeave = !!pr.wongOut;
        const isSnipe = !!pr.bustItOverrideSkip && !isLeave;
        const isSkip = !!pr.shouldSkip;
        const isMust = !!pr.mustPlayAntiKick;
        const isPos = !!pr.wongIn && !isLeave;
        const bustRec = isFinite(pr.bustItRecBet) ? pr.bustItRecBet : 0;
        const dynActive = !!pr.dynamicSpreadActive;

        if (wongThreshSub) {
            if (isFinite(t.wongOutEdge) && t.wongOutEdge > -0.20 && isFinite(pr.effectiveWongOutEdge)) {
                wongThreshSub.style.display = 'block';
                wongThreshSub.textContent = `Exit ≤ ${fmtPct(pr.effectiveWongOutEdge, 2)} (${t.wongOutAdaptive ? 'Adaptive' : 'Fixed'})`;
                wongThreshSub.style.color = isLeave ? 'var(--red)' : 'var(--muted)';
            } else {
                wongThreshSub.style.display = 'none';
            }
        }

        wongDisplay.textContent = pr.betSignal || '—';
        wongBox.classList.toggle('wong-in', isPos);
        wongBox.classList.toggle('wong-snipe', isSnipe);
        wongBox.classList.toggle('wong-skip', isSkip);
        wongBox.classList.toggle('wong-must', isMust);
        wongBox.classList.toggle('wong-leave', isLeave);
        wongBox.classList.toggle('wong-out', !isPos && !isSnipe && !isSkip && !isMust && !isLeave);

        const actSeats = Math.max(1, pr.activePlayerSeats || 1);
        const othSeats = pr.activeOtherSeats || 0;
        const recPerSeat = isFinite(pr.recommendedBetPerSeat) ? pr.recommendedBetPerSeat
            : (isFinite(pr.recommendedBet) ? pr.recommendedBet : 0);
        const recTotal = isFinite(pr.recommendedTotalBet) ? pr.recommendedTotalBet : (actSeats * recPerSeat);
        const recU = isFinite(pr.recommendedUnits) ? pr.recommendedUnits : 1;

        // Sync 7-Seat state before building per-seat Round Bet rows so labels match live green seats
        const isInfNow = !!(t.rules && t.rules.preset !== 'classic');
        lastRulesData = t.rules || lastRulesData;
        deckNo910 = !!(t.rules && t.rules.noNinesAndTens);
        deckNo10 = !!(t.rules && t.rules.noTens);
        powerMultActive = !!(t.rules && t.rules.tripleQuadruple);
        if (Array.isArray(t.seats) && t.seats.length === 7) {
            seats = t.seats.map(v => (v === 1 ? 1 : (v === 2 ? 2 : 0)));
            renderSeatButtons();
        }
        // Per-seat Round Bet rows (each defaults to suggested per-seat bet; locks independently until Win/Loss)
        syncSeatBetRows(actSeats, recPerSeat, isInfNow);
        seatBetRows.forEach(r => {
            if (!r) return;
            if (r.btnTriple) r.btnTriple.style.display = powerMultActive ? '' : 'none';
            if (r.btnQuad) r.btnQuad.style.display = powerMultActive ? '' : 'none';
        });
        if (pendingSyncBankroll && isFinite(t.bankroll)) {
            localStorage.setItem('bj_bankroll', String(Math.round(t.bankroll * 100) / 100));
            pendingSyncBankroll = false;
        }

        if (signalBetSub) {
            if (isLeave) {
                const effWoTxt = isFinite(pr.effectiveWongOutEdge) ? ` ≤ ${fmtPct(pr.effectiveWongOutEdge, 2)}` : '';
                signalBetSub.textContent = `Cold shoe (${fmtPct(pr.edge, 2)}${effWoTxt}) → switch!`;
            } else if (isSnipe) {
                const netEv = isFinite(pr.combinedRoundEv) ? pr.combinedRoundEv : 0;
                signalBetSub.textContent = `€${recPerSeat.toFixed(2)} + €${bustRec.toFixed(2)} Bust It (Net +€${netEv.toFixed(2)} · Z)`;
            } else if (isSkip) {
                if (sbTop.overrideSkip && sbTop.anyRecommended) {
                    const sbTot = isFinite(sbTop.totalRecommendedBet) ? sbTop.totalRecommendedBet : 0;
                    const netEv = isFinite(sbTop.combinedRoundEv) ? sbTop.combinedRoundEv : 0;
                    signalBetSub.textContent = `OR SNIPE ${fmtStakeEur(sbTot)} SB + ${fmtStakeEur(t.minBet || 1)} min (Net +€${netEv.toFixed(2)})`;
                } else {
                    const maxSk = pr.maxConsecSkips || 1;
                    const curSk = pr.consecSkips || 0;
                    signalBetSub.textContent = spPolicy === 'wongin'
                        ? '€0.00 (wait for +EV)'
                        : `€0.00 (skip ${curSk + 1}/${maxSk} — press X)`;
                }
            } else if (isMust) {
                signalBetSub.textContent = bustRec > 0
                    ? `€${recPerSeat.toFixed(2)} + €${bustRec.toFixed(2)} Bust It (press Z)`
                    : `€${recPerSeat.toFixed(2)} (anti-kick — press Z)`;
            } else if (actSeats > 1) {
                const dynTag = dynActive ? '1→' : '';
                signalBetSub.textContent = `${dynTag}${actSeats}× €${recPerSeat.toFixed(2)} = €${recTotal.toFixed(2)} (${recU.toFixed(1)}x/s)`;
            } else if (bustRec > 0) {
                signalBetSub.textContent = `€${recPerSeat.toFixed(2)} + €${bustRec.toFixed(2)} Bust It`;
            } else {
                signalBetSub.textContent = `€${recPerSeat.toFixed(2)} (${recU.toFixed(1)}x min)`;
            }
        }

        // Anti-Kick Skip Tracker Bar (shown for 1-in-2 and 1-in-3 policies)
        if (skipBar) {
            const showSkipBar = (spPolicy === '1in2' || spPolicy === '1in3');
            skipBar.style.display = showSkipBar ? 'flex' : 'none';
            if (showSkipBar) {
                const maxSk = pr.maxConsecSkips || 1;
                const curSk = pr.consecSkips || 0;
                if (isLeave) {
                    skipStatusBadge.className = 'skip-badge sk-leave';
                    skipStatusBadge.textContent = `LEAVE TABLE (${fmtPct(pr.edge, 2)})`;
                    skipBarHint.textContent = 'Shoe below Wong-Out threshold — hop to fresh table & Reset Shoe.';
                } else if (isSnipe) {
                    skipStatusBadge.className = 'skip-badge';
                    skipStatusBadge.textContent = `SNIPE BUST IT (${curSk}/${maxSk})`;
                    skipBarHint.textContent = `Net +EV Bust It override → BET €${recPerSeat.toFixed(2)} + €${bustRec.toFixed(2)} Bust It, then press Z (resets skip!).`;
                } else if (curSk >= maxSk) {
                    skipStatusBadge.className = 'skip-badge sk-must';
                    skipStatusBadge.textContent = `MUST PLAY NEXT (${curSk}/${maxSk})`;
                    skipBarHint.textContent = isPos
                        ? `Edge ${fmtPct(pr.edge, 2)} → BET €${recPerSeat.toFixed(2)}, then press Z (Played).`
                        : `Anti-kick active → BET €${recPerSeat.toFixed(2)} min, then press Z (Played).`;
                } else {
                    skipStatusBadge.className = 'skip-badge';
                    skipStatusBadge.textContent = `Skip Ready (${curSk}/${maxSk})`;
                    skipBarHint.textContent = isPos
                        ? `Edge ${fmtPct(pr.edge, 2)} → BET €${recPerSeat.toFixed(2)}, then press Z (Played).`
                        : `Edge ${fmtPct(pr.edge, 2)} → SKIP (€0), then press X (Skipped).`;
                }
            }
        }

        // Split hands tabs & Auto-Flow transitions
        const sp = t.split || {};
        lastSplitState = {
            active: !!sp.active,
            activeIdx: sp.activeIdx || 0,
            count: Array.isArray(sp.hands) ? sp.hands.length : 0
        };

        const sharedCount = typeof t.sharedCount === 'number' ? t.sharedCount : 0;
        const myHitCount = typeof t.myHitCount === 'number' ? t.myHitCount : 0;
        const dealerUpNow = t.dealerUp || '';

        if (autoFlow) {
            if (activeMode === 'SHARED' && sharedCount >= 2 && prevSharedCount < 2) {
                setMode(dealerUpNow ? 'MY_HIT' : 'DEALER');
            } else if (activeMode === 'DEALER' && dealerUpNow !== '' && prevDealerUp === '') {
                setMode('MY_HIT');
            } else if (sharedCount < 2 && prevSharedCount >= 2 &&
                       (activeMode === 'DEALER' || (activeMode === 'MY_HIT' && myHitCount === 0 && !sp.active))) {
                setMode('SHARED');
            } else if (dealerUpNow === '' && prevDealerUp !== '' &&
                       activeMode === 'MY_HIT' && myHitCount === 0 && !sp.active && sharedCount >= 2) {
                setMode('DEALER');
            }
        }
        prevSharedCount = sharedCount;
        prevDealerUp = dealerUpNow;

        btnSplitHand.disabled = !sp.canSplit;
        if (sp.active && Array.isArray(sp.hands) && sp.hands.length > 0) {
            splitTabs.style.display = 'flex';
            splitTabs.innerHTML = sp.hands.map((h, i) =>
                `<button class="split-tab ${i === sp.activeIdx ? 'active' : ''}" data-idx="${i}">
                    H${i + 1}${h.free ? ' ★FREE' : ''}: ${h.cards} (${h.soft ? 'S' : ''}${h.total})
                </button>`
            ).join('');
            splitTabs.querySelectorAll('.split-tab').forEach(btn => {
                btn.addEventListener('click', () => {
                    send({ type: 'split_select', index: parseInt(btn.dataset.idx, 10) });
                });
            });
        } else {
            splitTabs.style.display = 'none';
            splitTabs.innerHTML = '';
        }

        // Hand & Optimal Move
        const evObj = t.ev || {};
        const freeTag = evObj.isFreeHand ? ' · FREE BET' : '';
        playerHandEl.textContent = t.playerHand || '—';
        dealerUpEl.textContent = t.dealerUp || '—';
        if (t.handTotal > 0) {
            if (t.handTotal > 21) {
                handTotalBadge.textContent = `BUST (${t.handTotal})${freeTag}`;
            } else if (!sp.active && t.handTotal === 21 && t.playerHand && t.playerHand.split('+').length === 2) {
                handTotalBadge.textContent = 'BLACKJACK';
            } else {
                handTotalBadge.textContent = `${t.handSoft ? 'Soft' : 'Hard'} ${t.handTotal}${freeTag}`;
            }
        } else {
            handTotalBadge.textContent = '';
        }

        let moveText = t.best || '—';
        let moveClass = 'optimal-move';
        if (t.handTotal > 21) {
            moveText = 'BUST';
            moveClass += ' mv-bust';
        } else if (moveText === 'None') {
            moveText = (t.playerHand && !t.dealerUp) ? 'WAIT DEALER' : (t.playerHand ? 'WAIT CARD' : '—');
        } else if (moveText === 'Stand') {
            moveClass += ' mv-stand';
        } else if (moveText === 'Quadruple') {
            moveText = 'QUADRUPLE (4×)';
            moveClass += ' mv-double';
        } else if (moveText === 'Triple') {
            moveText = 'TRIPLE (3×)';
            moveClass += ' mv-double';
        } else if (moveText === 'Double') {
            moveText = evObj.isFreeDouble ? 'FREE DOUBLE' : (powerMultActive ? 'DOUBLE (2×)' : 'DOUBLE');
            moveClass += ' mv-double';
        } else if (moveText === 'Split') {
            moveText = evObj.isFreeSplit ? 'FREE SPLIT' : 'SPLIT';
            moveClass += ' mv-double';
        } else if (moveText === 'Surrender') {
            moveClass += ' mv-surrender';
        }
        optimalMoveEl.textContent = moveText.toUpperCase();
        optimalMoveEl.className = moveClass;

        // Deviation banner
        if (t.isDeviation && t.deviationNote) {
            deviationBanner.style.display = 'block';
            deviationBanner.className = 'alert-banner ' + (t.isRiskAverseDeviation ? 'ra' : 'dev');
            const metric = t.isRiskAverseDeviation ? 'CE' : 'EV';
            deviationBanner.textContent = `${t.deviationNote} (${fmtPct(t.deviationGain, 2)} ${metric})`;
        } else if (t.deviationNote) {
            deviationBanner.style.display = 'block';
            deviationBanner.className = 'alert-banner ra';
            deviationBanner.textContent = t.deviationNote;
        } else {
            deviationBanner.style.display = 'none';
        }

        // Insurance / Even Money banner
        const ins = t.insurance || {};
        if (ins.available) {
            insuranceBanner.style.display = 'block';
            const bjPct = (ins.dealerBjProb * 100).toFixed(2);
            if (ins.evenMoneyAvailable) {
                insuranceBanner.className = 'alert-banner ' + (ins.takeEvenMoney ? 'pos' : 'neg');
                const raTag = (ins.takeEvenMoney && !ins.evPositive) ? ' [RA]' : '';
                insuranceBanner.textContent = ins.takeEvenMoney
                    ? `TAKE EVEN MONEY${raTag} (Dealer BJ ${bjPct}% | Ins EV ${fmtPct(ins.ev, 2)})`
                    : `DECLINE EVEN MONEY (Dealer BJ ${bjPct}% | Ins EV ${fmtPct(ins.ev, 2)})`;
            } else {
                insuranceBanner.className = 'alert-banner ' + (ins.take ? 'pos' : 'neg');
                const raTag = (ins.take && !ins.evPositive) ? ' [RA]' : '';
                insuranceBanner.textContent = ins.take
                    ? `TAKE INSURANCE${raTag} (Dealer BJ ${bjPct}% | EV ${fmtPct(ins.ev, 2)})`
                    : `NO INSURANCE (Dealer BJ ${bjPct}% | EV ${fmtPct(ins.ev, 2)})`;
            }
        } else {
            insuranceBanner.style.display = 'none';
        }

        charlieBanner.classList.toggle('show', !!t.charlie);
        if (bonus21Banner) {
            if (evObj.bonus21Active && t.playerHand && t.dealerUp && t.handTotal <= 21) {
                bonus21Banner.style.display = 'block';
                const superLive = (t.dealerUp === '7' && !sp.active && t.playerHand === '7+7');
                bonus21Banner.textContent = superLive
                    ? '★ SUPER BONUS 21 LIVE: Draw 7 for 50:1 (Undoubled & Unsplit!)'
                    : '★ BONUS 21 ACTIVE: 5c 2:1 · 6c 3:1 · 7c+ 4:1 · 6-7-8 / 7-7-7 (Doubling voids Bonus 21)';
            } else {
                bonus21Banner.style.display = 'none';
            }
        }

        // EV table
        const showMultRows = powerMultActive || isFinite(evObj.triple) || isFinite(evObj.quadruple);
        if (rowTriple) rowTriple.style.display = showMultRows ? '' : 'none';
        if (rowQuadruple) rowQuadruple.style.display = showMultRows ? '' : 'none';
        if (lblDouble) {
            lblDouble.textContent = evObj.isFreeDouble ? 'Free Double' : (showMultRows ? 'Double (2×)' : 'Double');
        }
        if (lblSplit) {
            lblSplit.textContent = evObj.isFreeSplit ? 'Free Split' : 'Split';
        }
        setEv(evHit, evObj.hit);
        setEv(evStand, evObj.stand);
        setEv(evDouble, evObj.double);
        if (evTriple) setEv(evTriple, evObj.triple);
        if (evQuadruple) setEv(evQuadruple, evObj.quadruple);
        setEv(evSplit, evObj.split);
        setEv(evSurrender, evObj.surrender);
        [rowHit, rowStand, rowDouble, rowTriple, rowQuadruple, rowSplit, rowSurrender].forEach(r => {
            if (r) r.classList.remove('best-row');
        });
        const bestMap = {
            Hit: rowHit, Stand: rowStand, Double: rowDouble,
            Triple: rowTriple, Quadruple: rowQuadruple,
            Split: rowSplit, Surrender: rowSurrender
        };
        if (bestMap[t.best]) bestMap[t.best].classList.add('best-row');
        basicRef.textContent = `Exact Fresh-Shoe Basic Strategy: ${t.basicStrategy || '—'}`;
        renderExactHoleBox(t);

        // Deck chart & 52-card suit composition matrix
        if (Array.isArray(t.deck)) {
            deckData = LABELS.map((_, i) => t.deck[i] || 0);
            deckDecksCount = t.decks || deckDecksCount || 8;
            lastDeckSuitsInfo = t.suits || null;
            deckRankSuits = (t.suits && Array.isArray(t.suits.rankRemaining) && t.suits.rankRemaining.length === LABELS.length)
                ? t.suits.rankRemaining : null;
            deckRankExact = (t.suits && Array.isArray(t.suits.rankExact) && t.suits.rankExact.length === LABELS.length)
                ? t.suits.rankExact : null;
            renderDeckComposition();
        }

        // Betting / Non-Kelly Ramp & Anti-Kick section
        const pa = t.playAll || {};

        if (bettingModeSelect && bMode) bettingModeSelect.value = bMode;
        if (skipPolicySelect && spPolicy) skipPolicySelect.value = spPolicy;
        if (wongOutSelect && isFinite(t.wongOutEdge)) {
            const woKey = wongOutOptionValue(t.wongOutEdge, !!t.wongOutAdaptive);
            if ([...wongOutSelect.options].some(o => o.value === woKey)) {
                wongOutSelect.value = woKey;
            }
        }
        if (dynamicSpreadSelect && isFinite(t.dynamicSpreadMax)) {
            const dVal = String(t.dynamicSpreadMax);
            if ([...dynamicSpreadSelect.options].some(o => o.value === dVal)) {
                dynamicSpreadSelect.value = dVal;
            }
        }
        if (chkCombineBustIt) {
            chkCombineBustIt.checked = !!t.combineBustIt;
        }
        if (chipStepSelect && isFinite(t.chipStep)) {
            const csVal = t.chipStep === 0 ? '0' : (t.chipStep === 0.5 ? '0.5' : String(Math.round(t.chipStep)));
            if ([...chipStepSelect.options].some(o => o.value === csVal)) {
                chipStepSelect.value = csVal;
            }
        }

        if (sliderTitleLabel) {
            sliderTitleLabel.textContent = bMode === 'ramp' ? 'Ramp target'
                : (bMode === 'step' ? 'Step mode' : 'Risk appetite');
        }
        kellySlider.disabled = (bMode === 'step');
        kellySlider.value = t.kellyFraction;
        kellyFracLabel.textContent = kellyLabel(t.kellyFraction, bMode);
        chkRiskAverse.checked = !!t.riskAverse;
        if (document.activeElement !== bankrollInput && isFinite(t.bankroll)) {
            bankrollInput.value = Math.round(t.bankroll * 100) / 100;
        }
        if (document.activeElement !== minBetInput && isFinite(t.minBet)) {
            minBetInput.value = Math.round(t.minBet * 100) / 100;
        }
        if (document.activeElement !== maxBetInput && isFinite(t.maxBet)) {
            maxBetInput.value = Math.round(t.maxBet * 100) / 100;
        }
        if (penetrationSelect && isFinite(t.penetration)) {
            const pStr = t.penetration.toFixed(2);
            if ([...penetrationSelect.options].some(o => o.value === pStr)) {
                penetrationSelect.value = pStr;
            }
        }

        const rawKellyPct = (pr.kellyBetUnits || 0) * 100;
        if (recBetLabel) {
            recBetLabel.textContent = bMode === 'kelly' ? 'Kelly Bet' : (bMode === 'ramp' ? 'Optimal Ramp Bet' : 'Step Bet');
        }
        if (isLeave) {
            kellyBetDisplay.textContent = '€0.00 (LEAVE TABLE)';
            kellyBetDisplay.style.color = 'var(--red)';
        } else if (isSnipe) {
            kellyBetDisplay.textContent = `€${recPerSeat.toFixed(2)} + €${bustRec.toFixed(2)} Bust It (SNIPE)`;
            kellyBetDisplay.style.color = 'var(--purple)';
        } else if (isSkip) {
            kellyBetDisplay.textContent = '€0.00 (SKIP HAND)';
            kellyBetDisplay.style.color = 'var(--accent)';
        } else if (actSeats > 1) {
            const dynTag = dynActive ? '1→' : '';
            kellyBetDisplay.textContent = isPos
                ? `${dynTag}${actSeats}× €${recPerSeat.toFixed(2)} = €${recTotal.toFixed(2)}`
                : `${actSeats}× €${recPerSeat.toFixed(2)} = €${recTotal.toFixed(2)} (min)`;
            kellyBetDisplay.style.color = isPos ? 'var(--green)' : (isMust ? 'var(--orange)' : 'var(--muted)');
        } else {
            if (isPos) {
                kellyBetDisplay.textContent = bMode === 'kelly'
                    ? `€${recPerSeat.toFixed(2)} (${recU.toFixed(1)}x | K ${rawKellyPct.toFixed(2)}%)`
                    : `€${recPerSeat.toFixed(2)} (${recU.toFixed(1)}x spread)`;
                kellyBetDisplay.style.color = 'var(--green)';
            } else {
                kellyBetDisplay.textContent = isMust
                    ? `€${recPerSeat.toFixed(2)} (MUST PLAY)`
                    : `€${recPerSeat.toFixed(2)} (1.0x min)`;
                kellyBetDisplay.style.color = isMust ? 'var(--orange)' : 'var(--muted)';
            }
        }

        if (bustItCombinedRow && bustItCombinedDisplay) {
            if (bustRec > 0) {
                bustItCombinedRow.style.display = 'flex';
                const cEv = isFinite(pr.combinedRoundEv) ? pr.combinedRoundEv : 0;
                const cSd = Math.sqrt(Math.max(0, isFinite(pr.combinedRoundVar) ? pr.combinedRoundVar : 0));
                bustItCombinedDisplay.textContent = `€${bustRec.toFixed(2)} · Net ${cEv >= 0 ? '+' : ''}€${cEv.toFixed(2)} (SD €${cSd.toFixed(2)})`;
                bustItCombinedDisplay.style.color = cEv >= 0 ? 'var(--green)' : 'var(--orange)';
            } else {
                bustItCombinedRow.style.display = 'none';
            }
        }

        if (rampSummaryDisplay) {
            if (pa.rampSummary && bMode !== 'kelly') {
                rampSummaryDisplay.style.display = 'block';
                rampSummaryDisplay.textContent = pa.rampSummary;
            } else {
                rampSummaryDisplay.style.display = 'none';
            }
        }

        if (seatPaceDisplay) {
            const rho = isFinite(pr.multiHandCorr) ? pr.multiHandCorr : 0.37;
            const cpr = isFinite(pa.cardsPerRound) ? pa.cardsPerRound : 5.4;
            const rps = pa.roundsPerShoe || 0;
            const avgS = isFinite(pa.avgActiveSeats) ? pa.avgActiveSeats : actSeats;
            seatPaceDisplay.textContent = (t.dynamicSpreadMax > 1)
                ? `1→${t.dynamicSpreadMax} (${actSeats}+${othSeats}, avg ${avgS.toFixed(2)}) · ρ ${rho.toFixed(2)} · ${cpr.toFixed(1)} c/rd (${rps} rds)`
                : `${actSeats}+${othSeats} · ρ ${rho.toFixed(2)} · ${cpr.toFixed(1)} c/rd (${rps} rds)`;
        }

        if (playAllMetaDisplay) {
            const ev100t = isFinite(pa.evPer100Hands) ? pa.evPer100Hands : 0;
            const ev100p = isFinite(pa.evPer100Played) ? pa.evPer100Played : ev100t;
            const rorPct = isFinite(pa.riskOfRuin) ? pa.riskOfRuin * 100 : 100;
            const evShoe = isFinite(pa.evPerShoe) ? pa.evPerShoe : 0;
            const sharePct = isFinite(pa.playerSharePct) ? pa.playerSharePct * 100 : 100;
            const evLabel = (spPolicy !== 'playall')
                ? `${ev100p >= 0 ? '+' : ''}€${ev100p.toFixed(2)}/100p (${ev100t >= 0 ? '+' : ''}€${ev100t.toFixed(2)}/100t)`
                : `${ev100t >= 0 ? '+' : ''}€${ev100t.toFixed(2)} / 100`;
            playAllMetaDisplay.textContent = `${evLabel} · RoR ${rorPct.toFixed(1)}%`;
            playAllMetaDisplay.style.color = ev100p > 0 ? 'var(--green)' : 'var(--red)';
            const extraTips = [];
            if (t.combineBustIt && isFinite(pa.bustItEvPer100)) {
                extraTips.push(`Bust It: +€${pa.bustItEvPer100.toFixed(2)}/100 (${((pa.bustItFreq || 0) * 100).toFixed(1)}% rds)`);
            }
            if (isFinite(t.wongOutEdge) && t.wongOutEdge > -0.20 && isFinite(pa.wongOutExitRate)) {
                extraTips.push(`Wong-Out Exits: ${(pa.wongOutExitRate * 100).toFixed(0)}% shoes`);
            }
            const extraTipStr = extraTips.length > 0 ? (' | ' + extraTips.join(' | ')) : '';
            playAllMetaDisplay.title = `EV/Shoe: ${evShoe >= 0 ? '+' : ''}€${evShoe.toFixed(2)} | IBA: ${fmtPct(pa.iba, 2)} | Avg Bet (played): €${fmt(pa.avgBet, 2)} | Share: ${sharePct.toFixed(0)}%${extraTipStr}`;
        }

        if (microMetaDisplay) {
            const playPct = isFinite(pa.playRate) ? pa.playRate * 100 : 100;
            const sc = isFinite(pa.shoeScore) ? pa.shoeScore : 0;
            const p2x = isFinite(pa.probDoubleBankroll) ? pa.probDoubleBankroll * 100 : 50;
            microMetaDisplay.textContent = `${playPct.toFixed(0)}% played · SCORE ${sc.toFixed(1)} · P(2x) ${p2x.toFixed(1)}%`;
            microMetaDisplay.style.color = (pa.profitable && p2x > 50) ? 'var(--accent)' : 'var(--muted)';
        }

        if (profileAdviceBanner) {
            if (pa.advice) {
                profileAdviceBanner.style.display = 'block';
                const vCls = pa.verdict === 'PROFITABLE' ? 'pa-pos'
                    : (pa.verdict === 'MARGINAL' ? 'pa-warn' : 'pa-neg');
                profileAdviceBanner.className = 'profile-advice ' + vCls;
                profileAdviceBanner.textContent = `[${pa.verdict}] ${pa.advice}`;
            } else {
                profileAdviceBanner.style.display = 'none';
            }
        }

        const n0Str = (pr.n0 !== null && isFinite(pr.n0)) ? Math.round(pr.n0).toLocaleString() : '∞';
        kellyMetaDisplay.textContent = `${fmt(pr.variance, 2)} / ${n0Str} / ${fmt(pr.score, 1)}`;

        // 7-Seat Bar Sync & Hint
        if (Array.isArray(t.seats) && t.seats.length === 7) {
            seats = t.seats.map(v => (v === 1 ? 1 : (v === 2 ? 2 : 0)));
            renderSeatButtons();
        }
        if (seatSummary) {
            const myRaw = seats.filter(v => v === 1).length;
            const othRaw = seats.filter(v => v === 2).length;
            const myLbl = (myRaw === 0) ? '0 (1 eff.)' : String(myRaw);
            seatSummary.textContent = `You: ${myLbl} · Others: ${othRaw}`;
        }
        if (seatHintBadge) {
            const hint = pr.seatHint || '';
            seatHintBadge.textContent = hint || '—';
            let shCls = 'seat-hint-badge';
            if (!pr.wongIn && actSeats > 1) shCls += ' sh-warn';
            else if (pr.wongIn && pr.suggestedSeats > actSeats) shCls += ' sh-pos';
            else if (pr.wongIn && actSeats >= 2) shCls += ' sh-pos';
            seatHintBadge.className = shCls;
        }

        // Side Bets (Exact Discrete CRRA / Log-Utility Joint Portfolio Sizing)
        const sb = t.sideBets || {};
        if (sideBetMinInput && document.activeElement !== sideBetMinInput) {
            sideBetMinInput.value = (isFinite(t.sideBetMin) && t.sideBetMin > 0) ? (Math.round(t.sideBetMin * 100) / 100) : '';
            if (isFinite(sb.effectiveSbMin)) {
                sideBetMinInput.placeholder = `Auto (${fmtStakeEur(sb.effectiveSbMin)})`;
            }
        }
        if (sideBetMaxInput && document.activeElement !== sideBetMaxInput) {
            sideBetMaxInput.value = (isFinite(t.sideBetMax) && t.sideBetMax > 0) ? (Math.round(t.sideBetMax * 100) / 100) : '';
            if (isFinite(sb.effectiveSbMax)) {
                sideBetMaxInput.placeholder = `Auto (${fmtStakeEur(sb.effectiveSbMax)})`;
            }
        }

        const allSbItems = [sb.anyPair, sb.perfectPairs, sb.matchDealer, sb.bustIt, sb.hot3, sb.twentyOnePlus3]
            .filter(m => m && m.applicable);
        const recItems = allSbItems.filter(m => isFinite(m.recommendedBet) && m.recommendedBet > 0);
        const recListStr = recItems.map(m => `${m.name} ${fmtStakeEur(m.recommendedBet)}`).join(' + ');
        const bestObj = allSbItems.find(m => m.id === sb.bestId) || allSbItems[0] || null;

        if ((isSnipe || sb.overrideSkip) && recItems.length > 0) {
            const netEv = isFinite(sb.combinedRoundEv) ? sb.combinedRoundEv : (isFinite(pr.combinedRoundEv) ? pr.combinedRoundEv : 0);
            const mainSnipe = Math.min(t.minBet || 1, t.bankroll || 1);
            bestSideBetBanner.className = 'sidebet-banner snipe';
            bestSideBetBanner.textContent = `SNIPE: ${recListStr} + ${fmtStakeEur(mainSnipe)} min (Net +€${netEv.toFixed(2)} · resets skip!)`;
        } else if (sb.anyRecommended && recItems.length > 0) {
            const totProf = isFinite(sb.totalExpectedProfit) ? sb.totalExpectedProfit : 0;
            bestSideBetBanner.className = 'sidebet-banner profitable';
            bestSideBetBanner.textContent = `BET NOW: ${recListStr} (+€${totProf.toFixed(2)} EV)`;
        } else if (sb.anyProfitable && bestObj) {
            bestSideBetBanner.className = 'sidebet-banner holding';
            const reasonShort = bestObj.reason || `need ≥ +${((bestObj.minEdgeToBet || 0) * 100).toFixed(2)}%`;
            bestSideBetBanner.textContent = `HOLD (+EV): ${bestObj.name} (${fmtPct(bestObj.ev, 2)}) — ${reasonShort}`;
        } else if (isFinite(sb.bestEv) && sb.bestEv > SIDEBET_WARM_THRESH) {
            bestSideBetBanner.className = 'sidebet-banner warming';
            const needStr = (bestObj && isFinite(bestObj.minEdgeToBet))
                ? ` · trigger ≥ +${(bestObj.minEdgeToBet * 100).toFixed(2)}%`
                : '';
            bestSideBetBanner.textContent = `WARMING UP: ${sb.bestName || '—'} (${fmtPct(sb.bestEv, 2)}${needStr})`;
        } else {
            bestSideBetBanner.className = 'sidebet-banner';
            bestSideBetBanner.textContent = `SKIP SIDE BETS (Closest: ${sb.bestName || '—'} ${fmtPct(sb.bestEv, 2)})`;
        }

        if (sideBetPortfolioSummary) {
            if (sb.anyRecommended && recItems.length > 0) {
                const totSb = isFinite(sb.totalRecommendedBet) ? sb.totalRecommendedBet : 0;
                const cEv = isFinite(sb.combinedRoundEv) ? sb.combinedRoundEv : 0;
                const cSd = isFinite(sb.combinedRoundSd) ? sb.combinedRoundSd : 0;
                const gPct = isFinite(sb.jointLogGrowthGain) ? (sb.jointLogGrowthGain * 100) : 0;
                sideBetPortfolioSummary.style.display = 'block';
                sideBetPortfolioSummary.textContent =
                    `Portfolio: SB ${fmtStakeEur(totSb)} · Round Net ${cEv >= 0 ? '+' : ''}€${cEv.toFixed(2)} · SD €${cSd.toFixed(2)} · Growth +${gPct.toFixed(3)}%`;
                sideBetPortfolioSummary.title =
                    `Joint CRRA discrete portfolio incl. live exact covariance matrix | ` +
                    `Cov(Pair,21+3)=${fmt(sb.covPair21Plus3, 3)} | Cov(Hot3,21+3)=${fmt(sb.covHot321Plus3, 3)} | Cov(Pair,Hot3)=${fmt(sb.covPairHot3, 3)}`;
            } else {
                sideBetPortfolioSummary.style.display = 'none';
            }
        }

        const renderSideBet = (rowId, evId, metaId, lightId, sigId, data) => {
            const row = $(rowId);
            if (!data || !data.applicable) {
                row.classList.add('sb-hidden');
                row.classList.remove('sb-hot', 'sb-snipe', 'sb-hold', 'sb-warm');
                return;
            }
            const sig = data.signal || (data.profitable ? 'HOLD' : (data.ev > SIDEBET_WARM_THRESH ? 'WARM' : 'SKIP'));
            const isBet = (sig === 'BET');
            const isSn = (sig === 'SNIPE');
            const isHold = (sig === 'HOLD');
            const isWarm = (sig === 'WARM');

            row.classList.remove('sb-hidden');
            row.classList.toggle('sb-hot', isBet);
            row.classList.toggle('sb-snipe', isSn);
            row.classList.toggle('sb-hold', isHold);
            row.classList.toggle('sb-warm', isWarm);

            const evEl = $(evId);
            evEl.textContent = fmtPct(data.ev, 2);
            evEl.className = 'sidebet-ev ' + (data.ev > 0 ? 'ev-pos' : (isWarm ? 'ev-warm' : 'ev-neg'));
            setLightBySignal($(lightId), sig, data.ev);

            const sigEl = $(sigId);
            if (sigEl) {
                if (isSn) {
                    sigEl.textContent = `SNIPE ${fmtStakeEur(data.recommendedBet)}`;
                    sigEl.className = 'sb-signal-pill sig-snipe';
                } else if (isBet) {
                    sigEl.textContent = `BET ${fmtStakeEur(data.recommendedBet)}`;
                    sigEl.className = 'sb-signal-pill sig-bet';
                } else if (isHold) {
                    sigEl.textContent = 'HOLD';
                    sigEl.className = 'sb-signal-pill sig-hold';
                } else if (isWarm) {
                    sigEl.textContent = 'WARM';
                    sigEl.className = 'sb-signal-pill sig-warm';
                } else {
                    sigEl.textContent = 'SKIP';
                    sigEl.className = 'sb-signal-pill';
                }
            }

            const winPct = ((data.winProb || 0) * 100).toFixed(1);
            const minEdgePct = ((data.minEdgeToBet || 0) * 100).toFixed(2);
            const exactKPct = ((data.exactFullKelly || 0) * 100).toFixed(2);
            const quadKPct = ((data.quadFullKelly || 0) * 100).toFixed(2);
            const corrM = isFinite(data.corrWithMain) ? data.corrWithMain : 0;
            const corrStr = (corrM >= 0 ? '+' : '') + corrM.toFixed(2);

            if (isBet || isSn) {
                const expProf = isFinite(data.expectedProfit) ? data.expectedProfit : 0;
                $(metaId).textContent =
                    `Stake ${fmtStakeEur(data.recommendedBet)} (+€${expProf.toFixed(2)} EV) · Max safe ${fmtStakeEur(data.maxSafeBet)} · FullK ${exactKPct}%`;
            } else if (isHold) {
                $(metaId).textContent = data.reason
                    ? `Win ${winPct}% · ${data.reason}`
                    : `Win ${winPct}% · Need ≥ +${minEdgePct}% (max safe ${fmtStakeEur(data.maxSafeBet)})`;
            } else {
                $(metaId).textContent = `Win ${winPct}% · Need ≥ +${minEdgePct}% · ρ(Main) ${corrStr}`;
            }

            row.title =
                `${data.name}: EV ${fmtPct(data.ev, 3)} | Win ${(data.winProb * 100).toFixed(2)}% | Var ${fmt(data.variance, 2)}\n` +
                `Exact Discrete Full Kelly: ${exactKPct}% (vs Quad EV/Var: ${quadKPct}%)\n` +
                `Live Cov(Main): ${fmt(data.covWithMain, 3)} (ρ=${corrStr}) | Min Edge Hurdle: +${minEdgePct}%\n` +
                `Raw Joint Optimal: ${fmtStakeEur(data.rawOptimalBet)} | Recommended: ${fmtStakeEur(data.recommendedBet)} | Max Safe Ceiling: ${fmtStakeEur(data.maxSafeBet)}` +
                (data.reason ? `\nStatus: ${data.reason}` : '');
        };

        renderSideBet('sb-anyPair', 'evAnyPair', 'metaAnyPair', 'lightAnyPair', 'sigAnyPair', sb.anyPair);
        renderSideBet('sb-perfectPairs', 'evPerfectPairs', 'metaPerfectPairs', 'lightPerfectPairs', 'sigPerfectPairs', sb.perfectPairs);
        renderSideBet('sb-matchDealer', 'evMatchDealer', 'metaMatchDealer', 'lightMatchDealer', 'sigMatchDealer', sb.matchDealer);
        renderSideBet('sb-bustIt', 'evBustIt', 'metaBustIt', 'lightBustIt', 'sigBustIt', sb.bustIt);
        renderSideBet('sb-hot3', 'evHot3', 'metaHot3', 'lightHot3', 'sigHot3', sb.hot3);
        renderSideBet('sb-twentyOnePlus3', 'ev21Plus3', 'meta21Plus3', 'light21Plus3', 'sig21Plus3', sb.twentyOnePlus3);

        const detailMatchEl = $('detailMatchDealer');
        if (detailMatchEl && sb.matchDealer && sb.matchDealer.applicable) {
            const pDs = (sb.matchProbDblSuited || 0) * 100;
            const pSn = (sb.matchProbSuitedNon || 0) * 100;
            const pSu = (sb.matchProbSuited || 0) * 100;
            const pDn = (sb.matchProbDblNon || 0) * 100;
            const pNs = (sb.matchProbNonSuited || 0) * 100;
            detailMatchEl.textContent = `Suited ${(pSu + pSn).toFixed(2)}% · Non-S ${pNs.toFixed(1)}% · Dbl ${(pDs + pDn).toFixed(2)}%`;
            detailMatchEl.className = 'sidebet-sub sb-detail' +
                (sb.matchDealer.profitable ? ' sb-detail-hot' : (sb.matchDealer.ev > SIDEBET_WARM_THRESH ? ' sb-detail-warm' : ''));
            detailMatchEl.title = `Match the Dealer tiers: Double Suited (24:1) ${pDs.toFixed(3)}%, Suited+Non (15:1) ${pSn.toFixed(3)}%, Single Suited (12:1) ${pSu.toFixed(2)}%, Double Non-Suited (6:1) ${pDn.toFixed(2)}%, Single Non-Suited (3:1) ${pNs.toFixed(2)}%.`;
        }

        const detailBustEl = $('detailBustIt');
        if (detailBustEl && sb.bustIt && sb.bustIt.applicable) {
            const p3 = (sb.bustProb3c || 0) * 100;
            const p4 = (sb.bustProb4c || 0) * 100;
            const p5 = (sb.bustProb5c || 0) * 100;
            const p6p = (sb.bustProb6Plus || 0) * 100;
            const dLow = (sb.bustLowDensityDelta || 0) * 100;
            const dLowStr = (dLow >= 0 ? '+' : '') + dLow.toFixed(1) + '%';
            detailBustEl.textContent = `3c ${p3.toFixed(1)}% · 4c ${p4.toFixed(1)}% · 5c ${p5.toFixed(2)}% · 6c+ ${p6p.toFixed(2)}% · 2/3/A ${dLowStr}`;
            detailBustEl.className = 'sidebet-sub sb-detail' +
                (sb.bustIt.profitable ? ' sb-detail-hot' : (sb.bustIt.ev > SIDEBET_WARM_THRESH ? ' sb-detail-warm' : ''));
            const bPay5 = deckNo910 ? '8:1' : (deckNo10 ? '6:1' : '9:1');
            const bPay6 = deckNo910 ? '25–250:1' : '50–250:1';
            detailBustEl.title = `Pre-deal dealer bust odds: 3-card (1:1) ${p3.toFixed(2)}%, 4-card (2:1) ${p4.toFixed(2)}%, 5-card (${bPay5}) ${p5.toFixed(2)}%, 6+ cards (${bPay6}) ${p6p.toFixed(2)}%. Surplus of 2/3/A (${dLowStr} vs fresh) drives multi-card busts.`;
        }

        const detailHot3El = $('detailHot3');
        if (detailHot3El && sb.hot3 && sb.hot3.applicable) {
            const p1920 = (sb.hot3Prob19_20 || 0) * 100;
            const p21 = (sb.hot3Prob21 || 0) * 100;
            const p777 = (sb.hot3Prob777 || 0) * 100;
            const dFuel = (sb.hot3FuelDensityDelta || 0) * 100;
            const dFuelStr = (dFuel >= 0 ? '+' : '') + dFuel.toFixed(1) + '%';
            detailHot3El.textContent = `19–20 ${p1920.toFixed(1)}% · 21 ${p21.toFixed(2)}% · 777 ${p777.toFixed(3)}% · 7/A ${dFuelStr}`;
            detailHot3El.className = 'sidebet-sub sb-detail' +
                (sb.hot3.profitable ? ' sb-detail-hot' : (sb.hot3.ev > SIDEBET_WARM_THRESH ? ' sb-detail-warm' : ''));
            detailHot3El.title = `Pre-deal Hot 3 odds: 19–20 (1–2:1) ${p1920.toFixed(2)}%, 21 (4–20:1) ${p21.toFixed(2)}%, 7-7-7 (100:1) ${p777.toFixed(3)}%. Surplus of 7s & Aces (${dFuelStr} vs fresh) drives Hot 3 +EV.`;
        }

        const suitsInfo = t.suits || {};
        const detail21El = $('detail21Plus3');
        if (detail21El && sb.twentyOnePlus3 && sb.twentyOnePlus3.applicable) {
            const pFl = (sb.p21Flush || 0) * 100;
            const pStr = (sb.p21Straight || 0) * 100;
            const pTr = (sb.p21Trips || 0) * 100;
            const pSfSt = ((sb.p21StraightFlush || 0) + (sb.p21SuitedTrips || 0)) * 100;
            const domGlyph = { S: '♠', C: '♣', H: '♥', D: '♦' }[suitsInfo.dominantSuit] || '';
            const domDelta = isFinite(suitsInfo.dominantDeltaPct) ? suitsInfo.dominantDeltaPct : 0;
            const domTxt = (suitsInfo.active && domGlyph)
                ? ` · ${domGlyph} ${domDelta >= 0 ? '+' : ''}${domDelta.toFixed(1)}%`
                : '';
            detail21El.textContent = `Fl ${pFl.toFixed(2)}% · Str ${pStr.toFixed(2)}% · Trips ${pTr.toFixed(2)}% · SF/ST ${pSfSt.toFixed(2)}%${domTxt}`;
            detail21El.className = 'sidebet-sub sb-detail' +
                (sb.twentyOnePlus3.profitable ? ' sb-detail-hot' : (sb.twentyOnePlus3.ev > SIDEBET_WARM_THRESH ? ' sb-detail-warm' : ''));
        }

        // Render live suit telemetry in Scanner Bar & Side-Bet Suit Mode Badge
        renderSuitTelemetry(suitsInfo, t.lastActionSeq);

        const liveBustEl = $('liveBustIt');
        if (sb.bustIt && sb.bustIt.applicable && t.dealerUp) {
            liveBustEl.style.display = 'block';
            liveBustEl.textContent = `Live vs ${t.dealerUp}: Bust ${(sb.liveDealerBustProb * 100).toFixed(1)}% · EV ${fmtPct(sb.liveBustItEv, 2)}`;
        } else {
            liveBustEl.style.display = 'none';
        }

        // Next-Round Initial Deal Estimator & Dealer Hidden Card (D2 / Hole)
        if (t.initialDeal) {
            renderInitialDealForecast(t.initialDeal, t.rules, suitsInfo);
        }
        if (t.dealerHole) {
            renderDealerHoleForecast(t.dealerHole, t.rules);
        }

        // Card logs
        const recentList = Array.isArray(t.recentCards) ? t.recentCards : [];
        if (recentCardsCount) {
            recentCardsCount.textContent = String(recentList.length);
        }
        const recentKey = `${deckNo910 ? '1' : '0'}|${deckNo10 ? '1' : '0'}|${recentList.join(',')}`;
        if (recentKey !== lastRecentCardsKey) {
            lastRecentCardsKey = recentKey;
            renderCardChips(cardLog, recentList, { autoScroll: true });
        }
        renderCardChips(dealerDrawsLog, t.dealerDraws);
        renderCardChips(tableHitsLog, t.tableHits);

        // Live CD Strategy Grid
        if (t.grid) renderGrid(t.grid);

        // Sync rule controls & preset buttons from server state
        if (t.rules) {
            const rl = t.rules;
            $('setDecks').value = String(rl.decks);
            $('setSoft17').value = rl.h17 ? 'h17' : 's17';
            $('setDas').value = rl.das ? 'true' : 'false';
            $('setEnhc').value = rl.enhc ? 'true' : 'false';
            $('setMaxSplits').value = String(rl.maxSplits);
            $('setSurrender').value = rl.lateSurrender ? 'true' : 'false';
            $('setCharlie').value = rl.sixCardCharlie ? 'true' : 'false';
            $('setBjPayout').value = rl.blackjackPayout < 1.35 ? '1.2' : '1.5';
            let saVal = 'stand';
            if (rl.hitSplitAces && rl.resplitAces) saVal = 'both';
            else if (rl.hitSplitAces) saVal = 'hit';
            else if (rl.resplitAces) saVal = 'rsa';
            $('setSplitAces').value = saVal;
            if ($('setNo910')) {
                $('setNo910').value = rl.noNinesAndTens ? 'no910' : (rl.noTens ? 'no10' : 'standard');
            }
            if ($('setTripleQuad')) $('setTripleQuad').value = rl.tripleQuadruple ? 'true' : 'false';
            if ($('setPush22')) $('setPush22').value = rl.dealerPush22 ? 'true' : 'false';
            if ($('setFreeDouble')) {
                $('setFreeDouble').value = rl.freeDouble ? (rl.restrictPaidDouble ? 'evo' : 'vegas') : 'off';
            }
            if ($('setFreeSplit')) {
                $('setFreeSplit').value = rl.freeSplit ? (rl.restrictSplitTens ? 'evo' : 'vegas') : 'off';
            }
            if ($('setP21Wins')) $('setP21Wins').value = rl.player21AlwaysWins ? 'true' : 'false';
            if ($('setDblAny')) $('setDblAny').value = rl.doubleOnAnyCards ? 'true' : 'false';
            if ($('setFunBonuses')) $('setFunBonuses').value = rl.funFunBonuses ? 'true' : 'false';
            if (lgChipPower) lgChipPower.style.display = rl.tripleQuadruple ? '' : 'none';
            if (lgChipFree) lgChipFree.style.display = (rl.freeDouble || rl.freeSplit) ? '' : 'none';
            document.querySelectorAll('.card-btn').forEach(btn => {
                const c = btn.dataset.card;
                const dis = !!((rl.noNinesAndTens && (c === '9' || c === '10')) || (rl.noTens && c === '10'));
                btn.classList.toggle('card-disabled', dis);
                btn.disabled = dis;
            });

            const isInf = (rl.preset !== 'classic');
            document.body.classList.toggle('preset-infinite', isInf);
            if ($('payAnyPair')) {
                $('payAnyPair').textContent = rl.noNinesAndTens ? '(20:1 / 7:1)' : '(25:1 / 8:1)';
            }
            if ($('payBustIt')) {
                $('payBustIt').textContent = rl.noNinesAndTens
                    ? '(1/2/8/25/100/250 · BJ Push)'
                    : (rl.noTens ? '(1/2/6/50/100/250 · BJ Push)' : '(1:1..250:1 · BJ Push)');
            }
            if ($('pay21Plus3')) {
                $('pay21Plus3').textContent = rl.noNinesAndTens ? '(100/35/25/8/5)' : '(100/40/30/10/5)';
            }
            document.querySelectorAll('.preset-btn').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.preset === rl.preset);
            });
            if (window.BJScanner && window.BJScanner.setPreset) {
                window.BJScanner.setPreset(rl.preset);
            }
            const lblShared = $('lblSharedMode');
            if (lblShared) {
                lblShared.textContent = isInf ? 'Base Hand / Shared' : 'My Initial Hand';
            }
        }
    }

    // --- Event Listeners ---
    document.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('button') : null;
        if (btn) btn.blur();
    });

    document.querySelectorAll('.wf-btn').forEach(btn => {
        btn.addEventListener('click', () => setWorkflow(btn.dataset.wf));
    });

    document.querySelectorAll('.preset-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const p = btn.dataset.preset;
            localStorage.setItem('bj_preset', p);
            localStorage.setItem('bj_penetration', '0.50');
            send({ type: 'preset', name: p });
            setMode('SHARED');
        });
    });

    document.querySelectorAll('.mode-btn').forEach(btn => {
        btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });

    let awaitingSeqManualCard = null;
    let lastSeenActionSeq = 0;

    function sendManualCard(rankVal) {
        if ((deckNo910 && (rankVal === '9' || rankVal === '10')) || (deckNo10 && rankVal === '10')) return;
        const targetMode = (workflow === 'stream') ? 'STREAM' : activeMode;
        const suit = (window.BJScanner && window.BJScanner.consumeSuitForManualCard)
            ? window.BJScanner.consumeSuitForManualCard(rankVal, targetMode)
            : '';
        if (!suit && window.BJScanner && window.BJScanner.getState) {
            const st = window.BJScanner.getState();
            if (st.running && st.syncMode === 'paired') {
                awaitingSeqManualCard = { rank: rankVal, mode: targetMode };
            }
        }
        send({ type: 'card_input', mode: targetMode, value: rankVal, suit: suit || '' });
    }

    function renderSuitTelemetry(suits, actionSeq) {
        if (typeof actionSeq === 'number' && actionSeq > lastSeenActionSeq) {
            if (awaitingSeqManualCard && window.BJScanner && window.BJScanner.registerUnpairedManualAction) {
                window.BJScanner.registerUnpairedManualAction(actionSeq, awaitingSeqManualCard.rank, awaitingSeqManualCard.mode);
            }
            awaitingSeqManualCard = null;
            lastSeenActionSeq = actionSeq;
        } else if (actionSeq === 0) {
            lastSeenActionSeq = 0;
            awaitingSeqManualCard = null;
        }

        const rem = (suits && suits.remaining) || {};
        if ($('remSuitS')) $('remSuitS').textContent = isFinite(rem.S) ? Math.round(rem.S) : '—';
        if ($('remSuitC')) $('remSuitC').textContent = isFinite(rem.C) ? Math.round(rem.C) : '—';
        if ($('remSuitH')) $('remSuitH').textContent = isFinite(rem.H) ? Math.round(rem.H) : '—';
        if ($('remSuitD')) $('remSuitD').textContent = isFinite(rem.D) ? Math.round(rem.D) : '—';

        const suitCodes = ['S', 'C', 'H', 'D'];
        const maxRem = Math.max(...suitCodes.map(c => isFinite(rem[c]) ? rem[c] : -1));
        const topCodes = suitCodes.filter(c => isFinite(rem[c]) && rem[c] >= maxRem - 0.05);
        const showDom = !!(suits && suits.active && suits.dominantDeltaPct > 1.5 && topCodes.length < 4);
        suitCodes.forEach(code => {
            const pill = $('pillSuit' + code);
            if (pill) pill.classList.toggle('suit-dom', showDom && topCodes.includes(code));
        });

        const metaEl = $('suitMetaSummary');
        if (metaEl) {
            const scCnt = (suits && suits.scannedCount) || 0;
            const flPct = ((suits && suits.pFlush3) || 0.0625) * 100;
            const glyphs = { S: '♠', C: '♣', H: '♥', D: '♦' };
            const dPct = (suits && suits.dominantDeltaPct) || 0;
            if (scCnt > 0) {
                const domSummary = (topCodes.length === 4 || Math.abs(dPct) < 0.05)
                    ? 'Even'
                    : `${topCodes.map(c => glyphs[c]).join('')} ${dPct >= 0 ? '+' : ''}${dPct.toFixed(1)}%`;
                metaEl.textContent = `${scCnt} tracked · Flush ${flPct.toFixed(2)}% · ${domSummary}`;
            } else {
                metaEl.textContent = `0 tracked · Flush ${flPct.toFixed(2)}%`;
            }
        }

        const badge = $('sideBetSuitBadge');
        if (badge) {
            if (suits && suits.active) {
                const hasExact = suits.dealtExact && (suits.dealtExact.S + suits.dealtExact.C + suits.dealtExact.H + suits.dealtExact.D) > 0;
                const scanRunning = !!(window.BJScanner && window.BJScanner.getState && window.BJScanner.getState().running);
                const modeLbl = suits.pairedCount > 0 ? 'Paired' : (scanRunning ? 'Auto' : 'Manual');
                badge.textContent = `${hasExact ? '4-Suit' : 'Color'} Live · ${modeLbl} (${suits.scannedCount})`;
                badge.className = 'sb-suit-mode live';
            } else {
                badge.textContent = 'Rank-Only (Bayesian)';
                badge.className = 'sb-suit-mode';
            }
        }
    }

    function renderScannerUi(st) {
        if (!st) return;
        const hdrBtn = $('btnToggleScanner');
        const bar = $('scannerBar');
        if (bar) bar.style.display = scannerBarOpen ? 'flex' : 'none';
        renderDeckComposition();
        const modeTag = st.syncMode === 'confirm' ? 'Confirm' : (st.syncMode === 'paired' ? 'Paired' : 'Auto');
        if (hdrBtn) {
            if (st.running) {
                const qLen = st.syncMode === 'confirm' ? (st.confirmQueue ? st.confirmQueue.length : 0) : 0;
                const isBets = !!(st.presetMode === 'infinite' && st.bettingPhaseActive);
                hdrBtn.textContent = isBets ? 'Scanner: BETS' : 'Scanner: LIVE';
                hdrBtn.className = isBets
                    ? 'nav-btn scanner-hdr-btn scan-bets'
                    : 'nav-btn scanner-hdr-btn scan-live';
                hdrBtn.title = `Scanner LIVE (${modeTag}${qLen > 0 ? ' · ' + qLen + ' in queue' : ''}${isBets ? ' · PLACE BETS active, Hole paused' : ''})`;
            } else if (st.streaming && st.paused) {
                hdrBtn.textContent = 'Scanner: PAUSED';
                hdrBtn.className = 'nav-btn scanner-hdr-btn scan-paused';
                hdrBtn.title = 'Scanner paused (click to toggle scanner bar)';
            } else {
                hdrBtn.textContent = scannerBarOpen ? 'Scanner: READY' : 'Scanner: OFF';
                hdrBtn.className = 'nav-btn scanner-hdr-btn';
                hdrBtn.title = 'Toggle Trainable Stealth Rank & Suit Scanner';
            }
        }

        const modBadge = $('scannerModelBadge');
        if (modBadge && st.modelInfo) {
            const mi = st.modelInfo;
            const pName = st.presetMode === 'classic' ? 'Classic' : 'Infinite';
            if (mi.trained) {
                const rStr = mi.rankValAcc !== null ? `${Math.round(mi.rankValAcc * 100)}%R` : '';
                const sStr = mi.suitValAcc !== null ? `${Math.round(mi.suitValAcc * 100)}%S` : '';
                const acc = [rStr, sStr].filter(Boolean).join('/');
                modBadge.textContent = `${pName}: Trained${acc ? ' (' + acc + ')' : ''}`;
                modBadge.className = 'sb-suit-mode live';
            } else {
                modBadge.textContent = `${pName}: Untrained`;
                modBadge.className = 'sb-suit-mode';
            }
        }

        const cfgBadge = $('scannerConfigBadge');
        if (cfgBadge) {
            const isDef = st.isRepoDefault !== false;
            const dirty = !!st.configDirty;
            const rawName = st.activeProfileName || 'Repo Default';
            const shortName = rawName.length > 20 ? (rawName.slice(0, 19) + '…') : rawName;
            cfgBadge.textContent = isDef
                ? (dirty ? 'Repo Default •' : 'Repo Default')
                : (dirty ? `Profile: ${shortName} •` : `Profile: ${shortName}`);
            cfgBadge.className = 'sb-suit-mode scanner-cfg-pill ' +
                (isDef ? 'is-default' : 'is-profile') +
                (dirty ? ' is-dirty' : '');
            const mDir = st.presetMode === 'classic' ? 'classic' : 'infinite';
            cfgBadge.title = isDef
                ? `Active config: Repo Default (tracked data/scanner/${mDir}/config.json)${dirty ? ' — unsaved changes' : ''}. Click to manage.`
                : `Active config: Local Profile "${rawName}" (gitignored data/scanner/${mDir}/profiles/${st.activeProfileId || ''}.json)${dirty ? ' — unsaved changes' : ''}. Click to manage.`;
        }

        if ($('btnScanPause')) {
            $('btnScanPause').disabled = !st.streaming;
            $('btnScanPause').textContent = st.paused ? 'Resume' : 'Pause';
        }
        if ($('btnScanStop')) $('btnScanStop').disabled = !st.streaming;
        if ($('btnSyncConfirm')) $('btnSyncConfirm').classList.toggle('active', st.syncMode === 'confirm');
        if ($('btnSyncPaired')) $('btnSyncPaired').classList.toggle('active', st.syncMode === 'paired');
        if ($('btnSyncAuto')) $('btnSyncAuto').classList.toggle('active', st.syncMode === 'auto');
        if ($('btnConfirmAllQueue')) {
            const readyCnt = (st.syncMode === 'confirm' && Array.isArray(st.confirmQueue))
                ? st.confirmQueue.filter(q => !!q.rank).length : 0;
            $('btnConfirmAllQueue').disabled = readyCnt === 0;
            $('btnConfirmAllQueue').textContent = readyCnt > 0 ? `Confirm All (${readyCnt} · ⇧↵)` : 'Confirm All (⇧↵)';
            $('btnConfirmAllQueue').style.display = st.syncMode === 'confirm' ? 'inline-block' : 'none';
        }
        if ($('btnTier4Suit')) $('btnTier4Suit').classList.toggle('active', !st.colorOnlyMode);
        if ($('btnTierColor')) $('btnTierColor').classList.toggle('active', !!st.colorOnlyMode);
        if ($('chkScanHole')) $('chkScanHole').checked = !!st.monitorHole;
        if ($('chkLogCorrections')) $('chkLogCorrections').checked = st.logCorrections !== false;

        const strip = $('scannerThumbStrip');
        if (!strip) return;
        if (st.streamIsBlack) {
            strip.innerHTML = `<span class="scanner-empty-hint" style="color:#ffd166;">Paused / black stream detected (Brave Flatpak autoplay or Wayland portal) — click <strong>▶ Play / Kick Stream</strong> or click Play on the video monitor above!</span>`;
            return;
        }

        const glyphs = (window.BJScanner && window.BJScanner.SUIT_GLYPHS) || {};

        if (st.syncMode === 'confirm') {
            const qItems = st.confirmQueue || [];
            if (qItems.length === 0) {
                const last = st.recentDetections && st.recentDetections[0];
                const lastTxt = last ? ` · Last cleared: <strong>${escHtml(last.rank || '')}${escHtml(glyphs[last.suit] || last.suit)}</strong>` : '';
                strip.innerHTML = `<span class="scanner-empty-hint">${
                    !st.streaming
                        ? 'Click "Select Source" to scan, or open "Train Model ↗" to train persistent Rank + Suit recognition.'
                        : `Auto Queue live — detected cards auto-update stats immediately (click ✕/⊘ to cancel &amp; revert, edit Rank/Suit inline, Shift+Enter to clear strip)${lastTxt}.`
                }</span>`;
                return;
            }

            strip.innerHTML = qItems.map((it) => {
                const isRed = (it.color === 'R');
                const suitCode = String(it.suit || '').toUpperCase();
                const suitCls = ['S', 'C', 'H', 'D', 'R', 'B'].includes(suitCode) ? ` st-suit-${suitCode.toLowerCase()}` : '';
                const selCls = (it.id === st.selectedQueueId) ? ' selected' : '';
                const zoneTag = it.seat ? `S${it.seat}` : (it.zone === 'dealer' ? 'D' : (it.zone === 'hole' ? 'H' : 'P'));
                const suitTxt = escHtml(glyphs[it.suit] || it.suit);
                const imgHtml = it.thumbUrl ? `<img src="${it.thumbUrl}" alt="">` : '';
                const hiConf = !!it.counted || (it.rank && it.rankConf >= 0.78 && it.suitConf >= 0.75);
                const rankOpts = `<option value="" ${!it.rank ? 'selected' : ''}>?</option>` +
                    LABELS.map(r => `<option value="${r}" ${it.rank === r ? 'selected' : ''}>${r}</option>`).join('');
                const statusTxt = it.counted ? 'AUTO-COUNTED IN STATS' : 'PENDING RANK';
                const confTip = `${statusTxt} · Rank ${Math.round((it.rankConf || 0) * 100)}% · Suit ${Math.round((it.suitConf || 0) * 100)}%`;
                return `<div class="scan-thumb scan-confirm-chip ${isRed ? 'st-red' : 'st-blk'}${suitCls}${selCls}" data-id="${it.id}" title="${confTip}">
                    ${imgHtml}
                    <span class="sc-conf-dot ${hiConf ? 'hi' : 'lo'}"></span>
                    <select class="sc-rank-sel" title="Fix Rank (updates stats live)">${rankOpts}</select>
                    <button type="button" class="sc-suit-btn" title="Click to fix Suit (updates stats live)">${suitTxt}</button>
                    <span class="st-zone">${zoneTag}</span>
                    <button type="button" class="sc-ok-btn" ${!it.rank ? 'disabled' : ''} title="${it.counted ? 'Keep counted &amp; clear chip (C)' : 'Count card into engine (C)'}">✓</button>
                    <button type="button" class="sc-neg-btn" title="Cancel from stats &amp; reject as NOT A CARD (sends negative sample to Trainer)">⊘</button>
                    <button type="button" class="st-del" title="${it.counted ? 'Cancel &amp; revert from stats' : 'Dismiss'}">✕</button>
                </div>`;
            }).join('');

            strip.querySelectorAll('.scan-confirm-chip').forEach(el => {
                const id = parseInt(el.dataset.id, 10);
                el.addEventListener('click', (e) => {
                    if (e.target.tagName === 'SELECT' || e.target.tagName === 'BUTTON') return;
                    window.BJScanner.selectQueueItem(id);
                });
                const rSel = el.querySelector('.sc-rank-sel');
                if (rSel) {
                    rSel.addEventListener('change', () => {
                        window.BJScanner.updateQueueItem(id, { rank: rSel.value });
                    });
                }
                const sBtn = el.querySelector('.sc-suit-btn');
                if (sBtn) {
                    sBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        window.BJScanner.cycleQueueItemSuit(id);
                    });
                }
                const okBtn = el.querySelector('.sc-ok-btn');
                if (okBtn) {
                    okBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        window.BJScanner.confirmQueueItem(id);
                    });
                }
                const negBtn = el.querySelector('.sc-neg-btn');
                if (negBtn) {
                    negBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        window.BJScanner.dismissDetection(id, true, 'not_card');
                    });
                }
                const delBtn = el.querySelector('.st-del');
                if (delBtn) {
                    delBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        window.BJScanner.dismissDetection(id, true, 'duplicate');
                    });
                }
            });
            return;
        }

        const isPaired = (st.syncMode === 'paired');
        const items = isPaired ? st.pairedQueue : st.recentDetections;
        if (!items || items.length === 0) {
            strip.innerHTML = `<span class="scanner-empty-hint">${
                !st.streaming
                    ? 'Click "Select Source" (YouTube tab/window or casino popup) or "Load Video".'
                    : (isPaired ? 'Queue ready — scanned cards appear here to pair with your next keystroke.' : 'Suit Auto-Count active — scanned suits appear here automatically.')
            }</span>`;
            return;
        }

        strip.innerHTML = items.map((it) => {
            const isRed = (it.color === 'R');
            const suitCode = String(it.suit || '').toUpperCase();
            const suitCls = ['S', 'C', 'H', 'D', 'R', 'B'].includes(suitCode) ? ` st-suit-${suitCode.toLowerCase()}` : '';
            const selCls = (isPaired && it.id === st.selectedQueueId) ? ' selected' : '';
            const zoneTag = it.seat ? `S${it.seat}` : (it.zone === 'dealer' ? 'D' : (it.zone === 'hole' ? 'H' : 'P'));
            const rankTxt = it.boundRank ? `${escHtml(it.boundRank)}` : (it.rank ? `${escHtml(it.rank)}` : '');
            const suitTxt = escHtml(glyphs[it.suit] || it.suit);
            const imgHtml = it.thumbUrl ? `<img src="${it.thumbUrl}" alt="">` : '';
            const tip = isPaired
                ? 'Click to select for next typed rank · Right-click to cycle suit · × to discard'
                : 'Recent scanned suit · Click × to undo this scan';
            return `<div class="scan-thumb ${isRed ? 'st-red' : 'st-blk'}${suitCls}${selCls}" data-id="${it.id}" data-paired="${isPaired ? '1' : '0'}" title="${tip}">
                ${imgHtml}
                <span class="st-suit">${rankTxt}<span class="st-suit-glyph">${suitTxt}</span></span>
                <span class="st-zone">${zoneTag}</span>
                <button type="button" class="st-del" data-del="${it.id}" title="Remove scan">✕</button>
            </div>`;
        }).join('');

        strip.querySelectorAll('.scan-thumb').forEach(el => {
            const id = parseInt(el.dataset.id, 10);
            const pairedFlag = el.dataset.paired === '1';
            el.addEventListener('click', (e) => {
                if (e.target && e.target.dataset && e.target.dataset.del) {
                    e.stopPropagation();
                    window.BJScanner.dismissDetection(id, pairedFlag, 'duplicate');
                    return;
                }
                if (pairedFlag) window.BJScanner.selectQueueItem(id);
            });
            el.addEventListener('contextmenu', (e) => {
                if (!pairedFlag) return;
                e.preventDefault();
                window.BJScanner.cycleQueueItemSuit(id);
            });
        });
    }

    document.querySelectorAll('.card-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            sendManualCard(btn.dataset.card);
        });
    });

    // 7-Seat Table Position Buttons (reverse 7 -> 1):
    // Left-click neutral -> Green (player = 1); Right-click neutral -> Blue (other = 2);
    // Clicking any colored seat (left or right) -> Neutral (empty = 0).
    document.querySelectorAll('.seat-btn').forEach(btn => {
        const idx = parseInt(btn.dataset.seat, 10) - 1;
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            seats[idx] = (seats[idx] === 0) ? 1 : 0;
            sendSeats();
        });
        btn.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            seats[idx] = (seats[idx] === 0) ? 2 : 0;
            sendSeats();
        });
    });

    btnAutoFlow.addEventListener('click', toggleAutoFlow);
    btnNextMode.addEventListener('click', () => stepMode(1));
    btnSplitHand.addEventListener('click', () => send({ type: 'split_hand' }));
    $('btnUndoMode').addEventListener('click', () => send({ type: 'undo', mode: activeMode }));
    $('btnUndoGlobal').addEventListener('click', () => send({ type: 'undo' }));
    $('btnClearCol').addEventListener('click', () => setPinnedCol(null));
    $('btnResetTop').addEventListener('click', () => {
        send({ type: 'reset' });
        if (window.BJScanner) window.BJScanner.onShoeReset();
        setMode('SHARED');
        setPinnedCol(null);
    });
    $('btnRoundEnd').addEventListener('click', () => {
        if (window.BJScanner) window.BJScanner.onRoundBoundary();
        send({ type: 'round_end' });
        setMode('SHARED');
    });

    if (btnGridPreDeal) {
        btnGridPreDeal.addEventListener('click', () => {
            gridPreDeal = !gridPreDeal;
            localStorage.setItem('bj_grid_predeal', String(gridPreDeal));
            renderGridModeBtn();
            send({ type: 'grid_mode', preDeal: gridPreDeal });
        });
    }

    kellySlider.addEventListener('input', () => {
        const f = parseFloat(kellySlider.value);
        kellyFracLabel.textContent = kellyLabel(f, currentBettingMode);
        localStorage.setItem('bj_kellyFrac', String(f));
        send({ type: 'kelly', fraction: f });
    });

    if (bettingModeSelect) {
        bettingModeSelect.addEventListener('change', (e) => {
            if (e.target && e.target.blur) e.target.blur();
            const v = bettingModeSelect.value;
            currentBettingMode = v;
            localStorage.setItem('bj_bettingMode', v);
            send({ type: 'kelly', bettingMode: v });
        });
    }
    if (skipPolicySelect) {
        skipPolicySelect.addEventListener('change', (e) => {
            if (e.target && e.target.blur) e.target.blur();
            const v = skipPolicySelect.value;
            localStorage.setItem('bj_skipPolicy', v);
            send({ type: 'kelly', skipPolicy: v });
        });
    }
    if (wongOutSelect) {
        wongOutSelect.addEventListener('change', (e) => {
            if (e.target && e.target.blur) e.target.blur();
            const parsed = parseWongOutOption(wongOutSelect.value);
            localStorage.setItem('bj_wongOutEdge', String(parsed.wongOutEdge));
            localStorage.setItem('bj_wongOutAdaptive', String(parsed.wongOutAdaptive));
            send({ type: 'kelly', wongOutEdge: parsed.wongOutEdge, wongOutAdaptive: parsed.wongOutAdaptive });
        });
    }
    if (dynamicSpreadSelect) {
        dynamicSpreadSelect.addEventListener('change', (e) => {
            if (e.target && e.target.blur) e.target.blur();
            const dsm = parseInt(dynamicSpreadSelect.value, 10) || 1;
            localStorage.setItem('bj_dynamicSpreadMax', String(dsm));
            send({ type: 'kelly', dynamicSpreadMax: dsm });
        });
    }
    if (chkCombineBustIt) {
        chkCombineBustIt.addEventListener('change', () => {
            localStorage.setItem('bj_combineBustIt', String(chkCombineBustIt.checked));
            send({ type: 'kelly', combineBustIt: chkCombineBustIt.checked });
        });
    }
    if (chipStepSelect) {
        chipStepSelect.addEventListener('change', (e) => {
            if (e.target && e.target.blur) e.target.blur();
            const v = parseFloat(chipStepSelect.value);
            localStorage.setItem('bj_chipStep', String(v));
            send({ type: 'kelly', chipStep: v });
        });
    }
    if (btnRoundPlayed) {
        btnRoundPlayed.addEventListener('click', () => {
            if (window.BJScanner) window.BJScanner.onRoundBoundary();
            send({ type: 'round_played' });
            if (workflow === 'hand') setMode('SHARED');
        });
    }
    if (btnRoundSkipped) {
        btnRoundSkipped.addEventListener('click', () => {
            if (window.BJScanner) window.BJScanner.onRoundBoundary();
            send({ type: 'round_skipped' });
            if (workflow === 'hand') setMode('SHARED');
        });
    }
    if (btnMicroPreset) {
        btnMicroPreset.addEventListener('click', () => {
            const curBr = parseFloat(bankrollInput.value);
            const useBr = (isFinite(curBr) && curBr >= 20 && curBr <= 250) ? curBr : 100;
            localStorage.setItem('bj_bankroll', String(useBr));
            localStorage.setItem('bj_minbet', '1');
            localStorage.setItem('bj_maxbet', '5');
            localStorage.setItem('bj_bettingMode', 'ramp');
            localStorage.setItem('bj_skipPolicy', '1in2');
            localStorage.setItem('bj_chipStep', '1');
            localStorage.setItem('bj_kellyFrac', '0.25');
            localStorage.setItem('bj_wongOutEdge', '-0.008');
            localStorage.setItem('bj_wongOutAdaptive', 'true');
            localStorage.setItem('bj_combineBustIt', 'true');
            localStorage.removeItem('bj_sbMin');
            localStorage.removeItem('bj_sbMax');
            send({ type: 'micro_preset', bankroll: useBr });
        });
    }

    function bindNumericInput(el, storageKey, payloadKey, minVal) {
        if (!el) return;
        el.addEventListener('change', () => {
            const v = Math.max(minVal, parseFloat(el.value) || minVal);
            el.value = v;
            localStorage.setItem(storageKey, String(v));
            const obj = { type: 'kelly' };
            obj[payloadKey] = v;
            send(obj);
        });
        el.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') el.blur();
        });
    }
    bindNumericInput(bankrollInput, 'bj_bankroll', 'bankroll', 0);
    bindNumericInput(minBetInput, 'bj_minbet', 'minBet', 0.5);
    bindNumericInput(maxBetInput, 'bj_maxbet', 'maxBet', 1);

    function bindOptionalLimitInput(el, storageKey, payloadKey) {
        if (!el) return;
        el.addEventListener('change', () => {
            const raw = parseFloat(el.value);
            const v = (isFinite(raw) && raw > 0) ? Math.round(raw * 100) / 100 : 0;
            el.value = v > 0 ? v : '';
            if (v > 0) localStorage.setItem(storageKey, String(v));
            else localStorage.removeItem(storageKey);
            const obj = { type: 'kelly' };
            obj[payloadKey] = v;
            send(obj);
        });
        el.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') el.blur();
        });
    }
    bindOptionalLimitInput(sideBetMinInput, 'bj_sbMin', 'sideBetMin');
    bindOptionalLimitInput(sideBetMaxInput, 'bj_sbMax', 'sideBetMax');

    if (penetrationSelect) {
        penetrationSelect.addEventListener('change', (e) => {
            if (e.target && e.target.blur) e.target.blur();
            const p = parseFloat(penetrationSelect.value);
            localStorage.setItem('bj_penetration', String(p));
            send({ type: 'kelly', penetration: p });
        });
    }

    chkRiskAverse.addEventListener('change', () => {
        localStorage.setItem('bj_riskAverse', String(chkRiskAverse.checked));
        send({ type: 'kelly', riskAverse: chkRiskAverse.checked });
    });

    function sendSettings(e) {
        if (e && e.target && typeof e.target.blur === 'function') e.target.blur();
        const sa = $('setSplitAces').value;
        const charlie = $('setCharlie').value === 'true';
        const fdMode = $('setFreeDouble') ? $('setFreeDouble').value : 'off';
        const fsMode = $('setFreeSplit') ? $('setFreeSplit').value : 'off';
        const deckVar = $('setNo910') ? $('setNo910').value : 'standard';
        send({
            type: 'settings',
            decks: parseInt($('setDecks').value, 10),
            h17: $('setSoft17').value === 'h17',
            das: $('setDas').value === 'true',
            enhc: $('setEnhc').value === 'true',
            maxSplits: parseInt($('setMaxSplits').value, 10),
            hitSplitAces: (sa === 'hit' || sa === 'both'),
            resplitAces: (sa === 'rsa' || sa === 'both'),
            lateSurrender: $('setSurrender').value === 'true',
            sixCardCharlie: charlie,
            blackjackPayout: parseFloat($('setBjPayout').value),
            noNinesAndTens: deckVar === 'no910',
            noTens: deckVar === 'no10',
            tripleQuadruple: $('setTripleQuad') ? ($('setTripleQuad').value === 'true') : false,
            dealerPush22: $('setPush22') ? ($('setPush22').value === 'true') : false,
            freeDouble: fdMode !== 'off',
            restrictPaidDouble: fdMode === 'evo',
            freeSplit: fsMode !== 'off',
            restrictSplitTens: fsMode === 'evo',
            player21AlwaysWins: $('setP21Wins') ? ($('setP21Wins').value === 'true') : false,
            doubleOnAnyCards: $('setDblAny') ? ($('setDblAny').value === 'true') : false,
            funFunBonuses: $('setFunBonuses') ? ($('setFunBonuses').value === 'true') : false
        });
    }

    ['setDecks', 'setSoft17', 'setDas', 'setEnhc', 'setMaxSplits',
     'setSplitAces', 'setSurrender', 'setCharlie', 'setBjPayout',
     'setNo910', 'setTripleQuad', 'setPush22', 'setFreeDouble', 'setFreeSplit',
     'setP21Wins', 'setDblAny', 'setFunBonuses'].forEach(id => {
        const el = $(id);
        if (el) el.addEventListener('change', sendSettings);
    });

    $('btnReset').addEventListener('click', () => {
        send({ type: 'reset' });
        if (window.BJScanner) window.BJScanner.onShoeReset();
        setMode('SHARED');
        setPinnedCol(null);
    });

    // Stealth Scanner UI Event Bindings
    if ($('btnToggleScanner')) {
        $('btnToggleScanner').addEventListener('click', () => {
            scannerBarOpen = !scannerBarOpen;
            localStorage.setItem('bj_scanner_open', String(scannerBarOpen));
            if (window.BJScanner) renderScannerUi(window.BJScanner.getState());
        });
    }
    if ($('btnScanSource')) {
        $('btnScanSource').addEventListener('click', () => {
            if (window.BJScanner) window.BJScanner.startCapture(true);
        });
    }
    if ($('btnScanFile') && $('inpScanVideoFile')) {
        $('btnScanFile').addEventListener('click', () => {
            $('inpScanVideoFile').click();
        });
    }
    if ($('btnScanCalib')) {
        $('btnScanCalib').addEventListener('click', () => {
            if (window.BJScanner) window.BJScanner.openCalibrationModal();
        });
    }
    if ($('scannerConfigBadge')) {
        $('scannerConfigBadge').addEventListener('click', () => {
            if (window.BJScanner) window.BJScanner.openCalibrationModal();
        });
    }
    if ($('btnScanPause')) {
        $('btnScanPause').addEventListener('click', () => {
            if (window.BJScanner) window.BJScanner.togglePause();
        });
    }
    if ($('btnScanStop')) {
        $('btnScanStop').addEventListener('click', () => {
            if (window.BJScanner) window.BJScanner.stopCapture();
        });
    }
    if ($('btnSyncConfirm')) {
        $('btnSyncConfirm').addEventListener('click', () => {
            if (window.BJScanner) window.BJScanner.setSyncMode('confirm');
        });
    }
    if ($('btnSyncAuto')) {
        $('btnSyncAuto').addEventListener('click', () => {
            if (window.BJScanner) window.BJScanner.setSyncMode('auto');
        });
    }
    if ($('btnSyncPaired')) {
        $('btnSyncPaired').addEventListener('click', () => {
            if (window.BJScanner) window.BJScanner.setSyncMode('paired');
        });
    }
    if ($('btnConfirmAllQueue')) {
        $('btnConfirmAllQueue').addEventListener('click', () => {
            if (window.BJScanner) window.BJScanner.confirmAllQueue();
        });
    }
    if ($('btnTier4Suit')) {
        $('btnTier4Suit').addEventListener('click', () => {
            if (window.BJScanner) window.BJScanner.setColorOnlyMode(false);
        });
    }
    if ($('btnTierColor')) {
        $('btnTierColor').addEventListener('click', () => {
            if (window.BJScanner) window.BJScanner.setColorOnlyMode(true);
        });
    }
    if ($('chkScanHole')) {
        $('chkScanHole').addEventListener('change', (e) => {
            if (window.BJScanner) window.BJScanner.setMonitorHole(e.target.checked);
        });
    }
    if ($('chkLogCorrections')) {
        $('chkLogCorrections').addEventListener('change', (e) => {
            if (window.BJScanner) window.BJScanner.setLogCorrections(e.target.checked);
        });
    }
    if ($('btnScanUndo')) {
        $('btnScanUndo').addEventListener('click', () => send({ type: 'suit_undo' }));
    }
    if ($('btnScanResetSuits')) {
        $('btnScanResetSuits').addEventListener('click', () => {
            send({ type: 'suit_reset' });
            if (window.BJScanner) window.BJScanner.onShoeReset();
        });
    }
    ['S', 'C', 'H', 'D'].forEach(code => {
        const pill = $('pillSuit' + code);
        if (!pill) return;
        pill.addEventListener('click', (e) => {
            e.preventDefault();
            send({ type: 'suit_adjust', suit: code, delta: 1 });
        });
        pill.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            send({ type: 'suit_adjust', suit: code, delta: -1 });
        });
    });

    window.addEventListener('keydown', (event) => {
        const key = event.key;
        const code = event.code;
        const isShiftEnter = (key === 'Enter' || code === 'NumpadEnter') && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        if (event.target && (event.target.tagName === 'INPUT' || event.target.tagName === 'TEXTAREA' || event.target.tagName === 'SELECT')) {
            if (!(isShiftEnter && event.target.classList && event.target.classList.contains('sc-rank-sel'))) {
                return;
            }
        }

        if (key === 'Escape') {
            const modal = $('scannerModal');
            if (modal && modal.style.display !== 'none' && window.BJScanner) {
                window.BJScanner.closeCalibrationModal();
                return;
            }
            setPinnedCol(null);
            return;
        }
        if (key === 'Backspace') {
            event.preventDefault();
            send({ type: 'undo', mode: (workflow === 'stream') ? '' : activeMode });
            return;
        }
        if (key === 'u' || key === 'U' || key === '.' || key === ',' || code === 'NumpadDecimal') {
            event.preventDefault();
            send({ type: 'undo' });
            return;
        }
        if (key === 'z' || key === 'Z') {
            event.preventDefault();
            if (window.BJScanner) window.BJScanner.onRoundBoundary();
            send({ type: 'round_played' });
            if (workflow === 'hand') setMode('SHARED');
            return;
        }
        if (key === 'x' || key === 'X') {
            event.preventDefault();
            if (window.BJScanner) window.BJScanner.onRoundBoundary();
            send({ type: 'round_skipped' });
            if (workflow === 'hand') setMode('SHARED');
            return;
        }
        if (key === 'w' || key === 'W') {
            event.preventDefault();
            if (window.BJScanner) window.BJScanner.onRoundBoundary();
            submitHotkeyOutcome('win');
            return;
        }
        if (key === 'l' || key === 'L') {
            event.preventDefault();
            if (window.BJScanner) window.BJScanner.onRoundBoundary();
            submitHotkeyOutcome('loss');
            return;
        }
        if (isShiftEnter) {
            if (window.BJScanner && window.BJScanner.getState) {
                const st = window.BJScanner.getState();
                if (st.syncMode === 'confirm' && st.confirmQueue && st.confirmQueue.length > 0) {
                    event.preventDefault();
                    window.BJScanner.confirmAllQueue();
                    return;
                }
            }
        }
        if ((key === 'c' || key === 'C') && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
            if (window.BJScanner && window.BJScanner.getState) {
                const st = window.BJScanner.getState();
                if (st.syncMode === 'confirm' && st.confirmQueue && st.confirmQueue.length > 0) {
                    event.preventDefault();
                    window.BJScanner.confirmNextInQueue();
                    return;
                }
            }
        }
        if ((key === 'v' || key === 'V') && !event.ctrlKey && !event.metaKey && !event.altKey) {
            if (window.BJScanner && window.BJScanner.getState) {
                const st = window.BJScanner.getState();
                if (st.syncMode === 'confirm' && st.confirmQueue && st.confirmQueue.length > 0) {
                    event.preventDefault();
                    const targetId = st.selectedQueueId || st.confirmQueue[0].id;
                    window.BJScanner.dismissDetection(targetId, true, event.shiftKey ? 'not_card' : 'duplicate');
                    return;
                }
            }
        }
        if (KEY_MAP[key] !== undefined) {
            event.preventDefault();
            sendManualCard(KEY_MAP[key]);
            return;
        }

        if (workflow === 'hand') {
            if (DIRECT_MODE_KEYS[key]) {
                event.preventDefault();
                setMode(DIRECT_MODE_KEYS[key]);
                return;
            }
            if (key === '+' || code === 'NumpadAdd' || key === ' ') {
                event.preventDefault();
                stepMode(event.shiftKey ? -1 : 1);
                return;
            }
            if (key === 'Tab' || key === 'ArrowRight' || key === 'ArrowLeft') {
                event.preventDefault();
                if (lastSplitState.active && lastSplitState.count > 1) {
                    const delta = (key === 'ArrowLeft' || (key === 'Tab' && event.shiftKey)) ? -1 : 1;
                    const nextIdx = (lastSplitState.activeIdx + delta + lastSplitState.count) % lastSplitState.count;
                    send({ type: 'split_select', index: nextIdx });
                } else if (key === 'ArrowRight' || key === 'ArrowLeft') {
                    stepMode(key === 'ArrowLeft' ? -1 : 1);
                }
                return;
            }
            if (key === 'f' || key === 'F') {
                event.preventDefault();
                toggleAutoFlow();
                return;
            }
            if (key === 'n' || key === 'N' || ((key === 'Enter' || code === 'NumpadEnter') && !event.shiftKey)) {
                event.preventDefault();
                if (window.BJScanner) window.BJScanner.onRoundBoundary();
                send({ type: 'round_end' });
                setMode('SHARED');
                return;
            }
            if (key === 'p' || key === 'P') {
                event.preventDefault();
                send({ type: 'split_hand' });
                return;
            }
        }
    });

    if (window.BJScanner && window.BJScanner.init) {
        window.BJScanner.init({
            onSendWs: (payload) => send(payload),
            onStateChange: (st) => renderScannerUi(st),
            getWorkflow: () => workflow,
            getTargetMode: (item) => {
                if (workflow === 'stream') return 'STREAM';
                if (item && item.zone === 'dealer') return prevDealerUp === '' ? 'DEALER' : 'DEALER_DRAW';
                if (item && item.zone === 'player') return prevSharedCount < 2 ? 'SHARED' : 'MY_HIT';
                return activeMode || 'TABLE_HIT';
            },
            getSeats: () => seats.slice()
        });
    }

    if (btnToggleInitDeal) {
        btnToggleInitDeal.addEventListener('click', () => {
            initDealCollapsed = !initDealCollapsed;
            localStorage.setItem('bj_initdeal_collapsed', String(initDealCollapsed));
            syncInitDealCollapsed();
        });
    }

    if (cardLog) {
        cardLog.addEventListener('wheel', (e) => {
            if (cardLog.scrollWidth <= cardLog.clientWidth) return;
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                e.preventDefault();
                cardLog.scrollLeft += e.deltaY;
            }
        }, { passive: false });
    }

    setWorkflow(workflow);
    syncInitDealCollapsed();
    renderAutoFlowBtn();
    renderGridModeBtn();
    renderSeatButtons();
    syncSeatBetRows(1, 5.0, true);
    connect();
    resizeCanvas();
})();
