const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function readSource(relativePath) {
    return fs.readFileSync(
        path.resolve(__dirname, '..', '..', relativePath),
        'utf8'
    );
}

function occurrenceCount(text, token) {
    return text.split(token).length - 1;
}

describe('portal revision-aware refresh contract', () => {
    const bootstrap = readSource(
        'src/static/js/modules/bootstrap_loader.js'
    );
    const diagnostics = readSource(
        'src/static/js/modules/admin_system/diagnostics.js'
    );
    const events = readSource(
        'src/static/js/modules/navigation/events.js'
    );
    const menu = readSource(
        'src/static/js/modules/navigation/menu.js'
    );

    test('stores and reads the revision loaded by the current tab', () => {
        expect(bootstrap).toContain(
            "sessionStorage.getItem('portalLoadedCloudRunRevision')"
        );
        expect(bootstrap).toContain(
            "sessionStorage.setItem(\n" +
            "                        'portalLoadedCloudRunRevision',"
        );
        expect(diagnostics).toContain(
            "sessionStorage.setItem(\n" +
            "                    'portalLoadedCloudRunRevision',"
        );
    });

    test('checks the latest revision without using a cached response', () => {
        expect(bootstrap).toContain(
            "requestJson(revisionUrl, { cache: 'no-store' })"
        );
        expect(bootstrap).toContain(
            'loadedRevision && latestRevision && loadedRevision !== latestRevision'
        );
        expect(bootstrap).toContain(
            'await reloadPortalForRevision(latestRevision)'
        );
    });

    test('reloads the versioned page for the latest revision', () => {
        expect(bootstrap).toContain(
            "reloadUrl.searchParams.set('_portal_revision', latestRevision)"
        );
        expect(bootstrap).toContain(
            'window.location.replace(reloadUrl.toString())'
        );
        expect(bootstrap).not.toContain("cache: 'reload'");
    });

    test('all three portal update controls use the revision-aware refresh', () => {
        expect(
            occurrenceCount(events, 'void refreshPortalWithRevisionCheck();')
        ).toBe(2);
        expect(
            occurrenceCount(menu, 'void refreshPortalWithRevisionCheck();')
        ).toBe(1);
    });
});

describe('normal schedule refresh failures', () => {
    test.each(['save-triggered', 'deferred'])(
        'preserves the %s failure after the deferred generation advances', async (caller) => {
            const error = new Error('schedule request failed');
            let rejectRequest;
            const pendingResponse = new Promise((_, reject) => { rejectRequest = reject; });
            const schedules = [{ id: 'held' }];
            const appState = { schedules };
            const getById = () => ({ hidden: false });
            const context = {
                window: { portalRuntimeContext: { appState, getById } },
                document: { addEventListener: vi.fn() },
                evaThemeActive: () => false,
                request: vi.fn().mockReturnValue(pendingResponse),
                showAlert: vi.fn(),
            };
            vm.runInNewContext(readSource('src/static/js/modules/bootstrap_loader.js'), context);

            const saving = caller === 'save-triggered';
            const options = { _requestOrigin: 'automatic' };
            const loading = saving ? context.loadSchedules() : context.loadSchedules(options);
            expect(context.request.mock.calls).toEqual([
                saving ? ['/api/schedules'] : ['/api/schedules', options],
            ]);
            context.resetDeferredPortalDataFlags();
            rejectRequest(error);

            if (saving) {
                await expect(loading).rejects.toBe(error);
                expect(context.showAlert).not.toHaveBeenCalled();
            } else {
                await expect(loading).resolves.toBe(false);
                expect(context.showAlert.mock.calls).toEqual([
                    ['一部データの読込に失敗しました: schedules', 'warning'],
                ]);
            }
            expect(appState.schedules).toBe(schedules);
            expect(context.isDeferredPortalDataLoaded('schedules')).toBe(false);
        }
    );
});

describe('performance countdown contract', () => {
    const portalViews = readSource(
        'src/static/js/modules/portal_views.js'
    );
    const memberRender = readSource(
        'src/static/js/modules/members/render.js'
    );
    const performanceDayMessage =
        '\u672c\u756a\u5f53\u65e5\uff01' +
        '\u9811\u5f35\u308a\u307e\u3057\u3087\u3046\uff01\uff01';

    test.each([
        ['portal home', portalViews],
        ['member performances', memberRender],
    ])('%s shows the performance-day message when countdown is zero', (
        _name,
        source
    ) => {
        expect(source).toContain('const countdownLabel = countdown === 0');
        expect(source).toContain(performanceDayMessage);
        expect(source).toContain('${countdownLabel}');
    });
});

describe('changed asset versions', () => {
    const indexHtml = readSource('src/index.html');

    test.each([
        '/static/css/style.css?v=20261227-password-reset',
        '/static/js/modules/bootstrap_loader.js?v=20261221-portal-new',
        '/static/js/modules/navigation/helpers.js?v=20261220-r1',
        '/static/js/modules/common_helpers/api_runtime.js?v=20261220-r2',
        '/static/js/auth_feature.js?v=20261227-password-reset-r2',
        '/static/js/modules/navigation/menu.js?v=20261222-portal-row-new',
        '/static/js/modules/navigation/events.js?v=20261221-portal-new',
        '/static/js/modules/navigation/routes.js?v=20261227-password-reset',
        '/static/js/modules/admin_system/diagnostics.js?v=20261019-jst1',
        '/static/js/modules/portal_views.js?v=20261221-portal-new',
        '/static/js/modules/schedules.js?v=20261222-portal-row-new',
        '/static/js/modules/members/render.js?v=20261227-password-reset',
        '/static/js/modules/members/form.js?v=20261227-password-reset',
        '/static/js/modules/members/api.js?v=20261227-password-reset-2',
        '/static/js/modules/common_helpers/bootstrap_init.js?v=20261227-password-reset-r2',
        '/static/js/modules/members/events.js?v=20261222-portal-row-new',
    ])('includes %s', (assetUrl) => {
        expect(indexHtml).toContain(assetUrl);
    });

    test('loads the password reset notification settings revision', () => {
        expect(readSource('src/static/js/modules/navigation/routes.js'))
            .toContain('/static/js/modules/notifications/settings.js?v=20261227-password-reset');
    });

    test('requests the matching EVA stylesheet revision', () => {
        const authFeature = readSource('src/static/js/auth_feature.js');
        expect(authFeature).toContain("loadThemeStylesheet('/static/css/eva_theme.css?v=20261221-portal-new'");
    });
});
