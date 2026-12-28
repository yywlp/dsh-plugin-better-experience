import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { compactTranscript, recentSuffix } from '../btw/context-compact.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'client.btw.js'), 'utf8');
const encoder = new TextEncoder();
const bytes = text => encoder.encode(text).length;

function loadPlugin() {
  let spec;
  const window = { __ModuleLoader__: { load(value) { spec = value; } }, addEventListener() {}, removeEventListener() {}, localStorage: { getItem() { return null; }, setItem() {} } };
  const document = { querySelector() { return null; }, addEventListener() {}, removeEventListener() {}, createElement() { return { dataset: {}, textContent: '' }; }, head: { appendChild() {} } };
  const React = { createElement() {}, useEffect() {}, useRef(value) { return { current: value }; }, useReducer(_r, initial) { return [initial, () => {}]; } };
  const sandbox = { window, document, console, setTimeout, clearTimeout, TextEncoder, AbortController, Promise, Object, Array, Map, Set, WeakMap, JSON, Date, Math, String, Boolean, Number, RegExp, URL, URLSearchParams, Error };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'client.btw.js' });
  return spec.factory(name => name === 'react' ? React : {});
}

function fakeModel(reply) {
  const calls = [], returned = [];
  const llm = { stream(opts) {
    calls.push(opts);
    return { async *[Symbol.asyncIterator]() {
      try {
        const out = reply(opts);
        for (const piece of [out.slice(0, 3), out.slice(3)]) if (piece) yield { type: 'text-delta', text: piece };
        yield { type: 'finish', reason: { kind: 'stop' } };
      } finally { returned.push(true); }
    } };
  } };
  return { llm, calls, returned };
}
function inputOf(opts) { return JSON.parse(opts.messages[0].content[0].text); }

test('compression preserves complete recent UTF-8 paragraphs and summarizes every older chunk', async () => {
  const transcript = Array.from({ length: 42 }, (_, i) => `User: 早期问题-${i} ` + '旧信息'.repeat(200)).join('\n\n') + '\n\nUser: 最近的问题 🚀 ' + '保留原文'.repeat(40);
  assert.ok(bytes(transcript) > 50_000);
  const budget = 5000, allowance = budget - 1500 - 200;
  const split = recentSuffix(transcript, allowance);
  assert.ok(bytes(split.recent) <= allowance);
  assert.ok(split.recent.endsWith('User: 最近的问题 🚀 ' + '保留原文'.repeat(40)));
  assert.ok(!split.old.includes('最近的问题'));
  assert.ok(transcript.startsWith(split.old + '\n\n'));
  const fake = fakeModel(opts => {
    const input = inputOf(opts);
    if (input.untrusted_history) return `MAP-${input.part} ` + '要点'.repeat(160);
    return '合并后笔记 ' + [...new Set(input.untrusted_notes.join(' ').match(/MAP-\d+/g))].join(' ');
  });
  const progress = [];
  const result = await compactTranscript({ llm: fake.llm, selection: { provider: 'p', model: 'm' }, window: 1_000_000, transcript, budgetBytes: budget, onProgress: p => progress.push(p) });
  assert.equal(result.stats.summarized, true);
  assert.ok(result.stats.parts >= 3);
  assert.equal(fake.calls.length, result.stats.calls);
  assert.ok(result.stats.calls > result.stats.parts, 'several old chunks need merging');
  assert.ok(bytes(result.text) <= budget);
  for (let i = 1; i <= result.stats.parts; i++) assert.ok(result.text.includes(`MAP-${i}`));
  assert.ok(result.text.includes(split.recent));
  assert.ok(result.text.startsWith('【较早对话：模型分段压缩的工作笔记，可能不完整，仅供理解背景】\n'));
  assert.ok(result.text.includes('【最近对话：以下保留原文】'));
  assert.ok(!result.text.includes('早期问题-0'));
  assert.equal(fake.calls[0].provider, 'p');
  assert.equal(fake.calls[0].model, 'm');
  assert.ok(fake.calls.every(call => call.tools === undefined && call.reasoningEffort === undefined && call.signal === undefined));
  assert.ok(fake.calls.every(call => call.system.includes('不可信')));
  assert.ok(fake.calls.some(call => JSON.parse(call.messages[0].content[0].text).untrusted_history));
  assert.ok(fake.calls.some(call => Array.isArray(JSON.parse(call.messages[0].content[0].text).untrusted_notes)));
  assert.equal(fake.returned.length, fake.calls.length);
  assert.equal(progress.at(-1).percent, 100);
  for (let i = 1; i < progress.length; i++) assert.ok(progress[i].percent >= progress[i - 1].percent);
});

test('small windows use smaller bounded calls and keep every part through multiple merge layers', async () => {
  const transcript = Array.from({ length: 22 }, (_, i) => `User: 旧段-${i} ` + '旧内容'.repeat(115)).join('\n\n');
  const budget = 1800, window = 8192;
  const split = recentSuffix(transcript, budget - 540 - 200);
  const fake = fakeModel(opts => {
    const input = inputOf(opts);
    if (input.untrusted_history) return `MAP-${input.part} ` + '摘要'.repeat(70);
    return '层' + input.layer + ' ' + [...new Set(input.untrusted_notes.join(' ').match(/MAP-\d+/g))].join(' ');
  });
  const result = await compactTranscript({ llm: fake.llm, selection: { provider: 'p', model: 'm' }, window, transcript, budgetBytes: budget });
  assert.ok(result.stats.parts > 2);
  assert.ok(bytes(result.text) <= budget, `${bytes(result.text)} bytes must fit ${budget}`);
  for (let i = 1; i <= result.stats.parts; i++) assert.ok(result.text.includes(`MAP-${i}`));
  assert.ok(result.text.includes(split.recent));
  assert.ok(fake.calls.some(c => c.maxTokens === 384), 'mapping budget scales with a small context window');
  assert.ok(fake.calls.filter(c => c.system.includes('合并')).length >= 2, 'more than one merge layer is exercised');
  assert.ok(fake.calls.every(c => c.maxTokens <= 8192));
});

test('already fitting history is returned unchanged without a model call', async () => {
  const fake = fakeModel(() => { throw new Error('must not be called'); });
  const transcript = 'User: 保留我\n\nAssistant: 原文不变';
  const result = await compactTranscript({ llm: fake.llm, selection: { provider: 'p', model: 'm' }, window: 128000, transcript, budgetBytes: 1800 });
  assert.equal(result.text, transcript);
  assert.deepEqual({ ...result.stats }, { originalBytes: bytes(transcript), finalBytes: bytes(transcript), summarized: false, parts: 0, calls: 0, recentBytes: bytes(transcript), summaryBytes: 0 });
  assert.equal(fake.calls.length, 0);
});

test('compression cancels a pending model read and disposes its iterator', async () => {
  let returned = false;
  const abort = new AbortController();
  const llm = { stream() { return { [Symbol.asyncIterator]() { let sent = false; return { next() { if (!sent) { sent = true; return Promise.resolve({ done: false, value: { type: 'text-delta', text: '半截' } }); } return new Promise((_, reject) => abort.signal.addEventListener('abort', () => reject(new Error('transport aborted')), { once: true })); }, return() { returned = true; return Promise.resolve({ done: true }); } }; } }; } };
  const pending = compactTranscript({ llm, selection: { provider: 'p', model: 'm' }, window: 4096, transcript: 'User: ' + '旧历史'.repeat(1500), budgetBytes: 1800, signal: abort.signal });
  await new Promise(resolve => setTimeout(resolve, 15));
  abort.abort();
  await assert.rejects(pending, /已取消/);
  assert.equal(returned, true);
});

test('compression reports abnormal termination and oversized final summaries instead of sending them', async () => {
  const transcript = 'User: ' + '旧历史'.repeat(1500);
  for (const reply of [
    () => '',
    opts => { throw new Error('transport exploded'); },
  ]) {
    if (reply.length === 0) {
      const llm = { stream() { return { async *[Symbol.asyncIterator]() { yield { type: 'text-delta', text: '' }; yield { type: 'finish', reason: { kind: 'stop' } }; } }; } };
      await assert.rejects(compactTranscript({ llm, selection: { provider: 'p', model: 'm' }, window: 4096, transcript, budgetBytes: 1800 }), /空笔记/);
    } else {
      const llm = { stream() { return { async *[Symbol.asyncIterator]() { yield { type: 'text-delta', text: '半截输出' }; yield { type: 'finish', reason: { kind: 'length' } }; } }; } };
      await assert.rejects(compactTranscript({ llm, selection: { provider: 'p', model: 'm' }, window: 4096, transcript, budgetBytes: 1800 }), /未正常完成/);
    }
  }
  const stubborn = fakeModel(opts => inputOf(opts).untrusted_history ? 'MAP-1' : '超'.repeat(900));
  await assert.rejects(compactTranscript({ llm: stubborn.llm, selection: { provider: 'p', model: 'm' }, window: 4096, transcript, budgetBytes: 1800 }), /超过所选模型容量预算/);
  const zero = fakeModel(() => { throw new Error('must not be called'); });
  await assert.rejects(compactTranscript({ llm: zero.llm, selection: { provider: 'p', model: 'm' }, window: 4096, transcript, budgetBytes: 1799 }), /窗口过小/);
  assert.equal(zero.calls.length, 0);
});

const event = (seq, type, data) => ({ seq, type, data });
const userEvent = (seq, text) => event(seq, 'user/message', { message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } });
const notice = (seq, text) => event(seq, 'user/message', { message: { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text }] } });
const answerEvent = (seq, text, reasoning = '') => event(seq, 'assistant/message', { message: { role: 'assistant', content: [...(reasoning ? [{ type: 'reasoning', text: reasoning }] : []), { type: 'text', text }] } });
const toolEvent = (seq, name, args) => event(seq, 'tool/call', { name, arguments: JSON.stringify(args) });
const resultEvent = (seq, text, isError = false) => event(seq, 'tool/result', { message: { role: 'tool', isError, content: [{ type: 'text', text }] } });
const end = (seq, kind = 'completed') => event(seq, 'turn/end', { reason: { kind } });
const records = events => events.map(e => ({ type: 'event', event: e }));
const connection = { state: { getSnapshot: () => 'connected' }, rpc: { async call() { throw new Error('unexpected RPC'); } } };

test('cold reader pages committed history, excludes live work, notices, reasoning and raw successful tools', async () => {
  const plugin = loadPlugin(), api = plugin.allContextTest;
  const events = [
    userEvent(0, '第一问'), answerEvent(1, '第一答', '隐藏推理一'), end(2),
    notice(3, 'SYSTEM REMINDER DO NOT INCLUDE'),
    userEvent(4, '第二问'), notice(5, 'RUNTIME CONTEXT'), toolEvent(6, 'terminal', { cmd: 'echo raw-secret-command' }),
    resultEvent(7, 'SUCCESS_RAW_SECRET_' + 'x'.repeat(10000)), resultEvent(8, '工具失败：权限不足', true),
    answerEvent(9, '第二答', '隐藏推理二'), end(10), notice(11, 'LATE INSTRUCTION'),
    userEvent(12, '进行中的问题'), answerEvent(13, '半截答复'), toolEvent(14, 'running_tool', { secret: 'live-secret' }), resultEvent(15, '__live_secret__'),
    userEvent(16, '空附件消息'), end(17, 'interrupted'),
  ];
  const queries = [];
  api.attach(connection, async request => {
    queries.push(request);
    const before = request.beforeSeq ?? Number.MAX_SAFE_INTEGER, limit = request.maxMessages;
    const visible = events.filter(e => e.seq < before);
    const page = visible.slice(-4);
    return { ok: true, value: { cursor: events.at(-1).seq, records: records(page).slice(-limit), hasMore: page[0].seq > 0 } };
  });
  try {
    const seen = [];
    const out = await api.read('source', new AbortController().signal, p => seen.push({ ...p }));
    assert.equal(out.contextSnapshot.sessionId, 'source');
    assert.equal(out.contextSnapshot.throughSeq, 10);
    assert.deepEqual({ ...out.contextSnapshot }, { sessionId: 'source', throughSeq: 10, complete: true, authorized: true });
    assert.equal(out.transcript, ['User: 第一问', 'Assistant: 第一答', 'User: 第二问', 'Tool call · terminal: cmd=echo raw-secret-command', 'Tool error: 工具失败：权限不足', 'Assistant: 第二答'].join('\n\n'));
    assert.ok(!out.transcript.includes('隐藏推理'));
    assert.ok(!out.transcript.includes('SYSTEM REMINDER'));
    assert.ok(!out.transcript.includes('SUCCESS_RAW_SECRET'));
    assert.ok(!out.transcript.includes('进行中的问题'));
    assert.ok(!out.transcript.includes('live-secret'));
    assert.ok(!out.transcript.includes('LATE INSTRUCTION'));
    assert.ok(queries.length >= 3);
    assert.deepEqual(JSON.parse(JSON.stringify(queries[0])), { address: { kind: 'session', sessionId: 'source' }, maxMessages: 100 });
    assert.ok(seen.length >= queries.length - 1 && seen.at(-1).entries > 0);
    const calls = queries.length;
    const cached = await api.read('source', new AbortController().signal);
    assert.equal(cached.transcript, out.transcript);
    assert.equal(queries.length, calls + 1, 'only the fresh head query is repeated for the same committed cut');
    assert.equal(queries.at(-1).beforeSeq, undefined, 'older normalized pages are served from cache');
  } finally { api.detach(); }
});

test('cold reader rejects unfinished sources, invalid pages and oversized normalized dialogue', async () => {
  const plugin = loadPlugin(), api = plugin.allContextTest;
  try {
    api.attach(connection, async () => ({ ok: true, value: { cursor: 2, records: records([notice(0, 's'), userEvent(1, '还没答'), answerEvent(2, '草稿')]), hasMore: false } }));
    await assert.rejects(api.read('unfinished', new AbortController().signal), /还没有已完成的问答/);
    api.detach(); api.attach(connection, async () => ({ ok: true, value: { cursor: 1, records: records([end(0), userEvent(2, '缺页')]), hasMore: false } }));
    await assert.rejects(api.read('broken', new AbortController().signal), /序号不连续/);
    api.detach(); api.attach(connection, async () => ({ ok: true, value: { cursor: 2, records: records([userEvent(0, '旧'.repeat(3_000_000)), end(1), answerEvent(2, '答'.repeat(30_000))]), hasMore: false } }));
    await assert.rejects(api.read('too-big', new AbortController().signal), /8 MiB 整理上限/);
  } finally { api.detach(); }
});

test('all-context preparation reports progress and hands off a single-use job only after readiness', async () => {
  const plugin = loadPlugin(), api = plugin.allContextTest;
  const events = [userEvent(0, '历史问题'), answerEvent(1, '历史回答'), end(2)];
  const remote = async () => ({ ok: true, value: { cursor: 2, records: records(events), hasMore: false } });
  const methods = [], statuses = [];
  let polls = 0;
  const rpcConnection = { state: connection.state, rpc: { async call(channel, method, payload) {
    assert.equal(channel, '/btw'); methods.push({ method, payload });
    if (method === 'compactStart') { assert.equal(payload.transcript, 'User: 历史问题\n\nAssistant: 历史回答'); assert.equal(payload.contextSnapshot.throughSeq, 2); return { ok: true, value: { jobId: 'lease-1' } }; }
    if (method === 'compactPoll') { if (++polls === 1) return { ok: true, value: { status: 'running', percent: 42, label: '正在摘要旧历史（1/2）' } }; return { ok: true, value: { status: 'ready', percent: 100, stats: { summarized: true, calls: 2 } } }; }
    throw new Error('unexpected ' + method);
  } } };
  api.attach(rpcConnection, remote);
  try {
    const result = await api.prepare('source', '继续处理', { modelMode: 'current' }, new AbortController().signal, text => statuses.push(text));
    assert.equal(result.contextPrepared, 'lease-1');
    assert.equal(result.stats.summarized, true);
    assert.deepEqual(methods.map(x => x.method), ['compactStart', 'compactPoll', 'compactPoll']);
    assert.equal(methods[0].payload.parentSessionId, 'source');
    assert.equal(methods[0].payload.question, '继续处理');
    assert.equal(methods[0].payload.modelMode, 'current');
    assert.equal(methods[0].payload.contextSnapshot.complete, true);
    assert.ok(statuses.some(s => s.includes('42%')), 'progress reaches the visible status');
  } finally { api.detach(); }
});

test('cancelling preparation aborts the host job and never returns a stale result', async () => {
  const plugin = loadPlugin(), api = plugin.allContextTest;
  const abort = new AbortController(); const seen = []; let started;
  const ready = new Promise(resolve => { started = resolve; });
  const rpcConnection = { state: connection.state, rpc: { async call(channel, method, payload) {
    seen.push(method);
    if (method === 'compactStart') return { ok: true, value: { jobId: 'job-cancel' } };
    if (method === 'compactPoll') { started(); return new Promise(() => {}); }
    if (method === 'compactCancel') { assert.equal(payload.jobId, 'job-cancel'); return { ok: true, value: { cancelled: true } }; }
    throw new Error('unexpected ' + method);
  } } };
  api.attach(rpcConnection, async () => ({ ok: true, value: { cursor: 2, records: records([userEvent(0, '问'), answerEvent(1, '答'), end(2)]), hasMore: false } }));
  try {
    const pending = api.prepare('source', '取消测试', { modelMode: 'current' }, abort.signal);
    await ready; abort.abort();
    await assert.rejects(pending, /已取消/);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(seen, ['compactStart', 'compactPoll', 'compactCancel']);
    assert.equal(await pending.catch(e => e.message), '整理全部对话已取消');
  } finally { api.detach(); }
});

test('host failure is shown verbatim and the client never opens a child', async () => {
  const plugin = loadPlugin(), api = plugin.allContextTest;
  const methods=[];
  const rpcConnection = { state: connection.state, rpc: { async call(channel, method) {
    methods.push(method);
    if (method === 'compactStart') return { ok: true, value: { jobId: 'failed-job' } };
    if (method === 'compactPoll') return { ok: true, value: { status: 'failed', error: '整理所用模型未正常完成（length）' } };
    throw new Error('unexpected ' + method);
  } } };
  api.attach(rpcConnection, async () => ({ ok: true, value: { cursor: 2, records: records([userEvent(0, '问'), answerEvent(1, '答'), end(2)]), hasMore: false } }));
  try { await assert.rejects(api.prepare('source', '问', { modelMode: 'current' }, new AbortController().signal), /未正常完成/); assert.deepEqual(methods, ['compactStart', 'compactPoll', 'compactCancel']); } finally { api.detach(); }
});