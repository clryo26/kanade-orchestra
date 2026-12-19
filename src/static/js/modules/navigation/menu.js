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
