# Grafana — General Guide & Starter Pack

Everything in this folder is **data-source independent**: how Grafana turns a data source into a query, a query into a panel and panels into a dashboard, plus a reusable starter template, a cheat sheet and provisioning files for every plugin used in this repository.

If you are new to the repo, read this file once and keep [`cheatsheet.md`](cheatsheet.md) open while building dashboards.

```
grafana/
  README.md                          ← you are here
  cheatsheet.md                      variables, macros, formatting, panel types, units, thresholds, JSON anatomy, errors
  dashboards/
    starter-template.json            datasource-free template: instructions + variables + recipe cards (import anywhere)
  provisioning/
    datasources/                     11 ready YAMLs: prometheus, loki, tempo, postgresql, mysql, mssql,
                                     elasticsearch, influxdb, cloudwatch, azure-monitor, google-cloud-monitoring
    dashboards/provider.yml          file provider that loads dashboard JSON from a folder
```

The starter dashboard is generated from [`tools/boards/grafana/starter.mjs`](../tools/boards/grafana/starter.mjs).

---

## 1. The Grafana data model in five minutes

Grafana itself stores **no data**. It is a query front end that speaks to *data sources* and draws frames:

```
 ┌─────────────┐   query string    ┌──────────────┐   data frames   ┌───────┐   layout   ┌───────────┐
 │  Data source │◄──────────────────│    Panel     │◄────────────────│ Query │◄───────────│ Dashboard │
 │ (plugin)     │──────────────────►│ (draws)      │                 │ target│            │ (time +   │
 └─────────────┘   rows / series   └──────────────┘                 └───────┘            │ variables)│
                                                                                         └───────────┘
```

| Concept | What it is | Where you meet it in this repo |
|---|---|---|
| **Plugin / data source type** | The connector: `prometheus`, `loki`, `tempo`, `grafana-postgresql-datasource`, `mysql`, `mssql`, `elasticsearch`, `influxdb`, `cloudwatch`, `grafana-azure-monitor-datasource`, `stackdriver` | one folder per plugin: [`prometheus/`](../prometheus/), [`loki/`](../loki/), [`tempo/`](../tempo/), [`sql/`](../sql/), [`elasticsearch/`](../elasticsearch/), [`influxdb/`](../influxdb/), [`cloudwatch/`](../cloudwatch/), [`azure-monitor/`](../azure-monitor/), [`google-cloud-monitoring/`](../google-cloud-monitoring/) |
| **Data source instance** | A configured connection with a `uid` (e.g. `ds-prometheus`). A dashboard may hold many; the JSON uses placeholders (`${DS_PROMETHEUS}`) until imported/provisioned | [`provisioning/datasources/`](provisioning/datasources/) |
| **Query target** | One query inside a panel, identified by `refId` (`A`, `B`, …). Its fields are plugin-specific (`expr` for Prometheus/Loki, `rawSql` for SQL, `query` for Tempo/InfluxDB, `queryType` for Elasticsearch, …) | each plugin's query library |
| **Panel** | Visualization + field config. Same target data can be drawn as time series, stat, gauge, table, logs, pie, bar gauge | [`starter-template.json`](dashboards/starter-template.json), every `dashboards/*.json` |
| **Row** | Collapsible section that groups panels (grid `y` band with `type: "row"`) | `"PostgreSQL Summary"`, `"Log Volume"`, … |
| **Variable** | Dashboard dropdown / textbox interpolated into queries before they run | `$instance`, `$namespace`, `$app`, `$datname`, `$region`, … |
| **$__** | Built-in Grafana variables and data-source macros (`$__interval`, `$__rate_interval`, `$__auto`, `$__timeFilter(col)`, …) | [`cheatsheet.md` §2–§4](cheatsheet.md#2-built-in-variables-and-macros) |

### The two hard rules

1. **The data source decides the query language.** A panel's target is only understood by the data source attached to it. Prometheus `expr` is PromQL; Loki `expr` is LogQL (same field name, different language); SQL `rawSql`; Tempo `query` is TraceQL or a TraceQL metrics pipeline; Elasticsearch `query` + `queryType`; CloudWatch uses structured fields; Azure Monitor and GCP use structured target objects.
2. **Grafana does not keep history.** Every refresh runs your query against the data source for the selected time range. Metrics/traces/logs stores return trends; SQL catalog views and resource APIs return **current snapshots** (one value → use stat/table/gauge/pie, not time series).

---

## 2. Repository map

| Folder | Plugin (ID) | What it contains |
|---|---|---|
| [`grafana/`](.) | — | this guide, cheat sheet, starter template, provisioning YAMLs |
| [`prometheus/`](../prometheus/) | `prometheus` | 5 dashboards (fleet, Linux hosts, containers, Kubernetes, metric explorer), ~190-recipe PromQL library, 20 recording + 31 alerting rules |
| [`loki/`](../loki/) | `loki` | Logs overview dashboard, LogQL library, ruler alert + recording rules |
| [`tempo/`](../tempo/) | `tempo` | Traces dashboard (TraceQL search + TraceQL metrics), TraceQL library, span-metric alert rules |
| [`sql/`](../sql/) | `grafana-postgresql-datasource`, `mysql`, `mssql` | PostgreSQL live dashboard + SQL libraries for all three engines (macros, `$__timeGroupAlias`, variables) |
| [`elasticsearch/`](../elasticsearch/) | `elasticsearch` | Logs & metrics dashboard (Lucene/DSL/ES\|QL), query library |
| [`influxdb/`](../influxdb/) | `influxdb` | Flux/InfluxQL dashboard, query library |
| [`cloudwatch/`](../cloudwatch/) | `cloudwatch` | AWS dashboard (EC2/EBS/ALB), CloudWatch query library (Metrics, SEARCH, Metrics Insights, Logs Insights) |
| [`azure-monitor/`](../azure-monitor/) | `grafana-azure-monitor-datasource` | Azure Logs/Metrics dashboard (KQL), KQL + metrics library |
| [`google-cloud-monitoring/`](../google-cloud-monitoring/) | `stackdriver` | GCP PromQL dashboard, query library |
| `tools/` | — | `build.mjs` (generate dashboards), `lib.mjs` (panel/board builders), `validate-rules.mjs`, `provision.mjs` (copy dashboards with placeholders replaced), `boards/<plugin>/*.mjs` (source of every dashboard) |

---

## 3. Importing a dashboard (30 seconds)

1. Open Grafana → **Dashboards → New → Import**.
2. **Upload dashboard JSON file** and pick a file from `<plugin>/dashboards/*.json`.
3. Grafana reads `__inputs` and shows one dropdown per data source placeholder (`Prometheus`, `Loki`, `PostgreSQL`, …). Pick an existing data source of that type.
4. Click **Import**. Variables load, panels query. If a panel is empty, open it in *Explore* with the same query — see the troubleshooting table of the plugin's README.

Why this is portable: every dashboard in the repo references data sources through placeholders such as `${DS_PROMETHEUS}` / `${DS_LOKI}` and declares them in `__inputs` with the plugin ID. The import dialog resolves them; nothing is hard-coded to a Grafana instance.

### 3.1 What to install alongside a dashboard

| Need | Steps |
|---|---|
| Metrics | install exporter → scrape it with Prometheus → add Prometheus data source → import `prometheus/dashboards/*.json` → load `prometheus/rules/*.yml` into Prometheus |
| Logs | ship logs to Loki → add Loki data source → import `loki/dashboards/logs-overview.json` → copy `loki/rules/alerting-rules.yml` to the ruler |
| Traces | send OTLP to Tempo → enable span-metrics/service-graph in Tempo → scrape Tempo's metrics with Prometheus → import `tempo/dashboards/traces-overview.json` |
| Database | create read-only monitoring user → add SQL data source → import `sql/dashboards/postgresql-database-overview.json` |
| Cloud | attach read-only IAM role/service account → add CloudWatch / Azure Monitor / GCP data source → import that folder's dashboard |

---

## 4. Provisioning (file-based, GitOps-friendly)

Grafana loads YAML from `/etc/grafana/provisioning/datasources/` and `/etc/grafana/provisioning/dashboards/` at startup. This folder ships ready files:

- **Data sources:** [`provisioning/datasources/*.yml`](provisioning/datasources/) — one per plugin, using uids `ds-prometheus`, `ds-loki`, `ds-tempo`, `ds-postgres`, `ds-mysql`, `ds-mssql`, `ds-elasticsearch`, `ds-influxdb`, `ds-cloudwatch`, `ds-azure-monitor`, `ds-gcp`. Secrets are read from environment variables (`${DB_PASSWORD}`, `${AWS_SECRET_ACCESS_KEY}`, …).
- **Dashboard provider:** [`provisioning/dashboards/provider.yml`](provisioning/dashboards/provider.yml) — loads every JSON under its `path`; with `foldersFromFilesStructure: true` each sub-folder becomes a Grafana folder.

**Placeholders must be replaced for provisioned dashboards** (there is no import dialog). Use the helper script — it copies every `<plugin>/dashboards/*.json` to an output folder and substitutes `${DS_*}` using the uid map (defaults match the provisioning YAMLs above):

```bash
node tools/provision.mjs --out ./dist/dashboards
# custom uids:
node tools/provision.mjs --out ./dist/dashboards --map DS_PROMETHEUS=prod-prom,DS_LOKI=prod-loki
```

Then mount `./dist/dashboards` at the provider's `path` (e.g. `/var/lib/grafana/dashboards`). A Docker Compose sketch:

```yaml
services:
  grafana:
    image: grafana/grafana:11.6.0        # 10.4+ works for these dashboards; Azure Monitor needs 12.3+
    environment:
      GF_SECURITY_ADMIN_PASSWORD: ${GRAFANA_PASSWORD}
      DB_PASSWORD: ${DB_PASSWORD}
    volumes:
      - ./grafana/provisioning:/etc/grafana/provisioning:ro
      - ./dist/dashboards:/var/lib/grafana/dashboards:ro
    ports: ["3000:3000"]
```

Exactly one pattern per dashboard: **import via UI with placeholders** *or* **provision with replaced uids**. Do not mix (the file provider overwrites UI edits when `allowUiUpdates` is false).

---

## 5. The starter template: `dashboards/starter-template.json`

A dashboard with **no data source** — every panel is Markdown, so it imports anywhere without prompts. Use it as a scratchpad or teaching aid:

- **Variables at the top** demonstrate the three most useful variable kinds: `$env` (custom picklist), `$service` (regex textbox, default `.*`), `$search` (free-text). They are referenced in the recipe cards so you can see the syntax.
- **Recipe cards** (Text panels) hold ready snippets for PromQL, LogQL, SQL and TraceQL plus a *golden signals* layout and a *publishing checklist*.
- **Converting a card into a working panel:** hover panel → *Edit* → change visualization type (e.g. to Time series) → pick the data source → replace the target with the snippet → *Apply*. That is the entire workflow used to build every dashboard in this repo.

> Text panels cannot hold live queries. When you convert a card, the Markdown stays in the panel description or is deleted.

---

## 6. Writing your own dashboard (practical workflow)

1. **Pick the question.** Start from the golden signals: latency, traffic, errors, saturation; add one row per audience (health → saturation → details → dependencies).
2. **Find the data in Explore first.** Build the query interactively with the data source open, verify labels, series names and values.
3. **Create the dashboard.** *New → New dashboard → Add visualization* → choose data source → paste the refined query.
4. **Add variables early.** Order: cluster/namespace/app/pod, or region/resource; chain them so each dropdown narrows the next. For Prometheus use `label_values(metric{prev="$prev"}, label)`; reuse an existing metric's labels; for Loki use *Label values* with a stream selector; for SQL return one column.
5. **Replace fixed ranges by built-ins** — `$__rate_interval` (Prometheus), `$__auto` (Loki), `$__interval` + macros (SQL), `$__timeFilter(TimeGenerated)` (Azure KQL), `$__period_auto` (CloudWatch).
6. **Configure the panel** — unit, thresholds, legend, min/max, stack for volume; pick the right visualization (`cheatsheet.md` §5).
7. **Add description** — one sentence per panel: what it shows + which exporter/metric/table it needs.
8. **Group into rows** — one collapsible row per layer, not one giant flat grid.
9. **Test the three states** — *All* selected, a single value, and an empty time range (panels must show *No data*, never an error).
10. **Export/share JSON** — *Dashboard settings → JSON model → Copy*; or in this repo add/edit `tools/boards/<plugin>/<slug>.mjs` and run `node tools/build.mjs --group <plugin>`.

---

## 7. Variables in depth (the part everyone gets wrong)

| Need | Correct form |
|---|---|
| Multi-value selector in Prometheus/Loki | `{label=~"$var"}` with variable *All* value `.*`; the value is regex-escaped automatically |
| Exact label match with arbitrary characters | `{label="${var:raw}"}` or `{label="$var"}` for single-select |
| SQL `IN` list | `WHERE x IN (${var:sqlstring})` (strings) or `(${var:csv})` (numbers or already formatted) |
| Variable query returns "options" | Prometheus: `label_values(metric{filter}, label)` or `query_result(...)`; Loki: label values (`type: 2`); SQL: one-column `SELECT`; CloudWatch: `regions()`, `dimension_values(...)` |
| Variable depends on another | reference the earlier variable in its query; ensure the earlier one refreshes *On dashboard load* |
| Textbox regex filter | default value `.*`, use `=~"$pattern"` — empty textbox can produce invalid regex in some data sources |
| Hide a variable | variable `hide: 2` (show label) or `hide: 1` (hide) — still interpolated |

More: [`cheatsheet.md` §3–§4](cheatsheet.md#3-template-variable-types).

---

## 8. Values used across this repository

| Convention | Value |
|---|---|
| Time range default | `now-6h` → `now` (SQL live snapshot dashboard: `now-1h`), refresh `30s`, time zone `browser` |
| Grid | 24 columns; stat `w:4-5 h:4-5`, gauge `w:5-6 h:8`, charts `w:12 h:8-9`, logs/full-width `w:24 h:12` |
| Panel ids | sequential from 1 per dashboard |
| Data source placeholders | `DS_PROMETHEUS`, `DS_LOKI`, `DS_TEMPO`, `DS_POSTGRES`, `DS_MYSQL`, `DS_MSSQL`, `DS_ELASTICSEARCH`, `DS_INFLUXDB`, `DS_CLOUDWATCH`, `DS_AZURE_MONITOR`, `DS_GCP` |
| Provisioned uids | `ds-prometheus`, `ds-loki`, `ds-tempo`, `ds-postgres`, `ds-mysql`, `ds-mssql`, `ds-elasticsearch`, `ds-influxdb`, `ds-cloudwatch`, `ds-azure-monitor`, `ds-gcp` |
| Dashboard links | each dashboard links the other dashboards of its plugin folder (`keepTime`, `includeVars`) |
| Panel descriptions | always filled: what it shows + data source requirement |
| `schemaVersion` | 39 (Grafana 10+; generated dashboards use only stable field config) |

---

## 9. Tooling for this repo

```bash
node tools/build.mjs                       # regenerate every <plugin>/dashboards/*.json from tools/boards/**
node tools/build.mjs --group loki          # one plugin only (prometheus | sql | grafana | loki | tempo | ...)
node tools/validate-rules.mjs              # syntax checks every <plugin>/rules/*.yml (tabs, expr blocks, brackets, severity)
node tools/provision.mjs --out ./dist      # copy dashboards with ${DS_*} replaced by provisioning uids
```

`tools/lib.mjs` has one helper per panel type:

| Helper | Panel |
|---|---|
| `row(title)` | row |
| `text(title, md, {w,h})` | Markdown text |
| `logs(title, targets, {w,h,…})` | logs |
| `ts(title, targets, {unit,stack,min,max,thresholds,w,h,description})` | time series |
| `stat(title, targets, {unit,thresholds,w,h,description,sparkline})` | stat |
| `gauge(title, targets, {unit,min,max,thresholds,w,h,description,valueField})` | gauge |
| `bar(title, targets, {unit,rows,valueField,…})` | bar gauge |
| `pie(title, targets, {unit,rows,…})` | pie chart |
| `table(title, targets, {unit,sortBy,…})` | table |
| `qvar(name,label,query,opts)`, `cvar(name,label,values)`, `tvar(name,label,value)` | template variables |

Targets for Prometheus/Loki use shorthand `T(expr, legend)` / `INSTANT(expr, legend)` / `TABLE(expr, legend)`; every other data source passes its native target object unchanged (see each plugin's `tools/boards/<plugin>/*.mjs`).

---

## 10. Operational conventions worth copying

- **Read-only monitoring credentials.** Never point a Grafana data source at a superuser or AWS `AdministratorAccess`; use `pg_monitor`, `PROCESS`, `VIEW SERVER STATE`, `Monitoring Reader`, `roles/monitoring.viewer`, read-only CloudWatch IAM policies.
- **Least dashboard permissions.** Anyone who can edit a dashboard with a SQL or CloudWatch Logs data source can run arbitrary queries with that data source's identity. Restrict *Editor*/*Admin* on those folders.
- **Version control the JSON, not UI edits.** In this repo the source of truth is `tools/boards/**/*.mjs`; exported JSON is generated. Direct UI edits are fine for experimentation, then port them back to the board module.
- **Dashboard description + panel descriptions** are part of the deliverable — on-call readers rely on them.
- **One question per panel.** If a title needs "and", split it into two panels.

---

## 11. Where to go next

| I want to monitor… | Go to |
|---|---|
| Hosts, containers, Kubernetes, anything with a `/metrics` endpoint | [`../prometheus/README.md`](../prometheus/README.md) |
| Application and infrastructure logs | [`../loki/README.md`](../loki/README.md) |
| Distributed traces, latency, service graph | [`../tempo/README.md`](../tempo/README.md) |
| PostgreSQL / MySQL / SQL Server internals | [`../sql/README.md`](../sql/README.md) |
| Elasticsearch / OpenSearch indices, logs | [`../elasticsearch/README.md`](../elasticsearch/README.md) |
| InfluxDB (Telegraf metrics) | [`../influxdb/README.md`](../influxdb/README.md) |
| AWS resources | [`../cloudwatch/README.md`](../cloudwatch/README.md) |
| Azure resources & Log Analytics | [`../azure-monitor/README.md`](../azure-monitor/README.md) |
| Google Cloud resources | [`../google-cloud-monitoring/README.md`](../google-cloud-monitoring/README.md) |
| The one-page reference | [`cheatsheet.md`](cheatsheet.md) |
