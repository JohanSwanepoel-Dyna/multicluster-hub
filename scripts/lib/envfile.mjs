// Set one KEY=value in a .env file without touching any other line (comments, tokens, order, blank lines).
// Used by scripts/bootstrap.mjs to record the ids it creates. Never prints a value.
import { readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';

export function setEnvKey(path, key, value) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error(`refusing an odd key name: ${key}`);
  if (/[\r\n]/.test(String(value))) throw new Error(`the value for ${key} must be a single line`);
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const line = `${key}=${value}`;
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.startsWith(`${key}=`)); // a commented "# KEY=" is not a match
  let out;
  let action;
  if (at >= 0) {
    if (lines[at] === line) return { action: 'unchanged' };
    lines[at] = line;
    out = lines.join('\n');
    action = 'replaced';
  } else {
    out = (text === '' || text.endsWith('\n') ? text : `${text}\n`) + `${line}\n`;
    action = 'added';
  }
  writeFileSync(path, out, { mode: 0o600 });
  chmodSync(path, 0o600); // the file holds tokens: owner only, even if it already existed with looser rights
  return { action };
}

export function getEnvKey(path, key) {
  if (!existsSync(path)) return undefined;
  const l = readFileSync(path, 'utf8').split('\n').find((x) => x.startsWith(`${key}=`));
  return l === undefined ? undefined : l.slice(key.length + 1);
}
