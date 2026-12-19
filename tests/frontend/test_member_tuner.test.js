import fs from 'node:fs';
import vm from 'node:vm';
import { expect, test, vi } from 'vitest';

const read = (file) => fs.readFileSync('src/static/js/modules/' + file, 'utf8');
const authenticated = { status: 'authenticated' };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function setup() {
  const appState = { portalAuthVerified: true, currentUserPermission: '一般' };
  const tabs = Object.fromEntries(['memberHomeTab', 'memberTunerTab', 'system-tunerTab'].map((id) => [id, { hidden: true }]));
  const panel = (...contents) => ({
    hidden: false,
    querySelector: () => null,
    querySelectorAll: (selector) => selector === '.tab-content' ? contents : [],
  });
  const contexts = [];
  const host = {
    isConnected: true,
    closest: () => tabs.memberTunerTab.hidden || elements.memberPanel.hidden ? tabs.memberTunerTab : null,
    getClientRects: () => [1],
    replaceChildren: vi.fn(),
  };
  const elements = {
    ...tabs,
    memberPanel: panel(tabs.memberHomeTab, tabs.memberTunerTab),
    systemPanel: panel(tabs['system-tunerTab']),
    adminPanel: panel(),
    memberTunerHost: host,
    systemTunerHost: {},
  };
  const window = {
    portalRuntimeContext: { appState, getById: (id) => elements[id], PORTAL_DEVICE_ID_KEY: 'test-device-key' },
    AudioContext: class {
      state = 'suspended';
      constructor() { contexts.push(this); }
      resume = vi.fn(async () => { this.state = 'running'; });
      close = vi.fn(async () => { this.state = 'closed'; });
    },
    PortalTunerLauncher: { enter: vi.fn(), leave: vi.fn() },
    portalMetronomeLeave: vi.fn(),
    ensurePortalTunerLauncherLoaded: vi.fn(async () => {}),
    scrollTo: vi.fn(),
  };
  const memberLauncher = { adoptPrimed: vi.fn(), enter: vi.fn(), leave: vi.fn() };
  const document = {
    visibilityState: 'visible',
    addEventListener: vi.fn(),
    createElement: () => ({ setAttribute: vi.fn(), addEventListener: vi.fn() }),
  };
  window.addEventListener = vi.fn();
  const sandbox = vm.createContext({
    window, document, console,
    localStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
    fetch: vi.fn(),
    fetchWithTimeout: vi.fn(async () => {}),
    PORTAL_TIMEOUT_MUTATION: 1000,
    updateManagerNavigationVisibility: vi.fn(),
    isPortalAuthenticated: vi.fn(async () => authenticated),
  });
  vm.runInContext(read('navigation/helpers.js'), sandbox);
  vm.runInContext(read('navigation/routes.js'), sandbox);
  sandbox.ensureImprovementSuggestionsLoaded = vi.fn(async () => {
    window.PortalMemberTunerLauncher = memberLauncher;
  });
  return { appState, contexts, document, elements, host, memberLauncher, sandbox, window };
}

test('tap prepares audio before authentication; a newer member navigation cancels it', async () => {
  const h = setup();
  const auth = deferred();
  h.sandbox.isPortalAuthenticated.mockReturnValueOnce(auth.promise);
  const opening = h.sandbox.showMemberTab('member-tuner', false);
  expect(h.contexts).toHaveLength(1);
  expect(h.contexts[0].resume).toHaveBeenCalledTimes(1);
  expect(h.sandbox.ensureImprovementSuggestionsLoaded).not.toHaveBeenCalled();
  await h.sandbox.showMemberTab('member-home', false);
  expect(h.contexts[0].close).toHaveBeenCalledTimes(1);
  auth.resolve(authenticated);
  await opening;
  expect(h.elements.memberHomeTab.hidden).toBe(false);
  expect(h.elements.memberTunerTab.hidden).toBe(true);
  expect(h.memberLauncher.enter).not.toHaveBeenCalled();
});

test('a second tuner tap takes ownership of audio while the first tap is waiting for auth', async () => {
  const h = setup();
  const auth = deferred();
  h.sandbox.isPortalAuthenticated.mockReturnValueOnce(auth.promise);
  const first = h.sandbox.showMemberTab('member-tuner', false);
  await h.sandbox.showMemberTab('member-tuner', false);
  await vi.waitFor(() => expect(h.memberLauncher.enter).toHaveBeenCalledTimes(1));
  expect(h.contexts).toHaveLength(2);
  expect(h.contexts[0].close).toHaveBeenCalledTimes(1);
  expect(h.contexts[1].close).not.toHaveBeenCalled();
  expect(h.memberLauncher.adoptPrimed).toHaveBeenCalledWith(h.contexts[1]);
  auth.resolve(authenticated);
  await first;
  expect(h.memberLauncher.enter).toHaveBeenCalledTimes(1);
});

test('an older member navigation cannot overwrite a newer tuner tap', async () => {
  const h = setup();
  const auth = deferred();
  h.sandbox.isPortalAuthenticated.mockReturnValueOnce(auth.promise);
  const older = h.sandbox.showMemberTab('member-home', false);
  await h.sandbox.showMemberTab('member-tuner', false);
  await vi.waitFor(() => expect(h.memberLauncher.enter).toHaveBeenCalledWith(h.host));
  auth.resolve(authenticated);
  await older;
  expect(h.elements.memberTunerTab.hidden).toBe(false);
  expect(h.elements.memberHomeTab.hidden).toBe(true);
  expect(h.memberLauncher.adoptPrimed).toHaveBeenCalledWith(h.contexts[0]);
  expect(h.contexts[0].close).not.toHaveBeenCalled();
});

test('member tuner uses the existing access log API with its Japanese menu label', async () => {
  const h = setup();
  h.sandbox.localStorage.getItem.mockImplementation((key) => key === 'test-device-key' ? 'test-device' : null);
  await h.sandbox.showMemberTab('member-tuner', false);
  await vi.waitFor(() => expect(h.sandbox.fetchWithTimeout).toHaveBeenCalledTimes(1));
  const [url, options] = h.sandbox.fetchWithTimeout.mock.calls[0];
  expect(url).toBe('/api/system/access-logs');
  expect(options.method).toBe('POST');
  expect(JSON.parse(options.body)).toEqual({
    panel: '団員メニュー',
    menu_key: 'member-tuner',
    menu_label: 'チューナー',
  });
});

test.each([
  ['logout', 'laboratory'],
  ['auth-cleared', 'launcher'],
  ['tab', 'launcher'],
])('%s cancels a pending %s load and suppresses the stale start', async (reason, stage) => {
  const h = setup();
  const gate = deferred();
  const load = stage === 'laboratory'
    ? h.sandbox.ensureImprovementSuggestionsLoaded : h.window.ensurePortalTunerLauncherLoaded;
  load.mockReturnValueOnce(gate.promise);
  await h.sandbox.showMemberTab('member-tuner', false);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  if (reason !== 'tab') {
    h.window.portalTunerLeave(reason);
    // Authentication hooks must release the tap before any later panel switch.
    expect(h.contexts[0].close).toHaveBeenCalledTimes(1);
    expect(h.window.PortalTunerLauncher.leave).toHaveBeenCalledWith(reason);
    h.appState.portalAuthVerified = false;
  }
  await h.sandbox.switchTab('memberPanel', 'member-home', false);
  expect(h.contexts[0].close).toHaveBeenCalledTimes(1);
  h.window.PortalMemberTunerLauncher = h.memberLauncher;
  gate.resolve();
  await gate.promise;
  expect(h.memberLauncher.adoptPrimed).not.toHaveBeenCalled();
  expect(h.memberLauncher.enter).not.toHaveBeenCalled();
  expect(h.elements.memberTunerTab.hidden).toBe(true);
});

test.each(['visibilitychange', 'pagehide'])('pending tap audio closes on %s and resumes without it', async (event) => {
  const h = setup();
  const gate = deferred();
  h.window.ensurePortalTunerLauncherLoaded.mockReturnValueOnce(gate.promise);
  await h.sandbox.showMemberTab('member-tuner', false);
  await vi.waitFor(() => expect(h.window.ensurePortalTunerLauncherLoaded).toHaveBeenCalledTimes(1));
  if (event === 'visibilitychange') {
    h.document.visibilityState = 'hidden';
    h.document.addEventListener.mock.calls.find(([name]) => name === event)[1]();
  } else {
    h.window.addEventListener.mock.calls.find(([name]) => name === event)[1]();
  }
  expect(h.contexts[0].close).toHaveBeenCalledTimes(1);
  gate.resolve();
  await gate.promise;
  expect(h.memberLauncher.enter).not.toHaveBeenCalled();
  if (event === 'visibilitychange') {
    h.document.visibilityState = 'visible';
    h.document.addEventListener.mock.calls.find(([name]) => name === event)[1]();
  } else {
    h.window.addEventListener.mock.calls.find(([name]) => name === 'pageshow')[1]({ persisted: true });
  }
  await vi.waitFor(() => expect(h.memberLauncher.adoptPrimed).toHaveBeenCalledWith(null));
  expect(h.memberLauncher.enter).toHaveBeenCalledWith(h.host);
});

test('a failed first load releases the context and retry primes a fresh one in the tap', async () => {
  const h = setup();
  h.sandbox.ensureImprovementSuggestionsLoaded.mockRejectedValueOnce(new Error('script unavailable'));
  await h.sandbox.showMemberTab('member-tuner', false);
  await vi.waitFor(() => expect(h.host.replaceChildren).toHaveBeenCalledTimes(1));
  expect(h.contexts[0].state).toBe('closed');
  const [message, retry] = h.host.replaceChildren.mock.calls[0];
  expect(message.textContent).toContain('チューナーを読み込めませんでした');
  expect(retry.textContent).toBe('もう一度試す');
  const [event, click] = retry.addEventListener.mock.calls[0];
  expect(event).toBe('click');
  click();
  expect(h.contexts).toHaveLength(2);
  expect(h.contexts[1].resume).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(h.memberLauncher.adoptPrimed).toHaveBeenCalledWith(h.contexts[1]));
  expect(h.memberLauncher.enter).toHaveBeenCalledWith(h.host);
});

test('switching tuner screens stops the other launcher and the metronome before starting', async () => {
  const h = setup();
  h.window.PortalMemberTunerLauncher = h.memberLauncher;
  await h.sandbox.switchTab('systemPanel', 'system-tuner', false);
  expect(h.memberLauncher.leave).toHaveBeenCalledWith('tab');
  expect(h.window.PortalTunerLauncher.enter).toHaveBeenCalledWith(h.elements.systemTunerHost);
  await h.sandbox.switchTab('memberPanel', 'member-tuner', false);
  await vi.waitFor(() => expect(h.memberLauncher.enter).toHaveBeenCalledWith(h.host));
  expect(h.window.PortalTunerLauncher.leave).toHaveBeenCalledWith('tab');
  expect(h.window.PortalTunerLauncher.enter).toHaveBeenCalledTimes(1);
  expect(h.window.portalMetronomeLeave.mock.calls).toEqual([['tab'], ['tab']]);
});

test.each(['unavailable', 'unauthenticated'])('member tuner closes tap audio when auth is %s', async (status) => {
  const h = setup();
  h.sandbox.showAlert = vi.fn();
  h.sandbox.showPortalLogin = vi.fn();
  h.sandbox.isPortalAuthenticated.mockResolvedValueOnce({ status });
  await h.sandbox.showMemberTab('member-tuner', false);
  expect(h.contexts[0].close).toHaveBeenCalledTimes(1);
  expect(h.elements.memberTunerTab.hidden).toBe(true);
  expect(h.sandbox.ensureImprovementSuggestionsLoaded).not.toHaveBeenCalled();
  expect(status === 'unavailable' ? h.sandbox.showAlert : h.sandbox.showPortalLogin).toHaveBeenCalledTimes(1);
});

test.each(['before', 'after'])('shared exit stops both launchers when system stop throws (%s laboratory load)', (phase) => {
  const h = setup();
  h.document.readyState = 'loading';
  h.window.PortalMemberTunerLauncher = h.memberLauncher;
  h.window.PortalTunerLauncher.leave.mockImplementation(() => { throw new Error('system stop failed'); });
  h.sandbox.console = { warn: vi.fn() };
  const initialLeave = h.window.portalTunerLeave;
  if (phase === 'after') {
    vm.runInContext(read('improvement_suggestions.js'), h.sandbox);
    expect(h.window.portalTunerLeave).not.toBe(initialLeave);
  }
  h.window.portalTunerLeave('logout');
  expect(h.window.PortalTunerLauncher.leave).toHaveBeenCalledWith('logout');
  expect(h.memberLauncher.leave).toHaveBeenCalledWith('logout');
});
