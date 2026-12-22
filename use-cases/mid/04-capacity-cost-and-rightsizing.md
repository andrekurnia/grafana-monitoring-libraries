# Mid · 04 — Capacity Planning, Forecasting and Cost Signals

**Tier:** Mid · **Plugins:** Prometheus (+ Azure Resource Graph, CloudWatch, GCP for cloud waste) · **Dashboards:** [`linux-hosts.json`](../../prometheus/dashboards/linux-hosts.json), [`kubernetes.json`](../../prometheus/dashboards/kubernetes.json), [`fleet-overview.json`](../../prometheus/dashboards/fleet-overview.json) · **Libraries:** [`promql-library.md`](../../prometheus/promql-library.md), [`azure-monitor/kql-library.md`](../../azure-monitor/kql-library.md), [`cloudwatch-query-library.md`](../../cloudwatch/cloudwatch-query-library.md)

> **Honest scope:** Grafana templates measure **usage**, not invoices. Real cost data comes from AWS Cost & Usage Report / Cost Explorer, Azure Cost Management, GCP Billing export — load those into a SQL or BigQuery/Athena data source if you need money. What these dashboards *can* do is find **idle and over-provisioned resources**, which is where most waste hides.

---

## M4.1 — When will this disk be full? (forecasting)

```promql
# Projected available bytes in 24h: negative means the filesystem is on track to be full within 24h
predict_linear(node_filesystem_avail_bytes{job="node", mountpoint="/", fstype!~"tmpfs|overlay|squashfs|ramfs"}[6h], 24*3600) < 0

# Projected available bytes at the current trend right now (negative = already crossing zero)
predict_linear(node_filesystem_avail_bytes{job="node", mountpoint="/", fstype!~"tmpfs|overlay|squashfs|ramfs"}[6h], 0)
```

**Read it:** `predict_linear(x[6h], N)` fits a line to the last 6h and returns the value N seconds from now — asking "will be full within 24h" is much more robust than computing a countdown from raw values. Short windows (6h) follow bursts (a log flood); long windows (3d) follow steady growth (a database). Use both: 3d trend for tickets, 6h projection for pages.

**Alert rule (Prometheus):**

```yaml
- alert: DiskWillFillIn24Hours
  expr: predict_linear(node_filesystem_avail_bytes{job="node", mountpoint="/", fstype!~"tmpfs|overlay|squashfs|ramfs"}[6h], 24*3600) < 0
  for: 30m
  labels: { severity: warning }
  annotations: { summary: "{{ $labels.instance }} {{ $labels.mountpoint }} projected to fill within 24h" }
```

---

## M4.2 — Is memory leaking? (slope, not threshold)

```promql
# Memory working set slope per container: bytes/second trend over the last hour (positive = growing)
deriv(container_memory_working_set_bytes{job="cadvisor", namespace=~"$namespace", container!=""}[1h])

# Growth per hour in MB (negative = shrinking; > ~5 MB/h sustained for hours = leak candidate)
deriv(container_memory_working_set_bytes{job="cadvisor", namespace=~"$namespace", container!=""}[1h]) * 3600 / 1024 / 1024

# Host-level: available memory declining over 24h (slope in bytes/s)
deriv(node_memory_MemAvailable_bytes{job="node"}[24h])

# Restart-reset trap: compare peak over the last 6h with peak 24h ago
max_over_time(container_memory_working_set_bytes{job="cadvisor", namespace=~"$namespace", container!=""}[6h])
-
max_over_time(container_memory_working_set_bytes{job="cadvisor", namespace=~"$namespace", container!=""}[6h] offset 24h)
```

**Read it:** `deriv()` returns the **least-squares slope over the whole window** — noisy for 5m windows on bursty apps; use 1h–6h windows. A container whose working set rises linearly for hours, resets on restart, and rises again is the signature of a leak (or a cache that is not bounded). Compare *peak now vs peak yesterday*: a cache reaches a plateau (difference ≈ 0), a leak keeps growing.

**Alert idea:** `deriv(container_memory_working_set_bytes[6h]) > 0` AND memory/limit ratio > 0.85 for `1h` → warning (leak-likely, before OOM).

---

## M4.3 — CPU over-provisioning: how much capacity is actually used?

```promql
# Fleet-wide CPU requested vs CPU used (cores) — ratio far below 1 = reserved but idle capacity
sum(kube_pod_container_resource_requests{resource="cpu"})
sum(sum by (pod) (rate(container_cpu_usage_seconds_total{container!=""}[$__rate_interval])))

# Per-workload request waste score: usage / request (0.2 = requests are 5× the usage)
sum by (namespace, pod) (rate(container_cpu_usage_seconds_total{namespace=~"$namespace", container!=""}[$__rate_interval]))
/
sum by (namespace, pod) (kube_pod_container_resource_requests{namespace=~"$namespace", resource="cpu"})

# 95th percentile CPU usage per pod over 7 days (the number you should size requests from)
quantile by (namespace, pod) (0.95,
  sum by (namespace, pod) (rate(container_cpu_usage_seconds_total{container!=""}[5m]))
)
```

**Read it:** size CPU **requests from the p95 of real usage** (+ ~20% headroom), not the peak and not the current guess. Memory requests from the **max** working set (memory does not shrink under pressure; look at p99/max over 7d). Node-level: if aggregate requests across the cluster are 3× aggregate usage and pods are still Pending on a full node, the scheduler is constrained by fragmented requests, not real load.

---

## M4.4 — Idle cloud resources (the cheapest wins)

**AWS (CloudWatch — no Cost Explorer needed):**

```text
# EC2 instances that averaged < 5% CPU over the last 7 days (Metrics Insights, 3h data limit → use a per-5min metric query aggregated in Grafana instead)
SELECT AVG(CPUUtilization) FROM SCHEMA("AWS/EC2", InstanceId) GROUP BY InstanceId ORDER BY AVG() DESC LIMIT 20
```

- For a 7-day idle check use the **Metrics** target (Builder): `CPUUtilization`, namespace `AWS/EC2`, statistic `Average`, period `3600` — the panel shows the trend and you can sort the table; or export the CloudWatch metrics to a Prometheus exporter / S3 and query there. CloudWatch **Metrics Insights** only returns the last **3 hours** of data; it is great for "who is hot *right now*", not for a 7-day idle report.
- **EBS**: `VolumeReadOps` + `VolumeWriteOps` both zero for days → orphaned/unused (check with [`azure-monitor/kql-library.md`](../../azure-monitor/kql-library.md) §11 for the Azure equivalent: Resource Graph `properties.diskState == "Unattached"`).
- **EC2 with public IPs / idle load balancers**: `AWS/ApplicationELB` metric `RequestCount` = 0 but `HealthyHostCount` > 0 → provisioning kept for nothing.

**Azure (Resource Graph — instant inventory, works on any subscription):**

```kql
// Unattached managed disks (waste money, carry no risk to remove after review)
Resources
| where type =~ "microsoft.compute/disks" and properties.diskState == "Unattached"
| project name, resourceGroup, sizeGB = tolong(properties.diskSizeGB), sku = sku.name, location
| order by sizeGB desc
```

```kql
// VMs that were deallocated but still own disks / public IPs: check power state
Resources
| where type =~ "microsoft.compute/virtualmachines"
| extend PowerState = tostring(properties.extended.instanceView.powerState.code)
| where PowerState == "PowerState/deallocated"
| project name, resourceGroup, vmSize = properties.hardwareProfile.vmSize, location
```

**GCP (Cloud Monitoring):** idle VMs are VMs whose `compute_googleapis_com:instance_cpu_utilization` stays below ~0.02 for days — `avg by (instance_name) (compute_googleapis_com:instance_cpu_utilization)` with a 7d range and a `sort_desc` table gives the candidate list; cross-check with the Compute API/Asset Inventory for machine type + lifetime.

**Read it:** every idle candidate needs an owner check before deletion (tag, last login, attached backup policy). Rank by *size × age*, present as "monthly saving" in your own currency — observability finds the candidates; finance confirms the number.

---

## M4.5 — Traffic growth and week-over-week comparison

```promql
# Requests per second now vs the same time last week (two lines, compare visually)
sum(rate(http_requests_total{job="api"}[1h]))
sum(rate(http_requests_total{job="api"}[1h] offset 7d))

# Week-over-week growth % (positive = growing)
100 * (
  sum(rate(http_requests_total{job="api"}[1h]))
  /
  sum(rate(http_requests_total{job="api"}[1h] offset 7d))
  - 1
)

# Peak-to-average ratio (burstiness — drives autoscaling and headroom sizing)
max_over_time(sum(rate(http_requests_total{job="api"}[5m]))[24h:5m])
/
avg_over_time(sum(rate(http_requests_total{job="api"}[5m]))[24h:5m])
```

**Read it:** `offset 7d` aligns weekdays (Tuesday vs Tuesday). For daily seasonality use `offset 1d`. Use the growth % to forecast when the current request allocation runs out: if traffic grows 5%/week and nodes are at 70% requests, you have roughly (100−70)/5 ≈ 6 weeks before scheduling starts to fail — add headroom earlier because growth is rarely linear.

---

## M4.6 — Capacity review cadence (monthly, 45 minutes)

1. **Growth:** M4.5 per service — list services growing > 10% month-over-month.
2. **Saturation outlook:** top disks by `predict_linear` time-to-full; hosts > 80% memory at daily peak; namespaces > 70% CPU requests.
3. **Waste:** M4.2/M4.3 — pods with usage/requests < 0.25; M4.4 — idle cloud resources with owners.
4. **Right-size plan:** one line per workload (new requests/limits) + expected effect.
5. **Record decisions** in the tracking issue and put a Grafana **annotation** on the day of the change so next month's review can see it.

**Pitfalls**

| Symptom | Cause | Fix |
|---|---|---|
| `predict_linear` jumps wildly | Short window + noisy gauge | Use 6h–3d windows; alert on "will be full within 24h" not on the slope |
| `deriv()` negative on a leaking-looking app | Cache dropped after eviction/compaction | Look at trend over ≥ 6h; compare peak vs peak |
| Metrics Insights returns little/no history | Metrics Insights covers only the last **3 hours** | Use Builder metric targets for long-range analysis |
| Resource Graph returns nothing | Wrong `subscriptions` array in the target or missing Reader RBAC | Check the target's `subscriptions: ["$subscription"]` and grant Reader |
| "CPU is only 10%, why are pods Pending?" | Requests headroom, not usage, is what the scheduler reserves | M2.2/M4.3 — right-size requests |
