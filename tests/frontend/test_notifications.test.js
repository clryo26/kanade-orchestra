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
        showMemberTab: vi.fn(), openPortalNoticeHistory: vi.fn(), openMaintenanceHistory: vi.fn(), showSystemPanel: vi.fn(),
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
    it('explains the iPhone Home Screen requirement', () => {
        expect(settingsContext({ ios: true }).window.PortalNotifications.capabilities()).toContain('ホーム画面');
    });
    it('does not prompt for permission or subscribe when the module is loaded', () => {
        const ctx = settingsContext();
        expect(ctx.navigator.serviceWorker).toEqual({});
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
