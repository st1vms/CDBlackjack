// scanner_trainer_worker.js — Background Web Worker for Non-Blocking Scanner Model Training
/* global importScripts, BJScannerModel */
'use strict';

importScripts('scanner_model.js?v=65');

self.onmessage = function (e) {
    const msg = e.data || {};
    if (msg.type === 'train') {
        try {
            const t0 = Date.now();
            const model = BJScannerModel.trainScannerModel(
                msg.samples || [],
                msg.options || {},
                (prog) => {
                    self.postMessage(Object.assign({ type: 'progress' }, prog));
                }
            );
            model.trainDurationMs = Date.now() - t0;
            self.postMessage({ type: 'done', model });
        } catch (err) {
            self.postMessage({
                type: 'error',
                message: (err && err.message) ? err.message : String(err)
            });
        }
    }
};
