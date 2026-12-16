const { test, expect } = require('@playwright/test');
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
    memberId: opts.memberId || 1,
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
    authenticated_at: generation, member_id: state.memberId, member_name: '団員テスト',
    member_part: 'Violin', permission: 'エキストラ', theme: state.theme,
  });
  await installPortalApiMocks(page);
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
    if (validator === '"bootstrap-fixture"') {
      await opts.revalidationGate?.promise;
      return route.fulfill({ status: 304 });
    }
    // The bootstrap API includes menu visibility, which renders the closed drawer.
    const menuVisibility = opts.menuVisibility ?? { 'notification-settings': true, 'theme-settings': true };
    await opts.bootstrapGate?.promise;
    return route.fulfill({
      json: { ...BOOTSTRAP_DATA, menu_visibility: menuVisibility },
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

async function login(page) {
  await page.fill('#portalNameInput', '団員テスト');
  await page.selectOption('#portalPartInput', { label: 'Violin' });
  await page.fill('#portalPasswordInput', 'dummy-pass');
  await page.click('#portalLoginBtn');
}

const memberPanel = (page) => page.locator('#memberPanel');
const themeRoot = (page) => page.locator('html');

async function openSettings(page, viaDrawer = false) {
  if (viaDrawer) await page.locator('#portalDrawerToggle').click();
  const container = viaDrawer ? 'portalDrawerMenu' : 'portalHomeMenu';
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
        const state = await prepare(page, { theme, revisit });
        if (!revisit) await login(page);
        await attendance;
        await expect(page.locator('#portalStartupPanel')).toBeHidden();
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

test('EVA home surfaces and primary button states use readable colors', async ({ page }) => {
  await prepare(page, { theme: 'eva', revisit: true });
  await expect(memberPanel(page)).toBeVisible();

  const panel = 'rgb(26, 18, 21)';
  const text = 'rgb(244, 232, 220)';
  const background = 'rgb(6, 4, 5)';
  const accent = 'rgb(240, 135, 36)';
  for (const selector of ['.portal-home-section', '.portal-countdown-card']) {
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
  expect(state.auth).toEqual(['check', 'check']);
  expect(state.bootstraps).toEqual([undefined, '"bootstrap-fixture"']);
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
    await expect(page.locator('#portalHomeMenu [data-home-tab="notification-settings"]')).toBeVisible();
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
