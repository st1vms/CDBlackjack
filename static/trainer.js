// trainer.js — Dedicated Persistent Scanner Trainer Studio Controller
/* global BJScannerModel */
(function () {
    'use strict';

    const M = BJScannerModel;
    const RANKS = M.RANKS;
    const SUITS = M.SUITS;
    const GLYPHS = M.SUIT_GLYPHS;
    const $ = (id) => document.getElementById(id);

    const RANK_KEYS = {
        '1': 'A', 'a': 'A', 'A': 'A',
        '2': '2', '3': '3', '4': '4', '5': '5',
        '6': '6', '7': '7', '8': '8', '9': '9',
        '0': '10', 't': '10', 'T': '10',
        'j': 'J', 'J': 'J',
        'q': 'Q', 'Q': 'Q',
        'k': 'K', 'K': 'K'
    };
    const SUIT_KEYS = {
        's': 'S', 'S': 'S',
        'c': 'C', 'C': 'C',
        'h': 'H', 'H': 'H',
        'd': 'D', 'D': 'D'
    };

    let activeModelType = localStorage.getItem('bj_trainer_model') === 'classic' ? 'classic' : 'infinite';
    let activeTab = 'capture';
    let calibStep = 'crop'; // 'crop' | 'zones'
    let debugMode = 'normal'; // 'normal' | 'white' | 'ink'

    const REPO_DEFAULT_SELECT_VAL = '__default__';
    let repoDefaultConfig = M.createDefaultConfig(activeModelType);
    let config = M.createDefaultConfig(activeModelType);
    let savedProfiles = [];
    let activeProfileId = null; // null => Repo Default (config.json)
    let configDirty = false;
    let trPmInlineState = null;
    let trDiskStatusOverride = null;
    let dataset = { version: 1, samples: [] };
    let trainedModelRaw = null;
    let trainedModelHydrated = null;
    let pendingPublishModel = null;
    const fixedSampleIds = new Set();
    let datasetDirtySinceTrain = false;
    let inboxItems = [];
    let savedClipIds = [];

    // Live capture / media state
    let stream = null;
    let videoEl = null;
    let staticImageEl = null;
    let sourceKind = 'none'; // 'none' | 'display' | 'video' | 'image'
    let mediaUrl = null;
    let streamIsBlack = false;
    let streamStartMs = 0;
    let renderTimer = null;

    // Classic empty-felt background cache in trainer
    const classicEmptyFelt = { dealerFelt: null, playerArc: null };

    // Third-party ONNX / YOLO client for Classic 7
    const trOnnxClient = (typeof window !== 'undefined' && window.BJOnnxClient)
        ? window.BJOnnxClient.createOnnxClient({ workerUrl: 'scanner_onnx_worker.js?v=2' })
        : null;
    let trYoloFrameCount = 0;
    let frozenDetectSeq = 0;

    // Frozen frame & Burst clip state
    let isFrozen = false;
    const frozenGameCanvas = document.createElement('canvas');
    const frozenGameCtx = frozenGameCanvas.getContext('2d', { willReadFrequently: true });
    let candidates = []; // Detected/drawn boxes on frozenGameCanvas (in frozenGameCanvas px coords)
    let selectedCandIdx = -1;

    let burstRecording = false;
    let burstTimer = null;
    let burstFrames = []; // [{ dtMs, dataUrl, width, height }]
    let currentBurstIdx = 0;

    // Offscreen work canvases
    const workCanvas = document.createElement('canvas');
    const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });
    const patchCanvas = document.createElement('canvas');
    const patchCtx = patchCanvas.getContext('2d');
    const inspPatchCanvas = document.createElement('canvas');
    const inspPatchCtx = inspPatchCanvas.getContext('2d');

    function drawRgbaToOffscreen(rgba, w, h, targetCv, targetCtx) {
        if (!rgba || !w || !h || rgba.length < w * h * 4) return false;
        if (targetCv.width !== w || targetCv.height !== h) {
            targetCv.width = w;
            targetCv.height = h;
        }
        const imgData = targetCtx.createImageData(w, h);
        imgData.data.set(rgba.length === w * h * 4 ? rgba : rgba.subarray(0, w * h * 4));
        targetCtx.putImageData(imgData, 0, 0);
        return true;
    }

    function normalizeZoneKeyForModel(zoneTag) {
        if (activeModelType === 'classic') {
            return (zoneTag === 'dealer' || zoneTag === 'dealerFelt') ? 'dealerFelt' : 'seat';
        }
        return (zoneTag === 'dealer' || zoneTag === 'hole') ? zoneTag : 'player';
    }

    let calibDrag = null;
    let labelDrag = null;
    let trainWorker = null;
    let tab1BetsHoldUntilMs = 0;
    let tab1BetsOnStreak = 0;
    let tab1LastBetsInfo = null;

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

    function getActiveProfile() {
        if (!activeProfileId) return null;
        return savedProfiles.find(p => p && p.id === activeProfileId) || null;
    }

    function sortProfilesList(list) {
        list.sort((a, b) => String(a.name || a.id || '').localeCompare(String(b.name || b.id || ''), undefined, { sensitivity: 'base' }));
    }

    function applyActiveConfigFromSources() {
        const prof = getActiveProfile();
        if (prof && prof.config) {
            config = M.mergeConfig(activeModelType, deepClone(prof.config));
        } else {
            activeProfileId = null;
            config = M.mergeConfig(activeModelType, deepClone(repoDefaultConfig));
        }
        configDirty = false;
    }

    function markConfigDirty() {
        configDirty = true;
        trDiskStatusOverride = null;
        syncTrainerProfileControls();
    }

    const broadcastChan = (typeof BroadcastChannel !== 'undefined')
        ? new BroadcastChannel('bj_scanner_model_updates')
        : null;
    if (broadcastChan) {
        broadcastChan.onmessage = async (ev) => {
            const data = ev.data || {};
            if ((data.kind === 'config' || data.kind === 'profiles') && (!data.modelType || data.modelType === activeModelType)) {
                try {
                    const [cfgR, profR] = await Promise.all([
                        fetch(`/api/scanner/${activeModelType}/config`, { cache: 'no-store' }),
                        fetch(`/api/scanner/${activeModelType}/profiles`, { cache: 'no-store' })
                    ]);
                    if (cfgR.ok) {
                        const rawCfg = await cfgR.json();
                        repoDefaultConfig = (rawCfg && rawCfg.exists !== false)
                            ? M.mergeConfig(activeModelType, rawCfg)
                            : M.createDefaultConfig(activeModelType);
                    }
                    if (profR.ok) {
                        const profData = await profR.json();
                        const list = Array.isArray(profData && profData.profiles) ? profData.profiles : [];
                        savedProfiles = list
                            .filter(p => p && typeof p.id === 'string' && p.id)
                            .map(p => ({
                                id: p.id,
                                name: String(p.name || p.id).trim().slice(0, 40) || p.id,
                                modelType: activeModelType,
                                updatedAt: p.updatedAt || null,
                                config: M.mergeConfig(activeModelType, p.config || {})
                            }));
                        sortProfilesList(savedProfiles);
                        const srvAct = (profData && typeof profData.activeProfileId === 'string') ? profData.activeProfileId : null;
                        activeProfileId = (srvAct && savedProfiles.some(p => p.id === srvAct)) ? srvAct : null;
                    }
                    if (!configDirty) {
                        applyActiveConfigFromSources();
                        syncSlidersFromConfig();
                        if (activeTab === 'capture') renderCaptureCanvas();
                        else if (activeTab === 'label' && isFrozen) detectCandidatesOnFrozenFrame();
                    }
                    trDiskStatusOverride = { text: 'Synced from Dashboard ✓', cls: 'live' };
                    syncTrainerProfileControls();
                    setDiskBadge('Synced from Dashboard ✓', true);
                } catch (_) {}
            }
        };
    }

    // -----------------------------------------------------------------------
    // Persistence API Helpers
    // -----------------------------------------------------------------------
    function setDiskBadge(text, ok) {
        const el = $('stDiskSync');
        if (!el) return;
        el.textContent = text;
        el.className = 'ts-pill ' + (ok ? 'ok' : 'warn');
    }

    function dataUrlToUint8Array(dataUrl) {
        const parts = String(dataUrl || '').split(',');
        if (parts.length < 2) return new Uint8Array(0);
        const bin = atob(parts[1]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes;
    }

    async function loadModelStateFromDisk(mType) {
        setDiskBadge('Loading from disk…', false);
        try {
            const [cfgR, profR, dsR, modR, inbR, clpR] = await Promise.all([
                fetch(`/api/scanner/${mType}/config`, { cache: 'no-store' }),
                fetch(`/api/scanner/${mType}/profiles`, { cache: 'no-store' }),
                fetch(`/api/scanner/${mType}/dataset`, { cache: 'no-store' }),
                fetch(`/api/scanner/${mType}/model`, { cache: 'no-store' }),
                fetch(`/api/scanner/${mType}/inbox`, { cache: 'no-store' }),
                fetch(`/api/scanner/${mType}/clips`, { cache: 'no-store' })
            ]);

            const rawCfg = cfgR.ok ? await cfgR.json() : null;
            repoDefaultConfig = (rawCfg && rawCfg.exists !== false)
                ? M.mergeConfig(mType, rawCfg)
                : M.createDefaultConfig(mType);

            const profData = profR.ok ? await profR.json() : null;
            const pList = Array.isArray(profData && profData.profiles) ? profData.profiles : [];
            savedProfiles = pList
                .filter(p => p && typeof p.id === 'string' && p.id)
                .map(p => ({
                    id: p.id,
                    name: String(p.name || p.id).trim().slice(0, 40) || p.id,
                    modelType: mType,
                    updatedAt: p.updatedAt || null,
                    config: M.mergeConfig(mType, p.config || {})
                }));
            sortProfilesList(savedProfiles);
            const srvAct = (profData && typeof profData.activeProfileId === 'string') ? profData.activeProfileId : null;
            activeProfileId = (srvAct && savedProfiles.some(p => p.id === srvAct)) ? srvAct : null;
            trPmInlineState = null;
            trDiskStatusOverride = null;
            applyActiveConfigFromSources();

            const rawDs = dsR.ok ? await dsR.json() : null;
            dataset = (rawDs && Array.isArray(rawDs.samples))
                ? rawDs
                : { version: 1, modelType: mType, samples: [] };

            const rawMod = modR.ok ? await modR.json() : null;
            if (rawMod && rawMod.trained) {
                trainedModelRaw = rawMod;
                trainedModelHydrated = M.hydrateModel(rawMod);
            } else {
                trainedModelRaw = null;
                trainedModelHydrated = null;
            }
            pendingPublishModel = null;
            fixedSampleIds.clear();
            datasetDirtySinceTrain = !!(
                trainedModelRaw && trainedModelRaw.trained &&
                dataset.updatedAt && trainedModelRaw.trainedAt &&
                dataset.updatedAt > trainedModelRaw.trainedAt
            );

            inboxItems = inbR.ok ? await inbR.json() : [];
            if (!Array.isArray(inboxItems)) inboxItems = [];

            const clpJson = clpR.ok ? await clpR.json() : null;
            savedClipIds = (clpJson && Array.isArray(clpJson.clips)) ? clpJson.clips : [];

            if (mType === 'classic') {
                await refreshClassicOnnxState(false);
            }

            closeSampleEditor();
            syncSlidersFromConfig();
            syncTrainerProfileControls();
            updateStatusStrip();
            renderInboxBanner();
            renderCoverageAndGallery();
            renderTrainMetrics(trainedModelRaw);
            populateSavedClipsDropdown();
            if (isFrozen) detectCandidatesOnFrozenFrame();
            setDiskBadge('Saved on Disk ✓', true);
        } catch (err) {
            console.error('Failed loading model state', err);
            setDiskBadge('Disk Load Error', false);
        }
    }

    function openTrPmInline(state) {
        trPmInlineState = state;
        syncTrainerProfileControls();
        const inp = $('trPmInlineInput');
        if (inp && (state.mode === 'saveAs' || state.mode === 'rename')) {
            inp.value = state.initialValue || '';
            setTimeout(() => { inp.focus(); inp.select(); }, 0);
        }
    }

    function closeTrPmInline() {
        trPmInlineState = null;
        syncTrainerProfileControls();
    }

    function syncTrainerProfileControls() {
        const prof = getActiveProfile();
        const isDefault = !prof;
        const dispName = isDefault ? 'Repo Default' : (prof.name || prof.id);
        const shortName = dispName.length > 22 ? (dispName.slice(0, 21) + '…') : dispName;
        const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

        const sel = $('trProfileSelect');
        if (sel) {
            sel.innerHTML = '';
            const optDef = document.createElement('option');
            optDef.value = REPO_DEFAULT_SELECT_VAL;
            optDef.textContent = '★ Repo Default (config.json)';
            sel.appendChild(optDef);
            if (savedProfiles.length > 0) {
                const grp = document.createElement('optgroup');
                grp.label = `Local Profiles — gitignored (${savedProfiles.length})`;
                for (const p of savedProfiles) {
                    const opt = document.createElement('option');
                    opt.value = p.id;
                    opt.textContent = p.name || p.id;
                    grp.appendChild(opt);
                }
                sel.appendChild(grp);
            }
            sel.value = isDefault ? REPO_DEFAULT_SELECT_VAL : prof.id;
        }

        const pill = $('trSourcePill');
        if (pill) {
            pill.classList.toggle('is-default', isDefault);
            pill.classList.toggle('is-profile', !isDefault);
            pill.textContent = isDefault ? 'REPO DEFAULT · tracked' : 'LOCAL PROFILE · gitignored';
            pill.title = isDefault
                ? `Tracked in git: data/scanner/${activeModelType}/config.json`
                : `Local profile (gitignored): data/scanner/${activeModelType}/profiles/${prof.id}.json`;
        }

        const topPill = $('stActiveConfig');
        if (topPill) {
            topPill.classList.toggle('is-default', isDefault);
            topPill.classList.toggle('is-profile', !isDefault);
            topPill.textContent = isDefault
                ? (configDirty ? 'Repo Default •' : 'Repo Default')
                : (configDirty ? `Profile: ${shortName} •` : `Profile: ${shortName}`);
            topPill.title = isDefault
                ? `Active config: Repo Default (data/scanner/${activeModelType}/config.json)`
                : `Active config: Local Profile "${dispName}" (gitignored data/scanner/${activeModelType}/profiles/${prof.id}.json)`;
        }

        const badge = $('trCfgDiskBadge');
        if (badge) {
            if (trDiskStatusOverride) {
                badge.textContent = trDiskStatusOverride.text;
                badge.classList.toggle('live', trDiskStatusOverride.cls === 'live');
                badge.classList.toggle('warn', trDiskStatusOverride.cls === 'warn');
            } else if (configDirty) {
                badge.textContent = isDefault ? 'Unsaved · Repo Default' : `Unsaved · "${shortName}"`;
                badge.classList.remove('live');
                badge.classList.add('warn');
            } else {
                badge.textContent = isDefault ? 'Saved (Repo Default) ✓' : `Saved ("${shortName}") ✓`;
                badge.classList.add('live');
                badge.classList.remove('warn');
            }
        }

        const saveLbl = isDefault
            ? (configDirty ? 'Save Repo Default •' : 'Save Repo Default')
            : (configDirty ? `Save "${shortName}" •` : `Save "${shortName}"`);
        const saveTip = isDefault
            ? `Overwrite tracked Repo Default at data/scanner/${activeModelType}/config.json`
            : `Save calibration to local gitignored profile "${dispName}" (data/scanner/${activeModelType}/profiles/${prof.id}.json)`;
        for (const id of ['btnTrSaveActive', 'btnSaveConfigDisk', 'btnSaveTrackerDisk']) {
            const b = $(id);
            if (!b) continue;
            b.textContent = saveLbl;
            b.title = saveTip;
            b.classList.toggle('is-dirty', configDirty);
        }

        if ($('btnTrRenameProfile')) $('btnTrRenameProfile').style.display = isDefault ? 'none' : 'inline-block';
        if ($('btnTrDeleteProfile')) $('btnTrDeleteProfile').style.display = isDefault ? 'none' : 'inline-block';
        if ($('btnTrPromoteDefault')) $('btnTrPromoteDefault').style.display = isDefault ? 'none' : 'inline-block';
        if ($('btnTrRevertConfig')) $('btnTrRevertConfig').style.display = configDirty ? 'inline-block' : 'none';

        const resetBtn = $('btnResetColorDefaults');
        if (resetBtn) {
            resetBtn.textContent = isDefault ? 'Reset to Factory Defaults' : 'Reset to Repo Default';
            resetBtn.title = isDefault
                ? 'Reset thresholds to built-in factory defaults (unsaved until saved)'
                : `Reset thresholds to tracked Repo Default (data/scanner/${activeModelType}/config.json)`;
        }

        const note = $('trCfgTargetNote');
        if (note) {
            if (isDefault) {
                note.innerHTML = `Editing <strong>Repo Default</strong> (tracked): <code>data/scanner/${esc(activeModelType)}/config.json</code>. Tune so card paper is crisp white and red/black glyphs separate cleanly.`;
            } else {
                note.innerHTML = `Editing local profile <strong>${esc(dispName)}</strong> (gitignored): <code>data/scanner/${esc(activeModelType)}/profiles/${esc(prof.id)}.json</code>. Tracked <code>config.json</code> stays untouched.`;
            }
        }

        const inlineBar = $('trPmInline');
        const inlineLbl = $('trPmInlineLabel');
        const inlineInp = $('trPmInlineInput');
        const btnConfirm = $('btnTrPmConfirm');
        const btnAlt = $('btnTrPmAlt');
        if (inlineBar) {
            if (!trPmInlineState) {
                inlineBar.style.display = 'none';
            } else {
                inlineBar.style.display = 'flex';
                const mode = trPmInlineState.mode;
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
                    if (inlineLbl) inlineLbl.textContent = `Overwrite tracked Repo Default (data/scanner/${activeModelType}/config.json) with "${dispName}"?`;
                    if (btnConfirm) btnConfirm.textContent = 'Overwrite Repo Default';
                } else if (mode === 'switchGuard') {
                    const dest = trPmInlineState.pendingTargetLabel || 'selected config';
                    if (inlineLbl) inlineLbl.textContent = `Unsaved changes in "${shortName}". Before switching to "${dest}":`;
                    if (btnConfirm) btnConfirm.textContent = 'Save & Switch';
                    if (btnAlt) btnAlt.textContent = 'Discard & Switch';
                }
            }
        }
    }

    async function saveRepoDefaultToDisk() {
        setDiskBadge('Saving Repo Default…', false);
        trDiskStatusOverride = { text: 'Saving Repo Default…', cls: '' };
        syncTrainerProfileControls();
        const payload = M.mergeConfig(activeModelType, deepClone(config));
        const r = await fetch(`/api/scanner/${activeModelType}/config`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (r.ok) {
            repoDefaultConfig = deepClone(payload);
            if (!activeProfileId) configDirty = false;
            trDiskStatusOverride = { text: 'Saved Repo Default ✓', cls: 'live' };
            setDiskBadge('Repo Default Saved ✓', true);
            if (broadcastChan) broadcastChan.postMessage({ modelType: activeModelType, kind: 'config' });
            syncTrainerProfileControls();
            return true;
        }
        trDiskStatusOverride = { text: 'Save Failed', cls: 'warn' };
        setDiskBadge('Save Failed', false);
        syncTrainerProfileControls();
        return false;
    }

    async function saveProfileToDisk(profileId, displayName) {
        const cleanName = String(displayName || 'Custom Profile').trim().slice(0, 40) || 'Custom Profile';
        const payload = {
            id: profileId,
            name: cleanName,
            modelType: activeModelType,
            updatedAt: new Date().toISOString(),
            config: M.mergeConfig(activeModelType, deepClone(config))
        };
        setDiskBadge(`Saving "${cleanName}"…`, false);
        trDiskStatusOverride = { text: `Saving "${cleanName}"…`, cls: '' };
        syncTrainerProfileControls();
        const r = await fetch(`/api/scanner/${activeModelType}/profiles/${encodeURIComponent(profileId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!r.ok) {
            trDiskStatusOverride = { text: 'Save Failed', cls: 'warn' };
            setDiskBadge('Save Failed', false);
            syncTrainerProfileControls();
            return false;
        }
        const idx = savedProfiles.findIndex(p => p.id === profileId);
        if (idx >= 0) savedProfiles[idx] = payload;
        else savedProfiles.push(payload);
        sortProfilesList(savedProfiles);
        if (activeProfileId !== profileId) {
            await fetch(`/api/scanner/${activeModelType}/active-profile`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ activeProfileId: profileId })
            }).catch(() => {});
            activeProfileId = profileId;
        }
        configDirty = false;
        trDiskStatusOverride = { text: `Saved "${cleanName}" ✓`, cls: 'live' };
        setDiskBadge(`Profile "${cleanName}" Saved ✓`, true);
        if (broadcastChan) broadcastChan.postMessage({ modelType: activeModelType, kind: 'profiles' });
        syncTrainerProfileControls();
        return true;
    }

    async function saveConfigToDisk() {
        const prof = getActiveProfile();
        if (prof) {
            return saveProfileToDisk(prof.id, prof.name);
        }
        return saveRepoDefaultToDisk();
    }

    async function saveAsNewProfileTrainer(name) {
        const cleanName = String(name || '').trim().slice(0, 40);
        if (!cleanName) return false;
        const existingIds = savedProfiles.map(p => p.id);
        const existingByName = savedProfiles.find(
            p => String(p.name || '').trim().toLowerCase() === cleanName.toLowerCase()
        );
        const id = existingByName ? existingByName.id : slugifyProfileId(cleanName, existingIds, null);
        return saveProfileToDisk(id, cleanName);
    }

    async function renameActiveProfileTrainer(newName) {
        const prof = getActiveProfile();
        if (!prof) return false;
        const cleanName = String(newName || '').trim().slice(0, 40);
        if (!cleanName) return false;
        const oldId = prof.id;
        const newId = slugifyProfileId(cleanName, savedProfiles.map(p => p.id), oldId);
        const payload = {
            id: newId,
            name: cleanName,
            modelType: activeModelType,
            updatedAt: new Date().toISOString(),
            config: deepClone(prof.config)
        };
        const r = await fetch(`/api/scanner/${activeModelType}/profiles/${encodeURIComponent(newId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!r.ok) return false;
        if (newId !== oldId) {
            await fetch(`/api/scanner/${activeModelType}/profiles/${encodeURIComponent(oldId)}`, { method: 'DELETE' }).catch(() => {});
        }
        await fetch(`/api/scanner/${activeModelType}/active-profile`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ activeProfileId: newId })
        }).catch(() => {});
        const idx = savedProfiles.findIndex(p => p.id === oldId);
        if (idx >= 0) savedProfiles[idx] = payload;
        else savedProfiles.push(payload);
        sortProfilesList(savedProfiles);
        activeProfileId = newId;
        trDiskStatusOverride = { text: `Renamed to "${cleanName}" ✓`, cls: 'live' };
        if (broadcastChan) broadcastChan.postMessage({ modelType: activeModelType, kind: 'profiles' });
        syncTrainerProfileControls();
        return true;
    }

    async function deleteActiveProfileTrainer() {
        const prof = getActiveProfile();
        if (!prof) return false;
        const delName = prof.name || prof.id;
        const r = await fetch(`/api/scanner/${activeModelType}/profiles/${encodeURIComponent(prof.id)}`, { method: 'DELETE' });
        if (!r.ok) return false;
        savedProfiles = savedProfiles.filter(p => p.id !== prof.id);
        activeProfileId = null;
        applyActiveConfigFromSources();
        syncSlidersFromConfig();
        if (activeTab === 'capture') renderCaptureCanvas();
        else if (activeTab === 'label' && isFrozen) detectCandidatesOnFrozenFrame();
        trDiskStatusOverride = { text: `Deleted "${delName}" · Repo Default active`, cls: 'live' };
        if (broadcastChan) broadcastChan.postMessage({ modelType: activeModelType, kind: 'profiles' });
        syncTrainerProfileControls();
        return true;
    }

    async function selectTrainerConfigSource(profileIdOrNull) {
        const nextId = (profileIdOrNull && profileIdOrNull !== REPO_DEFAULT_SELECT_VAL) ? profileIdOrNull : null;
        if (nextId && !savedProfiles.some(p => p.id === nextId)) return false;
        activeProfileId = nextId;
        applyActiveConfigFromSources();
        trDiskStatusOverride = null;
        await fetch(`/api/scanner/${activeModelType}/active-profile`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ activeProfileId: nextId })
        }).catch(() => {});
        syncSlidersFromConfig();
        syncTrainerProfileControls();
        if (activeTab === 'capture') renderCaptureCanvas();
        else if (activeTab === 'label' && isFrozen) detectCandidatesOnFrozenFrame();
        if (broadcastChan) broadcastChan.postMessage({ modelType: activeModelType, kind: 'profiles' });
        return true;
    }

    async function saveDatasetToDisk() {
        setDiskBadge('Saving dataset…', false);
        dataset.modelType = activeModelType;
        dataset.updatedAt = new Date().toISOString();
        const r = await fetch(`/api/scanner/${activeModelType}/dataset`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(dataset)
        });
        if (r.ok) datasetDirtySinceTrain = true;
        setDiskBadge(r.ok ? 'Dataset Saved ✓' : 'Dataset Save Failed', r.ok);
        updateStatusStrip();
    }

    async function uploadPatchPng(fileName, dataUrl) {
        const bytes = dataUrlToUint8Array(dataUrl);
        if (bytes.length === 0) return false;
        const r = await fetch(`/api/scanner/${activeModelType}/patches/${encodeURIComponent(fileName)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'image/png' },
            body: bytes
        });
        return r.ok;
    }

    // -----------------------------------------------------------------------
    // Status Strip, Inbox & Model Switcher
    // -----------------------------------------------------------------------
    function isLiveImportedSample(sm) {
        if (!sm) return false;
        if (sm.source === 'live_correction' || sm.source === 'live_not_card') return true;
        const id = String(sm.id || '');
        return id.startsWith('live_') || id.startsWith('inb_');
    }

    function isUnreviewedLiveSample(sm) {
        if (!isLiveImportedSample(sm)) return false;
        if (sm.needsReview === true) return true;
        if (sm.reviewed === true || sm.needsReview === false) return false;
        if (trainedModelRaw && trainedModelRaw.trainedAt && sm.createdAt && sm.createdAt > trainedModelRaw.trainedAt) {
            return true;
        }
        return false;
    }

    function updateStatusStrip() {
        $('stActiveModel').textContent = `Model: ${activeModelType.toUpperCase()}`;
        if ($('lblCfgModel')) $('lblCfgModel').textContent = activeModelType;
        const samples = dataset.samples || [];
        const pos = samples.filter(s => !s.isNegative);
        const neg = samples.filter(s => s.isNegative);
        $('stSampleCounts').textContent = `Samples: ${pos.length} pos · ${neg.length} neg`;

        const seenR = new Set(pos.map(s => s.rank).filter(r => RANKS.includes(r)));
        const seenS = new Set(pos.map(s => s.suit).filter(s => SUITS.includes(s)));
        $('stCoverage').textContent = `Coverage: ${seenR.size}/13 Ranks · ${seenS.size}/4 Suits`;
        $('stCoverage').className = 'ts-pill ' + ((seenR.size === 13 && seenS.size === 4) ? 'ok' : '');

        const unreviewedLiveCnt = samples.filter(isUnreviewedLiveSample).length;
        const totalLiveCnt = samples.filter(isLiveImportedSample).length;
        const tabBadge = $('tabDatasetNewBadge');
        if (tabBadge) {
            tabBadge.style.display = unreviewedLiveCnt > 0 ? 'inline-block' : 'none';
            tabBadge.textContent = `${unreviewedLiveCnt} new`;
        }
        const fltMode = $('fltGalleryMode');
        if (fltMode) {
            const optNew = fltMode.querySelector('option[value="live_new"]');
            const optAllLive = fltMode.querySelector('option[value="live_all"]');
            if (optNew) optNew.textContent = unreviewedLiveCnt > 0
                ? `New Live Imports (${unreviewedLiveCnt} to check)`
                : 'New Live Imports (0 pending)';
            if (optAllLive) optAllLive.textContent = `All Live Session Imports (${totalLiveCnt})`;
        }
        const liveBanner = $('liveReviewBannerTab3');
        if (liveBanner) {
            liveBanner.style.display = unreviewedLiveCnt > 0 ? 'flex' : 'none';
            if (unreviewedLiveCnt > 0 && $('lblLiveReviewText')) {
                $('lblLiveReviewText').innerHTML = `<strong>${unreviewedLiveCnt} new live-session sample${unreviewedLiveCnt === 1 ? '' : 's'}</strong> highlighted in purple — click any thumbnail to verify Rank/Suit crops &amp; label, or click <strong>✓ OK</strong> if already accurate.`;
            }
            if ($('btnFilterNewLive') && fltMode) {
                $('btnFilterNewLive').style.display = fltMode.value === 'live_new' ? 'none' : 'inline-block';
            }
        }

        const needsRetrain = !!(datasetDirtySinceTrain && trainedModelRaw && trainedModelRaw.trained);
        const modEl = $('stModelAcc');
        if (trainedModelRaw && trainedModelRaw.trained) {
            const m = trainedModelRaw.metrics || {};
            const rAcc = m.rankValAcc !== null && m.rankValAcc !== undefined ? `${(m.rankValAcc * 100).toFixed(1)}%` : '—';
            const sAcc = m.suitValAcc !== null && m.suitValAcc !== undefined ? `${(m.suitValAcc * 100).toFixed(1)}%` : '—';
            modEl.textContent = needsRetrain
                ? `Retrain Needed · Last: Rank ${rAcc} · Suit ${sAcc}`
                : `Trained · Rank ${rAcc} · Suit ${sAcc}`;
            modEl.className = needsRetrain ? 'ts-pill warn' : 'ts-pill ok';
        } else {
            modEl.textContent = 'Untrained (Canonical Fallback)';
            modEl.className = 'ts-pill warn';
        }

        const n3 = $('retrainNoticeTab3');
        if (n3) n3.style.display = needsRetrain ? 'flex' : 'none';
        const n4 = $('retrainNoticeTab4');
        if (n4) n4.style.display = needsRetrain ? 'flex' : 'none';
        const goBtn = $('btnGoTrainFromDataset');
        if (goBtn) {
            goBtn.textContent = needsRetrain ? 'Retrain Model Now →' : 'Go to Train Model →';
            goBtn.classList.toggle('needs-retrain', needsRetrain);
        }
        const runBtn = $('btnRunTraining');
        if (runBtn) {
            runBtn.classList.toggle('needs-retrain', needsRetrain);
        }
    }

    function renderInboxBanner() {
        const banner = $('inboxBanner');
        if (!inboxItems || inboxItems.length === 0) {
            banner.style.display = 'none';
            return;
        }
        banner.style.display = 'flex';
        const negCnt = inboxItems.filter(x => x.isNegative).length;
        const fixCnt = inboxItems.length - negCnt;
        $('inboxText').innerHTML = `<strong>Live Dashboard Feedback (${inboxItems.length}):</strong> ${fixCnt} rank/suit corrections &amp; ${negCnt} "Not a Card" rejections waiting to be imported into <strong>${activeModelType.toUpperCase()}</strong>.`;
    }

    async function importInboxItems() {
        if (inboxItems.length === 0) return;
        const importedAt = new Date().toISOString();
        let importedCount = 0;
        for (const it of inboxItems) {
            const f = it.feats || {};
            if (!f.validFeat) continue;
            const id = it.id || `inb_${Date.now()}_${Math.floor(Math.random() * 9999)}`;
            const patchFile = `${id}.png`;
            if (it.thumbUrl) {
                await uploadPatchPng(patchFile, it.thumbUrl);
            }
            dataset.samples.push({
                id,
                source: it.source || (it.isNegative ? 'live_not_card' : 'live_correction'),
                createdAt: it.createdAt || importedAt,
                importedAt,
                needsReview: true,
                reviewed: false,
                isNegative: !!it.isNegative,
                rank: it.isNegative ? '' : (it.rank || ''),
                suit: it.isNegative ? '' : (it.suit || ''),
                predRank: it.predRank || '',
                predSuit: it.predSuit || '',
                zone: normalizeZoneKeyForModel(it.zone),
                patchFile: it.thumbUrl ? patchFile : '',
                rank20x24: f.rank20x24 || null,
                suit16x16: f.suit16x16 || null,
                rankFeat: f.rankFeat || null,
                suitFeat: f.suitFeat || null,
                validFeat: f.validFeat || null
            });
            importedCount++;
        }
        await saveDatasetToDisk();
        await fetch(`/api/scanner/${activeModelType}/inbox`, { method: 'DELETE' });
        inboxItems = [];
        renderInboxBanner();
        if (importedCount > 0) {
            if ($('fltGalleryMode')) $('fltGalleryMode').value = 'live_new';
            switchTab('dataset');
        }
        updateStatusStrip();
        renderCoverageAndGallery();
    }

    // -----------------------------------------------------------------------
    // Live Capture / Media Source Management
    // -----------------------------------------------------------------------
    const frameBridge = M.createLiveFrameBridge();

    function hasMediaSource() {
        return (sourceKind === 'display' && !!stream && !!videoEl) ||
               (sourceKind === 'video' && !!videoEl) ||
               (sourceKind === 'image' && !!staticImageEl);
    }

    function getSourceDimensions() {
        if (sourceKind === 'image' && staticImageEl) {
            return { w: staticImageEl.naturalWidth || staticImageEl.width, h: staticImageEl.naturalHeight || staticImageEl.height, el: staticImageEl };
        }
        if (sourceKind === 'display' && frameBridge) {
            const dr = frameBridge.getDrawable();
            if (dr) return { w: dr.w, h: dr.h, el: dr.el };
        }
        if (videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
            return { w: videoEl.videoWidth, h: videoEl.videoHeight, el: videoEl };
        }
        return null;
    }

    function ensureVideoEl() {
        const v = $('trLiveVideo');
        if (!v) return null;
        try { v.pause(); } catch (_) {}
        v.srcObject = null;
        v.removeAttribute('src');
        v.muted = true;
        v.defaultMuted = true;
        v.playsInline = true;
        v.autoplay = true;
        v.controls = true;
        v.loop = (sourceKind === 'video');
        if (v.dataset.boundEvents !== '1') {
            v.dataset.boundEvents = '1';
            const syncDiag = () => {
                updateStreamMonitorUi();
                if (activeTab === 'capture') renderCaptureCanvas();
            };
            ['loadedmetadata', 'loadeddata', 'canplay', 'playing', 'play', 'pause', 'resize'].forEach(ev => {
                v.addEventListener(ev, syncDiag);
            });
        }
        videoEl = v;
        if ($('trLiveMonitorBar')) $('trLiveMonitorBar').style.display = 'flex';
        return v;
    }

    function updateStreamMonitorUi() {
        const bar = $('trLiveMonitorBar');
        const diagEl = $('trStreamDiag');
        const hintEl = $('trPlayGestureHint');
        if (!bar || !diagEl) return;
        if (sourceKind !== 'display' && sourceKind !== 'video') {
            bar.style.display = 'none';
            return;
        }
        bar.style.display = 'flex';
        const d = frameBridge ? frameBridge.getDiagnostics() : null;
        if (!d) return;
        const dims = (d.width && d.height) ? `${d.width}×${d.height}` : 'waiting…';
        const needGesture = d.paused || d.playBlocked;
        bar.classList.toggle('needs-gesture', needGesture);
        if (needGesture) {
            diagEl.textContent = `${dims} · PAUSED (${d.lastPlayError || 'click ▶ Play'})`;
            diagEl.className = 'ts-pill warn';
            if (hintEl) hintEl.style.color = '#ffd166';
        } else if (streamIsBlack) {
            diagEl.textContent = `${dims} · PLAYING · canvas=${d.mode} (maxLuma=${d.lastMaxLuma})`;
            diagEl.className = 'ts-pill warn';
            if (hintEl) hintEl.style.color = '#ffd166';
        } else {
            diagEl.textContent = `${dims} · LIVE (${d.mode}) · rs=${d.readyState}`;
            diagEl.className = 'ts-pill ok';
            if (hintEl) hintEl.style.color = '';
        }
    }

    async function resumeStreamFromUserGesture() {
        if (!videoEl || !frameBridge) return;
        await frameBridge.tryPlay(videoEl);
        checkBlackStream();
        updateStreamMonitorUi();
        renderCaptureCanvas();
    }

    async function toggleStreamPlayPauseGesture() {
        if (!videoEl) return;
        if (videoEl.paused) {
            await resumeStreamFromUserGesture();
        } else {
            try { videoEl.pause(); } catch (_) {}
            // Short pause-then-play cycle matches the Brave Flatpak gesture nudge cleanly if desired
            updateStreamMonitorUi();
        }
    }

    async function startLiveCapture() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
            alert('Screen Capture API requires a modern browser on http://localhost or HTTPS.');
            return;
        }
        let nextStream = null;
        try {
            // Match Mozilla gum_test.html constraints verbatim for Linux Wayland / PipeWire / Brave Flatpak compatibility
            nextStream = await navigator.mediaDevices.getDisplayMedia({
                video: true,
                audio: false
            });
        } catch (_) {
            return;
        }
        stopSource();
        stream = nextStream;
        sourceKind = 'display';
        streamStartMs = performance.now();
        streamIsBlack = false;
        const v = ensureVideoEl();
        v.srcObject = stream;
        if (frameBridge) frameBridge.attach(stream, v);
        const [track] = stream.getVideoTracks();
        if (track) track.addEventListener('ended', stopSource);
        if (frameBridge) await frameBridge.tryPlay(v);
        else await v.play().catch(() => {});
        $('btnTrStopCapture').disabled = false;
        updateStreamMonitorUi();
        startPreviewLoop();
    }

    async function startLocalMedia(file) {
        if (!file) return;
        stopSource();
        mediaUrl = URL.createObjectURL(file);
        if (file.type.startsWith('image/')) {
            const img = new Image();
            await new Promise((res) => { img.onload = res; img.onerror = res; img.src = mediaUrl; });
            staticImageEl = img;
            sourceKind = 'image';
        } else {
            sourceKind = 'video';
            const v = ensureVideoEl();
            v.src = mediaUrl;
            if (frameBridge) {
                frameBridge.attach(null, v);
                await frameBridge.tryPlay(v);
            } else {
                await v.play().catch(() => {});
            }
            updateStreamMonitorUi();
        }
        $('btnTrStopCapture').disabled = false;
        startPreviewLoop();
    }

    let trHeartbeatWorker = null;
    let burstStepFn = null;
    let lastBurstTickMs = 0;

    function stopTrHeartbeat() {
        if (trHeartbeatWorker) {
            try { trHeartbeatWorker.postMessage({ cmd: 'stop' }); } catch (_) {}
            try { trHeartbeatWorker.terminate(); } catch (_) {}
            trHeartbeatWorker = null;
        }
    }

    function stopSource() {
        if (renderTimer) { clearInterval(renderTimer); renderTimer = null; }
        stopTrHeartbeat();
        if (frameBridge) frameBridge.stop();
        if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
        if (mediaUrl) { try { URL.revokeObjectURL(mediaUrl); } catch (_) {} mediaUrl = null; }
        if (videoEl) {
            try { videoEl.pause(); } catch (_) {}
            videoEl.srcObject = null;
            videoEl.removeAttribute('src');
            videoEl = null;
        }
        if ($('trLiveMonitorBar')) $('trLiveMonitorBar').style.display = 'none';
        staticImageEl = null;
        sourceKind = 'none';
        streamIsBlack = false;
        $('trBlackWarn').style.display = 'none';
        $('btnTrStopCapture').disabled = true;
        renderCaptureCanvas();
    }

    function startPreviewLoop() {
        if (renderTimer) clearInterval(renderTimer);
        stopTrHeartbeat();
        const tick = () => {
            const nowMs = performance.now();
            if (sourceKind === 'display' && frameBridge) {
                frameBridge.pumpFromHeartbeat(nowMs);
            }
            if (burstRecording && burstStepFn && (nowMs - lastBurstTickMs) >= 92) {
                lastBurstTickMs = nowMs;
                burstStepFn();
            }
            if (sourceKind === 'display' && videoEl) {
                checkBlackStream();
            }
            if (!document.hidden) {
                if (activeTab === 'capture') {
                    renderCaptureCanvas();
                } else if (activeTab === 'label' && !isFrozen && burstFrames.length === 0) {
                    renderLiveFeedInLabelCanvas();
                }
            }
        };
        if (typeof Worker === 'function') {
            try {
                trHeartbeatWorker = new Worker('scanner_heartbeat_worker.js?v=70');
                trHeartbeatWorker.onmessage = tick;
                trHeartbeatWorker.onerror = () => stopTrHeartbeat();
                trHeartbeatWorker.postMessage({ cmd: 'start', intervalMs: 80 });
            } catch (_) {
                trHeartbeatWorker = null;
            }
        }
        renderTimer = setInterval(() => {
            if (!trHeartbeatWorker) tick();
        }, 80);
    }

    function checkBlackStream() {
        if (!videoEl || !frameBridge) return;
        const h = frameBridge.checkHealth(performance.now());
        streamIsBlack = !!h.isBlack;
        const warn = $('trBlackWarn');
        if (warn) {
            if (h.playBlocked) {
                warn.style.display = 'block';
                warn.innerHTML = '<strong>Playback Paused by Browser Autoplay Policy:</strong> Click <strong>▶ Play / Resume Stream</strong> in the Live Source Monitor above (or click Play on the video preview) to start capturing frames.';
            } else if (streamIsBlack) {
                warn.style.display = 'block';
                warn.innerHTML = '<strong>Black Frames Detected:</strong> Try clicking <strong>⏸ Pause / Play Toggle</strong> in the Live Source Monitor above (needed on some Brave Flatpak Wayland window captures), or pick a <strong>Browser Tab</strong> source.';
            } else {
                warn.style.display = 'none';
            }
        }
        updateStreamMonitorUi();
    }

    // -----------------------------------------------------------------------
    // Tab 1: Calibration & Debug Overlay Rendering
    // -----------------------------------------------------------------------
    function syncSlidersFromConfig() {
        const cc = config.colorCalib || {};
        const tr = config.tracker || {};

        const setSld = (sldId, lblId, val, dec) => {
            const s = $(sldId), l = $(lblId);
            if (s && val !== undefined) s.value = String(val);
            if (l && val !== undefined) l.textContent = dec ? Number(val).toFixed(dec) : String(val);
        };
        setSld('sldPaperLum', 'valPaperLum', cc.paperLumMin ?? 178, 0);
        setSld('sldPaperSat', 'valPaperSat', cc.paperSatMax ?? 42, 0);
        setSld('sldRedness', 'valRedness', cc.rednessMin ?? 30, 0);
        setSld('sldBlackOff', 'valBlackOff', cc.blackLumOffset ?? 44, 0);
        setSld('sldRedRatio', 'valRedRatio', cc.redRatioRed ?? 0.38, 2);
        setSld('sldSuitConf', 'valSuitConf', tr.suitConfMin ?? 0.65, 2);
        setSld('sldRankConf', 'valRankConf', tr.rankConfMin ?? 0.50, 2);
        setSld('sldCardConf', 'valCardConf', tr.cardConfMin ?? 0.50, 2);
        setSld('sldMinBoxConf', 'valMinBoxConf', tr.minBoxConf ?? 0.50, 2);
        setSld('sldHoleFrames', 'valHoleFrames', tr.holeConfirmFrames ?? 2, 0);
        setSld('sldHoleDelay', 'valHoleDelay', tr.holeEmitDelayMs ?? 1300, 0);
        setSld('sldDealerFrames', 'valDealerFrames', tr.dealerConfirmFrames ?? 2, 0);

        setSld('sldConfirmFrames', 'valConfirmFrames', tr.confirmFrames ?? 3, 0);
        setSld('sldSameNcc', 'valSameNcc', tr.sameSlotNccMin ?? 0.60, 2);
        setSld('sldCooldownMs', 'valCooldownMs', tr.sameCardCooldownMs ?? 900, 0);
        setSld('sldMotionMean', 'valMotionMean', tr.motionMeanMax ?? 3.5, 1);
        setSld('sldMotionBlock', 'valMotionBlock', tr.motionBlockMax ?? 12.0, 1);
        setSld('sldEmptyClear', 'valEmptyClear', tr.emptyClearMs ?? 550, 0);

        const isClassic = activeModelType === 'classic';
        $('btnTrEmptyFelt').style.display = isClassic ? 'inline-block' : 'none';
        $('classicSeatsAngleBox').style.display = isClassic ? 'block' : 'none';
        if ($('classicOnnxBox')) $('classicOnnxBox').style.display = isClassic ? 'block' : 'none';
        if ($('btnExportYoloFrame')) $('btnExportYoloFrame').style.display = isClassic ? 'inline-block' : 'none';
        if ($('selBenchBackend')) $('selBenchBackend').style.display = isClassic ? 'inline-block' : 'none';
        $('infiniteHoleOptBox').style.display = isClassic ? 'none' : 'block';
        if (isClassic) {
            const onnxCfg = config.onnx || {};
            if ($('selClassicVisionBackend')) $('selClassicVisionBackend').value = config.visionBackend || 'builtin';
            setSld('sldOnnxConf', 'valOnnxConf', onnxCfg.confThresh ?? 0.35, 2);
            setSld('sldOnnxIou', 'valOnnxIou', onnxCfg.iouThresh ?? 0.45, 2);
            if ($('chkOnnxWebGpu')) $('chkOnnxWebGpu').checked = onnxCfg.preferWebGpu !== false;
            syncClassicOnnxUi();
        }
        if (!isClassic) {
            $('chkTrMonitorHole').checked = config.monitorHole !== false;
            if ($('chkTrPauseHoleOnBets')) $('chkTrPauseHoleOnBets').checked = config.pauseHoleOnBets !== false;
        }

        if (isClassic && Array.isArray(config.seats)) {
            const grid = $('classicSeatAnglesGrid');
            grid.innerHTML = config.seats.map((st, idx) => `
                <label class="tr-slider-item">
                    <span class="tr-slider-hdr"><span>Seat ${st.seat} Angle</span><b id="valSeatAng_${idx}">${st.angleDeg}°</b></span>
                    <input type="range" data-seat-idx="${idx}" min="-45" max="45" step="1" value="${st.angleDeg}">
                </label>
            `).join('');
            grid.querySelectorAll('input[data-seat-idx]').forEach(inp => {
                inp.addEventListener('input', () => {
                    const idx = parseInt(inp.dataset.seatIdx, 10);
                    const deg = parseInt(inp.value, 10) || 0;
                    config.seats[idx].angleDeg = deg;
                    $('valSeatAng_' + idx).textContent = `${deg}°`;
                    markConfigDirty();
                    if (activeTab === 'capture' && hasMediaSource()) renderCaptureCanvas();
                });
            });
        }
    }

    function syncClassicOnnxUi() {
        const badge = $('lblClassicOnnxStatus');
        const delBtn = $('btnDeleteOnnxModel');
        const yfLbl = $('lblYoloFrameCount');
        if (yfLbl) yfLbl.textContent = `${trYoloFrameCount} YOLO frame${trYoloFrameCount === 1 ? '' : 's'} saved`;
        if (!badge) return;
        const st = trOnnxClient ? trOnnxClient.getStatus() : null;
        if (delBtn) delBtn.style.display = (st && st.hasOnnx) ? 'inline-block' : 'none';
        if (!st || !st.hasOnnx) {
            badge.textContent = 'No .onnx uploaded';
            badge.className = 'ts-pill';
            return;
        }
        const mb = (st.onnxBytes / (1024 * 1024)).toFixed(1);
        const modeTag = (st.meta && st.meta.mode) ? ` · ${st.meta.mode}` : '';
        if (st.loading) {
            badge.textContent = `Loading ONNX (${mb} MB)…`;
            badge.className = 'ts-pill warn';
        } else if (st.ready) {
            const ms = st.lastInferMs ? ` · ${Math.round(st.lastInferMs)}ms` : '';
            badge.textContent = `Ready · ${(st.provider || 'wasm').toUpperCase()} · ${st.inputW}×${st.inputH} · ${mb} MB${modeTag}${ms}`;
            badge.className = 'ts-pill ok';
        } else if (st.lastError) {
            badge.textContent = `ONNX Error: ${st.lastError.slice(0, 64)}`;
            badge.title = st.lastError;
            badge.className = 'ts-pill warn';
            console.error('[Classic ONNX]', st.lastError);
        } else {
            badge.textContent = `Stored on Disk (${mb} MB${modeTag}) — select ONNX backend`;
            badge.className = 'ts-pill';
        }
    }

    async function refreshClassicOnnxState(forceLoad) {
        try {
            const yfRes = await fetch('/api/scanner/classic/yolo-frames', { cache: 'no-store' });
            if (yfRes.ok) {
                const yfJson = await yfRes.json();
                trYoloFrameCount = yfJson.imageCount || 0;
            }
        } catch (_) {}
        if (!trOnnxClient) {
            syncClassicOnnxUi();
            return;
        }
        const wantOnnx = activeModelType === 'classic' && config.visionBackend && config.visionBackend !== 'builtin';
        const preferWebGpu = !(config.onnx && config.onnx.preferWebGpu === false);
        try {
            if (wantOnnx || forceLoad) {
                syncClassicOnnxUi();
                await trOnnxClient.loadForModel('classic', { force: !!forceLoad, preferWebGpu });
            } else {
                await trOnnxClient.refreshStatus('classic');
            }
        } catch (_) {}
        syncClassicOnnxUi();
    }

    async function uploadClassicOnnxFile(file) {
        if (!file) return;
        const badge = $('lblClassicOnnxStatus');
        if (badge) { badge.textContent = `Uploading ${file.name}…`; badge.className = 'ts-pill warn'; }
        try {
            const buf = await file.arrayBuffer();
            const res = await fetch('/api/scanner/classic/onnx/model.onnx', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: buf
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            // If backend is still 'builtin', automatically switch to 'onnx-52' so the user sees it immediately!
            if (config.visionBackend === 'builtin') {
                config.visionBackend = 'onnx-52';
                if ($('selClassicVisionBackend')) $('selClassicVisionBackend').value = 'onnx-52';
                markConfigDirty();
            }
            await refreshClassicOnnxState(true);
            if (broadcastChan) broadcastChan.postMessage({ modelType: 'classic', kind: 'onnx' });
            if (isFrozen) detectCandidatesOnFrozenFrame();
            setDiskBadge(`Uploaded ${file.name} ✓`, true);
        } catch (err) {
            if (badge) { badge.textContent = `Upload failed: ${err.message}`; badge.className = 'ts-pill warn'; }
        }
    }

    async function uploadClassicOnnxMetaFile(file) {
        if (!file) return;
        try {
            const text = await file.text();
            JSON.parse(text); // Validate JSON before saving
            const res = await fetch('/api/scanner/classic/onnx/meta', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: text
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            await refreshClassicOnnxState(true);
            if (broadcastChan) broadcastChan.postMessage({ modelType: 'classic', kind: 'onnx' });
            if (isFrozen) detectCandidatesOnFrozenFrame();
            setDiskBadge(`Uploaded ${file.name} ✓`, true);
        } catch (err) {
            alert('Invalid meta.json: ' + (err.message || err));
        }
    }

    async function deleteClassicOnnxModel() {
        if (!confirm('Delete the uploaded Classic 7 ONNX model from disk?')) return;
        try {
            await fetch('/api/scanner/classic/onnx', { method: 'DELETE' });
            if (trOnnxClient) await trOnnxClient.unload();
            config.visionBackend = 'builtin';
            if ($('selClassicVisionBackend')) $('selClassicVisionBackend').value = 'builtin';
            markConfigDirty();
            await refreshClassicOnnxState(false);
            if (broadcastChan) broadcastChan.postMessage({ modelType: 'classic', kind: 'onnx' });
            if (isFrozen) detectCandidatesOnFrozenFrame();
            setDiskBadge('Deleted ONNX model', true);
        } catch (_) {}
    }

    async function exportCurrentFrozenFrameForYolo() {
        if (activeModelType !== 'classic' || !isFrozen || !frozenGameCanvas.width) {
            alert('Freeze a Classic 7 frame in Tab 2 first.');
            return;
        }
        const labeled = candidates.filter(c => !c.isNegative && c.box && c.labelRank && M.SUITS.includes(c.labelSuit));
        if (labeled.length === 0) {
            alert('Label at least one card on the frozen frame (Rank + Suit) before exporting for YOLO.');
            return;
        }
        const clsList = M.DEFAULT_YOLO_52_CLASSES || [];
        const stamp = `frame_${Date.now()}`;
        const zones = config.zones || {};
        const fw = frozenGameCanvas.width, fh = frozenGameCanvas.height;
        const zoneSpecs = [
            { zk: 'playerArc', candZone: 'seat' },
            { zk: 'dealerFelt', candZone: 'dealerFelt' }
        ];
        let savedZones = 0;
        const tmpCv = document.createElement('canvas');
        const tmpCtx = tmpCv.getContext('2d');

        for (const zs of zoneSpecs) {
            const z = zones[zs.zk];
            if (!z) continue;
            const zx = Math.max(0, Math.round(z[0] * fw));
            const zy = Math.max(0, Math.round(z[1] * fh));
            const zw = Math.max(16, Math.round(z[2] * fw));
            const zh = Math.max(16, Math.round(z[3] * fh));
            const zCands = labeled.filter(c => {
                const cx = c.box.x + c.box.w * 0.5, cy = c.box.y + c.box.h * 0.5;
                return cx >= zx && cx <= zx + zw && cy >= zy && cy <= zy + zh;
            });
            if (zCands.length === 0) continue;

            tmpCv.width = zw; tmpCv.height = zh;
            tmpCtx.drawImage(frozenGameCanvas, zx, zy, zw, zh, 0, 0, zw, zh);
            const pngBytes = dataUrlToUint8Array(tmpCv.toDataURL('image/png'));

            const txtLines = [];
            const jsonBoxes = [];
            for (const c of zCands) {
                const bx0 = Math.max(0, c.box.x - zx);
                const by0 = Math.max(0, c.box.y - zy);
                const bx1 = Math.min(zw, c.box.x + c.box.w - zx);
                const by1 = Math.min(zh, c.box.y + c.box.h - zy);
                const bw = bx1 - bx0, bh = by1 - by0;
                if (bw < 4 || bh < 4) continue;
                const clsName = c.labelRank + c.labelSuit;
                const cid = clsList.indexOf(clsName);
                const cxN = ((bx0 + bw * 0.5) / zw).toFixed(6);
                const cyN = ((by0 + bh * 0.5) / zh).toFixed(6);
                const bwN = (bw / zw).toFixed(6);
                const bhN = (bh / zh).toFixed(6);
                if (cid >= 0) txtLines.push(`${cid} ${cxN} ${cyN} ${bwN} ${bhN}`);
                jsonBoxes.push({
                    classId: cid,
                    className: clsName,
                    rank: c.labelRank,
                    suit: c.labelSuit,
                    x: Math.round(bx0), y: Math.round(by0), w: Math.round(bw), h: Math.round(bh),
                    deskewAngle: Number((c.deskewAngle || 0).toFixed(4))
                });
            }
            if (jsonBoxes.length === 0) continue;
            const base = `${stamp}_${zs.zk}`;
            await Promise.all([
                fetch(`/api/scanner/classic/yolo-frames/${base}.png`, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: pngBytes }),
                fetch(`/api/scanner/classic/yolo-frames/${base}.txt`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: txtLines.join('\n') + '\n' }),
                fetch(`/api/scanner/classic/yolo-frames/${base}.json`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ zone: zs.zk, width: zw, height: zh, boxes: jsonBoxes }, null, 2)
                })
            ]);
            savedZones++;
        }
        if (savedZones > 0) {
            await refreshClassicOnnxState(false);
            setDiskBadge(`Exported ${savedZones} YOLO zone frame(s) ✓`, true);
        } else {
            alert('No labeled boxes fell inside dealerFelt or playerArc.');
        }
    }

    async function runDetectionsOnGameCanvasAsync(gameCv, nativeSrc, runOpts) {
        const useClassicOnnx = (
            activeModelType === 'classic' &&
            config.visionBackend && config.visionBackend !== 'builtin' &&
            trOnnxClient && trOnnxClient.getStatus().ready
        );
        if (!useClassicOnnx) {
            return runDetectionsOnGameCanvas(gameCv, nativeSrc, runOpts);
        }
        const outW = nativeSrc ? nativeSrc.outW : gameCv.width;
        const outH = nativeSrc ? nativeSrc.outH : gameCv.height;
        const srcEl = nativeSrc ? nativeSrc.el : gameCv;
        const cropX = nativeSrc ? nativeSrc.sx : 0;
        const cropY = nativeSrc ? nativeSrc.sy : 0;
        const cropW = nativeSrc ? nativeSrc.sw : gameCv.width;
        const cropH = nativeSrc ? nativeSrc.sh : gameCv.height;
        const detOpts = {};
        if (runOpts && runOpts.keepLowConf) detOpts.keepLowConf = true;
        if (runOpts && runOpts.includePatchRgba) detOpts.includePatchRgba = true;
        const allCards = [];
        const zones = config.zones || {};

        for (const zk of ['dealerFelt', 'playerArc']) {
            const z = zones[zk];
            if (!z) continue;
            const maxDim = zk === 'playerArc' ? 640 : 280;
            const sx = Math.max(0, Math.round(cropX + z[0] * cropW));
            const sy = Math.max(0, Math.round(cropY + z[1] * cropH));
            const sw = Math.max(16, Math.round(z[2] * cropW));
            const sh = Math.max(16, Math.round(z[3] * cropH));
            let dw = sw, dh = sh;
            if (Math.max(sw, sh) > maxDim) {
                const sc = maxDim / Math.max(sw, sh);
                dw = Math.max(16, Math.round(sw * sc));
                dh = Math.max(16, Math.round(sh * sc));
            }
            workCanvas.width = dw; workCanvas.height = dh;
            workCtx.drawImage(srcEl, sx, sy, sw, sh, 0, 0, dw, dh);
            const rgba = workCtx.getImageData(0, 0, dw, dh).data;
            const scaleBack = dw / sw;
            const res = await trOnnxClient.detectClassicZone(
                rgba, dw, dh, cropW * scaleBack, cropH * scaleBack, trainedModelHydrated, config,
                Object.assign({ isDealerFelt: zk === 'dealerFelt', dropIfBusy: false }, detOpts)
            );
            const dets = (res && res.ok) ? res.cards : [];
            const scaleX = (z[2] * outW) / dw, scaleY = (z[3] * outH) / dh;
            const dispX = z[0] * outW, dispY = z[1] * outH;
            for (const d of dets) {
                allCards.push(Object.assign({}, d, {
                    zone: zk === 'dealerFelt' ? 'dealerFelt' : 'seat',
                    gameBox: {
                        x: dispX + d.box.x * scaleX,
                        y: dispY + d.box.y * scaleY,
                        w: d.box.w * scaleX,
                        h: d.box.h * scaleY
                    }
                }));
            }
        }
        syncClassicOnnxUi();
        return allCards;
    }

    function runDetectionsOnGameCanvas(gameCv, nativeSrc, runOpts) {
        const outW = nativeSrc ? nativeSrc.outW : gameCv.width;
        const outH = nativeSrc ? nativeSrc.outH : gameCv.height;
        const srcEl = nativeSrc ? nativeSrc.el : gameCv;
        const cropX = nativeSrc ? nativeSrc.sx : 0;
        const cropY = nativeSrc ? nativeSrc.sy : 0;
        const cropW = nativeSrc ? nativeSrc.sw : gameCv.width;
        const cropH = nativeSrc ? nativeSrc.sh : gameCv.height;
        const skipHole = !!(runOpts && runOpts.skipHole);
        const detOpts = {};
        if (runOpts && runOpts.keepLowConf) detOpts.keepLowConf = true;
        if (runOpts && runOpts.includePatchRgba) detOpts.includePatchRgba = true;
        const allCards = [];
        const zones = config.zones || {};

        const extractSub = (z, maxDim) => {
            const sx = Math.max(0, Math.round(cropX + z[0] * cropW));
            const sy = Math.max(0, Math.round(cropY + z[1] * cropH));
            const sw = Math.max(16, Math.round(z[2] * cropW));
            const sh = Math.max(16, Math.round(z[3] * cropH));
            let dw = sw, dh = sh;
            if (maxDim && Math.max(sw, sh) > maxDim) {
                const sc = maxDim / Math.max(sw, sh);
                dw = Math.max(16, Math.round(sw * sc));
                dh = Math.max(16, Math.round(sh * sc));
            }
            workCanvas.width = dw; workCanvas.height = dh;
            workCtx.drawImage(srcEl, sx, sy, sw, sh, 0, 0, dw, dh);
            const rgba = workCtx.getImageData(0, 0, dw, dh).data;
            const scaleBack = dw / sw;
            return {
                rgba, dw, dh,
                dispX: z[0] * outW, dispY: z[1] * outH,
                dispW: z[2] * outW, dispH: z[3] * outH,
                refW: cropW * scaleBack, refH: cropH * scaleBack
            };
        };

        if (activeModelType === 'infinite') {
            for (const zk of ['dealer', 'player', 'hole']) {
                if (zk === 'hole' && (config.monitorHole === false || skipHole)) continue;
                const z = zones[zk];
                if (!z) continue;
                const sub = extractSub(z, zk === 'hole' ? 140 : 340);
                let dets = [];
                if (zk === 'dealer') {
                    dets = M.detectInfiniteDealerZone(sub.rgba, sub.dw, sub.dh, sub.refW, sub.refH, trainedModelHydrated, config, detOpts);
                } else if (zk === 'player') {
                    dets = M.detectInfinitePlayerZone(sub.rgba, sub.dw, sub.dh, sub.refW, sub.refH, trainedModelHydrated, config, detOpts);
                } else {
                    const ho = M.detectInfiniteHoleZone(sub.rgba, sub.dw, sub.dh, trainedModelHydrated, config, detOpts);
                    if (ho.present && ho.card) dets = [ho.card];
                }
                const scaleX = sub.dispW / sub.dw, scaleY = sub.dispH / sub.dh;
                for (const d of dets) {
                    allCards.push(Object.assign({}, d, {
                        zone: zk,
                        gameBox: {
                            x: sub.dispX + d.box.x * scaleX,
                            y: sub.dispY + d.box.y * scaleY,
                            w: d.box.w * scaleX,
                            h: d.box.h * scaleY
                        }
                    }));
                }
            }
        } else {
            for (const zk of ['dealerFelt', 'playerArc']) {
                const z = zones[zk];
                if (!z) continue;
                const sub = extractSub(z, zk === 'playerArc' ? 640 : 280);
                const bg = classicEmptyFelt[zk];
                const { solid } = M.buildClassicFeltSolidMask(sub.rgba, sub.dw, sub.dh, (bg && bg.length === sub.rgba.length) ? bg : null, config);
                const dets = M.detectClassicFeltZone(sub.rgba, sub.dw, sub.dh, sub.refW, sub.refH, solid, trainedModelHydrated, config, Object.assign({
                    isDealerFelt: zk === 'dealerFelt'
                }, detOpts));
                const scaleX = sub.dispW / sub.dw, scaleY = sub.dispH / sub.dh;
                for (const d of dets) {
                    allCards.push(Object.assign({}, d, {
                        zone: zk === 'dealerFelt' ? 'dealerFelt' : 'seat',
                        gameBox: {
                            x: sub.dispX + d.box.x * scaleX,
                            y: sub.dispY + d.box.y * scaleY,
                            w: d.box.w * scaleX,
                            h: d.box.h * scaleY
                        }
                    }));
                }
            }
        }
        return allCards;
    }

    function applyDebugShader(ctx, w, h) {
        if (debugMode === 'normal') return;
        const img = ctx.getImageData(0, 0, w, h);
        const d = img.data;
        const cc = config.colorCalib || {};
        const lumMin = cc.paperLumMin ?? 178;
        const satMax = cc.paperSatMax ?? 42;
        const redMinR = cc.redMinR ?? 100;
        const rednessMin = cc.rednessMin ?? 30;
        const blkOff = cc.blackLumOffset ?? 44;

        for (let i = 0; i < d.length; i += 4) {
            const r = d[i], g = d[i + 1], b = d[i + 2];
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
            const isW = lum >= lumMin && (mx - mn) <= satMax;
            if (debugMode === 'white') {
                if (isW) { d[i] = 0; d[i + 1] = 230; d[i + 2] = 118; }
                else { d[i] = r * 0.22; d[i + 1] = g * 0.22; d[i + 2] = b * 0.22; }
            } else if (debugMode === 'ink') {
                const isGold = M.isGoldCoinOrSparkle && M.isGoldCoinOrSparkle(r, g, b);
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

    function drawNonOverlappingTag(ctx, box, txt, bgColor, fgColor, placedRects, cw, ch) {
        ctx.font = 'bold 11px monospace';
        const tw = Math.max(26, Math.ceil(ctx.measureText(txt).width) + 8);
        const th = 16;
        const pad = 2;
        const clampX = (x) => Math.max(1, Math.min(cw - tw - 1, x));
        const clampY = (y) => Math.max(1, Math.min(ch - th - 1, y));
        const overlapsAny = (x, y) => placedRects.some(r =>
            !(x + tw + pad <= r.x || x >= r.x + r.w + pad || y + th + pad <= r.y || y >= r.y + r.h + pad)
        );

        // Try above (tier 1..5), below (tier 1..3), right, left, then horizontal nudges above
        const tries = [
            { x: clampX(box.x), y: clampY(box.y - th - 2) },
            { x: clampX(box.x), y: clampY(box.y - (th + 2) * 2) },
            { x: clampX(box.x), y: clampY(box.y - (th + 2) * 3) },
            { x: clampX(box.x), y: clampY(box.y - (th + 2) * 4) },
            { x: clampX(box.x), y: clampY(box.y + box.h + 2) },
            { x: clampX(box.x), y: clampY(box.y + box.h + 2 + th + 2) },
            { x: clampX(box.x + box.w + 3), y: clampY(box.y) },
            { x: clampX(box.x - tw - 3), y: clampY(box.y) },
            { x: clampX(box.x + box.w + 3), y: clampY(box.y + box.h - th) },
            { x: clampX(box.x - tw - 3), y: clampY(box.y + box.h - th) }
        ];

        let chosen = tries[0];
        for (const t of tries) {
            if (!overlapsAny(t.x, t.y)) { chosen = t; break; }
        }
        placedRects.push({ x: chosen.x, y: chosen.y, w: tw, h: th });

        // Draw subtle connector line if tag stepped away from its box edge
        const anchorX = Math.max(box.x + 2, Math.min(box.x + box.w - 2, chosen.x + Math.min(8, tw * 0.5)));
        if (chosen.y + th < box.y - 3) {
            ctx.strokeStyle = bgColor;
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(anchorX, chosen.y + th);
            ctx.lineTo(anchorX, box.y);
            ctx.stroke();
        } else if (chosen.y > box.y + box.h + 3) {
            ctx.strokeStyle = bgColor;
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(anchorX, chosen.y);
            ctx.lineTo(anchorX, box.y + box.h);
            ctx.stroke();
        }

        ctx.fillStyle = bgColor;
        ctx.fillRect(chosen.x, chosen.y, tw, th);
        ctx.fillStyle = fgColor;
        ctx.textAlign = 'left';
        ctx.fillText(txt, chosen.x + 4, chosen.y + 12);
    }

    function renderCaptureCanvas() {
        const cv = $('trCalibCanvas');
        const ctx = cv.getContext('2d');
        const dim = getSourceDimensions();
        if (!hasMediaSource() || !dim) {
            cv.width = 880; cv.height = 495;
            ctx.fillStyle = '#0a0d12';
            ctx.fillRect(0, 0, cv.width, cv.height);
            ctx.fillStyle = '#98a2b3';
            ctx.font = '14px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('Click "Select Live Tab / Window" (primary) or "Load Video / Image" to start training.', 440, 248);
            return;
        }

        const maxW = 880;
        const gc = config.gameCrop;

        if (calibStep === 'crop') {
            const sc = Math.min(1, maxW / dim.w);
            const cw = Math.round(dim.w * sc), ch = Math.round(dim.h * sc);
            if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
            ctx.drawImage(dim.el, 0, 0, cw, ch);
            const gx = gc[0] * cw, gy = gc[1] * ch, gw = gc[2] * cw, gh = gc[3] * ch;
            ctx.fillStyle = 'rgba(0,0,0,0.58)';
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
            ctx.font = 'bold 12px monospace';
            ctx.textAlign = 'left';
            ctx.fillText(`CROP [${activeModelType.toUpperCase()}]`, gx + 6, Math.max(14, gy - 6));
        } else {
            const sx = Math.round(gc[0] * dim.w), sy = Math.round(gc[1] * dim.h);
            const sw = Math.max(64, Math.round(gc[2] * dim.w)), sh = Math.max(48, Math.round(gc[3] * dim.h));
            const sc = Math.min(1, 960 / sw);
            const zw = Math.round(sw * sc), zh = Math.round(sh * sc);
            if (cv.width !== zw || cv.height !== zh) { cv.width = zw; cv.height = zh; }
            ctx.drawImage(dim.el, sx, sy, sw, sh, 0, 0, zw, zh);

            // Check PLACE YOUR BETS / LAST BETS phase on the native full-resolution bets crop first
            let bettingInfo = null;
            if (activeModelType === 'infinite' && config.pauseHoleOnBets !== false && config.zones.bets) {
                const bz = config.zones.bets;
                const bsx = Math.max(0, Math.round(sx + bz[0] * sw));
                const bsy = Math.max(0, Math.round(sy + bz[1] * sh));
                const bsw = Math.max(24, Math.round(bz[2] * sw));
                const bsh = Math.max(12, Math.round(bz[3] * sh));
                let bdw = bsw, bdh = bsh;
                if (Math.max(bsw, bsh) > 360) {
                    const bsc = 360 / Math.max(bsw, bsh);
                    bdw = Math.max(24, Math.round(bsw * bsc));
                    bdh = Math.max(12, Math.round(bsh * bsc));
                }
                workCanvas.width = bdw; workCanvas.height = bdh;
                workCtx.drawImage(dim.el, bsx, bsy, bsw, bsh, 0, 0, bdw, bdh);
                const bRgba = workCtx.getImageData(0, 0, bdw, bdh).data;
                const rawBet = Object.assign(
                    M.detectInfiniteBettingPhase(bRgba, bdw, bdh, config),
                    { dh: bdh }
                );
                const nowT = performance.now();
                if (rawBet.active) {
                    tab1BetsOnStreak++;
                    if (tab1BetsOnStreak >= 2 || (tab1LastBetsInfo && nowT < tab1BetsHoldUntilMs)) {
                        tab1BetsHoldUntilMs = nowT + 1400;
                        tab1LastBetsInfo = rawBet;
                        bettingInfo = rawBet;
                    } else {
                        bettingInfo = Object.assign({}, rawBet, { active: false });
                    }
                } else {
                    tab1BetsOnStreak = 0;
                    if (tab1LastBetsInfo && nowT < tab1BetsHoldUntilMs) {
                        bettingInfo = Object.assign({}, tab1LastBetsInfo, { active: true, holding: true });
                    } else {
                        bettingInfo = rawBet;
                    }
                }
            } else {
                tab1BetsHoldUntilMs = 0;
                tab1BetsOnStreak = 0;
                tab1LastBetsInfo = null;
            }
            const holePausedByBets = !!(bettingInfo && bettingInfo.active);

            // Extract zones directly from the native full-resolution media source (matching live
            // Dashboard scanner.js AND Tab 2 frozenGameCanvas 1:1 pixel-for-pixel!).
            const dets = runDetectionsOnGameCanvas(cv, {
                el: dim.el, sx, sy, sw, sh, outW: zw, outH: zh
            }, { skipHole: holePausedByBets });

            applyDebugShader(ctx, zw, zh);

            const cols = { dealer: '#38bdf8', player: '#00e676', hole: '#ffa502', bets: '#a855f7', dealerFelt: '#38bdf8', playerArc: '#00e676' };
            for (const zk of Object.keys(config.zones)) {
                const z = config.zones[zk];
                const rx = z[0] * zw, ry = z[1] * zh, rw = z[2] * zw, rh = z[3] * zh;
                const isHoleDisabled = (zk === 'hole' && config.monitorHole === false);
                const isBetsDisabled = (zk === 'bets' && config.pauseHoleOnBets === false);
                const isBetsActive = (zk === 'bets' && !isBetsDisabled && holePausedByBets);
                const isHolePaused = (zk === 'hole' && !isHoleDisabled && holePausedByBets);
                const col = isHoleDisabled
                    ? 'rgba(255, 165, 2, 0.55)'
                    : (isBetsDisabled
                        ? 'rgba(168, 85, 247, 0.50)'
                        : (isBetsActive ? '#00e676' : (cols[zk] || '#38bdf8')));
                ctx.strokeStyle = col;
                ctx.lineWidth = isBetsActive ? 2.5 : ((isHoleDisabled || isBetsDisabled) ? 1.6 : 2);
                if (isHolePaused || isHoleDisabled || isBetsDisabled) ctx.setLineDash([5, 4]);
                ctx.strokeRect(rx, ry, rw, rh);
                ctx.setLineDash([]);
                ctx.fillStyle = col;
                ctx.fillRect(rx + rw - 8, ry + rh - 8, 8, 8);
                if (isBetsActive && bettingInfo.barRowY >= 0 && bettingInfo.dh > 0) {
                    const by = ry + (bettingInfo.barRowY / bettingInfo.dh) * rh;
                    const bh = Math.max(2, (bettingInfo.barH / bettingInfo.dh) * rh);
                    ctx.fillStyle = 'rgba(0, 230, 118, 0.28)';
                    ctx.fillRect(rx + 2, by, Math.max(4, rw - 4), bh);
                }
                ctx.font = 'bold 11px monospace';
                ctx.textAlign = 'left';
                let zLabel = zk.toUpperCase();
                if (zk === 'bets') {
                    if (isBetsDisabled) {
                        zLabel = 'BETS [OFF]';
                    } else {
                        const modeTag = bettingInfo && bettingInfo.uiMode === 'chips'
                            ? 'CHIPS'
                            : (bettingInfo && bettingInfo.uiMode === 'result'
                                ? 'RESULT'
                                : (bettingInfo && bettingInfo.uiMode === 'ring'
                                    ? bettingInfo.barColor.toUpperCase()
                                    : `${bettingInfo ? bettingInfo.barColor.toUpperCase() : ''} ${bettingInfo ? Math.round(bettingInfo.barFrac * 100) : 0}%`));
                        zLabel = isBetsActive
                            ? (bettingInfo.holding
                                ? 'BETS [GRACE HOLD — HOLE PAUSED]'
                                : `BETS [ACTIVE · ${modeTag} — HOLE PAUSED]`)
                            : 'BETS [idle — cover PLACE YOUR BETS / DEALER WINS / YOU WIN]';
                    }
                } else if (isHoleDisabled) {
                    zLabel = 'HOLE [OFF — enable Monitor Hole]';
                } else if (isHolePaused) {
                    zLabel = 'HOLE [PAUSED: BETTING]';
                }
                ctx.fillText(zLabel, rx + 4, Math.max(12, ry - 4));
            }

            // Pass 1: draw all bounding boxes first
            for (const d of dets) {
                const b = d.gameBox;
                const isRed = d.color === 'R';
                ctx.strokeStyle = isRed ? '#ff4757' : '#e8ecf2';
                ctx.lineWidth = 1.8;
                ctx.strokeRect(b.x, b.y, b.w, b.h);
            }
            // Pass 2: draw all non-overlapping prediction tags on top (including Rank/Suit approval %)
            const placedTags = [];
            for (const d of dets) {
                const b = d.gameBox;
                const isRed = d.color === 'R';
                const rPct = Math.round((d.rankConf || 0) * 100);
                const sPct = Math.round((d.pipConf || d.suitConf || 0) * 100);
                const lbl = `${d.rank || '?'}${GLYPHS[d.suit] || d.suit} ${rPct}/${sPct}%`;
                const bg = isRed ? 'rgba(255,71,87,0.92)' : 'rgba(25,29,36,0.92)';
                drawNonOverlappingTag(ctx, b, lbl, bg, '#fff', placedTags, zw, zh);
            }
        }
    }

    // -----------------------------------------------------------------------
    // Tab 2: Freeze-Frame, Burst Clips & Fast Labeling
    // -----------------------------------------------------------------------
    function renderLiveFeedInLabelCanvas() {
        const cv = $('trLabelCanvas');
        const ctx = cv.getContext('2d');
        const dim = getSourceDimensions();
        if (!hasMediaSource() || !dim) {
            cv.width = 880; cv.height = 495;
            ctx.fillStyle = '#0a0d12';
            ctx.fillRect(0, 0, cv.width, cv.height);
            ctx.fillStyle = '#98a2b3';
            ctx.font = '14px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('Start Live Capture in Tab 1, then press Space or "Freeze Frame" here.', 440, 248);
            return;
        }
        const gc = config.gameCrop;
        const sx = gc[0] * dim.w, sy = gc[1] * dim.h;
        const sw = Math.max(64, gc[2] * dim.w), sh = Math.max(48, gc[3] * dim.h);
        const sc = Math.min(1, 880 / sw);
        const zw = Math.round(sw * sc), zh = Math.round(sh * sc);
        if (cv.width !== zw || cv.height !== zh) { cv.width = zw; cv.height = zh; }
        ctx.drawImage(dim.el, sx, sy, sw, sh, 0, 0, zw, zh);
    }

    function freezeCurrentFrame() {
        const dim = getSourceDimensions();
        if (!hasMediaSource() || !dim) return false;
        const gc = config.gameCrop;
        const sx = Math.round(gc[0] * dim.w), sy = Math.round(gc[1] * dim.h);
        const sw = Math.max(64, Math.round(gc[2] * dim.w));
        const sh = Math.max(48, Math.round(gc[3] * dim.h));
        // Store 100% native 1:1 cropped frame so Tab 2 matches Tab 1 & Dashboard pixel-for-pixel!
        frozenGameCanvas.width = sw;
        frozenGameCanvas.height = sh;
        frozenGameCtx.drawImage(dim.el, sx, sy, sw, sh, 0, 0, sw, sh);

        isFrozen = true;
        $('btnFreezeToggle').textContent = 'Resume Live Stream (Space)';
        detectCandidatesOnFrozenFrame();
        return true;
    }

    function unfreezeFrame() {
        isFrozen = false;
        candidates = [];
        selectedCandIdx = -1;
        $('btnFreezeToggle').textContent = 'Freeze Frame (Space)';
        renderCandidateStrip();
        renderInspector();
    }

    function toggleFreeze() {
        if (isFrozen) unfreezeFrame();
        else freezeCurrentFrame();
    }

    function extractFeaturesFromFrozenBox(box, zoneTag, customAnchors, customFlip, fixedDeskewAngle) {
        const fw = frozenGameCanvas.width, fh = frozenGameCanvas.height;
        const imgData = frozenGameCtx.getImageData(0, 0, fw, fh);
        let deskew = 0;
        if (typeof fixedDeskewAngle === 'number') {
            deskew = fixedDeskewAngle;
        } else if (activeModelType === 'classic' && zoneTag !== 'dealerFelt' && zoneTag !== 'dealer') {
            const z = config.zones.playerArc || [0.235, 0.635, 0.535, 0.230];
            const relArcX = Math.max(0, Math.min(1, ((box.x + box.w * 0.5) / fw - z[0]) / Math.max(0.05, z[2])));
            const seatNum = Math.max(1, Math.min(7, 7 - Math.floor(relArcX * 7)));
            const seatObj = Array.isArray(config.seats) ? config.seats.find(s => s.seat === seatNum) : null;
            if (seatObj) deskew = (seatObj.angleDeg * Math.PI) / 180;
            if (typeof M.estimateClassicCardAngle === 'function') {
                const est = M.estimateClassicCardAngle(imgData.data, fw, fh, box, deskew, config);
                if (typeof est === 'number' && isFinite(est)) {
                    deskew = Math.abs(est) >= 0.055 ? est : 0;
                }
            }
        }
        const zKey = normalizeZoneKeyForModel(zoneTag);

        const opts = {
            config,
            modelType: activeModelType,
            zoneKey: zKey,
            deskewAngle: deskew,
            customAnchors: customAnchors || null,
            forceExtract: true,
            includePatchRgba: true
        };
        if (customFlip && typeof customFlip.rank === 'boolean') opts.rankFlip180 = customFlip.rank;
        if (customFlip && typeof customFlip.suit === 'boolean') opts.suitFlip180 = customFlip.suit;

        const feats = M.extractCardFeatures(imgData.data, fw, fh, box, opts);
        const pred = feats ? M.classifyCardFeatures(feats, trainedModelHydrated, config, { ignoreValidator: true, keepLowConf: true, rawRank: true }) : null;
        return { feats, pred, zKey, deskewAngle: feats ? (feats.deskewAngle || 0) : deskew };
    }

    async function detectCandidatesOnFrozenFrame() {
        if (!frozenGameCanvas.width || !frozenGameCanvas.height) return;
        const seq = ++frozenDetectSeq;
        const dets = await runDetectionsOnGameCanvasAsync(frozenGameCanvas, null, { keepLowConf: true, includePatchRgba: true });
        if (seq !== frozenDetectSeq) return;
        const existingByFeat = new Map();
        for (const sm of (dataset.samples || [])) {
            const k = sampleFeatureFingerprint(sm.zone, sm.validFeat);
            if (k && !existingByFeat.has(k)) existingByFeat.set(k, sm);
        }
        candidates = dets.map((d) => {
            let feats = d.feats;
            let deskewAngle = typeof d.deskewAngle === 'number'
                ? d.deskewAngle
                : (d.feats && typeof d.feats.deskewAngle === 'number' ? d.feats.deskewAngle : 0);
            let guessRank = d.rank || d.rawRankGuess || '';
            let predRankConf = d.rankConf || 0;
            let predSuit = M.SUITS.includes(d.suit) ? d.suit : (d.rawSuitGuess || '');
            let predSuitConf = d.pipConf || d.suitConf || 0;
            let cardProb = d.cardProb ?? 0.9;
            const isDirectOnnx52 = (d.detectorSource === 'onnx-52');
            // For Classic 7-Seat, extract directly at native frozenGameCanvas resolution with the
            // exact detected deskewAngle so cvInspCard is bit-for-bit identical before & after dragging sub-boxes.
            if (activeModelType === 'classic') {
                const nat = extractFeaturesFromFrozenBox(d.gameBox, d.zone, null, null, deskewAngle);
                if (nat.feats) {
                    feats = nat.feats;
                    deskewAngle = nat.deskewAngle;
                    // For direct onnx-52, keep YOLO's own rank/suit prediction while still keeping native feats for inspection/saving
                    if (!isDirectOnnx52 && nat.pred) {
                        guessRank = nat.pred.rank || nat.pred.rawRankGuess || '';
                        predRankConf = nat.pred.rankConf || 0;
                        predSuit = M.SUITS.includes(nat.pred.suit) ? nat.pred.suit : (nat.pred.rawSuitGuess || '');
                        predSuitConf = nat.pred.pipConf || nat.pred.suitConf || 0;
                        cardProb = nat.pred.cardProb ?? cardProb;
                    }
                }
            }
            const fKey = feats && feats.validFeat ? sampleFeatureFingerprint(d.zone, feats.validFeat) : '';
            const prev = fKey ? existingByFeat.get(fKey) : null;
            return {
                box: d.gameBox,
                zone: normalizeZoneKeyForModel(d.zone),
                deskewAngle,
                feats,
                predRank: guessRank,
                predRankConf,
                predSuit,
                predSuitConf,
                cardProb,
                labelRank: prev ? (prev.rank || '') : guessRank,
                labelSuit: prev ? (prev.suit || '') : predSuit,
                isNegative: prev ? !!prev.isNegative : false,
                saved: !!prev
            };
        });
        selectedCandIdx = candidates.findIndex(c => !c.saved);
        renderFrozenLabelCanvas();
        renderCandidateStrip();
        renderInspector();
    }

    function rescoreFrozenCandidates() {
        if (!isFrozen || candidates.length === 0) return;
        for (const c of candidates) {
            if (!c.feats) continue;
            const pred = M.classifyCardFeatures(c.feats, trainedModelHydrated, config, { ignoreValidator: true, keepLowConf: true, rawRank: true });
            if (!pred) continue;
            c.predRank = pred.rank || pred.rawRankGuess || '';
            c.predRankConf = pred.rankConf || 0;
            c.predSuit = M.SUITS.includes(pred.suit) ? pred.suit : (pred.rawSuitGuess || '');
            c.predSuitConf = pred.pipConf || pred.suitConf || 0;
            c.cardProb = pred.cardProb ?? c.cardProb;
            if (!c.saved && !c.isNegative) {
                c.labelRank = c.predRank;
                c.labelSuit = c.predSuit;
            }
        }
        renderFrozenLabelCanvas();
        renderCandidateStrip();
        renderInspector();
    }

    function renderFrozenLabelCanvas() {
        const cv = $('trLabelCanvas');
        const ctx = cv.getContext('2d');
        if (!frozenGameCanvas.width) return;
        const fw = frozenGameCanvas.width, fh = frozenGameCanvas.height;
        const dispW = Math.min(960, fw);
        const dispH = Math.round(fh * (dispW / fw));
        const scX = dispW / fw, scY = dispH / fh;
        if (cv.width !== dispW || cv.height !== dispH) {
            cv.width = dispW;
            cv.height = dispH;
        }
        ctx.drawImage(frozenGameCanvas, 0, 0, dispW, dispH);

        // Draw zone outlines faintly
        for (const zk of Object.keys(config.zones)) {
            if (zk === 'hole' && config.monitorHole === false) continue;
            if (zk === 'bets') continue;
            const z = config.zones[zk];
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
            ctx.setLineDash([5, 4]);
            ctx.lineWidth = 1.2;
            ctx.strokeRect(z[0] * dispW, z[1] * dispH, z[2] * dispW, z[3] * dispH);
            ctx.setLineDash([]);
        }

        // Draw candidate boxes first, then non-overlapping tags (scaled cleanly to dispW x dispH)
        const liveMinBox = (config.tracker && typeof config.tracker.minBoxConf === 'number') ? config.tracker.minBoxConf : 0.50;
        candidates.forEach((c, idx) => {
            const b = c.box;
            const isSel = idx === selectedCandIdx && !c.saved;
            const belowCutoff = liveMinBox > 0 && ((c.predRankConf || 0) < liveMinBox || (c.predSuitConf || 0) < liveMinBox);
            ctx.strokeStyle = c.saved ? 'rgba(0, 230, 118, 0.5)' : (c.isNegative ? '#ff4757' : (isSel ? '#38bdf8' : (belowCutoff ? 'rgba(255, 209, 102, 0.55)' : '#ffd166')));
            ctx.lineWidth = isSel ? 2.6 : 1.5;
            if (belowCutoff && !isSel && !c.saved && !c.isNegative) ctx.setLineDash([4, 3]);
            ctx.strokeRect(b.x * scX, b.y * scY, b.w * scX, b.h * scY);
            ctx.setLineDash([]);
        });
        const placedCandTags = [];
        candidates.forEach((c, idx) => {
            const b = { x: c.box.x * scX, y: c.box.y * scY, w: c.box.w * scX, h: c.box.h * scY };
            const isSel = idx === selectedCandIdx && !c.saved;
            const rPct = Math.round((c.predRankConf || 0) * 100);
            const sPct = Math.round((c.predSuitConf || 0) * 100);
            const txt = c.isNegative
                ? (c.saved ? 'NOT CARD ✓' : 'NOT CARD')
                : (c.saved
                    ? `${c.labelRank || '?'}${GLYPHS[c.labelSuit] || '?'} ✓`
                    : `${c.labelRank || '?'}${GLYPHS[c.labelSuit] || '?'} ${rPct}/${sPct}%`);
            const bg = c.saved ? 'rgba(0, 120, 62, 0.86)' : (isSel ? 'rgba(56,189,248,0.96)' : 'rgba(20,24,33,0.92)');
            const fg = isSel ? '#081018' : '#fff';
            drawNonOverlappingTag(ctx, b, txt, bg, fg, placedCandTags, dispW, dispH);
        });

        if (labelDrag) {
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 2;
            ctx.strokeRect(labelDrag.x * scX, labelDrag.y * scY, labelDrag.w * scX, labelDrag.h * scY);
        }
    }

    function renderCandidateStrip() {
        const el = $('candidateStrip');
        if (candidates.length === 0) {
            el.innerHTML = `<span class="scanner-empty-hint">${isFrozen ? 'No auto-detected boxes — drag on the frozen image above to draw a card box!' : 'Freeze a frame to inspect & label candidates.'}</span>`;
            return;
        }
        el.innerHTML = candidates.map((c, idx) => {
            const lbl = c.isNegative ? 'NOT CARD' : `${c.labelRank || '?'}${GLYPHS[c.labelSuit] || '?'}`;
            const style = c.saved ? ' style="opacity:0.55;cursor:default;" title="Already saved to dataset"' : '';
            return `<span class="cand-chip ${idx === selectedCandIdx && !c.saved ? 'active' : ''} ${c.saved ? 'saved' : ''}" data-cidx="${idx}"${style}>
                #${idx + 1} [${c.zone}] <b>${lbl}${c.saved ? ' ✓' : ''}</b>
            </span>`;
        }).join('');
        el.querySelectorAll('.cand-chip').forEach(ch => {
            ch.addEventListener('click', () => {
                const idx = parseInt(ch.dataset.cidx, 10);
                if (!candidates[idx] || candidates[idx].saved) return;
                selectedCandIdx = idx;
                renderFrozenLabelCanvas();
                renderCandidateStrip();
                renderInspector();
            });
        });
    }

    function drawFloatGridToCanvas(grid, gw, gh, canvasId, tintColor) {
        const cv = $(canvasId);
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#0c0f15';
        ctx.fillRect(0, 0, cv.width, cv.height);
        if (!grid || grid.length !== gw * gh) return;
        const tmp = document.createElement('canvas');
        tmp.width = gw; tmp.height = gh;
        const tctx = tmp.getContext('2d');
        const img = tctx.createImageData(gw, gh);
        const isRed = tintColor === 'R';
        for (let i = 0; i < gw * gh; i++) {
            const v = Math.max(0, Math.min(1, grid[i]));
            const o = i * 4;
            if (isRed) {
                img.data[o] = Math.round(20 + 235 * v);
                img.data[o + 1] = Math.round(24 + 55 * v);
                img.data[o + 2] = Math.round(33 + 65 * v);
            } else {
                img.data[o] = Math.round(20 + 225 * v);
                img.data[o + 1] = Math.round(24 + 225 * v);
                img.data[o + 2] = Math.round(33 + 220 * v);
            }
            img.data[o + 3] = 255;
        }
        tctx.putImageData(img, 0, 0);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tmp, 0, 0, cv.width, cv.height);
    }

    let inspDrawMode = 'rank'; // 'rank' | 'suit'
    let inspDrag = null;

    function clampSubBox(arr) {
        if (!Array.isArray(arr) || arr.length !== 4) return null;
        let x = Math.max(0, Math.min(0.92, Number(arr[0]) || 0));
        let y = Math.max(0, Math.min(0.92, Number(arr[1]) || 0));
        let w = Math.max(0.08, Math.min(1 - x, Number(arr[2]) || 0.3));
        let h = Math.max(0.08, Math.min(1 - y, Number(arr[3]) || 0.3));
        return [
            Math.round(x * 100) / 100,
            Math.round(y * 100) / 100,
            Math.round(w * 100) / 100,
            Math.round(h * 100) / 100
        ];
    }

    function syncSubBoxSliders(cand) {
        const setPair = (prefix, boxObj, isCustom) => {
            const xEl = $(`sldAnc${prefix}X`), yEl = $(`sldAnc${prefix}Y`);
            const wEl = $(`sldAnc${prefix}W`), hEl = $(`sldAnc${prefix}H`);
            const xLbl = $(`valAnc${prefix}X`), yLbl = $(`valAnc${prefix}Y`);
            const wLbl = $(`valAnc${prefix}W`), hLbl = $(`valAnc${prefix}H`);
            if (!xEl || !yEl || !wEl || !hEl) return;
            if (!boxObj) {
                if (xLbl) xLbl.textContent = 'auto';
                if (yLbl) yLbl.textContent = 'auto';
                if (wLbl) wLbl.textContent = 'auto';
                if (hLbl) hLbl.textContent = 'auto';
                return;
            }
            const x = Array.isArray(boxObj) ? boxObj[0] : boxObj.x;
            const y = Array.isArray(boxObj) ? boxObj[1] : boxObj.y;
            const w = Array.isArray(boxObj) ? boxObj[2] : boxObj.w;
            const h = Array.isArray(boxObj) ? boxObj[3] : boxObj.h;
            xEl.value = String(Math.round(x * 100) / 100);
            yEl.value = String(Math.round(y * 100) / 100);
            wEl.value = String(Math.round(w * 100) / 100);
            hEl.value = String(Math.round(h * 100) / 100);
            const suf = isCustom ? '' : ' (auto)';
            if (xLbl) xLbl.textContent = `${Math.round(x * 100)}%${suf}`;
            if (yLbl) yLbl.textContent = `${Math.round(y * 100)}%${suf}`;
            if (wLbl) wLbl.textContent = `${Math.round(w * 100)}%${suf}`;
            if (hLbl) hLbl.textContent = `${Math.round(h * 100)}%${suf}`;
        };
        if (!cand || cand.saved) {
            setPair('Rank', null, false);
            setPair('Suit', null, false);
            return;
        }
        const f = cand.feats;
        const ca = cand.customAnchors || null;
        setPair('Rank', (ca && ca.rank) || (f && f.rankBox) || null, !!(ca && ca.rank));
        setPair('Suit', (ca && ca.suit) || (f && f.suitBox) || null, !!(ca && ca.suit));
    }

    function readSubBoxesFromSliders() {
        const read = (prefix) => clampSubBox([
            parseFloat($(`sldAnc${prefix}X`).value),
            parseFloat($(`sldAnc${prefix}Y`).value),
            parseFloat($(`sldAnc${prefix}W`).value),
            parseFloat($(`sldAnc${prefix}H`).value)
        ]);
        return {
            rank: read('Rank'),
            suit: read('Suit')
        };
    }

    function applyCustomSubBoxesToSelectedCandidate(customAnchors, skipSliderSync, customFlip) {
        if (!isFrozen || selectedCandIdx < 0 || !candidates[selectedCandIdx] || candidates[selectedCandIdx].saved) return;
        const cand = candidates[selectedCandIdx];
        if (customAnchors !== undefined) cand.customAnchors = customAnchors || null;
        if (customFlip !== undefined) cand.customFlip = customFlip || null;
        const fixedAng = typeof cand.deskewAngle === 'number' ? cand.deskewAngle : undefined;
        const { feats, pred, deskewAngle } = extractFeaturesFromFrozenBox(cand.box, cand.zone, cand.customAnchors, cand.customFlip, fixedAng);
        if (feats) {
            cand.feats = feats;
            cand.deskewAngle = deskewAngle;
            if (pred) {
                cand.predRank = pred.rank || '';
                cand.predRankConf = pred.rankConf || 0;
                cand.predSuit = M.SUITS.includes(pred.suit) ? pred.suit : (pred.rawSuitGuess || '');
                cand.predSuitConf = pred.pipConf || pred.suitConf || 0;
                cand.cardProb = pred.cardProb ?? cand.cardProb;
            }
        }
        renderInspector(!!skipSliderSync);
    }

    function renderInspector(skipSliderSync) {
        const cCard = $('cvInspCard').getContext('2d');
        cCard.fillStyle = '#0c0f15';
        cCard.fillRect(0, 0, 112, 140);

        const saveBtn = $('btnSaveSample');
        const cand = (selectedCandIdx >= 0 && selectedCandIdx < candidates.length) ? candidates[selectedCandIdx] : null;
        if (!cand || cand.saved) {
            drawFloatGridToCanvas(null, 20, 24, 'cvInspRank', 'B');
            drawFloatGridToCanvas(null, 16, 16, 'cvInspSuit', 'B');
            const allSaved = isFrozen && candidates.length > 0 && candidates.every(c => c.saved);
            $('lblCurrentPred').textContent = allSaved
                ? 'All boxes on this frame saved ✓ (Press Space for next frame)'
                : (cand && cand.saved ? 'Already saved ✓' : '—');
            document.querySelectorAll('#lblRankGrid .lbl-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('#lblSuitGrid .lbl-btn').forEach(b => b.classList.remove('active'));
            $('btnToggleNegative').classList.remove('active');
            if ($('btnFlipRank180')) $('btnFlipRank180').classList.remove('active');
            if ($('btnFlipSuit180')) $('btnFlipSuit180').classList.remove('active');
            if (!skipSliderSync) syncSubBoxSliders(null);
            if (saveBtn) {
                saveBtn.disabled = true;
                saveBtn.textContent = allSaved
                    ? 'Frame Complete ✓ — Press Space for Next Frame'
                    : (cand && cand.saved ? 'Already Saved ✓' : 'Select a Box to Save (Enter)');
            }
            return;
        }

        if (saveBtn) {
            saveBtn.disabled = isSavingSample;
            saveBtn.textContent = isSavingSample ? 'Saving…' : 'Save Sample to Disk (Enter)';
        }

        const b = cand.box;
        const f = cand.feats;
        cCard.imageSmoothingEnabled = false;
        if (f && f.patchRgba && drawRgbaToOffscreen(f.patchRgba, f.rw, f.rh, inspPatchCanvas, inspPatchCtx)) {
            cCard.drawImage(inspPatchCanvas, 0, 0, f.rw, f.rh, 4, 4, 104, 132);
        } else {
            cCard.drawImage(frozenGameCanvas, b.x, b.y, b.w, b.h, 4, 4, 104, 132);
        }
        if (f && f.rankBox) {
            cCard.strokeStyle = '#38bdf8';
            cCard.lineWidth = 1.6;
            cCard.strokeRect(4 + f.rankBox.x * 104, 4 + f.rankBox.y * 132, f.rankBox.w * 104, f.rankBox.h * 132);
        }
        if (f && f.suitBox) {
            cCard.strokeStyle = '#ffa502';
            cCard.lineWidth = 1.6;
            cCard.strokeRect(4 + f.suitBox.x * 104, 4 + f.suitBox.y * 132, f.suitBox.w * 104, f.suitBox.h * 132);
        }
        if (inspDrag && inspDrag.w > 0.02 && inspDrag.h > 0.02) {
            cCard.strokeStyle = inspDrag.target === 'suit' ? '#ffa502' : '#38bdf8';
            cCard.lineWidth = 2;
            cCard.setLineDash([3, 2]);
            cCard.strokeRect(4 + inspDrag.x * 104, 4 + inspDrag.y * 132, inspDrag.w * 104, inspDrag.h * 132);
            cCard.setLineDash([]);
        }

        const col = (cand.labelSuit === 'H' || cand.labelSuit === 'D') ? 'R' : (f ? f.color : 'B');
        drawFloatGridToCanvas(f ? f.rank20x24 : null, M.RANK_W, M.RANK_H, 'cvInspRank', col);
        drawFloatGridToCanvas(f ? f.suit16x16 : null, M.SUIT_N, M.SUIT_N, 'cvInspSuit', col);

        const rPct = Math.round((cand.predRankConf || 0) * 100);
        const sPct = Math.round((cand.predSuitConf || 0) * 100);
        const deskewDeg = (f && typeof f.deskewAngle === 'number' && Math.abs(f.deskewAngle) >= 0.055)
            ? Math.round((f.deskewAngle * 180) / Math.PI)
            : 0;
        const deskewTag = deskewDeg !== 0 ? ` · Deskew ${deskewDeg > 0 ? '+' : ''}${deskewDeg}°` : '';
        $('lblCurrentPred').textContent = `${cand.predRank || '?'} (${rPct}%) · ${GLYPHS[cand.predSuit] || '?'} (${sPct}%) · Card ${Math.round((cand.cardProb ?? 0.9) * 100)}%${deskewTag}`;

        document.querySelectorAll('#lblRankGrid .lbl-btn').forEach(btn => {
            btn.classList.toggle('active', !cand.isNegative && btn.dataset.rank === cand.labelRank);
        });
        document.querySelectorAll('#lblSuitGrid .lbl-btn').forEach(btn => {
            btn.classList.toggle('active', !cand.isNegative && btn.dataset.suit === cand.labelSuit);
        });
        $('btnToggleNegative').classList.toggle('active', !!cand.isNegative);
        if ($('btnFlipRank180')) $('btnFlipRank180').classList.toggle('active', !!(f && f.rankInverted));
        if ($('btnFlipSuit180')) $('btnFlipSuit180').classList.toggle('active', !!(f && f.suitInverted));
        if (!skipSliderSync) syncSubBoxSliders(cand);
    }

    let isSavingSample = false;

    function sampleFeatureFingerprint(zone, validFeat) {
        if (!validFeat || validFeat.length === 0) return '';
        const head = Array.isArray(validFeat)
            ? validFeat.slice(0, 32)
            : Array.from(validFeat.slice(0, 32), v => Math.round(v * 10000) / 10000);
        return JSON.stringify([zone || '', head]);
    }

    function sampleFingerprint(isNeg, rank, suit, zone, validFeat) {
        const head = Array.isArray(validFeat)
            ? validFeat.slice(0, 32)
            : (validFeat ? Array.from(validFeat.slice(0, 32), v => Math.round(v * 10000) / 10000) : []);
        return JSON.stringify([!!isNeg, rank || '', suit || '', zone || '', head]);
    }

    function advanceToNextUnsavedCandidate(fromIdx) {
        let next = candidates.findIndex((c, idx) => idx > fromIdx && !c.saved);
        if (next < 0) next = candidates.findIndex(c => !c.saved);
        selectedCandIdx = next; // -1 when all boxes on this frozen frame are saved!
    }

    async function saveSelectedCandidateToDisk() {
        if (isSavingSample) return false;
        const cand = (selectedCandIdx >= 0 && selectedCandIdx < candidates.length) ? candidates[selectedCandIdx] : null;
        if (!cand || !cand.feats || cand.saved) return false;
        if (!cand.isNegative && !RANKS.includes(cand.labelRank) && !SUITS.includes(cand.labelSuit)) {
            alert('Select at least a Rank or Suit (or click "NOT A CARD" for false positives) before saving.');
            return false;
        }

        const round4 = (arr) => Array.from(arr, v => Math.round(v * 10000) / 10000);
        const f = cand.feats;
        const vRounded = f.validFeat ? round4(f.validFeat) : null;
        const fp = sampleFingerprint(cand.isNegative, cand.isNegative ? '' : cand.labelRank, cand.isNegative ? '' : cand.labelSuit, cand.zone || 'player', vRounded);
        const alreadyInDataset = (dataset.samples || []).some(sm =>
            sampleFingerprint(sm.isNegative, sm.rank, sm.suit, sm.zone, sm.validFeat) === fp
        );

        // Lock synchronously so rapid Enter presses or double-clicks can never duplicate this card
        isSavingSample = true;
        cand.saved = true;
        const curIdx = selectedCandIdx;
        advanceToNextUnsavedCandidate(curIdx);
        renderFrozenLabelCanvas();
        renderCandidateStrip();
        renderInspector();

        try {
            if (!alreadyInDataset) {
                const id = `smp_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
                const patchFile = `${id}.png`;

                const b = cand.box;
                if (f.patchRgba && drawRgbaToOffscreen(f.patchRgba, f.rw, f.rh, inspPatchCanvas, inspPatchCtx)) {
                    const sc = Math.min(1, 96 / Math.max(1, f.rw), 128 / Math.max(1, f.rh));
                    patchCanvas.width = Math.max(16, Math.round(f.rw * sc));
                    patchCanvas.height = Math.max(20, Math.round(f.rh * sc));
                    patchCtx.imageSmoothingEnabled = false;
                    patchCtx.drawImage(inspPatchCanvas, 0, 0, f.rw, f.rh, 0, 0, patchCanvas.width, patchCanvas.height);
                } else {
                    patchCanvas.width = Math.max(16, Math.min(96, Math.round(b.w)));
                    patchCanvas.height = Math.max(20, Math.min(128, Math.round(b.h)));
                    patchCtx.drawImage(frozenGameCanvas, b.x, b.y, b.w, b.h, 0, 0, patchCanvas.width, patchCanvas.height);
                }
                const pngDataUrl = patchCanvas.toDataURL('image/png');
                await uploadPatchPng(patchFile, pngDataUrl);

                const roundBox = (bx) => bx ? {
                    x: Math.round(bx.x * 1000) / 1000,
                    y: Math.round(bx.y * 1000) / 1000,
                    w: Math.round(bx.w * 1000) / 1000,
                    h: Math.round(bx.h * 1000) / 1000
                } : null;
                dataset.samples.push({
                    id,
                    createdAt: new Date().toISOString(),
                    isNegative: !!cand.isNegative,
                    rank: cand.isNegative ? '' : (cand.labelRank || ''),
                    suit: cand.isNegative ? '' : (cand.labelSuit || ''),
                    zone: cand.zone || 'player',
                    patchFile,
                    rankBox: roundBox(f.rankBox),
                    suitBox: roundBox(f.suitBox),
                    rankInverted: !!f.rankInverted,
                    suitInverted: !!f.suitInverted,
                    customAnchors: cand.customAnchors ? JSON.parse(JSON.stringify(cand.customAnchors)) : null,
                    customFlip: cand.customFlip ? Object.assign({}, cand.customFlip) : null,
                    rank20x24: f.rank20x24 ? round4(f.rank20x24) : null,
                    suit16x16: f.suit16x16 ? round4(f.suit16x16) : null,
                    rankFeat: f.rankFeat ? round4(f.rankFeat) : null,
                    suitFeat: f.suitFeat ? round4(f.suitFeat) : null,
                    validFeat: vRounded
                });

                await saveDatasetToDisk();
                renderCoverageMatrix();
            } else {
                setDiskBadge('Skipped Exact Duplicate ✓', true);
            }
            return true;
        } catch (err) {
            cand.saved = false;
            selectedCandIdx = curIdx;
            setDiskBadge(`Save failed: ${err && err.message ? err.message : 'network error'}`, false);
            return false;
        } finally {
            isSavingSample = false;
            renderFrozenLabelCanvas();
            renderCandidateStrip();
            renderInspector();
        }
    }

    async function deduplicateDatasetSamples() {
        const seen = new Set();
        const keep = [];
        const removedFiles = [];
        for (const sm of (dataset.samples || [])) {
            const fp = sampleFingerprint(sm.isNegative, sm.rank, sm.suit, sm.zone, sm.validFeat);
            if (seen.has(fp)) {
                if (sm.patchFile) removedFiles.push(sm.patchFile);
                continue;
            }
            seen.add(fp);
            keep.push(sm);
        }
        const removedCnt = (dataset.samples || []).length - keep.length;
        if (removedCnt === 0) {
            setDiskBadge('No Exact Duplicates Found ✓', true);
            return;
        }
        dataset.samples = keep;
        for (const pf of removedFiles) {
            fetch(`/api/scanner/${activeModelType}/patches/${encodeURIComponent(pf)}`, { method: 'DELETE' }).catch(() => {});
        }
        await saveDatasetToDisk();
        renderCoverageAndGallery();
        setDiskBadge(`Removed ${removedCnt} Duplicate(s) ✓`, true);
    }

    async function acceptAllHighConfidence() {
        let saved = 0;
        for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i];
            if (c.saved || c.isNegative) continue;
            if (RANKS.includes(c.predRank) && SUITS.includes(c.predSuit) &&
                c.predRankConf >= 0.85 && c.predSuitConf >= 0.85) {
                selectedCandIdx = i;
                c.labelRank = c.predRank;
                c.labelSuit = c.predSuit;
                await saveSelectedCandidateToDisk();
                saved++;
            }
        }
        if (saved === 0) {
            alert('No unsaved boxes had ≥85% confidence in both Rank and Suit yet.');
        }
    }

    // --- Burst Clip Recorder ---
    function toggleBurstRecording() {
        const btn = $('btnRecordBurst');
        if (burstRecording) {
            finishBurstRecording();
            return;
        }
        const dim = getSourceDimensions();
        if (!hasMediaSource() || !dim) {
            alert('Select a Live Tab / Window or Video in Tab 1 first.');
            return;
        }
        burstRecording = true;
        burstFrames = [];
        const tStart = performance.now();
        btn.textContent = 'Stop Burst (0.0s)';

        const capCv = document.createElement('canvas');
        const capCtx = capCv.getContext('2d');

        lastBurstTickMs = 0;
        burstStepFn = () => {
            const dNow = getSourceDimensions();
            if (!dNow) return;
            const elapsed = performance.now() - tStart;
            if (elapsed >= 8000 || burstFrames.length >= 85) {
                finishBurstRecording();
                return;
            }
            const gc = config.gameCrop;
            const sx = gc[0] * dNow.w, sy = gc[1] * dNow.h;
            const sw = Math.max(64, gc[2] * dNow.w), sh = Math.max(48, gc[3] * dNow.h);
            const sc = Math.min(1, 640 / sw);
            capCv.width = Math.round(sw * sc);
            capCv.height = Math.round(sh * sc);
            capCtx.drawImage(dNow.el, sx, sy, sw, sh, 0, 0, capCv.width, capCv.height);
            burstFrames.push({
                dtMs: Math.round(elapsed),
                width: capCv.width,
                height: capCv.height,
                dataUrl: capCv.toDataURL('image/jpeg', 0.85)
            });
            btn.textContent = `Stop Burst (${(elapsed / 1000).toFixed(1)}s · ${burstFrames.length}f)`;
        };
        if (!trHeartbeatWorker) {
            burstTimer = setInterval(burstStepFn, 95);
        }
    }

    function finishBurstRecording() {
        if (burstTimer) { clearInterval(burstTimer); burstTimer = null; }
        burstStepFn = null;
        burstRecording = false;
        $('btnRecordBurst').textContent = 'Record 8s Burst Clip';
        if (burstFrames.length > 0) {
            $('burstScrubber').style.display = 'flex';
            $('rngBurstFrame').max = String(burstFrames.length - 1);
            loadBurstFrameAtIndex(0);
        }
    }

    function loadBurstFrameAtIndex(idx) {
        if (idx < 0 || idx >= burstFrames.length) return;
        currentBurstIdx = idx;
        $('rngBurstFrame').value = String(idx);
        $('lblBurstFrame').textContent = `Frame ${idx + 1} / ${burstFrames.length} (${(burstFrames[idx].dtMs / 1000).toFixed(2)}s)`;
        const f = burstFrames[idx];
        const img = new Image();
        img.onload = () => {
            frozenGameCanvas.width = f.width;
            frozenGameCanvas.height = f.height;
            frozenGameCtx.drawImage(img, 0, 0);
            isFrozen = true;
            $('btnFreezeToggle').textContent = 'Resume Live Stream (Space)';
            detectCandidatesOnFrozenFrame();
        };
        img.src = f.dataUrl;
    }

    async function saveCurrentBurstToDisk() {
        if (burstFrames.length === 0) return;
        const name = prompt('Clip ID (alphanumeric/hyphens, e.g. inf_round_01):', `${activeModelType}_clip_${Date.now().toString().slice(-5)}`);
        if (!name) return;
        const cleanId = name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
        if (!cleanId) return;
        setDiskBadge('Saving clip…', false);
        const payload = {
            clipId: cleanId,
            modelType: activeModelType,
            createdAt: new Date().toISOString(),
            groundTruth: $('inpClipGroundTruth').value.trim(),
            frames: burstFrames
        };
        const r = await fetch(`/api/scanner/${activeModelType}/clips/${encodeURIComponent(cleanId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (r.ok) {
            if (!savedClipIds.includes(cleanId)) savedClipIds.push(cleanId);
            populateSavedClipsDropdown();
            $('selSavedClip').value = cleanId;
            setDiskBadge(`Clip "${cleanId}" Saved ✓`, true);
        } else {
            setDiskBadge('Clip Save Failed', false);
        }
    }

    function populateSavedClipsDropdown() {
        const sel = $('selSavedClip');
        sel.innerHTML = `<option value="">-- Current Unsaved Burst (${burstFrames.length} frames) --</option>` +
            savedClipIds.map(id => `<option value="${id}">${id}</option>`).join('');
    }

    // -----------------------------------------------------------------------
    // Tab 3: Dataset Coverage Matrix & Sample Gallery (Matrix mirrored in Tabs 1–3)
    // -----------------------------------------------------------------------
    function renderCoverageMatrix() {
        const samples = dataset.samples || [];
        const counts = {};
        for (const s of SUITS) {
            counts[s] = {};
            for (const r of RANKS) counts[s][r] = 0;
        }
        let negCount = 0;
        const rankTot = Object.fromEntries(RANKS.map(r => [r, 0]));
        const suitTot = Object.fromEntries(SUITS.map(s => [s, 0]));

        for (const sm of samples) {
            if (sm.isNegative) { negCount++; continue; }
            if (RANKS.includes(sm.rank)) rankTot[sm.rank]++;
            if (SUITS.includes(sm.suit)) suitTot[sm.suit]++;
            if (SUITS.includes(sm.suit) && RANKS.includes(sm.rank)) {
                counts[sm.suit][sm.rank]++;
            }
        }

        let html = '<thead><tr><th>Suit \\ Rank</th>' + RANKS.map(r => `<th>${r}</th>`).join('') + '<th>Suit Total</th></tr></thead><tbody>';
        for (const s of SUITS) {
            html += `<tr><th>${GLYPHS[s]} ${s}</th>`;
            for (const r of RANKS) {
                const c = counts[s][r];
                const cls = c === 0 ? 'cov-zero' : (c < 3 ? 'cov-low' : 'cov-good');
                html += `<td class="${cls}">${c}</td>`;
            }
            html += `<th>${suitTot[s]}</th></tr>`;
        }
        html += `<tr><th>Rank Total</th>` + RANKS.map(r => `<th>${rankTot[r]}</th>`).join('') + `<th>${samples.length - negCount}</th></tr>`;
        html += '</tbody>';
        document.querySelectorAll('.cov-matrix-table').forEach(tbl => { tbl.innerHTML = html; });

        const missingRanks = RANKS.filter(r => rankTot[r] === 0);
        const lowRanks = RANKS.filter(r => rankTot[r] > 0 && rankTot[r] < 3);
        const gaps = [];
        if (missingRanks.length) gaps.push(`Missing Ranks: ${missingRanks.join(', ')}`);
        if (lowRanks.length) gaps.push(`Low (<3): ${lowRanks.join(', ')}`);
        gaps.push(`Negatives: ${negCount}`);
        const gapsTxt = gaps.join(' · ');
        document.querySelectorAll('.cov-gaps-label').forEach(el => { el.textContent = gapsTxt; });
    }

    function renderCoverageAndGallery() {
        renderCoverageMatrix();

        // Populate Rank filter dropdown once
        const fltR = $('fltGalleryRank');
        if (fltR.options.length <= 1) {
            fltR.innerHTML = '<option value="">All Ranks</option>' + RANKS.map(r => `<option value="${r}">${r}</option>`).join('');
        }

        renderSampleGalleryOnly();
    }

    // --- Tab 3 Interactive Sample Inspector & Re-Crop Editor ---
    let editingSampleId = null;
    const editPatchCanvas = document.createElement('canvas');
    const editPatchCtx = editPatchCanvas.getContext('2d', { willReadFrequently: true });
    let editPatchLoaded = false;
    let editDrawMode = 'rank'; // 'rank' | 'suit'
    let editDrag = null;
    let editCustomAnchors = null;
    let editCustomFlip = null;
    let editPreviewBoxes = null;
    let editReextractedFeats = null;
    let editDeskewAngle = 0;
    let editPatchCacheBust = 0;

    function classifySavedSample(sm) {
        if (!sm || !trainedModelHydrated || !sm.rankFeat || !sm.suitFeat || !sm.validFeat) return null;
        const redRatio = (sm.validFeat && sm.validFeat.length > 259) ? sm.validFeat[259] : 0;
        const col = (sm.suit === 'H' || sm.suit === 'D')
            ? 'R'
            : ((sm.suit === 'S' || sm.suit === 'C') ? 'B' : (redRatio >= 0.35 ? 'R' : 'B'));
        const pseudoFeats = {
            color: col,
            colorConf: (redRatio >= 0.65 || redRatio <= 0.15) ? 0.92 : 0.72,
            rankBox: sm.rankBox || { x: 0, y: 0, w: 1, h: 1 },
            suitBox: sm.suitBox || { x: 0, y: 0, w: 1, h: 1 },
            rank20x24: sm.rank20x24 ? new Float32Array(sm.rank20x24) : new Float32Array(M.RANK_W * M.RANK_H),
            suit16x16: sm.suit16x16 ? new Float32Array(sm.suit16x16) : new Float32Array(M.SUIT_PIXELS),
            rankFeat: new Float32Array(sm.rankFeat),
            suitFeat: new Float32Array(sm.suitFeat),
            validFeat: new Float32Array(sm.validFeat)
        };
        return M.classifyCardFeatures(pseudoFeats, trainedModelHydrated, config, {
            ignoreValidator: true,
            keepLowConf: true,
            rawRank: true
        });
    }

    function closeSampleEditor() {
        editingSampleId = null;
        editPatchLoaded = false;
        editDrag = null;
        editCustomAnchors = null;
        editCustomFlip = null;
        editPreviewBoxes = null;
        editReextractedFeats = null;
        editDeskewAngle = 0;
        const p = $('sampleEditorPanel');
        if (p) p.style.display = 'none';
        document.querySelectorAll('#sampleGallery .sample-card.editing').forEach(el => el.classList.remove('editing'));
    }

    function renderSampleEditor() {
        const panel = $('sampleEditorPanel');
        if (!panel) return;
        const sm = editingSampleId ? (dataset.samples || []).find(x => x.id === editingSampleId) : null;
        if (!sm) {
            closeSampleEditor();
            return;
        }
        panel.style.display = 'block';
        const lbl = sm.isNegative ? 'NOT CARD' : `${sm.rank || '?'}${GLYPHS[sm.suit] || '?'}`;
        const liveOriginTag = isLiveImportedSample(sm)
            ? ` · LIVE${(sm.predRank || sm.predSuit) ? ` (Was ${sm.predRank || '?'}${GLYPHS[sm.predSuit] || sm.predSuit || ''})` : ''}${isUnreviewedLiveSample(sm) ? ' [NEW]' : ''}`
            : '';
        $('lblEditSampleMeta').textContent = `· [${sm.zone || '?'}] Current: ${lbl}${liveOriginTag}`;
        if ($('btnMarkSampleReviewed')) {
            $('btnMarkSampleReviewed').style.display = isUnreviewedLiveSample(sm) ? 'inline-block' : 'none';
        }

        const activeFeats = editReextractedFeats;
        const cv = $('cvEditPatch');
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#0c0f15';
        ctx.fillRect(0, 0, cv.width, cv.height);
        if (activeFeats && activeFeats.patchRgba && activeFeats.rw > 0 && activeFeats.rh > 0 && Math.abs(editDeskewAngle) >= 0.01) {
            const tmp = document.createElement('canvas');
            tmp.width = activeFeats.rw;
            tmp.height = activeFeats.rh;
            const tctx = tmp.getContext('2d');
            const imgD = tctx.createImageData(activeFeats.rw, activeFeats.rh);
            imgD.data.set(activeFeats.patchRgba);
            tctx.putImageData(imgD, 0, 0);
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(tmp, 0, 0, activeFeats.rw, activeFeats.rh, 4, 4, 104, 132);
        } else if (editPatchLoaded && editPatchCanvas.width > 0) {
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(editPatchCanvas, 0, 0, editPatchCanvas.width, editPatchCanvas.height, 4, 4, 104, 132);
        }
        if ($('lblEditRotDeg')) {
            const deg = Math.round((editDeskewAngle * 180) / Math.PI);
            $('lblEditRotDeg').textContent = `${deg > 0 ? '+' : ''}${deg}°`;
        }

        const boxes = activeFeats ? { rankBox: activeFeats.rankBox, suitBox: activeFeats.suitBox } : editPreviewBoxes;
        if (boxes && boxes.rankBox) {
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 1.6;
            ctx.strokeRect(4 + boxes.rankBox.x * 104, 4 + boxes.rankBox.y * 132, boxes.rankBox.w * 104, boxes.rankBox.h * 132);
        }
        if (boxes && boxes.suitBox) {
            ctx.strokeStyle = '#ffa502';
            ctx.lineWidth = 1.6;
            ctx.strokeRect(4 + boxes.suitBox.x * 104, 4 + boxes.suitBox.y * 132, boxes.suitBox.w * 104, boxes.suitBox.h * 132);
        }
        if (editDrag && editDrag.w > 0.02 && editDrag.h > 0.02) {
            ctx.strokeStyle = editDrag.target === 'suit' ? '#ffa502' : '#38bdf8';
            ctx.lineWidth = 2;
            ctx.setLineDash([3, 2]);
            ctx.strokeRect(4 + editDrag.x * 104, 4 + editDrag.y * 132, editDrag.w * 104, editDrag.h * 132);
            ctx.setLineDash([]);
        }

        const rGrid = activeFeats ? activeFeats.rank20x24 : (sm.rank20x24 ? new Float32Array(sm.rank20x24) : null);
        const sGrid = activeFeats ? activeFeats.suit16x16 : (sm.suit16x16 ? new Float32Array(sm.suit16x16) : null);
        const selSuit = $('selEditSuit').value;
        const col = (selSuit === 'H' || selSuit === 'D') ? 'R' : (activeFeats ? activeFeats.color : ((sm.suit === 'H' || sm.suit === 'D') ? 'R' : 'B'));
        drawFloatGridToCanvas(rGrid, M.RANK_W, M.RANK_H, 'cvEditRank', col);
        drawFloatGridToCanvas(sGrid, M.SUIT_N, M.SUIT_N, 'cvEditSuit', col);

        const pred = activeFeats
            ? M.classifyCardFeatures(activeFeats, trainedModelHydrated, config, { ignoreValidator: true, keepLowConf: true, rawRank: true })
            : classifySavedSample(sm);
        if (pred) {
            const pSuit = M.SUITS.includes(pred.suit) ? pred.suit : (pred.rawSuitGuess || '?');
            const pRank = pred.rank || pred.rawRankGuess || '?';
            $('lblEditSamplePred').textContent = `${pRank} (${Math.round((pred.rankConf || 0) * 100)}%) · ${GLYPHS[pSuit] || pSuit} (${Math.round((pred.pipConf || pred.suitConf || 0) * 100)}%)${activeFeats ? ' [re-extracted]' : ''}`;
        } else {
            $('lblEditSamplePred').textContent = activeFeats ? 'Re-extracted (train model to score)' : '—';
        }

        if ($('btnEditFlipRank180')) {
            const rInv = activeFeats ? !!activeFeats.rankInverted : !!(editCustomFlip && editCustomFlip.rank);
            $('btnEditFlipRank180').classList.toggle('active', rInv);
        }
        if ($('btnEditFlipSuit180')) {
            const sInv = activeFeats ? !!activeFeats.suitInverted : !!(editCustomFlip && editCustomFlip.suit);
            $('btnEditFlipSuit180').classList.toggle('active', sInv);
        }

        const isFixed = fixedSampleIds.has(sm.id);
        const fixStatus = $('lblEditFixStatus');
        const retrainBtn = $('btnEditGoRetrain');
        if (fixStatus) {
            if (isFixed && !editReextractedFeats) {
                fixStatus.textContent = '✓ Fix saved to disk! Retrain the model in Tab 4 to update validation accuracy.';
                fixStatus.style.display = 'block';
            } else {
                fixStatus.style.display = 'none';
            }
        }
        if (retrainBtn) {
            retrainBtn.style.display = (datasetDirtySinceTrain && trainedModelRaw && trainedModelRaw.trained) ? 'inline-block' : 'none';
        }
    }

    function reextractEditingSample() {
        if (!editPatchLoaded || editPatchCanvas.width < 6 || editPatchCanvas.height < 8) return;
        const sm = editingSampleId ? (dataset.samples || []).find(x => x.id === editingSampleId) : null;
        if (!sm) return;
        const w = editPatchCanvas.width, h = editPatchCanvas.height;
        const imgData = editPatchCtx.getImageData(0, 0, w, h);
        const opts = {
            config,
            modelType: activeModelType,
            zoneKey: normalizeZoneKeyForModel(sm.zone),
            deskewAngle: editDeskewAngle || 0,
            customAnchors: editCustomAnchors || null,
            forceExtract: true,
            includePatchRgba: Math.abs(editDeskewAngle) >= 0.01
        };
        if (editCustomFlip && typeof editCustomFlip.rank === 'boolean') opts.rankFlip180 = editCustomFlip.rank;
        if (editCustomFlip && typeof editCustomFlip.suit === 'boolean') opts.suitFlip180 = editCustomFlip.suit;
        const feats = M.extractCardFeatures(imgData.data, w, h, { x: 0, y: 0, w, h }, opts);
        if (feats) {
            editReextractedFeats = feats;
        }
        renderSampleEditor();
    }

    function openSampleEditor(sid) {
        const sm = (dataset.samples || []).find(x => x.id === sid);
        if (!sm) return;
        editingSampleId = sid;
        editPatchLoaded = false;
        editDrag = null;
        editCustomAnchors = sm.customAnchors ? JSON.parse(JSON.stringify(sm.customAnchors)) : null;
        editCustomFlip = sm.customFlip ? Object.assign({}, sm.customFlip) : (
            (typeof sm.rankInverted === 'boolean' || typeof sm.suitInverted === 'boolean')
                ? { rank: sm.rankInverted, suit: sm.suitInverted }
                : null
        );
        editPreviewBoxes = (sm.rankBox || sm.suitBox)
            ? { rankBox: sm.rankBox ? Object.assign({}, sm.rankBox) : null, suitBox: sm.suitBox ? Object.assign({}, sm.suitBox) : null }
            : null;
        editReextractedFeats = null;
        editDeskewAngle = 0;

        const rSel = $('selEditRank');
        if (rSel && rSel.options.length === 0) {
            rSel.innerHTML = '<option value="">-</option>' + RANKS.map(r => `<option value="${r}">${r}</option>`).join('');
        }
        if (rSel) rSel.value = sm.isNegative ? '' : (sm.rank || '');
        if ($('selEditSuit')) $('selEditSuit').value = sm.isNegative ? '' : (sm.suit || '');
        if ($('chkEditNegative')) $('chkEditNegative').checked = !!sm.isNegative;

        document.querySelectorAll('#sampleGallery .sample-card').forEach(el => {
            el.classList.toggle('editing', el.dataset.sid === sid);
        });
        renderSampleEditor();
        const panel = $('sampleEditorPanel');
        if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

        if (sm.patchFile) {
            const img = new Image();
            img.onload = () => {
                if (editingSampleId !== sid) return;
                editPatchCanvas.width = img.naturalWidth || img.width;
                editPatchCanvas.height = img.naturalHeight || img.height;
                editPatchCtx.clearRect(0, 0, editPatchCanvas.width, editPatchCanvas.height);
                editPatchCtx.drawImage(img, 0, 0);
                editPatchLoaded = true;
                // Only fall back to auto-detection preview if this sample doesn't already have saved sub-boxes
                if (!editPreviewBoxes) {
                    const w = editPatchCanvas.width, h = editPatchCanvas.height;
                    const imgData = editPatchCtx.getImageData(0, 0, w, h);
                    const pf = M.extractCardFeatures(imgData.data, w, h, { x: 0, y: 0, w, h }, {
                        config,
                        modelType: activeModelType,
                        zoneKey: normalizeZoneKeyForModel(sm.zone),
                        customAnchors: editCustomAnchors || null,
                        forceExtract: true
                    });
                    if (pf) editPreviewBoxes = { rankBox: pf.rankBox, suitBox: pf.suitBox };
                }
                renderSampleEditor();
            };
            const bust = editPatchCacheBust ? `?t=${editPatchCacheBust}` : '';
            img.src = `/api/scanner/${activeModelType}/patches/${encodeURIComponent(sm.patchFile)}${bust}`;
        }
    }

    function renderSampleGalleryOnly() {
        const mode = $('fltGalleryMode').value;
        const rFlt = $('fltGalleryRank').value;
        const sFlt = $('fltGallerySuit').value;
        const errSet = new Set((trainedModelRaw && trainedModelRaw.metrics && trainedModelRaw.metrics.misclassifiedIds) || []);

        const filtered = (dataset.samples || []).filter(sm => {
            if (mode === 'live_new' && !isUnreviewedLiveSample(sm) && !(isLiveImportedSample(sm) && fixedSampleIds.has(sm.id))) return false;
            if (mode === 'live_all' && !isLiveImportedSample(sm)) return false;
            if (mode === 'errors' && !errSet.has(sm.id) && !fixedSampleIds.has(sm.id)) return false;
            if (mode === 'neg' && !sm.isNegative) return false;
            if (mode === 'pos' && sm.isNegative) return false;
            if (rFlt && sm.rank !== rFlt) return false;
            if (sFlt && sm.suit !== sFlt) return false;
            return true;
        }).slice().reverse();
        // Float unreviewed new live-session imports to the top so they are immediately visible!
        filtered.sort((a, b) => (isUnreviewedLiveSample(b) ? 1 : 0) - (isUnreviewedLiveSample(a) ? 1 : 0));

        if ($('btnFilterNewLive')) {
            $('btnFilterNewLive').style.display = mode === 'live_new' ? 'none' : 'inline-block';
        }

        const gal = $('sampleGallery');
        if (filtered.length === 0) {
            gal.innerHTML = mode === 'live_new'
                ? '<span class="scanner-empty-hint">All imported live-session samples have been reviewed ✓</span>'
                : '<span class="scanner-empty-hint">No matching samples in dataset.</span>';
            return;
        }

        gal.innerHTML = filtered.slice(0, 160).map(sm => {
            const isFixed = fixedSampleIds.has(sm.id);
            const isLive = isLiveImportedSample(sm);
            const isLiveNew = isUnreviewedLiveSample(sm) && !isFixed;
            const isErr = errSet.has(sm.id) && !isFixed;
            const isEd = sm.id === editingSampleId;
            const bust = editPatchCacheBust ? `?t=${editPatchCacheBust}` : '';
            const imgUrl = sm.patchFile ? `/api/scanner/${activeModelType}/patches/${encodeURIComponent(sm.patchFile)}${bust}` : '';
            const rankOpts = '<option value="">-</option>' + RANKS.map(r => `<option value="${r}" ${sm.rank === r ? 'selected' : ''}>${r}</option>`).join('');
            const suitOpts = '<option value="">-</option>' + SUITS.map(s => `<option value="${s}" ${sm.suit === s ? 'selected' : ''}>${GLYPHS[s]}</option>`).join('');
            let statusBadgeHtml = '';
            if (isFixed) {
                statusBadgeHtml = '<div class="sample-fixed-badge">Fixed ✓ — Retrain</div>';
            } else if (isLiveNew) {
                const wasStr = (sm.predRank || sm.predSuit)
                    ? ` · Was ${sm.predRank || '?'}${GLYPHS[sm.predSuit] || sm.predSuit || ''}`
                    : ' · CHECK';
                statusBadgeHtml = `<div class="sample-live-badge">NEW LIVE${wasStr}</div>`;
            } else if (isErr && trainedModelHydrated) {
                const pr = classifySavedSample(sm);
                if (pr) {
                    const ps = M.SUITS.includes(pr.suit) ? pr.suit : (pr.rawSuitGuess || '?');
                    const pRank = pr.rank || pr.rawRankGuess || '?';
                    statusBadgeHtml = `<div class="sample-err-pred">Pred: ${pRank}${GLYPHS[ps] || ps}</div>`;
                }
            }
            const stateCls = isFixed ? 'is-fixed' : (isLiveNew ? 'is-live-new' : (isErr ? 'is-err' : ''));
            const livePill = isLive ? '<span class="sample-live-tag">LIVE</span>' : '';
            const okBtn = isLiveNew ? '<button type="button" class="sm-ok-btn" title="Mark this imported live sample as reviewed">✓ OK</button>' : '';
            return `<div class="sample-card ${stateCls} ${sm.isNegative ? 'is-neg' : ''} ${isEd ? 'editing' : ''}" data-sid="${sm.id}">
                <div class="sample-thumb-wrap" title="Click to inspect Rank/Suit crops, re-crop, or fix label">
                    ${imgUrl ? `<img src="${imgUrl}" alt="">` : '<span>patch</span>'}
                </div>
                <div class="sample-meta-row">
                    ${sm.isNegative
                        ? '<strong style="color:var(--orange);">NOT CARD</strong>'
                        : `<select class="sm-sel-rank">${rankOpts}</select><select class="sm-sel-suit">${suitOpts}</select>`}
                    <button type="button" class="st-del sm-del-btn" title="Delete sample">✕</button>
                </div>
                ${statusBadgeHtml}
                <div style="color:var(--muted); font-size:0.66rem;">${livePill}${sm.zone || ''} · <a href="#" class="sm-edit-link" style="color:var(--accent); text-decoration:none;">Inspect/Fix</a>${okBtn}</div>
            </div>`;
        }).join('');

        gal.querySelectorAll('.sample-card').forEach(cardEl => {
            const sid = cardEl.dataset.sid;
            const sm = dataset.samples.find(x => x.id === sid);
            if (!sm) return;
            const thumb = cardEl.querySelector('.sample-thumb-wrap');
            const editLink = cardEl.querySelector('.sm-edit-link');
            const okBtn = cardEl.querySelector('.sm-ok-btn');
            const rSel = cardEl.querySelector('.sm-sel-rank');
            const sSel = cardEl.querySelector('.sm-sel-suit');
            const delBtn = cardEl.querySelector('.sm-del-btn');
            if (thumb) {
                thumb.addEventListener('click', () => openSampleEditor(sid));
            }
            if (editLink) {
                editLink.addEventListener('click', (e) => {
                    e.preventDefault();
                    openSampleEditor(sid);
                });
            }
            if (okBtn) {
                okBtn.addEventListener('click', async () => {
                    sm.needsReview = false;
                    sm.reviewed = true;
                    await saveDatasetToDisk();
                    renderCoverageAndGallery();
                    if (editingSampleId === sid) renderSampleEditor();
                });
            }
            if (rSel) {
                rSel.addEventListener('change', async () => {
                    sm.rank = rSel.value;
                    sm.needsReview = false;
                    sm.reviewed = true;
                    fixedSampleIds.add(sid);
                    await saveDatasetToDisk();
                    renderCoverageAndGallery();
                    if (editingSampleId === sid) openSampleEditor(sid);
                });
            }
            if (sSel) {
                sSel.addEventListener('change', async () => {
                    sm.suit = sSel.value;
                    sm.needsReview = false;
                    sm.reviewed = true;
                    fixedSampleIds.add(sid);
                    await saveDatasetToDisk();
                    renderCoverageAndGallery();
                    if (editingSampleId === sid) openSampleEditor(sid);
                });
            }
            if (delBtn) {
                delBtn.addEventListener('click', async () => {
                    if (editingSampleId === sid) closeSampleEditor();
                    fixedSampleIds.delete(sid);
                    dataset.samples = dataset.samples.filter(x => x.id !== sid);
                    if (sm.patchFile) {
                        fetch(`/api/scanner/${activeModelType}/patches/${encodeURIComponent(sm.patchFile)}`, { method: 'DELETE' }).catch(() => {});
                    }
                    await saveDatasetToDisk();
                    renderCoverageAndGallery();
                });
            }
        });
    }

    // -----------------------------------------------------------------------
    // Tab 4: Web Worker Training, Confusion Matrices & Clip Replay Benchmark
    // -----------------------------------------------------------------------
    function runModelTraining() {
        const samples = dataset.samples || [];
        const pos = samples.filter(s => !s.isNegative && (s.rank || s.suit));
        if (pos.length < 2) {
            alert('Please label at least a few card samples in Tab 2 before training.');
            return;
        }

        if (trainWorker) { trainWorker.terminate(); trainWorker = null; }
        trainWorker = new Worker('scanner_trainer_worker.js?v=76');
        $('btnRunTraining').disabled = true;
        $('btnPublishModel').disabled = true;
        $('trainProgFill').style.width = '3%';
        $('lblTrainStatus').textContent = 'Starting Web Worker training…';

        trainWorker.onmessage = (e) => {
            const msg = e.data || {};
            if (msg.type === 'progress') {
                $('trainProgFill').style.width = `${msg.pct || 0}%`;
                const epTxt = msg.epoch ? ` (epoch ${msg.epoch}/${msg.totalEpochs} · loss ${msg.loss.toFixed(4)})` : '';
                $('lblTrainStatus').textContent = `Training ${msg.stage} head… ${msg.pct}%${epTxt}`;
            } else if (msg.type === 'done') {
                $('btnRunTraining').disabled = false;
                $('trainProgFill').style.width = '100%';
                pendingPublishModel = msg.model;
                trainedModelRaw = msg.model;
                trainedModelHydrated = M.hydrateModel(msg.model);
                fixedSampleIds.clear();
                datasetDirtySinceTrain = false;
                $('btnPublishModel').disabled = false;
                $('lblTrainStatus').textContent = `Training completed in ${((msg.model.trainDurationMs || 0) / 1000).toFixed(2)}s! Click "Save & Publish to Dashboard" to persist.`;
                renderTrainMetrics(msg.model);
                updateStatusStrip();
                renderCoverageAndGallery();
                if (editingSampleId) renderSampleEditor();
                if (isFrozen) rescoreFrozenCandidates();
                if (activeTab === 'capture') renderCaptureCanvas();
            } else if (msg.type === 'error') {
                $('btnRunTraining').disabled = false;
                $('lblTrainStatus').textContent = `Error: ${msg.message}`;
            }
        };

        trainWorker.postMessage({
            type: 'train',
            samples,
            options: {
                modelType: activeModelType,
                preset: $('selTrainPreset').value || 'balanced'
            }
        });
    }

    async function publishTrainedModel() {
        const mod = pendingPublishModel || trainedModelRaw;
        if (!mod || !mod.trained) return;
        setDiskBadge('Publishing model…', false);
        const r = await fetch(`/api/scanner/${activeModelType}/model`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(mod)
        });
        if (r.ok) {
            trainedModelRaw = mod;
            trainedModelHydrated = M.hydrateModel(mod);
            pendingPublishModel = null;
            setDiskBadge('Model Published on Disk ✓', true);
            $('lblTrainStatus').textContent = `Saved to data/scanner/${activeModelType}/model.json & hot-reloaded in Dashboard!`;
            if (isFrozen) rescoreFrozenCandidates();
            if (activeTab === 'capture') renderCaptureCanvas();
            if (broadcastChan) broadcastChan.postMessage({ modelType: activeModelType, kind: 'model' });
        } else {
            setDiskBadge('Model Save Failed', false);
        }
    }

    function renderTrainMetrics(mod) {
        const fmtM = (v) => (v === null || v === undefined) ? '—' : `${(v * 100).toFixed(1)}%`;
        const m = (mod && mod.metrics) || {};
        $('metRankAcc').textContent = fmtM(m.rankValAcc);
        $('metSuitAcc').textContent = fmtM(m.suitValAcc);
        $('metValidAcc').textContent = fmtM(m.validAcc);

        // Loss chart
        const cv = $('cvLossChart');
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#0c0f15';
        ctx.fillRect(0, 0, cv.width, cv.height);
        const hist = (mod && mod.history) || {};
        const series = [
            { arr: hist.rankLoss || [], col: '#38bdf8', name: 'Rank' },
            { arr: hist.suitLoss || [], col: '#00e676', name: 'Suit' },
            { arr: hist.validLoss || [], col: '#ffa502', name: 'Validator' }
        ];
        let maxLoss = 0.5;
        for (const s of series) for (const v of s.arr) if (v > maxLoss) maxLoss = v;
        const pad = 22, pw = cv.width - pad * 2, ph = cv.height - pad * 2;
        series.forEach((s, si) => {
            if (s.arr.length < 2) return;
            ctx.strokeStyle = s.col;
            ctx.lineWidth = 2;
            ctx.beginPath();
            for (let i = 0; i < s.arr.length; i++) {
                const x = pad + (i / (s.arr.length - 1)) * pw;
                const y = pad + ph - (s.arr[i] / maxLoss) * ph;
                if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.stroke();
            ctx.fillStyle = s.col;
            ctx.font = '11px monospace';
            ctx.fillText(s.name, pad + si * 90, 14);
        });

        // Rank Confusion Matrix
        if (Array.isArray(m.rankConfusion) && m.rankConfusion.length === 13) {
            let h = '<thead><tr><th>T\\P</th>' + RANKS.map(r => `<th>${r}</th>`).join('') + '</tr></thead><tbody>';
            for (let r = 0; r < 13; r++) {
                h += `<tr><th>${RANKS[r]}</th>`;
                for (let c = 0; c < 13; c++) {
                    const v = m.rankConfusion[r][c];
                    const cls = v > 0 ? (r === c ? 'cm-diag' : 'cm-err') : '';
                    h += `<td class="${cls}" data-true-rank="${RANKS[r]}">${v || '·'}</td>`;
                }
                h += '</tr>';
            }
            h += '</tbody>';
            $('tblRankConf').innerHTML = h;
            $('tblRankConf').querySelectorAll('.cm-err').forEach(td => {
                td.addEventListener('click', () => {
                    $('fltGalleryMode').value = 'errors';
                    $('fltGalleryRank').value = td.dataset.trueRank || '';
                    $('fltGallerySuit').value = '';
                    switchTab('dataset');
                    renderSampleGalleryOnly();
                });
            });
        } else {
            $('tblRankConf').innerHTML = '<tr><td>Train model to view 13×13 Rank Confusion Matrix.</td></tr>';
        }

        // Suit Confusion Matrix
        if (Array.isArray(m.suitConfusion) && m.suitConfusion.length === 4) {
            let h = '<thead><tr><th>T\\P</th>' + SUITS.map(s => `<th>${GLYPHS[s]}</th>`).join('') + '</tr></thead><tbody>';
            for (let r = 0; r < 4; r++) {
                h += `<tr><th>${GLYPHS[SUITS[r]]}</th>`;
                for (let c = 0; c < 4; c++) {
                    const v = m.suitConfusion[r][c];
                    const cls = v > 0 ? (r === c ? 'cm-diag' : 'cm-err') : '';
                    h += `<td class="${cls}" data-true-suit="${SUITS[r]}">${v || '·'}</td>`;
                }
                h += '</tr>';
            }
            h += '</tbody>';
            $('tblSuitConf').innerHTML = h;
            $('tblSuitConf').querySelectorAll('.cm-err').forEach(td => {
                td.addEventListener('click', () => {
                    $('fltGalleryMode').value = 'errors';
                    $('fltGalleryRank').value = '';
                    $('fltGallerySuit').value = td.dataset.trueSuit || '';
                    switchTab('dataset');
                    renderSampleGalleryOnly();
                });
            });
        } else {
            $('tblSuitConf').innerHTML = '<tr><td>Train model to view 4×4 Suit Confusion Matrix.</td></tr>';
        }
    }

    function parseCardList(str) {
        if (!str) return [];
        const tokens = str.trim().split(/[\s,;]+/).filter(Boolean);
        const symMap = { '♠': 'S', '♣': 'C', '♥': 'H', '♦': 'D', 's': 'S', 'c': 'C', 'h': 'H', 'd': 'D', 'S': 'S', 'C': 'C', 'H': 'H', 'D': 'D' };
        const out = [];
        for (const tok of tokens) {
            const m = tok.match(/^(10|[2-9AJQKajqkTt])([♠♣♥♦sScChHdD])?$/);
            if (!m) continue;
            let r = m[1].toUpperCase();
            if (r === 'T') r = '10';
            const s = m[2] ? (symMap[m[2]] || '') : '';
            out.push({ rank: r, suit: s });
        }
        return out;
    }

    async function runDeterministicClipBenchmark() {
        const selId = $('selSavedClip').value;
        let frames = burstFrames;
        if (selId) {
            const r = await fetch(`/api/scanner/${activeModelType}/clips/${encodeURIComponent(selId)}`, { cache: 'no-store' });
            if (r.ok) {
                const clip = await r.json();
                frames = clip.frames || [];
                if (!$('inpClipGroundTruth').value.trim() && clip.groundTruth) {
                    $('inpClipGroundTruth').value = clip.groundTruth;
                }
            }
        }
        if (!frames || frames.length === 0) {
            $('benchReport').textContent = 'No frames available. Record an 8s Burst Clip in Tab 2 or select a saved clip.';
            return;
        }

        $('benchReport').textContent = `Replaying ${frames.length} frames…`;
        const gt = parseCardList($('inpClipGroundTruth').value);

        const simCv = document.createElement('canvas');
        const simCtx = simCv.getContext('2d', { willReadFrequently: true });
        const zCv = document.createElement('canvas');
        const zCtx = zCv.getContext('2d', { willReadFrequently: true });

        // Decode clip frames once so Built-in vs ONNX A/B comparison replays identical bitmaps
        const decodedImgs = [];
        for (let fi = 0; fi < frames.length; fi++) {
            const fr = frames[fi];
            const img = new Image();
            await new Promise(res => { img.onload = res; img.onerror = res; img.src = fr.dataUrl; });
            decodedImgs.push({ img, fr });
        }

        const runOneBackend = async (backendMode) => {
            const runCfg = Object.assign({}, config, { visionBackend: backendMode });
            const infTr = M.createInfiniteSlotTracker(() => runCfg, () => trainedModelHydrated);
            const clsTr = M.createClassicSeatTracker(() => runCfg, () => trainedModelHydrated);
            const useOnnx = (activeModelType === 'classic' && backendMode !== 'builtin' && trOnnxClient && trOnnxClient.getStatus().ready);
            const emittedLog = [];
            let computeMsTotal = 0;

            for (let fi = 0; fi < decodedImgs.length; fi++) {
                const { img, fr } = decodedImgs[fi];
                simCv.width = fr.width; simCv.height = fr.height;
                simCtx.drawImage(img, 0, 0);

                const t0 = performance.now();
                const nowMs = fr.dtMs ?? (fi * 95);
                const extractZ = (z, maxD) => {
                    const sx = Math.round(z[0] * simCv.width), sy = Math.round(z[1] * simCv.height);
                    const sw = Math.max(16, Math.round(z[2] * simCv.width)), sh = Math.max(16, Math.round(z[3] * simCv.height));
                    const sc = maxD && Math.max(sw, sh) > maxD ? (maxD / Math.max(sw, sh)) : 1;
                    zCv.width = Math.max(16, Math.round(sw * sc));
                    zCv.height = Math.max(16, Math.round(sh * sc));
                    zCtx.drawImage(simCv, sx, sy, sw, sh, 0, 0, zCv.width, zCv.height);
                    return {
                        rgba: zCtx.getImageData(0, 0, zCv.width, zCv.height).data,
                        w: zCv.width, h: zCv.height,
                        refW: simCv.width * sc, refH: simCv.height * sc
                    };
                };

                if (activeModelType === 'infinite') {
                    if (runCfg.pauseHoleOnBets !== false && runCfg.zones.bets) {
                        const bz = extractZ(runCfg.zones.bets, 360);
                        infTr.stepBettingPhase(bz.rgba, bz.w, bz.h, nowMs, {});
                    }
                    if (runCfg.monitorHole !== false && runCfg.zones.hole) {
                        const hz = extractZ(runCfg.zones.hole, 140);
                        for (const c of infTr.stepHole(hz.rgba, hz.w, hz.h, nowMs, {})) {
                            emittedLog.push({ frame: fi + 1, dtMs: nowMs, zone: 'hole', rank: c.rank, suit: c.suit });
                        }
                    }
                    for (const zk of ['dealer', 'player']) {
                        if (!runCfg.zones[zk]) continue;
                        const oz = extractZ(runCfg.zones[zk], 340);
                        const res = infTr.stepOverlayZone(zk, oz.rgba, oz.w, oz.h, oz.refW, oz.refH, nowMs, {});
                        for (const c of res.emitted) {
                            emittedLog.push({ frame: fi + 1, dtMs: nowMs, zone: zk, rank: c.rank, suit: c.suit });
                        }
                    }
                } else {
                    for (const zk of ['dealerFelt', 'playerArc']) {
                        if (!runCfg.zones[zk]) continue;
                        const cz = extractZ(runCfg.zones[zk], zk === 'playerArc' ? 640 : 280);
                        if (useOnnx) {
                            const gate = clsTr.shouldRunDetector(zk, cz.rgba, cz.w, cz.h, nowMs);
                            if (gate.run) {
                                const oRes = await trOnnxClient.detectClassicZone(
                                    cz.rgba, cz.w, cz.h, cz.refW, cz.refH, trainedModelHydrated, runCfg,
                                    { isDealerFelt: zk === 'dealerFelt', visionBackend: backendMode, dropIfBusy: false }
                                );
                                if (oRes && oRes.ok) {
                                    const res = clsTr.stepZoneWithDetections(zk, cz.rgba, cz.w, cz.h, oRes.cards || [], nowMs, { solidCount: gate.solidCount });
                                    for (const c of res.emitted) {
                                        emittedLog.push({ frame: fi + 1, dtMs: nowMs, zone: zk, rank: c.rank, suit: c.suit });
                                    }
                                }
                            }
                        } else {
                            const res = clsTr.stepZone(zk, cz.rgba, cz.w, cz.h, cz.refW, cz.refH, nowMs, {});
                            for (const c of res.emitted) {
                                emittedLog.push({ frame: fi + 1, dtMs: nowMs, zone: zk, rank: c.rank, suit: c.suit });
                            }
                        }
                    }
                }
                computeMsTotal += (performance.now() - t0);
            }

            const avgMs = computeMsTotal / Math.max(1, frames.length);
            const emittedStr = emittedLog.map(e => `${e.rank || '?'}${GLYPHS[e.suit] || e.suit}@f${e.frame}`).join('  ') || '(none)';
            const gtUsed = new Array(gt.length).fill(false);
            let exactMatches = 0, duplicates = 0, ghosts = 0;
            const dupFrames = [];
            for (let i = 0; i < emittedLog.length; i++) {
                const e = emittedLog[i];
                let matchedIdx = -1;
                for (let g = 0; g < gt.length; g++) {
                    if (gtUsed[g]) continue;
                    const rOk = !gt[g].rank || e.rank === gt[g].rank;
                    const sOk = !gt[g].suit || e.suit === gt[g].suit;
                    if (rOk && sOk) { matchedIdx = g; break; }
                }
                if (matchedIdx >= 0) { gtUsed[matchedIdx] = true; exactMatches++; continue; }
                const isDup = emittedLog.slice(0, i).some(prev =>
                    prev.zone === e.zone && prev.suit === e.suit && (prev.rank === e.rank || !e.rank)
                );
                if (isDup) {
                    duplicates++;
                    dupFrames.push(`f${e.frame}(${e.rank || '?'}${GLYPHS[e.suit] || e.suit})`);
                } else if (gt.length > 0) {
                    ghosts++;
                }
            }
            const missed = gt.length > 0 ? gtUsed.filter(u => !u).length : 0;
            const title = activeModelType === 'infinite'
                ? 'Infinite'
                : (useOnnx ? `${backendMode.toUpperCase()} (${(trOnnxClient.getStatus().provider || 'wasm').toUpperCase()})` : 'Built-in CV+MLP');
            return `<div style="margin-bottom:8px; padding-bottom:6px; border-bottom:1px solid rgba(255,255,255,0.08);">` +
                `<div><strong>[${title}]</strong> · <strong>Frames:</strong> ${frames.length} · <strong>Speed:</strong> <span style="color:var(--green);">${avgMs.toFixed(2)} ms/frame</span></div>` +
                `<div><strong>Emitted (${emittedLog.length}):</strong> ${emittedStr}</div>` +
                (gt.length > 0
                    ? `<div><strong>Exact Rank+Suit Matches:</strong> ${exactMatches}/${gt.length} · <strong>Missed:</strong> ${missed} · <strong>False Positives:</strong> ${ghosts}</div>`
                    : `<div style="color:var(--muted);">Tip: Enter expected Ground-Truth cards above for exact recall/precision scoring.</div>`) +
                `<div><strong>Duplicates Detected:</strong> <span style="color:${duplicates === 0 ? 'var(--green)' : 'var(--red)'}; font-weight:700;">${duplicates}</span> ${dupFrames.length ? `[${dupFrames.join(', ')}]` : '✓ Zero Duplicates'}</div>` +
                `</div>`;
        };

        const benchSel = (activeModelType === 'classic' && $('selBenchBackend')) ? $('selBenchBackend').value : 'active';
        let html = '';
        if (activeModelType === 'classic' && benchSel === 'compare') {
            if (trOnnxClient && trOnnxClient.getStatus().hasOnnx && !trOnnxClient.getStatus().ready) {
                await refreshClassicOnnxState(true);
            }
            html += await runOneBackend('builtin');
            const onnxTarget = (config.visionBackend && config.visionBackend !== 'builtin') ? config.visionBackend : 'onnx-52';
            if (trOnnxClient && trOnnxClient.getStatus().ready) {
                html += await runOneBackend(onnxTarget);
            } else {
                html += `<div style="color:var(--muted);">Upload a Classic 7 <code>.onnx</code> model in Tab 1 to enable side-by-side ONNX comparison.</div>`;
            }
        } else {
            const targetMode = (activeModelType === 'classic' && benchSel !== 'active')
                ? benchSel
                : (config.visionBackend || 'builtin');
            if (activeModelType === 'classic' && targetMode !== 'builtin' && trOnnxClient && trOnnxClient.getStatus().hasOnnx && !trOnnxClient.getStatus().ready) {
                await refreshClassicOnnxState(true);
            }
            html = await runOneBackend(targetMode);
        }
        $('benchReport').innerHTML = html;
    }

    // -----------------------------------------------------------------------
    // UI Wiring & Interactive Canvas Dragging
    // -----------------------------------------------------------------------
    function switchTab(tab) {
        activeTab = tab;
        document.querySelectorAll('.tr-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
        document.querySelectorAll('.tr-pane').forEach(p => p.classList.toggle('active', p.id === `pane-${tab}`));
        if (tab === 'dataset') renderCoverageAndGallery();
        if (tab === 'capture') renderCaptureCanvas();
        if (tab === 'label' && isFrozen) {
            renderFrozenLabelCanvas();
            renderInspector();
        }
    }

    function bindAllEvents() {
        // Model Switcher
        document.querySelectorAll('.model-sw-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const next = btn.dataset.model === 'classic' ? 'classic' : 'infinite';
                if (next === activeModelType) return;
                activeModelType = next;
                localStorage.setItem('bj_trainer_model', next);
                document.querySelectorAll('.model-sw-btn').forEach(b => b.classList.toggle('active', b.dataset.model === next));
                unfreezeFrame();
                burstFrames = [];
                $('burstScrubber').style.display = 'none';
                loadModelStateFromDisk(next);
            });
        });
        document.querySelectorAll('.model-sw-btn').forEach(b => b.classList.toggle('active', b.dataset.model === activeModelType));

        // Tabs
        document.querySelectorAll('.tr-tab-btn').forEach(btn => {
            btn.addEventListener('click', () => switchTab(btn.dataset.tab));
        });

        // Inbox
        $('btnImportInbox').addEventListener('click', importInboxItems);
        $('btnClearInbox').addEventListener('click', async () => {
            await fetch(`/api/scanner/${activeModelType}/inbox`, { method: 'DELETE' });
            inboxItems = [];
            renderInboxBanner();
        });

        // Export / Import Backup Bundle
        $('btnExportBundle').addEventListener('click', () => {
            const bundle = {
                bundleVersion: 2,
                exportedAt: new Date().toISOString(),
                modelType: activeModelType,
                config,
                dataset,
                model: trainedModelRaw
            };
            const blob = new Blob([JSON.stringify(bundle)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `scanner_${activeModelType}_backup_${new Date().toISOString().slice(0, 10)}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        });
        $('btnImportBundle').addEventListener('click', () => $('inpImportBundle').click());
        $('inpImportBundle').addEventListener('change', async () => {
            const f = $('inpImportBundle').files && $('inpImportBundle').files[0];
            if (!f) return;
            try {
                const txt = await f.text();
                const bundle = JSON.parse(txt);
                if (bundle.config) { config = M.mergeConfig(activeModelType, bundle.config); await saveConfigToDisk(); }
                if (bundle.dataset && Array.isArray(bundle.dataset.samples)) { dataset = bundle.dataset; await saveDatasetToDisk(); }
                if (bundle.model && bundle.model.trained) {
                    trainedModelRaw = bundle.model;
                    trainedModelHydrated = M.hydrateModel(bundle.model);
                    await publishTrainedModel();
                }
                await loadModelStateFromDisk(activeModelType);
            } catch (err) {
                alert('Invalid backup JSON file: ' + err.message);
            }
            $('inpImportBundle').value = '';
        });

        // Tab 1 Controls & Live Monitor User-Gesture Playback
        $('btnTrCapture').addEventListener('click', startLiveCapture);
        if ($('btnTrPlayGesture')) {
            $('btnTrPlayGesture').addEventListener('click', async () => {
                await resumeStreamFromUserGesture();
            });
        }
        if ($('btnTrPauseGesture')) {
            $('btnTrPauseGesture').addEventListener('click', async () => {
                if (!videoEl) return;
                if (videoEl.paused) {
                    await resumeStreamFromUserGesture();
                } else {
                    try { videoEl.pause(); } catch (_) {}
                    await new Promise(r => setTimeout(r, 80));
                    await resumeStreamFromUserGesture();
                }
            });
        }
        $('btnTrLoadMedia').addEventListener('click', () => $('inpTrMedia').click());
        $('inpTrMedia').addEventListener('change', () => {
            const f = $('inpTrMedia').files && $('inpTrMedia').files[0];
            if (f) startLocalMedia(f);
            $('inpTrMedia').value = '';
        });
        $('btnTrStopCapture').addEventListener('click', stopSource);
        $('btnTrStepCrop').addEventListener('click', () => {
            calibStep = 'crop';
            $('btnTrStepCrop').classList.add('active');
            $('btnTrStepZones').classList.remove('active');
            renderCaptureCanvas();
        });
        $('btnTrStepZones').addEventListener('click', () => {
            calibStep = 'zones';
            $('btnTrStepZones').classList.add('active');
            $('btnTrStepCrop').classList.remove('active');
            renderCaptureCanvas();
        });
        $('btnTrFullCrop').addEventListener('click', () => {
            config.gameCrop = [0, 0, 1, 1];
            calibStep = 'zones';
            $('btnTrStepZones').classList.add('active');
            $('btnTrStepCrop').classList.remove('active');
            markConfigDirty();
            renderCaptureCanvas();
        });
        $('btnTrSnap169').addEventListener('click', () => {
            const dim = getSourceDimensions();
            if (!dim) return;
            const gc = config.gameCrop;
            let px = gc[0] * dim.w, py = gc[1] * dim.h, pw = gc[2] * dim.w, ph = gc[3] * dim.h;
            const cx = px + pw * 0.5, cy = py + ph * 0.5;
            let tw = pw, th = tw * (9 / 16);
            if (th > dim.h) { th = dim.h; tw = th * (16 / 9); }
            if (tw > dim.w) { tw = dim.w; th = tw * (9 / 16); }
            config.gameCrop = [
                Math.max(0, Math.min(dim.w - tw, cx - tw * 0.5)) / dim.w,
                Math.max(0, Math.min(dim.h - th, cy - th * 0.5)) / dim.h,
                tw / dim.w, th / dim.h
            ];
            markConfigDirty();
            renderCaptureCanvas();
        });
        $('btnTrAutoCrop').addEventListener('click', () => {
            const dim = getSourceDimensions();
            if (!dim) return;
            const sw = 320, sh = Math.max(120, Math.round((dim.h / dim.w) * 320));
            workCanvas.width = sw; workCanvas.height = sh;
            workCtx.drawImage(dim.el, 0, 0, dim.w, dim.h, 0, 0, sw, sh);
            const rgba = workCtx.getImageData(0, 0, sw, sh).data;
            const rich = new Uint8Array(sw * sh);
            for (let y = 1; y < sh - 1; y++) {
                for (let x = 1; x < sw - 1; x++) {
                    const p = y * sw + x, i = p * 4;
                    const lum = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
                    const chr = Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) - Math.min(rgba[i], rgba[i + 1], rgba[i + 2]);
                    if (lum >= 8 && lum <= 236 && chr >= 10) rich[p] = 1;
                }
            }
            let x0 = sw, x1 = 0, y0 = sh, y1 = 0;
            for (let y = 0; y < sh; y++) {
                let rowCnt = 0;
                for (let x = 0; x < sw; x++) if (rich[y * sw + x]) rowCnt++;
                if (rowCnt > sw * 0.15) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
            }
            for (let x = 0; x < sw; x++) {
                let colCnt = 0;
                for (let y = y0; y <= y1; y++) if (rich[y * sw + x]) colCnt++;
                if (colCnt > Math.max(1, y1 - y0) * 0.14) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
            }
            if (x1 - x0 > sw * 0.25 && y1 - y0 > sh * 0.22) {
                config.gameCrop = [x0 / sw, y0 / sh, (x1 - x0 + 1) / sw, (y1 - y0 + 1) / sh];
                calibStep = 'zones';
                $('btnTrStepZones').classList.add('active');
                $('btnTrStepCrop').classList.remove('active');
                markConfigDirty();
                renderCaptureCanvas();
            }
        });
        $('btnTrResetZones').addEventListener('click', () => {
            const src = getActiveProfile() ? repoDefaultConfig : M.createDefaultConfig(activeModelType);
            config.zones = deepClone(src.zones);
            markConfigDirty();
            renderCaptureCanvas();
        });
        $('btnTrEmptyFelt').addEventListener('click', () => {
            const dim = getSourceDimensions();
            if (!dim) return;
            const gc = config.gameCrop;
            for (const zk of ['dealerFelt', 'playerArc']) {
                const z = config.zones[zk];
                const maxD = zk === 'playerArc' ? 640 : 280;
                const sx = Math.round((gc[0] + z[0] * gc[2]) * dim.w);
                const sy = Math.round((gc[1] + z[1] * gc[3]) * dim.h);
                const sw = Math.max(16, Math.round(z[2] * gc[2] * dim.w));
                const sh = Math.max(16, Math.round(z[3] * gc[3] * dim.h));
                const sc = Math.min(1, maxD / Math.max(sw, sh));
                workCanvas.width = Math.max(16, Math.round(sw * sc));
                workCanvas.height = Math.max(16, Math.round(sh * sc));
                workCtx.drawImage(dim.el, sx, sy, sw, sh, 0, 0, workCanvas.width, workCanvas.height);
                classicEmptyFelt[zk] = new Uint8ClampedArray(workCtx.getImageData(0, 0, workCanvas.width, workCanvas.height).data);
            }
            setDiskBadge('Empty Felt Captured ✓', true);
        });

        document.querySelectorAll('#debugViewGroup .seg-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                debugMode = btn.dataset.dbg;
                document.querySelectorAll('#debugViewGroup .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
                renderCaptureCanvas();
            });
        });

        $('btnJumpFreeze').addEventListener('click', () => {
            switchTab('label');
            freezeCurrentFrame();
        });

        // Color & Tracker Sliders (immediately re-render live Tab 1 canvas & Tab 2 if frozen!)
        const bindSld = (id, lblId, targetObjKey, prop, isFloat, dec, isTab1Calib) => {
            const el = $(id);
            if (!el) return;
            el.addEventListener('input', () => {
                const v = isFloat ? parseFloat(el.value) : parseInt(el.value, 10);
                config[targetObjKey][prop] = v;
                if (prop === 'redRatioRed') {
                    config.colorCalib.redRatioBlack = Math.max(0.10, Math.round((v - 0.14) * 100) / 100);
                }
                $(lblId).textContent = dec ? v.toFixed(dec) : String(v);
                markConfigDirty();
                if (isTab1Calib && activeTab === 'capture' && hasMediaSource()) {
                    if (calibStep === 'crop') {
                        calibStep = 'zones';
                        $('btnTrStepZones').classList.add('active');
                        $('btnTrStepCrop').classList.remove('active');
                    }
                    renderCaptureCanvas();
                } else if (activeTab === 'label' && isFrozen) {
                    detectCandidatesOnFrozenFrame();
                }
            });
        };
        bindSld('sldPaperLum', 'valPaperLum', 'colorCalib', 'paperLumMin', false, 0, true);
        bindSld('sldPaperSat', 'valPaperSat', 'colorCalib', 'paperSatMax', false, 0, true);
        bindSld('sldRedness', 'valRedness', 'colorCalib', 'rednessMin', false, 0, true);
        bindSld('sldBlackOff', 'valBlackOff', 'colorCalib', 'blackLumOffset', false, 0, true);
        bindSld('sldRedRatio', 'valRedRatio', 'colorCalib', 'redRatioRed', true, 2, true);
        bindSld('sldSuitConf', 'valSuitConf', 'tracker', 'suitConfMin', true, 2, true);
        bindSld('sldRankConf', 'valRankConf', 'tracker', 'rankConfMin', true, 2, true);
        bindSld('sldCardConf', 'valCardConf', 'tracker', 'cardConfMin', true, 2, true);
        bindSld('sldMinBoxConf', 'valMinBoxConf', 'tracker', 'minBoxConf', true, 2, true);
        bindSld('sldHoleFrames', 'valHoleFrames', 'tracker', 'holeConfirmFrames', false, 0, false);
        bindSld('sldHoleDelay', 'valHoleDelay', 'tracker', 'holeEmitDelayMs', false, 0, false);
        bindSld('sldDealerFrames', 'valDealerFrames', 'tracker', 'dealerConfirmFrames', false, 0, false);

        bindSld('sldConfirmFrames', 'valConfirmFrames', 'tracker', 'confirmFrames', false, 0, false);
        bindSld('sldSameNcc', 'valSameNcc', 'tracker', 'sameSlotNccMin', true, 2, false);
        bindSld('sldCooldownMs', 'valCooldownMs', 'tracker', 'sameCardCooldownMs', false, 0, false);
        bindSld('sldMotionMean', 'valMotionMean', 'tracker', 'motionMeanMax', true, 1, false);
        bindSld('sldMotionBlock', 'valMotionBlock', 'tracker', 'motionBlockMax', true, 1, false);
        bindSld('sldEmptyClear', 'valEmptyClear', 'tracker', 'emptyClearMs', false, 0, false);

        // Classic 7 ONNX / YOLO controls
        if ($('selClassicVisionBackend')) {
            $('selClassicVisionBackend').addEventListener('change', async () => {
                config.visionBackend = $('selClassicVisionBackend').value;
                markConfigDirty();
                await refreshClassicOnnxState(false);
                if (activeTab === 'label' && isFrozen) detectCandidatesOnFrozenFrame();
            });
        }
        if ($('sldOnnxConf')) {
            $('sldOnnxConf').addEventListener('input', () => {
                if (!config.onnx) config.onnx = {};
                const v = parseFloat($('sldOnnxConf').value);
                config.onnx.confThresh = v;
                $('valOnnxConf').textContent = v.toFixed(2);
                markConfigDirty();
                if (activeTab === 'label' && isFrozen) detectCandidatesOnFrozenFrame();
            });
        }
        if ($('sldOnnxIou')) {
            $('sldOnnxIou').addEventListener('input', () => {
                if (!config.onnx) config.onnx = {};
                const v = parseFloat($('sldOnnxIou').value);
                config.onnx.iouThresh = v;
                $('valOnnxIou').textContent = v.toFixed(2);
                markConfigDirty();
                if (activeTab === 'label' && isFrozen) detectCandidatesOnFrozenFrame();
            });
        }
        if ($('chkOnnxWebGpu')) {
            $('chkOnnxWebGpu').addEventListener('change', async () => {
                if (!config.onnx) config.onnx = {};
                config.onnx.preferWebGpu = $('chkOnnxWebGpu').checked;
                markConfigDirty();
                if (config.visionBackend !== 'builtin') await refreshClassicOnnxState(true);
            });
        }
        if ($('btnUploadOnnxModel') && $('inpOnnxModelFile')) {
            $('btnUploadOnnxModel').addEventListener('click', () => $('inpOnnxModelFile').click());
            $('inpOnnxModelFile').addEventListener('change', (e) => {
                const f = e.target.files && e.target.files[0];
                e.target.value = '';
                if (f) uploadClassicOnnxFile(f);
            });
        }
        if ($('btnUploadOnnxMeta') && $('inpOnnxMetaFile')) {
            $('btnUploadOnnxMeta').addEventListener('click', () => $('inpOnnxMetaFile').click());
            $('inpOnnxMetaFile').addEventListener('change', (e) => {
                const f = e.target.files && e.target.files[0];
                e.target.value = '';
                if (f) uploadClassicOnnxMetaFile(f);
            });
        }
        if ($('btnDeleteOnnxModel')) {
            $('btnDeleteOnnxModel').addEventListener('click', deleteClassicOnnxModel);
        }

        $('chkTrMonitorHole').addEventListener('change', () => {
            config.monitorHole = $('chkTrMonitorHole').checked;
            markConfigDirty();
            if (activeTab === 'capture') renderCaptureCanvas();
        });
        if ($('chkTrPauseHoleOnBets')) {
            $('chkTrPauseHoleOnBets').addEventListener('change', () => {
                config.pauseHoleOnBets = $('chkTrPauseHoleOnBets').checked;
                markConfigDirty();
                if (activeTab === 'capture') renderCaptureCanvas();
            });
        }

        $('btnSaveConfigDisk').addEventListener('click', saveConfigToDisk);
        $('btnSaveTrackerDisk').addEventListener('click', saveConfigToDisk);
        $('btnResetColorDefaults').addEventListener('click', () => {
            const src = getActiveProfile() ? repoDefaultConfig : M.createDefaultConfig(activeModelType);
            config.colorCalib = deepClone(src.colorCalib);
            config.tracker = deepClone(src.tracker);
            if (activeModelType === 'infinite') {
                config.monitorHole = src.monitorHole !== false;
                config.pauseHoleOnBets = src.pauseHoleOnBets !== false;
            }
            markConfigDirty();
            syncSlidersFromConfig();
            if (activeTab === 'capture') renderCaptureCanvas();
        });

        // Trainer Config & Profile Manager actions
        if ($('btnTrSaveActive')) $('btnTrSaveActive').addEventListener('click', () => {
            closeTrPmInline();
            saveConfigToDisk();
        });
        if ($('btnTrSaveAsProfile')) $('btnTrSaveAsProfile').addEventListener('click', () => {
            const cur = getActiveProfile();
            openTrPmInline({ mode: 'saveAs', initialValue: cur ? `${cur.name} Copy` : '' });
        });
        if ($('btnTrRenameProfile')) $('btnTrRenameProfile').addEventListener('click', () => {
            const cur = getActiveProfile();
            if (!cur) return;
            openTrPmInline({ mode: 'rename', initialValue: cur.name || cur.id });
        });
        if ($('btnTrDeleteProfile')) $('btnTrDeleteProfile').addEventListener('click', () => {
            if (!getActiveProfile()) return;
            openTrPmInline({ mode: 'delete' });
        });
        if ($('btnTrPromoteDefault')) $('btnTrPromoteDefault').addEventListener('click', () => {
            if (!getActiveProfile()) return;
            openTrPmInline({ mode: 'promote' });
        });
        if ($('btnTrRevertConfig')) $('btnTrRevertConfig').addEventListener('click', () => {
            closeTrPmInline();
            applyActiveConfigFromSources();
            trDiskStatusOverride = { text: 'Reverted changes', cls: 'live' };
            syncSlidersFromConfig();
            syncTrainerProfileControls();
            if (activeTab === 'capture') renderCaptureCanvas();
            else if (activeTab === 'label' && isFrozen) detectCandidatesOnFrozenFrame();
        });
        const handleTrPmConfirm = async () => {
            if (!trPmInlineState) return;
            const st = trPmInlineState;
            const inp = $('trPmInlineInput');
            if (st.mode === 'saveAs') {
                const name = inp ? inp.value.trim() : '';
                if (!name) return;
                trPmInlineState = null;
                await saveAsNewProfileTrainer(name);
            } else if (st.mode === 'rename') {
                const name = inp ? inp.value.trim() : '';
                if (!name) return;
                trPmInlineState = null;
                await renameActiveProfileTrainer(name);
            } else if (st.mode === 'delete') {
                trPmInlineState = null;
                await deleteActiveProfileTrainer();
            } else if (st.mode === 'promote') {
                trPmInlineState = null;
                await saveRepoDefaultToDisk();
            } else if (st.mode === 'switchGuard') {
                const targetId = st.pendingTargetId;
                trPmInlineState = null;
                await saveConfigToDisk();
                await selectTrainerConfigSource(targetId);
            }
        };
        if ($('btnTrPmConfirm')) $('btnTrPmConfirm').addEventListener('click', handleTrPmConfirm);
        if ($('btnTrPmAlt')) $('btnTrPmAlt').addEventListener('click', async () => {
            if (!trPmInlineState || trPmInlineState.mode !== 'switchGuard') return;
            const targetId = trPmInlineState.pendingTargetId;
            trPmInlineState = null;
            await selectTrainerConfigSource(targetId);
        });
        if ($('btnTrPmCancel')) $('btnTrPmCancel').addEventListener('click', closeTrPmInline);
        if ($('trPmInlineInput')) {
            $('trPmInlineInput').addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.code === 'NumpadEnter') {
                    e.preventDefault();
                    handleTrPmConfirm();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    closeTrPmInline();
                }
            });
        }
        if ($('trProfileSelect')) {
            $('trProfileSelect').addEventListener('change', () => {
                const sel = $('trProfileSelect');
                const val = sel.value;
                const targetId = (val && val !== REPO_DEFAULT_SELECT_VAL) ? val : null;
                const curId = activeProfileId || null;
                if (targetId === curId) return;
                if (configDirty) {
                    const destProf = targetId ? savedProfiles.find(p => p.id === targetId) : null;
                    const destLabel = destProf ? destProf.name : 'Repo Default';
                    sel.value = curId || REPO_DEFAULT_SELECT_VAL;
                    openTrPmInline({
                        mode: 'switchGuard',
                        pendingTargetId: targetId,
                        pendingTargetLabel: destLabel
                    });
                    return;
                }
                closeTrPmInline();
                selectTrainerConfigSource(targetId);
            });
        }

        // Tab 1 Calibration Canvas Drag
        const calCv = $('trCalibCanvas');
        const normPt = (cv, e) => {
            const r = cv.getBoundingClientRect();
            return {
                x: Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width))),
                y: Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)))
            };
        };
        calCv.addEventListener('mousedown', (e) => {
            if (videoEl && videoEl.paused) {
                resumeStreamFromUserGesture();
            }
            const pt = normPt(calCv, e);
            if (calibStep === 'crop') {
                const [cx, cy, cw, ch] = config.gameCrop;
                const corners = [
                    { id: 'nw', x: cx, y: cy }, { id: 'ne', x: cx + cw, y: cy },
                    { id: 'sw', x: cx, y: cy + ch }, { id: 'se', x: cx + cw, y: cy + ch }
                ];
                for (const c of corners) {
                    if (Math.abs(pt.x - c.x) < 0.03 && Math.abs(pt.y - c.y) < 0.04) {
                        calibDrag = { type: 'crop_corner', corner: c.id, orig: config.gameCrop.slice() };
                        return;
                    }
                }
                if ((cw < 0.97 || ch < 0.97) && pt.x >= cx && pt.x <= cx + cw && pt.y >= cy && pt.y <= cy + ch) {
                    calibDrag = { type: 'crop_move', orig: config.gameCrop.slice(), sx: pt.x, sy: pt.y };
                    return;
                }
                calibDrag = { type: 'crop_new', sx: pt.x, sy: pt.y };
            } else {
                const visibleKeys = Object.keys(config.zones)
                    .sort((a, b) => (config.zones[a][2] * config.zones[a][3]) - (config.zones[b][2] * config.zones[b][3]));
                for (const zk of visibleKeys) {
                    const z = config.zones[zk];
                    if (Math.abs(pt.x - (z[0] + z[2])) < 0.025 && Math.abs(pt.y - (z[1] + z[3])) < 0.035) {
                        calibDrag = { type: 'resize', key: zk, orig: z.slice(), sx: pt.x, sy: pt.y };
                        return;
                    }
                }
                for (const zk of visibleKeys) {
                    const z = config.zones[zk];
                    if (pt.x >= z[0] && pt.x <= z[0] + z[2] && pt.y >= z[1] && pt.y <= z[1] + z[3]) {
                        calibDrag = { type: 'move', key: zk, orig: z.slice(), sx: pt.x, sy: pt.y };
                        return;
                    }
                }
            }
        });
        window.addEventListener('mousemove', (e) => {
            if (calibDrag && activeTab === 'capture') {
                const pt = normPt(calCv, e);
                if (calibDrag.type === 'crop_new') {
                    const x0 = Math.min(calibDrag.sx, pt.x), y0 = Math.min(calibDrag.sy, pt.y);
                    config.gameCrop = [x0, y0, Math.max(0.1, Math.min(1 - x0, Math.abs(pt.x - calibDrag.sx))), Math.max(0.1, Math.min(1 - y0, Math.abs(pt.y - calibDrag.sy)))];
                } else if (calibDrag.type === 'crop_move') {
                    const c = calibDrag.orig;
                    config.gameCrop = [Math.max(0, Math.min(1 - c[2], c[0] + pt.x - calibDrag.sx)), Math.max(0, Math.min(1 - c[3], c[1] + pt.y - calibDrag.sy)), c[2], c[3]];
                } else if (calibDrag.type === 'crop_corner') {
                    const [ox, oy, ow, oh] = calibDrag.orig;
                    let x0 = ox, y0 = oy, x1 = ox + ow, y1 = oy + oh;
                    if (calibDrag.corner.includes('w')) x0 = Math.min(x1 - 0.1, pt.x);
                    if (calibDrag.corner.includes('e')) x1 = Math.max(x0 + 0.1, pt.x);
                    if (calibDrag.corner.includes('n')) y0 = Math.min(y1 - 0.1, pt.y);
                    if (calibDrag.corner.includes('s')) y1 = Math.max(y0 + 0.1, pt.y);
                    config.gameCrop = [x0, y0, x1 - x0, y1 - y0];
                } else if (calibDrag.type === 'move') {
                    const z = calibDrag.orig;
                    config.zones[calibDrag.key] = [Math.max(0, Math.min(1 - z[2], z[0] + pt.x - calibDrag.sx)), Math.max(0, Math.min(1 - z[3], z[1] + pt.y - calibDrag.sy)), z[2], z[3]];
                } else if (calibDrag.type === 'resize') {
                    const z = calibDrag.orig;
                    config.zones[calibDrag.key] = [z[0], z[1], Math.max(0.04, Math.min(1 - z[0], z[2] + pt.x - calibDrag.sx)), Math.max(0.05, Math.min(1 - z[1], z[3] + pt.y - calibDrag.sy))];
                }
                renderCaptureCanvas();
            }
            if (labelDrag && activeTab === 'label') {
                const lblCv = $('trLabelCanvas');
                const r = lblCv.getBoundingClientRect();
                const fw = frozenGameCanvas.width || lblCv.width;
                const fh = frozenGameCanvas.height || lblCv.height;
                const cx = Math.max(0, Math.min(fw, (e.clientX - r.left) * (fw / Math.max(1, r.width))));
                const cy = Math.max(0, Math.min(fh, (e.clientY - r.top) * (fh / Math.max(1, r.height))));
                labelDrag.x = Math.min(labelDrag.sx, cx);
                labelDrag.y = Math.min(labelDrag.sy, cy);
                labelDrag.w = Math.abs(cx - labelDrag.sx);
                labelDrag.h = Math.abs(cy - labelDrag.sy);
                renderFrozenLabelCanvas();
            }
        });
        window.addEventListener('mouseup', () => {
            if (calibDrag) {
                calibDrag = null;
                markConfigDirty();
            }
            if (labelDrag) {
                const d = labelDrag;
                labelDrag = null;
                if (d.w >= 8 && d.h >= 10) {
                    // Determine zone from drawn box center
                    let zone = $('selManualZone').value;
                    if (zone === 'auto') {
                        const nx = (d.x + d.w * 0.5) / frozenGameCanvas.width;
                        const ny = (d.y + d.h * 0.5) / frozenGameCanvas.height;
                        zone = activeModelType === 'classic' ? 'seat' : 'player';
                        for (const zk of Object.keys(config.zones)) {
                            const z = config.zones[zk];
                            if (nx >= z[0] && nx <= z[0] + z[2] && ny >= z[1] && ny <= z[1] + z[3]) {
                                zone = zk;
                                break;
                            }
                        }
                    }
                    const { feats, pred, zKey, deskewAngle } = extractFeaturesFromFrozenBox({ x: d.x, y: d.y, w: d.w, h: d.h }, zone);
                    if (feats) {
                        candidates.push({
                            box: { x: d.x, y: d.y, w: d.w, h: d.h },
                            zone: zKey,
                            deskewAngle,
                            feats,
                            predRank: (pred && pred.rank) || '',
                            predRankConf: (pred && pred.rankConf) || 0,
                            predSuit: (pred && M.SUITS.includes(pred.suit) ? pred.suit : (pred && pred.rawSuitGuess)) || '',
                            predSuitConf: (pred && pred.pipConf) || 0,
                            cardProb: (pred && pred.cardProb) ?? 0.9,
                            labelRank: (pred && pred.rank) || '',
                            labelSuit: (pred && M.SUITS.includes(pred.suit) ? pred.suit : (pred && pred.rawSuitGuess)) || '',
                            isNegative: false,
                            saved: false
                        });
                        selectedCandIdx = candidates.length - 1;
                    }
                }
                renderFrozenLabelCanvas();
                renderCandidateStrip();
                renderInspector();
            }
        });

        // Tab 2 Label Canvas Click / Draw
        const lblCv = $('trLabelCanvas');
        lblCv.addEventListener('mousedown', (e) => {
            if (!isFrozen) {
                freezeCurrentFrame();
                return;
            }
            const r = lblCv.getBoundingClientRect();
            const fw = frozenGameCanvas.width || lblCv.width;
            const fh = frozenGameCanvas.height || lblCv.height;
            const px = (e.clientX - r.left) * (fw / Math.max(1, r.width));
            const py = (e.clientY - r.top) * (fh / Math.max(1, r.height));
            // Check if clicking inside an existing unsaved candidate box
            for (let i = candidates.length - 1; i >= 0; i--) {
                if (candidates[i].saved) continue;
                const b = candidates[i].box;
                if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) {
                    selectedCandIdx = i;
                    renderFrozenLabelCanvas();
                    renderCandidateStrip();
                    renderInspector();
                    return;
                }
            }
            labelDrag = { sx: px, sy: py, x: px, y: py, w: 0, h: 0 };
        });

        // Tab 2 Buttons
        $('btnFreezeToggle').addEventListener('click', toggleFreeze);
        $('btnRecordBurst').addEventListener('click', toggleBurstRecording);
        $('btnRedetectFrame').addEventListener('click', () => { if (isFrozen) detectCandidatesOnFrozenFrame(); });
        $('btnAcceptHighConf').addEventListener('click', acceptAllHighConfidence);
        if ($('btnExportYoloFrame')) $('btnExportYoloFrame').addEventListener('click', exportCurrentFrozenFrameForYolo);
        $('btnBurstPrev').addEventListener('click', () => loadBurstFrameAtIndex(Math.max(0, currentBurstIdx - 1)));
        $('btnBurstNext').addEventListener('click', () => loadBurstFrameAtIndex(Math.min(burstFrames.length - 1, currentBurstIdx + 1)));
        $('rngBurstFrame').addEventListener('input', () => loadBurstFrameAtIndex(parseInt($('rngBurstFrame').value, 10) || 0));
        $('btnSaveBurstToClips').addEventListener('click', saveCurrentBurstToDisk);

        document.querySelectorAll('#lblRankGrid .lbl-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                if (selectedCandIdx < 0 || !candidates[selectedCandIdx] || candidates[selectedCandIdx].saved) return;
                candidates[selectedCandIdx].isNegative = false;
                candidates[selectedCandIdx].labelRank = btn.dataset.rank;
                renderFrozenLabelCanvas();
                renderCandidateStrip();
                renderInspector();
            });
        });
        document.querySelectorAll('#lblSuitGrid .lbl-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                if (selectedCandIdx < 0 || !candidates[selectedCandIdx] || candidates[selectedCandIdx].saved) return;
                candidates[selectedCandIdx].isNegative = false;
                candidates[selectedCandIdx].labelSuit = btn.dataset.suit;
                renderFrozenLabelCanvas();
                renderCandidateStrip();
                renderInspector();
            });
        });
        $('btnToggleNegative').addEventListener('click', () => {
            if (selectedCandIdx < 0 || !candidates[selectedCandIdx] || candidates[selectedCandIdx].saved) return;
            const c = candidates[selectedCandIdx];
            c.isNegative = !c.isNegative;
            renderFrozenLabelCanvas();
            renderCandidateStrip();
            renderInspector();
        });
        $('btnSaveSample').addEventListener('click', saveSelectedCandidateToDisk);
        $('btnDeleteCand').addEventListener('click', () => {
            if (selectedCandIdx < 0 || selectedCandIdx >= candidates.length) return;
            const oldIdx = selectedCandIdx;
            candidates.splice(oldIdx, 1);
            advanceToNextUnsavedCandidate(oldIdx - 1);
            renderFrozenLabelCanvas();
            renderCandidateStrip();
            renderInspector();
        });

        // Live Fine-tune Rank / Suit Sub-Boxes (Sliders + Direct Drag on Card Patch)
        document.querySelectorAll('#inspDrawModeGroup .seg-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                inspDrawMode = btn.dataset.draw === 'suit' ? 'suit' : 'rank';
                document.querySelectorAll('#inspDrawModeGroup .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
            });
        });

        const bindSubBoxGroup = (which) => {
            const prefix = which === 'suit' ? 'Suit' : 'Rank';
            const ids = [`sldAnc${prefix}X`, `sldAnc${prefix}Y`, `sldAnc${prefix}W`, `sldAnc${prefix}H`];
            for (const id of ids) {
                const el = $(id);
                if (!el) continue;
                el.addEventListener('input', () => {
                    if (!isFrozen || selectedCandIdx < 0 || !candidates[selectedCandIdx] || candidates[selectedCandIdx].saved) return;
                    const c = candidates[selectedCandIdx];
                    const nextBox = clampSubBox([
                        parseFloat($(`sldAnc${prefix}X`).value),
                        parseFloat($(`sldAnc${prefix}Y`).value),
                        parseFloat($(`sldAnc${prefix}W`).value),
                        parseFloat($(`sldAnc${prefix}H`).value)
                    ]);
                    const prev = c.customAnchors || {};
                    const nextAnchors = {
                        rank: which === 'rank' ? nextBox : (prev.rank || null),
                        suit: which === 'suit' ? nextBox : (prev.suit || null)
                    };
                    applyCustomSubBoxesToSelectedCandidate(nextAnchors, true);
                    // Update labels live while keeping slider focus smooth
                    $(`valAnc${prefix}X`).textContent = `${Math.round(nextBox[0] * 100)}%`;
                    $(`valAnc${prefix}Y`).textContent = `${Math.round(nextBox[1] * 100)}%`;
                    $(`valAnc${prefix}W`).textContent = `${Math.round(nextBox[2] * 100)}%`;
                    $(`valAnc${prefix}H`).textContent = `${Math.round(nextBox[3] * 100)}%`;
                });
            }
        };
        bindSubBoxGroup('rank');
        bindSubBoxGroup('suit');

        const inspCv = $('cvInspCard');
        const inspNormPt = (e) => {
            const r = inspCv.getBoundingClientRect();
            const cx = (e.clientX - r.left) * (inspCv.width / Math.max(1, r.width));
            const cy = (e.clientY - r.top) * (inspCv.height / Math.max(1, r.height));
            return {
                x: Math.max(0, Math.min(1, (cx - 4) / 104)),
                y: Math.max(0, Math.min(1, (cy - 4) / 132))
            };
        };
        inspCv.addEventListener('contextmenu', (e) => e.preventDefault());
        inspCv.addEventListener('mousedown', (e) => {
            if (!isFrozen || selectedCandIdx < 0 || !candidates[selectedCandIdx] || candidates[selectedCandIdx].saved) return;
            e.preventDefault();
            const pt = inspNormPt(e);
            const target = (e.button === 2 || e.shiftKey) ? 'suit' : inspDrawMode;
            inspDrag = { target, sx: pt.x, sy: pt.y, x: pt.x, y: pt.y, w: 0, h: 0 };
        });
        window.addEventListener('mousemove', (e) => {
            if (!inspDrag || activeTab !== 'label') return;
            const pt = inspNormPt(e);
            inspDrag.x = Math.min(inspDrag.sx, pt.x);
            inspDrag.y = Math.min(inspDrag.sy, pt.y);
            inspDrag.w = Math.abs(pt.x - inspDrag.sx);
            inspDrag.h = Math.abs(pt.y - inspDrag.sy);
            if (inspDrag.w >= 0.08 && inspDrag.h >= 0.08) {
                const c = candidates[selectedCandIdx];
                if (c && !c.saved) {
                    const boxArr = clampSubBox([inspDrag.x, inspDrag.y, inspDrag.w, inspDrag.h]);
                    const prev = c.customAnchors || {};
                    applyCustomSubBoxesToSelectedCandidate({
                        rank: inspDrag.target === 'rank' ? boxArr : (prev.rank || null),
                        suit: inspDrag.target === 'suit' ? boxArr : (prev.suit || null)
                    }, false);
                }
            } else {
                renderInspector(true);
            }
        });
        window.addEventListener('mouseup', () => {
            if (!inspDrag) return;
            const d = inspDrag;
            inspDrag = null;
            if (d.w >= 0.08 && d.h >= 0.08 && selectedCandIdx >= 0 && candidates[selectedCandIdx] && !candidates[selectedCandIdx].saved) {
                const c = candidates[selectedCandIdx];
                const boxArr = clampSubBox([d.x, d.y, d.w, d.h]);
                const prev = c.customAnchors || {};
                applyCustomSubBoxesToSelectedCandidate({
                    rank: d.target === 'rank' ? boxArr : (prev.rank || null),
                    suit: d.target === 'suit' ? boxArr : (prev.suit || null)
                }, false);
            } else {
                renderInspector(true);
            }
        });

        if ($('btnFlipRank180')) {
            $('btnFlipRank180').addEventListener('click', () => {
                if (!isFrozen || selectedCandIdx < 0 || !candidates[selectedCandIdx] || candidates[selectedCandIdx].saved) return;
                const c = candidates[selectedCandIdx];
                const cur = !!(c.feats && c.feats.rankInverted);
                const prev = c.customFlip || {};
                applyCustomSubBoxesToSelectedCandidate(undefined, true, { rank: !cur, suit: prev.suit });
            });
        }
        if ($('btnFlipSuit180')) {
            $('btnFlipSuit180').addEventListener('click', () => {
                if (!isFrozen || selectedCandIdx < 0 || !candidates[selectedCandIdx] || candidates[selectedCandIdx].saved) return;
                const c = candidates[selectedCandIdx];
                const cur = !!(c.feats && c.feats.suitInverted);
                const prev = c.customFlip || {};
                applyCustomSubBoxesToSelectedCandidate(undefined, true, { rank: prev.rank, suit: !cur });
            });
        }

        if ($('btnResetCardSubBox')) {
            $('btnResetCardSubBox').addEventListener('click', () => {
                applyCustomSubBoxesToSelectedCandidate(null, false, null);
            });
        }

        // Zone Sub-Box Anchor Lock
        $('btnSaveZoneAnchor').addEventListener('click', async () => {
            if (selectedCandIdx < 0 || !candidates[selectedCandIdx]) return;
            const c = candidates[selectedCandIdx];
            const boxes = readSubBoxesFromSliders();
            const zk = activeModelType === 'classic'
                ? ((c.zone === 'dealer' || c.zone === 'dealerFelt') ? 'dealerFelt' : 'seat')
                : c.zone;
            config.anchors[zk] = {
                rank: boxes.rank,
                suit: boxes.suit
            };
            await saveConfigToDisk();
            detectCandidatesOnFrozenFrame();
        });
        $('btnClearZoneAnchor').addEventListener('click', async () => {
            for (const k of Object.keys(config.anchors)) config.anchors[k] = null;
            await saveConfigToDisk();
            if (isFrozen) detectCandidatesOnFrozenFrame();
        });

        // Tab 3 Filters & Interactive Sample Inspector / Editor
        ['fltGalleryMode', 'fltGalleryRank', 'fltGallerySuit'].forEach(id => {
            $(id).addEventListener('change', renderSampleGalleryOnly);
        });
        if ($('btnDedupDataset')) $('btnDedupDataset').addEventListener('click', deduplicateDatasetSamples);
        $('btnGoTrainFromDataset').addEventListener('click', () => switchTab('train'));

        if ($('btnCloseSampleEditor')) $('btnCloseSampleEditor').addEventListener('click', closeSampleEditor);
        document.querySelectorAll('#editDrawModeGroup .seg-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                editDrawMode = btn.dataset.draw === 'suit' ? 'suit' : 'rank';
                document.querySelectorAll('#editDrawModeGroup .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
            });
        });

        const editCv = $('cvEditPatch');
        if (editCv) {
            const editNormPt = (e) => {
                const r = editCv.getBoundingClientRect();
                const cx = (e.clientX - r.left) * (editCv.width / Math.max(1, r.width));
                const cy = (e.clientY - r.top) * (editCv.height / Math.max(1, r.height));
                return {
                    x: Math.max(0, Math.min(1, (cx - 4) / 104)),
                    y: Math.max(0, Math.min(1, (cy - 4) / 132))
                };
            };
            editCv.addEventListener('contextmenu', (e) => e.preventDefault());
            editCv.addEventListener('mousedown', (e) => {
                if (!editingSampleId || !editPatchLoaded) return;
                e.preventDefault();
                const pt = editNormPt(e);
                const target = (e.button === 2 || e.shiftKey) ? 'suit' : editDrawMode;
                editDrag = { target, sx: pt.x, sy: pt.y, x: pt.x, y: pt.y, w: 0, h: 0 };
            });
            window.addEventListener('mousemove', (e) => {
                if (!editDrag || activeTab !== 'dataset') return;
                const pt = editNormPt(e);
                editDrag.x = Math.min(editDrag.sx, pt.x);
                editDrag.y = Math.min(editDrag.sy, pt.y);
                editDrag.w = Math.abs(pt.x - editDrag.sx);
                editDrag.h = Math.abs(pt.y - editDrag.sy);
                if (editDrag.w >= 0.08 && editDrag.h >= 0.08) {
                    const boxArr = clampSubBox([editDrag.x, editDrag.y, editDrag.w, editDrag.h]);
                    const prev = editCustomAnchors || {};
                    editCustomAnchors = {
                        rank: editDrag.target === 'rank' ? boxArr : (prev.rank || null),
                        suit: editDrag.target === 'suit' ? boxArr : (prev.suit || null)
                    };
                    reextractEditingSample();
                } else {
                    renderSampleEditor();
                }
            });
            window.addEventListener('mouseup', () => {
                if (!editDrag) return;
                const d = editDrag;
                editDrag = null;
                if (d.w >= 0.08 && d.h >= 0.08) {
                    const boxArr = clampSubBox([d.x, d.y, d.w, d.h]);
                    const prev = editCustomAnchors || {};
                    editCustomAnchors = {
                        rank: d.target === 'rank' ? boxArr : (prev.rank || null),
                        suit: d.target === 'suit' ? boxArr : (prev.suit || null)
                    };
                    reextractEditingSample();
                } else {
                    renderSampleEditor();
                }
            });
        }

        if ($('btnEditFlipRank180')) {
            $('btnEditFlipRank180').addEventListener('click', () => {
                if (!editingSampleId || !editPatchLoaded) return;
                const cur = editReextractedFeats ? !!editReextractedFeats.rankInverted : !!(editCustomFlip && editCustomFlip.rank);
                const prev = editCustomFlip || {};
                editCustomFlip = { rank: !cur, suit: prev.suit };
                reextractEditingSample();
            });
        }
        if ($('btnEditFlipSuit180')) {
            $('btnEditFlipSuit180').addEventListener('click', () => {
                if (!editingSampleId || !editPatchLoaded) return;
                const cur = editReextractedFeats ? !!editReextractedFeats.suitInverted : !!(editCustomFlip && editCustomFlip.suit);
                const prev = editCustomFlip || {};
                editCustomFlip = { rank: prev.rank, suit: !cur };
                reextractEditingSample();
            });
        }
        if ($('btnEditAutoExtract')) {
            $('btnEditAutoExtract').addEventListener('click', () => {
                if (!editingSampleId || !editPatchLoaded) return;
                editCustomAnchors = null;
                editCustomFlip = null;
                reextractEditingSample();
            });
        }
        const applyEditRotation = (newRad) => {
            if (!editingSampleId || !editPatchLoaded) return;
            editDeskewAngle = Math.max(-0.785, Math.min(0.785, newRad));
            editCustomAnchors = null;
            editCustomFlip = null;
            reextractEditingSample();
        };
        if ($('btnEditRotMinus')) {
            $('btnEditRotMinus').addEventListener('click', () => applyEditRotation(editDeskewAngle - (5 * Math.PI) / 180));
        }
        if ($('btnEditRotPlus')) {
            $('btnEditRotPlus').addEventListener('click', () => applyEditRotation(editDeskewAngle + (5 * Math.PI) / 180));
        }
        if ($('btnEditRotReset')) {
            $('btnEditRotReset').addEventListener('click', () => applyEditRotation(0));
        }
        if ($('btnEditAutoStraighten')) {
            $('btnEditAutoStraighten').addEventListener('click', () => {
                if (!editingSampleId || !editPatchLoaded || typeof M.estimateClassicCardAngle !== 'function') return;
                const w = editPatchCanvas.width, h = editPatchCanvas.height;
                const imgData = editPatchCtx.getImageData(0, 0, w, h);
                const est = M.estimateClassicCardAngle(imgData.data, w, h, { x: 0, y: 0, w, h }, 0, config);
                applyEditRotation(typeof est === 'number' && isFinite(est) ? est : 0);
            });
        }
        if ($('btnReextractAllSamples')) {
            $('btnReextractAllSamples').addEventListener('click', async () => {
                const samples = (dataset.samples || []).filter(s => s && !s.isNegative && s.patchFile);
                if (samples.length === 0) return;
                const btn = $('btnReextractAllSamples');
                btn.disabled = true;
                const origTxt = btn.textContent;
                btn.textContent = `Re-extracting 0/${samples.length}…`;
                const tmpCv = document.createElement('canvas');
                const tmpCtx = tmpCv.getContext('2d', { willReadFrequently: true });
                const round4 = (arr) => Array.from(arr, v => Math.round(v * 10000) / 10000);
                const roundBox = (bx) => bx ? {
                    x: Math.round(bx.x * 1000) / 1000,
                    y: Math.round(bx.y * 1000) / 1000,
                    w: Math.round(bx.w * 1000) / 1000,
                    h: Math.round(bx.h * 1000) / 1000
                } : null;
                let updated = 0;
                for (let i = 0; i < samples.length; i++) {
                    const sm = samples[i];
                    try {
                        const img = await new Promise((resolve, reject) => {
                            const im = new Image();
                            im.onload = () => resolve(im);
                            im.onerror = reject;
                            const bust = editPatchCacheBust ? `?t=${editPatchCacheBust}` : '';
                            im.src = `/api/scanner/${activeModelType}/patches/${encodeURIComponent(sm.patchFile)}${bust}`;
                        });
                        const w = img.naturalWidth || img.width;
                        const h = img.naturalHeight || img.height;
                        if (w >= 6 && h >= 8) {
                            tmpCv.width = w; tmpCv.height = h;
                            tmpCtx.clearRect(0, 0, w, h);
                            tmpCtx.drawImage(img, 0, 0);
                            const imgData = tmpCtx.getImageData(0, 0, w, h);
                            const opts = {
                                config,
                                modelType: activeModelType,
                                zoneKey: normalizeZoneKeyForModel(sm.zone),
                                customAnchors: sm.customAnchors || null,
                                forceExtract: true
                            };
                            if (sm.customFlip && typeof sm.customFlip.rank === 'boolean') opts.rankFlip180 = sm.customFlip.rank;
                            else if (typeof sm.rankInverted === 'boolean') opts.rankFlip180 = sm.rankInverted;
                            if (sm.customFlip && typeof sm.customFlip.suit === 'boolean') opts.suitFlip180 = sm.customFlip.suit;
                            else if (typeof sm.suitInverted === 'boolean') opts.suitFlip180 = sm.suitInverted;
                            const f = M.extractCardFeatures(imgData.data, w, h, { x: 0, y: 0, w, h }, opts);
                            if (f) {
                                if (f.rank20x24) sm.rank20x24 = round4(f.rank20x24);
                                if (f.suit16x16) sm.suit16x16 = round4(f.suit16x16);
                                if (f.rankFeat) sm.rankFeat = round4(f.rankFeat);
                                if (f.suitFeat) sm.suitFeat = round4(f.suitFeat);
                                if (f.validFeat) sm.validFeat = round4(f.validFeat);
                                if (f.rankBox) sm.rankBox = roundBox(f.rankBox);
                                if (f.suitBox) sm.suitBox = roundBox(f.suitBox);
                                sm.rankInverted = !!f.rankInverted;
                                sm.suitInverted = !!f.suitInverted;
                                updated++;
                            }
                        }
                    } catch (_) {}
                    if ((i + 1) % 10 === 0 || i + 1 === samples.length) {
                        btn.textContent = `Re-extracting ${i + 1}/${samples.length}…`;
                    }
                }
                btn.disabled = false;
                btn.textContent = origTxt;
                if (updated > 0) {
                    await saveDatasetToDisk();
                    renderCoverageAndGallery();
                    if (editingSampleId) renderSampleEditor();
                    setDiskBadge(`Re-extracted ${updated} patches ✓ (Retrain Needed)`, true);
                }
            });
        }
        if ($('selEditSuit')) $('selEditSuit').addEventListener('change', renderSampleEditor);
        if ($('chkEditNegative')) {
            $('chkEditNegative').addEventListener('change', () => {
                if ($('chkEditNegative').checked) {
                    if ($('selEditRank')) $('selEditRank').value = '';
                    if ($('selEditSuit')) $('selEditSuit').value = '';
                }
                renderSampleEditor();
            });
        }
        if ($('btnSaveSampleEdit')) {
            $('btnSaveSampleEdit').addEventListener('click', async () => {
                const sm = editingSampleId ? (dataset.samples || []).find(x => x.id === editingSampleId) : null;
                if (!sm) return;
                const isNeg = !!($('chkEditNegative') && $('chkEditNegative').checked);
                const rVal = isNeg ? '' : ($('selEditRank') ? $('selEditRank').value : sm.rank);
                const sVal = isNeg ? '' : ($('selEditSuit') ? $('selEditSuit').value : sm.suit);
                if (!isNeg && !rVal && !sVal) {
                    alert('Select a Rank or Suit (or check NOT A CARD) before saving.');
                    return;
                }
                sm.isNegative = isNeg;
                sm.rank = rVal;
                sm.suit = sVal;
                if (editReextractedFeats) {
                    const round4 = (arr) => Array.from(arr, v => Math.round(v * 10000) / 10000);
                    const roundBox = (bx) => bx ? {
                        x: Math.round(bx.x * 1000) / 1000,
                        y: Math.round(bx.y * 1000) / 1000,
                        w: Math.round(bx.w * 1000) / 1000,
                        h: Math.round(bx.h * 1000) / 1000
                    } : null;
                    const f = editReextractedFeats;
                    if (Math.abs(editDeskewAngle) >= 0.01 && f.patchRgba && f.rw > 0 && f.rh > 0 && sm.patchFile) {
                        const pCv = document.createElement('canvas');
                        pCv.width = f.rw;
                        pCv.height = f.rh;
                        const pCtx = pCv.getContext('2d');
                        const pImg = pCtx.createImageData(f.rw, f.rh);
                        pImg.data.set(f.patchRgba);
                        pCtx.putImageData(pImg, 0, 0);
                        await uploadPatchPng(sm.patchFile, pCv.toDataURL('image/png'));
                        editPatchCanvas.width = f.rw;
                        editPatchCanvas.height = f.rh;
                        editPatchCtx.clearRect(0, 0, f.rw, f.rh);
                        editPatchCtx.drawImage(pCv, 0, 0);
                        editDeskewAngle = 0;
                        editPatchCacheBust = Date.now();
                    }
                    sm.rank20x24 = f.rank20x24 ? round4(f.rank20x24) : sm.rank20x24;
                    sm.suit16x16 = f.suit16x16 ? round4(f.suit16x16) : sm.suit16x16;
                    sm.rankFeat = f.rankFeat ? round4(f.rankFeat) : sm.rankFeat;
                    sm.suitFeat = f.suitFeat ? round4(f.suitFeat) : sm.suitFeat;
                    sm.validFeat = f.validFeat ? round4(f.validFeat) : sm.validFeat;
                    sm.rankBox = roundBox(f.rankBox);
                    sm.suitBox = roundBox(f.suitBox);
                    sm.rankInverted = !!f.rankInverted;
                    sm.suitInverted = !!f.suitInverted;
                    sm.customAnchors = editCustomAnchors ? JSON.parse(JSON.stringify(editCustomAnchors)) : null;
                    sm.customFlip = editCustomFlip ? Object.assign({}, editCustomFlip) : null;
                    editPreviewBoxes = { rankBox: sm.rankBox, suitBox: sm.suitBox };
                    editReextractedFeats = null;
                }
                sm.needsReview = false;
                sm.reviewed = true;
                fixedSampleIds.add(sm.id);
                await saveDatasetToDisk();
                renderCoverageAndGallery();
                setDiskBadge('Fix Saved ✓ (Retrain Needed)', true);
                renderSampleEditor();
            });
        }
        if ($('btnMarkSampleReviewed')) {
            $('btnMarkSampleReviewed').addEventListener('click', async () => {
                const sm = editingSampleId ? (dataset.samples || []).find(x => x.id === editingSampleId) : null;
                if (!sm) return;
                sm.needsReview = false;
                sm.reviewed = true;
                await saveDatasetToDisk();
                renderCoverageAndGallery();
                renderSampleEditor();
            });
        }
        if ($('btnFilterNewLive')) {
            $('btnFilterNewLive').addEventListener('click', () => {
                if ($('fltGalleryMode')) $('fltGalleryMode').value = 'live_new';
                renderSampleGalleryOnly();
            });
        }
        if ($('btnMarkAllLiveReviewed')) {
            $('btnMarkAllLiveReviewed').addEventListener('click', async () => {
                let changed = false;
                for (const sm of (dataset.samples || [])) {
                    if (isUnreviewedLiveSample(sm)) {
                        sm.needsReview = false;
                        sm.reviewed = true;
                        changed = true;
                    }
                }
                if (changed) {
                    await saveDatasetToDisk();
                    renderCoverageAndGallery();
                    if (editingSampleId) renderSampleEditor();
                }
            });
        }
        if ($('btnDeleteSampleEdit')) {
            $('btnDeleteSampleEdit').addEventListener('click', async () => {
                const sid = editingSampleId;
                const sm = sid ? (dataset.samples || []).find(x => x.id === sid) : null;
                if (!sm) return;
                closeSampleEditor();
                fixedSampleIds.delete(sid);
                dataset.samples = dataset.samples.filter(x => x.id !== sid);
                if (sm.patchFile) {
                    fetch(`/api/scanner/${activeModelType}/patches/${encodeURIComponent(sm.patchFile)}`, { method: 'DELETE' }).catch(() => {});
                }
                await saveDatasetToDisk();
                renderCoverageAndGallery();
            });
        }
        if ($('btnEditGoRetrain')) {
            $('btnEditGoRetrain').addEventListener('click', () => switchTab('train'));
        }
        if ($('btnBannerGoRetrain')) {
            $('btnBannerGoRetrain').addEventListener('click', () => switchTab('train'));
        }

        // Tab 4 Training & Benchmark
        $('btnRunTraining').addEventListener('click', runModelTraining);
        $('btnPublishModel').addEventListener('click', publishTrainedModel);
        $('btnRunClipBenchmark').addEventListener('click', runDeterministicClipBenchmark);
        $('btnDeleteClip').addEventListener('click', async () => {
            const id = $('selSavedClip').value;
            if (!id) return;
            await fetch(`/api/scanner/${activeModelType}/clips/${encodeURIComponent(id)}`, { method: 'DELETE' });
            savedClipIds = savedClipIds.filter(x => x !== id);
            populateSavedClipsDropdown();
        });

        // Fast Keyboard Labeling Shortcuts in Tab 2
        window.addEventListener('keydown', (e) => {
            if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
            if (e.key === ' ') {
                e.preventDefault();
                if (activeTab !== 'label') switchTab('label');
                toggleFreeze();
                return;
            }
            if (activeTab !== 'label' || !isFrozen) return;

            if (e.key === 'Tab' || e.key === ']' || e.key === '[') {
                const unsavedIndices = candidates.map((c, i) => (c.saved ? -1 : i)).filter(i => i >= 0);
                if (unsavedIndices.length === 0) return;
                e.preventDefault();
                const delta = (e.key === '[' || e.shiftKey) ? -1 : 1;
                const pos = unsavedIndices.indexOf(selectedCandIdx);
                const nextPos = pos < 0 ? 0 : (pos + delta + unsavedIndices.length) % unsavedIndices.length;
                selectedCandIdx = unsavedIndices[nextPos];
                renderFrozenLabelCanvas();
                renderCandidateStrip();
                renderInspector();
                return;
            }
            if (selectedCandIdx < 0 || !candidates[selectedCandIdx] || candidates[selectedCandIdx].saved) return;
            const cand = candidates[selectedCandIdx];

            if (e.key === 'n' || e.key === 'N') {
                e.preventDefault();
                cand.isNegative = !cand.isNegative;
                renderFrozenLabelCanvas();
                renderCandidateStrip();
                renderInspector();
                return;
            }
            if (SUIT_KEYS[e.key]) {
                e.preventDefault();
                cand.isNegative = false;
                cand.labelSuit = SUIT_KEYS[e.key];
                renderFrozenLabelCanvas();
                renderCandidateStrip();
                renderInspector();
                return;
            }
            if (RANK_KEYS[e.key]) {
                e.preventDefault();
                cand.isNegative = false;
                cand.labelRank = RANK_KEYS[e.key];
                renderFrozenLabelCanvas();
                renderCandidateStrip();
                renderInspector();
                return;
            }
            if (e.key === 'Enter') {
                e.preventDefault();
                saveSelectedCandidateToDisk();
            }
        });
    }

    bindAllEvents();
    loadModelStateFromDisk(activeModelType);
})();
