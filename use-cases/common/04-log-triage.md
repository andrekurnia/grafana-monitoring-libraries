# Common · 04 — Log Triage ("Why did it fail?")

**Tier:** Common · **Plugins:** Loki (primary), Elasticsearch (alternative) · **Dashboards:** [`loki/dashboards/logs-overview.json`](../../loki/dashboards/logs-overview.json), [`elasticsearch/dashboards/logs-overview.json`](../../elasticsearch/dashboards/logs-overview.json) · **Libraries:** [`loki/logql-library.md`](../../loki/logql-library.md), [`elasticsearch/query-library.md`](../../elasticsearch/query-library.md)

**Assumed labels (Loki):** `{namespace="prod", app="checkout", pod="checkout-7c9f-abcde", level="info"}` for JSON logs. The Loki dashboard variables are `$namespace`, `$app` (both multi-value, All = `.*`) and `$search` (free-text line filter). Elasticsearch equivalent: index `logs-*`, field `level`, text field `message`, `service.name`.

---

## C4.1 — Is my app logging at all?

**Goal:** the first thing to check — no logs is a different problem than error logs.

```logql
# Log lines per second per app in the selected range
sum by (app) (rate({namespace=~"$namespace", app=~"$app"}[$__auto]))

# Total lines per app in the selected range (single number)
sum by (app) (count_over_time({namespace=~"$namespace", app=~"$app"}[$__range]))

# Ingestion rate in bytes/s per app (unexpected spikes = log storm / loop)
sum by (app) (bytes_rate({namespace=~"$namespace", app=~"$app"}[$__auto]))
```

**Read it:** a line that drops to zero (or disappears) while traffic exists → the app stopped logging, or the shipper stopped (check the agent), or the logs exceed Loki limits and are rejected. A sudden spike often precedes an incident (retry loop, crash loop). Alerts already shipped: `LokiLogVolumeDrop`, `LokiNoLogsReceived` (`loki/rules/alerting-rules.yml`).

---

## C4.2 — Find the error lines

```logql
# Case-insensitive free-text error search (works for any log format)
{namespace=~"$namespace", app=~"$app"} |~ "(?i)error|exception|fatal|panic|critical"

# Structured: JSON logs where level is a field — far more precise, cheaper
{namespace=~"$namespace", app=~"$app"} | json | level=~"(?i)error|fatal|critical"

# logfmt logs (key=value lines)
{namespace=~"$namespace", app=~"$app"} | logfmt | level=~"error|fatal"

# Pattern parser when neither json nor logfmt applies (e.g. "2026-12-22 ERROR [checkout] ...")
{app="checkout"} | pattern "<_> <level> <_> <msg>"
```

**Read it:** start with the regex only if you do not control the log format; whenever the app emits JSON, add `| json` (or `| logfmt`) — then you can filter by field (`status>=500`, `duration>1000`) instead of guessing words. In the Loki dashboard this is the **Error Logs** panel and the **Log Rate / Error Log Rate / Error Ratio** stats in the top row.

**Explore tip:** use *Explore → Loki → Live* for tailing during a deploy, and always set the time range narrow (last 15–60m) before broadening.

---

## C4.3 — Error ratio (is this getting worse?)

```logql
# Errors as a share of all logs (0..1) — same shape as the dashboard gauge
sum(rate({namespace=~"$namespace", app=~"$app"} |~ "(?i)error|exception|fatal|panic"[$__auto]))
/
sum(rate({namespace=~"$namespace", app=~"$app"}[$__auto]))

# Error lines per second per app (absolute volume)
sum by (app) (rate({namespace=~"$namespace", app=~"$app"} |~ "(?i)error|exception|fatal|panic"[$__auto]))
```

**Read it:** the ratio distinguishes "everything is broken" (ratio jumps, traffic flat) from "more traffic, same error share" (both scale, ratio flat). Alerts shipped: `LokiErrorRatioHigh` (> 5%), `LokiErrorRatioCritical` (> 25%), `LokiErrorLogRateHigh` (> 5/s).

---

## C4.4 — Which error message dominates? (top-k)

```logql
# Top 10 error messages (JSON logs with msg/message field)
topk(10, sum by (msg) (count_over_time({namespace=~"$namespace", app=~"$app"} | json | level=~"error|fatal" | keep msg, level [$__range])))

# No structured fields? Normalise into a label first, then count
sum by (template) (count_over_time(
  {namespace=~"$namespace", app=~"$app"} |= "timeout"
  | pattern "<_> level=error <_> msg=\"<template>\""
  [$__range]
))
```

**Read it:** one message dominating is usually a single root cause (downstream timeout, auth failure, disk full) — pick its exact text and search for it across all apps (`{namespace=~".*"} |= "that exact message"`). Many different messages rising together suggests an infrastructure problem (DNS, node, network, certificate). Watch cardinality: `by (msg)` over long ranges is expensive — keep the range short or aggregate first.

---

## C4.5 — Cut the noise: filter out health checks and known spam

```logql
# Keep only checkout lines, exclude health checks and 200 responses
{namespace="prod", app="checkout"}
  |= "checkout"
  != "/healthz"
  !~ "(?i)debug|heartbeat"

# Line filter operators: |= contains, != does not contain, |~ regex, !~ not regex, |> / !> pattern (newer Loki)
{app="checkout"} |= "order_id=" != "order_id=null" |~ "status=(4|5)[0-9]{2}"
```

**Read it:** filtering **before** parsing is much faster — Loki discards chunks that cannot match. Use `|=`/`!=` where possible and regex `|~` only when needed. `|>` (pattern) is faster than regex for repeated formats on Loki ≥ 3.0.

---

## C4.6 — Same job in Elasticsearch

```
# Lucene — error-level documents in the last range
level:(ERROR OR FATAL) AND service.name:"checkout"

# Lucene — find message text
level:ERROR AND message:"timeout" AND NOT message:"healthcheck"

# ES|QL — top error messages by service
FROM logs-*
| WHERE @timestamp >= NOW() - 1 HOUR
| WHERE level IN ("ERROR", "FATAL")
| STATS errors = COUNT(*) BY service.name, message
| SORT errors DESC
| LIMIT 10

# ES|QL — error count per 5 minutes
FROM logs-*
| WHERE level IN ("ERROR", "FATAL")
| STATS errors = COUNT(*) BY bucket = BUCKET(@timestamp, 5 minutes), service.name
| SORT bucket
```

**Read it:** Lucene is the fast free-text path (same as the **Logs** panel in the ES dashboard with the `$level` textbox). ES|QL is the SQL-like way to aggregate logs (panel *Table* or *Time series*); it applies the dashboard time range automatically, Lucene DSL targets do not (`elasticsearch/query-library.md` §6). See [`mid/06`](../mid/06-search-and-inventory.md) for index/search patterns.

---

## C4.7 — Log triage workflow (15 minutes to root cause)

1. **Define the symptom** — which app/namespace, since when, error visible to users?
2. **Volume first** — C4.1: are logs flowing, any sudden spike or drop?
3. **Error ratio and rate** — C4.3: is this new, or always been there?
4. **Top message** — C4.4: pick the dominant error text.
5. **Find the first occurrence** — set the time range to start 15 min before the spike, find the earliest occurrence of that message, and read the 20 lines around it.
6. **Correlate** — if there is a trace ID in the log line, jump to Tempo ([`mid/01`](../mid/01-metrics-logs-traces-correlation.md)); if it is a host/DB error, check [`common/02`](02-linux-host-health.md) / [`common/05`](05-database-health-check.md).
7. **Write the timestamp down** — put it in the incident timeline; add an annotation to the dashboard so the spike has a label on it.

**Pitfalls**

| Symptom | Cause | Fix |
|---|---|---|
| Queries error with *too many streams* | Selector too broad (`{namespace=~".*"}`) | Narrow labels (`app=`, `pod=`) or reduce the time range |
| `| json` does not produce `level` | Field is nested (`{"log":{"level":"error"}}`) or named differently | `| json level="log.level"` or check one raw line in Explore |
| Regex filter times out | Broad selector + heavy regex over long range | Narrow the selector first, use `|=` prefix, lower the range |
| Logs from Kubernetes missing | Only stdout/stderr are scraped | Write logs to stdout/stderr; check the namespace label exists on the stream |
| Error count includes HTTP 4xx "errors" | App logs client mistakes as `level=error` | Filter by field (`status>=500`) or ask the team to log 4xx at `warn` |
