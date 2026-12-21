const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(sandbox, file) {
    const filename = path.resolve(__dirname, '../../src/static/js/modules', file);
    vm.runInContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
}

function deferred() {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
}

function setup(hash = '#/event/2') {
    const listeners = {};
    const clicks = {};
    const appState = { portalAuthVerified: true, portalAuthTransition: 1, essentialDataLoaded: true, events: [{ id: 2 }] };
    const location = { origin: 'https://portal.example', pathname: '/', search: '?source=line', hash,
        get href() { return this.origin + this.pathname + this.search + this.hash; } };
    const history = {
        state: null,
        replaceState: vi.fn(function (state) { this.state = state; location.hash = ''; }),
    };
    let navigation = 0;
    const sandbox = vm.createContext({
        URL, console, appState,
        window: {
            location, history, portalRuntimeContext: { appState, getById: () => null },
            addEventListener: (type, listener) => { listeners[type] = listener; },
        },
        document: {
            querySelector: () => null, querySelectorAll: () => [],
            addEventListener: (type, listener) => { clicks[type] = listener; },
        },
        localStorage: { getItem: () => null },
        navigator: { clipboard: { writeText: vi.fn(async () => {}) } },
        nextPortalNavigation: () => ++navigation,
        isLatestPortalNavigation: (ticket) => ticket === navigation,
        makePortalHistoryState: (panelId, tabName) => ({ portalNavigation: true, panelId, tabName }),
        isExtraRestrictedMemberTab: () => appState.currentUserPermission === 'エキストラ',
        showMemberPanel: vi.fn(async () => {}),
        showMemberTab: vi.fn(async () => ++navigation),
        loadEvents: vi.fn(async () => true),
        isDeferredPortalDataLoaded: vi.fn(() => true),
        loadExtraData: vi.fn(async () => {}),
        renderPortalHome: vi.fn(),
        renderLoadingPlaceholders: vi.fn(),
        setLoadingBar: vi.fn(),
        renderEssentialViews: vi.fn(),
        loadEssentialData: vi.fn(async () => {}),
        renderMemberEventDetail: vi.fn(),
        renderMemberEventView: vi.fn(),
        showAlert: vi.fn(),
    });
    load(sandbox, 'events.js');
    load(sandbox, 'navigation/events.js');
    sandbox.loadAttendanceReminderAfterStartup = vi.fn();
    sandbox.loadPaymentAlertAfterStartup = vi.fn();
    sandbox.bindNavigation();
    return { sandbox, appState, location, history, listeners, clicks };
}

const missing = 'このイベントは見つかりません';
const failed = 'イベントを読み込めませんでした。もう一度リンクを開いてください';
const options = { _forceRevalidate: true, _allowCacheFallback: false };

test.each(['', '0', '-2', '2.0', '2/3', '2e1', '9007199254740993'])('rejects invalid event ID %j', async (id) => {
    const { sandbox } = setup('#/event/' + id);
    expect(sandbox.eventRegistrationUrl(id)).toBe('');
    await sandbox.openEventDirectLink();
    expect(sandbox.loadEvents).not.toHaveBeenCalled();
    expect(sandbox.renderMemberEventDetail).not.toHaveBeenCalled();
    expect(sandbox.renderMemberEventView).toHaveBeenCalledOnce();
    expect(sandbox.showAlert).toHaveBeenCalledWith(missing, 'warning');
});

test.each(['', '#intro-part-1'])('starts normally with hash %j without loading events', async (hash) => {
    const { sandbox, location, listeners } = setup(hash);
    await sandbox.enterPortal();
    listeners.hashchange();
    expect(location.hash).toBe(hash);
    expect(sandbox.loadEvents).not.toHaveBeenCalled();
    expect(sandbox.showAlert).not.toHaveBeenCalled();
});

test.each(['#intro-part-1', '#/event/2'])('finishes notification restoration before considering %s', async (hash) => {
    const { sandbox, location } = setup(hash);
    location.search = '?notification=1';
    const notification = deferred();
    sandbox.ensureNotificationsLoaded = vi.fn(async () => {});
    sandbox.window.PortalNotifications = { restoreTarget: vi.fn(() => notification.promise) };

    const startup = sandbox.enterPortal();
    await vi.waitFor(() => expect(sandbox.window.PortalNotifications.restoreTarget).toHaveBeenCalledOnce());
    expect(location.hash).toBe(hash);
    expect(sandbox.loadEvents).not.toHaveBeenCalled();
    notification.resolve();
    await startup;

    if (hash === '#/event/2') {
        expect(sandbox.loadEvents).toHaveBeenCalledExactlyOnceWith(options);
        expect(sandbox.renderMemberEventDetail).toHaveBeenCalledExactlyOnceWith(2);
    } else {
        expect(location.hash).toBe(hash);
        expect(sandbox.loadEvents).not.toHaveBeenCalled();
    }
});

test.each(['before login', 'during startup'])('defers a hash received %s to enterPortal', async (phase) => {
    const { sandbox, appState, location, listeners } = setup();
    if (phase === 'before login') appState.portalAuthVerified = false;
    else appState.essentialDataLoaded = false;
    listeners.hashchange();
    expect(location.hash).toBe('#/event/2');
    expect(sandbox.loadEvents).not.toHaveBeenCalled();
    appState.portalAuthVerified = true;
    await sandbox.enterPortal();
    expect(sandbox.loadEvents).toHaveBeenCalledExactlyOnceWith(options);
    expect(sandbox.renderMemberEventDetail).toHaveBeenCalledExactlyOnceWith(2);
});

test('retains the home history state and waits for the event tab to finish', async () => {
    const { sandbox, history, location } = setup();
    const home = sandbox.makePortalHistoryState('memberPanel', 'member-home');
    history.state = home;
    const opened = deferred();
    sandbox.showMemberTab.mockImplementation(async () => {
        const ticket = sandbox.nextPortalNavigation();
        await opened.promise;
        return ticket;
    });
    const processing = sandbox.enterPortal();
    await vi.waitFor(() => expect(sandbox.showMemberTab).toHaveBeenCalledWith('member-event', true, expect.objectContaining({ waitForTab: true })));
    expect(sandbox.renderMemberEventDetail).not.toHaveBeenCalled();
    expect(history.replaceState).toHaveBeenCalledWith(home, '', '/?source=line');
    expect(location.hash).toBe('');
    opened.resolve();
    await processing;
    expect(sandbox.renderMemberEventDetail).toHaveBeenCalledExactlyOnceWith(2);
    await sandbox.enterPortal();
    expect(sandbox.loadEvents).toHaveBeenCalledTimes(1);
});

test.each(['deleted', 'request failure', 'responses unavailable', 'superseded twice'])('shows the correct fallback for %s', async (outcome) => {
    const { sandbox, appState } = setup();
    if (outcome === 'deleted') sandbox.loadEvents.mockImplementation(async () => { appState.events = []; return true; });
    if (outcome === 'request failure') sandbox.loadEvents.mockRejectedValueOnce(new Error('offline'));
    if (outcome === 'responses unavailable') sandbox.isDeferredPortalDataLoaded.mockReturnValue(false);
    if (outcome === 'superseded twice') sandbox.loadEvents.mockResolvedValue(false);
    await sandbox.openEventDirectLink();
    expect(sandbox.loadEvents).toHaveBeenCalledTimes(outcome === 'superseded twice' ? 2 : 1);
    expect(sandbox.loadEvents).toHaveBeenLastCalledWith(options);
    if (outcome === 'responses unavailable') expect(sandbox.loadExtraData).toHaveBeenCalledExactlyOnceWith(['eventResponses']);
    expect(sandbox.renderMemberEventDetail).not.toHaveBeenCalled();
    expect(sandbox.renderMemberEventView).toHaveBeenCalledOnce();
    expect(sandbox.showAlert).toHaveBeenCalledExactlyOnceWith(outcome === 'deleted' ? missing : failed, 'warning');
});

test('retries a superseded verification once and seeds an event history entry', async () => {
    const { sandbox, listeners, history } = setup();
    sandbox.loadEvents.mockResolvedValueOnce(false);
    listeners.hashchange();
    await vi.waitFor(() => expect(sandbox.renderMemberEventDetail).toHaveBeenCalledExactlyOnceWith(2));
    expect(sandbox.loadEvents.mock.calls).toEqual([[options], [options]]);
    expect(history.state).toEqual(sandbox.makePortalHistoryState('memberPanel', 'member-event'));
});

test('extras are redirected home without checking event existence', async () => {
    const { sandbox, appState, history } = setup();
    appState.currentUserPermission = 'エキストラ';
    await sandbox.openEventDirectLink();
    expect(sandbox.loadEvents).not.toHaveBeenCalled();
    expect(sandbox.loadExtraData).not.toHaveBeenCalled();
    expect(sandbox.showMemberPanel).toHaveBeenCalledOnce();
    expect(history.state.tabName).toBe('member-home');
    expect(sandbox.showAlert).toHaveBeenCalledExactlyOnceWith('イベント調整は利用できません', 'warning');
});

test.each(['navigate', 'logout', 'switch account', 'expire', 'new link'])('handles %s during verification', async (action) => {
    const { sandbox, appState, location, clicks } = setup();
    const request = deferred();
    sandbox.loadEvents.mockReturnValueOnce(request.promise);
    const first = sandbox.openEventDirectLink();
    if (action === 'navigate') sandbox.nextPortalNavigation();
    if (action === 'logout') clicks.click({ target: { closest: () => ({}) } });
    if (action === 'expire' || action === 'logout') appState.portalAuthVerified = false;
    if (['expire', 'logout', 'switch account'].includes(action)) appState.portalAuthTransition += 1;
    if (action === 'new link') {
        appState.events.push({ id: 3 });
        location.hash = '#/event/3';
        await sandbox.openEventDirectLink();
    }
    request.resolve(true);
    await first;
    expect(sandbox.renderMemberEventDetail.mock.calls).toEqual(action === 'new link' ? [[3]] : []);
    if (action === 'expire' || action === 'logout') {
        appState.portalAuthVerified = true;
        appState.portalAuthTransition += 1;
        await sandbox.enterPortal();
        expect(sandbox.renderMemberEventDetail.mock.calls).toEqual(action === 'expire' ? [[2]] : []);
    }
});

test('copies only the current origin and event ID, or selects the fallback URL', async () => {
    const { sandbox } = setup();
    const field = { hidden: true, focus: vi.fn(), select: vi.fn(), setSelectionRange: vi.fn() };
    const url = 'https://portal.example/#/event/2';
    await sandbox.copyEventRegistrationLink(2, field);
    expect(sandbox.navigator.clipboard.writeText).toHaveBeenCalledExactlyOnceWith(url);
    expect(sandbox.showAlert).toHaveBeenCalledWith('コピーしました', 'success');
    expect(field.hidden).toBe(true);
    sandbox.navigator.clipboard.writeText.mockRejectedValueOnce(new Error('denied'));
    await sandbox.copyEventRegistrationLink(2, field);
    expect(field.value).toBe(url);
    expect(field.hidden).toBe(false);
    expect(field.focus).toHaveBeenCalledOnce();
    expect(field.select).toHaveBeenCalledOnce();
    expect(field.setSelectionRange).toHaveBeenCalledWith(0, url.length);
    expect(sandbox.showAlert).toHaveBeenLastCalledWith('URLを長押ししてコピーしてください', 'warning');
});

test('loadEvents preserves legacy request arguments and rejects a superseded verification result', async () => {
    const { sandbox, appState } = setup();
    load(sandbox, 'bootstrap_loader.js');
    const older = deferred();
    sandbox.renderEvents = vi.fn();
    sandbox.request = vi.fn().mockReturnValueOnce(older.promise).mockResolvedValueOnce([{ id: 3 }]);
    const verifying = sandbox.loadEvents(options);
    expect(sandbox.request).toHaveBeenNthCalledWith(1, '/api/events', options);
    await expect(sandbox.loadEvents()).resolves.toBe(true);
    expect(sandbox.request).toHaveBeenNthCalledWith(2, '/api/events');
    older.resolve([{ id: 2 }]);
    await expect(verifying).resolves.toBe(false);
    expect(appState.events).toEqual([{ id: 3 }]);
    expect(sandbox.renderEvents).toHaveBeenCalledOnce();
});

test('a verified load does not reuse a forced request that can return cached events', async () => {
    const { sandbox, appState } = setup();
    load(sandbox, 'bootstrap_loader.js');
    const cachedRequest = deferred();
    const flights = new Map();
    const key = ':0:/api/events:true';
    sandbox.window.portalRuntimeContext.inFlightGetRequests = flights;
    sandbox.renderEvents = vi.fn();
    sandbox.request = vi.fn().mockImplementationOnce(() => {
        const pending = cachedRequest.promise.finally(() => flights.delete(key));
        flights.set(key, pending);
        return pending;
    }).mockResolvedValueOnce([]);

    const regular = sandbox.loadEvents({ _requestOrigin: 'manual', _forceRevalidate: true });
    const verified = sandbox.loadEvents(options);
    expect(sandbox.request).toHaveBeenCalledExactlyOnceWith('/api/events', {
        _requestOrigin: 'manual', _forceRevalidate: true,
    });
    cachedRequest.resolve([{ id: 2 }]);
    await expect(regular).resolves.toBe(false);
    await expect(verified).resolves.toBe(true);
    expect(sandbox.request).toHaveBeenNthCalledWith(2, '/api/events', options);
    expect(appState.events).toEqual([]);
    expect(sandbox.renderEvents).toHaveBeenCalledOnce();
});

test.each([true, false])('event tab loading respects a completed verification attempt (%s)', async (checked) => {
    const { sandbox } = setup();
    load(sandbox, 'bootstrap_loader.js');
    sandbox.isDeferredPortalDataLoaded = vi.fn(() => false);
    sandbox.loadEvents = vi.fn(async () => true);
    sandbox.loadExtraData = vi.fn(async () => {});

    // A failed verified fetch leaves events unloaded. The tab must not retry
    // with the legacy cache fallback, but still loads the response collection.
    if (checked) await sandbox.ensureDeferredTabDataLoaded('member-event', { eventListChecked: true });
    else await sandbox.ensureDeferredTabDataLoaded('member-event');

    expect(sandbox.loadEvents.mock.calls).toEqual(checked ? [] : [[]]);
    expect(sandbox.loadExtraData).toHaveBeenCalledExactlyOnceWith(['eventResponses']);
});

test('a superseded tab completion cannot reopen event details after navigation', async () => {
    const { sandbox } = setup();
    const rendered = deferred();
    sandbox.showMemberTab.mockImplementation(async () => {
        const ticket = sandbox.nextPortalNavigation();
        await rendered.promise;
        return ticket;
    });
    const first = sandbox.openEventDirectLink();
    await vi.waitFor(() => expect(sandbox.showMemberTab).toHaveBeenCalledOnce());
    sandbox.nextPortalNavigation();
    rendered.resolve();
    await first;
    expect(sandbox.renderMemberEventDetail).not.toHaveBeenCalled();
    expect(sandbox.showAlert).not.toHaveBeenCalled();
});
