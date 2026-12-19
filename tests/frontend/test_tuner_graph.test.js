import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const root = process.cwd();
const graph = require(path.join(root, 'src/static/js/modules/tuner/graph.js'));
const spectrogram = require(path.join(root, 'src/static/js/modules/tuner/spectrogram.js'));
const evaLib = { releases: {} };
runInNewContext(readFileSync(path.join(root, 'src/static/js/modules/tuner/eva_view.js'), 'utf8'), { PortalTunerLib: evaLib });

describe('EVA measurement', () => {
  it.each([
    [0, 'normal', 100], [5, 'normal', 95], [7.7, 'caution', 92.3],
    [20, 'caution', 80], [20.1, 'warning', 79.9], [50, 'warning', 50], [100, 'warning', 0], [110, 'warning', 0],
  ])('maps ±%s cent using the original error', (abs, judgment, rate) => {
    for (const cents of [-abs, abs]) {
      const reading = evaLib.evaView.readingModel({
        state: 'locked', cents, frequency: 444, targetNote: { label: 'A4' }, note: { label: 'A♯4' },
      });
      expect(reading).toMatchObject({ judgment, cents, note: 'A4', hz: 444 });
      expect(reading.rate.toFixed(1)).toBe(rate.toFixed(1));
      expect(reading.angle).toBeCloseTo(cents * 0.06);
      expect(reading.marker).toBe(Math.max(-50, Math.min(50, cents)));
      if (!abs) expect(evaLib.evaView.waveY(30, 120, reading.angle, 1, 100))
        .toBe(evaLib.evaView.waveY(30, 120, 0, 1, 100));
    }
    expect(evaLib.evaView.readingModel({ state: 'none' })).toBeNull();
  });

  it('uses measured frequency pairs and preserves gaps', () => {
    const points = evaLib.evaView.spectrumPoints({
      frequencies: [-1, 500, 1000, 2500, 3500, 3501, 4001],
      values: [-20, -40, -100, 0, -20, -40, -40],
      source: [-20, -40, NaN, 0, -20, -40, -40],
      floor: -80, ceiling: 0, nyquist: 3500,
    });
    expect(points).toEqual([null, [500, 50], null, [2500, 100], [3500, 75], null, null]);
    expect(evaLib.evaView.spectrumPoints({
      frequencies: [25, 4000, 4001], values: [-100, -20, -20], source: [-100, -20, -20],
      floor: -80, ceiling: 0, nyquist: 24000,
    })).toEqual([[25, 0], [4000, 75], null]);
  });

  it.each([false, true])('draws measured waves with reduced motion=%s', (reduced) => {
    const lib = { releases: {} };
    runInNewContext(readFileSync(path.join(root, 'src/static/js/modules/tuner/eva_view.js'), 'utf8'), {
      PortalTunerLib: lib, matchMedia: () => ({ matches: reduced }),
    });
    const paths = [];
    const markers = [];
    let points;
    const context = new Proxy({
      beginPath() { points = []; },
      moveTo(x, y) { points.push([x, y]); },
      lineTo(x, y) { points.push([x, y]); },
      stroke() { if (points.length) paths.push(points); },
      fill() { markers.push({ color: this.fillStyle, tip: points.at(-1) }); },
    }, { get: (target, key) => target[key] ?? (() => {}) });
    const nodes = Object.fromEntries(['alert', 'sync', 'note', 'hz', 'cents'].map(key => [`[data-eva-${key}]`, {}]));
    const card = { dataset: {}, querySelector: selector => nodes[selector] };
    const view = lib.evaView.attach({ querySelector: selector => ({
      '.eva-tuner-reading': card,
      '.eva-tuner-wave': { clientWidth: 120, getContext: () => context },
      '[data-tuner-canvas]': { getContext: () => null },
    })[selector] });
    const reading = { state: 'locked', frequency: 440, targetNote: { label: 'A4' } };
    const draw = now => {
      paths.length = 0;
      markers.length = 0;
      view.spectrum({ now });
      return paths.slice();
    };
    view.reading({ ...reading, cents: 0 });
    const zero = draw(900);
    for (let band = 0; band < 3; band++) expect(zero[4 * band + 2]).toEqual(zero[4 * band + 3]);
    expect(markers).toEqual([{ color: '#82ff77', tip: [60, 145] }]);
    view.reading({ ...reading, cents: -7.7 });
    expect(card.dataset.judgment).toBe('caution');
    expect(nodes['[data-eva-sync]'].textContent).toBe('92.3%');
    expect(nodes['[data-eva-cents]'].textContent).toBe('-7.7 cent');
    const first = draw(900);
    expect(first[2]).not.toEqual(first[3]);
    expect(markers[0].color).toBe('#ffc046');
    if (reduced) expect(draw(1800)).toEqual(first);
    else expect(draw(1800)).not.toEqual(first);
    for (const [cents, x] of [[-110, 22], [110, 98]]) {
      view.reading({ ...reading, cents });
      draw(900);
      expect(markers).toEqual([{ color: '#ff505b', tip: [x, 145] }]);
      expect(nodes['[data-eva-sync]'].textContent).toBe('0.0%');
    }
    view.reading(null);
    expect(nodes['[data-eva-alert]'].textContent).toBe('未測定');
    draw(900);
    expect(markers).toEqual([]);
  });
});

function linearLogAxis(range, width) {
  const span = Math.log(range.max / range.min);
  return (f) => (width * Math.log(f / range.min)) / span;
}

describe('spectrum display ranges', () => {
  it('offers "倍音重視" 500 Hz-16 kHz (default) and "全音域" 25 Hz-16 kHz', () => {
    expect(graph.DEFAULT_DISPLAY_RANGE).toBe('harmonics');
    expect(graph.DISPLAY_RANGES.harmonics).toMatchObject({ label: '倍音重視', min: 500, max: 16000 });
    expect(graph.DISPLAY_RANGES.full).toMatchObject({ label: '全音域', min: 25, max: 16000 });
    expect(graph.resolveRange('unknown')).toBe(graph.DISPLAY_RANGES.harmonics);
  });

  it('limits measurable data to the lower of the display max and Nyquist', () => {
    const range = graph.DISPLAY_RANGES.harmonics;
    expect(graph.measurableLimit(range, 22050)).toBe(16000); // 44.1 kHz
    expect(graph.measurableLimit(range, 24000)).toBe(16000); // 48 kHz
    expect(graph.measurableLimit(range, 8000)).toBe(8000); // 16 kHz device: no data above 8 kHz
    expect(graph.measurableLimit(range, 0)).toBe(16000);
  });

  it('thins tick labels so they do not overlap on a narrow phone', () => {
    const full = graph.DISPLAY_RANGES.full;
    const narrow = graph.visibleTicks(full, linearLogAxis(full, 280));
    expect(narrow.map((t) => t.frequency)).toEqual([25, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 16000]);
    const labelled = narrow.filter((t) => t.label);
    for (let i = 1; i < labelled.length; i += 1) {
      expect(labelled[i].x - labelled[i - 1].x).toBeGreaterThanOrEqual(graph.MIN_TICK_LABEL_SPACING);
    }
    expect(labelled[0].label).toBe('25');
    const harmonics = graph.visibleTicks(graph.DISPLAY_RANGES.harmonics, linearLogAxis(graph.DISPLAY_RANGES.harmonics, 280));
    expect(harmonics[0].frequency).toBe(500);
    expect(harmonics.every((t) => t.frequency >= 500 && t.frequency <= 16000)).toBe(true);
  });

  it('marks harmonics inside the range, also for a fundamental below the range', () => {
    const range = graph.DISPLAY_RANGES.harmonics;
    const x = linearLogAxis(range, 300);
    const markers = graph.harmonicMarkers(110, range, 16000, x, 4);
    expect(markers[0]).toMatchObject({ number: 5, frequency: 550 }); // first multiple >= 500 Hz
    expect(markers.every((m) => m.frequency >= 500 && m.frequency <= 16000)).toBe(true);
    for (let i = 1; i < markers.length; i += 1) expect(markers[i].x - markers[i - 1].x).toBeGreaterThanOrEqual(4);
    // Nyquist-limited device: nothing above the measurable limit.
    expect(graph.harmonicMarkers(2000, range, 8000, x, 4).map((m) => m.frequency)).toEqual([4000, 6000, 8000]);
    expect(graph.harmonicMarkers(0, range, 16000, x, 4)).toEqual([]);
  });

  it('drops spectrum frames that belong to another display axis', () => {
    const canvas = { getContext: () => null, clientWidth: 300, clientHeight: 200 };
    const g = graph.createSpectrumGraph(canvas);
    g.setRange('full', 7);
    const frequencies = new Array(512).fill(0).map((_, i) => 25 * (16000 / 25) ** (i / 511));
    expect(g.setAxis({ axisId: 6, frequencies })).toBe(false); // stale axis answer
    expect(g.setAxis({ axisId: 7, frequencies, nyquist: 24000 })).toBe(true);
    expect(g.setSpectrum({ axisId: 6, display: new Float32Array(512) })).toBe(false);
    expect(g.setSpectrum({ axisId: 7, display: new Float32Array(512) })).toBe(true);
    g.setRange('harmonics', 8);
    expect(g.setSpectrum({ axisId: 7, display: new Float32Array(512) })).toBe(false); // waits for axis 8
    expect(g.getRange().id).toBe('harmonics');
  });

  it('passes the active axis and decaying levels to the EVA painter', () => {
    const paint = vi.fn();
    const g = graph.createSpectrumGraph({ getContext: () => ({}) }, { paint });
    g.setSession({ floorDb: -80, ceilingDb: 0, nyquist: 3500 });
    g.setSilent(false);
    g.setRange('harmonics', 1);
    const frequencies = [500, 1000, 3501];
    expect(g.setAxis({ axisId: 1, frequencies })).toBe(true);
    expect(g.setSpectrum({ axisId: 1, display: [-20, -10, -15] })).toBe(true);
    g.draw(100);
    const next = [-40, NaN, -15];
    expect(g.setSpectrum({ axisId: 1, display: next })).toBe(true);
    g.draw(120);
    const data = paint.mock.lastCall[0];
    expect(data).toMatchObject({ frequencies, source: next, floor: -80, ceiling: 0, nyquist: 3500 });
    expect(data.values[0]).toBeLessThan(-20);
    expect(data.values[0]).toBeGreaterThan(-40);
    expect(evaLib.evaView.spectrumPoints(data)).toEqual([
      [500, (data.values[0] + 80) * 100 / 80], null, null,
    ]);
    g.setRange('full', 2);
    expect(g.setSpectrum({ axisId: 1, display: next })).toBe(false);
    g.draw(140);
    expect(evaLib.evaView.spectrumPoints(paint.mock.lastCall[0])).toEqual([]);
  });
});

describe('spectrogram pixels', () => {
  it.each([
    [false, [[0, 0, 153, 255], [140, 51, 204, 255], [255, 173, 174, 255], [255, 255, 133, 255]]],
    [true, [[26, 18, 21, 255], [191, 108, 33, 255], [242, 176, 114, 255], [244, 232, 220, 255]]],
  ])('keeps sampling, time window, transparency and axis filtering with EVA=%s', (eva, [weak, middle, nearPeak, strong]) => {
    const store = spectrogram.createSpectrogramStore();
    const column = (upper, lower) => {
      const values = new Float32Array(spectrogram.ROWS).fill(NaN);
      values[256] = upper;
      values[0] = lower;
      return values;
    };
    store.push(column(0, 0), 0, 7); // outside the selected window
    store.push(column(-100, NaN), 0.1, 7);
    store.push(column(0, 0), 0.2, 8); // belongs to a different axis
    store.push(column(0, 0), 0.3, 7); // skipped when six time columns fit in four pixels
    store.push(column(-50, 0), 0.4, 7);
    store.push(column(-20, -100), 0.5, 7);
    store.push(column(NaN, NaN), 0.6, 7); // also skipped by horizontal sampling
    const image = { data: new Uint8ClampedArray(4 * 2 * 4) };
    const ctx = { createImageData: vi.fn(() => image), putImageData: vi.fn() };
    const canvas = {
      clientWidth: 4, clientHeight: 2, getContext: () => ctx,
      closest: vi.fn(() => eva ? {} : null),
    };
    spectrogram.drawSpectrogram(canvas, store, { axisId: 7, seconds: 0.6 });
    expect(canvas.closest).toHaveBeenCalledExactlyOnceWith('[data-portal-theme="eva"]');
    expect(ctx.createImageData).toHaveBeenCalledExactlyOnceWith(4, 2);
    expect(ctx.putImageData).toHaveBeenCalledExactlyOnceWith(image, 0, 0);
    const transparent = [0, 0, 0, 0];
    expect(Array.from(image.data)).toEqual([
      ...weak, ...transparent, ...middle, ...nearPeak,
      ...transparent, ...transparent, ...strong, ...weak,
    ]);
  });
});
