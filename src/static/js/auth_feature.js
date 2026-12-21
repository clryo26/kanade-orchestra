// 認証 UI と端末認証のクライアント�E処琁E�� app.js から刁E��したモジュール、E

var appState = window.portalRuntimeContext.appState;
var $ = window.portalRuntimeContext.getById;

var PORTAL_AUTH_CHANGE_KEY = 'portalAuthChanged';
var EVA_FONT_URL = 'https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@500;700&family=Share+Tech+Mono&family=Shippori+Mincho+B1:wght@800&display=swap';

function portalThemeState() {
    return appState.portalTheme ??= {
        saved: null, available: false, applied: 'normal', draft: '', saving: false,
        temporaryNormal: false, published: false, assets: null, revision: 0, application: 0,
        controller: new AbortController(), metronomeDisplay: 'radar', displaySaving: false,
    };
}

function resetPortalTheme(refreshTools = false) {
    appState.portalTheme?.controller.abort();
    appState.portalTheme = null;
    setPortalThemeAppearance('normal', [], true, refreshTools);
    window.portalStartup?.clearThemeRetry?.();
    renderPortalThemeSettings();
}

function setPortalThemeAppearance(theme, fonts = [], authReset = false, refreshTools = !authReset) {
    const root = typeof document === 'undefined' ? null : document.documentElement;
    if (!root?.setAttribute || !root?.removeAttribute) return;
    const wasEva = root.dataset?.portalTheme === 'eva';
    if (theme === 'eva') {
        root.setAttribute('data-portal-theme', theme);
        root.setAttribute('data-eva-fonts', fonts.join(' '));
    } else {
        root.removeAttribute('data-portal-theme');
        root.removeAttribute('data-eva-fonts');
    }
    if ((wasEva || theme === 'eva') && typeof syncEvaThemeAppearance === 'function') {
        syncEvaThemeAppearance(theme === 'eva', authReset);
    } else if (authReset && typeof syncEvaRecordingAppearance === 'function') {
        syncEvaRecordingAppearance(false, true);
    }
    if (refreshTools && wasEva !== (theme === 'eva') && typeof syncPortalToolTheme === 'function') {
        syncPortalToolTheme();
    }
}

function loadThemeStylesheet(url, timeout, signal) {
    if (signal.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = url;
        const finish = (loaded) => {
            clearTimeout(timer);
            link.onload = link.onerror = null;
            if (!loaded) {
                link.remove();
                signal.removeEventListener('abort', cancel);
            }
            resolve(loaded);
        };
        const cancel = () => finish(false);
        const timer = setTimeout(cancel, timeout);
        link.onload = () => finish(true);
        link.onerror = cancel;
        signal.addEventListener('abort', cancel, { once: true });
        document.head.appendChild(link);
    });
}

async function prepareEvaFonts(signal) {
    const deadline = performance.now() + 3000;
    const loaded = await loadThemeStylesheet(EVA_FONT_URL, 3000, signal);
    if (!loaded || !document.fonts || signal.aborted) return [];
    const ready = new Set();
    const faces = [
        ['body', ['500 16px "Barlow Condensed"', '700 16px "Barlow Condensed"'], 'EVA 012 ABC'],
        ['heading', ['800 16px "Shippori Mincho B1"'], document.body.textContent + '奏オケ画面テーマ通常設定'],
        ['mono', ['400 16px "Share Tech Mono"'], '0123456789'],
    ];
    let timer;
    let cancel;
    try {
        await Promise.race([
            Promise.all(faces.map(async ([key, specs, sample]) => {
                try {
                    const groups = await Promise.all(specs.map((spec) => document.fonts.load(spec, sample)));
                    if (performance.now() <= deadline && groups.every((group) => group.length)) ready.add(key);
                } catch { /* This family stays on its fallback for this application. */ }
            })),
            new Promise((resolve) => {
                cancel = resolve;
                signal.addEventListener('abort', cancel, { once: true });
                timer = setTimeout(resolve, Math.max(0, deadline - performance.now()));
            }),
        ]);
        return [...ready];
    } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
    }
}

function prepareEvaTheme(state) {
    if (state.assets) return state.assets;
    const attempt = new AbortController();
    const signal = state.controller.signal;
    const cancel = () => attempt.abort();
    signal.addEventListener('abort', cancel, { once: true });
    attempt.signal.addEventListener('abort', () => signal.removeEventListener('abort', cancel), { once: true });
    state.assetAttempt = attempt;
    state.assets = (async () => {
        const fonts = prepareEvaFonts(attempt.signal);
        if (!await loadThemeStylesheet('/static/css/eva_theme.css?v=20261221-portal-new', 5000, attempt.signal)) {
            cancel();
            if (state.assetAttempt === attempt) state.assets = null;
            return null;
        }
        return await fonts;
    })();
    return state.assets;
}

function applyPortalTheme(state, theme, fonts) {
    state.applied = theme;
    if (theme === 'eva' && state.published && appState.evaHomeReadyAuth
        && typeof portalExtraAuthContext === 'function') {
        // A refreshed auth generation can publish a theme without re-entering the portal.
        appState.evaHomeReadyAuth = portalExtraAuthContext();
    }
    setPortalThemeAppearance(theme, fonts);
    if (theme === 'normal') {
        state.assetAttempt?.abort();
        state.assetAttempt = null;
        state.assets = null;
    }
    renderPortalThemeSettings();
}

function receivePortalTheme(theme, revision, metronomeDisplay) {
    if (appState.portalThemeSuspended) return;
    const state = portalThemeState();
    if (revision !== undefined && (revision !== state.revision || state.saving)) return;
    const application = ++state.application;
    const previouslyAvailable = state.available;
    const previous = state.saved;
    state.available = theme === 'normal' || theme === 'eva';
    if (state.available) state.saved = theme;
    if (theme === 'eva' && !state.displaySaving) {
        state.metronomeDisplay = metronomeDisplay === 'scope' ? 'scope' : 'radar';
        document.dispatchEvent?.(new Event('portal-metronome-display'));
    }
    if (!state.available || !previouslyAvailable || previous !== state.saved) state.draft = state.saved || '';
    renderPortalThemeSettings();
    if (!state.published || !state.available || state.temporaryNormal) return;
    if (theme === 'normal') {
        if (state.applied !== 'normal') applyPortalTheme(state, 'normal');
    } else if (state.applied !== 'eva') {
        void prepareEvaTheme(state).then((fonts) => {
            if (appState.portalTheme === state && state.application === application) {
                if (fonts) applyPortalTheme(state, 'eva', fonts);
                else renderPortalThemeSettings();
            }
        });
    }
}

async function savePortalMetronomeDisplay(display) {
    const state = appState.portalTheme;
    const generation = appState.portalAuthGeneration;
    if (!generation || state?.saved !== 'eva' || state.applied !== 'eva' || state.displaySaving
        || state.saving || !['radar', 'scope'].includes(display) || state.metronomeDisplay === display) return;
    state.displaySaving = true;
    state.pendingDisplay = display;
    state.revision++;
    const current = () => appState.portalTheme === state && appState.portalAuthGeneration === generation;
    renderPortalThemeSettings();
    document.dispatchEvent(new Event('portal-metronome-display'));
    try {
        const response = await fetchWithTimeout('/api/auth/theme/metronome-display', {
            method: 'PUT', cache: 'no-store', signal: state.controller.signal,
            headers: { 'Content-Type': 'application/json', 'X-Device-Id': portalDeviceId(), 'X-Auth-Generation': generation },
            body: JSON.stringify({ metronome_display: display }),
        }, PORTAL_TIMEOUT_MUTATION);
        const result = await response.json();
        if (!current()) return;
        if (!response.ok || result.metronome_display !== display) throw new Error('save failed');
        state.metronomeDisplay = display;
    } catch (_) {
        if (current()) showAlert('表示方式を保存できませんでした。再試行してください。', 'danger');
    } finally {
        state.displaySaving = false;
        state.pendingDisplay = undefined;
        state.revision++;
        if (current()) {
            renderPortalThemeSettings();
            document.dispatchEvent(new Event('portal-metronome-display'));
        }
    }
}

function renderPortalThemeSettings(opening = false) {
    const byId = window.portalRuntimeContext.getById;
    const form = byId?.('portalThemeForm');
    const save = byId?.('portalThemeSave');
    const status = byId?.('portalThemeStatus');
    if (!form?.querySelectorAll || !save || !status) return;
    const state = appState.portalTheme;
    const generation = appState.portalAuthGeneration || '';
    if (opening && state && !state.saving) state.draft = state.saved || '';
    const enabled = Boolean(state?.available && !state.saving && !state.displaySaving);
    for (const radio of form.querySelectorAll('input[name="portal-theme"]')) {
        radio.checked = state?.draft === radio.value;
        radio.disabled = !enabled;
    }
    save.disabled = !enabled;
    status.textContent = !state?.available
        ? '画面テーマの設定を取得できません。' + (state?.saved ? ' 最後に確認できた設定を表示しています。' : '')
        : state.saved === 'eva' && state.applied === 'normal'
            ? '保存済みの設定は EVA です。現在は通常で表示しています。' : '';
    form.onchange = (event) => {
        if (!enabled || appState.portalTheme !== state) return;
        state.draft = event.target.value;
        if (state.draft === 'eva') void prepareEvaTheme(state);
    };
    form.onsubmit = (event) => {
        event.preventDefault();
        void savePortalTheme(state, generation);
    };
}

async function savePortalTheme(state, generation) {
    if (!state?.available || state.saving || state.displaySaving || !state.draft || appState.portalTheme !== state
        || (appState.portalAuthGeneration || '') !== generation) return;
    const theme = state.draft;
    const deviceId = portalDeviceId();
    state.saving = true;
    state.revision++;
    state.application++;
    renderPortalThemeSettings();
    try {
        const fonts = theme === 'eva' ? await prepareEvaTheme(state) : [];
        if (appState.portalTheme !== state) return;
        if (!fonts) throw new Error('EVA の配色を読み込めませんでした。再試行してください。');
        const response = await fetchWithTimeout('/api/auth/theme', {
            method: 'PUT', cache: 'no-store', signal: state.controller.signal,
            headers: { 'Content-Type': 'application/json', 'X-Device-Id': deviceId, 'X-Auth-Generation': generation },
            body: JSON.stringify({ theme }),
        }, PORTAL_TIMEOUT_MUTATION);
        const result = await response.json().catch(() => ({}));
        if (appState.portalTheme !== state) return;
        if (!response.ok || result.theme !== theme) {
            throw new Error(typeof result.detail === 'string' ? result.detail : '画面テーマを保存できませんでした。再試行してください。');
        }
        state.saved = theme;
        if (theme === 'eva') state.metronomeDisplay = result.metronome_display === 'scope' ? 'scope' : 'radar';
        state.temporaryNormal = false;
        applyPortalTheme(state, theme, fonts);
        showAlert('画面テーマを保存しました', 'success');
    } catch (error) {
        if (appState.portalTheme === state) showAlert(error.message || '画面テーマを保存できませんでした。', 'danger');
    } finally {
        state.revision++;
        state.saving = false;
        if (appState.portalTheme === state) renderPortalThemeSettings();
    }
}

function portalDeviceName() {
    const platform = navigator.platform || 'unknown';
    const language = navigator.language || '';
    return `${platform}${language ? ` / ${language}` : ''}`;
}

function portalDeviceId() {
    let deviceId = localStorage.getItem(window.portalRuntimeContext.PORTAL_DEVICE_ID_KEY);
    if (!deviceId) {
        deviceId = window.crypto?.randomUUID ? window.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        localStorage.setItem(window.portalRuntimeContext.PORTAL_DEVICE_ID_KEY, deviceId);
    }
    return deviceId;
}

function normalizePortalPassword(value) {
    return String(value || '').normalize('NFKC').replace(/[\u200b-\u200d\u2060\ufeff]/g, '').trim();
}

function normalizePortalPasswordInput(input) {
    if (!input) return '';
    const normalized = normalizePortalPassword(input.value);
    if (input.value !== normalized) input.value = normalized;
    return normalized;
}

function bindPortalPasswordNormalization(input) {
    if (!input) return;
    input.setAttribute('inputmode', 'latin');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('spellcheck', 'false');
    input.addEventListener('input', () => normalizePortalPasswordInput(input));
    input.addEventListener('blur', () => normalizePortalPasswordInput(input));
}

// 認証状態を3値で返す:
//   authenticated  : API正常応答かつ認証済み
//   unauthenticated: ローカル認証惁E��なし、また�E明確な未認証レスポンス
//   unavailable    : タイムアウト�Eネットワークエラー等で認証の成否不�E
async function isPortalAuthenticated(options = {}) {
    const forceVerify = options.forceVerify === true;
    // メモリ上に認証済みフラグがある場合�EAPI呼出し不要E
    if (appState.portalAuthVerified && !forceVerify) {
        if (window.portalStartup) window.portalStartup.mark('AUTH_END', { status: 'authenticated' });
        return { status: 'authenticated', device: null, error: null };
    }
    const deviceId = localStorage.getItem(window.portalRuntimeContext.PORTAL_DEVICE_ID_KEY);
    if (!deviceId || localStorage.getItem(window.portalRuntimeContext.PORTAL_AUTH_KEY) !== 'true') {
        if (window.portalStartup) window.portalStartup.mark('AUTH_END', { status: 'unauthenticated' });
        return { status: 'unauthenticated', device: null, error: null };
    }
    try {
        const response = await fetchPortalSessionCheck(deviceId, options);
        if (!portalAuthCheckIsCurrent(response)) {
            // A logout in another tab is known locally, not a network failure.
            // Discard the old response without clearing/applying a newer login.
            if (localStorage.getItem(window.portalRuntimeContext.PORTAL_AUTH_KEY) !== 'true') {
                if (window.portalStartup) window.portalStartup.mark('AUTH_END', { status: 'unauthenticated' });
                return { status: 'unauthenticated', device: null, error: null };
            }
            throw new Error('Authentication context changed');
        }
        // 401/403/404は明確な未認証: 認証状態をクリアする
        if (response.status === 401 || response.status === 403 || response.status === 404) {
            clearPortalAuthState();
            notePortalAuthCheckCleared(response);
            if (window.portalStartup) window.portalStartup.mark('AUTH_END', { status: 'unauthenticated' });
            return { status: 'unauthenticated', device: null, error: null };
        }
        if (!response.ok) {
            // サーバ�Eエラー: 通信はできたが�E否不�E
            if (window.portalStartup) window.portalStartup.mark('AUTH_END', { status: 'unavailable' });
            const error = new Error(response.portalRetryWait?.message || `HTTP ${response.status}`);
            if (response.portalRetryWait) error.portalRetryWait = response.portalRetryWait;
            return { status: 'unavailable', device: null, error };
        }
        const result = response.payload;
        if (!result || !result.authenticated) {
            clearPortalAuthState();
            notePortalAuthCheckCleared(response);
            if (window.portalStartup) window.portalStartup.mark('AUTH_END', { status: 'unauthenticated' });
            return { status: 'unauthenticated', device: null, error: null };
        }
        applyPortalAuthDevice(result.device || {}, response.context.themeRevision);
        notePortalAuthCheckApplied(response);
        if (window.portalStartup) window.portalStartup.mark('AUTH_END', { status: 'authenticated' });
        return { status: 'authenticated', device: result.device || null, error: null };
    } catch (e) {
        // タイムアウト�Eネットワークエラー: 認証状態を変更しなぁE
        if (window.portalStartup) window.portalStartup.mark('AUTH_END', { status: 'unavailable' });
        return { status: 'unavailable', device: null, error: e };
    }
}

function showPortalLogin() {
    resetPortalTheme();
    // Panels are hidden directly here (also on session expiry): release the tuner's microphone first.
    if (typeof window.portalTunerLeave === 'function') window.portalTunerLeave('login');
    closePortalDrawer();
    if ($('portalDrawerToggle')) $('portalDrawerToggle').hidden = true;
    $('adminPanel').hidden = true;
    $('memberPanel').hidden = true;
    if ($('systemPanel')) $('systemPanel').hidden = true;
    let loginPanel = $('portalLoginPanel');
    if (!loginPanel) {
        const main = document.querySelector('main');
        main.insertAdjacentHTML('afterbegin', `
            <section id="portalLoginPanel" class="panel portal-login-panel">
                <div class="portal-login-box">
                    <div id="portalLoginForm">
                        <h1 id="portalLoginTitle">${escapeHtml(portalTitleText())}</h1>
                        <label class="form-label" for="portalNameInput">名前</label>
                        <input class="form-control" id="portalNameInput" type="text" autocomplete="name" placeholder="漢字またはふりがな">
                        <label class="form-label mt-3" for="portalPartInput">パート</label>
                        <select class="form-select" id="portalPartInput"></select>
                        <label class="form-label mt-3" for="portalPasswordInput">パスワード</label>
                        <input class="form-control" id="portalPasswordInput" type="password" autocomplete="current-password" inputmode="latin" autocapitalize="off" autocorrect="off" spellcheck="false">
                        <button class="btn btn-primary w-100 mt-3" id="portalLoginBtn" type="button">ログイン</button>
                        <div class="portal-login-actions mt-3">
                            <button class="btn btn-outline-success btn-sm" id="portalLoginReloadBtn" type="button">更新</button>
                            <span class="revision-inline">Rev. <span data-revision-number>${escapeHtml(currentRevisionText())}</span></span>
                        </div>
                    </div>
                    <div id="portalPasswordSetupForm" hidden>
                        <h1>パスワード登録</h1>
                        <p class="text-muted small mb-3">団員情報に名前が見つかりました。個人用パスワードを登録してください。</p>
                        <input type="hidden" id="portalSetupName">
                        <input type="hidden" id="portalSetupPart">
                        <label class="form-label" for="portalNewPasswordInput">新しいパスワード</label>
                        <input class="form-control" id="portalNewPasswordInput" type="password" autocomplete="new-password" inputmode="latin" autocapitalize="off" autocorrect="off" spellcheck="false">
                        <label class="form-label mt-3" for="portalNewPasswordConfirmInput">新しいパスワード（確認）</label>
                        <input class="form-control" id="portalNewPasswordConfirmInput" type="password" autocomplete="new-password" inputmode="latin" autocapitalize="off" autocorrect="off" spellcheck="false">
                        <button class="btn btn-primary w-100 mt-3" id="portalPasswordSetupBtn" type="button">登録</button>
                        <button class="btn btn-outline-secondary w-100 mt-2" id="portalBackToLoginBtn" type="button">ログインに戻る</button>
                    </div>
                </div>
            </section>
        `);
        loginPanel = $('portalLoginPanel');
        refreshPartSelectOptions();
        applyOrgSettings();
        updateCloudRunRevision();
        $('portalLoginBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '確認中...', handlePortalLogin));
        $('portalLoginReloadBtn').addEventListener('click', () => {
            setLoadingBar('更新中...');
            window.location.reload();
        });
        $('portalPasswordSetupBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '登録中...', handleMemberPasswordSetup));
        $('portalBackToLoginBtn').addEventListener('click', showPortalLoginForm);
        ['portalPasswordInput', 'portalNewPasswordInput', 'portalNewPasswordConfirmInput'].forEach((id) => bindPortalPasswordNormalization($(id)));
        ['portalNameInput', 'portalPasswordInput'].forEach((id) => $(id).addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                $('portalLoginBtn').click();
            }
        }));
        ['portalNewPasswordInput', 'portalNewPasswordConfirmInput'].forEach((id) => $(id).addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                $('portalPasswordSetupBtn').click();
            }
        }));
    }
    loginPanel.hidden = false;
    showPortalLoginForm();
}

async function handlePortalLogin() {
    const nameInput = $('portalNameInput');
    const partInput = $('portalPartInput');
    const passwordInput = $('portalPasswordInput');
    if (!nameInput || !partInput || !passwordInput) return;
    const name = nameInput.value.trim();
    const part = partInput.value;
    // hidden admin は大斁E��小文字�E全角半角�E揺れを吸収して判定する、E
    const normalizedName = String(name || '').normalize('NFKC').replace(/[\u200b-\u200d\u2060\ufeff\s\u3000]+/g, '').toLowerCase();
    const isHiddenAdmin = normalizedName === 'administrator';
    const password = normalizePortalPasswordInput(passwordInput);
    if (!name || !password || (!isHiddenAdmin && !part)) {
        showAlert('名前、パート、パスワードを入力してください', 'warning');
        return;
    }
    advancePortalAuthTransition();
    const transition = appState.portalAuthTransition;
    const response = await fetchWithTimeout('/api/auth/portal-login', jsonOptions('POST', {
        name,
        part,
        password,
        device_id: portalDeviceId(),
        device_name: portalDeviceName(),
        user_agent: navigator.userAgent || ''
    }), PORTAL_TIMEOUT_MUTATION);
    const result = await response.json().catch(() => ({}));
    if (transition !== appState.portalAuthTransition) return;
    if (!response.ok) {
        const detail = typeof result === 'object' && result.detail ? String(result.detail) : '';
        const message = detail || (response.status === 404 ? '該当する団員が見つかりません' : '名前またはパスワードが違います');
        showAlert(message, 'danger');
        passwordInput.value = '';
        return;
    }
    if (result.needs_password_setup) {
        showMemberPasswordSetup(name, part);
        return;
    }
    appState.portalAuthGeneration = result.authenticated_at || '';
    appState.currentUserPermission = result.permission || '';
    appState.currentUserMemberId = result.member_id ?? null;
    appState.currentUserName = result.member_name || '';
    appState.currentUserPart = result.member_part || part || '';
    appState.currentUserHiddenUser = Boolean(result.hidden_user);
    appState.currentUserIsRecordingManager = Boolean(result.is_recording_manager);
    appState.currentUserIsSheetManager = Boolean(result.is_sheet_manager);
    localStorage.setItem(window.portalRuntimeContext.PORTAL_AUTH_KEY, 'true');
    appState.portalAuthVerified = true;
    appState.lastPortalSessionVerifiedAt = Date.now();
    localStorage.setItem(PORTAL_AUTH_CHANGE_KEY, window.crypto?.randomUUID?.() || String(Math.random()));
    receivePortalTheme(result.theme, undefined, result.metronome_display);
    try {
        await enterPortal();
    } catch (e) {
        console.error('enterPortal failed after login:', e);
        showAlert(e.message || 'データの読み込みに失敗しました。もう一度試行してください。', 'danger');
    }
}

function showPortalLoginForm() {
    if ($('portalLoginForm')) $('portalLoginForm').hidden = false;
    if ($('portalPasswordSetupForm')) $('portalPasswordSetupForm').hidden = true;
    if ($('portalPasswordInput')) $('portalPasswordInput').value = '';
    if ($('portalPartInput')) $('portalPartInput').value = '';
    $('portalNameInput')?.focus();
}

function showMemberPasswordSetup(name, part = '') {
    if ($('portalLoginForm')) $('portalLoginForm').hidden = true;
    if ($('portalPasswordSetupForm')) $('portalPasswordSetupForm').hidden = false;
    if ($('portalSetupName')) $('portalSetupName').value = name;
    if ($('portalSetupPart')) $('portalSetupPart').value = part;
    if ($('portalNewPasswordInput')) $('portalNewPasswordInput').value = '';
    if ($('portalNewPasswordConfirmInput')) $('portalNewPasswordConfirmInput').value = '';
    $('portalNewPasswordInput')?.focus();
}

async function handleMemberPasswordSetup() {
    const name = $('portalSetupName')?.value || $('portalNameInput')?.value.trim() || '';
    const part = $('portalSetupPart')?.value || $('portalPartInput')?.value || '';
    const password = normalizePortalPasswordInput($('portalNewPasswordInput'));
    const confirmPassword = normalizePortalPasswordInput($('portalNewPasswordConfirmInput'));
    if (!password) {
        showAlert('新しいパスワードを入力してください', 'warning');
        return;
    }
    if (password !== confirmPassword) {
        showAlert('確認用パスワードが一致しません', 'warning');
        return;
    }
    await request('/api/auth/member-password', jsonOptions('POST', { name, part, password }));
    showAlert('パスワードを登録しました。もう一度ログインしてください。', 'success');
    showPortalLoginForm();
}

async function logoutPortal() {
    appState.portalThemeSuspended = true;
    advancePortalAuthTransition();
    // Release the microphone before awaiting the notification shutdown below.
    if (typeof window.portalTunerLeave === 'function') window.portalTunerLeave('logout');
    if (localStorage.getItem('portalPushMemberId')) {
        try {
            await ensureNotificationsLoaded();
            await window.PortalNotifications.beforeLogout();
        } catch { showAlert('通知停止を確認できませんでした。ブラウザの設定を確認してください。', 'warning'); }
    }
    // Remove this member's preview before clearing identity on a shared device.
    // Re-login changes the auth generation, so startup speed is barely affected.
    if (window.portalRuntimeContext?.dbCache) {
        window.portalRuntimeContext.dbCache.delete('/api/bootstrap-lite').catch(() => {});
    }
    localStorage.removeItem(window.portalRuntimeContext.PORTAL_AUTH_KEY);
    localStorage.removeItem('userRole');
    appState.portalAuthGeneration = '';
    appState.portalAuthVerified = false;
    appState.lastPortalSessionVerifiedAt = 0;
    appState.lastEssentialDataLoadedAt = 0;
    appState.currentUserMemberId = null;
    appState.currentUserName = '';
    appState.currentUserPermission = '';
    appState.currentUserPart = '';
    appState.currentUserHiddenUser = false;
    appState.currentUserIsRecordingManager = false;
    appState.currentUserIsSheetManager = false;
    closePortalDrawer();
    if (typeof resetPortalDataForAccountChange === 'function') resetPortalDataForAccountChange();
    showPortalLogin();
    appState.portalThemeSuspended = false;
}
