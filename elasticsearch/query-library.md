# Elasticsearch Query Library — Grafana × Elasticsearch / OpenSearch

Copy-paste query patterns for the Grafana **Elasticsearch** data source: Lucene query strings, the metric/bucket aggregation model behind every panel, raw Query DSL, ES|QL, log panels and template variables. Applies to Elasticsearch and OpenSearch (the same plugin).

## Contents

1. [The three query modes](#1-the-three-query-modes)
2. [Lucene query syntax](#2-lucene-query-syntax)
3. [Panel target model: metrics and bucket aggregations](#3-panel-target-model-metrics-and-bucket-aggregations)
4. [Metrics reference](#4-metrics-reference)
5. [Bucket aggregations reference](#5-bucket-aggregations-reference)
6. [Query DSL mode](#6-query-dsl-mode)
7. [ES|QL queries](#7-esql-queries)
8. [Logs panels](#8-logs-panels)
9. [Template variables](#9-template-variables)
10. [Recipes by question](#10-recipes-by-question)
11. [Alerting with Elasticsearch queries](#11-alerting-with-elasticsearch-queries)
12. [Troubleshooting](#12-troubleshooting)

---

## 1. The three query modes

| Mode | Target `queryType` | Written in | Best for |
|---|---|---|---|
| **Lucene** (default) | `lucene` | Lucene query string + Grafana metrics/buckets | almost everything: logs, counts, terms, percentiles |
| **Query DSL** | `dsl` | raw Elasticsearch JSON | queries the visual builder cannot express (scripts, nested, function_score) |
| **ES\|QL** | `esql` | Elasticsearch pipe query language (ES 8.11+ / OpenSearch 2.14+ partial) | aggregations, table results, joins/lookups in recent ES |

Every target also has `timeField` (default `@timestamp`) — Grafana adds a range filter on it automatically for Lucene and ES|QL queries.

---

## 2. Lucene query syntax

```lucene
*:*                                   # match everything
level:ERROR                           # field equals term (analyzed field: token match)
level:(ERROR OR FATAL)                # grouping
level:ERROR OR level:FATAL            # same without grouping
status:5*                             # wildcard (status starts with 5)
message:"connection refused"          # exact phrase
message:"timeout" AND service:checkout  # AND (uppercase mandatory)
-error OR info                        # NOT / OR
level:ERROR AND NOT host:test-*
duration:[500 TO 1000]                # inclusive range
duration:{500 TO *}                   # exclusive lower bound, open upper
@timestamp:[now-15m TO now]           # date math
_exists_:trace_id                     # field exists (Lucene: _exists_:field)
trace_id:/[0-9a-f]{32}/               # regex (slow)
service.name:checkout                 # dotted field names
service\.name:checkout                # escape dots inside field names when needed
```

Rules that prevent surprises:

- **Boolean operators must be UPPERCASE**: `AND`, `OR`, `NOT`, `TO`; `&&`, `||`, `!` also work. Lowercase `and` is treated as text.
- **`: ` vs `:`** — no space around the colon: `level:ERROR`, not `level: ERROR`.
- **Special characters** `+ - = && || > < ! ( ) { } [ ] ^ " ~ * ? : \ /` must be escaped with `\` when used as literal text inside terms: `message:\(500\)`.
- **Text vs keyword fields:** term queries on analyzed text fields match tokens (lowercased, etc.), on `keyword` fields match exactly. If `level:ERROR` finds nothing, try `level:error`, `level.keyword:ERROR`, or `level:"ERROR"`.
- **Wildcards cannot start with `*`** in Lucene (`*error` is expensive/disallowed on some versions). Use `*error*`? Leading wildcards are allowed in query_string but slow; prefer n-grams or `message:error`.
- **Grafana variables** interpolate directly: `level:$level`, `service.name:"$service"`, `trace_id:$trace_id`.

---

## 3. Panel target model: metrics and bucket aggregations

A Lucene target is a JSON object with the query and two lists:

```json
{
  "queryType": "lucene",
  "query": "level:(ERROR OR FATAL)",
  "timeField": "@timestamp",
  "metrics": [{ "id": "1", "type": "count" }],
  "bucketAggs": [
    { "id": "2", "type": "date_histogram", "field": "@timestamp", "settings": { "interval": "auto" } },
    { "id": "3", "type": "terms", "field": "service.name.keyword", "settings": { "size": "10", "order": "desc", "orderBy": "_count" } }
  ]
}
```

### What shape do you get?

| `bucketAggs` | Result in Grafana | Fits panels |
|---|---|---|
| *(none)* + one metric | **one number** for the time range | Stat, Gauge |
| `date_histogram` + count | time series (documents per bucket) | Time series, Bar chart |
| `date_histogram` + `terms` | one time series per term | Time series (stacked), Table |
| `terms` (no date histogram) + count | one row per term | Bar gauge, Pie, Table |
| `date_histogram` + `terms`(level) + `terms`(service) | nested multi-series | Table (with transformations) |
| `date_histogram` + `percentiles` / `extended_stats` | time series of the percentile columns | Time series, Stat |
| `logs` metric | raw documents | **Logs** panel |

---

## 4. Metrics reference

```json
"metrics": [{ "id": "1", "type": "<type>", "field": "<numeric or string field>", "settings": { } }]
```

| `type` | Returns | Needs `field` | Notes |
|---|---|---|---|
| `count` | document count | no | default |
| `avg` | average | numeric | e.g. `duration_ms` |
| `sum` | sum | numeric | e.g. `bytes` |
| `min` / `max` | extremes | numeric | |
| `cardinality` | distinct count (approx.) | keyword/any | e.g. unique users: `user.id` |
| `percentiles` | p1, p25, p50, p75, p95, p99 (configurable) | numeric | `"settings": {"percents": ["50", "95", "99"]}` |
| `extended_stats` | avg, sum, min, max, stddev, count | numeric | |
| `raw_document` | raw docs (deprecated → use logs) | no | |
| `logs` | log lines | no | `"settings": {"limit": "500"}` |
| `top_metrics` | latest value of fields per bucket | fields list | `"settings": {"metrics": [{"field": "..."}], "orderBy": "@timestamp"}` |

Examples:

```json
// p95 latency over time
{ "id": "1", "type": "percentiles", "field": "duration_ms", "settings": { "percents": ["95"] } }

// average CPU per time bucket
{ "id": "1", "type": "avg", "field": "system.cpu.pct" }

// unique users per time bucket
{ "id": "1", "type": "cardinality", "field": "user.id" }
```

---

## 5. Bucket aggregations reference

| `type` | `settings` | Purpose |
|---|---|---|
| `date_histogram` | `{"interval": "auto", "min_doc_count": "1"}` | time buckets. `interval` values: `auto`, `second`, `minute`, `10m`, `hour`, `day`, `week`, `month`, `quarter`, `year` |
| `terms` | `{"size": "10", "order": "desc", "orderBy": "_count"}` | group by field values. Use `.keyword` sub-fields for text fields. `orderBy` can be `_term` or a metric id |
| `filters` | `{"queries": ["GET", "POST", "-DELETE"]}` | static boolean buckets (prefix `-` = negate); each filter becomes a series |
| `range` | `{"ranges": [{"to": 100}, {"from": 100, "to": 500}, {"from": 500}], "field": "duration_ms"}` | numeric range buckets |
| `histogram` | `{"interval": "100"}` + `field` | fixed-width numeric buckets |
| `terms` → nested `date_histogram` | — | terms first, then time inside each term |

Order matters: `bucketAggs[0]` is the outermost bucket. Typical time-series by term:

```json
"bucketAggs": [
  { "id": "2", "type": "date_histogram", "field": "@timestamp", "settings": { "interval": "auto" } },
  { "id": "3", "type": "terms", "field": "level.keyword", "settings": { "size": "10", "order": "desc", "orderBy": "_count" } }
]
```

Terms bucket for a dashboard pie/bar gauge (no date histogram):

```json
"metrics": [{ "id": "1", "type": "count" }],
"bucketAggs": [{ "id": "2", "type": "terms", "field": "service.name.keyword", "settings": { "size": "10", "order": "desc", "orderBy": "_count" } }]
```

---

## 6. Query DSL mode

Set `"queryType": "dsl"` and put raw Elasticsearch JSON in `"query"`. **Grafana does not add a time filter** — include it yourself with `$__from` / `$__to` (epoch **ms**):

```json
{
  "queryType": "dsl",
  "timeField": "@timestamp",
  "query": "{\"query\":{\"bool\":{\"filter\":[{\"range\":{\"@timestamp\":{\"gte\":\"$__from\",\"lte\":\"$__to\"}}},{\"term\":{\"level.keyword\":\"ERROR\"}}]}},\"aggs\":{\"per_minute\":{\"date_histogram\":{\"field\":\"@timestamp\",\"fixed_interval\":\"1m\"}}},\"size\":0}"
}
```

Easier to read (unescaped) — this is what the `query` string contains:

```json
{
  "query": {
    "bool": {
      "filter": [
        { "range": { "@timestamp": { "gte": "$__from", "lte": "$__to" } } },
        { "term": { "level.keyword": "ERROR" } }
      ]
    }
  },
  "aggs": { "per_minute": { "date_histogram": { "field": "@timestamp", "fixed_interval": "1m" } } },
  "size": 0
}
```

Recipes:

| Need | DSL snippet |
|---|---|
| Wildcard / regexp | `{"regexp":{"service.name.keyword":"check.*"}}` |
| Exists | `{"exists":{"field":"trace_id"}}` |
| Range on number | `{"range":{"duration_ms":{"gte":500}}}` |
| Terms agg top N | `"aggs":{"top":{"terms":{"field":"service.name.keyword","size":10}}}` |
| Percentiles | `"aggs":{"p95":{"percentiles":{"field":"duration_ms","percents":[95]}}}` |
| Scripted field | `"script":{"source":"doc['bytes'].value > 1000"}` |
| Get raw hits for logs | `"size":500`, `"sort":[{"@timestamp":"desc"}]` |

---

## 7. ES|QL queries

`{"queryType":"esql","query":"FROM logs-* | ..."}` — Grafana adds the `@timestamp` time filter automatically when the index has that field. ES|QL needs **Elasticsearch 8.11+** (OpenSearch support is partial).

```esql
// document count over time
FROM logs-*
| STATS docs = COUNT(*) BY bucket = BUCKET(@timestamp, 30s)
| SORT bucket

// top 10 services by error count
FROM logs-*
| WHERE level IN ("ERROR", "FATAL")
| STATS errors = COUNT(*) BY service.name
| SORT errors DESC
| LIMIT 10

// error rate per service
FROM logs-*
| EVAL is_error = CASE(level IN ("ERROR", "FATAL"), 1, 0)
| STATS total = COUNT(*), errors = SUM(is_error) BY service.name
| EVAL error_rate = errors / total
| SORT error_rate DESC
| LIMIT 20

// p95 latency per route
FROM app-metrics-*
| STATS p95 = PERCENTILE(duration_ms, 95) BY http.route
| SORT p95 DESC

// simple filter + keep columns
FROM logs-*
| WHERE service.name == "checkout" AND duration_ms > 500
| KEEP @timestamp, level, message, duration_ms
| SORT @timestamp DESC
| LIMIT 100

// lookup / enrich (recent ES)
FROM logs-* | LOOKUP JOIN service_owners ON service.name
```

Common ES|QL commands: `FROM`, `WHERE`, `EVAL`, `STATS … BY`, `SORT`, `LIMIT`, `KEEP`, `DROP`, `RENAME`, `DISSECT`, `GROK`, `ENRICH`, `LOOKUP JOIN`. Functions: `COUNT(*)`, `COUNT_DISTINCT()`, `SUM()`, `AVG()`, `MIN()`, `MAX()`, `PERCENTILE(field, p)`, `CASE(cond, a, b)`, `BUCKET(@timestamp, interval)`, `DATE_TRUNC`, `NOW()`, string functions `STARTS_WITH`, `ENDS_WITH`, `CONTAINS`.

---

## 8. Logs panels

Use a target with the `logs` metric:

```json
{
  "queryType": "lucene",
  "timeField": "@timestamp",
  "query": "level:$level",
  "metrics": [{ "id": "1", "type": "logs", "settings": { "limit": "500" } }]
}
```

- The data source config `logMessageField` (default `message`) decides which field is rendered as the log line; `logLevelField` colors it.
- Sort is by `timeField` descending; the `limit` setting (or the panel's *Max data points*) caps returned documents.
- In Lucene queries use `level:$level` where the textbox holds `*` (any), `ERROR`, or `(ERROR OR WARN)` — see [`README.md`](README.md).

---

## 9. Template variables

Elasticsearch query variables use a JSON **string** in the variable's `query` field:

```
{"find": "terms", "field": "level.keyword", "size": 20}
{"find": "terms", "field": "service.name.keyword", "query": "level:ERROR"}
{"find": "fields"}
{"find": "terms", "field": "@timestamp", "size": 1}
```

| `find` | Returns | Notes |
|---|---|---|
| `terms` | distinct values of `field` (terms agg) | add `size`, `query` (restrict), `sort` (`_term`/`_count`) |
| `fields` | field names in the index mapping | useful for discovery |

Interpolation:

| Variable type | Example | Interpolated in Lucene |
|---|---|---|
| Single value textbox `$level` | `ERROR` | `level:ERROR` |
| Multi-value (`$level = ERROR, WARN`) | with `multi: true` | Grafana formats as `(ERROR OR WARN)` in Lucene → `level:$level` works |
| *All* selection | set *All* value to `*` | `level:*` (field exists) |
| In quoted phrase | `service.name:"$service"` | exact phrase match |

Example variable JSON in a dashboard:

```json
{
  "name": "level", "label": "Level", "type": "query",
  "definition": "{\"find\": \"terms\", \"field\": \"level.keyword\", \"size\": 20}",
  "query": "{\"find\": \"terms\", \"field\": \"level.keyword\", \"size\": 20}",
  "datasource": { "type": "elasticsearch", "uid": "${DS_ELASTICSEARCH}" },
  "refresh": 2, "multi": true, "includeAll": true, "allValue": "*"
}
```

The shipped dashboard deliberately uses a **textbox** `$level` instead of a terms variable so it imports and renders even when the `level` field is mapped differently.

---

## 10. Recipes by question

| Question | Query / target |
|---|---|
| How many documents in range? | Lucene `*` (or empty) + `metrics: [count]`, no bucketAggs |
| Errors over time | Lucene `level:(ERROR OR FATAL)` + `date_histogram` + `count` |
| Volume stacked by level | Lucene `*` + `date_histogram` + `terms` on `level.keyword` |
| Top 10 services by errors | Lucene `level:ERROR` + `terms` on `service.name.keyword` (no date_histogram) + `count` → Bar gauge / Pie |
| p95 latency over time | Lucene `*` + `date_histogram` + `percentiles` on `duration_ms` |
| Average latency by route | Lucene `*` + `terms` on `http.route.keyword` + `avg` on `duration_ms` |
| Request rate per minute | `date_histogram` with `interval: minute` + `count` → `unit: reqps` |
| Unique users | `date_histogram` + `cardinality` on `user.id` |
| Slow requests (> 500ms) | Lucene `duration_ms:{500 TO *}` |
| Log lines containing a text | Lucene `message:"timeout"` + `logs` metric, limit 500 |
| One trace by id | Lucene `trace_id:"<id>"` or `trace_id:$trace_id` |
| Distinct hosts | `terms` on `host.name.keyword`, size 100 → Table |
| Alerts on errors | Grafana-managed alert rule using Lucene `level:ERROR` + `count`, see §11 |

---

## 11. Alerting with Elasticsearch queries

Grafana can evaluate **Grafana-managed alert rules** against the Elasticsearch data source. Create a rule from a panel (Alert tab) or Alerting → New alert rule:

- Query: Lucene (e.g. `level:(ERROR OR FATAL)`), `metrics: [{type: "count"}]`, no bucket aggs.
- Condition: `IS ABOVE 100` (count) over `now` for the rule window.
- Or use a `date_histogram` query and alert on the last value / reduce (`last`, `mean`).

For a ratio (error share), create two queries (A = errors, B = total) and a *Classic condition* / reduce expression `B / A > 0.05` in the alert rule's expressions.

---

## 12. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| *No data* though documents exist | Wrong index or `timeField` | Set the index in the panel target; check the mapping's date field name (`@timestamp`, `timestamp`, …) |
| `level:ERROR` returns nothing | Field analyzed to lowercase, or mapped as text with `.keyword` | Try `level:error`, `level:"ERROR"`, or `level.keyword:ERROR` |
| Terms agg returns `IllegalArgumentException: Fielddata is disabled on text fields` | Terms on a `text` field | Use the `.keyword` sub-field (`service.name.keyword`) |
| Response too large / *too_many_buckets* | Terms `size` × date histogram buckets | Reduce `size`, use `interval: auto`, add filters |
| ES\|QL panel errors | Index has no `@timestamp` or ES < 8.11 | Use Lucene mode, or replace `logs-*` with your index |
| DSL query returns everything regardless of time | Grafana doesn't add time filter in DSL mode | Add `{"range":{"@timestamp":{"gte":"$__from","lte":"$__to"}}}` |
| Multi-value variable renders wrong | Formatting not Lucene-compatible | Use `$var` (Grafana formats as `(a OR b)` in Lucene); avoid `:raw` with multiple values |
| Time-shifted buckets | Time zone / mapping of date field | `@timestamp` in UTC is handled by Grafana; check `timeField` and browser timezone |

---

See also [`README.md`](README.md) for the dashboard guide, ingestion/field setup and the target JSON examples, and [`../grafana/cheatsheet.md`](../grafana/cheatsheet.md) for shared Grafana concepts.
