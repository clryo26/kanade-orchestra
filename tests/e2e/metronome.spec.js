const { test: base, expect } = require('@playwright/test');
const test = base.extend({
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] },
});
const { installPortalApiMocks } = require('./fixtures/mockApi');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Only the tuner layout cases use this continuous tone. Chromium's default
// fake audio changes pitch/confidence, so its warning can add a line between
// the bottom snapshot and pointerdown. Keep real capture/analysis running,
// using the same deterministic input as tuner.spec.js rather than hiding UI.
function stickyTunerTone() {
  const sampleRate = 48000;
  const data = Buffer.alloc(sampleRate * 4 * 2);
  for (let i = 0; i < data.length / 2; i += 1) {
    data.writeInt16LE(Math.round(0.25 * 32767 * Math.sin(2 * Math.PI * 440 * i / sampleRate)), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM, mono, 16 bit
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  // Keep generated audio outside the repository; publish it atomically because
  // Playwright evaluates specs in multiple processes.
  const directory = path.join(os.tmpdir(), 'portal-metronome-tuner-e2e');
  fs.mkdirSync(directory, { recursive: true });
  const destination = path.join(directory, 'a440.wav');
  const temporary = `${destination}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, Buffer.concat([header, data]));
  fs.renameSync(temporary, destination);
  return destination;
}

// Kept local to each spec: no test-only layout or tab API overrides.
async function settleStickyTuner(page, root) {
  await expect(root).toBeVisible();
  await expect(root.locator('[data-tuner-panel]:not([hidden]) [data-tuner-loading]')).toHaveCount(0);
  await expect(page.locator('#portalLoadingBar')).toBeHidden();
  await expect(page.locator('#portalDrawer')).toBeHidden();
  await expect(page.locator('#portalDrawerBackdrop')).toBeHidden();
  await root.evaluate(async (element) => {
    await document.fonts.ready;
    const animations = [];
    for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
      animations.push(...ancestor.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity));
    }
    await Promise.all(animations.map((a) => a.finished));
  });
  let previous;
  let stableSince = Date.now();
  // Pitch-quality hints use a one-second window. Two equal size samples can
  // precede their first update (CI C1: the page grew 20px before pointerdown).
  // Observe a full window of real layout/content stability; do not hide hints.
  await expect.poll(async () => {
    const shape = await root.evaluate((element) => {
      const panel = element.querySelector('[data-tuner-panel]:not([hidden])');
      const nav = document.querySelector('nav.navbar.sticky-top');
      const hint = element.querySelector('[data-tuner-confidence-note]');
      return [element.offsetWidth, element.offsetHeight, element.scrollHeight, panel.offsetHeight,
        document.scrollingElement.scrollHeight, nav?.getBoundingClientRect().height || 0,
        hint?.hidden, hint?.textContent].join(',');
    });
    if (shape !== previous) stableSince = Date.now();
    previous = shape;
    return Date.now() - stableSince;
  }, { timeout: 10000, intervals: [100, 200, 200] }).toBeGreaterThanOrEqual(1000);
}

async function stickyTunerSnapshot(root, id) {
  return root.evaluate(async (element, id) => {
    const bar = element.querySelector('[data-tuner-tabbar]');
    const button = id && bar.querySelector(`[data-tuner-tab="${id}"]`);
    const rect = (node) => node ? node.getBoundingClientRect().toJSON() : null;
    if (button) {
      const b = rect(button), r = rect(bar);
      if (b.left < r.left) bar.scrollLeft += b.left - r.left;
      else if (b.right > r.right) bar.scrollLeft += b.right - r.right;
    }
    const maximized = element.classList.contains('tuner-maximized');
    const scroller = maximized ? element : document.scrollingElement;
    // Always reach the current true bottom, including after lazy panel creation.
    // scrollTop assignment inherits CSS scroll-behavior (Bootstrap enables smooth
    // page scrolling). Move instantly so the snapshot cannot sample its animation.
    let bottomStableFrames = 0;
    let previousBottom;
    // Lazy content can change the bottom between frames. Keep targeting the
    // actual bottom, never a navbar-adjusted position, and retain the strict
    // assertion below if the bounded wait cannot reach a stable bottom.
    for (let i = 0; i < 120 && bottomStableFrames < 3; i += 1) {
      scroller.scrollTo({ top: scroller.scrollHeight - scroller.clientHeight, behavior: 'instant' });
      await new Promise(requestAnimationFrame);
      const bottom = scroller.scrollHeight - scroller.clientHeight;
      bottomStableFrames = bottom === previousBottom && Math.abs(scroller.scrollTop - bottom) <= 1
        ? bottomStableFrames + 1 : 0;
      previousBottom = bottom;
    }
    const ancestors = [];
    const following = [];
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      for (let sibling = node.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
        if (sibling.getClientRects().length) following.push({ tag: sibling.tagName, id: sibling.id, className: sibling.className, rect: rect(sibling) });
      }
      ancestors.push({ tag: node.tagName, id: node.id, overflowX: style.overflowX, overflowY: style.overflowY, transform: style.transform, rect: rect(node) });
    }
    const navbar = document.querySelector('nav.navbar.sticky-top');
    const navbarVisible = navbar && navbar.getClientRects().length && getComputedStyle(navbar).visibility === 'visible';
    const b = rect(button), r = rect(bar);
    const point = button ? {
      x: (Math.max(b.left, r.left, 0) + Math.min(b.right, r.right, innerWidth)) / 2,
      y: (b.top + b.bottom) / 2,
    } : null;
    const front = point ? document.elementFromPoint(point.x, point.y) : null;
    return {
      width: innerWidth, height: innerHeight, maximized,
      scroll: scroller.scrollTop, maxScroll: scroller.scrollHeight - scroller.clientHeight,
      bottomStableFrames, scrollBehavior: getComputedStyle(scroller).scrollBehavior,
      ancestors, navbar: rect(navbar), navbarVisible: Boolean(navbarVisible), root: rect(element), bar: r,
      analyzer: Boolean(element.querySelector('[data-tuner-analyzer]')),
      confidenceHint: [...element.querySelectorAll('[data-tuner-confidence-note]')].map((node) => ({ hidden: node.hidden, text: node.textContent })),
      loading: [...element.querySelectorAll('[data-tuner-loading]')].map((node) => ({ state: node.dataset.tunerLoading, text: node.textContent })),
      following, pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      barOverflowX: getComputedStyle(bar).overflowX, barFlexShrink: getComputedStyle(bar).flexShrink,
      transport: rect(document.querySelector('[data-metronome-transport]')),
      top: getComputedStyle(bar).top, paddingTop: getComputedStyle(element).paddingTop,
      offset: document.documentElement.style.getPropertyValue('--tuner-tabbar-top'),
      button: b, point, front: front ? { tag: front.tagName, id: front.id, className: front.className } : null,
      hit: Boolean(button && (front === button || button.contains(front))),
      clickPosition: button ? { x: point.x - b.left, y: point.y - b.top } : null,
    };
  }, id);
}

async function checkStickyTuner(page, root, testInfo, label) {
  const captureBefore = await probe(page);
  // Reopening can retain ended streams in the probe; the current run must be live.
  expect(captureBefore.tracks.some((state) => state === 'live')).toBe(true);
  // A live track alone does not mean the Worker has supplied its first pitch.
  // Wait for the real tone reading before measuring the initial layout.
  await expect.poll(async () => Number.parseFloat(await root.locator('[data-tuner-frequency]').textContent()))
    .toBeCloseTo(440, 0);
  const record = async (id, phase) => {
    await settleStickyTuner(page, root);
    const sample = await stickyTunerSnapshot(root, id);
    await testInfo.attach(`${label}-${id}-${phase}`, { body: JSON.stringify(sample, null, 2), contentType: 'application/json' });
    const detail = JSON.stringify(sample);
    expect(Math.abs(sample.scroll - sample.maxScroll), detail).toBeLessThanOrEqual(1);
    expect(sample.bottomStableFrames, detail).toBeGreaterThanOrEqual(3);
    expect(sample.maxScroll, detail).toBeGreaterThanOrEqual(0);
    if (sample.maximized) {
      expect(sample.top, detail).toBe('0px');
      expect(sample.barFlexShrink, detail).toBe('0');
      // The existing 44px touch targets must not collapse in the flex scroller.
      expect(sample.bar.height, detail).toBeGreaterThanOrEqual(44);
      expect(sample.bar.top, detail).toBeGreaterThanOrEqual(sample.root.top - 1);
      // Padding and safe-area stay in the existing maximized scroll container.
      expect(sample.bar.top, detail).toBeLessThanOrEqual(sample.root.top + parseFloat(sample.paddingTop) + 1);
    } else {
      expect(sample.bar.top, detail).toBeGreaterThanOrEqual((sample.navbarVisible ? sample.navbar.bottom : 0) - 1);
      expect(parseFloat(sample.top), detail).toBeCloseTo(sample.navbarVisible ? sample.navbar.height : 0, 1);
      // overflow: clip alone creates no scroll container; keep its diagnostic
      // value above and judge sticky containment by actual geometry/hit testing.
      expect(sample.ancestors.filter((a) => !['HTML', 'BODY'].includes(a.tag) && /^(auto|scroll|hidden)$/.test(a.overflowY)), detail).toEqual([]);
      expect(sample.ancestors.filter((a) => a.transform !== 'none'), detail).toEqual([]);
    }
    expect(sample.pageOverflow, detail).toBeLessThanOrEqual(1);
    expect(sample.barOverflowX, detail).toBe('auto');
    // A scrollable flex item can collapse while its 44px buttons overflow it.
    // Keep the whole existing touch target inside the bar's vertical clip.
    expect(sample.button.height, detail).toBeGreaterThanOrEqual(44);
    expect(sample.bar.top, detail).toBeLessThanOrEqual(sample.button.top + 1);
    expect(sample.bar.bottom, detail).toBeGreaterThanOrEqual(sample.button.bottom - 1);
    expect(sample.point.x, detail).toBeGreaterThanOrEqual(sample.button.left);
    expect(sample.point.x, detail).toBeLessThan(sample.button.right);
    expect(sample.point.x, detail).toBeGreaterThanOrEqual(0);
    expect(sample.point.x, detail).toBeLessThan(sample.width);
    expect(sample.point.y, detail).toBeGreaterThanOrEqual(0);
    expect(sample.point.y, detail).toBeLessThan(sample.height);
    expect(sample.hit, detail).toBe(true); // also catches the metronome transport covering a tab
    expect(sample.root.bottom, detail).toBeGreaterThanOrEqual(sample.bar.bottom - 1);
    return sample;
  };
  // Finish on measure so the existing maximize control is available to callers.
  for (const id of ['sound', 'analyzer', 'trainer', 'diagnosis', 'menu', 'measure']) {
    const before = await record(id, 'before');
    const button = root.locator(`[data-tuner-tab="${id}"]`);
    // Observe the trusted pointer before tab selection/lazy content changes.
    // Locator.click may scroll automatically: that must never rescue a tab
    // which was inaccessible at the actual bottom.
    await button.evaluate((element) => {
      element._stickyPointer = null;
      element.addEventListener('pointerdown', (event) => {
        const root = element.closest('[data-tuner-root]');
        const scroller = root.classList.contains('tuner-maximized') ? root : document.scrollingElement;
        element._stickyPointer = {
          trusted: event.isTrusted, x: event.clientX, y: event.clientY,
          scroll: scroller.scrollTop, maxScroll: scroller.scrollHeight - scroller.clientHeight,
        };
      }, { once: true });
    });
    await button.click({ position: before.clickPosition });
    const pointer = await button.evaluate((element) => element._stickyPointer);
    const clickDetail = JSON.stringify({ before, pointer });
    expect(pointer, clickDetail).not.toBeNull();
    expect(pointer.trusted, clickDetail).toBe(true);
    expect(Math.abs(pointer.scroll - before.scroll), clickDetail).toBeLessThanOrEqual(1);
    expect(Math.abs(pointer.scroll - pointer.maxScroll), clickDetail).toBeLessThanOrEqual(1);
    expect(Math.abs(pointer.x - before.point.x), clickDetail).toBeLessThanOrEqual(1);
    expect(Math.abs(pointer.y - before.point.y), clickDetail).toBeLessThanOrEqual(1);
    await expect(button).toHaveAttribute('aria-selected', 'true');
    await expect(root).toHaveAttribute('data-tab', id);
    await expect(root.locator(`[data-tuner-panel="${id}"]`)).toBeVisible();
    if (id === 'analyzer') {
      const analyzer = root.locator('[data-tuner-panel="analyzer"] [data-tuner-analyzer]');
      await expect(analyzer).toHaveCount(1);
      await expect(analyzer).toBeVisible();
      for (const selector of ['[data-tuner-graph-mode="cents"]', '[data-tuner-history-canvas]', '[data-tuner-analyse]', '[data-tuner-save-analysis]']) {
        await expect(analyzer.locator(selector)).toBeVisible();
      }
      await expect(root.locator('[data-tuner-loading]')).toHaveCount(0);
    }
    await record(id, 'after');
    await expect(root.locator('[data-tuner-chip-mic]')).toBeVisible();
    const captureAfter = await probe(page);
    expect(captureAfter.gum).toBe(captureBefore.gum);
    expect(captureAfter.tracks).toEqual(captureBefore.tracks);
    expect(captureAfter.tracks.some((state) => state === 'live')).toBe(true);
  }
}


// Metronome in the laboratory (MT-10 / MT-18 / MT-19 / MT-20 in a headless
// browser). Audible accuracy, iOS, Bluetooth and real instruments are device
// checks (MD-01..19) and are not claimed here.

// The full Chromium build: the headless shell has no fake microphone.
test.use({
  channel: 'chromium',
});

async function instrument(page) {
  await page.addInitScript(() => {
    const record = { contexts: [], gum: 0, streams: [] };
    window.__metronomeProbe = record;
    const Original = window.AudioContext;
    window.AudioContext = class extends Original {
      constructor(...args) {
        super(...args);
        record.contexts.push(this);
      }
    };
    if (navigator.mediaDevices) {
      const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (c) => {
        record.gum += 1;
        const s = await gum(c);
        record.streams.push(s);
        return s;
      };
    }
  });
}

async function probe(page) {
  return page.evaluate(() => {
    const r = window.__metronomeProbe;
    return {
      gum: r.gum,
      contexts: r.contexts.map((c) => c.state),
      tracks: r.streams.flatMap((s) => s.getTracks().map((t) => t.readyState)),
    };
  });
}

async function login(page) {
  await page.goto('/');
  await page.fill('#portalNameInput', '団員テスト');
  await page.selectOption('#portalPartInput', { label: 'Violin' });
  await page.fill('#portalPasswordInput', 'dummy-pass');
  await page.click('#portalLoginBtn');
  await expect(page.locator('#memberPanel')).toBeVisible();
}

async function openLaboratory(page) {
  await page.click('#portalDrawerToggle');
  await page.locator('#portalDrawerMenu').getByRole('button', { name: 'システム管理', exact: true }).click();
  await expect(page.locator('#systemPanel')).toBeVisible();
  await page.locator('#systemPanel .toolbar').getByRole('button', { name: '実験室', exact: true }).click();
  await expect(page.locator('#system-laboratoryTab')).toBeVisible();
}

async function openMetronome(page) {
  await openLaboratory(page);
  await page.locator('#system-laboratoryTab').getByRole('button', { name: 'メトロノーム', exact: true }).click();
  await expect(page.locator('#system-metronomeTab')).toBeVisible();
  await expect(page.locator('#systemMetronomeHost [data-metronome-root]')).toBeVisible();
}

const host = (page) => page.locator('#systemMetronomeHost');

async function showTab(page, name) {
  const tab = host(page).getByRole('tab', { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

test.describe('metronome for system administrators', () => {
  test.beforeEach(async ({ page, context }) => {
    await context.grantPermissions(['microphone']);
    await instrument(page);
    await installPortalApiMocks(page, { permission: 'システム管理者' });
  });

  test('opens without audio or microphone; play starts the click and stop / leaving releases it', async ({ page }) => {
    const requests = [];
    page.on('request', (r) => { if (r.url().includes('/static/js/modules/metronome/') || r.url().includes('/static/js/modules/audio/')) requests.push(r.url()); });
    await login(page);
    expect(requests).toHaveLength(0); // nothing metronome-related in the initial page load
    await openMetronome(page);
    // Entering the screen creates no AudioContext and never asks for the microphone.
    expect(await probe(page)).toMatchObject({ gum: 0, contexts: [] });
    await expect(host(page).locator('[data-metronome-chip-input]')).toHaveText('マイク：使っていません');
    await expect(host(page).getByRole('tab')).toHaveText(['基本', '拍子・リズム', '高度なリズム', '練習', '楽曲', '演奏解析', '設定']);
    for (const control of ['bpm-input', 'bpm-apply', 'bpm-error', 'count-in', 'timer', 'timer-left']) {
      await expect(host(page).locator(`[data-metronome-${control}]`)).toHaveCount(0);
    }
    // One release query for every metronome asset; the shared audio uses its own id.
    const metronomeRevs = new Set(requests.filter((u) => u.includes('/metronome/')).map((u) => new URL(u).searchParams.get('rev')));
    const audioRevs = new Set(requests.filter((u) => u.includes('/audio/')).map((u) => new URL(u).searchParams.get('rev')));
    expect(metronomeRevs.size).toBe(1);
    expect([...metronomeRevs][0]).toMatch(/^m-[0-9a-f]{12}$/);
    expect([...audioRevs][0]).toMatch(/^a-[0-9a-f]{12}$/);
    expect(requests.some((u) => u.includes('view_analysis') || u.includes('onset_adapter') || u.includes('storage_local'))).toBe(false);

    const play = host(page).locator('[data-metronome-play]');
    await play.click();
    await expect(host(page).locator('[data-metronome-chip-state]')).toHaveText(/再生中|カウント/);
    await expect.poll(async () => (await probe(page)).contexts).toEqual(['running']);
    const position = host(page).locator('[data-metronome-position]');
    await expect(position).toBeHidden();
    await expect(position).toHaveText(/^\d+小節 \d+拍$/);
    for (const tab of ['拍子・リズム', '高度なリズム', '練習', '楽曲', '演奏解析', '設定']) {
      await showTab(page, tab);
      await expect(position).toBeVisible();
    }
    await showTab(page, '基本');
    await expect(position).toBeHidden();
    expect((await probe(page)).gum).toBe(0); // the click never needs the microphone
    await play.click(); // stop
    await expect(host(page).locator('[data-metronome-chip-state]')).toHaveText('停止中');

    await play.click();
    await expect.poll(async () => (await probe(page)).contexts.at(-1)).toBe('running');
    const metronomeContexts = (await probe(page)).contexts.length;
    // Leaving the screen (laboratory list, then the tuner) closes the
    // metronome output at once; the tuner's own contexts are not counted.
    await openLaboratory(page);
    await expect.poll(async () => (await probe(page)).contexts.slice(0, metronomeContexts).every((s) => s === 'closed')).toBe(true);
    await page.locator('#system-laboratoryTab').getByRole('button', { name: 'チューナー', exact: true }).click();
    await expect(page.locator('#system-tunerTab')).toBeVisible();
    expect((await probe(page)).contexts.slice(0, metronomeContexts).every((s) => s === 'closed')).toBe(true);
  });

  test('lazy screens load and edit: layers, meter sequence, practice, score and analysis', async ({ page }) => {
    await login(page);
    await openMetronome(page);
    await showTab(page, '高度なリズム');
    await expect(host(page).locator('[data-metronome-density]')).toContainText('音の数');
    await host(page).locator('[data-metronome-add-layer]').click();
    await expect(host(page).locator('[data-metronome-layer]')).toHaveCount(1);
    await expect(host(page).locator('[data-metronome-poly-mode]')).toHaveAttribute('data-metronome-poly-mode', /grid|per-layer/);
    await host(page).locator('[data-metronome-meter-sequence]').fill('3/4, 2/4');
    await host(page).locator('[data-metronome-meter-sequence-apply]').click();
    await expect(host(page).getByText('2 小節の拍子を順に繰り返します')).toBeVisible();

    await showTab(page, '楽曲');
    await expect(host(page).locator('[data-metronome-bar-runs]')).toContainText('3/4');
    await host(page).locator('[data-metronome-score-meter]').fill('4/4');
    await host(page).locator('[data-metronome-score-count]').fill('4');
    await host(page).locator('[data-metronome-add-bars]').click();
    // Bars cannot follow an endless repeat (it must end at the last bar).
    await expect(host(page).locator('[data-metronome-score-status]')).toContainText('その後ろには小節を追加できません');
    await expect(host(page).locator('[data-metronome-score-events]')).toContainText('止めるまで');
    await host(page).locator('[data-metronome-score-events]').getByRole('button', { name: '削除' }).click();
    await host(page).locator('[data-metronome-add-bars]').click();
    await expect(host(page).locator('[data-metronome-score-status]')).toContainText('4 小節を追加しました');
    await expect(host(page).locator('[data-metronome-bar-runs]')).toContainText('3～6小節：4/4');

    await showTab(page, '練習');
    await expect(host(page).locator('[data-metronome-history-mode]')).toHaveValue('none'); // history is off by default
    await expect(host(page).locator('[data-metronome-chip-save]')).toHaveText('記録：保存しない');
    await host(page).locator('[data-metronome-add-step]').click();
    await expect(host(page).locator('[data-metronome-steps]')).toContainText('1. 演奏');

    await showTab(page, '演奏解析');
    await expect(host(page).locator('[data-metronome-mic]')).toBeVisible();
    await expect(host(page).getByText('この画面を読み込めませんでした')).toHaveCount(0);
    expect((await probe(page)).gum).toBe(0); // showing the analysis screen opens no microphone
    // No history database before the user chose to keep history.
    const dbs = await page.evaluate(async () => (indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : []));
    expect(dbs).not.toContain('portalMetronomeHistory');
  });

  test('the microphone opens only by an explicit tap and stopping it keeps the click', async ({ page }) => {
    await login(page);
    await openMetronome(page);
    await host(page).locator('[data-metronome-play]').click();
    await expect.poll(async () => (await probe(page)).contexts).toEqual(['running']);
    await showTab(page, '演奏解析');
    await host(page).locator('[data-metronome-mic]').click();
    await expect(host(page).locator('[data-metronome-chip-input]')).toContainText('使用中', { timeout: 10000 });
    let state = await probe(page);
    expect(state.gum).toBe(1);
    expect(state.contexts).toHaveLength(2); // its own input context, separate from the output
    await host(page).getByRole('button', { name: 'マイクを止める', exact: true }).click();
    await expect.poll(async () => (await probe(page)).tracks.every((t) => t === 'ended')).toBe(true);
    state = await probe(page);
    expect(state.contexts[0]).toBe('running'); // the click keeps playing
    await expect(host(page).locator('[data-metronome-chip-state]')).toHaveText(/再生中/);
  });

  test('phone width: no horizontal scroll and large touch targets for play / stop', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await login(page);
    await openMetronome(page);
    for (const name of ['基本', '拍子・リズム', '高度なリズム', '練習', '楽曲', '演奏解析', '設定']) {
      await showTab(page, name);
      const overflow = await page.evaluate(() => {
        const root = document.querySelector('#systemMetronomeHost [data-metronome-root]');
        return root.scrollWidth - root.clientWidth;
      });
      expect(overflow, name).toBeLessThanOrEqual(1);
    }
    const box = await host(page).locator('[data-metronome-play]').boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    const tabBox = await host(page).getByRole('tab', { name: '基本', exact: true }).boundingBox();
    expect(tabBox.height).toBeGreaterThanOrEqual(44);
  });
});

// launchOptions is worker-scoped: specialize the test fixture at file scope,
// keeping continuous input limited to tuner layout cases without describe.use().
const tunerLayoutTest = test.extend({
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${stickyTunerTone()}`] },
});

tunerLayoutTest.describe('tuner layout with continuous microphone input', () => {

for (const width of [390, 1280]) {
  tunerLayoutTest(`analysis tuner ${width}px: bottom tabs, maximization, close and reopen`, async ({ page, context }, testInfo) => {
    tunerLayoutTest.setTimeout(240000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    await context.grantPermissions(['microphone']);
    await page.addInitScript(() => {
      Object.defineProperty(Element.prototype, 'requestFullscreen', { configurable: true, value: undefined });
    });
    await instrument(page);
    await installPortalApiMocks(page, { permission: 'システム管理者' });
    await login(page);
    await openMetronome(page);
    await showTab(page, '演奏解析');
    const root = host(page).locator('[data-tuner-root]');
    for (let opening = 0; opening < 2; opening += 1) {
      await host(page).getByRole('button', { name: 'チューナーを表示する', exact: true }).click();
      const start = host(page).getByRole('button', { name: 'チューナーで測定を始める', exact: true });
      await start.click();
      // The first tap may load the launcher. Follow the production retry prompt.
      await page.waitForFunction(() => Boolean(window.PortalTunerLauncher));
      // Wait for either a mounted view or the real retry state; avoid racing enter().
      await expect.poll(async () => (await root.count()) > 0 ||
        ((await start.isVisible()) && (await start.isEnabled()))).toBe(true);
      if (await start.isVisible() && await start.isEnabled()) {
        await expect(host(page)).toContainText('チューナーを準備しています。もう一度押してください。');
        await start.click();
      }
      await expect(root).toHaveCount(1);
      await expect(root.locator('[data-tuner-tabbar]')).toHaveCount(1);
      await expect(root.locator('[data-tuner-chip-mic]')).toContainText('使用中');
      await checkStickyTuner(page, root, testInfo, `${width}-${opening}-normal`);
      const analyzer = await root.locator('[data-tuner-analyzer]').elementHandle();
      expect(analyzer).not.toBeNull();
      await root.locator('[data-tuner-maximize]').click();
      await expect(root).toHaveClass(/tuner-maximized/);
      await checkStickyTuner(page, root, testInfo, `${width}-${opening}-maximized`);
      // Maximizing changes presentation, not the root or its generated view.
      expect(await analyzer.evaluate((node) => node.isConnected &&
        node === node.closest('[data-tuner-root]').querySelector('[data-tuner-analyzer]'))).toBe(true);
      await root.locator('[data-tuner-maximize]').click();
      await expect(root).not.toHaveClass(/tuner-maximized/);
      await checkStickyTuner(page, root, testInfo, `${width}-${opening}-restored`);
      expect(await analyzer.evaluate((node) => node.isConnected &&
        node === node.closest('[data-tuner-root]').querySelector('[data-tuner-analyzer]'))).toBe(true);
      await host(page).getByRole('button', { name: 'チューナーを閉じる', exact: true }).click();
      await expect(root).toHaveCount(0);
      expect(await analyzer.evaluate((node) => node.isConnected)).toBe(false);
      await analyzer.dispose();
      await expect.poll(async () => (await probe(page)).tracks.every((state) => state === 'ended')).toBe(true);
      await expect.poll(async () => (await probe(page)).contexts.every((state) => state === 'closed')).toBe(true);
      if (opening === 0) {
        // Use the same launcher/workspace in the other real host before reopening.
        await openLaboratory(page);
        await page.locator('#system-laboratoryTab').getByRole('button', { name: 'チューナー', exact: true }).click();
        await expect(page.locator('#system-tunerTab')).toBeVisible();
        const laboratoryRoot = page.locator('#systemTunerHost [data-tuner-root]');
        await expect(laboratoryRoot.locator('[data-tuner-chip-mic]')).toContainText('使用中');
        await checkStickyTuner(page, laboratoryRoot, testInfo, `${width}-laboratory-host`);
        await openMetronome(page);
        await showTab(page, '演奏解析');
      }
    }
    expect(errors).toEqual([]);
  });
}
});

const memberHost = (page) => page.locator('#memberMetronomeHost');
const memberEntry = (page) => page.locator('#portalHomeMenu [data-home-tab="member-metronome"]');
const launcherScript = 'script[src*="/metronome/launcher.js?"]';
const bodyScript = 'script[src*="/metronome/index.js?"]';
const metronomeStyle = 'link[href*="/metronome.css?"]';

for (const width of [1440, 390]) {
  test(`member EVA displays the same transport and restores meter at ${width}px`, async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 850 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const requested = [];
    page.on('request', request => {
      if (request.url().includes('/metronome/eva_view.js')) requested.push(request.url());
    });
    await installPortalApiMocks(page, { permission: '一般' });
    await page.route('https://fonts.googleapis.com/**', route => route.abort());
    const device = { member_id: 1, member_name: '団員テスト', member_part: 'Violin',
      permission: '一般', authenticated_at: '2026-12-20T00:00:00+09:00', theme: 'normal' };
    await page.route('**/api/auth/portal-login', route => route.fulfill({ json: { authenticated: true, ...device } }));
    await page.route('**/api/auth/devices/*', route => route.fulfill({ json: { authenticated: true, device } }));
    const writes = [];
    await page.route('**/api/auth/theme/metronome-display', async route => {
      const body = route.request().postDataJSON();
      writes.push(body);
      await route.fulfill({ json: { theme: 'eva', ...body } });
    });
    await login(page);
    await memberEntry(page).click();
    await expect(memberHost(page).locator('[data-metronome-root]')).toBeVisible();
    expect(requested).toEqual([]);
    await page.locator('.navbar-brand').click();
    device.theme = 'eva';
    await page.evaluate(() => receivePortalTheme('eva'));
    expect(requested).toEqual([]);
    await page.getByRole('button', { name: '速度基準', exact: true }).click();
    const host = memberHost(page);
    await expect(host.getByRole('radio', { name: '周回レーダー' })).toBeChecked();
    expect(requested).toHaveLength(1);
    const meter = host.getByRole('combobox', { name: '拍子' });
    await meter.selectOption('6/8-2');
    await meter.selectOption({ label: '拍子なし（強弱なし）' });
    const bpm = host.locator('[data-metronome-bpm]');
    const applyTap = host.locator('[data-metronome-tap-apply]');
    await tapIntervals(host, 500);
    await expect(applyTap).toBeEnabled();
    await applyTap.click();
    await expect(bpm).toHaveText('120');
    await host.locator('[data-metronome-bpm-step="10"]').click();
    await expect(bpm).toHaveText('130');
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
          }).events.map(({ frame, soundId, soundLevel, velocity }) => ({ frame, soundId, soundLevel, velocity }));
          return { generation: transport.getGeneration(), originFrame, events };
        };
        return transport;
      };
    });
    await host.locator('[data-metronome-play]').click();
    const chip = host.locator('[data-metronome-chip-state]');
    await expect(chip).toHaveText('再生中');
    const currentBeat = host.locator('.eva-metronome-light.eva-current');
    await expect(currentBeat).toHaveText('1');
    await expect(host.locator('.eva-metronome-light.eva-lit')).toHaveCount(1);
    await expect(host.locator('.eva-metronome-light.eva-downbeat')).toHaveCount(0);
    await expect(host.locator('.eva-metronome-sweep')).toBeHidden();
    const radarPlan = await page.evaluate(() => window.testMetronomePlan());
    expect(radarPlan.events).toHaveLength(4);
    await host.getByRole('radio', { name: '脈動スコープ' }).check();
    await expect(host.locator('[data-eva-metronome]')).toHaveAttribute('data-display', 'scope');
    await expect(chip).toHaveText('再生中');
    await expect(currentBeat).toHaveText('1');
    await expect(host.locator('.eva-metronome-light.eva-lit')).toHaveCount(1);
    await expect(host.locator('.eva-metronome-light.eva-downbeat')).toHaveCount(0);
    await expect(host.locator('.eva-metronome-sweep')).toBeHidden();
    await expect.poll(() => writes.length).toBe(1);
    await expect(host.getByRole('radio', { name: '脈動スコープ' })).toBeEnabled();
    expect(await page.evaluate(() => window.testMetronomePlan())).toEqual(radarPlan);
    await page.locator('.navbar-brand').click();
    device.theme = 'normal';
    await page.evaluate(() => receivePortalTheme('normal'));
    await memberEntry(page).click();
    await expect(meter).toHaveValue('6/8-2');
    await expect(meter.locator('option[value="unaccented"]')).toHaveCount(0);
    await expect(bpm).toHaveText('87');
    await expect(host.locator('[data-eva-metronome]')).toHaveCount(0);
    await host.locator('[data-metronome-play]').click();
    await expect(chip).toHaveText('再生中');
    const restoredPlan = await page.evaluate(() => window.testMetronomePlan());
    expect(restoredPlan.events.map(event => event.soundLevel)).toEqual([
      'group', 'subdivision', 'subdivision', 'pulse', 'subdivision', 'subdivision', 'group', 'subdivision',
    ]);
    expect(requested).toHaveLength(1);
  });
}

async function tapIntervals(scope, interval) {
  await scope.locator('[data-metronome-tap]').evaluate((button, ms) => {
    for (let i = 0; i < 5; i += 1) {
      const event = new PointerEvent('pointerdown', { isPrimary: true });
      Object.defineProperty(event, 'timeStamp', { value: 100 + i * ms });
      button.dispatchEvent(event);
    }
  }, interval);
}

function weightPosition(scope) {
  return scope.locator('[data-metronome-weight]').getAttribute('transform');
}

for (const basicOnly of [false, true]) {
  test(`integer tempo, TAP and weight on the ${basicOnly ? 'member' : 'system'} view`, async ({ page }) => {
    await installPortalApiMocks(page, { permission: basicOnly ? '一般' : 'システム管理者' });
    await login(page);
    if (basicOnly) await memberEntry(page).click();
    else await openMetronome(page);
    const scope = basicOnly ? memberHost(page) : host(page);
    await expect(scope.locator('[data-metronome-root]')).toBeVisible();
    const bpm = scope.locator('[data-metronome-bpm]');
    const live = scope.locator('[data-metronome-tap-result][aria-live="polite"]');
    const apply = scope.locator('[data-metronome-tap-apply]');
    const update = (bpmTenths) => page.evaluate(({ basicOnly, bpmTenths }) => {
      const launcher = basicOnly ? window.PortalMemberMetronomeLauncher : window.PortalMetronomeLauncher;
      return launcher.getBody().api.setDraft({ bpmTenths });
    }, { basicOnly, bpmTenths });
    expect((await update(1206)).ok).toBe(true);
    await expect(bpm).toHaveText('121');
    await expect(scope.locator('[data-metronome-bpm-ref]')).toHaveText('♩ =');
    const svg = scope.locator('svg[data-metronome-pendulum]');
    await expect(svg).toHaveAttribute('aria-hidden', 'true');
    await expect(svg).toHaveAttribute('viewBox', '0 0 200 220');
    const distances = [];
    for (const [tempo, distance] of [[20, 150], [60, 107.4], [120, 80.5], [208, 59.2], [300, 45]]) {
      expect((await update(tempo * 10)).ok).toBe(true);
      await expect(bpm).toHaveText(String(tempo));
      const transform = await weightPosition(scope);
      expect(transform).toMatch(/^translate\(0 [\d.]+\)$/);
      const actual = 190 - Number(transform.slice(12, -1));
      expect(Math.abs(actual - distance)).toBeLessThan(0.1);
      expect(actual).toBeGreaterThan(0);
      expect(actual).toBeLessThan(170);
      distances.push(actual);
    }
    expect(distances).toEqual([...distances].sort((a, b) => b - a));
    await update(1200);
    const beforeStep = await weightPosition(scope);
    await scope.locator('[data-metronome-bpm-step="10"]').click();
    await expect(bpm).toHaveText('130');
    const afterStep = await weightPosition(scope);
    expect(afterStep).not.toBe(beforeStep);
    await expect(apply).toBeDisabled();
    await tapIntervals(scope, 497);
    await expect(live).toHaveText('推定 121（有効な間隔 4）');
    await apply.click();
    await expect(bpm).toHaveText('121');
    expect(await weightPosition(scope)).not.toBe(afterStep);
    const afterTap = await weightPosition(scope);
    await tapIntervals(scope, 187.5);
    await expect(live).toHaveText('推定 320（20～300の範囲外のため使えません）');
    await expect(apply).toBeDisabled();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // Dispatching instead of clicking also exercises the guarded handler.
    await apply.dispatchEvent('click');
    await expect(scope.locator('[data-metronome-message]')).toHaveText('テンポは20～300の範囲で指定してください。');
    await expect(bpm).toHaveText('121');
    expect(await weightPosition(scope)).toBe(afterTap);
    expect(errors).toEqual([]);
    if (!basicOnly) {
      const conceal = () => page.evaluate(() => window.PortalMetronomeLauncher.getBody().api.setConcealTempo(true));
      await conceal();
      await expect(bpm).toHaveText('？');
      const neutral = await weightPosition(scope);
      await update(2080);
      await expect(bpm).toHaveText('？');
      expect(await weightPosition(scope)).toBe(neutral);
    }
  });
}

for (const [permission, width] of [['一般', 320], ['エキストラ', 390], ['管理者', 390]]) {
  test(`${permission}: opens the basic metronome on demand and operates at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await instrument(page);
    await page.addInitScript(() => {
      window.metronomeStorageCalls = [];
      for (const method of ['getItem', 'setItem', 'removeItem']) {
        const original = Storage.prototype[method];
        Storage.prototype[method] = function (key, ...args) {
          if (key === 'portalMetronomeSettings') window.metronomeStorageCalls.push(method);
          return original.call(this, key, ...args);
        };
      }
    });
    const requests = [];
    page.on('request', (request) => requests.push(new URL(request.url()).pathname));
    await installPortalApiMocks(page, { permission });
    await login(page);
    for (const asset of [launcherScript, bodyScript, metronomeStyle]) await expect(page.locator(asset)).toHaveCount(0);
    await expect(page.locator('[data-tab="system-metronome"]')).toHaveCount(0);
    await memberEntry(page).click();
    const root = memberHost(page);
    await expect(root.locator('[data-metronome-root]')).toBeVisible();
    await expect(page.locator(launcherScript)).toHaveCount(1);
    await expect(page.locator(bodyScript)).toHaveCount(1);
    await expect(page.locator(metronomeStyle)).toHaveCount(1);
    expect(requests.filter((url) => /\/metronome\/(presets|trainer|storage_local|storage_remote|view_(advanced|practice|score|analysis))\.js$/.test(url))).toEqual([]);
    await expect(root.locator('[role="tablist"], [role="tabpanel"], [data-metronome-panel][aria-labelledby], [data-metronome-position], [data-metronome-chip-input], [data-metronome-chip-save]')).toHaveCount(0);
    await expect(root.locator('[data-metronome-meter-preset] option')).toHaveCount(9);
    await expect(root).not.toContainText(/拍子・リズム|マイク|記録/);
    await expect(root.locator('[data-metronome-bpm]')).toHaveText('120');
    await expect.poll(() => root.evaluate((element) => Math.max(
      element.scrollWidth - element.clientWidth,
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ))).toBeLessThanOrEqual(1);
    const chip = root.locator('[data-metronome-chip-state]');
    const play = root.locator('[data-metronome-play]');
    const pause = root.locator('[data-metronome-pause]');
    await expect(chip).toHaveText('停止中');
    await play.click();
    await expect(chip).toHaveText('再生中');
    await pause.click();
    await expect(chip).toHaveText('一時停止中');
    await expect(pause).toHaveText('続きから再生');
    await pause.click();
    await expect(chip).toHaveText('再生中');
    await play.click();
    await expect(chip).toHaveText('停止中');
    expect((await probe(page)).gum).toBe(0);
    expect(requests.filter((url) => /^\/api\/metronome(?:\/|$)/.test(url))).toEqual([]);
    expect(await page.evaluate(() => window.metronomeStorageCalls)).toEqual([]);
  });
}

test('system laboratory preloads only the shared launcher; the member and system views reuse assets', async ({ page }) => {
  await installPortalApiMocks(page, { permission: 'システム管理者' });
  await login(page);
  await openLaboratory(page);
  await expect.poll(() => page.evaluate(() => Boolean(window.PortalMemberMetronomeLauncher))).toBe(true);
  await expect(page.locator(launcherScript)).toHaveCount(1);
  await expect(page.locator(bodyScript)).toHaveCount(0);
  await expect(page.locator(metronomeStyle)).toHaveCount(0);
  await page.locator('#system-laboratoryTab').getByRole('button', { name: 'メトロノーム', exact: true }).click();
  await expect(host(page).locator('[data-metronome-root]')).toBeVisible();
  await page.locator('.navbar-brand').click();
  await memberEntry(page).click();
  await expect(memberHost(page).locator('[data-metronome-root]')).toBeVisible();
  await expect(page.locator(launcherScript)).toHaveCount(1);
  await expect(page.locator(bodyScript)).toHaveCount(1);
  await expect(page.locator(metronomeStyle)).toHaveCount(1);
  for (const id of ['metronomeVolume', 'memberMetronomeVolume']) await expect(page.locator(`#${id}`)).toHaveCount(1);
});

test('member history stops output and restores the screen without starting it', async ({ page }) => {
  await instrument(page);
  await installPortalApiMocks(page);
  await login(page);
  await memberEntry(page).click();
  const scope = memberHost(page);
  const chip = scope.locator('[data-metronome-chip-state]');
  const play = scope.locator('[data-metronome-play]');
  await play.click();
  await expect(chip).toHaveText('再生中');
  await page.goBack();
  await expect(memberEntry(page)).toBeVisible();
  await expect.poll(async () => (await probe(page)).contexts).toEqual(['closed']);
  await page.goForward();
  await expect(chip).toBeVisible();
  await expect(chip).toHaveText('停止中');
  await expect(play).toHaveText('再生');
  expect((await probe(page)).contexts).toEqual(['closed']);
});

for (const reason of ['logout', 'auth-cleared']) {
  for (const onScreen of [true, false]) {
    test(`${reason} resets member controls ${onScreen ? 'on screen' : 'after leaving'}`, async ({ page }) => {
      await installPortalApiMocks(page);
      await login(page);
      await memberEntry(page).click();
      const scope = memberHost(page);
      await scope.locator('[data-metronome-meter-preset]').selectOption('3/4');
      await scope.locator('[data-metronome-bpm-step="10"]').click();
      await scope.locator('[data-metronome-volume]').fill('25');
      await tapIntervals(scope, 400);
      await expect(scope.locator('[data-metronome-tap-result]')).toContainText('推定 150');
      if (!onScreen) await page.locator('.navbar-brand').click();
      // Exercise the shared logout/expiry notification after either staying or leaving.
      await page.evaluate((reason) => window.portalTunerLeave(reason), reason);
      if (onScreen) await page.locator('.navbar-brand').click();
      await memberEntry(page).click();
      await expect(scope.locator('[data-metronome-bpm]')).toHaveText('120');
      await expect(scope.locator('[data-metronome-meter-preset]')).toHaveValue('4/4');
      await expect(scope.locator('[data-metronome-volume]')).toHaveValue('60');
      await expect(scope.locator('[data-metronome-tap-result]')).toContainText('有効なタップ間隔 0');
      await expect(scope.locator('[data-metronome-pause]')).toBeDisabled();
    });
  }
}

test('member and system metronomes arbitrate output across two tabs', async ({ context }) => {
  const member = await context.newPage();
  const system = await context.newPage();
  await installPortalApiMocks(member, { permission: '一般' });
  await installPortalApiMocks(system, { permission: 'システム管理者' });
  await login(member);
  await memberEntry(member).click();
  await memberHost(member).locator('[data-metronome-play]').click();
  await expect(memberHost(member).locator('[data-metronome-chip-state]')).toHaveText('再生中');
  await system.goto('/');
  await expect(system.locator('#portalNameInput:visible, #memberPanel:visible').first()).toBeVisible();
  if (await system.locator('#portalNameInput').isVisible()) await login(system);
  await openMetronome(system);
  const play = host(system).locator('[data-metronome-play]');
  const chip = host(system).locator('[data-metronome-chip-state]');
  await play.click();
  await expect(chip).toHaveText('別のタブで使用中');
  await expect(host(system).locator('[data-metronome-message]')).toContainText('別のタブ');
  await member.locator('.navbar-brand').click();
  await expect.poll(() => system.evaluate(async () => (await navigator.locks.query()).held.length)).toBe(0);
  await play.click();
  await expect(chip).toHaveText('再生中');
});

for (const [asset, retry] of [
  ['improvement_suggestions.js', 'もう一度試す'], ['launcher.js', 'もう一度試す'],
  ['index.js', 'もう一度読み込む'], ['metronome.css', 'もう一度読み込む'],
]) {
  test(`member metronome retries a failed ${asset} load`, async ({ page }) => {
    await installPortalApiMocks(page);
    let attempts = 0;
    await page.route((url) => url.pathname.endsWith(`/${asset}`) && (
      asset === 'improvement_suggestions.js' || asset === 'metronome.css' || url.pathname.includes('/metronome/')
    ), (route) => ++attempts === 1 ? route.abort() : route.continue());
    await login(page);
    await memberEntry(page).click();
    await expect(memberHost(page).getByRole('status')).toContainText('メトロノームを読み込めませんでした');
    await expect(memberHost(page).locator('[data-metronome-root]')).toHaveCount(0);
    if (asset === 'metronome.css') await expect(page.locator(metronomeStyle)).toHaveCount(0);
    await memberHost(page).getByRole('button', { name: retry, exact: true }).click();
    await expect(memberHost(page).locator('[data-metronome-root]')).toBeVisible();
    expect(attempts).toBe(2);
    await expect.poll(() => page.locator(metronomeStyle).evaluate((link) => Boolean(link.sheet))).toBe(true);
  });
}

test('member metronome asks for a reload when a script registers the wrong release', async ({ page }) => {
  await installPortalApiMocks(page);
  await page.route('**/metronome/index.js?*', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: "window.PortalMetronomeLib.releases.index = 'stale-test-release';",
  }));
  await login(page);
  await memberEntry(page).click();
  await expect(memberHost(page).getByRole('status')).toContainText('新しい版が配信されています');
  await expect(memberHost(page).getByRole('button', { name: '再読み込み', exact: true })).toBeVisible();
  await expect(memberHost(page).locator('[data-metronome-root]')).toHaveCount(0);
});


tunerLayoutTest('EVA warning chips when metronome CSS was loaded in the normal theme', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  await installPortalApiMocks(page, { permission: 'システム管理者' });
  await page.route('https://fonts.googleapis.com/**', (route) => route.abort());
  await login(page);
  await openMetronome(page);
  await expect.poll(() => page.locator('link[href*="/metronome.css?"]').evaluate((link) => Boolean(link.sheet))).toBe(true);
  await expect(page.locator('link[href*="/eva_theme.css?"]')).toHaveCount(0);
  await page.evaluate(() => receivePortalTheme('eva'));
  await expect(page.locator('html')).toHaveAttribute('data-portal-theme', 'eva');

  const root = host(page).locator('[data-metronome-root]');
  const chip = root.locator('[data-metronome-chip-state]');
  await expect(chip).toHaveCSS('background-color', 'rgb(26, 18, 21)');
  // Exercise the CSS state contract on the mounted chip without an audio interruption or a second tab.
  for (const state of ['interrupted', 'waiting', 'busy']) {
    await root.evaluate((element, value) => { element.dataset.state = value; }, state);
    await expect(chip).toHaveCSS('background-color', 'rgb(48, 32, 25)');
    await expect(chip).toHaveCSS('border-top-color', 'rgb(240, 135, 36)');
    await expect(chip).toHaveCSS('color', 'rgb(244, 232, 220)');
  }
});

for (const width of [1440, 390]) {
  tunerLayoutTest('EVA metronome transport, tabs and analysis at ' + width + 'px', async ({ page, context }) => {
    tunerLayoutTest.setTimeout(90000);
    await page.setViewportSize({ width, height: 850 });
    await context.grantPermissions(['microphone']);
    await instrument(page);
    await installPortalApiMocks(page, { permission: 'システム管理者' });
    await page.route('https://fonts.googleapis.com/**', (route) => route.abort());
    await login(page);
    await page.evaluate(() => receivePortalTheme('eva'));
    await expect(page.locator('html')).toHaveAttribute('data-portal-theme', 'eva');
    const menu = width === 390 ? '#portalDrawerMenu' : '#evaSidebar';
    if (width === 390) await page.click('#portalDrawerToggle');
    await page.locator(menu).getByRole('button', { name: 'システム管理', exact: true }).click();
    await page.locator('#systemPanel .toolbar').getByRole('button', { name: '実験室', exact: true }).click();
    await page.locator('#system-laboratoryTab').getByRole('button', { name: 'メトロノーム', exact: true }).click();
    await expect.poll(() => page.locator('link[href*="/metronome.css?"]').evaluate((link) => {
      const eva = document.querySelector('link[href*="/eva_theme.css?"]');
      return Boolean(link.sheet && eva?.sheet && (eva.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING));
    })).toBe(true);
    const root = host(page).locator('[data-metronome-root]');
    const state = root.locator('[data-metronome-chip-state]');
    await expect(state).toHaveCSS('background-color', 'rgb(26, 18, 21)');
    const play = root.locator('[data-metronome-play]');
    await play.click();
    await expect(state).toHaveText(/再生中/);
    await expect(state).toHaveCSS('color', 'rgb(94, 227, 155)');
    await expect(root.locator('[data-metronome-position]')).toBeHidden();
    await expect(root.locator('[data-metronome-weight]')).toHaveCSS('fill', 'rgb(240, 135, 36)');
    await play.click();
    await expect(state).toHaveText('停止中');
    expect((await probe(page)).gum).toBe(0);

    for (const name of ['基本', '拍子・リズム', '高度なリズム', '練習', '楽曲', '設定', '演奏解析']) {
      await showTab(page, name);
      if (name === '基本') await expect(root.locator('[data-metronome-position]')).toBeHidden();
      else await expect(root.locator('[data-metronome-position]')).toBeVisible();
      const tab = root.getByRole('tab', { name, exact: true });
      await expect(tab).toHaveCSS('color', 'rgb(240, 135, 36)');
      await expect(tab).toHaveCSS('border-bottom-color', 'rgb(240, 135, 36)');
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
        .toBeLessThanOrEqual(1);
    }
    await showTab(page, '楽曲');
    await root.locator('[data-metronome-score-meter]').fill('3/4');
    await root.locator('[data-metronome-score-count]').fill('2');
    await root.locator('[data-metronome-add-bars]').click();
    const bars = root.locator('[data-metronome-bar-runs]');
    await expect(root.locator('[data-metronome-score-status]')).toContainText('2 小節を追加しました');
    await expect(bars.locator('.metronome-preset-title')).toHaveText('1～2小節：3/4');
    await expect(bars.locator('.metronome-preset').first()).toHaveCSS('background-color', 'rgb(26, 18, 21)');
    await expect(root.locator('.metronome-score-live')).toHaveCSS('background-color', 'rgb(26, 18, 21)');
    // Keep the click running during microphone setup and analysis.
    await root.locator('[data-metronome-score-enabled]').uncheck();
    await expect(bars).toContainText('3/4');
    await showTab(page, '練習');
    await root.locator('[data-metronome-add-step]').click();
    await expect(root.locator('[data-metronome-steps]')).toContainText('1. 演奏');
    await showTab(page, '楽曲');
    await expect(bars.locator('.metronome-preset-title')).toHaveText('1～2小節：3/4');
    await showTab(page, '基本');
    await play.click();
    await expect(state).toHaveText(/再生中/);
    await showTab(page, '演奏解析');
    await root.locator('[data-metronome-mic]').click();
    await expect(root.locator('[data-metronome-chip-input]')).toContainText('使用中');
    await root.locator('[data-metronome-analysis-start]').click();
    await root.locator('[data-metronome-analysis-stop]').click();
    const result = root.locator('[data-metronome-analysis-result] .metronome-table').first();
    await expect(result).toContainText('有効な拍');
    await expect(result).toHaveCSS('background-color', 'rgb(26, 18, 21)');
    await root.getByRole('button', { name: 'マイクを止める', exact: true }).click();
    await expect.poll(async () => (await probe(page)).tracks.every((track) => track === 'ended')).toBe(true);
    await expect(state).toHaveText(/再生中/);
    await showTab(page, '基本');
    await play.click();
    await expect(state).toHaveText('停止中');
    await showTab(page, '演奏解析');
    await root.getByRole('button', { name: 'チューナーを表示する', exact: true }).click();
    const start = root.getByRole('button', { name: 'チューナーで測定を始める', exact: true });
    await expect(start).toHaveCSS('color', 'rgb(240, 135, 36)');
    expect((await probe(page)).gum).toBe(1);
    const tuner = root.locator('[data-tuner-root]');
    await start.click();
    await page.waitForFunction(() => Boolean(window.PortalTunerLauncher));
    // A cold launcher asks for another explicit tap after its script loads.
    if (await root.getByText('チューナーを準備しています。もう一度押してください。', { exact: true }).isVisible()) {
      await start.click();
    }
    await expect(tuner).toHaveCSS('background-color', 'rgb(26, 18, 21)');
    await expect(tuner.locator('[data-tuner-canvas]')).toHaveCSS('background-color', 'rgb(6, 4, 5)');
    await expect(tuner.locator('[data-tuner-chip-mic]')).toContainText('使用中');
    await expect(tuner.locator('[data-tuner-note]')).toHaveText('A4', { timeout: 15000 });
    await expect.poll(async () => Number.parseFloat(await tuner.locator('[data-tuner-frequency]').textContent()))
      .toBeCloseTo(440, 0);
    await expect.poll(async () => (await probe(page)).gum).toBe(2);
    await root.getByRole('button', { name: 'チューナーを閉じる', exact: true }).click();
    await expect(tuner).toHaveCount(0);
    await expect.poll(async () => (await probe(page)).tracks).toEqual(['ended', 'ended']);
  });
}
