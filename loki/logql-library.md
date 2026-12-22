# LogQL Query Library — Grafana × Loki

Copy-paste LogQL for the Loki data source: stream selectors, line filters, parsers, label/line formatting, metric queries, dashboard variables and alerting recipes. Every block can be pasted into a **Logs** panel, a **Time series / Stat / Table** panel, or a Loki ruler rule.

> **How to read the examples.** Labels used throughout are `namespace`, `app`, `pod`, `level` — the most common conventions. If your streams use different label names (`job`, `service_name`, `container`, …), replace the label names; the query structure stays the same. Positional markers like `{1}` in parser sections refer to the block above them.

## Contents

1. [LogQL anatomy](#1-logql-anatomy)
2. [Stream selectors](#2-stream-selectors)
3. [Line filters](#3-line-filters)
4. [Parsers (turn text into labels)](#4-parsers-turn-text-into-labels)
5. [Label and line formatting](#5-label-and-line-formatting)
6. [Metric queries (log range aggregations)](#6-metric-queries-log-range-aggregations)
7. [Unwrapped ranges and aggregation operators](#7-unwrapped-ranges-and-aggregation-operators)
8. [Combining metric queries (binary operators)](#8-combining-metric-queries-binary-operators)
9. [Grafana integration: variables, intervals, panels](#9-grafana-integration-variables-intervals-panels)
10. [Alerting recipes (Loki ruler)](#10-alerting-recipes-loki-ruler)
11. [Performance and cost rules of thumb](#11-performance-and-cost-rules-of-thumb)
12. [Quick reference](#12-quick-reference)

---

## 1. LogQL anatomy

A LogQL query is two pipelines glued together:

```text
{stream selector}  | line filters & parsers | label_format / line_format   ← log query (returns lines)
{stream selector}  | filters & parsers | unwrap <field> | <aggregation> by (...) ([range])   ← metric query (returns numbers)
```

| Part | Purpose | Example |
|---|---|---|
| **Stream selector** `{...}` | Choose which streams (label sets) to read. **Mandatory.** | `{namespace="prod", app="checkout"}` |
| **Line filter** `\|=`, `!=`, `\|~`, `!~` | Drop lines by substring / regex. Cheapest filter — put first. | `\|= "timeout"` |
| **Parser** `json`, `logfmt`, `pattern`, `regexp` | Extract labels from the line. | `\| json` |
| **Label filter** `\| level="error"` | Filter or compare extracted labels. | `\| status >= 500` |
| **Metric range** `[5m]` or `[$__auto]` | Window used by metric queries only. | `rate(...[5m])` |

Two query families:

- **Log queries** return log lines → use them with the **Logs** panel.
- **Metric queries** wrap a log query in a function like `rate()` → return numbers → use them with Time series, Stat, Gauge, Bar gauge, Table, Pie.

---

## 2. Stream selectors

The selector is always wrapped in `{ }` and must contain at least one **non-empty** matcher (`label="value"`, `=~"..."`, `!=`, `!~`).

```logql
# all streams that have the label app with any value (the .+ keeps the matcher non-empty)
{app=~".+"}

# one namespace, one app
{namespace="prod", app="checkout"}

# any of several apps (regex alternation)
{namespace="prod", app=~"checkout|payments|cart"}

# exclude noisy streams
{namespace="prod", app!~"debug-.*"}

# multiple labels at once (and between different labels)
{namespace="prod", app="checkout", level=~"error|warn"}

# every stream (expensive — only for small test setups)
{namespace=~".+"}
```

Rules for selectors:

- **`=` is exact; `=~` is fully anchored regex.** `app=~"check"` matches only the value `check`, not `checkout`. Use `app=~"check.*"` or `app=~".*check.*"`.
- **Avoid `{job=~".+"}` in production dashboards** — it scans every stream in the tenant. Always scope down by namespace/app/pod.
- **Grafana variables in selectors:** single-value variables can use either form; multi-value variables are interpolated as a regex alternation, so use `=~`:

  ```logql
  {namespace=~"$namespace", app=~"$app"}
  ```

  When the user picks *All* the backend substitutes the variable's *All* value — set it to `.*` (see [§9](#9-grafana-integration-variables-intervals-panels)).

---

## 3. Line filters

Line filters drop whole lines **before** parsing — they are the main performance knob in LogQL.

| Operator | Meaning | Case | Example |
|---|---|---|---|
| `\|=` | contains substring | sensitive | `{app="api"} \|= "GET /health"` |
| `!=` | does not contain | sensitive | `{app="api"} != "healthcheck"` |
| `\|~` | matches regex | sensitive | `{app="api"} \|~ "status=(4\|5)[0-9]{2}"` |
| `!~` | does not match regex | sensitive | `{app="api"} !~ "\\bdebug\\b"` |
| `\|>` | contains substring | **insensitive** | `{app="api"} \|> "error"` |
| `!>` | does not contain | **insensitive** | `{app="api"} !> "trace"` |

```logql
# classic error filter (case-insensitive regex)
{namespace="prod", app=~"$app"} |= "$search" |~ "(?i)error|exception|fatal|panic|critical"

# faster: case-insensitive substring for one keyword
{namespace="prod", app=~"$app"} |> "timeout"

# chain filters: must contain "order" AND must NOT contain "debug"
{namespace="prod", app="checkout"} |= "order" !> "debug"

# regex anchors and escaped characters
{app="nginx"} |~ "^\\d+\\.\\d+\\.\\d+\\.\\d+ - - \\[.*\\] \"(GET|POST) /api/"
```

Cheap-first rule: chain `|=` substring filters **before** `|~` regex filters; regexes evaluate every line they see.

---

## 4. Parsers (turn text into labels)

Parsers run **after** line filters and turn parts of the line into labels you can filter (`| level="error"`) or format (`{{.level}}`).

### 4.1 `json` — JSON log lines

```logql
# extract every top-level field as a label
{app="json-api"} | json

# nested fields use underscore labels by default ({"request": {"status": 500}} → request_status)
{app="json-api"} | json | request_status >= 500

# rename labels while extracting
{app="json-api"} | json level="severity", status_code="http.status"

# expression syntax for arrays, conditionals and concatenation
{app="json-api"} | json first_level="items[0].level", msg="msg"

# filter on extracted values
{app="json-api"} | json | level="error" | status_code >= 500

# templated expression (Grafana variables supported)
{namespace=~"$namespace"} | json | level=~"error|fatal"
```

### 4.2 `logfmt` — `key=value` lines

```logql
{app="shipping"} | logfmt | duration > 2s | status=500

# keep only some labels (reduces cardinality)
{app="shipping"} | logfmt duration, method, status

# expression syntax
{app="shipping"} | logfmt dur="max(duration, 1s)"
```

### 4.3 `pattern` — line shape with positional labels

Pattern parser is faster than regex: `<_>` skips text, named fields become labels.

```logql
# line:  GET /api/orders?page=2 200 145ms
{app="nginx"} | pattern `<method> <path> <status> <latency>`

# then filter numerically on the extracted labels
{app="nginx"} | pattern `<method> <path> <status> <latency>` | status >= 500

# unnamed placeholders skip noise between labels
{app="nginx"} | pattern `<_> "<method> <path> <_>" <status> <_>`
```

### 4.4 `regexp` — full regex with named groups

```logql
{app="nginx"}
  | regexp `(?P<ip>\d+\.\d+\.\d+\.\d+) - - \[[^\]]+\] "(?P<method>[A-Z]+) (?P<path>\S+) [^"]+" (?P<status>\d{3})`
  | status >= 500
  | line_format "{{.ip}} {{.status}} {{.path}}"
```

### 4.5 `unpack` and `pack`

```logql
# `unpack` expands an embedded JSON object (commonly under the "packed" field)
{app="audit"} | json | unpack

# `pack` does the opposite: combines current labels into a single "Packed" field
{app="audit"} | json | pack
```

### 4.6 Label filters after parsing

```logql
{app="api"} | json | status_code >= 500 and method="POST"
{app="api"} | json | status_code >= 200 and status_code < 300
{app="api"} | json | duration > 1s
{app="api"} | json | level=~"error|fatal"
{app="api"} | json | user_id != ""
{app="api"} | json | duration > 500ms or level="error"      # available in recent Loki
{app="api"} | json | count_field > 0
```

Comparisons: `==`, `!=`, `>`, `>=`, `<`, `<=`; values can be strings (`| level="error"`), durations (`| duration > 250ms`), or numbers.

---

## 5. Label and line formatting

### 5.1 `label_format` — compute new labels

```logql
{app="api"} | json | label_format service="app", level_upper=`{{ .level | upper }}`

# rename a label
{app="api"} | json | label_format msg="message"

# drop a high-cardinality label from the output
{app="api"} | json | label_format user_id=""
```

### 5.2 `line_format` — rewrite the log line

```logql
{app="api"} | json | line_format "{{.level}} {{.msg}} [trace={{.trace_id}}]"

# change to Go-template string and drop original line
{app="json-api"} | json | line_format `{{ printf "%.0f" .duration_ms }}ms {{ .message }}`

# switch to structured output
{app="api"} | json | line_format `{{ . | toJson }}`
```

Template functions include `upper`, `lower`, `title`, `trim`, `trunc`, `substr`, `replace`, `printf`, `eq`, `ne`, `default`, `toJson`, `toLower`, `alignLeft`, `alignRight`. Templates use **Go template syntax** with `.`-prefixed labels: `{{.level}}`.

### 5.3 Useful combinations

```logql
# compact error view
{namespace="prod", app="checkout"} | json
  | level=~"error|fatal"
  | line_format `{{ .level }} | {{ .message }} | order={{ .order_id }}`

# count by extracted field
sum by (level) (rate({app="json-api"} | json [$__auto]))
```

---

## 6. Metric queries (log range aggregations)

Metric queries take a **log range** `[window]` (lines from the last `window`) and return numbers per series. Window is a duration literal (`5m`, `1h`) or `$__auto`.

| Function | Returns | Use it for |
|---|---|---|
| `rate(x [5m])` | lines per second | traffic / error rate time series |
| `count_over_time(x [5m])` | number of lines in the window | totals, pie/share panels |
| `bytes_rate(x [5m])` | bytes per second | ingestion cost, volume in bytes |
| `bytes_over_time(x [5m])` | bytes in the window | bytes per range (pie of bytes) |
| `absent_over_time(x [5m])` | `1` if no series exists | "no logs received" alerts |
| `first_over_time(x [5m])` | oldest sample | rare — last timestamp facts |
| `quantile_over_time` / `avg_over_time` / `max_over_time` / `min_over_time` / `sum_over_time` / `stdvar_over_time` / `stddev_over_time` / `last_over_time` | aggregates over **unwrapped** numeric samples only | see [§7](#7-unwrapped-ranges-and-aggregation-operators) |

### 6.1 Rate — lines per second

```logql
# total lines/s
sum(rate({namespace=~"$namespace"} [$__auto]))

# lines/s by app
sum by (app) (rate({namespace=~"$namespace", app=~"$app"} [$__auto]))

# lines/s by stream (all labels you want to keep inside by(...))
sum by (namespace, app) (rate({namespace=~"$namespace"} [$__auto]))

# error lines/s
sum(rate({namespace=~"$namespace"} |~ "(?i)error|exception|fatal" [$__auto]))

# by namespace and level (JSON logs)
sum by (namespace, level) (rate({namespace=~"$namespace"} | json | level=~".+" [$__auto]))
```

### 6.2 Count over time — totals in the window

```logql
# lines in the dashboard time range, by app (pie / bar panels)
sum by (app) (count_over_time({namespace=~"$namespace"} [$__range]))

# lines in the last hour (lower bound of the instant query)
sum(count_over_time({namespace="prod"} [1h]))

# errors in the last 24h by app
sum by (app) (count_over_time({namespace="prod"} |= "error" [24h]))
```

`$__range` is the whole dashboard range; `[$__auto]` is a step-sized window. Use `$__range` for **instant** totals (Stat/Table/Pie with an instant query), `$__auto` for **range** charts (Time series) and for rates in Stat panels.

### 6.3 Bytes — volume and cost

```logql
# ingestion rate (bytes/s) by app
sum by (app) (bytes_rate({namespace=~"$namespace"} [$__auto]))

# bytes over the dashboard range by app
sum by (app) (bytes_over_time({namespace=~"$namespace"} [$__range]))

# GB ingested per day over the last 6 hours, by namespace (table)
sum by (namespace) (bytes_over_time({namespace=~".+"} [1h])) / 1e9
```

### 6.4 Parsing before aggregating

```logql
# count by HTTP status extracted from nginx lines
sum by (status) (
  count_over_time({app="nginx"} | pattern `<ip> - - <_> "<method> <path> <_>" <status> <_>` [$__auto])
)

# top slow requests: average latency per path (unwrapped samples, §7)
topk(10,
  avg by (path) (
    avg_over_time({app="nginx"}
      | pattern `<ip> - - <_> "<method> <path> <_>" <status> <latency_ms>`
      | latency_ms != ""
      | unwrap latency_ms [5m])
  )
)
```

### 6.5 `absent_over_time`

```logql
# 1 when there were no lines matching the selector in the last 15m
absent_over_time({app="checkout"} [15m])

# per-group absence: count lines per app, flag apps with none — not directly possible;
# create one absent_over_time rule per critical stream instead (see §10)
```

---

## 7. Unwrapped ranges and aggregation operators

LogQL numbers are normally *line counts*. When your log line contains a **number** (latency, bytes, queue depth) use `unwrap <label>` to turn it into a numeric sample, then apply range aggregations and operators.

```logql
# log range → unwrap → aggregation operator → (optional) grouping
{app="gateway"} | json | unwrap duration_ms [5m]

# average, max, quantiles per route
avg by (route) (avg_over_time({app="gateway"} | json | unwrap duration_ms [5m]))
quantile by (route) (0.95, quantile_over_time({app="gateway"} | json | unwrap duration_ms [5m]))

# error budget: histogram of durations (Loki 2.9+)
histogram_quantile(0.95,
  sum by (le) (rate({app="gateway"} | json | unwrap duration_ms | __bucket__ [5m]))
)
```

Syntax shape:

```text
<operator> by|without (<labels>) ( <0..n parameters> , <log range with unwrap> )
```

| Operator | Parameters | Returns |
|---|---|---|
| `avg`, `sum`, `min`, `max`, `count` | none | single value per group |
| `quantile` | `0.95` (or several: `0.99, 0.95`) | quantile(s) |
| `topk`, `bottomk` | `10` | top/bottom k series |
| `stdvar`, `stddev` | none | variance / deviation |
| `sort`, `sort_desc` | none | ordering |

```logql
# top 10 routes by p95 latency
topk(10, quantile by (route) (0.95, quantile_over_time({app="gateway"} | json | unwrap duration_ms [5m])))

# max memory per pod from structured logs
max by (pod) (max_over_time({app="worker"} | json | unwrap heap_bytes [5m]))
```

Notes:

- `unwrap` needs a numeric label. Convert non-numeric text with a `pattern`/`regexp` extraction first.
- `avg_over_time` on unwrapped values is an **average of samples** (one per line) — many lines weight more.
- Unwrapped queries are more expensive than plain `rate()`; keep selectors tight.
- `label_filter` (`| duration_ms > 500`) can run before `unwrap` to reduce samples.

---

## 8. Combining metric queries (binary operators)

Metric queries can be joined with PromQL-style binary operators: `+ - * / %`, comparisons `== != > < >= <=`, and `and`, `or`, `unless`, `on(...)`, `ignoring(...)`, `group_left/group_right`.

```logql
# error ratio (0..1) — the most useful Loki ratio
sum(rate({namespace="prod"} |~ "(?i)error|exception|fatal" [5m]))
/
sum(rate({namespace="prod"} [5m]))

# per-app error ratio
sum by (app) (rate({namespace="prod"} |~ "(?i)error" [5m]))
/
sum by (app) (rate({namespace="prod"} [5m]))

# percent 0..100
100 * sum(rate({namespace="prod"} | json | level="error" [5m]))
    / sum(rate({namespace="prod"} [5m]))

# error ratio between two parsed severities
sum by (app) (rate({namespace="prod"} | json | level="error" [5m]))
/
sum by (app) (rate({namespace="prod"} | json | level=~"error|warn|info" [5m]))
```

Division by an empty vector yields **No data** (not an error) — good behaviour for dashboards.

---

## 9. Grafana integration: variables, intervals, panels

### 9.1 Built-in variables for LogQL

| Variable | Expands to | Use in |
|---|---|---|
| `$__auto` | a step-sized window computed from the dashboard range and panel width (e.g. `2m`, `15m`) | **range vectors in metric queries**: `rate(...[$__auto])` |
| `$__range` | full dashboard range as a duration (e.g. `6h`) | `count_over_time(...[$__range])`, instant totals |
| `$__interval` | numeric-ish interval string for panels | rarely needed in LogQL |
| `$__from`, `$__to` | epoch ms of the range | only in line filters if you embed timestamps |

**Never write fixed windows like `[5m]` in dashboard queries** — at a 30-day range they produce a jagged graph. Use `[$__auto]` for charts and `[$__range]` for instant totals. Fixed windows belong in **alert rules** (§10).

### 9.2 Template variables in Loki

Two kinds of variables, both created on the dashboard's *Variables* screen:

1. **Query variables backed by Loki labels.**
   - *Label names* (`type: 1`) → list all label names in the tenant.
   - *Label values* (`type: 2`) → list values of one label, optionally scoped by a stream selector.

   Stored in dashboard JSON as a structured query:

   ```json
   {
     "label": "app",
     "stream": "{namespace=~\"$namespace\"}",
     "type": 2,
     "refId": "StandardVariableQuery"
   }
   ```

   The `logs-overview` dashboard in this folder uses this shape for `$namespace` and `$app` (see [`dashboards/logs-overview.json`](dashboards/logs-overview.json)).

2. **Custom / textbox variables** — static lists (`prod,staging,dev`) or free text (`$search`).

### 9.3 Formatting multi-value variables

| Form | Result | When |
|---|---|---|
| `$var` / `${var}` | value(s) regex-escaped, multi-value joined with `\|` | inside `=~"$var"` in selectors and label matchers |
| `${var:raw}` | raw value(s) | exact match with `="${var:raw}"`, or when the value contains regex chars you want kept |
| `${var:regex}` | regex-safe value | when values include `.`, `+`, `()` and you need a literal match |
| `${var:pipe}` | values joined with `\|` | inside a regex alternation such as `\|~"(${var:pipe})"` |

```logql
# multi-value, regex-safe (All value must be .*)
{namespace=~"$namespace", app=~"$app"}

# exact single-value match
{namespace="${namespace:raw}"}

# search box inside a line filter (empty search matches everything)
{app=~"$app"} |= "$search"
```

Set the variable's *All* value to `.*` when it is used with `=~`; leave `$search` as an empty textbox default.

### 9.4 Panel type cheatsheet for LogQL

| You want | Query shape | Panel |
|---|---|---|
| Browse/tail lines | `{...} \|= "text" \|~ "regex"` | **Logs** (add `| json | line_format` to prettify) |
| Traffic over time | `sum by (app) (rate(...[$__auto]))` | Time series (stacked) |
| Error count / rate | `sum(rate(... \|~ "error" [$__auto]))` | Stat with thresholds, or Time series |
| Error ratio | `... / ...` | Gauge 0–100 (`unit: percent`) |
| Share by app/level | `sum by (app) (count_over_time(...[$__range]))` | Pie / Bar gauge |
| Ingestion cost | `sum by (app) (bytes_rate(...[$__auto]))` | Time series (`unit: Bps`) or Stat (`bytes`) |
| Latency from logs | `quantile by (route) (0.95, quantile_over_time(... \| unwrap ms [5m]))` | Time series |
| Top N routes by errors | `topk(10, sum by (route) (rate(...[$__auto])))` | Bar gauge / Table |
| "No logs" | `absent_over_time({...}[15m])` | Alert rule (not a dashboard panel) |

### 9.5 Logs panel tips

- Keep **log queries in Logs panels** and **metric queries in Time series/Stat** panels — mixing both in one panel is confusing and slow.
- The dashboard in this folder uses `maxLines` defaults; add `| line_format` to make structured logs readable:

  ```logql
  {namespace="prod", app="checkout"} | json | line_format `{{ .level }} {{ .msg }}`
  ```

- Use the **Logs panel's "Dedup"** option (settings → Deduplication) for noisy services.
- In Grafana's log details you can jump from a log line to a trace via a **derived field** configured on the Loki data source (regex extracting `trace_id` → internal link to Tempo).

---

## 10. Alerting recipes (Loki ruler)

Rules live in [`rules/alerting-rules.yml`](rules/alerting-rules.yml) and are evaluated by **Loki's ruler** (Loki ≥ 2.26 / 3.x). Unlike dashboards, **alert rules use fixed windows** (`[5m]`, `[1h]`) — they must not depend on dashboard settings.

```yaml
groups:
  - name: loki-logs-alerts
    interval: 1m
    rules:
      - alert: LokiErrorRatioHigh
        expr: |
          sum by (namespace) (rate({namespace=~".+"} |~ "(?i)error|exception|fatal|panic|critical" [5m]))
          /
          sum by (namespace) (rate({namespace=~".+"}[5m]))
          > 0.05
        for: 10m
        labels:
          severity: warning
        annotations:
          summary: "Error logs > 5% of all logs in {{ $labels.namespace }}"
```

Alert on **ratios** (`errors / total`) rather than absolute counts: ratios survive traffic changes. Use `absent_over_time({app="checkout"}[15m])` for *no data* detection.

Mount the file in the Loki config (example):

```yaml
ruler:
  storage:
    type: local
    local:
      directory: /etc/loki/rules
  rule_path: /tmp/loki/ruler
  alertmanager_url: http://alertmanager:9093
  enable_api: true
```

Copy `loki/rules/alerting-rules.yml` into a tenant folder under the rules directory (e.g. `/etc/loki/rules/fake/alerting-rules.yml`) — or upload it via the ruler API (`POST /loki/api/v1/rules/{namespace}`). In Grafana Cloud / Grafana-managed Loki, the same YAML can be adapted to Grafana alert rules (add a `datasource: ${DS_LOKI}` block per rule).

---

## 11. Performance and cost rules of thumb

1. **Line filters first, parsers after.** `{app="api"} |= "error" | json` is much cheaper than `{app="api"} | json | level="error"`.
2. **Narrow stream selectors.** `{namespace=~".+"}` reads every stream in the tenant. Always add app/pod where possible.
3. **Avoid high-cardinality labels** in `by (...)` (user ids, request ids, URLs with ids). Limit to namespace/app/level/pod.
4. **`|~` regexes over huge streams are expensive.** Prefer a `|=` substring, or a `pattern` parser on a narrowed stream.
5. **Rate/count over `[$__auto]`, not `[1s]`.** Small windows with long ranges explode the number of points.
6. **Don't parse twice.** Extract labels once with a parser and reuse them in `group by`.
7. **Use recording rules** for values you display on many dashboards (the `namespace:log_lines:rate5m` series in `rules/alerting-rules.yml`).
8. **Keep log query result limits** in mind: Logs panels fetch newest-first (max lines configurable per data source/query); use filters rather than scrolling.

---

## 12. Quick reference

| Need | Snippet |
|---|---|
| Select streams | `{namespace=~"$namespace", app=~"$app"}` |
| Must contain (case-insens.) | `\|> "error"` |
| Regex filter (case-insens.) | `\|~ "(?i)error\|timeout"` |
| Parse JSON | `\| json` |
| Parse `k=v` | `\| logfmt` |
| Parse by shape | `\| pattern \`<ip> <method> <path> <status>\`` |
| Filter parsed label | `\| status >= 500` |
| Extract value and aggregate | `avg by (route) (avg_over_time(... \| unwrap latency_ms [5m]))` |
| Rate | `sum by (app) (rate({...} [$__auto]))` |
| Count in range | `sum by (app) (count_over_time({...} [$__range]))` |
| Bytes rate | `sum by (app) (bytes_rate({...} [$__auto]))` |
| Error ratio | `sum(rate(err [$__auto])) / sum(rate(all [$__auto]))` |
| Top N | `topk(10, sum by (route) (rate({...} [$__auto])))` |
| Prettier lines | `\| json \| line_format \`{{ .level }} {{ .msg }}\`` |
| No-data alert | `absent_over_time({app="checkout"} [15m])` |

See also: [`README.md`](README.md) for the dashboard/operating guide and [`../grafana/cheatsheet.md`](../grafana/cheatsheet.md) for Grafana variables, intervals and provisioning shared by every pack.
