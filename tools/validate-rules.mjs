// Lightweight sanity check for every <plugin>/rules/*.yml file (no external deps):
// - no tab characters
// - every "- record:" / "- alert:" entry has an "expr: |" block
// - every expr block has balanced (), [], {} and quotes
// - every alert carries a severity label (warning|critical)
// Usage: node tools/validate-rules.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function checkBalanced(expr) {
  const pairs = { ')': '(', ']': '[', '}': '{' };
  const stack = [];
  let quote = null;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (quote) {
      if (c === '\\') {
        i++;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      continue;
    }
    if ('([{'.includes(c)) stack.push(c);
    else if (')]}'.includes(c)) {
      const open = stack.pop();
      if (open !== pairs[c]) return `mismatch "${c}" at position ${i}`;
    }
  }
  if (quote) return 'unterminated quote';
  if (stack.length) return `unclosed ${stack.join('')}`;
  return null;
}

let failed = false;
let filesChecked = 0;

const plugins = fs
  .readdirSync(root, { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(root, d.name, 'rules')))
  .map((d) => d.name)
  .sort();

for (const plugin of plugins) {
  const rulesDir = path.join(root, plugin, 'rules');
  const files = fs.readdirSync(rulesDir).filter((f) => f.endsWith('.yml'));
  for (const f of files) {
    filesChecked++;
    const txt = fs.readFileSync(path.join(rulesDir, f), 'utf8');
    const lines = txt.split(/\r?\n/);
    const errs = [];
    if (txt.includes('\t')) errs.push('file contains tab characters');

    const entries = [];
    let current = null;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const rm = l.match(/^\s+- record:\s*(.+?)\s*$/);
      const am = l.match(/^\s+- alert:\s*(.+?)\s*$/);
      if (rm || am) {
        current = { kind: rm ? 'record' : 'alert', name: (rm || am)[1], line: i + 1, expr: null };
        entries.push(current);
        continue;
      }
      const em = l.match(/^(\s*)expr: \|\s*$/);
      if (em && current) {
        const base = em[1].length;
        const block = [];
        for (let j = i + 1; j < lines.length; j++) {
          const x = lines[j];
          if (x.trim() === '') continue;
          const ind = x.match(/^ */)[0].length;
          if (ind <= base) break;
          block.push(x.trim());
        }
        current.expr = block.join(' ');
        if (!current.expr) errs.push(`line ${i + 1}: empty expr for ${current.name}`);
        const b = checkBalanced(current.expr);
        if (b) errs.push(`line ${i + 1} (${current.name}): ${b} :: ${current.expr}`);
        current.exprLine = i + 1;
      }
    }

    for (const e of entries) {
      if (!e.expr) errs.push(`line ${e.line}: ${e.kind} "${e.name}" has no "expr: |" block`);
    }

    const alertCount = entries.filter((e) => e.kind === 'alert').length;
    const sevCount = (txt.match(/^\s+severity: (warning|critical)\s*$/gm) || []).length;
    if (alertCount !== sevCount) errs.push(`${alertCount} alerts but ${sevCount} severity labels`);

    if (errs.length) {
      failed = true;
      console.error(`FAIL ${plugin}/rules/${f}`);
      for (const e of errs) console.error(`  - ${e}`);
    } else {
      const rec = entries.length - alertCount;
      console.log(`OK   ${plugin}/rules/${f}  records=${rec} alerts=${alertCount}`);
    }
  }
}

if (filesChecked === 0) {
  failed = true;
  console.error('No rule files found under <plugin>/rules/*.yml');
}
if (failed) process.exit(1);
