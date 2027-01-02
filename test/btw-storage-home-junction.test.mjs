import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storageInternals } from '../btw/index.js';

const { assertDirectory, ensureDirectory } = storageInternals;
const linkType = process.platform === 'win32' ? 'junction' : 'dir';

test('a configured DSH home may be a junction; links inside it stay forbidden', async t => {
  const base = await mkdtemp(join(tmpdir(), 'btw-storage-home-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const physical = join(base, 'physical-home');
  await mkdir(physical);
  const alias = join(base, 'alias-home');
  await symlink(physical, alias, linkType);

  const storage = { home: alias, canonicalHome: await realpath(alias) };
  storage.root = join(alias, 'sessions');
  storage.records = join(alias, '.btw-temp-records');
  await ensureDirectory(storage.root, storage);
  await ensureDirectory(storage.records, storage);
  await ensureDirectory(join(storage.root, '_no-cwd', 'session-id'), storage);
  await writeFile(join(storage.root, '_no-cwd', 'session-id', 'probe.txt'), 'ok');
  assert.equal(await readFile(join(physical, 'sessions', '_no-cwd', 'session-id', 'probe.txt'), 'utf8'), 'ok');

  // A later retarget cannot satisfy the canonical home pinned at startup.
  await assert.rejects(() => assertDirectory(storage.root, { ...storage, canonicalHome: join(base, 'other-home') }), /realpath 不匹配/);
  // A link inside the configured home is still rejected at the link itself.
  const elsewhere = join(base, 'elsewhere');
  await mkdir(elsewhere);
  const escaped = join(alias, 'escaped');
  await symlink(elsewhere, escaped, linkType);
  await assert.rejects(() => ensureDirectory(join(escaped, 'child'), storage), /不安全的目录/);
  await assert.rejects(() => assertDirectory(alias), /不安全的目录/);
});
