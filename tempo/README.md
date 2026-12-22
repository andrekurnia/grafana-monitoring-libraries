# Grafana × Tempo — Template Pack

Traces dashboard, TraceQL query library and Prometheus alert rules for the **Tempo** data source (`pluginId: tempo`), plus the span-metrics / service-graph PromQL side.

```
tempo/
  README.md                        ← you are here: concepts, dashboard guide, setup, troubleshooting
  traceql-library.md               TraceQL recipes: filters, structural operators, select(), metrics, PromQL span metrics
  dashboards/
    traces-overview.json           Traces Overview — 10 query panels (4 TraceQL metrics + 6 TraceQL searches) + guide card
  rules/
    span-metrics-alerts.yml        3 recording rules + 4 Prometheus alerts on Tempo span-metrics / service-graph metrics
```

The dashboard is generated from [`tools/boards/tempo/traces-overview.mjs`](../tools/boards/tempo/traces-overview.mjs) — rebuild with `node tools/build.mjs --group tempo`.

---

## 1. How Grafana queries Tempo (the mental model)

```
TraceQL search   { span filter }  [> structure]  { span filter } | select(...)   → traces / spans   → Table, trace view
TraceQL metrics  { span filter } | rate() | quantile_over_time(...) by (...)    → time series      → Time series, Stat
                  (computed by Tempo's metrics-generator, local-blocks processor)
```

- **A trace** is a tree of **spans**. Each span has intrinsics (`name`, `status`, `kind`, `duration`) plus **attributes** scoped `span.*`, `resource.*`, `event.*`.
- **Trace search** filters whole traces by whether they contain a span matching your filter(s); structural operators (`>`, `>>`, `~`) match relationships between spans.
- **TraceQL metrics** aggregate spans over time windows on the Tempo side; they require the metrics-generator **local-blocks** processor (Tempo 2.4+). Without it the top row of the dashboard shows *No data* but the search panels work.
- **Span metrics & service graph** are a *different* path: the metrics-generator processors `span_metrics` and `service_graphs` write Prometheus metrics (`traces_spanmetrics_*`, `traces_service_graph_*`). Use those for alerting and for Grafana's Node graph / service map.

---

## 2. Before you import

1. **Data source** — *Connections → Data sources → Tempo*, URL `http://tempo:3200`. Or provision from [`../grafana/provisioning/datasources/tempo.yml`](../grafana/provisioning/datasources/tempo.yml) (uid `ds-tempo`, with Loki search / service map / metrics links to `ds-loki` and `ds-prometheus`).
2. **Traces flowing** — check *Explore → Tempo → Search* finds traces. If not, verify your OTel collector/SDK exports OTLP to Tempo.
3. **TraceQL metrics row (optional)** — enable `local-blocks` in the metrics-generator (config sketch in [`traceql-library.md` §9](traceql-library.md#9-span-metrics-and-service-graph-in-prometheus)).
4. **Span attributes** — search panels assume OpenTelemetry semantic conventions (`span.http.status_code`, `span.db.system`). Panels for attributes you don't emit simply show *No data*; edit the query to your attribute names.
5. **Import** — *Dashboards → New → Import* → `tempo/dashboards/traces-overview.json` → map `${DS_TEMPO}`.

---

## 3. Dashboard: `traces-overview.json`

### 3.1 Variables

| Variable | Type | Default | Used in |
|---|---|---|---|
| `Service regex` (`$service`) | Textbox | `.*` | `resource.service.name=~"$service"` in search panels (and `rootServiceName`-style filters can be added) |
| `Slow trace threshold` (`$minDuration`) | Textbox | `500ms` | `duration > $minDuration` in the slow-traces panel |

Textbox variables are used instead of dropdowns because the Tempo data source does not provide Prometheus-style `label_values()`; you can later switch `$service` to a query variable backed by Prometheus span metrics if you use them.

### 3.2 Panels

| Row | Panel | Type | Query / target | What it shows |
|---|---|---|---|---|
| TraceQL Metrics | Span Rate by Service | timeseries | `{} \| rate() by (resource.service.name)` | span throughput per service |
| | Error Span Rate by Service | timeseries | `{ status = error } \| rate() by (resource.service.name)` | error spans/s per service |
| | p95 Span Duration by Service | timeseries | `{} \| quantile_over_time(span:duration, .95) by (resource.service.name)` | latency trend (seconds) |
| | Total Spans in Range | stat | `{} \| count_over_time()` (instant) | one number for the selected range |
| Trace Search | Slow Traces (> $minDuration) | table | `{ resource.service.name=~"$service" && duration > $minDuration }`, `tableType: traces` | trace summaries — click a row to open the trace |
| | Error Traces | table | `{ resource.service.name=~"$service" && status = error }`, `tableType: traces` | traces containing an error span |
| | HTTP 5xx Spans | table | `{ resource.service.name=~"$service" && span.http.status_code >= 500 }`, `tableType: spans` | individual failing spans |
| | Database Spans | table | `{ resource.service.name=~"$service" && span.db.system != nil }`, `tableType: spans` | DB spans; look for long durations |
| Cross-Service | Downstream Errors | table | `{ $service } >> { status = error }`, `tableType: traces` | traces where the selected service is an ancestor of an error span |
| | Direct Child Spans | table | `{ $service } > { resource.service.name != nil }`, `tableType: traces` | traces where the selected service directly calls another span |

### 3.3 Reading it like an operator

1. **Top row:** error span rate or p95 rising for one service? Set `$service` to that service for the search panels below.
2. **Slow Traces:** open the slowest trace; in the waterfall find the span with the largest *self time* — that is the bottleneck.
3. **Error Traces / HTTP 5xx Spans:** open a trace and locate the failing span; its `status=error` and attributes (status code, exception event) tell you the cause.
4. **Downstream Errors vs Error Traces:** if *Downstream Errors* returns the same traces as *Error Traces*, the error originates below your service; if *Error Traces* has traces without downstream errors, the selected service is the origin.
5. **Jump to logs/metrics:** with the provisioning link config, use *Trace to logs* (Loki, by trace id) or click exemplars on the Prometheus dashboards.

---

## 4. Alert rules: `rules/span-metrics-alerts.yml`

**Prometheus rules** (not TraceQL) evaluated on Tempo span-metrics written to Prometheus. Metric names use the default Tempo namespace `traces`.

| Rule | Kind | Condition (summary) | Severity / for |
|---|---|---|---|
| `service:span_requests:rate5m` | record | span rate per service | — |
| `service:span_errors:ratio5m` | record | error-span ratio per service | — |
| `service:span_latency_p95:5m` | record | p95 latency per service | — |
| `TempoServiceHighErrorRate` | alert | error-span ratio > 5% | critical, 10m |
| `TempoServiceHighLatencyP95` | alert | p95 > 500ms for `checkout` | warning, 10m |
| `TempoServiceGraphFailures` | alert | failed calls > 5% on a client→server edge | warning, 10m |
| `TempoNoSpansReceived` | alert | `absent_over_time(traces_spanmetrics_calls_total{service="checkout"}[10m])` | critical |

Replace `checkout` selectors with your own services before deploying; rename metrics if you changed the Tempo metrics-generator namespace. Validated syntactically by `node tools/validate-rules.mjs`; load into Prometheus with `rule_files:`.

For **Grafana-managed TraceQL metrics alerts** see [`traceql-library.md` §10](traceql-library.md#10-alerting).

---

## 5. Provisioning checklist

- [ ] Tempo URL reachable from Grafana; *Save & test* on the Tempo data source.
- [ ] *Explore → Tempo* shows services/traces for the selected time range.
- [ ] `metrics_generator` runs `local-blocks` (for top-row metrics), `span_metrics` and `service_graphs` (for Prometheus rules & Node graph).
- [ ] Prometheus remote-writes are scraped (`traces_spanmetrics_calls_total` visible in Prometheus).
- [ ] Dashboard imported with `${DS_TEMPO}` mapped.
- [ ] `tempo/rules/span-metrics-alerts.yml` loaded into Prometheus (adjust service names).
- [ ] Optional cross-links: Tempo `tracesToLogsV2` → Loki, Prometheus exemplars → Tempo, Loki derived field → Tempo (already in `grafana/provisioning/datasources/`).

## 6. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| No traces at all | Nothing exported / wrong Tempo URL / tenant | Check OTel collector → Tempo; try *Explore → Search* with `{}` (or `{ resource.service.name != nil }`) |
| Search panels always empty but traces exist | `$service` regex doesn't match, or attribute names differ | Set `$service` to `.*`; inspect a real span's attributes and update the filters |
| Metrics row empty | `local-blocks` processor disabled or no metrics blocks yet | Enable the processor; wait for blocks to accumulate (minutes); widen the time range |
| `TempoServiceHighLatencyP95` etc. never fire | Prometheus doesn't have `traces_spanmetrics_*` | Check remote_write URL, Tempo namespace, reload Prometheus rules |
| Trace search times out | Very broad structural query over a long range | Narrow `$service`, add attribute filters, shorten the time range, reduce `limit` |
| A query with `$minDuration` errors | Invalid duration literal (e.g. `0.5`) | Use `500ms`, `2s`, `1m` |
| Spans have different attribute names | Instrumentation uses older/newer OTel conventions | Replace e.g. `span.http.status_code` with `span.http.response.status_code` in the panel queries |

## 7. Extending

Edit [`tools/boards/tempo/traces-overview.mjs`](../tools/boards/tempo/traces-overview.mjs) (`tq(query, { tableType, limit, metricsQueryType })` targets) and run:

```bash
node tools/build.mjs --group tempo
```

Recipes: [`traceql-library.md`](traceql-library.md). Grafana basics: [`../grafana/README.md`](../grafana/README.md), [`../grafana/cheatsheet.md`](../grafana/cheatsheet.md).
