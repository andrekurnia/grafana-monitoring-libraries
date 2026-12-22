# Common · 01 — Golden Signals for a Web Service

**Tier:** Common (start here) · **Plugins:** Prometheus · **Dashboards:** [`prometheus/dashboards/fleet-overview.json`](../../prometheus/dashboards/fleet-overview.json), [`metric-explorer.json`](../../prometheus/dashboards/metric-explorer.json) · **Queries:** [`prometheus/promql-library.md`](../../prometheus/promql-library.md)

**Tier:** Common · The four signals that answer "is the service healthy right now?" — **traffic, errors, latency, saturation** — plus the most basic one: *is the target even up?* Every alert you will ever need is a variation of these.

**Assumed labels:** your app exposes something like `http_requests_total{job="api", instance="10.0.0.5:8080", handler="/checkout", status="500", method="POST"}` and `http_request_duration_seconds_bucket{…, le="0.5"}`. If your metrics are named differently (many libraries expose `_count`/`_sum`/`_bucket` under another base name), only the metric names change — the patterns do not. Use **Metric Explorer** (`$metric` variable) to find yours.

---

## C1.1 — Is the target up?

**Goal:** know within seconds that Prometheus cannot scrape the service.

```promql
# Targets currently DOWN (one series per broken target)
up{job=~"$job"} == 0

# Availability % over the selected range, per job
avg by (job) (up{job=~"$job"}) * 100
```

**Read it:** `up == 1` means the last scrape succeeded. The series vanishes (not 0) if the target was removed from service discovery — the Fleet Overview **Targets Down** stat counts `up == 0` only, so a vanished target is caught by the *Hosts Reporting* / *Targets Up* stats instead.

**Alert idea:** `up{job="api"} == 0` for `1m` → warning; for `5m` → critical. Group by `job` + `instance`, put the instance in the alert annotation (`{{ $labels.instance }}`).

---

## C1.2 — Traffic (requests per second)

**Goal:** how much load is the service receiving, and where is it going?

```promql
# Total request rate
sum(rate(http_requests_total{job=~"$job"}[$__rate_interval]))

# Request rate by handler (timeseries or top-N bar)
sum by (handler) (rate(http_requests_total{job=~"$job"}[$__rate_interval]))

# Share of traffic per handler (pie / instant table)
sum by (handler) (rate(http_requests_total{job=~"$job"}[5m]))
```

**Read it:** a sudden **drop to zero** is as suspicious as a spike (deploy broken, LB removed target, DNS). A step up on one handler usually follows a client change or a retry storm.

**Alert idea:** traffic drop — `sum(rate(http_requests_total{job="api"}[5m])) < 0.2 * sum(rate(http_requests_total{job="api"}[5m] offset 1h))` for `10m` (compare with the same period last hour/day).

---

## C1.3 — Errors (5xx ratio)

**Goal:** separate *server* failures (5xx) from *client* mistakes (4xx). 4xx is usually not an incident; 5xx is.

```promql
# 5xx error ratio (0..1)
sum(rate(http_requests_total{job=~"$job", status=~"5.."}[$__rate_interval]))
/
sum(rate(http_requests_total{job=~"$job"}[$__rate_interval]))

# Error ratio per handler
sum by (handler) (rate(http_requests_total{job=~"$job", status=~"5.."}[$__rate_interval]))
/
sum by (handler) (rate(http_requests_total{job=~"$job"}[$__rate_interval]))

# 5xx requests per second per status code
sum by (status) (rate(http_requests_total{job=~"$job", status=~"5.."}[$__rate_interval]))
```

**Read it:** ratio (not raw count) so it is comparable across handlers and traffic levels. Combine with the unit `Percent (0.0–1.0)` in Grafana or multiply by 100. Guard divisions: when traffic is zero the result is `NaN` and Grafana shows *No data* — that is correct.

**Alert idea:** 5xx ratio > 5% for `5m` (warning) and > 25% for `2m` (critical). Add a traffic floor (`and sum(rate(http_requests_total[5m])) > 1`) so a tiny denominator does not page anyone.

---

## C1.4 — Latency (p95 / p99 from a histogram)

**Goal:** how slow are the slow requests? Averages hide tail latency.

```promql
# p95 and p99 latency in seconds, fleet-wide
histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{job=~"$job"}[$__rate_interval])))
histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{job=~"$job"}[$__rate_interval])))

# p95 per handler (top 10 slowest)
sort_desc(
  histogram_quantile(0.95, sum by (le, handler) (rate(http_request_duration_seconds_bucket{job=~"$job"}[$__rate_interval])))
)
```

**Read it:** always aggregate **`sum by (le)` first, then `histogram_quantile`** — computing quantiles per instance and averaging them afterwards is mathematically wrong. p95 > 1s while CPU is normal usually points to a downstream dependency — jump to [`mid/01`](../mid/01-metrics-logs-traces-correlation.md).

**Alert idea:** p95 > 0.5s for `10m` (warning), p99 > 2s for `5m` (critical). Tune to your SLO (see [`mid/03`](../mid/03-slos-error-budgets-and-alerting.md)).

---

## C1.5 — Saturation (in-flight requests + CPU)

**Goal:** the leading indicator — saturation shows up *before* latency and errors.

```promql
# Concurrent requests in flight (gauge; needs a server that exports it)
sum by (job) (http_requests_in_flight{job=~"$job"})

# CPU the service is using (cores) — cAdvisor if it runs in a container
sum by (pod) (rate(container_cpu_usage_seconds_total{job="cadvisor", pod=~"api-.*", container!=""}[$__rate_interval]))

# Go runtime: goroutines piling up (classic saturation/leak smell)
sum by (job) (go_goroutines{job=~"$job"})
```

**Read it:** if in-flight or goroutines grow linearly while traffic is flat, requests are queuing (slow DB, lock, external API). This is your earliest warning; check the dependency before users notice.

---

## C1.6 — One screen for the whole fleet

**Goal:** use the shipped dashboard instead of building from scratch.

1. Import [`prometheus/dashboards/fleet-overview.json`](../../prometheus/dashboards/fleet-overview.json) (see [`prometheus/README.md`](../../prometheus/README.md) *Quick start*).
2. Pick `$job` and `$instance` at the top; the row "Golden Signals" shows request/error/latency panels for every job.
3. Drill into a single host with **Linux Hosts**, a workload with **Containers / Kubernetes** — the dashboards link to each other top-right and keep the time range.

**Checklist after the first import**

- [ ] `$job` lists your scrape jobs
- [ ] **Targets Down** is 0 and **Targets Up** equals your expected target count
- [ ] At least one panel shows request rate > 0 (means the metric names match your app)
- [ ] Copy the alert ideas above into `prometheus/rules/alerting-rules.yml` and validate with `node tools/validate-rules.mjs`

**Pitfalls**

| Symptom | Cause | Fix |
|---|---|---|
| All app panels *No data*, `up` works | Metric names differ (`http_requests_total` vs `requests_total`) | Metric Explorer → type your metric → copy its series; adjust names |
| Error ratio shows 100% or 0 flat | Status label is numeric or missing | Check `http_requests_total` label set in Explore; use `status_code` or code path instead of `status` |
| Latency panel flat at 0 | Buckets in milliseconds (`_bucket` with ms values) | Either divide by 1000 or set unit to `ms` and drop the conversion |
| `histogram_quantile` returns NaN | No bucket series in range (no traffic) | Expected; add an *instant* stat and ignore empty ranges |
