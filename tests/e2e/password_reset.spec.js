const { test, expect } = require('@playwright/test');
const { installPortalApiMocks } = require('./fixtures/mockApi');

const version = '2026-12-27T12:00:00.000000+09:00';
const marker = 'portalPasswordResetPending';
const decision = { member_name: '団員テスト', member_part: 'Violin', version, requests_available: true };

async function fillLogin(page) {
  await page.locator('#portalNameInput').fill('団員テスト');
  await page.locator('#portalPartInput').selectOption({ label: 'Violin' });
  await page.locator('#portalPasswordInput').fill('fixture-password');
}

async function finishReset(page) {
  await expect(page.getByRole('heading', { name: '新しいパスワードを決める' })).toBeVisible();
  const form = page.locator('form#portalResetCompleteForm[method="post"]');
  await expect(form.locator('[name="username"][autocomplete="username"]')).toHaveValue(decision.member_name);
  await expect(form.locator('[autocomplete="new-password"]')).toHaveCount(2);
  await form.getByLabel('新しいパスワード', { exact: true }).fill('new-password');
  await form.getByLabel('新しいパスワード（確認）', { exact: true }).fill('new-password');
  await page.getByRole('button', { name: '決定してログイン' }).click();
  await expect(page.locator('#memberPanel')).toBeVisible();
}

test('B resets the last member and logs in at phone width', async ({ page }) => {
  const submissions = [];
  await page.setViewportSize({ width: 390, height: 844 });
  await installPortalApiMocks(page, { passwordReset: {
    status: () => ({ ...decision, state: 'device' }),
    complete: body => submissions.push(body),
  } });
  await page.goto('/');
  await fillLogin(page);
  await page.locator('#portalLoginBtn').click();
  await expect(page.locator('#memberPanel')).toBeVisible();
  await page.locator('#portalDrawerToggle').click();
  await page.locator('#portalDrawerMenu').getByRole('button', { name: 'ログアウト' }).click();
  await expect(page.locator('#portalLoginForm')).toBeVisible();
  await expect(page.locator('#portalPasswordInput')).toHaveValue('');
  await expect(page.locator('#portalPartInput')).toHaveValue('');
  await page.getByRole('button', { name: 'パスワードを忘れた方' }).click();
  await expect(page.getByText('この端末で最後にログインした方：')).toBeVisible();
  await expect(page.getByText('団員テストさん（Violin）', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '団員テストさんではない方' })).toBeVisible();
  await page.getByRole('button', { name: 'ログイン画面に戻る' }).click();
  await expect(page.locator('#portalLoginForm')).toBeVisible();
  await page.locator('#portalForgotPasswordBtn').click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: '決定してログイン' }).click();
  await expect(page.getByText('新しいパスワードを入力してください')).toBeVisible();
  await page.locator('#portalResetPassword').fill('one');
  await page.locator('#portalResetPasswordConfirm').fill('two');
  await page.getByRole('button', { name: '決定してログイン' }).click();
  await expect(page.getByText('確認用パスワードが一致しません')).toBeVisible();
  await finishReset(page);
  expect(submissions).toEqual([expect.objectContaining({ method: 'device', version, password: 'new-password' })]);
});

test('C makes a request, resumes after approval, and completes on the same device', async ({ page }) => {
  const submitted = [];
  const completed = [];
  let state = 'none';
  await installPortalApiMocks(page, { passwordReset: {
    status: () => ({ ...decision, state }),
    submit: body => { submitted.push(body); state = 'requested'; return { state, requests_available: true }; },
    complete: body => completed.push(body),
  } });
  await page.goto('/');
  await fillLogin(page);
  await page.getByRole('button', { name: 'パスワードを忘れた方' }).click();
  const requestView = page.locator('#portalPasswordResetView');
  await expect(page.getByRole('heading', { name: 'パスワードを忘れた方', exact: true })).toBeVisible();
  await expect(requestView.getByLabel('名前', { exact: true }).and(page.locator('#portalResetName'))).toHaveValue('団員テスト');
  await expect(requestView.getByLabel('パート', { exact: true }).and(page.locator('#portalResetPart'))).toHaveValue('Violin');
  await expect(page.getByText('この端末では確認できないため、管理者にリセットを依頼します。')).toBeVisible();
  await page.getByRole('button', { name: '管理者にリセットを依頼する' }).click();
  await expect(page.getByRole('heading', { name: '依頼しました' })).toBeVisible();
  await expect(page.getByText('管理者がリセットすると、この端末で新しいパスワードを決められます。')).toBeVisible();
  await expect(page.getByText('画面を閉じても大丈夫です。あとで、同じ端末でもう一度開いてください。')).toBeVisible();
  await page.getByRole('button', { name: 'ログイン画面に戻る' }).click();
  expect(await page.evaluate(key => localStorage.getItem(key), marker)).toBe('1');
  state = 'approved';
  await page.reload();
  await expect(page.getByRole('heading', { name: '新しいパスワードを決める' })).toBeVisible();
  await expect(page.getByRole('button', { name: '団員テストさんではない方' })).toHaveCount(0);
  await page.getByRole('button', { name: 'ログイン画面に戻る' }).click();
  await expect(page.locator('#portalLoginForm')).toBeVisible();
  await page.locator('#portalForgotPasswordBtn').click();
  await finishReset(page);
  expect(completed).toEqual([expect.objectContaining({ device_id: submitted[0].device_id, method: 'request', version })]);
  expect(await page.evaluate(key => localStorage.getItem(key), marker)).toBeNull();
});

test('administration selects a specific pending request before approval', async ({ page }) => {
  let rows = [1, 2].map((id) => ({ id, member_id: 1, device_type: id === 1 ? 'iPhone' : 'PC', requested_at: version }));
  const attempts = [];
  let reads = 0;
  await installPortalApiMocks(page, { permission: '管理者', passwordReset: {
    list: () => { reads++; return rows; },
    approve: body => {
      attempts.push(body);
      rows = [];
      return { id: 1, name: '団員テスト', part: 'Violin', permission: '一般', password_set: true };
    },
  } });
  await page.goto('/');
  await fillLogin(page);
  await page.locator('#portalLoginBtn').click();
  await page.locator('#portalDrawerToggle').click();
  await page.locator('#portalDrawerMenu').getByRole('button', { name: '管理者メニュー' }).click();
  expect(reads).toBe(0);
  await page.locator('#adminPanel [data-tab="member"]').click();
  const member = page.locator('#memberListItems button').filter({ hasText: 'リセットの依頼あり' });
  await member.click();
  await expect(page.locator('#resetMemberPasswordBtn')).toBeDisabled();
  await page.locator('#memberResetRequestDetail').getByRole('radio', { name: /iPhone/ }).check();
  const dialogHandled = page.waitForEvent('dialog').then(async dialog => {
    const message = dialog.message();
    await dialog.accept();
    return message;
  });
  await page.locator('#resetMemberPasswordBtn').click();
  expect(await dialogHandled).toMatch(/さんのパスワードをリセットしますか？$/);
  const success = page.locator('#memberResetSuccess');
  await expect(success).toBeVisible();
  await expect(success).toHaveText('リセットしました。依頼した端末で、新しいパスワードを決められます。');
  expect(reads).toBe(1);
  expect(attempts).toEqual([{ request_id: 1, requested_at: version }]);
});

test('Enter submits once, keeps login values on redisplay, and preserves external event links', async ({ page }) => {
  const event = { id: 2, title: '外部ブラウザのイベント', date: '2099-01-02', deadline: '2099-01-01' };
  await installPortalApiMocks(page, { bootstrapOverrides: { events: [event] } });
  await page.route('**/api/events', route => route.fulfill({ json: [event] }));
  await page.route('**/api/extra/event_responses', route => route.fulfill({ json: [] }));
  let attempts = 0;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/auth/portal-login', async route => {
    attempts++;
    await held;
    await route.fallback();
  });
  await page.goto('/?openExternalBrowser=1#/event/2');
  await fillLogin(page);
  await page.evaluate(() => showPortalLogin());
  await expect(page.locator('form#portalLoginForm')).toHaveAttribute('method', 'post');
  await expect(page.locator('#portalNameInput')).toHaveValue('団員テスト');
  await expect(page.locator('#portalPartInput option:checked')).toHaveText('Violin');
  await expect(page.locator('#portalPasswordInput')).toHaveValue('fixture-password');
  await expect(page.locator('#portalNameInput')).toHaveAttribute('autocomplete', 'username');
  await expect(page.locator('#portalNameInput')).toHaveAttribute('name', 'username');
  await expect(page.locator('#portalPasswordInput')).toHaveAttribute('autocomplete', 'current-password');
  await expect(page.locator('#portalPasswordInput')).toHaveAttribute('name', 'password');
  try {
    await page.locator('#portalPasswordInput').press('Enter');
    await expect(page.locator('#portalLoginBtn')).toHaveText('確認中...');
    await page.locator('#portalPasswordInput').press('Enter');
    await expect(page.locator('#portalLoginBtn')).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.locator('#memberEventDetailView h5')).toHaveText(event.title);
  await expect(page).toHaveURL(/openExternalBrowser=1/);
  expect(attempts).toBe(1);
});

test('login button and Enter share the same in-flight submission', async ({ page }) => {
  await installPortalApiMocks(page);
  let attempts = 0;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/auth/portal-login', async route => {
    attempts++;
    await held;
    await route.fallback();
  });
  await page.goto('/');
  await fillLogin(page);
  const button = page.locator('#portalLoginBtn');
  try {
    await button.click();
    await expect(button).toHaveText('確認中...');
    await expect(button).toBeDisabled();
    await page.locator('#portalPasswordInput').press('Enter');
  } finally {
    release();
  }
  await expect(page.locator('#memberPanel')).toBeVisible();
  expect(attempts).toBe(1);
});

test('a failed forgot-password check leaves the login inputs available', async ({ page }) => {
  await installPortalApiMocks(page);
  await page.route('**/api/auth/password-reset/status', route => route.abort('failed'));
  await page.goto('/');
  await fillLogin(page);
  await page.locator('#portalForgotPasswordBtn').click();
  await expect(page.getByText('通信に失敗しました。もう一度お試しください。')).toBeVisible();
  await expect(page.locator('#portalLoginForm')).toBeVisible();
  await expect(page.locator('#portalPasswordInput')).toHaveValue('fixture-password');
  await expect(page.locator('#portalForgotPasswordBtn')).toBeEnabled();
});

test('B can switch to C, and an unavailable request stays disabled', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installPortalApiMocks(page, { passwordReset: {
    status: () => ({ ...decision, state: 'device', requests_available: false }),
  } });
  await page.goto('/');
  await page.getByRole('button', { name: 'パスワードを忘れた方' }).click();
  await page.getByRole('button', { name: '団員テストさんではない方' }).click();
  await expect(page.getByText('現在、管理者への依頼は使えません。システム管理者に直接ご連絡ください。')).toBeVisible();
  await expect(page.getByRole('button', { name: '管理者にリセットを依頼する' })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'ログイン画面に戻る' }).click();
  await expect(page.locator('#portalLoginForm')).toBeVisible();
});

test('a lost request or completion response can be recovered on reopening', async ({ page }) => {
  let state = 'none';
  let statusCalls = 0;
  let requestedDevice;
  await installPortalApiMocks(page, { passwordReset: {
    status: body => {
      statusCalls++;
      if (requestedDevice) expect(body.device_id).toBe(requestedDevice);
      return { ...decision, state };
    },
  } });
  await page.route('**/api/auth/password-reset/requests', async route => {
    requestedDevice = route.request().postDataJSON().device_id;
    state = 'requested';
    await route.abort('failed');
  });
  await page.route('**/api/auth/password-reset/complete', async route => {
    expect(route.request().postDataJSON()).toMatchObject({
      device_id: requestedDevice, method: 'request', version, password: 'new-password',
    });
    state = 'none';
    await route.abort('failed');
  });
  await page.goto('/');
  await fillLogin(page);
  expect(statusCalls).toBe(0);
  await page.locator('#portalForgotPasswordBtn').click();
  await page.locator('#portalResetRequest').click();
  await expect(page.getByText('通信に失敗しました。もう一度お試しください。')).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), marker)).toBe('1');
  await page.reload();
  await expect(page.getByRole('heading', { name: '依頼しました' })).toBeVisible();
  expect(statusCalls).toBe(2);

  state = 'approved';
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  await expect(page.getByRole('heading', { name: '新しいパスワードを決める' })).toBeVisible();
  expect(statusCalls).toBe(3);
  await page.locator('#portalResetPassword').fill('new-password');
  await page.locator('#portalResetPasswordConfirm').fill('new-password');
  await page.locator('#portalResetComplete').click();
  await expect(page.getByText('通信に失敗しました。もう一度お試しください。')).toBeVisible();
  await page.reload();
  await expect.poll(() => statusCalls).toBe(4);
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), marker)).toBeNull();
  await expect(page.locator('#portalLoginForm')).toBeVisible();
  await fillLogin(page);
  await page.locator('#portalPasswordInput').fill('new-password');
  const login = page.waitForRequest('**/api/auth/portal-login');
  await page.locator('#portalLoginBtn').click();
  expect((await login).postDataJSON().password).toBe('new-password');
  await expect(page.locator('#memberPanel')).toBeVisible();
});
