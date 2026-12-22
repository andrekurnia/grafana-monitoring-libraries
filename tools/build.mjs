// Builds every dashboard JSON in the repository from tools/boards/**/*.mjs
// Usage: node tools/build.mjs   (or: node tools/build.mjs --group loki)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { finalizeDashboard, validateDashboard } from './lib.mjs';
import boards from './boards/index.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argGroup = process.argv.includes('--group')
  ? process.argv[process.argv.indexOf('--group') + 1]
  : null;

let failed = false;
const totals = {};
let totalPanels = 0;
let totalQueries = 0;
let totalDashboards = 0;

for (const def of boards) {
  if (argGroup && def.group !== argGroup) continue;
  const dash = finalizeDashboard(def, boards);
  const errs = validateDashboard(dash);
  if (errs.length) {
    failed = true;
    console.error(`FAIL ${def.group}/${def.slug}:`);
    for (const e of errs) console.error(`  - ${e}`);
    continue;
  }
  const outDir = path.join(root, def.group, 'dashboards');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${def.slug}.json`);
  fs.writeFileSync(file, `${JSON.stringify(dash, null, 2)}\n`, 'utf8');
  const panels = dash.panels.filter((p) => p.type !== 'row');
  const queries = panels.reduce((n, p) => n + (p.targets?.length ?? 0), 0);
  totals[def.group] = totals[def.group] ?? { dashboards: 0, panels: 0, queries: 0 };
  totals[def.group].dashboards += 1;
  totals[def.group].panels += panels.length;
  totals[def.group].queries += queries;
  totalPanels += panels.length;
  totalQueries += queries;
  totalDashboards += 1;
  console.log(`OK   ${def.group}/dashboards/${def.slug}.json  panels=${panels.length}  queries=${queries}`);
}

if (failed) process.exit(1);

console.log('\nTotals per plugin:');
for (const [g, t] of Object.entries(totals)) {
  console.log(`  ${g.padEnd(24)} dashboards=${t.dashboards}  panels=${t.panels}  queries=${t.queries}`);
}
console.log(`\nDone: ${totalDashboards} dashboards, ${totalPanels} panels, ${totalQueries} queries.`);
