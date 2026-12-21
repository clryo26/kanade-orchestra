const { test, expect } = require('@playwright/test');
const { installPortalApiMocks } = require('./fixtures/mockApi');

const title = '参加登録リンクのイベント';
const otherTitle = '別のイベント';
const missing = 'このイベントは見つかりません';

async function prepare(page, { theme = 'normal', permission = '一般', menuOff = false, authenticated = false } = {}) {
  let events = [
    { id: 2, title, date: '2099-01-02', deadline: '2099-01-01', created_by_member_id: 1, delete_phrase: 'fixture-only' },
    { id: 3, title: otherTitle, date: '2099-01-03', deadline: '2099-01-01', created_by_member_id: 9 },
  ];
  let reads = 0;
  const deletes = [];
  let hold;
  await installPortalApiMocks(page, { permission, bootstrapOverrides: {
    events, menu_visibility: { 'member-event': !menuOff },
  } });
  const auth = { authenticated: true, authenticated_at: '2026-12-21T12:00:00+09:00', permission,
    member_id: 1, member_name: '団員テスト', member_part: 'Violin', theme };
  await page.route('**/api/auth/portal-login', (route) => route.fulfill({ json: auth }));
  await page.route('**/api/auth/devices/*', (route) => route.fulfill({ json: { authenticated: true, device: auth } }));
  await page.route('**/api/events', async (route) => {
    reads += 1;
    await hold;
    await route.fulfill({ json: events });
  });
  await page.route('**/api/events/*', async (route) => {
    deletes.push(route.request().method());
    const id = Number(new URL(route.request().url()).pathname.split('/').at(-1));
    events = events.filter((item) => item.id !== id);
    await route.fulfill({ json: {} });
  });
  await page.route('**/api/extra/event_responses', (route) => route.fulfill({ json: [] }));
  // Supply a deterministic empty web font stylesheet. The theme uses its CSS fallback fonts.
  await page.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ contentType: 'text/css', body: '/* local fixture */' }));
  await page.addInitScript(({ authenticated }) => {
    if (authenticated) {
      localStorage.setItem('kanadePortalDeviceId', 'event-link-browser');
      localStorage.setItem('kanadePortalAuthenticated', 'true');
    }
    window.copiedEventLinks = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      async writeText(value) {
        if (window.rejectEventLinkCopy) throw new Error('clipboard denied');
        window.copiedEventLinks.push(value);
      },
    } });
  }, { authenticated });
  return {
    reads: () => reads, deletes,
    remove: (id) => { events = events.filter((event) => event.id !== id); },
    holdNextRead: () => {
      let resume;
      hold = new Promise((resolve) => { resume = resolve; });
      return () => { hold = null; resume(); };
    },
  };
}

async function login(page) {
  await page.locator('#portalNameInput').fill('団員テスト');
  await page.locator('#portalPartInput').selectOption({ label: 'Violin' });
  await page.locator('#portalPasswordInput').fill('dummy-pass');
  await page.locator('#portalLoginBtn').click();
}

async function detail(page, name = title, theme = 'normal') {
  await expect(page.locator('#memberEventDetailView h5')).toHaveText(name);
  if (theme === 'eva') {
    const responses = page.locator('#memberEventDetailView').getByRole('radiogroup');
    await expect(responses.getByRole('radio', { name: '参加', exact: true })).toBeVisible();
    await expect(responses.getByRole('radio', { name: '不参加', exact: true })).toBeVisible();
  } else {
    await expect(page.locator('#eventResponseStatus')).toBeVisible();
    await expect(page.locator('#eventResponseStatus option')).toHaveText(['参加', '不参加']);
  }
  await expect(page.locator('#eventResponseSaveBtn')).toBeVisible();
  await expect(page).not.toHaveURL(/#\/event\//);
}

const currentTab = (page, tab) => expect.poll(() => page.evaluate(() => history.state?.tabName)).toBe(tab);
const openHash = (page, id) => page.evaluate((value) => { location.hash = '#/event/' + value; }, id);

for (const theme of ['normal', 'eva']) {
  test(`member and admin copy the registration link at 390px in ${theme}`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const fixture = await prepare(page, { theme, permission: '管理者' });
    await page.goto('/?source=line#/event/2');
    await expect(page.locator('#portalLoginPanel')).toBeVisible();
    await expect(page).toHaveURL(/#\/event\/2$/);
    await login(page);
    if (theme === 'eva') await expect(page.locator('html')).toHaveAttribute('data-portal-theme', 'eva');
    else await expect(page.locator('html')).not.toHaveAttribute('data-portal-theme', 'eva');
    await detail(page, title, theme);

    const url = new URL('/#/event/2', baseURL).href;
    const field = page.locator('#memberEventRegistrationUrl');
    await expect(field).toHaveValue(url);
    await expect(field).toHaveAttribute('readonly', '');
    await expect(page.locator('#memberEventDetailView')).not.toContainText('fixture-only');
    await page.locator('#memberEventCopyLinkBtn').click();
    await expect(page.getByText('コピーしました', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.copiedEventLinks)).toEqual([url]);
    await page.evaluate(() => { window.rejectEventLinkCopy = true; });
    await page.locator('#memberEventCopyLinkBtn').click();
    await expect(field).toBeFocused();
    expect(await field.evaluate((input) => [input.selectionStart, input.selectionEnd])).toEqual([0, url.length]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.goBack();
    await currentTab(page, 'member-home');
    await expect(page.locator('#portalHomeMenu')).toBeVisible();
    await page.goForward();
    await currentTab(page, 'member-event');
    expect(fixture.reads()).toBe(1);
    await page.locator('#portalDrawerToggle').click();
    await page.locator('#portalDrawerMenu').getByRole('button', { name: '管理者メニュー' }).click();
    await page.locator('#adminPanel [data-tab="event"]').click();
    const row = page.locator('#eventListItems .list-group-item').filter({ hasText: title });
    const other = page.locator('#eventListItems .list-group-item').filter({ hasText: otherTitle });
    const adminCopy = row.getByRole('button', { name: 'リンクをコピー' });
    await expect(other.locator('.admin-event-delete-btn')).toHaveCount(0);
    await expect(other.getByRole('button', { name: 'リンクをコピー' })).toBeVisible();
    await adminCopy.click();
    const fallback = row.locator('.admin-event-link');
    await expect(fallback).toHaveValue(url);
    await expect(fallback).toBeFocused();
    expect(await fallback.evaluate((input) => [input.selectionStart, input.selectionEnd])).toEqual([0, url.length]);
    await fallback.click();
    await expect(page.locator('#eventTitle')).toHaveValue('');
    await page.evaluate(() => { window.rejectEventLinkCopy = false; });
    await adminCopy.click();
    await expect(page.getByText('コピーしました', { exact: true }).last()).toBeVisible();
    expect(await page.evaluate(() => window.copiedEventLinks)).toEqual([url, url]);
    await expect(page.locator('#eventTitle')).toHaveValue('');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await other.getByText(otherTitle, { exact: true }).click();
    await expect(page.locator('#eventTitle')).toHaveValue(otherTitle);
    const confirmed = page.waitForEvent('dialog').then(async (dialog) => {
      expect(dialog.type()).toBe('confirm');
      await dialog.dismiss();
    });
    await row.locator('.admin-event-delete-btn').click();
    await confirmed;
    await expect(page.locator('#eventTitle')).toHaveValue(otherTitle);
    expect(fixture.deletes).toEqual([]);

    const deleted = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/events/2' && response.request().method() === 'DELETE');
    page.once('dialog', (dialog) => dialog.accept());
    await row.locator('.admin-event-delete-btn').click();
    expect((await deleted).ok()).toBe(true);
    await expect(row).toHaveCount(0);
    await expect(other).toBeVisible();
    await expect(page.locator('#eventTitle')).toHaveValue('');
    expect(fixture.deletes).toEqual(['DELETE']);
    expect(await page.evaluate(() => window.copiedEventLinks)).toEqual([url, url]);
  });
}

test('a logged-in new tab opens a hidden menu target and back goes home', async ({ context }) => {
  const page = await context.newPage();
  const fixture = await prepare(page, { authenticated: true, menuOff: true });
  await page.goto('/#/event/2');
  await detail(page);
  expect(fixture.reads()).toBe(1);
  await page.goBack();
  await currentTab(page, 'member-home');
  await expect(page.locator('#portalHomeMenu').getByRole('button', { name: 'イベント調整' })).toHaveCount(0);
  await page.goForward();
  await currentTab(page, 'member-event');
  expect(fixture.reads()).toBe(1);
  await page.reload();
  await currentTab(page, 'member-home');
  await expect(page.locator('#memberEventDetailView')).toBeHidden();
  expect(fixture.reads()).toBe(1);
});

test('in-page links preserve history from another screen, the list, and another event', async ({ page }) => {
  const fixture = await prepare(page, { authenticated: true });
  await page.goto('/');
  await expect(page.locator('#portalHomeMenu')).toBeVisible();
  expect(fixture.reads()).toBe(0);
  await page.locator('#portalHomeMenu').getByRole('button', { name: '練習予定', exact: true }).click();
  await expect(page.locator('#memberScheduleTab')).toBeVisible();
  await openHash(page, 2);
  await detail(page);
  await page.goBack();
  await currentTab(page, 'member-schedule');
  await expect(page.locator('#memberScheduleTab')).toBeVisible();
  await page.goForward();
  await currentTab(page, 'member-event');
  expect(fixture.reads()).toBe(1);
  await page.locator('#memberEventBackBtn').click();
  for (const [id, name] of [[2, title], [3, otherTitle]]) {
    await openHash(page, id);
    await detail(page, name);
  }
  await page.goBack();
  await expect(page.locator('#memberEventListView')).toBeVisible();
  await expect(page.locator('#memberEventDetailView')).toBeHidden();
  await page.goBack();
  await expect(page.locator('#memberEventListView')).toBeVisible();
  await page.goForward();
  await expect(page.locator('#memberEventListView')).toBeVisible();
  expect(fixture.reads()).toBe(3);
  await expect(page.getByText(missing, { exact: true })).toHaveCount(0);
});

test('missing and server-deleted events show the list after fresh verification', async ({ page }) => {
  const fixture = await prepare(page, { authenticated: true });
  await page.goto('/#/event/999');
  await expect(page.getByText(missing, { exact: true })).toBeVisible();
  await expect(page.locator('#memberEventListView')).toBeVisible();
  await expect(page.locator('#memberEventList').getByText(title)).toBeVisible();
  fixture.remove(2);
  await openHash(page, 2);
  await expect.poll(fixture.reads).toBe(2);
  await expect(page.locator('#memberEventList').getByText(title)).toHaveCount(0);
  await expect(page.locator('#memberEventDetailView')).toBeHidden();
  await expect(page.getByText(missing, { exact: true }).last()).toBeVisible();
  await page.reload();
  await expect(page.locator('#portalHomeMenu')).toBeVisible();
  await expect(page.getByText(missing, { exact: true })).toHaveCount(0);
  expect(fixture.reads()).toBe(2);
});

test('leaving while a link loads preserves the intermediate history entry', async ({ page }) => {
  const fixture = await prepare(page, { authenticated: true });
  await page.goto('/');
  const home = page.locator('#portalHomeMenu');
  await expect(home).toBeVisible();
  const release = fixture.holdNextRead();
  try {
    await openHash(page, 2);
    await expect.poll(fixture.reads).toBe(1);
    await home.getByRole('button', { name: '練習予定', exact: true }).click();
    await currentTab(page, 'member-schedule');
  } finally {
    release();
  }
  await page.goBack();
  await currentTab(page, 'member-event');
  await expect(page.locator('#memberEventDetailView')).toBeHidden();
  await page.goForward();
  await currentTab(page, 'member-schedule');
  await expect(page.locator('#memberEventDetailView')).toBeHidden();
});
