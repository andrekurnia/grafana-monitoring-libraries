# Grafana Monitoring Templates — Multi-Plugin Pack

Reusable, import-ready **Grafana dashboards**, **query libraries** and **alert/recording rules** for the most common Grafana data sources — one folder per plugin, every folder with its own detailed README and a query library you can copy from.

```
14 dashboards · 240 panels · 274 queries · 25 Markdown guides & query libraries · 67 Prometheus-style rules
16 use-case playbooks — 105 use cases across Common / Mid / Advanced · use-cases/
(Prometheus 20 recording + 31 alerts · Loki 3 recording + 6 alerts · Tempo 3 recording + 4 alerts)
```

Every dashboard references its data source through an import placeholder (`${DS_PROMETHEUS}`, `${DS_LOKI}`, `${DS_AZURE_MONITOR}`, …), so the same JSON works against any Grafana instance — pick the data source in the import dialog, or substitute the placeholder when provisioning from files.

---

## 1. Folder map

| Folder | Plugin ID | Dashboards | Documentation | Rules |
|---|---|---|---|---|
| [`grafana/`](grafana/README.md) | — (general) | `starter-template` (7 cards, 0 queries) | [`README.md`](grafana/README.md) — Grafana in 5 minutes, variables, units, transformations, provisioning · [`cheatsheet.md`](grafana/cheatsheet.md) — variables, macros, formatting, panel/unit IDs, errors · [`provisioning/`](grafana/provisioning/) YAMLs for all 11 data sources | — |
| [`prometheus/`](prometheus/README.md) | `prometheus` | 5: `fleet-overview`, `linux-hosts`, `containers`, `kubernetes`, `metric-explorer` (176 queries) | [`README.md`](prometheus/README.md) · [`promql-library.md`](prometheus/promql-library.md) (~190 recipes) | [`recording-rules.yml`](prometheus/rules/recording-rules.yml) (20) · [`alerting-rules.yml`](prometheus/rules/alerting-rules.yml) (31 alerts) |
| [`loki/`](loki/README.md) | `loki` | `logs-overview` (11 queries) | [`README.md`](loki/README.md) · [`logql-library.md`](loki/logql-library.md) | [`alerting-rules.yml`](loki/rules/alerting-rules.yml) (3 recording + 6 alerts) |
| [`tempo/`](tempo/README.md) | `tempo` | `traces-overview` (10 queries) | [`README.md`](tempo/README.md) · [`traceql-library.md`](tempo/traceql-library.md) | [`span-metrics-alerts.yml`](tempo/rules/span-metrics-alerts.yml) (3 recording + 4 alerts) |
| [`sql/`](sql/README.md) | `grafana-postgresql-datasource`, `mysql`, `mssql` | `postgresql-database-overview` (23 queries) | [`README.md`](sql/README.md) · [`postgresql/README.md`](sql/postgresql/README.md) (users, permissions, pg_stat_* tables) · query libraries: [`postgresql/queries.md`](sql/postgresql/queries.md), [`mysql/queries.md`](sql/mysql/queries.md), [`mssql/queries.md`](sql/mssql/queries.md) | — |
| [`elasticsearch/`](elasticsearch/README.md) | `elasticsearch` | `logs-overview` (12 queries) | [`README.md`](elasticsearch/README.md) · [`query-library.md`](elasticsearch/query-library.md) (Lucene, DSL, ES\|QL, metrics & bucket aggs) | — |
| [`influxdb/`](influxdb/README.md) | `influxdb` | `telegraf-overview` (9 queries) | [`README.md`](influxdb/README.md) · [`influxdb-query-library.md`](influxdb/influxdb-query-library.md) (Flux + InfluxQL) | — |
| [`cloudwatch/`](cloudwatch/README.md) | `cloudwatch` | `ec2-overview` (13 queries) | [`README.md`](cloudwatch/README.md) · [`cloudwatch-query-library.md`](cloudwatch/cloudwatch-query-library.md) (Metrics, SEARCH, Metrics Insights, PromQL, Logs Insights) | — |
| [`azure-monitor/`](azure-monitor/README.md) | `grafana-azure-monitor-datasource` | `vm-logs-overview` (9 queries) | [`README.md`](azure-monitor/README.md) · [`kql-library.md`](azure-monitor/kql-library.md) (Log Analytics + Resource Graph + Azure variables) · [`metrics-library.md`](azure-monitor/metrics-library.md) (platform metrics per resource type) | — |
| [`google-cloud-monitoring/`](google-cloud-monitoring/README.md) | `stackdriver` | `gcp-compute-overview` (11 queries) | [`README.md`](google-cloud-monitoring/README.md) · [`query-library.md`](google-cloud-monitoring/query-library.md) (PromQL, Builder, MQL, SLO, variables) | — |
| [`use-cases/`](use-cases/README.md) | all plugins | — | 16 problem-first playbooks in 3 tiers: [`common/`](use-cases/common/) (6 files, 41 use cases) → [`mid/`](use-cases/mid/) (6 files, 38) → [`advanced/`](use-cases/advanced/) (4 files, 26) | — |
| [`tools/`](tools/) | — | — | Generator + validator + provisioning helper (see §6) | — |

> `sql/` is a single folder for three plugins because the SQL language, macros and dashboard structure are shared — engine-specific docs live in `sql/postgresql/`, `sql/mysql/`, `sql/mssql/`. The MySQL and SQL Server folders currently hold query libraries only (no generated dashboard yet).

---

## 2. What do I want to monitor? → which folder

| I want to… | Start here | First document |
|---|---|---|
| Have a problem right now and need the query | `use-cases/` | [`use-cases/README.md`](use-cases/README.md) — Common → Mid → Advanced playbooks |
| Learn Grafana / build my own dashboard | `grafana/` | [`grafana/README.md`](grafana/README.md) §5–§8 |
| Hosts, containers, Kubernetes, anything with `/metrics` | `prometheus/` | [`prometheus/README.md`](prometheus/README.md) |
| Application / infrastructure logs with labels | `loki/` | [`loki/README.md`](loki/README.md) |
| Distributed traces, latency percentiles, service map | `tempo/` | [`tempo/README.md`](tempo/README.md) |
| PostgreSQL / MySQL / SQL Server activity and health | `sql/` | [`sql/README.md`](sql/README.md) |
| Logs stored in Elasticsearch / OpenSearch, or ES metrics | `elasticsearch/` | [`elasticsearch/README.md`](elasticsearch/README.md) |
| Metrics in InfluxDB (Telegraf: CPU, mem, disk, net) | `influxdb/` | [`influxdb/README.md`](influxdb/README.md) |
| AWS resources (EC2, EBS, ALB, RDS, Lambda, …) | `cloudwatch/` | [`cloudwatch/README.md`](cloudwatch/README.md) |
| Azure VMs, Log Analytics workspaces, Azure platform metrics | `azure-monitor/` | [`azure-monitor/README.md`](azure-monitor/README.md) |
| Google Cloud (GCE, GKE, Cloud SQL, Pub/Sub) | `google-cloud-monitoring/` | [`google-cloud-monitoring/README.md`](google-cloud-monitoring/README.md) |
| Provision all of the above from files / Git | `grafana/provisioning/` + `tools/provision.mjs` | [`grafana/README.md`](grafana/README.md) §4 |

---

## 3. Quick start (import a dashboard)

1. Grafana → **Dashboards → New → Import → Upload dashboard JSON file** → pick `<plugin>/dashboards/<file>.json`.
2. Pick the matching data source when Grafana asks (this resolves `${DS_<PLUGIN>}` declared in the dashboard's `__inputs`).
3. Set the dashboard variables (e.g. `$job`, `$instance` for Prometheus; `$subscription` + `$workspace` for Azure Monitor; `$region` for CloudWatch).
4. Empty panels are usually missing labels/metrics, not a broken dashboard — open the query in **Explore** and check the plugin's README troubleshooting table.

Each plugin README has a **Before you import** section listing what must exist first (exporters, labels, roles, DCR, Ops Agent, …).

---

## 4. Provisioning from files (GitOps)

Ready-made YAML files in [`grafana/provisioning/`](grafana/provisioning/):

| File | Provisions | Default uid |
|---|---|---|
| `datasources/prometheus.yml` | Prometheus | `ds-prometheus` |
| `datasources/loki.yml` | Loki (with derived field `trace_id` → Tempo) | `ds-loki` |
| `datasources/tempo.yml` | Tempo (node graph, TraceQL search, links to Loki/Prometheus) | `ds-tempo` |
| `datasources/postgresql.yml` | PostgreSQL (`type: grafana-postgresql-datasource`) | `ds-postgres` |
| `datasources/mysql.yml` | MySQL | `ds-mysql` |
| `datasources/mssql.yml` | Microsoft SQL Server | `ds-mssql` |
| `datasources/elasticsearch.yml` | Elasticsearch | `ds-elasticsearch` |
| `datasources/influxdb.yml` | InfluxDB (Flux) | `ds-influxdb` |
| `datasources/cloudwatch.yml` | AWS CloudWatch | `ds-cloudwatch` |
| `datasources/azure-monitor.yml` | Azure Monitor (service principal) | `ds-azure-monitor` |
| `datasources/google-cloud-monitoring.yml` | Google Cloud Monitoring (service account JWT) | `ds-gcp` |
| `dashboards/provider.yml` | File provider — loads `/var/lib/grafana/dashboards`, one folder per sub-folder | — |

Secrets are read from environment variables (`${DB_PASSWORD}`, `${AWS_SECRET_ACCESS_KEY}`, `${AZURE_CLIENT_SECRET}`, `${GCP_PRIVATE_KEY}`, …) — define them for the Grafana process, never commit them.

**Dashboards need their `${DS_*}` placeholders replaced when provisioned from files** (there is no import dialog). Generate a ready-to-mount folder with:

```bash
node tools/provision.mjs --out ./dist/dashboards
# → ./dist/dashboards/<plugin>/<dashboard>.json with ${DS_*} → ds-* (matches the YAMLs above)
node tools/provision.mjs --out ./dist/dashboards --map DS_PROMETHEUS=my-prom-uid
```

Placeholder → default uid map: `DS_PROMETHEUS→ds-prometheus`, `DS_LOKI→ds-loki`, `DS_TEMPO→ds-tempo`, `DS_POSTGRES→ds-postgres`, `DS_MYSQL→ds-mysql`, `DS_MSSQL→ds-mssql`, `DS_ELASTICSEARCH→ds-elasticsearch`, `DS_INFLUXDB→ds-influxdb`, `DS_CLOUDWATCH→ds-cloudwatch`, `DS_AZURE_MONITOR→ds-azure-monitor`, `DS_GCP→ds-gcp`. The helper also warns about any placeholder it does not know.

---

## 5. Shared conventions across every pack

| Convention | Detail |
|---|---|
| **Folder = data source plugin** | dashboards, docs and rules for one plugin stay together; `tools/boards/<plugin>/` holds the editable source |
| **Placeholders, not hard-coded UIDs** | `${DS_<PLUGIN>}` declared in `__inputs` and `__requires` with the verified plugin ID |
| **Grafana 10+ JSON** | `schemaVersion: 39`, modern `timeseries`/`stat`/`gauge`/`bargauge`/`piechart`/`table`/`logs`/`text` panels, field config + thresholds, panel descriptions on every query panel |
| **Self-describing queries** | time range is explicit in the query (`$__timeFilter(...)`, `$__timeGroupAlias(...)`, `dashboardTime: false`, `$timeFilter` …) so the query works in Explore and the portal too |
| **A notes card in every dashboard** | last row = Markdown *Setup notes* stating plugin, auth, variables, tables required and where the deeper docs live |
| **Textbox variables where pickers are version-sensitive** | ES `$level`, Influx `$host`, Tempo `$service`/`$minDuration`, Azure `$project`-style pickers use legacy/structured query syntax documented in the folder README |
| **Sibling links** | dashboards in the same plugin folder link to each other (top-right dashboard link), keeping time + variables |
| **Docs structure** | `README.md` = concepts, auth/RBAC, before-you-import, dashboard guide, checklist, troubleshooting, extending · `<query>-library.md` = copy-paste recipes with explanations |

---

## 6. Tooling (`tools/`)

All dashboards are **generated** from small JavaScript modules — edit the module, not the JSON.

```bash
node tools/build.mjs                       # regenerate every <plugin>/dashboards/*.json + validate
node tools/build.mjs --group loki          # regenerate one plugin only
node tools/validate-rules.mjs              # syntax-check every <plugin>/rules/*.yml
node tools/provision.mjs --out ./dist/dashboards   # copy dashboards with ${DS_*} → ds-* uids
```

| File | Role |
|---|---|
| [`tools/lib.mjs`](tools/lib.mjs) | Panel builders (`ts`, `stat`, `gauge`, `bar`, `pie`, `table`, `logs`, `text`, `row`), variables (`qvar`, `cvar`, `tvar`), `finalizeDashboard` (layout, links, `__inputs`, `__requires`), `validateDashboard` (grid, datasource placeholders, balanced brackets/quotes in every query field incl. nested `azureLogAnalytics.query`, `promQLQuery.expr`, `sqlExpression`, `rawSql`, …) |
| [`tools/build.mjs`](tools/build.mjs) | Runs every board module through `finalizeDashboard` + `validateDashboard`, writes `<group>/dashboards/<slug>.json`, prints per-plugin totals (panels, queries) |
| [`tools/validate-rules.mjs`](tools/validate-rules.mjs) | Auto-discovers `<plugin>/rules/*.yml`; checks indentation (no tabs), `expr: \|` blocks, balanced brackets and that every `severity: warning|critical` label belongs to an alert |
| [`tools/provision.mjs`](tools/provision.mjs) | Copies dashboards to `--out`, substitutes `${DS_*}` placeholders using the default uid map (overridable with `--map NAME=uid,...`), validates the resulting JSON, reports unmapped placeholders |
| [`tools/boards/index.mjs`](tools/boards/index.mjs) | Registers every plugin's board list |
| [`tools/boards/<plugin>/*.mjs`](tools/boards/) | One module per dashboard — the editable source of truth |

**Add a dashboard:** create `tools/boards/<plugin>/<slug>.mjs` (default-exports `{ group, slug, uid, title, description, tags, inputs, ds, refresh, time, variables, panels }`), register it in `tools/boards/<plugin>/index.mjs`, run `node tools/build.mjs --group <plugin>`. Example helper style: [`tools/boards/azure-monitor/vm-logs-overview.mjs`](tools/boards/azure-monitor/vm-logs-overview.mjs) (native KQL target objects) vs [`tools/boards/prometheus/`](tools/boards/prometheus/) (PromQL shorthand `T(expr, legend)`).

**Add a plugin:** create `<plugin>/dashboards/` + `<plugin>/README.md`, `tools/boards/<plugin>/index.mjs`, import it in `tools/boards/index.mjs`, add the provisioning YAML under `grafana/provisioning/datasources/` (if you want file provisioning), and add a row to the folder map above.

> No npm dependencies — the scripts use only Node built-ins. If `node` is not on your PATH, run them with your Node binary of choice, e.g. `ELECTRON_RUN_AS_NODE=1 "<path-to-Qoder>/Qoder.exe" tools/build.mjs`.

---

## 7. Rules summary

| File | Kind | Count | Notes |
|---|---|---|---|
| [`prometheus/rules/recording-rules.yml`](prometheus/rules/recording-rules.yml) | Prometheus recording | 20 | `instance:node_cpu_utilization:ratio`, `namespace_pod_container:container_cpu_throttling:ratio_rate5m`, … |
| [`prometheus/rules/alerting-rules.yml`](prometheus/rules/alerting-rules.yml) | Prometheus alerting | 31 alerts in 4 groups (targets, node, containers, kubernetes) | references the recording rules — load both files |
| [`loki/rules/alerting-rules.yml`](loki/rules/alerting-rules.yml) | Loki ruler | 3 recording + 6 alerts | adjust `{app="checkout"}`-style selectors to your labels |
| [`tempo/rules/span-metrics-alerts.yml`](tempo/rules/span-metrics-alerts.yml) | Prometheus alerting on Tempo metrics-generator output + recordings | 3 recording + 4 alerts | requires `span-metrics` / `service-graphs` processors enabled |

All rule files are also validated by `tools/validate-rules.mjs` (syntax only — run `promtool check rules` / `logcli` where available for deeper checks).

---

## 8. Grafana version notes

| Feature | Needs |
|---|---|
| All dashboards in this repo | Grafana **10+** (`schemaVersion: 39` panel JSON) |
| Azure Monitor dashboard (`dashboardTime: false`, KQL macros, structured variables) | current Azure Monitor data source (**Grafana 12.3+**; the older plugin shares the ID and a compatible target model) |
| Elasticsearch **ES\|QL** target (`queryType: "esql"`) | Elasticsearch **8.11+** and a Grafana version with ES\|QL support in the Elasticsearch data source; Lucene/DSL targets work on older versions |
| Tempo **TraceQL metrics** queries (`rate()`, `quantile_over_time()`, …) | Tempo **2.x** with metrics-generator (local-blocks or span-metrics) and a Grafana version with TraceQL metrics support |
| CloudWatch **Metrics Insights / PromQL** targets | AWS accounts with Metrics Insights enabled; PromQL mode needs the newer CloudWatch plugin |
| Google Cloud **PromQL** mode | a recent Cloud Monitoring (`stackdriver`) plugin with the `promQLQuery` target; Builder/MQL works on older versions (the PromQL panels in `gcp-compute-overview.json` also need a Grafana whose Cloud Monitoring plugin actually sends PromQL) |

If your Grafana is older than a feature above, use the alternative noted in the plugin README (e.g. Builder mode instead of ES|QL / PromQL).

---

## 9. Verification and caveats

- **What was verified here:** every dashboard JSON was generated and passed `tools/build.mjs` validation (grid bounds, datasource placeholder allowed per dashboard, balanced brackets/quotes in every query field), every rule file passed `tools/validate-rules.mjs`, and `tools/provision.mjs` ran cleanly on all 14 dashboards.
- **What was NOT verified:** queries were **not executed** against a live Grafana, Prometheus, Loki, Tempo, database, Elasticsearch, InfluxDB, AWS, Azure or GCP account — there was no live stack available in this workspace. Metric names, label names, table/column names and thresholds are written from official documentation and common exporter conventions; the first run against your environment is the real test. Each plugin README's troubleshooting table lists the typical mismatches (label names, counter names, field mappings, units).
- **Start safe:** import one dashboard, confirm the first row renders, then expand. For cloud plugins check the metric names in **Explore** before building alert rules on them.
- **Thresholds are defaults:** yellow/red thresholds and alert `for:` durations are conservative starting points — tune them to your SLOs.
- **Templates, not a running system:** the repo contains no Grafana/Prometheus/Tempo/Loki configuration beyond `grafana/provisioning/` YAML templates and rule files; wiring up exporters, log shipping and credentials is environment-specific and described in each folder.

---

## 10. Documentation index (every doc, one line)

| Document | Read it for |
|---|---|
| [`grafana/README.md`](grafana/README.md) | Grafana data model, importing, provisioning, starter template, variables, units, conventions |
| [`grafana/cheatsheet.md`](grafana/cheatsheet.md) | Built-in variables & macros, variable types/formatting, panel & unit IDs, transformations, errors |
| [`prometheus/README.md`](prometheus/README.md) · [`promql-library.md`](prometheus/promql-library.md) | Prometheus pack guide · ~190 categorized PromQL recipes |
| [`loki/README.md`](loki/README.md) · [`logql-library.md`](loki/logql-library.md) | Loki pack guide · LogQL selectors, parsers, metric queries, ruler |
| [`tempo/README.md`](tempo/README.md) · [`traceql-library.md`](tempo/traceql-library.md) | Tempo pack guide · TraceQL search + metrics, span metrics, service graph |
| [`sql/README.md`](sql/README.md) · [`sql/postgresql/README.md`](sql/postgresql/README.md) | SQL pack guide (macros, variables, engine differences) · PostgreSQL monitoring user + `pg_stat_*` tables |
| [`sql/postgresql/queries.md`](sql/postgresql/queries.md) · [`sql/mysql/queries.md`](sql/mysql/queries.md) · [`sql/mssql/queries.md`](sql/mssql/queries.md) | Engine query libraries |
| [`elasticsearch/README.md`](elasticsearch/README.md) · [`query-library.md`](elasticsearch/query-library.md) | Elasticsearch pack guide · Lucene, DSL, ES\|QL, metric & bucket aggregations |
| [`influxdb/README.md`](influxdb/README.md) · [`influxdb-query-library.md`](influxdb/influxdb-query-library.md) | InfluxDB pack guide · Flux and InfluxQL recipes, alerts |
| [`cloudwatch/README.md`](cloudwatch/README.md) · [`cloudwatch-query-library.md`](cloudwatch/cloudwatch-query-library.md) | CloudWatch pack guide · Metrics/SEARCH/Metrics Insights/PromQL/Logs Insights, per-service metric reference |
| [`azure-monitor/README.md`](azure-monitor/README.md) · [`kql-library.md`](azure-monitor/kql-library.md) · [`metrics-library.md`](azure-monitor/metrics-library.md) | Azure Monitor pack guide · KQL for Log Analytics/Resource Graph/variables · platform metrics target model & per-resource metric reference |
| [`google-cloud-monitoring/README.md`](google-cloud-monitoring/README.md) · [`query-library.md`](google-cloud-monitoring/query-library.md) | GCP pack guide · PromQL name rewriting, Builder, MQL, SLO, variables |
| [`use-cases/README.md`](use-cases/README.md) | Use-case index, tier guide, plugin coverage map, how to run a use case |
| [`use-cases/common/`](use-cases/common/) | Golden signals, Linux hosts, containers/K8s quick checks, log triage, database health, cloud quick checks |
| [`use-cases/mid/`](use-cases/mid/) | Metrics↔logs↔traces correlation, Kubernetes operations, SLOs & alerting, capacity/cost, reusable dashboards, search & inventory |
| [`use-cases/advanced/`](use-cases/advanced/) | Advanced PromQL & forecasting, cross-source correlation, advanced LogQL/TraceQL/ES, alerting at scale & platform design |

---

## 11. License

MIT — see [`LICENSE`](LICENSE). Free to use, copy, modify and distribute (including commercially); keep the copyright and license notice in copies.
