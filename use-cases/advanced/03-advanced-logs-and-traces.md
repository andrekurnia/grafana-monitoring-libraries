# Advanced · 03 — Advanced Logs, Traces and Metrics Queries

**Tier:** Advanced · **Plugins:** `loki`, `tempo`, `elasticsearch` · **Libraries:** [`loki/logql-library.md`](../../loki/logql-library.md), [`tempo/traceql-library.md`](../../tempo/traceql-library.md), [`elasticsearch/query-library.md`](../../elasticsearch/query-library.md) · **Rules:** [`loki/rules/alerting-rules.yml`](../../loki/rules/alerting-rules.yml), [`tempo/rules/span-metrics-alerts.yml`](../../tempo/rules/span-metrics-alerts.yml)

Beginner log and trace queries find strings. These queries compute **rates, quantiles, topology and error ratios** from logs and spans — turning them into first-class observability signals.

---

## A3.1 — LogQL metric queries: turn log lines into numbers

**Goal:** "what is the p95 duration *inside the logs*?", "how many errors per second per service?", "how many bytes per minute is stdout producing?" — without a separate metrics pipeline.

```logql
-- p95 of a numeric field in the log body, per endpoint (unwrap turns JSON fields into samples)
quantile_over_time(0.95,
  {namespace="prod", app="checkout"} | json | duration_ms > 0 | unwrap duration_ms [5m]
) by (endpoint)

-- Error rate per second from logs (lines/sec), as a metric series
sum by (app) (rate({namespace="prod"} |~ "(?i)(error|fatal)" [5m]))

-- Log volume per stream in bytes (reservoir of where the bytes go)
sum by (app) (bytes_rate({namespace="prod"} [5m]))

-- Distinct trace IDs seen for a service (cardinality of correlated traces)
count(count by (trace_id) ({app="checkout"} | json | trace_id != ""))

-- Top 5 noisiest pods by line rate
topk(5, sum by (pod) (rate({namespace="prod"}[5m])))
```

**Read it:** LogQL metric queries work on **range vectors of log lines** — Loki evaluates `[5m]` over the extracted samples just like Prometheus does, so `rate()`, `bytes_rate()`, `sum`, `avg`, `quantile_over_time`, `count_over_time` all compose. `unwrap` converts a parsed numeric field into the sample value (without it, every line counts as 1). `by (...)` must use labels or extracted fields.

**Performance rules (LogQL is chunk-scan based)**

| Do | Don't |
|---|---|
| narrow stream selectors first (`{namespace="prod", app="checkout"}`) | `{namespace=~".*"}` |
| filter lines with literal `|= "..."` before parsing | regex `|~` broad patterns over a week |
| `| json | unwrap` after a line filter that drops 90% of noise | `| json` on everything then filter |
| keep `[5m]`–`[1h]` windows for rate-style queries | `[24h]` metric queries on huge streams without recording rules |
| use `pattern` (`|> "<_> level=error <_>"`) when format is stable — cheaper than regex | regex with nested quantifiers |

**Older/newer filters:** `|=` (contains), `!=` (does not contain, Grafana/Loki 3.x), `|~` / `!~` (regex). Newer **labeled line filters** (`|>` pattern, `!>` pattern-not) are faster than regex on very large streams.

---

## A3.2 — Label discovery, structured metadata and label hygiene

**Goal:** stop creating label-cardinality explosions and stop writing queries with labels that do not exist.

- **Structured metadata** (Loki 2.9+): attach `trace_id`, `level`, `user_id` as structured metadata instead of labels — they are filterable with `| trace_id="..."` but do not create a new stream per value. **Never put `trace_id`, `pod` (per-replica) or `request_id` into the label set**: each unique value is a stream in the index.
- **Labels belong to the stream:** `namespace`, `app`, `pod`, `container`, `cluster`, `env`. Everything else belongs to the line or structured metadata.
- **Check before alerting/rules:** a rule that references `{app="checkout"}` only works if every cluster really uses `app` (not `app_kubernetes_io_name`). Use Explore → Loki → Label browser, or run a label value query: `label_values(app)` in the dashboard variable editor.
- **`label_format`** (query-time): create or rename a label for grouping without changing stored data: `sum by (namespace, level) (rate({namespace="prod"} | json | label_format level=severity [5m]))` turns the JSON field `severity` into a label named `level`.

**Where to find it:** [`loki/logql-library.md`](../../loki/logql-library.md) §2 (labels) and [`mid/06`](../mid/06-search-and-inventory.md) M6.5 (label browser).

---

## A3.3 — Loki recording and alerting rules (LogQL that pages)

**Goal:** reuse one expensive LogQL metric query across panels and alerts, and alert on log signals.

```yaml
# shape used in loki/rules/alerting-rules.yml — recording rules first, alerts on top
groups:
  - name: loki-logs-recording
    interval: 1m
    rules:
      - record: app:error_log_ratio:rate5m
        expr: |
          sum by (namespace, app) (rate({namespace=~".+", app=~".+"} |~ "(?i)error|exception|fatal|panic|critical" [5m]))
          /
          sum by (namespace, app) (rate({namespace=~".+", app=~".+"}[5m]))
  - name: loki-logs-alerts
    interval: 1m
    rules:
      # Fresh fatal/panic line: any hit is an event, so for: 1m and a low-count threshold
      - alert: LokiFatalOrPanicLogs
        expr: |
          sum by (namespace, app) (count_over_time({namespace=~".+", app=~".+"} |~ "(?i)panic|fatal" [5m]))
          > 0
        for: 1m
        labels: { severity: critical }
        annotations: { summary: "Fatal or panic line logged by {{ $labels.app }} ({{ $labels.namespace }})" }
```

The repo's rule file carries the full set: `LokiErrorRatioHigh` / `LokiErrorRatioCritical` (errors > 5% / 25% of lines, per namespace), `LokiErrorLogRateHigh` (absolute error lines/s per app), `LokiFatalOrPanicLogs`, `LokiLogVolumeDrop` (5m rate < 20% of the 1h rate — an app went silent), and `LokiNoLogsReceived` (`absent_over_time({app="checkout"}[15m])`). Validate with `node tools/validate-rules.mjs`.

**Gotchas**

- Loki ruler needs its own config (`ruler.storage` + `ruler.enabled: true`); the files in `loki/rules/` are for `loki -config.file=... -verify-config` and for loading into the ruler — Grafana does not pick them up automatically.
- Log-based alert rules can be expensive: the ruler evaluates the query **per evaluation interval** against the log store. Keep the selector tight and the range short (`[5m]`), and prefer a recording rule if several alerts share the same parse.
- Annotations use Go templates in the Loki ruler (`{{ $labels.app }}`, `{{ $value | humanizePercentage }}`); Grafana-managed alert rules use `{{ $labels.app }}` / `{{ $values.A.Value }}` (see [`mid/03`](../mid/03-slos-error-budgets-and-alerting.md) M3.4).

---

## A3.4 — TraceQL: structural search across traces

**Goal:** find spans by their **relationship** to other spans, not just their attributes — e.g. "traces whose checkout span has a child DB span that errored".

TraceQL uses `>` (direct child), `>>` (descendant), `~` (sibling), `!>` (not a child), `&&` / `||`, and `nil` checks:

```traceql
-- Spans with status ERROR in the checkout service, sorted by duration, slowest first
{ resource.service.name = "checkout" && status = error } | select(span.http.route, span.db.statement)

-- A slow root span whose descendant is the inventory DB call (structural join)
{ name = "GET /checkout" && duration > 800ms } >> { span.db.system = "postgresql" && duration > 300ms }

-- Any service where an errored span is a descendant of the frontend (blast-radius walk)
{ resource.service.name = "frontend" } >> { status = error }

-- Spans that are siblings inside the same trace: a successful parent whose child failed
{ name = "POST /payments" && status != error } ~ { status = error }

-- Traces that include a cache miss AND a slow downstream call
{ span.cache.hit = false } && { span.http.status_code = 500 }

-- Find by attribute presence (not nil) — a common debugging query
{ span.trace_id != nil } | select(traceDuration, span.name, span.duration)
```

**Read it:** TraceQL evaluates a trace's spans as a tree; `>>` and `>` are the operators that answer "was the error *caused by* a downstream span". Basic attribute selection is in [`tempo/traceql-library.md`](../../tempo/traceql-library.md) §2.

**Cost:** structural queries scan spans across the whole block; always pin the time range and one service/resource attribute, and use `| select(...)` to limit returned attributes. TraceQL is the right tool for "show me traces like this"; metrics-from-traces ([A3.5](#a35--span-metrics-and-service-graph-metrics)) is the right tool for "how many / how fast".

---

## A3.5 — Span metrics and service graph metrics (traces as a metric source)

**Goal:** p95 latency and error ratio *per service and operation* from traces, without instrumenting a histogram; plus the call graph between services.

Tempo's `metrics_generator` produces two metric families from spans:

- **Span metrics** (`traces_spanmetrics_*`): `calls_total`, `latency_bucket`, `latency_sum`, `latency_count` — labelled by `service`, `span_name`, `status_code`, `span_kind`.
- **Service graph** (`traces_service_graph_*`): `request_total`, `request_failed_total`, `request_server_duration_bucket` — labelled by `client`, `server` (the call edge).

```promql
# Requests per second per service
sum by (service) (rate(traces_spanmetrics_calls_total{status_code!="STATUS_CODE_ERROR"}[$__rate_interval]))

# Error ratio per service from spans (status_code label from the instrumentation)
sum by (service) (rate(traces_spanmetrics_calls_total{status_code="STATUS_CODE_ERROR"}[$__rate_interval]))
/
sum by (service) (rate(traces_spanmetrics_calls_total[$__rate_interval]))

# p95 latency per service (sum by le first, as with any histogram)
histogram_quantile(0.95, sum by (le, service) (rate(traces_spanmetrics_latency_bucket[$__rate_interval])))

# Service graph: slowest edges (who calls whom, and how slow)
topk(10, sum by (client, server) (rate(traces_service_graph_request_server_duration_sum[$__rate_interval]))
  / sum by (client, server) (rate(traces_service_graph_request_server_duration_count[$__rate_interval])))

# Service graph error ratio per edge
sum by (client, server) (rate(traces_service_graph_request_failed_total[$__rate_interval]))
/
sum by (client, server) (rate(traces_service_graph_request_total[$__rate_interval]))
```

**Read it:** the Tempo dashboard in this repo (`tempo/dashboards/`) plots these as span-metrics and service-graph panels. They are the bridge between traces and SLOs: `tempo/rules/span-metrics-alerts.yml` records `service:span_requests:rate5m`, `service:span_errors:ratio5m` and `service:span_latency_p95:5m`, and alerts with `TempoServiceHighErrorRate`, `TempoServiceHighLatencyP95`, `TempoServiceGraphFailures` and `TempoNoSpansReceived`.

**Operational rules**

- **Cardinality:** span metrics are per `(service, span_name, status_code, span_kind)` — a bounded but non-trivial set. Do not add `trace_id` or user IDs as dimensions; configure `dimensions` in `metrics_generator` deliberately.
- **Cost:** the metrics generator writes to remote-write storage. Budget for it; if you only need per-service latency, make sure `span_name` is not unbounded (watch route naming like `/users/1234` — normalize to `/users/:id` at the instrumentation).
- **Sampling skew:** span metrics reflect *traced* requests; with head sampling, low-traffic errors may be invisible. Use tail sampling or pair with RED alerts from Prometheus.

---

## A3.6 — Elasticsearch: DSL buckets that compute (not just list)

**Goal:** advanced Elasticsearch panels that compute percentiles, error ratios by field, and time buckets without scrolling raw documents.

```json
{
  "query": "level:(ERROR OR FATAL)",
  "queryType": "lucene",
  "metrics": [
    { "id": "1", "type": "count" },
    { "id": "2", "type": "percentiles", "field": "duration_ms", "settings": { "percents": ["50", "95", "99"] } }
  ],
  "bucketAggs": [
    { "id": "3", "type": "date_histogram", "field": "@timestamp", "settings": { "interval": "auto" } },
    { "id": "4", "type": "terms", "field": "http.route.keyword", "settings": { "size": "10", "order": "desc", "orderBy": "_count" } },
    { "id": "5", "type": "filters", "settings": { "filters": [
      { "label": "5xx", "query": "status_code:[500 TO 599]" },
      { "label": "4xx", "query": "status_code:[400 TO 499]" }
    ] } }
  ]
}
```

Key facts for ES panels in Grafana:

- **Bucket nesting order = JSON array order**: `date_histogram` → `terms` → `filters` produces one series per (time bucket, route, class). Keep the **table** view for top-N and the **timeseries** view for trends.
- **Lucene vs raw DSL:** the default editor mode is Lucene (`"queryType": "lucene"`). Grafana also accepts a **raw Elasticsearch query DSL** object as the target's `query` — that mode bypasses the `metrics`/`bucketAggs` builder and gives full control (nested aggregations, scripts), at the cost of not being generated for you. Prefer Lucene + `bucketAggs` unless you need a nested aggregation the builder cannot express.
- **ES|QL** (ES 8.11+): the same question in one pipeline, bucketed by 5 minutes:

```text
FROM logs-*
| WHERE @timestamp >= NOW() - 24 HOURS AND level IN ("ERROR", "FATAL")
| STATS errors = COUNT(*), p95 = PERCENTILE(duration_ms, 95) BY bucket = BUCKET(@timestamp, 5 MINUTE), service.name
| SORT bucket ASC, errors DESC
| LIMIT 100
```

**Pitfall:** `terms` aggregation on a `text` field fails or is approximate — always aggregate on `.keyword` subfields (`service.name.keyword`) or keyword-mapped ECS fields. Check the mapping with `GET logs-*/_mapping` when in doubt.
