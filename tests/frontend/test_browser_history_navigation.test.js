const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../..');

function readSource(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function createPanel() {
    const buttons = new Map();
    return {
        hidden: false,
        querySelectorAll: vi.fn((selector) => {
            if (selector === '.tab-content') return [];
            if (selector === '[data-tab]') return Array.from(buttons.values());
            return [];
        }),
        querySelector: vi.fn((selector) => {
            if (selector === '.toolbar') return { hidden: false };
            const match = selector.match(/^\[data-tab="(.+)"\]$/);
            if (!match) return null;
            if (!buttons.has(match[1])) {
                buttons.set(match[1], {
                    dataset: { tab: match[1] },
                    classList: { add: vi.fn(), remove: vi.fn() },
                });
            }
            return buttons.get(match[1]);
        }),
    };
}

function makeSandbox() {
    const appState = {
        currentMemberTab: '',
        previousMemberTab: '',
        currentUserPermission: '管理者',
    };
    const memberPanel = createPanel();
    const adminPanel = createPanel();
    const systemPanel = createPanel();
    const elements = new Map([
        ['memberPanel', memberPanel],
        ['adminPanel', adminPanel],
        ['systemPanel', systemPanel],
        ['portalLoginPanel', { hidden: true }],
        ['portalDrawerToggle', { hidden: false }],
        ['improvementSuggestionPanel', { hidden: true }],
    ]);
    const popstateListeners = [];

    const history = {
        state: null,
        replaceState: vi.fn(function (state) {
            this.state = state;
        }),
        pushState: vi.fn(function (state) {
            this.state = state;
        }),
    };

    const sandbox = {
        document: {
            createElement: vi.fn(() => ({
                addEventListener: vi.fn(),
            })),
            head: { appendChild: vi.fn() },
            querySelector: vi.fn(() => null),
            querySelectorAll: vi.fn(() => []),
        },
        window: {
            portalRuntimeContext: {
                appState,
                getById: (id) => elements.get(id) || null,
            },
            history,
            addEventListener: vi.fn((type, listener) => {
                if (type === 'popstate') popstateListeners.push(listener);
            }),
            scrollTo: vi.fn(),
        },
        globalThis: null,
        console,
        appState,
        localStorage: {
            setItem: vi.fn(),
            removeItem: vi.fn(),
            getItem: vi.fn(() => ''),
        },
        recordAccessLog: vi.fn(),
        ensureDeferredTabDataLoaded: vi.fn(async () => {}),
        renderPortalHome: vi.fn(),
        renderFlyerDistributionView: vi.fn(),
        renderPerformanceDayInfoView: vi.fn(),
        renderConcertRecordView: vi.fn(),
        renderManualView: vi.fn(),
        renderAlbumView: vi.fn(),
        ensureRecordingsLoaded: vi.fn(),
        ensureSheetsLoaded: vi.fn(),
        renderDateAdjustmentView: vi.fn(),
        renderPieceInfoView: vi.fn(),
        renderAnnouncementDetail: vi.fn(),
        renderSchedulePerformanceOptions: vi.fn(),
        updateSchedulePieceOptions: vi.fn(),
        renderSchedules: vi.fn(),
        renderEvents: vi.fn(),
        renderMemberEventView: vi.fn(),
        renderMembers: vi.fn(),
        showMemberIntroView: vi.fn(async () => {}),
        renderSheetAdmin: vi.fn(),
        renderPaymentAdmin: vi.fn(),
        renderVenueManagement: vi.fn(),
        loadExtraData: vi.fn(async () => {}),
        renderFlyerDistributionManagement: vi.fn(),
        renderCastingAdmin: vi.fn(),
        renderPerformanceDayInfoAdmin: vi.fn(),
        renderConcertRecordAdminView: vi.fn(),
        renderOrgManagement: vi.fn(),
        ensureSystemPermissionManagementLoaded: vi.fn(async () => {}),
        renderSystemPermissionManagement: vi.fn(async () => {}),
        renderSnsManagement: vi.fn(),
        renderConnectionSettingsManagement: vi.fn(),
        ensureAdminEnvironmentManagementLoaded: vi.fn(async () => {}),
        renderSystemEnvironmentManagement: vi.fn(),
        renderReadinessDashboard: vi.fn(),
        ensureAdminDatabaseViewerLoaded: vi.fn(async () => {}),
        renderDatabaseView: vi.fn(),
        updateManagerNavigationVisibility: vi.fn(),
        showAlert: vi.fn(),
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(readSource('src/static/js/modules/navigation/helpers.js'), sandbox);
    vm.runInContext(readSource('src/static/js/modules/navigation/routes.js'), sandbox);

    return {
        sandbox,
        appState,
        elements,
        history,
        popstateListeners,
    };
}

describe('portal browser history navigation', () => {
    test.each([
        ['memberPanel', 'member-payment', false, 1],
        ['adminPanel', 'event', false, 1],
        ['memberPanel', 'member-home', true, 1],
        ['memberPanel', 'member-home', false, 0],
    ])('home refresh from %s/%s (home covered: %s)', async (panel, tab, covered, count) => {
        const { sandbox, appState } = makeSandbox();
        sandbox.revalidatePortalNotices = vi.fn();
        await sandbox.switchTab(panel, tab, false);
        appState.portalHomeCovered = covered;
        await sandbox.switchTab('memberPanel', 'member-home');
        expect(appState.portalHomeCovered).toBe(false);
        expect(sandbox.revalidatePortalNotices.mock.calls).toEqual(
            count ? [[{ reason: 'home' }]] : []
        );
        await sandbox.switchTab('memberPanel', 'member-home');
        expect(sandbox.revalidatePortalNotices).toHaveBeenCalledTimes(count);
    });

    test('back and forward restore and refresh the notice history and home', async () => {
        const { sandbox, popstateListeners, history } = makeSandbox();
        sandbox.revalidatePortalNotices = vi.fn();
        sandbox.renderPortalNoticeHistory = vi.fn();
        await sandbox.switchTab('memberPanel', 'member-home', false);
        const home = history.state;
        await sandbox.switchTab('memberPanel', 'notice-history', false);
        const notices = history.state;
        expect(sandbox.revalidatePortalNotices).not.toHaveBeenCalled();
        await popstateListeners[0]({ state: home });
        await popstateListeners[0]({ state: notices });
        expect(sandbox.revalidatePortalNotices.mock.calls).toEqual([[{ reason: 'home' }], [{ reason: 'history' }]]);
        expect(sandbox.renderPortalNoticeHistory).toHaveBeenCalledOnce();
    });

    test('back and forward retain member tab history and reload the restored visible screen without pushing entries', async () => {
        const { sandbox, appState, history, popstateListeners } = makeSandbox();
        await sandbox.switchTab('memberPanel', 'member-home', false);
        await sandbox.switchTab('memberPanel', 'member-payment', false);
        expect(appState.currentMemberTab).toBe('member-payment');
        expect(appState.previousMemberTab).toBe('member-home');
        expect(sandbox.ensureDeferredTabDataLoaded).not.toHaveBeenCalled();
        const pushes = history.pushState.mock.calls.length;
        const replaces = history.replaceState.mock.calls.length;

        await popstateListeners[0]({ state: {
            portalNavigation: true, panelId: 'memberPanel', tabName: 'member-home',
        } });
        expect(appState.currentPortalTab).toEqual({ panelId: 'memberPanel', tabName: 'member-home' });
        expect(appState.currentMemberTab).toBe('member-home');
        expect(appState.previousMemberTab).toBe('member-payment');
        expect(sandbox.ensureDeferredTabDataLoaded).toHaveBeenLastCalledWith('member-home');
        expect(sandbox.renderPortalHome).toHaveBeenCalledTimes(1);

        await popstateListeners[0]({ state: {
            portalNavigation: true, panelId: 'adminPanel', tabName: 'event',
        } });
        expect(appState.currentPortalTab).toEqual({ panelId: 'adminPanel', tabName: 'event' });
        expect(appState.currentMemberTab).toBe('member-home');
        expect(appState.previousMemberTab).toBe('member-payment');
        expect(sandbox.ensureDeferredTabDataLoaded).toHaveBeenLastCalledWith('event');
        expect(sandbox.renderEvents).toHaveBeenCalledTimes(1);
        expect(history.pushState).toHaveBeenCalledTimes(pushes);
        expect(history.replaceState).toHaveBeenCalledTimes(replaces);
    });

    test('records the resolved visible tab with or without rendering, preserving it for missing panels', async () => {
        const { sandbox, appState } = makeSandbox();
        await sandbox.switchTab('adminPanel', 'event', true);
        expect(appState.currentPortalTab).toEqual({ panelId: 'adminPanel', tabName: 'event' });
        appState.currentUserPermission = 'エキストラ';
        await sandbox.switchTab('memberPanel', 'member-payment', false);
        expect(appState.currentPortalTab).toEqual({ panelId: 'memberPanel', tabName: 'member-home' });
        await sandbox.switchTab('missingPanel', 'event', false);
        expect(appState.currentPortalTab).toEqual({ panelId: 'memberPanel', tabName: 'member-home' });
    });

    test('first portal screen replaces the current browser entry and later screens are pushed', async () => {
        const { sandbox, history } = makeSandbox();

        await sandbox.switchTab('memberPanel', 'member-home', false);

        expect(history.replaceState).toHaveBeenCalledTimes(1);
        expect(history.replaceState).toHaveBeenLastCalledWith(
            {
                portalNavigation: true,
                panelId: 'memberPanel',
                tabName: 'member-home',
            },
            ''
        );
        expect(history.pushState).not.toHaveBeenCalled();

        await sandbox.switchTab('memberPanel', 'member-sheet', false);

        expect(history.pushState).toHaveBeenCalledTimes(1);
        expect(history.pushState).toHaveBeenLastCalledWith(
            {
                portalNavigation: true,
                panelId: 'memberPanel',
                tabName: 'member-sheet',
            },
            ''
        );
    });

    test('same portal screen does not create duplicate browser history entries', async () => {
        const { sandbox, history } = makeSandbox();

        await sandbox.switchTab('memberPanel', 'member-home', false);
        await sandbox.switchTab('memberPanel', 'member-home', false);

        expect(history.replaceState).toHaveBeenCalledTimes(1);
        expect(history.pushState).not.toHaveBeenCalled();
    });

    test('popstate restores the previous portal panel and tab without pushing another entry', async () => {
        const { sandbox, appState, elements, history, popstateListeners } = makeSandbox();

        await sandbox.switchTab('memberPanel', 'member-home', false);
        await sandbox.switchTab('adminPanel', 'performance', false);
        expect(history.pushState).toHaveBeenCalledTimes(1);
        expect(popstateListeners).toHaveLength(1);

        const pushCountBeforeRestore = history.pushState.mock.calls.length;
        await popstateListeners[0]({
            state: {
                portalNavigation: true,
                panelId: 'memberPanel',
                tabName: 'member-home',
            },
        });

        expect(history.pushState).toHaveBeenCalledTimes(pushCountBeforeRestore);
        expect(elements.get('memberPanel').hidden).toBe(false);
        expect(elements.get('adminPanel').hidden).toBe(true);
        expect(elements.get('systemPanel').hidden).toBe(true);
        expect(appState.currentMemberTab).toBe('member-home');
        expect(sandbox.localStorage.setItem).toHaveBeenLastCalledWith('userRole', 'member');
        expect(sandbox.updateManagerNavigationVisibility).toHaveBeenCalled();
    });
});

test('restores the event list only between adjacent member-event entries', async () => {
    const { sandbox, popstateListeners, history } = makeSandbox();
    const event = { portalNavigation: true, panelId: 'memberPanel', tabName: 'member-event' };
    await sandbox.switchTab('memberPanel', 'member-home', false);
    await popstateListeners[0]({ state: event });
    expect(sandbox.renderMemberEventView).not.toHaveBeenCalled();
    await popstateListeners[0]({ state: event });
    expect(sandbox.renderMemberEventView).toHaveBeenCalledOnce();
    expect(history.pushState).not.toHaveBeenCalled();
});

test.each([false, true])('showMemberTab waits for deferred rendering only when requested (%s)', async (waitForTab) => {
    const { sandbox } = makeSandbox();
    sandbox.isPortalAuthenticated = vi.fn(async () => ({ status: 'authenticated' }));
    sandbox.renderMemberViews = vi.fn();
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    sandbox.ensureDeferredTabDataLoaded.mockReturnValue(pending);
    const completed = vi.fn();
    const navigation = (waitForTab
        ? sandbox.showMemberTab('member-event', true, { waitForTab })
        : sandbox.showMemberTab('member-event')).then(completed);
    await vi.waitFor(() => expect(sandbox.ensureDeferredTabDataLoaded).toHaveBeenCalledWith('member-event'));
    if (waitForTab) expect(completed).not.toHaveBeenCalled();
    else await navigation;
    finish();
    await navigation;
    if (waitForTab) {
        const ticket = completed.mock.calls[0][0];
        expect(typeof ticket).toBe('number');
        expect(sandbox.isLatestPortalNavigation(ticket)).toBe(true);
    } else expect(completed).toHaveBeenCalledExactlyOnceWith(undefined);
});

test('a waiting event tab does not take over after another navigation during authentication', async () => {
    const { sandbox, appState } = makeSandbox();
    let finishAuth;
    sandbox.isPortalAuthenticated = vi.fn(() => new Promise((resolve) => { finishAuth = resolve; }));
    sandbox.renderMemberViews = vi.fn();
    const opening = sandbox.showMemberTab('member-event', true, { waitForTab: true });
    await sandbox.switchTab('memberPanel', 'member-home', false);
    finishAuth({ status: 'authenticated' });
    await expect(opening).resolves.toBeNull();
    expect(appState.currentPortalTab.tabName).toBe('member-home');
    expect(sandbox.renderMemberViews).not.toHaveBeenCalled();
});
