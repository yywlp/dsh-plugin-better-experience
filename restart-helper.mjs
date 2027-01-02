/** Detached one-shot desktop restart helper. Runs outside Electron's process tree. */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ENV_KEY = 'DSH_BETTER_EXPERIENCE_RESTART';
const LOG = path.join(process.env.TEMP || process.env.TMP || os.tmpdir(), 'dsh-better-experience-restart.log');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function log(message) { try { fs.appendFileSync(LOG, `${new Date().toISOString()} [pid=${process.pid}] ${message}\n`, 'utf8'); } catch { /* best effort */ } }

function readPlan() {
  const value = JSON.parse(process.env[ENV_KEY] || '{}');
  const exe = String(value.execPath || '');
  const base = path.basename(exe).toLowerCase();
  if (!path.isAbsolute(exe) || !base.endsWith('.exe') || base === 'node.exe' || base === 'electron.exe') throw new Error('invalid desktop executable');
  if (!fs.statSync(exe).isFile()) throw new Error('desktop executable is missing');
  if (!Number.isInteger(value.pid) || value.pid <= 0) throw new Error('invalid original pid');
  const argv = Array.isArray(value.argv) ? value.argv.map(String) : [];
  return { execPath: exe, cwd: path.dirname(exe), argv, pid: value.pid };
}

function normalized(value) { return String(value || '').replace(/\\/g, '/').toLowerCase(); }
function canonical(exe) { try { return fs.realpathSync(exe); } catch { return exe; } }

/** Only the installed app (same executable or anything under its install root). */
export function matchingDesktopPids(output, exe, resolvePath = canonical) {
  const wanted = normalized(resolvePath(exe));
  const root = path.posix.dirname(wanted);
  const result = [];
  for (const line of String(output || '').split(/\r?\n/)) {
    const cut = line.indexOf('|');
    if (cut <= 0) continue;
    const pid = Number(line.slice(0, cut).trim());
    const ep = normalized(resolvePath(line.slice(cut + 1).trim()));
    if (!Number.isInteger(pid) || pid <= 0 || !ep) continue;
    if (ep === wanted || ep.startsWith(root + '/')) result.push(pid);
  }
  return [...new Set(result)];
}

function listDesktopPids(exe) {
  const script = [
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;',
    "Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ForEach-Object { [string]$_.ProcessId + '|' + [string]$_.ExecutablePath }",
  ].join(' ');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
  return matchingDesktopPids(out, exe).filter((pid) => pid !== process.pid);
}

function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

async function stopDesktop(info) {
  try {
    for (let pass = 0; pass < 8; pass += 1) {
      const pids = listDesktopPids(info.execPath);
      if (!pids.length) return true;
      for (const pid of pids) { try { process.kill(pid); } catch (error) { if (error?.code !== 'ESRCH') log(`could not stop pid=${pid}: ${error?.message}`); } }
      await sleep(pass < 2 ? 500 : 250);
    }
  } catch (error) {
    log(`process enumeration failed: ${error?.message || error}`);
    try { process.kill(info.pid); } catch { /* already gone */ }
    for (let i = 0; i < 12 && processAlive(info.pid); i += 1) await sleep(250);
    return !processAlive(info.pid);
  }
  return listDesktopPids(info.execPath).length === 0;
}

function launchEnv() {
  const env = { ...process.env };
  delete env[ENV_KEY];
  delete env.DSH_PERMISSION_MODE;
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key];
  if (!env.DSH_PROFILE) env.DSH_PROFILE = 'desktop';
  return env;
}

function focusWhenReady(pid) {
  try {
    const script = [
      "$sig = '[DllImport(\"user32.dll\")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd);'",
      'Add-Type -Namespace BetterExperienceFocus -Name Native -MemberDefinition $sig -ErrorAction SilentlyContinue',
      `for ($i = 0; $i -lt 40; $i += 1) { Start-Sleep -Milliseconds 250; $p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; if ($p -and $p.MainWindowHandle -ne 0) { [BetterExperienceFocus.Native]::ShowWindowAsync($p.MainWindowHandle, 9) | Out-Null; [BetterExperienceFocus.Native]::SetForegroundWindow($p.MainWindowHandle) | Out-Null; break } }`,
    ].join('\n');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], { detached: true, stdio: 'ignore', windowsHide: true, shell: false });
    child.on('error', () => {}); child.unref();
  } catch (error) { log(`focus helper skipped: ${error?.message || error}`); }
}

async function main() {
  const info = readPlan();
  log(`restarting ${info.execPath} (original pid=${info.pid})`);
  await sleep(650); // let the HTTP acknowledgement leave the host first
  if (!(await stopDesktop(info))) { log('desktop processes did not exit; relaunch skipped'); process.exitCode = 1; return; }
  const child = spawn(info.execPath, [...info.argv, '--updated'], { detached: true, stdio: 'ignore', cwd: info.cwd, env: launchEnv(), windowsHide: false, shell: false });
  let failed = null;
  child.once('error', (error) => { failed = error; });
  child.unref();
  await sleep(700);
  if (failed || !child.pid) { log(`relaunch failed: ${failed?.message || 'no child pid'}`); process.exitCode = 1; return; }
  log(`relaunched pid=${child.pid}`);
  focusWhenReady(child.pid);
}

function isEntryPoint() {
  if (!process.argv[1]) return false;
  const left = path.resolve(process.argv[1]);
  const right = path.resolve(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

if (isEntryPoint()) main().catch((error) => { log(`fatal: ${error?.stack || error}`); process.exitCode = 1; });
