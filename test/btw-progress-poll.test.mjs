import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'client.controllers.js'), 'utf8');
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(check, label) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await tick();
  }
  throw new Error('等待超时：' + label);
}

function loadFactory() {
  let spec;
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(value) { spec = value; } } },
    setTimeout, clearTimeout, setInterval, clearInterval, console, Promise, Object, Array, Map, Set, JSON, Date, Math, String, Number, Boolean, Error,
  });
  return spec.factory(() => ({})).createControllerFactory;
}

function createStore(initial) {
  const state = { ...initial };
  return { state, patch(fields) { Object.assign(state, fields); } };
}

const emptyTemp = () => ({
  phase: 'idle', sessionId: null, originId: null, cwd: null, messages: [], busy: false, error: null, seq: 0, progress: null,
  presentation: 'hidden', draft: '', selecting: false, selected: [], insertionError: '', insertionNotice: '', contextMode: 'none', modelChoice: 'default', transcript: '', width: 740, height: 640, x: null, y: null, pinned: false, geometryKey: '',
});

test('poll progress reaches the sidebar state and clears when the turn ends', async (t) => {
  const controllers = new Map();
  const createTempController = loadFactory();
  let progress = null;
  let resolveSend;
  const rpc = async (method, payload) => {
    if (method === 'open') return { sessionId: 'child-1', cwd: 'C:\\proj' };
    if (method === 'send') return new Promise((resolve) => { resolveSend = () => resolve({ output: '最终答案' }); });
    if (method === 'poll') return { lastSeq: payload.fromSeq, reasoningLastSeq: payload.fromReasoningSeq, text: '', liveReasoning: null, progress };
    if (method === 'close') return {};
    throw new Error('unexpected rpc ' + method);
  };
  const create = createTempController({
    createStore, emptyTemp, changedTemp() {}, controllers, focusTemp() {}, surfaceTemp() {}, reserveSurface() {}, removeTemp() {},
    prefs: { state: { tempContextMode: 'none', tempMove: false, tempModelMode: 'host', tempProvider: '', tempModel: '', tempRememberPosition: false } },
    catalog: { state: { providers: [] }, patch() {} },
    geometryKey: () => '', savedGeometry: () => ({}), getWindowPinned: () => false,
    modelValue: () => 'default', parseModel: () => ({ mode: 'default' }), resolveModelMode: () => 'host',
    completeContext: async () => '', prepareAllContext: async () => '', searchContext: async () => ({ excerpts: [], limited: false }),
    ctxRef: { current: { get: () => undefined } }, rpc, msg: (error) => error?.message || String(error), POLL_MS: 5,
    getSidebar: () => null, getComposerBridge: () => null, getOriginSnapshot: () => null, isUnloading: () => false,
    captureSidebarTab: () => null, retireSidebarTab() {}, hideSoleSidebarTab() {},
  });
  const controller = create('btw-1');
  controllers.set('btw-1', controller);
  t.after(() => { try { resolveSend?.(); void controller.closeTemp(); } catch { /* best effort */ } });
  controller.configure('C:\\proj', null, 'overlay');
  assert.equal(controller.store.state.phase, 'configuring');
  controller.beginTemp('你好');
  await until(() => controller.store.state.phase === 'active' && controller.store.state.busy, 'active and busy');

  progress = {
    startedAt: 1000, counts: [{ kind: 'commands', count: 1 }, { kind: 'read', count: 1 }],
    running: null, preparing: false, detail: '正在想下一步',
  };
  await until(() => controller.store.state.progress?.counts.length === 2, 'progress applied');
  assert.deepEqual(JSON.parse(JSON.stringify(controller.store.state.progress)), {
    startedAt: 1000, counts: [{ kind: 'commands', count: 1 }, { kind: 'read', count: 1 }], running: null, preparing: false, detail: '正在想下一步',
  });

  progress = { startedAt: 1000, counts: [{ kind: 'commands', count: 1 }, { kind: 'read', count: 1 }], running: 'commands', preparing: false, detail: 'ls -la' };
  await until(() => controller.store.state.progress?.running === 'commands', 'running tool applied');

  resolveSend();
  await until(() => controller.store.state.busy === false, 'turn finished');
  assert.equal(controller.store.state.progress, null, 'progress cleared when the turn ends');
  assert.equal(controller.store.state.messages.at(-1).text, '最终答案');
});
