# Advanced · 01 — Advanced PromQL: Histograms, Subqueries, State and Anomalies

**Tier:** Advanced · **Plugin:** `prometheus` · **Libraries:** [`prometheus/promql-library.md`](../../prometheus/promql-library.md), [`grafana/cheatsheet.md`](../../grafana/cheatsheet.md) §2 · **Rules:** [`prometheus/rules/recording-rules.yml`](../../prometheus/rules/recording-rules.yml)

You know `rate()` and `sum by`. This file is the next layer: the operators and patterns that separate a dashboard that *looks* right from one that *is* right.

---

## A1.1 — Recording-rule tiers: make heavy queries cheap and consistent

**Problem:** a dashboard with 20 panels each computing `histogram_quantile(0.95, sum by (le, handler) (rate(http_request_duration_seconds_bucket[5m])))` re-aggregates millions of bucket series on every refresh, and every alert repeats the same expensive expression.

**Solution — record in tiers, from most detailed to most aggregated:**

| Tier | Naming (`level:metric:operation`) | Example | Consumed by |
|---|---|---|---|
| Source-level (per instance/label set) | `instance:...` | `instance:node_cpu_utilization:ratio` | host dashboards, node alerts |
| Workload-level (2–3 labels) | `namespace_pod_container:...` | `namespace_pod_container:container_cpu_throttling:ratio_rate5m` | containers / K8s dashboards |
| Objective-level (what alerts and SLO panels read) | `job:...` / `api:...` | `api:error_ratio:ratio_rate5m` | alerts, SLO panels, executive dashboards |

```yaml
# prometheus/rules/recording-rules.yml (style used in this repo)
groups:
  - name: slo-api
    interval: 30s
    rules:
      # Tier 1: keep handler + status detail, pre-aggregate the expensive bucket sum
      - record: job_handler_status:http_requests:rate5m
        expr: sum by (job, handler, status) (rate(http_requests_total[5m]))
      # Tier 2: drop detail for long-window objectives
      - record: job:http_requests:rate5m
        expr: sum by (job) (rate(http_requests_total[5m]))
      - record: job:http_errors:rate5m
        expr: sum by (job) (rate(http_requests_total{status=~"5.."}[5m]))
      # Tier 3: the ratio everyone reads
      - record: job:http_errors:ratio_rate5m
        expr: job:http_errors:rate5m / job:http_requests:rate5m
```

**Rules of thumb**

- Record when the same **expensive expression** is used ≥ 3 times (panels/alerts) **or** a dashboard needs a range longer than raw retention allows compactly (e.g. 30-day error budgets computed from 5m recorded series).
- Recording interval = evaluation interval (15–60s); the `rate` window should be ≥ 4× the scrape interval.
- Never record a raw high-cardinality gauge "just in case" — the recording series multiplies storage. Aggregate labels away.
- Recorded series are just series: add recording rules in a group name that reflects the owning team; validate with `promtool check rules` / `node tools/validate-rules.mjs`.

---

## A1.2 — Histogram quantiles done right (and when they are wrong)

```promql
# p95 over all handlers (sum by le FIRST — per-series quantiles then avg is wrong)
histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{job="api"}[$__rate_interval])))

# Compare p50 / p95 / p99 in one panel — divergence is the story
histogram_quantile(0.50, sum by (le) (rate(http_request_duration_seconds_bucket{job="api"}[$__rate_interval])))
histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{job="api"}[$__rate_interval])))
histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{job="api"}[$__rate_interval])))

# Average latency from the same histogram (count + sum), for contrast
sum(rate(http_request_duration_seconds_sum{job="api"}[$__rate_interval]))
/
sum(rate(http_request_duration_seconds_count{job="api"}[$__rate_interval]))

# Fraction of requests faster than 300 ms (Prometheus ≥ 2.40 classic-histogram-friendly helper)
histogram_fraction(0, 0.3, sum by (le) (rate(http_request_duration_seconds_bucket{job="api"}[$__rate_interval])))
```

**Accuracy caveat:** `histogram_quantile` **interpolates linearly inside the bucket** that contains the quantile. If your buckets are `[0.1, 0.5, 1, 5]` seconds, a p95 reported as 0.7s may really be anywhere from 0.5 to 1.0. Two consequences:

1. **Bucket design matters**: put several buckets around your SLO (e.g. 0.1, 0.25, 0.5, 0.75, 1.0, 2.5, 5) — the default buckets of common client libraries are a starting point, not a design.
2. **Aggregate first**: sum `_bucket` series across instances/handlers before calling `histogram_quantile`; computing a quantile from a *filtered subset* is fine, averaging quantiles is not.

**Native histograms** (Prometheus ≥ 2.40 behind `--enable-feature=native-histograms`, exported by some libraries): the same `histogram_quantile(0.95, sum(rate(http_request_duration_seconds[5m])))` works **without `_bucket`/`le`** and with much finer resolution; scrape config needs `scrape_classic_histograms: true` if you also want classic series. Grafana renders native histograms as heatmaps directly. If you switch, keep dashboards dual-compatible while both exist (check with `count(http_request_duration_seconds_bucket)`).

---

## A1.3 — Subqueries: peak, trough and "how long was it bad?"

A **subquery** `[<range>:<resolution>]` turns an instant expression into a range vector, so range functions can wrap it.

```promql
# Peak request rate over the last 24h (max over a sliding 5m rate)
max_over_time(sum(rate(http_requests_total{job="api"}[5m]))[24h:5m])

# Peak p95 latency over the last 24h — where is the worst minute?
max_over_time(
  histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{job="api"}[5m])))[24h:5m]
)

# How many minutes/hours was the target down over the range? (bool modifier turns the comparison into 0/1)
avg_over_time((up{job="api"} == bool 1)[$__range:$__interval]) * 100

# Hottest nodes: top 3 nodes by CPU, per cluster (topk by (...) form)
topk by (cluster) (3, sum by (cluster, node) (rate(node_cpu_seconds_total{mode!="idle"}[5m])))

# Error rate trend: 1h rate sampled every 5m, over the last 6h — smooth for a "flat line" panel
sum(rate(http_requests_total{job="api", status=~"5.."}[1h]))[6h:5m]
```

**Cost:** subqueries evaluate the inner expression at every resolution step — `[24h:5m]` = 288 inner evaluations per refresh. Keep resolution ≥ the inner `rate` window and prefer a recording rule for heavy inner expressions used in subqueries across many panels.

**Gotchas:** `delta()` on a gauge or counter can be misleading across resets; use `increase()`/`rate()` for counters, `deriv()` for "slope per second" on gauges. Use `resets(counter[1h])` to count counter resets (pods restarting, hosts rebooting: `resets(node_boot_time_seconds[1d])`? — boot time is a gauge; use `changes(node_boot_time_seconds[1d])`).

---

## A1.4 — State-aware expressions: `bool`, set operators, `offset`, `@`

```promql
# Comparison with bool returns 0/1 instead of filtering — keep it for aggregations
avg(up{job="api"} == bool 1) * 100

# "Error rate now AND it was also high an hour ago" (two series must exist and match on job)
(job:http_errors:ratio_rate5m{job="api"} > 0.05)
and
(job:http_errors:ratio_rate5m{job="api"} offset 1h > 0.05)

# "CPU above 80% but the pod is NOT throttled" — unless removes matching label sets
(sum by (pod) (rate(container_cpu_usage_seconds_total{container!=""}[5m])) > 0.8)
unless on (pod)
(sum by (pod) (rate(container_cpu_cfs_throttled_periods_total{container!=""}[5m])) > 0.05)

# Day-over-day comparison pinned at exact timestamps (the @ modifier evaluates at a fixed time)
sum(rate(http_requests_total{job="api"}[1h]))
// compare against last Monday 08:00 UTC: offset 7d @ <timestamp> — or stay dynamic with offset 7d
```

**Read it:** `and`, `or`, `unless` match on the **full label set** unless you add `on(...)`/`ignoring(...)`; mismatched labels are the reason these expressions return nothing. `bool` is the right tool when the comparison result must be averaged/burned rather than filtered.

---

## A1.5 — Anomaly-style detectors with nothing but PromQL

These are **heuristics**, not ML. They are cheap, explainable and good enough for "unusual for *this* series" alerts when static thresholds fail (weekly seasonality, different traffic sizes per tenant).

```promql
# Z-score vs the last 7 days of the same series: how many standard deviations is "now" from normal?
(
  sum by (handler) (rate(http_requests_total{job="api"}[5m]))
  -
  avg_over_time(sum by (handler) (rate(http_requests_total{job="api"}[5m]))[7d:30m])
)
/
stddev_over_time(sum by (handler) (rate(http_requests_total{job="api"}[5m]))[7d:30m])

# Same idea but robust to spikes: compare against the rolling median (p50) instead of the mean
sum by (handler) (rate(http_requests_total{job="api"}[5m]))
-
quantile_over_time(0.5, sum by (handler) (rate(http_requests_total{job="api"}[5m]))[7d:30m])

# Seasonality-aware: compare with the same weekday-hour last week (aligns weekly pattern, not a flat baseline)
sum by (handler) (rate(http_requests_total{job="api"}[5m]))
/
sum by (handler) (rate(http_requests_total{job="api"}[5m] offset 7d))

# Capacity forecast: bytes/s slope over 3 days → "additional bytes needed in 7 days"
predict_linear(node_filesystem_avail_bytes{job="node", mountpoint="/"}[3d], 7*86400)
```

**How to use them safely**

1. **Test on data** — graph the z-score for a week and look where it would have fired. Raise the threshold (e.g. |z| > 4) until false positives are unacceptable, not zero.
2. **Guard small baselines** — add `and on(handler) (rate > 0.5)` so a tenant with 1 request/min does not trigger on noise; `stddev` near zero also explodes the score.
3. **Combine with direction** — high z-score *below* the mean is a drop (traffic gone!), which is just as interesting.
4. **Keep an SLO alert underneath** — anomaly alerts catch the weird; SLO burn-rate alerts guarantee the users' experience. Never replace SLO alerts with anomaly detectors.

---

## A1.6 — Performance checklist for expensive panels

| Problem | Diagnosis | Fix |
|---|---|---|
| Panel slow / Explore shows millions of evaluated samples | wide selector (`job=~".*"`) or many series through `rate` + aggregation without recording | narrow labels, record a pre-aggregated series (A1.1) |
| `many-to-many matching not allowed` | binary op between two vectors with duplicate label sets | aggregate both sides first with `sum by (...)` on matching labels |
| Quantile panel jumps around | low traffic + small `rate` window + coarse buckets | widen `rate` window (`$__rate_interval`), add buckets, or show p95 with `max_over_time` subquery smoothing |
| Query returns data in Explore but panel is empty | panel variable empty (`=~""` matches nothing) or wrong unit/transform | check the variables first; `=~".*"` as a test |
| Dashboard renders hundreds of series | no aggregation (`by (instance)` scale) or repeated panels on high-cardinality vars | `topk`, aggregate by handler/service, repeat only on low-cardinality vars ([`mid/05`](../mid/05-reusable-dashboards-and-variables.md)) |
