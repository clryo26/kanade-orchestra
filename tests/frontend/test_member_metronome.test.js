import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const source = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
const settle = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function navigation() {
  const appState = { portalAuthVerified: true, currentUserPermission: '一般' };
  const tab = { hidden: false };
  const host = {
    isConnected: true, closest: () => tab.hidden ? tab : null,
    getClientRects: () => [1], replaceChildren: vi.fn(),
  };
  const documentEvents = new Map();
  const document = {
    visibilityState: 'visible',
    addEventListener: (event, callback) => documentEvents.set(event, callback),
    createElement: () => ({ setAttribute: vi.fn(), addEventListener: vi.fn() }),
  };
  const enter = vi.fn(async () => true);
  const window = {
    portalRuntimeContext: { appState, getById: (id) => id === 'memberMetronomeHost' ? host : null },
    addEventListener: vi.fn(),
    AudioContext: vi.fn(),
    ensurePortalMetronomeLauncherLoaded: vi.fn(async () => {}),
    PortalMemberMetronomeLauncher: { enter },
  };
  const sandbox = createContext({ window, document, console });
  runInContext(source('static/js/modules/navigation/routes.js'), sandbox);
  const laboratory = vi.fn(async () => {});
  sandbox.ensureImprovementSuggestionsLoaded = laboratory;
  return {
    appState, tab, host, document, window, enter, laboratory, documentEvents,
    open: () => sandbox.enterPortalMemberMetronomeTab(),
  };
}

it('keeps the startup script and stylesheet counts from the portal before this feature', () => {
  const html = source('index.html');
  expect(html.match(/<script\b/gi)).toHaveLength(44);
  expect(html.match(/<link\b[^>]*\brel="stylesheet"/gi)).toHaveLength(4);
  expect(html).not.toMatch(/(?:src|href)="[^"]*(?:\/metronome\/|\/metronome\.css)/i);
  const routes = source('static/js/modules/navigation/routes.js');
  expect(routes).toContain('/static/js/modules/improvement_suggestions.js?v=20261220-r3');
  const laboratory = source('static/js/modules/improvement_suggestions.js');
  expect(laboratory.match(/\/metronome\/launcher\.js\?/g)).toHaveLength(1);
});

it('starts neither loading nor audio for an unauthenticated or hidden member screen', async () => {
  const h = navigation();
  h.appState.portalAuthVerified = false;
  h.open();
  h.appState.portalAuthVerified = true;
  h.tab.hidden = true;
  h.open();
  await settle();
  expect(h.laboratory).not.toHaveBeenCalled();
  expect(h.enter).not.toHaveBeenCalled();
  expect(h.window.AudioContext).not.toHaveBeenCalled();
});

it.each([
  ['logout', 'laboratory'], ['auth-cleared', 'launcher'], ['tab', 'launcher'],
])('%s cancels a pending %s request', async (reason, stage) => {
  const h = navigation();
  const gate = deferred();
  const loader = stage === 'laboratory' ? h.laboratory : h.window.ensurePortalMetronomeLauncherLoaded;
  loader.mockReturnValueOnce(gate.promise);
  h.open();
  await settle();
  expect(loader).toHaveBeenCalledTimes(1);
  h.window.portalTunerLeave(reason);
  if (reason !== 'tab') h.appState.portalAuthVerified = false;
  gate.resolve();
  await settle();
  expect(h.enter).not.toHaveBeenCalled();
  expect(h.host.replaceChildren).not.toHaveBeenCalled();
});

it.each(['resolve', 'reject'])('reentry mounts only the latest request when the old load %ss', async (completion) => {
  const h = navigation();
  const gate = deferred();
  h.window.ensurePortalMetronomeLauncherLoaded.mockReturnValueOnce(gate.promise);
  h.open();
  await settle();
  h.window.portalTunerLeave('tab');
  h.tab.hidden = true;
  h.tab.hidden = false;
  h.open();
  await settle();
  expect(h.enter).toHaveBeenCalledTimes(1);
  if (completion === 'resolve') gate.resolve();
  else gate.reject(new Error('old launcher request'));
  await settle();
  expect(h.enter).toHaveBeenCalledTimes(1);
  expect(h.host.replaceChildren).not.toHaveBeenCalled();
  expect(h.window.AudioContext).not.toHaveBeenCalled();
});

it('waits for visibility after loading, then starts once without preparing audio', async () => {
  const h = navigation();
  const gate = deferred();
  h.window.ensurePortalMetronomeLauncherLoaded.mockReturnValueOnce(gate.promise);
  h.open();
  await settle();
  h.document.visibilityState = 'hidden';
  gate.resolve();
  await settle();
  expect(h.enter).not.toHaveBeenCalled();
  h.document.visibilityState = 'visible';
  h.documentEvents.get('visibilitychange')();
  await settle();
  expect(h.enter).toHaveBeenCalledTimes(1);
  expect(h.window.AudioContext).not.toHaveBeenCalled();
});

it('a launcher resolving after auth clear cannot mount or show a stale error', async () => {
  const h = navigation();
  const gate = deferred();
  h.enter.mockReturnValueOnce(gate.promise);
  h.open();
  await settle();
  const [, request] = h.enter.mock.calls[0];
  expect(request.canMount()).toBe(true);
  h.window.portalTunerLeave('auth-cleared');
  h.appState.portalAuthVerified = false;
  expect(request.canMount()).toBe(false);
  gate.reject(new Error('body failed after leaving'));
  await settle();
  expect(h.host.replaceChildren).not.toHaveBeenCalled();
});

it.each([false, true])('checks the auth generation during an EVA=%s launch', async (eva) => {
  const module = { exports: {} };
  runInContext(source('static/js/modules/metronome/launcher.js'), createContext({ module }));
  const gate = deferred();
  const mount = vi.fn();
  const loadAssets = vi.fn(() => gate.promise);
  let generation = 'before';
  const launcher = module.exports.createMetronomeLauncher({
    evaActive: () => eva,
    authGeneration: () => generation,
    isAllowed: () => true,
    hostVisible: () => true,
    isDocumentVisible: () => true,
    loadAssets,
    createBody: () => ({ mount }),
  });
  const host = {};
  const mounted = launcher.enter(host);
  await settle();
  expect(loadAssets).toHaveBeenCalledTimes(1);
  generation = 'after';
  gate.resolve();
  await expect(mounted).resolves.toBe(!eva);
  if (eva) expect(mount).not.toHaveBeenCalled();
  else expect(mount).toHaveBeenCalledWith(host, 1, false);
});

it.each(['一般', 'エキストラ', '管理者'])('rejects the administrator launcher for %s before loading assets', async (permission) => {
  const appState = { portalAuthVerified: true, currentUserPermission: permission };
  const document = { addEventListener: vi.fn(), createElement: vi.fn() };
  const window = { document, portalRuntimeContext: { appState }, addEventListener: vi.fn() };
  runInContext(source('static/js/modules/metronome/launcher.js'), createContext({ window }));
  await expect(window.PortalMetronomeLauncher.enter({})).resolves.toBe(false);
  appState.portalAuthVerified = false;
  await expect(window.PortalMemberMetronomeLauncher.enter({})).resolves.toBe(false);
  expect(document.createElement).not.toHaveBeenCalled();
});
