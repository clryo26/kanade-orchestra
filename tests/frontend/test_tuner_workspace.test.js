import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { IDBFactory } = require('fake-indexeddb');
const dir = path.join(process.cwd(), 'src/static/js/modules/tuner');
for (const name of ['music', 'temperament', 'target_model', 'onset', 'note_events', 'analysis_stats', 'measurement_store', 'session_coordinator', 'intonation_profile', 'storage_local', 'storage_remote', 'workspace']) {
  require(path.join(dir, `${name}.js`));
}
const L = globalThis.PortalTunerLib;

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k), map };
}

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, text: () => Promise.resolve(JSON.stringify(body)) };
}

function setup(options = {}) {
  const coordinator = L.sessionCoordinator.createSessionCoordinator();
  const opened = [];
  const factory = new IDBFactory();
  const idbFactory = { open: (...args) => { opened.push(args[0]); return factory.open(...args); } };
  const requests = [];
  const playbackStates = [];
  let perf = 1000;
  const storage = options.storage || memoryStorage();
  const ws = L.workspace.createWorkspace({
    lib: options.lib || L,
    release: 'test',
    body: {
      coordinator,
      setPlaybackState: (s) => playbackStates.push(s),
      getTargetConfig: () => ({ temperament: 'equal' }),
      getPrefs: () => ({ registerProfile: 'full', inputThreshold: { mode: 'manual', dbfs: -60 } }),
      getA4Tenths: () => 4420,
      getInstrument: () => options.instrument || null,
    },
    storage,
    idbFactory,
    request: (url, init) => { requests.push(url); return options.request ? options.request(url, init) : Promise.resolve(response(403, { detail: { code: 'ACCOUNT_STORAGE_UNAVAILABLE' } })); },
    deviceId: () => 'dev',
    now: () => perf,
    utcNow: () => 1_800_000_000_000 + perf,
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout: (id) => clearTimeout(id),
    ensureGroup: options.ensureGroup || (() => Promise.resolve()),
    isDocumentHidden: () => false,
  });
  return { ws, coordinator, opened, requests, playbackStates, storage, advance: (ms) => { perf += ms; } };
}

const frame = (f2, extra = {}) => Object.assign({ captureEpoch: 1, effectiveFrame2: f2, analysisEndFrameExclusive: Math.ceil(f2 / 2) + 2048, frequencyHz: 440, confidence: 0.9, rmsDbfs: -30, qualityFlags: 0, invalidReason: 0 }, extra);

describe('workspace persistence', () => {
  it('history saving "none" (default) opens no IndexedDB and sends nothing', async () => {
    const { ws, opened, requests } = setup();
    const api = ws.api();
    expect(api.historyPrefs().frequency).toBe('none');
    ws.onSession({ captureEpoch: 1, sampleRate: 48000 });
    for (let k = 0; k < 50; k += 1) ws.onPitch(frame(10000 + k * 2400));
    expect(await api.startRecording('free')).toEqual({ ok: false, reason: 'disabled' });
    expect(await api.saveSnapshot('analysis', ws.store.snapshot(), {})).toEqual({ ok: false, reason: 'disabled' });
    expect(api.isRecording()).toBe(false);
    expect(opened).toEqual([]);
    expect(requests).toEqual([]);
  });

  it('manual save stores summaries in the device namespace when account storage is unavailable', async () => {
    const { ws, requests } = setup();
    const api = ws.api();
    api.setHistoryPrefs({ frequency: 'manual' });
    ws.onSession({ captureEpoch: 1, sampleRate: 48000 });
    for (let k = 0; k < 90; k += 1) ws.onPitch(frame(10000 + k * 2400));
    ws.store.flush();
    const res = await api.saveSnapshot('analysis', ws.store.snapshot(), { events: [{ medianCents: 1.5 }], result: { ok: 1 } });
    expect(res).toMatchObject({ ok: true });
    expect(res.queued).toBeUndefined(); // destination "local" never uploads
    expect(requests).toEqual(['/api/tuner/identity']);
    expect(api.identity().status).toBe('device');
    const local = await api.local();
    const owner = await api.getOwner();
    expect(owner.ownerId).toMatch(/^device-/);
    const saved = await local.getSession(owner, res.sessionId);
    expect(saved.session).toMatchObject({ status: 'complete', a4Tenths: 4420, temperament: 'equal' });
    expect(saved.chunks.reduce((s, c) => s + c.frame2.length, 0)).toBe(90);
    expect(saved.events).toHaveLength(1);
  });

  it('logout while a save is in flight: the completion is stale and personal memory is cleared', async () => {
    let release;
    const { ws } = setup({ request: () => new Promise((r) => { release = r; }) });
    const api = ws.api();
    api.setHistoryPrefs({ frequency: 'manual' });
    ws.onSession({ captureEpoch: 1, sampleRate: 48000 });
    ws.onPitch(frame(10000));
    const pending = api.saveSnapshot('analysis', ws.store.snapshot(), {});
    await new Promise((r) => setTimeout(r, 0));
    ws.onLeave('logout');
    release(response(200, { ownerId: 'owner-of-previous-user', accountStorageAvailable: true, historyEpoch: 1 }));
    const res = await pending;
    expect(res.ok).toBe(false);
    expect(ws.store.frameCount()).toBe(0); // in-memory measurements forgotten
    expect(api.identity().status).toBe('unknown');
  });

  it('auto recording keeps measuring when saving stops, and leave interrupts the recording', async () => {
    const { ws, advance } = setup();
    const api = ws.api();
    api.setHistoryPrefs({ frequency: 'auto' });
    ws.onSession({ captureEpoch: 1, sampleRate: 48000 });
    expect(await api.startRecording('free')).toMatchObject({ ok: true });
    const statuses = [];
    api.on((type, p) => { if (type === 'save-status') statuses.push(p.state); });
    for (let k = 0; k < 40; k += 1) { advance(30); ws.onPitch(frame(10000 + k * 2400)); }
    ws.onLeave('tab');
    expect(statuses).toContain('interrupted');
    expect(api.isRecording()).toBe(false);
    ws.onPitch(frame(200000)); // measuring after leave still works (no throw)
    expect(ws.store.frameCount()).toBeGreaterThan(0);
  });

  it('setting history to "none" while recording discards the recording', async () => {
    const { ws } = setup();
    const api = ws.api();
    api.setHistoryPrefs({ frequency: 'auto' });
    ws.onSession({ captureEpoch: 1, sampleRate: 48000 });
    await api.startRecording('free');
    const statuses = [];
    api.on((type, p) => { if (type === 'save-status') statuses.push(p.state); });
    api.setHistoryPrefs({ frequency: 'none' });
    await new Promise((r) => setTimeout(r, 20));
    expect(api.isRecording()).toBe(false);
    expect(statuses).toContain('discarded');
  });

  it('recovers a stale "recording" session as incomplete when the owner is resolved again', async () => {
    const storage = memoryStorage();
    const first = setup({ storage });
    const api = first.ws.api();
    api.setHistoryPrefs({ frequency: 'auto' });
    first.ws.onSession({ captureEpoch: 1, sampleRate: 48000 });
    const started = await api.startRecording('free');
    const local = await api.local();
    // The tab disappears without leave; much later the owner is resolved again.
    first.advance(10 * 60 * 1000);
    first.ws.clearPersonal();
    const owner = await api.getOwner();
    await new Promise((r) => setTimeout(r, 20));
    const saved = await local.getSession(owner, started.sessionId);
    expect(saved.session.status).toBe('incomplete');
  });
});

describe('workspace conditions', () => {
  it('records the chosen instrument and the environment; only the instrument setting changes the key', () => {
    const instrument = { instrumentId: 'ins-1', revision: 2, settingRevision: 3, name: 'Clarinet' };
    const { ws } = setup({ instrument });
    const api = ws.api();
    const before = api.conditionsSnapshot();
    expect(before.conditions).toMatchObject({ instrumentId: 'ins-1', instrumentRevision: 2, settingRevision: 3, environment: null });
    expect(before.instrument.name).toBe('Clarinet');
    api.setEnvironment({ temperatureC: 24, humidityPct: 70, warmup: 'done' });
    const after = api.conditionsSnapshot();
    expect(after.conditions.environment).toEqual({ temperatureC: 24, humidityPct: 70, warmup: 'done', warmupMinutes: null });
    expect(after.conditionKey).toBe(before.conditionKey);
    ws.clearPersonal();
    expect(api.environment()).toBeNull();
  });
});

describe('workspace simultaneous mode', () => {
  it('flags frames inside an output interval (bit 16) only in simultaneous mode', () => {
    const { ws, coordinator } = setup();
    ws.onSession({ captureEpoch: 1, sampleRate: 48000 });
    ws.onClock({ captureEpoch: 1, contextTime: 1, performanceTime: 1000, sampleRate: 48000 });
    const seen = [];
    ws.api().on((type, f) => { if (type === 'pitch') seen.push(f.qualityFlags); });
    // Exclusive mode: output events are ignored.
    ws.onOutput({ type: 'start', frequencies: [440] });
    ws.onPitch(frame(100000));
    coordinator.setSimultaneous(true, true);
    coordinator.setCapture('running');
    ws.onOutput({ type: 'start', frequencies: [440] });
    ws.onPitch(frame(102400));
    ws.onOutput({ type: 'end' });
    ws.onPitch(frame(500000));
    expect(seen).toEqual([0, 16, 0]);
    ws.store.flush();
    const intervals = ws.store.snapshot().intervals;
    expect(intervals).toHaveLength(1);
    expect(intervals[0].kind).toBe('output');
    expect(intervals[0].endFrame2).toBeGreaterThan(intervals[0].startFrame2); // includes the after-sound margin
  });
});

describe('workspace external output (metronome clicks beside the tuner)', () => {
  it('excludes reported metronome clicks while measuring, also without the simultaneous declaration', () => {
    const { ws, coordinator, playbackStates } = setup();
    ws.onSession({ captureEpoch: 1, sampleRate: 48000 });
    ws.onClock({ captureEpoch: 1, contextTime: 1, performanceTime: 1000, sampleRate: 48000 });
    coordinator.setCapture('running');
    ws.onOutput({ type: 'click', external: true, frequencies: [] });
    ws.store.flush();
    const intervals = ws.store.snapshot().intervals;
    expect(intervals).toHaveLength(1);
    expect(intervals[0].kind).toBe('output');
    expect(intervals[0].endFrame2).toBeGreaterThan(intervals[0].startFrame2);
    expect(playbackStates).toEqual([]); // the tuner's own playback state is not touched
  });
});

describe('statistics client', () => {
  it('falls back to the same pure functions without a Worker and supersedes older requests', async () => {
    const client = L.workspace.createStatsClient({ release: 'x' });
    const ev = (s, m) => ({ sessionId: s, midi: 69, conditionsKey: 'k', durationSeconds: 1, observationCount: 20, coverage: 1, meanCents: m, medianCents: m, sdCents: 1, engineVersion: 'e', statsVersion: 1, startedAt: 1 });
    const first = client.request('diagnose', { events: [ev('a', 1)], conditionKey: 'k' });
    const second = client.request('diagnose', { events: ['a', 'b', 'c', 'd'].flatMap((s) => [ev(s, 6), ev(s, 6.2)]), conditionKey: 'k' });
    expect(await first).toEqual({ superseded: true });
    const res = await second;
    expect(res.notes['69']).toMatchObject({ nSessions: 4, tendency: 'high' });
    expect(client.usesWorker()).toBe(false);
  });

  it('a worker of another release is not trusted (falls back)', async () => {
    let posted = null;
    const fake = { postMessage: (m) => { posted = m; if (m.type === 'hello') setTimeout(() => fake.onmessage({ data: { type: 'ready', release: 'old' } }), 0); }, terminate() {} };
    const client = L.workspace.createStatsClient({ release: 'new', createWorker: () => fake });
    const res = await client.request('diagnose', { events: [], conditionKey: 'k' });
    expect(posted.type).toBe('hello');
    expect(res.notes).toEqual({});
    expect(client.usesWorker()).toBe(false);
  });
});

// Only the DOM operations used by workspace are modeled; the production tab
// API, ARIA and keyboard behavior have their own view_tabs regression suite.
describe('workspace views follow their attached root', () => {
  afterEach(() => vi.unstubAllGlobals());

  class Element {
    constructor() { this.children = []; this.dataset = {}; this.parent = null; }
    appendChild(node) { node.remove(); this.children.push(node); node.parent = this; return node; }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter((node) => node !== this);
      this.parent = null;
    }
    contains(node) { return this.children.includes(node); }
    querySelector() { return this.children.find((node) => node.dataset.tunerLoading) || null; }
  }
  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
    return { promise, resolve, reject };
  };
  const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
  const failure = 'この画面を読み込めませんでした。通信状態を確認してから、もう一度タブを選んでください。';

  function harness(ensureGroup) {
    vi.stubGlobal('document', { createElement: () => new Element() });
    const lib = { ...L, viewAnalyzer: undefined };
    const createTabs = vi.fn((root, handlers) => {
      if (root.tabs) return root.tabs;
      let current = 'measure';
      const panels = Object.fromEntries(['measure', 'analyzer', 'sound', 'trainer', 'diagnosis', 'menu'].map((id) => [id, new Element()]));
      root.tabs = {
        panel: (id) => panels[id], current: () => current,
        select: (id) => { current = id; handlers.onTab(id); },
      };
      handlers.onTab('measure');
      return root.tabs;
    });
    lib.viewTabs = { createTabs };
    const load = vi.fn((group) => ensureGroup ? ensureGroup(lib, group) : Promise.resolve());
    const state = setup({ lib, ensureGroup: load });
    const factory = vi.fn((panel) => {
      panel.appendChild(new Element());
      return { show: vi.fn(), destroy: vi.fn() };
    });
    const attach = () => state.ws.attach(new Element());
    return { ...state, lib, load, factory, attach };
  }

  it('loads analysis lazily, reuses the same root, and rebuilds all cached views after close/reopen', async () => {
    const ready = deferred();
    const h = harness(async (lib) => { await ready.promise; lib.viewAnalyzer = { createAnalyzerView: h.factory }; });
    const root = new Element();
    const tabs = h.ws.attach(root);
    h.ws.onSession({ captureEpoch: 1, sampleRate: 48000 });
    h.ws.onPitch(frame(10000));
    h.ws.store.flush();
    const snapshot = h.ws.store.snapshot();
    const coordinator = h.ws.api().coordinator;
    tabs.select('analyzer');
    tabs.select('analyzer');
    expect(h.lib.viewAnalyzer).toBeUndefined();
    expect(h.factory).not.toHaveBeenCalled();
    await flush();
    expect(h.load).toHaveBeenCalledTimes(1);
    expect(h.load).toHaveBeenCalledWith('analysis');
    ready.resolve();
    await flush();
    expect(h.factory).toHaveBeenCalledTimes(1);
    const oldView = h.factory.mock.results[0].value;
    const soundFactory = vi.fn(() => ({ destroy: vi.fn() }));
    h.lib.viewSound = { createSoundView: soundFactory };
    tabs.select('sound');
    await flush();
    expect(h.ws.attach(root)).toBe(tabs);
    tabs.select('analyzer');
    await flush();
    expect(h.factory).toHaveBeenCalledTimes(1);
    expect(oldView.destroy).not.toHaveBeenCalled();
    h.ws.onLeave('hidden');
    const next = h.attach();
    expect(oldView.destroy).toHaveBeenCalledTimes(1);
    expect(soundFactory.mock.results[0].value.destroy).toHaveBeenCalledTimes(1);
    expect(h.ws.api().coordinator).toBe(coordinator);
    expect(h.ws.store.snapshot()).toEqual(snapshot);
    next.select('analyzer');
    await flush();
    expect(h.factory).toHaveBeenCalledTimes(2);
    expect(h.factory.mock.calls[1][0]).toBe(next.panel('analyzer'));
    expect(next.panel('analyzer').children).toHaveLength(1);
    next.select('sound');
    await flush();
    expect(soundFactory).toHaveBeenCalledTimes(2);
  });

  it.each(['success', 'failure'])('ignores an old root loading %s while the new root is loading', async (result) => {
    const old = deferred(), fresh = deferred();
    const h = harness(() => h.load.mock.calls.length === 1 ? old.promise : fresh.promise);
    const first = h.attach();
    first.select('analyzer');
    await flush();
    const next = h.attach();
    next.select('sound');
    next.select('analyzer');
    await flush();
    // Sound also loads; all new loads share this gate.
    h.lib.viewAnalyzer = { createAnalyzerView: h.factory };
    if (result === 'success') old.resolve();
    else old.reject(new Error('old load failed'));
    await flush();
    expect(h.factory).not.toHaveBeenCalled();
    expect(next.current()).toBe('analyzer');
    expect(next.panel('analyzer').children).toHaveLength(1);
    expect(next.panel('analyzer').children[0].dataset.tunerLoading).toBe('true');
    expect(first.panel('analyzer').children[0].dataset.tunerLoading).toBe('true');
    fresh.resolve();
    await flush();
    expect(h.factory).toHaveBeenCalledTimes(1);
    expect(h.factory.mock.calls[0][0]).toBe(next.panel('analyzer'));
  });

  it('keeps a pending load across same-root attach and only shows it when selected', async () => {
    const ready = deferred();
    const h = harness(async (lib, group) => {
      expect(group).toBe('analysis');
      await ready.promise;
      lib.viewAnalyzer = { createAnalyzerView: h.factory };
    });
    const root = new Element();
    const tabs = h.ws.attach(root);
    tabs.select('analyzer');
    await flush();
    expect(h.ws.attach(root)).toBe(tabs);
    tabs.select('analyzer');
    tabs.select('measure');
    expect(h.lib.viewAnalyzer).toBeUndefined();
    ready.resolve();
    await flush();
    expect(h.load).toHaveBeenCalledExactlyOnceWith('analysis');
    expect(h.factory).toHaveBeenCalledExactlyOnceWith(tabs.panel('analyzer'), expect.any(Object));
    const view = h.factory.mock.results[0].value;
    expect(view.show).not.toHaveBeenCalled();
    expect(view.destroy).not.toHaveBeenCalled();
    expect(tabs.current()).toBe('measure');
    tabs.select('analyzer');
    expect(view.show).toHaveBeenCalledTimes(1);
    expect(h.factory).toHaveBeenCalledTimes(1);
  });

  it('uses only the latest panel when several roots share the launcher loading promise', async () => {
    const ready = deferred();
    const sharedLoad = ready.promise.then(() => {
      h.lib.viewAnalyzer = { createAnalyzerView: h.factory };
    });
    const h = harness((lib, group) => {
      expect(group).toBe('analysis');
      return sharedLoad; // The real launcher shares a group promise across hosts.
    });
    const roots = [h.attach()];
    roots[0].select('analyzer');
    await flush();
    roots.push(h.attach());
    roots[1].select('analyzer');
    await flush();
    roots.push(h.attach());
    roots[2].select('analyzer');
    await flush();
    expect(h.lib.viewAnalyzer).toBeUndefined();
    expect(h.factory).not.toHaveBeenCalled();
    expect(h.load.mock.results.map(({ value }) => value)).toEqual([sharedLoad, sharedLoad, sharedLoad]);
    ready.resolve();
    await flush();
    expect(h.factory).toHaveBeenCalledExactlyOnceWith(roots[2].panel('analyzer'), expect.any(Object));
    expect(roots[2].panel('analyzer').children).toHaveLength(1);
    expect(roots[2].panel('analyzer').querySelector('[data-tuner-loading]')).toBeNull();
    for (const old of roots.slice(0, 2)) {
      expect(old.panel('analyzer').children).toHaveLength(1);
      expect(old.panel('analyzer').children[0].dataset.tunerLoading).toBe('true');
    }
    roots[2].select('measure');
    roots[2].select('analyzer');
    expect(h.factory).toHaveBeenCalledTimes(1);
    expect(h.load).toHaveBeenCalledTimes(3);
  });

  it('keeps other cached views through analysis failure and clears every view only on root replacement', async () => {
    const h = harness();
    // Some existing views have no destroy hook. They still must not cross roots.
    const sound = vi.fn((panel) => { panel.appendChild(new Element()); return { show: vi.fn() }; });
    h.lib.viewSound = { createSoundView: sound };
    const first = h.attach();
    expect(h.load).not.toHaveBeenCalled(); // Measuring does not load an advanced group.
    first.select('sound');
    await flush();
    const soundView = sound.mock.results[0].value;
    first.select('analyzer'); // Missing factory: failure must not evict sound.
    await flush();
    expect(first.panel('analyzer').children[0].textContent).toBe(failure);
    first.select('sound');
    expect(sound).toHaveBeenCalledTimes(1);
    expect(soundView.show).toHaveBeenCalledTimes(2);
    h.load.mockImplementation(async () => { h.lib.viewAnalyzer = { createAnalyzerView: h.factory }; });
    first.select('analyzer');
    await flush();
    const analyzerView = h.factory.mock.results[0].value;
    const second = h.attach();
    expect(analyzerView.destroy).toHaveBeenCalledTimes(1);
    second.select('sound');
    await flush();
    expect(sound).toHaveBeenCalledTimes(2);
    expect(sound.mock.calls[1][0]).toBe(second.panel('sound'));
    h.attach(); // A further replacement must not destroy an already retired view twice.
    expect(analyzerView.destroy).toHaveBeenCalledTimes(1);
    expect(h.opened).toEqual([]);
    expect(h.requests).toEqual([]);
    expect(h.playbackStates).toEqual([]);
  });

  it.each([
    ['sound', 'sound', 'viewSound', 'createSoundView'],
    ['analyzer', 'analysis', 'viewAnalyzer', 'createAnalyzerView'],
    ['trainer', 'practice', 'viewTrainer', 'createTrainerView'],
    ['diagnosis', 'history', 'viewDiagnosis', 'createDiagnosisView'],
    ['menu', 'history', 'viewHistory', 'createHistoryView'],
  ])('reuses %s on the same root, destroys it on direct host replacement and renders only the selected view', async (id, group, module, name) => {
    const h = harness(async (lib) => { lib[module] = { [name]: factory }; });
    const factory = vi.fn((panel) => {
      panel.appendChild(new Element());
      return { show: vi.fn(), render: vi.fn(), destroy: vi.fn() };
    });
    const root = new Element();
    const tabs = h.ws.attach(root);
    tabs.select(id);
    await flush();
    expect(h.load).toHaveBeenCalledExactlyOnceWith(group);
    const oldView = factory.mock.results[0].value;
    h.ws.render(10);
    expect(oldView.render).toHaveBeenCalledExactlyOnceWith(10);
    tabs.select('measure');
    h.ws.render(20);
    expect(oldView.render).toHaveBeenCalledTimes(1);
    tabs.select(id);
    expect(h.ws.attach(root)).toBe(tabs);
    expect(tabs.current()).toBe(id);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(oldView.show).toHaveBeenCalledTimes(2);
    expect(oldView.destroy).not.toHaveBeenCalled();
    const next = h.attach(); // Host switch, without onLeave / close.
    expect(oldView.destroy).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledTimes(1); // New root stays lazy.
    next.select(id);
    await flush();
    expect(factory).toHaveBeenCalledTimes(2);
    expect(factory.mock.calls[1][0]).toBe(next.panel(id));
    expect(factory.mock.calls[1][0]).not.toBe(tabs.panel(id));
    h.ws.render(30);
    expect(oldView.render).toHaveBeenCalledTimes(1);
    expect(factory.mock.results[1].value.render).toHaveBeenCalledExactlyOnceWith(30);
  });

  it('preserves measurements, capture state, conditions and history preferences on direct root replacement', async () => {
    const h = harness();
    const api = h.ws.api();
    h.attach();
    api.setHistoryPrefs({ frequency: 'manual' });
    api.setEnvironment({ temperatureC: 24, humidityPct: 65, warmup: 'done' });
    h.coordinator.setCapture('running');
    h.ws.onSession({ captureEpoch: 1, sampleRate: 48000 });
    h.ws.onPitch(frame(10000));
    h.ws.store.flush();
    const store = h.ws.store;
    const snapshot = store.snapshot();
    const capture = h.coordinator.get();
    const conditions = api.conditionsSnapshot();
    const preferences = api.historyPrefs();
    const storedPreferences = [...h.storage.map];
    const next = h.attach();
    expect(h.ws.store).toBe(store);
    expect(h.ws.store.snapshot()).toEqual(snapshot);
    expect(h.ws.api().coordinator).toBe(h.coordinator);
    expect(h.coordinator.get()).toEqual(capture);
    expect(api.conditionsSnapshot()).toEqual(conditions);
    expect(api.historyPrefs()).toEqual(preferences);
    expect([...h.storage.map]).toEqual(storedPreferences);
    next.select('measure');
    h.ws.onPitch(frame(12400));
    h.ws.store.flush();
    expect(h.ws.store.frameCount()).toBe(2);
    expect(h.opened).toEqual([]);
    expect(h.requests).toEqual([]);
  });

  it.each(['success', 'failure'])('ignores old-root %s after the new analyzer is already ready', async (result) => {
    const old = deferred();
    const h = harness(async (lib) => {
      if (h.load.mock.calls.length === 1) await old.promise;
      lib.viewAnalyzer = { createAnalyzerView: h.factory };
    });
    const first = h.attach();
    first.select('analyzer');
    await flush();
    const next = h.attach();
    next.select('analyzer');
    await flush();
    const content = [...next.panel('analyzer').children];
    const view = h.factory.mock.results[0].value;
    next.select('measure');
    if (result === 'success') old.resolve();
    else old.reject(new Error('stale failure'));
    await flush();
    expect(next.current()).toBe('measure');
    expect(next.panel('analyzer').children).toEqual(content);
    expect(next.panel('analyzer').querySelector('[data-tuner-loading]')).toBeNull();
    expect(h.factory).toHaveBeenCalledTimes(1);
    expect(view.show).toHaveBeenCalledTimes(1);
    expect(view.destroy).not.toHaveBeenCalled();
    next.select('analyzer');
    expect(view.show).toHaveBeenCalledTimes(2);
    expect(h.load).toHaveBeenCalledTimes(2);
  });

  it.each(['success', 'failure'])('keeps the new root retry independent of an old-root %s', async (result) => {
    const old = deferred();
    const retry = deferred();
    const h = harness();
    h.load.mockImplementationOnce(() => old.promise);
    const first = h.attach();
    first.select('analyzer');
    await flush();
    const next = h.attach();
    next.select('analyzer');
    await flush(); // The new root has no factory yet and must display failure.
    const panel = next.panel('analyzer');
    const notice = panel.children[0];
    expect(notice.dataset.tunerLoading).toBe('failed');
    expect(notice.textContent).toBe(failure);
    if (result === 'success') old.resolve();
    else old.reject(new Error('retired root'));
    await flush();
    expect(panel.children).toEqual([notice]);
    expect(notice.dataset.tunerLoading).toBe('failed');
    expect(next.current()).toBe('analyzer');
    expect(h.factory).not.toHaveBeenCalled();
    h.load.mockImplementation(async (group) => {
      expect(group).toBe('analysis');
      await retry.promise;
      h.lib.viewAnalyzer = { createAnalyzerView: h.factory };
    });
    next.select('measure');
    next.select('analyzer');
    next.select('analyzer');
    await flush();
    expect(h.load).toHaveBeenCalledTimes(3); // Retired, failed, then one pending retry.
    expect(panel.children).toEqual([notice]);
    expect(notice.dataset.tunerLoading).toBe('true');
    expect(h.lib.viewAnalyzer).toBeUndefined();
    retry.resolve();
    await flush();
    expect(h.factory).toHaveBeenCalledExactlyOnceWith(panel, expect.any(Object));
    expect(panel.children).toHaveLength(1);
    expect(panel.querySelector('[data-tuner-loading]')).toBeNull();
    expect(first.panel('analyzer').children[0].dataset.tunerLoading).toBe('true');
  });

  it('continues measurements and preserves settings while switching tabs on the same root', async () => {
    const h = harness(async (lib) => { lib.viewAnalyzer = { createAnalyzerView: h.factory }; });
    const root = new Element();
    const tabs = h.ws.attach(root);
    const api = h.ws.api();
    api.setHistoryPrefs({ frequency: 'manual' });
    api.setEnvironment({ temperatureC: 24, humidityPct: 65, warmup: 'done' });
    h.coordinator.setCapture('running');
    h.ws.onSession({ captureEpoch: 1, sampleRate: 48000 });
    const capture = h.coordinator.get();
    const conditions = api.conditionsSnapshot();
    const preferences = api.historyPrefs();
    const persisted = [...h.storage.map];
    const store = h.ws.store;
    for (const [index, id] of ['analyzer', 'measure', 'analyzer', 'measure'].entries()) {
      tabs.select(id);
      await flush();
      expect(h.ws.attach(root)).toBe(tabs);
      h.ws.onPitch(frame(10000 + index * 2400));
      store.flush();
      expect(store.frameCount()).toBe(index + 1);
      expect(api.isTabVisible('analyzer')).toBe(id === 'analyzer');
      expect(h.ws.store).toBe(store);
      expect(h.coordinator.get()).toEqual(capture);
      expect(api.conditionsSnapshot()).toEqual(conditions);
      expect(api.historyPrefs()).toEqual(preferences);
      expect([...h.storage.map]).toEqual(persisted);
    }
    expect(h.load).toHaveBeenCalledExactlyOnceWith('analysis');
    expect(h.factory).toHaveBeenCalledTimes(1);
    expect(h.factory.mock.results[0].value.show).toHaveBeenCalledTimes(2);
    expect(h.factory.mock.results[0].value.destroy).not.toHaveBeenCalled();
    expect(h.opened).toEqual([]);
    expect(h.requests).toEqual([]);
    expect(h.playbackStates).toEqual([]);
  });

  it.each(['missing', 'non-function', 'load rejection', 'factory exception', 'synchronous load exception'])('shows one failure message for %s and recovers on reselection', async (reason) => {
    const h = harness();
    const tabs = h.attach();
    if (reason === 'non-function') h.lib.viewAnalyzer = { createAnalyzerView: {} };
    if (reason === 'load rejection') h.load.mockRejectedValueOnce(new Error('offline'));
    if (reason === 'factory exception') h.lib.viewAnalyzer = { createAnalyzerView: () => { throw new Error('render'); } };
    if (reason === 'synchronous load exception') h.load.mockImplementation(() => { throw new Error('load'); });
    tabs.select('analyzer');
    await flush();
    const panel = tabs.panel('analyzer');
    expect(panel.children).toHaveLength(1);
    expect(panel.children[0].dataset.tunerLoading).toBe('failed');
    expect(panel.children[0].textContent).toBe(failure);
    // A repeated failure reuses the notice instead of stacking messages.
    if (reason === 'load rejection') h.load.mockRejectedValueOnce(new Error('offline'));
    tabs.select('analyzer');
    await flush();
    expect(panel.children).toHaveLength(1);
    expect(panel.children[0].dataset.tunerLoading).toBe('failed');
    // Recovery also follows the real order: the factory arrives during loading.
    h.load.mockImplementation(async (group) => {
      expect(group).toBe('analysis');
      h.lib.viewAnalyzer = { createAnalyzerView: h.factory };
    });
    tabs.select('measure');
    tabs.select('analyzer');
    await flush();
    expect(h.factory).toHaveBeenCalledTimes(1);
    expect(panel.children).toHaveLength(1);
    expect(panel.querySelector('[data-tuner-loading]')).toBeNull();
  });
});
