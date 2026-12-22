# Mid · 01 — Metric → Log → Trace Correlation

**Tier:** Mid · **Plugins:** `prometheus` + `loki` + `tempo` · **Dashboards:** [`prometheus/dashboards/fleet-overview.json`](../../prometheus/dashboards/fleet-overview.json), [`loki/dashboards/logs-overview.json`](../../loki/dashboards/logs-overview.json), [`tempo/dashboards/traces-overview.json`](../../tempo/dashboards/traces-overview.json) · **Libraries:** [`promql-library.md`](../../prometheus/promql-library.md), [`logql-library.md`](../../loki/logql-library.md), [`traceql-library.md`](../../tempo/traceql-library.md)

The three signals answer different questions about the *same* request. The skill is knowing which one to open next and how the dashboards hand you the ID.

```
metric spike (Prometheus)  ──►  which requests?  ──►  one trace (Tempo)  ──►  its logs (Loki)
     "what / when"                                   "where in the call graph"     "why, in full text"
```

**Prerequisites for the hand-offs** (all documented in [`grafana/provisioning/datasources/`](../../grafana/provisioning/datasources/)):

- Apps emit **exemplars** on histogram buckets carrying `trace_id`, and Prometheus is started with `--enable-feature=exemplar-storage`.
- Loki is configured with a **derived field** `trace_id` (regex on the log line → link to Tempo). The shipped `loki.yml` already defines it; your logs must contain the trace ID under a name the regex matches (`trace_id=…`, `"trace_id":"…"`).
- Tempo `tempo.yml` has `tracesToLogsV2` (Loki tag `trace_id`) and `tracesToMetrics` (Prometheus) configured, and Tempo's metrics-generator has `span-metrics` + `service-graphs` enabled for the TraceQL metrics panels.
- Every service propagates **W3C `traceparent`** and logs the trace ID.

---

## M1.1 — From a slow request metric to one trace (exemplars)

**Goal:** the p95 panel shows a latency spike — jump to an actual slow trace without copy-pasting IDs.

1. Open the latency panel in **Fleet Overview** (or your own histogram panel, see [`common/01`](../common/01-golden-signals.md) C1.4).
2. Enable **Exemplars** on the query (Panel editor → Query options → *Exemplars* ON). Exemplars appear as diamonds on the graph.
3. Click a diamond on the spike → *View trace* → Tempo opens the trace.
4. In Grafana 10+ the Tempo panel/Explore also supports *Trace → Logs* via `tracesToLogsV2` (needs the trace ID in the logs).

**Read it:** exemplars are sampled — a missing diamond on a bucket is normal. If no exemplars exist at all, check: app instrumentation emits them (`promhttp` histogram exemplars, OpenTelemetry Go/Java agents), Prometheus has exemplar storage enabled, and Grafana version ≥ 9.x.

---

## M1.2 — From a log line to its trace

**Goal:** an error log shows the request that failed — see the full call graph.

```logql
# Find error lines that carry a trace id, then click the derived field link (Tempo) on the line
{namespace=~"$namespace", app=~"$app"} | json | level=~"error|fatal" | trace_id != ""

# Logs belonging to one trace (drill-down)
{namespace=~".*"} |= "<paste-trace-id-here>"
```

**Read it:** in **Explore → Loki**, lines that contain the derived field show a small button (`Tempo`); the shipped `loki.yml` wires this as `derivedFields: trace_id` with `datasourceUid: ds-tempo`. The trace then shows every span of the request across services, including the slow/failed dependency. If the button is missing, the regex in the data source did not match the line format — fix the regex in the Loki data source settings.

---

## M1.3 — From a trace to its logs and metrics

**Goal:** you are already in Tempo — which logs belong to this trace, and which metric panel explains it?

- **Trace → Logs:** *Tempo data source → `tracesToLogsV2`* — the trace view has a *Logs for this span* button, querying Loki with `{pod=~"<service>.*"} |= "<trace id>"` (tag `trace_id` in `tempo.yml`).
- **Trace → Metrics:** `tracesToMetrics` in `tempo.yml` opens related metric queries (span metrics) filtered by `service`.
- **Span metrics panels:** the **Traces Overview** dashboard reads Tempo's metrics-generator output from Prometheus:

```promql
# Span rate per service (span-metrics processor output)
sum by (service) (rate(traces_spanmetrics_calls_total{service=~"$service"}[$__rate_interval]))

# Error ratio per service
sum by (service) (rate(traces_spanmetrics_calls_total{service=~"$service", status_code="STATUS_CODE_ERROR"}[$__rate_interval]))
/
sum by (service) (rate(traces_spanmetrics_calls_total{service=~"$service"}[$__rate_interval]))

# p95 span latency per service (seconds, from the latency histogram)
histogram_quantile(0.95, sum by (le, service) (rate(traces_spanmetrics_latency_bucket{service=~"$service"}[$__rate_interval])))
```

> Label names (`service`, `status_code`, `span_kind`…) depend on the Tempo metrics-generator config (`dimensions`, `intrinsic_dimensions`). Check with `traces_spanmetrics_calls_total` in Explore and adjust. These series are Prometheus-native, so alerts on them are plain Prometheus alert rules (see `tempo/rules/span-metrics-alerts.yml`).

---

## M1.4 — From a trace query to slow dependencies (TraceQL)

**Goal:** no metric tells you *which* downstream call is slow — ask the traces directly.

| Question | TraceQL (Explore → Tempo → TraceQL, or the **Slow Traces** table in Traces Overview) |
|---|---|
| Slow traces of one service | `{ resource.service.name = "checkout" && duration > 500ms }` (dashboard: `{ resource.service.name =~ "$service" && duration > $minDuration }`) |
| Failed traces | `{ resource.service.name = "checkout" && status = error }` |
| Slow database spans | `{ span.db.system != nil && duration > 100ms }` |
| A downstream error anywhere below checkout | `{ resource.service.name = "checkout" } >> { status = error }` |
| Time in one direct child (e.g. HTTP client call) | `{ resource.service.name = "checkout" } > { span.kind = client }` |

**Read it:** `>` = direct child, `>>` = any descendant. A trace where checkout is 900ms and its child DB span is 850ms means the DB is the bottleneck — go to [`common/05`](../common/05-database-health-check.md). `span.db.system != nil` style filters depend on OpenTelemetry semantic conventions (`db.system`, `db.statement`) — confirm the attribute name in Explore's span attributes.

---

## M1.5 — The three-panel war room layout

**Goal:** one row that walks metric → log → trace for a single service.

1. **Panel A (time series, Prometheus):** `sum(rate(http_requests_total{job="api", status=~"5.."}[$__rate_interval])) / sum(rate(http_requests_total{job="api"}[$__rate_interval]))` — the symptom.
2. **Panel B (time series, Loki):** `sum(rate({app="api"} |~ "(?i)error|exception|fatal"[$__auto]))` — the log evidence.
3. **Panel C (table, Tempo):** TraceQL `{ resource.service.name = "api" && status = error }` sorted by time — the example traces.
4. Align them: same dashboard time range; use **dashboard variables** `$job`/`$app`/`$service` that hold the *same* service name (give them identical names and textbox/query definitions so one selection drives all three panels).
5. In the panel **Data links** (or Tempo table's `traceID` → Tempo) configure click-through: metric panel → *Explore* with the same query at that time; Tempo table → trace view.

**Read it:** you do not need one giant dashboard — dashboards in this repo already link to each other top-right keeping time + variables (`loki` ↔ `tempo` ↔ `prometheus` configured in their provisioning YAMLs: `derivedFields`, `tracesToLogsV2`, `lokiSearch`).

---

## M1.6 — Correlation checklist and failure modes

| Hand-off | Must exist | If it does not work |
|---|---|---|
| Metric → Trace (exemplar) | exemplars in app + `--enable-feature=exemplar-storage` + Grafana *Exemplars* on | check `curl localhost:9090/api/v1/query_exemplars?query=...`; enable in Prometheus, instrument the app |
| Log → Trace (derived field) | trace ID in log line + derived field regex + datasource uid `ds-tempo` | open the Loki data source settings → Derived fields → test the regex on a real line |
| Trace → Logs (`tracesToLogsV2`) | Loki tag `trace_id`, `datasourceUid: ds-loki` in Tempo YAML | verify Loki is reachable from Tempo data source config; check the trace ID tag name |
| Trace → span metrics | Tempo metrics-generator `span-metrics` + Prometheus scraping Tempo | check `traces_spanmetrics_calls_total` in Explore; wait one scrape interval |
| Service graph | metrics-generator `service-graphs` + `traces_service_graph_request_total` in Prometheus | needs traffic flowing through ≥ 2 services |

**Time alignment note:** trace timestamps are UTC from OTel; logs from Loki use the timestamp the collector assigned; metrics are bucketed. A ± few seconds skew is normal — widen the drill-down range on either side of the spike.
