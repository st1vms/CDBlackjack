// scanner.js — Stealth Browser Screen-Capture Rank + Suit Scanner (Persistent Trainable v2)
// Uses separate persisted models & calibration configs for:
//   - "infinite": Evolution Infinite Blackjack (2D Digital Overlays + Fast Center Hole)
//   - "classic" : Evolution Classic 7-Seat Blackjack (Physical Felt + 7-Seat Arc Deskew)
// Default mode ("confirm") queues full Rank + Suit predictions for user confirmation (never auto-feeds).
(function (root, factory) {
    if (typeof module !== 'undefined' && module.exports) {
        const ModelCore = require('./scanner_model.js');
        module.exports = factory(ModelCore);
    } else {
        root.BJScanner = factory(root.BJScannerModel);
    }
})(typeof self !== 'undefined' ? self : this, function (ModelCore) {
    'use strict';

    if (!ModelCore) {
        throw new Error('BJScannerModel must be loaded before scanner.js');
    }

    const SUIT_GLYPHS = ModelCore.SUIT_GLYPHS;
    const RANKS = ModelCore.RANKS;
    const SUITS = ModelCore.SUITS;

    // Headless / Node.js export
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return {
            VisionCore: ModelCore,
            ModelCore,
            SUIT_GLYPHS,
            RANKS,
            SUITS
        };
    }

    const STORAGE_UI_SETTINGS_KEY = 'bj_scanner_ui_v2';
    const STORAGE_PROFILES_KEY = 'bj_scanner_profiles_v2';
    const STORAGE_PROFILES_MIGRATED_PREFIX = 'bj_scanner_profiles_migrated_v3_';
    const REPO_DEFAULT_SELECT_VAL = '__default__';

    let stream = null;
    let videoEl = null;
    let sourceType = 'none'; // 'none' | 'display' | 'file'
    let fileObjectUrl = null;
    let fileName = '';
    let streamStartedAtMs = 0;
    let streamIsBlack = false;
    let lastBlackCheckMs = 0;
    let paused = false;

    let presetMode = 'infinite'; // 'infinite' | 'classic'
    let syncMode = 'confirm';    // 'confirm' (Rank+Suit Confirmation Queue) | 'paired' | 'auto'
    let colorOnlyMode = false;
    let logCorrections = true;   // Send inline edits / Not-a-Card rejections to Trainer inbox

    // Strictly separate per-preset configs, Repo Defaults, gitignored Local Profiles & hydrated models
    const repoDefaultConfigs = {
        infinite: ModelCore.createDefaultConfig('infinite'),
        classic: ModelCore.createDefaultConfig('classic')
    };
    const configs = {
        infinite: ModelCore.createDefaultConfig('infinite'),
        classic: ModelCore.createDefaultConfig('classic')
    };
    const serverProfiles = {
        infinite: [], // [{ id, name, modelType, updatedAt, config }]
        classic: []
    };
    const activeProfileIds = {
        infinite: null, // null => Repo Default (tracked config.json)
        classic: null
    };
    const configDirty = {
        infinite: false,
        classic: false
    };
    const models = {
        infinite: null,
        classic: null
    };
    const modelMeta = {
        infinite: { trained: false, rankSamples: 0, suitSamples: 0, rankValAcc: null, suitValAcc: null, trainedAt: null },
        classic:  { trained: false, rankSamples: 0, suitSamples: 0, rankValAcc: null, suitValAcc: null, trainedAt: null }
    };

    // Inline profile manager dialog state inside Calibration Modal
    let pmInlineState = null; // { mode: 'saveAs'|'rename'|'delete'|'promote'|'switchGuard', pendingTargetId?: string|null }
    let diskStatusOverride = null; // temporary feedback text e.g. 'Saving…' | 'Save Failed'

    // Offscreen scratch canvases (reused across frames — zero DOM churn)
    const holeCanvas = document.createElement('canvas');
    const holeCtx = holeCanvas.getContext('2d', { willReadFrequently: true });
    const zoneCanvas = document.createElement('canvas');
    const zoneCtx = zoneCanvas.getContext('2d', { willReadFrequently: true });
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = 72;
    thumbCanvas.height = 92;
    const thumbCtx = thumbCanvas.getContext('2d');
    const blackCheckCanvas = document.createElement('canvas');
    blackCheckCanvas.width = 48;
    blackCheckCanvas.height = 27;
    const blackCheckCtx = blackCheckCanvas.getContext('2d', { willReadFrequently: true });

    // Anti-duplicate persistent trackers
    const infiniteTracker = ModelCore.createInfiniteSlotTracker(
        () => configs.infinite,
        () => models.infinite
    );
    const classicTracker = ModelCore.createClassicSeatTracker(
        () => configs.classic,
        () => models.classic
    );
    const classicOnnxClient = (typeof window !== 'undefined' && window.BJOnnxClient)
        ? window.BJOnnxClient.createOnnxClient({ workerUrl: 'scanner_onnx_worker.js?v=2' })
        : null;
    const classicOnnxTickInFlight = { dealerFelt: false, playerArc: false };
    const classicOnnxPreviewInFlight = { dealerFelt: false, playerArc: false };
    const classicOnnxPreviewCache = {
        dealerFelt: { cards: [], ts: 0, inferMs: 0, provider: '' },
        playerArc: { cards: [], ts: 0, inferMs: 0, provider: '' }
    };

    function shouldUseClassicOnnx() {
        const cfg = configs.classic;
        if (!cfg || !cfg.visionBackend || cfg.visionBackend === 'builtin') return false;
        if (!classicOnnxClient) return false;
        const st = classicOnnxClient.getStatus();
        return !!st.ready;
    }

    async function syncClassicOnnxModel(force) {
        if (!classicOnnxClient) return;
        const cfg = configs.classic || {};
        const wantOnnx = cfg.visionBackend && cfg.visionBackend !== 'builtin';
        if (!wantOnnx) {
            await classicOnnxClient.refreshStatus('classic').catch(() => {});
            await classicOnnxClient.unload().catch(() => {});
            notifyUi();
            return;
        }
        const preferWebGpu = !(cfg.onnx && cfg.onnx.preferWebGpu === false);
        await classicOnnxClient.loadForModel('classic', { force: !!force, preferWebGpu }).catch(() => {});
        notifyUi();
        if (calibOpen) renderCalibrationPreview();
    }

    let lastOverlayTickMs = 0;
    let lastDealerTickMs = 0;
    let lastHoleTickMs = 0;
    let lastBetTickMs = 0;
    let bettingPhaseActive = false;
    let bettingPhaseColor = 'none';
    let lastProcessFrameMs = 0;
    let lastCalibRenderMs = 0;
    let rvfcHandle = null;
    let rafHandle = null;
    let pumpInterval = null;

    // Queues & history
    let confirmQueue = [];       // Items waiting for user confirmation in 'confirm' mode
    let pairedQueue = [];        // Items waiting for manual rank keystroke in 'paired' mode
    let recentDetections = [];   // Recently confirmed/auto-counted items
    let pendingManualRanks = []; // Manual ranks typed slightly before scan settled in 'paired' mode
    let selectedQueueId = null;
    let nextDetId = 1;

    let broadcastChan = null;

    let callbacks = {
        onSendWs: null,
        onStateChange: null,
        getWorkflow: null,
        getTargetMode: null,
        getSeats: null
    };

    function activeConfig() {
        return configs[presetMode];
    }

    function activeModel() {
        return models[presetMode];
    }

    function deepClone(obj) {
        return JSON.parse(JSON.stringify(obj));
    }

    function slugifyProfileId(name, existingIds, keepId) {
        const used = new Set(existingIds || []);
        if (keepId) used.delete(keepId);
        let base = String(name || '')
            .toLowerCase()
            .trim()
            .replace(/[^a-z0-9_-]+/g, '_')
            .replace(/^[_.-]+|[_.-]+$/g, '')
            .slice(0, 48);
        if (!base || base === 'active') base = 'profile';
        if (!used.has(base)) return base;
        for (let n = 2; n < 999; n++) {
            const cand = `${base.slice(0, 42)}_${n}`;
            if (!used.has(cand)) return cand;
        }
        return `profile_${Date.now()}`;
    }

    function getActiveProfile(mType) {
        const target = mType || presetMode;
        const pid = activeProfileIds[target];
        if (!pid) return null;
        return serverProfiles[target].find(p => p && p.id === pid) || null;
    }

    function getActiveConfigDisplayName(mType) {
        const prof = getActiveProfile(mType);
        return prof ? (prof.name || prof.id) : 'Repo Default';
    }

    function sortProfilesList(list) {
        list.sort((a, b) => String(a.name || a.id || '').localeCompare(String(b.name || b.id || ''), undefined, { sensitivity: 'base' }));
    }

    function applyActiveConfigFromSources(mType) {
        const target = mType || presetMode;
        const prof = getActiveProfile(target);
        if (prof && prof.config) {
            configs[target] = ModelCore.mergeConfig(target, deepClone(prof.config));
        } else {
            activeProfileIds[target] = null;
            configs[target] = ModelCore.mergeConfig(target, deepClone(repoDefaultConfigs[target]));
        }
        configDirty[target] = false;
    }

    function loadLocalUiSettings() {
        try {
            const s = JSON.parse(localStorage.getItem(STORAGE_UI_SETTINGS_KEY) || 'null');
            if (s) {
                if (['confirm', 'paired', 'auto'].includes(s.syncMode)) syncMode = s.syncMode;
                if (typeof s.colorOnlyMode === 'boolean') colorOnlyMode = s.colorOnlyMode;
                if (typeof s.logCorrections === 'boolean') logCorrections = s.logCorrections;
            }
        } catch (_) {}
    }

    function saveLocalUiSettings() {
        try {
            localStorage.setItem(STORAGE_UI_SETTINGS_KEY, JSON.stringify({
                syncMode,
                colorOnlyMode,
                logCorrections
            }));
        } catch (_) {}
    }

    async function migrateLegacyLocalStorageProfiles(mType) {
        const migKey = STORAGE_PROFILES_MIGRATED_PREFIX + mType;
        try {
            if (localStorage.getItem(migKey) === '1') return false;
        } catch (_) {
            return false;
        }
        let legacyMap = null;
        let legacyActiveName = '';
        try {
            legacyMap = JSON.parse(localStorage.getItem(STORAGE_PROFILES_KEY) || 'null');
            const ui = JSON.parse(localStorage.getItem(STORAGE_UI_SETTINGS_KEY) || 'null');
            if (ui && typeof ui.activeProfileName === 'string') legacyActiveName = ui.activeProfileName.trim();
        } catch (_) {}
        if (!legacyMap || typeof legacyMap !== 'object' || Object.keys(legacyMap).length === 0) {
            try { localStorage.setItem(migKey, '1'); } catch (_) {}
            return false;
        }

        let migratedAny = false;
        let matchedActiveId = null;
        const existingIds = serverProfiles[mType].map(p => p.id);
        const existingNamesLower = new Set(serverProfiles[mType].map(p => String(p.name || '').trim().toLowerCase()));

        for (const rawName of Object.keys(legacyMap)) {
            const lp = legacyMap[rawName];
            if (!lp || typeof lp !== 'object') continue;
            const lpMode = lp.presetMode === 'classic' ? 'classic' : 'infinite';
            if (lpMode !== mType) continue;
            const cleanName = String(rawName || '').trim().slice(0, 40);
            if (!cleanName) continue;
            if (existingNamesLower.has(cleanName.toLowerCase())) {
                const ex = serverProfiles[mType].find(p => String(p.name || '').trim().toLowerCase() === cleanName.toLowerCase());
                if (ex && legacyActiveName && cleanName.toLowerCase() === legacyActiveName.toLowerCase()) {
                    matchedActiveId = ex.id;
                }
                continue;
            }

            const baseCfg = ModelCore.mergeConfig(mType, deepClone(repoDefaultConfigs[mType]));
            if (Array.isArray(lp.gameCrop) && lp.gameCrop.length === 4) {
                baseCfg.gameCrop = lp.gameCrop.slice();
            }
            if (lp.zones && typeof lp.zones === 'object') {
                const clonedZ = deepClone(lp.zones);
                for (const zk of Object.keys(clonedZ)) {
                    if (Object.prototype.hasOwnProperty.call(baseCfg.zones, zk)) {
                        baseCfg.zones[zk] = clonedZ[zk];
                    }
                }
            }
            const id = slugifyProfileId(cleanName, existingIds, null);
            const payload = {
                id,
                name: cleanName,
                modelType: mType,
                updatedAt: new Date().toISOString(),
                config: baseCfg
            };
            try {
                const res = await fetch(`/api/scanner/${mType}/profiles/${encodeURIComponent(id)}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                if (res.ok) {
                    existingIds.push(id);
                    existingNamesLower.add(cleanName.toLowerCase());
                    serverProfiles[mType].push(payload);
                    migratedAny = true;
                    if (legacyActiveName && cleanName.toLowerCase() === legacyActiveName.toLowerCase()) {
                        matchedActiveId = id;
                    }
                }
            } catch (_) {}
        }

        sortProfilesList(serverProfiles[mType]);
        if (matchedActiveId && !activeProfileIds[mType]) {
            try {
                const rAct = await fetch(`/api/scanner/${mType}/active-profile`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ activeProfileId: matchedActiveId })
                });
                if (rAct.ok) activeProfileIds[mType] = matchedActiveId;
            } catch (_) {}
        }
        try { localStorage.setItem(migKey, '1'); } catch (_) {}
        return migratedAny;
    }

    async function fetchServerModelAndConfig(mType, opts) {
        const o = opts || {};
        try {
            const [cfgRes, profRes, modRes] = await Promise.all([
                fetch(`/api/scanner/${mType}/config`, { cache: 'no-store' }),
                fetch(`/api/scanner/${mType}/profiles`, { cache: 'no-store' }),
                fetch(`/api/scanner/${mType}/model`, { cache: 'no-store' })
            ]);
            if (cfgRes.ok) {
                const rawCfg = await cfgRes.json();
                if (rawCfg && rawCfg.exists !== false) {
                    repoDefaultConfigs[mType] = ModelCore.mergeConfig(mType, rawCfg);
                } else {
                    repoDefaultConfigs[mType] = ModelCore.createDefaultConfig(mType);
                }
            }
            if (profRes.ok) {
                const profData = await profRes.json();
                const list = Array.isArray(profData && profData.profiles) ? profData.profiles : [];
                serverProfiles[mType] = list
                    .filter(p => p && typeof p.id === 'string' && p.id)
                    .map(p => ({
                        id: p.id,
                        name: String(p.name || p.id).trim().slice(0, 40) || p.id,
                        modelType: mType,
                        updatedAt: p.updatedAt || null,
                        config: ModelCore.mergeConfig(mType, p.config || {})
                    }));
                sortProfilesList(serverProfiles[mType]);
                const srvAct = (profData && typeof profData.activeProfileId === 'string') ? profData.activeProfileId : null;
                activeProfileIds[mType] = (srvAct && serverProfiles[mType].some(p => p.id === srvAct)) ? srvAct : null;
            }

            await migrateLegacyLocalStorageProfiles(mType);

            if (!configDirty[mType] || o.forceConfigReload) {
                applyActiveConfigFromSources(mType);
                if (mType === 'infinite') infiniteTracker.reset();
                else classicTracker.reset(true);
            }

            if (modRes.ok) {
                const rawMod = await modRes.json();
                if (rawMod && rawMod.trained) {
                    models[mType] = ModelCore.hydrateModel(rawMod);
                    modelMeta[mType] = {
                        trained: true,
                        rankSamples: (rawMod.stats && rawMod.stats.rankSamples) || 0,
                        suitSamples: (rawMod.stats && rawMod.stats.suitSamples) || 0,
                        rankValAcc: (rawMod.metrics && rawMod.metrics.rankValAcc) ?? null,
                        suitValAcc: (rawMod.metrics && rawMod.metrics.suitValAcc) ?? null,
                        trainedAt: rawMod.trainedAt || null
                    };
                } else {
                    models[mType] = null;
                    modelMeta[mType] = { trained: false, rankSamples: 0, suitSamples: 0, rankValAcc: null, suitValAcc: null, trainedAt: null };
                }
            }
            if (mType === 'classic') {
                syncClassicOnnxModel(false);
            }
            if (calibOpen) {
                syncModalControls();
                renderCalibrationPreview();
            } else {
                syncProfileControls();
            }
            notifyUi();
        } catch (_) {}
    }

    function setCalibDiskBadge(text, stateCls) {
        const el = document.getElementById('calibDiskBadge');
        if (!el) return;
        el.textContent = text;
        el.classList.toggle('live', stateCls === 'live');
        el.classList.toggle('warn', stateCls === 'warn');
    }

    function markConfigDirty(mType) {
        const target = mType || presetMode;
        configDirty[target] = true;
        diskStatusOverride = null;
        if (target === presetMode) syncProfileControls();
        notifyUi();
    }

    function broadcastConfigUpdate(mType, kind) {
        if (!broadcastChan) return;
        try { broadcastChan.postMessage({ modelType: mType, kind: kind || 'profiles' }); } catch (_) {}
    }

    async function saveRepoDefaultToServer(mType) {
        const target = mType || presetMode;
        diskStatusOverride = { text: 'Saving Repo Default…', cls: '' };
        syncProfileControls();
        try {
            const payload = ModelCore.mergeConfig(target, deepClone(configs[target]));
            const res = await fetch(`/api/scanner/${target}/config`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (res.ok) {
                repoDefaultConfigs[target] = deepClone(payload);
                if (!activeProfileIds[target]) configDirty[target] = false;
                diskStatusOverride = { text: 'Saved Repo Default ✓', cls: 'live' };
                broadcastConfigUpdate(target, 'config');
                syncProfileControls();
                notifyUi();
                return true;
            }
            diskStatusOverride = { text: 'Save Failed', cls: 'warn' };
            syncProfileControls();
            return false;
        } catch (_) {
            diskStatusOverride = { text: 'Save Error', cls: 'warn' };
            syncProfileControls();
            return false;
        }
    }

    async function saveProfileToServer(mType, profileId, displayName) {
        const target = mType || presetMode;
        const cleanName = String(displayName || 'Custom Profile').trim().slice(0, 40) || 'Custom Profile';
        const payload = {
            id: profileId,
            name: cleanName,
            modelType: target,
            updatedAt: new Date().toISOString(),
            config: ModelCore.mergeConfig(target, deepClone(configs[target]))
        };
        diskStatusOverride = { text: `Saving "${cleanName}"…`, cls: '' };
        syncProfileControls();
        try {
            const res = await fetch(`/api/scanner/${target}/profiles/${encodeURIComponent(profileId)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (!res.ok) {
                diskStatusOverride = { text: 'Save Failed', cls: 'warn' };
                syncProfileControls();
                return false;
            }
            const idx = serverProfiles[target].findIndex(p => p.id === profileId);
            if (idx >= 0) serverProfiles[target][idx] = payload;
            else serverProfiles[target].push(payload);
            sortProfilesList(serverProfiles[target]);
            if (activeProfileIds[target] !== profileId) {
                await fetch(`/api/scanner/${target}/active-profile`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ activeProfileId: profileId })
                }).catch(() => {});
                activeProfileIds[target] = profileId;
            }
            configDirty[target] = false;
            diskStatusOverride = { text: `Saved "${cleanName}" ✓`, cls: 'live' };
            broadcastConfigUpdate(target, 'profiles');
            syncModalControls();
            notifyUi();
            return true;
        } catch (_) {
            diskStatusOverride = { text: 'Save Error', cls: 'warn' };
            syncProfileControls();
            return false;
        }
    }

    async function saveActiveConfig(mType) {
        const target = mType || presetMode;
        const prof = getActiveProfile(target);
        if (prof) {
            return saveProfileToServer(target, prof.id, prof.name);
        }
        return saveRepoDefaultToServer(target);
    }

    async function saveAsNewProfile(name, mType) {
        const target = mType || presetMode;
        const cleanName = String(name || '').trim().slice(0, 40);
        if (!cleanName) return false;
        const existingIds = serverProfiles[target].map(p => p.id);
        const existingByName = serverProfiles[target].find(
            p => String(p.name || '').trim().toLowerCase() === cleanName.toLowerCase()
        );
        const id = existingByName ? existingByName.id : slugifyProfileId(cleanName, existingIds, null);
        return saveProfileToServer(target, id, cleanName);
    }

    async function renameActiveProfile(newName, mType) {
        const target = mType || presetMode;
        const prof = getActiveProfile(target);
        if (!prof) return false;
        const cleanName = String(newName || '').trim().slice(0, 40);
        if (!cleanName) return false;
        const oldId = prof.id;
        const existingIds = serverProfiles[target].map(p => p.id);
        const newId = slugifyProfileId(cleanName, existingIds, oldId);
        const payload = {
            id: newId,
            name: cleanName,
            modelType: target,
            updatedAt: new Date().toISOString(),
            config: deepClone(prof.config)
        };
        diskStatusOverride = { text: 'Renaming…', cls: '' };
        syncProfileControls();
        try {
            const putRes = await fetch(`/api/scanner/${target}/profiles/${encodeURIComponent(newId)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (!putRes.ok) {
                diskStatusOverride = { text: 'Rename Failed', cls: 'warn' };
                syncProfileControls();
                return false;
            }
            if (newId !== oldId) {
                await fetch(`/api/scanner/${target}/profiles/${encodeURIComponent(oldId)}`, {
                    method: 'DELETE'
                }).catch(() => {});
            }
            await fetch(`/api/scanner/${target}/active-profile`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ activeProfileId: newId })
            }).catch(() => {});
            const idx = serverProfiles[target].findIndex(p => p.id === oldId);
            if (idx >= 0) serverProfiles[target][idx] = payload;
            else serverProfiles[target].push(payload);
            sortProfilesList(serverProfiles[target]);
            activeProfileIds[target] = newId;
            diskStatusOverride = { text: `Renamed to "${cleanName}" ✓`, cls: 'live' };
            broadcastConfigUpdate(target, 'profiles');
            syncModalControls();
            notifyUi();
            return true;
        } catch (_) {
            diskStatusOverride = { text: 'Rename Error', cls: 'warn' };
            syncProfileControls();
            return false;
        }
    }

    async function deleteActiveProfile(mType) {
        const target = mType || presetMode;
        const prof = getActiveProfile(target);
        if (!prof) return false;
        const delName = prof.name || prof.id;
        diskStatusOverride = { text: `Deleting "${delName}"…`, cls: '' };
        syncProfileControls();
        try {
            const res = await fetch(`/api/scanner/${target}/profiles/${encodeURIComponent(prof.id)}`, {
                method: 'DELETE'
            });
            if (!res.ok) {
                diskStatusOverride = { text: 'Delete Failed', cls: 'warn' };
                syncProfileControls();
                return false;
            }
            serverProfiles[target] = serverProfiles[target].filter(p => p.id !== prof.id);
            activeProfileIds[target] = null;
            applyActiveConfigFromSources(target);
            infiniteTracker.reset();
            classicTracker.reset(true);
            diskStatusOverride = { text: `Deleted "${delName}" · Repo Default active`, cls: 'live' };
            broadcastConfigUpdate(target, 'profiles');
            syncModalControls();
            renderCalibrationPreview();
            notifyUi();
            return true;
        } catch (_) {
            diskStatusOverride = { text: 'Delete Error', cls: 'warn' };
            syncProfileControls();
            return false;
        }
    }

    async function selectConfigSource(profileIdOrNull, mType) {
        const target = mType || presetMode;
        const nextId = (profileIdOrNull && profileIdOrNull !== REPO_DEFAULT_SELECT_VAL) ? profileIdOrNull : null;
        if (nextId && !serverProfiles[target].some(p => p.id === nextId)) return false;
        activeProfileIds[target] = nextId;
        applyActiveConfigFromSources(target);
        diskStatusOverride = null;
        try {
            await fetch(`/api/scanner/${target}/active-profile`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ activeProfileId: nextId })
            });
        } catch (_) {}
        infiniteTracker.reset();
        classicTracker.reset(true);
        broadcastConfigUpdate(target, 'profiles');
        syncModalControls();
        renderCalibrationPreview();
        notifyUi();
        return true;
    }

    async function promoteActiveToRepoDefault(mType) {
        const target = mType || presetMode;
        const ok = await saveRepoDefaultToServer(target);
        if (ok) {
            diskStatusOverride = { text: `Updated Repo Default (config.json) ✓`, cls: 'live' };
            syncProfileControls();
        }
        return ok;
    }

    function revertUnsavedChanges(mType) {
        const target = mType || presetMode;
        applyActiveConfigFromSources(target);
        diskStatusOverride = { text: 'Reverted changes', cls: 'live' };
        infiniteTracker.reset();
        classicTracker.reset(true);
        syncModalControls();
        renderCalibrationPreview();
        notifyUi();
    }

    async function postInboxFeedback(mType, payload) {
        if (!logCorrections) return;
        try {
            await fetch(`/api/scanner/${mType}/inbox`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
        } catch (_) {}
    }

    function setupHotReloadChannel() {
        if (typeof BroadcastChannel === 'undefined') return;
        try {
            broadcastChan = new BroadcastChannel('bj_scanner_model_updates');
            broadcastChan.onmessage = (ev) => {
                const data = ev.data || {};
                if (data.kind === 'onnx' && (data.modelType === 'classic' || !data.modelType)) {
                    fetchServerModelAndConfig('classic').then(() => syncClassicOnnxModel(true));
                } else if (data.modelType === 'infinite' || data.modelType === 'classic') {
                    fetchServerModelAndConfig(data.modelType);
                } else {
                    fetchServerModelAndConfig('infinite');
                    fetchServerModelAndConfig('classic');
                }
            };
        } catch (_) {}
    }

    function sendWs(obj) {
        if (callbacks.onSendWs) callbacks.onSendWs(obj);
    }

    function notifyUi() {
        if (callbacks.onStateChange) callbacks.onStateChange(getState());
    }

    function resetTrackingBuffers(flushPaired) {
        if (flushPaired && syncMode === 'paired' && pairedQueue.length > 0) {
            for (const item of pairedQueue) {
                sendWs({ type: 'suit_scan', suit: item.suit });
            }
        }
        infiniteTracker.reset();
        classicTracker.reset(true);
        bettingPhaseActive = false;
        bettingPhaseColor = 'none';
        lastBetTickMs = 0;
        lastDealerTickMs = 0;
        lastHoleTickMs = 0;
        confirmQueue = [];
        pairedQueue = [];
        pendingManualRanks = [];
        selectedQueueId = null;
    }

    const rgbaThumbCanvas = document.createElement('canvas');
    const rgbaThumbCtx = rgbaThumbCanvas.getContext('2d');

    function makeThumbnailFromRgba(rgba, w, h) {
        try {
            if (!rgba || !w || !h) return '';
            rgbaThumbCanvas.width = w;
            rgbaThumbCanvas.height = h;
            const imgData = rgbaThumbCtx.createImageData(w, h);
            imgData.data.set(rgba);
            rgbaThumbCtx.putImageData(imgData, 0, 0);
            const sc = Math.min(96 / Math.max(1, w), 120 / Math.max(1, h));
            thumbCanvas.width = Math.max(36, Math.round(w * sc));
            thumbCanvas.height = Math.max(48, Math.round(h * sc));
            thumbCtx.imageSmoothingEnabled = false;
            thumbCtx.drawImage(rgbaThumbCanvas, 0, 0, w, h, 0, 0, thumbCanvas.width, thumbCanvas.height);
            return thumbCanvas.toDataURL('image/png');
        } catch (_) {
            return '';
        }
    }

    function makeThumbnailDataUrl(sourceCanvas, box) {
        try {
            const sx = Math.max(0, Math.floor(box.x - 2));
            const sy = Math.max(0, Math.floor(box.y - 2));
            const sw = Math.min(sourceCanvas.width - sx, Math.ceil(box.w + 4));
            const sh = Math.min(sourceCanvas.height - sy, Math.ceil(box.h + 4));
            if (sw > 2 && sh > 2) {
                const sc = Math.min(96 / sw, 120 / sh);
                thumbCanvas.width = Math.max(36, Math.round(sw * sc));
                thumbCanvas.height = Math.max(48, Math.round(sh * sc));
                thumbCtx.imageSmoothingEnabled = false;
                thumbCtx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, thumbCanvas.width, thumbCanvas.height);
            }
            return thumbCanvas.toDataURL('image/png');
        } catch (_) {
            return '';
        }
    }

    function packFeatureSnapshot(det) {
        const f = det && det.feats;
        if (!f) return null;
        const round4 = (arr) => Array.from(arr, v => Math.round(v * 10000) / 10000);
        return {
            rank20x24: f.rank20x24 ? round4(f.rank20x24) : null,
            suit16x16: f.suit16x16 ? round4(f.suit16x16) : null,
            rankFeat: f.rankFeat ? round4(f.rankFeat) : null,
            suitFeat: f.suitFeat ? round4(f.suitFeat) : null,
            validFeat: f.validFeat ? round4(f.validFeat) : null
        };
    }

    // -----------------------------------------------------------------------
    // Detection Handling: Confirm Queue (Rank+Suit) / Paired Queue / Auto-Count
    // -----------------------------------------------------------------------
    function emitConfirmedCard(det, zoneTag, thumbUrl) {
        const now = performance.now();
        pendingManualRanks = pendingManualRanks.filter(m => (now - m.ts) <= 3800);

        const cfg = activeConfig();
        const tr = cfg.tracker || {};
        const rankThresh = typeof tr.rankConfMin === 'number' ? tr.rankConfMin : 0.50;
        const suitThresh = typeof tr.suitConfMin === 'number' ? tr.suitConfMin : 0.65;
        const predRank = (det.rank && (det.rankConf || 0) >= rankThresh) ? det.rank : '';
        let predSuit = colorOnlyMode ? det.color : det.suit;
        if (!colorOnlyMode && SUITS.includes(predSuit) && (det.suitConf || 0) < suitThresh) {
            predSuit = det.color || predSuit;
        }

        const item = {
            id: nextDetId++,
            modelType: presetMode,
            rank: predRank,
            rawPredRank: det.rank || '',
            rankConf: det.rankConf || 0,
            top2Rank: det.top2Rank || '',
            suit: predSuit,
            rawPredSuit: predSuit,
            suitConf: det.suitConf || det.colorConf || 0.85,
            color: det.color,
            cardProb: det.cardProb ?? 0.9,
            zone: zoneTag,
            seat: det.seatEstimate || null,
            thumbUrl: thumbUrl || '',
            edited: false,
            featsSnapshot: packFeatureSnapshot(det),
            ts: now
        };

        if (syncMode === 'auto') {
            sendWs({ type: 'suit_scan', suit: item.suit });
            recentDetections.unshift(item);
            if (recentDetections.length > 10) recentDetections.pop();
            notifyUi();
            return;
        }

        if (syncMode === 'confirm') {
            // Auto-count recognized Rank+Suit cards immediately into engine stats while keeping
            // the chip in the live review queue so the user can still Cancel (✕/⊘) or Edit inline!
            if (RANKS.includes(item.rank)) {
                const mode = resolveInputModeForDetection(item);
                sendWs({
                    type: 'card_input',
                    clientId: item.id,
                    mode,
                    value: item.rank,
                    suit: item.suit || ''
                });
                item.counted = true;
                item.countedMode = mode;
                item.boundRank = item.rank;
            } else {
                item.counted = false;
                item.countedMode = '';
            }
            item.feedbackLogged = false;
            confirmQueue.push(item);
            if (confirmQueue.length > 24) {
                const dropped = confirmQueue.shift();
                if (dropped && dropped.counted) {
                    recentDetections.unshift(dropped);
                    if (recentDetections.length > 10) recentDetections.pop();
                }
            }
            if (!selectedQueueId && confirmQueue.length > 0) {
                selectedQueueId = confirmQueue[0].id;
            }
            notifyUi();
            return;
        }

        // 'paired' mode: match with recently typed manual rank or push to pairedQueue
        const wf = callbacks.getWorkflow ? callbacks.getWorkflow() : 'stream';
        let matchIdx = -1;
        for (let i = 0; i < pendingManualRanks.length; i++) {
            const pm = pendingManualRanks[i];
            if (wf === 'hand' && zoneModeMismatch(item.zone, pm.mode)) continue;
            matchIdx = i;
            break;
        }
        if (matchIdx >= 0) {
            const pm = pendingManualRanks.splice(matchIdx, 1)[0];
            sendWs({ type: 'bind_suit', seq: pm.seq, suit: item.suit });
            item.boundRank = pm.rank;
            recentDetections.unshift(item);
            if (recentDetections.length > 10) recentDetections.pop();
            notifyUi();
            return;
        }

        pairedQueue.push(item);
        if (pairedQueue.length > 14) {
            const overflow = pairedQueue.shift();
            sendWs({ type: 'suit_scan', suit: overflow.suit });
        }
        if (!selectedQueueId && pairedQueue.length > 0) {
            selectedQueueId = pairedQueue[0].id;
        }
        notifyUi();
    }

    function zoneModeMismatch(zone, mode) {
        if (!mode || mode === 'STREAM') return false;
        if (zone === 'dealer') return (mode !== 'DEALER' && mode !== 'DEALER_DRAW');
        if (zone === 'player') return (mode !== 'SHARED' && mode !== 'MY_HIT');
        return false;
    }

    function resolveInputModeForDetection(item) {
        if (callbacks.getTargetMode) {
            return callbacks.getTargetMode(item);
        }
        const wf = callbacks.getWorkflow ? callbacks.getWorkflow() : 'stream';
        if (wf === 'stream') return 'STREAM';
        if (item.zone === 'dealer') return 'DEALER';
        if (item.zone === 'player') return 'SHARED';
        return 'TABLE_HIT';
    }

    function confirmQueueItem(id, overrideRank, overrideSuit) {
        const idx = confirmQueue.findIndex(q => q.id === id);
        if (idx < 0) return false;
        const item = confirmQueue[idx];
        const finalRank = overrideRank || item.rank;
        const finalSuit = overrideSuit || item.suit;
        if (!RANKS.includes(finalRank)) {
            selectedQueueId = item.id;
            notifyUi();
            return false;
        }
        const wasEdited = item.edited ||
            (item.rawPredRank !== finalRank) ||
            (SUITS.includes(finalSuit) && item.rawPredSuit !== finalSuit);

        confirmQueue.splice(idx, 1);
        if (selectedQueueId === id) {
            selectedQueueId = confirmQueue.length > 0 ? confirmQueue[0].id : null;
        }

        const mode = item.countedMode || resolveInputModeForDetection(item);
        if (!item.counted) {
            sendWs({
                type: 'card_input',
                clientId: item.id,
                mode,
                value: finalRank,
                suit: finalSuit || ''
            });
            item.counted = true;
            item.countedMode = mode;
        } else if (finalRank !== item.rank || finalSuit !== item.suit) {
            sendWs({
                type: 'replace_card',
                clientId: item.id,
                mode,
                value: finalRank,
                suit: finalSuit || ''
            });
        }

        item.rank = finalRank;
        item.suit = finalSuit;
        item.boundRank = finalRank;
        recentDetections.unshift(item);
        if (recentDetections.length > 10) recentDetections.pop();

        if (wasEdited && !item.feedbackLogged && item.featsSnapshot) {
            item.feedbackLogged = true;
            postInboxFeedback(item.modelType || presetMode, {
                id: `live_fix_${Date.now()}_${item.id}`,
                source: 'live_correction',
                createdAt: new Date().toISOString(),
                isNegative: false,
                rank: finalRank,
                suit: SUITS.includes(finalSuit) ? finalSuit : '',
                predRank: item.rawPredRank,
                predSuit: item.rawPredSuit,
                zone: item.zone,
                thumbUrl: item.thumbUrl,
                feats: item.featsSnapshot
            });
        }

        notifyUi();
        return true;
    }

    function confirmNextInQueue() {
        if (confirmQueue.length === 0) return false;
        if (selectedQueueId !== null) {
            const sel = confirmQueue.find(q => q.id === selectedQueueId);
            if (sel && RANKS.includes(sel.rank)) {
                return confirmQueueItem(sel.id);
            }
        }
        const firstReady = confirmQueue.find(q => RANKS.includes(q.rank));
        if (firstReady) return confirmQueueItem(firstReady.id);
        return false;
    }

    function confirmAllQueue() {
        let count = 0;
        const snapshot = confirmQueue.slice();
        for (const it of snapshot) {
            if (RANKS.includes(it.rank)) {
                if (confirmQueueItem(it.id)) count++;
            }
        }
        return count;
    }

    function updateQueueItem(id, patch) {
        const list = syncMode === 'confirm' ? confirmQueue : pairedQueue;
        const item = list.find(q => q.id === id);
        if (!item || !patch) return false;
        if (typeof patch.rank === 'string' && RANKS.includes(patch.rank)) {
            item.rank = patch.rank;
            item.edited = true;
        }
        if (typeof patch.suit === 'string' && ['S', 'C', 'H', 'D', 'B', 'R'].includes(patch.suit)) {
            item.suit = patch.suit;
            item.color = (patch.suit === 'H' || patch.suit === 'D' || patch.suit === 'R') ? 'R' : 'B';
            item.edited = true;
        }
        if (syncMode === 'confirm' && RANKS.includes(item.rank)) {
            if (item.counted) {
                sendWs({
                    type: 'replace_card',
                    clientId: item.id,
                    mode: item.countedMode || resolveInputModeForDetection(item),
                    value: item.rank,
                    suit: item.suit || ''
                });
            } else {
                const mode = resolveInputModeForDetection(item);
                sendWs({
                    type: 'card_input',
                    clientId: item.id,
                    mode,
                    value: item.rank,
                    suit: item.suit || ''
                });
                item.counted = true;
                item.countedMode = mode;
                item.boundRank = item.rank;
            }
            if (item.edited && !item.feedbackLogged && item.featsSnapshot) {
                item.feedbackLogged = true;
                postInboxFeedback(item.modelType || presetMode, {
                    id: `live_fix_${Date.now()}_${item.id}`,
                    source: 'live_correction',
                    createdAt: new Date().toISOString(),
                    isNegative: false,
                    rank: item.rank,
                    suit: SUITS.includes(item.suit) ? item.suit : '',
                    predRank: item.rawPredRank,
                    predSuit: item.rawPredSuit,
                    zone: item.zone,
                    thumbUrl: item.thumbUrl,
                    feats: item.featsSnapshot
                });
            }
        }
        notifyUi();
        return true;
    }

    function cycleQueueItemSuit(id) {
        const order = ['S', 'C', 'H', 'D', 'B', 'R'];
        const list = syncMode === 'confirm' ? confirmQueue : pairedQueue;
        const q = list.find(item => item.id === id);
        if (q) {
            const idx = order.indexOf(q.suit);
            const nextSuit = order[(idx + 1) % order.length];
            updateQueueItem(id, { suit: nextSuit });
        }
    }

    function dismissDetection(id, isQueuedItem, reason) {
        if (isQueuedItem || syncMode === 'confirm') {
            const list = syncMode === 'confirm' ? confirmQueue : pairedQueue;
            const idx = list.findIndex(q => q.id === id);
            if (idx >= 0) {
                const removed = list.splice(idx, 1)[0];
                if (selectedQueueId === id) {
                    selectedQueueId = list.length > 0 ? list[0].id : null;
                }
                // If already auto-counted into engine stats, immediately revert that exact card!
                if (removed.counted) {
                    sendWs({
                        type: 'undo',
                        clientId: removed.id,
                        mode: removed.countedMode || ''
                    });
                }
                if (reason === 'not_card' && removed.featsSnapshot) {
                    postInboxFeedback(removed.modelType || presetMode, {
                        id: `live_neg_${Date.now()}_${removed.id}`,
                        source: 'live_not_card',
                        createdAt: new Date().toISOString(),
                        isNegative: true,
                        rank: '',
                        suit: '',
                        predRank: removed.rawPredRank,
                        predSuit: removed.rawPredSuit,
                        zone: removed.zone,
                        thumbUrl: removed.thumbUrl,
                        feats: removed.featsSnapshot
                    });
                }
                notifyUi();
                return;
            }
        }
        const rIdx = recentDetections.findIndex(r => r.id === id);
        if (rIdx >= 0) {
            const removed = recentDetections.splice(rIdx, 1)[0];
            if (!removed.boundRank) {
                sendWs({ type: 'suit_adjust', suit: removed.suit, delta: -1 });
            }
            notifyUi();
        }
    }

    function clearConfirmQueue() {
        confirmQueue = [];
        selectedQueueId = null;
        notifyUi();
    }

    // Paired mode helpers for manual rank typing in app.js
    function consumeSuitForManualCard(rankLabel, mode) {
        if (!isRunning()) return '';
        // If user is in 'confirm' mode and types a rank key while a selected queued item has no rank OR matches rank,
        // stay non-intrusive: let app.js send manual card, OR if in 'paired' mode consume suit!
        if (syncMode !== 'paired' || pairedQueue.length === 0) return '';
        const wf = callbacks.getWorkflow ? callbacks.getWorkflow() : 'stream';
        const validIndices = [];
        for (let i = 0; i < pairedQueue.length; i++) {
            if (wf === 'hand' && zoneModeMismatch(pairedQueue[i].zone, mode)) continue;
            validIndices.push(i);
        }
        if (validIndices.length === 0) return '';

        let chosen = validIndices[0];
        if (selectedQueueId !== null) {
            const sIdx = pairedQueue.findIndex(q => q.id === selectedQueueId);
            if (sIdx >= 0 && validIndices.includes(sIdx)) chosen = sIdx;
        }
        // Prefer item whose trained rank prediction matches `rankLabel`
        for (const idx of validIndices) {
            if (pairedQueue[idx].rank === rankLabel && pairedQueue[idx].rankConf >= 0.65) {
                chosen = idx;
                break;
            }
        }
        const item = pairedQueue.splice(chosen, 1)[0];
        selectedQueueId = pairedQueue.length > 0 ? pairedQueue[0].id : null;
        item.boundRank = rankLabel;
        recentDetections.unshift(item);
        if (recentDetections.length > 10) recentDetections.pop();
        notifyUi();
        return item.suit;
    }

    function registerUnpairedManualAction(seq, rankLabel, mode) {
        if (!isRunning() || syncMode !== 'paired' || !seq) return;
        pendingManualRanks.push({ seq, rank: rankLabel, mode, ts: performance.now() });
        if (pendingManualRanks.length > 8) pendingManualRanks.shift();
    }

    function flushPairedQueueToShoe() {
        if (pairedQueue.length === 0) return;
        while (pairedQueue.length > 0) {
            const item = pairedQueue.shift();
            sendWs({ type: 'suit_scan', suit: item.suit });
            recentDetections.unshift(item);
            if (recentDetections.length > 10) recentDetections.pop();
        }
        selectedQueueId = null;
        notifyUi();
    }

    // -----------------------------------------------------------------------
    // Frame Processing Pipeline
    // -----------------------------------------------------------------------
    const frameBridge = ModelCore.createLiveFrameBridge();
    let streamPlayBlocked = false;

    function getActiveDrawable() {
        if (sourceType === 'display' && frameBridge) {
            const dr = frameBridge.getDrawable();
            if (dr) return dr;
        }
        if (videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
            return { el: videoEl, w: videoEl.videoWidth, h: videoEl.videoHeight, mode: 'video' };
        }
        return null;
    }

    function getGameRectPx() {
        const dr = getActiveDrawable();
        if (!dr) return null;
        const vw = dr.w, vh = dr.h;
        const gc = activeConfig().gameCrop || [0, 0, 1, 1];
        return {
            x: Math.round(gc[0] * vw),
            y: Math.round(gc[1] * vh),
            w: Math.max(64, Math.round(gc[2] * vw)),
            h: Math.max(48, Math.round(gc[3] * vh))
        };
    }

    function extractZonePixels(gameRect, normZone, targetCanvas, targetCtx, maxDim) {
        const dr = getActiveDrawable();
        const sx = Math.round(gameRect.x + normZone[0] * gameRect.w);
        const sy = Math.round(gameRect.y + normZone[1] * gameRect.h);
        const sw = Math.max(16, Math.round(normZone[2] * gameRect.w));
        const sh = Math.max(16, Math.round(normZone[3] * gameRect.h));
        let dw = sw, dh = sh;
        if (maxDim && Math.max(sw, sh) > maxDim) {
            const scale = maxDim / Math.max(sw, sh);
            dw = Math.max(16, Math.round(sw * scale));
            dh = Math.max(16, Math.round(sh * scale));
        }
        if (targetCanvas.width !== dw || targetCanvas.height !== dh) {
            targetCanvas.width = dw;
            targetCanvas.height = dh;
        }
        targetCtx.drawImage(dr ? dr.el : videoEl, sx, sy, sw, sh, 0, 0, dw, dh);
        const imgData = targetCtx.getImageData(0, 0, dw, dh);
        const scaleBack = dw / sw;
        return {
            rgba: imgData.data,
            w: dw,
            h: dh,
            refGameW: gameRect.w * scaleBack,
            refGameH: gameRect.h * scaleBack
        };
    }

    function hasSource() {
        return (sourceType === 'display' && !!stream) ||
               (sourceType === 'file' && !!videoEl && !!fileObjectUrl);
    }

    function processFrame(nowMs) {
        const dr = getActiveDrawable();
        if (!hasSource() || !dr || paused || calibOpen) return;
        if (dr.mode === 'video' && (!videoEl || videoEl.readyState < 2 || videoEl.paused)) return;
        const gameRect = getGameRectPx();
        if (!gameRect) return;

        const cfg = activeConfig();
        const opts = { colorOnly: colorOnlyMode };

        // 0. Betting-phase ("PLACE YOUR BETS" / "LAST BETS") detector -> pauses Hole while dealer scoops cards!
        if (presetMode === 'infinite' && cfg.pauseHoleOnBets !== false && cfg.zones.bets && (nowMs - lastBetTickMs >= 65)) {
            lastBetTickMs = nowMs;
            const bp = extractZonePixels(gameRect, cfg.zones.bets, zoneCanvas, zoneCtx, 360);
            const bRes = infiniteTracker.stepBettingPhase(bp.rgba, bp.w, bp.h, nowMs, opts);
            if (bRes.active !== bettingPhaseActive || bRes.barColor !== bettingPhaseColor) {
                bettingPhaseActive = bRes.active;
                bettingPhaseColor = bRes.barColor;
                notifyUi();
            }
        } else if (presetMode !== 'infinite' || cfg.pauseHoleOnBets === false) {
            if (bettingPhaseActive) {
                bettingPhaseActive = false;
                bettingPhaseColor = 'none';
                infiniteTracker.setBettingPhase(false, nowMs);
                notifyUi();
            }
        }

        // A. Fast Center Hole path (Infinite preset, ~33 FPS so rapid dealer card slides are never missed)
        if (presetMode === 'infinite' && cfg.monitorHole && cfg.zones.hole && (nowMs - lastHoleTickMs >= 28)) {
            lastHoleTickMs = nowMs;
            const zp = extractZonePixels(gameRect, cfg.zones.hole, holeCanvas, holeCtx, 140);
            const readyHoleCards = infiniteTracker.stepHole(zp.rgba, zp.w, zp.h, nowMs, opts);
            for (const hc of readyHoleCards) {
                const thumbUrl = (hc.cropRgba && hc.cropW && hc.cropH)
                    ? makeThumbnailFromRgba(hc.cropRgba, hc.cropW, hc.cropH)
                    : makeThumbnailDataUrl(holeCanvas, hc.box || { x: 0, y: 0, w: zp.w, h: zp.h });
                emitConfirmedCard(hc, 'hole', thumbUrl);
            }
        }

        // B1. Fast ~30 FPS Infinite Dealer Overlay path (catches quick Dealer BUST cards before they vanish!)
        if (presetMode === 'infinite' && cfg.zones.dealer && (nowMs - lastDealerTickMs >= 33)) {
            lastDealerTickMs = nowMs;
            const dz = extractZonePixels(gameRect, cfg.zones.dealer, zoneCanvas, zoneCtx, 340);
            const resD = infiniteTracker.stepOverlayZone('dealer', dz.rgba, dz.w, dz.h, dz.refGameW, dz.refGameH, nowMs, opts);
            for (const c of resD.emitted) {
                const thumbUrl = (c.cropRgba && c.cropW && c.cropH)
                    ? makeThumbnailFromRgba(c.cropRgba, c.cropW, c.cropH)
                    : makeThumbnailDataUrl(zoneCanvas, c.box);
                emitConfirmedCard(c, 'dealer', thumbUrl);
            }
        }

        // B2. ~15 FPS Player Overlay / Classic Felt path
        if (nowMs - lastOverlayTickMs >= 65) {
            lastOverlayTickMs = nowMs;
            if (presetMode === 'infinite') {
                if (cfg.zones.player) {
                    const pz = extractZonePixels(gameRect, cfg.zones.player, zoneCanvas, zoneCtx, 340);
                    const resP = infiniteTracker.stepOverlayZone('player', pz.rgba, pz.w, pz.h, pz.refGameW, pz.refGameH, nowMs, opts);
                    for (const c of resP.emitted) {
                        emitConfirmedCard(c, 'player', makeThumbnailDataUrl(zoneCanvas, c.box));
                    }
                }
            } else {
                const useOnnx = shouldUseClassicOnnx();
                const runClassicZone = (zoneKey, maxDim, emitZone) => {
                    if (!cfg.zones[zoneKey]) return;
                    const zp = extractZonePixels(gameRect, cfg.zones[zoneKey], zoneCanvas, zoneCtx, maxDim);
                    const isDealer = (zoneKey === 'dealerFelt');
                    if (useOnnx) {
                        const gate = classicTracker.shouldRunDetector(zoneKey, zp.rgba, zp.w, zp.h, nowMs);
                        if (!isDealer && gate.cleared && syncMode === 'paired') flushPairedQueueToShoe();
                        if (!gate.run || classicOnnxTickInFlight[zoneKey]) return;
                        classicOnnxTickInFlight[zoneKey] = true;
                        const rgbaSnap = new Uint8ClampedArray(zp.rgba);
                        const sw = zp.w, sh = zp.h, rW = zp.refGameW, rH = zp.refGameH, sCnt = gate.solidCount;
                        const tickNow = nowMs;
                        classicOnnxClient.detectClassicZone(
                            rgbaSnap, sw, sh, rW, rH, models.classic, cfg,
                            Object.assign({ isDealerFelt: isDealer, includePatchRgba: true, dropIfBusy: false }, opts)
                        ).then((res) => {
                            classicOnnxTickInFlight[zoneKey] = false;
                            if (!res || !res.ok) return;
                            classicOnnxPreviewCache[zoneKey] = {
                                cards: res.cards || [],
                                ts: performance.now(),
                                inferMs: res.inferMs || 0,
                                provider: res.provider || ''
                            };
                            const trRes = classicTracker.stepZoneWithDetections(
                                zoneKey, rgbaSnap, sw, sh, res.cards || [], tickNow, { solidCount: sCnt }
                            );
                            for (const c of trRes.emitted) {
                                const thumbUrl = (c.cropRgba && c.cropW && c.cropH)
                                    ? makeThumbnailFromRgba(c.cropRgba, c.cropW, c.cropH)
                                    : '';
                                emitConfirmedCard(c, emitZone, thumbUrl);
                            }
                        }).catch(() => {
                            classicOnnxTickInFlight[zoneKey] = false;
                        });
                    } else {
                        const res = classicTracker.stepZone(zoneKey, zp.rgba, zp.w, zp.h, zp.refGameW, zp.refGameH, nowMs, Object.assign({ includePatchRgba: true }, opts));
                        if (!isDealer && res.cleared && syncMode === 'paired') flushPairedQueueToShoe();
                        for (const c of res.emitted) {
                            const thumbUrl = (c.cropRgba && c.cropW && c.cropH)
                                ? makeThumbnailFromRgba(c.cropRgba, c.cropW, c.cropH)
                                : makeThumbnailDataUrl(zoneCanvas, c.box);
                            emitConfirmedCard(c, emitZone, thumbUrl);
                        }
                    }
                };
                runClassicZone('dealerFelt', 280, 'dealer');
                runClassicZone('playerArc', 640, 'seat');
            }
        }
    }

    // -----------------------------------------------------------------------
    // Stream / Video Capture Lifecycle & Calibration Modal
    // -----------------------------------------------------------------------
    function dockLiveVideoElement() {
        const v = document.getElementById('scanLiveVideo');
        if (!v) return;
        const barHost = document.getElementById('scanBarVideoHost');
        const calibHost = document.getElementById('calibVideoHost');
        const target = calibOpen ? calibHost : barHost;
        if (target && v.parentNode !== target) {
            target.appendChild(v);
        }
        const barRow = document.getElementById('scanLiveMonitorBar');
        const calibRow = document.getElementById('calibMonitorRow');
        const show = hasSource();
        if (barRow) barRow.style.display = (show && !calibOpen) ? 'flex' : 'none';
        if (calibRow) calibRow.style.display = (show && calibOpen) ? 'flex' : 'none';
    }

    function updateLiveMonitorDiagnostics() {
        const diag = frameBridge ? frameBridge.getDiagnostics() : null;
        if (!diag) return;
        const dims = (diag.width && diag.height) ? `${diag.width}×${diag.height}` : 'waiting…';
        const needGesture = diag.paused || diag.playBlocked;
        const text = needGesture
            ? `${dims} · PAUSED (${diag.lastPlayError || 'click ▶ Play'})`
            : (streamIsBlack
                ? `${dims} · BLACK (${diag.mode}, max=${diag.lastMaxLuma})`
                : (diag.trackStalled
                    ? `${dims} · STALLED (captured window minimized? Use Tab capture)`
                    : `${dims} · LIVE (${diag.mode}${diag.bgSafe ? ' · BG' : ''})`));
        const cls = (needGesture || streamIsBlack || diag.trackStalled) ? 'sb-suit-mode' : 'sb-suit-mode live';

        ['scanStreamDiag', 'calibStreamDiag'].forEach(id => {
            const el = document.getElementById(id);
            if (el) { el.textContent = text; el.className = cls; }
        });
        ['scanLiveMonitorBar', 'calibMonitorRow'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.classList.toggle('needs-gesture', needGesture || streamIsBlack || !!diag.trackStalled);
        });
    }

    async function kickPlaybackFromGesture() {
        if (!videoEl || !frameBridge) return;
        if (videoEl.paused) {
            await frameBridge.tryPlay(videoEl);
        } else if (streamIsBlack) {
            // Pause then play inside a real user gesture (fixes Brave Flatpak PipeWire black window frame!)
            try { videoEl.pause(); } catch (_) {}
            await new Promise(r => setTimeout(r, 80));
            await frameBridge.tryPlay(videoEl);
        } else {
            await frameBridge.tryPlay(videoEl);
        }
        checkStreamBlackPixels(performance.now());
        syncModalControls();
        if (calibOpen) renderCalibrationPreview();
        notifyUi();
    }

    function checkStreamBlackPixels(nowMs) {
        if (sourceType !== 'display' || !videoEl || !frameBridge) return;
        lastBlackCheckMs = nowMs;
        const h = frameBridge.checkHealth(nowMs);
        const prevBlack = streamIsBlack;
        const prevBlocked = streamPlayBlocked;
        streamIsBlack = !!h.isBlack;
        streamPlayBlocked = !!h.playBlocked;
        updateLiveMonitorDiagnostics();
        if (prevBlack !== streamIsBlack || prevBlocked !== streamPlayBlocked) {
            syncModalControls();
            notifyUi();
        }
    }

    // Background-tab / minimized-window / unfocused-window resilience:
    //   1. MediaStreamTrackProcessor event-driven frame push (`frameBridge.setOnFrame`)
    //   2. Dedicated unthrottled Web Worker heartbeat (`scanner_heartbeat_worker.js`)
    //   3. Web Locks API freeze-exemption lock + optional Screen Wake Lock
    let heartbeatWorker = null;
    let releaseBgLockFn = null;
    let bgLockActive = false;
    let screenWakeLock = null;
    let visibilityBound = false;

    function acquireBackgroundLock() {
        if (bgLockActive) return;
        if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
            bgLockActive = true;
            try {
                navigator.locks.request('cdblackjack-live-scanner', () => new Promise((resolve) => {
                    releaseBgLockFn = resolve;
                })).catch(() => {});
            } catch (_) {
                bgLockActive = false;
            }
        }
        acquireScreenWakeLock();
    }

    function releaseBackgroundLock() {
        bgLockActive = false;
        if (releaseBgLockFn) {
            try { releaseBgLockFn(); } catch (_) {}
            releaseBgLockFn = null;
        }
        releaseScreenWakeLock();
    }

    async function acquireScreenWakeLock() {
        if (screenWakeLock) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (typeof navigator !== 'undefined' && navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
            try {
                const sentinel = await navigator.wakeLock.request('screen');
                screenWakeLock = sentinel;
                sentinel.addEventListener('release', () => {
                    if (screenWakeLock === sentinel) screenWakeLock = null;
                });
            } catch (_) {}
        }
    }

    function releaseScreenWakeLock() {
        if (!screenWakeLock) return;
        const s = screenWakeLock;
        screenWakeLock = null;
        try { s.release(); } catch (_) {}
    }

    function startHeartbeatWorker() {
        stopHeartbeatWorker();
        if (typeof Worker !== 'function') return;
        try {
            heartbeatWorker = new Worker('scanner_heartbeat_worker.js?v=70');
            heartbeatWorker.onmessage = () => {
                const nowMs = performance.now();
                if (sourceType === 'display' && frameBridge) {
                    frameBridge.pumpFromHeartbeat(nowMs);
                }
                onPumpTick(nowMs);
            };
            heartbeatWorker.onerror = () => {
                stopHeartbeatWorker();
            };
            heartbeatWorker.postMessage({ cmd: 'start', intervalMs: 33 });
        } catch (_) {
            heartbeatWorker = null;
        }
    }

    function stopHeartbeatWorker() {
        if (!heartbeatWorker) return;
        try { heartbeatWorker.postMessage({ cmd: 'stop' }); } catch (_) {}
        try { heartbeatWorker.terminate(); } catch (_) {}
        heartbeatWorker = null;
    }

    function bindVisibilityRecovery() {
        if (visibilityBound || typeof document === 'undefined') return;
        visibilityBound = true;
        const recoverOnForeground = () => {
            if (!hasSource()) return;
            if (!document.hidden) {
                if (videoEl && videoEl.paused && !paused && frameBridge) {
                    frameBridge.tryPlay(videoEl);
                }
                if (rvfcHandle === null && rafHandle === null) {
                    scheduleNextVideoCallback();
                }
                acquireScreenWakeLock();
                onPumpTick(performance.now());
            } else if (sourceType === 'display' && frameBridge) {
                // Immediately ensure TrackProcessor / ImageCapture pump is engaged upon switching tabs or minimizing
                frameBridge.pumpFromHeartbeat(performance.now());
            }
        };
        document.addEventListener('visibilitychange', recoverOnForeground);
        if (typeof window !== 'undefined') {
            window.addEventListener('focus', recoverOnForeground);
        }
    }

    function onPumpTick(nowMs) {
        if (!hasSource() || !videoEl) return;
        if (sourceType === 'display' && (nowMs - lastBlackCheckMs) >= 400) {
            checkStreamBlackPixels(nowMs);
        }
        const dr = getActiveDrawable();
        // Live scanning MUST continue at full speed even when tab is hidden, minimized, or unfocused!
        if (!paused && !calibOpen && dr && (videoEl.readyState >= 2 || dr.mode !== 'video') && (nowMs - lastProcessFrameMs) >= 16) {
            lastProcessFrameMs = nowMs;
            processFrame(nowMs);
        }
        // Only render calibration preview canvas when tab is visible
        if (calibOpen && (typeof document === 'undefined' || !document.hidden) && (nowMs - lastCalibRenderMs) >= 85) {
            lastCalibRenderMs = nowMs;
            updateFileTransportUi();
            renderCalibrationPreview();
        }
    }

    function scheduleNextVideoCallback() {
        if (!hasSource() || !videoEl) return;
        if (typeof videoEl.requestVideoFrameCallback === 'function') {
            rvfcHandle = videoEl.requestVideoFrameCallback(() => {
                rvfcHandle = null;
                onPumpTick(performance.now());
                scheduleNextVideoCallback();
            });
        } else {
            rafHandle = requestAnimationFrame((now) => {
                rafHandle = null;
                onPumpTick(now);
                scheduleNextVideoCallback();
            });
        }
    }

    function startFrameLoop() {
        cancelFrameLoop();
        bindVisibilityRecovery();
        acquireBackgroundLock();
        lastProcessFrameMs = 0;
        lastCalibRenderMs = 0;
        if (frameBridge) {
            // Event-driven directly from incoming MediaStreamTrackProcessor frames (never throttled!)
            frameBridge.setOnFrame((nowMs) => onPumpTick(nowMs));
        }
        scheduleNextVideoCallback();
        // Unthrottled Web Worker heartbeat (~30 FPS in hidden/minimized/occluded tabs!)
        startHeartbeatWorker();
        // Fallback safety heartbeat if Workers are disabled
        pumpInterval = setInterval(() => {
            onPumpTick(performance.now());
        }, 100);
    }

    function cancelFrameLoop() {
        if (frameBridge) frameBridge.setOnFrame(null);
        stopHeartbeatWorker();
        releaseBackgroundLock();
        if (rvfcHandle !== null && videoEl && typeof videoEl.cancelVideoFrameCallback === 'function') {
            try { videoEl.cancelVideoFrameCallback(rvfcHandle); } catch (_) {}
        }
        if (rafHandle !== null) cancelAnimationFrame(rafHandle);
        if (pumpInterval !== null) clearInterval(pumpInterval);
        rvfcHandle = null;
        rafHandle = null;
        pumpInterval = null;
    }

    function destroyVideoEl() {
        if (frameBridge) frameBridge.stop();
        if (!videoEl) return;
        try { videoEl.pause(); } catch (_) {}
        videoEl.srcObject = null;
        videoEl.removeAttribute('src');
        try { videoEl.load(); } catch (_) {}
        videoEl = null;
        dockLiveVideoElement();
    }

    function ensureAttachedVideoEl() {
        destroyVideoEl();
        let v = document.getElementById('scanLiveVideo');
        if (!v) {
            v = document.createElement('video');
            v.id = 'scanLiveVideo';
            v.className = 'scan-mini-video';
            document.body.appendChild(v);
        }
        v.muted = true;
        v.defaultMuted = true;
        v.playsInline = true;
        v.autoplay = true;
        v.controls = true;
        v.setAttribute('muted', '');
        v.setAttribute('playsinline', '');
        v.setAttribute('autoplay', '');
        v.setAttribute('controls', '');

        if (v.dataset.boundEvents !== '1') {
            v.dataset.boundEvents = '1';
            const refresh = () => {
                updateLiveMonitorDiagnostics();
                if (calibOpen) { updateFileTransportUi(); renderCalibrationPreview(); }
                notifyUi();
            };
            ['loadedmetadata', 'loadeddata', 'canplay', 'playing', 'play', 'pause', 'resize'].forEach(ev => v.addEventListener(ev, refresh));
            v.addEventListener('seeked', () => { resetTrackingBuffers(false); refresh(); });
            v.addEventListener('ended', refresh);
        }
        videoEl = v;
        dockLiveVideoElement();
        return v;
    }

    function waitForVideoReady(v, timeoutMs) {
        if (v && v.videoWidth > 0 && v.videoHeight > 0 && v.readyState >= 2) {
            return Promise.resolve(true);
        }
        return new Promise((resolve) => {
            let done = false;
            const evs = ['loadeddata', 'canplay', 'playing', 'resize'];
            const finish = () => {
                if (done) return;
                done = true;
                clearInterval(poll);
                clearTimeout(timer);
                evs.forEach(ev => v.removeEventListener(ev, check));
                resolve(!!(v && v.videoWidth > 0));
            };
            const check = () => {
                if (v && v.videoWidth > 0 && v.videoHeight > 0 && v.readyState >= 2) finish();
            };
            evs.forEach(ev => v.addEventListener(ev, check));
            const poll = setInterval(check, 40);
            const timer = setTimeout(finish, timeoutMs || 1400);
        });
    }

    async function startCapture(openCalibAfter) {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
            alert('Screen Capture API (getDisplayMedia) requires a modern browser on http://localhost or HTTPS.');
            return false;
        }
        let nextStream = null;
        try {
            // Match Mozilla gum_test.html constraints verbatim for Brave Flatpak / PipeWire compatibility
            nextStream = await navigator.mediaDevices.getDisplayMedia({
                video: true,
                audio: false
            });
        } catch (_) {
            return false;
        }

        stopCapture();
        stream = nextStream;
        sourceType = 'display';
        streamStartedAtMs = performance.now();
        streamIsBlack = false;
        streamPlayBlocked = false;
        lastBlackCheckMs = 0;

        const v = ensureAttachedVideoEl();
        v.srcObject = stream;
        if (frameBridge) frameBridge.attach(stream, v);
        const [track] = stream.getVideoTracks();
        if (track) track.addEventListener('ended', () => stopCapture());

        if (frameBridge) await frameBridge.tryPlay(v);
        else await v.play().catch(() => {});
        await waitForVideoReady(v, 1400);

        paused = false;
        resetTrackingBuffers(false);
        startFrameLoop();
        updateLiveMonitorDiagnostics();
        syncModalControls();
        notifyUi();
        if (openCalibAfter !== false) openCalibrationModal();
        else if (calibOpen) renderCalibrationPreview();
        return true;
    }

    async function startVideoFile(file, openCalibAfter) {
        if (!file) return false;
        stopCapture();
        fileObjectUrl = URL.createObjectURL(file);
        fileName = file.name || 'Video';
        sourceType = 'file';
        streamStartedAtMs = performance.now();
        streamIsBlack = false;
        streamPlayBlocked = false;

        const v = ensureAttachedVideoEl();
        v.src = fileObjectUrl;
        if (frameBridge) frameBridge.attach(null, v);
        const speedSel = document.getElementById('selVideoSpeed');
        if (speedSel) v.playbackRate = parseFloat(speedSel.value) || 1.0;

        if (frameBridge) await frameBridge.tryPlay(v);
        else await v.play().catch(() => {});
        await waitForVideoReady(v, 1500);

        paused = false;
        resetTrackingBuffers(false);
        startFrameLoop();
        updateLiveMonitorDiagnostics();
        syncModalControls();
        notifyUi();
        if (openCalibAfter !== false) openCalibrationModal();
        else if (calibOpen) renderCalibrationPreview();
        return true;
    }

    function stopCapture() {
        cancelFrameLoop();
        if (stream) {
            stream.getTracks().forEach(t => t.stop());
            stream = null;
        }
        if (fileObjectUrl) {
            try { URL.revokeObjectURL(fileObjectUrl); } catch (_) {}
            fileObjectUrl = null;
        }
        fileName = '';
        sourceType = 'none';
        streamIsBlack = false;
        destroyVideoEl();
        paused = false;
        resetTrackingBuffers(true);
        syncModalControls();
        if (calibOpen) renderCalibrationPreview();
        notifyUi();
    }

    function togglePause() {
        if (!hasSource()) return;
        paused = !paused;
        if (videoEl) {
            if (paused) {
                try { videoEl.pause(); } catch (_) {}
            } else if (frameBridge) {
                frameBridge.tryPlay(videoEl);
            } else {
                videoEl.play().catch(() => {});
            }
        }
        if (!paused) {
            infiniteTracker.reset();
            classicTracker.reset(true);
        }
        syncModalControls();
        notifyUi();
    }

    function isRunning() {
        return hasSource() && !paused;
    }

    function formatTimeSec(sec) {
        if (!isFinite(sec) || sec < 0) return '00:00';
        const s = Math.floor(sec);
        return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }

    function updateFileTransportUi() {
        const wrap = document.getElementById('calibVideoControls');
        if (!wrap) return;
        if (sourceType !== 'file' || !videoEl) {
            wrap.style.display = 'none';
            return;
        }
        wrap.style.display = 'flex';
        const btnPP = document.getElementById('btnVideoPlayPause');
        const rng = document.getElementById('rngVideoSeek');
        const lbl = document.getElementById('lblVideoTime');
        if (btnPP) btnPP.textContent = (videoEl.paused || paused) ? 'Play' : 'Pause';
        const dur = videoEl.duration || 0;
        const cur = videoEl.currentTime || 0;
        if (rng && dur > 0 && document.activeElement !== rng) {
            rng.value = String(Math.round((cur / dur) * 1000));
        }
        if (lbl) lbl.textContent = `${formatTimeSec(cur)} / ${formatTimeSec(dur)}`;
    }

    function captureEmptyClassicFeltNow() {
        if (!videoEl || videoEl.readyState < 2) return false;
        const gameRect = getGameRectPx();
        if (!gameRect) return false;
        const cfg = configs.classic;
        const dZp = extractZonePixels(gameRect, cfg.zones.dealerFelt, zoneCanvas, zoneCtx, 280);
        classicTracker.setEmptyFeltBg('dealerFelt', dZp.rgba);
        const pZp = extractZonePixels(gameRect, cfg.zones.playerArc, zoneCanvas, zoneCtx, 640);
        classicTracker.setEmptyFeltBg('playerArc', pZp.rgba);
        notifyUi();
        return true;
    }

    function findBestActiveSpan(arr, len, thresh, maxGap) {
        let bestS = 0, bestE = len - 1, bestLen = 0, i = 0;
        while (i < len) {
            if (arr[i] < thresh) { i++; continue; }
            const s = i;
            let e = i, gap = 0;
            i++;
            while (i < len) {
                if (arr[i] >= thresh) { e = i; gap = 0; }
                else { gap++; if (gap > maxGap) break; }
                i++;
            }
            if ((e - s + 1) > bestLen) { bestLen = e - s + 1; bestS = s; bestE = e; }
        }
        return bestLen > 0 ? [bestS, bestE] : [0, len - 1];
    }

    function autoDetectIframeBounds() {
        const dr = getActiveDrawable();
        if (!dr) return;
        const vw = dr.w, vh = dr.h;
        const sw = 320, sh = Math.max(120, Math.round((vh / vw) * 320));
        zoneCanvas.width = sw;
        zoneCanvas.height = sh;
        zoneCtx.drawImage(dr.el, 0, 0, vw, vh, 0, 0, sw, sh);
        const rgba = zoneCtx.getImageData(0, 0, sw, sh).data;
        const lums = new Uint8Array(sw * sh);
        for (let p = 0, i = 0; p < sw * sh; p++, i += 4) {
            lums[p] = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) | 0;
        }
        const rich = new Uint8Array(sw * sh);
        for (let y = 1; y < sh - 1; y++) {
            for (let x = 1; x < sw - 1; x++) {
                const p = y * sw + x;
                const i = p * 4;
                const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                const lum = lums[p];
                if (lum < 7) continue;
                const chroma = Math.max(r, g, b) - Math.min(r, g, b);
                if (lum > 238 && chroma < 12) continue;
                const grad = Math.abs(lum - lums[p - 1]) + Math.abs(lum - lums[p - sw]);
                if (chroma <= 7 && grad <= 3 && (lum < 32 || lum > 212)) continue;
                if (chroma >= 10 || (grad >= 5 && lum >= 10 && lum <= 235)) rich[p] = 1;
            }
        }
        const rowCoarse = new Float32Array(sh);
        for (let y = 0; y < sh; y++) {
            let cnt = 0;
            for (let x = 0; x < sw; x++) cnt += rich[y * sw + x];
            rowCoarse[y] = cnt / sw;
        }
        const [cy0, cy1] = findBestActiveSpan(rowCoarse, sh, 0.14, 2);
        const colRich = new Float32Array(sw);
        const cH = Math.max(1, cy1 - cy0 + 1);
        for (let x = 0; x < sw; x++) {
            let cnt = 0;
            for (let y = cy0; y <= cy1; y++) cnt += rich[y * sw + x];
            colRich[x] = cnt / cH;
        }
        const [x0, x1] = findBestActiveSpan(colRich, sw, 0.12, 2);
        const rowExact = new Float32Array(sh);
        const cW = Math.max(1, x1 - x0 + 1);
        for (let y = 0; y < sh; y++) {
            let cnt = 0;
            for (let x = x0; x <= x1; x++) cnt += rich[y * sw + x];
            rowExact[y] = cnt / cW;
        }
        const [y0, y1] = findBestActiveSpan(rowExact, sh, 0.14, 2);
        if ((x1 - x0) >= sw * 0.28 && (y1 - y0) >= sh * 0.24) {
            activeConfig().gameCrop = [
                Math.max(0, x0 / sw),
                Math.max(0, y0 / sh),
                Math.min(1, (x1 - x0 + 1) / sw),
                Math.min(1, (y1 - y0 + 1) / sh)
            ];
            markConfigDirty(presetMode);
            infiniteTracker.reset();
            classicTracker.reset(true);
            renderCalibrationPreview();
        }
    }

    function snapCropTo169() {
        const dr = getActiveDrawable();
        if (!dr) return;
        const vw = dr.w, vh = dr.h;
        const gc = activeConfig().gameCrop;
        let px = gc[0] * vw, py = gc[1] * vh, pw = gc[2] * vw, ph = gc[3] * vh;
        const cx = px + pw * 0.5, cy = py + ph * 0.5;
        let targetW = pw, targetH = targetW * (9 / 16);
        if (targetH > vh) { targetH = vh; targetW = targetH * (16 / 9); }
        if (targetW > vw) { targetW = vw; targetH = targetW * (9 / 16); }
        px = Math.max(0, Math.min(vw - targetW, cx - targetW * 0.5));
        py = Math.max(0, Math.min(vh - targetH, cy - targetH * 0.5));
        activeConfig().gameCrop = [px / vw, py / vh, targetW / vw, targetH / vh];
        markConfigDirty(presetMode);
        infiniteTracker.reset();
        classicTracker.reset(true);
        renderCalibrationPreview();
    }

    // --- Interactive Calibration Modal ---
    let calibOpen = false;
    let calibStep = 'crop';
    let calibDebugMode = 'normal'; // 'normal' | 'white' | 'ink'
    let calibDrag = null;

    function applyCalibDebugShader(ctx, w, h, cfg) {
        if (calibDebugMode === 'normal') return;
        const img = ctx.getImageData(0, 0, w, h);
        const d = img.data;
        const cc = (cfg && cfg.colorCalib) || {};
        const lumMin = cc.paperLumMin ?? 178;
        const satMax = cc.paperSatMax ?? 44;
        const redMinR = cc.redMinR ?? 100;
        const rednessMin = cc.rednessMin ?? 30;
        const blkOff = cc.blackLumOffset ?? 44;

        for (let i = 0; i < d.length; i += 4) {
            const r = d[i], g = d[i + 1], b = d[i + 2];
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
            const isW = lum >= lumMin && (mx - mn) <= satMax;
            if (calibDebugMode === 'white') {
                if (isW) { d[i] = 0; d[i + 1] = 230; d[i + 2] = 118; }
                else { d[i] = r * 0.22; d[i + 1] = g * 0.22; d[i + 2] = b * 0.22; }
            } else if (calibDebugMode === 'ink') {
                const isGold = ModelCore.isGoldCoinOrSparkle && ModelCore.isGoldCoinOrSparkle(r, g, b);
                const redness = r - Math.max(g, b);
                const isR = !isGold && r >= redMinR && redness >= rednessMin && lum < 215;
                const isB = !isGold && lum <= (230 - blkOff) && redness < rednessMin - 4 && !(g > r + 12);
                if (isGold) { d[i] = 72; d[i + 1] = 64; d[i + 2] = 36; }
                else if (isR) { d[i] = 255; d[i + 1] = 55; d[i + 2] = 75; }
                else if (isB) { d[i] = 56; d[i + 1] = 189; d[i + 2] = 248; }
                else if (isW) { d[i] = 235; d[i + 1] = 238; d[i + 2] = 244; }
                else { d[i] = r * 0.2; d[i + 1] = g * 0.2; d[i + 2] = b * 0.2; }
            }
        }
        ctx.putImageData(img, 0, 0);
    }

    function syncCalibTuningControls() {
        const cfg = activeConfig();
        const cc = cfg.colorCalib || {};
        const tr = cfg.tracker || {};

        const tagEl = document.getElementById('calibCfgModelTag');
        const pathEl = document.getElementById('calibCfgModelPath');
        if (tagEl) tagEl.textContent = presetMode;
        if (pathEl) pathEl.textContent = presetMode;

        const setSld = (sldId, lblId, val, dec) => {
            const s = document.getElementById(sldId);
            const l = document.getElementById(lblId);
            if (s && val !== undefined) s.value = String(val);
            if (l && val !== undefined) l.textContent = dec ? Number(val).toFixed(dec) : String(val);
        };
        setSld('calibSldPaperLum', 'calibValPaperLum', cc.paperLumMin ?? 178, 0);
        setSld('calibSldPaperSat', 'calibValPaperSat', cc.paperSatMax ?? 44, 0);
        setSld('calibSldRedness', 'calibValRedness', cc.rednessMin ?? 30, 0);
        setSld('calibSldBlackOff', 'calibValBlackOff', cc.blackLumOffset ?? 44, 0);
        setSld('calibSldRedRatio', 'calibValRedRatio', cc.redRatioRed ?? 0.38, 2);
        setSld('calibSldSuitConf', 'calibValSuitConf', tr.suitConfMin ?? 0.65, 2);
        setSld('calibSldRankConf', 'calibValRankConf', tr.rankConfMin ?? 0.50, 2);
        setSld('calibSldCardConf', 'calibValCardConf', tr.cardConfMin ?? 0.50, 2);
        setSld('calibSldMinBoxConf', 'calibValMinBoxConf', tr.minBoxConf ?? 0.50, 2);
        setSld('calibSldHoleFrames', 'calibValHoleFrames', tr.holeConfirmFrames ?? 2, 0);
        setSld('calibSldHoleDelay', 'calibValHoleDelay', tr.holeEmitDelayMs ?? 1300, 0);
        setSld('calibSldDealerFrames', 'calibValDealerFrames', tr.dealerConfirmFrames ?? 2, 0);

        const isClassic = (presetMode === 'classic');
        const classicBox = document.getElementById('calibClassicSeatsBox');
        const infBox = document.getElementById('calibInfiniteHoleBox');
        if (classicBox) classicBox.style.display = isClassic ? 'block' : 'none';
        if (infBox) infBox.style.display = isClassic ? 'none' : 'flex';

        if (!isClassic) {
            const chkHole = document.getElementById('chkCalibMonitorHole');
            const chkBets = document.getElementById('chkCalibPauseHoleOnBets');
            if (chkHole) chkHole.checked = !!configs.infinite.monitorHole;
            if (chkBets) chkBets.checked = configs.infinite.pauseHoleOnBets !== false;
        } else if (Array.isArray(cfg.seats)) {
            const grid = document.getElementById('calibClassicSeatsGrid');
            if (grid) {
                grid.innerHTML = cfg.seats.map((st, idx) => `
                    <label class="calib-slider-item">
                        <span class="calib-slider-hdr"><span>Seat ${st.seat} Angle</span><b id="calibValSeatAng_${idx}">${st.angleDeg}°</b></span>
                        <input type="range" data-calib-seat-idx="${idx}" min="-45" max="45" step="1" value="${st.angleDeg}">
                    </label>
                `).join('');
                grid.querySelectorAll('input[data-calib-seat-idx]').forEach(inp => {
                    inp.addEventListener('input', () => {
                        const idx = parseInt(inp.dataset.calibSeatIdx, 10);
                        const deg = parseInt(inp.value, 10) || 0;
                        configs.classic.seats[idx].angleDeg = deg;
                        const lbl = document.getElementById('calibValSeatAng_' + idx);
                        if (lbl) lbl.textContent = `${deg}°`;
                        if (calibStep === 'crop') { calibStep = 'zones'; syncModalControls(); }
                        classicTracker.reset(true);
                        renderCalibrationPreview();
                        markConfigDirty('classic');
                    });
                });
            }
        }

        document.querySelectorAll('#calibDebugViewGroup .seg-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.dbg === calibDebugMode);
        });
    }

    function openCalibrationModal() {
        const modal = document.getElementById('scannerModal');
        if (!modal) return;
        calibOpen = true;
        pmInlineState = null;
        diskStatusOverride = null;
        modal.style.display = 'flex';
        dockLiveVideoElement();
        updateLiveMonitorDiagnostics();
        syncModalControls();
        updateFileTransportUi();
        renderCalibrationPreview();
    }

    function closeCalibrationModal() {
        const modal = document.getElementById('scannerModal');
        if (modal) modal.style.display = 'none';
        calibOpen = false;
        calibDrag = null;
        pmInlineState = null;
        dockLiveVideoElement();
    }

    function openPmInline(state) {
        pmInlineState = state;
        syncProfileControls();
        const inp = document.getElementById('calibPmInlineInput');
        if (inp && (state.mode === 'saveAs' || state.mode === 'rename')) {
            inp.value = state.initialValue || '';
            setTimeout(() => { inp.focus(); inp.select(); }, 0);
        }
    }

    function closePmInline() {
        pmInlineState = null;
        syncProfileControls();
    }

    function syncProfileControls() {
        const m = presetMode;
        const prof = getActiveProfile(m);
        const isDefault = !prof;
        const dirty = !!configDirty[m];
        const profList = serverProfiles[m] || [];
        const dispName = isDefault ? 'Repo Default' : (prof.name || prof.id);
        const shortName = dispName.length > 22 ? (dispName.slice(0, 21) + '…') : dispName;

        const profSel = document.getElementById('calibProfileSelect');
        if (profSel) {
            profSel.innerHTML = '';
            const optDef = document.createElement('option');
            optDef.value = REPO_DEFAULT_SELECT_VAL;
            optDef.textContent = '★ Repo Default (config.json)';
            profSel.appendChild(optDef);
            if (profList.length > 0) {
                const grp = document.createElement('optgroup');
                grp.label = `Local Profiles — gitignored (${profList.length})`;
                for (const p of profList) {
                    const opt = document.createElement('option');
                    opt.value = p.id;
                    opt.textContent = p.name || p.id;
                    grp.appendChild(opt);
                }
                profSel.appendChild(grp);
            }
            profSel.value = isDefault ? REPO_DEFAULT_SELECT_VAL : prof.id;
        }

        const srcPill = document.getElementById('calibSourcePill');
        if (srcPill) {
            srcPill.classList.toggle('is-default', isDefault);
            srcPill.classList.toggle('is-profile', !isDefault);
            if (isDefault) {
                srcPill.textContent = 'REPO DEFAULT · tracked';
                srcPill.title = `Tracked in git: data/scanner/${m}/config.json`;
            } else {
                srcPill.textContent = 'LOCAL PROFILE · gitignored';
                srcPill.title = `Local profile (gitignored): data/scanner/${m}/profiles/${prof.id}.json`;
            }
        }

        if (diskStatusOverride) {
            setCalibDiskBadge(diskStatusOverride.text, diskStatusOverride.cls);
        } else if (dirty) {
            setCalibDiskBadge(isDefault ? 'Unsaved · Repo Default' : `Unsaved · "${shortName}"`, 'warn');
        } else {
            setCalibDiskBadge(isDefault ? 'Saved (Repo Default) ✓' : `Saved ("${shortName}") ✓`, 'live');
        }

        const saveLabel = isDefault
            ? (dirty ? 'Save Repo Default •' : 'Save Repo Default')
            : (dirty ? `Save "${shortName}" •` : `Save "${shortName}"`);
        const saveTitle = isDefault
            ? `Overwrite tracked Repo Default at data/scanner/${m}/config.json`
            : `Save crop, zones & thresholds to local gitignored profile "${dispName}" (data/scanner/${m}/profiles/${prof.id}.json)`;

        for (const btnId of ['btnCalibSaveActive', 'btnCalibSaveConfig']) {
            const b = document.getElementById(btnId);
            if (!b) continue;
            b.textContent = saveLabel;
            b.title = saveTitle;
            b.classList.toggle('is-dirty', dirty);
        }

        const btnRename = document.getElementById('btnCalibRenameProfile');
        if (btnRename) btnRename.style.display = isDefault ? 'none' : 'inline-block';
        const btnDelete = document.getElementById('btnCalibDeleteProfile');
        if (btnDelete) btnDelete.style.display = isDefault ? 'none' : 'inline-block';
        const btnPromote = document.getElementById('btnCalibPromoteDefault');
        if (btnPromote) {
            btnPromote.style.display = isDefault ? 'none' : 'inline-block';
            btnPromote.title = `Copy "${dispName}" into tracked data/scanner/${m}/config.json (Repo Default)`;
        }
        const btnRevert = document.getElementById('btnCalibRevertConfig');
        if (btnRevert) btnRevert.style.display = dirty ? 'inline-block' : 'none';

        const btnResetThresh = document.getElementById('btnCalibResetThresholds');
        if (btnResetThresh) {
            btnResetThresh.textContent = isDefault ? 'Reset to Factory Defaults' : 'Reset to Repo Default';
            btnResetThresh.title = isDefault
                ? 'Reset color & tracker thresholds to built-in factory defaults (unsaved until you click Save Repo Default)'
                : `Reset color & tracker thresholds to tracked Repo Default (data/scanner/${m}/config.json)`;
        }
        const btnResetZones = document.getElementById('btnCalibResetZones');
        if (btnResetZones) {
            btnResetZones.title = isDefault
                ? 'Reset scan zones to built-in factory preset (unsaved until saved)'
                : `Reset scan zones to tracked Repo Default (data/scanner/${m}/config.json)`;
        }

        const targetNote = document.getElementById('calibCfgTargetNote');
        if (targetNote) {
            const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            if (isDefault) {
                targetNote.innerHTML = `Editing <strong>Repo Default</strong> (tracked): <code>data/scanner/${esc(m)}/config.json</code>. Edits are not written until you save.`;
            } else {
                targetNote.innerHTML = `Editing local profile <strong>${esc(dispName)}</strong> (gitignored): <code>data/scanner/${esc(m)}/profiles/${esc(prof.id)}.json</code>. Tracked <code>config.json</code> stays untouched.`;
            }
        }

        const inlineBar = document.getElementById('calibPmInline');
        const inlineLbl = document.getElementById('calibPmInlineLabel');
        const inlineInp = document.getElementById('calibPmInlineInput');
        const btnConfirm = document.getElementById('btnCalibPmConfirm');
        const btnAlt = document.getElementById('btnCalibPmAlt');
        if (inlineBar) {
            if (!pmInlineState) {
                inlineBar.style.display = 'none';
            } else {
                inlineBar.style.display = 'flex';
                const mode = pmInlineState.mode;
                const needInput = (mode === 'saveAs' || mode === 'rename');
                if (inlineInp) inlineInp.style.display = needInput ? 'inline-block' : 'none';
                if (btnAlt) btnAlt.style.display = (mode === 'switchGuard') ? 'inline-block' : 'none';
                if (btnConfirm) {
                    btnConfirm.classList.toggle('act-danger', mode === 'delete');
                    btnConfirm.classList.toggle('act-primary', mode !== 'delete');
                }
                if (mode === 'saveAs') {
                    if (inlineLbl) inlineLbl.textContent = 'New local profile (gitignored):';
                    if (btnConfirm) btnConfirm.textContent = 'Create Profile';
                } else if (mode === 'rename') {
                    if (inlineLbl) inlineLbl.textContent = `Rename "${shortName}":`;
                    if (btnConfirm) btnConfirm.textContent = 'Save Name';
                } else if (mode === 'delete') {
                    if (inlineLbl) inlineLbl.textContent = `Delete local profile "${dispName}"? (Tracked config.json is unaffected)`;
                    if (btnConfirm) btnConfirm.textContent = 'Confirm Delete';
                } else if (mode === 'promote') {
                    if (inlineLbl) inlineLbl.textContent = `Overwrite tracked Repo Default (data/scanner/${m}/config.json) with "${dispName}"?`;
                    if (btnConfirm) btnConfirm.textContent = 'Overwrite Repo Default';
                } else if (mode === 'switchGuard') {
                    const destName = pmInlineState.pendingTargetLabel || 'selected config';
                    if (inlineLbl) inlineLbl.textContent = `Unsaved changes in "${shortName}". Before switching to "${destName}":`;
                    if (btnConfirm) btnConfirm.textContent = `Save & Switch`;
                    if (btnAlt) btnAlt.textContent = 'Discard & Switch';
                }
            }
        }
    }

    function syncModalControls() {
        const stepCropBtn = document.getElementById('btnCalibStepCrop');
        const stepZonesBtn = document.getElementById('btnCalibStepZones');
        if (stepCropBtn) stepCropBtn.classList.toggle('active', calibStep === 'crop');
        if (stepZonesBtn) stepZonesBtn.classList.toggle('active', calibStep === 'zones');
        const warnEl = document.getElementById('calibBlackWarning');
        if (warnEl) warnEl.style.display = streamIsBlack ? 'block' : 'none';
        const btnEmptyFelt = document.getElementById('btnCalibEmptyFelt');
        if (btnEmptyFelt) btnEmptyFelt.style.display = (presetMode === 'classic') ? 'inline-block' : 'none';
        syncCalibTuningControls();
        const hint = document.getElementById('calibHintText');
        if (hint) {
            hint.textContent = calibStep === 'crop'
                ? 'Step 1: Drag over the 16:9 player or game iframe (or click "Auto-Detect Player" / "Snap 16:9"). Click Save or Save As Profile when ready.'
                : 'Step 2: Adjust scan zones. Live Rank + Suit detections from your trained model highlight automatically.';
        }
        syncProfileControls();
        updateFileTransportUi();
    }

    function renderCalibrationPreview() {
        const canvas = document.getElementById('scannerCalibCanvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const dr = getActiveDrawable();
        if (!hasSource() || !dr) {
            canvas.width = 800;
            canvas.height = 450;
            ctx.fillStyle = '#0d1016';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = '#98a2b3';
            ctx.font = '14px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(hasSource()
                ? 'Waiting for first video frame… (Click "▶ Play / Kick Stream" above if paused)'
                : 'No active source. Click "Reselect Source" or open Trainer Studio to train this model.', 400, 225);
            return;
        }

        const vw = dr.w, vh = dr.h;
        const maxW = 920;
        const cfg = activeConfig();
        const gc = cfg.gameCrop;

        if (calibStep === 'crop') {
            const scale = Math.min(1, maxW / vw);
            const cw = Math.round(vw * scale), ch = Math.round(vh * scale);
            if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
            ctx.drawImage(dr.el, 0, 0, cw, ch);
            const gx = gc[0] * cw, gy = gc[1] * ch, gw = gc[2] * cw, gh = gc[3] * ch;
            ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
            ctx.fillRect(0, 0, cw, gy);
            ctx.fillRect(0, gy + gh, cw, ch - (gy + gh));
            ctx.fillRect(0, gy, gx, gh);
            ctx.fillRect(gx + gw, gy, cw - (gx + gw), gh);
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 2;
            ctx.strokeRect(gx, gy, gw, gh);
            ctx.fillStyle = '#38bdf8';
            const hs = 8;
            ctx.fillRect(gx - 2, gy - 2, hs, hs);
            ctx.fillRect(gx + gw - hs + 2, gy - 2, hs, hs);
            ctx.fillRect(gx - 2, gy + gh - hs + 2, hs, hs);
            ctx.fillRect(gx + gw - hs + 2, gy + gh - hs + 2, hs, hs);
            const pw = Math.round(gc[2] * vw), ph = Math.round(gc[3] * vh);
            ctx.font = 'bold 12px monospace';
            ctx.textAlign = 'left';
            ctx.fillText(`GAME CROP [${presetMode.toUpperCase()}] (${pw}×${ph})`, gx + 6, Math.max(14, gy - 6));
        } else {
            const sx = gc[0] * vw, sy = gc[1] * vh;
            const sw = Math.max(64, gc[2] * vw), sh = Math.max(48, gc[3] * vh);
            const zScale = Math.min(1, maxW / sw);
            const zw = Math.round(sw * zScale), zh = Math.round(sh * zScale);
            if (canvas.width !== zw || canvas.height !== zh) { canvas.width = zw; canvas.height = zh; }
            ctx.drawImage(dr.el, sx, sy, sw, sh, 0, 0, zw, zh);
            applyCalibDebugShader(ctx, zw, zh, cfg);

            const activeZones = cfg.zones;
            const zoneColors = { dealer: '#38bdf8', player: '#00e676', hole: '#ffa502', bets: '#a855f7', dealerFelt: '#38bdf8', playerArc: '#00e676' };
            const zoneLabels = {
                dealer: 'DEALER OVERLAY',
                player: 'PLAYER OVERLAY',
                hole: 'FAST HOLE',
                bets: 'PLACE BETS ZONE',
                dealerFelt: 'DEALER FELT',
                playerArc: '7-SEAT FELT ARC'
            };

            let previewBettingInfo = null;
            if (presetMode === 'infinite' && cfg.pauseHoleOnBets !== false && activeZones.bets) {
                const gameRect = getGameRectPx();
                if (gameRect) {
                    const bp = extractZonePixels(gameRect, activeZones.bets, zoneCanvas, zoneCtx, 360);
                    const bDet = ModelCore.detectInfiniteBettingPhase(bp.rgba, bp.w, bp.h, cfg);
                    previewBettingInfo = Object.assign({ dh: bp.h }, bDet);
                }
            }

            const placedTags = [];
            for (const key of Object.keys(activeZones)) {
                const z = activeZones[key];
                const rx = z[0] * zw, ry = z[1] * zh, rw = z[2] * zw, rh = z[3] * zh;
                const isHoleDisabled = (key === 'hole' && !cfg.monitorHole);
                const isBetsDisabled = (key === 'bets' && cfg.pauseHoleOnBets === false);
                const isBetsActive = (key === 'bets' && !isBetsDisabled && previewBettingInfo && previewBettingInfo.active);
                const isHolePaused = (key === 'hole' && !isHoleDisabled && previewBettingInfo && previewBettingInfo.active);
                const col = isHoleDisabled
                    ? 'rgba(255, 165, 2, 0.55)'
                    : (isBetsDisabled
                        ? 'rgba(168, 85, 247, 0.50)'
                        : (isBetsActive ? '#00e676' : (zoneColors[key] || '#38bdf8')));
                ctx.strokeStyle = col;
                ctx.lineWidth = isBetsActive ? 2.5 : ((isHoleDisabled || isBetsDisabled) ? 1.6 : 2);
                if (isHolePaused || isHoleDisabled || isBetsDisabled) ctx.setLineDash([5, 4]);
                ctx.strokeRect(rx, ry, rw, rh);
                ctx.setLineDash([]);
                ctx.fillStyle = col;
                ctx.fillRect(rx + rw - 8, ry + rh - 8, 8, 8);
                if (isBetsActive && previewBettingInfo.barRowY >= 0 && previewBettingInfo.dh > 0) {
                    const by = ry + (previewBettingInfo.barRowY / previewBettingInfo.dh) * rh;
                    const bh = Math.max(2, (previewBettingInfo.barH / previewBettingInfo.dh) * rh);
                    ctx.fillStyle = 'rgba(0, 230, 118, 0.28)';
                    ctx.fillRect(rx + 2, by, Math.max(4, rw - 4), bh);
                }
                ctx.font = 'bold 11px monospace';
                ctx.textAlign = 'left';
                let lbl = zoneLabels[key] || key;
                if (key === 'bets') {
                    if (isBetsDisabled) {
                        lbl = 'PLACE BETS ZONE [OFF]';
                    } else if (previewBettingInfo) {
                        const modeTag = previewBettingInfo.uiMode === 'chips'
                            ? 'CHIPS'
                            : (previewBettingInfo.uiMode === 'result'
                                ? 'RESULT'
                                : (previewBettingInfo.uiMode === 'ring'
                                    ? previewBettingInfo.barColor.toUpperCase()
                                    : `${previewBettingInfo.barColor.toUpperCase()} ${Math.round(previewBettingInfo.barFrac * 100)}%`));
                        lbl = previewBettingInfo.active
                            ? `BETS [ACTIVE · ${modeTag} — HOLE PAUSED]`
                            : 'PLACE BETS ZONE [idle — bar / chips / timer / result]';
                    }
                } else if (isHoleDisabled) {
                    lbl = 'FAST HOLE [OFF — enable Fast Hole]';
                } else if (isHolePaused) {
                    lbl = 'FAST HOLE [PAUSED: BETTING]';
                }
                ctx.fillText(lbl, rx + 4, Math.max(12, ry - 4));
                if (key !== 'bets' && !isHolePaused && !isHoleDisabled) {
                    drawLivePreviewDetections(ctx, key, z, zw, zh, placedTags);
                }
            }
        }
    }

    function drawLivePreviewDetections(ctx, zoneKey, normZone, zw, zh, sharedPlaced) {
        const gameRect = getGameRectPx();
        if (!gameRect) return;
        const cfg = activeConfig();
        const mod = activeModel();
        const opts = { colorOnly: colorOnlyMode };
        const maxDim = zoneKey === 'playerArc' ? 640 : (zoneKey === 'hole' ? 140 : (zoneKey === 'dealerFelt' ? 280 : 340));
        const zp = extractZonePixels(gameRect, normZone, zoneCanvas, zoneCtx, maxDim);
        let cards = [];
        if (zoneKey === 'dealer') {
            cards = ModelCore.detectInfiniteDealerZone(zp.rgba, zp.w, zp.h, zp.refGameW, zp.refGameH, mod, cfg, opts);
        } else if (zoneKey === 'player') {
            cards = ModelCore.detectInfinitePlayerZone(zp.rgba, zp.w, zp.h, zp.refGameW, zp.refGameH, mod, cfg, opts);
        } else if (zoneKey === 'hole') {
            const hObs = ModelCore.detectInfiniteHoleZone(zp.rgba, zp.w, zp.h, mod, cfg, opts);
            if (hObs.present && hObs.card) cards = [hObs.card];
        } else {
            const isD = (zoneKey === 'dealerFelt');
            if (shouldUseClassicOnnx()) {
                const cache = classicOnnxPreviewCache[zoneKey];
                cards = (cache && (performance.now() - cache.ts) < 1500) ? cache.cards : [];
                if (!classicOnnxPreviewInFlight[zoneKey]) {
                    classicOnnxPreviewInFlight[zoneKey] = true;
                    const rgbaSnap = new Uint8ClampedArray(zp.rgba);
                    const sw = zp.w, sh = zp.h, rW = zp.refGameW, rH = zp.refGameH;
                    classicOnnxClient.detectClassicZone(
                        rgbaSnap, sw, sh, rW, rH, mod, cfg,
                        Object.assign({ isDealerFelt: isD, dropIfBusy: true }, opts)
                    ).then((res) => {
                        classicOnnxPreviewInFlight[zoneKey] = false;
                        if (res && res.ok) {
                            classicOnnxPreviewCache[zoneKey] = {
                                cards: res.cards || [],
                                ts: performance.now(),
                                inferMs: res.inferMs || 0,
                                provider: res.provider || ''
                            };
                        }
                    }).catch(() => { classicOnnxPreviewInFlight[zoneKey] = false; });
                }
            } else {
                const bg = classicTracker.getBg(zoneKey);
                const { solid } = ModelCore.buildClassicFeltSolidMask(zp.rgba, zp.w, zp.h, bg, cfg);
                cards = ModelCore.detectClassicFeltZone(zp.rgba, zp.w, zp.h, zp.refGameW, zp.refGameH, solid, mod, cfg,
                    Object.assign({ isDealerFelt: isD }, opts));
            }
        }

        const rx = normZone[0] * zw, ry = normZone[1] * zh;
        const scaleX = (normZone[2] * zw) / zp.w;
        const scaleY = (normZone[3] * zh) / zp.h;
        if ((zoneKey === 'playerArc' || zoneKey === 'dealerFelt') && shouldUseClassicOnnx()) {
            const st = classicOnnxClient.getStatus();
            const cMeta = classicOnnxPreviewCache[zoneKey];
            const msTxt = (cMeta && cMeta.inferMs) ? `${Math.round(cMeta.inferMs)}ms` : 'ready';
            const badge = `ONNX · ${(st.provider || 'wasm').toUpperCase()} · ${msTxt}`;
            ctx.save();
            ctx.font = 'bold 10px monospace';
            const bw = Math.ceil(ctx.measureText(badge).width) + 10;
            const bx = rx + normZone[2] * zw - bw - 3;
            const by = Math.max(2, ry - 15);
            ctx.fillStyle = 'rgba(16, 185, 129, 0.90)';
            ctx.fillRect(bx, by, bw, 14);
            ctx.fillStyle = '#071a13';
            ctx.fillText(badge, bx + 5, by + 10);
            ctx.restore();
        }
        const boxes = cards.map(c => ({
            c,
            x: rx + c.box.x * scaleX,
            y: ry + c.box.y * scaleY,
            w: c.box.w * scaleX,
            h: c.box.h * scaleY
        }));
        for (const item of boxes) {
            const isRed = (item.c.color === 'R');
            ctx.strokeStyle = isRed ? '#ff4757' : '#e8ecf2';
            ctx.lineWidth = 1.6;
            ctx.strokeRect(item.x, item.y, item.w, item.h);
        }
        const placed = sharedPlaced || [];
        ctx.font = 'bold 11px monospace';
        const showPct = !!(mod && mod.trained && !colorOnlyMode);
        for (const item of boxes) {
            const isRed = (item.c.color === 'R');
            const rPct = Math.round((item.c.rankConf || 0) * 100);
            const sPct = Math.round((item.c.pipConf || item.c.suitConf || 0) * 100);
            const baseLbl = `${item.c.rank || '?'}${SUIT_GLYPHS[item.c.suit] || item.c.suit}`;
            const lbl = showPct ? `${baseLbl} ${rPct}/${sPct}%` : baseLbl;
            const tw = Math.max(26, Math.ceil(ctx.measureText(lbl).width) + 8);
            const th = 16;
            const clampX = (x) => Math.max(1, Math.min(zw - tw - 1, x));
            const clampY = (y) => Math.max(1, Math.min(zh - th - 1, y));
            const overlapsAny = (x, y) => placed.some(r =>
                !(x + tw + 2 <= r.x || x >= r.x + r.w + 2 || y + th + 2 <= r.y || y >= r.y + r.h + 2)
            );
            const tries = [
                { x: clampX(item.x), y: clampY(item.y - th - 2) },
                { x: clampX(item.x), y: clampY(item.y - (th + 2) * 2) },
                { x: clampX(item.x), y: clampY(item.y - (th + 2) * 3) },
                { x: clampX(item.x), y: clampY(item.y + item.h + 2) },
                { x: clampX(item.x + item.w + 3), y: clampY(item.y) },
                { x: clampX(item.x - tw - 3), y: clampY(item.y) }
            ];
            let chosen = tries[0];
            for (const t of tries) { if (!overlapsAny(t.x, t.y)) { chosen = t; break; } }
            placed.push({ x: chosen.x, y: chosen.y, w: tw, h: th });
            const bg = isRed ? 'rgba(255, 71, 87, 0.92)' : 'rgba(25, 29, 36, 0.92)';
            const ax = Math.max(item.x + 2, Math.min(item.x + item.w - 2, chosen.x + Math.min(8, tw * 0.5)));
            if (chosen.y + th < item.y - 3) {
                ctx.strokeStyle = bg; ctx.lineWidth = 1.2;
                ctx.beginPath(); ctx.moveTo(ax, chosen.y + th); ctx.lineTo(ax, item.y); ctx.stroke();
            } else if (chosen.y > item.y + item.h + 3) {
                ctx.strokeStyle = bg; ctx.lineWidth = 1.2;
                ctx.beginPath(); ctx.moveTo(ax, chosen.y); ctx.lineTo(ax, item.y + item.h); ctx.stroke();
            }
            ctx.fillStyle = bg;
            ctx.fillRect(chosen.x, chosen.y, tw, th);
            ctx.fillStyle = '#ffffff';
            ctx.fillText(lbl, chosen.x + 4, chosen.y + 12);
        }
    }

    function bindCalibrationCanvasEvents() {
        const canvas = document.getElementById('scannerCalibCanvas');
        if (!canvas || canvas.dataset.bound === '1') return;
        canvas.dataset.bound = '1';

        const getNormPt = (e) => {
            const rect = canvas.getBoundingClientRect();
            return {
                x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
                y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)))
            };
        };

        canvas.addEventListener('mousedown', (e) => {
            if (videoEl && (videoEl.paused || streamIsBlack)) {
                kickPlaybackFromGesture();
            }
            const pt = getNormPt(e);
            const cfg = activeConfig();
            if (calibStep === 'crop') {
                const [cx, cy, cw, ch] = cfg.gameCrop;
                const corners = [
                    { id: 'nw', x: cx, y: cy },
                    { id: 'ne', x: cx + cw, y: cy },
                    { id: 'sw', x: cx, y: cy + ch },
                    { id: 'se', x: cx + cw, y: cy + ch }
                ];
                for (const c of corners) {
                    if (Math.abs(pt.x - c.x) < 0.028 && Math.abs(pt.y - c.y) < 0.036) {
                        calibDrag = { type: 'crop_corner', corner: c.id, orig: cfg.gameCrop.slice() };
                        return;
                    }
                }
                if ((cw < 0.97 || ch < 0.97) && pt.x >= cx && pt.x <= cx + cw && pt.y >= cy && pt.y <= cy + ch) {
                    calibDrag = { type: 'crop_move', orig: cfg.gameCrop.slice(), sx: pt.x, sy: pt.y };
                    return;
                }
                calibDrag = { type: 'crop_new', sx: pt.x, sy: pt.y };
            } else {
                const activeZones = cfg.zones;
                const visibleKeys = Object.keys(activeZones)
                    .sort((a, b) => (activeZones[a][2] * activeZones[a][3]) - (activeZones[b][2] * activeZones[b][3]));
                for (const key of visibleKeys) {
                    const z = activeZones[key];
                    if (Math.abs(pt.x - (z[0] + z[2])) < 0.025 && Math.abs(pt.y - (z[1] + z[3])) < 0.035) {
                        calibDrag = { type: 'resize', key, orig: z.slice(), sx: pt.x, sy: pt.y };
                        return;
                    }
                }
                for (const key of visibleKeys) {
                    const z = activeZones[key];
                    if (pt.x >= z[0] && pt.x <= z[0] + z[2] && pt.y >= z[1] && pt.y <= z[1] + z[3]) {
                        calibDrag = { type: 'move', key, orig: z.slice(), sx: pt.x, sy: pt.y };
                        return;
                    }
                }
            }
        });

        window.addEventListener('mousemove', (e) => {
            if (!calibDrag || !calibOpen) return;
            const pt = getNormPt(e);
            const cfg = activeConfig();
            if (calibDrag.type === 'crop_new') {
                const x0 = Math.min(calibDrag.sx, pt.x), y0 = Math.min(calibDrag.sy, pt.y);
                const w = Math.max(0.10, Math.abs(pt.x - calibDrag.sx));
                const h = Math.max(0.10, Math.abs(pt.y - calibDrag.sy));
                cfg.gameCrop = [x0, y0, Math.min(1 - x0, w), Math.min(1 - y0, h)];
            } else if (calibDrag.type === 'crop_move') {
                const c = calibDrag.orig;
                cfg.gameCrop = [
                    Math.max(0, Math.min(1 - c[2], c[0] + (pt.x - calibDrag.sx))),
                    Math.max(0, Math.min(1 - c[3], c[1] + (pt.y - calibDrag.sy))),
                    c[2], c[3]
                ];
            } else if (calibDrag.type === 'crop_corner') {
                const [ox, oy, ow, oh] = calibDrag.orig;
                let x0 = ox, y0 = oy, x1 = ox + ow, y1 = oy + oh;
                if (calibDrag.corner.includes('w')) x0 = Math.min(x1 - 0.10, pt.x);
                if (calibDrag.corner.includes('e')) x1 = Math.max(x0 + 0.10, pt.x);
                if (calibDrag.corner.includes('n')) y0 = Math.min(y1 - 0.10, pt.y);
                if (calibDrag.corner.includes('s')) y1 = Math.max(y0 + 0.10, pt.y);
                cfg.gameCrop = [x0, y0, x1 - x0, y1 - y0];
            } else if (calibDrag.type === 'move') {
                const z = calibDrag.orig;
                cfg.zones[calibDrag.key] = [
                    Math.max(0, Math.min(1 - z[2], z[0] + (pt.x - calibDrag.sx))),
                    Math.max(0, Math.min(1 - z[3], z[1] + (pt.y - calibDrag.sy))),
                    z[2], z[3]
                ];
            } else if (calibDrag.type === 'resize') {
                const z = calibDrag.orig;
                cfg.zones[calibDrag.key] = [
                    z[0], z[1],
                    Math.max(0.04, Math.min(1 - z[0], z[2] + (pt.x - calibDrag.sx))),
                    Math.max(0.05, Math.min(1 - z[1], z[3] + (pt.y - calibDrag.sy)))
                ];
            }
            renderCalibrationPreview();
        });

        window.addEventListener('mouseup', () => {
            if (calibDrag) {
                calibDrag = null;
                markConfigDirty(presetMode);
                infiniteTracker.reset();
                classicTracker.reset(true);
            }
        });
    }

    function resetZonesToDefault() {
        const isDefault = !getActiveProfile(presetMode);
        const src = isDefault ? ModelCore.createDefaultConfig(presetMode) : repoDefaultConfigs[presetMode];
        activeConfig().zones = deepClone(src.zones);
        markConfigDirty(presetMode);
        infiniteTracker.reset();
        classicTracker.reset(true);
        notifyUi();
    }

    // -----------------------------------------------------------------------
    // Public API for Dashboard (app.js)
    // -----------------------------------------------------------------------
    function init(cbs) {
        callbacks = Object.assign(callbacks, cbs || {});
        loadLocalUiSettings();
        setupHotReloadChannel();
        bindCalibrationCanvasEvents();

        fetchServerModelAndConfig('infinite');
        fetchServerModelAndConfig('classic');

        const btnStepCrop = document.getElementById('btnCalibStepCrop');
        const btnStepZones = document.getElementById('btnCalibStepZones');
        const btnReselect = document.getElementById('btnCalibReselect');
        const btnCalibLoad = document.getElementById('btnCalibLoadFile');
        const inpFile = document.getElementById('inpScanVideoFile');
        const btnFullWin = document.getElementById('btnCalibFullWindow');
        const btnAutoFrame = document.getElementById('btnCalibAutoFrame');
        const btnSnap169 = document.getElementById('btnCalibSnap169');
        const btnResetZones = document.getElementById('btnCalibResetZones');
        const chkCalibHole = document.getElementById('chkCalibMonitorHole');
        const chkCalibBets = document.getElementById('chkCalibPauseHoleOnBets');
        const btnCalibSaveCfg = document.getElementById('btnCalibSaveConfig');
        const btnCalibResetThresh = document.getElementById('btnCalibResetThresholds');
        const btnEmptyFelt = document.getElementById('btnCalibEmptyFelt');
        const btnSaveActive = document.getElementById('btnCalibSaveActive');
        const btnSaveAsProf = document.getElementById('btnCalibSaveAsProfile');
        const btnRenameProf = document.getElementById('btnCalibRenameProfile');
        const btnDeleteProf = document.getElementById('btnCalibDeleteProfile');
        const btnPromoteDef = document.getElementById('btnCalibPromoteDefault');
        const btnRevertCfg = document.getElementById('btnCalibRevertConfig');
        const btnPmConfirm = document.getElementById('btnCalibPmConfirm');
        const btnPmAlt = document.getElementById('btnCalibPmAlt');
        const btnPmCancel = document.getElementById('btnCalibPmCancel');
        const inpPmInline = document.getElementById('calibPmInlineInput');
        const selProf = document.getElementById('calibProfileSelect');
        const btnDone = document.getElementById('btnCalibDone');
        const btnClose = document.getElementById('btnCalibClose');
        const btnScanPlay = document.getElementById('btnScanPlayGesture');
        const btnCalibPlay = document.getElementById('btnCalibPlayGesture');
        const btnVidPP = document.getElementById('btnVideoPlayPause');
        const rngVidSeek = document.getElementById('rngVideoSeek');
        const selVidSpeed = document.getElementById('selVideoSpeed');

        if (btnScanPlay) btnScanPlay.addEventListener('click', () => kickPlaybackFromGesture());
        if (btnCalibPlay) btnCalibPlay.addEventListener('click', () => kickPlaybackFromGesture());

        if (btnStepCrop) btnStepCrop.addEventListener('click', () => { calibStep = 'crop'; syncModalControls(); renderCalibrationPreview(); });
        if (btnStepZones) btnStepZones.addEventListener('click', () => { calibStep = 'zones'; syncModalControls(); renderCalibrationPreview(); });
        if (btnReselect) btnReselect.addEventListener('click', () => startCapture(false));
        if (btnCalibLoad && inpFile) btnCalibLoad.addEventListener('click', () => inpFile.click());
        if (inpFile) {
            inpFile.addEventListener('change', () => {
                const f = inpFile.files && inpFile.files[0];
                if (f) startVideoFile(f, true);
                inpFile.value = '';
            });
        }
        if (btnFullWin) btnFullWin.addEventListener('click', () => {
            activeConfig().gameCrop = [0, 0, 1, 1];
            calibStep = 'zones';
            markConfigDirty(presetMode);
            syncModalControls();
            renderCalibrationPreview();
        });
        if (btnAutoFrame) btnAutoFrame.addEventListener('click', () => {
            autoDetectIframeBounds();
            calibStep = 'zones';
            syncModalControls();
            renderCalibrationPreview();
        });
        if (btnSnap169) btnSnap169.addEventListener('click', () => {
            snapCropTo169();
            syncModalControls();
        });
        if (btnResetZones) btnResetZones.addEventListener('click', () => {
            resetZonesToDefault();
            renderCalibrationPreview();
        });
        if (chkCalibHole) chkCalibHole.addEventListener('change', () => {
            setMonitorHole(chkCalibHole.checked);
        });
        if (chkCalibBets) chkCalibBets.addEventListener('change', () => {
            setPauseHoleOnBets(chkCalibBets.checked);
        });
        if (btnCalibSaveCfg) btnCalibSaveCfg.addEventListener('click', () => {
            saveActiveConfig(presetMode);
        });
        if (btnCalibResetThresh) btnCalibResetThresh.addEventListener('click', () => {
            const isDefault = !getActiveProfile(presetMode);
            const src = isDefault ? ModelCore.createDefaultConfig(presetMode) : repoDefaultConfigs[presetMode];
            const cfg = activeConfig();
            cfg.colorCalib = deepClone(src.colorCalib);
            cfg.tracker = deepClone(src.tracker);
            if (presetMode === 'infinite') {
                cfg.monitorHole = src.monitorHole !== false;
                cfg.pauseHoleOnBets = src.pauseHoleOnBets !== false;
            }
            infiniteTracker.reset();
            classicTracker.reset(true);
            markConfigDirty(presetMode);
            syncModalControls();
            renderCalibrationPreview();
            notifyUi();
        });
        document.querySelectorAll('#calibDebugViewGroup .seg-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                calibDebugMode = btn.dataset.dbg || 'normal';
                if (calibStep === 'crop' && calibDebugMode !== 'normal') calibStep = 'zones';
                syncModalControls();
                renderCalibrationPreview();
            });
        });

        const bindCalibSlider = (id, lblId, sec, prop, isFloat, dec) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.addEventListener('input', () => {
                const v = isFloat ? parseFloat(el.value) : parseInt(el.value, 10);
                const cfg = activeConfig();
                if (!cfg[sec]) cfg[sec] = {};
                cfg[sec][prop] = v;
                if (sec === 'colorCalib' && prop === 'redRatioRed') {
                    cfg.colorCalib.redRatioBlack = Math.max(0.10, Math.round((v - 0.14) * 100) / 100);
                }
                const lbl = document.getElementById(lblId);
                if (lbl) lbl.textContent = dec ? v.toFixed(dec) : String(v);
                if (calibStep === 'crop') {
                    calibStep = 'zones';
                    syncModalControls();
                }
                infiniteTracker.reset();
                classicTracker.reset(true);
                renderCalibrationPreview();
                markConfigDirty(presetMode);
            });
        };
        bindCalibSlider('calibSldPaperLum', 'calibValPaperLum', 'colorCalib', 'paperLumMin', false, 0);
        bindCalibSlider('calibSldPaperSat', 'calibValPaperSat', 'colorCalib', 'paperSatMax', false, 0);
        bindCalibSlider('calibSldRedness', 'calibValRedness', 'colorCalib', 'rednessMin', false, 0);
        bindCalibSlider('calibSldBlackOff', 'calibValBlackOff', 'colorCalib', 'blackLumOffset', false, 0);
        bindCalibSlider('calibSldRedRatio', 'calibValRedRatio', 'colorCalib', 'redRatioRed', true, 2);
        bindCalibSlider('calibSldSuitConf', 'calibValSuitConf', 'tracker', 'suitConfMin', true, 2);
        bindCalibSlider('calibSldRankConf', 'calibValRankConf', 'tracker', 'rankConfMin', true, 2);
        bindCalibSlider('calibSldCardConf', 'calibValCardConf', 'tracker', 'cardConfMin', true, 2);
        bindCalibSlider('calibSldMinBoxConf', 'calibValMinBoxConf', 'tracker', 'minBoxConf', true, 2);
        bindCalibSlider('calibSldHoleFrames', 'calibValHoleFrames', 'tracker', 'holeConfirmFrames', false, 0);
        bindCalibSlider('calibSldHoleDelay', 'calibValHoleDelay', 'tracker', 'holeEmitDelayMs', false, 0);
        bindCalibSlider('calibSldDealerFrames', 'calibValDealerFrames', 'tracker', 'dealerConfirmFrames', false, 0);
        if (btnEmptyFelt) btnEmptyFelt.addEventListener('click', () => {
            captureEmptyClassicFeltNow();
            renderCalibrationPreview();
        });
        if (btnSaveActive) btnSaveActive.addEventListener('click', () => {
            closePmInline();
            saveActiveConfig(presetMode);
        });
        if (btnSaveAsProf) btnSaveAsProf.addEventListener('click', () => {
            const cur = getActiveProfile(presetMode);
            openPmInline({
                mode: 'saveAs',
                initialValue: cur ? `${cur.name} Copy` : ''
            });
        });
        if (btnRenameProf) btnRenameProf.addEventListener('click', () => {
            const cur = getActiveProfile(presetMode);
            if (!cur) return;
            openPmInline({ mode: 'rename', initialValue: cur.name || cur.id });
        });
        if (btnDeleteProf) btnDeleteProf.addEventListener('click', () => {
            if (!getActiveProfile(presetMode)) return;
            openPmInline({ mode: 'delete' });
        });
        if (btnPromoteDef) btnPromoteDef.addEventListener('click', () => {
            if (!getActiveProfile(presetMode)) return;
            openPmInline({ mode: 'promote' });
        });
        if (btnRevertCfg) btnRevertCfg.addEventListener('click', () => {
            closePmInline();
            revertUnsavedChanges(presetMode);
        });
        const handlePmConfirm = async () => {
            if (!pmInlineState) return;
            const st = pmInlineState;
            if (st.mode === 'saveAs') {
                const name = inpPmInline ? inpPmInline.value.trim() : '';
                if (!name) return;
                pmInlineState = null;
                await saveAsNewProfile(name, presetMode);
            } else if (st.mode === 'rename') {
                const name = inpPmInline ? inpPmInline.value.trim() : '';
                if (!name) return;
                pmInlineState = null;
                await renameActiveProfile(name, presetMode);
            } else if (st.mode === 'delete') {
                pmInlineState = null;
                await deleteActiveProfile(presetMode);
            } else if (st.mode === 'promote') {
                pmInlineState = null;
                await promoteActiveToRepoDefault(presetMode);
            } else if (st.mode === 'switchGuard') {
                const targetId = st.pendingTargetId;
                pmInlineState = null;
                await saveActiveConfig(presetMode);
                await selectConfigSource(targetId, presetMode);
            }
        };
        if (btnPmConfirm) btnPmConfirm.addEventListener('click', handlePmConfirm);
        if (btnPmAlt) btnPmAlt.addEventListener('click', async () => {
            if (!pmInlineState || pmInlineState.mode !== 'switchGuard') return;
            const targetId = pmInlineState.pendingTargetId;
            pmInlineState = null;
            await selectConfigSource(targetId, presetMode);
        });
        if (btnPmCancel) btnPmCancel.addEventListener('click', () => {
            closePmInline();
        });
        if (inpPmInline) {
            inpPmInline.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.code === 'NumpadEnter') {
                    e.preventDefault();
                    handlePmConfirm();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    closePmInline();
                }
            });
        }
        if (selProf) selProf.addEventListener('change', () => {
            const val = selProf.value;
            const targetId = (val && val !== REPO_DEFAULT_SELECT_VAL) ? val : null;
            const curId = activeProfileIds[presetMode] || null;
            if (targetId === curId) return;
            if (configDirty[presetMode]) {
                const destProf = targetId ? serverProfiles[presetMode].find(p => p.id === targetId) : null;
                const destLabel = destProf ? destProf.name : 'Repo Default';
                // Restore selector visually until user picks Save & Switch / Discard & Switch / Cancel
                selProf.value = curId || REPO_DEFAULT_SELECT_VAL;
                openPmInline({
                    mode: 'switchGuard',
                    pendingTargetId: targetId,
                    pendingTargetLabel: destLabel
                });
                return;
            }
            closePmInline();
            selectConfigSource(targetId, presetMode);
        });
        syncProfileControls();
        if (btnVidPP) btnVidPP.addEventListener('click', () => {
            if (sourceType !== 'file' || !videoEl) return;
            if (videoEl.paused || paused) { paused = false; videoEl.play().catch(() => {}); }
            else videoEl.pause();
            updateFileTransportUi();
            notifyUi();
        });
        if (rngVidSeek) rngVidSeek.addEventListener('input', () => {
            if (sourceType !== 'file' || !videoEl || !videoEl.duration) return;
            videoEl.currentTime = (parseFloat(rngVidSeek.value) / 1000) * videoEl.duration;
            resetTrackingBuffers(false);
            updateFileTransportUi();
            renderCalibrationPreview();
        });
        if (selVidSpeed) selVidSpeed.addEventListener('change', () => {
            if (videoEl && sourceType === 'file') videoEl.playbackRate = parseFloat(selVidSpeed.value) || 1.0;
        });
        if (btnDone) btnDone.addEventListener('click', closeCalibrationModal);
        if (btnClose) btnClose.addEventListener('click', closeCalibrationModal);

        notifyUi();
    }

    function setPreset(preset) {
        const next = preset === 'classic' ? 'classic' : 'infinite';
        if (next !== presetMode) {
            presetMode = next;
            pmInlineState = null;
            diskStatusOverride = null;
            resetTrackingBuffers(true);
            syncModalControls();
            if (calibOpen) renderCalibrationPreview();
            notifyUi();
        }
    }

    function setSyncMode(mode) {
        const next = ['confirm', 'paired', 'auto'].includes(mode) ? mode : 'confirm';
        if (next !== syncMode) {
            if (syncMode === 'paired' && next !== 'paired') flushPairedQueueToShoe();
            syncMode = next;
            selectedQueueId = null;
            saveLocalUiSettings();
            notifyUi();
        }
    }

    function setColorOnlyMode(flag) {
        colorOnlyMode = !!flag;
        saveLocalUiSettings();
        notifyUi();
    }

    function setMonitorHole(flag) {
        configs.infinite.monitorHole = !!flag;
        if (!flag) infiniteTracker.reset();
        markConfigDirty('infinite');
        syncModalControls();
        if (calibOpen) renderCalibrationPreview();
        notifyUi();
    }

    function setPauseHoleOnBets(flag) {
        configs.infinite.pauseHoleOnBets = !!flag;
        if (!flag) {
            bettingPhaseActive = false;
            bettingPhaseColor = 'none';
            infiniteTracker.setBettingPhase(false, performance.now());
        }
        markConfigDirty('infinite');
        syncModalControls();
        if (calibOpen) renderCalibrationPreview();
        notifyUi();
    }

    function setLogCorrections(flag) {
        logCorrections = !!flag;
        saveLocalUiSettings();
        notifyUi();
    }

    function selectQueueItem(id) {
        selectedQueueId = id;
        notifyUi();
    }

    function reloadModels() {
        return Promise.all([
            fetchServerModelAndConfig('infinite'),
            fetchServerModelAndConfig('classic')
        ]);
    }

    function onRoundBoundary() {
        if (syncMode === 'paired') flushPairedQueueToShoe();
    }

    function onShoeReset() {
        resetTrackingBuffers(false);
        recentDetections = [];
        notifyUi();
    }

    function getState() {
        const cfg = activeConfig();
        const actProf = getActiveProfile(presetMode);
        return {
            streaming: hasSource(),
            sourceType,
            fileName,
            streamIsBlack,
            paused,
            running: isRunning(),
            presetMode,
            syncMode,
            colorOnlyMode,
            monitorHole: !!configs.infinite.monitorHole,
            pauseHoleOnBets: configs.infinite.pauseHoleOnBets !== false,
            bettingPhaseActive,
            bettingPhaseColor,
            logCorrections,
            activeProfileId: actProf ? actProf.id : null,
            activeProfileName: getActiveConfigDisplayName(presetMode),
            isRepoDefault: !actProf,
            configDirty: !!configDirty[presetMode],
            profileCount: (serverProfiles[presetMode] || []).length,
            modelInfo: Object.assign({}, modelMeta[presetMode]),
            onnxStatus: classicOnnxClient ? classicOnnxClient.getStatus() : null,
            confirmQueue: confirmQueue.slice(),
            pairedQueue: pairedQueue.slice(),
            recentDetections: recentDetections.slice(),
            selectedQueueId,
            gameCrop: cfg.gameCrop.slice()
        };
    }

    return {
        VisionCore: ModelCore,
        ModelCore,
        SUIT_GLYPHS,
        RANKS,
        SUITS,
        init,
        startCapture,
        startVideoFile,
        stopCapture,
        togglePause,
        openCalibrationModal,
        closeCalibrationModal,
        snapCropTo169,
        setPreset,
        setSyncMode,
        setColorOnlyMode,
        setMonitorHole,
        setPauseHoleOnBets,
        setLogCorrections,
        selectQueueItem,
        confirmQueueItem,
        confirmNextInQueue,
        confirmAllQueue,
        updateQueueItem,
        cycleQueueItemSuit,
        dismissDetection,
        clearConfirmQueue,
        consumeSuitForManualCard,
        registerUnpairedManualAction,
        captureEmptyClassicFeltNow,
        reloadModels,
        saveActiveConfig,
        saveAsNewProfile,
        renameActiveProfile,
        deleteActiveProfile,
        selectConfigSource,
        promoteActiveToRepoDefault,
        revertUnsavedChanges,
        onRoundBoundary,
        onShoeReset,
        getState
    };
});
