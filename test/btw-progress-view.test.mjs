import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'client.views.js'), 'utf8');

function loadViews() {
  let spec;
  vm.runInNewContext(source, { window: { __ModuleLoader__: { load(value) { spec = value; } } } });
  return spec.factory(() => ({}));
}

test('thinking status labels match the main chat step-process copy', () => {
  const { processHelpers } = loadViews();
  const { processTitle, processThinkingTitle } = processHelpers;

  assert.equal(processThinkingTitle([]), '正在分析请求');
  // The screenshot's line: three top categories + "等" + "正在思考下一步".
  assert.equal(processThinkingTitle([
    { kind: 'code', count: 2 }, { kind: 'readImage', count: 1 }, { kind: 'commands', count: 1 }, { kind: 'search', count: 1 },
  ]), '运行了代码，已读取图片，执行了命令等，正在思考下一步');
  assert.equal(processThinkingTitle([{ kind: 'read', count: 1 }, { kind: 'readImage', count: 1 }]), '已读取文件并读取图片，正在思考下一步');
  assert.equal(processTitle([{ kind: 'edit', count: 1 }, { kind: 'search', count: 1 }]), '修改了文件并已搜索代码');
  assert.equal(processTitle([{ kind: 'context', count: 2 }]), '已注入上下文');
  assert.equal(processThinkingTitle([{ kind: 'context', count: 2 }]), '正在分析请求');
});

test('elapsed running status uses the same minute/second formatting as the main chat', () => {
  const { processHelpers } = loadViews();
  const { formatRunElapsed } = processHelpers;
  assert.equal(formatRunElapsed(0), '0秒');
  assert.equal(formatRunElapsed(45_000), '45秒');
  assert.equal(formatRunElapsed(60_000), '1分0秒');
  assert.equal(formatRunElapsed(741_000), '12分21秒');
  assert.equal(formatRunElapsed(3_661_000), '1小时1分1秒');
});

test('the sidebar ships the main-chat progress line and running-status styles', () => {
  const { CSS } = loadViews();
  for (const needle of [
    '.dsh-btw-process{', '.dsh-btw-process-leading svg{', '.dsh-btw-running{', '.dsh-btw-running-divider{',
    '--dsw-alias-label-deep-diving', '.dsh-btw-running-content{', '.dsh-btw-running-icon svg{', '.dsh-btw-running-text{',
  ]) assert.ok(CSS.includes(needle), `missing ${needle}`);
});
