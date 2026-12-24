const fs = require('node:fs');
const vm = require('node:vm');
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-22T03:00:00Z')); });
afterEach(() => vi.useRealTimers());

function resumeHarness(age, { online = true, status = 'authenticated', storedAuth = 'true' } = {}) {
    const state = { portalAuthVerified: true, essentialDataLoaded: true,
        lastPortalSessionVerifiedAt: Date.now() - age, lastEssentialDataLoadedAt: Date.now() - age };
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const ctx = { Date, navigator: { onLine: online }, document: { visibilityState: 'visible', addEventListener() {} },
        addEventListener() {}, localStorage: { getItem: () => storedAuth },
        portalRuntimeContext: { appState: state, today: () => '2026-10-22', getById: () => null },
        isPortalAuthenticated: vi.fn(async () => ({ status })),
        revalidatePortalNotices: vi.fn(),
        loadEssentialData: vi.fn(() => gate), loadExtraData: vi.fn(), showAlert: vi.fn(), showPortalLogin: vi.fn() };
    ctx.window = ctx; vm.createContext(ctx);
    const source = fs.readFileSync('src/static/js/modules/common_helpers/bootstrap_init.js', 'utf8');
    vm.runInContext(source.replace(/}\s*$/, '\nwindow.__resume = syncPortalSessionOnResume;\n}'), ctx);
    return { ctx, release };
}

test.each([59999, 60000, 60001])('existing resume boundary at %ims and guard do not fetch hidden extras', async age => {
    const { ctx, release } = resumeHarness(age);
    expect(typeof ctx.__resume).toBe('function');
    expect(ctx.__resume.name).toBe('syncPortalSessionOnResume');
    const a = ctx.__resume(), b = ctx.__resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(ctx.loadEssentialData).toHaveBeenCalledTimes(age < 60000 ? 0 : 1);
    expect(ctx.loadExtraData).not.toHaveBeenCalled();
    expect(ctx.revalidatePortalNotices.mock.calls).toEqual(
        Array.from({ length: age < 60000 ? 2 : 1 }, () => [{ reason: 'resume' }])
    );
    if (age >= 60000) expect(ctx.loadEssentialData).toHaveBeenCalledWith({ _requestOrigin: 'automatic' });
    release(); await Promise.all([a, b]);
});

test.each([59999, 60000])('resume at %ims refreshes notices if connectivity returned before online listeners were installed (R2)', async (age) => {
    const { ctx, release } = resumeHarness(age, { online: false });
    ctx.navigator.onLine = true;
    release();
    await ctx.__resume();
    expect(ctx.revalidatePortalNotices.mock.calls).toEqual([[{ reason: 'resume' }]]);
});

test.each([
    { status: 'unauthenticated' }, { status: 'unavailable' }, { storedAuth: null },
])('resume skips notices without an authenticated session: %j', async (options) => {
    const { ctx, release } = resumeHarness(60000, options);
    release();
    await ctx.__resume();
    expect(ctx.revalidatePortalNotices).not.toHaveBeenCalled();
    expect(ctx.loadEssentialData).not.toHaveBeenCalled();
});
