// This file was split from main.js during frontend refactor.
// It depends on shared globals declared in main.js (appState, $, request, helpers).

var appState = window.portalRuntimeContext.appState;
var $ = window.portalRuntimeContext.getById;
var recordingsFeatureLoadPromise = null;
let recordingsReloadPendingFor = null;
let recordingsReloadSequence = 0;

function ensureRecordingsFeatureLoaded() {
    if (typeof renderRecordings === 'function') {
        return Promise.resolve();
    }
    if (recordingsFeatureLoadPromise) {
        return recordingsFeatureLoadPromise;
    }

    recordingsFeatureLoadPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/static/js/recordings_feature.js?v=20261222-portal-row-new';
        script.async = true;
        script.addEventListener('load', () => resolve(), { once: true });
        script.addEventListener('error', () => {
            recordingsFeatureLoadPromise = null;
            reject(new Error('Recording feature script failed to load'));
        }, { once: true });
        document.head.appendChild(script);
    });

    return recordingsFeatureLoadPromise;
}

function canManageRecordings() {
    return canAccessAdmin() || appState.currentUserIsRecordingManager;
}

// 楽譜管理権限の判定（管理者または楽譜担当）。
// canManageSheets moved to feature module.


async function loadRecordings() {
    await ensureRecordingsFeatureLoaded();
    const data = await request('/api/recordings');
    appState.recordings = data.files || [];
    appState.recordingsLoaded = true;
    renderRecordings();
}

// loadSheets moved to feature module.


async function ensureRecordingsLoaded(options = {}) {
    await ensureRecordingsFeatureLoaded();
    const transition = appState.portalAuthTransition || 0;
    if (options.reload || (!appState.recordingsLoaded && recordingsReloadPendingFor === transition)) {
        const sequence = ++recordingsReloadSequence;
        const isCurrent = () => sequence === recordingsReloadSequence && (appState.portalAuthTransition || 0) === transition;
        recordingsReloadPendingFor = transition;
        appState.recordingsLoaded = false;
        let data;
        try {
            data = await request('/api/recordings', { _forceRevalidate: true, _allowCacheFallback: false });
        } catch (error) {
            if (error?.status != null || error?.portalContextChanged || !isCurrent()) throw error;
            const cached = await window.portalRuntimeContext.dbCache.getEntry('/api/recordings').catch(() => null);
            if (!isCurrent() || !Array.isArray(cached?.data?.files)) throw error;
            appState.recordings = cached.data.files;
            renderRecordings();
            return;
        }
        if (!isCurrent()) return;
        appState.recordings = data.files || [];
        appState.recordingsLoaded = true;
        recordingsReloadPendingFor = null;
        renderRecordings();
        return;
    }
    if (appState.recordingsLoaded) {
        renderRecordings();
        return;
    }
    ['songTreeMember', 'songTreeAdmin'].forEach((id) => {
        const container = $(id);
        if (container && !container.innerHTML.trim()) container.innerHTML = '<p class="text-muted mb-0">録音一覧を読み込み中です...</p>';
    });
    await loadRecordings();
    appState.recordingsLoaded = true;
    renderRecordings();
}

// ensureSheetsLoaded moved to feature module.

