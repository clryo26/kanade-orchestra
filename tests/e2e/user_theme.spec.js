const { test, expect } = require('@playwright/test');
const { readFile, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { execFileSync, spawnSync } = require('node:child_process');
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

async function compareNormalScreenshots(page, before, after, includeDiff = false) {
  return page.evaluate(async ([beforePng, afterPng, includeDiff]) => {
    const decode = (png) => createImageBitmap(new Blob([
      Uint8Array.from(atob(png), (byte) => byte.charCodeAt(0)),
    ], { type: 'image/png' }));
    const [beforeImage, afterImage] = await Promise.all([decode(beforePng), decode(afterPng)]);
    try {
      const sameSize = beforeImage.width === afterImage.width && beforeImage.height === afterImage.height;
      if (!sameSize && !includeDiff) return { matches: false };
      const width = Math.max(beforeImage.width, afterImage.width);
      const height = Math.max(beforeImage.height, afterImage.height);

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(beforeImage, 0, 0);
      const beforePixels = context.getImageData(0, 0, width, height).data;
      context.clearRect(0, 0, width, height);
      context.drawImage(afterImage, 0, 0);
      const afterPixels = context.getImageData(0, 0, width, height).data;

      let changedPixels = 0;
      let maxDifference = 0;
      const diff = includeDiff ? context.createImageData(width, height) : null;
      for (let index = 0; index < beforePixels.length; index += 4) {
        const difference = Math.max(
          Math.abs(beforePixels[index] - afterPixels[index]),
          Math.abs(beforePixels[index + 1] - afterPixels[index + 1]),
          Math.abs(beforePixels[index + 2] - afterPixels[index + 2]),
        );
        maxDifference = Math.max(maxDifference, difference);
        if (difference > 0) changedPixels += 1;
        if (!includeDiff && (maxDifference > 2 || changedPixels > 100)) return { matches: false };
        if (diff) {
          const changed = difference > 0 || beforePixels[index + 3] !== afterPixels[index + 3];
          diff.data[index] = changed ? 255 : beforePixels[index] >> 2;
          diff.data[index + 1] = changed ? 0 : beforePixels[index + 1] >> 2;
          diff.data[index + 2] = changed ? 96 : beforePixels[index + 2] >> 2;
          diff.data[index + 3] = 255;
        }
      }
      const matches = sameSize && maxDifference <= 2 && changedPixels <= 100;
      if (matches || !diff) return { matches };
      context.putImageData(diff, 0, 0);
      return { matches, diff: canvas.toDataURL().split(',')[1] };
    } finally {
      beforeImage.close();
      afterImage.close();
    }
  }, [before.toString('base64'), after.toString('base64'), includeDiff]);
}

async function normalScreenshotsMatch(page, before, after) {
  return (await compareNormalScreenshots(page, before, after)).matches;
}

test('normal screenshot comparison enforces both RGB limits and both dimensions', async ({ page }) => {
  const png = async ({ width = 11, height = 10, count = 0, rgb = [2, -2, 1] } = {}) => {
    const encoded = await page.evaluate(({ width, height, count, rgb }) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      const pixels = context.createImageData(width, height);
      for (let pixel = 0; pixel < width * height; pixel += 1) {
        const color = rgb.map((delta) => 128 + (pixel < count ? delta : 0));
        pixels.data.set([...color, 255], pixel * 4);
      }
      context.putImageData(pixels, 0, 0);
      return canvas.toDataURL().split(',')[1];
    }, { width, height, count, rgb });
    return Buffer.from(encoded, 'base64');
  };
  const before = await png();
  for (const [label, options, matches] of [
    ['identical pixels', {}, true],
    ['100 pixels with differences in multiple channels', { count: 100 }, true],
    ['101 pixels with a difference of one', { count: 101, rgb: [0, 0, 1] }, false],
    ['red exceeds the limit', { count: 1, rgb: [3, 0, 0] }, false],
    ['green exceeds the limit', { count: 1, rgb: [0, -3, 0] }, false],
    ['blue exceeds the limit', { count: 1, rgb: [0, 0, 3] }, false],
    ['different width', { width: 10 }, false],
    ['different height', { height: 11 }, false],
  ]) {
    expect(await normalScreenshotsMatch(page, before, await png(options)), label).toBe(matches);
  }
});

function gate() {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
}

const themeFixtures = new WeakMap();

async function prepare(page, opts = {}) {
  const state = {
    theme: Object.hasOwn(opts, 'theme') ? opts.theme : 'normal',
    memberId: Object.hasOwn(opts, 'memberId') ? opts.memberId : 1, memberName: '団員テスト',
    assets: [], auth: [], saves: [], bootstraps: [], cssAttempts: 0, failSave: false,
    display: opts.metronomeDisplay || 'radar', displaySaves: [], generation,
  };
  themeFixtures.set(page, state);
  const apiRequests = [];
  const featureRequests = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/')) apiRequests.push(`${request.method()} ${path}`);
    if (path.startsWith('/api/') && !path.startsWith('/api/auth/')) {
      featureRequests.push(JSON.stringify([request.method(), request.url(), request.postData()]));
    }
  });
  state.apiRequests = apiRequests;
  state.featureRequests = featureRequests;
  const deviceId = opts.deviceId || 'theme-test-browser';
  const device = () => ({
    authenticated_at: state.generation, member_id: state.memberId, member_name: state.memberName,
    member_part: 'Violin', permission: opts.permission || 'エキストラ', theme: state.theme,
    ...(state.theme === 'eva' ? { metronome_display: state.display } : {}),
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
    expect(route.request().headers()['x-auth-generation']).toBe(state.generation);
    if (state.failSave) return route.fulfill({ status: 503, json: { detail: '保存失敗テスト' } });
    state.theme = state.saves.at(-1).theme;
    return route.fulfill({ json: { theme: state.theme, ...(state.theme === 'eva' ? { metronome_display: state.display } : {}) } });
  });
  await page.route('**/api/auth/theme/metronome-display', route => {
    expect(route.request().method()).toBe('PUT');
    expect(route.request().headers()['x-auth-generation']).toBe(state.generation);
    state.displaySaves.push(route.request().postDataJSON());
    if (state.failDisplay) return route.fulfill({ status: 503, json: { detail: '保存失敗' } });
    state.display = state.displaySaves.at(-1).metronome_display;
    return route.fulfill({ json: { theme: 'eva', metronome_display: state.display } });
  });
  await page.route('**/static/css/eva_theme.css?*', async (route) => {
    state.assets.push('css');
    const attempt = ++state.cssAttempts;
    await opts.cssGate?.promise;
    if (attempt <= (opts.cssFailures || 0)) return route.abort();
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

async function expectAttendanceAlert(attendance, label, tone, time) {
  const alert = attendance.locator('.eva-attendance-alert');
  const heading = attendance.locator(':scope > .eva-practice-label');
  const note = attendance.locator(':scope > .eva-attendance-note');
  await expect(heading).toBeVisible();
  await expect(heading.locator('span')).toHaveText(['STATUS', '作戦参加予定']);
  await expect(alert).toHaveAccessibleName(label);
  await expect(alert.getByRole('heading', { name: label, exact: true })).toBeVisible();
  await expect(alert.getByText('ATTENDANCE STATUS', { exact: true })).toBeVisible();
  await expect(alert).toHaveAttribute('data-tone', tone);
  const color = {
    nominal: 'rgb(94, 227, 155)', warning: 'rgb(240, 135, 36)', emergency: 'rgb(227, 28, 24)',
  }[tone];
  for (const edge of ['top', 'right', 'bottom', 'left']) {
    await expect(alert).toHaveCSS('border-' + edge + '-width', '2px');
    await expect(alert).toHaveCSS('border-' + edge + '-style', 'solid');
    await expect(alert).toHaveCSS('border-' + edge + '-color', color);
  }
  const band = alert.locator('.eva-attendance-band');
  await expect(band).toHaveAttribute('aria-hidden', 'true');
  await expect(band).toHaveCSS('background-color', color);
  await expect(note).toBeVisible();
  await expect(attendance.locator('time')).toHaveCount(time ? 1 : 0);
  if (time) {
    await expect(note).toHaveText(label + '予定時刻 ' + time);
    await expect(note.locator('time')).toBeVisible();
    await expect(note.locator('time')).toHaveText(time);
  } else {
    await expect(note).toHaveText(label === '未登録'
      ? '出欠を登録してください' : label + 'で登録されています。');
  }
}

for (const [status, label, tone] of [
  ['present', '出席', 'nominal'], ['absent', '欠席', 'warning'], ['unknown', '欠席', 'warning'],
  ['late', '遅刻', 'warning'], ['leave_early', '早退', 'warning'],
]) {
  test('EVA attendance alert without a planned time for ' + status, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.clock.setFixedTime(new Date(fixedToday));
    const schedule = { ...BOOTSTRAP_DATA.schedules[0], date: '2026-12-16' };
    const response = { schedule_id: schedule.id, member_id: 1, status };
    await prepare(page, {
      theme: 'eva',
      businessData: { ...BOOTSTRAP_DATA, schedules: [schedule], extras: { ...BOOTSTRAP_DATA.extras, absences: [response] } },
    });
    await page.route('**/api/schedules', route => route.fulfill({ json: [schedule] }));
    await page.route('**/api/extra/absences', route => route.fulfill({ json: [response] }));
    await login(page);
    const attendance = page.locator('#evaAttendance');
    await expectAttendanceAlert(attendance, label, tone);
    await expect(attendance).toHaveAttribute('aria-live', 'polite');
    await expect(attendance).toHaveAttribute('aria-atomic', 'true');
    const alert = attendance.locator('.eva-attendance-alert');
    await expect(alert.locator('.eva-attendance-band')).toHaveCSS('background-image', 'none');
    expect(await alert.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
    expect(await alert.evaluate(element => {
      renderEvaHomeData();
      return document.querySelector('#evaAttendance .eva-attendance-alert') === element;
    })).toBe(true);
    const plannedTime = ['late', 'leave_early'].includes(status) ? '25:00:00' : '09:30:00';
    await page.evaluate(responseWithTime => {
      appState.absences = [responseWithTime];
      renderEvaHomeData();
    }, { ...response, planned_time: plannedTime });
    await expectAttendanceAlert(attendance, label, tone);
  });
}

test('EVA unregistered attendance animates only its red glow', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.setFixedTime(new Date(fixedToday));
  const schedule = { ...BOOTSTRAP_DATA.schedules[0], date: '2026-12-16' };
  await prepare(page, {
    theme: 'eva',
    businessData: { ...BOOTSTRAP_DATA, schedules: [schedule], extras: { ...BOOTSTRAP_DATA.extras, absences: [] } },
  });
  await page.route('**/api/schedules', route => route.fulfill({ json: [schedule] }));
  await page.route('**/api/extra/absences', route => route.fulfill({ json: [] }));
  await login(page);
  const attendance = page.locator('#evaAttendance');
  await expectAttendanceAlert(attendance, '未登録', 'emergency');
  const alert = attendance.locator('.eva-attendance-alert');
  const band = alert.locator('.eva-attendance-band');
  await expect(band).toHaveCSS('background-image', /repeating-linear-gradient.*rgb\(227, 28, 24\)/);
  await expect(alert).toHaveCSS('animation-duration', '1s');
  await expect(alert).toHaveCSS('animation-iteration-count', 'infinite');
  const motion = await alert.evaluate(element => element.getAnimations({ subtree: true }).map(animation => {
    const { effect } = animation;
    const frames = effect.getKeyframes();
    animation.pause();
    animation.currentTime = 0;
    const initialShadow = getComputedStyle(element).boxShadow;
    animation.currentTime = 500;
    const dimmedShadow = getComputedStyle(element).boxShadow;
    animation.play();
    return {
      onAlert: effect.target === element,
      properties: [...new Set(frames.flatMap(frame => Object.keys(frame)))]
        .filter(key => !['offset', 'computedOffset', 'easing', 'composite'].includes(key)),
      changesGlow: initialShadow !== 'none' && initialShadow !== dimmedShadow,
    };
  }));
  expect(motion).toEqual([{ onAlert: true, properties: ['boxShadow'], changesGlow: true }]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(alert).toHaveCSS('animation-name', 'none');
  await expect(alert).toHaveCSS('box-shadow', /rgba?\(227, 28, 24/);
  await expect(band).toHaveCSS('background-image', /repeating-linear-gradient/);
  await expectAttendanceAlert(attendance, '未登録', 'emergency');
  expect(await alert.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(alert).toHaveCSS('animation-duration', '1s');
});

test('EVA attendance for a legacy account matches only a response without a member ID', async ({ page }) => {
  await page.clock.setFixedTime(new Date(fixedToday));
  const schedule = { ...BOOTSTRAP_DATA.schedules[0], date: '2026-12-16' };
  const name = '団員テスト';
  const responses = [
    { schedule_id: schedule.id, name, member_id: 2, status: 'absent' },
    { schedule_id: schedule.id, name, status: 'leave_early', planned_time: '15:05:00' },
  ];
  await prepare(page, {
    theme: 'eva', memberId: null,
    businessData: { ...BOOTSTRAP_DATA, schedules: [schedule], extras: { ...BOOTSTRAP_DATA.extras, absences: responses } },
  });
  await page.route('**/api/schedules', route => route.fulfill({ json: [schedule] }));
  await page.route('**/api/extra/absences', route => route.fulfill({ json: responses }));
  await login(page, name);
  await expectAttendanceAlert(page.locator('#evaAttendance'), '早退', 'warning', '15:05');
  expect(await page.evaluate(() => [appState.currentUserMemberId, currentUserMemberName()])).toEqual([null, name]);
});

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

const startupBaseline = 'd62c33f00c17beed1fce3bd9c60e8cde42b09cdf';

function startupBaselineAssets() {
  const hasBaseline = () => spawnSync('git', ['cat-file', '-e', `${startupBaseline}^{commit}`]).status === 0;
  if (!hasBaseline()) {
    // CI checks out only the current commit. Fetch the pinned baseline without moving a branch.
    const fetch = spawnSync('git', [
      'fetch', '--no-tags', '--depth=1', '--no-write-fetch-head', 'origin', startupBaseline,
    ], { timeout: 15000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    if (!hasBaseline()) {
      const failure = fetch.error?.code || `exit ${fetch.status}`;
      throw new Error(`Cannot compare startup APIs: baseline ${startupBaseline} is unavailable after fetching origin (${failure})`);
    }
  }
  // Use the original document and changed static assets without a second server.
  const paths = execFileSync('git', [
    'diff', '--no-renames', '--diff-filter=DM', '--name-only', '-z',
    startupBaseline, '--', 'src/index.html', 'src/static',
  ], { encoding: 'utf8' }).split('\0').filter(Boolean);
  return new Map(paths.map(path => [path, execFileSync('git', ['show', startupBaseline + ':' + path])]));
}

for (const revisit of [false, true]) {
  test(`normal and EVA preserve startup APIs with revisit=${revisit}`, async ({ browser }, testInfo) => {
    test.setTimeout(90000);
    const expectBeforeRelease = expect.configure({ soft: true });
    const requests = {};
    const startupRequests = {};
    const featureRequests = {};
    const startupFeatures = {};
    const attendanceRequests = {};
    const baseline = startupBaselineAssets();
    const extras = { ...BOOTSTRAP_DATA.extras };
    // These arrays satisfy the EVA home at bootstrap, so the shared attendance
    // reminder starts both follow-up requests in the same order for every variant.
    expect(Array.isArray(BOOTSTRAP_DATA.schedules)).toBe(true);
    expect(Array.isArray(extras.absences)).toBe(true);
    delete extras.castings;
    // An omitted theme reproduces the authentication payload before theme support.
    const variants = [['baseline', 'normal'], ['legacy', undefined], ['normal', 'normal'], ['eva', 'eva']];
    for (const [label, theme] of variants) {
      const context = await browser.newContext();
      const timeline = [];
      const bootstrapGate = gate();
      let phase = 'before bootstrap request';
      try {
        const page = await context.newPage();
        await page.clock.setFixedTime(new Date('2026-08-01T03:00:00Z'));
        if (label === 'baseline') {
          await page.route(url => baseline.has(url.pathname === '/' ? 'src/index.html' : 'src' + url.pathname), route => {
            const path = new URL(route.request().url()).pathname;
            const source = path === '/' ? 'src/index.html' : 'src' + path;
            const type = { html: 'text/html', js: 'text/javascript', css: 'text/css' }[source.split('.').at(-1)];
            return route.fulfill({ body: baseline.get(source), contentType: type });
          });
        }
        page.on('request', (request) => {
          const { pathname } = new URL(request.url());
          if (pathname === '/api/bootstrap-lite' && phase === 'before bootstrap request') phase = 'bootstrap held';
          if (pathname.startsWith('/api/') || pathname === '/static/js/modules/notices.js') {
            const event = { phase, request: `${request.method()} ${pathname}` };
            if (pathname === '/api/notices' && request.method() === 'GET') {
              event.url = request.url();
              event.body = request.postData();
            }
            timeline.push(event);
          }
        });
        page.on('response', (response) => {
          const { pathname } = new URL(response.url());
          if (['/api/bootstrap-lite', '/api/notices', '/static/js/modules/notices.js'].includes(pathname)) {
            timeline.push({ phase, response: pathname, status: response.status() });
          }
        });
        // Include the existing attendance fetch scheduled after the first paint.
        const attendance = page.waitForResponse((response) =>
          new URL(response.url()).pathname === '/api/extra/absences');
        const state = await prepare(page, {
          theme, revisit, notices: [], bootstrapGate, businessData: { ...BOOTSTRAP_DATA, extras },
          castings: async route => {
            expect(await page.locator('#portalStartupPanel').isHidden()).toBe(true);
            expect(await page.locator('#evaDashboard').isVisible()).toBe(true);
            return route.fulfill({ json: [] });
          },
        });
        try {
          if (!revisit) await login(page);
          await expect.poll(() => state.bootstraps.length).toBe(1);
          await expect.poll(() => state.apiRequests.filter(request => request === 'GET /api/bootstrap-lite'))
            .toEqual(['GET /api/bootstrap-lite']);
          if (revisit) await expect(page.locator('#portalStartupPanel')).toBeVisible();
          // The notice script is asynchronous. A bootstrap route hit alone
          // does not mean the notices hook has installed or sent its request.
          await expectBeforeRelease.poll(() => page.evaluate(() => window.__KANADE_PORTAL_NOTICES_MODULE_LOADED__ === true))
            .toBe(true);
          const noticesReady = await page.evaluate(() => window.__KANADE_PORTAL_NOTICES_MODULE_LOADED__ === true);
          timeline.push({ phase, noticesReady });
          await expectBeforeRelease.poll(() => state.apiRequests.filter(request => request === 'GET /api/notices'), {
            message: label + ' must issue the notice GET while bootstrap-lite is held',
          }).toEqual(['GET /api/notices']);
          expect(timeline.filter(entry => entry.response === '/api/bootstrap-lite')).toEqual([]);
          startupRequests[label] = state.apiRequests.slice();
          startupFeatures[label] = state.featureRequests.slice();
          expect(state.apiRequests.filter(request => request === 'GET /api/extra/castings')).toEqual([]);
        } finally {
          phase = 'bootstrap released';
          timeline.push({ phase, milestone: 'release bootstrap-lite' });
          bootstrapGate.release();
        }
        await attendance;
        await expect(page.locator('#portalStartupPanel')).toBeHidden();
        timeline.push({ phase, milestone: 'startup panel hidden' });
        await expect(page.locator('#portalHomeAnnouncements')).toContainText('お知らせはまだありません');
        timeline.push({ phase, milestone: 'empty notices rendered' });
        await expect.poll(() => page.evaluate(() => ({
          absences: isDeferredPortalDataLoaded('absences'),
          schedules: isDeferredPortalDataLoaded('schedules'),
        }))).toEqual({ absences: true, schedules: true });
        attendanceRequests[label] = timeline.filter(entry =>
          ['GET /api/extra/absences', 'GET /api/schedules'].includes(entry.request));
        expect(attendanceRequests[label].filter(entry => entry.request === 'GET /api/extra/absences'))
          .toHaveLength(1);
        if (theme === 'eva') {
          await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
          await expect(page.locator('#evaParticipantCount')).toHaveText('未設定');
        }
        else expect(state.assets).toEqual([]);
        expect(state.auth).toEqual([revisit ? 'check' : 'login']);
        expect(state.bootstraps).toHaveLength(1);
        expect(state.saves).toEqual([]);
        expect(state.apiRequests.filter((request) => request.endsWith(' /api/auth/theme'))).toEqual([]);
        expect(state.featureRequests.filter(entry => new URL(JSON.parse(entry)[1]).pathname === '/api/notices'))
          .toEqual([JSON.stringify(['GET', new URL('/api/notices', page.url()).href, null])]);
        requests[label] = state.apiRequests.filter(entry => entry !== 'GET /api/extra/castings');
        expect(state.apiRequests.filter(entry => entry === 'GET /api/extra/castings'))
          .toEqual(theme === 'eva' ? ['GET /api/extra/castings'] : []);
        featureRequests[label] = state.featureRequests.filter(entry =>
          new URL(JSON.parse(entry)[1]).pathname !== '/api/extra/castings');
      } finally {
        bootstrapGate.release();
        await context.close();
        const path = testInfo.outputPath(label + '-startup-timeline.json');
        await writeFile(path, JSON.stringify({ revisit, retry: testInfo.retry, timeline }, null, 2));
        await testInfo.attach(label + '-startup-timeline', {
          path, contentType: 'application/json',
        });
      }
    }
    expect(startupRequests.normal).toEqual(startupRequests.legacy);
    expect(startupRequests.eva).toEqual(startupRequests.legacy);
    expect(startupFeatures.normal).toEqual(startupFeatures.legacy);
    expect(startupFeatures.eva).toEqual(startupFeatures.legacy);
    expect(requests.normal).toEqual(requests.legacy);
    expect(requests.eva).toEqual(requests.legacy);
    expect(featureRequests.normal).toEqual(featureRequests.legacy);
    expect(featureRequests.eva).toEqual(featureRequests.legacy);
    for (const label of ['normal', 'eva']) {
      expect(startupRequests[label], `${label} API order while bootstrap is held`).toEqual(startupRequests.baseline);
      expect(startupFeatures[label], `${label} feature requests while bootstrap is held`).toEqual(startupFeatures.baseline);
      expect(requests[label], `${label} API order through startup`).toEqual(requests.baseline);
      expect(featureRequests[label], `${label} feature requests through startup`).toEqual(featureRequests.baseline);
      expect(attendanceRequests[label], `${label} attendance requests by phase and order`)
        .toEqual(attendanceRequests.baseline);
    }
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
            await expect(warning.getByRole('button', { name: '支払状況', exact: true }))
              .toHaveCSS('font-family', /Mincho/);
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
          ? page.locator('#evaSidebar [data-drawer-action="reload"]')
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
          await page.locator('#portalDrawerToggle').click();
          await page.locator('#portalDrawerMenu [data-drawer-action="reload"]').click();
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

const upcomingPaymentData = {
  ...paymentData,
  performances: [...paymentData.performances, {
    ...paymentData.performances[0], id: 99, date: '2026-12-20', start_time: '14:00', title: '次回作戦',
  }],
};

test('EVA discards a casting response that was pending before the account changed', async ({ page }) => {
  await page.clock.setFixedTime(new Date(fixedToday));
  const oldCasting = gate();
  const state = await prepare(page, {
    theme: 'eva', businessData: upcomingPaymentData, notices: [],
    castings: async (route, current) => {
      if (current.memberId === 2) return route.fulfill({ json: [] });
      await oldCasting.promise;
      return route.fulfill({ json: [{ performance_id: 99, members: [{ member_id: 1 }] }] });
    },
  });
  const participants = page.locator('#evaParticipantCount');
  try {
    await login(page);
    await expect(participants).toHaveText('取得中');
    await expect(page.locator('#evaCountdown .eva-segments')).toBeVisible();
    await expect.poll(() => state.apiRequests.filter(request => request === 'GET /api/extra/castings')).toHaveLength(1);
    const oldLoad = await page.evaluateHandle(() => ({ promise: appState.evaHomeDataView.loads.get('castings').promise }));
    await page.locator('#evaSidebar [data-drawer-action="logout"]').click();
    await expect(page.locator('#evaDashboard')).toHaveCount(0);
    expect(await page.evaluate(() => evaHomeTimer)).toBeUndefined();
    state.memberId = 2;
    state.memberName = '別団員';
    await login(page, '別団員');
    await expect(participants).toHaveText('未設定');
    oldCasting.release();
    await oldLoad.evaluate(async ({ promise }) => { await promise.catch(() => {}); });
    await oldLoad.dispose();
    await expect(participants).toHaveText('未設定');
    expect(await page.evaluate(() => appState.castings)).toEqual([]);
    expect(state.apiRequests.filter(request => request === 'GET /api/extra/castings')).toHaveLength(2);
  } finally {
    oldCasting.release();
  }
});

test('normal startup skips castings when payment is hidden', async ({ page }) => {
  await page.clock.setFixedTime(new Date(fixedToday));
  const state = await prepare(page, {
    permission: '一般', businessData: upcomingPaymentData, notices: [], menuVisibility: { 'member-payment': false },
  });
  await login(page);
  await expect.poll(() => page.evaluate(() => isDeferredPortalDataLoaded('absences'))).toBe(true);
  expect(state.apiRequests.filter(request => request === 'GET /api/extra/castings')).toEqual([]);
});

for (const visible of [false, true]) {
  test(`failed casting request keeps the EVA payment state safe (visible=${visible})`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(fixedToday));
    let casts = 0;
    await prepare(page, {
      theme: 'eva', permission: '一般', businessData: upcomingPaymentData, notices: [],
      menuVisibility: { 'member-payment': visible },
      castings: async (route) => {
        casts++;
        expect(await page.locator('#portalStartupPanel').isHidden()).toBe(true);
        expect(await page.locator('#evaDashboard').isVisible()).toBe(true);
        return route.fulfill({ status: 403, json: { detail: 'fixture' } });
      },
    });
    await login(page);
    await expect(page.locator('#evaNoticeCount')).toHaveText('0件');
    await expect.poll(() => page.evaluate(() => isDeferredPortalDataLoaded('absences'))).toBe(true);
    await expect(page.locator('#evaParticipantCount')).toHaveText('取得できません');
    expect(casts).toBe(1);
    if (visible) {
      await expect(page.locator('#toastArea')).toContainText('一部データの読込に失敗しました: castings');
      await expect(page.locator('#evaPaymentValue')).toHaveText('判定待ち');
    } else {
      await expect(page.locator('#evaPaymentStatus')).toBeHidden();
      await expect(page.locator('#evaSidebar [data-home-tab="member-payment"]')).toHaveCount(0);
    }
    await expect(page.locator('#evaPaymentWarning')).toBeHidden();
  });
}

test('EVA shows the earliest JST practice and updates attendance independently of castings', async ({ page }) => {
  await page.clock.setFixedTime(new Date(fixedToday));
  const pendingCasting = gate();
  const pendingAbsences = gate();
  const data = { ...upcomingPaymentData, extras: { ...upcomingPaymentData.extras } };
  const memberName = BOOTSTRAP_DATA.members[0].name;
  delete data.extras.absences;
  delete data.schedules;
  const schedules = [
    { id: 10, date: '2026-12-16', venue: '時刻未定の会場' },
    { id: 20, date: '2026-12-16', start_time: '11:00', end_time: '12:30', venue: '後の合奏' },
    { id: 30, date: '2026-12-16', time: '9:00-10:30', venue: '指揮者練習の会場' },
    { id: 31, date: '2026-12-16', start_time: '09:00', venue: '同時刻の別会場' },
    { id: 40, date: '2026-12-17', start_time: '08:00', venue: '翌日の本番', is_main_performance: true },
    { id: 50, date: '2026-12-15', start_time: '09:00', venue: '昨日の合奏' },
  ];
  const absences = [
    { id: 1, schedule_id: 30, member_id: 2, name: memberName, status: 'absent' },
    { id: 2, schedule_id: 30, member_id: '1', name: memberName, status: 'late', planned_time: '09:30:00' },
    // A legacy response with the same name must not match this ID-bearing account.
    { id: 3, schedule_id: 40, name: memberName, status: 'present' },
  ];
  let casts = 0;
  const demoCasting = [{ performance_id: 99, members: [{ member_id: 1 }] }];
  const state = await prepare(page, {
    theme: 'eva', businessData: data, notices: [],
    castings: async route => {
      if (++casts > 1) return route.fulfill({ json: demoCasting });
      await pendingCasting.promise;
      return route.fulfill({ status: 403, json: { detail: 'fixture' } });
    },
  });
  await page.route('**/api/schedules', route => route.fulfill({ json: schedules }));
  await page.route('**/api/extra/absences', async route => {
    await pendingAbsences.promise;
    await route.fulfill({ json: absences });
  });
  const attendance = page.locator('#evaAttendance');
  try {
    await login(page);
    await expect(page.locator('#evaParticipantCount')).toHaveText('取得中');
    await expect(page.locator('#evaPracticeDetails .eva-practice-value-text')).toHaveText([
      '2026/12/16（水）', '09:00 - 10:30', '指揮者練習の会場',
    ]);
    await expect(page.locator('#evaPracticeDetails')).not.toContainText('時刻未定の会場');
    await expect(attendance).toHaveText('作戦参加予定: 取得中');
    await expect(attendance.locator('.eva-attendance-alert')).toHaveCount(0);
    pendingAbsences.release();
    await expectAttendanceAlert(attendance, '遅刻', 'warning', '09:30');
    expect(await page.evaluate(() => [String(appState.currentUserMemberId), currentUserMemberName()]))
      .toEqual(['1', memberName]);
    const reminder = page.getByRole('dialog', { name: '出欠登録のお願い' });
    await reminder.getByRole('button', { name: '閉じる' }).click();
    const collectionCalls = ['GET /api/extra/absences', 'GET /api/extra/castings', 'GET /api/schedules'];
    expect(state.apiRequests.filter(request => collectionCalls.includes(request)).sort()).toEqual(collectionCalls);
    await page.clock.setFixedTime(new Date('2026-12-16T15:00:00Z'));
    await page.evaluate(() => renderPortalHome());
    await expect(page.locator('#evaPracticeDetails')).toContainText('翌日の本番');
    await expectAttendanceAlert(attendance, '未登録', 'emergency');

    // Advancing past the last practice must clear the cached markup and key.
    await page.clock.setFixedTime(new Date('2026-12-17T15:00:00Z'));
    await page.evaluate(() => renderEvaHomeData());
    await expect(page.locator('#evaPracticeDetails')).toHaveText('予定なし');
    await expect(attendance).toHaveJSProperty('hidden', true);
    await expect(attendance).toBeEmpty();
    await expect(attendance).not.toHaveAttribute('data-eva-attendance-key');
    await page.clock.setFixedTime(new Date('2026-12-16T15:00:00Z'));
    await page.evaluate(() => renderEvaHomeData());
    await expectAttendanceAlert(attendance, '未登録', 'emergency');
    expect(state.apiRequests.filter(request => collectionCalls.includes(request)).sort()).toEqual(collectionCalls);
  } finally {
    pendingAbsences.release();
    pendingCasting.release();
  }
  await expect(page.locator('#evaParticipantCount')).toHaveText('取得できません');
  await expect(page.locator('#evaShortcuts').getByRole('button', { name: '練習予定' })).toBeEnabled();
  await page.locator('#evaSidebar [data-home-tab="member-schedule"]').click();
  await expect(page.locator('#memberScheduleTab')).toBeVisible();
  await page.locator('.navbar-brand').click();
  await expect(page.locator('#evaParticipantCount')).toHaveText('1名');
  expect(casts).toBe(2);
});

test('EVA keeps the practice and participant count visible when attendance fails', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(fixedToday));
  const schedule = { ...BOOTSTRAP_DATA.schedules[0], date: '2026-12-16', venue: '出欠取得失敗時の練習会場' };
  const extras = { ...upcomingPaymentData.extras };
  delete extras.absences;
  const state = await prepare(page, {
    theme: 'eva', notices: [],
    businessData: { ...upcomingPaymentData, extras, schedules: [schedule] },
    castings: route => route.fulfill({ json: [{ performance_id: 99, members: [{ member_id: 1 }] }] }),
  });
  await page.route('**/api/schedules', route => route.fulfill({ json: [schedule] }));
  await page.route('**/api/extra/absences', route => route.fulfill({ status: 403, json: { detail: 'fixture' } }));
  await login(page);
  await expect(page.locator('#evaAttendance')).toHaveText('作戦参加予定: 取得できません');
  await expect(page.locator('#evaAttendance .eva-attendance-alert')).toHaveCount(0);
  await expect(page.locator('#evaPracticeDetails')).toContainText(schedule.venue);
  await expect(page.locator('#evaParticipantCount')).toHaveText('1名');
  await expect(page.locator('#evaCountdown .eva-segments')).toBeVisible();
  expect(state.apiRequests.filter(request => request === 'GET /api/extra/absences')).toHaveLength(1);
  await openCoverageMenu(page, '次回演奏会', 1440);
  await expect(page.locator('#memberPerformanceTab')).toBeVisible();
});

test('EVA home retries a pending schedule after bootstrap-lite advances the generation', async ({ page }) => {
  await page.clock.setFixedTime(new Date(fixedToday));
  const oldSchedules = gate();
  const newSchedules = gate();
  const { schedules: [fixture], ...data } = BOOTSTRAP_DATA;
  const schedule = { ...fixture, date: '2026-12-16', venue: '再取得後の練習会場' };
  const retiredSchedule = { ...schedule, venue: '更新前の練習会場' };
  const state = await prepare(page, {
    theme: 'eva', notices: [], businessData: { ...data, extras: { ...data.extras, absences: [] } },
  });
  let schedulesRequests = 0;
  await page.route('**/api/schedules', async (route) => {
    const first = ++schedulesRequests === 1;
    await (first ? oldSchedules : newSchedules).promise;
    await route.fulfill({ json: [first ? retiredSchedule : schedule] });
  });
  const practice = page.locator('#evaPracticeDetails');
  const attendance = page.locator('#evaAttendance');
  try {
    await login(page);
    await expect(page.locator('#portalStartupPanel')).toBeHidden();
    await expect(practice).toHaveText('取得中');
    await expect(attendance).toHaveJSProperty('hidden', true);
    await expect(attendance.locator('.eva-attendance-alert')).toHaveCount(0);
    await expect.poll(() => schedulesRequests).toBe(1);

    // Apply the lite response without the manual refresh handler's home reset.
    const generationBefore = await page.evaluate(() => currentDeferredPortalDataGeneration());
    await page.evaluate(() => loadEssentialData({ forceRevalidate: true }));
    expect(state.bootstraps).toHaveLength(2);
    expect(await page.evaluate(() => currentDeferredPortalDataGeneration())).toBeGreaterThan(generationBefore);
    expect(schedulesRequests).toBe(1);

    oldSchedules.release();
    await expect.poll(() => schedulesRequests).toBe(2);
    await expect(practice).toHaveText('取得中');
    await expect(attendance).toHaveJSProperty('hidden', true);
    newSchedules.release();
    await expect(practice).toContainText(schedule.venue);
    await expect(practice).not.toContainText(retiredSchedule.venue);
    await expectAttendanceAlert(attendance, '未登録', 'emergency');
    expect(await page.evaluate(() => appState.schedules.map(item => item.venue))).toEqual([schedule.venue]);
    expect(schedulesRequests).toBe(2);
  } finally {
    oldSchedules.release();
    newSchedules.release();
  }
});

test('EVA attendance keeps the four choices and reflects a registration and an edit on home', async ({ page }) => {
  await page.clock.setFixedTime(new Date(fixedToday));
  const schedule = { ...BOOTSTRAP_DATA.schedules[0], date: '2026-12-16' };
  const ownResponse = {
    name: BOOTSTRAP_DATA.members[0].name, member_id: 1, schedule_id: String(schedule.id), schedule_date: schedule.date,
  };
  const writes = [];
  let absences = [];
  const followup = gate();
  let followupRequested = false;
  await page.route('**/static/js/modules/attendance_followup.js?*', async route => {
    followupRequested = true;
    await followup.promise;
    await route.continue();
  });
  await prepare(page, {
    theme: 'eva', permission: '一般', notices: [],
    businessData: { ...BOOTSTRAP_DATA, schedules: [schedule] },
  });
  await page.route('**/api/schedules', (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({ json: [schedule] });
  });
  await page.route('**/api/extra/absences', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: absences });
    const body = route.request().postDataJSON();
    writes.push({ method: route.request().method(), body });
    absences = [{ id: 11, ...body }];
    return route.fulfill({ json: absences[0] });
  });
  await page.route('**/api/extra/absences/11', (route) => {
    const body = route.request().postDataJSON();
    writes.push({ method: route.request().method(), body });
    absences = [{ id: 11, ...body }];
    return route.fulfill({ json: absences[0] });
  });
  const attendance = page.locator('#evaAttendance');
  const scheduleTab = page.locator('#memberScheduleTab');
  const card = scheduleTab.locator('#memberSchedInfo .schedule-card').filter({
    has: page.locator(`[data-google-calendar="${schedule.id}"]`),
  });
  const form = card.locator(`[data-attendance-form][data-attendance-schedule-id="${schedule.id}"]`);
  const time = form.locator('[data-attendance-time]');
  const save = form.locator('[data-attendance-save]');
  const radio = (name) => form.getByRole('radio', { name, exact: true });
  const expectRadioLayout = async () => {
    const radios = form.getByRole('radio');
    await expect(radios).toHaveCount(4);
    expect(await radios.evaluateAll(inputs => inputs.map(input => input.value)))
      .toEqual(['present', 'absent', 'late', 'leave_early']);
    await radio('出席').check();
    for (const name of ['出席', '欠席', '遅刻', '早退']) {
      await expect(radio(name)).toHaveCSS('border-radius', '0px');
      await expect(radio(name)).toHaveCSS('border-top-style', 'solid');
    }
    await expect(radio('出席')).toHaveCSS('background-image', /radial-gradient/);
    const positions = await radios.evaluateAll(inputs => inputs.map(input => input.getBoundingClientRect().top));
    expect(positions).toEqual([...new Set(positions)].sort((a, b) => a - b));
  };
  try {
    await login(page);
    await expectAttendanceAlert(attendance, '未登録', 'emergency');
    await openCoverageMenu(page, '練習予定', 1440);
    await expect(scheduleTab).toBeVisible();
    await expect.poll(() => page.evaluate(() => isDeferredPortalDataLoaded('schedules'))).toBe(true);
    await expect(card).toBeVisible();
    await expect(form).toBeVisible();
    await expect.poll(() => followupRequested).toBe(true);
    await expect(form.locator('[data-attendance-status-grid]')).toBeVisible();
    await expectRadioLayout();
  } finally {
    followup.release();
  }
  await expect(form.locator('.attendance-status-layout')).toBeVisible();
  const reminder = page.getByRole('dialog', { name: '出欠登録のお願い' });
  await expect(reminder).toBeVisible();
  await reminder.getByRole('button', { name: '閉じる' }).click();
  await expect(reminder).toBeHidden();
  await expectRadioLayout();
  await radio('出席').press('ArrowDown');
  await expect(radio('欠席')).toBeChecked();
  await radio('欠席').press('ArrowDown');
  await expect(radio('遅刻')).toBeChecked();
  await expect(time).toBeVisible();
  await expect(save).toHaveText('登録');
  await save.click();
  await expect(page.locator('#toastArea')).toContainText('予定時刻を入力してください');
  expect(writes).toEqual([]);
  await time.fill('14:00');
  await radio('出席').check();
  await expect(time).toBeHidden();
  await expect(time).toHaveValue('');
  await radio('遅刻').check();
  await time.fill('14:00');
  await save.click();
  await expect(save).toHaveText('変更');
  await page.locator('.navbar-brand').click();
  await expectAttendanceAlert(attendance, '遅刻', 'warning', '14:00');

  await openCoverageMenu(page, '練習予定', 1440);
  await expect(radio('遅刻')).toBeChecked();
  await expect(time).toHaveValue('14:00');
  await radio('早退').check();
  await time.fill('15:00');
  await radio('欠席').check();
  await expect(time).toBeHidden();
  await expect(time).toHaveValue('');
  await radio('早退').check();
  await expect(time).toBeVisible();
  const missingTime = page.locator('#toastArea').getByText('予定時刻を入力してください', { exact: true });
  await save.click();
  await expect(missingTime.last()).toBeVisible();
  expect(writes).toHaveLength(1);
  await time.fill('15:00');
  await save.click();
  await expect(page.locator('#toastArea').getByText('出欠を登録しました', { exact: true }).last()).toBeVisible();
  await page.locator('.navbar-brand').click();
  await expectAttendanceAlert(attendance, '早退', 'warning', '15:00');
  expect(writes).toEqual([
    { method: 'POST', body: { ...ownResponse, status: 'late', planned_time: '14:00' } },
    { method: 'PUT', body: { ...ownResponse, status: 'leave_early', planned_time: '15:00' } },
  ]);
});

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
  await expect(countdown.getByRole('img')).toHaveAttribute('aria-label', '365日 5時間 20分 0秒');
  await expect(countdown.locator('.eva-segments > g:has(path)')).toHaveCount(11);
  await expect(countdown.locator('.eva-segment-lit').first()).toHaveCSS('fill', 'rgb(255, 77, 67)');
  await expect(countdown).toContainText('市民ホール');
  await expect(countdown).toContainText('開場16:45');
  await expect(countdown).toContainText('開演17:20');
  await expect(page.locator('#evaPieceCount')).toHaveText('2曲');
  await expect(countdown.getByRole('img')).toHaveAttribute('data-digits', '365:05:20:00.00');
  const originalClock = await countdown.getByRole('img').elementHandle();
  await page.clock.runFor(10);
  await expect(countdown.getByRole('img')).toHaveAttribute('data-digits', '365:05:19:59.99');
  expect(await originalClock.evaluate(svg => svg.isConnected)).toBe(true);
  await originalClock.dispose();
  await openCoverageMenu(page, '次回演奏会', 1440);
  const performanceClock = page.locator('#evaPerformanceCountdown');
  await expect(performanceClock.getByRole('img')).toHaveAttribute('data-digits', '365:05:19:59.99');
  const visibility = (hidden) => page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await visibility(true);
  expect(await page.evaluate(() => evaHomeTimer)).toBeUndefined();
  await page.clock.runFor(1000);
  await expect(performanceClock.getByRole('img')).toHaveAttribute('data-digits', '365:05:19:59.99');
  await visibility(false);
  await expect(performanceClock.getByRole('img')).toHaveAttribute('data-digits', '365:05:19:58.99');
  await page.clock.setSystemTime(new Date('2026-12-16T03:00:00.010Z'));
  await page.locator('#evaSidebar [data-home-tab="member-home"]').click();

  const update = async (performances, text, digits) => {
    await page.evaluate((items) => {
      appState.performances = items;
      renderMemberPerformances();
      renderPortalHome();
    }, performances);
    const check = async (clock) => {
      if (text) await expect(clock).toContainText(text);
      if (digits) await expect(clock.getByRole('img')).toHaveAttribute('data-digits', digits);
      else await expect(clock.getByRole('img')).toHaveCount(0);
      await expect(clock).not.toContainText(/NaN|Invalid Date/);
    };
    await check(countdown);
    await openCoverageMenu(page, '次回演奏会', 1440);
    await check(performanceClock);
    await page.locator('#evaSidebar [data-home-tab="member-home"]').click();
  };
  const today = { ...future, id: 2, date: '2026-12-16', start_time: '13:20' };
  await update([future, today], '本番当日', '00:01:19:59.99');
  await expect(countdown).toContainText('本番当日');
  await expect(countdown.getByRole('img')).toHaveAttribute('aria-label', '0日 1時間 19分 59秒');
  await expect(countdown.getByRole('img')).toHaveAttribute('data-digits', '00:01:19:59.99');
  await page.clock.runFor(1000);
  await expect(countdown.getByRole('img')).toHaveAttribute('aria-label', '0日 1時間 19分 58秒');
  await expect(countdown.getByRole('img')).toHaveAttribute('data-digits', '00:01:19:58.99');
  await page.clock.setFixedTime(new Date('2026-12-16T05:00:00Z'));
  await page.locator('#evaSidebar [data-home-tab="member-schedule"]').click();
  await expect.poll(() => page.evaluate(() => evaHomeTimer === undefined)).toBe(true);
  await page.locator('#evaSidebar [data-home-tab="member-home"]').click();
  await expect(countdown.getByRole('img')).toHaveAttribute('aria-label', '0日 0時間 0分 0秒');
  await update([{ ...today, start_time: '25:00' }], '0日 / 開演時刻未定');
  await update([{ ...today, date: '2026-02-30' }], '本番日未定');
  await update([{ ...today, date: '2026-12-15' }], '次回演奏会情報なし');
  await update([], '次回演奏会情報なし');
  await page.clock.setFixedTime(new Date('2026-12-16T15:05:00Z'));
  await update([{ ...today, date: '2026-12-17', start_time: '00:15', pieces: [] }], '本番当日', '00:00:10:00.00');
  await expect(page.locator('#evaToday')).toHaveAttribute('datetime', '2026-12-17');
  await expect(countdown).toContainText('本番当日');
  await expect(countdown.getByRole('img')).toHaveAttribute('aria-label', '0日 0時間 10分 0秒');
  await expect(page.locator('#evaPieceCount')).toHaveText('0曲');
  await page.clock.setFixedTime(new Date('2026-12-16T15:15:00Z'));
  await update([{ ...today, date: '2026-12-17', start_time: '00:15' }], '本番当日', '00:00:00:00.00');
  await expect(countdown.getByRole('img')).toHaveAttribute('aria-label', '0日 0時間 0分 0秒');
});

test('the displayed EVA performance clock selects a new concert at JST midnight', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-16T14:59:00Z') });
  await page.clock.pauseAt(new Date('2026-12-16T14:59:59Z'));
  const first = { id: 1, date: '2026-12-16', start_time: '14:00', title: '前日の公演', pieces: [] };
  const next = { id: 2, date: '2026-12-17', start_time: '00:15', title: '新しい作戦目標', pieces: [] };
  const state = await prepare(page, {
    theme: 'eva', notices: [],
    businessData: { ...BOOTSTRAP_DATA, schedules: [], performances: [first, next] },
  });
  await login(page);
  await expect(page.locator('#evaPerformanceTitle')).toHaveText(first.title);
  await expect(page.locator('#evaPracticeDetails')).toHaveText('予定なし');
  await expect(page.locator('#evaAttendance')).toBeHidden();
  await openCoverageMenu(page, '次回演奏会', 1440);
  const clock = page.locator('#evaPerformanceCountdown .eva-segments');
  await expect(clock).toHaveAttribute('data-digits', '00:00:00:00.00');
  const apiFrom = state.apiRequests.length;
  await page.clock.runFor(1000);
  await expect(clock).toHaveAttribute('data-digits', '00:00:15:00.00');
  await expect(page.locator('#memberPerfInfo .eva-performance h5')).toHaveText([next.title]);
  expect(state.apiRequests.slice(apiFrom).filter(request =>
    ['GET /api/schedules', 'GET /api/extra/absences', 'GET /api/extra/castings'].includes(request))).toEqual([]);
  await page.locator('#evaSidebar [data-home-tab="member-home"]').click();
  await expect(page.locator('#evaPerformanceTitle')).toHaveText(next.title);
  await expect(page.locator('#evaCountdown .eva-segments')).toHaveAttribute('data-digits', '00:00:15:00.00');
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
  await expect(page.locator('#evaStatus dt').filter({ hasText: '通知情報' })).toHaveCount(1);
  await expect(page.locator('.portal-home-section:has(#portalHomeAnnouncements) h2')).toHaveText('通知情報');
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
  await expect(page.locator('#evaParticipantCount')).toHaveText('未設定');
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

for (const width of [1440, 1280, 390]) {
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
    const extras = { ...BOOTSTRAP_DATA.extras };
    delete extras.castings;
    const schedules = [{ ...BOOTSTRAP_DATA.schedules[0], date: '2026-12-27' }];
    const state = await prepare(page, {
      businessData: {
        ...BOOTSTRAP_DATA, extras, schedules,
        performances: [{
          ...BOOTSTRAP_DATA.performances[0], date: '2026-12-16', start_time: '14:00', conductor: '山田 太郎',
        }],
      },
      castings: route => route.fulfill({ json: [
        { performance_id: 1, members: [{ member_id: 1 }, { member_id: '1' }],
          extras: [{ name: ' 客演 ', part: 'Violin' }] },
        { performance_id: 1, members: [{ member_id: '1' }, { member_id: 2 }],
          extras: [{ name: '客演', part: 'Violin' }, { name: '客演', part: 'Cello' }, { name: ' ', part: 'Cello' }] },
        { performance_id: 2, members: [{ member_id: 3 }] },
      ] }),
      notices: [{ id: 1, date: '2026-12-16', title: '練習のお知らせ', content: '本文' }],
    });
    await page.route('**/api/schedules', route => route.fulfill({ json: schedules }));
    await login(page);
    await expect.poll(() => page.evaluate(() => isDeferredPortalDataLoaded('absences'))).toBe(true);
    await expect.poll(() => page.evaluate(() => isDeferredPortalDataLoaded('schedules'))).toBe(true);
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
    await expect(page.locator('.portal-home-section:has(#portalHomeAnnouncements) h2')).toHaveText('お知らせ');
    const from = state.apiRequests.length;
    const businessCalls = (fromIndex) => state.apiRequests.slice(fromIndex).filter((request) =>
      request !== 'PUT /api/auth/theme' && request !== 'POST /api/system/access-logs');
    await openSettings(page);
    await page.getByLabel('EVA', { exact: true }).check();
    await page.locator('#portalThemeSave').click();
    await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
    expect(businessCalls(from)).toEqual([]);
    const evaHomeFrom = state.apiRequests.length;
    await page.locator('.navbar-brand').click();
    await expect(page.locator('#evaDashboard')).toBeVisible();
    await expect(page.locator('#evaBrand')).toBeVisible();
    await expect(page.locator('#portalHomeAnnouncements table')).toContainText('練習のお知らせ');
    await expect(page.locator('#evaParticipantCount')).toHaveText('4名');
    await expectWithinPageWidth(page.locator('#evaCountdown .eva-segments'));
    const conductor = page.locator('#evaCountdown .eva-conductor');
    await expect(conductor.locator('span')).toHaveText('作戦総指揮:');
    const name = conductor.locator('strong');
    await expect(name).toBeVisible();
    await expect(name).toHaveText('山田 太郎');
    expect(await name.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getClientRects().length;
    })).toBe(1);
    const attendance = page.locator('#evaAttendance');
    await expectAttendanceAlert(attendance, '未登録', 'emergency');
    await expectWithinPageWidth(attendance);
    await expectPageWidth(page);
    await expect(page.locator('.portal-home-section:has(#portalHomeAnnouncements) h2')).toHaveText('通知情報');
    await expect(page.locator('#evaShortcuts button')).toHaveText(['練習予定', '練習指示', '録音部屋']);
    expect(businessCalls(evaHomeFrom)).toEqual(['GET /api/extra/castings']);
    const returnFrom = state.apiRequests.length;
    await openSettings(page);
    expect(businessCalls(returnFrom)).toEqual([]);
    await page.getByLabel('通常', { exact: true }).check();
    await page.locator('#portalThemeSave').click();
    await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme', 'eva');
    await page.locator('.navbar-brand').click();
    await expect(page.locator('#toastArea .alert')).toHaveCount(0, { timeout: 7000 });
    for (const id of ['evaBrand', 'evaSidebar', 'evaDashboard']) {
      await expect(page.locator(`#${id}`)).toBeHidden();
    }
    await expect(attendance).toHaveCount(0);
    await expect(themeRoot(page)).not.toHaveAttribute('data-eva-fonts');
    await expect(page.locator('.portal-home-section:has(#portalHomeAnnouncements) h2')).toHaveText('お知らせ');
    expect(await page.evaluate(() => {
      const containers = ['evaBrand', 'evaSidebar', 'evaDashboard'].map((id) => document.getElementById(id));
      const elements = containers.filter(Boolean).flatMap((container) =>
        [...container.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]);
      return elements.every((element) => {
        element.focus();
        return document.activeElement !== element;
      });
    })).toBe(true);
    expect(await page.evaluate(() => evaHomeTimer)).toBeUndefined();
    const after = await capture();
    for (const surface of ['home', 'drawer']) {
      const matches = await normalScreenshotsMatch(page, before[surface], after[surface]);
      if (!matches) {
        await Promise.all([
          writeFile(testInfo.outputPath(`${surface}-before-eva.png`), before[surface]),
          writeFile(testInfo.outputPath(`${surface}-after-eva.png`), after[surface]),
        ]);
      }
      expect.soft(matches, `Normal ${surface} screenshot matches after EVA`).toBe(true);
    }
    expect(businessCalls(returnFrom)).toEqual([]);
  });
}

for (const width of [1440, 390]) {
  test(`normal music tools match after EVA at width=${width}`, async ({ page }, testInfo) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 850 });
    await page.addInitScript(() => {
      if (navigator.mediaDevices) {
        navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('test', 'NotAllowedError'); };
      }
    });
    const state = await prepare(page, { theme: 'normal', revisit: true });
    await expect(memberPanel(page)).toBeVisible();
    const evaToolRequests = [];
    page.on('request', request => {
      if (/\/modules\/(tuner|metronome)\/eva_view\.js/.test(new URL(request.url()).pathname)) {
        evaToolRequests.push(request.url());
      }
    });
    await expect(page.locator('#evaEquipment')).toHaveCount(0);
    expect(state.assets).toEqual([]);
    await page.locator('#portalDrawerToggle').click();
    await expect(page.locator('#portalDrawerMenu').getByRole('heading', { name: 'ツール', exact: true })).toBeVisible();
    await expect(page.locator('#portalDrawerMenu').getByRole('heading', { name: '道具', exact: true })).toHaveCount(0);
    await page.locator('#portalDrawerClose').click();
    const tools = [
      ['tuner', 'Tuner', '音程測定', '[data-tuner-status]:not([hidden])'],
      ['metronome', 'Metronome', '速度基準', '[data-metronome-chip-state]'],
    ];
    const captures = new Map();
    const setTheme = async theme => {
      state.theme = theme;
      await page.evaluate(theme => receivePortalTheme(theme), theme);
      if (theme === 'eva') await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
      else await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme', 'eva');
    };
    for (const [step, theme] of ['normal', 'eva', 'normal'].entries()) {
      await setTheme(theme);
      expect(evaToolRequests).toHaveLength(step === 2 ? 2 : 0);
      for (const [id, capital, label, ready] of tools) {
        const launcher = theme === 'eva'
          ? page.locator('#evaEquipment').getByRole('button', { name: label, exact: true })
          : page.locator(`#portalHomeMenu [data-home-tab="member-${id}"]`);
        await launcher.click();
        const host = page.locator(`#member${capital}Host`);
        const surface = id === 'tuner'
          ? host.locator(theme === 'eva' ? '[data-tuner-root][data-eva-tuner]' : '[data-tuner-root]:not([data-eva-tuner])')
          : host.locator(theme === 'eva' ? '[data-eva-metronome]' : '[data-metronome-root]');
        await expect(surface).toBeVisible();
        await expect((id === 'tuner' ? surface : host).locator(ready)).toBeVisible();
        await expect.poll(() => page.locator(`link[href*="/${id}.css?"]`).evaluate(link => Boolean(link.sheet))).toBe(true);
        if (id === 'tuner') {
          await expect(surface).toHaveAttribute('data-state', 'unavailable');
        }
        if (theme === 'normal') {
          await expect(host.locator(`[data-eva-${id}]`)).toHaveCount(0);
          await page.evaluate(() => document.fonts.ready.then(() => null));
          await page.mouse.move(width - 1, 1);
          const capture = await host.screenshot({
            animations: 'disabled', caret: 'hide',
            path: testInfo.outputPath(`${id}-${step === 0 ? 'before' : 'after'}-eva.png`),
          });
          if (!captures.has(id)) captures.set(id, capture);
          else {
            const before = captures.get(id);
            expect(await normalScreenshotsMatch(page, before, capture), id).toBe(true);
          }
        }
        await page.locator('.navbar-brand').click();
      }
      expect(evaToolRequests).toHaveLength(step === 0 ? 0 : 2);
    }
    expect(state.displaySaves).toEqual([]);
  });
}

for (const theme of ['normal', null]) {
  for (const tool of ['tuner', 'metronome']) {
    test(`same-member reauthentication replaces the EVA ${tool} when theme is ${theme}`, async ({ page }) => {
      await page.addInitScript(() => {
        if (navigator.mediaDevices) {
          navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('test', 'NotAllowedError'); };
        }
      });
      const state = await prepare(page, { theme: 'eva', revisit: true, metronomeDisplay: 'scope' });
      const isTuner = tool === 'tuner';
      const host = page.locator(isTuner ? '#memberTunerHost' : '#memberMetronomeHost');
      const eva = host.locator(`[data-eva-${tool}]`);
      await page.locator('#evaEquipment').getByRole('button', { name: isTuner ? '音程測定' : '速度基準' }).click();
      await expect(eva).toBeVisible();
      const meter = host.getByRole('combobox', { name: '拍子' });
      const playState = host.locator('[data-metronome-chip-state]');
      if (!isTuner) {
        await expect(host.getByRole('radio', { name: '脈動スコープ' })).toBeChecked();
        await meter.selectOption('6/8-2');
        await meter.selectOption('unaccented');
        await host.locator('[data-metronome-play]').click();
        await expect(playState).toHaveText('再生中');
      }

      state.theme = theme;
      state.generation = '2026-12-16T12:01:00.000000+09:00';
      expect(await page.evaluate(() => tryRecoverPortalSession(portalDeviceId()))).toBe(true);
      await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme', 'eva');
      await expect(eva).toHaveCount(0);
      if (isTuner) {
        await host.getByRole('button', { name: 'タップして測定を再開' }).click();
        await expect(host.locator('[data-tuner-root]')).toBeVisible();
        await expect(eva).toHaveCount(0);
      } else {
        await expect(playState).toHaveText('停止中');
        await expect(meter).toHaveValue('6/8-2');
        await expect(meter.locator('option[value="unaccented"]')).toHaveCount(0);
      }
    });
  }
}

test('EVA metronome preference follows authentication and retries a failed save', async ({ page, browser }) => {
  const state = await prepare(page, { theme: 'eva', revisit: true });
  await expect(memberPanel(page)).toBeVisible();
  expect(state.auth).toEqual(['check']);
  expect(state.bootstraps).toHaveLength(1);
  await page.locator('#evaEquipment').getByRole('button', { name: '速度基準' }).click();
  const radar = page.getByRole('radio', { name: '周回レーダー' });
  const scope = page.getByRole('radio', { name: '脈動スコープ' });
  await expect(radar).toBeChecked();
  expect(state.displaySaves).toEqual([]);
  state.failDisplay = true;
  await scope.click();
  await expect(radar).toBeChecked();
  await expect(scope).toBeEnabled();
  state.failDisplay = false;
  await scope.click();
  await expect(scope).toBeEnabled();
  await expect(scope).toBeChecked();
  expect(state.displaySaves).toEqual([{ metronome_display: 'scope' }, { metronome_display: 'scope' }]);

  const secondDevice = await browser.newPage();
  try {
    const second = await prepare(secondDevice, {
      theme: 'eva', metronomeDisplay: state.display,
    });
    await login(secondDevice);
    await expect(memberPanel(secondDevice)).toBeVisible();
    expect(second.auth).toEqual(['login']);
    expect(second.bootstraps).toHaveLength(1);
    await secondDevice.locator('#evaEquipment').getByRole('button', { name: '速度基準' }).click();
    await expect(secondDevice.getByRole('radio', { name: '脈動スコープ' })).toBeChecked();
    expect(second.displaySaves).toEqual([]);
  } finally {
    await secondDevice.close();
  }
});

test('normal metronome finishes loading after the same member reauthenticates', async ({ page }) => {
  const state = await prepare(page, { theme: 'normal', revisit: true });
  const loading = gate();
  const requested = gate();
  await page.route('**/static/js/modules/metronome/index.js?*', async route => {
    requested.release();
    await loading.promise;
    await route.continue();
  });
  await page.locator('#portalHomeMenu [data-home-tab="member-metronome"]').click();
  try {
    await requested.promise;
    state.generation = '2026-12-16T12:01:00.000000+09:00';
    expect(await page.evaluate(() => tryRecoverPortalSession(portalDeviceId()))).toBe(true);
  } finally {
    loading.release();
  }
  const host = page.locator('#memberMetronomeHost');
  await expect(host.locator('[data-metronome-chip-state]')).toHaveText('停止中');
  await expect(host.locator('[data-eva-metronome]')).toHaveCount(0);
});

test('an older generation cannot apply its pending metronome display response', async ({ page }) => {
  const state = await prepare(page, { theme: 'eva', revisit: true });
  await page.locator('#evaEquipment').getByRole('button', { name: '速度基準' }).click();
  const radio = page.getByRole('radio', { name: '脈動スコープ' });
  await expect(radio).toBeEnabled();
  // Complete the response after reauthentication even if the old request signal was aborted.
  await page.evaluate(() => {
    const fetchOriginal = window.fetch;
    window.fetch = (url, init) => {
      if (url !== '/api/auth/theme/metronome-display') return fetchOriginal(url, init);
      return new Promise(resolve => {
        window.completeOldDisplaySave = () => resolve(new Response(
          JSON.stringify({ theme: 'eva', metronome_display: 'scope' }),
        ));
      });
    };
  });
  await radio.click();
  await expect.poll(() => page.evaluate(() => typeof window.completeOldDisplaySave)).toBe('function');
  await expect(radio).toBeDisabled();
  state.generation = '2026-12-16T12:01:00.000000+09:00';
  expect(await page.evaluate(() => tryRecoverPortalSession(portalDeviceId()))).toBe(true);
  await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
  const radar = page.getByRole('radio', { name: '周回レーダー' });
  await expect(radar).toBeChecked();
  await page.evaluate(async () => {
    window.completeOldDisplaySave();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await expect(radar).toBeChecked();
  await expect(radio).toBeEnabled();
  expect(state.displaySaves).toEqual([]);
});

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
  // End the timed-out network request before retrying the same URL. Chromium
  // can otherwise reuse its in-flight response for the newly inserted link.
  const cssFailed = page.waitForEvent('requestfailed', {
    predicate: (request) => new URL(request.url()).pathname === '/static/css/eva_theme.css',
  });
  const state = await prepare(page, { theme: 'eva', revisit: true, cssGate: pending, cssFailures: 1 });
  try {
    await expect(page.locator('#portalStartupPanel')).toHaveAttribute('data-theme-recovery', '', { timeout: 10000 });
    await expect(page.locator('#portalStartupRetryButton')).toBeVisible();
    await expect(memberPanel(page)).toBeHidden();
    expect(state.cssAttempts).toBe(1);
  } finally {
    pending.release();
  }
  await cssFailed;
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


async function openCoverageMenu(page, name, width) {
  const eva = await themeRoot(page).getAttribute('data-portal-theme') === 'eva';
  const sidebar = eva && width > 760 && await page.locator('#evaSidebar').isVisible();
  if (!sidebar) await page.locator('#portalDrawerToggle').click();
  await page.locator(sidebar ? '#evaSidebar' : '#portalDrawerMenu')
    .getByRole('button', { name, exact: true }).click();
}

for (const width of [1440, 390]) {
  test('EVA menu headings and actions at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await prepare(page, { theme: 'eva', permission: '一般', menuVisibility: { 'member-practice-instruction': false } });
    await login(page);
    if (width === 390) await page.locator('#portalDrawerToggle').click();
    const menu = page.locator(width === 390 ? '#portalDrawerMenu' : '#evaSidebar');
    await expect(menu.locator('.portal-menu-group h3')).toHaveText(['訓練', '作戦', '人員', '組織', '記録', '道具', '設定']);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    for (const [action, color] of [['manual', 'rgb(240, 135, 36)'], ['logout', 'rgb(255, 77, 67)'], ['reload', 'rgb(94, 227, 155)']]) {
      const button = menu.locator('[data-drawer-action="' + action + '"]');
      await page.mouse.move(0, 0);
      await expect(button).toHaveCSS('color', color);
      await button.press('Tab');
      await button.focus();
      await expect(button).toBeFocused();
      await expect(button).toHaveCSS('background-color', color);
      await button.evaluate(element => element.blur());
      await expect(async () => {
        // Sidebar reflow can move the button away from the pointer.
        await button.hover({ timeout: 1000 });
        const hoveredStyle = await button.evaluate(element => {
          const style = getComputedStyle(element);
          return [element.matches(':hover'), style.backgroundColor, style.color];
        });
        expect(hoveredStyle).toEqual([true, color, 'rgb(22, 16, 20)']);
      }).toPass({ timeout: 10000 });
    }
    await expect(page.locator('#evaShortcuts button')).toHaveText(['練習予定', '録音部屋']);
    await expect(page.locator('.eva-home-heading p')).toContainText('次期作戦目標:');
    await expect(page.locator('.eva-home-heading p')).toHaveCSS('font-family', /Mincho/);
    await expect(page.locator('#evaShortcuts button').first()).toHaveCSS('font-family', /Mincho/);
    await expect(menu.locator('[data-home-tab="member-practice-instruction"], [data-home-admin], [data-home-system]'))
      .toHaveCount(0);
    await menu.locator('[data-drawer-action="manual"]').click();
    await expect(page.locator('#memberManualTab')).toBeVisible();
  });
}

test('saved theme changes redraw the performance opened from the menu', async ({ page }, testInfo) => {
  const width = testInfo.project.use.viewport?.width || 1440;
  await page.clock.setFixedTime(new Date(fixedToday));
  const flyer = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const performance = {
    ...BOOTSTRAP_DATA.performances[0], date: '2026-12-16', title: '奏オケ次回演奏会'.repeat(8),
    start_time: '14:00:00', open_time: '13:30:00', venue: '奏オケ市民文化ホール'.repeat(8),
    conductor: '指揮者テスト'.repeat(8), flyer_image: flyer,
    pieces: [{ title: '交響曲第7番'.repeat(10), composer: 'ベートーヴェン', is_encore: true }],
  };
  const later = { id: 2, date: '2026-12-18', title: '別の公演', pieces: [] };
  await prepare(page, { businessData: { ...BOOTSTRAP_DATA, performances: [later, performance] }, notices: [] });
  await login(page);
  await openCoverageMenu(page, '次回演奏会', width);
  const details = page.locator('#memberPerfInfo');
  await expect(details.locator('.countdown-banner')).toHaveText('本番当日！頑張りましょう！！');
  const normalDetails = await details.innerHTML();
  for (const theme of ['EVA', '通常']) {
    await openSettings(page, true);
    await page.getByLabel(theme, { exact: true }).check();
    await page.locator('#portalThemeSave').click();
    if (theme === 'EVA') await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
    else await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme');
    await openCoverageMenu(page, '次回演奏会', width);
    if (theme === 'EVA') {
      await expect(details.locator('.eva-performance h5')).toHaveText([later.title, performance.title]);
      const article = details.locator('.eva-performance').filter({ hasText: performance.title });
      await expect(article.locator('dt')).toHaveText(['DATE', 'OPEN', 'START', 'LOCATION']);
      await expect(article.locator('dd')).toHaveText([/2026\/12\/16/, '13:30', '14:00', performance.venue]);
      await expect(article.locator('.eva-conductor')).toHaveText('作戦総指揮: ' + performance.conductor);
      await expect(article.locator('.eva-conductor > span, .eva-conductor > strong')).toHaveCount(0);
      await expect(article.locator('.eva-piece-table tbody td')).toHaveText('ベートーヴェン: ' + performance.pieces[0].title + '(アンコール)');
      await expect(article.locator('.eva-piece-table tbody th')).toHaveText('01');
      await expect(article.getByAltText('チラシ画像')).toHaveAttribute('src', flyer);
      await expect(article.getByAltText('チラシ画像')).toHaveAttribute('loading', 'lazy');
      await expect(details.locator('.eva-performance').first().locator('dd').nth(2)).toHaveText('未定');
      await expect(details.locator('.eva-segments')).toHaveAttribute('data-digits', '00:02:00:00.00');
      await expectPageWidth(page);
    } else {
      await expect(details.locator('.eva-performance, #evaPerformanceCountdown')).toHaveCount(0);
      expect(await details.innerHTML()).toBe(normalDetails);
      expect(await page.evaluate(() => evaHomeTimer)).toBeUndefined();
    }
  }
});

async function applyCoverageTheme(page, theme) {
  // Keep periodic device checks consistent with the theme published to the page.
  themeFixtures.get(page).theme = theme;
  await page.evaluate((value) => receivePortalTheme(value), theme);
  if (theme === 'eva') await expect(themeRoot(page)).toHaveAttribute('data-portal-theme', 'eva');
  else await expect(themeRoot(page)).not.toHaveAttribute('data-portal-theme');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

async function expectPageWidth(page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(1);
}

async function expectWithinPageWidth(control) {
  await expect(control).toBeVisible();
  await expect.poll(() => control.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    return left >= -1 && right <= document.documentElement.clientWidth + 1;
  })).toBe(true);
}

async function expectEvaPracticeLayout(page, width, { minimum = false, wrappedVenue = false } = {}) {
  const panel = page.locator('#evaNextPractice');
  await expect(panel.locator('.eva-practice-label [lang="en"]')).toHaveText(['DATE', 'TIME', 'LOCATION', 'STATUS']);
  await expect(panel.locator('.eva-practice-label span:not([lang])')).toHaveText(['練習予定日', '時刻', '練習場所', '作戦参加予定']);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const layout = await panel.evaluate(element => {
    const rect = node => node.getBoundingClientRect().toJSON();
    const styles = (node, ...properties) => properties.map(property => getComputedStyle(node).getPropertyValue(property));
    const textRects = node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].map(box => box.toJSON());
    };
    const items = [...element.querySelectorAll('.eva-practice-item, #evaAttendance')].map(item => {
      const heading = item.querySelector('.eva-practice-label');
      const value = item.querySelector('.eva-practice-value');
      const text = value.querySelector('.eva-practice-value-text');
      return {
        item: rect(item), heading: rect(heading), value: rect(value),
        valueTextTop: rect(text).top,
        itemStyle: styles(item, 'border-left-width', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'background-color'),
        headingStyle: [...heading.children].map(span => styles(span, 'font-size', 'color', 'background-color')),
        headingBackground: styles(heading, 'background-color')[0],
        valueStyle: styles(text, 'font-size', 'line-height'),
        minimum: parseFloat(getComputedStyle(value).minBlockSize),
        valueText: textRects(text),
        headingText: [...heading.children].flatMap(textRects),
      };
    });
    const alert = element.querySelector('.eva-attendance-alert');
    const title = alert.querySelector('.eva-attendance-title');
    const note = element.querySelector('.eva-attendance-note');
    return {
      items, alert: rect(alert), band: rect(alert.querySelector('.eva-attendance-band')),
      status: rect(alert.querySelector('h3')), title: rect(title), titleText: textRects(title),
      body: rect(alert.querySelector('.eva-attendance-body')),
      titleWrapping: styles(title, 'white-space')[0], note: rect(note),
      noteText: [...note.childNodes].flatMap(node => node.nodeType === Node.TEXT_NODE
        ? textRects(node) : textRects(node.firstChild)),
    };
  });
  const [date, time, venue, attendance] = layout.items;
  const close = (a, b) => expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
  const within = (inner, outer) => {
    expect(inner.left).toBeGreaterThanOrEqual(outer.left - 1);
    expect(inner.right).toBeLessThanOrEqual(outer.right + 1);
    expect(inner.top).toBeGreaterThanOrEqual(outer.top - 1);
    expect(inner.bottom).toBeLessThanOrEqual(outer.bottom + 1);
  };
  for (const entry of layout.items) {
    expect(entry.itemStyle).toEqual(date.itemStyle);
    expect(entry.headingStyle).toEqual(date.headingStyle);
    expect(entry.valueStyle).toEqual(date.valueStyle);
    expect(entry.itemStyle[0]).toBe('1px');
    expect(entry.itemStyle.at(-1)).toBe('rgba(0, 0, 0, 0)');
    expect(entry.headingBackground).toBe('rgba(0, 0, 0, 0)');
    expect(entry.headingStyle.map(([, color, background]) => [color, background])).toEqual([
      ['rgb(240, 135, 36)', 'rgba(0, 0, 0, 0)'], ['rgb(255, 197, 137)', 'rgba(0, 0, 0, 0)'],
    ]);
    close(entry.value.top - entry.heading.bottom, date.value.top - date.heading.bottom);
    close(entry.minimum, date.minimum);
    for (const box of entry.headingText) within(box, entry.heading);
    for (const box of entry.valueText) within(box, entry.value);
  }
  const rows = width === 390 ? [[date, time], [venue, attendance]] : [layout.items];
  for (const [first, ...rest] of rows) {
    let previous = first;
    for (const entry of rest) {
      expect(entry.item.left).toBeGreaterThanOrEqual(previous.item.right - 1);
      close(entry.heading.top, first.heading.top);
      close(entry.valueTextTop, first.valueTextTop);
      for (const part of ['item', 'value']) {
        for (const edge of ['top', 'bottom', 'height']) close(entry[part][edge], first[part][edge]);
      }
      previous = entry;
    }
  }
  if (width === 390) {
    close(date.item.left, venue.item.left);
    close(time.item.left, attendance.item.left);
    expect(venue.item.top).toBeGreaterThanOrEqual(date.item.bottom - 1);
  }
  for (const edge of ['top', 'bottom', 'left', 'right']) close(layout.alert[edge], attendance.value[edge]);
  if (minimum) close(layout.alert.height, attendance.minimum);
  if (wrappedVenue) {
    expect(venue.valueText.length).toBeGreaterThan(1);
    expect(layout.alert.height).toBeGreaterThan(attendance.minimum + 1);
  }
  within(layout.band, layout.alert);
  within(layout.body, layout.alert);
  for (const box of [layout.status, layout.title, ...layout.titleText]) within(box, layout.body);
  close(layout.band.left, layout.alert.left + 2);
  close(layout.band.top, layout.alert.top + 2);
  close(layout.band.bottom, layout.alert.bottom - 2);
  expect(layout.body.left).toBeGreaterThanOrEqual(layout.band.right);
  expect(layout.title.top).toBeGreaterThanOrEqual(layout.status.bottom);
  expect(layout.titleWrapping).toBe('nowrap');
  expect(layout.titleText).toHaveLength(1);
  within(layout.note, attendance.item);
  expect(layout.note.top).toBeGreaterThanOrEqual(layout.alert.bottom);
  expect(layout.note.top - layout.alert.bottom).toBeLessThanOrEqual(8);
  for (const box of layout.noteText) {
    within(box, layout.note);
    expect(box.top).toBeGreaterThanOrEqual(layout.alert.bottom);
  }
  await expectPageWidth(page);
  return attendance.value;
}

for (const width of [1440, 390]) {
  test('EVA practice values and attendance notes share row dimensions at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.clock.setFixedTime(new Date(fixedToday));
    const schedule = { ...BOOTSTRAP_DATA.schedules[0], date: '2026-12-16', venue: '公民館' };
    await prepare(page, {
      theme: 'eva',
      businessData: { ...BOOTSTRAP_DATA, schedules: [schedule], extras: { ...BOOTSTRAP_DATA.extras, absences: [] } },
    });
    await page.route('**/api/schedules', route => route.fulfill({ json: [schedule] }));
    await page.route('**/api/extra/absences', route => route.fulfill({ json: [] }));
    await login(page);
    const attendance = page.locator('#evaAttendance');
    await expectAttendanceAlert(attendance, '未登録', 'emergency');
    const initial = await expectEvaPracticeLayout(page, width, { minimum: true });

    // The form tests cover the API round trip. Hold the schedule and clock fixed
    // here so the measurements isolate the effect of changing the attendance note.
    for (const [status, label, tone, time] of [
      ['present', '出席', 'nominal'],
      ['absent', '欠席', 'warning'],
      ['late', '遅刻', 'warning', '09:30'],
      ['leave_early', '早退', 'warning', '15:05'],
    ]) {
      await page.evaluate(({ scheduleId, status, time }) => {
        appState.absences = [{ schedule_id: scheduleId, member_id: 1, status, planned_time: time }];
        renderEvaHomeData();
      }, { scheduleId: schedule.id, status, time: time ? time + ':00' : null });
      await expectAttendanceAlert(attendance, label, tone, time);
      const updated = await expectEvaPracticeLayout(page, width, { minimum: true });
      for (const edge of ['top', 'bottom', 'height']) {
        expect(Math.abs(updated[edge] - initial[edge])).toBeLessThanOrEqual(1);
      }
    }

    const venue = 'オーケストラ練習会場'.repeat(9);
    await page.evaluate(({ schedule, venue }) => {
      appState.schedules = [{ ...schedule, venue }];
      appState.absences = [];
      renderEvaHomeData();
    }, { schedule, venue });
    await expect(page.locator('#evaPracticeDetails .eva-practice-value-text').last()).toHaveText(venue);
    await expectAttendanceAlert(attendance, '未登録', 'emergency');
    await expectEvaPracticeLayout(page, width, { wrappedVenue: true });
  });
}

async function compareThemeImage(page, testInfo, media, label, afterThemeChange) {
  // Layout can change how the image fits in the viewport. Sample the
  // decoded image at native scale and check its rendered color effects.
  const pixels = async () => {
    await expect(media).toBeVisible();
    const result = await media.evaluate(async (element) => {
      await element.decode();
      const surface = document.createElement('canvas');
      surface.width = element.naturalWidth;
      surface.height = element.naturalHeight;
      const context = surface.getContext('2d');
      context.drawImage(element, 0, 0);
      const effects = [];
      for (let node = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.opacity !== '1' || style.filter !== 'none' || style.mixBlendMode !== 'normal') {
          effects.push([style.opacity, style.filter, style.mixBlendMode]);
        }
      }
      const { data } = context.getImageData(0, 0, surface.width, surface.height);
      let white = false;
      let dark = false;
      let opaque = true;
      for (let index = 0; index < data.length; index += 4) {
        const [red, green, blue, alpha] = data.subarray(index, index + 4);
        white ||= red >= 250 && green >= 250 && blue >= 250;
        dark ||= red <= 10 && green <= 10 && blue <= 10;
        opaque &&= alpha === 255;
      }
      return { image: surface.toDataURL(), effects, white, dark, opaque };
    });
    expect(result.effects, label + ' viewer color effects').toEqual([]);
    expect(result, label + ' opaque fixture with paper and ink').toMatchObject({
      white: true, dark: true, opaque: true,
    });
    return Buffer.from(result.image.split(',')[1], 'base64');
  };
  const before = await pixels();
  await applyCoverageTheme(page, 'eva');
  await afterThemeChange?.();
  const after = await pixels();
  if (!before.equals(after)) {
    await Promise.all([
      writeFile(testInfo.outputPath(label + '-normal.png'), before),
      writeFile(testInfo.outputPath(label + '-eva.png'), after),
    ]);
  }
  expect(after.equals(before), label + ' pixels').toBe(true);
  await expectPageWidth(page);
}

async function compareThemeRoundTrip(page, surface, testInfo, name, expectCaptureState, inspectEva) {
  const captureStates = [];
  const capture = async () => {
    await expect(surface).toBeVisible();
    await expect(page.locator('#portalDrawer')).toBeHidden();
    // Toasts overlay the tested surface and expire independently of the theme.
    await expect(page.locator('#toastArea .alert')).toHaveCount(0);
    await expect(themeRoot(page)).not.toHaveAttribute('data-eva-fonts');
    await expectCaptureState?.();
    await page.mouse.move(0, 0);
    await surface.evaluate(() => {
      document.activeElement?.blur();
      // EVA can move the scroll anchor on narrow screens.
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    });
    // Preserve the viewport capture for the native audio player.
    const hasNativeAudio = await surface.locator('audio[controls]:visible').count() > 0;
    if (hasNativeAudio) await surface.scrollIntoViewIfNeeded();
    await surface.evaluate(async (element) => {
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const transitions = element.getAnimations({ subtree: true })
        .filter((animation) => animation instanceof CSSTransition);
      await Promise.allSettled(transitions.map((animation) => animation.finished));
    });
    // Capture from the same document scroll origin in both themes.
    // Locator screenshots can scroll the surface into a different raster
    // position and change the antialiasing on otherwise identical controls.
    const measure = () => surface.evaluate(element => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return {
        bounds: [left, top, right, bottom],
        scroll: [window.scrollX, window.scrollY],
        viewport: [document.documentElement.clientWidth, document.documentElement.clientHeight],
        tab: element.closest('.tab-content')?.id,
        card: element.id || element.querySelector('.card-header')?.textContent.trim(),
        contentSize: [element.scrollWidth, element.scrollHeight],
      };
    });
    const screenshot = async () => {
      if (hasNativeAudio) {
        // Keep rounded audio and adjacent buttons on the same compositor
        // layers for both captures. Chromium can reassign them after reflow.
        return { pixels: await surface.screenshot({
          animations: 'disabled', caret: 'hide',
          style: '#songTreeMember :is(audio[controls], .btn) { will-change: transform; }',
        }) };
      }
      const geometry = await measure();
      const { bounds: [left, top, right, bottom], scroll: [scrollX, scrollY] } = geometry;
      const x = Math.floor(left + scrollX);
      const y = Math.floor(top + scrollY);
      const clip = { x, y, width: Math.ceil(right + scrollX) - x, height: Math.ceil(bottom + scrollY) - y };
      const pixels = await page.screenshot({ fullPage: true, clip, animations: 'disabled', caret: 'hide' });
      return { pixels, geometry, clip, stable: JSON.stringify(geometry) === JSON.stringify(await measure()) };
    };
    let frame = await screenshot();
    // The native player and surrounding controls can repaint after a layout
    // change. Wait for identical consecutive captures in this theme.
    await expect.poll(async () => {
      const nextFrame = await screenshot();
      const stable = frame.stable !== false && nextFrame.stable !== false
        && JSON.stringify(frame.geometry) === JSON.stringify(nextFrame.geometry)
        && frame.pixels.equals(nextFrame.pixels);
      frame = nextFrame;
      return stable;
    }).toBe(true);
    captureStates.push({ geometry: frame.geometry, clip: frame.clip });
    return frame.pixels;
  };
  const before = await capture();
  await applyCoverageTheme(page, 'eva');
  await expectPageWidth(page);
  await inspectEva?.();
  await applyCoverageTheme(page, 'normal');
  await expect(surface.locator('.eva-view-subtitle, .eva-view-radios, .eva-view-disclosure, .eva-view-panel-heading, [data-eva-radio-source], [data-eva-disclosure-heading]')).toHaveCount(0);
  const after = await capture();
  const matches = await normalScreenshotsMatch(page, before, after);
  if (!matches) {
    const { diff } = await compareNormalScreenshots(page, before, after, true);
    await Promise.all([
      writeFile(testInfo.outputPath(name + '-before.png'), before),
      writeFile(testInfo.outputPath(name + '-after.png'), after),
      writeFile(testInfo.outputPath(name + '-diff.png'), Buffer.from(diff, 'base64')),
      writeFile(testInfo.outputPath(name + '-capture-state.json'), JSON.stringify({
        viewport: page.viewportSize(), retry: testInfo.retry,
        before: captureStates[0], after: captureStates[1],
      }, null, 2)),
    ]);
  }
  expect(matches, name + ' pixels after a theme round trip').toBe(true);
}

function normalMemberStructure(surface) {
  return surface.evaluate(element => [...element.querySelectorAll('*')].map(node => [
    node.tagName, node.id, node.getAttribute('class'), node.getAttribute('tabindex'),
    node.hasAttribute('hidden'), node.tagName === 'DETAILS' ? node.open : null,
  ]));
}

for (const width of [1440, 390]) {
  test('EVA member screens and notification states at ' + width + 'px', async ({ page }, testInfo) => {
    test.setTimeout(150000);
    await page.setViewportSize({ width, height: 850 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.clock.setFixedTime(new Date(fixedToday));
    const schedules = [{ ...BOOTSTRAP_DATA.schedules[0], date: '2026-12-27' }];
    const performances = [{
      ...BOOTSTRAP_DATA.performances[0], date: '2026-12-27', start_time: '14:00',
      conductor: width === 390 ? '指揮者テスト'.repeat(12) : '',
      flyer_image: '/static/theme-test/flyer.webp',
    }];
    const id = performances[0].id;
    const piece = performances[0].pieces[0].alias;
    const event = {
      id: 61, title: '懇親会', date: '2026-12-27', deadline: '2026-12-24', created_by_member_id: 1,
    };
    const otherEvent = { ...event, id: 62, title: '別の団員の交流会', created_by_member_id: 2 };
    const events = [event, otherEvent];
    const extras = {
      ...BOOTSTRAP_DATA.extras,
      practice_instructions: [{ id: 1, performance_id: id, piece, practice_notes: '冒頭の弓順をそろえる' }],
      piece_infos: [{ id: 1, performance_id: id, piece, description: '楽曲解説 https://example.org/' }],
      flyer_distributions: [{ id: 1, facility_name: '市民公民館' }],
      performance_day_infos: [{
        id: 1, performance_id: id, timeline_rows: [{ start_time: '09:30', content: '集合' }],
        costume_detail: { male: { upper: '黒の衣装' } },
        assignments_rows: [{ role: '受付', members: 'テスト太郎' }],
      }],
      castings: [{ id: 1, performance_id: id, piece, members: [{ member_id: 1, part: 'Violin' }] }],
      payments: [{ id: 1, member_id: 1, latest_payment_date: '2026-12-10' }],
      date_adjustments: [{ id: 1, title: '合宿候補', deadline: '2026-12-24', candidates: [{ id: 'day-1', date: '2026-12-27' }] }],
      desired_pieces: [
        { id: 1, member_id: 1, title: '自分の希望曲', genre: 'クラシック' },
        { id: 2, member_id: 2, title: '別の団員の希望曲', genre: '映画音楽' },
      ],
      promotions: [
        {
          id: 1, member_id: 1, title: '自分の宣伝', summary: '演奏会のお知らせ', revision: 1,
          image_url: '/static/theme-test/promotion.webp',
        },
        { id: 2, member_id: 2, title: '別の団員の宣伝', revision: 1 },
      ],
      albums: [{ id: 1, event_name: '合奏写真', photos: [] }],
      concert_record_videos: [{ id: 1, performance_id: id, title: '収録演奏', youtube_url: 'https://www.youtube.com/watch?v=test' }],
    };
    const firstSheet = BOOTSTRAP_DATA.sheets.files[0];
    const secondSheet = { ...firstSheet, id: 'sheet-2', name: 'ベト5_Vc.pdf', part: 'Cello' };
    const sheets = { files: [firstSheet, secondSheet] };
    await prepare(page, {
      permission: '一般',
      businessData: { ...BOOTSTRAP_DATA, schedules, performances, events, sheets, extras },
      notices: [{ id: 1, date: '2026-12-16', title: '練習のお知らせ', content: '集合時刻を確認してください。' }],
    });
    await page.route('**/static/theme-test/promotion.webp', route =>
      route.fulfill({ contentType: 'image/webp', body: opaqueWebp }));
    await page.route('**/static/theme-test/promotion-unavailable.webp', route =>
      route.fulfill({ status: 404 }));
    await page.route('**/static/theme-test/flyer.webp', route =>
      route.fulfill({ contentType: 'image/webp', body: opaqueWebp }));
    await page.route('**/api/schedules', (route) => route.fulfill({ json: schedules }));
    await page.route('**/api/events', route => route.request().method() === 'GET'
      ? route.fulfill({ json: events }) : route.fallback());
    await page.route('**/api/sheets', route => route.fulfill({ json: sheets }));
    await page.route('**/api/members/1', route => route.fulfill({ json: BOOTSTRAP_DATA.members[0] }));
    await page.route('**/api/extra/*', route => {
      const key = new URL(route.request().url()).pathname.split('/').at(-1);
      return route.request().method() === 'GET' && Object.hasOwn(extras, key)
        ? route.fulfill({ json: extras[key] }) : route.fallback();
    });
    const statusGate = gate();
    const notificationWrites = [];
    let preferences = { notices: true };
    await page.route('**/api/notifications/settings', async (route) => {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON();
        notificationWrites.push(body);
        if (notificationWrites.length === 1) {
          await statusGate.promise;
          return route.fulfill({ status: 500, json: { detail: '保存失敗' } });
        }
        preferences = body.preferences;
        return route.fulfill({ json: { preferences } });
      }
      return route.fulfill({ json: {
        categories: { notices: 'お知らせ' }, preferences, configured: false,
      } });
    });
    await login(page);
    await expect(page.locator('#portalHomeAnnouncements')).toContainText('練習のお知らせ');
    const normalMenu = page.locator('#portalHomeMenu [data-home-tab]');
    await expect(normalMenu).toHaveCount(23);
    const menuEntries = links => links.evaluateAll(buttons => buttons.map(button =>
      [button.dataset.homeTab, button.textContent.trim()]));
    const normalEntries = await menuEntries(normalMenu);
    await compareThemeRoundTrip(page, page.locator('#memberHomeTab'), testInfo, 'home', undefined, async () => {
      const menu = page.locator(width === 390 ? '#portalDrawerMenu' : '#evaSidebar');
      if (width === 390) await page.locator('#portalDrawerToggle').click();
      await expect(menu.locator('[data-home-tab="member-home"]')).toHaveText('ホーム');
      await expect(menu.locator('[data-home-admin], [data-home-system]')).toHaveCount(0);
      expect(await menuEntries(menu.locator('[data-home-tab]:not([data-home-tab="member-home"])'))).toEqual(normalEntries);
      if (width === 390) await page.locator('#portalDrawerClose').click();
      const conductor = page.locator('#evaCountdown .eva-conductor');
      const label = conductor.locator('span');
      const name = conductor.locator('strong');
      await expect(label).toHaveText('作戦総指揮:');
      await expect(name).toHaveText(performances[0].conductor || '未定');
      await expectWithinPageWidth(name);
      const labelSize = await label.evaluate(element => parseFloat(getComputedStyle(element).fontSize));
      expect(await name.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThan(labelSize);
      if (width === 390) {
        expect((await name.boundingBox()).y).toBeGreaterThan((await label.boundingBox()).y);
      }
      const practice = page.locator('#evaPracticeDetails');
      const attendance = page.locator('#evaAttendance');
      await expect(practice).toContainText(schedules[0].venue);
      await expectAttendanceAlert(attendance, '未登録', 'emergency');
      await expectEvaPracticeLayout(page, width);
    });
    await expect(page.locator('#evaAttendance')).toHaveCount(0);
    expect(await menuEntries(normalMenu)).toEqual(normalEntries);
    await openCoverageMenu(page, '次回演奏会', width);
    await compareThemeRoundTrip(page, page.locator('#memberPerformanceTab .card'), testInfo, 'member-performance');
    await compareThemeImage(page, testInfo, page.locator('#memberPerformanceTab').getByAltText('チラシ画像'), 'performance-flyer');
    await applyCoverageTheme(page, 'normal');
    await openCoverageMenu(page, '練習予定', width);
    await expect.poll(() => page.evaluate(() => isDeferredPortalDataLoaded('absences'))).toBe(true);
    const practice = page.locator('#memberSchedInfo .schedule-card').first();
    await expect(practice).toContainText(BOOTSTRAP_DATA.schedules[0].venue);
    await compareThemeRoundTrip(page, page.locator('#memberScheduleTab .card'), testInfo, 'member-schedule');
    await openCoverageMenu(page, '通知設定', width);
    await expect(page.locator('#notificationSaveBtn')).toBeEnabled();
    await compareThemeRoundTrip(page, page.locator('#notificationSettingsTab .card'), testInfo, 'notification-settings');
    await openCoverageMenu(page, '画面テーマ', width);
    const normal = page.getByLabel('通常', { exact: true });
    const eva = page.getByLabel('EVA', { exact: true });
    await expect(normal).toBeChecked();
    // Prevent Bootstrap's color transitions from starting during the round trip.
    // Disabling animations only at capture can still sample the transition frame.
    await page.addStyleTag({ content: `
      #portalThemeForm :is(.form-check-input, .btn) { transition: none !important; }
    ` });
    await compareThemeRoundTrip(page, page.locator('#themeSettingsTab .card'), testInfo, 'theme-settings');
    await expect(normal).toBeChecked();
    await expect(eva).not.toBeChecked();
    await expect(page.locator('#portalThemeStatus')).toBeEmpty();
    await expect(page.locator('#portalThemeSave')).toBeEnabled();
    await openCoverageMenu(page, '通知設定', width);

    await applyCoverageTheme(page, 'eva');
    const toggle = page.locator('#notification-notices');
    await expect(toggle).toHaveCSS('background-color', 'rgb(240, 135, 36)');
    await expect(toggle).toHaveCSS('background-image', /%23060405/);
    await toggle.uncheck();
    await expect(toggle).toHaveCSS('background-color', 'rgb(6, 4, 5)');
    await toggle.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveCSS('outline-color', 'rgb(255, 211, 155)');
    const save = page.locator('#notificationSaveBtn');
    await save.click();
    try {
      await expect(save).toBeDisabled();
      await expect(save).toHaveCSS('background-color', 'rgb(26, 18, 21)');
    } finally {
      statusGate.release();
    }
    await expect(page.locator('#notificationStatus')).toContainText('保存できませんでした');
    await expect(save).toBeEnabled();
    await expect(toggle).not.toBeChecked();
    await expectPageWidth(page);
    await openCoverageMenu(page, '画面テーマ', width);
    await openCoverageMenu(page, '通知設定', width);
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await save.click();
    await expect(page.locator('#notificationStatus')).toHaveText('通知の種類を保存しました。');
    expect(notificationWrites).toEqual([
      { preferences: { notices: false } }, { preferences: { notices: false } },
    ]);
    await openCoverageMenu(page, '画面テーマ', width);
    await openCoverageMenu(page, '通知設定', width);
    await expect(save).toBeEnabled();
    await expect(toggle).not.toBeChecked();

    await openSettings(page);
    const header = page.locator('#themeSettingsTab .card-header');
    await expect(header).toHaveCSS('background-color', 'rgb(48, 32, 25)');
    await page.emulateMedia({ media: 'print' });
    expect(await themeRoot(page).evaluate((root) => getComputedStyle(root).getPropertyValue('--eva-raised'))).toBe('');
    await expect(header).not.toHaveCSS('background-color', 'rgb(48, 32, 25)');
    await page.emulateMedia({ media: 'screen' });
    await expect(header).toHaveCSS('background-color', 'rgb(48, 32, 25)');

    await page.locator('.navbar-brand').click();
    await page.locator('#portalHomeAnnouncements').getByRole('button', { name: '練習のお知らせ' }).click();
    await expect(page.locator('#noticeDetailContent')).toContainText('集合時刻を確認してください。');
    await expect(page.locator('#noticeEditBtn')).toHaveCount(0);
    await expectPageWidth(page);
    await page.locator('#noticeDetailBackBtn').click();
    await expect(page.locator('#portalHomeAnnouncements')).toBeVisible();
    await openCoverageMenu(page, '練習予定', width);
    const form = practice.locator('[data-attendance-form]');
    await form.getByRole('radio', { name: '遅刻', exact: true }).check();
    const late = form.getByRole('radio', { name: '遅刻', exact: true });
    await expect(late).toHaveCSS('border-radius', '0px');
    await expect(late).toHaveCSS('background-image', /radial-gradient/);
    const rows = await form.getByRole('radio').evaluateAll(radios => radios.map(radio => radio.getBoundingClientRect().top));
    expect(new Set(rows).size).toBe(4);
    await expect(form.locator('[data-attendance-time]')).toBeVisible();
    await expectWithinPageWidth(form.locator('[data-attendance-time]'));
    await form.getByRole('radio', { name: '出席', exact: true }).check();
    await expect(form.locator('[data-attendance-time]')).toBeHidden();
    const absent = practice.getByRole('tab', { name: /^欠席/ });
    await absent.click();
    await expect(absent).toHaveAttribute('aria-selected', 'true');
    await expectPageWidth(page);
    for (const [label, id] of [
      ['次回演奏会', 'memberPerformance'], ['チラシ配布', 'memberFlyerDistribution'],
      ['本番情報', 'memberPerformanceDay'], ['練習指示', 'memberPracticeInstruction'],
      ['パート情報', 'memberPartInfo'], ['録音部屋', 'memberRecording'],
      ['楽譜ライブラリ', 'memberSheet'], ['支払状況', 'memberPayment'],
      ['乗り番表', 'memberCasting'], ['イベント調整', 'memberEvent'],
      ['日程調整', 'memberDateAdjustment'], ['楽曲情報', 'memberPieceInfo'],
      ['演奏希望曲', 'memberDesiredPiece'], ['宣伝', 'memberPromotion'],
      ['アルバム', 'memberAlbum'], ['団員紹介', 'memberIntro'],
      ['SNS', 'memberSns'], ['演奏会記録', 'memberConcertRecord'],
    ]) {
      await openCoverageMenu(page, label, width);
      await expect(page.locator('#' + id + 'Tab')).toBeVisible();
      await expectPageWidth(page);
    }

    await applyCoverageTheme(page, 'normal');
    for (const [label, surfaceId, content] of [
      ['チラシ配布', 'memberFlyerDistributionTab', '市民公民館'],
      ['本番情報', 'memberPerformanceDayTab', 'テスト太郎'],
      ['練習指示', 'memberPracticeInstructionTab', performances[0].pieces[0].title],
      ['パート情報', 'memberPartInfoTab', 'ボウイング'],
      ['楽譜ライブラリ', 'memberSheetTab', piece],
      ['支払状況', 'memberPaymentTab', '2026-12-10'],
      ['乗り番表', 'memberCastingTab', 'テスト太郎'],
      ['イベント調整', 'memberEventTab', event.title],
      ['日程調整', 'memberDateAdjustmentTab', '合宿候補'],
      ['楽曲情報', 'memberPieceInfoTab', performances[0].pieces[0].title],
      ['演奏希望曲', 'memberDesiredPieceTab', '自分の希望曲'],
      ['宣伝', 'memberPromotionTab', '自分の宣伝'],
      ['アルバム', 'memberAlbumTab', '合奏写真'],
      ['団員紹介', 'memberIntroTab', 'テスト太郎'],
      ['SNS', 'memberSnsTab', 'Facebook'],
      ['演奏会記録', 'memberConcertRecordTab', '収録演奏'],
    ]) {
      await test.step(label + ' at ' + width + 'px', async () => {
        await openCoverageMenu(page, label, width);
        const surface = page.locator('#' + surfaceId);
        await expect(surface).toContainText(content);
        const structure = await normalMemberStructure(surface);
        await compareThemeRoundTrip(page, surface, testInfo, surfaceId, undefined, async () => {
          await expect(surface.locator('.eva-view-subtitle')).toBeVisible();
          await expectWithinPageWidth(surface.locator('.eva-view-subtitle'));
          if (surfaceId === 'memberPerformanceDayTab') {
            await expect(surface.getByText('09:30', { exact: true })).toBeVisible();
            await expect(surface.getByText('黒の衣装', { exact: true })).toBeVisible();
          }
        });
        expect(await normalMemberStructure(surface)).toEqual(structure);
      });
    }

    await test.step('楽譜の絞り込みと開閉状態 at ' + width + 'px', async () => {
      await openCoverageMenu(page, '楽譜ライブラリ', width);
      const library = page.locator('#memberSheetTab');
      const part = library.locator('#memberSheetPartFilter');
      const violin = library.locator('[data-sheet-save="sheet-1"]');
      const cello = library.locator('[data-sheet-save="sheet-2"]');
      await part.selectOption('Cello');
      const details = library.locator('.sheet-piece-details');
      await details.locator('summary').click();
      const expectSelection = async () => {
        await expect(part).toHaveValue('Cello');
        await expect(details).toHaveJSProperty('open', true);
        await expect(cello).toBeVisible();
        await expect(violin).toHaveCount(0);
      };
      await compareThemeRoundTrip(page, library, testInfo, 'sheet-filtered', expectSelection, expectSelection);

      const downloadCalls = [];
      const fileCalls = [];
      const downloadPath = '/api/sheets/download/cello.pdf';
      const downloadPdf = themeFixturePdf();
      // Chromium may fetch an attachment again outside page interception.
      // Serve the ticket target over loopback for the entire download.
      const server = createServer((request, response) => {
        fileCalls.push({ method: request.method, path: request.url });
        if (request.method !== 'GET' || request.url !== downloadPath) {
          response.writeHead(404).end();
          return;
        }
        response.writeHead(200, {
          'Content-Disposition': 'attachment; filename="cello.pdf"',
          'Content-Type': 'application/pdf',
          'Content-Length': downloadPdf.length,
        }).end(downloadPdf);
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const downloadUrl = 'http://127.0.0.1:' + server.address().port + downloadPath;
      try {
        await page.route(downloadUrl, route => route.continue());
        await page.route('**/api/sheets/tickets', route => {
          const request = route.request();
          downloadCalls.push({ method: request.method(), url: request.url(), body: request.postDataJSON() });
          return route.fulfill({ json: { url: downloadUrl } });
        });
        await page.evaluate(() => { window.portalSaveDeviceMode = 'desktop'; });
        for (const theme of ['normal', 'eva']) {
          await applyCoverageTheme(page, theme);
          const before = fileCalls.length;
          page.once('dialog', dialog => dialog.accept());
          const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), cello.click()]);
          expect(download.suggestedFilename()).toBe('cello.pdf');
          expect(await download.failure()).toBeNull();
          expect(download.url()).toBe(downloadUrl);
          expect(await readFile(await download.path())).toEqual(downloadPdf);
          expect(fileCalls.slice(before)).toEqual([{ method: 'GET', path: downloadPath }]);
        }
      } finally {
        await page.unroute(downloadUrl);
        await new Promise(resolve => server.close(resolve));
      }
      const ticket = {
        method: 'POST', url: new URL('/api/sheets/tickets', page.url()).href,
        body: { kind: 'file', id: secondSheet.id },
      };
      expect(downloadCalls).toEqual([ticket, ticket]);
      await page.evaluate(() => { delete window.portalSaveDeviceMode; });

      await applyCoverageTheme(page, 'eva');
      await library.locator('#memberSheetFilterClearBtn').click();
      await expect(part).toHaveValue('');
      await expect(violin).toHaveCount(1);
      await expect(cello).toHaveCount(1);
      await applyCoverageTheme(page, 'normal');
    });

    await test.step('チラシ配布の保存と再取得 at ' + width + 'px', async () => {
      const path = '/api/extra/flyer_distribution_assignments';
      const requests = [];
      let assignments = [];
      await page.route('**' + path, route => {
        const request = route.request();
        const method = request.method();
        const body = request.postData();
        requests.push({ method, url: request.url(), body });
        if (method === 'POST') {
          assignments = [{ id: 81, ...request.postDataJSON() }];
          return route.fulfill({ json: assignments[0] });
        }
        return route.fulfill({ json: assignments });
      });
      await page.route('**' + path + '/81', route => {
        const request = route.request();
        if (request.method() !== 'DELETE') return route.fallback();
        requests.push({ method: request.method(), url: request.url(), body: request.postData() });
        assignments = [];
        return route.fulfill({ json: {} });
      });
      await openCoverageMenu(page, 'チラシ配布', width);
      const row = page.locator('[data-flyer-assignment-row]').filter({ hasText: '市民公民館' });
      const note = row.locator('.flyer-assignment-note');
      const saves = [];
      const deletions = [];
      for (const theme of ['normal', 'eva']) {
        await applyCoverageTheme(page, theme);
        await expect(row.locator('.flyer-assignment-id')).toHaveValue('');
        await row.locator('.flyer-distributed-member-id').selectOption('1');
        await row.locator('.flyer-distributed-date').fill('2026-12-16');
        await note.fill('受付に十部');
        const from = requests.length;
        await row.locator('.flyer-assignment-save-btn').click();
        await expect(row.locator('.flyer-assignment-id')).toHaveValue('81');
        await expect(row).toContainText('登録済み備考: 受付に十部');
        const saved = requests.slice(from);
        expect(saved.map(request => request.method)).toEqual(['POST', 'GET']);
        expect(saved.map(request => new URL(request.url).pathname)).toEqual([path, path]);
        expect(JSON.parse(saved[0].body)).toMatchObject({
          performance_id: id, flyer_distribution_id: 1, distributed_member_id: '1',
          distributed_date: '2026-12-16', note: '受付に十部',
        });
        saves.push(saved);
        const remove = row.locator('.flyer-assignment-delete-btn');
        page.once('dialog', dialog => dialog.accept());
        const beforeDeletion = requests.length;
        await remove.click();
        await expect(row.locator('.flyer-assignment-id')).toHaveValue('');
        await expect(remove).toBeDisabled();
        deletions.push(requests.slice(beforeDeletion));
      }
      expect(saves[1]).toEqual(saves[0]);
      expect(deletions).toEqual(Array.from({ length: 2 }, () => [
        { method: 'DELETE', url: new URL(path + '/81', page.url()).href, body: null },
        { method: 'GET', url: new URL(path, page.url()).href, body: null },
      ]));
      await applyCoverageTheme(page, 'normal');
    });

    for (const [label, id, entry, action, input, savedText] of [
      ['練習指示', 'memberPracticeInstructionInfo', '[data-practice-piece]', '#memberPracticeInstructionActionBtn',
        '#memberPracticeInstructionNotes', '冒頭の弓順をそろえる'],
      ['楽曲情報', 'memberPieceInfo', '[data-piece-info-piece]', '#memberPieceInfoActionBtn',
        '#memberPieceInfoDescription', '楽曲解説 https://example.org/'],
    ]) {
      await openCoverageMenu(page, label, width);
      const surface = page.locator('#' + id);
      await surface.locator(entry).first().click();
      await expect(surface).toContainText(savedText);
      await compareThemeRoundTrip(page, surface, testInfo, id + '-detail');
      await surface.locator(action).click();
      const editor = surface.locator(input);
      await expect(editor).toHaveValue(savedText);
      await editor.fill('入力途中の文章');
      await compareThemeRoundTrip(page, surface, testInfo, id + '-edit', async () => {
        await expect(editor).toHaveValue('入力途中の文章');
      });
    }

    for (const [label, detailId, listId, title, select, radio, value, save, resource] of [
      ['イベント調整', 'memberEventDetailView', 'memberEventList', event.title, '#eventResponseStatus',
        '不参加', '不参加', '#eventResponseSaveBtn', 'event_responses'],
      ['日程調整', 'memberDateAdjustmentDetailView', 'memberDateAdjustmentList', '合宿候補', '.date-adjustment-my-status',
        '○ 参加可', 'ok', '#dateAdjustmentSaveResponseBtn', 'date_adjustment_responses'],
    ]) {
      await openCoverageMenu(page, label, width);
      const detail = page.locator('#' + detailId);
      await page.locator('#' + listId).getByRole('button', { name: new RegExp(title) }).click();
      const source = detail.locator(select);
      await source.selectOption(value);
      await compareThemeRoundTrip(page, detail, testInfo, detailId, async () => {
        await expect(source).toHaveValue(value);
      }, async () => {
        await expect(detail.getByRole('radio', { name: radio, exact: true })).toBeChecked();
        await page.emulateMedia({ media: 'print' });
        try {
          await expect(source).toBeVisible();
          await expect(detail.locator('.eva-view-radios')).toBeHidden();
        } finally {
          await page.emulateMedia({ media: 'screen' });
        }
      });

      const calls = [];
      await page.route('**/api/extra/' + resource, async route => {
        const request = route.request();
        if (request.method() !== 'POST') return route.fallback();
        calls.push({ method: request.method(), url: request.url(), body: request.postDataJSON() });
        await route.fulfill({ json: { id: 99, ...calls.at(-1).body } });
      });
      for (const theme of ['normal', 'eva']) {
        await applyCoverageTheme(page, theme);
        if (theme === 'eva') {
          // Start from a different value so the click must update the select.
          const choices = detail.getByRole('radiogroup');
          await choices.getByRole('radio').first().check();
          await expect(source).not.toHaveValue(value);
          await choices.getByRole('radio', { name: radio, exact: true }).check();
        } else await source.selectOption(value);
        await expect(source).toHaveValue(value);
        await detail.locator(save).click();
        await expect.poll(() => calls.length).toBe(theme === 'normal' ? 1 : 2);
        await expect(detail.locator(save)).toBeEnabled();
      }
      expect(calls).toEqual([calls[0], calls[0]]);
      await applyCoverageTheme(page, 'normal');
      if (resource === 'event_responses') {
        const deletion = detail.locator('#memberEventDeleteBtn');
        await expect(deletion).toBeVisible();
        await applyCoverageTheme(page, 'eva');
        await expect(deletion).toBeVisible();
        await detail.locator('#memberEventBackBtn').click();
        await page.locator('#' + listId).getByRole('button', { name: new RegExp(otherEvent.title) }).click();
        await expect(detail).toContainText(otherEvent.title);
        await expect(deletion).toHaveCount(0);
        await applyCoverageTheme(page, 'normal');
        await expect(deletion).toHaveCount(0);
      }
    }

    await openCoverageMenu(page, '演奏希望曲', width);
    const wishes = page.locator('#memberDesiredPieceTab');
    const genre = wishes.locator('#desiredPieceGenreFilter');
    const allWishes = wishes.getByRole('radio', { name: '全件', exact: true });
    const classicWishes = wishes.getByRole('radio', { name: 'クラシック', exact: true });
    const otherWishes = wishes.getByRole('radio', { name: 'クラシック以外', exact: true });
    await applyCoverageTheme(page, 'eva');
    await expect(allWishes).toBeChecked();
    await allWishes.focus();
    await page.keyboard.press('ArrowDown');
    await expect(genre).toHaveValue('classic');
    await expect(classicWishes).toBeChecked();
    await expect(classicWishes).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(genre).toHaveValue('other');
    await expect(otherWishes).toBeChecked();
    await expect(otherWishes).toBeFocused();
    await expect(wishes.getByText('別の団員の希望曲', { exact: true })).toBeVisible();
    await expect(wishes.locator('.desired-piece-edit-btn')).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expect(genre).toHaveValue('');
    await expect(allWishes).toBeChecked();
    await expect(allWishes).toBeFocused();
    const wishEdit = wishes.locator('.desired-piece-edit-btn');
    const wishTitle = wishes.locator('#desiredPieceTitle');
    await expect(wishEdit).toHaveCount(1);
    await expect(wishTitle).toBeHidden();
    await wishEdit.click();
    await expect(wishes.locator('.eva-view-disclosure')).toHaveAttribute('aria-expanded', 'true');
    await expect(wishTitle).toBeVisible();
    await expect(wishTitle).toBeFocused();
    await expect(wishTitle).toHaveValue('自分の希望曲');
    await wishTitle.fill('希望曲の編集途中');
    await expect(wishTitle).toHaveValue('希望曲の編集途中');
    await applyCoverageTheme(page, 'normal');
    const wishDraft = async () => {
      await expect(wishes.locator('#desiredPieceId')).toHaveValue('1');
      await expect(wishTitle).toBeVisible();
      await expect(wishTitle).toHaveValue('希望曲の編集途中');
    };
    await compareThemeRoundTrip(page, wishes, testInfo, 'desired-piece-edit', wishDraft, wishDraft);

    const desiredPieces = extras.desired_pieces;
    const ownWish = wishes.getByRole('article').filter({ hasText: '自分の希望曲' });
    const otherWish = wishes.getByRole('article').filter({ hasText: '別の団員の希望曲' });
    const deleteCalls = [];
    await page.route('**/api/portal-file-actor', route => route.fulfill({ json: { scope: 'a'.repeat(64) } }));
    await page.route('**/api/extra/desired_pieces/*', route => {
      const request = route.request();
      if (request.method() !== 'DELETE') return route.fallback();
      deleteCalls.push({ method: request.method(), url: request.url(), body: request.postData() });
      extras.desired_pieces = desiredPieces.filter(item => item.id !== 1);
      return route.fulfill({ json: {} });
    });
    for (const theme of ['normal', 'eva']) {
      await applyCoverageTheme(page, theme);
      const remove = ownWish.getByRole('button', { name: '削除', exact: true });
      await expect(remove).toBeVisible();
      await expect(otherWish.getByRole('button', { name: '削除', exact: true })).toHaveCount(0);
      page.once('dialog', dialog => dialog.accept());
      await remove.click();
      await expect(ownWish).toHaveCount(0);
      await expect(otherWish).toBeVisible();
      expect(deleteCalls).toHaveLength(theme === 'normal' ? 1 : 2);
      if (theme === 'normal') {
        extras.desired_pieces = desiredPieces;
        await page.evaluate(() => loadExtraData(['desiredPieces']));
      }
    }
    const expectedDelete = {
      method: 'DELETE', url: new URL('/api/extra/desired_pieces/1', page.url()).href, body: null,
    };
    expect(deleteCalls).toEqual([expectedDelete, expectedDelete]);
    await applyCoverageTheme(page, 'normal');

    await openCoverageMenu(page, '宣伝', width);
    const promotion = page.locator('#memberPromotionTab');
    await compareThemeImage(page, testInfo, promotion.locator('img.promotion-image'), 'promotion');
    const promotionEdit = promotion.locator('.promotion-edit-btn');
    const promotionTitle = promotion.locator('#promotionTitle');
    await expect(promotionEdit).toHaveCount(1);
    await expect(promotionTitle).toBeHidden();
    await promotionEdit.click();
    await expect(promotion.locator('.eva-view-disclosure')).toHaveAttribute('aria-expanded', 'true');
    await expect(promotionTitle).toBeVisible();
    await expect(promotionTitle).toBeFocused();
    await expect(promotionTitle).toHaveValue('自分の宣伝');
    await promotionTitle.fill('宣伝の編集途中');
    await applyCoverageTheme(page, 'normal');
    const upload = promotion.locator('#promotionImageFile');
    await upload.setInputFiles({ name: 'promotion.webp', mimeType: 'image/webp', buffer: opaqueWebp });
    const selectedFile = () => upload.evaluate(input => input.files[0]?.name);
    await compareThemeRoundTrip(page, promotion, testInfo, 'promotion-edit', async () => {
      await expect(promotionTitle).toHaveValue('宣伝の編集途中');
      expect(await selectedFile()).toBe('promotion.webp');
    }, async () => {
      await expect(promotionTitle).toBeVisible();
      await expect(promotionTitle).toHaveValue('宣伝の編集途中');
      expect(await selectedFile()).toBe('promotion.webp');
    });
    await test.step('宣伝画像の取得失敗からの復帰と編集中の入力 at ' + width + 'px', async () => {
      let fail = true;
      const reads = [];
      await page.route('**/api/extra/promotions', route => {
        const request = route.request();
        if (request.method() !== 'GET') return route.fallback();
        reads.push({ method: request.method(), url: request.url(), body: request.postData() });
        const promotions = fail
          ? extras.promotions.map(item => item.image_url
            ? { ...item, image_url: '/static/theme-test/promotion-unavailable.webp' } : item)
          : extras.promotions;
        return route.fulfill({ json: promotions });
      });
      await applyCoverageTheme(page, 'eva');
      const reload = promotion.locator('#promotionReloadBtn');
      await reload.click();
      const imageError = promotion.getByText('画像を取得できませんでした。再読み込みしてください');
      await expect(imageError).toBeVisible();
      fail = false;
      await reload.click();
      await expect(imageError).toBeHidden();
      await expect(promotion.getByAltText('宣伝画像', { exact: true })).toBeVisible();
      await expect(promotion.getByRole('heading', { name: '自分の宣伝' })).toBeVisible();
      await expect(promotionTitle).toHaveValue('宣伝の編集途中');
      expect(await selectedFile()).toBe('promotion.webp');
      const read = { method: 'GET', url: new URL('/api/extra/promotions', page.url()).href, body: null };
      expect(reads).toEqual([read, read]);
      await applyCoverageTheme(page, 'normal');
    });

    await openCoverageMenu(page, '団員紹介', width);
    const profile = page.locator('#memberIntroInfo');
    await profile.locator('.member-profile-edit-btn').click();
    await profile.locator('#profileComment').fill('プロフィールの編集中');
    await compareThemeRoundTrip(page, profile, testInfo, 'profile-edit', async () => {
      await expect(profile.locator('#profileComment')).toHaveValue('プロフィールの編集中');
    });

    await page.locator('#portalDrawerToggle').click();
    await page.locator('#portalDrawerMenu [data-drawer-action="manual"]').click();
    const manual = page.locator('#memberManualTab');
    await compareThemeRoundTrip(page, manual, testInfo, 'manual', undefined, async () => {
      const panels = manual.locator('.eva-view-disclosure');
      await expect(panels).toHaveCount(6);
      const panel = panels.filter({ hasText: 'メニューの開き方' });
      const body = manual.getByText('画面左上のメニューボタンからポータルメニューを開きます。');
      await expect(body).toBeHidden();
      await panel.press('Enter');
      await expect(body).toBeVisible();
      await panel.press('Space');
      await expect(body).toBeHidden();
      const sections = manual.locator('#memberManualInfo > .info-block');
      await expect(sections).toHaveCount(6);
      for (const section of await sections.all()) {
        const toggle = section.locator('.eva-view-disclosure');
        const content = section.locator(':scope > :is(p, ul)');
        if (await toggle.getAttribute('aria-expanded') === 'true') await toggle.press('Enter');
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(content).toBeHidden();
        await toggle.press('Enter');
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        await expect(content).toBeVisible();
        await toggle.press('Space');
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(content).toBeHidden();
      }
    });
    await expect(manual.locator('#memberManualInfo > .info-block > :is(p, ul):visible')).toHaveCount(6);
    await applyCoverageTheme(page, 'eva');

    const transfer = gate();
    await page.route('**/api/recordings/download-zip/info?*', async (route) => {
      await transfer.promise;
      return route.fulfill({ status: 503, json: { detail: '録音ZIPを取得できません' } });
    });
    // A silent, 30-second PCM WAV makes pause and theme switching independent of network audio.
    const wave = Buffer.alloc(44 + 30 * 8000 * 2);
    wave.write('RIFF', 0);
    wave.writeUInt32LE(wave.length - 8, 4);
    wave.write('WAVEfmt ', 8);
    wave.writeUInt32LE(16, 16);
    wave.writeUInt16LE(1, 20);
    wave.writeUInt16LE(1, 22);
    wave.writeUInt32LE(8000, 24);
    wave.writeUInt32LE(16000, 28);
    wave.writeUInt16LE(2, 32);
    wave.writeUInt16LE(16, 34);
    wave.write('data', 36);
    wave.writeUInt32LE(wave.length - 44, 40);
    await page.route('**/api/recordings/play/**', (route) => {
      const range = route.request().headers().range;
      const headers = { 'Accept-Ranges': 'bytes' };
      if (!range) return route.fulfill({ headers, contentType: 'audio/wav', body: wave });

      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      const start = match ? Number(match[1]) : wave.length;
      const end = match?.[2] ? Math.min(Number(match[2]), wave.length - 1) : wave.length - 1;
      if (start > end) {
        return route.fulfill({ status: 416, headers: { ...headers, 'Content-Range': `bytes */${wave.length}` } });
      }
      return route.fulfill({
        status: 206, contentType: 'audio/wav',
        headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${wave.length}` },
        body: wave.subarray(start, end + 1),
      });
    });
    await openCoverageMenu(page, '録音部屋', width);
    const recordings = page.locator('#memberRecordingTab');
    const filter = recordings.locator('#memberRecordingQueryFilter');
    const dateGroup = recordings.locator('.recording-date-group').first();
    const dateDownload = dateGroup.locator(':scope > summary .recording-bulk-download-btn');
    await expect(dateDownload).toBeVisible();
    await filter.fill('fixture-no-matching-recording');
    await expect(recordings.locator('.recording-date-group')).toHaveCount(0);
    await recordings.locator('#memberRecordingFilterClearBtn').click();
    await expect(filter).toHaveValue('');
    await expect(dateDownload).toBeVisible();
    await expect(dateGroup).toHaveJSProperty('open', true);
    const pieceGroup = dateGroup.locator('.recording-piece-group').first();
    const pieceHeading = pieceGroup.locator('summary .sheet-library-heading');
    const play = pieceGroup.locator('.play-recording-btn').first();
    // Clearing the filter rebuilds the list with each piece collapsed.
    await expect(pieceGroup).toHaveJSProperty('open', false);
    await expect(play).toHaveCount(1);
    await expect(play).toBeHidden();
    await expect(pieceHeading).toHaveText(BOOTSTRAP_DATA.recordings.files[0].piece);
    await pieceHeading.click();
    await expect(pieceGroup).toHaveJSProperty('open', true);
    await expect(play).toBeVisible();
    await play.click();
    await expect(play).toHaveText('一時停止');
    await expect(play).toHaveCSS('border-top-color', 'rgb(240, 135, 36)');
    const audio = recordings.locator('.recording-player-area audio');
    const playback = recordings.locator('.eva-recording-bar');
    await expect(playback).toBeVisible();
    const seek = playback.getByRole('slider', { name: '再生位置' });
    await expect(seek).toBeEnabled();
    await expectWithinPageWidth(seek);
    await expect(playback.locator('.eva-recording-time')).toContainText('/ 0:30');
    await playback.getByRole('button', { name: '一時停止', exact: true }).click();
    await expect(audio).toHaveJSProperty('paused', true);
    await expect.poll(() => audio.evaluate((element) => {
      const { seekable } = element;
      for (let i = 0; i < seekable.length; i += 1) {
        if (seekable.start(i) <= 10 && 10 <= seekable.end(i)) return true;
      }
      return false;
    })).toBe(true);
    const expectSeekComplete = async (position) => {
      await expect.poll(() => audio.evaluate(element => ({
        seeking: element.seeking, position: element.currentTime,
      }))).toEqual({ seeking: false, position });
    };
    const seekToTen = async () => {
      await seek.evaluate(slider => {
        slider.value = '10';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await expectSeekComplete(10);
    };
    await seekToTen();
    await expect(audio).toHaveJSProperty('currentTime', 10);
    await expect(playback.locator('.eva-recording-time')).toHaveText('0:10 / 0:30');
    await expect(seek).toHaveAttribute('aria-valuetext', '0:10');
    await seek.press('Home');
    await expectSeekComplete(0);
    await expect(playback.locator('.eva-recording-time')).toHaveText('0:00 / 0:30');
    await expect(seek).toHaveAttribute('aria-valuetext', '0:00');
    await seekToTen();
    await playback.getByRole('button', { name: '再生', exact: true }).click();
    await expect(audio).toHaveJSProperty('paused', false);
    expect(await audio.evaluate((element) => element.currentTime)).toBeGreaterThanOrEqual(10);
    await expectPageWidth(page);
    const nativeControls = playback.getByRole('button', { name: '標準コントロール' });
    await expect(nativeControls).toHaveAttribute('aria-expanded', 'false');
    await nativeControls.click();
    await expect(nativeControls).toHaveAttribute('aria-expanded', 'true');
    await expect(audio).toBeVisible();
    await expect(audio).toHaveJSProperty('controls', true);
    const source = await audio.getAttribute('src');
    expect(new URL(source, 'https://portal.test').pathname)
      .toBe(new URL(BOOTSTRAP_DATA.recordings.files[0].play_url, 'https://portal.test').pathname);
    await nativeControls.click();
    await expect(nativeControls).toHaveAttribute('aria-expanded', 'false');
    await expect(audio).toBeHidden();
    const positionBeforeNormal = await audio.evaluate((element) => element.currentTime);
    const playingAudio = await audio.elementHandle();
    await applyCoverageTheme(page, 'normal');
    await expect(pieceGroup).toHaveJSProperty('open', true);
    await expect(play).toHaveText('一時停止');
    await expect(playback).toHaveCount(0);
    await expect(audio).toBeVisible();
    await expect(audio).toHaveJSProperty('controls', true);
    await expect(audio).toHaveAttribute('src', source);
    await expect(audio).toHaveJSProperty('paused', false);
    expect(await playingAudio.evaluate(element => element === document.querySelector('#songTreeMember audio'))).toBe(true);
    await playingAudio.dispose();
    expect(await audio.evaluate((element) => element.currentTime)).toBeGreaterThanOrEqual(positionBeforeNormal);
    await expect.poll(() => audio.evaluate((element) => element.currentTime)).toBeGreaterThan(positionBeforeNormal);
    await play.click();
    await expect(play).toHaveText('再生');
    await expect(audio).toHaveJSProperty('paused', true);
    // Capture the paused native timeline at its midpoint so Chromium's thumb
    // alignment after a layout change does not shift the progress edge.
    const capturePosition = 15;
    await audio.evaluate((element, position) => {
      element.currentTime = position;
    }, capturePosition);
    await expectSeekComplete(capturePosition);
    await compareThemeRoundTrip(page, recordings, testInfo, 'member-recordings', async () => {
      await expect(pieceGroup).toHaveJSProperty('open', true);
      await expect(play).toHaveText('再生');
      await expect(playback).toHaveCount(0);
      await expect(audio).toBeVisible();
      await expect(audio).toHaveJSProperty('controls', true);
      await expect(audio).toHaveJSProperty('paused', true);
      await expect(audio).toHaveJSProperty('seeking', false);
      await expect(audio).toHaveJSProperty('currentTime', capturePosition);
      await expect(audio).toHaveJSProperty('duration', 30);
      await expect(audio).toHaveAttribute('src', source);
    });
    const dialog = page.locator('.sheet-save-dialog');
    try {
      await dateDownload.click();
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('#sheetSaveStatus')).toHaveText('準備しています...');
      await compareThemeRoundTrip(page, dialog, testInfo, 'recording-save-dialog');
      await applyCoverageTheme(page, 'eva');
      await expect(dialog).toHaveCSS('background-color', 'rgb(26, 18, 21)');
      await expect(dialog.locator('.progress')).toHaveCSS('background-color', 'rgb(48, 32, 25)');
    } finally {
      transfer.release();
    }
    await expect(dialog.locator('#sheetSaveStatus')).toContainText('録音ZIPを取得できません');
    await dialog.locator('#sheetSaveClose').click();
    await expect(dialog).toBeHidden();
  });

  for (const [permission, menu, panel] of [
    ['管理者', '管理者メニュー', '#adminPanel'],
    ['システム管理者', 'システム管理', '#systemPanel'],
  ]) {
    test('EVA ' + menu + ' controls at ' + width + 'px', async ({ page }, testInfo) => {
      test.setTimeout(90000);
      await page.setViewportSize({ width, height: 850 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.clock.setFixedTime(new Date(fixedToday));
      await prepare(page, { permission });
      // Keep the form controls and their pseudo-elements at their final
      // colors for both screenshots, including across the theme switches.
      await page.addStyleTag({ content: `
        ${panel} :is(.form-control, .form-select, .form-check-input),
        ${panel} .form-control::file-selector-button { transition: none !important; }
      ` });
      if (permission === 'システム管理者') {
        const columns = Array.from({ length: 9 }, (_, index) => 'measurement_' + (index + 1));
        await page.route('**/api/system/environment/status', (route) => route.fulfill({ json: {
          current_environment: 'TEST',
        } }));
        for (const kind of ['release', 'sync']) {
          await page.route('**/api/system/' + kind + '/history', (route) => route.fulfill({ json: { items: [] } }));
        }
        await page.route('**/api/system/database/tables', (route) => route.fulfill({ json: { tables: ['fixture_measurements'] } }));
        await page.route('**/api/system/database/records?*', (route) => route.fulfill({ json: {
          total: 1, columns, rows: [Object.fromEntries(columns.map((column) => [column, -12345.678]))],
        } }));
        await page.route('**/api/system/readiness-summary', (route) => route.fulfill({ json: {
          checks: [
            { key: 'ready', label: '正常', passed: true },
            { key: 'release_files', label: '必須', passed: false },
            { key: 'review', label: '要確認', passed: false },
          ],
        } }));
      }
      await login(page);
      await openCoverageMenu(page, menu, width);
      const section = page.locator(panel);
      await expect(section).toBeVisible();
      if (permission === '管理者') {
        await expect(section.locator('#perfListItems')).toContainText(BOOTSTRAP_DATA.performances[0].title);
      }
      const activeCard = section.locator(':scope > .tab-content:visible .card').first();
      const system = permission === 'システム管理者';
      const tabId = system ? 'systemAuthTab' : 'performanceTab';
      const activeTab = section.locator(':scope > .tab-content:visible');
      const expectManagementCapture = async () => {
        await expect(page.locator('#portalStartupPanel')).toBeHidden();
        await expect(activeTab).toHaveAttribute('id', tabId);
        await expect(section.locator(`[data-tab="${system ? 'system-auth' : 'performance'}"]`)).toHaveClass(/\bactive\b/);
        if (system) {
          await expect(activeCard.locator('#authDeviceListItems')).toHaveText('認証済み端末はまだありません');
        } else {
          await expect(activeCard.locator('#perfListItems')).toContainText(BOOTSTRAP_DATA.performances[0].title);
        }
      };
      await compareThemeRoundTrip(page, activeCard, testInfo, 'management', expectManagementCapture);
      await applyCoverageTheme(page, 'eva');
      if (permission === '管理者') {
        const concert = BOOTSTRAP_DATA.performances[0];
        await section.locator('#perfListItems').getByText(concert.title, { exact: true }).click();
        await expect(section.locator('#perfTitle')).toHaveValue(concert.title);
        await expect(section.locator('#perfDate')).toHaveValue(concert.date);
        await section.locator('#editPerfBtn').click();
        await expect(section.locator('#perfTitle')).toHaveValue('');
      }
      const tabs = section.locator(':scope > .toolbar button[data-tab]:visible');
      if (permission === 'システム管理者') await expect(section.locator('#systemEnvironmentMenuBtn')).toBeVisible();
      const keys = await tabs.evaluateAll((buttons) => buttons.map((button) => button.dataset.tab));
      const checkTab = async (key) => {
        const tab = tabs.and(section.locator('[data-tab="' + key + '"]'));
        await tab.click();
        await expect(tab).toHaveClass(/\bactive\b/);
        await expect(section.locator(':scope > .tab-content:visible')).toHaveCount(1);
        await expect(tab).toHaveCSS('background-color', 'rgb(240, 135, 36)');
        await expect(tab).toHaveCSS('color', 'rgb(6, 4, 5)');
        await expectPageWidth(page);
      };
      // Inspect the database cells on their first render, after checking readiness.
      for (const key of keys.filter((key) => key !== 'system-database')) {
        await checkTab(key);
        if (key === 'system-environment') {
          const environment = section.locator('#environmentCurrentEnvironment');
          await expect(environment).toBeVisible();
          await expect(environment).toHaveValue('TEST');
          await expect(environment).toHaveAttribute('readonly', '');
          await expect(environment).toHaveCSS('background-color', 'rgb(48, 32, 25)');
          await expect(environment).toHaveCSS('color', 'rgb(207, 187, 174)');
        }
      }
      const tabKey = panel === '#adminPanel' ? 'performance-day-admin' : 'system-readiness';
      await section.locator('[data-tab="' + tabKey + '"]').click();
      const th = section.locator('.table-light th:visible').first();
      await expect(th).toHaveCSS('background-color', 'rgb(48, 32, 25)');
      await expect(th).toHaveCSS('color', 'rgb(244, 232, 220)');
      if (permission === 'システム管理者') {
        for (const [label, color] of [['OK', '#5ee39b'], ['必須', '#e31c18'], ['要確認', '#f08724']]) {
          const badge = section.locator('#readinessChecks td:first-child .badge').filter({ hasText: new RegExp('^' + label + '$') });
          await expect(badge).toHaveCSS('background-color', 'rgb(6, 4, 5)');
          expect(await badge.evaluate((node) => getComputedStyle(node).getPropertyValue('--eva-status').trim())).toBe(color);
        }
        await expect(section.getByRole('button', { name: 'データベース', exact: true })).toBeVisible();
        await checkTab('system-database');
        const table = section.locator('#databaseRecordsTable');
        const cells = table.locator('tbody td');
        await expect(section.locator('#databaseStatus')).toContainText('fixture_measurements: 1-1 / 1');
        await expect(cells).toHaveText(Array(9).fill('-12345.678'));
        await expect(cells.first()).toHaveCSS('color', 'rgb(244, 232, 220)');
        await expect(cells.first()).toHaveCSS('background-color', 'rgb(6, 4, 5)');
        // This table is read-only. Exercise the shared selected-row style on
        // the rendered cells without giving the database view a new action.
        const rowStyles = await table.locator('tbody tr').evaluate((row) => {
          const readShadow = () => getComputedStyle(row.cells[0]).boxShadow;
          const normal = readShadow();
          row.setAttribute('aria-selected', 'true');
          const selected = readShadow();
          row.removeAttribute('aria-selected');
          return { normal, selected, restored: readShadow() };
        });
        expect(rowStyles.selected).toContain('rgb(48, 32, 25)');
        expect(rowStyles.normal).not.toContain('rgb(48, 32, 25)');
        expect(rowStyles.restored).toBe(rowStyles.normal);
        const select = section.locator('#databaseTableSelect');
        await expect(select).toHaveValue('fixture_measurements');
        await expect(select).toHaveCSS('background-image', /%23f4e8dc/);
        const previous = section.locator('#databasePrevBtn');
        await expect(previous).toBeDisabled();
        await expect(previous).toHaveCSS('background-color', 'rgb(26, 18, 21)');
        if (width === 390) {
          const scroll = await table.evaluate((node) => {
            const wrapper = node.closest('.table-responsive');
            wrapper.scrollLeft = wrapper.scrollWidth;
            return wrapper.scrollLeft;
          });
          expect(scroll).toBeGreaterThan(0);
          const cellsStayOnOneLine = await cells.evaluateAll((nodes) => nodes.every((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return getComputedStyle(node).overflowWrap === 'normal' && range.getClientRects().length === 1;
          }));
          expect(cellsStayOnOneLine).toBe(true);
        }
        await expectPageWidth(page);
      } else {
        const field = section.locator('#performanceDayCostumeFemaleUpper');
        await field.focus();
        await expect(field).toHaveCSS('border-top-color', 'rgb(240, 135, 36)');
        await field.evaluate((input) => input.setAttribute('aria-invalid', 'true'));
        await expect(field).toHaveCSS('border-top-color', 'rgb(255, 143, 139)');
      }
    });
  }
}



// An opaque white page with a black line, matching the bowing image format
// sent by the server after compositing and encoding the upload.
const opaqueWebp = Buffer.from(
  'UklGRl4AAABXRUJQVlA4TFIAAAAvP8AJAA8w//M///MfeGBU27aS7wyJQBSiaTBpQgSG7hw8QET/Fblt27BTx3xj/mzlEE5Q4ynBYzZ4CiYEzAo0cziKmBn4TM6YMF8YHmaaf2MG',
  'base64',
);

function themeFixturePdf() {
  const drawing = '0.2 0.4 0.8 rg 61 79 306 370 re f';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>',
    '<< /Length ' + drawing.length + ' >>\nstream\n' + drawing + '\nendstream',
  ];
  let document = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(document.length);
    document += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const xref = document.length;
  document += 'xref\n0 5\n0000000000 65535 f \n';
  for (const offset of offsets) document += String(offset).padStart(10, '0') + ' 00000 n \n';
  return Buffer.from(document + 'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
}

for (const width of [1440, 390]) {
  test('EVA keeps sheet, bowing and album content pixels at ' + width + 'px', async ({ page }, testInfo) => {
    test.setTimeout(120000);
    await page.setViewportSize({ width, height: 850 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.clock.setFixedTime(new Date(fixedToday));
    const concert = BOOTSTRAP_DATA.performances[0];
    const piece = 'ベト5';
    const sheet = {
      id: 1, name: 'Score.pdf', piece, part: 'Violin', performance_id: concert.id,
      view_url: '/api/sheets/view/eva.pdf',
    };
    const image = {
      id: 71, kind: 'image', name: '弓順.webp', part: '1st Violin', piece,
      performance_id: concert.id, performance_title: concert.title, revision: 1,
    };
    const pdf = { ...image, id: 72, kind: 'pdf', name: '弓順.pdf' };
    const sheetList = { files: [sheet] };
    const album = { id: 1, event_name: '練習写真', photos: [{ id: 2, filename: '練習.webp' }] };
    const wish = {
      id: 41, title: 'スコア付き希望曲', member_id: 1, genre: 'クラシック',
      reference_score_url: '/api/sheets/view/eva.pdf',
    };
    const state = await prepare(page, {
      permission: '一般',
      businessData: {
        ...BOOTSTRAP_DATA,
        sheets: sheetList,
        extras: { ...BOOTSTRAP_DATA.extras, albums: [album], desired_pieces: [wish] },
      },
    });
    const pdfBytes = themeFixturePdf();
    const pdfFailure = gate();
    let rejectSheet = false;
    await page.route('**/api/sheets', (route) => route.fulfill({ json: sheetList }));
    await page.route('**/api/sheets/view/eva.pdf', async (route) => {
      if (rejectSheet) {
        await pdfFailure.promise;
        return route.fulfill({ status: 404 });
      }
      return route.fulfill({ contentType: 'application/pdf', body: pdfBytes });
    });
    await page.route('**/api/bowings**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/bowings') {
        return route.fulfill({ json: { files: [image, pdf], parts: ['1st Violin'], editable_parts: [] } });
      }
      if (path === '/api/bowings/72/file') return route.fulfill({ contentType: 'application/pdf', body: pdfBytes });
      return route.fulfill({ contentType: 'image/webp', body: opaqueWebp });
    });
    await page.route('**/api/extra/albums', (route) => route.fulfill({ json: [album] }));
    await page.route('**/api/extra/desired_pieces', (route) => route.fulfill({ json: [wish] }));
    const photoRequests = [];
    await page.route('**/api/albums/1/photos/2**', (route) => {
      photoRequests.push(new URL(route.request().url()).pathname);
      return route.fulfill({ contentType: 'image/webp', body: opaqueWebp });
    });

    await login(page);
    const openSheet = async () => {
      await openCoverageMenu(page, '楽譜ライブラリ', width);
      const summary = page.locator('.sheet-piece-details summary').first();
      if (await summary.evaluate((element) => !element.parentElement.open)) await summary.click();
      await page.locator('[data-sheet-view="1"]').click();
    };
    await openSheet();
    const canvas = page.locator('#sheetViewerPages canvas');
    const comparePdf = async (label) => {
      await expect(page.locator('#sheetViewerStatus')).toHaveText('1ページ');
      await expect(canvas).toBeVisible();
      const pdfRequests = () => state.featureRequests.filter(entry => {
        const [, url] = JSON.parse(entry);
        return ['/api/sheets/view/eva.pdf', '/api/bowings/72/file'].includes(new URL(url).pathname);
      });
      const originalRequests = pdfRequests();
      expect(originalRequests.length).toBeGreaterThan(0);
      const viewer = page.locator('#memberSheetViewerTab');
      const body = viewer.locator('.sheet-viewer-body');
      const originalTabIndex = await body.getAttribute('tabindex');
      await compareThemeRoundTrip(page, viewer, testInfo, label + '-viewer', undefined, async () => {
        await expect(viewer.locator('.eva-view-subtitle')).toHaveText('SCORE VIEWER');
        await expect(body).toHaveAttribute('tabindex', '0');
      });
      expect(await body.getAttribute('tabindex')).toBe(originalTabIndex);
      const pixels = () => canvas.evaluate((element) => element.toDataURL());
      const sample = await canvas.evaluate((element) => Array.from(element.getContext('2d')
        .getImageData(Math.floor(element.width / 4), Math.floor(element.height * 3 / 4), 1, 1).data));
      expect(sample).toEqual([51, 102, 204, 255]);
      const normal = await pixels();
      const pageLabel = page.locator('.sheet-viewer-page-label');
      await page.emulateMedia({ media: 'print' });
      const normalPrintBackground = await pageLabel.evaluate((element) => getComputedStyle(element).backgroundColor);
      await page.emulateMedia({ media: 'screen' });
      await applyCoverageTheme(page, 'eva');
      // Render a new canvas at the same scale. A comparison of the original
      // canvas buffer would miss theme-dependent changes during PDF rendering.
      await page.evaluate(() => {
        const { url, scale } = window.portalPdfViewer.current();
        return window.renderPdfViewer(url, scale);
      });
      await expect(page.locator('#sheetViewerStatus')).toHaveText('1ページ');
      await expect(canvas).toHaveCSS('background-color', 'rgb(255, 255, 255)');
      await expect(canvas).toHaveCSS('filter', 'none');
      await expect(canvas).toHaveCSS('opacity', '1');
      await expect(pageLabel).toHaveCSS('background-color', 'rgb(26, 18, 21)');
      const eva = await pixels();
      if (eva !== normal) {
        await Promise.all([
          writeFile(testInfo.outputPath(label + '-normal.png'), Buffer.from(normal.split(',')[1], 'base64')),
          writeFile(testInfo.outputPath(label + '-eva.png'), Buffer.from(eva.split(',')[1], 'base64')),
        ]);
      }
      expect(eva === normal, label + ' pixels').toBe(true);
      await page.emulateMedia({ media: 'print' });
      try {
        await expect(pageLabel).toHaveCSS('background-color', normalPrintBackground);
        expect(await pixels(), label + ' canvas pixels in print media').toBe(normal);
      } finally {
        await page.emulateMedia({ media: 'screen' });
      }
      const fit = viewer.getByRole('button', { name: '幅に合わせる', exact: true });
      const canvasWidth = () => canvas.evaluate((element) => element.getBoundingClientRect().width);
      const horizontalOverflow = () => body.evaluate(element => element.scrollWidth - element.clientWidth);
      await fit.click();
      await expect(page.locator('#sheetViewerStatus')).toHaveText('1ページ');
      const fittedWidth = await canvasWidth();
      const fittedBitmapWidth = await canvas.evaluate(element => element.width);
      await expect.poll(horizontalOverflow).toBeLessThanOrEqual(1);
      await viewer.locator('#sheetViewerZoomIn').click();
      await expect(page.locator('#sheetViewerStatus')).toHaveText('1ページ');
      await expect.poll(canvasWidth).toBeGreaterThan(fittedWidth);
      await expect.poll(() => canvas.evaluate(element => element.width)).toBeGreaterThan(fittedBitmapWidth);
      await expect(body).toHaveCSS('overflow-x', 'auto');
      await expect.poll(horizontalOverflow).toBeGreaterThan(0);
      await body.focus();
      await expect(body).toBeFocused();
      await body.press('ArrowRight');
      await expect.poll(() => body.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
      expect(await body.evaluate(element => {
        element.scrollLeft = element.scrollWidth;
        return Math.abs(element.scrollWidth - element.clientWidth - element.scrollLeft);
      })).toBeLessThanOrEqual(1);
      await expectPageWidth(page);
      await fit.click();
      await expect(page.locator('#sheetViewerStatus')).toHaveText('1ページ');
      await expect.poll(canvasWidth).toBe(fittedWidth);
      await expect.poll(horizontalOverflow).toBeLessThanOrEqual(1);
      await expectPageWidth(page);
      await applyCoverageTheme(page, 'normal');
      expect(pdfRequests()).toEqual(originalRequests);
    };
    await comparePdf('sheet-pdf');
    await page.locator('#sheetViewerBackBtn').click();

    rejectSheet = true;
    await applyCoverageTheme(page, 'eva');
    const status = page.locator('#sheetViewerStatus');
    try {
      await openSheet();
      await expect(status).toHaveText('楽譜を読み込み中...');
      await expect(status).toHaveCSS('color', 'rgb(207, 187, 174)');
    } finally {
      pdfFailure.release();
    }
    const retry = status.getByRole('button', { name: '再試行' });
    await expect(retry).toBeVisible();
    await expect(retry).toHaveCSS('border-top-color', 'rgb(240, 135, 36)');
    await expect(canvas).toHaveCount(0);
    rejectSheet = false;
    await retry.click();
    await expect(status).toHaveText('1ページ');
    await expect(canvas).toBeVisible();
    await page.locator('#sheetViewerBackBtn').click();
    await applyCoverageTheme(page, 'normal');

    await openCoverageMenu(page, 'パート情報', width);
    await page.locator('#memberPartInfo').getByRole('button', { name: 'ボウイング', exact: true }).click();
    const bowing = page.locator('#memberBowingInfo');
    for (const name of [piece, '1st Violin']) {
      const summary = bowing.locator('summary').filter({ hasText: new RegExp('^' + name + '$') });
      await expect(summary).toBeVisible();
      if (await summary.evaluate((node) => !node.closest('details').open)) await summary.click();
    }
    const canRegister = bowing.getByRole('button', { name: 'ボウイングを登録' });
    const expectReadOnlyBowing = async () => {
      await expect(canRegister).toBeHidden();
      await expect(bowing.getByRole('button', { name: /弓順\.webp/ })).toBeVisible();
    };
    await compareThemeRoundTrip(page, page.locator('#memberBowingTab'), testInfo, 'bowing-list',
      expectReadOnlyBowing, expectReadOnlyBowing);
    await bowing.getByRole('button', { name: /弓順\.webp/ }).click();
    const overlay = page.getByRole('dialog', { name: image.name });
    await compareThemeRoundTrip(page, overlay, testInfo, 'bowing-image-viewer');
    await compareThemeImage(page, testInfo, overlay.getByRole('img'), 'bowing', async () => {
      await expect(overlay).toHaveCSS('background-color', 'rgb(6, 4, 5)');
    });
    await overlay.getByRole('button', { name: '拡大', exact: true }).click();
    await expect.poll(() => overlay.locator('.bowing-image-viewport').evaluate((element) => element.scrollWidth - element.clientWidth))
      .toBeGreaterThan(0);
    await expectPageWidth(page);
    await page.evaluate(() => { window.portalSaveDeviceMode = 'mobile'; });
    await overlay.getByRole('button', { name: 'DL', exact: true }).click();
    const bowingSave = page.locator('.sheet-save-backdrop.bowing-save .sheet-save-dialog');
    await expect(bowingSave).toContainText(image.name);
    await expect(bowingSave).toHaveCSS('border-top-width', '2px');
    await applyCoverageTheme(page, 'normal');
    await compareThemeRoundTrip(page, bowingSave, testInfo, 'bowing-save-dialog');
    await bowingSave.getByRole('button', { name: '閉じる' }).click();
    await expect(bowingSave).toHaveCount(0);
    await page.evaluate(() => { delete window.portalSaveDeviceMode; });
    await page.keyboard.press('Escape');
    await applyCoverageTheme(page, 'normal');
    await bowing.locator('.list-group-item').filter({ hasText: pdf.name }).getByRole('button', { name: '表示', exact: true }).click();
    await comparePdf('bowing-pdf');
    await page.locator('#sheetViewerMenuBtn').click();

    await openCoverageMenu(page, 'アルバム', width);
    const photo = page.locator('.album-photo-open-btn');
    await compareThemeImage(page, testInfo, photo.locator('img'), 'album-thumbnail', async () => {
      await expect(photo.locator('img')).toHaveAttribute('src', '/api/albums/1/photos/2/thumbnail');
    });
    expect(photoRequests).toEqual(['/api/albums/1/photos/2/thumbnail']);
    await applyCoverageTheme(page, 'normal');
    const viewer = page.locator('#albumPhotoViewer');
    const closePhoto = page.locator('#albumPhotoViewerCloseBtn');
    const original = page.locator('#albumPhotoViewerImage');
    await photo.click();
    await compareThemeRoundTrip(page, viewer, testInfo, 'album-photo-viewer');
    await compareThemeImage(page, testInfo, original, 'album', async () => {
      await closePhoto.click();
      await expect(viewer).toBeHidden();
      await expect(original).not.toHaveAttribute('src');
      await photo.click();
      await expect(original).toHaveAttribute('src', '/api/albums/1/photos/2');
      await expect(viewer).toHaveCSS('background-color', 'rgb(6, 4, 5)');
    });
    expect(photoRequests).toContain('/api/albums/1/photos/2');
    await closePhoto.click();
    await expect(viewer).toBeHidden();

    await applyCoverageTheme(page, 'normal');
    await openCoverageMenu(page, '演奏希望曲', width);
    await page.locator('#memberDesiredPieceTab article')
      .filter({ hasText: wish.title })
      .getByRole('button', { name: '参考スコア', exact: true }).click();
    await expect(page.locator('#sheetViewerTitle')).toHaveText(wish.title);
    await expect(page.locator('#sheetViewerBackBtn')).toBeHidden();
    await comparePdf('desired-piece-reference');
    await page.goBack();
    await expect(page.locator('#memberDesiredPieceTab').getByRole('heading', { name: wish.title })).toBeVisible();
  });
}
