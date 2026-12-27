const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function settingsContext({ target = '', permission = '一般', verified = true, ios = false } = {}) {
    const appState = { portalAuthVerified: verified, currentUserPermission: permission, currentUserMemberId: 1 };
    const window = {
        portalRuntimeContext: { appState }, location: { href: `https://portal.example/?notification=${encodeURIComponent(target)}` },
        history: { state: { portalNavigation: true }, replaceState: vi.fn() }, isSecureContext: true,
        matchMedia: () => ({ matches: false }), PushManager: {}, Notification: {}
    };
    const sandbox = {
        window, URL, navigator: { userAgent: ios ? 'iPhone' : 'Chrome', serviceWorker: {} },
        document: { getElementById: vi.fn(), querySelector: vi.fn(() => ({ click: vi.fn() })) },
        showMemberTab: vi.fn(), openPortalNoticeHistory: vi.fn(), openMaintenanceHistory: vi.fn(), showSystemPanel: vi.fn(), showAdminPanel: vi.fn(), switchTab: vi.fn(),
        localStorage: { getItem: vi.fn(), removeItem: vi.fn(), setItem: vi.fn() }
    };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../../src/static/js/modules/notifications/settings.js'), 'utf8'), sandbox);
    return sandbox;
}

describe('notification target routing', () => {
    it('waiting renders keep the same account controls and do not invalidate an active render', async () => {
        const ctx = settingsContext();
        const elements = Object.fromEntries(['notificationSettingsTab', 'notificationCategories', 'notificationSaveBtn',
            'notificationEnableBtn', 'notificationDisableBtn', 'notificationStatus'].map((id) => [id, { disabled: false,
                replaceChildren: vi.fn(), append: vi.fn(), textContent: '' }]));
        ctx.document.getElementById.mockImplementation((id) => elements[id]);
        ctx.document.createElement = () => ({ dataset: {}, append() {} });
        ctx.request = vi.fn(async () => ({ categories: { notices: 'お知らせ' }, preferences: { notices: true } }));
        ctx.showAlert = vi.fn();
        await ctx.window.PortalNotifications.render();
        const count = elements.notificationCategories.replaceChildren.mock.calls.length;
        ctx.window.portalRetryWaitInfo = () => ({ blocked: true, message: 'あと1秒' });
        await ctx.window.PortalNotifications.render();
        expect(ctx.request).toHaveBeenCalledTimes(1);
        expect(elements.notificationCategories.replaceChildren).toHaveBeenCalledTimes(count);
        expect(elements.notificationSaveBtn.disabled).toBe(false);
        expect(ctx.showAlert).toHaveBeenCalledWith('あと1秒', 'warning');
        ctx.window.portalRuntimeContext.appState.currentUserMemberId = 2;
        await ctx.window.PortalNotifications.render();
        expect(ctx.request).toHaveBeenCalledTimes(2);
        expect(elements.notificationCategories.replaceChildren).toHaveBeenCalledTimes(count + 1);
    });
    it.each(['member-practice-instruction', 'member-promotion'])('opens the new notification target %s', async (target) => {
        const ctx = settingsContext({ target });
        await ctx.window.PortalNotifications.restoreTarget();
        expect(ctx.showMemberTab).toHaveBeenCalledWith(target);
    });
    it.each(['member-recording', 'member-sheet'])('keeps already delivered notification links usable for %s', async (target) => {
        const ctx = settingsContext({ target });
        await ctx.window.PortalNotifications.restoreTarget();
        expect(ctx.showMemberTab).toHaveBeenCalledWith(target);
    });
    it('preserves the target until authentication completes', async () => {
        const ctx = settingsContext({ target: 'member-schedule', verified: false });
        await ctx.window.PortalNotifications.restoreTarget();
        expect(ctx.showMemberTab).not.toHaveBeenCalled();
        expect(ctx.window.history.replaceState).not.toHaveBeenCalled();
    });
    it('uses existing member navigation and preserves the browser history state', async () => {
        const ctx = settingsContext({ target: 'member-schedule' });
        await ctx.window.PortalNotifications.restoreTarget();
        expect(ctx.showMemberTab).toHaveBeenCalledWith('member-schedule');
        expect(ctx.window.history.replaceState).toHaveBeenCalledWith(ctx.window.history.state, '', 'https://portal.example/');
    });
    it('passes the notification launch flag to the notice history before clearing the URL', async () => {
        const ctx = settingsContext({ target: 'notice-history' });
        ctx.openPortalNoticeHistory.mockImplementation(() => {
            expect(ctx.window.history.replaceState).not.toHaveBeenCalled();
        });
        await ctx.window.PortalNotifications.restoreTarget();
        expect(ctx.openPortalNoticeHistory).toHaveBeenCalledExactlyOnceWith({ fromNotification: true });
        expect(ctx.window.history.replaceState).toHaveBeenCalledOnce();
    });
    it.each(['https://evil.example', 'system-improvement-suggestion'])('rejects unsafe or unauthorized target %s', async (target) => {
        const ctx = settingsContext({ target });
        await ctx.window.PortalNotifications.restoreTarget();
        expect(ctx.showMemberTab).not.toHaveBeenCalled();
        expect(ctx.showSystemPanel).not.toHaveBeenCalled();
    });
    it('does not open event adjustments for extras', async () => {
        const ctx = settingsContext({ target: 'member-event', permission: 'エキストラ' });
        await ctx.window.PortalNotifications.restoreTarget();
        expect(ctx.showMemberTab).not.toHaveBeenCalled();
    });
    it('opens system admin suggestions through the existing system panel', async () => {
        const ctx = settingsContext({ target: 'system-improvement-suggestion', permission: 'システム管理者' });
        await ctx.window.PortalNotifications.restoreTarget();
        expect(ctx.showSystemPanel).toHaveBeenCalledOnce();
    });
    it.each(['管理者', 'システム管理者'])('opens member administration for %s', async (permission) => {
        const ctx = settingsContext({ target: 'admin-member', permission });
        ctx.document.getElementById.mockReturnValue({ hidden: false });
        await ctx.window.PortalNotifications.restoreTarget();
        expect(ctx.showAdminPanel).toHaveBeenCalledOnce();
        expect(ctx.switchTab).toHaveBeenCalledWith('adminPanel', 'member');
    });
    it('rejects member administration for a general member', async () => {
        const ctx = settingsContext({ target: 'admin-member' });
        await ctx.window.PortalNotifications.restoreTarget();
        expect(ctx.showAdminPanel).not.toHaveBeenCalled();
        expect(ctx.switchTab).not.toHaveBeenCalled();
    });
    it.each(['一般', '管理者', 'システム管理者'])('filters password reset settings for %s', async permission => {
        const ctx = settingsContext({ permission });
        const elements = Object.fromEntries(['notificationSettingsTab', 'notificationCategories', 'notificationSaveBtn',
            'notificationEnableBtn', 'notificationDisableBtn', 'notificationStatus'].map(id => [id, {
            replaceChildren: vi.fn(), append: vi.fn(),
        }]));
        ctx.document.getElementById.mockImplementation(id => elements[id]);
        ctx.document.createElement = () => ({ dataset: {}, append(...children) { this.children = children; } });
        ctx.request = vi.fn().mockResolvedValue({
            categories: { notices: 'お知らせ', password_resets: 'パスワードリセットの依頼' },
            preferences: { notices: true, password_resets: true },
        });
        await ctx.window.PortalNotifications.render();
        const controls = elements.notificationCategories.append.mock.calls.map(([row]) => row.children[0].id);
        expect(controls).toEqual(permission === 'システム管理者'
            ? ['notification-notices', 'notification-password_resets'] : ['notification-notices']);
    });
    it('explains the iPhone Home Screen requirement', () => {
        expect(settingsContext({ ios: true }).window.PortalNotifications.capabilities()).toContain('ホーム画面');
    });
    it('does not prompt for permission or subscribe when the module is loaded', () => {
        const ctx = settingsContext();
        expect(ctx.navigator.serviceWorker).toEqual({});
    });
});

const pauseKey = 'portalPushPausedByLogout';
const ownerKey = 'portalPushMemberId';
const pausedAt = '2026-12-24T00:00:00.000Z';
const subscriptionPath = '/api/notifications/subscriptions';
const settingsPath = '/api/notifications/settings';
const resumeOptions = {
    _forceRevalidate: true, _allowCacheFallback: false, _suppressErrorAlert: true, _requestOrigin: 'automatic',
};
const warning = '通知を再開できませんでした。もう一度お試しください。';
const deniedDescription = '端末の設定で通知が許可されていません。設定から許可してください。';

function pendingOperation() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

function node() {
    return {
        children: [], textContent: '', dataset: {}, attributes: {},
        append(...children) { this.children.push(...children); },
        prepend(child) { child.remove = () => { this.children = this.children.filter(item => item !== child); }; this.children.unshift(child); },
        replaceChildren() { this.children = []; },
        setAttribute(name, value) { this.attributes[name] = value; },
    };
}

function resumeHarness({ permission = 'granted', paused = { 1: pausedAt }, configured = true, ios = false } = {}) {
    const ctx = settingsContext({ ios });
    const api = ctx.window.PortalNotifications;
    const runtime = ctx.window.portalRuntimeContext;
    const state = runtime.appState;
    Object.assign(runtime, { PORTAL_DEVICE_ID_KEY: 'device', PORTAL_AUTH_KEY: 'auth' });
    state.portalAuthTransition = 1;
    const storage = new Map([['auth', 'true'], ['device', 'fixture-device'], ['portalAuthChanged', 'login-1']]);
    if (paused !== null) storage.set(pauseKey, typeof paused === 'string' ? paused : JSON.stringify(paused));
    ctx.localStorage.getItem.mockImplementation(key => storage.get(key) ?? null);
    ctx.localStorage.setItem.mockImplementation((key, value) => storage.set(key, String(value)));
    ctx.localStorage.removeItem.mockImplementation(key => storage.delete(key));
    const home = node();
    home.append({ id: 'existing-home-content' });
    const panel = { insertAdjacentHTML: vi.fn(() => {
        for (const id of ['notificationSettingsTab', 'notificationCategories', 'notificationStatus', 'notificationBackBtn',
            'notificationSettingsForm', 'notificationSaveBtn', 'notificationEnableBtn', 'notificationDisableBtn']) {
            elements[id] = node();
        }
    }) };
    const elements = { memberPanel: panel };
    const banner = () => home.children.find(child => child.id === 'portalPushResumeNotice');
    ctx.document.getElementById.mockImplementation(id => id === 'portalPushResumeNotice' ? banner() : elements[id]);
    ctx.document.querySelector.mockImplementation(selector => selector === '#memberHomeTab .portal-home' ? home : null);
    ctx.document.createElement = node;
    const settings = { configured, public_key: 'AQID', subscribed: true, categories: {}, preferences: {} };
    const notification = { permission, requestPermission: vi.fn(async () => {
        notification.permission = 'granted';
        return 'granted';
    }) };
    let localSubscription;
    const subscription = {
        options: { applicationServerKey: [1, 2, 3] },
        unsubscribe: vi.fn(async () => { localSubscription = null; return true; }),
        toJSON: () => ({ endpoint: 'https://push.example/fixture', keys: { p256dh: 'fixture', auth: 'fixture' } }),
    };
    const subscribe = vi.fn(async () => { localSubscription = subscription; return subscription; });
    const reg = { pushManager: { getSubscription: vi.fn(async () => localSubscription), subscribe } };
    Object.assign(ctx, {
        Date, setTimeout, clearTimeout, atob, Notification: notification, PORTAL_TIMEOUT_MUTATION: 20000,
        console: { warn: vi.fn() }, showAlert: vi.fn(),
        jsonOptions: (method, payload) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
        request: vi.fn(async () => settings), fetchWithTimeout: vi.fn(async () => ({ ok: true })),
    });
    ctx.window.Notification = notification;
    ctx.navigator.serviceWorker = { register: vi.fn(async () => reg), ready: Promise.resolve(reg), getRegistration: vi.fn(async () => reg) };
    return {
        api, ctx, state, storage, elements, home, banner, settings, notification, subscription, subscribe,
        setSubscription: value => { localSubscription = value; },
        buttons: () => banner()?.children[2].children || [],
        records: () => JSON.parse(storage.get(pauseKey) || 'null'),
        deletes: () => ctx.request.mock.calls.filter(([url, options]) => url === subscriptionPath && options.method === 'DELETE'),
    };
}

describe('notification resume after logout', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-24T03:00:00Z'));
    });
    afterEach(() => vi.useRealTimers());

    test.each(['settings', 'subscribe', 'POST'])('B-2: %s failure offers a single quiet resume notice', async failure => {
        const h = resumeHarness();
        if (failure === 'settings') h.ctx.request.mockRejectedValueOnce(new Error('offline'));
        if (failure === 'subscribe') h.subscribe.mockRejectedValueOnce(new Error('gesture required'));
        if (failure === 'POST') h.ctx.fetchWithTimeout.mockResolvedValueOnce({ ok: false, status: 500 });
        await Promise.all([h.api.resumeAfterLogin(), h.api.resumeAfterLogin()]);
        expect(h.ctx.request.mock.calls).toEqual([[settingsPath, resumeOptions]]);
        expect(h.home.children[0]).toBe(h.banner());
        expect(h.banner().attributes).toEqual({ role: 'status', 'aria-live': 'polite' });
        expect(h.buttons().map(button => button.textContent)).toEqual(['通知を再開する', 'あとで']);
        expect(h.ctx.showAlert).not.toHaveBeenCalled();
        expect(h.notification.requestPermission).not.toHaveBeenCalled();
        expect(h.records()).toEqual({ 1: pausedAt });
        expect(h.storage.get(ownerKey)).toBe(failure === 'POST' ? '1' : undefined);
    });

    test.each(['granted', 'denied', 'default'])('B-3/B-4: click requests permission synchronously and handles %s', async result => {
        const h = resumeHarness({ permission: 'default' });
        await h.api.resumeAfterLogin();
        const permission = pendingOperation();
        h.notification.requestPermission.mockReturnValueOnce(permission.promise);
        const [button] = h.buttons();
        const click = button.onclick();
        expect(h.notification.requestPermission).toHaveBeenCalledOnce();
        expect(button.disabled).toBe(true);
        expect(h.ctx.fetchWithTimeout).not.toHaveBeenCalled();
        h.notification.permission = result;
        permission.resolve(result);
        await click;
        expect(h.ctx.request.mock.calls).toEqual([[settingsPath, resumeOptions]]);
        if (result === 'granted') {
            expect(h.ctx.fetchWithTimeout).toHaveBeenCalledExactlyOnceWith(subscriptionPath, expect.objectContaining({
                method: 'POST', headers: expect.objectContaining({ 'X-Device-Id': 'fixture-device' }),
            }), h.ctx.PORTAL_TIMEOUT_MUTATION);
            expect(h.banner()).toBeUndefined();
            expect(h.records()).toBeNull();
            expect(h.ctx.showAlert).toHaveBeenCalledExactlyOnceWith('この端末の通知を再開しました', 'success');
        } else {
            expect(h.ctx.fetchWithTimeout).not.toHaveBeenCalled();
            expect(h.ctx.showAlert).not.toHaveBeenCalled();
            if (result === 'denied') {
                expect(h.banner().children[1].textContent).toBe(deniedDescription);
                expect(h.buttons().map(action => action.textContent)).toEqual(['あとで']);
            } else {
                expect(h.buttons()[0]).toBe(button);
                expect(button.disabled).toBe(false);
            }
        }
    });

    test('a failed manual retry preserves the notice and shows only the specified warning', async () => {
        const h = resumeHarness({ permission: 'default' });
        await h.api.resumeAfterLogin();
        h.ctx.fetchWithTimeout.mockResolvedValueOnce({ ok: false, status: 500 });
        await h.buttons()[0].onclick();
        expect(h.buttons()[0].disabled).toBe(false);
        expect(h.records()).toEqual({ 1: pausedAt });
        expect(h.ctx.showAlert).toHaveBeenCalledExactlyOnceWith(warning, 'warning');
    });

    test('B-5: later dismisses within the page, preserving the record for the next launch', async () => {
        const h = resumeHarness({ permission: 'default' });
        await h.api.resumeAfterLogin();
        h.buttons()[1].onclick();
        await h.api.resumeAfterLogin();
        expect(h.banner()).toBeUndefined();
        expect(h.records()).toEqual({ 1: pausedAt });
        const nextPage = resumeHarness({ permission: 'default', paused: h.records() });
        await nextPage.api.resumeAfterLogin();
        expect(nextPage.banner()).toBeDefined();
    });

    test.each([true, false])('B-6: denied permission is never requested (settings available: %s)', async available => {
        const h = resumeHarness({ permission: 'denied' });
        if (!available) h.ctx.request.mockRejectedValueOnce(new Error('offline'));
        await h.api.resumeAfterLogin();
        expect(h.banner().children[1].textContent).toBe(deniedDescription);
        expect(h.buttons().map(button => button.textContent)).toEqual(['あとで']);
        expect(h.notification.requestPermission).not.toHaveBeenCalled();
        expect(h.ctx.fetchWithTimeout).not.toHaveBeenCalled();
    });

    test.each([
        { permission: 'default', paused: null }, { paused: { 2: pausedAt } }, { ios: true },
        { paused: '[' }, { paused: '42' }, { paused: '["not a member map"]' },
    ])('B-7: no resume on an ineligible or unrecorded device: %j', async options => {
        const h = resumeHarness(options);
        await h.api.resumeAfterLogin();
        expect(h.banner()).toBeUndefined();
        expect(h.ctx.request).not.toHaveBeenCalled();
        expect(h.ctx.fetchWithTimeout).not.toHaveBeenCalled();
        expect(h.notification.requestPermission).not.toHaveBeenCalled();
    });

    test.each(['granted', 'default', 'denied'])('B-8: unconfigured service leaves the %s record untouched', async permission => {
        const h = resumeHarness({ permission, configured: false });
        await h.api.resumeAfterLogin();
        expect(h.banner()).toBeUndefined();
        expect(h.records()).toEqual({ 1: pausedAt });
        expect(h.subscribe).not.toHaveBeenCalled();
        expect(h.ctx.fetchWithTimeout).not.toHaveBeenCalled();
    });

    test('B-9: logout records the subscription owner and manual stop clears only its own record', async () => {
        const h = resumeHarness({ paused: null });
        h.state.currentUserMemberId = 2;
        h.storage.set(ownerKey, '1');
        h.setSubscription(h.subscription);
        await h.api.beforeLogout();
        expect(h.records()).toEqual({ 1: new Date().toISOString() });
        await h.api.resumeAfterLogin();
        expect(h.ctx.fetchWithTimeout).not.toHaveBeenCalled();
        await h.api.render();
        await h.elements.notificationEnableBtn.onclick();
        expect(h.storage.get(ownerKey)).toBe('2');
        await h.api.beforeLogout();
        expect(h.records()).toEqual({ 1: new Date().toISOString(), 2: new Date().toISOString() });
        await h.api.render();
        await h.elements.notificationDisableBtn.onclick();
        await h.api.resumeAfterLogin();
        expect(h.records()).toEqual({ 1: new Date().toISOString() });
        expect(h.ctx.fetchWithTimeout).not.toHaveBeenCalled();
        h.state.currentUserMemberId = 1;
        h.state.portalAuthTransition++;
        await h.api.resumeAfterLogin();
        expect(h.ctx.fetchWithTimeout).toHaveBeenCalledOnce();
        expect(h.records()).toBeNull();
    });

    describe.each(['automatic', 'banner'])('B-10: %s resume races', source => {
        test.each(['settings', 'subscribe', 'POST'])('logout during %s skips stale registration and cleans up', async stage => {
            const h = resumeHarness({ permission: source === 'banner' ? 'default' : 'granted' });
            const pending = pendingOperation();
            if (source === 'banner') {
                if (stage === 'settings') h.ctx.request.mockRejectedValueOnce(new Error('offline'));
                await h.api.resumeAfterLogin();
            }
            if (stage === 'settings') h.ctx.request.mockReturnValueOnce(pending.promise);
            if (stage === 'subscribe') h.subscribe.mockImplementationOnce(async () => {
                await pending.promise;
                h.setSubscription(h.subscription);
                return h.subscription;
            });
            if (stage === 'POST') h.ctx.fetchWithTimeout.mockReturnValueOnce(pending.promise);
            const resume = source === 'automatic' ? h.api.resumeAfterLogin() : h.buttons()[0].onclick();
            await vi.advanceTimersByTimeAsync(0);
            if (stage === 'settings') expect(h.ctx.request).toHaveBeenLastCalledWith(settingsPath, resumeOptions);
            if (stage === 'subscribe') expect(h.subscribe).toHaveBeenCalledOnce();
            if (stage === 'POST') expect(h.ctx.fetchWithTimeout).toHaveBeenCalledOnce();

            // Follow the production logout gate: it transitions first, then stops an owned subscription.
            h.state.portalAuthTransition++;
            const logout = h.storage.has(ownerKey) ? h.api.beforeLogout() : Promise.resolve();
            await vi.advanceTimersByTimeAsync(0);
            pending.resolve(stage === 'settings' ? h.settings : { ok: true });
            await Promise.all([resume, logout]);
            expect(h.ctx.fetchWithTimeout).toHaveBeenCalledTimes(stage === 'POST' ? 1 : 0);
            expect(h.deletes()).toHaveLength(stage === 'settings' ? 0 : 1);
            expect(h.subscription.unsubscribe).toHaveBeenCalledTimes(stage === 'settings' ? 0 : 1);
            expect(h.storage.has(ownerKey)).toBe(false);
            expect(h.records()).toHaveProperty('1');
            expect(h.ctx.showAlert).not.toHaveBeenCalled();
            // Account reset removes an existing manual banner even if no subscription had started.
            h.api.clearResumeNotice();
            expect(h.banner()).toBeUndefined();
        });
    });

    test.each(['settings', 'subscribe', 'POST'])('B-10: storage-only account change during %s invalidates the old action', async stage => {
        const h = resumeHarness();
        const pending = pendingOperation();
        if (stage === 'settings') h.ctx.request.mockReturnValueOnce(pending.promise);
        if (stage === 'subscribe') h.subscribe.mockImplementationOnce(async () => {
            await pending.promise;
            return h.subscription;
        });
        if (stage === 'POST') h.ctx.fetchWithTimeout.mockReturnValueOnce(pending.promise);
        const resume = h.api.resumeAfterLogin();
        await vi.advanceTimersByTimeAsync(0);
        h.storage.set('portalAuthChanged', 'another-tab');
        pending.resolve(stage === 'settings' ? h.settings : { ok: true });
        await resume;
        expect(h.ctx.fetchWithTimeout).toHaveBeenCalledTimes(stage === 'POST' ? 1 : 0);
        expect(h.subscription.unsubscribe).toHaveBeenCalledTimes(stage === 'settings' ? 0 : 1);
        expect(h.storage.has(ownerKey)).toBe(false);
        expect(h.banner()).toBeUndefined();
        expect(h.records()).toEqual({ 1: pausedAt });
    });

    test.each(['local member switch', 'cross-tab logout'])('B-10: %s invalidates an in-flight POST', async change => {
        const h = resumeHarness();
        const pending = pendingOperation();
        h.ctx.fetchWithTimeout.mockReturnValueOnce(pending.promise);
        const resume = h.api.resumeAfterLogin();
        await vi.advanceTimersByTimeAsync(0);
        expect(h.ctx.fetchWithTimeout).toHaveBeenCalledOnce();
        if (change === 'local member switch') {
            h.state.currentUserMemberId = 2;
            h.state.portalAuthTransition++;
            h.storage.set(ownerKey, '2');
        } else h.storage.delete('auth');
        pending.resolve({ ok: true });
        await resume;
        expect(h.subscription.unsubscribe).toHaveBeenCalledTimes(change === 'local member switch' ? 0 : 1);
        expect(h.storage.get(ownerKey)).toBe(change === 'local member switch' ? '2' : undefined);
        expect(h.records()).toEqual({ 1: pausedAt });
        expect(h.banner()).toBeUndefined();
        expect(h.ctx.showAlert).not.toHaveBeenCalled();
    });

    test('B-10: member stop invalidates and follows automatic resume already posting', async () => {
        const h = resumeHarness({ paused: { 1: pausedAt, 2: pausedAt } });
        await h.api.render();
        const post = pendingOperation();
        h.ctx.fetchWithTimeout.mockReturnValueOnce(post.promise);
        const resume = h.api.resumeAfterLogin();
        await vi.advanceTimersByTimeAsync(0);
        expect(h.ctx.fetchWithTimeout).toHaveBeenCalledOnce();
        const stop = h.elements.notificationDisableBtn.onclick();
        expect(h.records()).toEqual({ 2: pausedAt });
        expect(h.deletes()).toHaveLength(0);
        post.resolve({ ok: true });
        await Promise.all([resume, stop]);
        expect(h.deletes()).toHaveLength(1);
        expect(h.subscription.unsubscribe).toHaveBeenCalledOnce();
        expect(h.storage.has(ownerKey)).toBe(false);
        await h.api.resumeAfterLogin();
        expect(h.ctx.fetchWithTimeout).toHaveBeenCalledOnce();
        expect(h.banner()).toBeUndefined();
    });

    test.each(['automatic', 'banner'])('B-10: %s POST 401 does not retry through request', async source => {
        const h = resumeHarness({ permission: source === 'banner' ? 'default' : 'granted' });
        h.ctx.fetchWithTimeout.mockResolvedValue({ ok: false, status: 401 });
        await h.api.resumeAfterLogin();
        if (source === 'banner') await h.buttons()[0].onclick();
        expect(h.ctx.fetchWithTimeout).toHaveBeenCalledOnce();
        expect(h.ctx.request.mock.calls).toEqual([[settingsPath, resumeOptions]]);
        expect(h.banner()).toBeDefined();
        expect(h.records()).toEqual({ 1: pausedAt });
    });

    test('B-11: logout starts DELETE after 5 seconds even if subscribe is stuck', async () => {
        const h = resumeHarness();
        const pending = pendingOperation();
        h.subscribe.mockReturnValueOnce(pending.promise);
        const resume = h.api.resumeAfterLogin();
        await vi.advanceTimersByTimeAsync(0);
        expect(h.storage.get(ownerKey)).toBe('1');
        h.state.portalAuthTransition++;
        const logout = h.api.beforeLogout();
        await vi.advanceTimersByTimeAsync(4999);
        expect(h.deletes()).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        await logout;
        expect(h.deletes()).toHaveLength(1);
        pending.resolve(h.subscription);
        await resume;
        expect(h.subscription.unsubscribe).toHaveBeenCalledOnce();
        expect(h.ctx.fetchWithTimeout).not.toHaveBeenCalled();
        expect(h.storage.has(ownerKey)).toBe(false);
    });

    test.each(['success', 'failure', 'owner key cleared', 'another owner'])('R1: duplicate logout joins a pending DELETE (%s)', async result => {
        const h = resumeHarness({ paused: null });
        h.storage.set(ownerKey, '1');
        h.setSubscription(h.subscription);
        const deletion = pendingOperation();
        h.ctx.request.mockReturnValueOnce(deletion.promise);
        h.state.portalAuthTransition++;
        const first = h.api.beforeLogout();
        await vi.advanceTimersByTimeAsync(0);
        expect(h.deletes()).toHaveLength(1);
        h.state.portalAuthTransition++;
        const second = h.api.beforeLogout();
        let secondDone = false;
        void second.then(() => { secondDone = true; });
        await vi.advanceTimersByTimeAsync(0);
        expect(secondDone).toBe(false);
        expect(h.deletes()).toHaveLength(1);
        h.state.portalAuthVerified = false;
        h.storage.delete('auth');
        if (result === 'owner key cleared') h.storage.delete(ownerKey);
        if (result === 'another owner') h.storage.set(ownerKey, '2');
        if (result === 'failure') deletion.reject(new Error('offline'));
        else deletion.resolve({});
        await Promise.all([first, second]);
        expect(h.deletes()).toHaveLength(1);
        expect(h.storage.get(ownerKey)).toBe(result === 'another owner' ? '2' : undefined);
        expect(h.subscription.unsubscribe).toHaveBeenCalledTimes(result === 'another owner' ? 0 : 1);
        expect(h.ctx.showAlert).toHaveBeenCalledTimes(result === 'failure' ? 1 : 0);
        if (result === 'failure') expect(h.ctx.showAlert).toHaveBeenCalledWith(expect.stringContaining('端末の通知停止'), 'warning');
        expect(h.records()).toEqual({ 1: new Date().toISOString() });
    });
});

function workerContext() {
    const listeners = {};
    const self = {
        addEventListener: (type, handler) => { listeners[type] = handler; },
        registration: { showNotification: vi.fn(async () => {}) },
        location: { origin: 'https://portal.example' },
        clients: { matchAll: vi.fn(async () => []), openWindow: vi.fn(async () => {}) }
    };
    const sandbox = { self, URL };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../../src/static/sw.js'), 'utf8'), sandbox);
    return { self, listeners };
}

describe('push-only service worker', () => {
    it('shows background notifications and does not intercept fetches', async () => {
        const { self, listeners } = workerContext();
        let pending;
        listeners.push({ data: { json: () => ({ title: '通知', body: '本文', tag: 'event', target: 'member-sheet' }) }, waitUntil: (value) => { pending = value; } });
        await pending;
        expect(self.registration.showNotification).toHaveBeenCalledWith('通知', expect.objectContaining({ body: '本文', tag: 'event' }));
        expect(listeners.fetch).toBeUndefined();
    });
    it('opens only the portal origin even with an external payload target', async () => {
        const { self, listeners } = workerContext();
        let pending;
        listeners.notificationclick({ notification: { close: vi.fn(), data: { target: 'https://evil.example' } }, waitUntil: (value) => { pending = value; } });
        await pending;
        expect(new URL(self.clients.openWindow.mock.calls[0][0]).origin).toBe('https://portal.example');
    });
    it('reuses an existing portal window', async () => {
        const { self, listeners } = workerContext();
        const client = { url: 'https://portal.example/', navigate: vi.fn(async () => {}), focus: vi.fn(async () => {}) };
        self.clients.matchAll.mockResolvedValue([client]);
        let pending;
        listeners.notificationclick({ notification: { close: vi.fn(), data: { target: 'member-recording' } }, waitUntil: (value) => { pending = value; } });
        await pending;
        expect(client.navigate).toHaveBeenCalledOnce();
        expect(client.focus).toHaveBeenCalledOnce();
        expect(self.clients.openWindow).not.toHaveBeenCalled();
    });
});


test('passes bowing filters to navigation before removing them from the URL', async () => {
    const ctx = settingsContext({ target: 'member-bowing' });
    const url = new URL(ctx.window.location.href);
    const filters = { performance_id: '17', piece: '交響曲 & 組曲', part: '2nd Violin' };
    for (const [key, value] of Object.entries({ ...filters, keep: 'value' })) url.searchParams.set(key, value);
    ctx.window.location.href = url.href;
    const state = ctx.window.portalRuntimeContext.appState;
    ctx.showMemberTab.mockImplementation(async () => {
        expect(state.bowingNotificationFilters).toEqual({
            memberId: '1', filters: { performance: '17', piece: filters.piece, part: filters.part },
        });
        expect(ctx.window.history.replaceState).not.toHaveBeenCalled();
    });
    await ctx.window.PortalNotifications.restoreTarget();
    expect(ctx.showMemberTab).toHaveBeenCalledWith('member-bowing');
    expect(ctx.window.history.replaceState).toHaveBeenCalledWith(ctx.window.history.state, '', 'https://portal.example/?keep=value');
});

test('uses only the three bowing filters in the portal URL when a push is opened', async () => {
    const { self, listeners } = workerContext();
    const filters = { performance_id: '17', piece: '交響曲 & 組曲', part: '2nd Violin', extra: 'discard' };
    let pending;
    const waitUntil = (task) => { pending = task; };
    listeners.push({ data: { json: () => ({ title: 'ボウイング', target: 'member-bowing', filters }) }, waitUntil });
    await pending;
    const [, notification] = self.registration.showNotification.mock.calls[0];
    listeners.notificationclick({ notification: { ...notification, close: vi.fn() }, waitUntil });
    await pending;
    const url = new URL(self.clients.openWindow.mock.calls[0][0]);
    expect(url.origin).toBe('https://portal.example');
    expect(Object.fromEntries(url.searchParams)).toEqual({
        notification: 'member-bowing', performance_id: '17', piece: filters.piece, part: filters.part,
    });
});
