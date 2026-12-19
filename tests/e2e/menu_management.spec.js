const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const { installPortalApiMocks } = require('./fixtures/mockApi');
const { BOOTSTRAP_DATA } = require('./fixtures/mockData');
const catalog = [...fs.readFileSync('src/backend/services/menu_settings_service.py', 'utf8')
  .matchAll(/\("([a-z-]+)", "([^"\n]+)"\)/g)].map((match) => ({ key: match[1], label: match[2] }));
const declaredKeys = catalog.map((item) => item.key);

async function prepare(page, state, permission = 'システム管理者') {
  await installPortalApiMocks(page, { permission });
  if (state.theme) {
    if (state.theme === 'eva') {
      await page.route('https://fonts.googleapis.com/**', (route) => route.abort());
    }
    await page.route('**/api/auth/portal-login', (route) => route.fulfill({
      json: {
        authenticated: true, permission, member_id: 1, member_name: '団員テスト',
        member_part: 'Violin', theme: state.theme,
        is_recording_manager: permission === 'システム管理者',
        is_sheet_manager: permission === 'システム管理者',
      },
    }));
  }
  await page.route('**/api/bootstrap*', (route) => route.fulfill({
    json: { ...BOOTSTRAP_DATA, menu_visibility: state.visibility },
    headers: { ETag: JSON.stringify(state.visibility) },
  }));
  await page.route('**/api/system/menu-settings', (route) => {
    if (route.request().method() === 'PUT') {
      if (state.failSave) return route.fulfill({ status: 503, json: { detail: '保存失敗テスト' } });
      state.visibility = route.request().postDataJSON().visibility;
    }
    return route.fulfill({ json: { groups: [{ title: 'メインメニュー', items: catalog }], visibility: state.visibility, optional_keys: ['member-metronome', 'member-tuner', 'notification-settings', 'theme-settings'] } });
  });
  await page.goto('/');
  await page.fill('#portalNameInput', '団員テスト');
  await page.selectOption('#portalPartInput', { label: 'Violin' });
  await page.fill('#portalPasswordInput', 'dummy-pass');
  await page.click('#portalLoginBtn');
  await expect(page.locator('#memberPanel')).toBeVisible();
}

async function openManagement(page) {
  await page.click('#portalDrawerToggle');
  await page.locator('#portalDrawerMenu').getByRole('button', { name: 'システム管理', exact: true }).click();
  await expect(page.locator('#systemPanel')).toBeVisible();
  await page.locator('#systemPanel .toolbar').getByRole('button', { name: 'メニュー管理', exact: true }).click();
  await expect(page.locator('#systemMenuManagementSaveBtn')).toBeEnabled();
}

for (const [width, tuner, metro] of [1440, 390].flatMap(width =>
  [false, true].flatMap(tuner => [false, true].map(metro => [width, tuner, metro])))) {
  test(`EVA equipment at ${width}px with tuner=${tuner}, metronome=${metro}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await prepare(page, { theme: 'eva', visibility: { 'member-tuner': tuner, 'member-metronome': metro } });
    await expect(page.locator('#evaDashboard')).toBeVisible();
    const equipment = page.locator('#evaEquipment');
    const expected = [tuner && '音程測定', metro && '速度基準'].filter(Boolean);
    await expect(equipment.locator('button')).toHaveCount(expected.length);
    if (!expected.length) {
      await expect(equipment).toBeHidden();
      await expect(page.locator('#evaSidebar h3, #portalDrawerMenu h3').filter({ hasText: /^道具$/ })).toHaveCount(0);
      return;
    }
    await expect(page.locator('.eva-operation-bar + #evaEquipment')).toBeVisible();
    await expect(equipment.getByRole('heading')).toHaveText('装備機材');
    await expect(equipment.getByRole('button')).toHaveText(expected);
    await expect(page.locator('#portalHomeMenu h3').filter({ hasText: /^ツール$/ })).toHaveCount(1);
    if (width === 390) await page.locator('#portalDrawerToggle').click();
    const menu = page.locator(width === 390 ? '#portalDrawerMenu' : '#evaSidebar');
    await expect(menu.getByRole('heading', { name: '道具', exact: true })).toBeVisible();
    if (width === 390) await page.locator('#portalDrawerClose').click();
    for (const name of expected) {
      await equipment.getByRole('button', { name, exact: true }).click();
      await expect(page.locator(name === '音程測定' ? '#memberTunerTab' : '#memberMetronomeTab')).toBeVisible();
      await page.locator('.navbar-brand').click();
    }
  });
}

test('bulk save changes only shared main menus and persists for another user', async ({ page, browser }) => {
  const state = { visibility: Object.fromEntries(catalog.map((item) => [item.key, true])) };
  await prepare(page, state);
  await expect(page.locator('#portalHomeMenu [data-home-tab="notification-settings"]')).toHaveCount(1);
  for (const container of ['portalHomeMenu', 'portalDrawerMenu']) {
    await expect(page.locator(`#${container} [data-home-tab="theme-settings"]`)).toHaveCount(1);
  }
  await openManagement(page);
  const switches = page.locator('#systemMenuManagementList [role="switch"]');
  await expect(switches).toHaveCount(26);
  const order = await switches.evaluateAll((inputs) => inputs.map((input) => input.dataset.menuKey));
  expect(order).toEqual(declaredKeys);
  expect(order[order.indexOf('member-tuner') + 1]).toBe('member-metronome');
  await expect(page.getByRole('switch', { name: 'メトロノーム', exact: true })).toBeChecked();
  expect(order[order.indexOf('notification-settings') + 1]).toBe('theme-settings');
  await expect(page.getByRole('switch', { name: '通知設定', exact: true })).toHaveAttribute('data-menu-key', 'notification-settings');
  await expect(page.getByRole('switch', { name: '画面テーマ', exact: true })).toHaveAttribute('data-menu-key', 'theme-settings');
  await expect(page.locator('#menu-visible-system')).toHaveCount(0);
  await page.locator('#menu-visible-member-recording').uncheck();
  await page.locator('#menu-visible-notification-settings').uncheck();
  await page.locator('#menu-visible-theme-settings').uncheck();
  await page.locator('#menu-visible-member-tuner').uncheck();
  await page.locator('#menu-visible-member-metronome').uncheck();
  expect(state.visibility['member-recording']).toBe(true);
  expect(state.visibility['notification-settings']).toBe(true);
  expect(state.visibility['theme-settings']).toBe(true);
  expect(state.visibility['member-tuner']).toBe(true);
  expect(state.visibility['member-metronome']).toBe(true);
  await page.screenshot({ path: '.tmp/menu-management-screen.png', fullPage: true });
  await page.click('#systemMenuManagementSaveBtn');
  await expect(page.locator('#systemMenuManagementStatus')).toHaveText('保存しました。');
  expect(Object.keys(state.visibility).sort()).toEqual([...declaredKeys].sort());
  for (const container of ['portalHomeMenu', 'portalDrawerMenu']) {
    await expect(page.locator(`#${container} [data-home-tab="member-recording"]`)).toHaveCount(0);
    await expect(page.locator(`#${container} [data-home-tab="notification-settings"]`)).toHaveCount(0);
    await expect(page.locator(`#${container} [data-home-tab="theme-settings"]`)).toHaveCount(0);
    await expect(page.locator('#' + container + ' [data-home-tab="member-tuner"]')).toHaveCount(0);
    await expect(page.locator(`#${container} [data-home-tab="member-metronome"]`)).toHaveCount(0);
    await expect(page.locator('#' + container + ' h3').filter({ hasText: /^ツール$/ })).toHaveCount(0);
    await expect(page.locator(`#${container} [data-home-system]`)).toHaveCount(1);
  }
  // Existing toolbar elements and direct feature routing remain intact.
  await page.locator('.navbar-brand').click();
  await expect(page.locator('#memberPanel [data-tab="member-recording"]')).toHaveCount(1);
  await page.evaluate(() => showMemberTab('member-recording'));
  await expect(page.locator('#memberRecordingTab')).toBeVisible();
  const otherContext = await browser.newContext();
  try {
    const other = await otherContext.newPage();
    await prepare(other, state, '一般');
    await expect(other.locator('#portalHomeMenu [data-home-tab="member-recording"]')).toHaveCount(0);
    await expect(other.locator('#portalHomeMenu [data-home-tab="theme-settings"]')).toHaveCount(0);
    await expect(other.locator('#portalHomeMenu [data-home-tab="member-metronome"]')).toHaveCount(0);
    await expect(other.locator('#portalHomeMenu [data-home-admin]')).toHaveCount(0);
    await expect(other.locator('#portalHomeMenu [data-home-system]')).toHaveCount(0);
    await expect(other.locator('#portalHomeMenu [data-home-tab="member-schedule"]')).toBeVisible();
  } finally { await otherContext.close(); }

  await openManagement(page);
  await page.locator('#menu-visible-theme-settings').check();
  await page.locator('#menu-visible-member-tuner').check();
  await page.locator('#menu-visible-member-metronome').check();
  await page.click('#systemMenuManagementSaveBtn');
  await expect(page.locator('#systemMenuManagementStatus')).toHaveText('保存しました。');
  expect(state.visibility['theme-settings']).toBe(true);
  expect(state.visibility['notification-settings']).toBe(false);
  for (const container of ['portalHomeMenu', 'portalDrawerMenu']) {
    await expect(page.locator(`#${container} [data-home-tab="theme-settings"]`)).toHaveCount(1);
    await expect(page.locator('#' + container + ' [data-home-tab="member-tuner"]')).toHaveCount(1);
    await expect(page.locator(`#${container} [data-home-tab="member-tuner"] + [data-home-tab="member-metronome"]`)).toHaveCount(1);
    await expect(page.locator('#' + container + ' h3').filter({ hasText: /^ツール$/ })).toHaveCount(1);
    await expect(page.locator(`#${container} [data-home-tab="notification-settings"]`)).toHaveCount(0);
  }
});

function menuGroups(page, id) {
  // Home also renders maintenance information, which has its own links and no menu grid.
  return page.locator(`#${id} > .portal-menu-group:not(.portal-maintenance-info-section)`).evaluateAll((groups) =>
    groups.map((group) => [...group.querySelectorAll('.portal-menu-button')].map((button) => {
      if (button.hasAttribute('data-home-admin')) return 'admin';
      if (button.hasAttribute('data-home-system')) return 'system';
      return button.dataset.homeTab;
    })));
}

function menuActions(page, id) {
  return page.locator(`#${id} [data-drawer-action]`).evaluateAll((buttons) =>
    buttons.map((button) => button.dataset.drawerAction));
}

for (const permission of ['エキストラ', '一般', 'システム管理者']) {
  test(`EVA uses the shared filtered menu in both widths for ${permission}`, async ({ page, browser }) => {
    await page.setViewportSize({ width: 761, height: 880 });
    const visibility = {
      'member-sheet': false, 'member-recording': false,
      'member-promotion': false, 'member-album': false, 'member-concert-record': false,
    };
    const normalContext = await browser.newContext({ viewport: { width: 761, height: 880 } });
    const expectedActions = ['manual', 'logout', 'reload', 'improvement'];
    let expected;
    try {
      const normal = await normalContext.newPage();
      await prepare(normal, { theme: 'normal', visibility }, permission);
      await expect(normal.locator('#portalHomeMenu [data-home-tab="member-schedule"]')).toBeVisible();
      await expect(normal.locator('#portalHomeMenu > .portal-maintenance-info-section')).toBeVisible();
      expected = await menuGroups(normal, 'portalHomeMenu');
      await normal.locator('#portalDrawerToggle').click();
      await expect(normal.locator('#portalDrawer')).toBeVisible();
      expect(await menuGroups(normal, 'portalDrawerMenu')).toEqual(expected);
      expect(await menuActions(normal, 'portalHomeMenu')).toEqual(expectedActions);
      expect(await menuActions(normal, 'portalDrawerMenu')).toEqual(expectedActions);
    } finally {
      await normalContext.close();
    }
    await prepare(page, { theme: 'eva', visibility }, permission);
    expect(expected).not.toContainEqual([]);
    expect(expected).toContainEqual(['member-tuner', 'member-metronome']);
    const keys = expected.flat();
    expect(keys.every(Boolean)).toBe(true);
    for (const key of Object.keys(visibility)) expect(keys).not.toContain(key);
    for (const key of ['system', 'admin', 'upload', 'sheet-admin']) {
      expect(keys.includes(key)).toBe(permission === 'システム管理者');
    }
    for (const key of ['member-payment', 'member-event', 'member-date-adjustment', 'member-desired-piece']) {
      expect(keys.includes(key)).toBe(permission !== 'エキストラ');
    }

    const sidebar = page.locator('#evaSidebar');
    const drawer = page.locator('#portalDrawer');
    const toggle = page.locator('#portalDrawerToggle');
    const shortcuts = page.locator('#evaShortcuts button');
    await expect(sidebar).toBeVisible();
    await expect(toggle).toBeHidden();
    await expect(drawer).toBeHidden();
    await expect(sidebar.locator('h3').first()).toHaveCSS('font-family', /Mincho/);
    await expect(sidebar.locator('[data-home-tab="member-schedule"]')).toHaveCSS('font-family', /Mincho/);
    await expect.poll(() => menuGroups(page, 'evaSidebar')).toEqual(expected);
    expect(await menuActions(page, 'evaSidebar')).toEqual(expectedActions);
    await expect(sidebar.getByRole('heading', { name: '記録', exact: true })).toHaveCount(0);
    await expect(sidebar.locator('[data-home-tab="member-sheet"]')).toHaveCount(0);
    await expect(page.locator('[data-eva-shortcut="member-sheet"]')).toHaveCount(0);
    await expect(shortcuts).toHaveText(['練習予定', '練習指示']);
    if (permission === 'エキストラ') {
      await expect(page.locator('#evaPaymentStatus')).toBeHidden();
      await expect(page.locator('#evaPaymentWarning')).toBeHidden();
    }
    await page.locator('[data-eva-shortcut="member-schedule"]').click();
    await expect(page.locator('#memberScheduleTab')).toBeVisible();
    await expect(sidebar).toBeVisible();

    await page.setViewportSize({ width: 760, height: 844 });
    await expect(sidebar).toBeHidden();
    await expect(drawer).toBeHidden();
    await toggle.click();
    await expect(drawer).toBeVisible();
    expect(await menuGroups(page, 'portalDrawerMenu')).toEqual(expected);
    expect(await menuActions(page, 'portalDrawerMenu')).toEqual(expectedActions);
    await expect(drawer.locator('[data-home-tab="member-sheet"]')).toHaveCount(0);
    await expect(drawer.getByRole('heading', { name: '記録', exact: true })).toHaveCount(0);
    await expect(drawer.locator('h3').first()).toHaveCSS('font-family', /Mincho/);
    await expect(drawer.locator('[data-home-tab="member-schedule"]')).toHaveCSS('font-family', /Mincho/);
    await drawer.getByRole('button', { name: 'ホーム', exact: true }).click();
    await expect(drawer).toBeHidden();
    await expect(page.locator('#evaDashboard')).toBeVisible();
    await expect(page.locator('[data-eva-shortcut="member-sheet"]')).toHaveCount(0);
    await toggle.click();
    await page.setViewportSize({ width: 1280, height: 880 });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(drawer).toBeHidden();
    await toggle.click();
    await page.locator('#portalDrawerClose').click();
    await expect(drawer).toBeHidden();

    if (permission === 'システム管理者') {
      await page.setViewportSize({ width: 1280, height: 880 });
      await sidebar.getByRole('button', { name: 'システム管理', exact: true }).click();
      await expect(sidebar).toBeHidden();
      await page.locator('#systemPanel .toolbar').getByRole('button', { name: 'メニュー管理', exact: true }).click();
      const switches = page.locator('#systemMenuManagementList [role="switch"]');
      await expect(switches).toHaveCount(26);
      expect(await switches.evaluateAll((inputs) => inputs.map((input) => input.dataset.menuKey))).toEqual(declaredKeys);
      await page.locator('#menu-visible-member-sheet').check();
      await page.locator('#menu-visible-member-schedule').uncheck();
      await page.locator('#systemMenuManagementSaveBtn').click();
      await expect(page.locator('#systemMenuManagementStatus')).toHaveText('保存しました。');
      await page.locator('.navbar-brand').click();
      await expect(sidebar.locator('[data-home-tab="member-schedule"]')).toHaveCount(0);
      await expect(sidebar.locator('[data-home-tab="member-sheet"]')).toBeVisible();
      await expect(page.locator('[data-eva-shortcut="member-schedule"]')).toHaveCount(0);
      await expect(page.locator('[data-eva-shortcut="member-sheet"]')).toHaveCount(0);
      await expect(shortcuts).toHaveText(['練習指示']);
      await sidebar.locator('[data-home-tab="member-sheet"]').click();
      await expect(page.locator('#memberSheetTab')).toBeVisible();
      const savedGroups = await menuGroups(page, 'evaSidebar');
      await page.locator('.navbar-brand').click();
      await expect(page.locator('#evaDashboard')).toBeVisible();
      await expect(page.locator('#memberSheetTab')).toBeHidden();
      await page.setViewportSize({ width: 390, height: 844 });
      await toggle.click();
      await expect(drawer).toBeVisible();
      expect(await menuGroups(page, 'portalDrawerMenu')).toEqual(savedGroups);
      await expect(drawer.locator('[data-home-tab="member-schedule"]')).toHaveCount(0);
      await expect(drawer.locator('[data-home-tab="member-sheet"]')).toBeVisible();
      await drawer.locator('[data-home-tab="member-sheet"]').click();
      await expect(drawer).toBeHidden();
      await expect(page.locator('#memberSheetTab')).toBeVisible();
      await toggle.click();
      await drawer.getByRole('button', { name: 'ホーム', exact: true }).click();
      await expect(drawer).toBeHidden();
      await expect(page.locator('#evaDashboard')).toBeVisible();
      await expect(page.locator('[data-eva-shortcut="member-schedule"]')).toHaveCount(0);
      await expect(page.locator('[data-eva-shortcut="member-sheet"]')).toHaveCount(0);
      await expect(shortcuts).toHaveText(['練習指示']);
    }
  });
}

test('save failure preserves published settings and leaves switches editable', async ({ page }) => {
  const state = { visibility: Object.fromEntries(catalog.map((item) => [item.key, true])), failSave: true };
  await prepare(page, state);
  await openManagement(page);
  await page.locator('#menu-visible-member-recording').uncheck();
  await page.click('#systemMenuManagementSaveBtn');
  await expect(page.locator('#systemMenuManagementStatus')).toContainText('保存失敗テスト');
  await expect(page.locator('#systemMenuManagementSaveBtn')).toBeEnabled();
  await expect(page.locator('#menu-visible-member-recording')).not.toBeChecked();
  await expect(page.locator('#portalHomeMenu [data-home-tab="member-recording"]')).toHaveCount(1);
});
