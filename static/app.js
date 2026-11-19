// app.js — CD Blackjack Advantage Dashboard frontend.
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
    let activeMode = 'SHARED';
    let autoFlow = localStorage.getItem('bj_autoflow') !== 'false';
    let prevSharedCount = 0;
    let prevDealerUp = '';
    let lastSplitState = { active: false, activeIdx: 0, count: 0 };

    const DEALER_COLS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'A'];

    const $ = (id) => document.getElementById(id);
    const rcDisplay = $('rcDisplay');
    const tcDisplay = $('tcDisplay');
    const decksDisplay = $('decksDisplay');
    const cardsDisplay = $('cardsDisplay');
    const densityDisplay = $('densityDisplay');
    const shoeEdgeDisplay = $('shoeEdgeDisplay');
    const wongBox = $('wongBox');
    const wongDisplay = $('wongDisplay');

    const splitTabs = $('splitTabs');
    const handTotalBadge = $('handTotalBadge');
    const playerHandEl = $('playerHand');
    const dealerUpEl = $('dealerUp');
    const optimalMoveEl = $('optimalMove');
    const deviationBanner = $('deviationBanner');
    const insuranceBanner = $('insuranceBanner');
    const charlieBanner = $('charlieBanner');
    const basicRef = $('basicRef');

    const evHit = $('evHit');
    const evStand = $('evStand');
    const evDouble = $('evDouble');
    const evSplit = $('evSplit');
    const evSurrender = $('evSurrender');
    const rowHit = $('row-hit');
    const rowStand = $('row-stand');
    const rowDouble = $('row-double');
    const rowSplit = $('row-split');
    const rowSurrender = $('row-surrender');

    const bestSideBetBanner = $('bestSideBetBanner');
    const connStatus = $('connStatus');
    const deckLegend = $('deckLegend');
    const bankrollInput = $('bankrollInput');
    const kellySlider = $('kellySlider');
    const kellyFracLabel = $('kellyFracLabel');
    const chkRiskAverse = $('chkRiskAverse');
    const kellyBetDisplay = $('kellyBetDisplay');
    const kellyMetaDisplay = $('kellyMetaDisplay');

    const cardLog = $('cardLog');
    const dealerDrawsLog = $('dealerDrawsLog');
    const tableHitsLog = $('tableHitsLog');
    const btnSplitHand = $('btnSplitHand');
    const btnAutoFlow = $('btnAutoFlow');
    const btnNextMode = $('btnNextMode');
    const mainGrid = $('mainGrid');
    const bottomGrid = $('bottomGrid');
    const panelDeck = $('panelDeck');
    const panelSideKelly = $('panelSideKelly');
    const panelLogs = $('panelLogs');
    const gridInsurance = $('gridInsurance');
    const gridDevCount = $('gridDevCount');
    const gridCellInfo = $('gridCellInfo');
    const tblHard = $('tblHard');
    const tblSoft = $('tblSoft');
    const tblPairs = $('tblPairs');

    // --- Canvas chart ---
    const canvas = $('deckChart');
    const ctx = canvas.getContext('2d');
    let deckData = LABELS.map(() => 0);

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

        for (let i = 0; i < n; i++) {
            const val = deckData[i];
            const barH = (val / maxVal) * chartH;
            const x = pad + i * (barW + gap) + gap / 2;
            const y = pad + chartH - barH;
            const isLow = (i >= 1 && i <= 5);
            const isHigh = (i === 0 || i >= 9);
            ctx.fillStyle = isLow
                ? 'rgba(0, 230, 118, 0.55)'
                : (isHigh ? 'rgba(255, 71, 87, 0.55)' : 'rgba(56, 189, 248, 0.55)');
            ctx.fillRect(x, y, barW, barH);
            ctx.strokeStyle = isLow ? '#00e676' : (isHigh ? '#ff4757' : '#38bdf8');
            ctx.strokeRect(x, y, barW, barH);

            ctx.fillStyle = '#e8ecf2';
            ctx.font = '11px monospace';
            ctx.textAlign = 'center';
            ctx.fillText(LABELS[i], x + barW / 2, h - pad + 14);
            if (val > 0) {
                ctx.fillText(String(val), x + barW / 2, y - 4);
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

    function connect() {
        ws = new WebSocket(wsUrl());
        ws.onopen = () => {
            connStatus.textContent = 'connected';
            connStatus.className = 'conn ok';
            if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
            const savedBankroll = parseFloat(localStorage.getItem('bj_bankroll'));
            if (isFinite(savedBankroll) && savedBankroll >= 0) {
                bankrollInput.value = savedBankroll;
                send({ type: 'kelly', bankroll: savedBankroll });
            } else {
                send({ type: 'ping' });
            }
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

    function setEv(el, v) {
        if (v === null || v === undefined || !isFinite(v)) {
            el.textContent = '—';
            el.className = 'ev-val';
            return;
        }
        el.textContent = (v >= 0 ? '+' : '') + v.toFixed(4);
        el.className = 'ev-val ' + (v >= 0 ? 'ev-pos' : 'ev-neg');
    }

    function setLight(el, ev) {
        if (ev === null || ev === undefined || !isFinite(ev)) { el.className = 'light'; return; }
        el.className = 'light ' + (ev > 0 ? 'green' : 'red');
    }

    function renderCardChips(el, list) {
        if (!Array.isArray(list) || list.length === 0) {
            el.textContent = '—';
            return;
        }
        el.innerHTML = list.map((lbl) => {
            let cls = 'tag-neu';
            if (['2', '3', '4', '5', '6'].includes(lbl)) cls = 'tag-low';
            else if (['10', 'J', 'Q', 'K', 'A'].includes(lbl)) cls = 'tag-high';
            return `<span class="${cls}">${lbl}</span>`;
        }).join(' ');
    }

    function kellyLabel(f) {
        if (f <= 0.01) return 'No bet (0)';
        if (Math.abs(f - 0.25) < 0.01) return 'Quarter-Kelly (0.25)';
        if (Math.abs(f - 0.5) < 0.01) return 'Half-Kelly (0.5)';
        if (Math.abs(f - 1.0) < 0.01) return 'Full-Kelly (1.0)';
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

    function setWorkflow(wf) {
        workflow = (wf === 'hand') ? 'hand' : 'stream';
        localStorage.setItem('bj_workflow', workflow);
        document.body.className = (workflow === 'stream') ? 'wf-stream' : 'wf-hand';
        document.querySelectorAll('.wf-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.wf === workflow);
        });
        if (workflow === 'stream') {
            bottomGrid.insertBefore(panelDeck, panelLogs);
        } else {
            mainGrid.insertBefore(panelDeck, panelSideKelly);
        }
        requestAnimationFrame(resizeCanvas);
    }

    function setPinnedCol(col) {
        pinnedCol = col;
        if (lastGridData) renderGrid(lastGridData);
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
                const devCls = cell.d ? ' is-dev' : '';
                const pinCls = (pinnedCol === c) ? ' col-pinned' : (pinnedCol !== null ? ' col-dim' : '');
                const label = cell.a + (cell.d ? '*' : '');
                const gainStr = cell.d ? ` | Basic: ${cell.b} (+${(cell.g * 100).toFixed(2)}% EV)` : '';
                const tip = `${row.l} vs ${DEALER_COLS[c]} → ${cell.a} (EV ${cell.ev.toFixed(4)}${gainStr})`;
                html += `<td class="cell gc-${cell.a}${devCls}${pinCls}" data-col="${c}" data-tip="${tip}" title="${tip}">${label}</td>`;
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

    function renderGrid(grid) {
        if (!grid) return;
        lastGridData = grid;
        const bjPct = (grid.dealerBjProb * 100).toFixed(1);
        gridInsurance.className = 'grid-ins ' + (grid.takeInsurance ? 'pos' : 'neg');
        gridInsurance.textContent = grid.takeInsurance
            ? `INS vs A: TAKE +EV (${fmtPct(grid.insuranceEv, 2)} | BJ ${bjPct}%)`
            : `INS vs A: NO (${fmtPct(grid.insuranceEv, 2)} | BJ ${bjPct}%)`;

        gridDevCount.className = 'grid-dev-count' + (grid.deviationCount > 0 ? ' has-dev' : '');
        gridDevCount.textContent = `CD Deviations: ${grid.deviationCount}`;

        renderGridTable(tblHard, grid.hard);
        renderGridTable(tblSoft, grid.soft);
        renderGridTable(tblPairs, grid.pairs);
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
        cardsDisplay.textContent = t.totalRemaining;
        densityDisplay.textContent = `10s: ${fmt(t.tenDensity, 1)}% · As: ${fmt(t.aceDensity, 1)}%`;

        const pr = t.preRound || {};
        shoeEdgeDisplay.textContent = fmtPct(pr.edge, 2);
        shoeEdgeDisplay.style.color = (pr.edge > 0) ? 'var(--green)' : 'var(--red)';

        wongDisplay.textContent = pr.betSignal || '—';
        wongBox.classList.toggle('wong-in', !!pr.wongIn);
        wongBox.classList.toggle('wong-out', !pr.wongIn);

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
                    H${i + 1}: ${h.cards} (${h.soft ? 'S' : ''}${h.total})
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
        playerHandEl.textContent = t.playerHand || '—';
        dealerUpEl.textContent = t.dealerUp || '—';
        if (t.handTotal > 0) {
            if (t.handTotal > 21) {
                handTotalBadge.textContent = `BUST (${t.handTotal})`;
            } else if (!sp.active && t.handTotal === 21 && t.playerHand && t.playerHand.split('+').length === 2) {
                handTotalBadge.textContent = 'BLACKJACK';
            } else {
                handTotalBadge.textContent = `${t.handSoft ? 'Soft' : 'Hard'} ${t.handTotal}`;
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
        } else if (moveText === 'Stand') moveClass += ' mv-stand';
        else if (moveText === 'Double' || moveText === 'Split') moveClass += ' mv-double';
        else if (moveText === 'Surrender') moveClass += ' mv-surrender';
        optimalMoveEl.textContent = moveText.toUpperCase();
        optimalMoveEl.className = moveClass;

        // Deviation banner
        if (t.isDeviation && t.deviationNote) {
            deviationBanner.style.display = 'block';
            deviationBanner.className = 'alert-banner dev';
            deviationBanner.textContent = `${t.deviationNote} (${fmtPct(t.deviationGain, 2)} EV)`;
        } else if (t.deviationNote) {
            deviationBanner.style.display = 'block';
            deviationBanner.className = 'alert-banner dev';
            deviationBanner.textContent = t.deviationNote;
        } else {
            deviationBanner.style.display = 'none';
        }

        // Insurance / Even Money banner
        const ins = t.insurance || {};
        if (ins.available) {
            insuranceBanner.style.display = 'block';
            const bjPct = (ins.dealerBjProb * 100).toFixed(1);
            if (ins.evenMoneyAvailable) {
                insuranceBanner.className = 'alert-banner ' + (ins.takeEvenMoney ? 'pos' : 'neg');
                insuranceBanner.textContent = ins.takeEvenMoney
                    ? `TAKE EVEN MONEY (Dealer BJ ${bjPct}% > 33.3% | Ins EV ${fmtPct(ins.ev, 2)})`
                    : `DECLINE EVEN MONEY (Dealer BJ ${bjPct}% <= 33.3% | Ins EV ${fmtPct(ins.ev, 2)})`;
            } else {
                insuranceBanner.className = 'alert-banner ' + (ins.take ? 'pos' : 'neg');
                insuranceBanner.textContent = ins.take
                    ? `TAKE INSURANCE +EV (Dealer BJ ${bjPct}% | EV ${fmtPct(ins.ev, 2)})`
                    : `NO INSURANCE (Dealer BJ ${bjPct}% | EV ${fmtPct(ins.ev, 2)})`;
            }
        } else {
            insuranceBanner.style.display = 'none';
        }

        charlieBanner.classList.toggle('show', !!t.charlie);

        // EV table
        setEv(evHit, t.ev.hit);
        setEv(evStand, t.ev.stand);
        setEv(evDouble, t.ev.double);
        setEv(evSplit, t.ev.split);
        setEv(evSurrender, t.ev.surrender);
        [rowHit, rowStand, rowDouble, rowSplit, rowSurrender].forEach(r => r.classList.remove('best-row'));
        const bestMap = { Hit: rowHit, Stand: rowStand, Double: rowDouble, Split: rowSplit, Surrender: rowSurrender };
        if (bestMap[t.best]) bestMap[t.best].classList.add('best-row');
        basicRef.textContent = `Static Basic Strategy: ${t.basicStrategy || '—'}`;

        // Deck chart
        if (Array.isArray(t.deck)) {
            deckData = LABELS.map((_, i) => t.deck[i] || 0);
            drawChart();
            deckLegend.innerHTML = LABELS.map((l, i) => `<span>${l}: ${deckData[i]}</span>`).join('');
        }

        // Side Bets
        const sb = t.sideBets || {};
        if (sb.anyProfitable) {
            bestSideBetBanner.className = 'sidebet-banner profitable';
            bestSideBetBanner.textContent = `BET NOW (+EV): ${sb.bestName} (${fmtPct(sb.bestEv, 2)} | Kelly: ${fmt(sb.bestKelly * 100, 2)}% / €${fmt(sb.bestKellyAmount, 2)})`;
        } else {
            bestSideBetBanner.className = 'sidebet-banner';
            bestSideBetBanner.textContent = `SKIP SIDE BETS (Closest: ${sb.bestName || '—'} ${fmtPct(sb.bestEv, 2)})`;
        }

        const renderSideBet = (rowId, evId, metaId, lightId, data) => {
            const row = $(rowId);
            if (!data || !data.applicable) {
                row.classList.add('sb-hidden');
                row.classList.remove('sb-hot');
                return;
            }
            row.classList.remove('sb-hidden');
            row.classList.toggle('sb-hot', !!data.profitable);
            const evEl = $(evId);
            evEl.textContent = fmtPct(data.ev, 2);
            evEl.className = 'sidebet-ev ' + (data.ev > 0 ? 'ev-pos' : 'ev-neg');
            setLight($(lightId), data.ev);
            $(metaId).textContent = `Win: ${(data.winProb * 100).toFixed(2)}% · Kelly: ${data.profitable ? (data.kellyUnits * 100).toFixed(2) + '% (€' + fmt(data.kellyAmount, 2) + ')' : '0'}`;
        };

        renderSideBet('sb-anyPair', 'evAnyPair', 'metaAnyPair', 'lightAnyPair', sb.anyPair);
        renderSideBet('sb-perfectPairs', 'evPerfectPairs', 'metaPerfectPairs', 'lightPerfectPairs', sb.perfectPairs);
        renderSideBet('sb-bustIt', 'evBustIt', 'metaBustIt', 'lightBustIt', sb.bustIt);
        renderSideBet('sb-hot3', 'evHot3', 'metaHot3', 'lightHot3', sb.hot3);
        renderSideBet('sb-twentyOnePlus3', 'ev21Plus3', 'meta21Plus3', 'light21Plus3', sb.twentyOnePlus3);

        const liveBustEl = $('liveBustIt');
        if (sb.bustIt && sb.bustIt.applicable && t.dealerUp) {
            liveBustEl.style.display = 'block';
            liveBustEl.textContent = `Live vs ${t.dealerUp}: Bust ${(sb.liveDealerBustProb * 100).toFixed(1)}% · EV ${fmtPct(sb.liveBustItEv, 2)}`;
        } else {
            liveBustEl.style.display = 'none';
        }

        // Kelly section
        kellySlider.value = t.kellyFraction;
        kellyFracLabel.textContent = kellyLabel(t.kellyFraction);
        chkRiskAverse.checked = !!t.riskAverse;
        if (document.activeElement !== bankrollInput && isFinite(t.bankroll)) {
            bankrollInput.value = Math.round(t.bankroll * 100) / 100;
        }
        const betPct = (pr.kellyBetUnits || 0) * 100;
        const betAmt = pr.kellyBetAmount || 0;
        kellyBetDisplay.textContent = `${betPct.toFixed(2)}% (€${betAmt.toFixed(2)})`;
        kellyBetDisplay.style.color = betPct > 0 ? 'var(--green)' : 'var(--muted)';
        const n0Str = (pr.n0 !== null && isFinite(pr.n0)) ? Math.round(pr.n0).toLocaleString() : '∞';
        kellyMetaDisplay.textContent = `${fmt(pr.variance, 2)} / ${n0Str} / ${fmt(pr.score, 3)}`;

        // Card logs
        renderCardChips(cardLog, t.recentCards);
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

            // Highlight active table mode button (classic vs infinite)
            const isInf = (rl.preset === 'infinite');
            document.querySelectorAll('.preset-btn').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.preset === rl.preset);
            });
            const lblShared = $('lblSharedMode');
            if (lblShared) {
                lblShared.textContent = isInf ? 'Base Hand / Shared' : 'My Initial Hand';
            }
        }
    }

    // --- Event Listeners ---
    // Blur clicked buttons immediately so Space/Enter never re-triggers them.
    document.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('button') : null;
        if (btn) btn.blur();
    });

    document.querySelectorAll('.wf-btn').forEach(btn => {
        btn.addEventListener('click', () => setWorkflow(btn.dataset.wf));
    });

    document.querySelectorAll('.preset-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            send({ type: 'preset', name: btn.dataset.preset });
            setMode('SHARED');
        });
    });

    document.querySelectorAll('.mode-btn').forEach(btn => {
        btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });

    document.querySelectorAll('.card-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const targetMode = (workflow === 'stream') ? 'STREAM' : activeMode;
            send({ type: 'card_input', mode: targetMode, value: btn.dataset.card });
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
        setMode('SHARED');
        setPinnedCol(null);
    });
    $('btnRoundEnd').addEventListener('click', () => {
        send({ type: 'round_end' });
        setMode('SHARED');
    });

    kellySlider.addEventListener('input', () => {
        const f = parseFloat(kellySlider.value);
        kellyFracLabel.textContent = kellyLabel(f);
        send({ type: 'kelly', fraction: f });
    });

    bankrollInput.addEventListener('change', () => {
        const v = Math.max(0, parseFloat(bankrollInput.value) || 0);
        bankrollInput.value = v;
        localStorage.setItem('bj_bankroll', String(v));
        send({ type: 'kelly', bankroll: v });
    });
    bankrollInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') bankrollInput.blur();
    });

    chkRiskAverse.addEventListener('change', () => {
        send({ type: 'kelly', riskAverse: chkRiskAverse.checked });
    });

    function sendSettings(e) {
        if (e && e.target && typeof e.target.blur === 'function') e.target.blur();
        const sa = $('setSplitAces').value;
        const charlie = $('setCharlie').value === 'true';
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
            blackjackPayout: parseFloat($('setBjPayout').value)
        });
    }

    ['setDecks', 'setSoft17', 'setDas', 'setEnhc', 'setMaxSplits',
     'setSplitAces', 'setSurrender', 'setCharlie', 'setBjPayout'].forEach(id => {
        $(id).addEventListener('change', sendSettings);
    });

    $('btnReset').addEventListener('click', () => {
        send({ type: 'reset' });
        setMode('SHARED');
        setPinnedCol(null);
    });

    window.addEventListener('keydown', (event) => {
        if (event.target && (event.target.tagName === 'INPUT' || event.target.tagName === 'TEXTAREA' || event.target.tagName === 'SELECT')) {
            return;
        }
        const key = event.key;
        const code = event.code;

        if (key === 'Escape') {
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
        if (KEY_MAP[key] !== undefined) {
            event.preventDefault();
            const targetMode = (workflow === 'stream') ? 'STREAM' : activeMode;
            send({ type: 'card_input', mode: targetMode, value: KEY_MAP[key] });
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
            if (key === 'n' || key === 'N' || key === 'Enter' || code === 'NumpadEnter') {
                event.preventDefault();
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

    setWorkflow(workflow);
    renderAutoFlowBtn();
    connect();
    resizeCanvas();
})();
