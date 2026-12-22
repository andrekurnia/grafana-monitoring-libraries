# Common · 06 — Cloud Quick Checks (AWS · Azure · Google Cloud)

**Tier:** Common · **Plugins:** `cloudwatch`, `grafana-azure-monitor-datasource`, `stackdriver` · **Dashboards:** [`cloudwatch/dashboards/ec2-overview.json`](../../cloudwatch/dashboards/ec2-overview.json), [`azure-monitor/dashboards/vm-logs-overview.json`](../../azure-monitor/dashboards/vm-logs-overview.json), [`google-cloud-monitoring/dashboards/gcp-compute-overview.json`](../../google-cloud-monitoring/dashboards/gcp-compute-overview.json) · **Libraries:** [`cloudwatch-query-library.md`](../../cloudwatch/cloudwatch-query-library.md), [`azure-monitor/kql-library.md`](../../azure-monitor/kql-library.md), [`google-cloud-monitoring/query-library.md`](../../google-cloud-monitoring/query-library.md)

**One rule for all three clouds:** the cloud console's metrics are **platform metrics** — no agent required, free or cheap, pre-aggregated. Bring the data source up first (auth + read-only role) using the `Before you import` section of each folder README, then pick your cloud below.

---

## C6.1 — AWS EC2: CPU, status checks, network (CloudWatch)

**Where:** [`cloudwatch/dashboards/ec2-overview.json`](../../cloudwatch/dashboards/ec2-overview.json). Variables: `$region` (`regions()`), `$instance` (`dimension_values($region, AWS/EC2, CPUUtilization, InstanceId)`), `$volume` (EBS). IAM: `CloudWatchReadOnlyAccess` (or a scoped read policy).

| Question | Metric (namespace `AWS/EC2`) | Target configuration | Alert idea |
|---|---|---|---|
| CPU busy? | `CPUUtilization` | statistic `Average`, period `300`, dimension `InstanceId=$instance` | > 85% for 15m |
| Is the VM failing health checks? | `StatusCheckFailed` (or `StatusCheckFailed_Instance`, `StatusCheckFailed_System`) | statistic `Maximum`, period `60` | > 0 for 2 × 1m — host or hypervisor issue |
| Network throughput | `NetworkIn`, `NetworkOut` | statistic `Average`, period `300` — **unit is bytes per period** | compare with NIC limit |
| Credit-based VMs exhausted | `CPUCreditBalance` | statistic `Minimum` (burstables only) | < 10 |
| Disk throughput (instance store / EBS-backed) | `DiskReadOps`, `DiskWriteOps`, `DiskReadBytes`, `DiskWriteBytes` | statistic `Sum` | compare with volume limits |

**Read it:** CPU low + app slow → check status checks and the app logs. CPU pinned + credit balance falling → T2/T3/T4g throttling after credits are gone. **No data** for a metric: wrong region, wrong `InstanceId`, or the instance was created < 5 min ago (choose period `60` or `300` carefully).

**EBS side** ([same dashboard](../../cloudwatch/dashboards/ec2-overview.json), `$volume`): `VolumeQueueLength` (Average; > 1–4 = I/O waiting on the volume — the closest thing EBS has to "disk load"), `VolumeReadOps`/`VolumeWriteOps` (Sum), `BurstBalance` (Minimum; gp2 volumes). `VolumeQueueLength` climbing is the earliest sign the volume's IOPS/throughput limit is the bottleneck.

---

## C6.2 — Azure: are VMs reporting, and how loaded are they? (Azure Monitor)

**Where:** [`azure-monitor/dashboards/vm-logs-overview.json`](../../azure-monitor/dashboards/vm-logs-overview.json). Variables: `$subscription` (`Subscriptions()`), `$workspace` (`Workspaces($subscription)`). RBAC: **Monitoring Reader** + **Log Analytics Reader** (+ Reader for Resource Graph). Requires the Azure Monitor Agent (AMA) + a Data Collection Rule collecting `Heartbeat` and `Perf` counters into a Log Analytics workspace.

| Question | Panel / KQL (Log Analytics) | Alert idea |
|---|---|---|
| Which machines stopped reporting? | **Heartbeating Computers** (`Heartbeat \| summarize dcount(Computer)`), **Agents (latest heartbeat)** table sorted by `LastHeartbeat` | `Heartbeat \| where TimeGenerated > ago(15m) \| summarize max(TimeGenerated) by Computer` — any computer whose max is older than 10m, or `Heartbeat` count drop vs 1h ago |
| CPU per computer | **CPU % by Computer** — `Perf \| where ObjectName == "Processor" and CounterName == "% Processor Time" \| summarize avg(CounterValue) by bin(TimeGenerated, $__interval), Computer` | > 90 for 10m |
| Memory / disk / network | **Memory % Used**, **Disk % Free Space by volume**, **Network Bytes Received/sec** panels (same `Perf` table pattern) | see `prometheus`-style thresholds: memory > 90%, disk free < 15% |

**Read it:** the dashboard is Log Analytics based (works with any workspace that has AMA data). For **agent-less** VM metrics (no workspace required), use *query type: Azure Monitor → Metrics* with `Percentage CPU`, `Available Memory Bytes`, `Disk Read Operations/Sec`, `Network In Total` on the `Microsoft.Compute/virtualMachines` namespace — the target model and metric table are in [`azure-monitor/metrics-library.md`](../../azure-monitor/metrics-library.md).

**First check when everything is empty:** in Explore, `Heartbeat | take 5` — no rows means machines are not onboarded to AMA/DCR (or the wrong workspace is selected). `Perf | distinct ObjectName, CounterName` tells you which counters your DCR actually collects (Linux vs Windows agents differ).

---

## C6.3 — Google Cloud: VM CPU, memory, disk and Cloud SQL (Cloud Monitoring)

**Where:** [`google-cloud-monitoring/dashboards/gcp-compute-overview.json`](../../google-cloud-monitoring/dashboards/gcp-compute-overview.json). Variables: `$project` (empty = data source default), `$instance` (regex on metric label `instance_name`). IAM: **roles/monitoring.viewer**.

| Question | PromQL (in the dashboard) | Notes |
|---|---|---|
| Is a VM hot? | `avg by (instance_name) (compute_googleapis_com:instance_cpu_utilization{instance_name=~"$instance"}) * 100` | native metric `compute.googleapis.com/instance/cpu/utilization`, value is **0–1**, × 100 = % |
| Are VMs reporting? | `count(count by (instance_name) (compute_googleapis_com:instance_cpu_utilization))` | **VM Instances Reporting** drop = VM stopped / filter wrong |
| OS-level memory & disk (needs Ops Agent) | `avg by (instance_name) (agent_googleapis_com:memory_percent_used)`, `max by (instance_name, device) (agent_googleapis_com:disk_percent_used{state="used"})` | already 0–100 |
| Cloud SQL saturation | `avg by (database_id) (cloudsql_googleapis_com:database_cpu_utilization) * 100` (+ memory, disk) | 0–1 metrics × 100 |
| Pub/Sub backlog | `max by (subscription_id) (pubsub_googleapis_com:subscription_num_undelivered_messages)` | climbing = consumers losing |

**Read it:** if a PromQL panel says *No data*, check the metric name with PromQL autocomplete in Explore (rewriting rule: `domain.googleapis.com/a/b` → `domain_googleapis_com:a_b`). The Builder metric picker is the authoritative list of native metric types. Memory/disk panels being empty without the Ops Agent is expected.

---

## C6.4 — "The cloud data source does not work" — 6-step diagnostic

1. **Save & test** passes? (Grafana → Connections → data source). Failure → credentials: CloudWatch needs an access key/role with `cloudwatch:GetMetricData`, `ec2:DescribeInstances`, `tag:GetResources`; Azure needs tenant/client/secret + RBAC; GCP needs a service-account JSON with `roles/monitoring.viewer`.
2. **Region / project / subscription variables populate?** Empty dropdowns are almost always a permissions/region mismatch (CloudWatch region vs resources; Azure subscription visibility; GCP billing project vs metrics scope).
3. **Run the cheapest possible query in Explore:** CloudWatch → Metrics → pick `AWS/EC2 / CPUUtilization` → pick one instance; Azure → Log Analytics `Heartbeat | take 5`; GCP → PromQL `compute_googleapis_com:instance_cpu_utilization`. If that works, the data source is fine — the dashboard variable is wrong.
4. **Time**: cloud metrics are delayed by 1–5 minutes (CloudWatch aggregation periods, Azure metric chunk latency, GCP alignment period). A "now-5m" range can look empty.
5. **Dimensions**: CloudWatch pads `InstanceId` values only on `DescribeInstances`; Azure `Computer` vs ARM resource ID; GCP metric label vs resource label differ.
6. **Quota / throttle**: CloudWatch `GetMetricData` calls, Azure Monitor API throttles, GCP Monitoring API reads/minute — refresh ≥ 1m, fewer panels, narrower filters.

---

## C6.5 — Cross-cloud single pane (start simple)

Put the three cloud stat panels on one dashboard using **mixed data sources** (panel → Data source: *Mixed* → one query per data source):

| Panel | CloudWatch query | Azure query | GCP query |
|---|---|---|---|
| "VMs reporting" | Metrics Insights: `SELECT COUNT(CPUUtilization) FROM SCHEMA("AWS/EC2", InstanceId)` | KQL `Heartbeat \| summarize dcount(Computer)` | PromQL `count(count by (instance_name) (compute_googleapis_com:instance_cpu_utilization))` |
| "Hottest VM %" | Metrics Insights: `SELECT MAX(CPUUtilization) FROM SCHEMA("AWS/EC2", InstanceId)` | KQL `Perf \| where ObjectName == "Processor" and CounterName == "% Processor Time" \| summarize max(CounterValue)` | PromQL `max(compute_googleapis_com:instance_cpu_utilization) * 100` |

Prefix each panel title with the cloud (`AWS ·` / `Azure ·` / `GCP ·`) so nobody compares a 0–1 fraction with a 0–100 percentage. Cross-cloud alert rules are covered in [`advanced/02`](../advanced/02-cross-source-correlation.md).
