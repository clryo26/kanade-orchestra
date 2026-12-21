const { test, expect } = require('@playwright/test');
const { installPortalApiMocks } = require('./fixtures/mockApi');

const today = '2026-12-21';

for (const theme of ['normal', 'eva']) {
  test(`performance defaults, explicit undecided and schedule editing in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 900 });
    // Fixed Date preserves real timers used by authentication and theme loading.
    await page.clock.setFixedTime(new Date(today + 'T03:00:00Z'));
    const performances = [
      { id: 101, title: '先の演奏会', date: '2027-01-02', pieces: [{ title: '先の曲' }] },
      { id: 102, title: '過去の演奏会', date: '2026-12-20', pieces: [{ title: '過去の曲' }] },
      { id: 103, title: '今日の演奏会', date: today, pieces: [{ title: '今日の曲' }] },
      { id: 104, title: '日程未定の演奏会', date: '', pieces: [] },
    ];
    // Keep the editable rehearsal outside the seven-day attendance reminder.
    const schedules = [{ id: 112, date: '2026-12-30', performance_id: 102, performance_title: '過去の演奏会',
      start_time: '13:00', end_time: '16:30', pieces: '過去の曲', notes: '編集対象の練習' }];
    await installPortalApiMocks(page, { permission: '管理者', bootstrapOverrides: { performances, schedules } });
    const auth = {
      authenticated: true, authenticated_at: today + 'T12:00:00+09:00',
      permission: '管理者', member_id: 1, member_name: '団員テスト', member_part: 'Violin', theme,
    };
    await page.route('**/api/auth/portal-login', (route) => route.fulfill({ json: auth }));
    await page.route('**/api/auth/devices/*', (route) => route.fulfill({ json: { authenticated: true, device: auth } }));
    await page.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ contentType: 'text/css', body: '/* local fixture */' }));

    await page.goto('/');
    await page.locator('#portalNameInput').fill('団員テスト');
    await page.locator('#portalPartInput').selectOption({ label: 'Violin' });
    await page.locator('#portalPasswordInput').fill('dummy-pass');
    await page.locator('#portalLoginBtn').click();
    await expect(page.locator('#memberPanel')).toBeVisible();
    if (theme === 'eva') await expect(page.locator('html')).toHaveAttribute('data-portal-theme', 'eva');
    else await expect(page.locator('html')).not.toHaveAttribute('data-portal-theme', 'eva');

    await page.locator('#portalDrawerToggle').click();
    await page.locator('#portalDrawerMenu').getByRole('button', { name: '管理者メニュー' }).click();
    const admin = page.locator('#adminPanel');
    await admin.locator('[data-tab="schedule"]').click();
    const select = page.locator('#schedPerformance');
    await expect(select).toHaveValue('103');
    await expect(select.locator('option')).toHaveText(['未定', ...performances.map((item) => item.title)]);
    await select.selectOption('');
    const rowBeforeRefresh = await page.locator('#schedListItems tr.clickable-row').elementHandle();
    await admin.locator('[data-tab="schedule"]').click();
    await expect.poll(() => rowBeforeRefresh.evaluate((row) => row.isConnected)).toBe(false);
    await expect(select).toHaveValue('');

    await page.locator('#schedListItems tr.clickable-row').filter({ hasText: '編集対象の練習' }).click();
    await expect(select).toHaveValue('102');
    await expect(page.locator('#schedId')).toHaveValue('112');
    await admin.locator('[data-tab="schedule"]').click();
    await expect(select).toHaveValue('102');
    await page.locator('#editSchedBtn').click();
    await expect(select).toHaveValue('');
    await expect(page.locator('#schedId')).toHaveValue('');

    await admin.locator('[data-tab="concert-record-admin"]').click();
    await expect(page.locator('#concertRecordPerformance')).toHaveValue('103');
    await page.locator('#concertRecordPerformance').selectOption('101');
    await admin.locator('[data-tab="concert-record-admin"]').click();
    await expect(page.locator('#concertRecordPerformance')).toHaveValue('101');
    await admin.locator('[data-tab="schedule"]').click();
    await expect(select).toHaveValue('103');
  });
}
