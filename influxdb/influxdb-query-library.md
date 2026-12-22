# InfluxDB Query Library — Grafana × InfluxDB (Flux & InfluxQL)

Copy-paste queries for the Grafana **InfluxDB** data source (`pluginId: influxdb`): Flux for InfluxDB 2.x/3.x and InfluxQL for 1.x-compatible setups. Examples use standard Telegraf measurements (`cpu`, `mem`, `disk`, `net`, `system`) and the Grafana Flux macros.

## Contents

1. [Two languages in one data source](#1-two-languages-in-one-data-source)
2. [Grafana Flux macros](#2-grafana-flux-macros)
3. [Flux building blocks](#3-flux-building-blocks)
4. [Flux recipes by question](#4-flux-recipes-by-question)
5. [InfluxQL mode](#5-influxql-mode)
6. [Template variables](#6-template-variables)
7. [Panel target JSON](#7-panel-target-json)
8. [Alerting](#8-alerting)
9. [Troubleshooting](#9-troubleshooting)

---

## 1. Two languages in one data source

| Data source setting | Query language | Works with | Target fields |
|---|---|---|---|
| `version: Flux` | Flux | InfluxDB 2.x, InfluxDB 3 Core/Enterprise, 1.8 (with Flux) | `query` (raw Flux), `resultFormat` |
| `version: InfluxQL` | InfluxQL | InfluxDB 1.x, 2.x (compat endpoint), Cloud | `query`, `rawQuery: true`, `resultFormat` |

Set it once in the data source (*Connections → Data sources → InfluxDB → Query language*). The chosen language decides what the query editor sends; the shipped dashboard uses **Flux**.

---

## 2. Grafana Flux macros

Grafana interpolates these placeholders in every Flux query **before** sending it:

| Placeholder | Interpolated to | Use in |
|---|---|---|
| `v.timeRangeStart` | RFC3339 timestamp of the dashboard start | `range(start: v.timeRangeStart, ...)` |
| `v.timeRangeStop` | RFC3339 timestamp of the dashboard end | `range(..., stop: v.timeRangeStop)` |
| `v.windowPeriod` | duration matching range ÷ panel width (e.g. `5s`, `1m`) | `aggregateWindow(every: v.windowPeriod, ...)` |
| `v.defaultBucket` | the data source's *Default Bucket* | `from(bucket: v.defaultBucket)` |
| `v.organization` | the data source's *Organization* | rarely needed — the API client already scopes to it |
| `v.flux` | the Flux version | for version-specific syntax |

Write your Flux as if these were variables — do **not** hard-code bucket names or windows in reusable dashboards.

---

## 3. Flux building blocks

Every Flux query is a pipeline:

```flux
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "cpu" and r._field == "usage_idle")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> yield(name: "cpu_idle")
```

| Stage | What it does | Typical use |
|---|---|---|
| `from(bucket: ...)` | select bucket | `v.defaultBucket` or literal `"prod-metrics"` |
| `range(start:, stop:)` | time filter (mandatory!) | `v.timeRangeStart` / `v.timeRangeStop` |
| `filter(fn: (r) => ...)` | row filter on `_measurement`, `_field`, tags | `r._measurement == "cpu" and r._field == "usage_idle"` |
| `aggregateWindow(every:, fn:, createEmpty: false)` | windowed aggregation producing a time series | `fn: mean`/`max`/`min`/`last`/`sum`/`count` |
| `derivative(unit: 1s, nonNegative: true)` | per-second rate of a counter | network bytes, disk IO |
| `map(fn: (r) => ({ r with _value: ... }))` | transform values | `100.0 - r._value` (idle → usage) |
| `group(columns: [...])` | regroup series | `group(columns: ["host"])` to merge CPU cores per host |
| `last()` / `first()` | keep latest/oldest row per table | snapshots for Stat panels |
| `mean()` / `sum()` / `max()` after `group()` | collapse to a single value | pooled stats |
| `keep(columns: [...])` / `drop(...)` | column projection | tidy table outputs |
| `yield(name: "...")` | name the result stream | multiple results per query |
| `union(tables: [a, b])` | merge two streams | combine metrics into one chart |

**Remember:** InfluxDB stores tags as columns (`host`, `cpu`, `interface`, `path`, `device`, `container_name`); the value is always `_value`; time is `_time`.

---

## 4. Flux recipes by question

### 4.1 CPU

```flux
// CPU usage per host (usage_idle is cumulative idle %; invert it)
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "cpu" and r._field == "usage_idle")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> map(fn: (r) => ({ r with _value: 100.0 - r._value }))

// CPU usage per host, averaged over CPU cores (merge per-core series)
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "cpu" and r._field == "usage_idle")
  |> group(columns: ["host", "_measurement", "_field"])
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> map(fn: (r) => ({ r with _value: 100.0 - r._value }))
```

### 4.2 Memory

```flux
// memory used % per host
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "mem" and r._field == "used_percent")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)

// memory bytes used per host (raw "used" field, unit: bytes)
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "mem" and r._field == "used")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)

// available = total - used: pivot both fields side by side, then compute
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "mem" and (r._field == "used" or r._field == "total"))
  |> pivot(rowKey: ["_time", "host"], columnKey: ["_field"], valueColumn: "_value")
  |> map(fn: (r) => ({ r with _value: r.total - r.used }))
  |> keep(columns: ["_time", "host", "_value"])
```

### 4.3 Disk

```flux
// disk usage % per host/path/device
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "disk" and r._field == "used_percent")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)

// disk IO read/write bytes per second per device
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "diskio" and (r._field == "read_bytes" or r._field == "write_bytes"))
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> derivative(unit: 1s, nonNegative: true)
```

### 4.4 Network

```flux
// bytes/s received per host/interface (exclude loopback)
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "net" and r._field == "bytes_recv" and r.interface != "lo")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> derivative(unit: 1s, nonNegative: true)

// both directions in one query: union of two streams
recv = from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "net" and r._field == "bytes_recv" and r.interface != "lo")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> derivative(unit: 1s, nonNegative: true)
sent = from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "net" and r._field == "bytes_sent" and r.interface != "lo")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> derivative(unit: 1s, nonNegative: true)
union(tables: [recv, sent])
```

### 4.5 System / processes

```flux
// load average
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "system" and r._field == "load1")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)

// uptime per host (seconds) — latest value table
from(bucket: v.defaultBucket)
  |> range(start: -10m)
  |> filter(fn: (r) => r._measurement == "system" and r._field == "uptime")
  |> last()

// running user processes per host
from(bucket: v.defaultBucket)
  |> range(start: -10m)
  |> filter(fn: (r) => r._measurement == "processes" and r._field == "running")
  |> last()
```

### 4.6 Single numbers (Stat / Gauge panels)

```flux
// average latest CPU usage across all hosts
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "cpu" and r._field == "usage_idle")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> map(fn: (r) => ({ r with _value: 100.0 - r._value }))
  |> last()
  |> group()
  |> mean()
  |> keep(columns: ["_value"])
```

### 4.7 Grouping, top N, tables

```flux
// total bytes received in range per host (table)
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "net" and r._field == "bytes_recv" and r.interface != "lo")
  |> group(columns: ["host"])
  |> sum()
  |> keep(columns: ["host", "_value"])
  |> sort(columns: ["_value"], desc: true)
  |> limit(n: 10)

// latest value per host as a table (one row per host)
from(bucket: v.defaultBucket)
  |> range(start: -10m)
  |> filter(fn: (r) => r._measurement == "mem" and r._field == "used_percent")
  |> last()
  |> group(columns: ["host", "_field"])
```

### 4.8 Custom application measurement

```flux
// custom measurement "orders" with fields count, failed; tags region, service
from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r._measurement == "orders" and r._field == "failed")
  |> filter(fn: (r) => r.region == "apac")
  |> aggregateWindow(every: v.windowPeriod, fn: sum, createEmpty: false)
```

---

## 5. InfluxQL mode

When the data source uses **InfluxQL**, write SQL-like queries and let Grafana expand `$timeFilter` and `$__interval` (target `rawQuery: true`, `resultFormat: "time_series"`).

```sql
-- CPU usage over time (Telegraf 1.x)
SELECT 100 - mean("usage_idle") AS "cpu"
FROM "telegraf"."autogen"."cpu"
WHERE $timeFilter AND "cpu" = 'cpu-total'
GROUP BY time($__interval), "host" fill(null)

-- memory used % per host
SELECT mean("used_percent") AS "mem"
FROM "telegraf"."autogen"."mem"
WHERE $timeFilter
GROUP BY time($__interval), "host" fill(null)

-- network bytes/s per host (derivative of counter)
SELECT non_negative_derivative(mean("bytes_recv"), 1s) AS "rx"
FROM "telegraf"."autogen"."net"
WHERE $timeFilter AND "interface" != 'lo'
GROUP BY time($__interval), "host" fill(null)

-- latest value per host (table / stat)
SELECT last("used_percent") AS "used"
FROM "telegraf"."autogen"."mem"
WHERE $timeFilter
GROUP BY "host"

-- templating with variables (single value)
SELECT mean("usage_idle") FROM "telegraf"."autogen"."cpu"
WHERE $timeFilter AND "host" =~ /^$host$/
GROUP BY time($__interval) fill(null)

-- regex on a multi-value variable
SELECT mean("used_percent") FROM "telegraf"."autogen"."mem"
WHERE $timeFilter AND "host" =~ /^($host)$/
GROUP BY time($__interval), "host" fill(null)
```

InfluxQL Grafana specifics:

| Item | Meaning |
|---|---|
| `$timeFilter` | expands to `time >= '...' AND time <= '...'` — required in every `WHERE` |
| `$__interval` | auto bucket size; use in `GROUP BY time($__interval)` |
| `$__interval_ms` | interval in ms |
| `fill(null)` / `fill(0)` / `fill(previous)` | gap filling |
| `GROUP BY time(...), "tag"` | one series per tag value |
| `tz('UTC')` | time zone of bucket boundaries |
| `WHERE "tag" =~ /^($var)$/` | multi-value variable (pipe-separated inside anchored regex) |
| InfluxQL variable query | `SHOW TAG VALUES FROM "cpu" WITH KEY = "host"` or `SHOW MEASUREMENTS` |

---

## 6. Template variables

### 6.1 Flux mode

In Flux data sources, query variables run Flux that must return a single `_value` column (use `keep(columns: ["_value"])`):

```flux
// list hosts
import "influxdata/influxdb/schema"
schema.tagValues(bucket: v.defaultBucket, tag: "host", start: -7d)

// list measurements
import "influxdata/influxdb/schema"
schema.measurements(bucket: v.defaultBucket, start: -7d)

// list buckets (in a bucket variable)
buckets()
  |> filter(fn: (r) => r.name !~ /^_/)
  |> rename(columns: {name: "_value"})
  |> keep(columns: ["_value"])
```

Textbox variables work in any mode: e.g. `$host` (default `.*`) used as `/^${host:regex}$/` (multi/all aware) or `r.host == "${host}"` for an exact tag match.

### 6.2 InfluxQL mode

```sql
SHOW TAG VALUES FROM "cpu" WITH KEY = "host"
SHOW MEASUREMENTS
SHOW TAG KEYS
```

Store as a query variable; Grafana restricts and interpolates the returned values into `$host`.

---

## 7. Panel target JSON

Flux (as stored in dashboards generated by this repo):

```json
{
  "refId": "A",
  "datasource": { "type": "influxdb", "uid": "${DS_INFLUXDB}" },
  "query": "from(bucket: v.defaultBucket)\n  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)\n  |> filter(fn: (r) => r._measurement == \"cpu\" and r._field == \"usage_idle\")\n  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)",
  "resultFormat": "time_series"
}
```

Use `"resultFormat": "table"` for Stat/Table panels when the Flux result is a table of buckets (e.g. `last()` per host).

InfluxQL raw query:

```json
{
  "refId": "A",
  "datasource": { "type": "influxdb", "uid": "${DS_INFLUXDB}" },
  "query": "SELECT mean(\"usage_idle\") FROM \"telegraf\".\"autogen\".\"cpu\" WHERE $timeFilter GROUP BY time($__interval) fill(null)",
  "rawQuery": true,
  "resultFormat": "time_series"
}
```

`resultFormat` values: `time_series` (numbers over time), `table` (rows/columns — tables, stats), `logs` (log lines, InfluxDB 3).

---

## 8. Alerting

InfluxDB queries are commonly used with **Grafana-managed alert rules**:

1. New alert rule → query the InfluxDB data source with a Flux query that returns a time series per series you want to alert on (e.g. disk used_percent).
2. Reduce (`last`) → condition `IS ABOVE 90` → evaluate every `1m` for `5m`.
3. Add labels (`severity: warning`) and annotations.

For simple "single value" alerts use a Flux pipeline ending in `|> last() |> group() |> max() |> keep(columns: ["_value"])` with a *Classic condition* or reduce on that query.

---

## 9. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `failed to initialize execute state: could not find bucket` | Data source has no *Default Bucket* | Set it in the data source or replace `v.defaultBucket` with `"your-bucket"` |
| Query returns nothing | Missing `|> range(...)`, wrong `_measurement`/`_field` names | Add `range(start: v.timeRangeStart, stop: v.timeRangeStop)`; check names with *Explore → build query* or `schema.measurements()` |
| `undefined identifier v` | Query is not being run through the Flux data source (e.g. pasted in InfluxQL mode) | Set the data source query language to Flux |
| Many series (one per CPU core) | Tag `cpu` splits series | `|> group(columns: ["host"])` after filter or filter `r.cpu == "cpu-total"` |
| Counter charts look like ramps | Counter fields (`bytes_recv`, …) not derived | `|> derivative(unit: 1s, nonNegative: true)` |
| Stat panel shows many values | Flux returned one row per host | End with `|> last() |> group() |> mean()` (or `max()`) `|> keep(columns: ["_value"])` |
| `$host` regex doesn't filter | Variable other than textbox with regex value | Use a textbox default `.*`; reference as `/^${host:regex}$/` |
| InfluxQL: *error parsing query: found EOF, expected identifier* | Missing `$timeFilter` or wrong database/bucket in `FROM` | Add `WHERE $timeFilter`, fix the `"db"."rp"."measurement"` path |

---

See [`README.md`](README.md) for the dashboard guide and [`../grafana/cheatsheet.md`](../grafana/cheatsheet.md) for shared Grafana concepts.
