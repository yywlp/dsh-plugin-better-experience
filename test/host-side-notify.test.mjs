import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

// Load the production host half with only its registry boundary replaced. The
// event subscription, BTW hooks and badge publisher all remain the real code.
function loadHost(seedRecords = {}) {
  const url = pathToFileURL(path.join(root, 'index.js')).href;
  let source = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
  source = source.replace(/^import .*$/gm, '').replace(/^export (?=(?:function|const) )/gm, '');
  source = source.replaceAll('import.meta.url', JSON.stringify(url));
  const spawns = [];
  const spawn = (...args) => {
    spawns.push(args);
    return { pid: 1234, on() {}, unref() {} };
  };
  const files = new Map();
  const writes = [];
  const fakeFs = {
    appendFileSync() {},
    writeFileSync(file, text) { files.set(file, String(text)); writes.push({ file, text: String(text) }); },
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
    unlinkSync(file) { files.delete(file); },
    readFileSync(file) { if (!files.has(file)) throw new Error('ENOENT'); return files.get(file); },
  };
  let hooks, cleanup, handler;
  const fakeBtw = { inject: [], Config: {}, apply(_ctx, _config, got) { hooks = got; } };
  const factory = new Function('spawn', 'randomUUID', 'fs', 'os', 'path', 'fileURLToPath', 'btw', 'applySessionPrompt', 'applyRestart',
    source + '\nreturn { apply };');
  const { apply } = factory(spawn, randomUUID, fakeFs, os, path, fileURLToPath, fakeBtw, () => {}, () => {});
  const records = new Map();
  for (const [id, record] of Object.entries(seedRecords)) records.set(id, { ...record });
  const ctx = {
    get(name) {
      if (name === 'sessionStatus') return { records };
      if (name === 'sessionQuery') return { listSessions: async () => [] };
      return undefined;
    },
    on(name, fn) { if (name === 'session/event') handler = fn; return () => {}; },
    effect(fn) { cleanup = fn(); },
    logger: { info() {}, warn() {} },
  };
  apply(ctx, {});
  assert.ok(hooks, 'host installs BTW lifecycle hooks');
  assert.equal(typeof handler, 'function');
  return { hooks, records, spawns, files, writes, emit: (session, event) => handler(session, event), cleanup: () => cleanup?.() };
}

function lastBadge(host) {
  for (let i = host.writes.length - 1; i >= 0; i--) {
    try {
      const value = JSON.parse(host.writes[i].text);
      if (typeof value?.count === 'number' && typeof value?.description === 'string') return value;
    } catch { /* not a taskbar heartbeat */ }
  }
  return null;
}

async function waitBadge(host, wanted, timeout = 1400) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const badge = lastBadge(host);
    if (wanted(badge)) return badge;
    await tick(10);
  }
  return lastBadge(host);
}

async function badgeCount(host) {
  for (let i = 0; i < 40; i++) {
    const found = [...host.files.entries()].find(([file]) => file.endsWith('dsh-better-experience-taskbar.json'));
    if (found && JSON.parse(found[1]).count > 0) return JSON.parse(found[1]);
    await tick(10);
  }
  return null;
}

test('live BTW child turn end rings, counts the parent once, and ignores ordinary subagents', async t => {
  const host = loadHost();
  t.after(() => host.cleanup());
  const parent = { id: 'parent-1', origin: 'main' };
  const child = { id: 'btw-child-1', origin: 'subagent', delegationDepth: 1, parentSession: parent.id };
  const ordinary = { id: 'ordinary-child', origin: 'subagent', delegationDepth: 1, parentSession: parent.id };
  host.records.set(child.id, { completedTurn: 1, readTurn: 0 });
  host.records.set(ordinary.id, { completedTurn: 1, readTurn: 0 });
  host.hooks.onTempOpen(child.id, parent.id);

  host.emit({ id: ordinary.id, header: ordinary }, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  assert.equal(host.spawns.length, 0, 'ordinary subagent stays silent');
  host.emit({ id: child.id, header: child }, { type: 'approval/asked', data: { id: 'a1' } });
  assert.equal(host.spawns.length, 0, 'side-chat approval path remains silent and does not enter waiting state');
  host.emit({ id: child.id, header: child }, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  assert.equal(host.spawns.length, 1, 'live temp chat plays the completion chime');
  assert.equal(host.spawns[0][1][4], '-EncodedCommand');
  assert.match(String(host.spawns[0][1][5]), /^[A-Za-z0-9+/=]+$/, 'production PowerShell chime is launched');
  const badge = await badgeCount(host);
  assert.ok(badge, 'host publishes unread badge count asynchronously');
  assert.equal(badge.count, 1, 'child folds into its parent and ordinary child is excluded');
  assert.equal(badge.description, '未读完成 1 个对话');
  host.hooks.onTempClose(child.id);
  assert.doesNotThrow(() => host.emit({ id: child.id, header: child }, { type: 'turn/end', data: { reason: { kind: 'completed' } } }));
});

test('a closing with no parent link does not make a delegated child audible', async t => {
  const host = loadHost();
  t.after(() => host.cleanup());
  host.records.set('btw-child-2', { completedTurn: 1, readTurn: 0 });
  host.hooks.onTempOpen('btw-child-2', null);
  host.emit({ id: 'btw-child-2', header: { id: 'btw-child-2', origin: 'subagent', delegationDepth: 1 } },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  await tick(80);
  assert.equal(host.spawns.length, 0);
  assert.equal(await badgeCount(host), null);
});

test('unread records left by the previous plugin load stay out of the badge', async t => {
  const host = loadHost({
    'stale-main': { completedTurn: 3, readTurn: 1, failed: false, manualUnread: false },
    'stale-question': { completedTurn: 0, readTurn: 0, failed: false, manualUnread: true },
  });
  t.after(() => host.cleanup());
  await tick(100);
  assert.equal(lastBadge(host), null, 'pre-existing main and manual reminders do not publish a count');

  host.records.set('stale-btw', { completedTurn: 2, readTurn: 0, failed: false, manualUnread: false });
  host.hooks.onTempOpen('stale-btw', 'old-parent');
  host.records.set('manual-unread-now', { completedTurn: 0, readTurn: 0, failed: false, manualUnread: true });
  const main = { id: 'sync-main', origin: 'main' };
  host.emit({ id: main.id, header: main }, { type: 'approval/decided', data: { id: 'stale-approval' } });
  await tick(120);
  assert.equal(lastBadge(host), null, 'stale BTW records and manual-only reminders stay excluded');
});

test('a live main completion counts until read, then a later failed turn counts anew', async t => {
  const host = loadHost();
  t.after(() => host.cleanup());
  const main = { id: 'main-live', origin: 'main' };
  host.emit({ id: main.id, header: main }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  host.records.set(main.id, { completedTurn: 1, readTurn: 0, failed: false, manualUnread: false });
  let badge = await waitBadge(host, value => value?.count === 1);
  assert.equal(badge?.count, 1);
  assert.equal(badge.description, '未读完成 1 个对话');

  host.records.set(main.id, { completedTurn: 1, readTurn: 1, failed: false, manualUnread: false });
  badge = await waitBadge(host, value => value?.count === 0);
  assert.equal(badge?.count, 0);
  assert.equal(badge.description, '');

  host.emit({ id: main.id, header: main }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'error' } } });
  host.records.set(main.id, { completedTurn: 2, readTurn: 1, failed: true, manualUnread: false });
  badge = await waitBadge(host, value => value?.count === 1);
  assert.equal(badge?.count, 1, 'a later observed turn-end is eligible again');
});

test('live parent, side chats and ordinary subagents fold into one parent item', async t => {
  const host = loadHost();
  t.after(() => host.cleanup());
  const parent = { id: 'live-parent', origin: 'main' };
  const makeSide = id => ({ id, origin: 'subagent', delegationDepth: 1, parentSession: parent.id });
  const sideA = makeSide('live-side-a');
  const sideB = makeSide('live-side-b');
  host.hooks.onTempOpen(sideA.id, parent.id);
  host.hooks.onTempOpen(sideB.id, parent.id);
  const finish = (session, completedTurn) => {
    host.emit({ id: session.id, header: session }, { type: 'turn/end', data: { turn: completedTurn, reason: { kind: 'completed' } } });
    host.records.set(session.id, { completedTurn, readTurn: 0, failed: false, manualUnread: false });
  };
  finish(sideA, 1);
  let badge = await waitBadge(host, value => value?.count === 1);
  assert.equal(badge?.count, 1);
  finish(sideB, 1);
  await tick(100);
  assert.equal(lastBadge(host).count, 1, 'two side chats under one parent count once');
  finish(parent, 4);
  await tick(100);
  assert.equal(lastBadge(host).count, 1, 'the parent does not add a second item');

  host.hooks.onTempClose(sideA.id);
  host.hooks.onTempClose(sideB.id);
  host.records.set(parent.id, { completedTurn: 4, readTurn: 4, failed: false, manualUnread: false });
  badge = await waitBadge(host, value => value?.count === 0);
  assert.equal(badge?.count, 0, 'closing side chats leaves their stale unread records behind, but not in the badge');
});

test('disposing the plugin clears its last live count', async t => {
  const host = loadHost();
  t.after(() => host.cleanup());
  const main = { id: 'cleanup-main', origin: 'main' };
  host.emit({ id: main.id, header: main }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  host.records.set(main.id, { completedTurn: 1, readTurn: 0, failed: false, manualUnread: false });
  const badge = await waitBadge(host, value => value?.count === 1);
  assert.equal(badge?.count, 1, 'one live completion raises the badge');
  host.cleanup();
  assert.equal(lastBadge(host).count, 0, 'cleanup publishes zero before removing this publisher');
});
