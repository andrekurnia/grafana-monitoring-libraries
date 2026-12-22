# Grafana Cheat Sheet — variables, macros, panels, units

One-page reference for everything that is **the same across every plugin pack**. Query-language specifics live in each plugin's own library: [`prometheus/promql-library.md`](../prometheus/promql-library.md), [`loki/logql-library.md`](../loki/logql-library.md), [`tempo/traceql-library.md`](../tempo/traceql-library.md), [`sql/`](../sql/README.md), [`elasticsearch/`](../elasticsearch/README.md), [`influxdb/`](../influxdb/README.md), [`cloudwatch/`](../cloudwatch/README.md), [`azure-monitor/`](../azure-monitor/README.md), [`google-cloud-monitoring/`](../google-cloud-monitoring/README.md).

---

## 1. Query lifecycle (same for every data source)

```
dashboard time range ─┐
template variables ────┼──► query string sent to data source ──► frames (rows × columns + time)
panel width ───────────┘                                              │
                                                                      ▼
                                                      fieldConfig (unit, thresholds, decimals)
                                                                      ▼
                                                                 panel rendering
```

Things Grafana interpolates **before** the query leaves Grafana:

- `$variable` / `${variable}` → current selection
- `${variable:format}` → formatted selection (see [§4](#4-variable-formatting-options))
- `$__from`, `$__to`, `$__interval`, `$__range`, … → time-range values
- Data-source **macros** (`$__timeFilter(col)`, `$__rate_interval`, `$__auto`, `$__period_auto`, …)

Things the **data source** computes: everything else, including the final time bucketing and rate windows.

---

## 2. Built-in variables and macros

### 2.1 Global (available in every data source)

| Variable | Value | Typical use |
|---|---|---|
| `$__from` | start of range, epoch **ms** | custom time filters (`ts >= $__from`) |
| `$__to` | end of range, epoch **ms** | custom time filters |
| `$__from:date` / `$__to:date` | formatted date | annotations, text panels |
| `$__interval` | step duration (e.g. `2m`) computed from range ÷ panel width | SQL `$__timeGroup(col, $__interval)`, InfluxQL `GROUP BY time($__interval)` |
| `$__interval_ms` | same, in ms (number) | arithmetic with epoch-ms columns |
| `$__range` | whole dashboard range as a duration (e.g. `6h`) | `count_over_time(...[$__range])`, totals |
| `$__range_s` / `$__range_ms` | range in seconds / ms (numbers) | rate math on counters |
| `$__rate_interval` | **Prometheus only** — interval ≥ 4× scrape interval and ≥ `$__interval` | `rate(x[$__rate_interval])` |
| `$__auto` | **Loki only** — step-sized range window | `rate({...} [$__auto])` |
| `$__period_auto` | **CloudWatch only** — period matching the panel size | `SEARCH ...` and Metrics Insights queries |
| `$__source` | **CloudWatch only** — OpenSearch data source name | OpenSearch SQL/PPL log queries |
| `$__timezone` | Grafana time zone (`UTC`, `Europe/Berlin`, …) | PostgreSQL `AT TIME ZONE '$__timezone'` |
| `$__dashboard`, `$__org`, `$__user` | metadata | text panels / links |
| `$__all` | the "All" sentinel value | advanced variable logic |

### 2.2 SQL macros (PostgreSQL, MySQL, MSSQL)

| Macro | Expands to |
|---|---|
| `$__timeFilter(col)` | `col BETWEEN <from> AND <to>` |
| `$__timeFrom()` / `$__timeTo()` | timestamp literal of range start / end |
| `$__timeGroup(col, $__interval)` | bucket expression (floor to interval) |
| `$__timeGroupAlias(col, $__interval)` | bucket expression **plus** `AS "time"` (first column of time-series results) |
| `$__unixEpochFilter(col)` | epoch-second `BETWEEN` |
| `$__unixEpochGroup(col, $__interval)` / `…Alias` | bucket on epoch-second columns |
| `$__timeEpoch(col)` | converts column to epoch-ms `time` column |

### 2.3 Azure Monitor (Log Analytics KQL)

`$__timeFilter(col)` (e.g. `| where $__timeFilter(TimeGenerated)`), `$__timeFrom()`, `$__timeTo()`, `$__contains`, `$__interval`. Grafana also sends the panel time range as the Log Analytics `timespan`; when the target sets `dashboardTime: true` Grafana additionally injects a `timeColumn` filter.

---

## 3. Template variable types

| Type | Dashboard JSON `type` | Use for | Example |
|---|---|---|---|
| **Query** | `query` | values from the data source (label values, SQL column, resource list) | Prometheus `label_values(node_uname_info, instance)`; Loki label values; SQL `SELECT datname FROM pg_database` |
| **Custom** | `custom` | fixed list (`prod,staging,dev`) | environment pickers |
| **Textbox** | `textbox` | free text / regex | `$search`, regex filters with default `.*` |
| **Constant** | `constant` | hidden fixed value | data source name, threshold constant (not interpolated like others) |
| **Interval** | `interval` | pick among time intervals | `1m,5m,1h` (rare — built-ins cover most) |
| **Data source** | `datasource` | pick a data source instance | `$datasource` for portable panels |
| **Ad hoc filters** | `adhoc` | label key/value dropdown (Prometheus/Loki) | quick filters without editing queries |
| **Filter variable** | (plugin feature) | multi-field filters | CloudWatch / Azure resource pickers |

Key properties of a query variable (JSON):

| Field | Meaning |
|---|---|
| `query` | plugin-specific query (string or structured object) |
| `definition` | human-readable text shown in edit UI |
| `refresh` | `0` never, `1` on dashboard load, `2` on time-range change |
| `multi` + `includeAll` | allow multiple selections / an *All* entry |
| `allValue` | value used for *All* — set `.*` when the query uses `=~` |
| `regex` | filter/transform options by regex (e.g. `/api-(.*)/`) |
| `sort` | `0` disabled, `1` asc, `2` desc, `3` alphabetical asc, … |
| `current` | current selection stored in the JSON |

Chaining variables: a variable's query may reference earlier variables (dropdown order = dependency order). Example Prometheus `label_values(up{job="$job"}, instance)`; Loki label values with stream `{namespace=~"$namespace"}`.

---

## 4. Variable formatting options

Used as `${variable:format}` (or `$variable` = default format).

| Format | Output | Use in |
|---|---|---|
| *(default)* | value, escaped for the data source; multi-value joined as the data source expects | most places |
| `raw` | exact text, no escaping | exact label matches `="${var:raw}"`; identifiers |
| `csv` | `a,b,c` | SQL `IN (${var:csv})` |
| `sqlstring` | `'a','b'` (quoted + escaped) | SQL `IN (${var:sqlstring})` |
| `singlequote` | `'a','b'` | SQL string lists |
| `doublequote` | `"a","b"` | identifiers |
| `pipe` | `a\|b` | regex alternation `(...)` |
| `regex` | regex-escaped value / alternation | label matchers `=~"${var:regex}"` |
| `text` | display text of selected options | titles, annotations |
| `json` | JSON-encoded value | raw JSON queries (Elasticsearch DSL) |
| `date` | date-formatted `$__from`/`$__to` | custom range math |
| `glob` | glob-escaped value | file paths |

Multi-value variables auto-format when used as `$var`: in PromQL/Loki `{$label=~"$var"}` becomes a regex alternation; in SQL without a format they are expanded per the data source's default (prefer explicit `:csv` or `:sqlstring`).

---

## 5. Panel type cheat sheet

| Panel | `type` | Best for | Key options / notes |
|---|---|---|---|
| **Time series** | `timeseries` | metrics over time, stacked volume | legend table with `mean/max/lastNotNull`, stacking, fill opacity, thresholds as lines |
| **Stat** | `stat` | one big number per series + trend | `reduceOptions.calcs: ['lastNotNull']`, sparkline, color mode `value`/`thresholds`/`none`, text mode `auto`/`value_and_name` |
| **Gauge** | `gauge` | percent/capacity 0–100 | min/max, thresholds as markers; use `reduceOptions.fields` regex to pick one column |
| **Bar gauge** | `bargauge` | ranking top N by one value | `displayMode: gradient/lcd/basic`, `values: true` (rows) for table-format data |
| **Table** | `table` | top-N lists, inventories, joins | column sort, cell inspect, `filterable`; numeric cell color from thresholds |
| **Pie chart** | `piechart` | share/composition | `pieType: donut/pie`; legend `values: ['value','percent']`; `values: true` for table rows |
| **Logs** | `logs` | log lines with time | sort order, dedup, wrap, show labels, Log details |
| **Text** | `text` | instructions, runbooks, scorecards | markdown mode, code blocks |
| **Row** | `row` | group panels into sections | `collapsed` to hide |
| **Heatmap** | `heatmap` | latency distributions, density | needs bucket data (`le` labels or table histogram) |
| **State timeline** | `state-timeline` | state changes (up/down, sync status) | discrete states per series |
| **Canvas / Node graph / Geomap** | `canvas`, `nodegraph`, `geomap` | diagrams, service topology, maps | optional service-graph panels (Tempo) |

### Field config: units you will actually use

| Unit id | Shows as | For |
|---|---|---|
| `percent` / `percentunit` | `12%` / `0.12` | ratios vs already-multiplied |
| `short` | `1.23K` | generic counts/rates |
| `bytes` (`decbytes`, `bits`) | `512 MB` | sizes |
| `Bps` / `binBps` | `12 MB/s` | throughput (`bytes_rate`, `rate(counter[..])`) |
| `s` / `ms` / `dtdurations` | seconds / ms / `3h 12m` | latency, uptime |
| `reqps` / `ops` | requests/s | request rates |
| `dateTimeAsIso` | ISO timestamp | table time columns |
| `none` | raw number | ratios you label yourself |

### Thresholds

`fieldConfig.defaults.thresholds = { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'yellow', value: 70 }, { color: 'red', value: 90 }] }` — the first step (`null`) is the base color; base should be the **good** value for rising metrics and the **bad** value for "green is high" metrics (cache hit ratio, availability). Colors: `green`, `yellow`, `orange`, `red`, `blue`, `purple`, `dark-green`, `dark-red`, `dark-orange`, `dark-yellow`, `semi-dark-*`.

---

## 6. Transformations quick list

Applied *after* data is fetched: *Panel → Edit → Transform data*.

| Transformation | Use for |
|---|---|
| *Add field from calculation* | unit conversion, ratio of two columns, prefix/suffix |
| *Join by field (outer)* | merge two queries into one table on a shared key |
| *Merge* | concatenate frames from multiple queries |
| *Organize fields* | hide/rename/reorder columns, set units per column |
| *Filter fields by regex / name* | drop noise columns |
| *Reduce* | collapse a frame to one row per series (`Last`, `Max`, …) |
| *Sort by* | top-N after a query |
| *Labels to fields* | pivot instant query results into a table (wide format) |
| *Convert field type* | string → number, string → time |
| *Group by* | aggregate rows by a column |
| *Rename by regex* | strip exporter suffixes from series names |

---

## 7. Data links and drills

- **Panel link:** *Panel → Data links* → URL `/d/<uid>/<slug>?var-namespace=${__url_time_range}&var-app=$app&from=${__from}&to=${__to}` — opens another dashboard with the same variables and time range.
- **Series link:** from label values — `${__field.labels.pod}`; `${__value.time}`; `${__data.fields["trace_id"]}`.
- **In-dashboard links** are exported as `dashboard.links`; the dashboards in this repo already link the other dashboards of the same plugin folder (`keepTime: true`, `includeVars: true`).
- **Derived fields** (data source setting, Loki/ES): regex on a field → clickable link to Tempo trace or another dashboard.

---

## 8. Provisioning files in this folder

| File | Provisions |
|---|---|
| [`provisioning/datasources/prometheus.yml`](provisioning/datasources/prometheus.yml) | Prometheus → uid `ds-prometheus` |
| [`provisioning/datasources/loki.yml`](provisioning/datasources/loki.yml) | Loki → `ds-loki` (+ trace_id derived field to Tempo) |
| [`provisioning/datasources/tempo.yml`](provisioning/datasources/tempo.yml) | Tempo → `ds-tempo` (+ logs/metrics/service-map links) |
| [`provisioning/datasources/postgresql.yml`](provisioning/datasources/postgresql.yml) | PostgreSQL → `ds-postgres` (type `grafana-postgresql-datasource`) |
| [`provisioning/datasources/mysql.yml`](provisioning/datasources/mysql.yml) | MySQL → `ds-mysql` |
| [`provisioning/datasources/mssql.yml`](provisioning/datasources/mssql.yml) | SQL Server → `ds-mssql` |
| [`provisioning/datasources/elasticsearch.yml`](provisioning/datasources/elasticsearch.yml) | Elasticsearch → `ds-elasticsearch` |
| [`provisioning/datasources/influxdb.yml`](provisioning/datasources/influxdb.yml) | InfluxDB (Flux) → `ds-influxdb` |
| [`provisioning/datasources/cloudwatch.yml`](provisioning/datasources/cloudwatch.yml) | AWS CloudWatch → `ds-cloudwatch` |
| [`provisioning/datasources/azure-monitor.yml`](provisioning/datasources/azure-monitor.yml) | Azure Monitor → `ds-azure-monitor` |
| [`provisioning/datasources/google-cloud-monitoring.yml`](provisioning/datasources/google-cloud-monitoring.yml) | Google Cloud Monitoring (type `stackdriver`) → `ds-gcp` |
| [`provisioning/dashboards/provider.yml`](provisioning/dashboards/provider.yml) | file provider that loads dashboards from a folder (`foldersFromFilesStructure: true`) |

Secret values use `${ENV_VAR}` placeholders — Grafana expands `$VAR` / `${VAR}` from its own process environment in provisioning files. Mount them at `/etc/grafana/provisioning/datasources/` and `/etc/grafana/provisioning/dashboards/`.

**Dashboards are not provisioned by these files yet** — they still contain `${DS_*}` placeholders. Two options:

1. **Import via UI** — placeholders are resolved by the import dialog (recommended for trying a pack).
2. **Provision from files** — run `node tools/provision.mjs --out <dir>` to copy every dashboard with `${DS_*}` replaced by the uids above (or your own `--map DS_LOKI=my-loki-uid`), then mount `<dir>` into the provider's `path`.

---

## 9. Dashboard JSON anatomy (what each key does)

| Key | Meaning |
|---|---|
| `__inputs` | placeholders (`${DS_PROMETHEUS}`) and the plugin each expects; used **only** by the import dialog, ignored once imported |
| `__requires` | Grafana/plugin/panel versions the dashboard needs |
| `uid` | stable URL id (`/d/<uid>`); ≤ 40 chars |
| `panels[]` | every panel + rows, each with `id`, `type`, `gridPos` (24-column grid), `datasource`, `targets[]`, `fieldConfig`, `options` |
| `templating.list[]` | variables (see [§3](#3-template-variable-types)) |
| `annotations.list[]` | annotation queries (built-in Grafana annotations + data-source events like CloudWatch alarms) |
| `links[]` | dashboard-level links (the sibling dashboards of the same folder) |
| `time`, `refresh`, `timezone` | defaults: `now-6h..now`, `30s`, browser time zone |
| `schemaVersion` | JSON schema version (39 = Grafana 10/11/12/13 style) |
| `tags`, `description` | discovery metadata |
| `version` | incremented by Grafana on save |

Panel shape used by every generated dashboard in this repo:

```json
{
  "id": 3,
  "type": "timeseries",
  "title": "CPU usage",
  "description": "what it shows and which metric is required",
  "datasource": { "type": "prometheus", "uid": "${DS_PROMETHEUS}" },
  "gridPos": { "h": 8, "w": 12, "x": 0, "y": 5 },
  "fieldConfig": { "defaults": { "unit": "percent", "thresholds": { "...": "..." } }, "overrides": [] },
  "options": { "legend": { "...": "..." }, "tooltip": { "mode": "multi" } },
  "targets": [
    { "refId": "A", "datasource": { "type": "prometheus", "uid": "${DS_PROMETHEUS}" },
      "expr": "avg by (instance) (100 - rate(node_cpu_seconds_total{mode=\"idle\"}[$__rate_interval]) * 100)", "legendFormat": "{{instance}}" }
  ]
}
```

---

## 10. Common errors and fixes

| Error / symptom | Cause | Fix |
|---|---|---|
| Panel: *Data source not found* | `${DS_*}` not replaced / data source uid mismatch | Re-import and map the prompt, or provision with `tools/provision.mjs --map` |
| Panel: *No data* with existing metrics | Selector labels don't match, or range too short | Run the expression in *Explore*; check label matchers; widen range |
| Query works in Explore but not in dashboard | Dashboard variables resolve to empty/`.*` wrong for the data source | Check `All` value (`.*` for regex), variable refresh = *On dashboard load* |
| *Templating variables failed to load* | Chained variable references a variable that is empty, or missing permission | Reorder variables, check the query in Explore |
| Time series shows one point / staircase | Fixed small window, or snapshot SQL query | Use `$__rate_interval`/`$__auto`/`$__interval`; for SQL snapshots use stat/table |
| *Exceeded maximum resolution of 11,000 points* | Long range + tiny step in Prometheus | Raise *Min step* or lower *Max data points* on the query; use `$__rate_interval` |
| Threshold colors look inverted | Rising metric = bad, falling metric = bad | Reorder threshold steps (base `green` + upper steps for rising; base `red` + lower step for falling like hit ratio) |
| Dashboard imports with *Cannot save dashboard: uid already exists* | Same `uid` already imported | Delete the old one or import with a new uid |
| Panel time is shifted | Browser time zone vs data source timestamps | Set dashboard `timezone` or use UTC columns (`timestamptz`) in SQL |
