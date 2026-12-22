# Query Library — Google Cloud Monitoring (`stackdriver`)

Copy-paste recipes for the Grafana **Google Cloud Monitoring** data source. Three query modes are covered: **PromQL** (recommended, used by the shipped dashboard), **Builder** (`timeSeriesList` — native metric types, aligners and reducers) and **MQL** (`timeSeriesQuery`), plus **SLO** targets and template variables.

> **Verify names before trusting a panel.** Cloud Monitoring metric types, labels and their 0–1 vs 0–100 scale differ per service and can change. Open **Explore → Google Cloud Monitoring**, pick the mode, and use autocomplete / the metric picker. Builder shows every native metric type; PromQL autocomplete shows the rewritten name and the labels that actually exist on the series.

---

## 1. Choosing a query mode

| Situation | Mode |
|---|---|
| Writing a dashboard as code / copy-pasting expressions | **PromQL** (`queryType: "promQL"`) |
| Discovering a metric, picking a percentile (distribution metric), or clicking a query together | **Builder** (`queryType: "timeSeriesList"`) |
| Ratio of two metrics or fan-out joins that PromQL makes awkward | **MQL** (`queryType: "timeSeriesQuery"`) — legacy language, frozen by Google; do not use for new work unless required |
| Error budget / burn rate of a defined SLO | **SLO** (`queryType: "slo"`) |

---

## 2. PromQL mode

Target JSON:

```json
{
  "queryType": "promQL",
  "promQLQuery": {
    "expr": "avg by (instance_name) (compute_googleapis_com:instance_cpu_utilization) * 100",
    "projectName": "my-project",
    "step": ""
  }
}
```

- `projectName` — the project queried; empty string = data source default. In a dashboard this is `"$project"`.
- `step` — empty = automatic; otherwise a duration string such as `"60s"`.
- Standard PromQL syntax is supported: selectors `=`, `!=`, `=~`, `!~`; `avg/max/min/sum/count by (…)`; `rate()`, `increase()`, `irate()`, `* on() / ignoring()`, `topk()`, `histogram_quantile()`, recording-style arithmetic.
- **Metric name rewriting** (native type → PromQL name): take the service domain before the first `/`, replace every `.` with `_`; replace every `/` with `_` in the remainder; join with `:`.

| Native metric type | PromQL |
|---|---|
| `compute.googleapis.com/instance/cpu/utilization` | `compute_googleapis_com:instance_cpu_utilization` |
| `compute.googleapis.com/instance/network/received_bytes_count` | `compute_googleapis_com:instance_network_received_bytes_count` |
| `agent.googleapis.com/cpu/utilization` | `agent_googleapis_com:cpu_utilization` |
| `agent.googleapis.com/memory/percent_used` | `agent_googleapis_com:memory_percent_used` |
| `agent.googleapis.com/disk/percent_used` | `agent_googleapis_com:disk_percent_used` |
| `kubernetes.io/container/cpu/request_utilization` | `kubernetes_io:container_cpu_request_utilization` |
| `kubernetes.io/container/memory/request_utilization` | `kubernetes_io:container_memory_request_utilization` |
| `kubernetes.io/node/cpu/allocatable_utilization` | `kubernetes_io:node_cpu_allocatable_utilization` |
| `cloudsql.googleapis.com/database/cpu/utilization` | `cloudsql_googleapis_com:database_cpu_utilization` |
| `cloudsql.googleapis.com/database/memory/utilization` | `cloudsql_googleapis_com:database_memory_utilization` |
| `cloudsql.googleapis.com/database/disk/utilization` | `cloudsql_googleapis_com:database_disk_utilization` |
| `pubsub.googleapis.com/subscription/num_undelivered_messages` | `pubsub_googleapis_com:subscription_num_undelivered_messages` |
| `pubsub.googleapis.com/subscription/oldest_unacked_message_age` | `pubsub_googleapis_com:subscription_oldest_unacked_message_age` |
| `run.googleapis.com/request_latencies` | `run_googleapis_com:request_latencies` |
| `loadbalancing.googleapis.com/https/request_count` | `loadbalancing_googleapis_com:https_request_count` |

### 2.1 PromQL recipes

```promql
-- GCE: fleet average CPU % (0–1 metric × 100)
avg(compute_googleapis_com:instance_cpu_utilization) * 100

-- GCE: per-instance CPU %, filtered by instance name, single stat for the hottest VM
max(compute_googleapis_com:instance_cpu_utilization{instance_name=~"$instance"}) * 100

-- GCE: instances reporting (coverage)
count(count by (instance_name) (compute_googleapis_com:instance_cpu_utilization))

-- GCE: top 5 instances by average CPU
topk(5, avg by (instance_name) (compute_googleapis_com:instance_cpu_utilization))

-- Ops Agent: memory % used (metric label state="used")
avg by (instance_name) (agent_googleapis_com:memory_percent_used{state="used"})

-- Ops Agent: worst disk per device
max by (instance_name, device) (agent_googleapis_com:disk_percent_used{state="used"})

-- Ops Agent: CPU utilization (already 0–1 → percent)
avg by (instance_name) (agent_googleapis_com:cpu_utilization) * 100

-- GKE: container CPU request utilization per namespace (>1.0 = throttling risk)
avg by (namespace_name) (kubernetes_io:container_cpu_request_utilization)

-- GKE: container memory request utilization per workload (labels vary — check Explore)
avg by (namespace_name) (kubernetes_io:container_memory_request_utilization)

-- GKE: node allocatable CPU utilization per node
avg by (node_name) (kubernetes_io:node_cpu_allocatable_utilization)

-- Cloud SQL: CPU / memory / disk per instance (database_id is the metric label)
avg by (database_id) (cloudsql_googleapis_com:database_cpu_utilization) * 100
avg by (database_id) (cloudsql_googleapis_com:database_memory_utilization) * 100
avg by (database_id) (cloudsql_googleapis_com:database_disk_utilization) * 100

-- Pub/Sub: backlog size and age per subscription
max by (subscription_id) (pubsub_googleapis_com:subscription_num_undelivered_messages)
max by (subscription_id) (pubsub_googleapis_com:subscription_oldest_unacked_message_age)

-- Ratio example: alert when any Cloud SQL instance is above 80% CPU
max(avg by (database_id) (cloudsql_googleapis_com:database_cpu_utilization)) * 100 > 80
```

**Counters / DELTA metrics in PromQL** (network bytes, request counts): Cloud Monitoring counter metrics arrive as DELTA by default. If `rate(metric[$__rate_interval])` returns nothing or an unexpected scale in your Grafana version, either:
- use **Builder** with `preprocessor: "PREPROCESS_RATE"` (or aligner `ALIGN_RATE`) on the native metric type — the reliable path; or
- switch the metric's Cloud Monitoring configuration to GAUGE where that is supported.

Example (verify in Explore): `sum by (instance_name) (rate(compute_googleapis_com:instance_network_received_bytes_count{instance_name=~"$instance"}[5m]))` — bytes/sec per instance.

---

## 3. Builder mode (`timeSeriesList`)

The Builder writes the native metric type and filter, an alignment period and an aligner/reducer. Stored shape (confirm with *Inspect → Query* after building one in the UI):

```json
{
  "queryType": "timeSeriesList",
  "timeSeriesList": {
    "projectName": "my-project",
    "crossSeriesReducer": "REDUCE_NONE",
    "perSeriesAligner": "ALIGN_MEAN",
    "alignmentPeriod": "60s",
    "preprocessor": "PREPROCESS_NONE",
    "timeSeriesQuery": {
      "projectName": "my-project",
      "filter": "metric.type=\"compute.googleapis.com/instance/cpu/utilization\" resource.type=\"gce_instance\""
    }
  }
}
```

**Filter syntax** (Monitoring filter language): `metric.type="…"`, `resource.type="gce_instance"`, `metric.labels.instance_name="vm-1"`, `metric.labels.instance_name=monitoring.regex.full_match("web-.*")`, `resource.labels.zone="us-central1-a"`, `resource.labels.project_id="…"`, combinable with `AND`/`OR` and `NOT`.

| Field | Values |
|---|---|
| `perSeriesAligner` | `ALIGN_NONE` (gauges with no alignment), `ALIGN_MEAN`, `ALIGN_RATE` (counters), `ALIGN_DELTA`, `ALIGN_MAX`, `ALIGN_MIN`, `ALIGN_SUM`, `ALIGN_COUNT`, `ALIGN_COUNT_TRUE`, `ALIGN_FRACTION_TRUE`, `ALIGN_PERCENTILE_50/95/99`, `ALIGN_PERCENT_CHANGE` |
| `crossSeriesReducer` | `REDUCE_NONE` (one line per series), `REDUCE_MEAN`, `REDUCE_MAX`, `REDUCE_MIN`, `REDUCE_SUM`, `REDUCE_COUNT`, `REDUCE_PERCENTILE_95/99`, `REDUCE_STDDEV` |
| `preprocessor` | `PREPROCESS_NONE`, `PREPROCESS_RATE`, `PREPROCESS_DELTA`, `PREPROCESS_RATE_AFTER_CROSS_SERIES_REDUCE` — use `PREPROCESS_RATE` for counters |
| `alignmentPeriod` | `"60s"`, `"300s"`, `"1h"` … (`"0s"` = automatic/"auto" depending on version) |
| `groupBys` (when reducing) | array of label names to group by before `crossSeriesReducer` |

**Which pair to pick**

| Metric kind | Example | Aligner | Preprocessor |
|---|---|---|---|
| Gauge (CPU %, memory, backlog, connections) | `compute.googleapis.com/instance/cpu/utilization` | `ALIGN_MEAN` | `PREPROCESS_NONE` |
| Counter / rate (bytes, requests, errors) | `compute.googleapis.com/instance/network/received_bytes_count` | `ALIGN_RATE` | `PREPROCESS_RATE` |
| Distribution (latency in ms) | `https/request_latencies`, `run.googleapis.com/request_latencies` | `ALIGN_PERCENTILE_95` (or `_99`) | `PREPROCESS_NONE` |

**Builder filter recipes**

```
# GCE CPU by instance
metric.type="compute.googleapis.com/instance/cpu/utilization" resource.type="gce_instance"

# GCE network received (counter) for instances matching a regex
metric.type="compute.googleapis.com/instance/network/received_bytes_count" resource.type="gce_instance" metric.labels.instance_name=monitoring.regex.full_match("web-.*")

# Ops Agent memory % used, state="used"
metric.type="agent.googleapis.com/memory/percent_used" resource.type="gce_instance" metric.labels.state="used"

# GKE container CPU request utilization, one namespace
metric.type="kubernetes.io/container/cpu/request_utilization" resource.type="k8s_container" resource.labels.namespace_name="prod"

# Cloud SQL CPU for one instance
metric.type="cloudsql.googleapis.com/database/cpu/utilization" resource.type="cloudsql_database" metric.labels.database_id="my-project:my-instance"

# HTTPS load balancer requests (counter) by backend service
metric.type="loadbalancing.googleapis.com/https/request_count" resource.type="https_lb_rule"

# Cloud Run request count by service
metric.type="run.googleapis.com/request_count" resource.type="cloud_run_revision" resource.labels.service_name="checkout"
```

---

## 4. MQL mode (`timeSeriesQuery`)

```json
{
  "queryType": "timeSeriesQuery",
  "timeSeriesQuery": {
    "projectName": "my-project",
    "query": "fetch gce_instance | metric 'compute.googleapis.com/instance/cpu/utilization' | group_by 1m, [value_utilization_mean: mean(value.utilization)] | every 1m | align mean_aligner()",
    "graphPeriod": "auto"
  }
}
```

```mql
-- Memory used % per GCE instance
fetch gce_instance
| metric 'agent.googleapis.com/memory/percent_used'
| filter metric.state == 'used'
| group_by 1m, [value_percent_used_mean: mean(value.percent_used)]
| every 1m

-- CPU utilization above 80% (alert/boolean view)
fetch gce_instance
| metric 'compute.googleapis.com/instance/cpu/utilization'
| group_by 1m, [value_utilization_mean: mean(value.utilization)]
| every 1m
| condition value_utilization_mean > 0.8

-- Ratio: error ratio of an HTTPS load balancer
{ fetch https_lb_rule | metric 'loadbalancing.googleapis.com/https/request_count'
  | filter metric.response_code_class == '500'
  | group_by [resource.backend_target_name], [e: sum(metric.request_count)]
  ; fetch https_lb_rule | metric 'loadbalancing.googleapis.com/https/request_count'
  | group_by [resource.backend_target_name], [t: sum(metric.request_count)] }
| value [ratio: div(value.e, value.t)]
```

MQL basics: `fetch <resource type>` → `| metric '<native type>'` → `| filter` → `| group_by <window>, [<alias>: <aggregator>(<value>)]` → `| every <duration>` → `| align <aligner>`. MQL is frozen — existing queries keep working, new ones should be PromQL or Builder.

---

## 5. SLO targets

```json
{
  "queryType": "slo",
  "sloQuery": {
    "projectName": "my-project",
    "serviceId": "checkout-service",
    "sloId": "latency-p95",
    "selectorName": "SLO_BASIC",
    "viewName": "SERVICE_LEVEL_OBJECTIVE"
  }
}
```

Selectors: `SLO_BASIC` (the SLO's SLI graph), `SLO_REQUEST_BASED` / `SLO_WINDOW_BASED` (burn-rate style in newer versions). Easiest path: pick the SLO in the panel editor (Query type *Service Level Objective*), then Inspect the target JSON and templatize `serviceId`/`sloId`.

---

## 6. Template variables

The data source exposes **structured variable types**. In the UI: Variable editor → *Select query type*:

| Query type (`selectedQueryType`) | Returns |
|---|---|
| `projects` | project IDs in the billing project's metrics scope |
| `services` | Cloud Monitoring services (used by SLOs) |
| `sloServices` | services that have SLOs |
| `metricTypes` | metric type names (optionally filtered by project / resource type) |
| `labelKeys` | label keys for a metric type |
| `labelValues` | label values for a metric type + label key |
| `resourceTypes` | monitored resource types |
| `aligners`, `alignmentPeriods`, `aggregations` | alignment/reducer options |
| `selectors`, `slo` | SLO selectors and SLO IDs for a service |

Each type has its own `query` object shape (`projectName`, `metricType`, `labelKey`, `serviceId`, `sloId`, …) that has changed between Grafana versions — configure these in the UI rather than hand-editing JSON, then Inspect the variable JSON to see the exact shape for your version. Reference a variable like any other: `$project`, `$instance` inside PromQL expressions, filters, or `projectName`.

**Textbox fallback (used by the shipped dashboard):** `$project` (project id, empty → data source default) and `$instance` (regex).

---

## 7. Alerting on GCP metrics

In Grafana Alerting, create a rule with a **Google Cloud Monitoring** query using the same PromQL/Builder target as a panel, then:

| Signal | PromQL / metric | Condition |
|---|---|---|
| VM CPU saturation | `avg by (instance_name) (compute_googleapis_com:instance_cpu_utilization) * 100` | reduce max > 90 for 15m |
| Memory pressure | `max by (instance_name) (agent_googleapis_com:memory_percent_used{state="used"})` | > 90 for 10m |
| Disk almost full | `max by (instance_name, device) (agent_googleapis_com:disk_percent_used{state="used"})` | > 90 for 5m |
| Cloud SQL CPU | `max by (database_id) (cloudsql_googleapis_com:database_cpu_utilization) * 100` | > 85 for 15m |
| Cloud SQL disk | `max by (database_id) (cloudsql_googleapis_com:database_disk_utilization) * 100` | > 90 for 10m |
| Pub/Sub backlog age | `max by (subscription_id) (pubsub_googleapis_com:subscription_oldest_unacked_message_age)` | > 300 seconds for 10m |
| No VM metrics | `absent(compute_googleapis_com:instance_cpu_utilization{instance_name="vm-1"})` | fires when series disappear |

Prefer evaluating alert rules on a fixed `step` (e.g. `"60s"`) and keep rule queries narrow (filter by `instance_name`/`database_id`) to stay inside API quota.

---

## 8. Cost, quota and performance

- Cloud Monitoring bills **per time series returned per read** (plus API calls). Every dashboard refresh re-reads everything on screen: keep the refresh ≥ 1m, reduce the time range, and prefer `avg by (…)` aggregation in PromQL (fewer, aggregated series come back).
- The Monitoring API is rate-limited per project (**reads per minute**). A dashboard with 30 panels × 20 instances × 30s refresh is the classic way to hit `429 Too Many Requests`.
- Filter early and narrowly: add label selectors (`instance_name=~"$instance"`, `database_id="…"`, `namespace_name="…"`) and avoid regex `.*` over thousands of series on large fleets.
- GCE CPU utilization is a free metric; Ops Agent, GKE system metrics, Cloud SQL and load balancer metrics are free up to the default Monitoring API read quota (custom metrics are billed).
- Avoid MQL for new panels (legacy) and avoid re-creating the same per-instance series in many panels — build one fleet chart plus a drill-down table.

---

## 9. Quick reference

| I want… | Query |
|---|---|
| VM CPU | `compute_googleapis_com:instance_cpu_utilization` (0–1) |
| VM memory / disk / CPU from inside the OS | `agent_googleapis_com:memory_percent_used`, `agent_googleapis_com:disk_percent_used`, `agent_googleapis_com:cpu_utilization` (Ops Agent) |
| GKE container CPU / memory vs requests | `kubernetes_io:container_cpu_request_utilization`, `kubernetes_io:container_memory_request_utilization` |
| GKE node CPU / memory | `kubernetes_io:node_cpu_allocatable_utilization`, `kubernetes_io:node_memory_allocatable_utilization` (verify name in Explore) |
| Cloud SQL CPU / memory / disk | `cloudsql_googleapis_com:database_cpu_utilization`, `…_database_memory_utilization`, `…_database_disk_utilization` |
| Pub/Sub backlog | `pubsub_googleapis_com:subscription_num_undelivered_messages`, `…_subscription_oldest_unacked_message_age` |
| HTTPS load balancer requests / latency | `loadbalancing_googleapis_com:https_request_count`, `loadbalancing_googleapis_com:https_total_latencies` (distribution → Builder percentile) |
| Cloud Run requests / latency | `run_googleapis_com:request_count`, `run_googleapis_com:request_latencies` |
| BigQuery slots used | metric type `bigquery.googleapis.com/slots/allocated_for_project` → PromQL `bigquery_googleapis_com:slots_allocated_for_project` (verify) |
| Native metric types and labels | **Explore → Builder** picker, or PromQL autocomplete |

Related: [`README.md`](README.md) · provisioning: [`../grafana/provisioning/datasources/google-cloud-monitoring.yml`](../grafana/provisioning/datasources/google-cloud-monitoring.yml).
