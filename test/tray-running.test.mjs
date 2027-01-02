import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const HOST = { kind: 'tray-host' };
const plain = (value) => JSON.parse(JSON.stringify(value));

function collect(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const entry of node) collect(entry, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  for (const child of node.children ?? []) collect(child, predicate, out);
  return out;
}

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  return (node.children ?? []).map(textOf).join('');
}

function makeElement(tag) {
  return {
    tag, id: '', textContent: '', style: {}, removed: false,
    remove() { this.removed = true; },
  };
}

function loadPlugin(statuses, sessions) {
  let spec;
  const elements = new Map();
  const rootAttrs = new Map();
  const document = {
    documentElement: {
      setAttribute(key, value) { rootAttrs.set(key, String(value)); },
      removeAttribute(key) { rootAttrs.delete(key); },
      hasAttribute(key) { return rootAttrs.has(key); },
    },
    getElementById(id) { return elements.get(id) ?? null; },
    createElement(tag) { return makeElement(tag); },
    head: {
      appendChild(el) {
        if (!el.id) return el;
        elements.set(el.id, el);
        return el;
      },
    },
    body: { style: {}, appendChild() {} },
    querySelector() { return null; },
  };
  const window = {
    __ModuleLoader__: { load(value) { spec = value; } },
    addEventListener() {}, removeEventListener() {},
    setInterval, clearInterval,
  };
  const React = {
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    // `null` is only the tray host slot (useTrayHost); hand back a live host so
    // FinishedTray renders its portal tree in this non-DOM harness.
    useState(v) {
      const value = typeof v === 'function' ? v() : v;
      return [value === null ? HOST : value, () => {}];
    },
    useEffect() {},
    useRef(v) { return { current: v }; },
    useReducer(r, v) { return [v, () => {}]; },
    useMemo(fn) { return fn(); },
  };
  const ReactDOM = { createPortal(node) { return node; } };
  const require = (name) => name === 'react' ? React : ReactDOM;
  const sandbox = {
    window, document, console, setTimeout, clearTimeout, Promise, Object, Array, Map, Set, WeakMap,
    JSON, Date, Math, String, Boolean, Number, RegExp, URL, URLSearchParams,
  };
  vm.createContext(sandbox);
  vm.runInContext(read('client.js'), sandbox, { filename: 'client.js' });
  assert.equal(spec.id, '@local/better-experience');
  const plugin = spec.factory(require);
  assert.ok(plugin.tray, 'client factory exposes the tray kit for tests');

  const statusSnapshot = statuses instanceof Map ? statuses : new Map(Object.entries(statuses));
  const sessionSnapshot = { byId: sessions };
  const statusObservable = { getSnapshot: () => statusSnapshot, subscribe: () => () => {} };
  const sessionsObservable = { getSnapshot: () => sessionSnapshot, subscribe: () => () => {} };
  const marks = [];
  const opened = [];
  const forms = {
    get() {
      return {
        getSnapshot: () => ({ status: 'ready', writable: true, value: {} }),
        subscribe() { return () => {}; },
      };
    },
  };
  const ctx = {
    inject(deps, callback) {
      if (deps.includes('configForms')) callback({ configForms: forms });
      return { dispose() {} };
    },
    effect() {},
    slots: { inject() {}, register() { return {}; } },
    uiSession: {
      sessionStatus: {
        ...statusObservable,
        readingReady: { getSnapshot: () => true },
        mark(id, value) { marks.push([id, value]); return Promise.resolve(); },
      },
    },
    uiWorkspace: { openSession(id) { opened.push(id); } },
    sessions: { list: sessionsObservable },
    get() { return undefined; },
  };
  plugin.apply(ctx);
  return { plugin, marks, opened };
}

const sessions = {
  waitOld: { displayTitle: '等待旧', updatedAt: 10 },
  waitNew: { title: '等待新', updatedAt: 30 },
  runNew: { title: '续跑未读', updatedAt: 25 },
  runOld: { title: '运行旧', updatedAt: 15 },
  doneNew: { title: '完成新', updatedAt: 40 },
  failOld: { title: '失败旧', updatedAt: 5 },
  read: { title: '已读', updatedAt: 99 },
  sub: { title: '子代理', updatedAt: 100, origin: 'subagent' },
  side: { title: '旁支', updatedAt: 100, origin: 'side' },
};

const statuses = new Map([
  ['waitOld', { running: true, pendingInteraction: { kind: 'approval' }, completionUnread: false, completionFailed: false }],
  ['waitNew', { running: false, pendingInteraction: { kind: 'question' }, completionUnread: true, completionFailed: true }],
  ['runNew', { running: true, pendingInteraction: null, completionUnread: true, completionFailed: true }],
  ['runOld', { running: true, pendingInteraction: undefined, completionUnread: false, completionFailed: false }],
  ['doneNew', { running: false, pendingInteraction: null, completionUnread: true, completionFailed: false }],
  ['failOld', { running: false, pendingInteraction: null, completionUnread: true, completionFailed: true }],
  ['read', { running: false, pendingInteraction: null, completionUnread: false, completionFailed: false }],
  ['sub', { running: true, pendingInteraction: null, completionUnread: true, completionFailed: false }],
  ['side', { running: false, pendingInteraction: {}, completionUnread: false, completionFailed: false }],
  ['missingRow', { running: true, pendingInteraction: null, completionUnread: true, completionFailed: false }],
  ['ghost', null],
]);

test('attentionItems includes running main conversations after waiting and before finished ones', () => {
  const { plugin } = loadPlugin(statuses, sessions);
  const items = plugin.tray.attentionItems(statuses, { byId: sessions });
  assert.deepEqual(plain(items), [
    { id: 'waitNew', title: '等待新', waiting: true, running: false, failed: false, updatedAt: 30 },
    { id: 'waitOld', title: '等待旧', waiting: true, running: false, failed: false, updatedAt: 10 },
    { id: 'runNew', title: '续跑未读', waiting: false, running: true, failed: false, updatedAt: 25 },
    { id: 'runOld', title: '运行旧', waiting: false, running: true, failed: false, updatedAt: 15 },
    { id: 'doneNew', title: '完成新', waiting: false, running: false, failed: false, updatedAt: 40 },
    { id: 'failOld', title: '失败旧', waiting: false, running: false, failed: true, updatedAt: 5 },
  ]);
});

test('traySummary counts waiting, running and finished entries separately', () => {
  const { plugin } = loadPlugin(statuses, sessions);
  const summary = (...items) => plain(plugin.tray.traySummary(...items));
  assert.deepEqual(summary([]), { waiting: 0, running: 0, done: 0, headText: '', canDismissAll: false });
  assert.deepEqual(summary([{ waiting: true }, { waiting: true }]), {
    waiting: 2, running: 0, done: 0, headText: '待回答 2', canDismissAll: false,
  });
  assert.deepEqual(summary([{ running: true }]), {
    waiting: 0, running: 1, done: 0, headText: '运行中 1', canDismissAll: false,
  });
  assert.deepEqual(summary([{ waiting: true }, { running: true }, { running: true }, { failed: true }, {}, {}]), {
    waiting: 1, running: 2, done: 3,
    headText: '待回答 1 · 运行中 2 · 已完成 3', canDismissAll: true,
  });
  assert.equal(summary([{ waiting: true }, { running: true }]).headText, '待回答 1 · 运行中 1');
  assert.equal(summary([{ running: true }, {}]).headText, '运行中 1 · 已完成');
  assert.equal(summary([{}, {}]).headText, '已完成 2');
});

test('TrayItem renders a blue running state without a dismiss button', () => {
  const { plugin } = loadPlugin(statuses, sessions);
  const blue = 'var(--dsw-alias-state-business-primary, #4a8cff)';
  const running = plugin.tray.TrayItem({ item: { id: 'runOld', title: '运行旧', waiting: false, running: true, failed: false }, onOpen() {}, onDismiss() {} });
  assert.equal(running.props.title, '运行旧 — 正在运行');
  assert.equal(textOf(running), '运行旧运行中');
  assert.equal(collect(running, node => node.type === 'button').length, 0, 'running entry has no × button');
  assert.equal(collect(running, node => node.props?.style?.background === blue).length, 1, 'running dot uses the blue state token');

  const waiting = plugin.tray.TrayItem({ item: { id: 'waitOld', title: '等待旧', waiting: true, running: false, failed: false }, onOpen() {}, onDismiss() {} });
  assert.equal(waiting.props.title, '等待旧 — 等待你回答');
  assert.equal(textOf(waiting), '等待旧待回答');
  assert.equal(collect(waiting, node => node.type === 'button').length, 0, 'waiting entry still has no × button');

  const dismissed = [];
  const done = plugin.tray.TrayItem({ item: { id: 'doneNew', title: '完成新', waiting: false, running: false, failed: false }, onOpen() {}, onDismiss(id) { dismissed.push(id); } });
  assert.equal(done.props.title, '完成新 — 已完成');
  assert.equal(textOf(done), '完成新完成×');
  const doneButton = collect(done, node => node.type === 'button')[0];
  let stopped = false;
  doneButton.props.onClick({ stopPropagation() { stopped = true; } });
  assert.equal(stopped, true);
  assert.deepEqual(dismissed, ['doneNew']);

  const failed = plugin.tray.TrayItem({ item: { id: 'failOld', title: '失败旧', waiting: false, running: false, failed: true }, onOpen() {}, onDismiss() {} });
  assert.equal(failed.props.title, '失败旧 — 执行失败');
  assert.equal(textOf(failed), '失败旧失败×');
  assert.equal(collect(failed, node => node.props?.style?.background === 'var(--dsw-alias-state-error-primary, #d9534f)').length, 1);
});

test('FinishedTray lists running conversations and 全部已读 only marks finished ones read', () => {
  const { plugin, marks, opened } = loadPlugin(statuses, sessions);
  const tree = plugin.tray.FinishedTray();
  assert.equal(tree.props['data-better-experience-tray'], '');
  const head = collect(tree, node => node.type === 'div' && node.props?.style?.justifyContent === 'space-between')[0];
  assert.equal(textOf(head.children[0]), '待回答 2 · 运行中 2 · 已完成 2');
  const rows = collect(tree, node => node.type === plugin.tray.TrayItem);
  assert.deepEqual(rows.map(node => node.props.item.id), ['waitNew', 'waitOld', 'runNew', 'runOld', 'doneNew', 'failOld']);
  const readAll = collect(tree, node => node.type === 'button' && textOf(node) === '全部已读');
  assert.equal(readAll.length, 1);
  readAll[0].props.onClick();
  assert.deepEqual(marks, [['doneNew', false], ['failOld', false]], 'waiting and running entries are never marked read');
  assert.deepEqual(opened, []);
});

test('FinishedTray with only running conversations shows no 全部已读', () => {
  const { plugin, marks } = loadPlugin(
    new Map([
      ['runOld', { running: true, pendingInteraction: null, completionUnread: false, completionFailed: false }],
      ['runNew', { running: true, pendingInteraction: null, completionUnread: true, completionFailed: false }],
    ]),
    sessions,
  );
  const tree = plugin.tray.FinishedTray();
  const head = collect(tree, node => node.type === 'div' && node.props?.style?.justifyContent === 'space-between')[0];
  assert.equal(textOf(head.children[0]), '运行中 2');
  assert.equal(collect(tree, node => node.type === 'button' && textOf(node) === '全部已读').length, 0);
  assert.deepEqual(collect(tree, node => node.type === plugin.tray.TrayItem).map(node => node.props.item.id), ['runNew', 'runOld']);
  assert.deepEqual(marks, []);
});

test('side chats fold into their source conversation and stay silent without a live link', () => {
  const { plugin } = loadPlugin(statuses, sessions);
  const sideSessions = {
    parent: { title: '主对话', updatedAt: 50 },
    first: { title: '右侧顺便问', origin: 'subagent', updatedAt: 90 },
    second: { title: '右侧第二问', origin: 'side', updatedAt: 70 },
    ordinary: { title: '普通子代理', origin: 'subagent', updatedAt: 200 },
  };
  const sideStatuses = new Map([
    ['parent', { running: false, pendingInteraction: null, completionUnread: true, completionFailed: false }],
    ['first', { running: true, pendingInteraction: null, completionUnread: true, completionFailed: true }],
    ['second', { running: false, pendingInteraction: null, completionUnread: true, completionFailed: true }],
    ['ordinary', { running: false, pendingInteraction: null, completionUnread: true, completionFailed: true }],
  ]);
  const snapshot = { byId: sideSessions };
  assert.deepEqual(plain(plugin.tray.attentionItems(sideStatuses, snapshot)), [
    { id: 'parent', title: '主对话', waiting: false, running: false, failed: false, updatedAt: 50 },
  ], 'ordinary delegated sessions remain excluded before the side-chat mapping exists');
  assert.deepEqual(plain(plugin.tray.attentionItems(sideStatuses, snapshot, { first: 'parent', second: 'parent' })), [
    { id: 'parent', title: '主对话', waiting: false, running: true, failed: false, updatedAt: 90 },
  ], 'both side chats aggregate into one parent row; running outranks completed');
  sideStatuses.set('first', { running: false, pendingInteraction: null, completionUnread: true, completionFailed: false });
  assert.deepEqual(plain(plugin.tray.attentionItems(sideStatuses, snapshot, new Map([
    ['first', 'parent'], ['second', 'parent'],
  ]))), [
    { id: 'parent', title: '主对话', waiting: false, running: false, failed: true, updatedAt: 90 },
  ], 'completed side chats combine failed state under one newest entry');
  sideStatuses.set('first', { running: false, pendingInteraction: null, completionUnread: false, completionFailed: false });
  assert.deepEqual(plain(plugin.tray.attentionItems(sideStatuses, snapshot, new Map([['first', 'parent'], ['second', 'parent']]))), [
    { id: 'parent', title: '主对话', waiting: false, running: false, failed: true, updatedAt: 70 },
  ], 'a read side chat no longer contributes');
});

test('side-chat link bridge notifies only when its mapping changes and stops after unsubscribe', () => {
  const { plugin } = loadPlugin(statuses, sessions);
  const bridge = plugin.tray.sideChats;
  let notifications = 0;
  const stop = bridge.subscribe(() => { notifications += 1; });
  bridge.update(new Map([['first', 'parent']]));
  assert.equal(notifications, 1);
  assert.deepEqual(plain([...bridge.getSnapshot()]), [['first', 'parent']]);
  bridge.update(new Map([['first', 'parent']]));
  assert.equal(notifications, 1, 'an unchanged mapping does not wake the tray');
  bridge.update(new Map());
  assert.equal(notifications, 2);
  assert.equal(bridge.getSnapshot().size, 0);
  stop();
  bridge.update(new Map([['first', 'parent']]));
  assert.equal(notifications, 2, 'unsubscribe stops notifications');
  bridge.update(new Map());
});

test('FinishedTray renders a linked side chat once and actions mark its hidden child', () => {
  const sideSessions = {
    parent: { title: '主对话', updatedAt: 50 },
    first: { title: '右侧顺便问', origin: 'subagent', updatedAt: 90 },
  };
  const sideStatuses = new Map([
    ['parent', { running: false, pendingInteraction: null, completionUnread: true, completionFailed: false }],
    ['first', { running: false, pendingInteraction: null, completionUnread: true, completionFailed: true }],
  ]);
  const { plugin, marks, opened } = loadPlugin(sideStatuses, sideSessions);
  plugin.tray.sideChats.update(new Map([['first', 'parent']]));
  let tree = plugin.tray.FinishedTray();
  const rows = collect(tree, node => node.type === plugin.tray.TrayItem);
  assert.equal(rows.length, 1);
  assert.deepEqual(plain(rows[0].props.item), { id: 'parent', title: '主对话', waiting: false, running: false, failed: true, updatedAt: 90 });
  rows[0].props.onOpen('parent');
  assert.deepEqual(opened, ['parent']);
  assert.deepEqual(marks, [['first', false]], 'opening acknowledges only the side child; the parent keeps its unread state');
  marks.length = 0;
  tree = plugin.tray.FinishedTray();
  const readAll = collect(tree, node => node.type === 'button' && textOf(node) === '全部已读');
  assert.equal(readAll.length, 1);
  readAll[0].props.onClick();
  assert.deepEqual(marks, [['parent', false], ['first', false]], '全部已读 clears both the visible parent and its folded child');
  plugin.tray.sideChats.update(new Map());
});
