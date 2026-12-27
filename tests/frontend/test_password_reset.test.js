const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = file => fs.readFileSync(path.resolve(__dirname, '../../src/static/js', file), 'utf8');
const mark = 'portalPasswordResetPending';

function context(fixture = {}) {
    const nodes = {};
    for (const id of ['portalLoginPanel', 'portalLoginForm', 'portalPasswordSetupForm', 'portalPasswordResetView',
        'portalNameInput', 'portalPartInput', 'portalPasswordInput', 'portalResetPassword', 'portalResetPasswordConfirm',
        'portalResetBack', 'portalResetName', 'portalResetPart', 'portalResetUnavailable',
        'portalResetRequestForm', 'portalResetRequest', 'portalResetCompleteForm', 'portalResetComplete']) {
        nodes[id] = { hidden: false, value: '', dataset: {}, options: [], focus: vi.fn(), addEventListener: vi.fn(),
            querySelector: () => ({}), replaceChildren: vi.fn(), setAttribute: vi.fn() };
    }
    const appState = { portalAuthTransition: 1, portalAuthGeneration: 'first', currentUserPermission: '管理者' };
    const storage = new Map();
    const ctx = vm.createContext({
        window: { portalRuntimeContext: { appState, getById: id => nodes[id] } },
        localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
            removeItem: key => storage.delete(key) },
        document: { querySelectorAll: () => [] },
        navigator: { userAgent: 'iPhone' },
        normalizePortalPasswordInput: input => input.value,
        showAlert: vi.fn(), portalDeviceId: () => 'browser', PORTAL_TIMEOUT_MUTATION: 100,
        jsonOptions: (method, body) => ({ method, body }), fetchWithTimeout: vi.fn(),
        escapeHtml: value => value, ...fixture,
    });
    vm.runInContext(source('auth_feature.js'), ctx);
    ctx.normalizePortalPasswordInput = input => input.value;
    return { ctx, appState, nodes, storage };
}

function reply(data, status = 200) {
    return { ok: status === 200, status, json: async () => data };
}

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

async function settle() {
    for (let i = 0; i < 8; i++) await Promise.resolve();
}

it('keeps the password and part when showing the login form and supplies autofill attributes', () => {
    const { ctx, nodes } = context();
    nodes.portalPasswordInput.value = 'entered';
    nodes.portalPartInput.value = 'Violin';
    ctx.showPortalLoginForm();
    expect(nodes.portalPasswordInput.value).toBe('entered');
    expect(nodes.portalPartInput.value).toBe('Violin');
    const auth = source('auth_feature.js');
    expect(auth).toContain('<form id="portalLoginForm" method="post">');
    expect(auth).toContain('<form id="portalPasswordSetupForm" method="post" hidden>');
    expect(auth).toContain('id="portalSetupName" class="visually-hidden" tabindex="-1" aria-label="名前" name="username" autocomplete="username"');
    expect(auth).toContain('id="portalPasswordInput" type="password" name="password" autocomplete="current-password"');
    expect(auth).toContain('id="portalNewPasswordInput" type="password" name="password" autocomplete="new-password"');
});

it('reports a failed manual check without hiding the login form', async () => {
    const { ctx, nodes } = context();
    ctx.fetchWithTimeout.mockRejectedValue(new Error('offline'));
    await ctx.checkPortalPasswordReset('manual');
    expect(ctx.showAlert).toHaveBeenCalledWith('通信に失敗しました。もう一度お試しください。', 'danger');
    expect(nodes.portalLoginForm.hidden).toBe(false);
});

it('runs one startup check only with a marker, and keeps the login form while the user types', async () => {
    const { ctx, nodes, storage } = context();
    const wait = deferred();
    ctx.fetchWithTimeout.mockReturnValue(wait.promise);
    ctx.checkPortalPasswordResetOnStartup();
    expect(ctx.fetchWithTimeout).not.toHaveBeenCalled();
    storage.set(mark, '1');
    ctx.checkPortalPasswordResetOnStartup();
    ctx.checkPortalPasswordResetOnStartup();
    expect(ctx.fetchWithTimeout).toHaveBeenCalledOnce();
    nodes.portalNameInput.value = '入力中';
    ctx.notePortalLoginInteraction();
    wait.resolve(reply({ state: 'approved', requests_available: true }));
    await settle();
    expect(nodes.portalLoginForm.hidden).toBe(false);
    expect(storage.get(mark)).toBe('1');
});

it.each(['none', 'device'])('clears the marker for %s at startup without opening recovery', async state => {
    const { ctx, nodes, storage } = context();
    storage.set(mark, '1');
    ctx.fetchWithTimeout.mockResolvedValue(reply({ state, requests_available: true }));
    ctx.checkPortalPasswordResetOnStartup();
    await settle();
    expect(storage.has(mark)).toBe(false);
    expect(nodes.portalLoginForm.hidden).toBe(false);
});

it('keeps the login usable and retains the marker when the startup status request fails', async () => {
    const { ctx, nodes, storage } = context();
    storage.set(mark, '1');
    ctx.fetchWithTimeout.mockRejectedValue(new Error('offline'));
    await loadStartup(ctx)();
    await settle();
    expect(ctx.fetchWithTimeout).toHaveBeenCalledOnce();
    expect(ctx.window.portalStartup.ready).toHaveBeenCalledOnce();
    expect(nodes.portalLoginForm.hidden).toBe(false);
    expect(ctx.showAlert).not.toHaveBeenCalled();
    expect(storage.get(mark)).toBe('1');
});

it('shares a resume check while waiting, preserves its marker after failure, and retries next time', async () => {
    const { ctx, nodes, storage } = context();
    const first = deferred();
    ctx.fetchWithTimeout.mockReturnValueOnce(first.promise).mockResolvedValue(reply({ state: 'none' }));
    ctx.showPortalPasswordResetView({ state: 'requested' });
    storage.set(mark, '1');
    ctx.checkPortalPasswordResetOnResume();
    ctx.checkPortalPasswordResetOnResume();
    expect(ctx.fetchWithTimeout).toHaveBeenCalledOnce();
    first.resolve(reply({}, 503));
    await settle();
    expect(nodes.portalPasswordResetView.innerHTML).toContain('依頼しました');
    expect(storage.has(mark)).toBe(true);
    ctx.checkPortalPasswordResetOnResume();
    await settle();
    expect(ctx.fetchWithTimeout).toHaveBeenCalledTimes(2);
    expect(nodes.portalLoginForm.hidden).toBe(false);
    expect(storage.has(mark)).toBe(false);
});

it('sets the marker before posting, cleans it on a denial, and keeps it after transport failure', async () => {
    const { ctx, nodes, storage } = context();
    nodes.portalResetName.value = '団員';
    nodes.portalResetPart.value = 'Violin';
    ctx.fetchWithTimeout.mockImplementationOnce(async () => {
        expect(storage.get(mark)).toBe('1');
        return reply({ detail: 'Member not found' }, 404);
    }).mockRejectedValueOnce(new Error('offline'));
    await ctx.submitPortalPasswordReset();
    expect(storage.has(mark)).toBe(false);
    await ctx.submitPortalPasswordReset();
    expect(storage.get(mark)).toBe('1');
});

it('opens the C decision directly from an approved submission and sends its version', async () => {
    const { ctx, nodes, storage, appState } = context({
        advancePortalAuthTransition: () => { appState.portalAuthTransition++; },
        portalDeviceName: () => 'test',
    });
    nodes.portalResetName.value = '団員';
    nodes.portalResetPart.value = 'Violin';
    const version = '2026-12-27T12:00:00+09:00';
    ctx.withButtonStatus = vi.fn(async (_button, _label, submit) => submit());
    ctx.fetchWithTimeout.mockResolvedValueOnce(reply({
        state: 'approved', member_name: '団員', member_part: 'Violin', version, requests_available: true,
    })).mockResolvedValueOnce(reply({ authenticated: true }));
    ctx.finishPortalLogin = vi.fn();
    await ctx.submitPortalPasswordReset();
    const view = nodes.portalPasswordResetView;
    expect(view.dataset.state).toBe('approved');
    expect(view.innerHTML).toContain('<strong>団員さん（Violin）</strong>');
    expect(view.innerHTML).toContain('autocomplete="username"');
    expect(view.innerHTML.match(/autocomplete="new-password"/g)).toHaveLength(2);
    expect(view.innerHTML).not.toContain('さんではない方');
    expect(storage.get(mark)).toBe('1');

    nodes.portalResetPassword.value = 'new';
    nodes.portalResetPasswordConfirm.value = 'new';
    const [, submit] = nodes.portalResetCompleteForm.addEventListener.mock.calls.find(([event]) => event === 'submit');
    const preventDefault = vi.fn();
    submit({ preventDefault });
    await ctx.withButtonStatus.mock.results[0].value;
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(ctx.fetchWithTimeout.mock.calls.map(([url]) => url)).toEqual([
        '/api/auth/password-reset/requests', '/api/auth/password-reset/complete',
    ]);
    expect(ctx.fetchWithTimeout.mock.calls[1][1].body).toMatchObject({ method: 'request', version });
    expect(ctx.finishPortalLogin).toHaveBeenCalledOnce();
});

function loadStartup(ctx) {
    Object.assign(ctx.window, {
        portalStartup: { mark: vi.fn(), setMessage: vi.fn(), ready: vi.fn() },
        addEventListener: vi.fn(),
        setInterval: vi.fn(),
    });
    Object.assign(ctx.window.portalRuntimeContext, { today: () => '2026-12-27', dbCache: { init: vi.fn() } });
    Object.assign(ctx.document, { addEventListener: vi.fn(), visibilityState: 'visible' });
    for (const name of ['setDefaultDates', 'setupPortalHome', 'setupMemberManagerTabs', 'bindNavigation',
        'bindUpload', 'bindForms', 'bindDownloadConfirmations', 'updateSavePath', 'loadCloudRunRevision',
        'loadPartSettingsForLogin']) {
        ctx[name] = vi.fn();
    }
    ctx.showPortalLogin = vi.fn(() => ctx.showPortalLoginForm());
    ctx.isPortalAuthenticated = vi.fn().mockResolvedValue({ status: 'unauthenticated' });
    vm.runInContext(source('modules/common_helpers/bootstrap_init.js'), ctx);
    const [, start] = ctx.document.addEventListener.mock.calls.find(([event]) => event === 'DOMContentLoaded');
    return start;
}

it.each([false, true])('startup finishes with the expected recovery API count (marker: %s)', async marked => {
    const { ctx, nodes, storage } = context();
    const response = deferred();
    ctx.fetchWithTimeout.mockReturnValue(response.promise);
    if (marked) storage.set(mark, '1');

    await loadStartup(ctx)();
    expect(ctx.window.portalStartup.ready).toHaveBeenCalledOnce();
    expect(ctx.loadPartSettingsForLogin).toHaveBeenCalledOnce();
    expect(ctx.fetchWithTimeout).toHaveBeenCalledTimes(Number(marked));
    expect(nodes.portalLoginForm.hidden).toBe(false);
    response.resolve(reply({ state: 'requested', requests_available: true }));
    await settle();
    expect(nodes.portalLoginForm.hidden).toBe(marked);
});

it('does not poll for recovery while waiting for approval', async () => {
    const { ctx, nodes, storage } = context();
    ctx.fetchWithTimeout.mockResolvedValue(reply({ state: 'requested', requests_available: true }));
    storage.set(mark, '1');
    const start = loadStartup(ctx);
    await start();
    await settle();
    expect(nodes.portalPasswordResetView.dataset.state).toBe('requested');
    expect(ctx.fetchWithTimeout).toHaveBeenCalledOnce();
    expect(ctx.window.setInterval.mock.calls.map(([callback]) => callback)).toEqual([ctx.refreshPortalCalendarDay]);
    ctx.refreshPortalCalendarDay();
    expect(ctx.fetchWithTimeout).toHaveBeenCalledOnce();
});

it.each(['portalAuthTransition', 'portalAuthGeneration', 'currentUserPermission'])(
    'removes already displayed requests when %s changes', async field => {
        const { ctx, appState, nodes } = context();
        vm.runInContext(source('modules/members/api.js'), ctx);
        const badge = { remove: vi.fn() };
        nodes.memberResetRequestDetail = { hidden: true, replaceChildren: vi.fn() };
        ctx.renderMembers = () => { ctx.document.querySelectorAll = () => [badge]; };
        ctx.renderAdminPasswordResetDetail = () => { nodes.memberResetRequestDetail.hidden = false; };
        ctx.fetchWithTimeout.mockResolvedValue(reply({ available: true, requests: [{ id: 1 }] }));
        await ctx.loadAdminPasswordResetRequests();
        expect(nodes.memberResetRequestDetail.hidden).toBe(false);
        appState[field] = field === 'currentUserPermission' ? '一般' : 'changed';
        expect(ctx.currentAdminPasswordResetRequests()).toEqual([]);
        expect(badge.remove).toHaveBeenCalledOnce();
        expect(nodes.memberResetRequestDetail.hidden).toBe(true);
    },
);

it.each([
    [403, { detail: 'expired' }], [409, { detail: 'limit' }],
    [200, { needs_password_setup: true }],
    [503, { detail: '現在、管理者への依頼は使えません。システム管理者に直接ご連絡ください。' }],
])('handles a refused submission (%s) and preserves a previously stored marker', async (status, data) => {
    const { ctx, nodes, storage } = context();
    nodes.portalResetName.value = '団員';
    nodes.portalResetPart.value = 'Violin';
    ctx.showMemberPasswordSetup = vi.fn();
    ctx.fetchWithTimeout.mockResolvedValue(reply(data, status));
    await ctx.submitPortalPasswordReset();
    expect(storage.has(mark)).toBe(false);
    if (data.needs_password_setup) {
        expect(ctx.showMemberPasswordSetup).toHaveBeenCalledWith('団員', 'Violin');
    }
    storage.set(mark, '1');
    await ctx.submitPortalPasswordReset();
    expect(storage.get(mark)).toBe('1');
});

it.each(['device', 'request'])('discards a %s completion from an earlier auth transition', async method => {
    const { ctx, nodes, appState } = context({
        advancePortalAuthTransition: () => { appState.portalAuthTransition++; },
        portalDeviceName: () => 'test',
    });
    nodes.portalResetPassword.value = 'new';
    nodes.portalResetPasswordConfirm.value = 'new';
    const wait = deferred();
    ctx.fetchWithTimeout.mockReturnValue(wait.promise);
    ctx.finishPortalLogin = vi.fn();
    const pending = ctx.completePortalPasswordReset(method, 'version');
    appState.portalAuthTransition++;
    wait.resolve(reply({ authenticated: true }));
    await pending;
    expect(ctx.finishPortalLogin).not.toHaveBeenCalled();
});

it.each(['portalAuthTransition', 'portalAuthGeneration', 'currentUserPermission'])(
    'discards an admin response after %s changes', async field => {
        const { ctx, appState } = context();
        vm.runInContext(source('modules/members/api.js'), ctx);
        const wait = deferred();
        ctx.fetchWithTimeout.mockReturnValue(wait.promise);
        ctx.renderMembers = vi.fn();
        const pending = ctx.loadAdminPasswordResetRequests();
        appState[field] = field === 'currentUserPermission' ? '一般' : 'different';
        wait.resolve(reply({ available: true, requests: [{ id: 1 }] }));
        await pending;
        expect(ctx.renderMembers).not.toHaveBeenCalled();
        expect(ctx.currentAdminPasswordResetRequests()).toEqual([]);
    },
);

function adminResetContext() {
    const { ctx, appState, nodes, storage } = context();
    Object.assign(ctx.window.portalRuntimeContext, {
        PORTAL_DEVICE_ID_KEY: 'device-key',
        dbCache: { delete: vi.fn() },
    });
    storage.set('device-key', 'admin-device');
    nodes.memberId = { value: '7' };
    appState.members = [{ id: 7, name: '団員' }];
    vm.runInContext(source('modules/common_helpers/api_runtime.js'), ctx);
    vm.runInContext(source('modules/members/api.js'), ctx);
    ctx.fetchWithTimeout = vi.fn();
    ctx.jsonOptions = (method, body) => ({
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    ctx.window.confirm = vi.fn(() => true);
    ctx.memberDisplayName = member => member.name;
    ctx.renderMembers = vi.fn();
    ctx.renderAdminPasswordResetDetail = vi.fn();
    ctx.renderPaymentAdmin = vi.fn();
    return ctx;
}

function jsonReply(data, status = 200) {
    return { ...reply(data, status), headers: new Map([['content-type', 'application/json']]) };
}

it.each([false, true])('refreshes requests once after a reset conflict (approval selected: %s)', async selected => {
    const ctx = adminResetContext();
    const listUrl = '/api/auth/password-reset/requests';
    const resetUrl = '/api/members/7/reset-password';
    const stale = { id: 1, member_id: 7, requested_at: '2026-12-27T10:00:00+09:00' };
    const fresh = { ...stale, requested_at: '2026-12-27T11:00:00+09:00' };
    const detail = '新しい依頼が届いています。内容を確かめてください。';
    ctx.fetchWithTimeout.mockResolvedValueOnce(jsonReply({ available: true, requests: selected ? [stale] : [] }));
    await ctx.loadAdminPasswordResetRequests();
    ctx.fetchWithTimeout.mockClear();
    // Exercise the production request() failure path if the caller uses it.
    ctx.fetchWithTimeout.mockResolvedValueOnce(jsonReply({ detail }, 409))
        .mockResolvedValueOnce(jsonReply({ available: true, requests: [fresh] }));

    await expect(ctx.resetMemberPassword()).resolves.toBeUndefined();

    expect(ctx.fetchWithTimeout.mock.calls.map(([url, options]) => [url, options.method || 'GET']))
        .toEqual([[resetUrl, 'POST'], [listUrl, 'GET']]);
    const options = ctx.fetchWithTimeout.mock.calls[0][1];
    expect(options.headers['X-Device-Id']).toBe('admin-device');
    if (selected) {
        expect(JSON.parse(options.body)).toEqual({ request_id: stale.id, requested_at: stale.requested_at });
    } else {
        expect(options.body).toBeUndefined();
    }
    expect(ctx.currentAdminPasswordResetRequests()).toEqual([fresh]);
    expect(ctx.showAlert).toHaveBeenCalledWith(expect.stringContaining(detail), 'danger');
    expect(ctx.window.portalRuntimeContext.dbCache.delete).not.toHaveBeenCalled();
});

it('recovers a 401 once and invalidates member caches after a successful reset', async () => {
    const ctx = adminResetContext();
    ctx.tryRecoverPortalSession = vi.fn().mockResolvedValue(true);
    ctx.fetchWithTimeout.mockResolvedValueOnce(jsonReply({}, 401)).mockResolvedValueOnce(jsonReply(null));

    await ctx.resetMemberPassword();

    expect(ctx.tryRecoverPortalSession).toHaveBeenCalledExactlyOnceWith('admin-device');
    expect(ctx.fetchWithTimeout).toHaveBeenCalledTimes(2);
    expect(ctx.fetchWithTimeout.mock.calls[1]).toEqual(ctx.fetchWithTimeout.mock.calls[0]);
    expect(ctx.window.portalRuntimeContext.dbCache.delete).toHaveBeenCalledWith('/api/members/7');
    expect(ctx.showAlert).not.toHaveBeenCalled();
});

it('shows the login form and error when a reset session cannot be recovered', async () => {
    const ctx = adminResetContext();
    ctx.tryRecoverPortalSession = vi.fn().mockResolvedValue(false);
    ctx.showPortalLogin = vi.fn();
    ctx.fetchWithTimeout.mockResolvedValueOnce(jsonReply({}, 401));

    const message = 'ログイン期限が切れました。再ログインしてください。';
    await expect(ctx.resetMemberPassword()).rejects.toThrow(message);

    expect(ctx.fetchWithTimeout).toHaveBeenCalledOnce();
    expect(ctx.showPortalLogin).toHaveBeenCalledOnce();
    expect(ctx.showAlert).toHaveBeenCalledWith(message, 'danger');
    expect(ctx.window.portalRuntimeContext.dbCache.delete).not.toHaveBeenCalled();
});
