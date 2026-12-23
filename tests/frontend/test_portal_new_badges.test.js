const fs = require('node:fs');
const vm = require('node:vm');

const moduleSource = name => fs.readFileSync('src/static/js/modules/' + name + '.js', 'utf8');
const server = Date.parse('2026-12-21T03:00:00Z');
const when = offset => new Date(server + offset).toISOString();
const reply = json => ({ ok: true, json: async () => json });
const screen = (key, updated = -100, expires = 10000) => ({
    key, updated_at: when(updated), expires_at: when(expires),
});

function harness(module) {
    const buttons = [];
    const titles = [];
    const panel = { hidden: false };
    const root = {
        querySelectorAll: selector => selector.includes("data-portal-new-row") ? titles : buttons,
        createElement: () => ({}),
        addEventListener: vi.fn(),
    };
    const state = { currentMemberTab: 'member-home', recordingsLoaded: false };
    const sandbox = {
        window: null, document: root, console, setTimeout, clearTimeout,
        // The VM has its own Date unless it shares Vitest's fake clock here.
        Date,
        performance: { now: () => Date.now() - server },
        localStorage: { getItem: () => 'device' },
        fetchWithTimeout: vi.fn(), request: vi.fn(),
        renderRecordings: vi.fn(), setLoadingBar: vi.fn(), clearLoadingBar: vi.fn(),
        portalRuntimeContext: {
            PORTAL_DEVICE_ID_KEY: 'deviceKey', appState: state,
            getById: id => id === 'memberPanel' ? panel : null,
            dbCache: { getEntry: vi.fn() },
        },
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(moduleSource(module), sandbox);
    const button = (key, attr = 'homeTab') => {
        const node = {
            dataset: { [attr]: key },
            querySelector: () => node.badge,
            append: badge => {
                node.badge = badge;
                badge.remove = () => { node.badge = undefined; };
            },
        };
        buttons.push(node);
        return node;
    };
    const title = (screen, id) => {
        const node = button(screen, 'portalNewScreen');
        buttons.pop();
        node.dataset.portalNewRow = String(id);
        titles.push(node);
        return node;
    };
    return { sandbox, state, buttons, button, title };
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(server);
});
afterEach(() => vi.useRealTimers());

test('menu can render before receiving a server clock in a standalone context', () => {
    const { sandbox: s, button } = harness('navigation/menu');
    const node = button('member-event');
    delete s.performance;
    s.renderPortalNewBadges();
    expect(node.badge).toBeUndefined();
    expect(s.fetchWithTimeout).not.toHaveBeenCalled();
});

test('renders each menu surface, removes only the opened badge, and expires without a GET', async () => {
    const { sandbox: s, button } = harness('navigation/menu');
    const schedules = ['homeTab', 'homeTab', 'homeTab', 'evaShortcut'].map(attr => button('member-schedule', attr));
    const recording = button('member-recording');
    s.fetchWithTimeout.mockResolvedValueOnce(reply({ server_time: when(0), screens: [
        screen('member-schedule'), screen('member-recording', -100, 300), screen('member-event'),
    ] })).mockResolvedValue(reply({ recorded: true }));
    await s.loadPortalNewBadges();
    expect(schedules.map(node => node.badge.textContent)).toEqual(['NEW', 'NEW', 'NEW', 'NEW']);
    expect(recording.badge.className).toBe('portal-new-badge');
    expect(s.fetchWithTimeout).toHaveBeenCalledWith('/api/portal-updates', {
        cache: 'no-store', headers: { 'X-Device-Id': 'device' },
    }, 5000);
    expect(s.request).not.toHaveBeenCalled();
    const replacement = button('member-schedule');
    s.renderPortalNewBadges();
    expect(replacement.badge.textContent).toBe('NEW');
    expect(s.markPortalScreenOpened('member-schedule')).toBe(true);
    expect(schedules.every(node => !node.badge) && !replacement.badge).toBe(true);
    expect(recording.badge.textContent).toBe('NEW');
    await vi.advanceTimersByTimeAsync(300);
    expect(recording.badge).toBeUndefined();
    expect(s.fetchWithTimeout.mock.calls.map(([url]) => url)).toEqual([
        '/api/portal-updates', '/api/portal-updates/member-schedule/open',
    ]);
});

test('uses monotonic open time before a slow GET and retries the same timestamp once', async () => {
    const { sandbox: s, button } = harness('navigation/menu');
    const node = button('member-event');
    let respond;
    s.fetchWithTimeout.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }))
        .mockRejectedValueOnce(new Error('offline')).mockResolvedValue(reply({ recorded: true }));
    const loading = s.loadPortalNewBadges();
    let elapsed = 40;
    s.performance.now = () => elapsed;
    vi.setSystemTime(server + 86400000);
    expect(s.markPortalScreenOpened('member-event')).toBe(true);
    elapsed = 100;
    respond(reply({ server_time: when(100), screens: [screen('member-event', 20)] }));
    await loading;
    expect(node.badge).toBeUndefined();
    const sent = () => s.fetchWithTimeout.mock.calls.slice(1).map(([, opts]) => JSON.parse(opts.body).opened_at);
    expect(sent()).toEqual([when(40)]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent()).toEqual([when(40), when(40)]);
    s.fetchWithTimeout.mockResolvedValueOnce(reply({
        server_time: when(5100), screens: [screen('member-event', 41)],
    }));
    elapsed = 5100;
    await s.loadPortalNewBadges();
    expect(node.badge.textContent).toBe('NEW');
});

test('manual refresh resends remaining opens and a later update appears', async () => {
    const { sandbox: s, button } = harness('navigation/menu');
    const node = button('member-event');
    s.fetchWithTimeout.mockResolvedValueOnce(reply({ server_time: when(0), screens: [screen('member-event')] }))
        .mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('still offline'))
        .mockResolvedValueOnce(reply({ recorded: false }))
        .mockResolvedValueOnce(reply({ server_time: when(5000), screens: [screen('member-event', 1)] }));
    await s.loadPortalNewBadges();
    s.markPortalScreenOpened('member-event');
    await vi.advanceTimersByTimeAsync(5000);
    await s.loadPortalNewBadges({ flushPending: true });
    expect(s.fetchWithTimeout.mock.calls[3][0]).toBe('/api/portal-updates/member-event/open');
    expect(node.badge.textContent).toBe('NEW');
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.fetchWithTimeout).toHaveBeenCalledTimes(5);
});

test('account reset clears queued opens and discards late GET and POST responses', async () => {
    const { sandbox: s, button, title } = harness('navigation/menu');
    const node = button('member-part-info');
    const oldAccountRow = title('member-event', 1);
    let get, post;
    s.fetchWithTimeout.mockResolvedValueOnce(reply({ server_time: when(0), screens: [screen('member-part-info')] }))
        .mockImplementationOnce(() => new Promise((_, reject) => { post = reject; }))
        .mockImplementationOnce(() => new Promise(resolve => { get = resolve; }));
    await s.loadPortalNewBadges();
    expect(node.badge.textContent).toBe('NEW');
    expect(s.markPortalScreenOpened('member-bowing')).toBe(true);
    expect(node.badge).toBeUndefined();
    const old = s.loadPortalNewBadges();
    s.resetPortalNewBadges();
    get(reply({ server_time: when(0), screens: [screen('member-part-info')], rows: [eventRow()] }));
    post(new Error('offline'));
    await old;
    await vi.advanceTimersByTimeAsync(6000);
    expect(node.badge).toBeUndefined();
    expect(s.fetchWithTimeout).toHaveBeenCalledTimes(3);
    s.fetchWithTimeout.mockResolvedValueOnce(reply({ server_time: when(0), screens: [], rows: [] }))
        .mockResolvedValueOnce(reply({ recorded: true }));
    await s.loadPortalNewBadges();
    s.markPortalScreenOpened('member-event');
    expect(oldAccountRow.badge).toBeUndefined();
});

const cached = { files: [{ name: 'cached' }] };
const fresh = { files: [{ name: 'fresh' }] };

test('recordings reload from network and retry after cached offline display', async () => {
    const { sandbox: s, state } = harness('recordings');
    state.recordingsLoaded = true;
    s.portalRuntimeContext.dbCache.getEntry.mockResolvedValue({ data: cached });
    s.request.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(fresh);
    await s.ensureRecordingsLoaded({ reload: true });
    expect(state.recordingsLoaded).toBe(false);
    expect(state.recordings).toEqual(cached.files);
    await s.ensureRecordingsLoaded();
    expect(state.recordingsLoaded).toBe(false);
    await s.ensureRecordingsLoaded();
    expect(state.recordingsLoaded).toBe(true);
    expect(state.recordings).toEqual(fresh.files);
    for (const args of s.request.mock.calls) {
        expect(args).toEqual(['/api/recordings', { _forceRevalidate: true, _allowCacheFallback: false }]);
    }
});

test.each([
    [new Error('offline'), 1],
    [Object.assign(new Error('server'), { status: 503 }), 0],
    [Object.assign(new Error('expired session'), { status: 401 }), 0],
    [Object.assign(new Error('account'), { portalContextChanged: true }), 0],
])('keeps displayed recordings if forced reload fails with %s', async (error, cacheReads) => {
    const { sandbox: s, state } = harness('recordings');
    state.recordingsLoaded = true;
    state.recordings = cached.files;
    s.request.mockRejectedValue(error);
    s.portalRuntimeContext.dbCache.getEntry.mockResolvedValue(null);
    await expect(s.ensureRecordingsLoaded({ reload: true })).rejects.toBe(error);
    expect(state.recordingsLoaded).toBe(false);
    expect(state.recordings).toBe(cached.files);
    expect(s.portalRuntimeContext.dbCache.getEntry).toHaveBeenCalledTimes(cacheReads);
});

test('ordinary recordings load retains the original request path and loaded shortcut', async () => {
    const { sandbox: s, state } = harness('recordings');
    s.request.mockResolvedValue(fresh);
    await s.ensureRecordingsLoaded();
    await s.ensureRecordingsLoaded();
    expect(s.request.mock.calls).toEqual([['/api/recordings']]);
    expect(state.recordingsLoaded).toBe(true);
});

function deferredDataHarness() {
    const { sandbox: s, state } = harness('bootstrap_loader');
    s.loadExtraData = vi.fn(async names => names.forEach(name => s.markDeferredPortalDataLoaded(name)));
    s.loadSchedules = vi.fn(async () => {
        state.schedules = [{ notes: 'latest' }];
        s.markDeferredPortalDataLoaded('schedules');
    });
    s.loadEvents = vi.fn(async () => s.markDeferredPortalDataLoaded('events'));
    return { s, state };
}

test.each([
    ['member-schedule', 'schedules', 'loadSchedules'],
    ['member-practice-instruction', 'practiceInstructions', 'loadExtraData'],
    ['member-performance-day', 'performanceDayInfos', 'loadExtraData'],
    ['member-event', 'events', 'loadEvents'],
    ['member-date-adjustment', 'dateAdjustments', 'loadExtraData'],
])('forces only the updated collection for %s', async (tab, name, load) => {
    const { s } = deferredDataHarness();
    for (const collection of [name, 'absences', 'pieceInfos', 'eventResponses', 'dateAdjustmentResponses']) {
        s.markDeferredPortalDataLoaded(collection);
    }
    await s.ensureDeferredTabDataLoaded(tab, s.preparePortalNewTabData(tab));
    const call = load === 'loadExtraData' ? [[name], { _forceRevalidate: true }] : [{ _forceRevalidate: true }];
    expect(s[load].mock.calls).toEqual([call]);
    for (const loader of [s.loadExtraData, s.loadSchedules, s.loadEvents]) loader.mockClear();
    await s.ensureDeferredTabDataLoaded(tab);
    for (const loader of [s.loadExtraData, s.loadSchedules, s.loadEvents]) {
        expect(loader).not.toHaveBeenCalled();
    }
});

test('direct link does not re-fetch a checked events list', async () => {
    const { s } = deferredDataHarness();
    s.markDeferredPortalDataLoaded('events');
    await s.ensureDeferredTabDataLoaded('member-event', s.preparePortalNewTabData('member-event', { eventListChecked: true }));
    expect(s.loadEvents).not.toHaveBeenCalled();
    expect(s.isDeferredPortalDataLoaded('events')).toBe(true);
});

test('background completion revalidates the active NEW tab and invalidates a departed tab', async () => {
    const { s, state } = deferredDataHarness();
    let complete;
    s.loadAll = vi.fn(() => new Promise(resolve => { complete = resolve; }));
    s.renderBackgroundViews = vi.fn();
    s.loadFullDataInBackground();
    await vi.advanceTimersByTimeAsync(400);
    for (const tab of ['member-event', 'member-schedule']) {
        state.currentMemberTab = tab;
        await s.ensureDeferredTabDataLoaded(tab, s.preparePortalNewTabData(tab));
    }
    expect(state.schedules).toEqual([{ notes: 'latest' }]);
    state.schedules = [{ notes: 'stale background response' }];
    complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.schedules).toEqual([{ notes: 'latest' }]);
    expect(s.loadSchedules).toHaveBeenCalledTimes(2);
    expect(s.loadEvents).toHaveBeenCalledTimes(1);
    expect(s.isDeferredPortalDataLoaded('events')).toBe(false);
});


test('background completion reloads an active recording room only once', async () => {
    const { s, state } = deferredDataHarness();
    let complete;
    s.loadAll = vi.fn(() => new Promise(resolve => { complete = resolve; }));
    s.renderBackgroundViews = vi.fn();
    s.ensureRecordingsLoaded = vi.fn(async () => { state.recordingsLoaded = true; });
    state.currentMemberTab = 'member-recording';
    s.loadFullDataInBackground();
    await vi.advanceTimersByTimeAsync(400);
    s.preparePortalNewTabData('member-recording');
    await s.ensureRecordingsLoaded({ reload: true });
    complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.ensureRecordingsLoaded.mock.calls).toEqual([[{ reload: true }], [{ reload: true }]]);
});


test('failed and malformed GETs leave menu navigation usable', async () => {
    const { sandbox: s, button } = harness('navigation/menu');
    const node = button('member-event');
    s.fetchWithTimeout.mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(reply({ screens: {} }))
        .mockResolvedValueOnce(reply({ server_time: when(0), screens: [screen('member-event')] }))
        .mockResolvedValueOnce(reply({ recorded: false }));
    await s.loadPortalNewBadges();
    await s.loadPortalNewBadges();
    expect(node.badge).toBeUndefined();
    expect(s.markPortalScreenOpened('member-event')).toBe(false);
    await s.loadPortalNewBadges();
    expect(node.badge).toBeUndefined();
});


test('display settings and extra permissions still control which NEW buttons can exist', async () => {
    const { sandbox: s, state, button } = harness('navigation/menu');
    vm.runInContext(moduleSource('navigation/helpers'), s);
    Object.assign(s, {
        canAccessAdmin: () => false,
        canAccessSystemAdmin: () => false,
        paymentAlertInfo: () => ({ hasAlert: true }),
        orgShortName: () => 'Portal',
    });
    state.currentUserPermission = 'エキストラ';
    state.menuVisibility = { 'member-intro': false };
    const groups = s.portalMenuGroups();
    const items = groups.flatMap(group => group.items);
    const nodes = Object.fromEntries(items.map(item => [item.tab, button(item.tab)]));
    s.fetchWithTimeout.mockResolvedValue(reply({ server_time: when(0), screens: [
        screen('member-event'), screen('member-date-adjustment'), screen('member-intro'), screen('member-schedule'),
    ] }));
    await s.loadPortalNewBadges();
    for (const hidden of ['member-event', 'member-date-adjustment', 'member-intro']) {
        expect(nodes[hidden]).toBeUndefined();
    }
    expect(nodes['member-schedule'].badge.textContent).toBe('NEW');
    expect(nodes['member-payment']).toBeUndefined();
});

test('visibility restoration expires a badge even when its timer has not run', async () => {
    const { sandbox: s, button } = harness('navigation/menu');
    const node = button('member-event');
    s.fetchWithTimeout.mockResolvedValue(reply({ server_time: when(0), screens: [screen('member-event', -100, 500)] }));
    await s.loadPortalNewBadges();
    expect(node.badge.textContent).toBe('NEW');
    vi.setSystemTime(server + 500);
    s.document.visibilityState = 'visible';
    const listener = s.document.addEventListener.mock.calls.find(([event]) => event === 'visibilitychange')[1];
    listener();
    expect(node.badge).toBeUndefined();
    expect(s.fetchWithTimeout).toHaveBeenCalledTimes(1);
});


test('a failed deferred refresh leaves the loaded flag clear for the next open', async () => {
    const { s } = deferredDataHarness();
    const tab = 'member-schedule';
    s.markDeferredPortalDataLoaded('schedules');
    s.loadSchedules.mockRejectedValueOnce(new Error('offline'));
    await expect(s.ensureDeferredTabDataLoaded(tab, s.preparePortalNewTabData(tab))).rejects.toThrow('offline');
    expect(s.isDeferredPortalDataLoaded('schedules')).toBe(false);
    await s.ensureDeferredTabDataLoaded(tab);
    expect(s.loadSchedules).toHaveBeenCalledTimes(2);
    expect(s.isDeferredPortalDataLoaded('schedules')).toBe(true);
});


const eventRow = (id = '1', updated = -100, expires = 10000) => ({
    screen: 'member-event', id, updated_at: when(updated), expires_at: when(expires),
});

test('a visit retains only its selected row across refresh and redraw', async () => {
    const { sandbox: s, button, title } = harness('navigation/menu');
    const menu = button('member-event');
    const changed = title('member-event', 1);
    const unchanged = title('member-event', 2);
    s.fetchWithTimeout.mockResolvedValueOnce(reply({
        server_time: when(0), screens: [screen('member-event')], rows: [eventRow()],
    })).mockResolvedValueOnce(reply({ recorded: true })).mockResolvedValueOnce(reply({
        server_time: when(0), screens: [], rows: [],
    })).mockResolvedValue(reply({ recorded: true }));
    await s.loadPortalNewBadges();
    expect(menu.badge.textContent).toBe('NEW');
    expect(changed.badge).toBeUndefined();
    s.markPortalScreenOpened('member-event');
    expect(menu.badge).toBeUndefined();
    expect(changed.badge.textContent).toBe('NEW');
    expect(changed.badge.className).toBe('portal-new-badge portal-new-row-badge');
    expect(unchanged.badge).toBeUndefined();
    await s.loadPortalNewBadges({ flushPending: true });
    const replacement = title('member-event', 1);
    s.renderPortalNewRowBadges();
    expect(replacement.badge.textContent).toBe('NEW');
    s.markPortalScreenOpened('member-schedule');
    s.markPortalScreenOpened('member-event');
    expect(replacement.badge).toBeUndefined();
});

test.each(['none', 'older response first', 'newer response first'])('pending visit waits for current GET (refresh: %s)', async refreshOrder => {
    const { sandbox: s, button, title } = harness('navigation/menu');
    const changed = title('member-event', 1);
    const staleMenu = button('member-schedule');
    s.fetchWithTimeout.mockResolvedValueOnce(reply({ server_time: when(0), screens: [] }));
    await s.loadPortalNewBadges();
    s.fetchWithTimeout.mockClear();
    let openedOnServer = false;
    s.fetchWithTimeout.mockImplementation(url => {
        expect(url).toBe('/api/portal-updates/member-event/open');
        openedOnServer = true;
        return Promise.resolve(reply({ recorded: true }));
    });
    // Model the API evaluating the previous view at GET completion. A premature
    // POST would mark the row read before this response is produced.
    const deferredGet = (screens = []) => {
        let complete;
        s.fetchWithTimeout.mockImplementationOnce(() => new Promise(resolve => {
            complete = () => resolve(reply({
                server_time: when(0), screens, rows: openedOnServer ? [] : [eventRow()],
            }));
        }));
        return () => complete();
    };
    const complete = deferredGet(refreshOrder === 'newer response first' ? [screen('member-schedule')] : []);
    const initial = s.loadPortalNewBadges();
    s.markPortalScreenOpened('member-event');
    expect(s.fetchWithTimeout).toHaveBeenCalledTimes(1);
    expect(changed.badge).toBeUndefined();
    let current = initial;
    let completeCurrent = complete;
    const refresh = refreshOrder !== 'none';
    if (refresh) {
        completeCurrent = deferredGet();
        current = s.loadPortalNewBadges({ flushPending: true });
        expect(s.fetchWithTimeout.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('/api/portal-updates'));
        expect(changed.badge).toBeUndefined();
        if (refreshOrder === 'older response first') {
            complete();
            await initial;
            expect(s.fetchWithTimeout.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('/api/portal-updates'));
            expect(changed.badge).toBeUndefined();
        }
    }
    expect(openedOnServer).toBe(false);
    completeCurrent();
    await current;
    expect(s.fetchWithTimeout.mock.calls.map(([url]) => url)).toEqual([
        ...Array(refresh ? 2 : 1).fill('/api/portal-updates'), '/api/portal-updates/member-event/open',
    ]);
    expect(openedOnServer).toBe(true);
    expect(changed.badge.textContent).toBe('NEW');
    if (refreshOrder === 'newer response first') {
        complete(); // The server has now received the open, so the older GET returns no rows.
        await initial;
        s.renderPortalNewBadges();
        expect(s.fetchWithTimeout).toHaveBeenCalledTimes(3);
        expect(staleMenu.badge).toBeUndefined();
        expect(changed.badge.textContent).toBe('NEW');
        s.markPortalScreenOpened('member-event');
        expect(changed.badge).toBeUndefined();
    }
});

test('opening twice before the first GET uses the previous open as its boundary', async () => {
    const { sandbox: s, title } = harness('navigation/menu');
    const earlier = title('member-event', 1);
    const later = title('member-event', 2);
    let complete;
    s.fetchWithTimeout.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }))
        .mockResolvedValueOnce(reply({ recorded: true }));
    const loading = s.loadPortalNewBadges();
    s.markPortalScreenOpened('member-event');
    vi.setSystemTime(server + 50);
    s.markPortalScreenOpened('member-event');
    complete(reply({ server_time: when(50), screens: [], rows: [eventRow(), eventRow('2', 5)] }));
    await loading;
    expect(earlier.badge).toBeUndefined();
    expect(later.badge.textContent).toBe('NEW');
});

test.each(['network error', 'invalid response'])('initial GET settles without rows after %s and releases the queued POST', async failure => {
    const { sandbox: s, title } = harness('navigation/menu');
    const changed = title('member-event', 1);
    let finishGet;
    s.fetchWithTimeout.mockImplementationOnce(() => new Promise((resolve, reject) => {
        finishGet = () => {
            if (failure === 'network error') reject(new Error('offline'));
            else resolve(reply({ server_time: 'invalid', screens: [], rows: [eventRow()] }));
        };
    })).mockRejectedValueOnce(new Error('receipt unavailable'))
        .mockResolvedValueOnce(reply({ recorded: true }));
    const loading = s.loadPortalNewBadges();
    s.markPortalScreenOpened('member-event');
    expect(s.fetchWithTimeout).toHaveBeenCalledTimes(1);
    vi.setSystemTime(server + 100);
    finishGet();
    await loading;
    expect(changed.badge).toBeUndefined();
    expect(s.fetchWithTimeout.mock.calls.map(([url]) => url)).toEqual([
        '/api/portal-updates', '/api/portal-updates/member-event/open',
    ]);
    expect(JSON.parse(s.fetchWithTimeout.mock.calls[1][1].body)).toEqual({ opened_at: when(0) });
    await vi.advanceTimersByTimeAsync(4999);
    expect(s.fetchWithTimeout).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.fetchWithTimeout.mock.calls[2]).toEqual(s.fetchWithTimeout.mock.calls[1]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.fetchWithTimeout).toHaveBeenCalledTimes(3);
});

test('a failed refresh settles a pending visit without cached rows and keeps an already open visit', async () => {
    const { sandbox: s, button, title } = harness('navigation/menu');
    const eventMenu = button('member-event');
    const sheetMenu = button('member-sheet');
    const event = title('member-event', 1);
    const sheet = title('member-sheet', 1);
    s.fetchWithTimeout.mockResolvedValueOnce(reply({
        server_time: when(1000),
        screens: [screen('member-event'), screen('member-sheet')],
        rows: [eventRow(), { ...eventRow(), screen: 'member-sheet' }],
    })).mockResolvedValueOnce(reply({ recorded: true }))
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(reply({ recorded: true }));

    await s.loadPortalNewBadges();
    s.markPortalScreenOpened('member-event');
    expect(event.badge.textContent).toBe('NEW');
    expect(eventMenu.badge).toBeUndefined();
    expect(sheetMenu.badge.textContent).toBe('NEW');

    vi.setSystemTime(server + 50);
    const refresh = s.loadPortalNewBadges({ flushPending: true });
    s.markPortalScreenOpened('member-sheet');
    expect(s.fetchWithTimeout).toHaveBeenCalledTimes(3);
    vi.setSystemTime(server + 100);
    await refresh;

    expect(s.fetchWithTimeout).toHaveBeenCalledTimes(4);
    const [url, options] = s.fetchWithTimeout.mock.calls[3];
    expect(url).toBe('/api/portal-updates/member-sheet/open');
    expect(JSON.parse(options.body)).toEqual({ opened_at: when(1050) });
    expect(sheetMenu.badge).toBeUndefined();
    expect(sheet.badge).toBeUndefined();
    expect(event.badge.textContent).toBe('NEW');
});

test.each([undefined, { unexpected: [eventRow()] }])('GET with legacy or invalid rows (%j) clears cached candidates and preserves menu NEW', async rows => {
    const { sandbox: s, button, title } = harness('navigation/menu');
    const changed = title('member-event', 1);
    const menu = button('member-event');
    const data = { server_time: when(0), screens: [screen('member-event')] };
    s.fetchWithTimeout.mockResolvedValueOnce(reply({ ...data, rows: [eventRow()] }))
        .mockResolvedValueOnce(reply(rows === undefined ? data : { ...data, rows }))
        .mockResolvedValueOnce(reply({ recorded: true }));
    await s.loadPortalNewBadges();
    await s.loadPortalNewBadges();
    expect(menu.badge.textContent).toBe('NEW');
    s.markPortalScreenOpened('member-event');
    expect(menu.badge).toBeUndefined();
    expect(changed.badge).toBeUndefined();
});

test('row labels expire, reset, and ignore invalid data and bowing rows', async () => {
    const { sandbox: s, title } = harness('navigation/menu');
    const expires = title('member-event', 1);
    const remains = title('member-event', 2);
    const invalid = title('member-event', 3);
    const bowing = title('member-part-info', 4);
    s.fetchWithTimeout.mockResolvedValueOnce(reply({ server_time: when(0), screens: [], rows: [
        eventRow('1', -100, 100), eventRow('2'), { ...eventRow('3'), expires_at: 'bad' },
        { ...eventRow('4'), screen: 'member-part-info' },
    ] })).mockResolvedValue(reply({ recorded: true }));
    await s.loadPortalNewBadges();
    s.markPortalScreenOpened('member-event');
    s.markPortalScreenOpened('member-bowing');
    expect(invalid.badge).toBeUndefined();
    expect(bowing.badge).toBeUndefined();
    await vi.advanceTimersByTimeAsync(100);
    expect(expires.badge).toBeUndefined();
    expect(remains.badge.textContent).toBe('NEW');
    s.resetPortalNewBadges();
    expect(remains.badge).toBeUndefined();
});
