/**
 * Manual desktop restart for Better Experience.
 * The authenticated API only asks an independent, detached helper to do the
 * actual work. Killing Electron before the helper exists gets the helper
 * killed too by the host's Windows job object.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RESTART_PATH = '/api/better-experience/restart';
const HELPER_PATH = fileURLToPath(new URL('./restart-helper.mjs', import.meta.url));
const RESTART_ENV = 'DSH_BETTER_EXPERIENCE_RESTART';
const RETRY_AFTER_MS = 15000;
let restartPending = false;

function restartError(code, message) {
  return Object.assign(new Error(message), { code });
}

/** Only the packaged desktop executable can be relaunched; never a bare node.exe. */
export function restartPayload({ execPath = process.execPath, platform = process.platform, argv = [] } = {}) {
  if (platform !== 'win32') throw restartError('unsupported-platform', '桌面重启目前仅支持 Windows。');
  const name = path.basename(String(execPath || '')).toLowerCase();
  if (!name.endsWith('.exe') || name === 'node.exe' || name === 'electron.exe') {
    throw restartError('unsupported-host', '请在已安装的 DeepSeek Harness 桌面应用中重试。');
  }
  if (!path.isAbsolute(execPath)) throw restartError('bad-executable', '桌面程序路径无效。');
  try { if (!fs.statSync(execPath).isFile()) throw new Error('not a file'); }
  catch { throw restartError('bad-executable', '未找到当前的 DeepSeek Harness 桌面程序。'); }
  return { execPath, cwd: path.dirname(execPath), argv: [...argv], pid: process.pid };
}

/** Prefer system Node so the helper is not an Electron image of the app being killed. */
export function restartRunner({ env = process.env, platform = process.platform, isElectron = Boolean(process.versions.electron), execPath = process.execPath } = {}) {
  if (!isElectron) return execPath;
  const hinted = String(env.DSH_NODE || '').trim();
  try { if (hinted && fs.statSync(hinted).isFile()) return hinted; } catch { /* try PATH */ }
  try {
    const out = execFileSync(platform === 'win32' ? 'where.exe' : 'which', ['node'], { encoding: 'utf8', windowsHide: true, timeout: 2500 });
    const found = String(out || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (found && fs.statSync(found).isFile()) return found;
  } catch { /* fall back to Electron's Node mode */ }
  return execPath;
}

export function restartHelperEnv(runner, payload, base = process.env) {
  const env = { ...base };
  delete env.DSH_PERMISSION_MODE;
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key];
  if (!path.basename(runner).toLowerCase().includes('node')) env.ELECTRON_RUN_AS_NODE = '1';
  env[RESTART_ENV] = JSON.stringify(payload);
  return env;
}

export function spawnRestartHelper({ execPath = process.execPath, platform = process.platform, env = process.env, argv = [], isElectron = Boolean(process.versions.electron), spawnImpl = spawn, helperPath = HELPER_PATH } = {}) {
  if (restartPending) return { accepted: true, already: true };
  const payload = restartPayload({ execPath, platform, argv });
  if (!fs.statSync(helperPath).isFile()) throw restartError('missing-helper', '重启组件缺失，请重新加载插件。');
  const runner = restartRunner({ env, platform, isElectron, execPath });
  restartPending = true;
  try {
    const child = spawnImpl(runner, [helperPath], {
      detached: true, stdio: 'ignore', windowsHide: true, shell: false, cwd: payload.cwd,
      env: restartHelperEnv(runner, payload, env),
    });
    if (!child || !child.pid) throw restartError('spawn-failed', '重启助手未能启动。');
    child.on?.('error', () => { restartPending = false; });
    child.unref();
    const timer = setTimeout(() => { restartPending = false; }, RETRY_AFTER_MS);
    timer.unref?.();
    return { accepted: true, already: false };
  } catch (error) {
    restartPending = false;
    if (error?.code && String(error.code).startsWith('bad-')) throw error;
    throw restartError('spawn-failed', '重启助手未能启动，请重试。');
  }
}

/** Reject cross-site requests even if a browser would attach the desktop cookie. */
export function isSameOriginRestart(request) {
  const headers = request?.headers;
  if (!headers || typeof headers.get !== 'function') return false;
  const site = headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = headers.get('origin');
  if (!origin) return true;
  try {
    const source = new URL(origin);
    if (source.protocol !== 'http:' && source.protocol !== 'https:') return false;
    let target;
    try { target = new URL(request.url); } catch { return source.host === headers.get('host'); }
    return source.origin === target.origin;
  } catch { return false; }
}

function reply(status, body) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

export function applyRestart(ctx, options = {}) {
  ctx.inject(['connection'], (connectionCtx) => {
    let registry;
    try { registry = connectionCtx.connection?.fetch; } catch { registry = undefined; }
    if (!registry || typeof registry.register !== 'function') {
      ctx.logger?.warn?.('better-experience: native Fetch registry is unavailable; restart button disabled');
      return;
    }
    try {
      registry.register({
        path: RESTART_PATH, methods: ['POST'], requestBody: 'buffered',
        fetch: async (request) => {
          if (!isSameOriginRestart(request)) return reply(403, { ok: false, error: { code: 'forbidden', message: '已拒绝跨站重启请求。' } });
          const contentType = String(request.headers.get('content-type') || '').toLowerCase();
          if (!contentType.startsWith('application/json')) return reply(415, { ok: false, error: { code: 'bad-content-type', message: '请求格式无效。' } });
          try {
            const raw = await request.text();
            if (raw.length > 1024) return reply(413, { ok: false, error: { code: 'too-large', message: '请求内容过大。' } });
            if (raw.length) { const body = JSON.parse(raw); if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('bad body'), { code: 'bad-body' }); }
            const result = spawnRestartHelper(options);
            try { fs.appendFileSync(path.join(process.env.TEMP || process.env.TMPDIR || '/tmp', 'dsh-better-experience.log'), `${new Date().toISOString()} restart requested pid=${process.pid} helper=${result.already ? 'already pending' : 'spawned'}\n`, 'utf8'); } catch { /* diagnostics only */ }
            return reply(200, { ok: true, ...result });
          } catch (error) {
            if (error instanceof SyntaxError || error?.code === 'bad-body') return reply(400, { ok: false, error: { code: 'bad-request', message: '请求内容无效。' } });
            ctx.logger?.warn?.('better-experience: restart failed: %s', String(error?.message || error));
            return reply(500, { ok: false, error: { code: error?.code || 'restart-failed', message: String(error?.message || '重启没有启动，请重试。') } });
          }
        },
      });
    } catch (error) {
      ctx.logger?.warn?.('better-experience: restart route failed: %s', String(error));
    }
  });
}
