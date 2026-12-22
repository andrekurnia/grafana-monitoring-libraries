# Mid · 03 — SLOs, Error Budgets and Alerting That Does Not Page Nobody

**Tier:** Mid · **Plugins:** Prometheus (primary), Loki / Tempo / SQL as SLI sources · **Where the rules live:** `prometheus/rules/recording-rules.yml`, `prometheus/rules/alerting-rules.yml`, `loki/rules/alerting-rules.yml`, `tempo/rules/span-metrics-alerts.yml` · **Guide:** [`grafana/README.md`](../../grafana/README.md) §10

**Why this matters:** an alert on "CPU > 90%" pages someone who can only watch. An alert on "we are burning the error budget 14× faster than allowed" pages someone who can act. This file shows how to build the second kind with the metrics you already have.

---

## M3.1 — Define an availability SLI (requests that worked ÷ requests) and its budget

**Goal:** one number that everyone agrees means "the service is working".

```promql
# SLI (good requests ratio) over the range — 1.0 = everything succeeded
sum(rate(http_requests_total{job="api", status!~"5.."}[$__rate_interval]))
/
sum(rate(http_requests_total{job="api"}[$__rate_interval]))

# Error budget consumed this month for a 99.9% SLO (28d window)
# bad events / allowed bad events; > 1.0 means the budget is already spent
1 - (
  sum(increase(http_requests_total{job="api", status=~"5.."}[28d]))
  /
  (sum(increase(http_requests_total{job="api"}[28d])) * (1 - 0.999))
)

# Budget remaining % (0..100; 0 = exhausted)
100 * (1 - (
  sum(increase(http_requests_total{job="api", status=~"5.."}[28d]))
  /
  (sum(increase(http_requests_total{job="api"}[28d])) * (1 - 0.999))
))
```

**Read it:** decide *good* = non-5xx (availability SLI) **and** optionally *fast* = not in the "slow" bucket of your latency histogram (latency SLI: `requests with le="0.5" / all requests`). Record it:

```yaml
# prometheus/rules/recording-rules.yml  (add under your own group)
groups:
  - name: slo
    rules:
      - record: api:requests_total:rate5m
        expr: sum(rate(http_requests_total{job="api"}[5m]))
      - record: api:bad_requests:rate5m
        expr: sum(rate(http_requests_total{job="api", status=~"5.."}[5m]))
      - record: api:error_ratio:ratio_rate5m
        expr: api:bad_requests:rate5m / api:requests_total:rate5m
      - record: api:latency_fast_ratio:ratio_rate5m
        expr: |
          sum(rate(http_request_duration_seconds_bucket{job="api", le="0.5"}[5m]))
          /
          sum(rate(http_request_duration_seconds_count{job="api"}[5m]))
```

**Alert idea:** budget remaining < 25% → warning ticket; 0% → freeze feature releases (process, not a page).

---

## M3.2 — Multi-window burn-rate alerts (the industry standard)

**Goal:** page fast when the burn is fast, stay quiet on blips. Error budget burn rate = how many times faster than the SLO allows you are consuming the budget.

| Severity | Long window | Short window | Burn rate (for a 99.9% SLO, budget = 0.001) | Meaning |
|---|---|---|---|---|
| Page (critical) | 1h | 5m | **14.4×** | At this rate the whole 30-day budget is gone in ~2 days |
| Page (critical) | 6h | 30m | **6×** | Budget gone in ~5 days |
| Ticket (warning) | 3d | 6h | **1×** | Budget gone in ~30 days — slow burn |

```promql
# Error ratio over a window (use the recorded series or this expression directly)
(api:error_ratio:ratio_rate5m > (14.4 * 0.001))
and
(
  sum(rate(http_requests_total{job="api", status=~"5.."}[1h]))
  /
  sum(rate(http_requests_total{job="api"}[1h]))
) > (14.4 * 0.001)
```

**Read it:** the **short window** confirms the problem is still happening (prevents "it recovered 3 minutes ago" pages); the **long window** confirms it is significant (prevents tiny-denominator noise). The threshold `burn × (1 − SLO)` is simply the allowed error ratio over that window: for a 99.9% SLO and a 14.4× burn, error ratio > 0.0144. Put `for: 2m` on the rule — the windows already smooth the signal.

Record both windows once, then the alert is a two-series comparison:

```yaml
# prometheus/rules/recording-rules.yml (under the slo group from M3.1)
- record: api:error_ratio:ratio_rate1h
  expr: |
    sum(rate(http_requests_total{job="api", status=~"5.."}[1h]))
    /
    sum(rate(http_requests_total{job="api"}[1h]))
- record: api:error_ratio:ratio_rate6h
  expr: |
    sum(rate(http_requests_total{job="api", status=~"5.."}[6h]))
    /
    sum(rate(http_requests_total{job="api"}[6h]))
```

```promql
# Fast-burn page: 5m ratio AND 1h ratio both above 14.4 × 0.001 (use .Rate5m and .Rate1h series)
(api:error_ratio:ratio_rate5m{job="api"} > 0.0144)
and
(api:error_ratio:ratio_rate1h{job="api"} > 0.0144)

# 6× burn over 6h (second page condition; budget exhausted in ~5 days)
api:error_ratio:ratio_rate6h{job="api"} > 0.006
```

**Alert rule sketch (Grafana managed alerting, fast-burn page):**

```text
Query A (Prometheus, instant):  api:error_ratio:ratio_rate5m{job="api"}
Query B (Prometheus, instant):  api:error_ratio:ratio_rate1h{job="api"}
Condition: A > 0.0144  AND  B > 0.0144
for: 2m
Labels: severity=critical, slo=api-availability
```

---

## M3.3 — Latency SLO ("95% of requests faster than 500 ms")

```promql
# "Slow" request ratio from a histogram: fraction of requests NOT in le="0.5"
sum(rate(http_request_duration_seconds_bucket{job="api", le="0.5"}[5m]))
/
sum(rate(http_request_duration_seconds_bucket{job="api", le="+Inf"}[5m]))
```

**Read it:** the "fast ratio" drops below 0.95 when more than 5% of requests take > 0.5s. Then treat the slow ratio as the error ratio in M3.2 (burn rate = slow_ratio / 0.05 for a 95% SLO). Works the same for Loki (`LokiErrorRatioHigh` in `loki/rules/alerting-rules.yml`) and for span metrics (`service:span_errors:ratio5m` in `tempo/rules/span-metrics-alerts.yml`).

---

## M3.4 — Alert rule anatomy in Grafana (so you can build any alert)

Everything in this repo is either a **Prometheus-format rule file** (evaluated by Prometheus/Loki ruler) or a **Grafana-managed rule** (Alerting → Alert rules → New alert rule):

| Part | Meaning | Sane default |
|---|---|---|
| Query | standard panel query (Prometheus, Loki, SQL, cloud …) | instant queries for alerts; range for *reduce* |
| Reduce | combine range points into one number (Last, Mean, Max, Min) | `Last` for gauges, `Mean`/`Max` for noisy series |
| Threshold | the condition (e.g. `IS ABOVE 0.05`) | one condition per rule; combine with `AND` queries if needed |
| Evaluate every / Pending period (`for`) | how often, and how long condition must hold | `1m` / `5m` for symptom alerts; `1m` / `0` for "target down / logs gone" |
| Labels | routing keys: `severity`, `team`, `service`, `slo` | always set `severity: warning|critical` |
| Annotations | message using `{{ $labels.instance }}`, `{{ $values.A.Value }}` | human summary + runbook URL |
| No data / Error handling | *NoData* → Normal / Alerting; *Error* → Alerting | `NoData: Alerting` for "should always have data" signals like `up`/heartbeats; keep `Normal` for optional metrics |
| Keep firing | stay in Alerting during pending/failed evaluations | useful for availability alerts |

**Alert rule hygiene**

- One alert = one **symptom** ("checkout errors > 5%") linked to the **cause** dashboard. Cause alerts (disk 90%, pod restarts) are warnings/tickets or are inhibited by the symptom alert.
- No `for: 0` unless the signal is definitive (target down, heartbeat missing, backup job failed).
- Every alert says **what to do**: a runbook link or the dashboard UID + panel title.
- Alert on **ratios**, not raw counts, unless the count itself is the event (deadlock happened, backup failed).

---

## M3.5 — Routing, grouping, inhibition and silences

- **Labels drive routing:** `severity=critical` → pager (PagerDuty/Opsgenie); `severity=warning` → Slack/email ticket. Configure once in Grafana *Alerting → Notification policies* (or in Alertmanager if you use the external one).
- **Grouping:** group by `alertname`, `job`/`service`, `cluster`; `group_wait` 30s so related alerts arrive together; `group_interval` 5m; `repeat_interval` 4h for warnings, 1h for critical.
- **Inhibition:** a "target down / cluster unreachable" alert should suppress the dozens of "CPU/latency/error" alerts it causes — configure `inhibit_rules` in Alertmanager (`source_matchers: [alertname="..."]`, `target_matchers: [severity="warning"]`) or use *Mute timings* for maintenance windows.
- **Silences:** planned maintenance / known-broken → silence by label matcher with an expiry and a comment; never silence by `alertname` globally.
- **Dedup:** one rule per service, variables inside the query; do not copy-paste 50 rules per instance.

---

## M3.6 — Alerting on *absence* (the alerts people forget)

```promql
# Target scrape series disappeared
absent_over_time(up{job="checkout"}[10m])

# Or scrape failing
up{job="checkout"} == 0
```

```logql
# Loki: no logs from an app for 15 minutes (already in loki/rules/alerting-rules.yml as LokiNoLogsReceived)
absent_over_time({app="checkout"}[15m])
```

```promql
# Tempo span metrics: no spans for 10 minutes (tempo/rules/span-metrics-alerts.yml: TempoNoSpansReceived)
absent_over_time(traces_spanmetrics_calls_total{service="checkout"}[10m])
```

```sql
-- PostgreSQL: no successful heartbeat row? use a gauge instead: alert when value changes are missing
-- (Grafana "No data → Alerting" is the cleanest way for SQL heartbeat queries)
```

**Read it:** `absent_over_time` fires when the series has no samples *at all* in the window — perfect for "the agent stopped, the pod stopped existing, the exporter died". Use `No data → Alerting` on a stat panel query for the same effect in Grafana-managed rules.

---

## M3.7 — Validate and ship the rules

```bash
node tools/validate-rules.mjs               # structure + balanced brackets + severity labels for every <plugin>/rules/*.yml
promtool check rules prometheus/rules/*.yml # if you have Prometheus tooling: full PromQL parse + unit test support
promtool test rules my-slo-test.yml         # unit-test alert expressions against series (recommended for SLO rules)
```

Rules are parsed at Prometheus startup; a syntax error is logged and the whole file's group is skipped — so validate in CI before deploying (`tools/validate-rules.mjs` is dependency-free and already wired to every rules file in this repo).
