# Grafana × Loki — Template Pack

Logs dashboard, LogQL query library and ruler alert rules for the **Loki** data source (`pluginId: loki`).

```
loki/
  README.md                        ← you are here: concepts, dashboard guide, provisioning, troubleshooting
  logql-library.md                 ~120 copy-paste LogQL recipes in 12 sections
  dashboards/
    logs-overview.json             Logs Overview — 11 panels: 4 stats + 1 gauge, 4 volume charts, 2 log panels
  rules/
    alerting-rules.yml             3 recording rules + 6 LogQL alert rules for the Loki ruler
```

The dashboard is generated from [`tools/boards/loki/logs-overview.mjs`](../tools/boards/loki/logs-overview.mjs) — edit the board and run `node tools/build.mjs --group loki` instead of hand-editing JSON.

---

## 1. How Grafana queries Loki (the mental model)

```
{stream selector}  | line filters | parsers | formatting        → log lines   → Logs panel
{stream selector}  | filters | unwrap | aggregation ([window])  → numbers     → Time series / Stat / Gauge / Pie
```

- **A stream is one unique label set** (like a Prometheus series). Loki stores lines in chunks per stream and indexes **only labels** — the log text is not indexed.
- **Line filters** (`|=`, `|~`, `|>`) are evaluated against the full text — they are the cheap, preferred way to search.
- **Parsers** (`json`, `logfmt`, `pattern`, `regexp`) extract labels from lines at query time so you can filter and group on fields.
- **Metric queries** wrap a log range in a function (`rate`, `count_over_time`, `bytes_rate`, …) so a Logs query becomes a chart.

Two consequences for dashboards:

1. **Every query must start with a non-empty stream selector.** `{namespace=~"$namespace", app=~"$app"}` is fine, `{}` is not valid LogQL.
2. **Metric queries need a range** (`[$__auto]` in dashboards, fixed `[5m]` in alert rules). Log queries do not take a range.

---

## 2. Before you import

1. **Data source** — *Connections → Data sources → Loki* with URL `http://loki:3100`. Or provision it from [`../grafana/provisioning/datasources/loki.yml`](../grafana/provisioning/datasources/loki.yml):

   ```yaml
   apiVersion: 1
   datasources:
     - name: Loki
       type: loki
       uid: ds-loki            # change the dashboard placeholder to this uid, or leave ${DS_LOKI} for import-time prompt
       url: http://loki:3100
       jsonData:
         maxLines: 1000
         timeout: 60
   ```

2. **Label names** — the dashboard assumes streams carry `namespace` and `app` labels (common in Kubernetes + Grafana Alloy/Promtail setups). If your streams use `job`, `service_name`, or `container` instead:
   - rename the labels in the two variables of the dashboard (*Dashboard settings → Variables*) and
   - search/replace the label names in the panel queries, or
   - simply edit [`tools/boards/loki/logs-overview.mjs`](../tools/boards/loki/logs-overview.mjs) and rebuild.

3. **JSON logs (optional)** — the *Log Volume by Level* panel uses `| json` and expects a `level` field in each JSON line. On plain-text logs that panel shows *No data* (not an error); ignore or remove it.

4. **Import** — *Dashboards → New → Import → Upload JSON* → choose `loki/dashboards/logs-overview.json` → pick your Loki data source when Grafana asks for **Loki** (placeholder `${DS_LOKI}`).

---

## 3. Dashboard: `logs-overview.json`

### 3.1 Variables

| Variable | Type | Query | Notes |
|---|---|---|---|
| `Namespace` (`$namespace`) | Query (Loki label values) | label values of `namespace`, no stream filter | multi + All (`.*`), refreshes on load |
| `App` (`$app`) | Query (Loki label values) | label values of `app` scoped to `{namespace=~"$namespace"}` | chained — changing namespace reloads app options |
| `Search text` (`$search`) | Textbox | — | free text applied with `\|= "$search"`; empty matches everything |

The two query variables use Loki's structured variable query (`type: 2` = label values, `label`, `stream`, `refId: "StandardVariableQuery"`). The dashboard JSON already carries this shape; the visual editor shows them as *Label values* with an optional *Stream selector*.

### 3.2 Panels

| Row | Panel | Type | Query (LogQL, abbreviated) | What to read from it |
|---|---|---|---|---|
| Loki Summary | Log Rate (lines/s) | stat | `sum(rate({...} [$__auto]))` | total log traffic after filters |
| | Error Log Rate (lines/s) | stat | `sum(rate({...} \|~ "(?i)error\|exception\|fatal\|panic\|critical" [$__auto]))` | yellow > 0.1, red > 1 lines/s |
| | Error Ratio | gauge | `100 * err_rate / total_rate` | % of lines that are errors; yellow 1%, red 5% |
| | Bytes Ingested | stat | `sum(bytes_rate({...} [$__auto]))` | bytes/s — ingestion cost signal |
| | Logs in Range | stat | `sum(count_over_time({...} [$__range]))` | total lines in the dashboard range |
| Log Volume | Log Volume by App | timeseries (stacked) | `sum by (app) (rate({...} [$__auto]))` | which app is noisy or silent |
| | Log Volume by Level (JSON logs) | timeseries (stacked) | `sum by (level) (rate({...} \| json \| level=~".+" [$__auto]))` | error/warn/info mix (JSON logs only) |
| | Error & Fatal Rate by App | timeseries | `sum by (app) (rate({...} \|~ "(?i)error\|fatal\|panic\|exception") [$__auto])` | errors per app over time |
| | Log Share by App | pie | `sum by (app) (count_over_time({...} [$__range]))` | who produced most lines in the range |
| Logs | All Logs (filtered) | logs | `{...} \|= "$search"` | live tail of the filtered selector |
| | Error Logs | logs | `{...} \|= "$search" \|~ "(?i)error\|exception\|fatal\|panic\|critical"` | focused error view |

### 3.3 Reading it like an operator

1. **Start at Error Ratio and Error Log Rate.** A ratio > 5% with flat total volume = error spike; a ratio that is flat while total volume drops = traffic loss.
2. **Check the per-app error chart.** One app diverging is almost always a release or dependency failure in that app.
3. **Filter to the app** with `$app`, set `$search` to an order id or request id, and use the **Error Logs** panel.
4. **Expand a log line** (*Log details*) to see all stream labels and parsed fields; with derived fields configured on the data source you get a link to the matching trace in Tempo.
5. **Correlate with metrics.** The `namespace`/`app` labels are usually the same as Prometheus `namespace`/`app` — use the Prometheus pack's Container/Kubernetes dashboards in the same time range.

---

## 4. Alert rules: `rules/alerting-rules.yml`

For **Loki's built-in ruler** (fixed windows, evaluated by Loki — not Grafana). Load it as described in [`logql-library.md` §10](logql-library.md#10-alerting-recipes-loki-ruler).

| Rule | Kind | Condition (summary) | Severity / for |
|---|---|---|---|
| `namespace:log_lines:rate5m` | record | lines/s by namespace | — |
| `namespace:error_log_lines:rate5m` | record | error-keyword lines/s by namespace | — |
| `app:error_log_ratio:rate5m` | record | error ratio by namespace+app | — |
| `LokiErrorRatioHigh` | alert | error ratio > 5% per namespace | warning, 10m |
| `LokiErrorRatioCritical` | alert | error ratio > 25% per namespace | critical, 5m |
| `LokiErrorLogRateHigh` | alert | > 5 error lines/s per app | critical, 5m |
| `LokiFatalOrPanicLogs` | alert | any line matching `panic\|fatal` | critical, 1m |
| `LokiLogVolumeDrop` | alert | 5m rate < 20% of 1h rate | warning, 10m |
| `LokiNoLogsReceived` | alert | `absent_over_time({app="checkout"}[15m])` | critical |

Before deploying, replace the example label names (`namespace`, `app`) and the `app="checkout"` selector in `LokiNoLogsReceived` with the streams you actually run. Rules are syntactically checked by `node tools/validate-rules.mjs`; they were not executed against a live Loki.

---

## 5. Provisioning checklist

- [ ] Loki reachable from Grafana (`/ready` on Loki returns 200).
- [ ] Data source added (or provisioned) and saved; click *Save & test*.
- [ ] Dashboard imported and `${DS_LOKI}` mapped to the Loki data source.
- [ ] Variables load: `Namespace` and `App` dropdowns are populated (if empty → no streams carry those label names; check *Explore → Loki → Label browser*).
- [ ] Panels show data; *Log Volume by Level* stays empty for non-JSON logs — expected.
- [ ] Rules copied to the ruler directory with your label names.

## 6. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `parse error ... syntax error` on a query with `$namespace` | An *All* option has an empty value or the variable is chained before it loaded | Ensure the variable's *All* value is `.*` (regex) and it refreshes *On dashboard load* |
| Variable dropdowns are empty | No streams with label `namespace`/`app` | Check actual label names in Explore (e.g. `job`, `service_name`); rename in dashboard variables + queries |
| All charts show *No data* but logs exist | Time range vs. Loki retention, or selector too narrow | Widen the range; verify with the *All Logs* panel and Explore |
| *Bytes Ingested* shows very small numbers | `bytes_rate` is per second | Expected; multiply by 3600 for bytes/hour or use `unit: bytes/sec (Bps)` |
| A time-series panel is one point | Query is a Logs query accidentally in a Time-series panel | Add a metric function (`rate`, `count_over_time`) with `[$__auto]` |
| `query time range ... exceeds limit` | Loki `max_query_length` / Grafana timeout with huge selector | Narrow namespace/app or reduce range; raise `timeout` in data source settings |
| Error ratio panel shows *No data* when there are no errors | Division by an empty vector | Expected — no logs means "no data", not 0% |

## 7. Extending

Add a panel or edit queries in [`tools/boards/loki/logs-overview.mjs`](../tools/boards/loki/logs-overview.mjs) and rebuild:

```bash
node tools/build.mjs --group loki
```

Recipes for every pattern in this pack are in [`logql-library.md`](logql-library.md). Shared Grafana concepts (variables, `$__auto`, provisioning, JSON anatomy) are in [`../grafana/README.md`](../grafana/README.md) and [`../grafana/cheatsheet.md`](../grafana/cheatsheet.md).
