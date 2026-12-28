import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'client.btw.js'), 'utf8');

function loadPlugin() {
  let spec;
  const window = {
    __ModuleLoader__: { load(value) { spec = value; } },
    addEventListener() {}, removeEventListener() {},
    localStorage: { getItem() { return null; }, setItem() {} },
  };
  const document = {
    querySelector() { return null; }, addEventListener() {}, removeEventListener() {},
    createElement() { return { dataset: {}, textContent: '' }; }, head: { appendChild() {} },
  };
  const React = { createElement() {}, useEffect() {}, useRef(value) { return { current: value }; }, useReducer(_r, initial) { return [initial, () => {}]; } };
  const sandbox = { window, document, console, setTimeout, clearTimeout, Promise, Object, Array, Map, Set, WeakMap, JSON, Date, Math, String, Boolean, Number, RegExp, URL, URLSearchParams, Error };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'client.btw.js' });
  return spec.factory((name) => name === 'react' ? React : {});
}

const user = (text) => ({ kind: 'user', data: { content: [{ type: 'text', text }] } });
const steering = (text) => ({ kind: 'steering', data: { content: [{ type: 'text', text }] } });
const assistant = (text, status = 'settled') => ({ kind: 'assistant-step', data: { status, finalNode: status === 'running' ? undefined : { kind: 'assistant' }, blocks: [{ kind: 'reasoning', text: '内部推理不入摘要' }, { kind: 'text', text }] } });
const tool = (text, settled = true) => ({ kind: 'tool-call', data: { root: settled ? { kind: 'tool-result', content: [{ type: 'text', text }], subCalls: [] } : { phase: 'start', argsRaw: '', subCalls: [] } } });
const tail = (turn, closing) => ({ kind: 'turn-tail', data: { turn, closing } });
const snapshot = (nodes) => ({ order: nodes.map((_, index) => 'k' + index), nodes: new Map(nodes.map((node, index) => ['k' + index, node])) });

test('BTW context uses DSH 0.4 native chat nodes through the latest completed answer', () => {
  const { transcriptOf } = loadPlugin();
  const firstAnswer = assistant('第一轮完整回答');
  const secondStep = assistant('我先核对记录。');
  const secondAnswer = assistant('真正的答案是 42。');
  const answered = snapshot([
    user('第一问'), firstAnswer, tail(0, firstAnswer),
    user('第二问'), secondStep, tool('查询结果：42'), steering('请给最终答案'), secondAnswer, tail(1, secondAnswer),
  ]);
  assert.equal(transcriptOf(answered), [
    'User: 第一问', 'Assistant: 第一轮完整回答',
    'User: 第二问', 'Assistant: 我先核对记录。', 'Tool: 查询结果：42', 'User: 请给最终答案', 'Assistant: 真正的答案是 42。',
  ].join('\n\n'));

  // A new question with a streaming draft and running tool is not answered yet.
  const working = snapshot([
    user('第一问'), firstAnswer, tail(0, firstAnswer),
    user('新问题还没答完'), assistant('半截流式回答', 'running'), tool('运行中输出', false),
  ]);
  assert.equal(transcriptOf(working), 'User: 第一问\n\nAssistant: 第一轮完整回答');

  // The live snapshot may update in place on publication; reading the new settled
  // answer includes it whole, without the earlier streaming draft.
  const settled = snapshot([
    user('第一问'), firstAnswer, tail(0, firstAnswer),
    user('新问题还没答完'), assistant('现在答完了'), tail(1, assistant('现在答完了')),
  ]);
  assert.equal(transcriptOf(settled), 'User: 第一问\n\nAssistant: 第一轮完整回答\n\nUser: 新问题还没答完\n\nAssistant: 现在答完了');

  // Legacy array snapshots remain readable for older hosts.
  const legacy = { nodes: [{ kind: 'user', content: [{ type: 'text', text: '旧问' }] }, { kind: 'assistant', blocks: [{ kind: 'text', text: '旧答' }] }] };
  assert.equal(transcriptOf(legacy), 'User: 旧问\n\nAssistant: 旧答');
  assert.equal(transcriptOf({ nodes: undefined }), '');
});


test('BTW context keeps the latest exchange when a tool returns a huge output', () => {
  const { transcriptOf } = loadPlugin();
  const answer = assistant('真正解决用户的回答。');
  const completed = snapshot([
    user('较早的问题'), assistant('较早的回答'), tail(0, assistant('较早的回答')),
    user('真正要回答的问题'), assistant('我先执行工具。'), tool('tool-output-' + 'x'.repeat(45_000) + '-工具尾部'), answer, tail(1, answer),
    user('还没答完的新问题'), assistant('尚未完成的流式草稿', 'running'), tool('仍在运行的输出', false),
  ]);
  const text = transcriptOf(completed);
  assert.ok(text.includes('User: 真正要回答的问题\n\nAssistant: 我先执行工具。\n\nTool: '));
  assert.ok(text.includes('\n\nAssistant: 真正解决用户的回答。'));
  assert.ok(!text.includes('还没答完的新问题'));
  assert.ok(!text.includes('尚未完成的流式草稿'));
  assert.ok(!text.includes('仍在运行的输出'));
  const toolBody = text.match(/Tool: ([^\n]+)/)[1];
  assert.equal(toolBody.length, 1200);
  assert.ok(toolBody.endsWith('-工具尾部'));
  assert.ok(text.length < 48_000);
});

test('BTW context caps tool output allowance without dropping dialogue', () => {
  const { transcriptOf } = loadPlugin();
  const answer = assistant('工具处理完了，这是最终答复。');
  const tools = [0, 1, 2, 3].map((n) => tool('工具' + n + '-' + 'y'.repeat(3000) + '-尾' + n));
  const completed = snapshot([
    user('处理这几个工具'), ...tools, answer, tail(0, answer),
  ]);
  const text = transcriptOf(completed);
  const bodies = [...text.matchAll(/Tool: ([^\n]+)/g)].map((match) => match[1]);
  assert.deepEqual(bodies.map((body) => body.length), [400, 1200, 1200, 1200]);
  assert.ok(bodies[0].endsWith('-尾0'));
  assert.ok(bodies[3].endsWith('-尾3'));
  assert.ok(text.startsWith('User: 处理这几个工具\n\nTool: '));
  assert.ok(text.endsWith('\n\nAssistant: 工具处理完了，这是最终答复。'));
});

test('BTW context keeps the latest question when the completed answer is very long', () => {
  const { transcriptOf } = loadPlugin();
  const longAnswer = assistant('答'.repeat(25_000) + '结论尾部');
  const completed = snapshot([user('超长回答之前的问题'), longAnswer, tail(0, longAnswer)]);
  const text = transcriptOf(completed);
  assert.ok(text.startsWith('User: 超长回答之前的问题\n\nAssistant: '));
  assert.ok(text.endsWith('结论尾部'));
  assert.ok(text.length < 21_000);
});
