import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { restartPayload, restartRunner, restartHelperEnv, isSameOriginRestart, applyRestart, spawnRestartHelper, RESTART_PATH } from '../restart.js';
import { matchingDesktopPids } from '../restart-helper.mjs';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'be-restart-test-'));
const fakeExe = path.join(temp, 'DeepSeek Harness.exe');
fs.writeFileSync(fakeExe, '');
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));
const request = (url, headers) => new Request(url, { method: 'POST', headers });

test('restart payload is limited to the installed desktop executable', () => {
  assert.deepEqual(restartPayload({ execPath: fakeExe, platform: 'win32' }), { execPath: fakeExe, cwd: temp, argv: [], pid: process.pid });
  assert.throws(() => restartPayload({ execPath: 'C:\\Program Files\\nodejs\\node.exe', platform: 'win32' }), (e) => e.code === 'unsupported-host');
  assert.throws(() => restartPayload({ execPath: path.join(temp, 'electron.exe'), platform: 'win32' }), (e) => e.code === 'unsupported-host');
  assert.throws(() => restartPayload({ execPath: fakeExe, platform: 'linux' }), (e) => e.code === 'unsupported-platform');
  assert.throws(() => restartPayload({ execPath: path.join(temp, 'missing.exe'), platform: 'win32' }), (e) => e.code === 'bad-executable');
});

test('helper environment removes developer overrides and enables Node mode only for Electron', () => {
  const env = { DSH_PERMISSION_MODE: 'full', electron_run_as_node: 'old', OTHER: 'kept' };
  const payload = { execPath: fakeExe, cwd: temp, argv: [], pid: 1 };
  const electron = restartHelperEnv('C:\\Apps\\DeepSeek Harness.exe', payload, env);
  assert.equal(electron.DSH_PERMISSION_MODE, undefined);
  assert.equal(electron.electron_run_as_node, undefined);
  assert.equal(electron.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(electron.OTHER, 'kept');
  assert.deepEqual(JSON.parse(electron.DSH_BETTER_EXPERIENCE_RESTART), payload);
  const systemNode = restartHelperEnv('C:\\Program Files\\nodejs\\node.exe', payload, env);
  assert.equal(systemNode.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(restartRunner({ isElectron: false, execPath: 'plain-node' }), 'plain-node');
});

test('matching helper targets the same install root only and ignores malformed rows', () => {
  const exe = 'C:\\Apps\\DeepSeek Harness\\DeepSeek Harness.exe';
  const rows = ['101|' + exe, '102|c:\\apps\\deepseek harness\\resources\\helper.exe', '103|C:\\Program Files\\nodejs\\node.exe', '104|C:\\Apps\\DeepSeek Harness Other\\x.exe', 'junk', '0|' + exe].join('\r\n');
  assert.deepEqual(matchingDesktopPids(rows, exe, (value) => value), [101, 102]);
});

test('restart origin guard rejects cross-site and opaque origins', () => {
  const base = 'http://127.0.0.1:60776';
  assert.equal(isSameOriginRestart({ url: base + RESTART_PATH, headers: new Headers({ origin: base, 'sec-fetch-site': 'same-origin' }) }), true);
  assert.equal(isSameOriginRestart({ url: base + RESTART_PATH, headers: new Headers({}) }), true);
  assert.equal(isSameOriginRestart({ url: base + RESTART_PATH, headers: new Headers({ origin: 'http://127.0.0.1:60777', 'sec-fetch-site': 'same-site' }) }), false);
  assert.equal(isSameOriginRestart({ url: base + RESTART_PATH, headers: new Headers({ origin: 'null', 'sec-fetch-site': 'cross-site' }) }), false);
  assert.equal(isSameOriginRestart({ url: base + RESTART_PATH, headers: new Headers({ 'sec-fetch-site': 'cross-site' }) }), false);
});

test('restart HTTP route checks origin/content type, then accepts one detached helper', async () => {
  let registration;
  const warnings = [];
  const ctx = { inject(names, fn) { fn({ connection: { fetch: { register(value) { registration = value; } } } }); }, logger: { warn() { warnings.push('warn'); } } };
  let calls = 0;
  applyRestart(ctx, { execPath: fakeExe, platform: 'win32', isElectron: false, env: { ...process.env }, spawnImpl(runner, args, options) {
    calls += 1;
    assert.equal(args.length, 1);
    assert.equal(runner, fakeExe);
    assert.equal(options.shell, false);
    assert.equal(options.detached, true);
    assert.equal(options.env.DSH_PERMISSION_MODE, undefined);
    assert.equal(options.env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(options.env.DSH_BETTER_EXPERIENCE_RESTART, JSON.stringify({ execPath: fakeExe, cwd: temp, argv: [], pid: process.pid }));
    return { pid: 2345, on() {}, unref() {} };
  } });
  assert.equal(registration.path, RESTART_PATH);
  assert.deepEqual(registration.methods, ['POST']);
  const url = 'http://127.0.0.1:60776' + RESTART_PATH;
  const cross = await registration.fetch(request(url, { origin: 'http://localhost:8080', 'content-type': 'application/json' }));
  assert.equal(cross.status, 403); assert.equal(calls, 0);
  const form = await registration.fetch(request(url, { origin: 'http://127.0.0.1:60776', 'content-type': 'text/plain' }));
  assert.equal(form.status, 415); assert.equal(calls, 0);
  const bad = await registration.fetch(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '[1]' }));
  assert.equal(bad.status, 400); assert.equal(calls, 0);
  const ok = await registration.fetch(new Request(url, { method: 'POST', headers: { origin: 'http://127.0.0.1:60776', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: '{}' }));
  assert.equal(ok.status, 200); assert.equal(ok.headers.get('cache-control'), 'no-store');
  const data = await ok.json(); assert.equal(data.ok, true); assert.equal(data.accepted, true); assert.equal(data.already, false); assert.equal(calls, 1);
  // Latch also coalesces rapid double-clicks while the helper is starting.
  assert.equal(spawnRestartHelper({ execPath: fakeExe, platform: 'win32', isElectron: false, env: {}, helperPath: new URL('../restart-helper.mjs', import.meta.url) }).already, true);
  assert.equal(warnings.length, 0);
});
