// Parity gate for the binary message tags shared between the daemon (TS) and
// the controller PWA (plain JS). The two BINARY_TAG blocks must stay identical;
// a drift silently corrupts the wire protocol. Run via `npm run check:constants`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FILES = {
  shared: 'src/core/shared/control.ts',
  controller: 'public/control/controller.js',
};

/**
 * Extract the `BINARY_TAG` object literal from a source file and parse its
 * numeric key/value pairs (decimal or 0x hex). Returns null when not found.
 */
const parseBinaryTag = (source) => {
  const start = source.search(/\b(?:export\s+)?const\s+BINARY_TAG\s*=\s*\{/);
  if (start < 0) return null;
  const braceStart = source.indexOf('{', start);
  const end = source.indexOf('}', braceStart);
  if (end < 0) return null;
  const body = source.slice(braceStart + 1, end);
  const entries = {};
  for (const match of body.matchAll(/([A-Z_][A-Z_0-9]*)\s*:\s*(0x[0-9a-fA-F]+|\d+)/g)) {
    entries[match[1]] = Number(match[2]);
  }
  return entries;
};

const readParsed = (rel) => {
  const abs = path.join(root, rel);
  let text;
  try {
    text = fs.readFileSync(abs, 'utf8');
  } catch {
    console.error(`BINARY_TAG parity: cannot read ${rel}`);
    process.exit(1);
  }
  const parsed = parseBinaryTag(text);
  if (!parsed || Object.keys(parsed).length === 0) {
    console.error(`BINARY_TAG parity: no BINARY_TAG block found in ${rel}`);
    process.exit(1);
  }
  return parsed;
};

const shared = readParsed(FILES.shared);
const controller = readParsed(FILES.controller);

const keys = [...new Set([...Object.keys(shared), ...Object.keys(controller)])].sort();
const diffs = [];
for (const key of keys) {
  const a = shared[key];
  const b = controller[key];
  if (a === undefined) diffs.push(`${key}: present in ${FILES.controller} (0x${b.toString(16)}), missing in ${FILES.shared}`);
  else if (b === undefined) diffs.push(`${key}: present in ${FILES.shared} (0x${a.toString(16)}), missing in ${FILES.controller}`);
  else if (a !== b) diffs.push(`${key}: 0x${a.toString(16)} (${FILES.shared}) vs 0x${b.toString(16)} (${FILES.controller})`);
}

if (diffs.length > 0) {
  console.error('BINARY_TAG parity: MISMATCH');
  for (const line of diffs) console.error(`  ${line}`);
  process.exit(1);
}

console.log('BINARY_TAG parity: OK');
