import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Config } from '../index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const RECT_WIDTH = 256;
const RECT_INSET = 12;
const clientXForRatio = (ratio) => RECT_INSET + ratio * (RECT_WIDTH - RECT_INSET * 2);
const toPlain = (value) => {
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) out.push(toPlain(item));
    return out;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toPlain(item)]));
  }
  return value;
};

function createDocument() {
  const elements = new Map();
  const appended = [];
  const rootAttrs = new Map();
  const document = {
    documentElement: {
      setAttribute(key, value) { rootAttrs.set(key, String(value)); },
      removeAttribute(key) { rootAttrs.delete(key); },
      hasAttribute(key) { return rootAttrs.has(key); },
      getAttribute(key) { return rootAttrs.get(key) ?? null; },
    },
    getElementById(id) { return elements.get(id) ?? null; },
    createElement(tag) {
      return {
        tag, id: '', textContent: '', style: {}, removed: false,
        remove() { this.removed = true; },
      };
    },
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
  return { document, elements, appended, rootAttrs };
}

function sameDeps(previous, next) {
  if (!previous || !next) return false;
  if (previous.length !== next.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    if (!Object.is(previous[index], next[index])) return false;
  }
  return true;
}

/** Tiny hook runtime sufficient to mount the plugin's function components in tests. */
function createHookRuntime() {
  const instances = new Map();
  let current = null;
  let pending = false;
  let rootSpec = null;
  let effectQueue = [];
  let seenPaths = new Set();
  let rendered = null;

  function useHook(create) {
    if (!current) throw new Error('hook called outside render');
    const index = current.index++;
    if (current.hooks.length <= index) current.hooks.push(create());
    return current.hooks[index];
  }

  function cleanupInstance(instance) {
    for (const hook of instance.hooks) {
      if (!hook || typeof hook.cleanup !== 'function') continue;
      try { hook.cleanup(); } catch { /* ignore */ }
      hook.cleanup = undefined;
    }
  }

  const React = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children };
    },
    useState(initial) {
      const hook = useHook(() => ({ value: typeof initial === 'function' ? initial() : initial }));
      const set = (next) => {
        const value = typeof next === 'function' ? next(hook.value) : next;
        if (Object.is(value, hook.value)) return;
        hook.value = value;
        pending = true;
      };
      return [hook.value, set];
    },
    useRef(initial) {
      return useHook(() => ({ current: initial }));
    },
    useMemo(factory, deps) {
      const hook = useHook(() => ({ initialized: false, deps: undefined, value: undefined }));
      if (!hook.initialized || !sameDeps(hook.deps, deps)) {
        hook.value = factory();
        hook.deps = deps;
        hook.initialized = true;
      }
      return hook.value;
    },
    useEffect(effect, deps) {
      const hook = useHook(() => ({ initialized: false, deps: undefined, cleanup: undefined, effect }));
      hook.effect = effect;
      if (!hook.initialized || !sameDeps(hook.deps, deps)) {
        hook.deps = deps;
        hook.initialized = true;
        effectQueue.push(hook);
      }
    },
  };

  function renderHost(element, pathKey) {
    if (element === null || element === undefined || typeof element === 'boolean') return null;
    if (typeof element === 'string' || typeof element === 'number') return String(element);
    if (Array.isArray(element)) {
      return element.map((child, index) => renderHost(child, `${pathKey}[${index}]`));
    }
    if (typeof element.type === 'function') {
      seenPaths.add(pathKey);
      let instance = instances.get(pathKey);
      if (!instance || instance.type !== element.type) {
        if (instance) cleanupInstance(instance);
        instance = { type: element.type, hooks: [], index: 0 };
        instances.set(pathKey, instance);
      }
      const previous = current;
      current = instance;
      instance.index = 0;
      let output;
      try {
        output = element.type(element.props || {});
      } finally {
        current = previous;
      }
      return renderHost(output, `${pathKey}/render`);
    }
    const props = { ...(element.props || {}) };
    const children = [];
    let childIndex = 0;
    const appendChild = (child) => {
      if (Array.isArray(child)) {
        for (const item of child) appendChild(item);
        return;
      }
      if (child === null || child === undefined || typeof child === 'boolean') return;
      if (typeof child === 'string' || typeof child === 'number') {
        children.push(String(child));
        return;
      }
      const key = child.key !== undefined && child.key !== null ? child.key : childIndex++;
      children.push(renderHost(child, `${pathKey}/${key}`));
    };
    const sourceChildren = element.children && element.children.length
      ? element.children
      : (props.children !== undefined ? [props.children] : []);
    for (const child of sourceChildren) appendChild(child);
    const node = {
      type: element.type,
      props,
      children,
      getBoundingClientRect() {
        return { left: 0, right: RECT_WIDTH, width: RECT_WIDTH, top: 0, bottom: 32, height: 32 };
      },
      focus() { this.focused = true; },
    };
    if (props.ref && typeof props.ref === 'object') props.ref.current = node;
    return node;
  }

  function flushEffects() {
    let passes = 0;
    while (effectQueue.length > 0 && passes < 20) {
      passes += 1;
      const queue = effectQueue;
      effectQueue = [];
      for (const hook of queue) {
        if (typeof hook.cleanup === 'function') {
          try { hook.cleanup(); } catch { /* ignore */ }
          hook.cleanup = undefined;
        }
        const cleanup = hook.effect();
        if (typeof cleanup === 'function') hook.cleanup = cleanup;
      }
    }
  }

  function render(Component, props = {}) {
    rootSpec = { Component, props };
    let guard = 0;
    do {
      pending = false;
      effectQueue = [];
      seenPaths = new Set();
      const element = { type: Component, props, children: [] };
      rendered = renderHost(element, 'root');
      for (const [key, instance] of [...instances]) {
        if (seenPaths.has(key)) continue;
        cleanupInstance(instance);
        instances.delete(key);
      }
      flushEffects();
      guard += 1;
    } while (pending && guard < 20);
    return rendered;
  }

  function unmount() {
    for (const instance of instances.values()) cleanupInstance(instance);
    instances.clear();
    rendered = null;
    rootSpec = null;
  }

  return { React, render, unmount, instances };
}

function createEnvironment() {
  const doc = createDocument();
  const runtime = createHookRuntime();
  let spec;
  const window = {
    __ModuleLoader__: { load(value) { spec = value; } },
    addEventListener() {},
    removeEventListener() {},
    setInterval,
    clearInterval,
  };
  const sandbox = {
    window,
    document: doc.document,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Object,
    Array,
    Map,
    Set,
    WeakMap,
    JSON,
    Date,
    Math,
    String,
    Boolean,
    Number,
    RegExp,
    URL,
    URLSearchParams,
    Error,
  };
  vm.createContext(sandbox);
  vm.runInContext(read('client.js'), sandbox, { filename: 'client.js' });
  assert.equal(spec.id, 'dsh-plugin-better-experience');
  const require = (name) => name === 'react'
    ? runtime.React
    : { createPortal(node) { return node; } };
  const plugin = spec.factory(require);
  return { plugin, runtime, doc, document: doc.document, window, spec };
}

function setupPlugin(options = {}) {
  const env = createEnvironment();
  const { plugin, runtime, doc } = env;
  let current = {
    enableChime: true,
    enableTray: true,
    enableProjectTint: true,
    enableBadge: true,
    enableCtrlExplorer: true,
    enableSessionPrompt: true,
    enableEffortSlider: true,
    ...options.settings,
  };
  const subscribers = new Set();
  const scope = {
    getSnapshot: () => ({ status: 'ready', writable: true, value: { ...current } }),
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
  };
  const forms = { get(name) { assert.equal(name, 'better-experience'); return scope; } };
  const registrations = [];
  const cleanups = [];
  const modelDirectories = options.modelDirectories ?? null;
  const ctx = {
    inject(deps, callback) {
      let cleanup;
      if (deps.includes('configForms')) cleanup = callback({ configForms: forms });
      else if (deps.includes('modelDirectories') && modelDirectories) cleanup = callback({ modelDirectories });
      return { dispose() { if (typeof cleanup === 'function') cleanup(); } };
    },
    get(name) { return name === 'modelDirectories' ? modelDirectories : undefined; },
    effect(fn) {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
    slots: {
      inject(name, callback) { return callback(); },
      register(registration, component) {
        registrations.push({ registration, component });
        return { dispose() {} };
      },
    },
    uiSession: { sessionStatus: { readingReady: { getSnapshot: () => true }, mark() {} } },
    uiWorkspace: { openSession() {} },
    sessions: {
      list: {},
      subagentAddress: options.subagentAddress ?? (() => undefined),
    },
  };
  plugin.apply(ctx);
  return {
    ...env,
    plugin,
    registrations,
    subscribers,
    cleanups,
    doc,
    runtime,
    emitSettings(patch) {
      current = { ...current, ...patch };
      for (const fn of [...subscribers]) fn();
    },
    slot() {
      return registrations.find(({ registration }) =>
        registration.name === 'conversation.input.model.options' && registration.id === 'better-experience-effort-slider');
    },
    render(sessionId = 's1', extraProps = {}) {
      const slot = this.slot();
      assert.ok(slot, 'effort slider slot was registered');
      return runtime.render(slot.component, { sessionId, ...extraProps });
    },
    cleanup() {
      for (const cleanup of cleanups.splice(0)) {
        try { cleanup(); } catch { /* ignore */ }
      }
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function createDirectory(initial, options = {}) {
  let snapshot = {
    current: null,
    routable: true,
    groups: [],
    failures: [],
    status: 'idle',
    pending: null,
    error: null,
    ...initial,
  };
  const listeners = new Set();
  const calls = { load: 0, select: [] };
  const update = (patch) => {
    snapshot = { ...snapshot, ...patch };
    for (const fn of [...listeners]) fn();
  };
  const store = {
    getSnapshot: () => snapshot,
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
  const directory = {
    store,
    load() {
      calls.load += 1;
      if (options.load) return options.load({ get: () => snapshot, update, calls });
      update({ status: 'loading' });
      return Promise.resolve(snapshot);
    },
    select(selection) {
      calls.select.push(selection);
      if (options.select) return options.select(selection, { get: () => snapshot, update, calls });
      update({ status: 'selecting', pending: selection, error: null });
      return Promise.resolve({ ok: true, value: undefined });
    },
  };
  return { directory, calls, getSnapshot: () => snapshot, update };
}

function standardModel(overrides = {}) {
  return {
    id: 'm1',
    name: 'Model One',
    reasoning: {
      defaultEffort: 'low',
      efforts: [
        { id: 'off', name: 'Off' },
        { id: 'low', name: 'Low' },
        { id: 'medium', name: 'Medium' },
        { id: 'high', name: 'High' },
        { id: 'xhigh', name: 'Extra High' },
        { id: 'max', name: 'Max' },
      ],
    },
    ...overrides,
  };
}

function standardGroups(provider = 'custom', model = standardModel()) {
  return [{ id: provider, name: provider, models: [model] }];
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

function effortRoot(tree) {
  return collect(tree, (node) => node.props && Object.hasOwn(node.props, 'data-better-experience-effort-menu'))[0];
}

function effortSlider(tree) {
  return collect(tree, (node) => node.props?.role === 'slider')[0];
}

function effortTicks(tree) {
  return collect(tree, (node) => node.props?.className === 'dsh-be-effort-tick');
}

function effortLabel(tree) {
  const node = collect(tree, (item) => item.props?.className === 'dsh-be-effort-value')[0];
  return node ? node.children.join('') : null;
}

function effortPart(tree, className) {
  return collect(tree, (item) => item.props?.className === className)[0];
}

function expectedFillClip(ratio) {
  return `inset(0 calc(100% - calc(12px + (100% - 24px) * ${ratio})) 0 0 round 999px)`;
}

function activeStarCount(tree) {
  return collect(tree, (item) => item.props?.className === 'dsh-be-effort-star' && item.props['data-active'] === 'true').length;
}

test('effort palette maps cosmic stops, falls back by position, and filters hidden off', () => {
  const { plugin } = createEnvironment();
  const { effort } = plugin;

  assert.equal(effort.effortColor('off'), '#8c9199');
  assert.equal(effort.effortColor('none'), '#8c9199');
  assert.equal(effort.effortColor(undefined), '#8c9199');
  assert.equal(effort.effortColor('low'), '#3b82f6');
  assert.equal(effort.effortColor('medium'), '#5b73ff');
  assert.equal(effort.effortColor('high'), '#7c3aed');
  assert.equal(effort.effortColor('xhigh'), '#8b2cf5');
  assert.equal(effort.effortColor('max'), '#8b2cf5');
  assert.equal(effort.effortColor('extra'), '#8b2cf5');

  const off = toPlain(effort.effortCosmic('off'));
  const low = toPlain(effort.effortCosmic('low'));
  const medium = toPlain(effort.effortCosmic('medium'));
  const high = toPlain(effort.effortCosmic('high'));
  const max = toPlain(effort.effortCosmic('max'));
  assert.deepEqual(off.gradient, ['#525866', '#6b7280', '#8c9199']);
  assert.deepEqual(low.gradient, ['#2563eb', '#3b82f6', '#60a5fa']);
  assert.deepEqual(medium.gradient, ['#3b6cf6', '#5b73ff', '#7a82ff']);
  assert.deepEqual(high.gradient, ['#3f4fc8', '#7c3aed', '#b76cff']);
  assert.deepEqual(max.gradient, ['#4c1d95', '#8b2cf5', '#d084ff']);
  assert.equal(off.text, '#8c9199');
  assert.equal(low.text, '#60a5fa');
  assert.equal(medium.text, '#6e9bff');
  assert.equal(high.text, '#8c8cff');
  assert.equal(max.text, '#a78bfa');
  assert.deepEqual(
    [off.starIntensity, low.starIntensity, medium.starIntensity, high.starIntensity, max.starIntensity],
    [0, 0.25, 0.45, 0.75, 1],
  );
  assert.ok(max.glowAlpha > high.glowAlpha && high.glowAlpha > medium.glowAlpha
    && medium.glowAlpha > low.glowAlpha && low.glowAlpha > off.glowAlpha);
  assert.deepEqual(toPlain(effort.effortCosmic('xhigh')).gradient, max.gradient);
  assert.deepEqual(toPlain(effort.effortCosmic('extra')).gradient, max.gradient);

  // Unknown ids map by relative list position and interpolate between stops.
  assert.equal(effort.effortColor('custom-first', 0, 2), '#8c9199');
  assert.equal(effort.effortColor('custom-last', 1, 2), '#8b2cf5');
  assert.equal(effort.effortColor('custom-mid', 1, 3), '#5b73ff');
  assert.equal(effort.effortColor('custom-quarter', 1, 5), '#3b82f6');
  assert.notEqual(effort.effortColor('custom-quarter', 1, 5), effort.effortColor('custom-last', 2, 5));
  const eighth = toPlain(effort.effortCosmic('custom-eighth', 1, 9));
  assert.equal(eighth.starIntensity, 0.125);
  assert.equal(eighth.glowAlpha, 0.06);
  assert.notEqual(eighth.gradient[0], off.gradient[0]);
  assert.notEqual(eighth.gradient[0], low.gradient[0]);
  assert.notEqual(eighth.gradient[2], low.gradient[2]);

  const reasoning = {
    defaultEffort: 'low',
    efforts: [
      { id: 'off', name: 'Off' },
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' },
    ],
  };
  const hidden = effort.buildEffortChoices(reasoning, 'deepseek-account');
  assert.deepEqual(toPlain(hidden.map((choice) => choice.effort)), ['low', 'high']);
  assert.deepEqual(toPlain(effort.buildEffortChoices(reasoning, 'deepseek-official').map((choice) => choice.effort)), ['low', 'high']);
  assert.deepEqual(toPlain(effort.buildEffortChoices(reasoning, 'custom').map((choice) => choice.effort)), ['off', 'low', 'high']);

  // off stays when it is the default, even for DeepSeek providers.
  const offDefault = effort.buildEffortChoices({ ...reasoning, defaultEffort: 'off' }, 'deepseek-account');
  assert.deepEqual(toPlain(offDefault.map((choice) => choice.effort)), ['off', 'low', 'high']);

  // Without defaultEffort, ModelSelect adds a provider-default row first.
  const noDefault = effort.buildEffortChoices({ efforts: reasoning.efforts }, 'deepseek-account');
  assert.deepEqual(toPlain(noDefault.map((choice) => choice.effort)), [undefined, 'low', 'high']);
  assert.equal(noDefault[0].label, '默认');
  assert.equal(noDefault[0].color, '#8c9199');
  assert.deepEqual(toPlain(effort.buildEffortChoices({ efforts: reasoning.efforts }, 'custom').map((choice) => choice.effort)), [undefined, 'off', 'low', 'high']);

  const standardChoices = effort.buildEffortChoices({
    defaultEffort: 'low',
    efforts: [
      { id: 'off', name: 'Off' },
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
      { id: 'max', name: 'Max' },
    ],
  }, 'custom');
  assert.deepEqual(toPlain(standardChoices.map((choice) => choice.color)), ['#8c9199', '#3b82f6', '#5b73ff', '#7c3aed', '#8b2cf5']);
  assert.deepEqual(toPlain(standardChoices.map((choice) => choice.cosmic.gradient)), [
    off.gradient, low.gradient, medium.gradient, high.gradient, max.gradient,
  ]);
  assert.deepEqual(toPlain(standardChoices.map((choice) => choice.shortLabel)), ['Off', 'Low', 'Med', 'High', 'Max']);
  assert.equal(effort.effortColorAtRatio(standardChoices, 0), '#8c9199');
  assert.equal(effort.effortColorAtRatio(standardChoices, 1), '#8b2cf5');
  assert.equal(toPlain(effort.effortCosmicAtRatio(standardChoices, 0.125)).starIntensity, 0.125);
  assert.equal(effort.effortColorAtRatio([
    { color: '#3b82f6' }, { color: '#10b981' }, { color: '#f59e0b' }, { color: '#d946ef' },
  ], 0.5), '#83ac46');
});

test('menu slider mounts in model options, loads idle directory, and locks while pending', async () => {
  const pendingSelects = [];
  const model = standardModel();
  const directoryControl = createDirectory({
    current: { provider: 'custom', model: 'm1', reasoningEffort: 'low' },
    groups: standardGroups('custom', model),
    status: 'idle',
  }, {
    load({ get, update }) {
      update({ status: 'ready' });
      return Promise.resolve(get());
    },
    select(selection, { get, update }) {
      const request = deferred();
      update({ status: 'selecting', pending: selection, error: null });
      pendingSelects.push({ selection, get, update, request });
      return request.promise;
    },
  });
  const modelDirectories = { directoryFor: (id) => { assert.equal(id, 's1'); return directoryControl.directory; } };
  const env = setupPlugin({ modelDirectories });

  assert.ok(env.doc.elements.get(env.plugin.effort.EFFORT_SLIDER_STYLE_ID));
  const slot = env.slot();
  assert.equal(slot.registration.name, 'conversation.input.model.options');
  assert.equal(slot.registration.id, 'better-experience-effort-slider');
  assert.equal(slot.registration.order, -10);
  assert.ok(slot.registration.order < 0, 'order -10 places the slider before agent-team (default 0)');
  assert.equal(env.registrations.some(({ registration }) =>
    registration.name === 'conversation.input.right' && registration.id === 'better-experience-effort-slider'), false,
  'the bottom-bar input.right slot is no longer registered');
  assert.equal(env.plugin.inject.includes('modelDirectories'), false, 'optional service must not block plugin activation');

  let tree = env.render('s1');
  assert.equal(directoryControl.calls.load, 1, 'idle directory is loaded proactively');
  let root = effortRoot(tree);
  let slider = effortSlider(tree);
  assert.ok(root, 'slider root rendered');
  assert.ok(slider, 'role=slider rendered');
  assert.equal(root.props.className, 'dsh-be-effort-menu');
  assert.equal(effortPart(tree, 'dsh-be-effort-title').children.join(''), '推理等级');
  assert.equal(slider.props['aria-valuemin'], 0);
  assert.equal(slider.props['aria-valuemax'], 5);
  assert.equal(slider.props['aria-valuenow'], 1);
  assert.equal(slider.props['aria-label'], '推理等级');
  assert.equal(slider.props['aria-valuetext'], '推理等级：Low');
  assert.equal(slider.props.title, '推理等级：Low（拖动或点击切换）');
  assert.equal(slider.props.tabIndex, 0);
  assert.equal(root.props['data-color'], '#3b82f6');
  assert.equal(root.props['data-text-color'], '#60a5fa');
  assert.equal(root.props['data-star-intensity'], '0.25');
  assert.equal(root.props['data-cosmic'], 'false');
  assert.equal(root.props.style['--dsh-be-effort-color'], '#3b82f6');
  assert.equal(root.props.style['--dsh-be-effort-text'], '#60a5fa');
  assert.equal(root.props.style['--dsh-be-effort-glow'], '#60a5fa');
  assert.equal(root.props.style['--dsh-be-effort-glow-alpha'], '0.12');
  assert.equal(root.props.style['--dsh-be-effort-star-intensity'], '0.25');
  assert.equal(root.props.style['--dsh-be-effort-g0'], '#2563eb');
  assert.equal(root.props.style['--dsh-be-effort-g1'], '#3b82f6');
  assert.equal(root.props.style['--dsh-be-effort-g2'], '#60a5fa');
  assert.equal(effortLabel(tree), 'Low');
  assert.equal(effortTicks(tree).length, 6);
  assert.equal(effortPart(tree, 'dsh-be-effort-fillLayer').props.style.clipPath, expectedFillClip('0.2'));
  assert.ok(effortPart(tree, 'dsh-be-effort-stars'), 'star layer is rendered');
  assert.equal(collect(tree, (node) => node.props?.className === 'dsh-be-effort-star').length, 22);
  assert.equal(activeStarCount(tree), 3, 'Low keeps only sparse faint stars');
  assert.equal(effortPart(tree, 'dsh-be-effort-thumb').props.style.left, 'calc(12px + (100% - 24px) * 0.2)');
  assert.equal(effortTicks(tree)[0].props.style.left, 'calc(12px + (100% - 24px) * 0)');
  assert.equal(effortTicks(tree)[5].props.style.left, 'calc(12px + (100% - 24px) * 1)');
  assert.equal(effortRoot(tree).props['data-dragging'], undefined);

  // Clicking a tick switches immediately through directory.select.
  const highTick = effortTicks(tree).find((node) => node.props['data-effort-index'] === 3);
  highTick.props.onClick({ stopPropagation() {} });
  tree = env.render('s1');
  assert.equal(directoryControl.calls.select.length, 1);
  assert.deepEqual(toPlain(directoryControl.calls.select[0]), { provider: 'custom', model: 'm1', reasoningEffort: 'high' });
  root = effortRoot(tree);
  slider = effortSlider(tree);
  assert.equal(root.props['data-busy'], 'true');
  assert.equal(slider.props['aria-busy'], 'true');
  assert.equal(slider.props['aria-disabled'], 'true');
  assert.equal(slider.props['aria-valuenow'], 3, 'pending target is shown while saving');
  assert.equal(effortLabel(tree), 'High');
  assert.ok(collect(tree, (node) => node.props?.className === 'dsh-be-effort-spinner').length > 0, 'loading spinner exists');
  assert.equal(effortPart(tree, 'dsh-be-effort-fillLayer').props.style.clipPath, expectedFillClip('0.6'));
  assert.equal(effortPart(tree, 'dsh-be-effort-thumb').props.style.left, 'calc(12px + (100% - 24px) * 0.6)');
  assert.equal(root.props['data-color'], '#7c3aed');
  assert.equal(root.props['data-text-color'], '#8c8cff');
  assert.equal(root.props['data-star-intensity'], '0.75');
  assert.equal(root.props.style['--dsh-be-effort-g0'], '#3f4fc8');
  assert.equal(root.props.style['--dsh-be-effort-g1'], '#7c3aed');
  assert.equal(root.props.style['--dsh-be-effort-g2'], '#b76cff');
  assert.equal(activeStarCount(tree), 13, 'High lights more than half of the star field');

  // A concurrent click during pending is ignored.
  const maxTick = effortTicks(tree).find((node) => node.props['data-effort-index'] === 5);
  maxTick.props.onClick({ stopPropagation() {} });
  assert.equal(directoryControl.calls.select.length, 1, 'pending selection blocks duplicate submits');

  pendingSelects[0].update({
    status: 'ready',
    pending: null,
    current: { provider: 'custom', model: 'm1', reasoningEffort: 'high' },
  });
  pendingSelects[0].request.resolve({ ok: true, value: undefined });
  await Promise.resolve();
  await Promise.resolve();
  tree = env.render('s1');
  slider = effortSlider(tree);
  assert.equal(slider.props['aria-valuenow'], 3);
  assert.equal(slider.props['aria-busy'], undefined);
  assert.equal(effortLabel(tree), 'High');

  // Left/right arrow keys step one level and submit the new effort.
  slider.props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} });
  tree = env.render('s1');
  assert.deepEqual(toPlain(directoryControl.calls.select[1]), { provider: 'custom', model: 'm1', reasoningEffort: 'medium' });
  pendingSelects[1].update({
    status: 'ready',
    pending: null,
    current: { provider: 'custom', model: 'm1', reasoningEffort: 'medium' },
  });
  pendingSelects[1].request.resolve({ ok: true, value: undefined });
  await Promise.resolve();
  await Promise.resolve();
  tree = env.render('s1');
  assert.equal(effortSlider(tree).props['aria-valuenow'], 2);
  assert.equal(effortRoot(tree).props['data-color'], '#5b73ff');
  assert.equal(effortRoot(tree).props['data-star-intensity'], '0.45');
  assert.equal(activeStarCount(tree), 5, 'Medium lights 3-5 stars');
  env.runtime.unmount();
});

test('continuous drag interpolates position and color, then snaps to a level and submits once', async () => {
  const pendingSelects = [];
  const model = standardModel({
    reasoning: {
      defaultEffort: 'low',
      efforts: [
        { id: 'off', name: 'Off' },
        { id: 'low', name: 'Low' },
        { id: 'medium', name: 'Medium' },
        { id: 'high', name: 'High' },
        { id: 'max', name: 'Max' },
      ],
    },
  });
  const directoryControl = createDirectory({
    current: { provider: 'deepseek-account', model: 'm1', reasoningEffort: 'low' },
    groups: standardGroups('deepseek-account', model),
    status: 'ready',
  }, {
    load({ get }) { return Promise.resolve(get()); },
    select(selection, { get, update }) {
      const request = deferred();
      update({ status: 'selecting', pending: selection, error: null });
      pendingSelects.push({ selection, request, update, get });
      return request.promise;
    },
  });
  const env = setupPlugin({ modelDirectories: { directoryFor: () => directoryControl.directory } });
  let tree = env.render('s1');
  let root = effortRoot(tree);
  let slider = effortSlider(tree);
  assert.equal(effortTicks(tree).length, 4, 'deepseek-account hides off when default is low');
  assert.equal(effortLabel(tree), 'Low');
  assert.equal(root.props['data-color'], '#3b82f6');
  assert.equal(root.props['data-star-intensity'], '0.25');
  assert.equal(effortPart(tree, 'dsh-be-effort-fillLayer').props.style.clipPath, expectedFillClip('0'));
  assert.equal(effortPart(tree, 'dsh-be-effort-thumb').props.style.left, 'calc(12px + (100% - 24px) * 0)');

  // Movements under 3px stay a click, not a continuous drag.
  slider.props.onPointerDown({ button: 0, pointerId: 7, clientX: clientXForRatio(0), currentTarget: slider });
  slider.props.onPointerMove({ pointerId: 7, clientX: clientXForRatio(0) + 2 });
  tree = env.render('s1');
  assert.equal(effortRoot(tree).props['data-dragging'], undefined);
  assert.equal(effortPart(tree, 'dsh-be-effort-thumb').props.style.left, 'calc(12px + (100% - 24px) * 0)');
  slider = effortSlider(tree);
  slider.props.onPointerCancel({ pointerId: 7, currentTarget: slider });
  tree = env.render('s1');

  // Dragging to ratio 0.5 keeps a continuous position/color, not an integer snap.
  slider = effortSlider(tree);
  slider.props.onPointerDown({ button: 0, pointerId: 8, clientX: clientXForRatio(0), currentTarget: slider });
  slider.props.onPointerMove({ pointerId: 8, clientX: clientXForRatio(0.5) });
  tree = env.render('s1');
  root = effortRoot(tree);
  slider = effortSlider(tree);
  assert.equal(root.props['data-dragging'], 'true');
  assert.equal(effortPart(tree, 'dsh-be-effort-thumb').props.style.left, 'calc(12px + (100% - 24px) * 0.5)');
  assert.equal(effortPart(tree, 'dsh-be-effort-fillLayer').props.style.clipPath, expectedFillClip('0.5'));
  assert.equal(root.props['data-color'], '#6c57f6', 'midpoint between Medium and High cosmic palettes');
  assert.notEqual(root.props['data-color'], '#5b73ff');
  assert.notEqual(root.props['data-color'], '#7c3aed');
  assert.equal(root.props.style['--dsh-be-effort-color'], '#6c57f6');
  assert.equal(root.props.style['--dsh-be-effort-g0'], '#3d5edf');
  assert.equal(root.props.style['--dsh-be-effort-g1'], '#6c57f6');
  assert.equal(root.props.style['--dsh-be-effort-g2'], '#9977ff');
  assert.equal(root.props.style['--dsh-be-effort-text'], '#7d94ff');
  assert.equal(root.props.style['--dsh-be-effort-glow-alpha'], '0.56');
  assert.equal(root.props['data-star-intensity'], '0.6');
  assert.equal(activeStarCount(tree), 8, 'mid-drag star activation follows the interpolated intensity');
  assert.equal(effortLabel(tree), 'High', 'nearest preview name jumps by Math.round');
  assert.equal(slider.props['aria-valuenow'], 2);
  assert.equal(slider.props['aria-valuetext'], '推理等级：High');
  assert.deepEqual(toPlain(effortTicks(tree).map((node) => node.props['data-passed'])), ['true', 'true', 'false', 'false']);
  assert.equal(directoryControl.calls.select.length, 0, 'dragging does not submit before release');

  // Releasing magnetically snaps to the nearest stop and submits once.
  slider.props.onPointerUp({ pointerId: 8, clientX: clientXForRatio(0.5), currentTarget: slider });
  tree = env.render('s1');
  assert.equal(directoryControl.calls.select.length, 1);
  assert.deepEqual(toPlain(directoryControl.calls.select[0]), {
    provider: 'deepseek-account', model: 'm1', reasoningEffort: 'high',
  });
  root = effortRoot(tree);
  assert.equal(root.props['data-dragging'], undefined);
  assert.equal(effortPart(tree, 'dsh-be-effort-thumb').props.style.left, 'calc(12px + (100% - 24px) * 0.6666666666666666)');
  assert.equal(effortPart(tree, 'dsh-be-effort-fillLayer').props.style.clipPath, expectedFillClip('0.6666666666666666'));
  assert.equal(root.props['data-color'], '#7c3aed');
  assert.equal(root.props['data-star-intensity'], '0.75');
  assert.equal(effortLabel(tree), 'High');
  const trailingTick = effortTicks(tree).find((node) => node.props['data-effort-index'] === 2);
  trailingTick.props.onClick({ stopPropagation() {} });
  assert.equal(directoryControl.calls.select.length, 1, 'trailing click after pointerup is deduplicated');

  pendingSelects[0].update({ status: 'ready', pending: null, current: { provider: 'deepseek-account', model: 'm1', reasoningEffort: 'high' } });
  pendingSelects[0].request.resolve({ ok: true, value: undefined });
  await Promise.resolve();
  await Promise.resolve();
  tree = env.render('s1');
  assert.equal(effortRoot(tree).props['data-color'], '#7c3aed');
  assert.equal(effortRoot(tree).props['data-star-intensity'], '0.75');
  assert.equal(effortLabel(tree), 'High');

  // A single click without dragging smoothly targets the nearest stop and submits once.
  slider = effortSlider(tree);
  slider.props.onPointerDown({ button: 0, pointerId: 9, clientX: clientXForRatio(0.95), currentTarget: slider });
  slider.props.onPointerUp({ pointerId: 9, clientX: clientXForRatio(0.95), currentTarget: slider });
  tree = env.render('s1');
  assert.equal(effortRoot(tree).props['data-color'], '#8b2cf5');
  assert.equal(effortRoot(tree).props['data-star-intensity'], '1');
  assert.equal(effortRoot(tree).props['data-cosmic'], 'true');
  assert.ok(effortRoot(tree).props.className.includes('is-cosmic'), 'Max enables the cosmic frame');
  assert.equal(activeStarCount(tree), 22);
  assert.equal(directoryControl.calls.select.length, 2);
  assert.deepEqual(toPlain(directoryControl.calls.select[1]), {
    provider: 'deepseek-account', model: 'm1', reasoningEffort: 'max',
  });
  slider = effortSlider(tree);
  slider.props.onClick({ clientX: clientXForRatio(0.95), currentTarget: slider, stopPropagation() {} });
  assert.equal(directoryControl.calls.select.length, 2, 'click trailing pointerup does not double-submit');
  env.runtime.unmount();
});

test('cosmic star layer renders 22 deterministic stars and activates by intensity', () => {
  const directoryControl = createDirectory({
    current: { provider: 'custom', model: 'm1', reasoningEffort: 'off' },
    groups: standardGroups('custom', standardModel()),
    status: 'ready',
  });
  const env = setupPlugin({ modelDirectories: { directoryFor: () => directoryControl.directory } });
  const renderFor = (effortId) => {
    directoryControl.update({ current: { provider: 'custom', model: 'm1', reasoningEffort: effortId } });
    return env.render('s1');
  };

  let tree = renderFor('off');
  let root = effortRoot(tree);
  assert.equal(root.props['data-star-intensity'], '0');
  assert.equal(root.props['data-cosmic'], 'false');
  const container = effortPart(tree, 'dsh-be-effort-stars');
  assert.ok(container, 'stars container is rendered in the fill layer');
  const stars = collect(container, (node) => node.props?.className === 'dsh-be-effort-star');
  assert.equal(collect(tree, (node) => node.props?.className === 'dsh-be-effort-meteor').length, 0, 'extra large meteor star is removed');
  assert.equal(stars.length, 22, '20-24 deterministic stars are pre-rendered');
  assert.equal(activeStarCount(tree), 0, 'Off has zero active stars');
  const sizes = new Set(stars.map((star) => star.props.style.width));
  assert.deepEqual([...sizes].sort(), ['1.5px', '2.5px', '3.5px'], 'small, medium and bright star sizes exist');
  for (const star of stars) {
    const x = Number.parseFloat(star.props.style.left);
    const y = Number.parseFloat(star.props.style.top);
    const threshold = Number(star.props['data-threshold']);
    const duration = Number.parseFloat(star.props.style['--dsh-be-star-duration']);
    const delay = Number.parseFloat(star.props.style['--dsh-be-star-delay']);
    assert.ok(x >= 4 && x <= 96, 'star x stays in 4%-96%');
    assert.ok(y >= 14 && y <= 86, 'star y stays in 14%-86%');
    assert.ok(threshold >= 0.12 && threshold <= 0.95, 'star threshold stays in range');
    assert.ok(duration >= 1.8 && duration <= 3.6, 'star duration stays in 1.8s-3.6s');
    assert.ok(delay < 0, 'negative delay offsets each twinkle cycle');
    assert.equal(Number(star.props.style.opacity), 0);
  }

  tree = renderFor('low');
  assert.equal(activeStarCount(tree), 3, 'Low has sparse faint stars');
  tree = renderFor('medium');
  const mediumStars = activeStarCount(tree);
  assert.equal(mediumStars, 5, 'Medium has 3-5 active stars');
  tree = renderFor('high');
  const highStars = activeStarCount(tree);
  assert.ok(highStars >= 10 && highStars <= 14, 'High lights about half or more of the field');
  assert.equal(effortRoot(tree).props['data-cosmic'], 'false', 'High stays below the 0.85 frame threshold');
  tree = renderFor('max');
  const maxStars = activeStarCount(tree);
  assert.ok(maxStars >= 18 && maxStars <= 22, 'Max keeps the dense star field');
  assert.ok(maxStars > mediumStars);
  root = effortRoot(tree);
  assert.equal(root.props['data-cosmic'], 'true');
  assert.ok(root.props.className.includes('is-cosmic'), 'Max adds the purple ambient frame');
  for (const star of collect(tree, (node) => node.props?.className === 'dsh-be-effort-star')) {
    assert.equal(star.props['data-active'], 'true');
    assert.ok(Number(star.props.style.opacity) > 0);
  }
  env.runtime.unmount();
});

test('failed selection restores the real level, uses reportFailure, and keeps the defaultEffort boundary', async () => {
  const model = standardModel({
    reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
  });
  const requests = [];
  const reported = [];
  const directoryControl = createDirectory({
    current: { provider: 'custom', model: 'm1' },
    groups: standardGroups('custom', model),
    status: 'ready',
  }, {
    load({ get }) { return Promise.resolve(get()); },
    select(selection, { get, update }) {
      const request = deferred();
      update({ status: 'selecting', pending: selection, error: null });
      requests.push({ selection, get, update, request });
      return request.promise;
    },
  });
  const env = setupPlugin({
    modelDirectories: { directoryFor: () => directoryControl.directory },
  });
  const reportFailure = (message) => { reported.push(message); };
  let tree = env.render('s1', { reportFailure });
  assert.equal(directoryControl.calls.load, 0, 'ready directory is not reloaded');
  assert.equal(effortTicks(tree).length, 3, 'provider-default plus two efforts');
  assert.equal(effortLabel(tree), '默认');
  assert.equal(effortSlider(tree).props['aria-valuenow'], 0);
  assert.equal(effortPart(tree, 'dsh-be-effort-fillLayer').props.style.clipPath, expectedFillClip('0'));
  assert.equal(effortPart(tree, 'dsh-be-effort-thumb').props.style.left, 'calc(12px + (100% - 24px) * 0)');

  // Choosing high submits reasoningEffort; then failure restores Default.
  let high = effortTicks(tree).find((node) => node.props['data-effort-index'] === 2);
  high.props.onClick({ stopPropagation() {} });
  tree = env.render('s1', { reportFailure });
  assert.deepEqual(toPlain(directoryControl.calls.select[0]), { provider: 'custom', model: 'm1', reasoningEffort: 'high' });
  requests[0].update({ status: 'error', pending: null, error: 'internal: denied' });
  requests[0].request.resolve({ ok: false, error: { code: 'internal', message: 'denied' } });
  await Promise.resolve();
  await Promise.resolve();
  tree = env.render('s1', { reportFailure });
  assert.equal(effortSlider(tree).props['aria-valuenow'], 0, 'failed selection returns to the real value');
  assert.equal(effortLabel(tree), '默认');
  assert.equal(reported.length, 1, 'failure uses the native menu reportFailure toast');
  assert.match(reported[0], /推理等级切换失败/);
  assert.match(reported[0], /denied/);
  assert.equal(collect(tree, (node) => node.props?.role === 'alert').length, 0, 'no inline notice when reportFailure is available');

  // Selecting provider-default omits the reasoningEffort key entirely.
  const low = effortTicks(tree).find((node) => node.props['data-effort-index'] === 1);
  low.props.onClick({ stopPropagation() {} });
  tree = env.render('s1', { reportFailure });
  assert.deepEqual(toPlain(directoryControl.calls.select[1]), { provider: 'custom', model: 'm1', reasoningEffort: 'low' });
  requests[1].update({ status: 'ready', pending: null, current: { provider: 'custom', model: 'm1', reasoningEffort: 'low' } });
  requests[1].request.resolve({ ok: true, value: undefined });
  await Promise.resolve();
  await Promise.resolve();
  tree = env.render('s1', { reportFailure });
  const defaultTick = effortTicks(tree).find((node) => node.props['data-effort-index'] === 0);
  defaultTick.props.onClick({ stopPropagation() {} });
  const latest = directoryControl.calls.select.at(-1);
  assert.equal(Object.hasOwn(latest, 'reasoningEffort'), false);
  assert.deepEqual(toPlain(latest), { provider: 'custom', model: 'm1' });
  requests[2].update({ status: 'ready', pending: null, current: { provider: 'custom', model: 'm1' } });
  requests[2].request.resolve({ ok: true, value: undefined });
  await Promise.resolve();
  await Promise.resolve();

  // Without reportFailure the fallback inline notice is shown inside the menu flow.
  tree = env.render('s1');
  high = effortTicks(tree).find((node) => node.props['data-effort-index'] === 2);
  high.props.onClick({ stopPropagation() {} });
  requests[3].update({ status: 'error', pending: null, error: 'internal: fallback' });
  requests[3].request.resolve({ ok: false, error: { code: 'internal', message: 'fallback boom' } });
  await Promise.resolve();
  await Promise.resolve();
  tree = env.render('s1');
  const alert = collect(tree, (node) => node.props?.role === 'alert')[0];
  assert.ok(alert, 'fallback inline notice is rendered without reportFailure');
  assert.match(alert.props.title, /fallback boom/);
  env.runtime.unmount();
});

test('props.locked disables pointer, click and keyboard interactions until unlocked', () => {
  const directoryControl = createDirectory({
    current: { provider: 'custom', model: 'm1', reasoningEffort: 'low' },
    groups: standardGroups('custom', standardModel()),
    status: 'ready',
  });
  const env = setupPlugin({ modelDirectories: { directoryFor: () => directoryControl.directory } });
  let tree = env.render('s1', { locked: true });
  let root = effortRoot(tree);
  let slider = effortSlider(tree);
  assert.equal(root.props['data-locked'], 'true');
  assert.equal(slider.props['aria-disabled'], 'true');
  const highTick = effortTicks(tree).find((node) => node.props['data-effort-index'] === 3);
  highTick.props.onClick({ stopPropagation() {} });
  slider.props.onKeyDown({ key: 'ArrowRight', preventDefault() {} });
  slider.props.onPointerDown({ button: 0, pointerId: 3, clientX: clientXForRatio(0.6), currentTarget: slider });
  slider.props.onPointerUp({ pointerId: 3, clientX: clientXForRatio(0.6), currentTarget: slider });
  assert.equal(directoryControl.calls.select.length, 0, 'locked menu refuses every interaction');

  tree = env.render('s1', { locked: false });
  slider = effortSlider(tree);
  slider.props.onKeyDown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(directoryControl.calls.select.length, 1, 'unlocked menu resumes interaction');
  env.runtime.unmount();
});

test('slider hides for models without reasoning and for unselectable sessions', () => {
  const plain = standardModel({ id: 'plain', reasoning: undefined });
  const directoryControl = createDirectory({
    current: { provider: 'custom', model: 'plain' },
    groups: standardGroups('custom', plain),
    status: 'ready',
  });
  const env = setupPlugin({ modelDirectories: { directoryFor: () => directoryControl.directory } });
  assert.equal(effortRoot(env.render('s1')), undefined, 'no reasoning means no slider');

  const reasoningDirectory = createDirectory({
    current: { provider: 'custom', model: 'm1', reasoningEffort: 'low' },
    groups: standardGroups('custom', standardModel()),
    status: 'ready',
  });
  const hiddenEnv = setupPlugin({
    modelDirectories: { directoryFor: () => reasoningDirectory.directory },
    subagentAddress: () => ({ parentSessionId: 'p1', childSessionId: 's1', mode: 'external' }),
  });
  assert.equal(effortRoot(hiddenEnv.render('s1')), undefined, 'unselectable sessions hide the slider');
  env.runtime.unmount();
  hiddenEnv.runtime.unmount();
});

test('enableEffortSlider mounts/unmounts the menu block live and cleans style up on unload', () => {
  const directoryControl = createDirectory({
    current: { provider: 'custom', model: 'm1', reasoningEffort: 'low' },
    groups: standardGroups('custom', standardModel()),
    status: 'ready',
  });
  const env = setupPlugin({
    modelDirectories: { directoryFor: () => directoryControl.directory },
  });
  const styleId = env.plugin.effort.EFFORT_SLIDER_STYLE_ID;

  const style = env.doc.elements.get(styleId);
  assert.ok(style, 'effort style is mounted');
  for (const fragment of [
    '[data-model-menu]:has([data-better-experience-effort-menu])',
    'width: min(284px, calc(100vw - 24px));',
    '> button[role="menuitem"][class*="_cell"]:not(:first-of-type):not(:has([data-provider-id])):not([data-model-menu-pane]):not(:has([data-model-menu-pane]))',
    'display: none !important;',
    '.dsh-be-effort-menu',
    'width: 100%; padding: 8px 10px 10px;',
    'font-size: 13px;',
    'font-size: 14px;',
    'width: 100%; height: 32px;',
    'height: 24px; margin-top: -12px;',
    'border-radius: 999px; overflow: hidden;',
    'background: color-mix(in srgb, var(--dsw-alias-label-tertiary, #8c9199) 26%, transparent);',
    'inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-label-primary, #fff) 10%, transparent)',
    '0 0 9px color-mix(in srgb, var(--dsh-be-effort-glow) calc(var(--dsh-be-effort-glow-alpha, 0) * 68%), transparent)',
    '.dsh-be-effort-fillLayer',
    'clip-path: inset(0 100% 0 0 round 999px);',
    'background: linear-gradient(90deg, var(--dsh-be-effort-g0, #525866), var(--dsh-be-effort-g1, #6b7280), var(--dsh-be-effort-g2, #8c9199));',
    '.dsh-be-effort-stars',
    '.dsh-be-effort-star',
    'box-shadow: 0 0 4px 1px rgba(255, 255, 255, .85), 0 0 10px 2px var(--dsh-be-effort-glow);',
    'animation-name: var(--dsh-be-star-anim, dsh-be-effort-star-twinkle-a);',
    'animation-timing-function: linear;',
    '.dsh-be-effort-menu.is-cosmic',
    'border-color: color-mix(in srgb, var(--dsh-be-effort-glow) 36%, transparent);',
    '.dsh-be-effort-tick[data-passed="true"] { display: none; }',
    'color-mix(in srgb, var(--dsw-alias-label-tertiary, #8c9199) 62%, transparent)',
    'width: 5px; height: 5px; margin: -2.5px 0 0 -2.5px;',
    'width: 28px; height: 28px; aspect-ratio: 1 / 1; margin: -14px 0 0 -14px;',
    'aspect-ratio: 1 / 1;',
    'background: #ffffff;',
    'box-shadow: 0 2px 6px rgba(0, 0, 0, .32), 0 0 0 .5px rgba(0, 0, 0, .1);',
    'transform: scale(1.05);',
    '180ms cubic-bezier(.22, 1, .36, 1)',
    'border: 2px solid color-mix(in srgb, var(--dsh-be-effort-color) 28%, transparent);',
    'border-top-color: var(--dsh-be-effort-color);',
    '.dsh-be-effort-value',
    '.dsh-be-effort-fill',
    '.dsh-be-effort-thumb',
    '.dsh-be-effort-spinner',
    '.dsh-be-effort-notice',
    '.dsh-be-effort-menu[data-dragging="true"]',
    '@keyframes dsh-be-effort-star-twinkle-a',
    '@keyframes dsh-be-effort-star-twinkle-b',
    '@keyframes dsh-be-effort-star-twinkle-c',
    '50% { transform: translate(-27px, -50%) scale(1); }',
    '50% { transform: translate(-38px, -50%) scale(1.12); }',
    '50% { transform: translate(-20px, -50%) scale(1.08); }',
    'transform: translate(-72px, -50%) scale(.58);',
    'transform: translate(-88px, -50%) scale(.64);',
  ]) assert.ok(style.textContent.includes(fragment), 'CSS contains ' + fragment);
  assert.equal(style.textContent.includes('.dsh-be-effort-meteor'), false, 'extra large meteor star CSS is removed');
  assert.equal(style.textContent.includes('@keyframes dsh-be-effort-meteor-drift'), false, 'extra large meteor animation is removed');
  assert.equal(style.textContent.includes('_triggerCaption'), false, 'native model trigger caption is no longer hidden');
  assert.equal(style.textContent.includes('data-composer-card'), false, 'no bottom-bar CSS remains');
  assert.equal(style.textContent.includes('.dsh-be-effort-label'), false, 'old bottom-bar label CSS removed');
  assert.ok(style.textContent.includes('linear-gradient(90deg, var(--dsh-be-effort-g0'), 'fill uses the 3-stop cosmic gradient');
  assert.equal(style.textContent.includes('@media (prefers-reduced-motion: reduce)'), false, 'effort motion is not disabled by the desktop reduce-motion preference');
  assert.ok(effortRoot(env.render('s1')), 'slider renders while enabled');

  // Live off: the menu marker disappears, so :has() restores menu width and native row.
  env.emitSettings({ enableEffortSlider: false });
  assert.ok(!style.removed, 'style remains for live re-enable');
  assert.equal(effortRoot(env.render('s1')), undefined, 'slider unmounts when disabled');

  // Unrelated switches cannot restore it; switching back on restores it live.
  env.emitSettings({ enableTray: false });
  assert.equal(effortRoot(env.render('s1')), undefined);
  env.emitSettings({ enableEffortSlider: true });
  assert.ok(effortRoot(env.render('s1')), 'slider returns when enabled again');

  // Teardown removes the style, settings subscription and slot listeners.
  env.cleanup();
  assert.ok(style.removed);
  assert.equal(env.doc.elements.get(styleId), undefined);
  assert.equal(env.subscribers.size, 0);
  env.runtime.unmount();
});

test('acknowledged effort survives stale host snapshots without masking pending or external selections', async () => {
  const model = standardModel();
  const baseline = { provider: 'custom', model: 'm1', reasoningEffort: 'max' };
  const selection = (effort) => ({ provider: 'custom', model: 'm1', reasoningEffort: effort });
  let snapshot = {
    current: { ...baseline }, retainedEffort: 'Max', routable: true,
    groups: standardGroups('custom', model), failures: [], status: 'ready', pending: null, error: null,
  };
  let projectedSnapshot = { lastUsed: { ...baseline }, next: { ...baseline } };
  const storeListeners = new Set();
  const rpcInputs = [];
  const store = {
    getSnapshot: () => snapshot,
    subscribe(fn) { storeListeners.add(fn); return () => storeListeners.delete(fn); },
    update(recipe) {
      const draft = { ...snapshot, current: snapshot.current && { ...snapshot.current } };
      const returned = recipe(draft);
      snapshot = returned && typeof returned === 'object' ? returned : draft;
      for (const fn of [...storeListeners]) fn();
    },
    set(next) { snapshot = next; for (const fn of [...storeListeners]) fn(); },
  };
  const directory = {
    store,
    projected: { getSnapshot: () => projectedSnapshot },
    async selectModel(choice) {
      rpcInputs.push(toPlain(choice));
      return { ok: true, value: { selected: { ...choice } } };
    },
    async select(choice) {
      this.store.update((draft) => { draft.status = 'selecting'; draft.pending = choice; draft.error = null; });
      const raw = await this.selectModel(choice); // production observer wraps this own method
      assert.equal(raw.ok, true);
      // DSH rc.1 refreshes from its stale projection even after accepting the RPC.
      const intended = { ...projectedSnapshot.next };
      this.store.set({
        ...this.store.getSnapshot(), status: 'ready', pending: null, error: null, current: intended,
        retainedEffort: intended.reasoningEffort === 'max' ? 'Max' : intended.reasoningEffort === 'low' ? 'Low' : 'High',
      });
      return { ok: true, value: undefined };
    },
  };
  const hostSync = () => {
    const intended = { ...projectedSnapshot.next };
    store.set({
      ...snapshot, status: 'ready', pending: null, error: null, current: intended,
      retainedEffort: intended.reasoningEffort === 'max' ? 'Max' : intended.reasoningEffort === 'low' ? 'Low' : 'High',
    });
  };
  const env = setupPlugin({ modelDirectories: { directoryFor: () => directory } });
  const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
  const clickTick = (tree, effort) => {
    const index = { Low: 1, High: 3, Max: 5 }[effort];
    const tick = effortTicks(tree).find((node) => node.props['data-effort-index'] === index);
    assert.ok(tick, 'tick exists for ' + effort);
    tick.props.onClick({ stopPropagation() {} });
  };
  let tree = env.render('s1');
  assert.equal(effortLabel(tree), 'Max');
  const viewSubscriptions = storeListeners.size;
  assert.equal(viewSubscriptions, 1, 'only the mounted slider subscribes before acknowledgement');

  // Native accept followed by its stale max snapshot lands in acknowledge().
  clickTick(tree, 'Low');
  await flush();
  assert.deepEqual(rpcInputs.at(-1), { provider: 'custom', model: 'm1', reasoningEffort: 'low' });
  assert.equal(snapshot.current.reasoningEffort, 'low');
  assert.equal(snapshot.retainedEffort, 'Low');
  assert.equal(snapshot.status, 'ready');
  assert.equal(snapshot.pending, null);
  assert.equal(storeListeners.size, viewSubscriptions + 1, 'one reconciliation listener for this directory');
  tree = env.render('s1');
  assert.equal(effortLabel(tree), 'Low');
  assert.equal(effortSlider(tree).props['aria-valuenow'], 1);

  // A late projection refresh from the host reverts the whole store to max.
  for (let i = 0; i < 3; i += 1) {
    hostSync();
    assert.equal(snapshot.current.reasoningEffort, 'low', 'confirmed value restored after stale host sync ' + i);
    assert.equal(snapshot.retainedEffort, 'Low');
  }
  assert.equal(storeListeners.size, viewSubscriptions + 1, 'reapplying the correction does not leak listeners');
  assert.equal(effortLabel(env.render('s1')), 'Low');

  // An in-flight external selection is never overwritten by the previous confirmation.
  store.update((draft) => { draft.status = 'selecting'; draft.pending = { ...baseline }; draft.current = { ...baseline }; draft.retainedEffort = 'Max'; });
  assert.equal(snapshot.pending.reasoningEffort, 'max');
  assert.equal(snapshot.current.reasoningEffort, 'max', 'pending host state is preserved');
  store.update((draft) => { draft.pending = null; draft.status = 'ready'; draft.current = { ...baseline }; draft.retainedEffort = 'Max'; });
  assert.equal(snapshot.pending, null);
  assert.equal(snapshot.current.reasoningEffort, 'max', 'external in-flight selection remains authoritative after it finishes');

  // Explicitly returning to the projection's baseline must release the guard.
  tree = env.render('s1');
  clickTick(tree, 'Max');
  await flush();
  assert.equal(snapshot.current.reasoningEffort, 'max');
  assert.equal(snapshot.retainedEffort, 'Max');
  assert.equal(storeListeners.size, viewSubscriptions, 'baseline selection needs and leaves no guard behind');
  hostSync();
  assert.equal(snapshot.current.reasoningEffort, 'max');

  // Once the real projection catches up, external changes become authoritative.
  clickTick(env.render('s1'), 'High');
  await flush();
  assert.equal(snapshot.current.reasoningEffort, 'high');
  assert.equal(storeListeners.size, viewSubscriptions + 1);
  projectedSnapshot = { lastUsed: { ...baseline }, next: selection('high') };
  hostSync();
  assert.equal(snapshot.current.reasoningEffort, 'high');
  assert.equal(storeListeners.size, viewSubscriptions, 'projection caught up: unsubscribe');
  projectedSnapshot = { lastUsed: selection('high'), next: selection('low') };
  hostSync();
  assert.equal(snapshot.current.reasoningEffort, 'low', 'external change after catch-up is not overridden');
  assert.equal(effortLabel(env.render('s1')), 'Low');
  env.runtime.unmount();
  env.cleanup();
});

test('settings card exposes reasoning-effort slider as the seventh live switch', () => {
  let spec;
  const window = { __ModuleLoader__: { load(value) { spec = value; } } };
  vm.runInNewContext(read('client.settings.js'), { window }, { filename: 'client.settings.js' });
  const { createSettings } = spec.factory(() => ({}));
  const h = (type, props, ...children) => ({ type, props: props || {}, children });
  const React = { createElement: h, useId: () => 'probe' };
  const state = {
    enableChime: true,
    enableTray: true,
    enableProjectTint: true,
    enableBadge: true,
    enableCtrlExplorer: true,
    enableSessionPrompt: true,
    enableEffortSlider: true,
    showGlobalTempEntry: true,
    askContextMode: 'recent',
    askModelMode: 'default',
    askProvider: '',
    askModel: '',
    showAskChip: true,
    chipPresentation: 'sidebar',
    enableSlash: true,
    slashPresentation: 'sidebar',
    showTempEntry: true,
    headerPresentation: 'sidebar',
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
  assert.deepEqual(
    switches.slice(0, 7).map((node) => node.props['aria-label']),
    ['提示音', '侧边完成会话置顶', '项目行着色', '任务栏徽标', 'Ctrl+点击打开资源管理器', '会话提示词', '思考档位滑块'],
  );
  const effortSwitch = switches.find((node) => node.props['aria-label'] === '思考档位滑块');
  assert.equal(effortSwitch.props.checked, true);
  assert.equal(effortSwitch.props.disabled, false);
  effortSwitch.props.onChange({ target: { checked: false } });
  assert.deepEqual(saved, [['enableEffortSlider', false]]);

  const defaults = new Config({});
  assert.equal(defaults.enableEffortSlider.get(), true);
  assert.equal(read('client.btw.js').includes('enableSessionPrompt: true, enableEffortSlider: true'), true);
  assert.equal(JSON.parse(read('package.json')).version, '3.4.0');
});
