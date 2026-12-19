import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function loadMetronome(context = createContext({})) {
  for (const name of ['rational', 'score_model', 'tempo_map', 'event_compiler', 'settings', 'tap', 'transport', 'view', 'index']) {
    const url = new URL(`../../src/static/js/modules/metronome/${name}.js`, import.meta.url);
    runInContext(readFileSync(url, 'utf8'), context, { filename: name });
  }
  return context.PortalMetronomeLib;
}

function mountMetronome() {
  const lib = loadMetronome();
  const playButton = { disabled: false };
  const shell = {
    panels: { basic: {} },
    setPreparing(preparing) { playButton.disabled = preparing; },
    setState: vi.fn(),
    setTakeover: vi.fn(),
    showMessage: vi.fn(),
  };
  lib.view = {
    createShell: () => shell,
    renderBasic: () => ({
      setBpm() {},
      setTap() {},
      beat: { replaceChildren() {}, removeAttribute() {} },
      pendulum: { style: { setProperty() {} } },
    }),
  };
  const pendingClaims = [];
  const listeners = new Map();
  const manager = {
    on: (event, handler) => listeners.set(event, handler),
    retain: vi.fn(() => new Promise((resolve, reject) => pendingClaims.push({ resolve, reject }))),
    hasClaim: () => false,
    drop: vi.fn(),
    unlockFromGesture: () => ({ ok: true }),
    acquire: vi.fn(() => ({ ok: false, code: 'OUTPUT_BUSY' })),
  };
  let visible = true;
  const body = lib.index.createMetronomeBody({
    audioLib: { outputManager: { createOutputManager: () => manager } },
    basicOnly: true,
    isAllowed: () => true,
    isDocumentVisible: () => visible,
    hostVisible: () => true,
  });
  body.mount({}, 1);
  pendingClaims.shift().resolve({ ok: true });
  return {
    body, playButton, shell, manager, pendingClaims,
    loseClaim: () => listeners.get('lost')(),
    hide() { visible = false; body.suspend('background'); },
    show() { visible = true; body.resumeVisible(); },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('再生準備の中断', () => {
  it.each([
    ['画面の非表示', 'resolve'],
    ['画面の非表示', 'reject'],
    ['音の使用権の喪失', 'resolve'],
    ['音の使用権の喪失', 'reject'],
  ])('%sの後、古い要求が%sしても再生ボタンを使える', async (reason, completion) => {
    const h = mountMetronome();
    await settle();
    h.body.handlers.onPlay();
    expect(h.playButton.disabled).toBe(true);
    const interrupted = h.pendingClaims.shift();

    if (reason === '画面の非表示') h.hide();
    else h.loseClaim();
    const messageCount = h.shell.showMessage.mock.calls.length;
    if (completion === 'resolve') interrupted.resolve({ ok: true });
    else interrupted.reject(new Error('claim preparation failed'));
    await settle();

    expect(h.playButton.disabled).toBe(false);
    expect(h.shell.setState).toHaveBeenLastCalledWith('stopped');
    expect(h.shell.showMessage).toHaveBeenCalledTimes(messageCount);
    expect(h.manager.acquire).not.toHaveBeenCalled();

    if (reason === '画面の非表示') {
      h.show();
      h.pendingClaims.shift().resolve({ ok: true });
      await settle();
    }
    h.body.handlers.onPlay();
    expect(h.playButton.disabled).toBe(true);
    h.pendingClaims.shift().resolve({ ok: true });
    await settle();
    expect(h.manager.acquire).toHaveBeenCalledTimes(1);
    expect(h.playButton.disabled).toBe(false);
  });

  it('古い要求の完了では、後から始めた再生準備のボタンを解除しない', async () => {
    const h = mountMetronome();
    await settle();
    h.body.handlers.onPlay();
    const interrupted = h.pendingClaims.shift();
    h.loseClaim();
    h.body.play();
    const latest = h.pendingClaims.shift();

    interrupted.reject(new Error('stale claim'));
    await settle();
    expect(h.playButton.disabled).toBe(true);
    expect(h.shell.setState).toHaveBeenLastCalledWith('preparing');
    expect(h.manager.acquire).not.toHaveBeenCalled();

    latest.resolve({ ok: false, reason: 'busy' });
    await settle();
    expect(h.playButton.disabled).toBe(false);
    expect(h.shell.setState).toHaveBeenLastCalledWith('busy');
  });
});

function playbackHarness({ reducedMotion = false, eva = false, basicOnly = eva } = {}) {
  const vmContext = createContext({});
  const lib = loadMetronome(vmContext);
  const { rational: R } = lib;
  const storage = {
    getItem: vi.fn(() => JSON.stringify({
      schemaVersion: 1, persistSettings: true, settings: { countInBars: 2, timerMinutes: 5 },
    })),
    setItem: vi.fn(),
  };
  const presetStore = {
    save: vi.fn(async () => ({ ok: true })),
    list: async () => ({ items: [] }),
    status: () => 'open',
  };
  let currentTab = 'basic';
  let swing = 0;
  const beat = {
    children: [],
    get childElementCount() { return this.children.length; },
    replaceChildren() { this.children = []; },
    appendChild(child) { this.children.push(child); },
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
  };
  const basicView = {
    setBpm: vi.fn(), setTap: vi.fn(), setMeterPreset: vi.fn(), beat,
    pendulum: { style: { setProperty: (_, value) => { swing = Number(value); } } },
    eva: eva ? { update: vi.fn(), destroy: vi.fn() } : null,
  };
  const shell = {
    panels: { basic: {}, settings: {} },
    currentTab: () => currentTab,
    setPreparing: vi.fn(), setState: vi.fn(), setTakeover: vi.fn(), showMessage: vi.fn(),
    setPosition: vi.fn(), announce: vi.fn(),
  };
  Object.assign(lib.view, {
    createShell: () => shell,
    renderBasic: () => basicView,
    renderSettings: () => ({ setPresets: vi.fn(), setPresetStatus: vi.fn() }),
    h: () => ({ setAttribute: vi.fn() }),
  });
  lib.presets = { createPresetStore: () => presetStore };
  let frame = 0;
  let time = 0;
  let draw;
  const context = { sampleRate: 48000, get currentTime() { return frame / this.sampleRate; } };
  const manager = {
    on: () => () => {}, retain: async () => ({ ok: true }), hasClaim: () => true,
    drop: vi.fn(), unlockFromGesture: () => ({ ok: true }),
    acquire: () => ({ ok: true, lease: {} }), release: vi.fn(), context: () => context,
    outputTimestamp: () => null, permit: () => true, renewPermit: async () => true,
    setLeaseGuard: vi.fn(), setVoices: vi.fn(),
  };
  const backend = {
    kind: 'main', init: async () => ({}), dispose: vi.fn(),
    currentFrame: () => frame, setGeneration: vi.fn(),
    renewPermit: vi.fn(),
    schedule: (events) => events.length, stop: async () => ({}),
    cancelFrom: async () => ({}),
    replaceFrom: async (cut) => ({ accepted: true, appliedFrame: cut }),
  };
  lib.sounds = { createBank: () => ({}) };
  lib.playback = { workletSupported: () => false, createMainBackend: () => backend };
  const createTransport = lib.transport.createTransport;
  lib.transport = {
    ...lib.transport,
    createTransport(options) {
      const transport = createTransport(options);
      vi.spyOn(transport, 'start');
      vi.spyOn(transport, 'resume');
      return transport;
    },
  };
  const body = lib.index.createMetronomeBody({
    basicOnly,
    storage, audioLib: { outputManager: { createOutputManager: () => manager } },
    isAllowed: () => true, isDocumentVisible: () => true, hostVisible: () => true,
    now: () => time, utcNow: () => 0, setTimeout: () => 1, clearTimeout: () => {},
    requestAnimationFrame: (callback) => { draw = callback; return 1; },
    cancelAnimationFrame: () => { draw = undefined; },
    uuid: () => '00000000-0000-4000-8000-000000000123',
    reducedMotion: () => reducedMotion,
  });
  body.mount({}, 1, eva);
  return {
    body, R, shell, beat, presetStore, basicView, vmContext, storage,
    compile(transport, end) {
      const { snapshot, map, revision, originScore, originFrame } = transport.getSegment();
      return lib.eventCompiler.compile({
        snapshot, tempoMap: map, revision, origin: { score: originScore, frame: originFrame },
        sampleRate: 48000, from: originScore, to: end,
      }).events.map(event => ({
        offset: event.frame - originFrame, sound: event.soundLevel || event.accentLevel, velocity: event.velocity,
      }));
    },
    setTab: (tab) => { currentTab = tab; },
    swing: () => swing,
    drawAt(nextFrame, elapsedMs = 40) {
      frame = nextFrame;
      time += elapsedMs;
      draw?.(time);
      return swing;
    },
    async start() {
      body.handlers.onPlay();
      await settle();
      expect(body.getState()).toBe('running');
      return body.api.transport();
    },
  };
}

it.each(['4/4', '6/8-2'])('通常とEVAで%sの発音時刻・音色・強さが一致する', async (meter) => {
  const normal = playbackHarness({ basicOnly: true });
  const eva = playbackHarness({ eva: true });
  normal.body.handlers.onMeterPreset(meter);
  eva.body.handlers.onMeterPreset(meter);
  const expected = normal.compile(await normal.start(), normal.R.make(2, 1));
  expect(expected.length).toBeGreaterThan(1);
  expect(eva.compile(await eva.start(), eva.R.make(2, 1))).toEqual(expected);
});

it.each([false, true])('EVAの6/8表示は実再生位置に従う（動きを減らす=%s）', async (reducedMotion) => {
  const h = playbackHarness({ eva: true, reducedMotion });
  h.body.handlers.onMeterPreset('6/8-2');
  await h.body.api.setDraft({ bpmTenths: 1200 });
  const transport = await h.start();
  const origin = transport.getSegment().originFrame;
  const update = h.basicView.eva.update;
  const expected = { offsets: [0, 3 / 8], length: 6 / 8, unaccented: false, reduced: reducedMotion };
  for (const [frames, index, offset] of [[0, 0, 0], [36000, 1, 9 / 16], [48000, 0, 0]]) {
    h.drawAt(origin + frames);
    expect(update).toHaveBeenLastCalledWith({ ...expected, index, offset: expect.any(Number) });
    expect(update.mock.lastCall[0].offset).toBeCloseTo(offset);
  }
  h.body.api.stop();
  expect(update).toHaveBeenLastCalledWith(null);
  h.body.leave('navigate');
  expect(h.basicView.eva.destroy).toHaveBeenCalledOnce();
});

it.each([['3/4', 1310], ['6/8-2', 873]])('EVAの拍子なしから%sに復帰する', async (meter, bpmTenths) => {
  const h = playbackHarness({ eva: true, reducedMotion: true });
  h.body.handlers.onMeterPreset(meter);
  h.body.handlers.onMeterPreset('unaccented');
  await h.body.api.setDraft({ bpmTenths: 1310 }, 'tempo');
  const transport = await h.start();
  expect(transport.getSnapshot().unaccented).toBe(true);
  const origin = transport.getSegment().originFrame;
  const clicks = h.compile(transport, h.R.make(3, 4));
  expect(clicks).toEqual([0, 1, 2].map(beat => ({
    offset: Math.round(beat * 48000 * 60 / 131), sound: 'pulse', velocity: 0.7,
  })));
  expect(JSON.parse(h.storage.setItem.mock.lastCall[1]).settings.lastBasic)
    .toMatchObject({ meterPreset: meter, bpmTenths });
  h.drawAt(origin);
  expect(h.basicView.eva.update).toHaveBeenLastCalledWith(expect.objectContaining({
    offsets: [0], index: 0, unaccented: true, reduced: true,
  }));
  h.body.leave('navigate');
  h.body.mount({}, 3, false);
  expect(h.body.api.getDraft()).toMatchObject({ meterPreset: meter, bpmTenths });
  const removeGuard = h.body.api.addEditGuard(() => ({ ok: false }));
  await expect(h.body.api.setDraft({ bpmTenths: bpmTenths + 10 }, 'tempo'))
    .resolves.toMatchObject({ ok: false, code: 'guard' });
  expect(h.body.api.getDraft()).toMatchObject({ meterPreset: meter, bpmTenths });
  removeGuard();
  const restored = await h.start();
  expect(restored.getSnapshot().unaccented).toBeUndefined();
  expect(restored.getSnapshot().firstBeatTone).toBe(true);
  const normal = playbackHarness({ basicOnly: true });
  normal.body.handlers.onMeterPreset(meter);
  await normal.body.api.setDraft({ bpmTenths }, 'tempo');
  const expected = normal.compile(await normal.start(), normal.R.make(3, 2));
  expect(expected[0]).toMatchObject({ sound: 'group' });
  expect(h.compile(restored, h.R.make(3, 2))).toEqual(expected);
});

it('直前の通常拍子がない場合は4/4で通常画面を開く', async () => {
  const h = playbackHarness({ eva: true });
  const changed = await h.body.api.setDraft({
    meterPreset: 'unaccented', meter: [1, 4], groups: [1],
    accent: { group: [1], pulse: [1], subdivision: 0.35 }, bpmTenths: 1130,
  });
  expect(changed.ok).toBe(true);
  h.body.leave('navigate');
  h.body.mount({}, 3, false);
  expect(h.body.api.getDraft()).toMatchObject({ meterPreset: '4/4', meter: [4, 4], bpmTenths: 1130 });
  const transport = await h.start();
  expect(transport.getSnapshot().firstBeatTone).toBe(true);
  expect(transport.getSnapshot().unaccented).toBeUndefined();
});

it('TAPで丸めたテンポを内部値にも適用し、範囲外の推定値は適用しない', () => {
  const h = playbackHarness();
  for (let i = 0; i < 5; i += 1) h.body.handlers.onTap(100 + i * 497);
  expect(h.basicView.setTap).toHaveBeenLastCalledWith(expect.objectContaining({ bpm: 121, valid: 4, inRange: true }));
  h.body.handlers.onTapApply();
  expect(h.body.api.getDraft().bpmTenths).toBe(1210);
  expect(h.basicView.setBpm).toHaveBeenLastCalledWith(1210, '1/4');

  for (let i = 0; i < 5; i += 1) h.body.handlers.onTap(100 + i * 187.5);
  expect(h.basicView.setTap).toHaveBeenLastCalledWith(expect.objectContaining({ bpm: 320, inRange: false }));
  expect(() => h.body.handlers.onTapApply()).not.toThrow();
  expect(h.body.api.getDraft().bpmTenths).toBe(1210);
  expect(h.shell.showMessage).toHaveBeenLastCalledWith('テンポは20～300の範囲で指定してください。', 'error');
});

describe('再生元と保存済み設定', () => {
  it.each(['rhythm', 'advanced', 'practice'])('%sで始めた再生は基本タブで設定を反映しても従来音を維持する', async (tab) => {
    const h = playbackHarness();
    h.setTab(tab);
    const transport = await h.start();
    const originalRevision = transport.getRevision();
    h.drawAt(transport.getSegment().originFrame);
    h.setTab('basic');
    const edit = await h.body.api.setDraft({ bpmTenths: 1350 }, 'tempo', 'nextBar');
    expect(edit.ok).toBe(true);
    const fenceFrame = edit.fence.fenceFrame;
    h.drawAt(fenceFrame);
    expect(transport.positionAt(fenceFrame - 1).revision).toBe(originalRevision);
    expect(transport.positionAt(fenceFrame).revision).toBeGreaterThan(originalRevision);
    const events = transport.eventsBetween(fenceFrame, fenceFrame + 1);
    expect(events).toEqual([expect.objectContaining({ layerId: 'meter', accentLevel: 'group' })]);
    expect(events[0]).not.toHaveProperty('soundLevel');
    expect(transport.getSnapshot()).not.toHaveProperty('firstBeatTone');
  });

  it.each(['rhythm', 'advanced', 'practice'])('%sから始めると従来の音とカウントインを使う', async (tab) => {
    const h = playbackHarness();
    h.setTab(tab);
    const transport = await h.start();
    expect(transport.getSnapshot()).not.toHaveProperty('firstBeatTone');
    expect(transport.start).toHaveBeenCalledWith(expect.objectContaining({ countInBars: 2 }));
  });

  it('基本再生はタブ移動、設定反映、再開後も音の区別を維持し、タイマーで止まらない', async () => {
    const h = playbackHarness();
    const transport = await h.start();
    expect(transport.start).toHaveBeenCalledWith(expect.objectContaining({ countInBars: 0 }));
    expect(transport.eventsBetween(0, transport.getSegment().originFrame)).toEqual([]);
    expect(transport.getSnapshot().firstBeatTone).toBe(true);
    expect(h.body.api.buildSnapshot().snapshot).not.toHaveProperty('firstBeatTone');
    h.setTab('rhythm');
    const edit = await h.body.api.setDraft({ bpmTenths: 1350 }, 'tempo', 'nextBar');
    expect(edit.ok).toBe(true);
    h.drawAt(edit.fence.fenceFrame);
    expect(transport.getSnapshot().firstBeatTone).toBe(true);
    h.body.handlers.onPause();
    await settle();
    expect(h.body.getState()).toBe('paused');
    h.body.handlers.onPause();
    await settle();
    expect(transport.resume).toHaveBeenCalledWith({ countInBars: 0 });
    expect(transport.getSnapshot().firstBeatTone).toBe(true);
    h.drawAt(transport.getSegment().originFrame, 5 * 60000 + 40);
    expect(h.body.getState()).toBe('running');
  });

  it('練習からの明示カウントイン、従来の再開時の保存値、タイマー停止を維持する', async () => {
    const h = playbackHarness();
    expect(h.body.api.settings()).toMatchObject({ countInBars: 2, timerMinutes: 5 });
    h.body.api.play({ countInBars: 1 });
    await settle();
    const transport = h.body.api.transport();
    expect(transport.getSnapshot()).not.toHaveProperty('firstBeatTone');
    expect(transport.start).toHaveBeenCalledWith(expect.objectContaining({ countInBars: 1 }));
    const countIn = transport.eventsBetween(0, transport.getSegment().originFrame);
    expect(countIn).toHaveLength(4);
    expect(countIn.every((event) => event.kind === 'countIn')).toBe(true);
    expect(h.drawAt(transport.getSegment().originFrame - 1)).toBe(0);
    h.drawAt(transport.getSegment().originFrame + 12000);
    h.body.handlers.onPause();
    await settle();
    h.setTab('basic');
    h.body.handlers.onPause();
    await settle();
    expect(transport.resume).toHaveBeenCalledWith({ countInBars: 2 });
    expect(transport.getSnapshot()).not.toHaveProperty('firstBeatTone');
    h.drawAt(transport.getSegment().originFrame, 5 * 60000 + 40);
    expect(h.body.getState()).toBe('stopped');
    expect(h.shell.announce).toHaveBeenCalledWith('練習タイマーで停止しました');
  });

  it('基本再生の後も保存するプリセットのカウントインを維持する', async () => {
    const h = playbackHarness();
    await h.start();
    h.body.handlers.onTab('settings');
    h.body.handlers.onPresetSave('予備拍付き');
    expect(h.presetStore.save).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ practice: expect.objectContaining({ countInBars: 2 }) }),
    }), 0);
    h.body.handlers.onResetSettings();
    expect(h.body.api.settings()).toMatchObject({ countInBars: 0, timerMinutes: 0 });
  });

  it.each(['score', 'advanced', 'practice'])('%sの設定が有効なら基本タブから始めても従来音を使う', async (kind) => {
    const h = playbackHarness();
    const layer = { id: 'two', cycle: h.R.ONE, pulses: 2, phase: h.R.ZERO };
    const bar = {
      id: '00000000-0000-4000-8000-000000000456', meter: { numerator: 4, denominator: 4 },
      groups: [1, 1, 1, 1], pulse: h.R.make(1, 4),
      accent: { group: [1, 1, 1, 1], pulse: [1, 1, 1, 1], subdivision: 0.3 },
      soundId: 'click', mute: false,
    };
    const apply = {
      score: () => h.body.api.setScore({ enabled: true, bars: [bar], events: [], tempoMap: [] }),
      advanced: () => h.body.api.setAdvanced({ layers: [layer] }),
      practice: () => h.body.api.setPractice(runInContext(
        '({ offbeat: { offset: PortalMetronomeLib.rational.make(1, 8), muteOnBeat: true } })',
        h.vmContext,
      )),
    };
    expect((await apply[kind]()).ok).toBe(true);
    const transport = await h.start();
    expect(transport.getSnapshot()).not.toHaveProperty('firstBeatTone');
    expect(transport.start).toHaveBeenCalledWith(expect.objectContaining({ countInBars: 0 }));
  });
});

describe('音声時計と針', () => {
  it.each([
    ['2/4', 2], ['3/4', 3], ['4/4', 4], ['5/4', 5], ['6/8-2', 2],
    ['6/8-6', 6], ['7/8', 7], ['9/8', 3], ['12/8', 4],
  ])('%sの各拍で端まで振れ、小節の境界でも同じ端につながる', async (meter, beats) => {
    const h = playbackHarness();
    h.body.handlers.onMeterPreset(meter);
    await h.body.api.setDraft({ bpmTenths: 1200 });
    const transport = await h.start();
    const origin = transport.getSegment().originFrame;
    expect(h.drawAt(origin - 1)).toBe(0);
    for (let i = 0; i <= beats; i += 1) {
      const frame = origin + i * 24000;
      if (i > 0) expect(h.drawAt(frame - 1)).toBeCloseTo((-1) ** i, 6);
      expect(h.drawAt(frame)).toBeCloseTo((-1) ** i, 6);
      if (i < beats) expect(h.drawAt(frame + 12000)).toBeCloseTo(0, 6);
    }
    expect(h.beat.children).toHaveLength(0);
  });

  it('一時停止で保持し、停止で中央に戻す', async () => {
    const h = playbackHarness();
    const transport = await h.start();
    const frame = transport.getSegment().originFrame + 6000;
    const before = h.drawAt(frame);
    expect(before).toBeCloseTo(Math.SQRT1_2, 6);
    h.body.handlers.onPause();
    await settle();
    expect(h.drawAt(frame + 12000)).toBe(before);
    h.body.api.stop();
    expect(h.swing()).toBe(0);
  });

  it('動きを減らす設定では付点4分の拍を点灯して番号を出し、小節表示は刻みで数える', async () => {
    const h = playbackHarness({ reducedMotion: true });
    h.body.handlers.onMeterPreset('6/8-2');
    await h.body.api.setDraft({ bpmTenths: 1200 });
    const transport = await h.start();
    expect(h.drawAt(transport.getSegment().originFrame + 24000)).toBe(0);
    expect(h.beat.children).toHaveLength(2);
    expect(h.beat.children[1].setAttribute).toHaveBeenLastCalledWith('data-current', 'true');
    expect(h.beat.setAttribute).toHaveBeenLastCalledWith('data-text', '2');
    expect(h.shell.setPosition).toHaveBeenLastCalledWith('1小節 4拍');
  });

  it.each([
    ['1/8', 0.5, 4], ['1/2', 1, 2],
  ])('基準4分・刻み%sの振れは発音候補にある拍の頭に合う', async (pulse, seconds, beats) => {
    const h = playbackHarness();
    h.body.handlers.onMeter(4, 4, '4');
    h.body.handlers.onPulse(pulse);
    const transport = await h.start();
    const origin = transport.getSegment().originFrame;
    for (let i = 0; i <= beats; i += 1) {
      expect(h.drawAt(origin + seconds * 48000 * i)).toBeCloseTo((-1) ** i, 6);
      if (i < beats) expect(h.drawAt(origin + seconds * 48000 * (i + 0.5))).toBeCloseTo(0, 6);
    }
  });

  it('拍子の層のスイングではずらした発音位置で針が端に来る', async () => {
    const h = playbackHarness();
    h.body.handlers.onMeterPreset('6/8-6');
    await h.body.api.setDraft({ bpmTenths: 1200 });
    await h.body.api.setAdvanced({
      layers: [],
      swing: { ratio: [2, 1], target: 'ordinaryEighthPairs', applyInsideTuplets: false, layerIds: ['meter'] },
    });
    const transport = await h.start();
    const origin = transport.getSegment().originFrame;
    expect(h.drawAt(origin)).toBeCloseTo(1, 6);
    expect(Math.abs(h.drawAt(origin + 24000))).toBeLessThan(0.9);
    expect(h.drawAt(origin + 32000)).toBeCloseTo(-1, 6);
    expect(h.drawAt(origin + 48000)).toBeCloseTo(1, 6);
  });
});
