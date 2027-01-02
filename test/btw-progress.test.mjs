import test from 'node:test';
import assert from 'node:assert/strict';
import { progressInternals } from '../btw/index.js';

const { createProgressState, trackProgress, notePreparingTool, progressSnapshot } = progressInternals;
const event = (seq, type, data, time = 1000 + seq) => ({ seq, type, time, data });
const makeOutput = () => ({ active: true, error: null, liveReasoning: null, progress: createProgressState() });

test('live progress mirrors the main chat activity line: counts, running tool, detail, and start time', () => {
  const output = makeOutput();
  const progress = output.progress;
  trackProgress(progress, event(1, 'turn/start', { turn: 1 }, 1000));
  trackProgress(progress, event(2, 'tool/call', { callId: 'c1', name: 'read', arguments: '{"file_path":"C:\\\\proj\\\\a.txt"}' }, 2000));
  let snapshot = progressSnapshot(output);
  assert.equal(snapshot.startedAt, 1000);
  assert.deepEqual(snapshot.counts, [{ kind: 'read', count: 1 }]);
  assert.equal(snapshot.running, 'read');
  assert.equal(snapshot.preparing, false);
  assert.equal(snapshot.detail, 'C:\\proj\\a.txt');

  trackProgress(progress, event(3, 'tool/result', { message: { source: { callId: 'c1' } } }, 3000));
  trackProgress(progress, event(4, 'tool/call', { callId: 'c2', name: 'bash', arguments: '{"command":"ls -la"}' }, 4000));
  trackProgress(progress, event(5, 'tool/call', { callId: 'c3', name: 'grep', arguments: '{"pattern":"foo"}' }, 5000));
  trackProgress(progress, event(6, 'tool/call', { callId: 'c4', name: 'bash', arguments: '{"command":"pwd"}' }, 6000));
  trackProgress(progress, event(7, 'tool/call', { callId: 'c5', name: 'read_image', arguments: '{"path":"shot.png"}' }, 7000));
  snapshot = progressSnapshot(output);
  // Counts ranked by count (stable for ties: first appearance first).
  assert.deepEqual(snapshot.counts, [
    { kind: 'commands', count: 2 },
    { kind: 'read', count: 1 },
    { kind: 'search', count: 1 },
    { kind: 'readImage', count: 1 },
  ]);
  assert.equal(snapshot.running, 'readImage');
  assert.equal(snapshot.detail, 'shot.png');

  trackProgress(progress, event(8, 'turn/end', { turn: 1, reason: { kind: 'completed' } }, 8000));
  assert.equal(progressSnapshot(output), null, 'turn end hides the live status');
});

test('streamed tool-call deltas prepare a tool and dispatch does not double count it', () => {
  const output = makeOutput();
  const progress = output.progress;
  trackProgress(progress, event(1, 'turn/start', { turn: 1 }, 1000));
  notePreparingTool(output, 'c1', 'bash', '{"command":"ls', false);
  notePreparingTool(output, 'c1', undefined, ' -la"}', false);
  let snapshot = progressSnapshot(output);
  assert.equal(snapshot.running, 'commands');
  assert.equal(snapshot.preparing, true);
  assert.equal(snapshot.detail, 'ls -la');
  assert.deepEqual(snapshot.counts, [{ kind: 'commands', count: 1 }]);

  trackProgress(progress, event(2, 'tool/call', { callId: 'c1', name: 'bash', arguments: '{"command":"ls -la"}' }, 2000));
  snapshot = progressSnapshot(output);
  assert.equal(snapshot.preparing, false);
  assert.equal(snapshot.running, 'commands');
  assert.deepEqual(snapshot.counts, [{ kind: 'commands', count: 1 }], 'preparing and dispatch share one call');
  trackProgress(progress, event(3, 'tool/result', { message: { source: { callId: 'c1' } } }, 3000));
  snapshot = progressSnapshot(output);
  assert.equal(snapshot.running, null);
});

test('while thinking, the detail is the last non-empty reasoning paragraph like the main chat', () => {
  const output = makeOutput();
  trackProgress(output.progress, event(1, 'turn/start', { turn: 1 }, 1000));
  output.liveReasoning = { attemptId: 's:1', revision: 1, text: '<signature>abc</signature>\n第一段\n还没写完\n\n**第二段**  内容', running: true, ended: false, index: 0, chunks: 0, blocks: new Set() };
  const snapshot = progressSnapshot(output);
  assert.equal(snapshot.running, null);
  assert.equal(snapshot.preparing, false);
  assert.equal(snapshot.counts.length, 0);
  assert.equal(snapshot.detail, '第二段 内容');
  assert.deepEqual(snapshot.counts, []);
});
