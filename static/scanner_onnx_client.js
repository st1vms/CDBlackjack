// scanner_onnx_client.js — Main-thread async bridge for Classic 7 ONNX / YOLO Web Worker
// Shared by both Live Scanner (scanner.js) and Trainer Studio (trainer.js).
(function (root, factory) {
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = factory();
    } else {
        root.BJOnnxClient = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    function createOnnxClient(opts) {
        const workerUrl = (opts && opts.workerUrl) || 'scanner_onnx_worker.js?v=2';
        let worker = null;
        let nextReqId = 1;
        const pending = new Map();
        let inFlightInfer = false;

        const state = {
            modelType: 'classic',
            hasOnnx: false,
            ready: false,
            loading: false,
            provider: 'none',
            onnxBytes: 0,
            onnxMtime: 0,
            inputW: 640,
            inputH: 640,
            meta: null,
            loadMs: 0,
            lastInferMs: 0,
            lastError: ''
        };

        function ensureWorker() {
            if (worker) return worker;
            if (typeof Worker === 'undefined') throw new Error('Web Workers unavailable');
            worker = new Worker(workerUrl);
            worker.onmessage = (ev) => {
                const d = ev.data || {};
                const p = pending.get(d.reqId);
                if (!p) return;
                pending.delete(d.reqId);
                p.resolve(d);
            };
            worker.onerror = (err) => {
                const msg = (err && err.message) ? err.message : 'ONNX worker error';
                state.lastError = msg;
                state.ready = false;
                state.loading = false;
                inFlightInfer = false;
                for (const p of pending.values()) p.reject(new Error(msg));
                pending.clear();
            };
            return worker;
        }

        function postRpc(payload, transferables) {
            const w = ensureWorker();
            const reqId = nextReqId++;
            return new Promise((resolve, reject) => {
                pending.set(reqId, { resolve, reject });
                w.postMessage(Object.assign({ reqId }, payload), transferables || []);
            });
        }

        async function refreshStatus(modelType) {
            const mt = modelType || state.modelType || 'classic';
            state.modelType = mt;
            const resp = await fetch(`/api/scanner/${mt}/onnx`, { cache: 'no-store' });
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const info = await resp.json();
            state.hasOnnx = !!info.hasOnnx;
            state.onnxBytes = info.onnxBytes || 0;
            state.onnxMtime = info.onnxMtime || 0;
            state.meta = (info.meta && typeof info.meta === 'object') ? info.meta : null;
            if (!state.hasOnnx) {
                state.ready = false;
                state.provider = 'none';
            }
            return getStatus();
        }

        async function loadForModel(modelType, loadOpts) {
            const mt = modelType || 'classic';
            const lo = loadOpts || {};
            state.modelType = mt;
            state.lastError = '';
            try {
                const info = await refreshStatus(mt);
                if (!info.hasOnnx) {
                    await unload();
                    return getStatus();
                }
                if (!lo.force && state.ready && state.onnxMtime === info.onnxMtime && state.onnxBytes === info.onnxBytes) {
                    return getStatus();
                }
                state.loading = true;
                state.ready = false;
                const modelUrl = `/api/scanner/${mt}/onnx/model.onnx?t=${info.onnxMtime || Date.now()}`;
                const res = await postRpc({
                    type: 'load',
                    modelUrl,
                    meta: info.meta || {},
                    preferWebGpu: lo.preferWebGpu !== false
                });
                state.loading = false;
                if (res && res.ok) {
                    state.ready = true;
                    state.provider = res.provider || 'wasm';
                    state.inputW = res.inputW || 640;
                    state.inputH = res.inputH || 640;
                    state.loadMs = res.loadMs || 0;
                    state.lastError = '';
                } else {
                    const errMsg = (res && res.error) || 'Failed to load ONNX model';
                    // Reset the worker if WASM init failed so a subsequent retry starts cleanly
                    if (/initializeWebAssembly|initWasm/i.test(errMsg)) dispose();
                    state.ready = false;
                    state.provider = 'none';
                    state.lastError = errMsg;
                }
            } catch (err) {
                state.loading = false;
                state.ready = false;
                state.provider = 'none';
                state.lastError = (err && err.message) ? err.message : String(err);
            }
            return getStatus();
        }

        async function unload() {
            state.ready = false;
            state.loading = false;
            state.provider = 'none';
            inFlightInfer = false;
            if (worker) {
                try { await postRpc({ type: 'unload' }); } catch (_) {}
            }
            return getStatus();
        }

        function dispose() {
            state.ready = false;
            state.loading = false;
            state.provider = 'none';
            inFlightInfer = false;
            if (worker) {
                try { worker.terminate(); } catch (_) {}
                worker = null;
            }
            for (const p of pending.values()) p.reject(new Error('ONNX client disposed'));
            pending.clear();
        }

        async function inferZone(rgba, w, h, inferOpts) {
            const io = inferOpts || {};
            if (!state.ready || !rgba || w <= 0 || h <= 0) {
                return { ok: false, skipped: true, dets: [], inferMs: 0, provider: state.provider };
            }
            if (io.dropIfBusy && inFlightInfer) {
                return { ok: false, busy: true, dets: [], inferMs: state.lastInferMs, provider: state.provider };
            }
            inFlightInfer = true;
            try {
                // Copy into a transferable ArrayBuffer so caller's rgba stays readable for crops/hashes
                const copy = new Uint8ClampedArray(rgba);
                const res = await postRpc({
                    type: 'infer',
                    rgbaBuffer: copy.buffer,
                    w,
                    h,
                    confThresh: io.confThresh,
                    iouThresh: io.iouThresh,
                    maxDets: io.maxDets || 40,
                    metaOverride: io.metaOverride || null
                }, [copy.buffer]);
                if (res && res.ok) {
                    state.lastInferMs = res.inferMs || 0;
                    state.provider = res.provider || state.provider;
                }
                return res || { ok: false, dets: [], inferMs: 0 };
            } finally {
                inFlightInfer = false;
            }
        }

        // High-level Classic 7 detector: runs ONNX worker and converts raw YOLO boxes into DetectedCard[]
        // for either `onnx-52` (direct 52-class / corner-52) or `onnx-hybrid` (YOLO boxes + built-in classifier).
        async function detectClassicZone(rgba, w, h, refGameW, refGameH, model, config, opts) {
            const M = (typeof self !== 'undefined' && self.BJScannerModel) || null;
            const o = opts || {};
            const cfg = config || (M ? M.createDefaultConfig('classic') : {});
            const onnxCfg = cfg.onnx || {};
            const backend = o.visionBackend || cfg.visionBackend || 'onnx-52';
            const res = await inferZone(rgba, w, h, {
                confThresh: typeof o.confThresh === 'number' ? o.confThresh : (onnxCfg.confThresh ?? 0.35),
                iouThresh: typeof o.iouThresh === 'number' ? o.iouThresh : (onnxCfg.iouThresh ?? 0.45),
                dropIfBusy: !!o.dropIfBusy
            });
            if (!res || !res.ok) {
                return { ok: false, busy: !!(res && res.busy), cards: [], rawDets: [], inferMs: (res && res.inferMs) || 0, provider: state.provider };
            }
            const rawDets = res.dets || [];
            if (!M) return { ok: true, cards: [], rawDets, inferMs: res.inferMs || 0, provider: state.provider };

            const metaMode = (state.meta && state.meta.mode) || '';
            const hasCardClasses = rawDets.some(d => d.cls && d.cls.kind === 'card');
            const useHybrid = (backend === 'onnx-hybrid') ||
                (metaMode === 'box-hybrid' || metaMode === 'obb-hybrid') ||
                (!hasCardClasses && rawDets.length > 0);

            const cards = useHybrid
                ? M.classifyClassicExternalBoxes(rgba, w, h, refGameW, refGameH, rawDets, model, cfg, o)
                : M.buildClassicDetectionsFromYolo52(rgba, w, h, refGameW, refGameH, rawDets, cfg, Object.assign({
                    onnxMode: metaMode || 'corner-52'
                }, o));

            return {
                ok: true,
                busy: false,
                cards,
                rawDets,
                inferMs: res.inferMs || 0,
                provider: state.provider,
                usedMode: useHybrid ? 'onnx-hybrid' : (metaMode || 'onnx-52')
            };
        }

        function getStatus() {
            return {
                modelType: state.modelType,
                hasOnnx: state.hasOnnx,
                ready: state.ready,
                loading: state.loading,
                busy: inFlightInfer,
                provider: state.provider,
                onnxBytes: state.onnxBytes,
                onnxMtime: state.onnxMtime,
                inputW: state.inputW,
                inputH: state.inputH,
                meta: state.meta,
                loadMs: state.loadMs,
                lastInferMs: state.lastInferMs,
                lastError: state.lastError
            };
        }

        return {
            refreshStatus,
            loadForModel,
            unload,
            dispose,
            inferZone,
            detectClassicZone,
            getStatus
        };
    }

    return { createOnnxClient };
});
