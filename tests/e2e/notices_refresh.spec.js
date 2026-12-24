const { test, expect } = require('@playwright/test');
const { installPortalApiMocks } = require('./fixtures/mockApi');

const start = Date.parse('2026-12-24T03:00:00Z');
const notice = (id, title) => ({ id, title, date: '2026-12-24', content: title + ' 本文', created_by_member_id: 1 });
const first = notice(1, '最初のお知らせ');
const home = page => page.locator('#portalHomeAnnouncements');
const history = page => page.locator('#noticeHistoryList');
const getNotices = request => new URL(request.url()).pathname === '/api/notices' && request.method() === 'GET';

async function prepare(page, permission = '一般') {
  await page.clock.setFixedTime(start);
  await installPortalApiMocks(page, { permission });
  const member = { member_id: 1, member_name: '団員テスト', member_part: 'Violin',
    permission, authenticated_at: '2026-12-24T02:00:00Z', theme: 'normal' };
  await page.route('**/api/auth/portal-login', route => route.fulfill({ json: { authenticated: true, ...member } }));
  await page.route('**/api/auth/devices/*', route => route.fulfill({ json: { authenticated: true, device: member } }));
  const gets = [];
  let items = [first];
  let status = 200;
  let gate;
  let deletions = 0;
  await page.route('**/api/notices', async route => {
    const request = route.request();
    if (!getNotices(request)) return route.fallback();
    gets.push([request.method(), new URL(request.url()).pathname, request.postData(), request.headers()['if-none-match']]);
    await gate;
    await route.fulfill(status === 200
      ? { json: items, headers: { ETag: `"notices-${gets.length}"` } }
      : { status, json: { detail: 'テスト用の取得失敗' } });
  });
  await page.route('**/api/notices/1', route => {
    expect(route.request().method()).toBe('DELETE');
    deletions++;
    items = items.filter(item => item.id !== 1);
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/');
  await page.fill('#portalNameInput', '団員テスト');
  await page.selectOption('#portalPartInput', { label: 'Violin' });
  await page.fill('#portalPasswordInput', 'dummy-pass');
  await page.click('#portalLoginBtn');
  await expect(home(page)).toContainText(first.title);
  await expect.poll(() => page.evaluate(() => window.portalRuntimeContext.appState.essentialDataLoaded)).toBe(true);
  expect(gets).toEqual([['GET', '/api/notices', null, undefined]]);
  return {
    gets, setItems: value => { items = value; }, setStatus: value => { status = value; },
    deletions: () => deletions,
    hold: () => {
      let release;
      gate = new Promise(resolve => { release = resolve; });
      return release;
    },
  };
}

async function drawer(page, selector) {
  await page.locator('#portalDrawerToggle').click();
  await page.locator('#portalDrawerMenu').locator(selector).click();
}

const schedule = page => drawer(page, '[data-home-tab="member-schedule"]');
const selectHome = page => page.locator('.navbar-brand').click();
const resume = page => page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow')));

test('normal home refreshes on resume and return, with a 60-second boundary and no refresh on reselection', async ({ page }) => {
  const server = await prepare(page);
  const resumed = notice(2, '復帰後のお知らせ');
  server.setItems([resumed]);
  await page.clock.setFixedTime(start + 59999);
  await resume(page);
  expect(server.gets).toHaveLength(1);
  await page.clock.setFixedTime(start + 60000);
  const outcome = page.waitForResponse(response => getNotices(response.request()));
  await resume(page);
  await outcome;
  await expect(home(page)).toContainText(resumed.title);
  expect(server.gets).toHaveLength(2);

  const returned = notice(3, 'ホームへ戻ったときのお知らせ');
  server.setItems([returned]);
  await schedule(page);
  await expect(page.locator('#memberScheduleTab')).toBeVisible();
  await page.clock.setFixedTime(start + 119999);
  await selectHome(page);
  await expect(home(page)).toContainText(resumed.title);
  expect(server.gets).toHaveLength(2);
  await page.clock.setFixedTime(start + 120000);
  await selectHome(page);
  await expect(home(page)).toContainText(resumed.title);
  expect(server.gets).toHaveLength(2);
  await schedule(page);
  await selectHome(page);
  await expect(home(page)).toContainText(returned.title);
  expect(server.gets).toHaveLength(3);
});

test('browser back refreshes home and forward refreshes the restored notice history', async ({ page }) => {
  const server = await prepare(page);
  await page.locator('#portalNoticeHistoryBtn').click();
  await expect(history(page)).toBeVisible();
  await expect.poll(() => server.gets.length).toBe(2);
  await expect.poll(() => page.evaluate(async () => (
    await window.portalRuntimeContext.dbCache.getEntry('/api/notices')
  )?.etag)).toBe('"notices-2"');
  const later = notice(2, '戻る・進むで更新したお知らせ');
  server.setItems([later]);
  await page.clock.setFixedTime(start + 60000);
  await page.goBack();
  await expect(home(page)).toBeVisible();
  await expect(home(page)).toContainText(later.title);
  expect(server.gets).toHaveLength(3);
  const onForward = notice(3, '進むで開いた一覧のお知らせ');
  server.setItems([onForward]);
  await page.goForward();
  await expect(history(page)).toBeVisible();
  await expect(history(page)).toContainText(onForward.title);
  expect(server.gets).toHaveLength(4);
});

test('returning from administration and the standalone improvement screen refreshes home', async ({ page }) => {
  const server = await prepare(page, '管理者');
  await drawer(page, '[data-home-admin]');
  await expect(page.locator('#adminPanel')).toBeVisible();
  const adminReturn = notice(2, '管理画面から戻った後のお知らせ');
  server.setItems([adminReturn]);
  await page.clock.setFixedTime(start + 60000);
  await selectHome(page);
  await expect(home(page)).toContainText(adminReturn.title);
  expect(server.gets).toHaveLength(2);

  await drawer(page, '[data-drawer-action="improvement"]');
  await expect(page.locator('#improvementSuggestionPanel')).toBeVisible();
  const suggestionReturn = notice(3, '改善案から戻った後のお知らせ');
  server.setItems([suggestionReturn]);
  await page.clock.setFixedTime(start + 120000);
  await page.locator('#improvementSuggestionBackBtn').click();
  await expect(home(page)).toContainText(suggestionReturn.title);
  expect(server.gets).toHaveLength(3);
});

test('history keeps the old list on failure, refreshes within 60 seconds and does not GET after deletion', async ({ page }) => {
  const server = await prepare(page);
  const release = server.hold();
  server.setStatus(500);
  const failed = page.waitForResponse(response => getNotices(response.request()) && response.status() === 500);
  try {
    await page.locator('#portalNoticeHistoryBtn').click();
    await expect(history(page)).toBeVisible();
    await expect(history(page)).toContainText(first.title);
    await expect(home(page)).not.toContainText('お知らせを読み込み中');
  } finally {
    release();
  }
  await failed;
  await expect(page.getByText('お知らせを取得できませんでした', { exact: true })).toBeVisible();
  await expect(history(page)).toContainText(first.title);
  expect(server.gets).toHaveLength(2);

  const edited = { ...first, title: '別端末で編集したお知らせ' };
  const added = notice(2, '別端末で追加したお知らせ');
  server.setStatus(200);
  server.setItems([edited, added]);
  await selectHome(page);
  await page.locator('#portalNoticeHistoryBtn').click();
  await expect(history(page)).toContainText(edited.title);
  await expect(history(page)).toContainText(added.title);
  await expect(home(page)).toContainText(edited.title);
  expect(server.gets).toHaveLength(3);
  await history(page).getByRole('button', { name: new RegExp(edited.title) }).click();
  await expect(page.locator('#notice-detailTab')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#noticeDeleteBtn').click();
  await expect(history(page)).toBeVisible();
  await expect(history(page)).not.toContainText(edited.title);
  await expect(history(page)).toContainText(added.title);
  expect(server.deletions()).toBe(1);
  expect(server.gets).toHaveLength(3);
});

test('notification launch shares a single forced GET with home even with a fresh saved response', async ({ page }) => {
  const server = await prepare(page);
  await expect.poll(() => page.evaluate(async () => (
    await window.portalRuntimeContext.dbCache.getEntry('/api/notices')
  )?.etag)).toBe('"notices-1"');
  const fresh = notice(2, '通知をタップしたときの最新のお知らせ');
  server.setItems([fresh]);
  await page.goto('/?notification=notice-history');
  await expect(history(page)).toBeVisible();
  await expect(history(page)).toContainText(fresh.title);
  await expect(home(page)).toContainText(fresh.title);
  await expect(page).not.toHaveURL(/notification=/);
  expect(server.gets).toHaveLength(2);
  expect(server.gets[1]).toEqual(['GET', '/api/notices', null, '"notices-1"']);
});
