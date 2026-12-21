const { test, expect } = require('@playwright/test');
const { installPortalApiMocks } = require('./fixtures/mockApi');
const { BOOTSTRAP_DATA } = require('./fixtures/mockData');

const concert = BOOTSTRAP_DATA.performances[0];
const piece = 'ベト5';
const parts = ['Cello', '1st Violin', '2nd Violin', 'Viola'];
const metadata = { performance_id: concert.id, performance_title: concert.title, piece, revision: 3, sort_order: 0, can_delete: true, is_new: true };
const image = { ...metadata, id: 71, kind: 'image', part: '1st Violin', name: '練習写真.webp' };
const pdf = { ...metadata, id: 72, kind: 'pdf', part: '1st Violin', name: '弓順指定.pdf' };
const readonly = { ...pdf, id: 73, part: '2nd Violin', can_delete: false, is_new: false, name: '第2バイオリン.pdf' };
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJQAAAABJRU5ErkJggg==', 'base64');
const upload = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 fixture') });

async function start(page, permission = '一般', { failList = false, onDownload } = {}) {
  const files = [image, pdf, readonly].map((file) => ({ ...file, can_delete: permission === '一般' && file.can_delete }));
  const requests = [];
  const scripts = [];
  page.on('request', (request) => {
    if (request.url().includes('/modules/bowings/')) scripts.push(new URL(request.url()).pathname);
  });
  await installPortalApiMocks(page, { permission });
  await page.route('**/api/bowings**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const headers = request.headers();
    requests.push({ method, path: url.pathname + url.search, headers, body: request.postData() });
    if (method === 'GET' && url.pathname === '/api/bowings') {
      if (failList) return route.fulfill({ status: 503, json: { detail: 'Fixture service unavailable' } });
      return route.fulfill({ json: { files, parts, editable_parts: permission === '一般' ? ['1st Violin'] : [] } });
    }
    if (method === 'POST' && url.pathname === '/api/bowings/notifications') {
      return route.fulfill({ status: 202, json: {} });
    }
    if (method === 'GET') {
      if (url.searchParams.has('download')) await onDownload?.();
      if (url.pathname.endsWith('/thumbnail') || url.pathname === '/api/bowings/71/file') {
        return route.fulfill({ contentType: 'image/png', body: pixel });
      }
      return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.7 fixture' });
    }
    const id = Number(url.pathname.split('/').pop());
    if (method === 'POST') files.push({ ...pdf, id: 74, name: '登録分.pdf', revision: 1, sort_order: 1 });
    if (method === 'PUT') {
      const index = files.findIndex((item) => item.id === id);
      files[index] = { ...files[index], name: '差替分.pdf', revision: files[index].revision + 1 };
    }
    if (method === 'DELETE') files.splice(files.findIndex((item) => item.id === id), 1);
    return route.fulfill({ json: { operation_id: headers['idempotency-key'] } });
  });
  await page.addInitScript(() => {
    window.pdfjsLib = {
      getDocument: () => ({ promise: Promise.resolve({ numPages: 1, getPage: async () => ({
        getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
        render: ({ canvasContext }) => {
          canvasContext.fillRect(0, 0, 8, 8);
          return { promise: Promise.resolve() };
        },
      }) }) }),
    };
  });
  await page.goto('/');
  await page.locator('#portalNameInput').fill('団員テスト');
  await page.locator('#portalPartInput').selectOption({ label: 'Violin' });
  await page.locator('#portalPasswordInput').fill('dummy-pass');
  await page.locator('#portalLoginBtn').click();
  await expect(page.locator('#memberPanel')).toBeVisible();
  return { requests, scripts, recoverList: () => { failList = false; } };
}

async function openPartInfo(page) {
  await page.locator('#portalHomeMenu').getByRole('button', { name: 'パート情報', exact: true }).click();
  await expect(page.locator('#memberPartInfoTab')).toBeVisible();
}

async function openBowings(page) {
  await page.locator('#memberPartInfo').getByRole('button', { name: 'ボウイング', exact: true }).click();
  await expect(page.locator('#memberBowingTab')).toBeVisible();
  return page.locator('#memberBowingInfo');
}

async function expandPart(host, part = '1st Violin') {
  const pieceSummary = host.locator('summary').filter({ hasText: new RegExp('^' + piece + '$') });
  if (await pieceSummary.locator('..').getAttribute('open') === null) await pieceSummary.click();
  const partSummary = host.locator('summary').filter({ hasText: new RegExp('^' + part + '$') });
  if (await partSummary.locator('..').getAttribute('open') === null) await partSummary.click();
}

function pdfRow(host, name) {
  return host.locator('.list-group-item').filter({ hasText: name });
}

test('opens lazily, loads visible image thumbnails and restores the list after PDF history navigation', async ({ page }) => {
  const { requests, scripts } = await start(page);
  expect(requests).toEqual([]);
  expect(scripts).toEqual([]);
  await openPartInfo(page);
  expect(requests).toEqual([]);
  expect(scripts).toEqual([]);
  const host = await openBowings(page);
  await expect(host.locator('summary').first()).toHaveText(concert.title);
  expect(scripts.map((url) => url.split('/').pop())).toEqual(['api.js', 'view.js']);
  expect(requests.map(({ path }) => path)).toEqual(['/api/bowings']);
  await expect(host.getByRole('button', { name: /練習写真/ })).toHaveCount(0);
  await expandPart(host);
  const photo = host.getByRole('button', { name: /練習写真/ });
  const pdfButton = pdfRow(host, pdf.name).getByRole('button', { name: '表示', exact: true });
  await expect(pdfButton).toBeVisible();
  await expect(photo.locator('.badge.text-bg-danger')).toHaveText('NEW');
  await expect(pdfRow(host, pdf.name).locator('.badge.text-bg-danger')).toHaveText('NEW');
  await expect(photo.locator('img')).toHaveAttribute('src', /^blob:/);
  expect(requests.map(({ path }) => path)).toEqual(['/api/bowings', '/api/bowings/71/thumbnail']);
  await photo.click();
  const overlay = page.getByRole('dialog', { name: image.name });
  const zoomed = overlay.getByRole('img');
  await expect(zoomed).toBeVisible();
  await overlay.getByRole('button', { name: '拡大', exact: true }).click();
  await expect(zoomed).toHaveAttribute('style', /width: 150%/);
  await overlay.getByRole('button', { name: '縮小', exact: true }).click();
  await expect(zoomed).toHaveAttribute('style', /width: 100%/);
  await page.keyboard.press('Escape');
  await expect(overlay).toHaveCount(0);
  await expect(photo).toBeFocused();

  await pdfButton.click();
  await expect(page.locator('#sheetViewerTitle')).toHaveText('弓順指定');
  await expect(page.locator('#sheetViewerBackBtn')).toBeHidden();
  await expect(page.locator('#sheetViewerPages canvas')).toHaveCount(1);
  expect(requests.find(({ path }) => path === '/api/bowings/72/file').headers['x-device-id']).toBeTruthy();
  await page.locator('#sheetViewerMenuBtn').click();
  await expect(host).toBeVisible();
  await pdfButton.click();
  await expect(page.locator('#memberSheetViewerTab')).toBeVisible();
  await page.goBack();
  await expect(host).toBeVisible();
  await page.goForward();
  await expect(pdfButton).toBeVisible();
  await expect(page.locator('#memberSheetViewerTab')).toBeHidden();
  await page.getByRole('button', { name: 'パート情報に戻る' }).click();
  await expect(page.locator('#memberPartInfoTab')).toBeVisible();
});

test('registers, replaces and deletes via the UI with the current revision and cancellation', async ({ page }) => {
  const { requests } = await start(page);
  await openPartInfo(page);
  const host = await openBowings(page);
  await host.getByRole('button', { name: 'ボウイングを登録' }).click();
  const form = host.locator('form');
  await expect(form.getByRole('combobox', { name: '演奏会', exact: true })).toHaveValue(String(concert.id));
  await form.getByRole('combobox', { name: '曲', exact: true }).selectOption(piece);
  const part = form.getByRole('combobox', { name: 'パート', exact: true });
  await expect(part.locator('option')).toHaveText(['選択してください', '1st Violin']);
  await part.selectOption('1st Violin');
  await form.getByLabel('ファイル').setInputFiles(upload('new.pdf'));
  await form.getByRole('button', { name: '登録する' }).click();
  await expect(host.locator('li').filter({ hasText: 'new.pdf' })).toContainText('成功');
  await expandPart(host);
  const original = pdfRow(host, pdf.name);
  const replacement = upload('replacement.pdf');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    original.getByRole('button', { name: '差し替え', exact: true }).click(),
  ]);
  page.once('dialog', (dialog) => dialog.accept());
  await chooser.setFiles(replacement);
  const updated = pdfRow(host, '差替分.pdf');
  const remove = updated.getByRole('button', { name: '削除', exact: true });
  await expect(remove).toBeEnabled();
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('差替分.pdf');
    await dialog.dismiss();
  });
  await remove.click();
  expect(requests.filter(({ method }) => method === 'DELETE')).toHaveLength(0);
  page.once('dialog', (dialog) => dialog.accept());
  await remove.click();
  await expect(updated).toHaveCount(0);

  const notifyRequests = requests.filter(({ path }) => path === '/api/bowings/notifications');
  expect(notifyRequests.map(({ method }) => method)).toEqual(['POST', 'POST']);
  const writes = requests.filter(({ method, path }) => method !== 'GET' && path !== '/api/bowings/notifications');
  expect(writes.map(({ method, path }) => [method, path])).toEqual([
    ['POST', '/api/bowings'], ['PUT', '/api/bowings/72'], ['DELETE', '/api/bowings/72'],
  ]);
  expect(writes[0].body).toContain('filename="new.pdf"');
  expect(writes[0].body).not.toContain('name="sort_order"');
  expect(writes[1].body).toMatch(/name="expected_revision"\r\n\r\n3\r\n/);
  expect(writes[1].body).not.toMatch(/name="(sort_order|heading)"/);
  expect(JSON.parse(writes[2].body)).toEqual({ expected_revision: 4 });
  for (const write of writes) {
    expect(write.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/i);
    expect(write.headers['x-device-id']).toBeTruthy();
  }
  expect(new Set(writes.map(({ headers }) => headers['idempotency-key'])).size).toBe(3);
});

test('recovers from a failed list request and allows an extra to browse without write controls', async ({ page }) => {
  const { requests, recoverList } = await start(page, 'エキストラ', { failList: true });
  await openPartInfo(page);
  const host = await openBowings(page);
  await expect(host).toContainText('サーバーで処理できませんでした');
  await expect(host).not.toContainText('Fixture service unavailable');
  recoverList();
  await host.getByRole('button', { name: '再試行' }).click();
  await expandPart(host);
  await expect(pdfRow(host, pdf.name).getByRole('button', { name: '表示', exact: true })).toBeVisible();
  await expect(host.getByRole('button', { name: /ボウイングを登録|差し替え|削除/ })).toHaveCount(0);
  await expect(host.getByRole('combobox', { name: 'パート', exact: true }).locator('option')).toHaveText(['すべて', '1st Violin', '2nd Violin', 'Cello', 'Viola']);
  expect(requests.every(({ method }) => method === 'GET')).toBe(true);
});

for (const width of [320, 390]) {
  test('bowing list and registration controls fit at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await start(page);
    await openPartInfo(page);
    const host = await openBowings(page);
    await expandPart(host);
    await host.getByRole('button', { name: 'ボウイングを登録' }).click();
    await expect(host.locator('form')).toBeVisible();
    const overflow = await host.evaluate((element) => {
      const screen = document.documentElement.clientWidth;
      const controls = [...element.querySelectorAll('button, summary, input, select')]
        .filter((control) => control.checkVisibility());
      return {
        page: document.documentElement.scrollWidth - screen,
        controls: controls.filter((control) => {
          const { left, right } = control.getBoundingClientRect();
          return left < 0 || right > screen;
        }).map((control) => control.textContent.trim() || control.tagName),
      };
    });
    expect(overflow.page).toBeLessThanOrEqual(0);
    expect(overflow.controls).toEqual([]);
  });
}

test('a confirmed desktop download keeps running after leaving the viewer', async ({ page }) => {
  let complete;
  const gate = new Promise((resolve) => { complete = resolve; });
  const { requests } = await start(page, '一般', { onDownload: () => gate });
  await openPartInfo(page);
  const host = await openBowings(page);
  await expandPart(host);
  await pdfRow(host, pdf.name).getByRole('button', { name: '表示', exact: true }).click();
  const requested = page.waitForRequest('**/api/bowings/72/file?download=1');
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#sheetViewerDownload').click();
  await requested;
  await page.locator('#sheetViewerMenuBtn').click();
  await expect(host).toBeVisible();
  const download = page.waitForEvent('download');
  complete();
  expect((await download).suggestedFilename()).toBe(pdf.name);
  expect(requests.find(({ path }) => path.endsWith('?download=1')).headers['x-device-id']).toBeTruthy();
});

test('closing the share sheet allows choosing a save destination again without re-fetching', async ({ page }) => {
  const { requests } = await start(page);
  await openPartInfo(page);
  const host = await openBowings(page);
  await expandPart(host);
  // Exercise the mobile save UI without launching a native share sheet on CI.
  await page.evaluate(() => {
    window.portalSheetSave.mode = () => 'mobile';
    window.portalSheetSave.canShareType = () => true;
    navigator.share = async () => { throw new DOMException('Share canceled', 'AbortError'); };
  });
  await pdfRow(host, pdf.name).getByRole('button', { name: 'DL', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'ボウイングの保存' });
  const share = dialog.getByRole('button', { name: '保存先を選ぶ' });
  await share.click();
  await expect(share).toBeEnabled();
  await expect(dialog.getByRole('button', { name: 'ダウンロード' })).toHaveCount(0);
  await expect(dialog).not.toContainText('保存しました');
  expect(requests.filter(({ path }) => path.endsWith('?download=1'))).toHaveLength(1);
});
