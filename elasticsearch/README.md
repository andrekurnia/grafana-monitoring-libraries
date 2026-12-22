# Grafana × Elasticsearch — Template Pack

Logs dashboard, query library and target-format reference for the Grafana **Elasticsearch** data source (`pluginId: elasticsearch`) — also used for OpenSearch.

```
elasticsearch/
  README.md                        ← you are here: how Grafana talks to ES, dashboard guide, setup, troubleshooting
  query-library.md                 Lucene syntax, metrics/buckets target model, Query DSL, ES|QL, variables, recipes
  dashboards/
    logs-overview.json             Logs Overview — 12 query panels (stats, time series, ES|QL top-10 table, 2 log views) + notes card
```

Generated from [`tools/boards/elasticsearch/logs-overview.mjs`](../tools/boards/elasticsearch/logs-overview.mjs); rebuild with `node tools/build.mjs --group elasticsearch`.

---

## 1. How Grafana queries Elasticsearch (the mental model)

Unlike Prometheus/Loki, Elasticsearch is queried through a **structured target**: a Lucene query string plus *metric aggregations* and *bucket aggregations*.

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

- **`query`** filters documents (Lucene). Empty query = all documents.
- **`metrics`** is *what you measure*: `count`, `avg`, `sum`, `min`, `max`, `cardinality`, `percentiles`, `extended_stats`, or `logs` (raw documents).
- **`bucketAggs`** is *how you split it*: `date_histogram` (time buckets), `terms` (group by field), `filters`, `range`, `histogram`.
- **Three modes** exist for the query part: `lucene`, `dsl` (raw Elasticsearch JSON — you must add the time filter yourself), `esql` (pipe language, ES 8.11+).

| You want | Target recipe |
|---|---|
| One number (count in range) | metric only, no buckets |
| Time series | `date_histogram` + metric |
| One series per level/service | `date_histogram` + `terms` + metric |
| Ranking (no time axis) | `terms` only + metric |
| Raw log lines | `logs` metric (Logs panel) |
| Percentiles over time | `date_histogram` + `percentiles` |

---

## 2. Before you import

1. **Data source** — *Connections → Data sources → Elasticsearch*: URL `http://elasticsearch:9200`, auth (basic / API key / SigV4 for Amazon OpenSearch), then set **Index** (default index name or pattern such as `logs-*`), **Time field name** (`@timestamp`), **Logs message field** (`message`), **Log level field** (`level`), **Version** (`8.0.0`). Or provision from [`../grafana/provisioning/datasources/elasticsearch.yml`](../grafana/provisioning/datasources/elasticsearch.yml) (uid `ds-elasticsearch`).
2. **Field mapping** — terms aggregations need `keyword` fields. With ECS-style mappings use `level.keyword`, `service.name.keyword`, `host.name.keyword`. With custom mappings (e.g. everything `keyword` already) drop the `.keyword` suffix in the panel's terms agg field.
3. **Import** — *Dashboards → New → Import* → `elasticsearch/dashboards/logs-overview.json` → map `${DS_ELASTICSEARCH}`.

---

## 3. Dashboard: `logs-overview.json`

### 3.1 Variables

| Variable | Type | Default | Purpose |
|---|---|---|---|
| `Level filter (Lucene value)` (`$level`) | Textbox | `*` | Lucene value inserted in `level:$level`. Use `*` (any), `ERROR`, or a grouped expression `(ERROR OR WARN)` |

A textbox is used instead of a terms dropdown so the dashboard renders even when `level` is mapped differently or the field doesn't exist. To switch to a dropdown later: add a Query variable with query `{"find": "terms", "field": "level.keyword", "size": 20}`, multi-value, *All* value `*` (see [`query-library.md` §9](query-library.md#9-template-variables)).

### 3.2 Panels

| Row | Panel | Type | Target (abbreviated) | Notes |
|---|---|---|---|---|
| Summary | Documents in Range | stat | Lucene `""` + `count` | uses the data source default index |
| | Error Documents in Range | stat | Lucene `level:(ERROR OR FATAL)` + `count` | thresholds yellow 1, red 100 |
| | Warn Documents in Range | stat | Lucene `level:WARN` + `count` | |
| | Info Documents in Range | stat | Lucene `level:INFO` + `count` | lowercase mappings → `level:info` |
| Volume over Time | Documents over Time | timeseries | `""` + `date_histogram(auto)` + `count` | |
| | Error Volume over Time | timeseries | `level:(ERROR OR FATAL)` + `date_histogram` + `count` | |
| | Log Volume by Level | timeseries stacked | `level:$level` + `date_histogram` + `terms(level.keyword)` | |
| | Log Volume by Service | timeseries stacked | `level:$level` + `date_histogram` + `terms(service.name.keyword)` | ECS field |
| | Log Volume by Host | timeseries stacked | `level:$level` + `date_histogram` + `terms(host.name.keyword)` | ECS field |
| | Top 10 Services by Document Count | table | **ES\|QL** `FROM logs-* \| STATS docs = COUNT(*) BY service.name \| SORT docs DESC \| LIMIT 10` | replace `logs-*` with your index pattern |
| Logs | Logs (level filter) | logs | Lucene `level:$level` + `logs` metric, limit 500 | newest first |
| | Errors & Fatals | logs | Lucene `level:ERROR OR level:FATAL` + `logs`, limit 500 | |

Every panel's description (hover the ⓘ) repeats the query and requirement.

### 3.3 Reading it like an operator

1. **Error Documents / Warn Documents** — absolute count in the range; **Error Volume over Time** shows whether the errors are a spike or a steady stream.
2. **Log Volume by Service/Host** — which service produces the volume; one bar missing = a host stopped shipping logs.
3. **Logs (level filter)** — set `$level` to `ERROR` to focus; clear to `*` for all.
4. **ES|QL Top 10** — quickest "who is loudest" ranking; edit the panel if your index is not `logs-*`.

---

## 4. Provisioning checklist

- [ ] Elasticsearch reachable; credentials have read on the indices (`view_index_metadata`, `read`).
- [ ] Data source *Save & test* succeeds; default index set (e.g. `logs-*`).
- [ ] Time field `@timestamp`, log message field `message`, level field `level` match your mapping.
- [ ] Dashboard imported with `${DS_ELASTICSEARCH}` mapped.
- [ ] `$level` trials: `*` → `ERROR` → `(ERROR OR WARN)` produce sensible results.
- [ ] For the ES|QL panel: panel target index pattern replaced with your index (ES 8.11+).
- [ ] For OpenSearch: Lucene terms/logs/stats panels work; ES|QL requires OpenSearch 2.14+ with partial support (or remove that panel).

## 5. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| All stats show 0 | Wrong data source default index or wrong time field | Set *Index* in the data source (or `index` per target); check mapping date field |
| Terms panel error `Fielddata is disabled on text fields` | Terms on a `text` field | Use `.keyword` sub-field |
| `level:ERROR` matches nothing | Lowercase / analyzed field | Try `level:error`, `level:"ERROR"` or `level.keyword:ERROR` |
| Service/Host panels empty | Fields not present in mapping | Remove or rename the terms agg field to your field (e.g. `kubernetes.labels.app.keyword`) |
| ES\|QL panel error | ES < 8.11, no `@timestamp`, or wrong index pattern | Replace `logs-*`; remove panel if unsupported |
| Logs panel shows JSON blob instead of message | `logMessageField` not set / wrong | Set Logs message field to the field holding the line |
| Too many buckets / timeout | High-cardinality terms + long range | Lower terms `size`, use `interval: auto`, narrow query, `min_doc_count: 1` |
| `$level` = `ERROR OR WARN` (no parentheses) gives unexpected results | Query becomes `level:ERROR OR WARN` — Lucene binds `OR` across the whole clause, not just the field | Enter `(ERROR OR WARN)` so the query reads `level:(ERROR OR WARN)` |

## 6. Extending

Edit [`tools/boards/elasticsearch/logs-overview.mjs`](../tools/boards/elasticsearch/logs-overview.mjs) (`hist`, `terms`, `total`, `esLogs`, `esql` target builders) and run:

```bash
node tools/build.mjs --group elasticsearch
```

[`query-library.md`](query-library.md) has the full syntax reference, metrics/buckets tables, DSL examples, ES|QL recipes and variable queries. Shared Grafana concepts: [`../grafana/README.md`](../grafana/README.md), [`../grafana/cheatsheet.md`](../grafana/cheatsheet.md).
