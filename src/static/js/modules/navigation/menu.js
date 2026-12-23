// Navigation menu helpers split from modules/navigation.js.
// Keep global names for compatibility with legacy non-module loading.

var appState = window.portalRuntimeContext.appState;
var $ = window.portalRuntimeContext.getById;

function isPortalMenuVisible(key) {
    // Visibility never grants access, and the recovery entry is always retained.
    return key === 'system' || appState.menuVisibility?.[key] !== false;
}

function applyPortalMenuVisibility(settings) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return;
    appState.menuVisibility = Object.fromEntries(
        Object.entries(settings).filter(([, value]) => typeof value === 'boolean')
    );
    // Only the shared main menus change; toolbars, tabs and routes stay intact.
    renderMenuGroups($('portalHomeMenu'));
    renderPortalDrawerMenu();
}

function updateManagerNavigationVisibility() {
    const uploadButton = $('memberUploadAdminBtn');
    const canManageRecordingsNow = typeof canManageRecordings === 'function'
        ? canManageRecordings()
        : (canAccessAdmin() || appState.currentUserIsRecordingManager);
    if (uploadButton) uploadButton.hidden = !canManageRecordingsNow;
    const sheetButton = $('memberSheetAdminBtn');
    const canManageSheetsNow = typeof canManageSheets === 'function'
        ? canManageSheets()
        : (canAccessAdmin() || appState.currentUserIsSheetManager);
    if (sheetButton) sheetButton.hidden = !canManageSheetsNow;
    document.querySelectorAll('#memberPanel [data-tab]').forEach((button) => {
        const tabName = button.dataset.tab || '';
        if (EXTRA_RESTRICTED_MEMBER_TABS.has(tabName)) button.hidden = isExtraRestrictedMemberTab(tabName);
    });
}

function portalMenuGroups(options = {}) {
    const paymentAlert = typeof evaThemeActive === 'function' && evaThemeActive()
        ? Boolean(evaPaymentAlert()?.hasAlert)
        : paymentAlertInfo().hasAlert;
    const canManageRecordingsNow = typeof canManageRecordings === 'function'
        ? canManageRecordings()
        : (canAccessAdmin() || appState.currentUserIsRecordingManager);
    const canManageSheetsNow = typeof canManageSheets === 'function'
        ? canManageSheets()
        : (canAccessAdmin() || appState.currentUserIsSheetManager);
    const settingItems = [
        { tab: 'notification-settings', label: '通知設定' },
        { tab: 'theme-settings', label: '画面テーマ' },
        canManageRecordingsNow ? { tab: 'upload', label: '録音管理', admin: true } : null,
        canManageSheetsNow ? { tab: 'sheet-admin', label: '楽譜管理', admin: true } : null,
        canAccessAdmin() ? { action: 'admin', label: '管理者メニュー', admin: true } : null,
        canAccessSystemAdmin() ? { action: 'system', label: 'システム管理', admin: true } : null,
    ].filter(Boolean);
    return [
        {
            title: '練習情報', evaTitle: '訓練',
            items: [
                { tab: 'member-schedule', label: '練習予定' },
                { tab: 'member-practice-instruction', label: '練習指示' },
                { tab: 'member-recording', label: '録音部屋' },
                { tab: 'member-part-info', label: 'パート情報' },
            ],
        },
        {
            title: '演奏会情報', evaTitle: '作戦',
            items: [
                { tab: 'member-performance', label: '次回演奏会' },
                { tab: 'member-flyer-distribution', label: 'チラシ配布' },
                { tab: 'member-performance-day', label: '本番情報' },
                { tab: 'member-piece-info', label: '楽曲情報' },
                { tab: 'member-sheet', label: '楽譜ライブラリ' },
                { tab: 'member-casting', label: '乗り番表' },
            ],
        },
        {
            title: '団員情報', evaTitle: '人員',
            items: [
                { tab: 'member-intro', label: '団員紹介' },
                { tab: 'member-payment', label: '支払状況', alert: paymentAlert },
            ],
        },
        {
            title: `${orgShortName()}情報`, evaTitle: '組織',
            items: [
                { tab: 'member-event', label: 'イベント調整' },
                { tab: 'member-sns', label: 'SNS' },
                { tab: 'member-date-adjustment', label: '日程調整' },
                { tab: 'member-desired-piece', label: '演奏希望曲' },
            ],
        },
        {
            title: '記録',
            items: [
                { tab: 'member-promotion', label: '宣伝' },
                { tab: 'member-album', label: 'アルバム' },
                { tab: 'member-concert-record', label: '演奏会記録' },
            ],
        },
        { title: 'ツール', evaTitle: '道具', items: [{ tab: 'member-tuner', label: 'チューナー' }, { tab: 'member-metronome', label: 'メトロノーム' }] },
        {
            title: '設定',
            items: settingItems,
        },
    ].map((group) => ({ ...group, items: visibleMemberMenuItems(group.items)
        .map((item) => ({ ...item, key: item.tab || item.action }))
        .filter((item) => options.includeHidden === true || isPortalMenuVisible(item.key)) }))
        .filter((group) => group.items.length);
}

function renderMenuGroups(container) {
    if (!container) return;
    const eva = typeof evaThemeActive === 'function' && evaThemeActive();
    const groups = portalMenuGroups();
    const evaNavigation = eva && ['evaSidebar', 'portalDrawerMenu'].includes(container.id);
    const menuHTML = groups.map((group) => `
        <section class="portal-menu-group">
            <h3>${escapeHtml((evaNavigation && group.evaTitle) || group.title)}</h3>
            <div class="portal-menu-grid">
                ${group.items.map((item) => `
                    <button class="portal-menu-button${item.admin ? ' admin' : ''}${item.alert ? ' alert-blink' : ''}" type="button" ${item.tab ? `data-home-tab="${escapeHtml(item.tab)}"` : ''} ${item.action ? `data-home-${escapeHtml(item.action)}` : ''}>
                        <span>${escapeHtml(item.label)}</span>
                    </button>
                `).join('')}
            </div>
        </section>
    `).join('');
    const actionsHTML = `
        <section class="portal-menu-actions-section">
            <div class="portal-drawer-actions">
                <button class="btn btn-outline-primary" data-drawer-action="manual" type="button">マニュアル</button>
                <button class="btn btn-outline-danger" data-drawer-action="logout" type="button">ログアウト</button>
                <button class="btn btn-outline-success" data-drawer-action="reload" type="button">更新</button>
            </div>
            <div class="portal-drawer-meta d-flex align-items-center justify-content-end gap-2 mt-2">
                <span class="revision-inline">Rev. <span data-revision-number>${escapeHtml(currentRevisionText())}</span></span>
                <button class="desktop-improvement-link" data-drawer-action="improvement" type="button">改善案</button>
            </div>
        </section>
    `;

    const home = evaNavigation
        ? '<button class="portal-menu-button eva-menu-home" type="button" data-home-tab="member-home">ホーム</button>'
        : '';
    container.innerHTML = home + menuHTML + actionsHTML;
    updateCloudRunRevision();

    container.querySelectorAll('[data-home-tab]').forEach((button) => {
        button.addEventListener('click', () => {
            closePortalDrawer();
            openPortalMenuTab(button.dataset.homeTab || 'member-home');
        });
    });
    const adminButton = container.querySelector('[data-home-admin]');
    if (adminButton) adminButton.addEventListener('click', () => {
        closePortalDrawer();
        requestAdminPanel();
    });
    const systemButton = container.querySelector('[data-home-system]');
    if (systemButton) systemButton.addEventListener('click', () => {
        closePortalDrawer();
        showSystemPanel();
    });

    const manualButton = container.querySelector('[data-drawer-action="manual"]');
    if (manualButton) manualButton.addEventListener('click', () => {
        closePortalDrawer();
        showMemberTab('member-manual');
    });

    const logoutButton = container.querySelector('[data-drawer-action="logout"]');
    if (logoutButton) logoutButton.addEventListener('click', logoutPortal);

    const reloadButton = container.querySelector('[data-drawer-action="reload"]');
    if (reloadButton) reloadButton.addEventListener('click', (event) => {
        event.stopPropagation();
        reloadPortalFromMenu();
    });

    const improvementButton = container.querySelector('[data-drawer-action="improvement"]');
    if (improvementButton) improvementButton.addEventListener('click', () => {
        closePortalDrawer();
        void requestImprovementSuggestions();
    });

    updateCloudRunRevision();
    if (eva && container.id === 'portalHomeMenu') {
        renderMenuGroups($('evaSidebar'));
        renderEvaHomeStatus(groups);
    }
    renderPortalNewBadges(container);
}

function reloadPortalFromMenu() {
    setLoadingBar('更新中...');
    void refreshPortalWithRevisionCheck();
}

const partInfoItems = [{ tab: 'member-bowing', label: 'ボウイング' }];

function renderPartInfoView() {
    const container = $('memberPartInfo');
    if (!container) return;
    const grid = document.createElement('div');
    grid.className = 'portal-menu-grid';
    partInfoItems.forEach(({ tab, label }) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'portal-menu-button';
        button.textContent = label;
        button.addEventListener('click', () => openPortalMenuTab(tab));
        grid.appendChild(button);
    });
    container.replaceChildren(grid);
}

function openPortalMenuTab(tabName) {
    const defaultPatch = {
        'member-piece-info': { selectedPieceInfoContext: null, pieceInfoEditing: false },
        'member-practice-instruction': { selectedPracticeInstructionContext: null, practiceInstructionEditing: false }
    };
    const patch = window.FrontendTestableLogic?.portalMenuStatePatch
        ? window.FrontendTestableLogic.portalMenuStatePatch(tabName)
        : (defaultPatch[tabName] || {});
    Object.assign(appState, patch);
    if (tabName === 'member-album') {
        const albumTabButton = document.querySelector('#memberPanel [data-tab="member-album"]');
        if (albumTabButton) {
            albumTabButton.click();
            return;
        }
    }
    showMemberTab(tabName);
}

function renderPortalDrawerMenu() {
    renderMenuGroups($('portalDrawerMenu'));
}

const portalNewScreens = new Set([
    'member-schedule', 'member-practice-instruction', 'member-recording', 'member-part-info',
    'member-performance-day', 'member-sheet', 'member-intro', 'member-event', 'member-date-adjustment',
]);

function createPortalNewState() {
    return {
        screens: new Map(), opened: new Map(), pending: new Map(), clock: null, loading: null, expiry: null,
        rows: new Map(), serverRows: false, visits: new Map(),
    };
}

let portalNewState = createPortalNewState();

function portalNewDeviceId() {
    return localStorage.getItem(window.portalRuntimeContext?.PORTAL_DEVICE_ID_KEY) || '';
}

function portalNewRequest(path, device, options = {}) {
    return fetchWithTimeout('/api/portal-updates' + path, {
        ...options,
        cache: 'no-store',
        headers: { 'X-Device-Id': device, ...options.headers },
    }, 5000);
}

function portalNewTime(state, at) {
    if (!state.clock) return null;
    return state.clock.time + ((at ?? performance.now()) - state.clock.received);
}

function portalBadgeVisible(state, key, now) {
    const item = state.screens.get(key);
    const opened = state.opened.get(key);
    return Boolean(item && now !== null && item.expires > now
        && (opened === undefined || item.updated > (opened.time ?? portalNewTime(state, opened.at))));
}

function settlePortalNewVisit(state, key, visit, hasRows = state.serverRows) {
    const now = portalNewTime(state);
    const boundary = visit.boundary ?? (visit.previousAt === undefined ? undefined : portalNewTime(state, visit.previousAt));
    // Part info only links to bowings, which already track new files separately.
    if (hasRows && key !== 'member-part-info') {
        for (const [id, item] of state.rows.get(key) || []) {
            if (item.expires > now && (boundary == null || item.updated > boundary)) {
                visit.rows.set(id, item.expires);
            }
        }
    }
    visit.pending = false;
}

function portalRowNewVisible(screen, rowId) {
    const state = portalNewState;
    const visit = state.visits.get(screen);
    return Boolean(visit && !visit.pending && visit.rows.get(String(rowId)) > portalNewTime(state));
}

function renderPortalNewRowBadges(root = document) {
    for (const title of root.querySelectorAll?.('[data-portal-new-screen][data-portal-new-row]') || []) {
        const badge = title.querySelector?.(':scope > .portal-new-row-badge');
        if (portalRowNewVisible(title.dataset?.portalNewScreen, title.dataset?.portalNewRow)) {
            if (badge) continue;
            const label = document.createElement('span');
            label.className = 'portal-new-badge portal-new-row-badge';
            label.textContent = 'NEW';
            title.append(label);
        } else {
            badge?.remove();
        }
    }
}

function renderPortalNewBadges(root = document) {
    const state = portalNewState;
    if (state.expiry !== null) clearTimeout(state.expiry);
    const now = portalNewTime(state);
    for (const [key, item] of state.screens) {
        if (item.expires <= now) state.screens.delete(key);
    }
    const selector = '[data-home-tab], [data-eva-shortcut]';
    const buttons = new Set(document.querySelectorAll?.(selector) || []);
    if (root !== document) for (const button of root.querySelectorAll?.(selector) || []) buttons.add(button);
    buttons.forEach(button => {
        const key = button.dataset?.homeTab || button.dataset?.evaShortcut;
        const badge = button.querySelector?.('.portal-new-badge');
        if (portalBadgeVisible(state, key, now)) {
            if (badge) return;
            const label = document.createElement('span');
            label.className = 'portal-new-badge';
            label.textContent = 'NEW';
            button.append(label);
        } else {
            badge?.remove();
        }
    });
    let next = Math.min(...Array.from(state.screens.values(), item => item.expires));
    for (const visit of state.visits.values()) {
        for (const [id, expires] of visit.rows) {
            if (expires <= now) visit.rows.delete(id);
            else next = Math.min(next, expires);
        }
    }
    state.expiry = Number.isFinite(next)
        ? setTimeout(renderPortalNewBadges, Math.max(1, Math.ceil(next - now))) : null;
    renderPortalNewRowBadges(document);
}

async function sendPortalScreenOpen(state, key, entry) {
    // The GET must see the previous view before we send the current one.
    if (state !== portalNewState || entry.sending || state.visits.get(key)?.pending) return;
    if (!state.clock && entry.openedAt === undefined) return;
    const device = portalNewDeviceId();
    if (!device) return;
    entry.time ??= portalNewTime(state, entry.at);
    entry.openedAt ??= new Date(entry.time).toISOString();
    clearTimeout(entry.timer);
    entry.sending = true;
    try {
        const response = await portalNewRequest('/' + key + '/open', device, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ opened_at: entry.openedAt }),
        });
        if (!response.ok) throw new Error('Portal open request failed');
        const data = await response.json();
        if (typeof data?.recorded !== 'boolean') throw new Error('Invalid portal open response');
        if (state === portalNewState && device === portalNewDeviceId() && state.pending.get(key) === entry) {
            state.pending.delete(key);
        }
    } catch {
        if (state === portalNewState && device === portalNewDeviceId() && state.pending.get(key) === entry && !entry.retried) {
            entry.timer = setTimeout(() => {
                entry.retried = true;
                void sendPortalScreenOpen(state, key, entry);
            }, 5000);
        }
    } finally {
        entry.sending = false;
    }
}

async function loadPortalNewBadges({ flushPending = false } = {}) {
    const state = portalNewState;
    const device = portalNewDeviceId();
    if (!device) return;
    const attempt = {};
    let receivedRows = false;
    state.loading = attempt;
    if (flushPending) {
        for (const [key, entry] of state.pending) void sendPortalScreenOpen(state, key, entry);
    }
    try {
        const response = await portalNewRequest('', device);
        const received = performance.now();
        if (!response.ok) return;
        const data = await response.json();
        if (state !== portalNewState || device !== portalNewDeviceId()
            || state.loading !== attempt || !Array.isArray(data?.screens)) return;
        const time = Date.parse(data.server_time);
        state.screens.clear();
        if (Number.isFinite(time)) {
            state.clock = { time, received };
            for (const item of data.screens) {
                const updated = Date.parse(item?.updated_at);
                const expires = Date.parse(item?.expires_at);
                if (portalNewScreens.has(item?.key) && Number.isFinite(updated) && Number.isFinite(expires)) {
                    state.screens.set(item.key, { updated, expires });
                }
            }
            state.rows.clear();
            for (const item of Array.isArray(data.rows) ? data.rows : []) {
                const updated = Date.parse(item?.updated_at);
                const expires = Date.parse(item?.expires_at);
                if (!portalNewScreens.has(item?.screen) || typeof item.id !== 'string' || !item.id
                    || !Number.isFinite(updated) || !Number.isFinite(expires)) continue;
                if (!state.rows.has(item.screen)) state.rows.set(item.screen, new Map());
                state.rows.get(item.screen).set(item.id, { updated, expires });
            }
            receivedRows = true;
        }
    } catch {
        // Badge requests are independent of normal portal navigation.
    } finally {
        if (state.loading === attempt) {
            state.loading = null;
            if (state === portalNewState && device === portalNewDeviceId()) {
                if (receivedRows) state.serverRows = true;
                for (const [key, visit] of state.visits) {
                    if (!visit.pending) continue;
                    settlePortalNewVisit(state, key, visit, receivedRows);
                    const { entry } = visit;
                    // An initial GET failure leaves no server clock. Use the open's
                    // wall time for its POST; the server caps it at its current time.
                    if (!state.clock) entry.openedAt = new Date(entry.wallTime).toISOString();
                    void sendPortalScreenOpen(state, key, entry);
                }
                renderPortalNewBadges();
            }
        }
    }
}

function markPortalScreenOpened(tab) {
    const key = tab === 'member-bowing' ? 'member-part-info' : tab;
    if (!portalNewScreens.has(key) || !portalNewDeviceId()) return false;
    const state = portalNewState;
    const at = performance.now();
    const reload = Boolean(state.loading) || portalBadgeVisible(state, key, portalNewTime(state, at));
    const entry = { at, time: portalNewTime(state, at), wallTime: Date.now() };
    // Preserve the previous view for this visit, including across redraws and refreshes.
    const previous = state.opened.get(key);
    const visit = {
        boundary: previous ? previous.time ?? portalNewTime(state, previous.at) ?? undefined : undefined,
        previousAt: previous?.at, rows: new Map(), pending: true, entry,
    };
    state.visits.set(key, visit);
    if (!state.loading && state.clock) settlePortalNewVisit(state, key, visit);
    state.opened.set(key, entry);
    clearTimeout(state.pending.get(key)?.timer);
    state.pending.set(key, entry);
    for (const [screen, entry] of state.pending) void sendPortalScreenOpen(state, screen, entry);
    renderPortalNewBadges();
    return reload;
}

function resetPortalNewBadges() {
    clearTimeout(portalNewState.expiry);
    for (const entry of portalNewState.pending.values()) clearTimeout(entry.timer);
    portalNewState = createPortalNewState();
    renderPortalNewBadges();
}

if (typeof document !== 'undefined') {
    document.addEventListener?.('visibilitychange', () => {
        if (document.visibilityState === 'visible') renderPortalNewBadges();
    });
}
