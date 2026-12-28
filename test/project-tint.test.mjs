import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const TINT_ATTR = 'data-better-experience-project-tint';
const TINT_STYLE_ID = 'dsh-better-experience-project-tint-styles';

function makeElement(tag) {
  return {
    tag, id: '', textContent: '', style: {}, removed: false,
    remove() { this.removed = true; },
  };
}

test('client.js tints project rows, follows enableProjectTint live, and cleans up', () => {
  let spec;
  const appended = [];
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
        appended.push(el);
        if (!el.id) return el;
        el.remove = () => {
          if (el.removed) return;
          el.removed = true;
          if (elements.get(el.id) === el) elements.delete(el.id);
        };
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
    useState(v) { return [typeof v === 'function' ? v() : v, () => {}]; },
    useEffect() {},
    useRef(v) { return { current: v }; },
    useReducer(r, v) { return [v, () => {}]; },
    useMemo(fn) { return fn(); },
  };
  const ReactDOM = { createPortal(node) { return node; } };
  const require = (name) => name === 'react' ? React : ReactDOM;
  const sandbox = { window, document, console, setTimeout, clearTimeout, Promise, Object, Array, Map, Set, WeakMap, JSON, Date, Math, String, Boolean, Number, RegExp, URL, URLSearchParams };
  vm.createContext(sandbox);
  vm.runInContext(read('client.js'), sandbox, { filename: 'client.js' });
  assert.equal(spec.id, 'dsh-plugin-better-experience');
  const plugin = spec.factory(require);

  let settings = { enableTray: true, enableCtrlExplorer: true, enableSessionPrompt: true };
  const subscribers = new Set();
  const forms = {
    get(name) {
      assert.equal(name, 'better-experience');
      return {
        getSnapshot: () => ({ status: 'ready', writable: true, value: { ...settings } }),
        subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
      };
    },
  };
  const emit = (patch) => {
    settings = { ...settings, ...patch };
    for (const fn of [...subscribers]) fn();
  };
  const cleanups = [];
  const ctx = {
    inject(deps, callback) {
      let cleanup;
      if (deps.includes('configForms')) cleanup = callback({ configForms: forms });
      return { dispose() { if (typeof cleanup === 'function') cleanup(); } };
    },
    effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup); },
    slots: { inject() {}, register() { return {}; } },
    uiSession: { sessionStatus: { readingReady: { getSnapshot: () => true }, mark() {} } },
    uiWorkspace: { openSession() {} },
    sessions: { list: {} },
    get() { return undefined; },
  };
  plugin.apply(ctx);

  // Missing setting key still means on (pre-settings default).
  const style = elements.get(TINT_STYLE_ID);
  assert.ok(style, 'tint style element was appended');
  assert.ok(appended.includes(style));
  assert.ok(rootAttrs.has(TINT_ATTR), 'html carries the tint attribute by default');
  for (const fragment of [
    'html[data-better-experience-project-tint] [data-sidebar-list-area] [data-row-key^="workspace:"]',
    '--be-project-tint: var(--dsw-alias-label-tertiary, #8c9199);',
    'background-color: color-mix(in srgb, var(--be-project-tint) 14%, transparent);',
    'box-shadow: inset 3px 0 0 var(--be-project-tint)',
    'font-weight: 600;',
    '> span:first-child',
    '> span:nth-child(2) {',
    ':hover {',
    'background-color: color-mix(in srgb, var(--be-project-tint) 24%, transparent);',
  ]) assert.ok(style.textContent.includes(fragment), 'CSS contains ' + fragment);
  assert.ok(!style.textContent.includes('state-business-primary'), 'project rows use neutral gray, not the blue state accent');
  assert.ok(!style.textContent.includes('session:'), 'CSS never targets session rows');

  // Live off: the attribute disappears, the style stays inert until re-enabled.
  emit({ enableProjectTint: false });
  assert.ok(!rootAttrs.has(TINT_ATTR), 'turning the switch off removes the tint');
  assert.ok(!style.removed, 'stylesheet remains for live re-enable');
  emit({ enableTray: false });
  assert.ok(!rootAttrs.has(TINT_ATTR), 'unrelated switch changes do not restore the tint');
  emit({ enableProjectTint: true });
  assert.ok(rootAttrs.has(TINT_ATTR), 'turning the switch back on restores the tint');

  // Teardown while disabled must leave no style or dangling root attribute.
  emit({ enableProjectTint: false });
  for (const cleanup of cleanups) cleanup();
  assert.ok(style.removed, 'style removed on teardown');
  assert.equal(elements.get(TINT_STYLE_ID), undefined);
  assert.ok(!rootAttrs.has(TINT_ATTR), 'root attribute removed on teardown even when disabled');
  assert.equal(subscribers.size, 0, 'settings subscription released');
});

function collect(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children ?? []) collect(child, predicate, out);
  return out;
}

test('settings card exposes the sixth switch and saves enableProjectTint', () => {
  let spec;
  const window = { __ModuleLoader__: { load(value) { spec = value; } } };
  vm.runInNewContext(read('client.settings.js'), { window }, { filename: 'client.settings.js' });
  assert.equal(spec.id, 'dsh-plugin-better-experience');
  const { createSettings } = spec.factory(() => ({}));
  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const React = { createElement: h, useId: () => 'probe' };
  const state = {
    enableChime: true, enableTray: true, enableProjectTint: true, enableBadge: true,
    enableCtrlExplorer: true, enableSessionPrompt: true, showGlobalTempEntry: true,
    askContextMode: 'recent', askModelMode: 'default', askProvider: '', askModel: '',
    showAskChip: true, chipPresentation: 'sidebar', enableSlash: true, slashPresentation: 'sidebar',
    showTempEntry: true, headerPresentation: 'sidebar',
  };
  const saved = [];
  const BtwSettings = createSettings({
    React,
    prefs: { use: () => state },
    settingsErrors: { use: () => ({}) },
    getSettingsScope: () => ({ getSnapshot: () => ({ status: 'ready', writable: true }) }),
    saveSetting: (key, value) => saved.push([key, value]),
    saveModel() {},
    ModelSelect: () => null,
    choiceSelect: () => null,
    SegmentedControl: () => null,
    modelValue: () => '',
    CONTEXT_OPTIONS: [],
  });
  const tree = BtwSettings();
  const switches = collect(tree, node => node.type === 'input' && node.props.role === 'switch');
  assert.deepEqual(switches.slice(0, 6).map(node => node.props['aria-label']), ['提示音', '侧边完成会话置顶', '项目行着色', '任务栏徽标', 'Ctrl+点击打开资源管理器', '会话提示词']);
  assert.ok(switches.length > 6, 'the existing /btw entry switches remain below the feature switches');
  const tint = switches.find(node => node.props['aria-label'] === '项目行着色');
  assert.equal(tint.props.className, 'dsh-btw-set-toggle');
  assert.equal(tint.props.checked, true);
  assert.equal(tint.props.disabled, false);
  tint.props.onChange({ target: { checked: false } });
  assert.deepEqual(saved, [['enableProjectTint', false]]);
  assert.ok(read('client.btw.js').includes('enableTray: true, enableProjectTint: true, enableBadge: true'));
});
