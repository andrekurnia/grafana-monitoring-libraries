# Use Cases — From First Dashboard to SRE Platform

**16 playbooks · 105 use cases · 3 tiers (Common → Mid → Advanced)**

The plugin folders answer *"what can this data source do?"*. This folder answers *"I have a real problem right now — what do I open and what do I type?"*. Every use case follows the same shape so you can skim: **Goal → Query → Read it → Alert idea**, plus pitfalls and a triage flow where it helps.

---

## 1. The three tiers

| Tier | Folder | Who it is for | What it assumes | Files | Use cases |
|---|---|---|---|---|---|
| **Common** | [`common/`](common/) | anyone on day one, on-call for the first time | Prometheus/node/cAdvisor/kube-state metrics, Loki, SQL, cloud metrics are being scraped | 6 | 41 |
| **Mid** | [`mid/`](mid/) | service owners, SRE-lite, dashboard authors | you want correlation, SLO alerting, cost, reusable templates and discovery | 6 | 38 |
| **Advanced** | [`advanced/`](advanced/) | SRE / platform engineers | recording-rule architecture, multi-source correlation, query cost, alerting at scale, GitOps and security | 4 | 26 |

**Suggested order:** finish Common in one sitting → keep Mid/03 (SLOs) and Mid/05 (reusable dashboards) open as references → read Advanced/01 before writing your own recording rules, Advanced/04 before rolling out alerting to a team.

---

## 2. Index of playbooks

### Common — first day, what is broken?

| # | File | What it covers | Primary plugins | Use cases |
|---|---|---|---|---|
| C1 | [`01-golden-signals.md`](common/01-golden-signals.md) | up / traffic / errors / latency / saturation + fleet overview | `prometheus` | 6 |
| C2 | [`02-linux-host-health.md`](common/02-linux-host-health.md) | CPU, load, memory, disk, disk I/O, network, host corner cases | `prometheus` (node_exporter) | 8 |
| C3 | [`03-containers-and-kubernetes-quick-checks.md`](common/03-containers-and-kubernetes-quick-checks.md) | throttling, OOM, restarts, pending pods, node health, top consumers | `prometheus` (cAdvisor, kube-state-metrics) | 7 |
| C4 | [`04-log-triage.md`](common/04-log-triage.md) | is it logging, error lines, error ratio, top messages, noise filters, ES equivalent | `loki`, `elasticsearch` | 7 |
| C5 | [`05-database-health-check.md`](common/05-database-health-check.md) | connections, long queries, locks, cache hit, bloat, deadlocks, xid wraparound | `sql` | 8 |
| C6 | [`06-cloud-quick-checks.md`](common/06-cloud-quick-checks.md) | EC2, Azure VMs, GCP VMs/Cloud SQL, data-source diagnostics, cross-cloud pane | `cloudwatch`, `azure-monitor`, `google-cloud-monitoring` | 5 |

### Mid — correlation, operations and reliability

| # | File | What it covers | Primary plugins | Use cases |
|---|---|---|---|---|
| M1 | [`01-metrics-logs-traces-correlation.md`](mid/01-metrics-logs-traces-correlation.md) | exemplars, derived fields, trace→logs, TraceQL, the war-room layout | `prometheus`, `loki`, `tempo` | 6 |
| M2 | [`02-kubernetes-operations.md`](mid/02-kubernetes-operations.md) | rollouts & HPA, requests vs usage, slow workload workflow, capacity, pressure, CronJobs & certs | `prometheus` (Kubernetes) | 7 |
| M3 | [`03-slos-error-budgets-and-alerting.md`](mid/03-slos-error-budgets-and-alerting.md) | SLI & error budget, multi-window burn rate, latency SLO, alert anatomy, routing, absence alerts | `prometheus`, `loki`, `tempo`, `sql` | 7 |
| M4 | [`04-capacity-cost-and-rightsizing.md`](mid/04-capacity-cost-and-rightsizing.md) | disk forecasting, memory leaks, CPU over-provisioning, idle cloud resources, growth, review cadence | `prometheus`, `cloudwatch`, `azure-monitor`, `google-cloud-monitoring` | 6 |
| M5 | [`05-reusable-dashboards-and-variables.md`](mid/05-reusable-dashboards-and-variables.md) | env variables, chained variables, repeating panels, transformations, drill-down links, template checklist | `grafana` | 6 |
| M6 | [`06-search-and-inventory.md`](mid/06-search-and-inventory.md) | Elasticsearch search & aggregations, Azure Resource Graph, Metric Explorer, Loki labels, search cost | `elasticsearch`, `azure-monitor`, `prometheus`, `loki` | 6 |

### Advanced — SRE and platform engineering

| # | File | What it covers | Primary plugins | Use cases |
|---|---|---|---|---|
| A1 | [`01-forecasting-and-advanced-promql.md`](advanced/01-forecasting-and-advanced-promql.md) | recording-rule tiers, histograms & native histograms, subqueries, state-aware PromQL, anomaly heuristics, query performance | `prometheus` | 6 |
| A2 | [`02-cross-source-correlation.md`](advanced/02-cross-source-correlation.md) | SQL × Prometheus panels, golden path end-to-end, ES × Prometheus via request ID, multi-cloud pane, slow-query correlation, blackbox probes | `sql`, `prometheus`, `tempo`, `loki`, `elasticsearch`, cloud plugins | 6 |
| A3 | [`03-advanced-logs-and-traces.md`](advanced/03-advanced-logs-and-traces.md) | LogQL metric queries, label hygiene, Loki ruler rules, TraceQL structure, span & service-graph metrics, ES aggregations | `loki`, `tempo`, `elasticsearch` | 6 |
| A4 | [`04-alerting-at-scale-and-platform-design.md`](advanced/04-alerting-at-scale-and-platform-design.md) | rule placement, lifecycle, routing & inhibition, rule tests & CI, cardinality cost control, GitOps, security, post-incident review | all | 8 |

---

## 3. How to run a use case

1. **Open the playbook file** — pick the use case ID (e.g. C1.4 latency, M3.2 burn rate, A1.2 histograms).
2. **Open the matching library or dashboard** — every file's header links the plugin library (`../../<plugin>/<library>.md`) and the provisioned dashboard JSON that already contains the query.
3. **Adapt the selectors** — the queries use the repo's variable conventions (`$job`, `$instance`, `$namespace`, `$pod`, `$service`, `$subscription`, …) and `$__rate_interval` / `$__range` / `$__interval`. Replace the job names and metric labels with yours (the "Read it" note usually says which labels are assumed).
4. **Try it in Explore first**, then copy into a panel or an alert rule. For Prometheus/Loki/Tempo rules, mirror the YAML in `prometheus/rules/`, `loki/rules/`, `tempo/rules/` and run `node tools/validate-rules.mjs`.
5. **Make it reusable** — apply [`mid/05`](mid/05-reusable-dashboards-and-variables.md) M5.6 before sharing the dashboard with your team.

---

## 4. Coverage map (plugin → where it is used)

| Plugin folder | Common | Mid | Advanced |
|---|---|---|---|
| [`grafana`](../grafana/) general | — | M5 | A4 |
| [`prometheus`](../prometheus/) | C1, C2, C3 | M1, M2, M3, M4, M6 | A1, A2 |
| [`loki`](../loki/) | C4 | M1, M3, M6 | A2, A3 |
| [`tempo`](../tempo/) | — | M1, M3 | A2, A3 |
| [`sql`](../sql/) | C5 | M3 | A2 |
| [`elasticsearch`](../elasticsearch/) | C4 | M6 | A2, A3 |
| [`influxdb`](../influxdb/) | — | — | see [`influxdb/influxdb-query-library.md`](../influxdb/influxdb-query-library.md) |
| [`cloudwatch`](../cloudwatch/) | C6 | M4 | A2 |
| [`azure-monitor`](../azure-monitor/) | C6 | M4, M6 | A2 |
| [`google-cloud-monitoring`](../google-cloud-monitoring/) | C6 | M4 | A2 |

> `influxdb` has a query library and dashboard but no dedicated use-case playbook yet — the patterns map 1:1 to the Prometheus/SQL ones (Flux `aggregateWindow`, `from() |> range() |> filter()`).

---

## 5. Conventions used in every file

- **Header line:** `Tier · Plugins · Dashboards · Libraries · Rules` with relative links back to the plugin folders.
- **Use case structure:** `Goal` (one line) → `Query` (copy-paste ready, fenced by language: `promql`, `logql`, `traceql`, `kql`, `sql`, `yaml`, `json`, `text`) → `Read it` (what the result means and the caveats) → `Alert idea` where an alert is the natural next step.
- **Variables:** Prometheus/Loki dashboards use template variables (`$job`, `$instance`, …); panel queries use Grafana's built-in range variables (`$__rate_interval`, `$__range`, `$__interval`) so they adapt to the time picker.
- **Metric names:** Kubernetes metrics assume kube-state-metrics v2 and cAdvisor names (`container_cpu_usage_seconds_total`, `kube_pod_container_resource_requests`, `kube_horizontalpodautoscaler_*`, …). If yours differ, check the metric names in [`prometheus/promql-library.md`](../prometheus/promql-library.md) or Metric Explorer ([`mid/06`](mid/06-search-and-inventory.md) M6.4).
- **Links are relative** and work on GitHub — open any file from the repo tree, not from a renderer that strips relative paths.

---

## 6. Validation status

The queries, rules and expressions in these files were checked for **syntax and internal consistency** against the plugin libraries in this repo; they have **not** been executed against live data sources (different metric names, labels and versions are common). Each plugin's README lists version assumptions. Treat the "Read it" sections as the contract: if the numbers look wrong, the labels or units are the first thing to check.
