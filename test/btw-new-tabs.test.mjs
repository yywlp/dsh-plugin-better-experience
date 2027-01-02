import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const btwSource = fs.readFileSync(path.join(root, 'client.btw.js'), 'utf8');
const controllersSource = fs.readFileSync(path.join(root, 'client.controllers.js'), 'utf8');
const SOURCE = 'source-session';
const CWD = 'C:\\work';
const TAB_ID = 'dsh-btw/temp';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function until(check, label) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await tick();
  }
  throw new Error('等待超时：' + label);
}

// A native-shaped sidebar: multiple openTab calls create distinct pages, openTabs
// notifies synchronously, and close invokes the registered cleanup hook first.
function createSidebar(sourceId = SOURCE) {
  let sequence = 0, expanded = true, activeId = 'guide';
  let tabs = [{ tabId: 'guide', kind: 'guide', sessionId: sourceId }];
  const openSubscribers = new Set(), closeHandlers = new Map();
  const closed = [], focused = [], openedContent = [], openTabCalls = [];
  const right = {
    mounted: { getSnapshot: () => sourceId, subscribe() { return () => {}; } },
    openTabs: {
      getSnapshot: () => tabs.map(tab => ({ ...tab })),
      subscribe(fn) { openSubscribers.add(fn); return () => openSubscribers.delete(fn); },
    },
    active() {
      const tab = tabs.find(item => item.tabId === activeId);
      return tab ? { id: tab.tabId, kind: tab.kind, sessionId: tab.sessionId, contentId: 'btw-page', title: 'btw' } : undefined;
    },
    openTab(kind) {
      assert.equal(kind, 'btw-temp');
      openTabCalls.push(kind);
      const tab = { tabId: 'tab-' + (++sequence), kind, sessionId: sourceId };
      tabs = tabs.concat(tab);
      activeId = tab.tabId;
      for (const fn of [...openSubscribers]) fn(); // deliberately synchronous, like a store commit can be
    },
    openTabIn(sessionId, kind) {
      assert.equal(sessionId, sourceId);
      this.openTab(kind);
      return activeId;
    },
    openContent(kind, _content, options = {}) {
      assert.equal(kind, 'btw-temp');
      assert.equal(options.destination, 'sidebar');
      assert.equal(options.revealIfOpened, false);
      assert.equal(typeof options.key, 'string');
      openedContent.push({ kind, key: options.key });
      const tab = { tabId: 'content-' + options.key, kind, sessionId: sourceId };
      tabs = tabs.concat(tab);
      activeId = tab.tabId;
      for (const fn of [...openSubscribers]) fn();
    },
    registerCloseHandler(kind, handler) { closeHandlers.set(kind, handler); return () => closeHandlers.delete(kind); },
    close(tabId) {
      const index = tabs.findIndex(tab => tab.tabId === tabId);
      if (index < 0) return false;
      const tab = tabs[index];
      closed.push(tabId);
      closeHandlers.get(tab.kind)?.(tab.sessionId, { id: tab.tabId, kind: tab.kind, contentId: 'btw-page', title: 'btw' });
      tabs = tabs.filter(item => item.tabId !== tabId);
      if (activeId === tabId) activeId = tabs.at(-1)?.tabId;
      for (const fn of [...openSubscribers]) fn();
      return true;
    },
    focus(tabId) { if (!tabs.some(tab => tab.tabId === tabId)) throw new Error('no such native tab'); focused.push(tabId); activeId = tabId; },
    toggleExpanded() { expanded = !expanded; },
    isExpanded: () => expanded,
    // Another Session's tab; native ids are per-Session, so these can repeat.
    seedForeign(tab) {
      tabs = tabs.concat(tab);
      for (const fn of [...openSubscribers]) fn();
    },
    records: () => tabs.map(tab => ({ ...tab })),
    btwIds: () => tabs.filter(tab => tab.kind === 'btw-temp').map(tab => tab.tabId),
    closed, focused, closeHandlers, openedContent, openTabCalls,
  };
  return right;
}

// Load the real client modules. Only native presentation and the view renderer are
// replaced: slash registration, loading siblings, controller RPC and tab lifecycle
// all run in the production code under test.
function createHarness(bridge = null) {
  const specs = {};
  let slots = [], viewsOptions, cleanup = null;
  const right = createSidebar();
  let provider = 0;
  const rpcCalls = [];
  const connection = {
    rpc: {
      async call(namespace, method, payload) {
        assert.equal(namespace, '/btw');
        rpcCalls.push({ method, payload });
        if (method === 'models') return { ok: true, value: { providers: [] } };
        if (method === 'open') return { ok: true, value: { sessionId: 'child-' + (++provider), cwd: payload.cwd } };
        if (method === 'send') return { ok: true, value: { output: '答复：' + payload.text } };
        if (method === 'poll') return { ok: true, value: { lastSeq: payload.fromSeq + 1, text: '' } };
        if (method === 'close') return { ok: true, value: {} };
        throw new Error('unexpected RPC ' + method);
      },
    },
  };
  const sessions = { list: { getSnapshot: () => ({ byId: { [SOURCE]: { cwd: CWD } } }) } };
  const window = {
    __ModuleLoader__: { load(value) { specs[value.chunk || 'entry'] = value; } },
    addEventListener() {}, removeEventListener() {}, innerWidth: 1280, innerHeight: 900,
    localStorage: { getItem() { return null; }, setItem() {} },
  };
  const document = {
    querySelector() { return null; }, addEventListener() {}, removeEventListener() {},
    createElement() { return { dataset: {}, textContent: '' }; }, head: { appendChild() {} },
  };
  const React = {
    // Rendering is not needed: invoke the small header/body components directly.
    createElement(type, props, ...children) { return { type, props: { ...(props || {}), children } }; },
    useEffect() {}, useRef(value) { return { current: value }; },
    useReducer(_reducer, initial) { return [initial, () => {}]; },
  };
  const sandbox = {
    window, document, console, setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder, TextDecoder, AbortController, Promise,
    Object, Array, Map, Set, WeakMap, JSON, Date, Math, String, Boolean, Number, RegExp, URL, URLSearchParams, Error,
  };
  if (bridge) sandbox.__dshBetterExperienceSideChats = bridge;
  vm.createContext(sandbox);
  vm.runInContext(btwSource, sandbox, { filename: 'client.btw.js' });
  vm.runInContext(controllersSource, sandbox, { filename: 'client.controllers.js' });
  const geometry = {
    geometryKey: value => value || '',
    savedGeometry: () => ({ x: 48, y: 48, width: 440, height: 640, pinned: false }),
    clampGeometry: value => value,
    geometryBounds: () => ({ vw: 1280, vh: 900 }),
    updateGeometry() {}, persistGeometry() {}, setWindowPinned() {},
  };
  const fakeModules = {
    './client.geometry.js': { createGeometry: () => geometry },
    './client.messages.js': { createMessageRenderer: () => ({}) },
    './client.views.js': { CSS: '', createViews(options) { viewsOptions = options; return { BtwTempView() {}, BtwDockView() {} }; } },
    './client.controllers.js': null,
  };
  function requireModule(name) { if (name === 'react') return React; throw new Error('unexpected require ' + name); }
  requireModule.async = async name => {
    if (name === './client.controllers.js') return specs['client.controllers.js'].factory(requireModule);
    if (fakeModules[name]) return fakeModules[name];
    throw new Error('unexpected async module ' + name);
  };
  const plugin = specs['client.btw.js'].factory(requireModule);
  const slotsService = {
    inject(_name, callback) { return callback(); },
    register(def, component) { const entry = { def, component }; slots.push(entry); return () => { slots = slots.filter(item => item !== entry); }; },
  };
  let command, triggers;
  const services = {
    sidebarRight: right,
    sidebarRightTabs: { register(def) { services.definition = def; return () => {}; } },
    commandUi: { register(def) { command = def; return () => {}; } },
    inputTriggers: { registerSource(def) { triggers = def; return () => {}; } },
    slots: slotsService,
  };
  const ctx = {
    get(name) { return name === 'connection' ? connection : name === 'sessions' ? sessions : undefined; },
    inject(names, callback) { if (!names.every(name => services[name] !== undefined)) return undefined; const value = callback(services); return typeof value === 'function' ? value : () => {}; },
    effect(callback) { cleanup = callback(); },
    slots: slotsService,
  };
  plugin.apply(ctx);
  const harness = {
    plugin, right, connection, rpcCalls, slots, services,
    get command() { return command; }, get triggers() { return triggers; }, get views() { return viewsOptions; },
    get controllers() { return viewsOptions.controllers; },
    slot(name) { const found = slots.find(entry => entry.def.name === name); assert.ok(found, 'missing slot ' + name + '; have ' + slots.map(entry => entry.def.name).join(',')); return found; },
    async slash(question) {
      const claim = await triggers.matchEnter({ sessionId: SOURCE }, '/btw ' + question);
      assert.equal(claim?.name, 'btw');
      return claim.submit(question, {}, []);
    },
    async dispose() { cleanup?.(); cleanup = null; await tick(); await tick(); },
  };
  return harness;
}

async function started(h, question) {
  const before = h.views?.controllers.size ?? 0;
  const submitted = await h.slash(question);
  assert.equal(submitted.kind, 'success', JSON.stringify(submitted));
  await until(() => h.views !== undefined && h.controllers.size === before + 1 && [...h.controllers.values()].at(-1).store.state.phase === 'active' && [...h.controllers.values()].at(-1).store.state.messages.some(message => message.role === 'agent') && ![...h.controllers.values()].at(-1).store.state.busy, 'child answers ' + question);
  return [...h.controllers.values()].at(-1);
}

test('each submitted /btw opens its own native sidebar page and child; ordinary ask resumes the latest', async t => {
  const h = createHarness();
  t.after(() => h.dispose());
  assert.equal(h.services.definition.kind, 'btw-temp');
  assert.equal(h.services.definition.multiple, true, 'native controller must allocate independent pages by kind');
  const first = await started(h, '第一问');
  assert.equal(first.id, 'btw-1');
  assert.equal(first.store.state.presentation, 'sidebar');
  assert.deepEqual({ ...first.sidebarTab }, { right: h.right, sourceId: SOURCE, tabId: 'tab-1' });
  assert.deepEqual(Array.from(first.store.state.messages, message => [message.role, message.text]), [['user', '第一问'], ['agent', '答复：第一问']]);

  const second = await started(h, '第二问');
  assert.equal(second.id, 'btw-2');
  assert.notEqual(first, second);
  assert.equal(first.store.state.presentation, 'sidebar', 'opening another page leaves the first untouched');
  assert.equal(second.store.state.presentation, 'sidebar');
  assert.equal(first.sidebarTab.tabId, 'tab-1');
  assert.equal(second.sidebarTab.tabId, 'tab-2');
  assert.equal(first.store.state.sessionId, 'child-1');
  assert.equal(second.store.state.sessionId, 'child-2');
  assert.deepEqual(h.right.openTabCalls, ['btw-temp', 'btw-temp'], 'each controller asks the multiple tab type for a fresh page');
  assert.deepEqual(Array.from(first.store.state.messages, message => message.text), ['第一问', '答复：第一问']);
  assert.deepEqual(Array.from(second.store.state.messages, message => message.text), ['第二问', '答复：第二问']);
  assert.deepEqual(h.right.btwIds(), ['tab-1', 'tab-2']);
  assert.deepEqual(h.rpcCalls.filter(call => call.method === 'send').map(call => [call.payload.sessionId, call.payload.text]), [['child-1', '第一问'], ['child-2', '第二问']]);
  assert.equal(h.views.tempRegistry.state.activeId, second.id);

  // A native pane supplies its own tab id; each page resolves only its controller.
  const body = h.slot('sidebar.right.pane.tab').component;
  assert.equal(body({ btwSessionId: SOURCE, useTabInfo: () => ({ tab: { id: 'tab-1' }, sidebar: {}, panel: {} }) }).props.controllerId, first.id);
  assert.equal(body({ btwSessionId: SOURCE, useTabInfo: () => ({ tab: { id: 'tab-2' }, sidebar: {}, panel: {} }) }).props.controllerId, second.id);
  assert.equal(body({ btwSessionId: SOURCE, useTabInfo: () => ({ tab: { id: 'missing' }, sidebar: {}, panel: {} }) }), null);

  // The ordinary header entry passes no fresh-chat flag and resumes the newest chat.
  const header = h.slot('conversation.session.header.utilities').component;
  const button = header({ sessionId: SOURCE });
  assert.equal(button.props.title, '继续顺便问');
  const firstEditorRequest = first.store.state.editorRequest;
  button.props.onClick();
  await tick();
  assert.equal(h.controllers.size, 2);
  assert.deepEqual(h.right.btwIds(), ['tab-1', 'tab-2'], 'ordinary ask opens no additional sidebar page');
  assert.equal(second.store.state.editorRequest, 2);
  assert.equal(first.store.state.editorRequest, firstEditorRequest);
});

test('closing or minimizing one temporary chat leaves its sibling tabs and children intact', async t => {
  const h = createHarness();
  t.after(() => h.dispose());
  const first = await started(h, '保持第一页');
  const second = await started(h, '保持第二页');
  await until(() => h.right.focused.length > 0, 'first native focus');

  // Minimize the first controller as its own toolbar button does.
  h.views.minimizeTemp(first);
  await until(() => first.store.state.presentation === 'hidden', 'first minimized');
  assert.equal(first.sidebarTab, null);
  assert.equal(second.store.state.presentation, 'sidebar');
  assert.deepEqual(h.right.btwIds(), ['tab-2']);
  assert.equal(h.right.isExpanded(), true, 'another btw page still needs the sidebar');
  assert.equal(first.store.state.sessionId, 'child-1', 'minimizing retains the child and its messages');
  assert.equal(first.store.state.messages.at(-1).text, '答复：保持第一页');
  assert.equal(second.store.state.messages.at(-1).text, '答复：保持第二页');
  assert.equal(bodyFor(h, 'tab-2'), second.id);
  assert.equal(bodyFor(h, 'tab-1'), null);

  // Closing a visible tab disposes only its child; its sibling remains mounted.
  await second.closeTemp({ background: true });
  await until(() => !h.controllers.has(second.id), 'second closed');
  assert.deepEqual(h.rpcCalls.filter(call => call.method === 'close').map(call => call.payload.sessionId), ['child-2']);
  assert.deepEqual(h.right.btwIds(), []);
  assert.equal(h.right.isExpanded(), false, 'ending the last btw page collapses the otherwise empty sidebar');
  assert.equal(h.controllers.has(first.id), true, 'the hidden sibling is not disposed as collateral');
  await first.closeTemp();
  await until(() => h.controllers.size === 0, 'all controllers disposed');
});

test('closing one native page keeps its sibling; closing the last page collapses the sidebar', async t => {
  const h = createHarness();
  t.after(() => h.dispose());
  const first = await started(h, '原生关闭第一页');
  const second = await started(h, '原生关闭第二页');
  assert.equal(h.right.close('tab-1'), true);
  await until(() => !h.controllers.has(first.id), 'first native close cleanup');
  assert.equal(h.right.isExpanded(), true);
  assert.deepEqual(h.right.btwIds(), ['tab-2']);
  assert.equal(second.store.state.presentation, 'sidebar');
  assert.equal(second.sidebarTab.tabId, 'tab-2');
  assert.equal(bodyFor(h, 'tab-2'), second.id);
  assert.equal(h.rpcCalls.filter(call => call.method === 'close').map(call => call.payload.sessionId).join(), 'child-1');

  assert.equal(h.right.close('tab-2'), true);
  await until(() => h.controllers.size === 0 && !h.right.isExpanded(), 'last native close and collapse');
  assert.deepEqual(h.right.closed, ['tab-1', 'tab-2'], 'plugin cleanup never closes a page twice');
  assert.equal(h.right.closeHandlers.size, 1);
});

test('a sibling Session reusing the same tab id does not hide the page just opened', async t => {
  const h = createHarness();
  t.after(() => h.dispose());
  // The host mints tab ids per Session (tab1, tab2, ...), so two Sessions can
  // both hold "tab-1". The capture must stay scoped to the source Session.
  h.right.seedForeign({ tabId: 'tab-1', kind: 'btw-temp', sessionId: 'another-session' });
  const first = await started(h, '撞号的侧栏');
  assert.equal(first.store.state.presentation, 'sidebar');
  assert.equal(first.store.state.insertionError, '');
  assert.deepEqual({ ...first.sidebarTab }, { right: h.right, sourceId: SOURCE, tabId: 'tab-1' });
  assert.deepEqual(h.right.btwIds(), ['tab-1', 'tab-1']);
});


test('client publishes only live side chats to the tray and retracts them on close and unload', async t => {
  let links = new Map(), updates = 0;
  const bridge = {
    update(next) { links = new Map(next); updates += 1; },
  };
  const h = createHarness(bridge);
  t.after(() => h.dispose());
  const first = await started(h, '第一页通知');
  assert.equal(first.store.state.phase, 'active');
  assert.deepEqual([...links], [['child-1', SOURCE]]);
  assert.ok(updates > 0);
  const second = await started(h, '第二页通知');
  assert.deepEqual([...links], [['child-1', SOURCE], ['child-2', SOURCE]]);
  h.views.minimizeTemp(second);
  assert.deepEqual([...links], [['child-1', SOURCE], ['child-2', SOURCE]], 'minimizing keeps the live child linked');
  await second.closeTemp({ background: true });
  await until(() => links.size === 1, 'closing retracts only its own child');
  assert.deepEqual([...links], [['child-1', SOURCE]]);
  await first.closeTemp();
  await until(() => links.size === 0, 'closing the last chat empties the mapping');
  await started(h, '卸载前通知');
  assert.deepEqual([...links], [['child-3', SOURCE]]);
  await h.dispose();
  assert.equal(links.size, 0, 'plugin teardown retracts all notification links');
});

function bodyFor(h, tabId) {
  const body = h.slot('sidebar.right.pane.tab').component;
  const rendered = body({ btwSessionId: SOURCE, useTabInfo: () => ({ tab: { id: tabId }, sidebar: {}, panel: {} }) });
  return rendered?.props?.controllerId ?? null;
}
