const fs = require('node:fs');
const vm = require('node:vm');
const { createHttpHarness } = require('./helpers/portal_http_harness.cjs');

const url = '/api/notices';
const notice = (id, title) => ({ id, title, date: '2026-12-24', content: title + ' 本文', created_by_member_id: 7 });
const original = notice(1, '最初のお知らせ');
const updated = notice(2, '新着のお知らせ');
const nextTurn = () => vi.advanceTimersByTimeAsync(0);
function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

function element(onMarkup = () => {}) {
    let markup = '';
    const children = [];
    const listeners = {};
    return {
        hidden: false, isConnected: true, closest: () => null, value: '',
        get innerHTML() { return markup + children.map(child => child.innerHTML).join(''); },
        set innerHTML(value) { markup = value; children.length = 0; onMarkup(value); },
        get textContent() { return markup; },
        set textContent(value) { this.innerHTML = value; },
        appendChild: child => children.push(child),
        addEventListener: (type, listener) => { listeners[type] = listener; },
        click: () => listeners.click?.(),
    };
}

function load(ctx, file) {
    vm.runInContext(fs.readFileSync('src/static/js/' + file, 'utf8'), ctx, { filename: file });
}

function noticesHarness({ respond, notification = false } = {}) {
    const http = respond && createHttpHarness(respond);
    const ctx = http?.ctx || { Date, portalRuntimeContext: { appState: {} }, request: vi.fn(),
        localStorage: { getItem: () => null }, showAlert: vi.fn() };
    const state = ctx.portalRuntimeContext.appState;
    Object.assign(state, { portalAuthVerified: true, essentialDataLoaded: true,
        currentUserMemberId: 7, currentUserPermission: '一般', notices: [] });
    const ids = ['portalHomeAnnouncements', 'portalHomeNoticeList', 'portalNoticeHistoryBtn', 'portalNoticeRegisterBtn',
        'noticeHistoryList', 'notice-historyTab', 'noticeDetailHeader', 'noticeDetailContent', 'noticeDetailBackBtn',
        'noticeFormHeader', 'noticeDate', 'noticeTitle', 'noticeContent', 'noticeSaveBtn', 'noticeFormBackBtn',
        'evaNoticeCount', 'memberPanel'];
    const dom = Object.fromEntries(ids.map(id => [id, element()]));
    dom.portalHomeAnnouncements = element(() => { dom.portalHomeNoticeList.innerHTML = ''; });
    dom['notice-historyTab'].hidden = true;
    Object.assign(ctx.portalRuntimeContext, { getById: id => dom[id], today: () => '2026-12-24' });
    Object.assign(ctx, {
        window: ctx, URL, location: { href: 'https://portal.test/' + (notification ? '?notification=notice-history' : '') },
        document: { createElement: () => element() }, console: { warn: vi.fn() },
        setupPortalHome: vi.fn(), renderMenuGroups: vi.fn(), renderPortalHome: vi.fn(),
        scrollTo: vi.fn(), escapeHtml: String, formatDateWithWeekday: String, comparePortalInstantDesc: () => 0,
        emptyText: (items, message) => items.length ? '' : message, confirmDelete: () => true,
        jsonOptions: (method, body) => ({ method, body: JSON.stringify(body) }),
        showMemberTab: vi.fn(tab => { dom['notice-historyTab'].hidden = tab !== 'notice-history'; }),
    });
    if (!http) vm.createContext(ctx);
    else load(ctx, 'modules/common_helpers/transport_retry.js');
    load(ctx, 'modules/notices.js');
    const home = dom.portalHomeAnnouncements;
    async function initial(items = [original]) {
        ctx.request.mockResolvedValueOnce(items);
        ctx.renderPortalNoticeHome(home);
        await nextTurn();
    }
    return { ...http, ctx, state, dom, home, initial };
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T03:00:00Z'));
});
afterEach(() => vi.useRealTimers());

test.each(['resume', 'home'])('A-1/A-2: %s refresh starts at 60,000ms and updates home', async reason => {
    const { ctx, dom, initial } = noticesHarness();
    await initial();
    vi.advanceTimersByTime(59999);
    await ctx.revalidatePortalNotices({ reason });
    expect(ctx.request).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    ctx.request.mockResolvedValueOnce([updated]);
    await ctx.revalidatePortalNotices({ reason });
    expect(ctx.request).toHaveBeenCalledTimes(2);
    expect(ctx.request).toHaveBeenLastCalledWith(url, {
        _forceRevalidate: true, _allowCacheFallback: false, _suppressErrorAlert: true, _requestOrigin: 'automatic',
    });
    expect(dom.portalHomeNoticeList.innerHTML).toContain(updated.title);
});

test('A-3/A-4/A-6: history opens immediately, shares a refresh, and replaces added, edited and removed items', async () => {
    const { ctx, dom, home, state, initial } = noticesHarness();
    const removed = notice(3, '削除されるお知らせ');
    const edited = { ...original, title: '編集後のお知らせ' };
    await initial([original, removed]);
    const read = deferred();
    ctx.request.mockReturnValueOnce(read.promise);
    await dom.portalNoticeHistoryBtn.onclick({ type: 'click' });
    const joined = ctx.revalidatePortalNotices({ reason: 'history' });
    expect(dom['notice-historyTab'].hidden).toBe(false);
    expect(dom.noticeHistoryList.innerHTML).toContain(removed.title);
    expect(dom.portalHomeNoticeList.innerHTML).toContain(original.title);
    expect(home.innerHTML).not.toContain('読み込み中');
    expect(ctx.request).toHaveBeenCalledTimes(2);
    expect(ctx.request.mock.calls[1][1]._requestOrigin).toBe('manual');
    read.resolve([updated, edited]);
    await joined;
    expect(state.notices).toEqual([updated, edited]);
    for (const list of [dom.portalHomeNoticeList, dom.noticeHistoryList]) {
        expect(list.innerHTML).toContain(updated.title);
        expect(list.innerHTML).toContain(edited.title);
        expect(list.innerHTML).not.toContain(removed.title);
        expect(list.innerHTML).not.toContain(original.title);
    }
});

test.each([false, true])('history warns once for a shared failure unless retry wait already warned: %s', async noticeShown => {
    const { ctx, dom, initial } = noticesHarness();
    await initial();
    const read = deferred();
    ctx.request.mockReturnValueOnce(read.promise);
    await Promise.all([ctx.openPortalNoticeHistory(), ctx.openPortalNoticeHistory()]);
    const joined = ctx.revalidatePortalNotices({ reason: 'history' });
    read.reject(Object.assign(new Error('temporary'), { portalRetryWait: { noticeShown } }));
    await joined;
    expect(ctx.request).toHaveBeenCalledTimes(2);
    expect(dom.noticeHistoryList.innerHTML).toContain(original.title);
    expect(ctx.showAlert.mock.calls).toEqual(noticeShown ? [] : [['お知らせを取得できませんでした', 'warning']]);
});

test('returning from a notice detail to the history refreshes it within 60 seconds', async () => {
    const { ctx, dom, initial } = noticesHarness();
    await initial();
    ctx.openPortalNoticeDetail(original.id, 'notice-history');
    ctx.request.mockResolvedValueOnce([updated]);
    dom.noticeDetailBackBtn.click();
    await nextTurn();
    expect(ctx.request).toHaveBeenCalledTimes(2);
    expect(dom['notice-historyTab'].hidden).toBe(false);
    expect(dom.noticeHistoryList.innerHTML).toContain(updated.title);
});

function networkResponse(mode, options) {
    if (mode === 'HTTP 500') return new Response('unavailable', { status: 500 });
    if (mode === 'network') throw new Error('offline');
    return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
    });
}
const jsonResponse = (items, etag = '"notices"') => new Response(JSON.stringify(items), {
    headers: { 'Content-Type': 'application/json', ETag: etag },
});

async function advanceReadFailure(ctx, mode) {
    if (mode === 'network') await vi.advanceTimersByTimeAsync(1000); // 250ms + 750ms retry delays
    if (mode === 'timeout') await vi.advanceTimersByTimeAsync(ctx.PORTAL_TIMEOUT_GET);
}

describe.each(['resume', 'home'])('A-5: real request error handling for %s', reason => {
    test.each(['network', 'timeout', 'HTTP 500'])('preserves the lists and count on %s; request without suppression still alerts', async mode => {
        let failing = false;
        const { ctx, dom, home, state, calls } = noticesHarness({
            respond: (_url, options) => failing ? networkResponse(mode, options) : jsonResponse(calls.length === 1 ? [original] : [updated]),
        });
        ctx.renderPortalNoticeHome(home);
        await nextTurn();
        ctx.showMemberTab('notice-history');
        ctx.renderPortalNoticeHistory();
        vi.advanceTimersByTime(60000);
        failing = true;
        const attempts = mode === 'network' ? 3 : 1;
        const pending = ctx.revalidatePortalNotices({ reason });
        await advanceReadFailure(ctx, mode);
        await pending;
        expect(calls).toHaveLength(1 + attempts);
        expect(ctx.showAlert).not.toHaveBeenCalled();
        expect(state.notices).toEqual([original]);
        expect(dom.evaNoticeCount.textContent).toBe('1件');
        expect(dom.portalHomeNoticeList.innerHTML).toContain(original.title);
        expect(dom.noticeHistoryList.innerHTML).toContain(original.title);

        const rejection = expect(ctx.request(url, { _forceRevalidate: true, _allowCacheFallback: false }))
            .rejects.toThrow();
        await advanceReadFailure(ctx, mode);
        await rejection;
        expect(ctx.showAlert).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'danger');

        failing = false;
        await ctx.revalidatePortalNotices({ reason });
        expect(calls).toHaveLength(2 + 2 * attempts);
        expect(state.notices).toEqual([updated]);
        expect(dom.portalHomeNoticeList.innerHTML).toContain(updated.title);
        expect(dom.noticeHistoryList.innerHTML).toContain(updated.title);
    });
});

test('suppressing notice GET errors preserves authentication recovery and the expired-session alert', async () => {
    const { ctx, calls } = noticesHarness({ respond: requestedUrl => (
        new Response(null, { status: requestedUrl === url ? 401 : 500 })
    ) });
    await expect(ctx.request(url, { _suppressErrorAlert: true, _requestOrigin: 'automatic' }))
        .rejects.toThrow('ログイン期限が切れました。再ログインしてください。');
    expect(calls.map(call => call.url)).toEqual([url, '/api/auth/devices/fixture-device']);
    expect(ctx.showPortalLogin).toHaveBeenCalledOnce();
    expect(ctx.showAlert).toHaveBeenCalledExactlyOnceWith('ログイン期限が切れました。再ログインしてください。', 'danger');
});

test.each(['POST', 'PUT', 'DELETE'])('A-7: a pending refresh cannot undo a local %s', async method => {
    const { ctx, dom, state, initial } = noticesHarness();
    await initial();
    const read = deferred();
    const retry = deferred();
    const saved = notice(method === 'PUT' ? 1 : 2, '自分が保存したお知らせ');
    const localItems = method === 'DELETE' ? [] : method === 'PUT' ? [saved] : [original, saved];
    ctx.request.mockReturnValueOnce(read.promise).mockResolvedValueOnce(saved).mockReturnValueOnce(retry.promise);
    const refresh = ctx.revalidatePortalNotices({ reason: 'history' });
    await nextTurn();
    if (method === 'DELETE') {
        ctx.openPortalNoticeDetail(original.id, 'notice-history');
        await ctx.deletePortalNotice(original);
        expect(dom['notice-historyTab'].hidden).toBe(false);
    } else {
        ctx.openPortalNoticeForm(method === 'PUT' ? original : null);
        dom.noticeTitle.value = saved.title;
        dom.noticeContent.value = saved.content;
        await ctx.savePortalNotice();
    }
    expect(ctx.request).toHaveBeenCalledTimes(3);
    expect(ctx.request.mock.calls[2][1].method).toBe(method);
    expect(state.notices).toEqual(localItems);
    read.resolve([original]);
    await nextTurn();
    expect(state.notices).toEqual(localItems);
    expect(ctx.request).toHaveBeenCalledTimes(4);
    retry.resolve(localItems);
    await refresh;
    expect(state.notices).toEqual(localItems);
});

describe.each(['initial read', 'refresh'])('A-8: account switch during %s', kind => {
    test.each([
        ['success', true], ['success', false], ['failure', true], ['failure', false],
    ])('discards the old %s (old completes first: %s)', async (result, oldFirst) => {
        const { ctx, state, dom, home, initial } = noticesHarness();
        const old = deferred();
        const current = deferred();
        let oldDone;
        if (kind === 'refresh') {
            await initial();
            ctx.openPortalNoticeDetail(original.id, 'notice-history');
            ctx.request.mockReturnValueOnce(old.promise);
            oldDone = ctx.revalidatePortalNotices({ reason: 'history' });
            await nextTurn();
        } else {
            ctx.request.mockReturnValueOnce(old.promise);
            ctx.renderPortalNoticeHome(home);
            oldDone = ctx.openPortalNoticeHistory();
        }
        dom.noticeHistoryList.innerHTML = original.title;
        ctx.resetPortalNoticesForAccountChange();
        state.currentUserMemberId = 8;
        expect(state.selectedPortalNoticeId).toBeNull();
        expect(state.noticeEditingId).toBeNull();
        for (const id of ['noticeHistoryList', 'noticeDetailHeader', 'noticeDetailContent']) {
            expect(dom[id].innerHTML).toBe('');
        }
        expect(home.innerHTML).toContain('読み込み中');
        expect(dom.evaNoticeCount.textContent).toBe('未取得');
        ctx.request.mockReturnValueOnce(current.promise);
        ctx.renderPortalNoticeHome(home);
        const newHistory = ctx.openPortalNoticeHistory();
        ctx.showMemberTab.mockClear();
        const finishOld = () => result === 'success' ? old.resolve([original]) : old.reject(new Error('old failure'));
        if (oldFirst) {
            finishOld();
            await oldDone;
            await nextTurn();
            expect(ctx.showMemberTab).not.toHaveBeenCalled();
            expect(state.notices).toEqual([]);
            expect(home.innerHTML).toContain('読み込み中');
            const joined = ctx.ensurePortalNoticesLoaded();
            expect(ctx.request).toHaveBeenCalledTimes(kind === 'refresh' ? 3 : 2);
            current.resolve([updated]);
            await joined;
        } else {
            current.resolve([updated]);
            await newHistory;
            finishOld();
            await oldDone;
        }
        await newHistory;
        expect(state.notices).toEqual([updated]);
        expect(dom.portalHomeNoticeList.innerHTML).toContain(updated.title);
        expect(dom.portalHomeNoticeList.innerHTML).not.toContain(original.title);
        expect(dom.noticeHistoryList.innerHTML).toContain(updated.title);
        expect(dom.noticeHistoryList.innerHTML).not.toContain(original.title);
        expect(dom.noticeDetailHeader.innerHTML).toBe('');
        expect(dom.noticeDetailContent.innerHTML).toBe('');
        expect(dom.evaNoticeCount.textContent).toBe('1件');
        expect(ctx.showMemberTab).toHaveBeenCalledExactlyOnceWith('notice-history', false, { waitForTab: true });
        expect(ctx.showAlert).not.toHaveBeenCalled();
    });
});

test('A-8: an old refresh finishing first cannot release the new account refresh', async () => {
    const { ctx, state, initial } = noticesHarness();
    await initial();
    const before = deferred();
    ctx.request.mockReturnValueOnce(before.promise);
    const oldRefresh = ctx.revalidatePortalNotices({ reason: 'history' });
    await nextTurn();
    ctx.resetPortalNoticesForAccountChange();
    state.currentUserMemberId = 8;
    await initial([updated]);
    const after = deferred();
    const newest = notice(3, '切替後の新着');
    ctx.request.mockReturnValueOnce(after.promise);
    const refresh = ctx.revalidatePortalNotices({ reason: 'history' });
    await nextTurn();
    before.resolve([original]);
    await oldRefresh;
    const joined = ctx.revalidatePortalNotices({ reason: 'history' });
    await nextTurn();
    expect(ctx.request).toHaveBeenCalledTimes(4);
    expect(state.notices).toEqual([updated]);
    after.resolve([newest]);
    await Promise.all([refresh, joined]);
    expect(state.notices).toEqual([newest]);
});

test.each(['save', 'delete'])('A-8: ignores the result of a %s after an account switch', async operation => {
    const { ctx, state, dom, initial } = noticesHarness();
    await initial();
    ctx.openPortalNoticeDetail(original.id, 'notice-history');
    const mutation = deferred();
    ctx.request.mockReturnValueOnce(mutation.promise);
    if (operation === 'save') ctx.openPortalNoticeForm(original);
    const finish = operation === 'save' ? ctx.savePortalNotice() : ctx.deletePortalNotice(original);
    ctx.resetPortalNoticesForAccountChange();
    state.currentUserMemberId = 8;
    await initial([updated]);
    ctx.showMemberTab.mockClear();
    mutation.resolve({ ...original, title: '旧アカウントの編集' });
    await finish;
    expect(state.notices).toEqual([updated]);
    expect(dom.portalHomeNoticeList.innerHTML).toContain(updated.title);
    expect(ctx.showAlert).not.toHaveBeenCalled();
    expect(ctx.showMemberTab).not.toHaveBeenCalled();
});

test('A-10: a launch from a notice notification forces one server GET even with fresh cache', async () => {
    const { ctx, cache, calls, dom, home } = noticesHarness({ notification: true, respond: () => jsonResponse([updated]) });
    cache.set(url, { data: [original], timestamp: Date.now(), validatedAt: Date.now() });
    ctx.renderPortalNoticeHome(home);
    await ctx.openPortalNoticeHistory({ fromNotification: true });
    await nextTurn();
    expect(calls.map(call => call.url)).toEqual([url]);
    expect(dom['notice-historyTab'].hidden).toBe(false);
    expect(dom.noticeHistoryList.innerHTML).toContain(updated.title);
});

test('a failed notification-launch read retries as a normal initial read', async () => {
    const { ctx, dom, home } = noticesHarness({ notification: true });
    ctx.request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([updated]);
    ctx.renderPortalNoticeHome(home);
    await ctx.openPortalNoticeHistory({ fromNotification: true });
    expect(ctx.request).toHaveBeenCalledTimes(2);
    expect(ctx.request.mock.calls[0][1]).toMatchObject({ _forceRevalidate: true, _allowCacheFallback: false });
    const [, options] = ctx.request.mock.calls[1];
    expect(options).not.toHaveProperty('_forceRevalidate');
    expect(options).not.toHaveProperty('_allowCacheFallback');
    expect(dom.noticeHistoryList.innerHTML).toContain(updated.title);
    expect(ctx.showAlert).not.toHaveBeenCalled();
});

test.each([
    ['resume', 'network'], ['resume', 'timeout'], ['home', 'network'], ['home', 'timeout'],
])('A-11: %s refreshes the initial %s fallback before 60 seconds', async (reason, mode) => {
    let online = false;
    const { ctx, cache, calls, dom, home } = noticesHarness({ respond: (_url, options) => {
        if (!online) return networkResponse(mode, options);
        return jsonResponse([updated]);
    } });
    cache.set(url, { data: [original], timestamp: Date.now() - 120000, validatedAt: Date.now() - 120000 });
    ctx.renderPortalNoticeHome(home);
    await advanceReadFailure(ctx, mode);
    expect(dom.portalHomeNoticeList.innerHTML).toContain(original.title);
    expect(ctx.showAlert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('保存済みデータ'), 'warning');
    online = true;
    vi.advanceTimersByTime(1);
    await ctx.revalidatePortalNotices({ reason });
    expect(calls).toHaveLength(mode === 'network' ? 4 : 2);
    expect(dom.portalHomeNoticeList.innerHTML).toContain(updated.title);
});

test('304 confirms server freshness without reporting a fallback', async () => {
    const { ctx, cache, calls } = noticesHarness({ respond: () => new Response(null, { status: 304 }) });
    cache.set(url, { data: [original], etag: '"old"', timestamp: Date.now() - 120000, validatedAt: Date.now() - 120000 });
    await expect(ctx.ensurePortalNoticesLoaded()).resolves.toEqual([original]);
    await ctx.revalidatePortalNotices({ reason: 'resume' });
    expect(calls).toHaveLength(1);
    expect(calls[0].options.headers['If-None-Match']).toBe('"old"');
    expect(ctx.showAlert).not.toHaveBeenCalled();
});

test('A-12: startup guards prevent extra GETs during initial loading or before essential data', async () => {
    const { ctx, state } = noticesHarness();
    const read = deferred();
    state.essentialDataLoaded = false;
    await ctx.revalidatePortalNotices({ reason: 'resume' });
    expect(ctx.request).not.toHaveBeenCalled();
    state.essentialDataLoaded = true;
    ctx.request.mockReturnValueOnce(read.promise);
    const first = ctx.ensurePortalNoticesLoaded();
    await ctx.revalidatePortalNotices({ reason: 'resume' });
    expect(ctx.request).toHaveBeenCalledOnce();
    read.resolve([original]);
    await first;
    state.portalAuthVerified = false;
    await ctx.revalidatePortalNotices({ reason: 'history' });
    expect(ctx.request).toHaveBeenCalledOnce();
});

test.each(['detail', 'new form', 'edit form'])('A-14: refresh preserves the open %s', async screen => {
    const { ctx, state, dom, initial } = noticesHarness();
    await initial();
    if (screen === 'detail') ctx.openPortalNoticeDetail(original.id);
    else {
        ctx.openPortalNoticeForm(screen === 'edit form' ? original : null);
        dom.noticeDate.value = '2026-12-25';
        dom.noticeTitle.value = '入力中のタイトル';
        dom.noticeContent.value = '入力中の本文';
    }
    const navigation = [...ctx.showMemberTab.mock.calls];
    const detail = dom.noticeDetailContent.innerHTML;
    const header = dom.noticeDetailHeader.textContent;
    const editingId = state.noticeEditingId;
    ctx.request.mockResolvedValueOnce([updated]);
    await ctx.revalidatePortalNotices({ reason: 'history' });
    expect(state.notices).toEqual([updated]);
    expect(ctx.showMemberTab.mock.calls).toEqual(navigation);
    expect(dom.noticeDetailHeader.textContent).toBe(header);
    expect(dom.noticeDetailContent.innerHTML).toBe(detail);
    expect(state.noticeEditingId).toBe(editingId);
    if (screen !== 'detail') {
        expect([dom.noticeDate.value, dom.noticeTitle.value, dom.noticeContent.value])
            .toEqual(['2026-12-25', '入力中のタイトル', '入力中の本文']);
    }
});

test('an initial failure retains the loading and error text and leaves history closed', async () => {
    const { ctx, state, dom, home } = noticesHarness();
    state.currentUserPermission = 'エキストラ';
    ctx.request.mockRejectedValue(new Error('offline'));
    ctx.renderPortalNoticeHome(home);
    expect(home.innerHTML).toContain('お知らせを読み込み中...');
    expect(dom.portalNoticeRegisterBtn.hidden).toBe(true);
    await ctx.openPortalNoticeHistory();
    expect(home.innerHTML).toContain('お知らせを取得できませんでした');
    expect(ctx.showAlert).toHaveBeenCalledExactlyOnceWith('お知らせを取得できませんでした', 'danger');
    expect(ctx.showMemberTab).not.toHaveBeenCalled();
});

test.each([
    ['一般', true], ['管理者', true], ['システム管理者', true], ['エキストラ', false],
])('the empty home keeps its text and registration access for %s', async (permission, canRegister) => {
    const { state, dom, home, initial } = noticesHarness();
    state.currentUserPermission = permission;
    await initial([]);
    expect(home.innerHTML).toContain('お知らせはまだありません');
    expect(dom.portalNoticeRegisterBtn.hidden).toBe(!canRegister);
    expect(typeof dom.portalNoticeRegisterBtn.onclick === 'function').toBe(canRegister);
});
