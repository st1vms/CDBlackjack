// static/scanner_heartbeat_worker.js
// Dedicated unthrottled heartbeat worker so live card scanning keeps running at full ~30 FPS
// even when the browser tab is hidden, switched away, minimized, or occluded by another window.
'use strict';

let timerId = null;

self.onmessage = (ev) => {
    const msg = ev && ev.data ? ev.data : {};
    if (msg.cmd === 'start') {
        if (timerId !== null) {
            clearInterval(timerId);
            timerId = null;
        }
        const ms = Math.max(16, Math.min(250, Number(msg.intervalMs) || 33));
        timerId = setInterval(() => {
            self.postMessage({ type: 'tick' });
        }, ms);
    } else if (msg.cmd === 'stop') {
        if (timerId !== null) {
            clearInterval(timerId);
            timerId = null;
        }
    }
};
