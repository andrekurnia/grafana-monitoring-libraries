// Copies every <plugin>/dashboards/*.json into an output folder with ${DS_*} placeholders
// replaced by provisioned data source uids (so the Grafana file provider can load them).
// Usage:
//   node tools/provision.mjs --out ./dist/dashboards
//   node tools/provision.mjs --out ./dist/dashboards --map DS_PROMETHEUS=prod-prom,DS_LOKI=prod-loki
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULT_MAP = {
  DS_PROMETHEUS: 'ds-prometheus',
  DS_LOKI: 'ds-loki',
  DS_TEMPO: 'ds-tempo',
  DS_POSTGRES: 'ds-postgres',
  DS_MYSQL: 'ds-mysql',
  DS_MSSQL: 'ds-mssql',
  DS_ELASTICSEARCH: 'ds-elasticsearch',
  DS_INFLUXDB: 'ds-influxdb',
  DS_CLOUDWATCH: 'ds-cloudwatch',
  DS_AZURE_MONITOR: 'ds-azure-monitor',
  DS_GCP: 'ds-gcp',
};

const args = process.argv.slice(2);
const getArg = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const outArg = getArg('--out');
if (!outArg) {
  console.error('Usage: node tools/provision.mjs --out <dir> [--map NAME=uid,NAME=uid]');
  process.exit(1);
}
const outDir = path.resolve(root, outArg);
const map = { ...DEFAULT_MAP };
const mapArg = getArg('--map');
if (mapArg) {
  for (const pair of mapArg.split(',')) {
    const [k, v] = pair.split('=').map((s) => s && s.trim());
    if (!k || !v) {
      console.error(`Invalid --map entry: "${pair}" (expected NAME=uid)`);
      process.exit(1);
    }
    map[k] = v;
  }
}

const plugins = fs
  .readdirSync(root, { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(root, d.name, 'dashboards')))
  .map((d) => d.name)
  .sort();

let copied = 0;
const missing = new Set();

for (const plugin of plugins) {
  const srcDir = path.join(root, plugin, 'dashboards');
  const files = fs.readdirSync(srcDir).filter((f) => f.endsWith('.json'));
  for (const f of files) {
    let txt = fs.readFileSync(path.join(srcDir, f), 'utf8');
    txt = txt.replace(/\$\{(DS_[A-Z0-9_]+)\}/g, (m, name) => {
      if (map[name]) return map[name];
      missing.add(`${plugin}/${f}: ${m}`);
      return m;
    });
    JSON.parse(txt);
    const destDir = path.join(outDir, plugin);
    fs.mkdirSync(destDir, { recursive: true });
    fs.writeFileSync(path.join(destDir, f), txt, 'utf8');
    copied++;
    console.log(`OK   ${plugin}/dashboards/${f} -> ${path.relative(root, path.join(destDir, f))}`);
  }
}

if (missing.size) {
  console.error('\nUnmapped placeholders (still present in the output):');
  for (const m of missing) console.error(`  - ${m}`);
  console.error('Add them with --map NAME=uid');
}

console.log(`\nProvisioned ${copied} dashboard(s) into ${outDir}`);
