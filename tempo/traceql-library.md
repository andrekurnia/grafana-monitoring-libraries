# TraceQL Query Library — Grafana × Tempo

Copy-paste TraceQL for the Tempo data source: trace search (filters, structural operators, `select()`) and TraceQL metrics (rate, counts, quantiles, histograms). Each block works in the Tempo query editor in **Explore** or in a dashboard panel target (`queryType: "traceql"`).

> Labels used in examples: `resource.service.name` (the OTel service), `span.http.status_code`, `span.db.system`, `span.http.method`, `name` (span name), `status`. They follow OpenTelemetry semantic conventions — if your instrumentation uses other attribute names, replace them. Attribute existence is tested with `!= nil`.

## Contents

1. [TraceQL anatomy](#1-traceql-anatomy)
2. [Span filters](#2-span-filters)
3. [Intrinsics](#3-intrinsics)
4. [Selecting fields with `select()`](#4-selecting-fields-with-select)
5. [Structural operators (relationships between spans)](#5-structural-operators-relationships-between-spans)
6. [TraceQL metrics](#6-traceql-metrics)
7. [Recipes by question](#7-recipes-by-question)
8. [Grafana integration and Tempo data source target](#8-grafana-integration-and-tempo-data-source-target)
9. [Span metrics and service graph in Prometheus](#9-span-metrics-and-service-graph-in-prometheus)
10. [Alerting](#10-alerting)
11. [Quick reference](#11-quick-reference)

---

## 1. TraceQL anatomy

```text
{ <span filter> && <span filter> }  <structural operator>  { <span filter> }   ← trace search (returns traces / spans)
{ <span filter> } | <metrics function> [by (...)] | select(...) | topk(10)     ← TraceQL metrics (returns series)
```

A span filter is `field operator value`:

| Scope prefix | Refers to | Example |
|---|---|---|
| *(none)* | **intrinsics** of the span: `name`, `status`, `kind`, `duration`, `traceDuration`, `rootName`, `rootServiceName`, `childCount` | `status = error` |
| `span.` | span attributes (e.g. `http.status_code`, `db.system`, `http.method`) | `span.http.status_code >= 500` |
| `resource.` | resource attributes (e.g. `service.name`, `deployment.environment`, `k8s.pod.name`) | `resource.service.name = "checkout"` |
| `event.` | span events (`event.name`, `event.message`) | `event.name = "exception"` |
| `link.` | span links | rare |

Value types: strings in double quotes (`"checkout"`) or single quotes; numbers (`500`); durations (`500ms`, `2s`, `1h`); booleans; `nil` for "attribute not present"; enum values for `status` (`ok`, `error`, `unset`) and `kind` (`server`, `client`, `producer`, `consumer`, `internal`, `unspecified`).

---

## 2. Span filters

### 2.1 One condition

```traceql
{ status = error }
{ duration > 500ms }
{ name = "GET /api/orders" }
{ span.http.status_code = 200 }
{ span.http.status_code >= 500 }
{ resource.service.name = "checkout" }
{ resource.service.name =~ "checkout|payments|cart" }
{ resource.service.name != "frontend" }
{ span.db.system != nil }
{ span.http.method = "POST" && span.http.route = "/api/orders" }
```

### 2.2 Combining conditions

```traceql
# AND
{ resource.service.name = "checkout" && status = error }

# OR of two alternatives
{ span.http.status_code = 500 || span.http.status_code = 502 }

# OR across services
{ resource.service.name = "checkout" || resource.service.name = "payments" }

# regex with |
{ resource.service.name =~ "pay.*|check.*" }

# attribute exists vs does not exist
{ span.db.system != nil && span.db.system = "postgresql" }
{ span.http.url = nil }

# numeric comparisons
{ duration >= 1s && duration < 5s }
```

### 2.3 Semantic-convention cheat map

| Concept | Attribute filters |
|---|---|
| Service | `resource.service.name`, `resource.service.version`, `resource.deployment.environment` |
| Kubernetes | `resource.k8s.namespace.name`, `resource.k8s.pod.name`, `resource.k8s.container.name`, `resource.k8s.node.name` |
| HTTP server (server span) | `span.http.request.method`, `span.http.response.status_code`, `span.http.route`, `span.http.method`, `span.http.status_code` (older convention) |
| HTTP client / target | `span.http.url`, `span.http.host`, `span.http.target` |
| gRPC | `span.rpc.system = "grpc"`, `span.rpc.service`, `span.rpc.method`, `span.rpc.grpc.status_code` |
| Database | `span.db.system` (`postgresql`, `mysql`, `redis`, `mongodb`, …), `span.db.name`, `span.db.operation`, `span.db.statement` |
| Messaging | `span.messaging.system` (`kafka`, `rabbitmq`, …), `span.messaging.destination.name` |
| Errors | `status = error`, `event.name = "exception"`, `span.error = true`, `span.exception.type` |
| User / tenant | custom attributes, e.g. `span.tenant.id`, `resource.service.instance.id` |

Newer OTel conventions rename several attributes (e.g. `http.request.method`, `http.response.status_code`, `url.full`, `db.system.name`). Check the attribute names in your spans first (short search `{ resource.service.name = "x" }` → open a span → *Attributes*), then adapt the queries.

### 2.4 Duration comparisons

```traceql
{ duration > 2s }
{ duration >= 250ms && duration <= 1s }
{ traceDuration > 10s }
{ resource.service.name = "checkout" && duration > 500ms && status = error }
```

---

## 3. Intrinsics

| Intrinsic | Meaning | Example |
|---|---|---|
| `name` | span name (often the operation / route) | `{ name =~ "POST /orders.*" }` |
| `status` | `ok`, `error`, `unset` | `{ status = error }` |
| `kind` | `server`, `client`, `producer`, `consumer`, `internal` | `{ kind = server && resource.service.name = "frontend" }` |
| `duration` | span duration | `{ duration > 1s }` |
| `traceDuration` | duration of the whole trace (matches root span) | `{ traceDuration > 10s }` |
| `rootName` | name of the root span | `{ rootName = "GET /checkout" }` |
| `rootServiceName` | service of the root span | `{ rootServiceName = "frontend" && status = error }` |
| `childCount` | number of direct children | `{ childCount > 50 }` |
| `span:duration`, `span:name`, `span:status` | forms used inside metrics functions | `quantile_over_time(span:duration, .95)` |

```traceql
# slow root spans
{ rootServiceName = "api-gateway" && duration > 3s }

# errors anywhere in traces of the last hour with unset (untraced) statuses excluded
{ status = error && rootServiceName = "frontend" }
```

---

## 4. Selecting fields with `select()`

`select(...)` projects attributes onto the result table (and reduces data returned):

```traceql
# show only the fields you care about per matched span
{ resource.service.name = "checkout" && duration > 500ms }
  | select(resource.service.name, name, duration, span.http.status_code)

# alias a field for the result column name
{ status = error } | select(name, duration, status, service = resource.service.name)

# numeric expressions in select
{ resource.service.name = "gateway" } | select(name, duration, ms = duration / 1ms)
```

Rules:

- `select()` must be the **last** stage of a trace search query (after filters/structural operators).
- Selected fields appear as columns in the **Table** panel and in the span table of Explore.
- With `tableType: "spans"` in the Grafana target, results are individual spans; with `"traces"` they are trace summaries (traceID, rootServiceName, rootName, start, duration).

---

## 5. Structural operators (relationships between spans)

Structural operators match a trace by the **tree shape** between two selectors:

| Operator | Meaning | Shape |
|---|---|---|
| `{A} > {B}` | B is a **direct child** of A | `A → B` |
| `{A} >> {B}` | B is a **descendant** (any depth) of A | `A → … → B` |
| `{A} < {B}` | B is the **direct parent** of A | `B → A` |
| `{A} << {B}` | B is an **ancestor** of A | `B → … → A` |
| `{A} ~ {B}` | A and B are **siblings** (same parent) | `P → A, P → B` |
| `{A} !> {B}` | no direct-child relationship A→B | negated |
| `{A} !>> {B}` | no descendant relationship A→B | negated |
| `{A} !~ {B}` | not siblings | negated |

```traceql
# frontend calling checkout directly
{ resource.service.name = "frontend" } > { resource.service.name = "checkout" }

# any path from frontend down to a database span
{ resource.service.name = "frontend" } >> { span.db.system = "postgresql" }

# find the failing child of the service
{ resource.service.name = "checkout" } > { status = error }

# checkout directly calls an erroring downstream
{ resource.service.name = "checkout" } > { resource.service.name = "payments" && status = error }

# payment calls and a sibling that errors (same parent)
{ resource.service.name = "payments" } ~ { status = error }

# combine structural + attribute filters
{ resource.service.name = "frontend" && status = error } >> { span.db.system != nil }

# three-level chain: gateway → checkout → payments
{ resource.service.name = "gateway" } >> { resource.service.name = "checkout" } >> { resource.service.name = "payments" }
```

Typical uses:

- **Blame assignment:** `{ service = victim } >> { status = error }` shows whether the trace contains an error downstream.
- **Async / queue hops:** `{ messaging.system = "kafka" } >> { resource.service.name = "consumer" }`.
- **Fan-out:** `{ resource.service.name = "api" } > { name = "GET /suggest" }`.

Structural query cost grows with trace depth — always add at least one attribute filter to the first selector (`resource.service.name=...`) and limit the time range.

---

## 6. TraceQL metrics

TraceQL metrics turn trace search into a **time series**: apply a metrics function `| fn()` to a selector, group with `by (...)`, chain `| select(...)`, or chain `topk(n)` / `bottomk(n)`. In Grafana, set the target `metricsQueryType` to `"range"` (time series) or `"instant"` (single value → Stat/Table/Gauge panels).

| Function | Returns | Example |
|---|---|---|
| `rate()` | count of matching spans/traces per second | `{} \| rate() by (resource.service.name)` |
| `count_over_time()` | count in the metrics range buckets | `{ status = error } \| count_over_time() by (resource.service.name)` |
| `sum_over_time(field)` | sum of a numeric span attribute | `{ span.http.status_code >= 500 } \| sum_over_time(span.http.status_code)` |
| `avg_over_time(field)` | average of an attribute | `{ resource.service.name = "checkout" } \| avg_over_time(span.db.rows)` |
| `min_over_time(field)` / `max_over_time(field)` | min / max of an attribute | `{} \| max_over_time(span.http.response_content_length)` |
| `quantile_over_time(field, q1, q2, …)` | quantiles (0..1) | `{} \| quantile_over_time(span:duration, .95, .5) by (resource.service.name)` |
| `histogram_over_time(field)` | exponential histogram buckets | `{} \| histogram_over_time(span:duration) by (name)` |
| `compare({selector})` | compares a subset against the whole | `{ resource.service.name="checkout" } \| compare({ status = error })` |

### 6.1 Rates and counts

```traceql
# span rate per service
{} | rate() by (resource.service.name)

# error span rate per service
{ status = error } | rate() by (resource.service.name)

# span rate of one service, grouped by operation
{ resource.service.name = "checkout" } | rate() by (name)

# count of error spans in the buckets, by service
{ status = error } | count_over_time() by (resource.service.name)

# rate of traces matching a root-span filter
{ rootServiceName = "frontend" } | rate() by (rootName)
```

### 6.2 Latency

```traceql
# p95 and p50 span duration per service
{} | quantile_over_time(span:duration, .95, .5) by (resource.service.name)

# p99 duration of a specific operation
{ name = "GET /:endpoint" } | quantile_over_time(span:duration, .99)

# latency histogram per HTTP target (needs histogram panels; Grafana renders exponential buckets)
{} | histogram_over_time(span:duration) by (span.http.target)

# slow spans only, then rate by service
{ duration > 1s } | rate() by (resource.service.name)
```

### 6.3 Aggregates over attributes

```traceql
# average HTTP response size per route
{ span.http.response_content_length != nil }
  | avg_over_time(span.http.response_content_length) by (span.http.route)

# max request size in buckets
{ span.http.request_content_length != nil } | max_over_time(span.http.request_content_length)

# sum of status codes (to flag non-2xx mix)
{ span.http.status_code != nil }
  | avg_over_time(span.http.status_code) by (resource.service.name)
```

### 6.4 TopK / BottomK and select

```traceql
# top 10 operations by span rate in one service
{ resource.service.name = "checkout" } | rate() by (name) | topk(10)

# top 10 slowest operations (by p95 duration)
{ resource.service.name = "checkout" } | quantile_over_time(span:duration, .95) by (name) | topk(10)

# bottom 10 routes (cheapest)
{ resource.service.name = "frontend" } | rate() by (span.http.url) | bottomk(10)

# rename a field and compute a derived value
{} | avg_over_time(span:duration) by (name) | select(name, avg_ms = avg * 1000)
```

### 6.5 Compare (error / regression comparison)

```traceql
# compare error spans against all spans of the service
{ resource.service.name = "checkout" } | compare({ status = error })

# compare by operation
{ resource.service.name = "checkout" && span.http.route != nil }
  | rate() by (span.http.route)
  | compare({ status = error })
```

### 6.6 Ratios

```traceql
# error ratio per service = error span rate / span rate
({ status = error } | rate() by (resource.service.name))
/
({} | rate() by (resource.service.name))
```

### 6.7 Requirements

TraceQL metrics are computed by Tempo's **metrics-generator** (`local-blocks` processor) or, in Grafana Cloud, by the TraceQL metrics engine. Requirements:

- Tempo 2.4+ (recent 2.x/3.x recommended) with `metrics_generator.enabled: true` and the `local-blocks` processor enabled for the tenant.
- Remote-write/flush configured for metrics blocks (local-blocks stores incoming traces as metrics blocks on the ingester).
- More traces retained → longer metrics history. Without the metrics-generator, **trace search panels still work** while metrics panels show *No data*.

---

## 7. Recipes by question

### 7.1 "Why is checkout slow?"

```traceql
# slow traces of checkout
{ resource.service.name = "checkout" && duration > 500ms }

# which downstream spans are slow?
{ resource.service.name = "checkout" } >> { duration > 200ms }

# which operations dominate latency? (metrics)
{ resource.service.name = "checkout" } | quantile_over_time(span:duration, .95) by (name) | topk(5)
```

### 7.2 "Which service is failing?"

```traceql
# error traces
{ status = error }

# errors with the failing span details
{ status = error } | select(resource.service.name, name, span.http.status_code, duration)

# error rate by service (metrics)
{ status = error } | rate() by (resource.service.name)

# errors downstream of a healthy service
{ resource.service.name = "frontend" && status = ok } >> { status = error }
```

### 7.3 "Show HTTP problems"

```traceql
{ span.http.status_code >= 500 }
{ span.http.status_code = 429 && span.http.method = "POST" }
{ span.http.method = "POST" && span.http.route = "/api/orders" && duration > 1s }
{ span.http.status_code >= 500 } | rate() by (span.http.route) | topk(10)
```

### 7.4 "Database latency"

```traceql
{ span.db.system = "postgresql" && duration > 100ms }
{ span.db.system = "postgresql" } | quantile_over_time(span:duration, .95) by (span.db.operation)
{ resource.service.name = "checkout" } >> { span.db.system != nil && duration > 250ms }
{ span.db.statement =~ ".*SELECT.*orders.*" } | count_over_time() by (resource.service.name)
```

### 7.5 "Messaging / queues"

```traceql
{ span.messaging.system = "kafka" }
{ span.messaging.system = "kafka" && span.messaging.destination.name = "orders" && duration > 2s }
{ span.messaging.system = "kafka" } >> { status = error }
```

### 7.6 "Root cause across services" (structural)

```traceql
{ resource.service.name = "frontend" } >> { resource.service.name = "checkout" && status = error }
{ rootServiceName = "api-gateway" && traceDuration > 5s }
{ kind = server && resource.service.name = "payments" } > { span.db.system = "postgresql" }
```

### 7.7 "Exceptions in spans"

```traceql
{ event.name = "exception" }
{ name = "exception" && status = error } | select(resource.service.name, name, event.message)
{ status = error && resource.service.name = "api" } | count_over_time() by (span.error.type)
```

---

## 8. Grafana integration and Tempo data source target

### 8.1 Target JSON fields (Tempo plugin)

| Field | Values | Meaning |
|---|---|---|
| `queryType` | `traceql`, `traceqlSearch`, `nativeSearch`, `traceId`, `serviceMap`, … | `traceql` for free-form TraceQL (search + metrics) |
| `query` | TraceQL string | the query from this library |
| `tableType` | `traces` (default), `spans`, `raw` | result shape for trace search (trace summaries / individual spans / raw) — most useful in a **Table** panel |
| `limit` | integer (default 20) | max traces/spans returned |
| `spss` | integer (default 3) | max spans per span set included |
| `metricsQueryType` | `range` \| `instant` | for TraceQL metrics: time series vs single value |
| `step` | duration or empty | metrics step override |

```json
{
  "refId": "A",
  "datasource": { "type": "tempo", "uid": "${DS_TEMPO}" },
  "queryType": "traceql",
  "query": "{ resource.service.name=~\"$service\" && duration > $minDuration }",
  "tableType": "traces",
  "limit": 20,
  "spss": 3,
  "metricsQueryType": "range",
  "step": ""
}
```

### 8.2 Panel types for Tempo

| You want | `queryType` | Panel |
|---|---|---|
| List of slow/error traces | `traceql` + `tableType: "traces"` | **Table** (click a row to open the trace) |
| List of matching spans | `traceql` + `tableType: "spans"` | **Table** |
| Rate / quantile / histogram over time | `traceql` metrics pipeline, `metricsQueryType: "range"` | **Time series** (histogram → Heatmap) |
| Single total | `traceql` metrics + `metricsQueryType: "instant"` | **Stat** |
| Open a known trace id | `traceId` + `query: "<id>"` | trace view / Table |
| Service topology | `serviceMap` (needs Prometheus service-graph datasource) | **Node graph** |

### 8.3 Variables in TraceQL

TraceQL queries are plain strings, so dashboard variables interpolate directly:

- Textbox variables are the most portable: `$service` (default `.*`) in `resource.service.name=~"$service"`, `$minDuration` (default `500ms`) in `duration > $minDuration`.
- Prometheus-style query variables (`label_values(...)`) are **not** available from the Tempo data source itself. To get a dropdown of services, either use a custom variable, a *Constant*/*Textbox*, or point the query variable at a Prometheus data source (since service names match `service_name`/`service` labels in span metrics) and use `$service` in TraceQL.

### 8.4 Correlating Tempo with Loki and Prometheus (Grafana 10+)

- **Tempo → Logs:** configure `tracesToLogsV2` on the Tempo data source (Loki datasource + tag `trace_id`) so *Trace to logs* under a span opens Loki filtered by trace id.
- **Tempo → Metrics:** `tracesToMetrics` maps span attributes to PromQL queries (e.g. service → `service="$service"`).
- **Loki → Tempo:** derived field on the Loki data source (regex `trace_id` → Tempo internal link).
- **Prometheus exemplars:** configure `exemplarTraceIdDestinations` on the Prometheus data source (`trace_id` → Tempo) so exemplar dots on rate graphs open the trace.
- The provisioning files in [`../grafana/provisioning/datasources/`](../grafana/provisioning/datasources/) already wire Loki ↔ Tempo ↔ Prometheus links.

---

## 9. Span metrics and service graph in Prometheus

When the Tempo **metrics-generator** runs the `span_metrics` and `service_graphs` processors and remote-writes to Prometheus, these Prometheus metrics appear (default namespace `traces`):

| Metric | Labels | Meaning |
|---|---|---|
| `traces_spanmetrics_calls_total` | `service`, `span_name`, `span_kind`, `status_code` (`STATUS_CODE_OK/ERROR/UNSET`) | spans per second |
| `traces_spanmetrics_latency_bucket` / `_sum` / `_count` | `service`, `span_name`, `span_kind` + `le` | span duration histogram |
| `traces_spanmetrics_size_total` | `service`, `span_name` | total span size |
| `traces_service_graph_request_total` | `client`, `server` (and `connection_type`) | calls between services |
| `traces_service_graph_request_failed_total` | `client`, `server` | failed calls |
| `traces_service_graph_request_server_seconds_bucket` | `client`, `server`, `le` | call latency histogram |

### 9.1 PromQL recipes (Prometheus data source)

```promql
# span rate per service
sum by (service) (rate(traces_spanmetrics_calls_total[5m]))

# error ratio per service
sum by (service) (rate(traces_spanmetrics_calls_total{status_code="STATUS_CODE_ERROR"}[5m]))
/
sum by (service) (rate(traces_spanmetrics_calls_total[5m]))

# p95 span latency per service
histogram_quantile(0.95,
  sum by (le, service) (rate(traces_spanmetrics_latency_bucket[5m]))
)

# p99 latency of the slowest operations in one service
topk(10,
  histogram_quantile(0.99,
    sum by (le, span_name) (rate(traces_spanmetrics_latency_bucket{service="checkout"}[5m]))
  )
)

# requests/sec between services (service graph)
sum by (client, server) (rate(traces_service_graph_request_total[5m]))

# failure ratio between services
sum by (client, server) (rate(traces_service_graph_request_failed_total[5m]))
/
sum by (client, server) (rate(traces_service_graph_request_total[5m]))

# p95 server-side latency per edge
histogram_quantile(0.95,
  sum by (le, client, server) (rate(traces_service_graph_request_server_seconds_bucket[5m]))
)
```

Tempo metrics-generator config sketch:

```yaml
metrics_generator:
  enabled: true
  registry:
    external_labels:
      source: tempo
  storage:
    path: /var/tempo/generator/wal
    remote_write:
      - url: http://prometheus:9090/api/v1/write
        send_exemplars: true
  processors:
    - service-graphs
    - span-metrics
    - local-blocks        # required for TraceQL metrics queries
overrides:
  defaults:
    metrics_generator:
      processors: [service-graphs, span-metrics, local-blocks]
```

---

## 10. Alerting

Two ways to alert on traces:

1. **Grafana-managed alert rules with a TraceQL metrics query** — create the alert as usual and choose the Tempo data source; the rule runs a TraceQL metrics expression (e.g. `{ status = error } | rate() by (resource.service.name)`). Available when your Grafana + Tempo combination supports TraceQL metrics alerting (Grafana Cloud, recent Tempo with metrics-generator). Use a *range* metric query; the alert condition compares the evaluated series.
2. **Prometheus rules on span-metrics / service-graph metrics** (works everywhere Prometheus scrapes Tempo's remote-write) — see [`rules/span-metrics-alerts.yml`](rules/span-metrics-alerts.yml):

   ```yaml
   - alert: TempoServiceHighErrorRate
     expr: |
       (
         sum by (service) (rate(traces_spanmetrics_calls_total{status_code="STATUS_CODE_ERROR"}[5m]))
         /
         sum by (service) (rate(traces_spanmetrics_calls_total[5m]))
       ) > 0.05
     for: 10m
     labels:
       severity: critical
   ```

The shipped rules file includes 3 recording rules and 4 alerts (error rate, p95 latency, service-graph failure rate, no-spans-received). It is PromQL for Prometheus — not TraceQL — so validate it with `node tools/validate-rules.mjs` and load it into Prometheus.

---

## 11. Quick reference

| Need | TraceQL |
|---|---|
| Errors | `{ status = error }` |
| Slow spans | `{ duration > 500ms }` |
| One service | `{ resource.service.name = "checkout" }` |
| Service + error | `{ resource.service.name = "checkout" && status = error }` |
| HTTP 5xx | `{ span.http.status_code >= 500 }` |
| DB spans | `{ span.db.system != nil }` |
| Attribute exists | `{ span.db.system != nil }` |
| Direct child | `{A} > {B}` |
| Any descendant | `{A} >> {B}` |
| Siblings | `{A} ~ {B}` |
| Pick columns | `{...} \| select(name, duration, span.http.status_code)` |
| Span rate by service | `{} \| rate() by (resource.service.name)` |
| Error rate by service | `{ status = error } \| rate() by (resource.service.name)` |
| p95 latency by service | `{} \| quantile_over_time(span:duration, .95) by (resource.service.name)` |
| Top 10 operations | `{ resource.service.name = "x" } \| rate() by (name) \| topk(10)` |
| Error latency histogram | `{} \| histogram_over_time(span:duration) by (span.http.target)` |
| Ratio | `({ status = error } \| rate() by (resource.service.name)) / ({} \| rate() by (resource.service.name))` |

See also [`README.md`](README.md) for the dashboard guide and [`../grafana/cheatsheet.md`](../grafana/cheatsheet.md) for Grafana variables/provisioning.
