const { test, expect } = require('@playwright/test');
const { installPortalApiMocks } = require('./fixtures/mockApi');
const { BOOTSTRAP_DATA } = require('./fixtures/mockData');

for (const theme of ['normal', 'eva']) {
  for (const width of [390, 1280]) {
    test(theme + ' displays and clears NEW at ' + width + 'px', async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const now = new Date('2026-12-21T03:00:00Z');
      await page.clock.setFixedTime(now);
      // This schedule is beyond the attendance reminder's seven-day window.
      const schedule = { ...BOOTSTRAP_DATA.schedules[0], date: '2026-12-30' };
      await installPortalApiMocks(page, { bootstrapOverrides: {
        schedules: [{ ...schedule, notes: 'Previously loaded' }],
        performances: [{ ...BOOTSTRAP_DATA.performances[0], date: '2026-04-10' }],
        menu_visibility: { 'member-intro': false },
        extras: { castings: [{ performance_id: 1, members: [{ member_id: 1 }] }] },
      } });
      await page.route('https://fonts.googleapis.com/**', route => route.abort());
      await page.route('**/api/auth/portal-login', route => route.fulfill({ json: {
        authenticated: true, member_id: 1, member_name: '団員テスト',
        member_part: 'Violin', permission: '一般', theme,
      } }));
      let reads = 0;
      let updateSchedule = false;
      const opens = [];
      await page.route('**/api/portal-updates', route => route.fulfill({ json: {
        server_time: now.toISOString(),
        screens: ['member-schedule', 'member-recording', 'member-intro'].map(key => ({
          key, updated_at: '2026-12-21T02:00:00Z', expires_at: '2026-12-28T02:00:00Z',
        })),
      } }));
      await page.route('**/api/portal-updates/*/open', route => {
        opens.push([new URL(route.request().url()).pathname, route.request().postDataJSON()]);
        return route.fulfill({ json: { recorded: true } });
      });
      await page.route('**/api/schedules', route => {
        reads += 1;
        return route.fulfill({ json: [{ ...schedule, notes: updateSchedule ? 'Latest rehearsal notes' : 'Previously loaded' }] });
      });
      await page.goto('/');
      await page.fill('#portalNameInput', '団員テスト');
      await page.selectOption('#portalPartInput', { label: 'Violin' });
      await page.fill('#portalPasswordInput', 'dummy-pass');
      await page.click('#portalLoginBtn');
      const home = theme === 'eva' ? '#evaSidebar' : '#portalHomeMenu';
      const inMenu = (container, key) => page.locator(container + ' [data-home-tab="' + key + '"]');
      const scheduleButton = inMenu(home, 'member-schedule');
      await expect(scheduleButton.locator('.portal-new-badge')).toHaveText('NEW');
      await expect(inMenu('#portalDrawerMenu', 'member-recording').locator('.portal-new-badge')).toHaveText('NEW');
      await expect(inMenu(home, 'member-intro')).toHaveCount(0);
      await expect(inMenu(home, 'member-payment')).toHaveClass(/alert-blink/);
      const actionable = theme === 'eva'
        ? page.locator('#evaShortcuts [data-eva-shortcut="member-schedule"]') : scheduleButton;
      const badge = actionable.locator('.portal-new-badge');
      await expect(badge).toBeVisible();
      await expect(badge).toHaveCSS('background-color', theme === 'eva' ? 'rgb(240, 135, 36)' : 'rgb(232, 89, 12)');
      await expect(badge).toHaveCSS('color', theme === 'eva' ? 'rgb(6, 4, 5)' : 'rgb(255, 255, 255)');
      await expect(badge).toHaveCSS('animation-name', 'none');
      await expect(badge).toHaveCSS('pointer-events', 'none');
      expect(await actionable.evaluate(button => {
        const text = button.querySelector('span:not(.portal-new-badge)')?.firstChild
          || [...button.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
        const label = document.createRange();
        label.selectNodeContents(text);
        const name = label.getBoundingClientRect();
        const badgeBounds = button.querySelector('.portal-new-badge').getBoundingClientRect();
        return name.top >= badgeBounds.bottom || name.right <= badgeBounds.left;
      })).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      await expect.poll(() => page.evaluate(() => isDeferredPortalDataLoaded('schedules'))).toBe(true);
      await expect(page.locator('#attendanceReminderDialog')).toHaveCount(0);
      const beforeOpen = reads;
      updateSchedule = true;
      await actionable.click();
      await expect(page.locator('#memberSchedInfo')).toContainText('Latest rehearsal notes');
      expect(reads).toBe(beforeOpen + 1);
      await expect(scheduleButton.locator('.portal-new-badge')).toHaveCount(0);
      await expect(inMenu(home, 'member-recording').locator('.portal-new-badge')).toHaveText('NEW');
      await expect.poll(() => opens.length).toBe(1);
      expect(opens[0][0]).toBe('/api/portal-updates/member-schedule/open');
      expect(Date.parse(opens[0][1].opened_at)).toBeGreaterThanOrEqual(now.getTime());
    });
  }
}


test('normal menu keeps its HTML when badge GET fails and navigation continues when open POST fails', async ({ page }) => {
  await installPortalApiMocks(page);
  const updates = '**/api/portal-updates';
  await page.route(updates, route => route.abort());
  const failedGet = page.waitForEvent('requestfailed', request => new URL(request.url()).pathname === '/api/portal-updates');
  await page.goto('/');
  await page.fill('#portalNameInput', '団員テスト');
  await page.selectOption('#portalPartInput', { label: 'Violin' });
  await page.fill('#portalPasswordInput', 'dummy-pass');
  await page.click('#portalLoginBtn');
  await failedGet;
  const home = page.locator('#portalHomeMenu');
  await expect(home.locator('[data-home-tab="member-schedule"]')).toBeVisible();
  const original = await home.evaluate(menu => menu.innerHTML);
  await page.unroute(updates);
  const now = new Date();
  await page.route(updates, route => route.fulfill({ json: { server_time: now.toISOString(), screens: [] } }));
  await page.evaluate(() => loadPortalNewBadges());
  expect(await home.evaluate(menu => menu.innerHTML)).toBe(original);

  const open = '/api/portal-updates/member-schedule/open';
  await page.route('**' + open, route => route.abort());
  const failedPost = page.waitForEvent('requestfailed', request => new URL(request.url()).pathname === open);
  await home.locator('[data-home-tab="member-schedule"]').click();
  await failedPost;
  await expect(page.locator('#memberSchedInfo')).toBeVisible();
});


test('opening a NEW recording room replaces its already loaded list', async ({ page }) => {
  const initialTime = Date.parse('2026-12-21T03:00:00Z');
  const file = BOOTSTRAP_DATA.recordings.files[0];
  await installPortalApiMocks(page, { bootstrapOverrides: {
    recordings: { files: [{ ...file, name: 'Original take.mp3' }] },
    schedules: [],
  } });
  let updated = false;
  const reads = [];
  await page.route('**/api/recordings', route => {
    reads.push(updated);
    return route.fulfill({ json: { files: [{ ...file, name: updated ? 'Fresh take.mp3' : 'Original take.mp3' }] } });
  });
  await page.route('**/api/portal-updates', route => {
    const now = new Date(initialTime + (updated ? 60000 : 0));
    return route.fulfill({ json: {
      server_time: now.toISOString(),
      screens: updated ? [{
        key: 'member-recording',
        updated_at: now.toISOString(),
        expires_at: new Date(now.getTime() + 7 * 86400000).toISOString(),
      }] : [],
    } });
  });
  await page.route('**/api/portal-updates/*/open', route => route.fulfill({ json: { recorded: true } }));
  const initialBadges = page.waitForResponse(response => new URL(response.url()).pathname === '/api/portal-updates');
  await page.goto('/');
  await page.fill('#portalNameInput', '団員テスト');
  await page.selectOption('#portalPartInput', { label: 'Violin' });
  await page.fill('#portalPasswordInput', 'dummy-pass');
  await page.click('#portalLoginBtn');
  await initialBadges;
  await expect.poll(() => page.evaluate(() => portalNewState.loading === null)).toBe(true);
  const room = page.locator('#portalHomeMenu [data-home-tab="member-recording"]');
  const recordings = page.locator('#songTreeMember');
  await room.click();
  await expect(recordings).toContainText('Original take');
  await expect.poll(() => page.evaluate(() => window.portalRuntimeContext.appState.recordingsLoaded)).toBe(true);
  expect(reads).toEqual([]);
  await page.goBack();
  await expect(room).toBeVisible();

  updated = true;
  await page.evaluate(() => loadPortalNewBadges());
  await expect(room.locator('.portal-new-badge')).toHaveText('NEW');
  await room.click();
  await expect(recordings).toContainText('Fresh take');
  await expect(recordings).not.toContainText('Original take');
  await expect(room.locator('.portal-new-badge')).toHaveCount(0);
  expect(reads).toEqual([true]);
});
