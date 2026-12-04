import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setEnvKey, getEnvKey } from '../scripts/lib/envfile.mjs';

const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'envfile-')); return { d, f: join(d, '.env'), done: () => rmSync(d, { recursive: true, force: true }) }; };
const sha = (s) => createHash('sha256').update(s).digest('hex');

test('adds a missing key at the end and leaves every other line byte-identical', () => {
  const { f, done } = tmp();
  const before = '# my tokens\nTOKEN_A=abc123==\n\nTOKEN_B=xyz\n';
  writeFileSync(f, before);
  assert.deepEqual(setEnvKey(f, 'HUB_WORKFLOW_ID', 'wf-1'), { action: 'added' });
  assert.equal(readFileSync(f, 'utf8'), before + 'HUB_WORKFLOW_ID=wf-1\n');
  done();
});

test('replaces an existing (even empty) key in place, nothing else moves', () => {
  const { f, done } = tmp();
  writeFileSync(f, 'A=1\nHUB_DASHBOARD_ID=\nTOKEN_X=secret\nB=2\n');
  assert.deepEqual(setEnvKey(f, 'HUB_DASHBOARD_ID', 'dash-9'), { action: 'replaced' });
  assert.equal(readFileSync(f, 'utf8'), 'A=1\nHUB_DASHBOARD_ID=dash-9\nTOKEN_X=secret\nB=2\n');
  assert.deepEqual(setEnvKey(f, 'HUB_DASHBOARD_ID', 'dash-9'), { action: 'unchanged' });
  done();
});

test('token lines are never touched: their hash is the same before and after', () => {
  const { f, done } = tmp();
  writeFileSync(f, 'TOKEN_A=aaa\nTOKEN_B=bbb=ccc\nHUB_WORKFLOW_ID=\n');
  const tokenLines = (s) => s.split('\n').filter((l) => l.startsWith('TOKEN_')).join('\n');
  const h = sha(tokenLines(readFileSync(f, 'utf8')));
  setEnvKey(f, 'HUB_WORKFLOW_ID', 'id');
  setEnvKey(f, 'HUB_DASHBOARD_ID', 'id2');
  assert.equal(sha(tokenLines(readFileSync(f, 'utf8'))), h);
  done();
});

test('a commented key is not mistaken for the key; a file without a final newline is handled; a missing file is created', () => {
  const { f, d, done } = tmp();
  writeFileSync(f, '# HUB_WORKFLOW_ID=old\nX=1');
  setEnvKey(f, 'HUB_WORKFLOW_ID', 'new');
  assert.equal(readFileSync(f, 'utf8'), '# HUB_WORKFLOW_ID=old\nX=1\nHUB_WORKFLOW_ID=new\n');
  const g = join(d, 'fresh.env');
  setEnvKey(g, 'A', '1');
  assert.equal(readFileSync(g, 'utf8'), 'A=1\n');
  done();
});

test('the file is left owner-only (it holds tokens), even if it was readable by others', () => {
  const { f, done } = tmp();
  writeFileSync(f, 'A=1\n', { mode: 0o644 });
  setEnvKey(f, 'B', '2');
  assert.equal(statSync(f).mode & 0o777, 0o600);
  done();
});

test('refuses odd key names and multi-line values; values containing = are kept whole', () => {
  const { f, done } = tmp();
  writeFileSync(f, '');
  assert.throws(() => setEnvKey(f, 'bad key', '1'), /odd key name/);
  assert.throws(() => setEnvKey(f, 'lower', '1'), /odd key name/);
  assert.throws(() => setEnvKey(f, 'A', 'x\ny'), /single line/);
  setEnvKey(f, 'A', 'p=q==');
  assert.equal(getEnvKey(f, 'A'), 'p=q==');
  assert.equal(getEnvKey(f, 'NOPE'), undefined);
  done();
});
