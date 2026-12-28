import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const flush = async (turns = 12) => {
  for (let index = 0; index < turns; index += 1) await Promise.resolve();
};
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}
function collect(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collect(item, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  for (const child of node.children ?? []) collect(child, predicate, out);
  return out;
}

test('settings switch renders a real accessible track/thumb and uses DSH contrast tokens', () => {
  let spec;
  const window = { __ModuleLoader__: { load(value) { spec = value; } } };
  vm.runInNewContext(read('client.settings.js'), { window }, { filename: 'client.settings.js' });
  assert.equal(spec.id, 'dsh-plugin-better-experience');
  assert.equal(spec.chunk, 'client.settings.js');
  const { createSettings, CSS } = spec.factory(() => ({}));
  for (const fragment of [
    '.dsh-btw-set-switch{position: relative; display: inline-flex; align-items: center; flex: none; width: 36px; height: 20px;}',
    '.dsh-btw-set-toggle{',
    'position: absolute; inset: 0; width: 100%; height: 100%; margin: 0;',
    'opacity: 0; cursor: pointer; z-index: 1;',
    '.dsh-btw-set-toggle:disabled{cursor: default;}',
    '.dsh-btw-set-toggleTrack{',
    'box-sizing: border-box; display: flex; align-items: center; width: 36px; height: 20px; padding: 2px; border-radius: 999px; corner-shape: round;',
    'background: var(--dsw-alias-border-l3, rgba(128, 128, 128, .38));',
    'transition: background-color 180ms ease, opacity 160ms ease;',
    '.dsh-btw-set-toggleThumb{',
    'background: var(--dsw-alias-switch-thumb, #fff);',
    'transform: translateX(0);',
    'transition: transform 180ms cubic-bezier(.22, 1, .36, 1), background-color 180ms ease;',
    '.dsh-btw-set-toggle:checked + .dsh-btw-set-toggleTrack{background: var(--dsw-alias-brand-primary, #3964fe);}',
    '.dsh-btw-set-toggle:checked + .dsh-btw-set-toggleTrack .dsh-btw-set-toggleThumb{background: var(--dsw-alias-label-primary-foreground, #fff); transform: translateX(16px);}',
    '.dsh-btw-set-toggle:focus-visible + .dsh-btw-set-toggleTrack{outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3964fe)); outline-offset: 2px;}',
    '.dsh-btw-set-toggle:disabled + .dsh-btw-set-toggleTrack{opacity: .45;}',
    '@media (prefers-reduced-motion:reduce){.dsh-btw-set-toggleTrack, .dsh-btw-set-toggleThumb{transition: none;}}',
  ]) assert.ok(CSS.includes(fragment), 'CSS contains ' + fragment);
  assert.equal(CSS.includes('--dsw-alias-brand-text'), false, 'no near-white brand text track token');
  assert.equal(CSS.includes('.dsh-btw-set-toggle::after'), false, 'the old pseudo-element knob is removed');

  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const React = { createElement: h, useId: () => 'probe' };
  const state = {
    enableChime: true, enableTray: true, enableProjectTint: true, enableBadge: true,
    enableCtrlExplorer: true, enableSessionPrompt: true, enableEffortSlider: true,
    showGlobalTempEntry: true, askContextMode: 'recent', askModelMode: 'default',
    askProvider: '', askModel: '', showAskChip: true, chipPresentation: 'sidebar',
    enableSlash: true, slashPresentation: 'sidebar', showTempEntry: true, headerPresentation: 'sidebar',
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
  const switches = collect(tree, (node) => node.type === 'input' && node.props.role === 'switch');
  assert.deepEqual(switches.map((node) => node.props['aria-label']), [
    '提示音', '侧边完成会话置顶', '项目行着色', '任务栏徽标',
    'Ctrl+点击打开资源管理器', '会话提示词', '思考档位滑块',
    '临时聊天', '输入框「顺便问」按钮', '/btw', '右上角入口',
  ]);
  const wrappers = collect(tree, (node) => node.props?.className === 'dsh-btw-set-switch');
  assert.equal(wrappers.length, switches.length);
  for (const input of switches) {
    assert.equal(input.type, 'input');
    assert.equal(input.props.type, 'checkbox');
    assert.equal(input.props.className, 'dsh-btw-set-toggle');
    const wrapper = wrappers.find((node) => node.children[0] === input);
    assert.ok(wrapper, 'each real switch input is wrapped by the visual switch');
    const track = wrapper.children[1];
    assert.equal(track.type, 'span');
    assert.equal(track.props.className, 'dsh-btw-set-toggleTrack');
    assert.equal(track.props['aria-hidden'], 'true');
    const thumb = track.children[0];
    assert.equal(thumb.type, 'span');
    assert.equal(thumb.props.className, 'dsh-btw-set-toggleThumb');
  }
  const tint = switches.find((node) => node.props['aria-label'] === '项目行着色');
  assert.equal(tint.props.checked, true);
  assert.equal(tint.props.disabled, false);
  tint.props.onChange({ target: { checked: false } });
  assert.deepEqual(saved, [['enableProjectTint', false]]);
  const disabledCard = createSettings({
    React,
    prefs: { use: () => state },
    settingsErrors: { use: () => ({}) },
    getSettingsScope: () => ({ getSnapshot: () => ({ status: 'ready', writable: false }) }),
    saveSetting: (key, value) => saved.push([key, value]),
    saveModel() {},
    ModelSelect: () => null,
    choiceSelect: () => null,
    SegmentedControl: () => null,
    modelValue: () => '',
    CONTEXT_OPTIONS: [],
  });
  const disabledSwitch = collect(disabledCard(), (node) => node.type === 'input' && node.props.role === 'switch')[0];
  assert.equal(disabledSwitch.props.disabled, true);
  disabledSwitch.props.onChange({ target: { checked: false } });
  assert.deepEqual(saved, [['enableProjectTint', false]], 'disabled switches never write');
});

function loadBtwPlugin() {
  let spec;
  const styles = [];
  const document = {
    querySelector() { return null; },
    createElement(tag) { return { tag, dataset: {}, textContent: '' }; },
    head: { appendChild(node) { styles.push(node); return node; } },
    addEventListener() {},
    removeEventListener() {},
  };
  const window = {
    __ModuleLoader__: { load(value) { spec = value; } },
    addEventListener() {},
    removeEventListener() {},
    localStorage: { getItem() { return null; }, setItem() {} },
  };
  const React = {
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useEffect() {},
    useRef(value) { return { current: value }; },
    useReducer(reducer, initial) { return [initial, () => {}]; },
  };
  const sandbox = {
    window, document, console, setTimeout, clearTimeout, Promise, Object, Array, Map, Set,
    WeakMap, JSON, Date, Math, String, Boolean, Number, RegExp, URL, URLSearchParams, Error,
  };
  vm.createContext(sandbox);
  vm.runInContext(read('client.btw.js'), sandbox, { filename: 'client.btw.js' });
  assert.equal(spec.id, 'dsh-plugin-better-experience');
  assert.equal(spec.chunk, 'client.btw.js');
  const plugin = spec.factory((name) => name === 'react' ? React : {});
  return { plugin, styles };
}

function setupBtw(initialSettings = {}) {
  const loaded = loadBtwPlugin();
  const { plugin } = loaded;
  let current = { ...initialSettings };
  let writable = true;
  const listeners = new Set();
  const calls = [];
  const scope = {
    getSnapshot() { return { status: 'ready', writable, value: { ...current } }; },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    set(key, value) {
      const entry = { key, value, deferred: deferred() };
      calls.push(entry);
      return entry.deferred.promise;
    },
    mutate() { return Promise.resolve(true); },
  };
  const forms = { get(name) { assert.equal(name, 'better-experience'); return scope; } };
  const cleanups = [];
  let configFiber;
  const ctx = {
    inject(deps, callback) {
      if (deps.includes('configForms')) {
        const cleanup = callback({ configForms: forms });
        configFiber = { dispose() { if (typeof cleanup === 'function') cleanup(); } };
        return configFiber;
      }
      return { dispose() {} };
    },
    effect(fn) {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
    get() { return undefined; },
  };
  plugin.apply(ctx);
  const api = plugin.settings;
  return {
    ...loaded,
    plugin,
    scope,
    calls,
    prefs: api.prefs,
    errors: api.settingsErrors,
    pendingSettings: api.pendingSettings,
    settingQueues: api.settingQueues,
    saveSetting: api.saveSetting,
    projectSettings: api.projectSettings,
    publish(patch, notify = true) {
      current = { ...current, ...patch };
      if (notify) for (const fn of [...listeners]) fn();
    },
    setWritable(value) { writable = value; },
    unbind() { configFiber?.dispose(); },
  };
}

test('saveSetting applies optimistically in the same tick and ignores stale snapshots', async () => {
  const env = setupBtw({ enableBadge: true });
  assert.equal(env.prefs.state.enableBadge, true);
  assert.equal(env.calls.length, 0);
  env.saveSetting('enableBadge', false);
  assert.equal(env.prefs.state.enableBadge, false, 'prefs flip synchronously before host persistence');
  assert.deepEqual(
    { value: env.pendingSettings.get('enableBadge')?.value, seq: env.pendingSettings.get('enableBadge')?.seq },
    { value: false, seq: 1 },
  );
  // An older host snapshot arrives before the write resolves: it must not bounce the switch.
  env.publish({ enableBadge: true });
  assert.equal(env.prefs.state.enableBadge, false, 'stale host projection keeps the optimistic value');
  await flush();
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0].key, 'enableBadge');
  assert.equal(env.calls[0].value, false);
  env.publish({ enableBadge: false });
  env.calls[0].deferred.resolve(true);
  await flush();
  assert.equal(env.pendingSettings.size, 0);
  assert.equal(env.settingQueues.size, 0);
  assert.equal(env.prefs.state.enableBadge, false);
  assert.equal(env.errors.state.error, '');
});

test('saveSetting serializes rapid toggles per key and persists the final click last', async () => {
  const env = setupBtw({ enableBadge: true });
  env.saveSetting('enableBadge', false);
  env.saveSetting('enableBadge', true);
  env.saveSetting('enableBadge', false);
  assert.equal(env.prefs.state.enableBadge, false);
  assert.equal(env.pendingSettings.get('enableBadge')?.value, false);
  await flush();
  assert.deepEqual(env.calls.map((call) => call.value), [false], 'only the first write starts');
  assert.equal(env.prefs.state.enableBadge, false);

  env.publish({ enableBadge: false });
  env.calls[0].deferred.resolve(true);
  await flush();
  assert.deepEqual(env.calls.map((call) => call.value), [false, true], 'second write starts after first completes');
  env.publish({ enableBadge: true });
  assert.equal(env.prefs.state.enableBadge, false, 'intermediate host state cannot bounce the latest click');
  env.calls[1].deferred.resolve(true);
  await flush();
  assert.deepEqual(env.calls.map((call) => call.value), [false, true, false], 'third write starts after second completes');
  env.publish({ enableBadge: false });
  env.calls[2].deferred.resolve(true);
  await flush();
  assert.deepEqual(env.calls.map((call) => call.value), [false, true, false]);
  assert.equal(env.pendingSettings.size, 0);
  assert.equal(env.settingQueues.size, 0);
  assert.equal(env.prefs.state.enableBadge, false);
  assert.equal(env.errors.state.error, '');
});

test('saveSetting rolls back on false or thrown errors and reports the failure', async () => {
  const env = setupBtw({ enableBadge: true });
  env.saveSetting('enableBadge', false);
  assert.equal(env.prefs.state.enableBadge, false);
  await flush();
  assert.equal(env.calls.length, 1);
  // Host rejects by returning false: pending clears and prefs snaps back to the real value.
  env.calls[0].deferred.resolve(false);
  await flush();
  assert.equal(env.pendingSettings.size, 0);
  assert.equal(env.settingQueues.size, 0);
  assert.equal(env.prefs.state.enableBadge, true, 'false result rolls back to host state');
  assert.equal(env.errors.state.error, '设置未保存，请重试');

  // A new click clears the old error immediately, then a thrown set call rolls back again.
  env.saveSetting('enableBadge', false);
  assert.equal(env.errors.state.error, '', 'new optimistic save clears the old error');
  assert.equal(env.prefs.state.enableBadge, false);
  await flush();
  assert.equal(env.calls.length, 2);
  env.calls[1].deferred.reject(new Error('写入被拒绝'));
  await flush();
  assert.equal(env.pendingSettings.size, 0);
  assert.equal(env.settingQueues.size, 0);
  assert.equal(env.prefs.state.enableBadge, true, 'rejected write rolls back to host state');
  assert.equal(env.errors.state.error, '写入被拒绝');

  // Synchronous throw from scope.set must also roll back cleanly.
  env.scope.set = () => { throw new Error('同步写入失败'); };
  const before = env.calls.length;
  env.saveSetting('enableBadge', false);
  assert.equal(env.prefs.state.enableBadge, false);
  await flush();
  assert.equal(env.calls.length, before, 'throwing set is not recorded as a resolved host call');
  assert.equal(env.pendingSettings.size, 0);
  assert.equal(env.prefs.state.enableBadge, true);
  assert.equal(env.errors.state.error, '同步写入失败');
});

test('rebinding the settings scope clears pending optimistic writes and their queues', async () => {
  const env = setupBtw({ enableBadge: true });
  env.saveSetting('enableBadge', false);
  await flush();
  assert.equal(env.pendingSettings.size, 1);
  assert.equal(env.settingQueues.size, 1);
  env.unbind();
  assert.equal(env.pendingSettings.size, 0);
  assert.equal(env.settingQueues.size, 0);
  // A late completion from the old scope must not mutate the detached store.
  env.calls[0].deferred.resolve(false);
  await flush();
  assert.equal(env.pendingSettings.size, 0);
  assert.equal(env.errors.state.error, '');
});

test('client.btw.js carries the current client.settings.js SHA-256 stamp', () => {
  const btw = read('client.btw.js');
  const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'client.settings.js'))).digest('hex');
  const match = btw.match(/^\s*\*\s*client\.settings\.js:\s*([0-9a-f]{64})\s*$/m);
  assert.ok(match, 'client.btw.js carries a client.settings.js SHA-256 stamp');
  assert.equal(match[1], actual, 'client.settings.js stamp matches the shipped chunk bytes');
});
