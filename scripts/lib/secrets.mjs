// Secrets helpers for scripts/wf.mjs. Pure functions, unit-tested. Never log token values.

const TOKEN_SHAPE = /dt0[a-z]\d{2}\.[A-Za-z0-9_-]{6,}(\.[A-Za-z0-9_-]+)?/g;
// `const TOKENS = { ... };` block written by scripts/workflow.mjs
const BLOCK = /(const TOKENS = \{)([\s\S]*?)(\n\};)/;
// Placeholder written into the generated workflow for every token. push replaces it from .env.
export const placeholder = (key) => `__${key}__`;
export const isFilled = (v) => Boolean(v) && !/^__TOKEN_\w+__$/.test(v);
const LINE = /^(\s*)(\w+):\s*"((?:[^"\\]|\\.)*)"/gm;

// KEY=VALUE lines. Comments (#) and blank lines ignored; surrounding quotes stripped.
export function parseEnv(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    const key = line.slice(0, i).trim().replace(/^export\s+/, '');
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    out[key] = val;
  }
  return out;
}

// Every task whose script holds a TOKENS block (the collect_* tasks each carry their own copy).
export function tokenTasks(workflow) {
  return Object.entries(workflow?.tasks ?? {})
    .filter(([, t]) => BLOCK.test(t?.input?.script ?? ''))
    .map(([name, task]) => ({ name, task }));
}

// Union of the keys in all TOKENS blocks. A key counts as filled if any block has a real value for it.
export function readTokenBlock(workflow) {
  const tasks = tokenTasks(workflow);
  if (!tasks.length) throw new Error('no task with a TOKENS block found (was the workflow edited by hand?)');
  const found = {};
  for (const { task } of tasks) {
    const m = task.input.script.match(BLOCK);
    for (const [, , key, val] of m[2].matchAll(LINE)) {
      const v = JSON.parse(`"${val}"`);
      if (!(key in found) || (!isFilled(found[key]) && isFilled(v))) found[key] = v;
    }
  }
  return found;
}

// Per task, which keys still hold a placeholder or nothing. Used to verify a push reached every block.
export function unfilledByTask(workflow, keys) {
  const out = {};
  for (const { name, task } of tokenTasks(workflow)) {
    const m = task.input.script.match(BLOCK);
    const vals = {};
    for (const [, , key, val] of m[2].matchAll(LINE)) vals[key] = JSON.parse(`"${val}"`);
    const bad = keys.filter((k) => !isFilled(vals[k]));
    if (bad.length) out[name] = bad;
  }
  return out;
}

// Returns a copy of the workflow with values written into every TOKENS block. Keys not in a block are
// reported in `unknown`, keys with no value are left as they are.
export function injectTokens(workflow, tokens) {
  const copy = structuredClone(workflow);
  const tasks = tokenTasks(copy);
  if (!tasks.length) throw new Error('no task with a TOKENS block found');
  const injected = new Set();
  const keys = new Set();
  for (const { task } of tasks) {
    const m = task.input.script.match(BLOCK);
    const block = m[2].replace(LINE, (whole, indent, key) => {
      keys.add(key);
      const v = tokens[key];
      if (!isFilled(v)) return whole;
      injected.add(key);
      return `${indent}${key}: ${JSON.stringify(v)}`;
    });
    task.input.script = task.input.script.replace(BLOCK, (_, a, __, c) => `${a}${block}${c}`);
  }
  const unknown = Object.keys(tokens).filter((k) => k.startsWith('TOKEN_') && !keys.has(k));
  return { workflow: copy, injected: [...injected], unknown };
}

// Resets every TOKENS block to placeholders and scrubs any token-shaped string anywhere else. Returns the tokens it
// found (so `pull --save-tokens` can store them) but the returned workflow never contains them.
export function redactWorkflow(workflow) {
  const copy = structuredClone(workflow);
  let found = {};
  try {
    found = Object.fromEntries(Object.entries(readTokenBlock(copy)).filter(([, v]) => isFilled(v)));
    for (const { task } of tokenTasks(copy)) {
      task.input.script = task.input.script.replace(BLOCK, (_, a, body, c) =>
        `${a}${body.replace(LINE, (w, indent, key) => `${indent}${key}: ${JSON.stringify(placeholder(key))}`)}${c}`);
    }
  } catch {
    /* no block: fall through to the generic scrub */
  }
  let scrubbed = 0;
  const walk = (v) => {
    if (typeof v === 'string') {
      return v.replace(TOKEN_SHAPE, () => { scrubbed++; return '[redacted]'; });
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { workflow: walk(copy), found, scrubbed };
}

// Merge for push: env values win, tenant values fill gaps (so a token pasted in the UI survives a push).
export function mergeTokens(fromEnv, fromTenant) {
  const merged = { ...fromTenant };
  for (const [k, v] of Object.entries(fromEnv)) if (isFilled(v)) merged[k] = v;
  return merged;
}

export function hasTokenShape(text) {
  return new RegExp(TOKEN_SHAPE.source).test(text);
}
