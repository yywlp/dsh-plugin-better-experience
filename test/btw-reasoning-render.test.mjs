import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'client.messages.js'), 'utf8');

function loadRenderer({ open = false } = {}) {
  let spec;
  vm.runInNewContext(source, { window: { __ModuleLoader__: { load(value) { spec = value; } } } });
  const factory = spec.factory(() => ({}));
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat() });
  // A stateful-looking useState stub: `open` decides whether the reader expanded the row.
  const React = { useState: (initial) => [open ? true : initial, () => {}] };
  const calls = { factory: [] };
  const renderFactorySlot = (name, props, opts) => { calls.factory.push({ name, props, opts }); return h('FACTORY:' + name, props); };
  const view = factory.createMessageRenderer({ h, React, MarkdownText: 'MarkdownText', DisclosureRow: 'DisclosureRow', ThinkIcon: 'ThinkIcon', TextShimmer: 'TextShimmer' });
  return { view, calls, renderFactorySlot };
}

function walk(node, visit) {
  if (node == null || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((item) => walk(item, visit)); return; }
  if (typeof node.type === 'function') { visit(node); return; }
  (node.children || []).forEach((child) => walk(child, visit));
}
function reasoningRows(tree) {
  const rows = [];
  walk(tree, (node) => rows.push(node));
  return rows;
}
function textOf(node) {
  const out = [];
  const walkText = (n) => {
    if (typeof n === 'string') { out.push(n); return; }
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walkText); return; }
    if (n.type === 'TextShimmer') { (n.children || []).forEach(walkText); return; }
    (n.children || []).forEach(walkText);
  };
  walkText(node);
  return out.join('');
}
function renderRow(row) {
  const out = row.type(row.props);
  const disclosure = out.children.find((child) => child && child.type === 'DisclosureRow');
  const body = (disclosure.children || []).filter(Boolean);
  return { out, disclosure, body };
}

test('collapsed Think rows show the main-chat preview summary and are closed by default', () => {
  const { view } = loadRenderer();
  const tree = view({ role: 'agent', text: '', streaming: true, liveReasoning: '第一段\n还在一行\n\n第二段尚未完整', liveReasoningRunning: true }, 0, null, undefined);
  const rows = reasoningRows(tree);
  assert.equal(rows.length, 1);
  const { out, disclosure } = renderRow(rows[0]);
  assert.equal(out.props['data-variant'], 'think');
  assert.equal(out.props['data-state'], 'running');
  assert.equal(out.props['data-expanded'], undefined);
  assert.equal(out.props['data-preview'], true);
  assert.equal(disclosure.props.title, '思考');
  assert.equal(disclosure.props.open, false);
  assert.equal(disclosure.props.running, true);
  assert.equal(disclosure.props.rowClassName, 'dsh-btw-think-row');
  // Latest paragraph with a complete first line: the partial "第二段…" is not shown.
  const preview = textOf(disclosure.props.collapsedContent);
  assert.equal(preview, '第一段');
  // Nothing is expanded before the reader clicks.
  assert.equal(disclosure.children.filter(Boolean).length, 0);
});

test('committed reasoning arrives as separate Think rows like the main transcript', () => {
  const { view } = loadRenderer();
  const tree = view({ role: 'agent', text: '答案', streaming: false, reasoningBlocks: ['第一块\n内容', '<signature>sig</signature>\n第二块'], liveReasoning: '', liveReasoningRunning: false }, 0, null, undefined);
  const rows = reasoningRows(tree);
  assert.equal(rows.length, 2);
  const first = renderRow(rows[0]);
  const second = renderRow(rows[1]);
  assert.equal(first.out.props['data-state'], 'ok');
  assert.equal(first.out.props['data-preview'], true);
  assert.equal(textOf(first.disclosure.props.collapsedContent), '第一块');
  // A settled single-line block previews its first line; signature headers are hidden.
  assert.equal(textOf(second.disclosure.props.collapsedContent), '第二块');
  assert.equal(rows[0].props.text, '第一块\n内容');
  assert.equal(rows[1].props.text, '第二块');
});

test('expanded body uses the same compact Markdown reasoning content as the main chat', () => {
  const { view, calls, renderFactorySlot } = loadRenderer({ open: true });
  const tree = view({ role: 'agent', text: '答案', streaming: false, reasoningBlocks: ['推理 **内容**'], liveReasoning: '', liveReasoningRunning: false }, 0, null, renderFactorySlot);
  const row = reasoningRows(tree)[0];
  const { out, disclosure, body } = renderRow(row);
  assert.equal(out.props['data-expanded'], true);
  assert.equal(disclosure.props.open, true);
  assert.equal(body.length, 1);
  assert.equal(body[0].props.className, 'dsh-btw-think-body');
  assert.equal(calls.factory.length, 1);
  assert.equal(calls.factory[0].name, 'conversation.chat.reasoning.content');
  assert.equal(calls.factory[0].props.text, '推理 **内容**');
  assert.equal(calls.factory[0].props.running, false);
  assert.equal(calls.factory[0].props.labels.code.copyLabel, '复制');
  assert.equal(calls.factory[0].props.labels.code.copiedLabel, '复制成功');
  // The fallback renderer (no factory provided) is also compact.
  const plain = loadRenderer({ open: true });
  const plainTree = plain.view({ role: 'agent', text: '答案', streaming: false, reasoningBlocks: ['推理'], liveReasoning: '', liveReasoningRunning: false }, 0, null, undefined);
  const plainBody = renderRow(reasoningRows(plainTree)[0]).body;
  assert.equal(plainBody[0].children[0].type, 'MarkdownText');
  assert.equal(plainBody[0].children[0].props.variant, 'compact');
});

test('retry previews keep their numbered Think row and live text renders as a running row', () => {
  const { view } = loadRenderer();
  const retryTree = view({ role: 'agent', text: '', streaming: true, reasoningAttempts: [{ attemptId: 's:1', text: '第一次思考内容' }], reasoningPreview: { attemptId: 's:1', text: '第一次思考内容' } }, 0, null, undefined);
  const retryRows = reasoningRows(retryTree);
  assert.equal(retryRows.length, 1);
  assert.equal(retryRows[0].props.title, '第 1 次思考');
  assert.equal(retryRows[0].props.running, false);

  const liveTree = view({ role: 'agent', text: '', streaming: true, reasoningBlocks: ['已完成的思考'], reasoningAttempts: [{ attemptId: 's:1', text: '旧尝试' }], liveReasoning: '当前思考\n\n第二段', liveReasoningRunning: true }, 0, null, undefined);
  const liveRows = reasoningRows(liveTree);
  assert.equal(liveRows.length, 3);
  assert.equal(liveRows[0].props.prior, 1);
  assert.equal(liveRows[1].props.text, '已完成的思考');
  assert.equal(liveRows[1].props.running, false);
  assert.equal(liveRows[2].props.text, '当前思考\n\n第二段');
  assert.equal(liveRows[2].props.running, true);
});
