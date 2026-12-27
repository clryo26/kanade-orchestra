const { test, expect } = require('@playwright/test');
const { installPortalApiMocks } = require('./fixtures/mockApi');

const categories = { notices: 'お知らせ', schedules: '練習予定', practice_instructions: '練習指示', piece_infos: '楽曲情報',
  promotions: '宣伝', events: 'イベント調整', maintenance: 'メンテナンス情報', improvements: '改善要望受付', password_resets: 'パスワードリセットの依頼', bowings: 'ボウイング' };

async function prepare(page, permission = '一般', options = {}) {
  await installPortalApiMocks(page, { permission });
  const visible = { ...categories };
  if (permission !== 'システム管理者') {
    delete visible.improvements;
    delete visible.password_resets;
  }
  let preferences = Object.fromEntries(Object.keys(visible).map((key) => [key, true]));
  let failSave = false;
  let subscriptions = 0;
  let subscribed = false;
  const posts = [];
  const settingsReads = [];
  let memberId = 1;
  const member = () => ({ member_id: memberId, member_name: memberId === 1 ? '団員テスト' : '別の団員',
    member_part: 'Violin', permission, authenticated_at: `fixture-login-${memberId}` });
  await page.route('**/api/auth/portal-login', route => {
    memberId = route.request().postDataJSON().name === '別の団員' ? 2 : 1;
    return route.fulfill({ json: { authenticated: true, ...member() } });
  });
  await page.route('**/api/auth/devices/*', route => route.fulfill({ json: { authenticated: true, device: member() } }));
  const moduleLoads = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/static/js/modules/notifications/settings.js') moduleLoads.push(request.url());
  });
  await page.route('**/api/notifications/**', async (route) => {
    const req = route.request();
    if (req.url().includes('/subscriptions')) subscriptions++;
    if (req.url().includes('/subscriptions') && req.method() === 'POST') {
      posts.push(memberId);
      if (options.failPost) return route.fulfill({ status: 500, json: { detail: '登録失敗' } });
      subscribed = true;
      return route.fulfill({ json: { id: 'test-subscription' } });
    }
    if (req.url().includes('/subscriptions') && req.method() === 'DELETE') {
      subscribed = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (req.method() === 'PUT') {
      if (failSave) return route.fulfill({ status: 500, json: { detail: '保存失敗' } });
      preferences = { ...preferences, ...req.postDataJSON().preferences };
      return route.fulfill({ json: { preferences } });
    }
    settingsReads.push(memberId);
    if (options.failSettings) return route.fulfill({ status: 500, json: { detail: '読み込み失敗' } });
    return route.fulfill({ json: { categories: visible, preferences, configured: options.configured || false, subscribed, public_key: options.publicKey || '' } });
  });
  if (options.paused) await page.addInitScript(records => {
    if (sessionStorage.getItem('pushPauseFixture')) return;
    sessionStorage.setItem('pushPauseFixture', '1');
    localStorage.setItem('portalPushPausedByLogout', JSON.stringify(records));
  }, options.paused);
  await page.goto(options.url || '/');
  await login(page, '団員テスト', options.panel);
  return { setFail: () => { failSave = true; }, subscriptions: () => subscriptions, posts, settingsReads, moduleLoads };
}

async function login(page, name = '団員テスト', panel = '#memberPanel') {
  await page.fill('#portalNameInput', name);
  await page.selectOption('#portalPartInput', { label: 'Violin' });
  await page.fill('#portalPasswordInput', 'dummy-pass');
  await page.click('#portalLoginBtn');
  await expect(page.locator(panel)).toBeVisible();
  await expect(page.locator('#portalStartupPanel')).toBeHidden();
}

async function openSettings(page) {
  await page.click('#portalDrawerToggle');
  await page.locator('#portalDrawerMenu').getByRole('button', { name: '通知設定', exact: true }).click();
  await expect(page.locator('#notificationSettingsTab')).toBeVisible();
  await expect(page.locator('#notificationSaveBtn')).toBeEnabled();
}

test('notification preferences persist, default ON and never subscribe automatically', async ({ page }) => {
  const controls = await prepare(page);
  await openSettings(page);
  await expect(page.locator('#notificationCategories input')).toHaveCount(8);
  await expect(page.locator('#notification-improvements')).toHaveCount(0);
  await expect(page.locator('#notification-recordings, #notification-sheets')).toHaveCount(0);
  for (const key of Object.keys(categories).filter((key) => !['improvements', 'password_resets'].includes(key))) {
    await expect(page.locator(`#notification-${key}`)).toBeChecked();
  }
  await page.locator('#notification-schedules').uncheck();
  await page.locator('#notification-practice_instructions').uncheck();
  await page.locator('#notification-promotions').uncheck();
  await page.locator('#notification-bowings').uncheck();
  await page.click('#notificationSaveBtn');
  await expect(page.locator('#notificationStatus')).toHaveText('通知の種類を保存しました。');
  await page.click('#notificationBackBtn');
  await openSettings(page);
  await expect(page.locator('#notification-schedules')).not.toBeChecked();
  await expect(page.locator('#notification-practice_instructions')).not.toBeChecked();
  await expect(page.locator('#notification-promotions')).not.toBeChecked();
  await expect(page.locator('#notification-bowings')).not.toBeChecked();
  expect(controls.subscriptions()).toBe(0);
});

test('failed save is visible and does not change the saved preferences', async ({ page }) => {
  const controls = await prepare(page);
  await openSettings(page);
  controls.setFail();
  await page.locator('#notification-schedules').uncheck();
  await page.click('#notificationSaveBtn');
  await expect(page.locator('#notificationStatus')).toContainText('保存できませんでした');
  await page.click('#notificationBackBtn');
  await openSettings(page);
  await expect(page.locator('#notification-schedules')).toBeChecked();
});

test('system administrators see all ten notification categories', async ({ page }) => {
  await prepare(page, 'システム管理者');
  await openSettings(page);
  await expect(page.locator('#notificationCategories input')).toHaveCount(10);
  await expect(page.locator('#notification-improvements')).toBeChecked();
  await expect(page.locator('#notification-password_resets')).toBeChecked();
});

test('notification launch survives login and opens the existing schedule tab', async ({ page }) => {
  await prepare(page);
  await page.goto('/?notification=member-schedule');
  await expect(page.locator('#memberScheduleTab')).toBeVisible();
  await expect(page).not.toHaveURL(/notification=/);
});

test('external browser parameter preserves password reset notification navigation', async ({ page }) => {
  await prepare(page, 'システム管理者', {
    url: '/?openExternalBrowser=1&notification=admin-member', panel: '#adminPanel',
  });
  await expect(page.locator('#memberTab')).toBeVisible();
  await expect(page).not.toHaveURL(/notification=/);
  await expect(page).toHaveURL(/openExternalBrowser=1/);
});

async function mockBrowserPush(page, permission, { rejectFirstSubscribe = false, permissionResult = 'granted', unsupported = false } = {}) {
  await page.addInitScript(({ permission, rejectFirstSubscribe, permissionResult, unsupported }) => {
    window.pushTestPermissionRequests = 0;
    let subscribeAttempts = 0;
    let sub = null;
    const notification = { permission, requestPermission: async () => {
      window.pushTestPermissionRequests++;
      notification.permission = permissionResult;
      return permissionResult;
    } };
    Object.defineProperty(window, 'Notification', { configurable: true, value: notification });
    const registration = { pushManager: {
      getSubscription: async () => sub,
      subscribe: async (options) => {
        if (++subscribeAttempts === 1 && rejectFirstSubscribe) throw new Error('fixture requires a tap');
        sub = { options, unsubscribe: async () => { sub = null; return true; },
          toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/test', keys: { p256dh: 'test', auth: 'test' } }) };
        return sub;
      }
    } };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
      register: async () => registration, ready: Promise.resolve(registration), getRegistration: async () => registration
    } });
    if (unsupported) Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false });
  }, { permission, rejectFirstSubscribe, permissionResult, unsupported });
}

test('permission is requested only on click and this device can be unsubscribed', async ({ page }) => {
  await mockBrowserPush(page, 'default');
  const publicKey = Buffer.from([4, ...Array(64).fill(1)]).toString('base64url');
  const controls = await prepare(page, '一般', { configured: true, publicKey });
  await openSettings(page);
  expect(await page.evaluate(() => window.pushTestPermissionRequests)).toBe(0);
  expect(controls.subscriptions()).toBe(0);
  await page.click('#notificationEnableBtn');
  await expect(page.locator('#notificationStatus')).toHaveText('この端末で通知を受信できます。');
  await expect(page.locator('#notificationEnableBtn')).toBeDisabled();
  expect(await page.evaluate(() => window.pushTestPermissionRequests)).toBe(1);
  await page.click('#notificationDisableBtn');
  await expect(page.locator('#notificationStatus')).toContainText('通知を受信していません');
  expect(controls.subscriptions()).toBe(2);
});

test('denied permission is displayed without prompting or registering subscriptions', async ({ page }) => {
  await mockBrowserPush(page, 'denied');
  const publicKey = Buffer.from([4, ...Array(64).fill(1)]).toString('base64url');
  const controls = await prepare(page, '一般', { configured: true, publicKey });
  await openSettings(page);
  await expect(page.locator('#notificationStatus')).toContainText('通知が拒否されています');
  await expect(page.locator('#notificationEnableBtn')).toBeDisabled();
  expect(await page.evaluate(() => window.pushTestPermissionRequests)).toBe(0);
  expect(controls.subscriptions()).toBe(0);
});

const publicKey = Buffer.from([4, ...Array(64).fill(1)]).toString('base64url');
const pausedAt = '2026-12-24T00:00:00.000Z';
const readPauses = page => page.evaluate(() => JSON.parse(localStorage.getItem('portalPushPausedByLogout') || '{}'));
const resumeNotice = page => page.locator('#portalPushResumeNotice');
const requestCount = page => page.evaluate(() => window.pushTestPermissionRequests);

async function logout(page) {
  await page.locator('#portalDrawerToggle').click();
  await page.locator('#portalDrawerMenu [data-drawer-action="logout"]').click();
  await expect(page.locator('#portalNameInput')).toBeVisible();
}

async function enablePush(page) {
  await openSettings(page);
  await page.locator('#notificationEnableBtn').click();
  await expect(page.locator('#notificationStatus')).toHaveText('この端末で通知を受信できます。');
}

test('B-1/B-12: ordinary login does not load push settings, but a same-member re-login registers once automatically', async ({ page }) => {
  await mockBrowserPush(page, 'default');
  const control = await prepare(page, '一般', { configured: true, publicKey });
  expect(control.moduleLoads).toEqual([]);
  expect(control.settingsReads).toEqual([]);
  expect(control.posts).toEqual([]);
  await enablePush(page);
  expect(control.posts).toEqual([1]);
  await logout(page);
  expect(control.subscriptions()).toBe(2);
  expect(await readPauses(page)).toEqual({ 1: expect.any(String) });
  await login(page);
  await expect.poll(() => readPauses(page)).toEqual({});
  expect(control.posts).toEqual([1, 1]);
  expect(await requestCount(page)).toBe(1);
  await expect(resumeNotice(page)).toHaveCount(0);
});

for (const failure of ['subscribe', 'settings', 'POST']) {
  test(`B-2: ${failure} failure shows the ordinary notice without a common error toast`, async ({ page }) => {
    await mockBrowserPush(page, 'granted', { rejectFirstSubscribe: failure === 'subscribe' });
    const control = await prepare(page, '一般', {
      configured: true, publicKey, paused: { 1: pausedAt },
      failSettings: failure === 'settings', failPost: failure === 'POST',
    });
    const banner = resumeNotice(page);
    await expect(banner).toContainText('ログアウトしたため、通知が届かなくなっています。');
    await expect(page.locator('#toastArea .alert-danger, #toastArea .alert-warning')).toHaveCount(0);
    expect(control.posts).toEqual(failure === 'POST' ? [1] : []);
    expect(await requestCount(page)).toBe(0);
    expect(await readPauses(page)).toEqual({ 1: pausedAt });
    if (failure === 'subscribe') {
      await banner.getByRole('button', { name: '通知を再開する' }).click();
      await expect(page.locator('#toastArea .alert-success')).toHaveText('この端末の通知を再開しました');
      expect(control.posts).toEqual([1]);
    }
  });
}

test('B-3/B-5: 390px notice comes first, later lasts one page, and the resume button prompts once', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockBrowserPush(page, 'default');
  const control = await prepare(page, '一般', { configured: true, publicKey, paused: { 1: pausedAt } });
  const banner = resumeNotice(page);
  await expect(page.locator('#memberHomeTab .portal-home > :first-child')).toHaveAttribute('id', 'portalPushResumeNotice');
  await expect(banner).toHaveCSS('background-color', 'rgb(255, 248, 216)');
  await expect(banner.getByRole('button')).toHaveCount(2);
  for (const button of await banner.getByRole('button').all()) {
    const bounds = await button.boundingBox();
    expect(bounds.height).toBeGreaterThanOrEqual(44);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  }
  expect(await requestCount(page)).toBe(0);
  await banner.getByRole('button', { name: 'あとで' }).click();
  await expect(banner).toHaveCount(0);
  expect(await readPauses(page)).toEqual({ 1: pausedAt });
  await page.reload();
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: '通知を再開する' }).click();
  await expect(page.locator('#toastArea .alert-success')).toHaveText('この端末の通知を再開しました');
  await expect(banner).toHaveCount(0);
  expect(await requestCount(page)).toBe(1);
  expect(control.posts).toEqual([1]);
  expect(await readPauses(page)).toEqual({});
});

for (const permission of ['default', 'denied']) {
  test(`B-4/B-6: denied explanation and no resume action (starting permission: ${permission})`, async ({ page }) => {
    await mockBrowserPush(page, permission, { permissionResult: 'denied' });
    const control = await prepare(page, '一般', { configured: true, publicKey, paused: { 1: pausedAt } });
    const banner = resumeNotice(page);
    if (permission === 'default') await banner.getByRole('button', { name: '通知を再開する' }).click();
    await expect(banner).toContainText('端末の設定で通知が許可されていません。設定から許可してください。');
    await expect(banner.getByRole('button', { name: '通知を再開する' })).toHaveCount(0);
    await expect(banner.getByRole('button', { name: 'あとで' })).toBeVisible();
    expect(await requestCount(page)).toBe(permission === 'default' ? 1 : 0);
    expect(control.posts).toEqual([]);
  });
}

for (const permission of ['granted', 'default', 'denied']) {
  test(`B-8: server not configured leaves the ${permission} pause record in place`, async ({ page }) => {
    await mockBrowserPush(page, permission);
    const control = await prepare(page, '一般', { configured: false, paused: { 1: pausedAt } });
    await expect.poll(() => control.settingsReads).toEqual([1]);
    await expect(resumeNotice(page)).toHaveCount(0);
    expect(control.posts).toEqual([]);
    expect(await requestCount(page)).toBe(0);
    expect(await readPauses(page)).toEqual({ 1: pausedAt });
  });
}

test('B-7: unsupported browser keeps its pause without fetching settings or offering recovery', async ({ page }) => {
  await mockBrowserPush(page, 'granted', { unsupported: true });
  const control = await prepare(page, '一般', { configured: true, publicKey, paused: { 1: pausedAt } });
  await expect.poll(() => page.evaluate(() => Boolean(window.PortalNotifications))).toBe(true);
  expect(control.settingsReads).toEqual([]);
  expect(control.posts).toEqual([]);
  await expect(resumeNotice(page)).toHaveCount(0);
  expect(await readPauses(page)).toEqual({ 1: pausedAt });
});

test('B-7/B-9: another member can authorize and stop their own notifications while the original member remains paused', async ({ page }) => {
  await mockBrowserPush(page, 'default');
  const control = await prepare(page, '一般', { configured: true, publicKey });
  await enablePush(page);
  await logout(page);
  const originalPauses = await readPauses(page);
  expect(originalPauses).toEqual({ 1: expect.any(String) });
  await login(page, '別の団員');
  await expect(resumeNotice(page)).toHaveCount(0);
  expect(control.posts).toEqual([1]);
  await enablePush(page);
  await logout(page);
  expect(await readPauses(page)).toEqual({ ...originalPauses, 2: expect.any(String) });

  await login(page, '別の団員');
  await expect.poll(() => readPauses(page)).toEqual(originalPauses);
  expect(control.posts).toEqual([1, 2, 2]);
  await openSettings(page);
  await expect(page.locator('#notificationStatus')).toHaveText('この端末で通知を受信できます。');
  await page.locator('#notificationDisableBtn').click();
  await expect(page.locator('#notificationStatus')).toContainText('通知を受信していません');
  await logout(page);
  await login(page, '別の団員');
  await expect(resumeNotice(page)).toHaveCount(0);
  expect(await readPauses(page)).toEqual(originalPauses);
  expect(control.posts).toEqual([1, 2, 2]);
  await logout(page);
  await login(page);
  await expect.poll(() => readPauses(page)).toEqual({});
  expect(control.posts).toEqual([1, 2, 2, 1]);
  await expect(resumeNotice(page)).toHaveCount(0);
});
