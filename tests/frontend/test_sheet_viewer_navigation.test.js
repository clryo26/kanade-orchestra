const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../..');

function readSource(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function createElement(id) {
    return {
        id,
        hidden: false,
        textContent: '',
        href: '',
        value: '',
        classList: {
            add: vi.fn(),
            remove: vi.fn(),
        },
        _listeners: {},
        addEventListener(type, fn) {
            this._listeners[type] = fn;
        },
        click() {
            if (this._listeners.click) {
                return this._listeners.click();
            }
            return undefined;
        },
        querySelectorAll: vi.fn(() => []),
        querySelector: vi.fn(() => null),
        closest: vi.fn(() => null),
        insertAdjacentHTML: vi.fn(),
    };
}

function createPanel() {
    const tabContents = [createElement('memberSheetTab'), createElement('memberSheetViewerTab'), createElement('memberDesiredPieceTab')];
    const tabButtons = [
        { dataset: { tab: 'member-sheet' }, classList: { add: vi.fn(), remove: vi.fn() } },
        { dataset: { tab: 'member-sheet-viewer' }, classList: { add: vi.fn(), remove: vi.fn() } },
        { dataset: { tab: 'member-desired-piece' }, classList: { add: vi.fn(), remove: vi.fn() } },
    ];
    const activeButtonMap = new Map(tabButtons.map((button) => [button.dataset.tab, button]));
    return {
        hidden: false,
        querySelectorAll: vi.fn((selector) => {
            if (selector === '.tab-content') return tabContents;
            if (selector === '[data-tab]') return tabButtons;
            return [];
        }),
        querySelector: vi.fn((selector) => {
            const match = selector.match(/^\[data-tab="(.+)"\]$/);
            if (match) return activeButtonMap.get(match[1]) || null;
            if (selector === '.toolbar') return createElement('toolbar');
            return null;
        }),
    };
}

function makeSwitchTabSandbox() {
    const appState = {
        currentMemberTab: '',
        previousMemberTab: '',
        portalAuthVerified: false,
        desiredPieces: [],
        sheetLibrary: [],
        sheetPdfUrl: '',
        sheetPdfScale: 1,
        sheetPdfRendering: false,
    };
    const memberPanel = createPanel();
    const elements = new Map([
        ['memberPanel', memberPanel],
        ['memberSheetTab', createElement('memberSheetTab')],
        ['memberSheetViewerTab', createElement('memberSheetViewerTab')],
        ['memberDesiredPieceTab', createElement('memberDesiredPieceTab')],
    ]);
    const sandbox = {
        document: {
            querySelector: vi.fn(() => null),
            querySelectorAll: vi.fn(() => []),
        },
        window: {
            portalRuntimeContext: {
                appState,
                getById: (id) => elements.get(id) || null,
            },
            scrollTo: vi.fn(),
        },
        globalThis: null,
        console,
        appState,
        showAlert: vi.fn(),
        renderMemberViews: vi.fn(),
        ensureDeferredTabDataLoaded: vi.fn(async () => {}),
        ensureSheetsLoaded: vi.fn(async () => {}),
        renderPortalHome: vi.fn(),
        renderFlyerDistributionView: vi.fn(),
        renderPerformanceDayInfoView: vi.fn(),
        renderConcertRecordView: vi.fn(),
        renderManualView: vi.fn(),
        renderAlbumView: vi.fn(),
        ensureRecordingsLoaded: vi.fn(),
        renderDateAdjustmentView: vi.fn(),
        renderPieceInfoView: vi.fn(),
        renderAnnouncementDetail: vi.fn(),
        renderSchedulePerformanceOptions: vi.fn(),
        updateSchedulePieceOptions: vi.fn(),
        renderSchedules: vi.fn(),
        renderEvents: vi.fn(),
        renderMembers: vi.fn(),
        showMemberIntroView: vi.fn(async () => {}),
        renderPaymentAdmin: vi.fn(),
        renderVenueManagement: vi.fn(),
        renderFlyerDistributionManagement: vi.fn(),
        renderCastingAdmin: vi.fn(),
        renderPerformanceDayInfoAdmin: vi.fn(),
        renderConcertRecordAdminView: vi.fn(),
        renderOrgManagement: vi.fn(),
        renderSnsManagement: vi.fn(),
        renderConnectionSettingsManagement: vi.fn(),
        ensureAdminEnvironmentManagementLoaded: vi.fn(async () => {}),
        renderSystemEnvironmentManagement: vi.fn(),
        renderReadinessDashboard: vi.fn(),
        renderAccessLogView: vi.fn(),
        ensureAdminDatabaseViewerLoaded: vi.fn(async () => {}),
        renderDatabaseView: vi.fn(),
        recordAccessLog: vi.fn(),
        isPortalAuthenticated: vi.fn(async () => ({ status: 'authenticated' })),
        showPortalLogin: vi.fn(),
        updateManagerNavigationVisibility: vi.fn(),
        localStorage: {
            setItem: vi.fn(),
            removeItem: vi.fn(),
            getItem: vi.fn(() => ''),
        },
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(readSource('src/static/js/modules/navigation/helpers.js'), sandbox);
    vm.runInContext(readSource('src/static/js/modules/navigation/routes.js'), sandbox);
    return { sandbox, appState, elements };
}

function makeViewerSandbox() {
    const appState = {
        currentMemberTab: 'member-desired-piece',
        previousMemberTab: 'member-desired-piece',
        desiredPieces: [
            {
                id: 9,
                title: 'Score Piece',
                piece: 'Score Piece',
                reference_score_url: '/api/extra/desired_pieces/9/reference_score',
                votes: [],
            },
        ],
        sheetLibrary: [
            {
                id: 1,
                name: 'Sheet A.pdf',
                url: '/api/sheets/1',
                download_url: '/api/sheets/1/download',
                view_url: '/api/sheets/1/view',
                performance_id: 11,
                piece: 'Piece A',
                part: 'Vn',
                performance_title: 'Concert A',
            },
        ],
        sheetPdfUrl: '',
        sheetPdfScale: 1,
        sheetPdfRendering: false,
    };
    const elements = new Map([
        ['sheetViewerTitle', createElement('sheetViewerTitle')],
        ['sheetViewerDownload', createElement('sheetViewerDownload')],
        ['sheetViewerBackBtn', createElement('sheetViewerBackBtn')],
        ['sheetViewerMenuBtn', createElement('sheetViewerMenuBtn')],
        ['sheetViewerZoomOut', createElement('sheetViewerZoomOut')],
        ['sheetViewerZoomIn', createElement('sheetViewerZoomIn')],
        ['sheetViewerFitWidth', createElement('sheetViewerFitWidth')],
        ['sheetViewerPages', createElement('sheetViewerPages')],
        ['sheetViewerStatus', createElement('sheetViewerStatus')],
    ]);
    const sandbox = {
        document: {
            querySelector: vi.fn(() => null),
            querySelectorAll: vi.fn(() => []),
        },
        window: {
            portalRuntimeContext: {
                appState,
                getById: (id) => elements.get(id) || null,
            },
            scrollTo: vi.fn(),
        },
        globalThis: null,
        console,
        appState,
        displayNameWithoutExtension: (value) => String(value || '').replace(/\.pdf$/i, ''),
        showAlert: vi.fn(),
        switchTab: vi.fn(),
        renderPdfViewer: vi.fn(async () => {}),
        clearSheetViewer: vi.fn(),
        showMemberTab: vi.fn(),
        request: vi.fn(),
        confirmDelete: vi.fn(() => true),
        withButtonStatus: (_button, _label, callback) => callback(),
        jsonOptions: vi.fn(),
        saveDesiredPiece: vi.fn(),
        toggleDesiredPieceVote: vi.fn(),
        deleteDesiredPiece: vi.fn(),
        savePromotion: vi.fn(),
        deletePromotion: vi.fn(),
        saveOrgMembershipFee: vi.fn(),
        savePerformanceFee: vi.fn(),
        previewPromotionImage: vi.fn(),
        openSheetSave: vi.fn(),
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    // The library actions (showSheetViewer, openSheetFileSave) live in
    // scores/events.js; scores.js is loaded last and must not replace them.
    vm.runInContext(readSource('src/static/js/modules/scores/events.js'), sandbox);
    vm.runInContext(readSource('src/static/js/modules/scores.js'), sandbox);
    vm.runInContext(readSource('src/static/js/modules/date_piece_promotion/events.js'), sandbox);
    vm.runInContext(readSource('src/static/js/modules/navigation/events.js'), sandbox);
    sandbox.clearSheetViewer = vi.fn(sandbox.clearSheetViewer);
    return { sandbox, appState, elements };
}

describe('sheet viewer navigation regression', () => {
    test('switchTab remembers the previous member tab without using browser history', async () => {
        const { sandbox, appState } = makeSwitchTabSandbox();

        await sandbox.switchTab('memberPanel', 'member-sheet');
        expect(appState.currentMemberTab).toBe('member-sheet');
        expect(appState.previousMemberTab).toBe('');

        await sandbox.switchTab('memberPanel', 'member-sheet-viewer', false);
        expect(appState.currentMemberTab).toBe('member-sheet-viewer');
        expect(appState.previousMemberTab).toBe('member-sheet');

        await sandbox.switchTab('memberPanel', 'member-desired-piece');
        expect(appState.currentMemberTab).toBe('member-desired-piece');
        expect(appState.previousMemberTab).toBe('member-sheet-viewer');
    });

    test('shared PDF viewer hides the library back button for reference scores and restores it for sheets', async () => {
        const { sandbox, elements } = makeViewerSandbox();

        await sandbox.showDesiredPieceReferenceScore(9);
        expect(elements.get('sheetViewerBackBtn').hidden).toBe(true);
        // DL saves what is shown (common save dialog), never a navigation.
        expect(sandbox.appState.sheetViewerContext).toEqual({ kind: 'url', url: '/api/extra/desired_pieces/9/reference_score', name: 'Score Piece.pdf' });
        expect(sandbox.switchTab).toHaveBeenCalledWith('memberPanel', 'member-sheet-viewer', false);
        expect(sandbox.renderPdfViewer).toHaveBeenCalledWith('/api/extra/desired_pieces/9/reference_score');

        sandbox.switchTab.mockClear();
        sandbox.renderPdfViewer.mockClear();

        sandbox.showSheetViewer(1);
        expect(elements.get('sheetViewerBackBtn').hidden).toBe(false);
        expect(sandbox.appState.sheetViewerContext).toEqual({ kind: 'sheet', sheetId: 1 });
        expect(sandbox.switchTab).toHaveBeenCalledWith('memberPanel', 'member-sheet-viewer', false);
        expect(sandbox.renderPdfViewer).toHaveBeenCalledWith('/api/sheets/1/view');
        // Zoom and fit are covered with the real viewer in test_sheet_pdf_viewer.test.js.
    });

    test('sheet viewer buttons return to the correct member screen', () => {
        const { sandbox, elements } = makeViewerSandbox();
        sandbox.bindNavigation();

        elements.get('sheetViewerBackBtn').click();
        expect(sandbox.clearSheetViewer).toHaveBeenCalled();
        expect(sandbox.showMemberTab).toHaveBeenCalledWith('member-sheet');

        sandbox.clearSheetViewer.mockClear();
        sandbox.showMemberTab.mockClear();
        sandbox.appState.previousMemberTab = 'member-desired-piece';
        elements.get('sheetViewerMenuBtn').click();
        expect(sandbox.clearSheetViewer).toHaveBeenCalled();
        expect(sandbox.showMemberTab).toHaveBeenCalledWith('member-desired-piece');

        // Opened from the management list: back returns there.
        sandbox.switchTab.mockClear();
        sandbox.showMemberTab.mockClear();
        sandbox.showSheetViewer(1, { panel: 'adminPanel', tab: 'sheet-admin' });
        elements.get('sheetViewerBackBtn').click();
        expect(sandbox.switchTab).toHaveBeenCalledWith('adminPanel', 'sheet-admin');
        expect(sandbox.showMemberTab).not.toHaveBeenCalled();
    });

    test('shared viewer routes bowing downloads and restores the sheet and reference score controls', async () => {
        const { sandbox, appState, elements } = makeViewerSandbox();
        const download = vi.fn();
        sandbox.window.PortalBowings = { download };
        const save = sandbox.openSheetSave;
        sandbox.openSheetSave = undefined;
        sandbox.bindNavigation();
        const dl = elements.get('sheetViewerDownload');
        const verifyViewer = (title, hidden, returnTo, url) => {
            expect(elements.get('sheetViewerTitle').textContent).toBe(title);
            expect(elements.get('sheetViewerBackBtn').hidden).toBe(hidden);
            expect(appState.sheetViewerReturn).toEqual(returnTo);
            expect(sandbox.renderPdfViewer).toHaveBeenLastCalledWith(url);
            dl.click();
        };

        const useBowingContext = () => {
            appState.sheetViewerContext = { kind: 'bowing', bowingId: 13 };
            appState.sheetViewerReturn = null;
            elements.get('sheetViewerBackBtn').hidden = true;
            elements.get('sheetViewerTitle').textContent = 'Bowing';
        };
        useBowingContext();
        dl.click();
        expect(download).toHaveBeenCalledWith(13, dl);
        sandbox.openSheetSave = save;
        const returnTo = { panel: 'adminPanel', tab: 'sheet-admin' };
        sandbox.showSheetViewer(1, returnTo);
        verifyViewer('Sheet A', false, returnTo, '/api/sheets/1/view');
        expect(save.mock.lastCall[0]).toMatchObject({ kind: 'file', sheet: { id: 1 } });
        await sandbox.showDesiredPieceReferenceScore(9);
        verifyViewer('Score Piece', true, null, '/api/extra/desired_pieces/9/reference_score');
        expect(save).toHaveBeenLastCalledWith({
            kind: 'url', url: '/api/extra/desired_pieces/9/reference_score', name: 'Score Piece.pdf',
        }, dl);
        useBowingContext();
        dl.click();
        expect(download).toHaveBeenCalledTimes(2);
        expect(save).toHaveBeenCalledTimes(2);
    });

    test('viewer DL opens the common save dialog for the shown sheet or reference score', () => {
        const { sandbox, elements } = makeViewerSandbox();
        sandbox.bindNavigation();
        sandbox.showSheetViewer(1);
        elements.get('sheetViewerDownload').click();
        expect(sandbox.openSheetSave).toHaveBeenCalledTimes(1);
        expect(sandbox.openSheetSave.mock.calls[0][0]).toMatchObject({ kind: 'file', sheet: { id: 1 } });
        sandbox.showDesiredPieceReferenceScore(9);
        elements.get('sheetViewerDownload').click();
        expect(sandbox.openSheetSave.mock.calls[1][0]).toEqual({ kind: 'url', url: '/api/extra/desired_pieces/9/reference_score', name: 'Score Piece.pdf' });
    });

    test('viewer button labels keep the requested text', () => {
        const navigationSource = readSource('src/static/js/modules/navigation/helpers.js');
        expect(navigationSource).toContain('id="sheetViewerBackBtn"');
        expect(navigationSource).toContain('楽譜ライブラリに戻る');
        expect(navigationSource).toContain('id="sheetViewerMenuBtn"');
        expect(navigationSource).toContain('>戻る<');
    });
});
