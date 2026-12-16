const { test, expect } = require('@playwright/test');
const { writeFile } = require('node:fs/promises');
const { installPortalApiMocks } = require('./fixtures/mockApi');
const { BOOTSTRAP_DATA } = require('./fixtures/mockData');

const generation = '2026-12-16T12:00:00.000000+09:00';
const fontUrl = 'https://fonts.gstatic.com/portal-fixture.ttf';
// Locally constructed TrueType fixture with .notdef and one outline for A.
const font = Buffer.from([
  'AAEAAAAKAIAAAwAgT1MvMlkPWRcAAACsAAAATmNtYXAADAB0AAAA/AAAACxnbHlmQcC59AAAASgAAAAqaGVhZGEKQ6',
  'EAAAFUAAAANmhoZWEFFgEvAAABjAAAACRobXR4A+gAAAAAAbAAAAAIbG9jYQAVAAYAAAG4AAAABm1heHAABAAEAAAB',
  'wAAAACBuYW1lEq0obQAAAeAAAAD6cG9zdAADAAAAAALcAAAAIAAAAfQBkAAFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAABURVNUAEAAQQBBAyD/OAAAAyAAyAAAAAAAAQADAAEAAAAMAAQAIAAA',
  'AAQABAABAAAAQf//AAAAQf///8AAAQAAAAAAAAAAAAAAAAAAAAAAAQAAAAAB9AK8AAIAAAEBAQAAAPoA+gAAArz9RA',
  'AAAAABAAAAAQAAdj2ZxV8PPPUAAwPoAAAAAAAAAAAAAAAAAAAAAAAAAAAB9AK8AAAACAACAAAAAAAAAAEAAAMg/zgA',
  'AAH0AAAAAAH0AAEAAAAAAAAAAAAAAAAAAAACAfQAAAH0AAAAAAAGABUAAAABAAAAAgADAAEAAAAAAAEAAAAAAAAAAA',
  'AAAAAAAAAAAAAABgBOAAMAAQQJAAEAFgAAAAMAAQQJAAIADgAWAAMAAQQJAAMAJAAkAAMAAQQJAAQAJgBIAAMAAQQJ',
  'AAUAGgBuAAMAAQQJAAYAJACIAFAAbwByAHQAYQBsACAAVABlAHMAdABSAGUAZwB1AGwAYQByAFAAbwByAHQAYQBsAF',
  'QAZQBzAHQALQBSAGUAZwB1AGwAYQByAFAAbwByAHQAYQBsACAAVABlAHMAdAAgAFIAZQBnAHUAbABhAHIAVgBlAHIA',
  'cwBpAG8AbgAgADEALgAwADAAMABQAG8AcgB0AGEAbABUAGUAcwB0AC0AUgBlAGcAdQBsAGEAcgAAAAMAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
].join(''), 'base64');
const fontCss = [
  ['Barlow Condensed', '500'], ['Barlow Condensed', '700'],
  ['Shippori Mincho B1', '800'], ['Share Tech Mono', '400'],
].map(([family, weight]) =>
  `@font-face { font-family: "${family}"; font-weight: ${weight}; src: url(${fontUrl}) format("truetype"); }`
).join('\n');

function gate() {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
}

async function prepare(page, opts = {}) {
  const state = {
    theme: Object.hasOwn(opts, 'theme') ? opts.theme : 'normal',
    memberId: opts.memberId || 1, memberName: '団員テスト',
    assets: [], auth: [], saves: [], bootstraps: [], cssAttempts: 0, failSave: false,
  };
  const apiRequests = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/')) apiRequests.push(`${request.method()} ${path}`);
  });
  state.apiRequests = apiRequests;
  const deviceId = opts.deviceId || 'theme-test-browser';
  const device = () => ({
    authenticated_at: generation, member_id: state.memberId, member_name: state.memberName,
    member_part: 'Violin', permission: opts.permission || 'エキストラ', theme: state.theme,
  });
  await installPortalApiMocks(page);
  if (opts.businessData) {
    await page.route('**/api/bootstrap-core', async (route) => {
      await opts.coreGate?.promise;
      return route.fulfill({ json: { cloudRunRevision: opts.businessData.cloudRunRevision, extras: {} } });
    });
  }
  if (opts.castings) await page.route('**/api/extra/castings', (route) => opts.castings(route, state));
  if (opts.notices || opts.noticeFailure) await page.route('**/api/notices', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await opts.noticeGate?.promise;
    if (opts.noticeFailure) return route.fulfill({ status: 403, json: { detail: 'fixture' } });
    return route.fulfill({ json: opts.notices });
  });
  await page.route('**/api/auth/portal-login', (route) => {
    state.auth.push('login');
    return route.fulfill({ json: { authenticated: true, ...device() } });
  });
  await page.route('**/api/auth/devices/*', (route) => {
    state.auth.push('check');
    expect(route.request().headers()['x-device-id']).toBe(new URL(route.request().url()).pathname.split('/').at(-1));
    return route.fulfill({ json: { authenticated: true, device: device() } });
  });
  await page.route('**/api/bootstrap-lite', async (route) => {
    const validator = route.request().headers()['if-none-match'];
    state.bootstraps.push(validator);
    if (validator === '"bootstrap-fixture"' && !opts.businessData) {
      await opts.revalidationGate?.promise;
      return route.fulfill({ status: 304 });
    }
    // The bootstrap API includes menu visibility, which renders the closed drawer.
    const menuVisibility = opts.menuVisibility ?? { 'notification-settings': true, 'theme-settings': true };
    await opts.bootstrapGate?.promise;
    return route.fulfill({
      json: { ...(opts.businessData || BOOTSTRAP_DATA), menu_visibility: menuVisibility },
      headers: { ETag: '"bootstrap-fixture"' },
    });
  });
  await page.route('**/api/auth/theme', (route) => {
    state.saves.push(route.request().postDataJSON());
    expect(route.request().method()).toBe('PUT');
    expect(route.request().headers()['x-auth-generation']).toBe(generation);
    if (state.failSave) return route.fulfill({ status: 503, json: { detail: '保存失敗テスト' } });
    state.theme = state.saves.at(-1).theme;
    return route.fulfill({ json: { theme: state.theme } });
  });
  await page.route('**/static/css/eva_theme.css?*', async (route) => {
    state.assets.push('css');
    state.cssAttempts++;
    await opts.cssGate?.promise;
    if (state.cssAttempts <= (opts.cssFailures || 0)) return route.abort();
    return route.continue();
  });
  await page.route('https://fonts.googleapis.com/**', async (route) => {
    state.assets.push('font-css');
    await opts.fontCssGate?.promise;
    if (opts.fontCssFailure) return route.abort();
    return route.fulfill({ contentType: 'text/css', body: fontCss });
  });
  await page.route('https://fonts.gstatic.com/**', async (route) => {
    state.assets.push('font');
    await opts.fontGate?.promise;
    if (opts.fontFailure) return route.abort();
    return route.fulfill({ contentType: 'font/ttf', headers: { 'Access-Control-Allow-Origin': '*' }, body: font });
  });
  if (opts.revisit) {
    await page.addInitScript((id) => {
      if (sessionStorage.getItem('themeFixture')) return;
      sessionStorage.setItem('themeFixture', '1');
      localStorage.setItem('kanadePortalDeviceId', id);
      localStorage.setItem('kanadePortalAuthenticated', 'true');
    }, deviceId);
  }
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  return state;
}

async function login(page, name = '団員テスト') {
  await page.fill('#portalNameInput', name);
  await page.selectOption('#portalPartInput', { label: 'Violin' });
  await page.fill('#portalPasswordInput', 'dummy-pass');
  await page.click('#portalLoginBtn');
}

const memberPanel = (page) => page.locator('#memberPanel');
const themeRoot = (page) => page.locator('html');

async function openSettings(page, viaDrawer = false) {
  await expect(memberPanel(page)).toBeVisible();
  const eva = await themeRoot(page).getAttribute('data-portal-theme') === 'eva';
  const desktop = await page.evaluate(() => matchMedia('(min-width: 761px)').matches);
  const drawer = eva ? !desktop : viaDrawer;
  if (drawer) await page.locator('#portalDrawerToggle').click();
  const container = drawer ? 'portalDrawerMenu' : (eva ? 'evaSidebar' : 'portalHomeMenu');
  await page.locator(`#${container} [data-home-tab="theme-settings"]`).click();
  await expect(page.locator('#themeSettingsTab')).toBeVisible();
}

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`normal startup and settings at ${width} × ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const bootstrapGate = gate();
    const state = await prepare(page, { bootstrapGate });
    const drawerToggle = page.locator('#portalDrawerToggle');
    try {
      await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme', 'eva');
      await login(page);
      await expect(memberPanel(page)).toBeVisible();
      await expect.poll(() => state.bootstraps).toHaveLength(1);
    } finally {
      bootstrapGate.release();
    }
    for (const container of ['portalHomeMenu', 'portalDrawerMenu']) {
      await expect(page.locator(`#${container} [data-home-tab="notification-settings"]`)).toHaveCount(1);
      await expect(page.locator(`#${container} [data-home-tab="theme-settings"]`)).toHaveCount(1);
      const tabs = await page.locator(`#${container} [data-home-tab]`).evaluateAll((items) =>
        items.map((item) => item.dataset.homeTab));
      expect(tabs).toContain('notification-settings');
      expect(tabs[tabs.indexOf('notification-settings') + 1]).toBe('theme-settings');
    }
    await expect(drawerToggle).toHaveAttribute('aria-expanded', 'false');
    await openSettings(page);
    await expect(page.getByLabel('通常', { exact: true })).toBeChecked();
    await page.goBack();
    await expect(page.locator('#memberHomeTab')).toBeVisible();
    await page.goForward();
    await expect(page.getByLabel('通常', { exact: true })).toBeChecked();
    expect(state.assets).toEqual([]);
    expect(state.auth).toEqual(['login']);
    expect(state.bootstraps).toHaveLength(1);
    expect(state.saves).toEqual([]);
  });
}

for (const revisit of [false, true]) {
  test(`normal and EVA preserve startup APIs with revisit=${revisit}`, async ({ browser }) => {
    const requests = {};
    // An omitted theme reproduces the authentication payload before theme support.
    for (const [label, theme] of [['legacy', undefined], ['normal', 'normal'], ['eva', 'eva']]) {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        // Include the existing attendance fetch scheduled after the first paint.
        const attendance = page.waitForResponse((response) =>
          new URL(response.url()).pathname === '/api/extra/absences');
        const state = await prepare(page, { theme, revisit, notices: [] });
        if (!revisit) await login(page);
        await attendance;
        await expect(page.locator('#portalStartupPanel')).toBeHidden();
        await expect(page.locator('#portalHomeAnnouncements')).toContainText('お知らせはまだありません');
        await expect.poll(() => page.evaluate(() => isDeferredPortalDataLoaded('absences'))).toBe(true);
        if (theme === 'eva') await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
        else expect(state.assets).toEqual([]);
        expect(state.auth).toEqual([revisit ? 'check' : 'login']);
        expect(state.bootstraps).toHaveLength(1);
        expect(state.saves).toEqual([]);
        expect(state.apiRequests.filter((request) => request.endsWith(' /api/auth/theme'))).toEqual([]);
        requests[label] = state.apiRequests.slice().sort();
      } finally {
        await context.close();
      }
    }
    expect(requests.normal).toEqual(requests.legacy);
    expect(requests.eva).toEqual(requests.legacy);
  });
}

const fixedToday = '2026-12-16T03:00:00Z';
const paymentData = {
  ...BOOTSTRAP_DATA,
  performances: [{ ...BOOTSTRAP_DATA.performances[0], date: '2026-04-10' }],
  members: [...BOOTSTRAP_DATA.members, { ...BOOTSTRAP_DATA.members[0], id: 2, name: '別団員' }],
  extras: { ...BOOTSTRAP_DATA.extras, payments: [] },
};
delete paymentData.extras.castings;
const overdueCasting = [{ performance_id: 1, members: [{ member_id: 1 }] }];

for (const hasAlert of [true, false]) {
  test(`home refresh preserves payment judgment and APIs (alert=${hasAlert})`, async ({ browser }) => {
    const calls = {};
    for (const theme of ['normal', 'eva']) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, reducedMotion: 'reduce' });
      try {
        const page = await context.newPage();
        await page.clock.setFixedTime(new Date(fixedToday));
        const castingGate = gate();
        const coreGate = gate();
        const businessData = structuredClone(paymentData);
        const state = await prepare(page, {
          theme, permission: '一般', businessData, notices: [], coreGate,
          castings: async (route) => {
            await castingGate.promise;
            return route.fulfill({ json: hasAlert ? overdueCasting : [] });
          },
        });
        await login(page);
        const warning = page.locator('#evaPaymentWarning');
        const value = page.locator('#evaPaymentValue');
        const payment = page.locator(`#${theme === 'eva' ? 'evaSidebar' : 'portalHomeMenu'} [data-home-tab="member-payment"]`);
        try {
          if (theme === 'eva') {
            await expect(value).toBeVisible();
            await expect(value).toHaveText('判定待ち');
            await expect(warning).toBeHidden();
            await expect(page.locator('#evaSidebar [data-home-tab="member-payment"]')).not.toHaveClass(/alert-blink/);
          }
          await expect.poll(() => state.apiRequests).toContain('GET /api/extra/castings');
        } finally {
          castingGate.release();
        }
        await expect.poll(() => page.evaluate(() => evaCollectionReceived('castings'))).toBe(true);
        await expect.poll(() => page.evaluate(() => isDeferredPortalDataLoaded('absences'))).toBe(true);
        await expect(page.locator('#portalHomeAnnouncements')).toContainText('お知らせはまだありません');

        const verifyPayment = async () => {
          await expect(payment).toBeVisible();
          if (hasAlert) await expect(payment).toHaveClass(/alert-blink/);
          else await expect(payment).not.toHaveClass(/alert-blink/);
          if (theme === 'normal') return;
          await expect(value).toBeVisible();
          await expect(value).toHaveText(hasAlert ? '団費・演奏会費未納' : '警告なし');
          if (hasAlert) {
            await expect(warning).toBeVisible();
            await expect(warning).toHaveCSS('border-image-source', /repeating-linear-gradient/);
            await expect(payment).toHaveCSS('animation-name', 'none');
          } else {
            await expect(warning).toBeHidden();
          }
        };
        await verifyPayment();

        const from = state.apiRequests.length;
        const revision = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/revision');
        const lite = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/bootstrap-lite');
        const core = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/bootstrap-core');
        const refresh = theme === 'eva'
          ? page.locator('#evaShortcuts').getByRole('button', { name: '更新', exact: true })
          : page.locator('#portalHomeMenu [data-drawer-action="reload"]');
        try {
          await refresh.click();
          expect((await (await revision).json()).cloudRunRevision).toBe(paymentData.cloudRunRevision);
          expect((await lite).status()).toBe(200);
          // Hold core until lite has reapplied its data and reset the deferred flags.
          await expect.poll(() => state.apiRequests.slice(from)).toContain('GET /api/bootstrap-core');
          expect(await page.evaluate(() => isDeferredPortalDataLoaded('castings'))).toBe(false);
          await verifyPayment();
        } finally {
          coreGate.release();
        }
        expect((await core).ok()).toBe(true);
        await expect.poll(() => page.evaluate(() =>
          appState.dataLoaded && !appState.fullDataLoading && !appState.portalRefreshInProgress
          && !appState.portalRevisionRefreshInProgress
        )).toBe(true);
        await expect(page.locator('#portalLoadingBar')).toBeHidden();
        expect(state.bootstraps).toHaveLength(2);
        await verifyPayment();
        calls[theme] = state.apiRequests.slice(from).sort();
        expect(calls[theme]).toContain('GET /api/revision');
        expect(calls[theme]).toContain('GET /api/bootstrap-lite');
        expect(calls[theme]).not.toContain('GET /api/extra/castings');
        if (theme === 'eva' && hasAlert) {
          await page.setViewportSize({ width: 390, height: 850 });
          await page.locator('#portalDrawerToggle').click();
          const payment = page.locator('#portalDrawerMenu [data-home-tab="member-payment"]');
          await expect(payment).toHaveClass(/alert-blink/);
          await expect(payment).toHaveCSS('animation-name', 'none');
          await page.locator('#portalDrawerClose').click();
          await warning.getByRole('button', { name: '支払状況', exact: true }).click();
          await expect(page.locator('#memberPaymentTab')).toBeVisible();
          await expect.poll(() => page.evaluate(() => isDeferredPortalDataLoaded('castings'))).toBe(true);
          await page.locator('.navbar-brand').click();
          await expect(warning).toBeVisible();

          // A subsequent lite payload marks both fees paid for the same member.
          // The existing casting still applies after this refresh.
          businessData.extras.payments = [{
            member_id: 1, paid_until_month: '2026-12', performance_fees: { 1: true },
          }];
          const paidLite = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/bootstrap-lite');
          const paidCore = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/bootstrap-core');
          const beforePaidRefresh = state.apiRequests.length;
          await refresh.click();
          expect((await paidLite).ok()).toBe(true);
          expect((await paidCore).ok()).toBe(true);
          await expect.poll(() => page.evaluate(() => appState.dataLoaded && !appState.fullDataLoading)).toBe(true);
          await expect(value).toHaveText('警告なし');
          await expect(warning).toBeHidden();
          await expect(page.locator('#portalDrawerMenu [data-home-tab="member-payment"]')).not.toHaveClass(/alert-blink/);
          expect(state.apiRequests.slice(beforePaidRefresh)).not.toContain('GET /api/extra/castings');
        }
      } finally {
        await context.close();
      }
    }
    expect(calls.eva).toEqual(calls.normal);
  });
}

test('EVA waits for the new account casting after logout', async ({ page }) => {
  await page.clock.setFixedTime(new Date(fixedToday));
  const nextCasting = gate();
  const state = await prepare(page, {
    theme: 'eva', permission: '一般', businessData: paymentData,
    castings: async (route, current) => {
      if (current.memberId === 2) await nextCasting.promise;
      // The new member receives the same casting list and is absent from it.
      return route.fulfill({ json: overdueCasting });
    },
  });
  await login(page);
  await expect(page.locator('#evaPaymentWarning')).toBeVisible();
  await page.locator('#evaSidebar [data-drawer-action="logout"]').click();
  await expect(page.locator('#portalLoginBtn')).toBeVisible();
  await expect(page.locator('#evaSidebar')).toBeHidden();
  expect(await page.evaluate(() => evaHomeTimer)).toBeUndefined();
  state.memberId = 2;
  state.memberName = '別団員';
  try {
    await login(page, '別団員');
    await expect.poll(() => state.apiRequests.filter((request) => request === 'GET /api/extra/castings')).toHaveLength(2);
    await expect(page.locator('#evaPaymentValue')).toBeVisible();
    await expect(page.locator('#evaPaymentValue')).toHaveText('判定待ち');
    await expect(page.locator('#evaPaymentWarning')).toBeHidden();
    await expect(page.locator('#evaSidebar [data-home-tab="member-payment"]')).not.toHaveClass(/alert-blink/);
  } finally {
    nextCasting.release();
  }
  await expect(page.locator('#evaPaymentValue')).toHaveText('警告なし');
  await expect(page.locator('#evaPaymentWarning')).toBeHidden();
});

for (const visible of [false, true]) {
  test(`failed casting request keeps the EVA payment state safe (visible=${visible})`, async ({ page }) => {
    let casts = 0;
    await prepare(page, {
      theme: 'eva', permission: '一般', businessData: paymentData, notices: [],
      menuVisibility: { 'member-payment': visible },
      castings: (route) => {
        casts++;
        return route.fulfill({ status: 403, json: { detail: 'fixture' } });
      },
    });
    await login(page);
    await expect(page.locator('#evaNoticeCount')).toHaveText('0件');
    await expect.poll(() => page.evaluate(() => isDeferredPortalDataLoaded('absences'))).toBe(true);
    if (visible) {
      await expect.poll(() => casts).toBe(1);
      await expect(page.locator('#toastArea')).toContainText('一部データの読込に失敗しました: castings');
      await expect(page.locator('#evaPaymentValue')).toHaveText('判定待ち');
    } else {
      await expect(page.locator('#evaPaymentStatus')).toBeHidden();
      await expect(page.locator('#evaSidebar [data-home-tab="member-payment"]')).toHaveCount(0);
      expect(casts).toBe(0);
    }
    await expect(page.locator('#evaPaymentWarning')).toBeHidden();
  });
}

test('EVA countdown uses JST dates and accessible seven-segment values', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-16T02:59:00Z') });
  await page.clock.pauseAt(new Date(fixedToday));
  const future = {
    id: 1, date: '2027-12-16', title: '次回演奏会', start_time: '17:20', open_time: '16:45', venue: '市民ホール',
    pieces: [{ title: '交響曲' }, { name: '協奏曲' }, { composer: '曲名未登録' }],
  };
  await prepare(page, {
    theme: 'eva', notices: [],
    businessData: { ...BOOTSTRAP_DATA, performances: [future] },
  });
  await login(page);
  const countdown = page.locator('#evaCountdown');
  await expect(countdown.getByRole('img')).toHaveAttribute('aria-label', '365日 5時間 20分');
  await expect(countdown.locator('.eva-segments > g:has(path)')).toHaveCount(7);
  await expect(countdown.locator('.eva-segment-lit').first()).toHaveCSS('fill', 'rgb(255, 77, 67)');
  await expect(countdown).toContainText('市民ホール');
  await expect(countdown).toContainText('開場 16:45');
  await expect(countdown).toContainText('開演 17:20');
  await expect(page.locator('#evaPieceCount')).toHaveText('2曲');
  await expect(page.locator('#evaMemberCount')).toHaveText('1件');

  const update = (performances) => page.evaluate((items) => {
    appState.performances = items;
    renderPortalHome();
  }, performances);
  const today = { ...future, id: 2, date: '2026-12-16', start_time: '13:20' };
  await update([future, today]);
  await expect(countdown).toContainText('本番当日');
  await expect(countdown.getByRole('img')).toHaveAttribute('aria-label', '0日 1時間 20分');
  await page.clock.runFor(60000);
  await expect(countdown.getByRole('img')).toHaveAttribute('aria-label', '0日 1時間 19分');
  await page.clock.setFixedTime(new Date('2026-12-16T05:00:00Z'));
  await page.locator('#evaSidebar [data-home-tab="member-schedule"]').click();
  await expect.poll(() => page.evaluate(() => evaHomeTimer === undefined)).toBe(true);
  await page.locator('#evaSidebar [data-home-tab="member-home"]').click();
  await expect(countdown.getByRole('img')).toHaveAttribute('aria-label', '0日 0時間 0分');
  await update([{ ...today, start_time: '25:00' }]);
  await expect(countdown).toContainText('0日 / 開演時刻未定');
  await update([{ ...today, date: '2026-02-30' }]);
  await expect(countdown).toHaveText('本番日未定');
  await update([{ ...today, date: '2026-12-15' }]);
  await expect(countdown).toHaveText('次回演奏会情報なし');
  await update([]);
  await expect(countdown).toHaveText('次回演奏会情報なし');
  await expect(countdown).not.toContainText(/NaN|Invalid Date/);
  await page.clock.setFixedTime(new Date('2026-12-16T15:05:00Z'));
  await update([{ ...today, date: '2026-12-17', start_time: '00:15', pieces: [] }]);
  await expect(page.locator('#evaToday')).toHaveAttribute('datetime', '2026-12-17');
  await expect(countdown).toContainText('本番当日');
  await expect(countdown.getByRole('img')).toHaveAttribute('aria-label', '0日 0時間 10分');
  await expect(page.locator('#evaPieceCount')).toHaveText('0曲');
  await page.clock.setFixedTime(new Date('2026-12-16T15:15:00Z'));
  await update([{ ...today, date: '2026-12-17', start_time: '00:15' }]);
  await expect(countdown.getByRole('img')).toHaveAttribute('aria-label', '0日 0時間 0分');
});

test('EVA notices show five rows in existing order and open a detail by keyboard', async ({ page }) => {
  const notices = Array.from({ length: 6 }, (_, index) => ({
    id: index + 1, date: `2026-12-0${index + 1}`, created_at: `2026-12-0${index + 1}T00:00:00Z`,
    title: `通達 ${index + 1}`, content: '本文',
  }));
  const noticeGate = gate();
  await prepare(page, { theme: 'eva', notices, noticeGate });
  try {
    await login(page);
    await expect(page.locator('#portalHomeAnnouncements')).toContainText('お知らせを読み込み中');
    await expect(page.locator('#evaNoticeCount')).toHaveText('未取得');
  } finally {
    noticeGate.release();
  }
  const table = page.locator('#portalHomeAnnouncements table');
  await expect(table.getByRole('columnheader')).toHaveText(['日付', '件名']);
  await expect(table.getByRole('button')).toHaveText(['通達 6', '通達 5', '通達 4', '通達 3', '通達 2']);
  await expect(page.locator('#evaNoticeCount')).toHaveText('6件');
  const latest = table.getByRole('button', { name: '通達 6' });
  await latest.focus();
  await latest.press('Enter');
  await expect(page.locator('#notice-detailTab')).toBeVisible();
  await expect(page.locator('#noticeDetailContent')).toContainText('本文');
  await page.locator('#noticeDetailBackBtn').click();
  await expect(table).toBeVisible();
  await expect(page.locator('#portalNoticeRegisterBtn')).toBeHidden();
  await page.locator('#portalNoticeHistoryBtn').click();
  await expect(page.locator('#noticeHistoryList').getByRole('button')).toHaveCount(6);
});

test('EVA distinguishes failed notice loading from an empty received collection', async ({ page }) => {
  await page.clock.setFixedTime(new Date(fixedToday));
  await prepare(page, {
    theme: 'eva', noticeFailure: true,
    businessData: { ...BOOTSTRAP_DATA, members: [] },
  });
  await login(page);
  await expect(page.locator('#portalHomeAnnouncements')).toContainText('お知らせを取得できませんでした');
  await expect(page.locator('#evaNoticeCount')).toHaveText('未取得');
  await expect(page.locator('#evaMemberCount')).toHaveText('0件');
  await expect(page.locator('#portalNoticeHistoryBtn')).toBeVisible();
});

test('EVA notice count follows registration and deletion by a permitted member', async ({ page }) => {
  await page.clock.setFixedTime(new Date(fixedToday));
  await prepare(page, { theme: 'eva', permission: '一般', notices: [] });
  await page.route('**/api/notices', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    return route.fulfill({
      json: { ...route.request().postDataJSON(), id: 7, created_by_member_id: 1 },
    });
  });
  await page.route('**/api/notices/7', (route) => {
    expect(route.request().method()).toBe('DELETE');
    return route.fulfill({ json: { ok: true } });
  });
  await login(page);
  const count = page.locator('#evaNoticeCount');
  await expect(count).toHaveText('0件');
  await page.locator('#portalNoticeRegisterBtn').click();
  await page.locator('#noticeTitle').fill('新しい通達');
  await page.locator('#noticeContent').fill('通達の本文');
  await page.locator('#noticeSaveBtn').click();
  await expect(count).toHaveText('1件');
  await page.locator('#portalHomeAnnouncements').getByRole('button', { name: '新しい通達' }).click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#noticeDeleteBtn').click();
  await expect(count).toHaveText('0件');
  await expect(page.locator('#portalHomeAnnouncements')).toContainText('お知らせはまだありません');
});

for (const width of [1280, 390]) {
  test(`EVA home maintenance details and history are accessible at width=${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await prepare(page, { theme: 'eva', notices: [] });
    await login(page);
    await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');

    const [announcement] = BOOTSTRAP_DATA.announcements;
    const section = page.locator('#portalHomeMenu > .portal-maintenance-info-section');
    const latest = section.locator('#portalMaintenanceInfoList').getByText(announcement.title, { exact: true });
    const historyButton = section.getByRole('button', { name: '過去の情報', exact: true });
    await expect(latest).toBeVisible();
    await expect(historyButton).toBeVisible();
    await latest.click();
    await expect(page.locator('#annDetailContent')).toBeVisible();
    await expect(page.locator('#annDetailContent')).toContainText(announcement.content);
    await page.locator('#annDetailBackBtn').click();
    await expect(latest).toBeVisible();

    await historyButton.click();
    const history = page.locator('#maintenance-historyTab');
    await expect(history).toBeVisible();
    await history.locator('#maintenanceHistoryList').getByText(announcement.title, { exact: true }).click();
    await expect(page.locator('#annDetailContent')).toContainText(announcement.content);
    await page.locator('#annDetailBackBtn').click();
    await expect(history).toBeVisible();
    await history.getByRole('button', { name: 'ポータルメニューに戻る' }).click();
    await expect(latest).toBeVisible();
  });

  test(`normal home and drawer match after EVA at width=${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 850 });
    await page.clock.setFixedTime(new Date(fixedToday));
    const state = await prepare(page, {
      businessData: {
        ...BOOTSTRAP_DATA,
        performances: [{ ...BOOTSTRAP_DATA.performances[0], date: '2026-12-16' }],
      },
      notices: [{ id: 1, date: '2026-12-16', title: '練習のお知らせ', content: '本文' }],
    });
    await login(page);
    await expect.poll(() => page.evaluate(() => isDeferredPortalDataLoaded('absences'))).toBe(true);
    const capture = async () => {
      const toggle = page.locator('#portalDrawerToggle');
      const drawerMenu = page.locator('#portalDrawerMenu');
      await expect(page.locator('#portalHomeCountdown')).toContainText('本番当日！頑張りましょう！！');
      await expect(page.locator('#portalHomeNoticeList')).toContainText('練習のお知らせ');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
      await page.mouse.move(width - 1, 1);
      const home = await page.screenshot({ animations: 'disabled', fullPage: true });
      await toggle.click();
      await expect(page.locator('#portalDrawer')).toBeVisible();
      await page.mouse.move(width - 1, 1);
      // Opening theme settings on mobile may have scrolled its link into view.
      await drawerMenu.evaluate((menu) => {
        window.scrollTo(0, 0);
        menu.scrollTo(0, 0);
      });
      await expect.poll(() => drawerMenu.evaluate((menu) => [window.scrollY, menu.scrollTop])).toEqual([0, 0]);
      const drawer = await page.screenshot({ animations: 'disabled', fullPage: true });
      await page.locator('#portalDrawerClose').click();
      await expect(page.locator('#portalDrawer')).toBeHidden();
      return { home, drawer };
    };
    const before = await capture();
    const from = state.apiRequests.length;
    await openSettings(page);
    await page.getByLabel('EVA', { exact: true }).check();
    await page.locator('#portalThemeSave').click();
    await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
    await page.locator('.navbar-brand').click();
    await expect(page.locator('#evaDashboard')).toBeVisible();
    await expect(page.locator('#evaBrand')).toBeVisible();
    await expect(page.locator('#portalHomeAnnouncements table')).toContainText('練習のお知らせ');
    await openSettings(page);
    await page.getByLabel('通常', { exact: true }).check();
    await page.locator('#portalThemeSave').click();
    await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme', 'eva');
    await page.locator('.navbar-brand').click();
    await expect(page.locator('#toastArea .alert')).toHaveCount(0, { timeout: 7000 });
    for (const id of ['evaBrand', 'evaSidebar', 'evaDashboard']) {
      await expect(page.locator(`#${id}`)).toBeHidden();
    }
    await expect(themeRoot(page)).not.toHaveAttribute('data-eva-fonts');
    expect(await page.evaluate(() => {
      const containers = ['evaBrand', 'evaSidebar', 'evaDashboard'].map((id) => document.getElementById(id));
      const elements = containers.flatMap((container) =>
        [...container.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]);
      return elements.every((element) => {
        element.focus();
        return document.activeElement !== element;
      });
    })).toBe(true);
    expect(await page.evaluate(() => evaHomeTimer)).toBeUndefined();
    const after = await capture();
    for (const surface of ['home', 'drawer']) {
      const matches = after[surface].equals(before[surface]);
      if (!matches) {
        await Promise.all([
          writeFile(testInfo.outputPath(`${surface}-before-eva.png`), before[surface]),
          writeFile(testInfo.outputPath(`${surface}-after-eva.png`), after[surface]),
        ]);
      }
      expect.soft(matches, `Normal ${surface} screenshot matches after EVA`).toBe(true);
    }
    const businessCalls = state.apiRequests.slice(from).filter((request) =>
      request !== 'PUT /api/auth/theme' && request !== 'POST /api/system/access-logs');
    expect(businessCalls).toEqual([]);
  });
}

test('EVA home surfaces and primary button states use readable colors', async ({ page }) => {
  await prepare(page, { theme: 'eva', revisit: true });
  await expect(memberPanel(page)).toBeVisible();

  const panel = 'rgb(26, 18, 21)';
  const text = 'rgb(244, 232, 220)';
  const background = 'rgb(6, 4, 5)';
  const accent = 'rgb(240, 135, 36)';
  for (const selector of ['.portal-home-section', '#evaCountdown']) {
    const surface = page.locator(selector).first();
    await expect(surface).toBeVisible();
    await expect(surface).toHaveCSS('background-color', panel);
    await expect(surface).toHaveCSS('color', text);
  }

  await openSettings(page);
  const save = page.locator('#portalThemeSave');
  await expect(save).toBeEnabled();
  await expect(save).toHaveCSS('background-color', background);
  await expect(save).toHaveCSS('color', accent);
  await save.hover();
  await expect(save).toHaveCSS('background-color', accent);
  await expect(save).toHaveCSS('color', background);
  await page.mouse.down();
  try {
    expect(await save.evaluate((button) => button.matches(':active'))).toBe(true);
    await expect(save).toHaveCSS('background-color', accent);
    await expect(save).toHaveCSS('color', background);
  } finally {
    await page.mouse.move(0, 0);
    await page.mouse.up();
  }
  await save.evaluate((button) => { button.disabled = true; });
  await expect(save).toBeDisabled();
  await expect(save).toHaveCSS('background-color', panel);
  await expect(save).toHaveCSS('color', text);
});

test('EVA overrides fixed colors of existing components', async ({ page }) => {
  await prepare(page, { theme: 'eva', revisit: true });
  await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');

  // Render representative base classes together so the stylesheet cascade is
  // exercised even for components absent from this account's bootstrap data.
  const surfaces = [
    ['portal-announcement-detail', '#1a1215', '#634533'],
    ['schedule-card-main-performance', '#1a1215', '#f08724'],
    ['recording-controls', '#1a1215', '#634533'],
    ['operation-status', '#060405', '#4c96ff'],
    ['drop-zone', '#1a1215', '#634533'],
    ['drop-zone dragover', '#060405', '#4c96ff'],
    ['list-group-item list-group-item-action payment-admin-item payment-admin-item-warning', '#1a1215', '#e31c18'],
    ['member-comment', null, null],
    ['member-intro-text', null, null],
  ];
  const colors = await page.evaluate((components) => components.map(([className]) => {
    const item = document.createElement('div');
    item.className = className;
    document.body.append(item);
    const style = getComputedStyle(item);
    const colors = [style.color, style.backgroundColor, style.borderLeftColor];
    item.remove();
    return colors;
  }), surfaces);
  const rgb = (hex) => `rgb(${hex.slice(1).match(/../g).map((channel) => parseInt(channel, 16)).join(', ')})`;
  for (const [index, [name, background, border]] of surfaces.entries()) {
    expect(colors[index][0], `${name} text`).toBe(rgb('#f4e8dc'));
    if (background) expect(colors[index][1], `${name} background`).toBe(rgb(background));
    if (border) expect(colors[index][2], `${name} border`).toBe(rgb(border));
  }
  await page.evaluate(() => {
    const table = document.createElement('table');
    table.className = 'table';
    const row = table.insertRow();
    row.className = 'clickable-row';
    row.insertCell().textContent = 'EVA hover fixture';
    document.body.append(table);
  });
  const cell = page.getByRole('cell', { name: 'EVA hover fixture' });
  await cell.hover();
  await expect(cell.locator('..')).toHaveCSS('background-color', rgb('#1a1215'));
  await expect(cell).toHaveCSS('color', rgb('#f4e8dc'));
});

test('EVA publishes only after its CSS and fonts are ready', async ({ page }) => {
  const cssGate = gate();
  const fontGate = gate();
  await page.addInitScript(() => {
    window.firstMemberTheme = undefined;
    const observer = new MutationObserver(() => {
      const panel = document.querySelector('#memberPanel');
      if (panel && !panel.hidden) {
        window.firstMemberTheme = document.documentElement.getAttribute('data-portal-theme');
        observer.disconnect();
      }
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
  });
  const state = await prepare(page, { theme: 'eva', revisit: true, cssGate, fontGate });
  try {
    await expect.poll(() => state.assets).toContain('font');
    await expect(memberPanel(page)).toBeHidden();
    cssGate.release();
    await expect.poll(() => page.evaluate(() =>
      Boolean(document.querySelector('link[href*="eva_theme.css"]')?.sheet)
    )).toBe(true);
    await expect(memberPanel(page)).toBeHidden();
  } finally {
    cssGate.release();
    fontGate.release();
  }
  await expect(memberPanel(page)).toBeVisible();
  expect(await page.evaluate(() => window.firstMemberTheme)).toBe('eva');
  await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
  for (const family of ['body', 'heading', 'mono']) {
    await expect(themeRoot(page)).toHaveAttribute('data-eva-fonts', new RegExp(`\\b${family}\\b`));
  }
  for (const selector of ['h3', '[data-home-tab="member-schedule"]']) {
    await expect(page.locator(`#evaSidebar ${selector}`).first()).toHaveCSS('font-family', /Shippori Mincho B1/);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#portalDrawerToggle').click();
  for (const selector of ['h3', '[data-home-tab="member-schedule"]']) {
    await expect(page.locator(`#portalDrawerMenu ${selector}`).first()).toHaveCSS('font-family', /Shippori Mincho B1/);
  }
  await page.locator('#portalDrawerClose').click();
  await page.setViewportSize({ width: 1280, height: 850 });
  expect(state.auth).toEqual(['check']);
  expect(state.bootstraps).toHaveLength(1);
  await openSettings(page, true);
  await expect(page.getByLabel('EVA', { exact: true })).toBeChecked();
  await page.getByLabel('通常', { exact: true }).check();
  await page.locator('#portalThemeSave').click();
  await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme', 'eva');
  expect(state.saves).toEqual([{ theme: 'normal' }]);
  await page.goBack();
  await expect(page.locator('#memberHomeTab')).toBeVisible();
  await page.goForward();
  await expect(page.locator('#themeSettingsTab')).toBeVisible();
  await expect(page.getByLabel('通常', { exact: true })).toBeChecked();
});

for (const asset of ['fontCss', 'font']) {
  for (const failure of ['error', 'timeout']) {
    test(`EVA uses fallback fonts after ${asset} ${failure}`, async ({ page }) => {
      const pending = gate();
      const options = failure === 'timeout' ? { [`${asset}Gate`]: pending } : { [`${asset}Failure`]: true };
      const state = await prepare(page, { theme: 'eva', revisit: true, ...options });
      try {
        await expect(memberPanel(page)).toBeVisible({ timeout: 12000 });
        await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
        await expect(themeRoot(page)).toHaveAttribute('data-eva-fonts', '');
        expect(state.assets).toContain(asset === 'fontCss' ? 'font-css' : 'font');
      } finally {
        pending.release();
      }
      if (asset === 'font' && failure === 'timeout') {
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
      }
      await expect(themeRoot(page)).toHaveAttribute('data-eva-fonts', '');
      await expect(page.locator('body')).not.toHaveCSS('font-family', /Barlow Condensed/);
      await expect(page.locator('#evaSidebar .portal-menu-button').first()).toHaveCSS('font-family', /Mincho/);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('#portalDrawerToggle').click();
      await expect(page.locator('#portalDrawerMenu .portal-menu-button').first()).toHaveCSS('font-family', /Mincho/);
    });
  }
}

for (const revisit of [false, true]) {
  for (const cssFailures of [1, 2]) {
    test(`EVA CSS recovery with revisit=${revisit} and ${cssFailures} failures`, async ({ page }) => {
      const state = await prepare(page, { theme: 'eva', revisit, cssFailures });
      if (!revisit) await login(page);
      const retry = page.locator('#portalStartupRetryButton');
      const normally = page.locator('#portalStartupNormalThemeButton');
      await expect(page.locator('#portalStartupPanel')).toHaveAttribute('data-theme-recovery', '');
      await expect(retry).toBeVisible();
      await expect(normally).toBeHidden();
      await expect(page.locator('#portalStartupReloadButton')).toBeHidden();
      await expect(memberPanel(page)).toBeHidden();
      await retry.click();
      if (cssFailures === 2) {
        await expect(normally).toBeVisible();
        await page.evaluate(() => window.portalStartup.showReload('起動監視のテスト'));
        await expect(normally).toBeVisible();
        await expect(page.locator('#portalStartupReloadButton')).toBeHidden();
        await normally.click();
      }
      await expect(memberPanel(page)).toBeVisible();
      expect(state.auth).toEqual([revisit ? 'check' : 'login']);
      expect(state.saves).toEqual([]);
      await openSettings(page, true);
      await expect(page.getByLabel('EVA', { exact: true })).toBeChecked();
      if (cssFailures === 1) {
        await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
      } else {
        await expect(page.locator('#portalThemeStatus')).toContainText('通常で表示');
        await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme', 'eva');
        await page.evaluate(() => isPortalAuthenticated({ forceVerify: true }));
        await expect(page.getByLabel('EVA', { exact: true })).toBeChecked();
        await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme', 'eva');
        expect(state.cssAttempts).toBe(2);
        expect(state.saves).toEqual([]);
        if (revisit) {
          await page.reload();
          await expect(memberPanel(page)).toBeVisible();
          await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
          expect(state.saves).toEqual([]);
        } else {
          await page.getByLabel('通常', { exact: true }).check();
          await page.locator('#portalThemeSave').click();
          await expect(page.getByText('画面テーマを保存しました')).toBeVisible();
          expect(state.saves).toEqual([{ theme: 'normal' }]);
        }
      }
    });
  }
}

for (const revisit of [false, true]) {
  test(`unavailable theme with revisit=${revisit} is editable after reauthentication`, async ({ page }) => {
    const state = await prepare(page, { theme: null, revisit });
    if (!revisit) await login(page);
    await openSettings(page);
    await expect(page.locator('#portalThemeForm input:checked')).toHaveCount(0);
    await expect(page.locator('#portalThemeSave')).toBeDisabled();
    expect(state.assets).toEqual([]);
    expect(state.auth).toHaveLength(1);
    state.theme = 'normal';
    await page.evaluate(() => isPortalAuthenticated({ forceVerify: true }));
    await expect(page.getByLabel('通常', { exact: true })).toBeChecked();
    await expect(page.locator('#portalThemeSave')).toBeEnabled();
  });
}

test('failed save retains the committed appearance and can be retried', async ({ page }) => {
  const state = await prepare(page, { revisit: true });
  await openSettings(page);
  state.failSave = true;
  await page.getByLabel('EVA', { exact: true }).check();
  await page.locator('#portalThemeSave').click();
  await expect(page.getByText('保存失敗テスト')).toBeVisible();
  await expect(page.getByLabel('EVA', { exact: true })).toBeChecked();
  await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme', 'eva');
  state.failSave = false;
  await page.locator('#portalThemeSave').click();
  await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
  await page.locator('.navbar-brand').click();
  await page.reload();
  await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
  await expect(page.locator('#portalStartupPanel')).toBeHidden();
  // Cached data can render before the background conditional request starts.
  await expect.poll(() => state.bootstraps).toEqual([undefined, '"bootstrap-fixture"']);
  expect(state.auth).toEqual(['check', 'check']);
});

test('a separate device uses the latest theme while revalidating its old bootstrap cache', async ({ page, browser }) => {
  const revalidationGate = gate();
  const initial = await prepare(page, {
    revisit: true,
    menuVisibility: { 'theme-settings': false },
    revalidationGate,
  });
  await expect(memberPanel(page)).toBeVisible();
  await expect(page.locator('#portalStartupPanel')).toBeHidden();
  await expect.poll(() => page.evaluate(async () =>
    (await window.portalRuntimeContext.dbCache.getEntry('/api/bootstrap-lite'))?.data?.menu_visibility
  )).toEqual({ 'theme-settings': false });
  expect(initial.assets).toEqual([]);

  const other = await browser.newContext();
  try {
    const writer = await other.newPage();
    const saved = await prepare(writer, { revisit: true, deviceId: 'theme-writer-browser' });
    await openSettings(writer, true);
    await writer.getByLabel('EVA', { exact: true }).check();
    await writer.locator('#portalThemeSave').click();
    await expect(themeRoot(writer)).toHaveAttribute('data-portal-theme', 'eva');
    initial.theme = saved.theme;
  } finally {
    await other.close();
  }

  const revalidated = page.waitForResponse((response) => response.url().endsWith('/api/bootstrap-lite'));
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect.poll(() => initial.bootstraps).toEqual([undefined, '"bootstrap-fixture"']);
    // The cached menu is already usable while the network response is held.
    await expect(page.locator('#portalStartupPanel')).toBeHidden();
    await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
    await expect(page.locator('#evaSidebar [data-home-tab="notification-settings"]')).toBeVisible();
    await expect(page.locator('#portalHomeMenu [data-home-tab="theme-settings"]')).toHaveCount(0);
  } finally {
    revalidationGate.release();
  }
  const response = await revalidated;
  expect(response.status()).toBe(304);
  await expect(page.locator('#portalStartupPanel')).toBeHidden();
  await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
  for (const container of ['portalHomeMenu', 'portalDrawerMenu']) {
    await expect(page.locator(`#${container} [data-home-tab="theme-settings"]`)).toHaveCount(0);
    await expect(page.locator(`#${container} [data-home-tab="notification-settings"]`)).toHaveCount(1);
  }
  expect(initial.auth).toEqual(['check', 'check']);
  expect(initial.bootstraps).toEqual([undefined, '"bootstrap-fixture"']);
  expect(initial.saves).toEqual([]);
});

test('EVA CSS timeout offers retry even when the fonts are ready', async ({ page }) => {
  const pending = gate();
  const state = await prepare(page, { theme: 'eva', revisit: true, cssGate: pending });
  try {
    await expect(page.locator('#portalStartupPanel')).toHaveAttribute('data-theme-recovery', '', { timeout: 10000 });
    await expect(page.locator('#portalStartupRetryButton')).toBeVisible();
    await expect(memberPanel(page)).toBeHidden();
  } finally {
    pending.release();
  }
  await page.locator('#portalStartupRetryButton').click();
  await expect(memberPanel(page)).toBeVisible();
  await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
  expect(state.cssAttempts).toBe(2);
  expect(state.auth).toEqual(['check']);
});

test('same-device login in a second tab clears the previous account theme', async ({ page, context }) => {
  const first = await prepare(page, { theme: 'eva' });
  const second = await context.newPage();
  try {
    await prepare(second, { memberId: 2 });
    await expect(second.locator('#portalLoginBtn')).toBeVisible();
    await login(page);
    await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
    first.memberId = 2;
    first.theme = null;
    await login(second);
    await expect(memberPanel(second)).toBeVisible();
    await expect.poll(() => first.auth).toEqual(['login', 'check']);
    await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme', 'eva');
    await openSettings(page);
    await expect(page.locator('#portalThemeForm input:checked')).toHaveCount(0);
    await expect(page.locator('#portalThemeSave')).toBeDisabled();
  } finally {
    await second.close();
  }
});

test('logout in another tab closes startup while EVA CSS is pending', async ({ page, context }) => {
  const pending = gate();
  const other = await context.newPage();
  try {
    await other.route('**/theme-logout-tab', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
    await other.goto('/theme-logout-tab');
    const state = await prepare(page, { theme: 'eva', revisit: true, cssGate: pending });
    const startup = page.locator('#portalStartupPanel');
    await expect.poll(() => state.cssAttempts).toBe(1);
    await expect(startup).toBeVisible();
    await expect(startup).not.toHaveAttribute('data-theme-recovery', '');

    // Removing the login flag in the other tab delivers a real storage event.
    await other.evaluate(() => localStorage.removeItem('kanadePortalAuthenticated'));
    await expect(startup).toBeHidden();
    await expect(page.locator('#portalLoginPanel')).toBeVisible();
    await expect(memberPanel(page)).toBeHidden();

    state.theme = 'normal';
    await login(page);
    await expect(memberPanel(page)).toBeVisible();
    await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme', 'eva');
  } finally {
    pending.release();
    await other.close();
  }
});

test('logout invalidates a previously displayed theme retry action', async ({ page }) => {
  const state = await prepare(page, { theme: 'eva', revisit: true, cssFailures: 1 });
  const retry = page.locator('#portalStartupRetryButton');
  await expect(page.locator('#portalStartupPanel')).toHaveAttribute('data-theme-recovery', '');
  await expect(retry).toBeVisible();
  const previousRetry = await retry.elementHandle();
  await page.evaluate(() => logoutPortal());
  await expect(page.locator('#portalLoginPanel')).toBeVisible();
  await expect(page.locator('#portalStartupPanel')).toBeHidden();
  await previousRetry.evaluate((button) => button.click());
  state.theme = 'normal';
  await login(page);
  await expect(memberPanel(page)).toBeVisible();
  await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme', 'eva');
  expect(state.cssAttempts).toBe(1);
  expect(state.saves).toEqual([]);
});
