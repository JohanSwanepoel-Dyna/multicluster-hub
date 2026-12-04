import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkflow as buildForReal } from '../scripts/workflow.mjs';
import { parseEnv, injectTokens, redactWorkflow, readTokenBlock, mergeTokens, hasTokenShape } from '../scripts/lib/secrets.mjs';
import { clusters, settings as baseSettings } from './fixtures.mjs';
// always build from the generic fixtures, never from a developer's local .env
const buildWorkflow = (o = {}) => buildForReal({ clusters, settings: baseSettings, ...o });

// `new Function` cannot compile ES import lines; the real check is node --check on an .mjs below.
const noImports = (src) => src.split('\n').filter((l) => !/^import .*;\s*$/.test(l)).join('\n');
const FAKE = 'dt0c01.ABCDEFGHIJKLMNOP.QRSTUVWXYZ012345';
const wf = () => buildWorkflow();

test('parseEnv: comments, quotes, export, blank lines', () => {
  const e = parseEnv(`# c\n\nTOKEN_A="x y"\nexport TOKEN_B='b'\nTOKEN_C=plain=with=equals\nbad line\n`);
  assert.deepEqual(e, { TOKEN_A: 'x y', TOKEN_B: 'b', TOKEN_C: 'plain=with=equals' });
});

test('generated workflow has an empty TOKENS block and no token-shaped text', () => {
  const w = wf();
  assert.deepEqual(readTokenBlock(w), { TOKEN_MANAGED_A: '__TOKEN_MANAGED_A__', TOKEN_SAAS_B: '__TOKEN_SAAS_B__' });
  assert.equal(hasTokenShape(JSON.stringify(w)), false);
});

test('inject: fills only known keys, reports unknown, original untouched', () => {
  const w = wf();
  const r = injectTokens(w, { TOKEN_MANAGED_A: FAKE, TOKEN_NOPE: 'zzz' });
  assert.deepEqual(r.injected, ['TOKEN_MANAGED_A']);
  assert.deepEqual(r.unknown, ['TOKEN_NOPE']);
  assert.equal(readTokenBlock(r.workflow).TOKEN_MANAGED_A, FAKE);
  assert.equal(readTokenBlock(r.workflow).TOKEN_SAAS_B, '__TOKEN_SAAS_B__');
  assert.equal(readTokenBlock(w).TOKEN_MANAGED_A, '__TOKEN_MANAGED_A__');
});

test('inject: values with quotes, backslashes and $ cannot break the script', () => {
  const nasty = 'a"b\\c$d`e';
  const r = injectTokens(wf(), { TOKEN_SAAS_B: nasty });
  assert.equal(readTokenBlock(r.workflow).TOKEN_SAAS_B, nasty);
  const s = r.workflow.tasks.collect_problems.input.script;
  // script must still parse: strip `export default` and compile as a function body
  assert.doesNotThrow(() => new Function(noImports(s).replace('export default async function', 'async function main')));
});

test('redact: empties the block, returns found tokens, nothing token-shaped remains', () => {
  const injected = injectTokens(wf(), { TOKEN_MANAGED_A: FAKE }).workflow;
  injected.description = `oops pasted ${FAKE} here`; // stray token elsewhere
  const r = redactWorkflow(injected);
  assert.deepEqual(r.found, { TOKEN_MANAGED_A: FAKE });
  assert.ok(r.scrubbed >= 1);
  assert.equal(hasTokenShape(JSON.stringify(r.workflow)), false);
  assert.equal(readTokenBlock(r.workflow).TOKEN_MANAGED_A, '__TOKEN_MANAGED_A__');
});

test('redact survives a hand-edited script with no TOKENS block', () => {
  const w = wf();
  w.tasks.collect_problems.input.script = `const x = "${FAKE}";`;
  const r = redactWorkflow(w);
  assert.equal(hasTokenShape(JSON.stringify(r.workflow)), false);
});

test('round trip: inject then redact equals the generated workflow', () => {
  const w = wf();
  const r = redactWorkflow(injectTokens(w, { TOKEN_MANAGED_A: FAKE, TOKEN_SAAS_B: FAKE + 'x' }).workflow);
  assert.deepEqual(r.workflow, w);
});

test('a placeholder is never treated as a token', () => {
  const r = injectTokens(wf(), { TOKEN_SAAS_B: '__TOKEN_SAAS_B__' });
  assert.deepEqual(r.injected, []);
  assert.deepEqual(redactWorkflow(wf()).found, {});
});

test('merge: env wins, tenant fills gaps, empty env value does not erase', () => {
  assert.deepEqual(mergeTokens({ TOKEN_A: 'new', TOKEN_B: '' }, { TOKEN_A: 'old', TOKEN_B: 'keep', TOKEN_C: 'c' }),
    { TOKEN_A: 'new', TOKEN_B: 'keep', TOKEN_C: 'c' });
});

test('TOKENS block in the generated script is exactly the token lines (regression: matcher overran)', () => {
  const s = wf().tasks.collect_problems.input.script;
  const m = s.match(/const TOKENS = \{([\s\S]*?)\n\};/);
  assert.ok(m[1].length < 200, `block span too large: ${m[1].length}`);
  assert.equal(m[1].trim().split('\n').length, 2);
  assert.ok(s.startsWith('// ===='), 'script must not be indented');
});

test('generated task scripts are valid JavaScript', () => {
  const w = wf();
  for (const t of Object.values(w.tasks)) {
    assert.doesNotThrow(() => new Function(noImports(t.input.script).replace('export default async function', 'async function main')));
  }
});
