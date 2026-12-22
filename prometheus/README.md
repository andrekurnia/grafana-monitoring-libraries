# Grafana × Prometheus — Template Pack

Prometheus plugin folder of the multi-plugin Grafana template collection (repo root: [`../README.md`](../README.md)). Import-ready Grafana dashboards + a categorized PromQL library + recording & alerting rules, covering **Linux hosts (node_exporter)**, **containers (cAdvisor / Docker)**, **Kubernetes (kube-state-metrics)** and **any other metric** through a dynamic Metric Explorer.

Everything is generated from small JS modules so the queries stay consistent and you can extend the pack in minutes.

## Contents

```
prometheus/
  README.md                  ← you are here
  promql-library.md          ~190 query blocks, categorized, with explanations (copy-paste source of truth)
  dashboards/                generated, import-ready Grafana JSON (schemaVersion 39, Grafana 10+)
    fleet-overview.json        20 panels / 22 queries   Golden-signal entry point for the whole fleet
    linux-hosts.json           39 panels / 67 queries   node_exporter USE dashboard (CPU, mem, disk, net, system)
    containers.json            26 panels / 32 queries   cAdvisor CPU, throttling, memory, network, fs, restarts
    kubernetes.json            37 panels / 45 queries   kube-state-metrics workloads, capacity, control plane
    metric-explorer.json       10 panels / 10 queries   pick ANY metric + aggregation + grouping dynamically
  rules/
    recording-rules.yml        20 recording rules (instance:..., namespace_pod_container:..., namespace_deployment:...)
    alerting-rules.yml         31 alert rules (targets, hosts, containers, kubernetes)
```

Dashboard sources live in [`../tools/boards/prometheus/`](../tools/boards/prometheus/) and the shared builders in [`../tools/lib.mjs`](../tools/lib.mjs). Totals: **5 dashboards, 132 panels, 176 PromQL queries** in JSON + **~190 blocks** in the library + **51 rules**.

## Quick start

### 1. Import via Grafana UI (recommended)

1. Grafana → **Dashboards → New → Import → Upload dashboard JSON file** → pick a file from `prometheus/dashboards/`.
2. Grafana asks for a Prometheus data source — select it (the JSON uses the `${DS_PROMETHEUS}` import placeholder, so it works with any data source UID).
3. Repeat for the other dashboards. Each dashboard links to the other dashboards in the same plugin folder (top-right dashboard links); the `job` / `instance` selections carry over because the variable names match.

### 2. Provision from files (optional)

Copy the JSON into your provisioning path (e.g. `/etc/grafana/provisioning/dashboards/reusable/`) and point a provider YAML at it. Because file provisioning does not resolve `__inputs`, either replace the placeholders with the data source UID:

```bash
sed -i 's/\${DS_PROMETHEUS}/<your-prometheus-datasource-uid>/g' prometheus/dashboards/*.json
```

or use the bundled helper, which does this for every plugin at once using the UIDs from [`../grafana/provisioning/datasources/`](../grafana/provisioning/datasources/) (`ds-prometheus` for Prometheus):

```bash
node ../tools/provision.mjs --out ./dist/dashboards
```

Setting `uid: ds-prometheus` on your Prometheus data source also matches without any replacement.

### 3. Load the rules

```yaml
# prometheus.yml
rule_files:
  - /etc/prometheus/rules/recording-rules.yml
  - /etc/prometheus/rules/alerting-rules.yml
```

`alerting-rules.yml` references several recording rules, so load both files together. Alertmanager routing is up to you (`severity: warning|critical` labels are set on every alert).

## Dashboards

| File | UID | Purpose | Variables | Needs |
|---|---|---|---|---|
| `fleet-overview.json` | `reusable-fleet-overview` | Scrape health, availability, fleet CPU/memory, top pods, capacity totals | `job`, `instance` | any Prometheus target; optional node/cAdvisor/KSM panels |
| `linux-hosts.json` | `reusable-linux-hosts` | CPU (modes, load/core, PSI, steal), memory (breakdown, swap, OOM), disk (util, IOPS, latency, predict fill, inodes), network (throughput, errors, TCP/socket, conntrack, softnet), system (uptime, fd, clock, temps, systemd) | `job`, `instance` | node_exporter |
| `containers.json` | `reusable-containers` | CPU/limit %, throttling, memory/limit %, RSS vs cache, swap, page faults, OOM, network, fs IO, restarts, threads | `job`, `instance`, `namespace`, `pod`, `container` | cAdvisor (kubelet or standalone); restart table needs KSM |
| `kubernetes.json` | `reusable-kubernetes` | Nodes/pods health, deployments/statefulsets/daemonsets, jobs, cronjobs, HPAs, PVCs, namespace requests/limits vs allocatable, optional control-plane row | `namespace`, `node`, `pod`, `deployment` | kube-state-metrics v2; control-plane row needs kube-prometheus-stack (or equivalent scrape jobs) |
| `metric-explorer.json` | `reusable-metric-explorer` | Raw series, `$agg by $group_by`, rate, increase, Top-N for **any** metric | `job`, `instance`, `metric`, `group_by`, `agg`, `top` | nothing extra |

### Reusability design

- **Datasource placeholder**: every query references `${DS_PROMETHEUS}` via `__inputs`, so no hard-coded UID.
- **Variable chaining**: `job → instance`, `job → namespace → pod → container`, `namespace/node → pod`, so dropdowns only ever list values that actually exist in your environment.
- **`All` = `.*` regex**: every variable supports multi-select; empty labels (e.g. `namespace` on plain Docker) still match `.*`, so the container dashboard works for Docker and Kubernetes alike.
- **`$__rate_interval` / `$__range`** everywhere: no hard-coded rate windows; queries stay correct at any zoom level and scrape interval.
- **Panel descriptions** explain what each panel shows and which exporter/collector it needs.
- **Common legend + unit conventions**: series are aggregated with `sum/avg/max by (...)` before any division; `legendFormat` shows `{{instance}}`, `{{namespace}}/{{pod}}/{{container}}`, etc.

### Tips for the Metric Explorer

- Pick `metric` (loaded via `metrics(.+)`), then `agg` (`sum|avg|max|min|count`) and `group_by` (`instance`, `pod`, `node`, `device`, `mode`, `le`, ...).
- Use **Rate** / **Increase** panels for counters (`*_total`), **Aggregated** for gauges. For histograms pick `group_by = le` and switch Aggregation to `sum`; the raw bucket values are shown, use the library's `histogram_quantile` recipe for percentiles.
- `job` / `instance` filters exclude series that lack those labels; set them to **All** when exploring metrics with different labels.

## Exporter prerequisites

| Source | Notes |
|---|---|
| `node_exporter` | Default collectors cover CPU, memory, disk, filesystem, network, load, filefd, stat, timex. Panels that need extra collectors: **systemd** (`node_systemd_unit_state`), **pressure**/PSI (kernel ≥ 4.20), **hwmon / thermal_zone** (temps), **cpufreq** (frequency), **rapl** (power). Panels simply show *No data* when a collector is disabled. |
| cAdvisor | Scraped by kubelet (`/metrics/cadvisor`) in Kubernetes or standalone `cadvisor` for Docker. Filters always exclude `container=""`, `container="POD"`, `image=""`. `container_fs_*` and `container_threads` are not emitted by all containerd/cgroup-v2 builds — those panels are optional. `container_oom_events_total` needs a recent cAdvisor. |
| `kube-state-metrics` v2 | Required for `kubernetes.json` and the summary panels on other dashboards. HPA metrics use the v2 names (`kube_horizontalpodautoscaler_*`); on older KSM (1.x / early 2.0) they were `kube_hpa_*`. |
| KSM resource metrics | `kube_pod_container_resource_requests{resource="cpu"}` / `..._limits{resource="memory"}` are used. On KSM ≥ 2.9 these generic metrics are deprecated in favour of `kube_pod_container_resource_requests_cpu_cores` / `..._requests_memory_bytes` and `kube_pod_container_resource_limits_cpu_cores` / `..._limits_memory_bytes`; if your KSM only exposes the split metrics, swap the names in the four namespace request/limit panels and in the two recording rules for namespace requests/limits. |
| Control-plane row | Requires scraped `kube-apiserver`, `etcd`, `kube-scheduler` metrics (kube-prometheus-stack does this by default). Delete the row if you use a managed control plane without these metrics. |

## Recording & alerting rules

- `rules/recording-rules.yml` — 20 rules using the `level:metric:operation` naming convention. Examples: `instance:node_cpu_utilization:ratio`, `instance_mountpoint:node_filesystem_utilization:ratio`, `namespace_pod_container:container_cpu_throttling:ratio_rate5m`, `namespace_deployment:kube_deployment_spec_replicas:sum`.
- `rules/alerting-rules.yml` — 31 alerts in four groups (`targets`, `node`, `containers`, `kubernetes`). Thresholds are deliberately conservative defaults; tune `for:` and thresholds to your SLOs.
- Dashboards work without the recording rules; switch heavy queries (or alert expressions) to the recorded series to cut Prometheus query load.

## Extending the pack

### Add another exporter (e.g. postgres_exporter, redis_exporter, blackbox)

1. Add a scrape job in `prometheus.yml` — it immediately shows up in the **Job** dropdown of Fleet Overview and Metric Explorer.
2. Explore it with Metric Explorer / copy a pattern from the library (`promql-library.md` §10: RED/USE template, process & Go runtime, blackbox).
3. Optional: create `tools/boards/prometheus/<name>.mjs` exporting the same shape as the existing boards and register it in `tools/boards/prometheus/index.mjs`. It automatically appears in the dashboard links of the other Prometheus dashboards.

### Add a new dashboard or panel

Edit the matching module in `tools/boards/prometheus/` (run from the repo root), then rebuild:

```bash
node tools/build.mjs --group prometheus   # writes prometheus/dashboards/*.json, validates grid + PromQL brackets
node tools/validate-rules.mjs             # validates <plugin>/rules/*.yml structure + balanced expressions
```

Panel helpers available from `tools/lib.mjs`: `ts` (timeseries), `stat`, `gauge`, `bar` (bar gauge), `pie`, `table`, `logs`, `text`, `row`, and target wrappers `T(expr, legend)`, `INSTANT(expr, legend)`, `TABLE(expr, legend)`. Layout is automatic (24-column flow), so just set `w`/`h` per panel. Full helper table: [`../grafana/README.md`](../grafana/README.md) §9.

### Add an alert

Append to `rules/alerting-rules.yml` under the right group, run `node tools/validate-rules.mjs`, and `promtool check rules prometheus/rules/*.yml` if you have Prometheus tooling available.

## Files at a glance

| Path | What it is |
|---|---|
| `dashboards/*.json` | Generated Grafana dashboards — import these |
| `promql-library.md` | ~190 categorized, reusable PromQL queries (source of truth for every panel) |
| `rules/recording-rules.yml` | Recording rules referenced by alerts and recommended for dashboards |
| `rules/alerting-rules.yml` | Alert rules with `severity` labels and `{{ $labels.* }}` annotations |
| `../tools/boards/prometheus/*.mjs` | Editable dashboard definitions (one module per dashboard) |
| `../tools/lib.mjs` | Shared builder library: panels, variables, layout, validation |
| `../tools/build.mjs` | Generator/validator for all plugin dashboards (`--group` to limit) |
| `../tools/validate-rules.mjs` | Lightweight rule-file validator (no dependencies) |
