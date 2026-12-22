# Grafana × InfluxDB — Template Pack

Time-series dashboard, Flux/InfluxQL query library and target-format reference for the Grafana **InfluxDB** data source (`pluginId: influxdb`).

```
influxdb/
  README.md                       ← you are here: how Grafana queries InfluxDB, dashboard guide, setup, troubleshooting
  influxdb-query-library.md       Flux recipes (Telegraf + custom measurements), InfluxQL mode, variables, target JSON, alerting
  dashboards/
    telegraf-overview.json        Host Metrics Overview — 9 query panels (3 stats + 6 time series) + notes card
```

Generated from [`tools/boards/influxdb/telegraf-overview.mjs`](../tools/boards/influxdb/telegraf-overview.mjs); rebuild with `node tools/build.mjs --group influxdb`.

---

## 1. How Grafana queries InfluxDB (the mental model)

The InfluxDB data source has **two query languages**, chosen in the data source settings:

| Mode | Language | Syntax | Time handling by Grafana |
|---|---|---|---|
| **Flux** (default in the shipped dashboard) | `from() |> range() |> filter() |> aggregateWindow()` | functional pipeline | replaces `v.timeRangeStart`, `v.timeRangeStop`, `v.windowPeriod`, `v.defaultBucket`, `v.organization` |
| **InfluxQL** (InfluxDB 1.x) | `SELECT … WHERE $timeFilter GROUP BY time($__interval)` | SQL-like | expands `$timeFilter`, `$__interval` |

Key data model facts:

- Data lives in **measurements** (like tables) with **fields** (numeric/string values) and **tags** (indexed dimensions: `host`, `interface`, `path`, …). In Flux, each row has `_measurement`, `_field`, `_value`, `_time` plus tag columns.
- Flux queries **must** include `range(start:, stop:)` — Grafana does not add a time range.
- Counters (`net.bytes_recv`, `diskio.*_bytes`) are cumulative → apply `derivative(unit: 1s, nonNegative: true)` to get a rate.
- `<resultFormat>` on the target: `time_series` → charts; `table` → tables/stats; `logs` → log lines (InfluxDB 3).

---

## 2. Before you import

1. **Data source** — *Connections → Data sources → InfluxDB*: URL `http://influxdb:8086`, **Query language: Flux**, Organization, Default Bucket (`telegraf`), API token; or provision from [`../grafana/provisioning/datasources/influxdb.yml`](../grafana/provisioning/datasources/influxdb.yml) (uid `ds-influxdb`).
2. **Data** — the dashboard expects **Telegraf** default inputs stored in the data source's default bucket: `cpu` (`usage_idle`), `mem` (`used_percent`), `disk` (`used_percent`), `net` (`bytes_recv`, `bytes_sent`, tag `interface`), `system` (`load1`), and the `host` tag. Telegraf default config ships all of them; if your measurement names differ, edit the `filter` lines in the board source.
3. **Import** — *Dashboards → New → Import* → `influxdb/dashboards/telegraf-overview.json` → map `${DS_INFLUXDB}`.

---

## 3. Dashboard: `telegraf-overview.json`

### 3.1 Variables

| Variable | Type | Default | Purpose |
|---|---|---|---|
| `Host regex` (`$host`) | Textbox | `.*` | inserted in Flux as `r.host =~ /^${host:regex}$/` — `.*` = all hosts, `web-01` = one, `web-.*` = pattern |

Using a textbox keeps the dashboard importable without querying tags at load time. To turn it into a dropdown, add a Flux query variable (`schema.tagValues(bucket: v.defaultBucket, tag: "host", start: -7d)`) — see [`influxdb-query-library.md` §6](influxdb-query-library.md#6-template-variables).

### 3.2 Panels

| Row | Panel | Type | Flux query shape | Notes |
|---|---|---|---|---|
| Host Summary | Avg CPU Usage | stat | `cpu.usage_idle` → window mean → `100 - value` → `last() \|> group() \|> mean()` | pooled across hosts; yellow 70, red 90 |
| | Avg Memory Used | stat | `mem.used_percent` → window mean → pooled mean | yellow 80, red 90 |
| | Max Disk Used | stat | `disk.used_percent` → window mean → pooled `max()` | fullest filesystem of any selected host |
| Time Series | CPU Usage % by Host | timeseries | `cpu.usage_idle` → `100 - value` | one line per host (per CPU tag if not grouped) |
| | Memory Used % by Host | timeseries | `mem.used_percent` window mean | |
| | Disk Used % by Path | timeseries | `disk.used_percent` window mean | max 100; one line per path/device |
| | Network Received (bytes/s) | timeseries | `net.bytes_recv` → `derivative(unit: 1s, nonNegative: true)` | loopback excluded; unit Bps |
| | Network Sent (bytes/s) | timeseries | `net.bytes_sent` → derivative | loopback excluded |
| | System Load (1m) by Host | timeseries | `system.load1` window mean | compare with CPU count; yellow 4, red 8 |

All Flux queries share the head:

```flux
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r.host =~ /^${host:regex}$/)
```

### 3.3 Reading it like an operator

1. **Stats row** gives the current worst/average state across the selected hosts — if *Max Disk Used* is yellow/red, switch to *Disk Used % by Path* and set `$host` to the offending host.
2. **Network charts** are bytes/s; a flat zero line means the interface filter (`interface != "lo"`) doesn't match your naming or traffic is idle.
3. **System Load** is meaningful relative to vCPU count — pair with the Prometheus Linux hosts dashboard if you have node_exporter too.

---

## 4. Provisioning checklist

- [ ] InfluxDB reachable, token valid (`read` on the bucket), *Save & test* passes.
- [ ] Data source query language = **Flux**; Organization + Default Bucket set.
- [ ] Data present: Explore → `from(bucket: "telegraf") |> range(start: -5m) |> limit(n: 5)` returns rows.
- [ ] Host tag exists on rows (Telegraf default). If your setup renamed it, edit `r.host` in the board.
- [ ] Dashboard imported with `${DS_INFLUXDB}` mapped.
- [ ] Textbox `$host` = `.*` shows all hosts; try a single host name.

## 5. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| All panels *No data* | Wrong default bucket, or data not in it | Set Default Bucket in the data source; check row timestamps with the Explore query above |
| Stats show *NaN* or many values | Flux returned one row per host / series | Ensure the Stat query ends with `\|> last() \|> group() \|> mean() \|> keep(columns: ["_value"])` (as in the board) |
| `undefined identifier v` / syntax error | Data source is in InfluxQL mode, or the query is pasted into a SQL panel | Set query language to Flux |
| `host` filter matches nothing | No `host` tag, or hosts named differently | Remove the host filter or change `r.host` to your tag |
| CPU lines around 10–30% that never move much | Per-core series vs host | Add `\|> group(columns: ["host"])` or filter `r.cpu == "cpu-total"` |
| Network charts ramp upward forever | Counter not derived | Keep `derivative(unit: 1s, nonNegative: true)` after `aggregateWindow` |
| InfluxQL users | Dashboard is Flux-only | Use `influxdb-query-library.md` §5 InfluxQL queries to recreate panels |

## 6. Extending

Edit [`tools/boards/influxdb/telegraf-overview.mjs`](../tools/boards/influxdb/telegraf-overview.mjs) and run:

```bash
node tools/build.mjs --group influxdb
```

Recipes and the InfluxQL alternative: [`influxdb-query-library.md`](influxdb-query-library.md). Shared Grafana concepts: [`../grafana/README.md`](../grafana/README.md), [`../grafana/cheatsheet.md`](../grafana/cheatsheet.md).
