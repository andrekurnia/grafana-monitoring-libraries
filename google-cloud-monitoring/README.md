# Grafana × Google Cloud Monitoring — Template Pack

GCE / GKE / Cloud SQL / Pub/Sub overview dashboard and query library for the Grafana **Google Cloud Monitoring** data source (`pluginId: stackdriver`).

```
google-cloud-monitoring/
  README.md                     ← you are here: auth/IAM, query modes, dashboard guide, troubleshooting
  query-library.md              PromQL metric-name rewriting, PromQL & Builder & MQL recipes, SLO targets, structured variables
  dashboards/
    gcp-compute-overview.json   GCP Compute, Cloud SQL & Pub/Sub Overview — 11 query panels (PromQL) + notes card
```

Generated from [`tools/boards/google-cloud-monitoring/gcp-compute-overview.mjs`](../tools/boards/google-cloud-monitoring/gcp-compute-overview.mjs); rebuild with `node tools/build.mjs --group google-cloud-monitoring`.

---

## 1. Query modes (the mental model)

| `queryType` | Editor in Grafana | Written as | Best for |
|---|---|---|---|
| `"promQL"` | **PromQL** | Cloud Monitoring PromQL with **rewritten metric names** | fastest to author and copy-paste; what this pack's dashboard uses |
| `"timeSeriesList"` | **Builder** | native metric type `compute.googleapis.com/instance/cpu/utilization` + filter + aligner/reducer | discovering metrics and clicking a query together; distribution metrics (percentiles) |
| `"timeSeriesQuery"` | **MQL** | Monitoring Query Language (`fetch gce_instance \| metric …`) | advanced ratios / joins that are awkward in PromQL; MQL is legacy and frozen — prefer PromQL for new panels |
| `"slo"` | **SLO** | Service Level Objective picker | burn-rate / error-budget panels from Cloud Monitoring SLOs |

All targets live under a single target object per query: `{ queryType, promQLQuery: { expr, projectName, step } }` for PromQL (see `query-library.md` for the others).

**Metric names in PromQL are rewritten.** Cloud Monitoring metric types are `service.googleapis.com/.../metric_name`; in PromQL they become `service_googleapis_com:..._metric_name` (replace `.` by `_` in the service domain, `/` by `_` in the rest, join with `:`):

| Native metric type (Builder) | PromQL name |
|---|---|
| `compute.googleapis.com/instance/cpu/utilization` | `compute_googleapis_com:instance_cpu_utilization` |
| `agent.googleapis.com/memory/percent_used` | `agent_googleapis_com:memory_percent_used` |
| `kubernetes.io/container/cpu/request_utilization` | `kubernetes_io:container_cpu_request_utilization` |
| `cloudsql.googleapis.com/database/cpu/utilization` | `cloudsql_googleapis_com:database_cpu_utilization` |
| `pubsub.googleapis.com/subscription/num_undelivered_messages` | `pubsub_googleapis_com:subscription_num_undelivered_messages` |

When a PromQL panel returns *No data*, open **Explore → Google Cloud Monitoring → PromQL** and use autocomplete: it lists the exact metric names and label names that exist in your project. The Builder's metric picker is the authoritative catalogue of native metric types.

---

## 2. Authentication and permissions

| Method | Use when |
|---|---|
| **Service account key (JWT)** | default for servers; `authenticationType: jwt` in provisioning (see [`../grafana/provisioning/datasources/google-cloud-monitoring.yml`](../grafana/provisioning/datasources/google-cloud-monitoring.yml), uid `ds-gcp`) |
| **GCE default service account** | Grafana running on a GCE VM with a service account attached |
| **Workload Identity / GKE metadata** | Grafana on GKE with Workload Identity (`authenticationType: gce` + metadata) |
| **Google OAuth (current user)** | interactive per-user access; not for shared dashboards |

Least-privilege IAM on the project (or folder/organization with a metrics scope):

- **roles/monitoring.viewer** — read time series, metric descriptors, SLOs, dashboards.
- **roles/browser** (or per-resource viewer roles) — only if you want the resource/label pickers to list projects, GCE instances, etc.
- Multi-project: one data source per project, or a Cloud Monitoring **metrics scope** that aggregates several projects; the `$project` variable then selects the project name passed in `promQLQuery.projectName`.

---

## 3. Before you import

1. **Data source** saved and *Save & test* OK.
2. **GCE CPU utilization** is enabled by default on every project (free). **GKE system metrics** (`kubernetes.io/...`) are on by default for GKE clusters. **Ops Agent** metrics (`agent.googleapis.com/...`) need the Cloud Monitoring **Ops Agent** installed on each VM (via an Ops Agent policy) — without it the memory/disk panels stay empty.
3. **Import** `google-cloud-monitoring/dashboards/gcp-compute-overview.json` → map `${DS_GCP}` → set the `$project` textbox if the data source has no default project.

---

## 4. Dashboard: `gcp-compute-overview.json`

### 4.1 Variables (textbox — version-safe)

| Variable | Purpose |
|---|---|
| `$project` | passed as `promQLQuery.projectName`; empty = data source default project |
| `$instance` | regex filter on the GCE metric label `instance_name` (`.*` = all) |

The data source also has structured variable types (Query type *Projects / Services / Metric Types / Label Keys / Label Values / Resource Types / …*); they are stored in a Grafana-version-specific JSON shape, so this pack keeps textboxes and documents the structured types in [`query-library.md` §6](query-library.md#6-template-variables).

### 4.2 Panels

All targets are `queryType: "promQL"`. Utilization metrics on GCE / Cloud SQL / GKE are **0–1 fractions**, so the queries multiply by `100`.

| Row | Panel | Type | PromQL (abbreviated) | Reading it |
|---|---|---|---|---|
| GCE Compute | Avg VM CPU Utilization | stat | `avg(compute_googleapis_com:instance_cpu_utilization{instance_name=~"$instance"}) * 100` | fleet-wide CPU; yellow 70, red 90 |
| | VM Instances Reporting | stat | `count(count by (instance_name) (…cpu_utilization…))` | coverage check — drops when VMs stop or filter breaks |
| GCE over Time | VM CPU Utilization by Instance | timeseries | `avg by (instance_name) (…cpu_utilization…) * 100` | one hot VM vs all VMs rising |
| | GKE Container Memory Request Utilization by Namespace | timeseries | `avg by (namespace_name) (kubernetes_io:container_memory_request_utilization)` | >100% = requests too low (OOM risk); ≪30% = over-reserved |
| Ops Agent | Memory % Used by Instance | timeseries | `avg by (instance_name) (agent_googleapis_com:memory_percent_used)` | needs Ops Agent |
| | Disk % Used by Device | timeseries | `max by (instance_name, device) (agent_googleapis_com:disk_percent_used{state="used"})` | act before 85–90%, per mount point |
| GKE / SQL / Pub/Sub | GKE Container CPU Request Utilization by Namespace | timeseries | `avg by (namespace_name) (kubernetes_io:container_cpu_request_utilization)` | >100% = throttling / low request; low = over-provisioned |
| | Cloud SQL CPU Utilization by Instance | timeseries | `avg by (database_id) (cloudsql_googleapis_com:database_cpu_utilization) * 100` | sustained > 80% = undersized tier or missing index |
| | Cloud SQL Memory Utilization by Instance | timeseries | `avg by (database_id) (cloudsql_googleapis_com:database_memory_utilization) * 100` | near 100% for minutes → OOM killer |
| | Cloud SQL Disk Utilization by Instance | timeseries | `avg by (database_id) (cloudsql_googleapis_com:database_disk_utilization) * 100` | enable auto-resize or alert before 90% |
| | Pub/Sub Undelivered Messages by Subscription | timeseries | `max by (subscription_id) (pubsub_googleapis_com:subscription_num_undelivered_messages)` | climbing = consumer lagging or down |

### 4.3 Reading it like an operator

1. **VM Instances Reporting** vs your expected VM count → coverage gap first; nothing else is trustworthy if instances stopped reporting.
2. **CPU / Memory / Disk** — single-instance divergence = that VM's workload; fleet-wide movement = shared dependency, traffic shift, or batch job.
3. **GKE request utilization** — CPU > 100% with throttling → raise requests/limits; memory > 100% with restarts → raise memory requests; both far below 30% → reclaim capacity (cost).
4. **Cloud SQL** — CPU high + disk low = query/index problem; memory near 100% + disk I/O = working set larger than RAM; disk climbing = retention/autovacuum/table growth.
5. **Pub/Sub** — compare undelivered count with the subscription's `oldest_unacked_message_age` (recipe in `query-library.md`) to know *how stale* the backlog is.

---

## 5. Provisioning checklist

- [ ] Service account created, JSON key stored as a secret; data source YAML uses `${GCP_*}` env vars (`grafana/provisioning/datasources/google-cloud-monitoring.yml`).
- [ ] Service account granted **roles/monitoring.viewer** on the project (or metrics scope).
- [ ] Data source *Save & test* passes; default project set.
- [ ] GCE / GKE metrics visible in Explore (PromQL autocomplete lists `compute_googleapis_com:…`).
- [ ] Ops Agent deployed on VMs if you want the memory/disk panels.
- [ ] Dashboard imported with `${DS_GCP}` mapped; `$project` set if no default project.
- [ ] Dashboards refresh ≥ 1m: Cloud Monitoring API is rate-limited and billed by time series returned (see `query-library.md` §8).

## 6. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| *Unable to authenticate* / `invalid_grant` / `invalid JWT` | Wrong key, clock skew, or the key was rotated/deleted | Re-paste the service account JSON; check Grafana host time (NTP); verify `tokenUri` is `https://oauth2.googleapis.com/token` |
| `PermissionDenied` / `403` on *Save & test* | Service account lacks Monitoring Viewer on the project | Grant `roles/monitoring.viewer` at project or metrics-scope level |
| PromQL panel *No data*, Builder works | Metric name not rewritten correctly, or label name differs | Explore → PromQL autocomplete; check the 0–1 vs 0–100 scale (a 0.37 "flat line near zero" is normal) |
| Ops Agent panels empty | Ops Agent not installed on VMs | Install Ops Agent (or remove the row); verify `agent_googleapis_com:memory_percent_used` exists in Explore |
| Empty result for a filter like `instance_name=~"$instance"` | Label is a *resource* label, not a metric label on that metric | Remove the label filter, check which labels the series has in Explore, then re-add |
| Variables empty when using structured variable types | Billing project / permissions / no service selected yet | Set the data source's default project; check `roles/browser` for pickers; the textbox variables in this pack avoid this |
| Prebuilt *GCP* dashboards missing | Dashboards come from the data source plugin; list may be empty on some versions | Import from GCP Console → Monitoring → Dashboards → JSON, or use the recipes in `query-library.md` |
| Intermittent `429 Too Many Requests` / quota errors | Too many panels × series × short refresh | Increase refresh (≥ 1m), narrow filters with `by`/selectors, reduce time range; check Cloud Monitoring API quotas per project |

## 7. Extending

Edit [`tools/boards/google-cloud-monitoring/gcp-compute-overview.mjs`](../tools/boards/google-cloud-monitoring/gcp-compute-overview.mjs) (`gcp(expr, step)` helper) and run:

```bash
node tools/build.mjs --group google-cloud-monitoring
```

More recipes (Builder, MQL, SLO, variables, Cloud Run / Load Balancing / BigQuery): [`query-library.md`](query-library.md). Grafana basics: [`../grafana/README.md`](../grafana/README.md), [`../grafana/cheatsheet.md`](../grafana/cheatsheet.md).
