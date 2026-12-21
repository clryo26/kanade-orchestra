const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const today = '2026-12-21';
const past = { id: 1, title: 'Past', date: '2026-12-20' };
const later = { id: 2, title: 'Later', date: '2027-01-01' };
const next = { id: 3, title: 'Today', date: today };
const undated = { id: 4, title: 'Undated', date: '' };
const invalid = { id: 5, title: 'Invalid', date: '2026-02-30' };

function setup(...files) {
    const state = {
        performances: [past, later, next, undated, invalid],
        essentialDataLoaded: true,
        performanceSelections: { fields: {}, openings: {}, pdfReturnTab: null },
        sheetFilters: { performanceId: '', piece: '', part: '' },
        castings: [],
        concertRecordVideos: [],
        selectedFiles: [],
    };
    const elements = new Map();
    const field = (id) => {
        if (!elements.has(id)) elements.set(id, {
            value: '', disabled: false,
            get options() {
                return [...(this.innerHTML || '').matchAll(/<option value="([^"]*)"/g)].map((item) => ({ value: item[1] }));
            },
            addEventListener: vi.fn(),
            querySelectorAll: () => [],
        });
        return elements.get(id);
    };
    const getById = (id) => elements.get(id) || null;
    const sandbox = vm.createContext({
        console, FormData, document: { getElementById: getById },
        window: { portalRuntimeContext: { appState: state, getById, today: () => today } },
        formatDateWithWeekday: String,
        showAlert: vi.fn(),
        setOperationStatus: vi.fn(),
        loadRecordings: vi.fn(async () => {}),
    });
    for (const file of ['common_helpers/pure.js', ...files]) {
        const filename = path.resolve(__dirname, '../../src/static/js/modules', file);
        vm.runInContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
    }
    const open = (tabName) => {
        sandbox.beginPerformanceSelectionTab(state.currentPortalTab?.tabName, tabName);
        state.currentPortalTab = { tabName };
    };
    return { sandbox, state, field, open };
}

test('chooses the nearest date including today, falls back to the latest past date, and preserves ties', () => {
    const { sandbox } = setup();
    const choose = (candidates) => sandbox.defaultPerformanceId(candidates, today);
    expect(choose([later, past, next, { ...next, id: 7 }])).toBe('3');
    expect(choose([past, later])).toBe('2');
    expect(choose([{ ...past, id: 9, date: '2025-01-01' }, invalid, undated, past])).toBe('1');
    expect(choose([undated, invalid, { id: 6, date: '2026-2-01' }])).toBe('');
    expect(choose([])).toBe('');
});

test.each([
    ['upload', 'uploadPerformance', 'performances.js', 'renderUploadPerformanceOptions', []],
    ['schedule', 'schedPerformance', 'schedules.js', 'renderSchedulePerformanceOptions', []],
    ['concert-record-admin', 'concertRecordPerformance', 'concert_record.js', 'renderConcertRecordAdminForm', []],
    ['performance-day-admin', 'performanceDayInfoPerformance', 'performance_day/render.js', 'renderPerformanceDayInfoAdmin', ['performanceDayInfoList']],
    ['sheet-admin', 'sheetPerformanceSelect', 'scores/render.js', 'renderSheetAdmin', ['sheetAdminList']],
])('%s applies the same rule only while visible and keeps a changed selection', (tab, id, file, render, requiredFields) => {
    const h = setup(file);
    const { sandbox, state } = h;
    const select = h.field(id);
    requiredFields.forEach(h.field);
    sandbox.sortedPerformanceDayInfoRows = () => [];
    sandbox.renderPerformanceDayPartRehearsalRows = vi.fn();
    sandbox.sortedSheetPerformanceIds = (ids) => ids;
    sandbox.renderSheetAdminList = vi.fn();
    sandbox.updateSheetPieceOptions = vi.fn();
    sandbox.renderUploadPieceOptions = vi.fn();
    const draw = () => sandbox[render]();

    select.value = '1';
    h.open('member-home');
    draw();
    expect(select.value).toBe('1');
    expect(sandbox.performanceSelectionState(tab, id)).toBeUndefined();
    h.open(tab);
    draw();
    expect(select.value).toBe('3');
    sandbox.storePerformanceSelection(tab, id, 'user', '');
    draw();
    expect(select.value).toBe('');
    h.open(tab);
    draw();
    expect(select.value).toBe('');
    h.open('member-home');
    h.open(tab);
    state.performances = [undated, invalid];
    draw();
    expect(select.value).toBe('');
});

test.each([false, true])('revisits provisional candidates after refresh (user selection: %s)', (selected) => {
    const { sandbox, state, field, open } = setup('performances.js');
    const select = field('uploadPerformance');
    sandbox.renderUploadPieceOptions = vi.fn();
    state.essentialDataLoaded = false;
    state.performances = [past, later];
    open('upload');
    sandbox.renderUploadPerformanceOptions();
    expect(select.value).toBe('2');
    if (selected) sandbox.storePerformanceSelection('upload', 'uploadPerformance', 'user', '1');
    state.performances.push(next);
    state.essentialDataLoaded = true;
    sandbox.renderUploadPerformanceOptions();
    expect(select.value).toBe(selected ? '1' : '3');
    state.performances = [later];
    sandbox.renderUploadPerformanceOptions();
    expect(select.value).toBe(selected ? '' : '2');
});

test('settles the visible provisional casting immediately after startup clears the loaded flag (R1)', async () => {
    const { sandbox, state, field, open } = setup('practice_casting/render.js', 'navigation/events.js');
    const select = field('castingPerformanceSelect');
    state.essentialDataLoaded = false;
    state.performances = [later, past];
    state.castings = [{ id: 21, performance_id: 2 }, { id: 31, performance_id: 3 }];
    let castingsLoaded = true;
    sandbox.isDeferredPortalDataLoaded = () => castingsLoaded;
    sandbox.loadCastingById = vi.fn((id) => {
        state.castingEditingId = state.castings.find((row) => row.performance_id === id)?.id;
    });
    sandbox.renderCastingAdminList = vi.fn();
    sandbox.showMemberPanel = vi.fn();
    sandbox.renderPortalHome = vi.fn();
    sandbox.renderLoadingPlaceholders = vi.fn();
    sandbox.setLoadingBar = vi.fn();
    sandbox.loadAttendanceReminderAfterStartup = vi.fn();
    sandbox.loadPaymentAlertAfterStartup = vi.fn();
    sandbox.URL = URL;
    sandbox.localStorage = { getItem: () => null };
    sandbox.window.location = { href: 'https://portal.example/', hash: '' };
    sandbox.loadEssentialData = vi.fn(async () => {
        open('casting-admin');
        sandbox.renderCastingAdmin();
        expect(select.value).toBe('2');
        expect(state.castingEditingId).toBe(21);
        state.performances.push(next);
        castingsLoaded = false;
    });
    await sandbox.enterPortal();
    expect(select.value).toBe('3');
    expect(select.options.map((item) => item.value)).toEqual(['2', '1', '3']);
    expect(state.castingEditingId).toBe(31);
    expect(sandbox.loadCastingById.mock.calls).toEqual([[2], [3]]);
    sandbox.settleVisiblePerformanceSelections();
    expect(sandbox.loadCastingById).toHaveBeenCalledTimes(2);
});

test('casting waits for assignment data, keeps edits during redraw, and resets on reopening', () => {
    const { sandbox, state, field, open } = setup('practice_casting/render.js');
    const select = field('castingPerformanceSelect');
    const old = { id: 11, performance_id: 1 };
    state.castings = [old];
    state.castingEditingId = old.id;
    sandbox.renderCastingAdminList = vi.fn();
    sandbox.loadCastingRecord = vi.fn();
    sandbox.loadCastingById = vi.fn();
    sandbox.isDeferredPortalDataLoaded = vi.fn(() => false);
    open('casting-admin');
    sandbox.renderCastingAdmin();
    expect(select.value).toBe('1');
    sandbox.isDeferredPortalDataLoaded.mockReturnValue(true);
    sandbox.renderCastingAdmin();
    expect(sandbox.loadCastingById).toHaveBeenLastCalledWith(3);
    expect(select.value).toBe('3');
    select.value = '1';
    select.onchange();
    sandbox.renderCastingAdmin();
    expect(sandbox.loadCastingRecord).toHaveBeenLastCalledWith(old);
    expect(select.value).toBe('1');
    state.castings = [];
    sandbox.renderCastingAdmin();
    expect(sandbox.loadCastingById).toHaveBeenLastCalledWith(1);
    state.performances = [undated, invalid];
    open('member-home');
    open('casting-admin');
    sandbox.renderCastingAdmin();
    expect(select.value).toBe('4');
});

test('casting save reloads the selected assignments and deletion clears the same editor', async () => {
    const { sandbox, state, field, open } = setup(
        'practice_casting/helpers.js', 'practice_casting/render.js', 'practice_casting/api.js',
    );
    const select = field('castingPerformanceSelect');
    const piece = field('castingPieceInput');
    const oldCasting = { id: 11, performance_id: 1, piece: 'Old', members: [{ member_id: 8 }] };
    const nextCasting = { id: 31, performance_id: 3, piece: 'Next', members: [{ member_id: 9 }] };
    state.castings = [oldCasting, nextCasting];
    state.castingEditingId = oldCasting.id;
    sandbox.renderCastingAdminList = vi.fn();
    sandbox.renderCastingMembersList = vi.fn();
    sandbox.renderCastingExtrasList = vi.fn();
    sandbox.isDeferredPortalDataLoaded = () => true;
    sandbox.confirmDelete = () => true;
    sandbox.request = vi.fn(async () => {});

    open('casting-admin');
    sandbox.renderCastingAdmin();
    expect(select.value).toBe('3');
    expect(state.castingEditingMembers).toEqual(nextCasting.members);
    select.value = '1';
    select.onchange();
    piece.value = 'Edited';
    sandbox.loadExtraData = vi.fn(async () => {
        state.castings = [{ ...oldCasting, piece: 'Edited', members: [{ member_id: 10 }] }, nextCasting];
    });
    await sandbox.saveCasting();
    expect(sandbox.request).toHaveBeenCalledWith('/api/extra/castings/11', expect.objectContaining({ method: 'PUT' }));
    expect(select.value).toBe('1');
    expect(piece.value).toBe('Edited');
    expect(state.castingEditingMembers).toEqual([{ member_id: 10 }]);

    sandbox.loadExtraData.mockImplementationOnce(async () => { state.castings = [nextCasting]; });
    await sandbox.deleteCasting();
    expect(sandbox.request).toHaveBeenLastCalledWith('/api/extra/castings/11', expect.objectContaining({ method: 'DELETE' }));
    expect(select.value).toBe('1');
    expect(piece.value).toBe('');
    expect(state.castingEditingId).toBeNull();
    expect(state.castingEditingMembers).toEqual([]);
    expect(sandbox.loadExtraData.mock.calls).toEqual([[['castings']], [['castings']]]);
});

test('redrawing the same performance keeps rehearsal entries, including when editing', () => {
    const { sandbox, field, open } = setup('performance_day/render.js');
    const select = field('performanceDayInfoPerformance');
    field('performanceDayInfoList');
    const editor = field('performanceDayInfoId');
    const rehearsal = field('partRehearsalInput');
    sandbox.sortedPerformanceDayInfoRows = () => [];
    sandbox.renderPerformanceDayPartRehearsalRows = vi.fn(() => { rehearsal.value = ''; });
    open('performance-day-admin');
    sandbox.renderPerformanceDayInfoAdmin();
    expect(select.value).toBe('3');
    expect(sandbox.renderPerformanceDayPartRehearsalRows).toHaveBeenCalledOnce();
    rehearsal.value = '09:30';
    sandbox.renderPerformanceDayInfoAdmin();
    expect(rehearsal.value).toBe('09:30');
    editor.value = '14';
    select.value = '1';
    sandbox.renderPerformanceDayInfoAdmin();
    expect(select.value).toBe('1');
    expect(rehearsal.value).toBe('09:30');
});

test.each(['success', 'failure'])('a recording batch captures its files, date and piece through %s', async (outcome) => {
    const { sandbox, field, open, state } = setup('performances.js', 'upload_forms.js');
    const date = field('uploadDate');
    const piece = field('uploadPiece');
    const performance = field('uploadPerformance');
    const files = ['first.mp3', 'second.mp3'].map((name) => new File(['audio'], name, { type: 'audio/mpeg' }));
    const uploads = [];
    let resume;
    const firstSession = new Promise((resolve) => { resume = resolve; });
    sandbox.request = vi.fn(async (url, options) => {
        if (url.endsWith('/session')) {
            const body = JSON.parse(options.body);
            uploads.push(body);
            if (uploads.length === 1) await firstSession;
            return { mode: 'local' };
        }
        const body = options.body;
        expect([...body.keys()]).toEqual(['file', 'date', 'piece']);
        expect(body.get('date')).toBe(today);
        expect(body.get('piece')).toBe('Original piece');
        if (outcome === 'failure' && body.get('file').name === 'second.mp3') throw new Error('offline');
    });
    sandbox.renderUploadPieceOptions = vi.fn();
    sandbox.updateSavePath = vi.fn();
    field('fileInput');
    field('selectedFileName');
    for (const id of ['selectFileBtn', 'uploadBtn', 'clearBtn']) field(id);
    sandbox.bindUpload();
    open('upload');
    sandbox.renderUploadPerformanceOptions();
    date.value = today;
    piece.value = ' Original piece ';
    state.selectedFiles = files;
    const batch = sandbox.uploadToLocalStore();
    expect(uploads).toHaveLength(1);
    open('member-home');
    open('upload');
    state.performances = [past, later];
    sandbox.renderUploadPerformanceOptions();
    field('clearBtn').addEventListener.mock.calls[0][1]();
    date.value = '2027-02-01';
    piece.value = 'New piece';
    performance.value = '1';
    performance.addEventListener.mock.calls[0][1]({ currentTarget: performance });
    resume();
    if (outcome === 'failure') await expect(batch).rejects.toThrow('offline');
    else await batch;
    expect(uploads.map(({ filename, date, piece }) => [filename, date, piece])).toEqual(
        files.map(({ name }) => [name, today, 'Original piece']),
    );
    expect([date.value, piece.value, performance.value]).toEqual(['2027-02-01', 'New piece', '1']);
    expect([date.disabled, piece.disabled, performance.disabled]).toEqual([false, false, false]);
    sandbox.renderUploadPerformanceOptions();
    expect(performance.value).toBe('1');
});

test('reopening the sheet library clears piece and part only when the default performance changes', () => {
    const { sandbox, state, open } = setup('scores/render.js');
    sandbox.sortedSheetPerformanceIds = (ids) => ids;
    state.sheetLibrary = [{ id: 2, performance_id: 2 }];
    state.sheetFilters = { performanceId: '2', piece: 'Symphony', part: 'Violin' };
    open('member-sheet');
    expect(sandbox.updateSheetLibraryPerformanceFilter()).toBe(false);
    expect(state.sheetFilters).toEqual({ performanceId: '2', piece: 'Symphony', part: 'Violin' });

    open('member-home');
    state.sheetLibrary.push({ id: 3, performance_id: 3 });
    open('member-sheet');
    expect(sandbox.updateSheetLibraryPerformanceFilter()).toBe(true);
    expect(state.sheetFilters).toEqual({ performanceId: '3', piece: '', part: '' });
});

test('returning from a sheet PDF keeps the selected performance, piece and part', () => {
    const { sandbox, state, field, open } = setup('scores/helpers.js', 'scores/render.js', 'scores/events.js');
    state.sheetLibrary = [{ id: 11, performance_id: 1 }, { id: 33, performance_id: 3 }];
    const performance = field('memberSheetPerformanceFilter');
    const piece = field('memberSheetPieceFilter');
    const part = field('memberSheetPartFilter');
    open('member-sheet');
    sandbox.updateSheetLibraryPerformanceFilter();
    expect(state.sheetFilters.performanceId).toBe('3');
    sandbox.bindSheetLibraryFilters();
    for (const [select, value] of [[performance, '1'], [piece, '交響曲'], [part, 'Violin']]) {
        select.value = value;
        select.addEventListener.mock.calls[0][1]();
    }

    open('member-sheet-viewer');
    open('member-sheet');
    sandbox.updateSheetLibraryPerformanceFilter();
    expect(state.sheetFilters).toEqual({ performanceId: '1', piece: '交響曲', part: 'Violin' });
});

test.each(['success', 'failure'])('sheet filter settles after list confirmation (%s) and survives clear and PDF return', async (outcome) => {
    const { sandbox, state, field, open } = setup('scores/render.js', 'scores/events.js', 'bootstrap_loader.js');
    sandbox.sortedSheetPerformanceIds = (ids) => ids;
    state.sheetLibrary = [{ id: 1, performance_id: 1 }, { id: 2, performance_id: 2 }];
    const clear = field('memberSheetFilterClearBtn');
    open('member-sheet');
    let finish;
    sandbox.startSheetLibrarySync = () => new Promise((resolve) => { finish = resolve; });
    const checking = sandbox.ensureSheetsLoaded();
    sandbox.updateSheetLibraryPerformanceFilter();
    expect(state.sheetFilters.performanceId).toBe('2');
    expect(sandbox.performanceSelectionState('member-sheet', 'memberSheetPerformanceFilter').status).toBe('provisional');
    if (outcome === 'success') state.sheetLibrary.push({ id: 3, performance_id: 3 });
    finish({ ok: outcome === 'success' });
    await checking;
    expect(state.sheetFilters.performanceId).toBe(outcome === 'success' ? '3' : '2');
    expect(sandbox.performanceSelectionState('member-sheet', 'memberSheetPerformanceFilter').status).toBe('confirmed');

    sandbox.bindSheetLibraryFilters();
    clear.addEventListener.mock.calls[0][1]();
    open('member-sheet-viewer');
    open('member-sheet');
    sandbox.updateSheetLibraryPerformanceFilter();
    expect(state.sheetFilters).toEqual({ performanceId: '', piece: '', part: '' });
    sandbox.resetPortalDataForAccountChange();
    expect(state.performanceSelections.fields).toEqual({});
    expect(state.sheetFilters).toEqual({ performanceId: '', piece: '', part: '' });
    state.essentialDataLoaded = true;
    sandbox.updateSheetLibraryPerformanceFilter();
    expect(state.sheetFilters.performanceId).toBe(outcome === 'success' ? '3' : '2');
});
