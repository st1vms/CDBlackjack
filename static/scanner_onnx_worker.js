// scanner_onnx_worker.js — Dedicated Web Worker for Third-Party ONNX / YOLO Classic 7 Inference
// Supports WebGPU (with automatic WASM SIMD fallback) using locally vendored onnxruntime-web.
'use strict';

importScripts('scanner_model.js?v=84');
importScripts('vendor/ort/ort.webgpu.min.js');

const M = self.BJScannerModel;

// Configure vendored WASM paths relative to worker location (works cleanly under localhost & subpaths)
if (self.ort && self.ort.env && self.ort.env.wasm) {
    self.ort.env.wasm.wasmPaths = new URL('vendor/ort/', self.location.href).href;
    // Never use ORT's internal proxy worker when running inside our own dedicated worker (required for WebGPU)
    self.ort.env.wasm.proxy = false;
    self.ort.env.wasm.numThreads = (typeof SharedArrayBuffer !== 'undefined' && self.crossOriginIsolated)
        ? Math.min(4, (self.navigator && self.navigator.hardwareConcurrency) || 2)
        : 1;
}

let session = null;
let activeProvider = 'none';
let activeMeta = {};
let inputName = 'images';
let outputName = 'output0';
let modelInputW = 640;
let modelInputH = 640;

async function disposeSession() {
    if (session && typeof session.release === 'function') {
        try { await session.release(); } catch (_) {}
    }
    session = null;
    activeProvider = 'none';
}

function resolveInputDims(sess, meta) {
    let w = (meta && Number(meta.inputW)) || (meta && Number(meta.inputSize)) || 640;
    let h = (meta && Number(meta.inputH)) || (meta && Number(meta.inputSize)) || 640;
    try {
        const iMeta = sess && sess.inputMetadata && sess.inputMetadata[0];
        const shape = iMeta && (iMeta.shape || iMeta.dimensions);
        if (Array.isArray(shape) && shape.length === 4) {
            const shH = Number(shape[2]);
            const shW = Number(shape[3]);
            if (Number.isFinite(shH) && shH >= 64 && shH <= 2048) h = shH;
            if (Number.isFinite(shW) && shW >= 64 && shW <= 2048) w = shW;
        }
    } catch (_) {}
    return { w: Math.max(64, Math.round(w)), h: Math.max(64, Math.round(h)) };
}

self.onmessage = async (ev) => {
    const msg = ev.data || {};
    const reqId = msg.reqId;

    if (msg.type === 'unload') {
        await disposeSession();
        self.postMessage({ type: 'unloaded', reqId, ok: true });
        return;
    }

    if (msg.type === 'load') {
        const t0 = performance.now();
        await disposeSession();
        if (!self.ort || !self.ort.InferenceSession) {
            self.postMessage({ type: 'loaded', reqId, ok: false, error: 'onnxruntime-web failed to initialize' });
            return;
        }
        try {
            const resp = await fetch(msg.modelUrl, { cache: 'no-store' });
            if (!resp.ok) throw new Error('HTTP ' + resp.status + ' fetching ONNX model');
            const modelBytes = new Uint8Array(await resp.arrayBuffer());
            if (!modelBytes || modelBytes.byteLength < 64) {
                throw new Error('ONNX model file is empty or corrupt');
            }

            const preferWebGpu = msg.preferWebGpu !== false;
            const canTryWebGpu = preferWebGpu && typeof navigator !== 'undefined' && !!navigator.gpu;
            const attempts = canTryWebGpu ? ['webgpu', 'wasm'] : ['wasm'];
            const epErrors = [];

            for (const ep of attempts) {
                try {
                    session = await self.ort.InferenceSession.create(modelBytes, {
                        executionProviders: [ep],
                        graphOptimizationLevel: 'all'
                    });
                    activeProvider = ep;
                    break;
                } catch (epErr) {
                    const em = (epErr && epErr.message) ? epErr.message : String(epErr);
                    epErrors.push(`[${ep}] ${em}`);
                    session = null;
                }
            }
            if (!session) {
                throw new Error(epErrors.join(' | ') || 'Failed to create ONNX InferenceSession');
            }

            activeMeta = (msg.meta && typeof msg.meta === 'object') ? msg.meta : {};
            inputName = (session.inputNames && session.inputNames[0]) || 'images';
            outputName = (session.outputNames && session.outputNames[0]) || 'output0';
            const dims = resolveInputDims(session, activeMeta);
            modelInputW = dims.w;
            modelInputH = dims.h;

            // Warm-up dummy inference so first real frame doesn't pay shader/WASM compile latency
            try {
                const warmData = new Float32Array(3 * modelInputW * modelInputH);
                const warmTensor = new self.ort.Tensor('float32', warmData, [1, 3, modelInputH, modelInputW]);
                const warmOut = await session.run({ [inputName]: warmTensor });
                if (warmOut && warmOut[outputName] && typeof warmOut[outputName].dispose === 'function') {
                    warmOut[outputName].dispose();
                }
            } catch (_) {}

            self.postMessage({
                type: 'loaded',
                reqId,
                ok: true,
                provider: activeProvider,
                inputName,
                outputName,
                inputW: modelInputW,
                inputH: modelInputH,
                meta: activeMeta,
                loadMs: Math.round(performance.now() - t0)
            });
        } catch (err) {
            await disposeSession();
            self.postMessage({
                type: 'loaded',
                reqId,
                ok: false,
                error: (err && err.message) ? err.message : String(err)
            });
        }
        return;
    }

    if (msg.type === 'infer') {
        if (!session || !M) {
            self.postMessage({ type: 'result', reqId, ok: false, error: 'ONNX session not loaded', dets: [] });
            return;
        }
        const t0 = performance.now();
        try {
            const rgba = new Uint8ClampedArray(msg.rgbaBuffer);
            const w = msg.w | 0;
            const h = msg.h | 0;
            const effMeta = msg.metaOverride ? Object.assign({}, activeMeta, msg.metaOverride) : activeMeta;
            const lb = M.letterboxRgbaToNchw(rgba, w, h, modelInputW, modelInputH, 114);
            const inputTensor = new self.ort.Tensor('float32', lb.data, lb.dims);
            const feeds = {};
            feeds[inputName] = inputTensor;

            const outputs = await session.run(feeds);
            const outTensor = outputs[outputName] || outputs[Object.keys(outputs)[0]];
            if (!outTensor) throw new Error('ONNX model returned no output tensor');

            const outData = outTensor.data;
            const outDims = Array.from(outTensor.dims || []);
            const dets = M.decodeYoloTensor(outData, outDims, effMeta, lb, w, h, {
                confThresh: msg.confThresh,
                iouThresh: msg.iouThresh,
                maxDets: msg.maxDets || 40
            });

            if (typeof outTensor.dispose === 'function') {
                try { outTensor.dispose(); } catch (_) {}
            }

            self.postMessage({
                type: 'result',
                reqId,
                ok: true,
                dets,
                outDims,
                provider: activeProvider,
                inferMs: Number((performance.now() - t0).toFixed(2))
            });
        } catch (err) {
            self.postMessage({
                type: 'result',
                reqId,
                ok: false,
                dets: [],
                error: (err && err.message) ? err.message : String(err)
            });
        }
    }
};
