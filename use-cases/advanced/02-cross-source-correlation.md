# Advanced · 02 — Cross-Source Correlation

**Tier:** Advanced · **Plugins:** `prometheus` × `sql` × `loki` × `tempo` × `elasticsearch` × cloud plugins · **Dashboards:** [`fleet-overview.json`](../../prometheus/dashboards/fleet-overview.json), [`postgresql-database-overview.json`](../../sql/dashboards/postgresql-database-overview.json) · **Libraries:** [`prometheus/promql-library.md`](../../prometheus/promql-library.md), [`sql/postgresql/queries.md`](../../sql/postgresql/queries.md), [`loki/logql-library.md`](../../loki/logql-library.md)

One data source answers "what". Two aligned data sources answer "why". The advanced skill is making different data sources agree on **time and labels** so a single panel can tell the whole story.

---

## A2.1 — Business metrics (SQL) × infrastructure metrics (Prometheus) in one panel

**Goal:** plot "orders per minute" next to "HTTP p95 latency" to see whether a latency spike is accompanied by volume or is purely technical.

```sql
-- Data source A (PostgreSQL, sql_primary) — one row per 5-minute bucket
SELECT
  $__timeGroupAlias(created_at, '5m'),
  count(*) AS orders
FROM orders
WHERE $__timeFilter(created_at)
GROUP BY 1
ORDER BY 1
```

```promql
-- Data source B (Prometheus) — same 5-minute shape
histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{job=~"$job"}[5m])))
```

**How to combine them**

1. Add both queries to a **time-series panel** (Grafana lets each query pick its own data source).
2. In **Transform data**, add **Join by field** on `Time` (outer join). Rename columns with **Organize fields**.
3. In the query options, set **Min step** on the SQL query to `5m` so both sides sample at the same cadence, and keep Grafana's time range for both.
4. If the values have wildly different scales (orders in hundreds, latency in 0.2s), put them on two panels or use a **Y-axis** override / second axis — do not overlay unrelated units on one axis.

**Read it:** comparing a business KPI and an SLI on the same time axis tells you whether an incident is "infrastructure" or "expected load". Remember SQL rows are *events in the range* (their timestamp comes from your query), while Prometheus samples are *instants* — alignment is as good as your bucket choice, so keep both buckets equal.

**Pitfall:** joining SQL and Prometheus series with *different* label sets (`Time`, `orders` vs `Time`, `Value`) and relying on **Merge** instead of **Join by field** leaves two sparse series; always join on `Time` explicitly.

---

## A2.2 — The golden path: metric spike → exemplar → trace → logs

**Goal:** go from "p95 latency jumped at 14:03" to the exact slow request and its log lines in four clicks.

**Step 1 — metric → trace (exemplars).** Enable exemplars in the Prometheus query options (`exemplar: true` is on in the repo's templates for the latency panels). Grafana overlays small diamonds on the graph; clicking one opens the linked trace in Tempo. Exemplars require the app to record `trace_id` with the histogram observation:

```go
// client side example: attach trace id to the histogram (client library supports exemplars)
requestDuration.WithLabelValues(handler).(prometheus.ExemplarObserver).
  ObserveWithExemplar(seconds, prometheus.Labels{"trace_id": traceID})
```

**Step 2 — trace → logs.** The Tempo data source config uses `tracesToLogsV2` (derived field from Loki): a span tag `trace_id` is mapped to the Loki label/line and a **Logs for this span** button appears. Loki dashboard side: a derived field with regex `trace_id=([a-f0-9]+)` turns the ID in log lines into a clickable link to Tempo ([`mid/01`](../mid/01-metrics-logs-traces-correlation.md) has the JSON).

**Step 3 — logs → trace.** From a Loki log line containing `trace_id=4bf92f...`, the derived field link opens `/explore` at Tempo with that ID. No copying IDs between tabs.

**Panel recipe**

| Panel | Data source | Query |
|---|---|---|
| Latency p95 (with exemplars) | Prometheus | `histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{job=~"$job"}[$__rate_interval])))` |
| Span latency breakdown | Tempo (Search or `traces_spanmetrics_latency_bucket`) | filter `service.name = $service` |
| Error logs for the service | Loki | `{app="$service"} \|= "ERROR"` with trace derived field |

**Read it:** the golden path is the fastest known correlation loop because each hop narrows the blast radius — metric narrows *time*, exemplar narrows to *one request*, trace narrows to *one span*, logs give the *message*.

---

## A2.3 — Elasticsearch logs × Prometheus metrics through a shared request ID

**Goal:** the app logs to Elasticsearch; you want to jump from a spike on a Prometheus dashboard to the ES documents for the requests that failed at that moment.

Prometheus histogram exemplars accept an arbitrary label, so attach a request/correlation ID:

```promql
# exemplar label is queryable in the exemplar tooltip; use the same key in the app log line
# (echo the label in the log: "correlation_id=abc123")
sum by (le) (rate(http_request_duration_seconds_bucket{job="api"}[$__rate_interval]))
```

In the panel, add a **Data link** on the latency field that opens Explore → Elasticsearch with a query for the time window:

```text
level:(ERROR OR FATAL) AND service.name:"checkout"
```

Do the per-request hop via the correlation ID: log line has `correlation_id=abc123`; in Explore on Elasticsearch the same ID is found with `message:"abc123"`. If you also log to Loki, a derived field completes the chain ([`mid/01`](../mid/01-metrics-logs-traces-correlation.md) M1.2).

**Kibana-in-Grafana note:** Grafana's Elasticsearch data source reads the same indices as Kibana; use `service.name.keyword` for term filters and `@timestamp` for time. Keep log field names stable (ECS) so both dashboards and queries survive.

**Read it:** correlation IDs are the cheapest observability upgrade in any stack — one middleware (generate `X-Request-ID`, put it in every log line and span/histogram) turns "some requests were slow" into "this request was slow, here are its 12 log lines".

---

## A2.4 — Multi-cloud unified overview (AWS + Azure + GCP + on-prem)

**Goal:** one row per environment/cloud showing the same four signals — target up, CPU, error ratio, saturation — regardless of which data source produced them.

```text
Panel 1  AWS EC2 CPU        → CloudWatch      (data source aws_cloudwatch, region $region)
Panel 2  Azure VM CPU       → Azure Monitor   (Metrics Builder or VM Insights KQL)
Panel 3  GCP VM CPU         → Google Cloud Monitoring (PromQL: compute_googleapis_com:instance_cpu_utilization)
Panel 4  On-prem host CPU   → Prometheus      (node_cpu_seconds_total)
```

**Normalization rules (the whole trick)**

- **Percent vs fraction:** CloudWatch `CPUUtilization` and Azure `Percentage CPU` are 0–100; PromQL `rate(node_cpu_seconds_total{mode!="idle"}[5m])` is 0–1. Multiply PromQL by 100 (or set unit `percentunit` per panel — never mix on one axis).
- **Time grain:** align panel aggregation to the source's native grain (CloudWatch 1m–5m, Azure Metrics 1m+, GCP 60s) and set **Min interval**; a 60s panel cannot show 10s Prometheus detail for a fair comparison.
- **Namespace and instance IDs differ per cloud** (AWS `i-0abc`, Azure `/subscriptions/.../virtualMachines/vm1`, GCP `projects/p/zones/z/instances/i`). Use one variable per cloud (`$region/$instance` for CloudWatch, `$subscription` for Azure, `$project/$instance` for GCP) and only join them in the dashboard title, not in queries.
- **Error semantics differ:** Azure `Heartbeat` present/absent, GCP `instance/uptime` resetting, CloudWatch `StatusCheckFailed`. Put the per-cloud "is it alive" query under the same **threshold colouring** so an operator does not have to learn three idioms during an incident.

**Shared layout:** one collapsed row per cloud (repeating by `$cloud` only if the variable is low-cardinality); the top row is always the normalized signals. See the multi-cloud section of [`common/06-cloud-quick-checks.md`](../common/06-cloud-quick-checks.md) for the per-source queries.

**Pitfall:** a mixed-datasource dashboard cannot have alerts built on a *transformation* that joins queries across clouds — Grafana-managed alert rules evaluate a single query (or a reduce over it). For unified alerting, keep one rule per cloud (same labels: `service`, `severity`) and route by labels; the overview dashboard is for humans, the rules are per source.

---

## A2.5 — Database latency × application latency (slow-query correlation)

**Goal:** "the API was slow at 10:15" — was it the database?

```sql
-- PostgreSQL: pg_stat_statements — top statements by mean execution time (needs the extension)
SELECT
  calls,
  round(total_exec_time::numeric, 1) AS total_ms,
  round(mean_exec_time::numeric, 2)  AS mean_ms,
  round((100 * shared_blks_hit / NULLIF(shared_blks_hit + shared_blks_read, 0))::numeric, 1) AS cache_hit_pct,
  left(query, 120) AS query
FROM pg_stat_statements
ORDER BY mean_exec_time DESC
LIMIT 10
```

```sql
-- Active long-running queries right now (gauge-like: refresh on a short interval)
SELECT
  now() - query_start AS duration,
  state,
  wait_event_type || ':' || coalesce(wait_event, '') AS wait,
  left(query, 120) AS query
FROM pg_stat_activity
WHERE state <> 'idle' AND now() - query_start > interval '5 seconds'
ORDER BY duration DESC;
```

```promql
# Compare the same window on the app side
histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{job="api"}[$__rate_interval])))
```

**Read it:** `pg_stat_statements` is **cumulative since reset** — reset it after a deploy (`SELECT pg_stat_statements_reset()`) so `mean_exec_time` describes current code, and put a "top 10 by mean_ms" table next to the app p95 graph. A rising app p95 accompanied by a DB query whose `mean_exec_time` stays flat points at the app (GC, thread pool, downstream HTTP); a DB query whose `mean_exec_time` spikes at the same timestamps confirms the DB. `pg_stat_activity` gives the **live** picture (locks, wait events, `idle in transaction`) that `pg_stat_statements` cannot.

**See also:** [`sql/postgresql/queries.md`](../../sql/postgresql/queries.md) and [`common/05-database-health-check.md`](../common/05-database-health-check.md) for blocking/lock queries and MySQL/MSSQL equivalents ([`sql/mysql/queries.md`](../../sql/mysql/queries.md), [`sql/mssql/queries.md`](../../sql/mssql/queries.md)).

---

## A2.6 — Synthetic probes (blackbox_exporter) × real traffic

**Goal:** is the service *reachable from outside* AND *healthy*, and is TLS expiring?

Prometheus `blackbox_exporter` produces probe metrics for an URL/DNS/TCP target:

```promql
# Probe success (1 = up) per probed target — the same metric for HTTP/TCP/DNS probes
probe_success{job="blackbox"} == 0

# Time to first byte / total probe duration
probe_duration_seconds{job="blackbox"}
probe_http_duration_seconds{job="blackbox", phase="connect"}

# TLS certificate expiry: seconds until the certificate stops being valid
probe_ssl_earliest_cert_expiry{job="blackbox"} - time() < 14 * 24 * 3600

# DNS lookup latency
probe_dns_lookup_time_seconds{job="blackbox"}
```

```promql
# Real user traffic for comparison (same panel, second query)
sum(rate(http_requests_total{job="api", status!~"5.."}[5m]))
/
sum(rate(http_requests_total{job="api"}[5m]))
```

**Read it:** `probe_success = 0` with real traffic still flowing = the probe path is broken (DNS, firewall, wrong URL) or only one region is affected — choose two probe locations; `probe_success = 1` while the error ratio is high = the endpoint answers but rejects (auth, 4xx), which probes do not judge. The certificate rule is one of the highest-value, lowest-noise alerts you can add: `for: 1h` on "expires in < 14 days" and a ticket at 7 days.

**Pitfall:** blackbox probes come from wherever Prometheus runs — an outage of Prometheus itself looks like "all probes failed". Pair every `probe_success == 0` alert with `up{job="blackbox"} == 0` and inhibit the probe alerts when the exporter is down ([`mid/03`](../mid/03-slos-error-budgets-and-alerting.md) M3.5).
