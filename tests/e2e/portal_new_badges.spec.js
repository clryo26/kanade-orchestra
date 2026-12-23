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
      const event = { id: 61, title: 'Updated event', date: '2026-12-30' };
      const recordings = [
        { ...BOOTSTRAP_DATA.recordings.files[0], id: 'changed',
          name: 'Long rehearsal recording '.repeat(12) + 'A.mp3' },
        { ...BOOTSTRAP_DATA.recordings.files[0], id: 'unchanged',
          name: 'Long rehearsal recording '.repeat(12) + 'B.mp3' },
      ];
      await page.route('**/api/events', route => route.fulfill({ json: [event, { ...event, id: 62, title: 'Other event' }] }));
      await page.route('**/api/recordings', route => route.fulfill({ json: { files: recordings } }));
      let updatesReads = 0;
      let reads = 0;
      let updateSchedule = false;
      const opens = [];
      await page.route('**/api/portal-updates', route => {
        updatesReads += 1;
        const times = { updated_at: '2026-12-21T02:00:00Z', expires_at: '2026-12-28T02:00:00Z' };
        return route.fulfill({ json: {
          server_time: now.toISOString(),
          screens: ['member-schedule', 'member-recording', 'member-intro', 'member-event'].map(key => ({ key, ...times })),
          rows: [
            { screen: 'member-schedule', id: String(schedule.id), ...times },
            { screen: 'member-event', id: String(event.id), ...times },
            { screen: 'member-recording', id: 'changed', ...times },
          ],
        } });
      });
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
      await expect(page.locator('#memberSchedInfo .schedule-date-line > span:first-child > .portal-new-row-badge')).toHaveText('NEW');
      expect(updatesReads).toBe(1);

      const sidebar = theme === 'eva' && width > 760;
      const menuItem = key => inMenu(sidebar ? '#evaSidebar' : '#portalDrawerMenu', key);
      const openDrawer = async () => {
        if (!sidebar) await page.locator('#portalDrawerToggle').click();
      };
      await page.goBack();
      await openDrawer();
      const eventMenu = menuItem('member-event');
      await expect(eventMenu.locator('.portal-new-badge')).toHaveCount(1);
      await eventMenu.click();
      const eventTitle = page.locator('#memberEventList strong[data-portal-new-row="61"]');
      await expect(eventTitle.locator(':scope > .portal-new-row-badge:last-child')).toHaveText('NEW');
      await expect(eventTitle.locator('.portal-new-row-badge')).toHaveCount(1);
      await expect(page.locator('#memberEventList strong[data-portal-new-row="62"] .portal-new-row-badge')).toHaveCount(0);
      await expect(eventMenu.locator('.portal-new-badge')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await eventTitle.click();
      const detail = page.locator('#memberEventDetailView');
      await expect(detail.getByRole('heading', { name: event.title })).toBeVisible();
      await expect(detail.locator('[data-portal-new-row], .portal-new-row-badge')).toHaveCount(0);
      await detail.locator('#memberEventBackBtn').click();
      await expect(eventTitle.locator('.portal-new-row-badge')).toHaveText('NEW');
      await page.goBack();
      await openDrawer();
      await eventMenu.click();
      await expect(eventTitle).toBeVisible();
      await expect(eventTitle.locator('.portal-new-row-badge')).toHaveCount(0);

      await page.goBack();
      await openDrawer();
      await menuItem('member-recording').click();
      const room = page.locator('#songTreeMember');
      const changed = room.locator('.recording-file-name[data-portal-new-row="changed"]');
      await expect(changed).toHaveCount(1);
      await room.locator('details').evaluateAll(details => details.forEach(section => { section.open = true; }));
      const rowBadge = changed.locator(':scope > .portal-new-row-badge:last-child');
      await expect(rowBadge).toBeVisible();
      await expect(rowBadge).toHaveCSS('position', 'static');
      await expect(rowBadge).toHaveCSS('background-color', theme === 'eva' ? 'rgb(240, 135, 36)' : 'rgb(232, 89, 12)');
      await expect(room.locator('summary .portal-new-row-badge')).toHaveCount(0);
      const unchanged = room.locator('.recording-file-name[data-portal-new-row="unchanged"]');
      await expect(unchanged.locator('.portal-new-row-badge')).toHaveCount(0);
      const name = changed.locator('.recording-file-name-text');
      if (theme === 'eva') {
        await expect(changed).toHaveCSS('white-space', 'normal');
        await expect(changed).toHaveCSS('overflow-wrap', 'anywhere');
        await expect(rowBadge).toHaveCSS('display', 'inline-block');
        const lineCount = node => {
          const text = document.createRange();
          text.selectNodeContents(node);
          return text.getClientRects().length;
        };
        expect(await name.evaluate(lineCount)).toBeGreaterThan(1);
        expect(await unchanged.locator('.recording-file-name-text').evaluate(lineCount)).toBeGreaterThan(1);
      } else {
        await expect(name).toHaveCSS('white-space', 'nowrap');
        await expect(name).toHaveCSS('text-overflow', 'ellipsis');
        await expect(unchanged).toHaveCSS('text-overflow', 'ellipsis');
        expect(await name.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
        expect(await rowBadge.evaluate(node => {
          const badge = node.getBoundingClientRect();
          const title = node.parentElement.getBoundingClientRect();
          return badge.left >= title.left && badge.right <= title.right;
        })).toBe(true);
        const rowHeight = node => node.closest('.recording-row').getBoundingClientRect().height;
        expect(await changed.evaluate(rowHeight)).toBe(await unchanged.evaluate(rowHeight));
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  }
}

test('part info and bowing keep only the existing bowing file NEW', async ({ page }) => {
  await installPortalApiMocks(page);
  const performance = BOOTSTRAP_DATA.performances[0];
  const now = new Date('2026-12-21T03:00:00Z');
  await page.route('**/api/portal-updates', route => {
    const times = { updated_at: '2026-12-21T02:00:00Z', expires_at: '2026-12-28T02:00:00Z' };
    return route.fulfill({ json: {
      server_time: now.toISOString(),
      screens: [{ key: 'member-part-info', ...times }],
      rows: [],
    } });
  });
  await page.route('**/api/portal-updates/*/open', route => route.fulfill({ json: { recorded: true } }));
  await page.route('**/api/bowings', route => route.fulfill({ json: {
    parts: ['1st Violin'], editable_parts: [],
    files: [{
      id: 71, performance_id: performance.id, performance_title: performance.title,
      piece: 'ベト5', part: '1st Violin', kind: 'pdf', name: '弓順指定.pdf',
      revision: 1, sort_order: 0, is_new: true, can_delete: false,
    }],
  } }));
  await page.goto('/');
  await page.fill('#portalNameInput', '団員テスト');
  await page.selectOption('#portalPartInput', { label: 'Violin' });
  await page.fill('#portalPasswordInput', 'dummy-pass');
  await page.click('#portalLoginBtn');
  const menu = page.locator('#portalHomeMenu [data-home-tab="member-part-info"]');
  await expect(menu.locator('.portal-new-badge')).toHaveText('NEW');
  await menu.click();
  const partInfo = page.locator('#memberPartInfo');
  const bowing = partInfo.getByRole('button', { name: 'ボウイング', exact: true });
  await expect(bowing).toBeVisible();
  await expect(menu.locator('.portal-new-badge')).toHaveCount(0);
  await expect(partInfo.locator('[data-portal-new-row], .portal-new-row-badge')).toHaveCount(0);
  await bowing.click();
  const list = page.locator('#memberBowingInfo');
  await expect(list.locator('summary').first()).toHaveText(performance.title);
  await list.locator('details').evaluateAll(details => details.forEach(section => { section.open = true; }));
  const file = list.locator('.list-group-item').filter({ hasText: '弓順指定.pdf' });
  await expect(file.locator('.badge.text-bg-danger')).toHaveText('NEW');
  await expect(list.locator('[data-portal-new-row], .portal-new-row-badge')).toHaveCount(0);
});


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
