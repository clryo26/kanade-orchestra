const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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

async function normalScreenshotsMatch(page, before, after) {
  return page.evaluate(async ([beforePng, afterPng]) => {
    const decode = png => createImageBitmap(new Blob([
      Uint8Array.from(atob(png), byte => byte.charCodeAt(0)),
    ], { type: 'image/png' }));
    const [beforeImage, afterImage] = await Promise.all([decode(beforePng), decode(afterPng)]);
    try {
      const { width, height } = beforeImage;
      if (width !== afterImage.width || height !== afterImage.height) return false;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      const pixels = image => {
        context.clearRect(0, 0, width, height);
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, width, height).data;
      };
      const beforePixels = pixels(beforeImage);
      const afterPixels = pixels(afterImage);
      let changedPixels = 0;
      for (let index = 0; index < beforePixels.length; index += 4) {
        const difference = Math.max(
          Math.abs(beforePixels[index] - afterPixels[index]),
          Math.abs(beforePixels[index + 1] - afterPixels[index + 1]),
          Math.abs(beforePixels[index + 2] - afterPixels[index + 2]),
        );
        if (difference > 2) return false;
        if (difference > 0 && ++changedPixels > 100) return false;
      }
      return true;
    } finally {
      beforeImage.close();
      afterImage.close();
    }
  }, [before.toString('base64'), after.toString('base64')]);
}

function gate() {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
}

async function prepare(page, opts = {}) {
  const state = {
    theme: Object.hasOwn(opts, 'theme') ? opts.theme : 'normal',
    assets: [], auth: [], bootstraps: [],
    display: Object.hasOwn(opts, 'metronomeDisplay') ? opts.metronomeDisplay : 'radar', displaySaves: [], generation,
  };
  const permission = opts.permission || 'エキストラ';
  const deviceId = 'theme-test-browser';
  const device = () => ({
    authenticated_at: state.generation, member_id: 1, member_name: '団員テスト',
    member_part: 'Violin', permission, theme: state.theme,
    is_recording_manager: permission === 'システム管理者',
    is_sheet_manager: permission === 'システム管理者',
    ...(state.theme === 'eva' && state.display !== undefined ? { metronome_display: state.display } : {}),
  });
  await installPortalApiMocks(page, { permission });
  await page.route('**/api/auth/portal-login', (route) => {
    state.auth.push('login');
    return route.fulfill({ json: { authenticated: true, ...device() } });
  });
  await page.route('**/api/auth/devices/*', (route) => {
    state.auth.push('check');
    expect(route.request().headers()['x-device-id']).toBe(new URL(route.request().url()).pathname.split('/').at(-1));
    return route.fulfill({ json: { authenticated: true, device: device() } });
  });
  await page.route('**/api/bootstrap-lite', route => {
    const validator = route.request().headers()['if-none-match'];
    state.bootstraps.push(validator);
    if (validator === '"bootstrap-fixture"') return route.fulfill({ status: 304 });
    const menuVisibility = opts.menuVisibility ?? { 'notification-settings': true, 'theme-settings': true };
    return route.fulfill({
      json: { ...BOOTSTRAP_DATA, menu_visibility: menuVisibility },
      headers: { ETag: '"bootstrap-fixture"' },
    });
  });
  await page.route('**/api/auth/theme/metronome-display', route => {
    expect(route.request().method()).toBe('PUT');
    state.displaySaves.push(route.request().postDataJSON());
    if (state.failDisplay) return route.fulfill({ status: 503, json: { detail: '保存失敗' } });
    state.display = state.displaySaves.at(-1).metronome_display;
    return route.fulfill({ json: { theme: 'eva', metronome_display: state.display } });
  });
  await page.route('**/static/css/eva_theme.css?*', async (route) => {
    state.assets.push('css');
    return route.continue();
  });
  await page.route('https://fonts.googleapis.com/**', async (route) => {
    state.assets.push('font-css');
    return route.fulfill({ contentType: 'text/css', body: fontCss });
  });
  await page.route('https://fonts.gstatic.com/**', async (route) => {
    state.assets.push('font');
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


const memberHost = (page) => page.locator('#memberMetronomeHost');
const memberEntry = (page) => page.locator('#portalHomeMenu [data-home-tab="member-metronome"]');

async function tapIntervals(scope, interval) {
  await scope.locator('[data-metronome-tap]').evaluate((button, ms) => {
    for (let i = 0; i < 5; i += 1) {
      const event = new PointerEvent('pointerdown', { isPrimary: true });
      Object.defineProperty(event, 'timeStamp', { value: 100 + i * ms });
      button.dispatchEvent(event);
    }
  }, interval);
}


function writeToneWav(filePath, frequency, seconds = 4, sampleRate = 48000) {
  const samples = Math.floor(seconds * sampleRate);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const value = Math.round(0.25 * 32767 * Math.sin((2 * Math.PI * frequency * i) / sampleRate));
    data.writeInt16LE(value, i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(filePath, Buffer.concat([header, data]));
}

const tunerTest = test.extend({
  channel: 'chromium',
  launchOptions: [async ({}, use) => {
    const wavDir = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-eva-tuner-e2e-'));
    const wavPath = path.join(wavDir, 'a440.wav');
    try {
      writeToneWav(wavPath, 440);
      await use({ args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wavPath}`] });
    } finally {
      fs.rmSync(wavPath, { force: true });
      fs.rmdirSync(wavDir);
    }
  }, { scope: 'worker' }],
});

const metronomeTest = test.extend({
  channel: 'chromium',
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required'] },
});

async function instrument(page) {
  await page.addInitScript(() => {
    const record = { contexts: [], streams: [], workers: [], gum: 0, axes: [] };
    window.__tunerProbe = record;
    const OriginalContext = window.AudioContext;
    window.AudioContext = class extends OriginalContext {
      constructor(...args) {
        super(...args);
        record.contexts.push(this);
      }
    };
    const originalGum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      record.gum += 1;
      if (record.denyNext) {
        record.denyNext = false;
        throw new DOMException('Test microphone permission denied', 'NotAllowedError');
      }
      const stream = await originalGum(constraints);
      record.streams.push(stream);
      return stream;
    };
    const OriginalWorker = window.Worker;
    window.Worker = function (url, options) {
      const worker = new OriginalWorker(url, options);
      worker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'display-axis') record.axes.push([event.data.axis.min, event.data.axis.max]);
      });
      const terminate = worker.terminate.bind(worker);
      worker.terminate = () => { worker.__terminated = true; terminate(); };
      record.workers.push(worker);
      return worker;
    };
  });
}

async function probe(page) {
  return page.evaluate(() => {
    const record = window.__tunerProbe;
    return {
      gum: record.gum,
      contexts: record.contexts.map((ctx) => ctx.state),
      axes: record.axes.slice(),
      tracks: record.streams.flatMap((stream) => stream.getTracks().map((track) => track.readyState)),
      workers: record.workers.map((worker) => Boolean(worker.__terminated)),
    };
  });
}

async function expectReleased(page) {
  await expect.poll(async () => {
    const state = await probe(page);
    return state.tracks.every((s) => s === 'ended') &&
      state.contexts.every((s) => s === 'closed') &&
      state.workers.every(Boolean);
  }, { timeout: 5000 }).toBe(true);
}


async function openMemberTuner(page, drawer = false) {
  if (drawer) await page.locator('#portalDrawerToggle').click();
  await page.locator(drawer ? '#portalDrawerMenu' : '#portalHomeMenu')
    .getByRole('button', { name: 'チューナー', exact: true }).click();
  await expect(page.locator('#memberTunerTab')).toBeVisible();
}

async function expectMemberTone(page) {
  const tuner = page.locator('#memberTunerHost');
  const note = tuner.locator('[data-tuner-note]').filter({ hasText: /^A4$/ });
  const resume = tuner.getByRole('button', { name: 'タップして測定を再開', exact: true });
  await expect(note.or(resume)).toBeVisible({ timeout: 15000 });
  if (await resume.isVisible()) await resume.click();
  await expect(note).toBeVisible();
  await expect.poll(async () => {
    const hz = parseFloat(await tuner.locator('[data-tuner-frequency]').textContent());
    return hz > 439.5 && hz < 440.5;
  }).toBe(true);
  expect((await probe(page)).tracks).toContain('live');
}


for (const [width, tuner, metro] of [1440, 390].flatMap(width =>
  [false, true].flatMap(tuner => [false, true].map(metro => [width, tuner, metro])))) {
  test(`EVA equipment at ${width}px with tuner=${tuner}, metronome=${metro}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await prepare(page, {
      theme: 'eva',
      permission: 'システム管理者',
      menuVisibility: { 'member-tuner': tuner, 'member-metronome': metro },
    });
    await login(page);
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
    const labels = equipment.locator('button.tool > b');
    await expect(labels).toHaveText(expected);
    const adjacent = await page.locator('.eva-operation-bar').boundingBox();
    const equipmentBox = await equipment.boundingBox();
    expect(equipmentBox.x).toBeCloseTo(adjacent.x);
    expect(equipmentBox.width).toBeCloseTo(adjacent.width);
    for (const label of await labels.all()) {
      await expect(label).toHaveCSS('font-weight', '800');
      await expect(label).toHaveCSS('font-size', '16px');
      await expect(label).toHaveCSS('font-family', /Shippori Mincho B1.*Yu Mincho.*Hiragino Mincho ProN.*Noto Serif CJK JP/);
      expect((await label.locator('..').boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    if (width === 390 && expected.length === 2) {
      const [first, second] = await equipment.getByRole('button').all();
      expect((await first.boundingBox()).y).toBe((await second.boundingBox()).y);
    }
    await expect(page.locator('#portalHomeMenu h3').filter({ hasText: /^ツール$/ })).toHaveCount(1);
    if (width === 390) await page.locator('#portalDrawerToggle').click();
    const menu = page.locator(width === 390 ? '#portalDrawerMenu' : '#evaSidebar');
    const toolsGroup = menu.locator('.portal-menu-group').filter({
      has: page.getByRole('heading', { name: '道具', exact: true }),
    });
    await expect(toolsGroup).toBeVisible();
    await expect(menu.getByRole('heading', { name: 'ツール', exact: true })).toHaveCount(0);
    const entries = [
      ...(tuner ? [{ label: 'チューナー', tab: 'member-tuner', panel: '#memberTunerTab' }] : []),
      ...(metro ? [{ label: 'メトロノーム', tab: 'member-metronome', panel: '#memberMetronomeTab' }] : []),
    ];
    await expect(toolsGroup.getByRole('button')).toHaveText(entries.map(entry => entry.label));
    if (width === 390) await page.locator('#portalDrawerClose').click();
    for (const name of expected) {
      await equipment.getByRole('button', { name, exact: true }).click();
      await expect(page.locator(name === '音程測定' ? '#memberTunerTab' : '#memberMetronomeTab')).toBeVisible();
      await page.locator('.navbar-brand').click();
    }
    for (const { tab, panel } of entries) {
      if (width === 390) await page.locator('#portalDrawerToggle').click();
      await toolsGroup.locator(`[data-home-tab="${tab}"]`).click();
      await expect(page.locator(panel)).toBeVisible();
      if (width === 390) await expect(page.locator('#portalDrawer')).toBeHidden();
      await page.locator('.navbar-brand').click();
    }
  });
}


for (const width of [1440, 390]) {
  tunerTest(`EVA member tuner renders the measured tone at ${width}px`, async ({ page, context }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 850 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await context.grantPermissions(['microphone']);
    await instrument(page);
    const evaRequests = [];
    page.on('request', request => {
      if (request.url().includes('/tuner/eva_view.js')) evaRequests.push(request.url());
    });
    await prepare(page, { permission: '一般' });
    await login(page);
    await openMemberTuner(page);
    await expectMemberTone(page);
    const tuner = page.locator('#memberTunerHost');
    const normalHz = parseFloat(await tuner.locator('[data-tuner-frequency]').textContent());
    const reference = tuner.locator('[data-tuner-reference]');
    const normalA4 = await reference.textContent();
    const normalMicRequests = (await probe(page)).gum;
    expect(normalMicRequests).toBe(1);
    await tuner.locator('[data-tuner-range="full"]').click();
    await expect.poll(async () => (await probe(page)).axes.at(-1)).toEqual([25, 16000]);
    await tuner.locator('[data-tuner-range="harmonics"]').click();
    await expect.poll(async () => (await probe(page)).axes.at(-1)).toEqual([500, 16000]);
    expect(evaRequests).toEqual([]);
    await page.locator('.navbar-brand').click();
    await expectReleased(page);
    await page.evaluate(() => receivePortalTheme('eva'));
    await expect(page.locator('#evaEquipment')).toBeVisible();
    expect(evaRequests).toEqual([]);
    await page.evaluate(() => { window.__tunerProbe.denyNext = true; });
    await page.getByRole('button', { name: '音程測定', exact: true }).click();
    const evaTuner = tuner.locator('[data-tuner-root][data-eva-tuner]');
    await expect(evaTuner).toBeVisible();
    await expect(evaTuner.locator('.pnl > header > span')).toHaveText(['判定する音', '入力の大きさ', 'スペクトラム', '基準周波数']);
    await expect(evaTuner.locator('.eva-tuner-reading > div')).toHaveClass(['syncrow', 'al', 'rd', 'twave']);
    const svg = evaTuner.locator('svg[data-tuner-canvas]');
    const harmonics = tuner.getByRole('radio', { name: '倍音重視' });
    const fullRange = tuner.getByRole('radio', { name: '全音域' });
    await expect(harmonics).toBeChecked();
    await expect(svg.locator('[data-frequency="500"]')).toHaveText('500 Hz');
    await expect(svg.locator('[data-frequency="16000"]')).toHaveText('16 kHz');
    await expect(svg.locator('.spectrum-trace')).toHaveAttribute('d', '');
    await expect(evaTuner.locator('.lvl i')).toHaveCount(24);
    const levels = await page.evaluate(() => {
      const host = document.createElement('div');
      host.id = 'memberTunerHost';
      const view = window.PortalTunerLib.view.createTunerView(host, {}, { measureOnly: true });
      return [
        { rmsDbfs: -30, ambiguous: true },
        { rmsDbfs: -45, lowConfidence: true },
      ].map(level => {
        view.setLevel(level);
        return {
          notes: host.querySelectorAll('[data-tuner-confidence-note], .tuner-level-note').length,
          lit: host.querySelectorAll('.lvl i.on').length,
          value: host.querySelector('[data-tuner-level-bar]').getAttribute('aria-valuenow'),
        };
      });
    });
    expect(levels).toEqual([
      { notes: 0, lit: 16, value: '-30' },
      { notes: 0, lit: 12, value: '-45' },
    ]);
    await expect(tuner.getByText('マイクの使用が許可されていません', { exact: true })).toBeVisible();
    expect((await probe(page)).gum - normalMicRequests).toBe(1);
    await tuner.getByRole('button', { name: 'もう一度試す', exact: true }).click();
    const note = evaTuner.locator('[data-eva-note]');
    await expect(note).toHaveText('A4', { timeout: 15000 });
    await expect.poll(async () => parseFloat(await tuner.locator('[data-eva-hz]').textContent())).toBeCloseTo(normalHz, 0);
    await expect(reference).toHaveText(normalA4);
    expect((await probe(page)).gum - normalMicRequests).toBe(2);
    await expect(tuner.getByRole('button', { name: '画面いっぱいに表示' })).toHaveCount(0);
    await expect.poll(() => evaTuner.locator('.lvl i.on').count()).toBeGreaterThan(0);
    await fullRange.check();
    await expect(fullRange).toBeChecked();
    await expect(svg.locator('[data-frequency="25"]')).toHaveText('25 Hz');
    await expect(svg.locator('[data-frequency="16000"]')).toHaveText('16 kHz');
    await expect.poll(async () => (await probe(page)).axes.at(-1)).toEqual([25, 16000]);
    await expect(svg.locator('.spectrum-trace')).toHaveAttribute('d', /^M.+L/);
    const target = tuner.getByLabel('判定する音', { exact: true });
    await target.selectOption('60');
    await expect(tuner.locator('[data-eva-note]')).toHaveText('C4');
    await target.selectOption('');
    await expect(note).toHaveText('A4');
    const a4 = Number((await reference.textContent()).match(/(\d+) Hz/)[1]);
    await tuner.getByRole('button', { name: '基準周波数を1 Hz上げる' }).click();
    await expect(reference).toContainText(`${a4 + 1} Hz`);
    expect((await probe(page)).gum - normalMicRequests).toBe(2);
    await tuner.getByRole('button', { name: '測定を一時停止', exact: true }).click();
    await expect(tuner.locator('[data-tuner-chip-mic]')).toHaveText('一時停止中');
    await expect(tuner.locator('[data-eva-alert]')).toHaveText('未測定');
    await expectReleased(page);
    await harmonics.check();
    await expect(harmonics).toBeChecked();
    await expect(svg.locator('[data-frequency="25"]')).toHaveCount(0);
    await expect(svg.locator('[data-frequency="500"]')).toHaveText('500 Hz');
    await expect(svg.locator('.spectrum-trace')).toHaveAttribute('d', '');
    await tuner.getByRole('button', { name: '測定を再開', exact: true }).click();
    await expect(note).toHaveText('A4');
    await expect(tuner.locator('[data-tuner-chip-mic]')).toHaveText('測定中');
    expect((await probe(page)).gum - normalMicRequests).toBe(3);
    // Count drawing calls on the live canvas across navigation, even if it is detached.
    await evaTuner.locator('.eva-tuner-wave').evaluate(canvas => {
      const ctx = canvas.getContext('2d');
      const fillRect = ctx.fillRect.bind(ctx);
      window.evaWaveDraws = 0;
      ctx.fillRect = (...args) => { window.evaWaveDraws++; fillRect(...args); };
    });
    await expect.poll(() => page.evaluate(() => window.evaWaveDraws)).toBeGreaterThan(0);
    await page.locator('.navbar-brand').click();
    await expectReleased(page);
    expect(await page.evaluate(async () => {
      const count = window.evaWaveDraws;
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
      return window.evaWaveDraws - count;
    })).toBe(0);
    await page.evaluate(() => receivePortalTheme('normal'));
    await openMemberTuner(page);
    await expectMemberTone(page);
    await expect(tuner.locator('[data-eva-tuner]')).toHaveCount(0);
    await expect(reference).toContainText(`${a4 + 1} Hz`);
    expect(evaRequests).toHaveLength(1);
  });
}


for (const width of [1440, 390]) {
  metronomeTest(`member EVA displays the same transport and restores meter at ${width}px`, async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 850 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const requested = [];
    page.on('request', request => {
      if (request.url().includes('/metronome/eva_view.js')) requested.push(request.url());
    });
    const state = await prepare(page, { permission: '一般', metronomeDisplay: undefined });
    await login(page);
    await memberEntry(page).click();
    await expect(memberHost(page).locator('[data-metronome-root]')).toBeVisible();
    expect(requested).toEqual([]);
    await page.locator('.navbar-brand').click();
    state.theme = 'eva';
    await page.evaluate(() => receivePortalTheme('eva'));
    expect(requested).toEqual([]);
    await page.getByRole('button', { name: '速度基準', exact: true }).click();
    const host = memberHost(page);
    await expect(host.getByRole('radio', { name: '周回レーダー' })).toBeChecked();
    expect(requested).toHaveLength(1);
    const panels = host.locator('.mx > .pnl');
    await expect(panels.locator(':scope > header')).toHaveText(['リズム', 'テンポ', '設定']);
    if (width === 390) {
      const [rhythm, tempo, settings] = await Promise.all([0, 1, 2].map(i => panels.nth(i).boundingBox()));
      expect(tempo.y).toBeGreaterThanOrEqual(rhythm.y + rhythm.height);
      expect(settings.y).toBeGreaterThanOrEqual(tempo.y + tempo.height);
    }
    const meter = host.getByRole('combobox', { name: '拍子' });
    const visual = host.locator('.eva-metronome-visual');
    await expect(visual).toHaveAttribute('data-beats', '4');
    await expect(host.locator('.eva-metronome-light')).toHaveCount(4);
    await expect(host.locator('.tmp .tempo')).toBeHidden();
    await expect(host.locator('.eva-metronome-center')).toBeVisible();
    await meter.selectOption('6/8-6');
    await expect(host.locator('.eva-metronome-light')).toHaveCount(6);
    await meter.selectOption('6/8-2');
    await expect(host.locator('.eva-metronome-light')).toHaveCount(2);
    await meter.selectOption({ label: '拍子なし（強弱なし）' });
    await expect(visual).toHaveAttribute('data-beats', '1');
    const bpm = host.locator('[data-metronome-bpm]');
    const applyTap = host.locator('[data-metronome-tap-apply]');
    await tapIntervals(host, 500);
    await expect(applyTap).toBeEnabled();
    await applyTap.click();
    await expect(bpm).toHaveText('120');
    await host.locator('[data-metronome-bpm-step="10"]').click();
    await expect(bpm).toHaveText('130');
    await expect(host.locator('.eva-metronome-center')).toHaveText('130');
    for (const [step, tempo] of [[-10, 120], [-1, 119], [1, 120], [10, 130]]) {
      await host.locator(`[data-metronome-bpm-step="${step}"]`).click();
      await expect(host.locator('.eva-metronome-center')).toHaveText(String(tempo));
    }
    await host.locator('[data-metronome-tap-reset]').click();
    await expect(applyTap).toBeDisabled();
    await expect(host.locator('.tapn')).toHaveText('---');
    const volume = host.locator('[data-metronome-volume]');
    await volume.press('Home');
    await volume.press('ArrowRight');
    await expect(host.locator('[data-metronome-volume-value]')).toHaveText('1%');
    await page.evaluate(() => {
      const lib = window.PortalMetronomeLib;
      const createTransport = lib.transport.createTransport;
      lib.transport.createTransport = options => {
        const transport = createTransport(options);
        window.testMetronomePlan = () => {
          const { snapshot, map, revision, originScore, originFrame } = transport.getSegment();
          const events = lib.eventCompiler.compile({
            snapshot, tempoMap: map, revision, origin: { score: originScore, frame: originFrame },
            sampleRate: options.sampleRate, from: originScore,
            to: lib.rational.add(originScore, lib.rational.make(1, 1)),
          }).events;
          const volume = Number(document.querySelector('#memberMetronomeVolume').value) / 100;
          const bank = lib.sounds.createBank(options.sampleRate);
          return {
            generation: transport.getGeneration(), originFrame,
            events: events.map(({ frame, soundId, soundLevel, velocity }) => ({ frame, soundId, soundLevel, velocity })),
            voices: lib.playback.toVoices(events, bank, volume),
          };
        };
        return transport;
      };
    });
    await host.locator('[data-metronome-play]').click();
    const chip = host.locator('[data-metronome-chip-state]');
    await expect(chip).toHaveText('再生中');
    const primary = host.locator('.tmp [data-metronome-pause]');
    const secondary = host.locator('.tmp [data-metronome-play]');
    await expect(primary).toHaveText('一時停止');
    await expect(secondary).toHaveText('停止');
    const [mainBox, subBox] = await Promise.all([primary.boundingBox(), secondary.boundingBox()]);
    expect(subBox.x).toBeCloseTo(mainBox.x);
    expect(subBox.y).toBeGreaterThanOrEqual(mainBox.y + mainBox.height);
    await expect(secondary).toHaveCSS('background-color', 'rgb(11, 6, 7)');
    await expect(secondary).toHaveCSS('border-radius', '0px');
    const currentBeat = host.locator('.eva-metronome-light.eva-current');
    await expect(currentBeat).toHaveText('1');
    await expect(currentBeat.locator('circle')).toHaveAttribute('fill', '#f08724');
    await expect(host.locator('.eva-metronome-light.eva-downbeat')).toHaveCount(0);
    await expect(host.locator('.eva-metronome-sweep')).toBeHidden();
    const radarPlan = await page.evaluate(() => window.testMetronomePlan());
    expect(radarPlan.events).toHaveLength(4);
    expect(radarPlan.voices).toHaveLength(4);
    for (const voice of radarPlan.voices) {
      expect(voice.sound).toBe(radarPlan.voices[0].sound);
      expect(voice.gain).toBeCloseTo(0.007);
    }
    await host.getByRole('radio', { name: '脈動スコープ' }).check();
    await expect(host.locator('[data-eva-metronome]')).toHaveAttribute('data-display', 'scope');
    await expect(chip).toHaveText('再生中');
    await expect(visual.locator('canvas')).toBeVisible();
    await expect(visual).toHaveAttribute('data-current-beat', '0');
    await expect(visual).toHaveAttribute('data-unaccented', 'true');
    await expect(visual).toHaveAttribute('data-moving', 'false');
    await expect(host.locator('.eva-metronome-center')).toBeHidden();
    await expect(host.locator('.tmp .tempo')).toHaveText('♩＝130');
    await expect(bpm).toBeVisible();
    await expect.poll(() => state.displaySaves.length).toBe(1);
    await expect(host.getByRole('radio', { name: '脈動スコープ' })).toBeEnabled();
    expect(await page.evaluate(() => window.testMetronomePlan())).toEqual(radarPlan);
    await page.locator('.navbar-brand').click();
    state.theme = 'normal';
    await page.evaluate(() => receivePortalTheme('normal'));
    await memberEntry(page).click();
    await expect(meter).toHaveValue('6/8-2');
    await expect(meter.locator('option[value="unaccented"]')).toHaveCount(0);
    await expect(bpm).toHaveText('87');
    await expect(volume).toHaveValue('1');
    await expect(host.locator('[data-eva-metronome]')).toHaveCount(0);
    await host.locator('[data-metronome-play]').click();
    await expect(chip).toHaveText('再生中');
    const restoredPlan = await page.evaluate(() => window.testMetronomePlan());
    expect(restoredPlan.events.map(event => event.soundLevel)).toEqual([
      'group', 'subdivision', 'subdivision', 'pulse', 'subdivision', 'subdivision', 'group', 'subdivision',
    ]);
    expect(requested).toHaveLength(1);
    await page.locator('.navbar-brand').click();
    state.theme = 'eva';
    await page.evaluate(display => receivePortalTheme('eva', undefined, display), state.display);
    await page.getByRole('button', { name: '速度基準', exact: true }).click();
    await expect(meter).toHaveValue('6/8-2');
    await expect(host.getByRole('radio', { name: '脈動スコープ' })).toBeChecked();
    expect(state.displaySaves).toEqual([{ metronome_display: 'scope' }]);
  });
}

metronomeTest('EVA radar and scope show the active beat within the same bar', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const state = await prepare(page, { theme: 'eva', revisit: true });
  await page.locator('#evaEquipment').getByRole('button', { name: '速度基準' }).click();
  const host = memberHost(page);
  const visual = host.locator('.eva-metronome-visual');
  const canvas = visual.locator('canvas');
  await canvas.evaluate(element => {
    const ctx = element.getContext('2d');
    const original = {};
    for (const method of ['setTransform', 'fillRect', 'fillText', 'clip']) original[method] = ctx[method].bind(ctx);
    ctx.setTransform = (...args) => {
      element.testFrame = { beats: [], current: null, scans: 0 };
      original.setTransform(...args);
    };
    let highlightedX;
    ctx.fillRect = (x, y, width, height) => {
      if (width === 26 && height === 22) highlightedX = x + width / 2;
      original.fillRect(x, y, width, height);
    };
    ctx.fillText = (text, x, ...args) => {
      element.testFrame.beats.push(Number(text));
      if (Math.abs(highlightedX - x) < 0.01) element.testFrame.current = Number(text);
      highlightedX = undefined;
      original.fillText(text, x, ...args);
    };
    ctx.clip = (...args) => {
      element.testFrame.scans++;
      original.clip(...args);
    };
  });
  const scopeFrame = () => canvas.evaluate(element => element.testFrame);
  await page.evaluate(() => {
    const lib = window.PortalMetronomeLib;
    const createTransport = lib.transport.createTransport;
    lib.transport.createTransport = options => {
      const transport = createTransport(options);
      window.testEvaTransport = () => ({
        position: lib.rational.toNumber(transport.getPosition()),
        origin: transport.getSegment() ? lib.rational.toNumber(transport.getSegment().originScore) : null,
      });
      return transport;
    };
  });
  const transportPosition = () => page.evaluate(() => window.testEvaTransport());
  await host.getByRole('combobox', { name: '拍子' }).selectOption('3/4');
  await host.locator('[data-metronome-play]').click();
  await expect.poll(() => visual.evaluate(el => {
    const rotation = el.querySelector('.eva-metronome-sweep').getAttribute('transform');
    const degrees = Number(rotation?.slice(7, -1));
    return el.querySelector('.eva-current text')?.textContent === '2' && degrees >= 120 && degrees < 240;
  }), { intervals: [30, 60, 100] }).toBe(true);
  await host.getByRole('radio', { name: '脈動スコープ' }).check();
  await expect(canvas).toBeVisible();
  await expect.poll(async () => {
    const frame = await scopeFrame();
    return frame?.current === 2 && frame.scans > 0;
  }, { intervals: [30, 60, 100] }).toBe(true);
  await expect.poll(() => state.displaySaves).toEqual([{ metronome_display: 'scope' }]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(visual).toHaveAttribute('data-moving', 'false');
  await expect.poll(async () => {
    const frame = await scopeFrame();
    return frame?.scans === 0 && frame.beats.includes(frame.current);
  }).toBe(true);

  const primary = host.locator('.tmp [data-metronome-pause]');
  const secondary = host.locator('.tmp [data-metronome-play]');
  await expect(secondary).toHaveText('停止');
  await primary.click();
  await expect(primary).toHaveText('続きから再生');
  await expect(secondary).toHaveText('最初から再生');
  const pausedAt = (await transportPosition()).position;
  expect(pausedAt).toBeGreaterThan(0);
  await primary.click();
  await expect(primary).toHaveText('一時停止');
  expect((await transportPosition()).origin).toBe(pausedAt);
  await primary.click();
  await expect(secondary).toHaveText('最初から再生');
  await secondary.click();
  await expect(primary).toHaveText('一時停止');
  expect((await transportPosition()).origin).toBe(0);
  await secondary.click();
  await expect(secondary).toHaveText('再生');
  await expect(visual).toHaveAttribute('data-current-beat', '');
  await expect(visual).toHaveAttribute('data-beats', '3');
  await expect.poll(scopeFrame).toEqual({ beats: [1, 2, 3], current: null, scans: 0 });
  await host.getByRole('combobox', { name: '拍子' }).selectOption('6/8-6');
  await expect(visual).toHaveAttribute('data-beats', '6');
  await expect.poll(scopeFrame).toEqual({ beats: [1, 2, 3, 4, 5, 6], current: null, scans: 0 });
  await host.getByRole('combobox', { name: '拍子' }).selectOption('6/8-2');
  await expect(visual).toHaveAttribute('data-beats', '2');
  await expect.poll(scopeFrame).toEqual({ beats: [1, 2], current: null, scans: 0 });
  await host.getByRole('combobox', { name: '拍子' }).selectOption('unaccented');
  await expect.poll(scopeFrame).toEqual({ beats: [1], current: null, scans: 0 });
  await secondary.click();
  await expect(visual).toHaveAttribute('data-unaccented', 'true');
  await expect.poll(scopeFrame).toEqual({ beats: [1], current: 1, scans: 0 });
  await page.locator('.navbar-brand').click();
  await expect(host).toBeHidden();
});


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
    expect(state.auth).toEqual(['check']);
    await expect.poll(() => state.bootstraps).toHaveLength(1);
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
    expect(state.auth).toEqual(['check']);
    expect(state.bootstraps).toHaveLength(1);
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
  await expect.poll(() => state.bootstraps).toHaveLength(1);
  await page.locator('#evaEquipment').getByRole('button', { name: '速度基準' }).click();
  const radar = page.getByRole('radio', { name: '周回レーダー' });
  const scope = page.getByRole('radio', { name: '脈動スコープ' });
  await expect(radar).toBeChecked();
  expect(state.displaySaves).toEqual([]);
  const chooseScope = async expectedStatus => {
    const [response] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname ===
        '/api/auth/theme/metronome-display' && response.request().method() === 'PUT'),
      scope.click(),
    ]);
    expect(response.status()).toBe(expectedStatus);
    expect(response.request().headers()['x-auth-generation']).toBe(state.generation);
  };
  state.failDisplay = true;
  await chooseScope(503);
  await expect(page.getByText('表示方式を保存できませんでした。再試行してください。')).toBeVisible();
  expect(state.displaySaves).toEqual([{ metronome_display: 'scope' }]);
  await expect(radar).toBeChecked();
  await expect(scope).toBeEnabled();
  state.failDisplay = false;
  await chooseScope(200);
  await expect(scope).toBeEnabled();
  await expect(scope).toBeChecked();
  expect(state.displaySaves).toEqual([{ metronome_display: 'scope' }, { metronome_display: 'scope' }]);
  expect(state.bootstraps).toHaveLength(1);

  const secondDevice = await browser.newPage();
  try {
    const second = await prepare(secondDevice, {
      theme: 'eva', metronomeDisplay: state.display,
    });
    await login(secondDevice);
    await expect(memberPanel(secondDevice)).toBeVisible();
    expect(second.auth).toEqual(['login']);
    await expect.poll(() => second.bootstraps).toHaveLength(1);
    await secondDevice.locator('#evaEquipment').getByRole('button', { name: '速度基準' }).click();
    await expect(secondDevice.getByRole('radio', { name: '脈動スコープ' })).toBeChecked();
    expect(second.displaySaves).toEqual([]);
    expect(second.bootstraps).toHaveLength(1);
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
    window.oldDisplaySaveCount = 0;
    window.fetch = (url, init) => {
      if (url !== '/api/auth/theme/metronome-display') return fetchOriginal(url, init);
      window.oldDisplaySaveCount += 1;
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
  await radio.dispatchEvent('change');
  expect(await page.evaluate(() => window.oldDisplaySaveCount)).toBe(1);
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
