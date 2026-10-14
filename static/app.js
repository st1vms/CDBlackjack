// app.js — CD Blackjack Telemetry Dashboard frontend.
// Captures card input via a standard web page keydown listener, talks to the
// C++ engine over WebSocket, and renders real-time telemetry.

(function () {
    'use strict';

    // --- Key map (matches example.html) ---
    const KEY_MAP = {
        '1': 'A', '2': '2', '3': '3', '4': '4', '5': '5',
        '6': '6', '7': '7', '8': '8', '9': '9', '0': '10',
        '/': 'J', '*': 'Q', '-': 'K'
    };

    const LABELS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

    // --- Card input mode (mutually exclusive) ---
    // Where the next typed card is routed: SHARED (base hand), DEALER (up-card),
    // MY_HIT (personal hit path), or TABLE_HIT (shoe depletion only).
    let activeMode = 'SHARED';

    // --- DOM refs ---
    const $ = (id) => document.getElementById(id);
    const rcDisplay = $('rcDisplay');
    const tcDisplay = $('tcDisplay');
    const decksDisplay = $('decksDisplay');
    const cardsDisplay = $('cardsDisplay');
    const playerHandEl = $('playerHand');
    const dealerUpEl = $('dealerUp');
    const optimalMoveEl = $('optimalMove');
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
    const cardLog = $('cardLog');
    const tableHitsLog = $('tableHitsLog');
    const connStatus = $('connStatus');
    const deckLegend = $('deckLegend');
    const edgeDisplay = $('edgeDisplay');
    const kellyBetDisplay = $('kellyBetDisplay');
    const kellyFracLabel = $('kellyFracLabel');
    const kellySlider = $('kellySlider');

    // Side bets
    const ev213 = $('ev213');
    const evAnyPair = $('evAnyPair');
    const evHot3 = $('evHot3');
    const evBustIt = $('evBustIt');
    const probBustIt = $('probBustIt');
    const light213 = $('light213');
    const lightAnyPair = $('lightAnyPair');
    const lightHot3 = $('lightHot3');
    const lightBustIt = $('lightBustIt');
    const charlieBanner = $('charlieBanner');

    // --- Deck chart (canvas, no external lib) ---
    const canvas = $('deckChart');
    const ctx = canvas.getContext('2d');
    let deckData = LABELS.map(() => 0);

    function resizeCanvas() {
        const rect = canvas.parentElement.getBoundingClientRect();
        canvas.width = rect.width;
        canvas.height = rect.height;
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
        const barW = chartW / n * 0.7;
        const gap = chartW / n * 0.3;

        // Grid lines
        ctx.strokeStyle = '#333';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 4; i++) {
            const y = pad + chartH - (chartH * i / 4);
            ctx.beginPath();
            ctx.moveTo(pad, y);
            ctx.lineTo(w - pad, y);
            ctx.stroke();
            ctx.fillStyle = '#aaa';
            ctx.font = '10px monospace';
            ctx.textAlign = 'right';
            ctx.fillText(String(Math.round(maxVal * i / 4)), pad - 4, y + 3);
        }

        // Bars
        for (let i = 0; i < n; i++) {
            const val = deckData[i];
            const barH = (val / maxVal) * chartH;
            const x = pad + i * (barW + gap) + gap / 2;
            const y = pad + chartH - barH;
            ctx.fillStyle = 'rgba(33, 150, 243, 0.7)';
            ctx.fillRect(x, y, barW, barH);
            ctx.strokeStyle = 'rgba(33, 150, 243, 1)';
            ctx.strokeRect(x, y, barW, barH);

            // Label
            ctx.fillStyle = '#e0e0e0';
            ctx.font = '11px monospace';
            ctx.textAlign = 'center';
            ctx.fillText(LABELS[i], x + barW / 2, h - pad + 14);
            // Value on top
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

    function connect() {
        ws = new WebSocket(wsUrl());
        ws.onopen = () => {
            connStatus.textContent = 'connected';
            connStatus.className = 'conn ok';
            if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
            // Request initial telemetry so the dashboard shows current state.
            send({ type: 'ping' });
        };
        ws.onmessage = (e) => {
            try {
                // Coalesce: keep only the latest telemetry and render at most
                // once per animation frame. Rapid keystrokes otherwise queue
                // many full re-renders (incl. the canvas chart) per frame.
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

    function send(obj) {
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(obj));
        }
    }

    // --- Rendering ---
    function fmt(v, digits) {
        if (v === null || v === undefined || !isFinite(v)) return '—';
        return v.toFixed(digits === undefined ? 4 : digits);
    }

    function setEv(el, v) {
        if (!isFinite(v)) {
            el.textContent = '—';
            el.className = 'ev-val';
            return;
        }
        el.textContent = fmt(v);
        el.className = 'ev-val ' + (v >= 0 ? 'ev-pos' : 'ev-neg');
    }

    function setLight(el, ev) {
        if (!isFinite(ev)) { el.className = 'light'; return; }
        el.className = 'light ' + (ev > 0 ? 'green' : 'red');
    }

    function render(t) {
        // Stats
        rcDisplay.textContent = t.rc;
        rcDisplay.style.color = t.rc > 0 ? 'var(--green)' : (t.rc < 0 ? 'var(--red)' : 'var(--text)');
        tcDisplay.textContent = fmt(t.tc, 2);
        decksDisplay.textContent = fmt(t.decksRemaining, 2);
        cardsDisplay.textContent = t.totalRemaining;

        // Hand
        playerHandEl.textContent = t.playerHand || '—';
        dealerUpEl.textContent = t.dealerUp || '—';
        optimalMoveEl.textContent = t.best || '—';

        // Six-Card Charlie banner
        charlieBanner.classList.toggle('show', !!t.charlie);

        // EVs
        setEv(evHit, t.ev.hit);
        setEv(evStand, t.ev.stand);
        setEv(evDouble, t.ev.double);
        setEv(evSplit, t.ev.split);
        setEv(evSurrender, t.ev.surrender);

        // Highlight best row
        [rowHit, rowStand, rowDouble, rowSplit, rowSurrender].forEach(r => r.classList.remove('best-row'));
        const bestMap = { Hit: rowHit, Stand: rowStand, Double: rowDouble, Split: rowSplit, Surrender: rowSurrender };
        if (bestMap[t.best]) bestMap[t.best].classList.add('best-row');

        // Deck chart
        if (Array.isArray(t.deck)) {
            // t.deck is a 13-element JSON array: [A,2,3,...,10,J,Q,K]
            deckData = LABELS.map((_, i) => t.deck[i] || 0);
            drawChart();
            // Legend
            deckLegend.innerHTML = LABELS.map((l, i) =>
                `<span>${l}: ${deckData[i]}</span>`
            ).join('');
        }

        // Side bets
        setEv(ev213, t.sideBets.twentyPlus3);
        setLight(light213, t.sideBets.twentyPlus3);
        setEv(evAnyPair, t.sideBets.anyPair);
        setLight(lightAnyPair, t.sideBets.anyPair);
        setEv(evHot3, t.sideBets.hot3);
        setLight(lightHot3, t.sideBets.hot3);
        setEv(evBustIt, t.sideBets.bustIt);
        setLight(lightBustIt, t.sideBets.bustIt);
        probBustIt.textContent = (t.sideBets.bustItProb * 100).toFixed(1) + '%';

        // Kelly
        edgeDisplay.textContent = fmt(t.edge);
        kellyBetDisplay.textContent = fmt(t.kellyBetUnits);

        // Table hits (last 10)
        if (Array.isArray(t.tableHits)) {
            tableHitsLog.textContent = t.tableHits.length ? t.tableHits.join(' ') : '—';
        }
    }

    // --- Kelly slider ---
    function kellyLabel(f) {
        if (f <= 0.01) return 'No bet (0)';
        if (Math.abs(f - 0.25) < 0.01) return 'Quarter-Kelly (0.25)';
        if (Math.abs(f - 0.5) < 0.01) return 'Half-Kelly (0.5)';
        if (Math.abs(f - 1.0) < 0.01) return 'Full-Kelly (1.0)';
        return f.toFixed(2);
    }
    kellySlider.addEventListener('input', () => {
        const f = parseFloat(kellySlider.value);
        kellyFracLabel.textContent = kellyLabel(f);
        send({ type: 'kelly', fraction: f });
    });

    // --- Settings ---
    function sendSettings() {
        send({
            type: 'settings',
            decks: parseInt($('setDecks').value, 10),
            h17: $('setSoft17').value === 'h17',
            das: $('setDas').value === 'true',
            enhc: $('setEnhc').value === 'true',
            lateSurrender: $('setSurrender').value === 'true'
        });
    }
    ['setDecks', 'setSoft17', 'setDas', 'setEnhc', 'setSurrender'].forEach(id => {
        $(id).addEventListener('change', sendSettings);
    });
    $('btnReset').addEventListener('click', () => send({ type: 'reset' }));

    // --- Mode selector (mutually exclusive buttons) ---
    const modeButtons = Array.from(document.querySelectorAll('.mode-btn'));
    modeButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            activeMode = btn.dataset.mode;
            modeButtons.forEach(b => b.classList.toggle('active', b === btn));
        });
    });

    // --- Keydown listener (the simplified keystroke solution) ---
    window.addEventListener('keydown', (event) => {
        const key = event.key;
        // Backspace undoes the last card of the *active* mode, so you can
        // clear the base hand, dealer card, or hit path independently.
        if (key === 'Backspace') {
            event.preventDefault();
            send({ type: 'undo', mode: activeMode });
            return;
        }
        // 'u' / 'U' undoes the most-recently-used mode (global undo).
        if (key === 'u' || key === 'U') {
            event.preventDefault();
            send({ type: 'undo' });
            return;
        }
        // 'n' / 'N' signals the round ended: clears the current hand from
        // active evaluation while keeping the depleted shoe state intact.
        if (key === 'n' || key === 'N') {
            event.preventDefault();
            send({ type: 'round_end' });
            return;
        }
        if (KEY_MAP[key] !== undefined) {
            event.preventDefault();
            send({ type: 'card_input', mode: activeMode, value: KEY_MAP[key] });
        }
    });

    // --- Init ---
    connect();
    resizeCanvas();
})();
