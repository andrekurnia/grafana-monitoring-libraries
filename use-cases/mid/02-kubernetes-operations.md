# Mid · 02 — Kubernetes Operations

**Tier:** Mid · **Plugins:** Prometheus (`kube-state-metrics` v2, `cAdvisor`, node_exporter) · **Dashboards:** [`prometheus/dashboards/kubernetes.json`](../../prometheus/dashboards/kubernetes.json), [`containers.json`](../../prometheus/dashboards/containers.json) · **Library:** [`prometheus/promql-library.md`](../../prometheus/promql-library.md) §kubernetes

**Assumption:** Kubernetes dashboard variables are `$namespace`, `$node`, `$pod`, `$deployment`. Alert/recording rules for Kubernetes live in `prometheus/rules/` (group `kubernetes`) and are already syntax-validated. cAdvisor series always use `container!=""`.

---

## M2.1 — Is the rollout healthy? (Deployment → replicas → HPA)

```promql
# Desired vs available vs unavailable replicas per deployment
kube_deployment_spec_replicas{namespace=~"$namespace", deployment=~"$deployment"}
kube_deployment_status_replicas_available{namespace=~"$namespace", deployment=~"$deployment"}
kube_deployment_status_replicas_unavailable{namespace=~"$namespace", deployment=~"$deployment"}

# Rollout progress: generations that the controller hasn't observed yet (> 0 = rollout still being processed)
kube_deployment_metadata_generation{namespace=~"$namespace", deployment=~"$deployment"}
- on(namespace, deployment)
kube_deployment_status_observed_generation{namespace=~"$namespace", deployment=~"$deployment"}

# HPA: current vs desired replicas (are we pinned at max?)
kube_horizontalpodautoscaler_status_current_replicas{namespace=~"$namespace"}
kube_horizontalpodautoscaler_spec_max_replicas{namespace=~"$namespace"}
kube_horizontalpodautoscaler_status_desired_replicas{namespace=~"$namespace"}
```

**Read it:** during a rolling update `available` briefly dips by one replica — fine. `unavailable > 0` for more than a couple of minutes = readiness probe failing or image pull/crash. **HPA at max with target CPU still above the target** = the HPA cannot add capacity: cluster is full (pods pending, M2.5) or maxReplicas too low. HPA metrics use KSM v2 names (`kube_horizontalpodautoscaler_*`); older KSM used `kube_hpa_*`.

**Alert idea:** `kube_deployment_status_replicas_unavailable > 0` for `10m`; HPA at `maxReplicas` for `10m` while desired == max (saturated).

---

## M2.2 — Requests vs real usage (rightsizing inside the cluster)

```promql
# CPU: usage ÷ requests per workload (namespace + workload label from pod name is unreliable — use owner via kube-state-metrics join if needed)
sum by (namespace, pod) (rate(container_cpu_usage_seconds_total{namespace=~"$namespace", container!=""}[$__rate_interval]))
/
sum by (namespace, pod) (kube_pod_container_resource_requests{namespace=~"$namespace", resource="cpu"})

# Memory: working set ÷ requests
sum by (namespace, pod) (container_memory_working_set_bytes{namespace=~"$namespace", container!=""})
/
sum by (namespace, pod) (kube_pod_container_resource_requests{namespace=~"$namespace", resource="memory"})

# Namespace-level: total requested CPU vs total used CPU
sum(kube_pod_container_resource_requests{namespace=~"$namespace", resource="cpu"})
sum(sum by (pod) (rate(container_cpu_usage_seconds_total{namespace=~"$namespace", container!=""}[$__rate_interval])))
```

**Read it:** ratio consistently **< 0.3** for days → requests are 3×+ the real need (wasted schedulable capacity → cluster autoscaler keeps nodes that are not needed). **> 1** means usage exceeds requests (it is using burst headroom or the limit); with limits in place it also means throttling (check [`common/03`](../common/03-containers-and-kubernetes-quick-checks.md) C3.1). Memory is different from CPU: set memory **requests ≈ observed peak working set** (memory is incompressible; exceeding the limit = OOMKill), and leave CPU requests lower than the peak if burst is acceptable.

> Pods whose containers declare **no** requests have no `kube_pod_container_resource_requests` series — they are invisible in the denominator. To list workloads running without CPU requests: `count by (namespace, pod) (kube_pod_info) unless on(namespace, pod) count by (namespace, pod) (kube_pod_container_resource_requests{resource="cpu"})`.

---

## M2.3 — Why is this workload slow? Throttling + OOM workflow

1. **Find the hot pod:** `topk(10, sum by (pod) (rate(container_cpu_usage_seconds_total{namespace=~"$namespace", container!=""}[$__rate_interval])))`.
2. **Check throttling:** `namespace_pod_container:container_cpu_throttling:ratio_rate5m` (recorded in `prometheus/rules/recording-rules.yml`) — > 0.25 on the pod.
3. **Check limits:** `kube_pod_container_resource_limits{namespace=~"$namespace", resource=~"cpu|memory"}` — compare with usage.
4. **Check OOM history:** `kube_pod_container_status_last_terminated_reason{reason="OOMKilled"} == 1` and restarts per pod in range.
5. **Act:** raise CPU limit (or remove it to let the scheduler's requests govern, avoiding throttling); raise memory request *and* limit to ≥ observed peak; then look at app-profile level for real optimisation.
6. **Verify:** watch the same pod's throttling ratio after the rollout — it should drop to near 0.

---

## M2.4 — Cluster capacity: are we about to stop scheduling pods?

```promql
# Cluster-wide CPU and memory requests vs allocatable
sum(kube_pod_container_resource_requests{resource="cpu"}) / sum(kube_node_status_allocatable{resource="cpu"})
sum(kube_pod_container_resource_requests{resource="memory"}) / sum(kube_node_status_allocatable{resource="memory"})

# Nodes with the highest CPU request ratio (scheduling hot spots)
sum by (node) (kube_pod_container_resource_requests{resource="cpu"})
/ on(node) sum by (node) (kube_node_status_allocatable{resource="cpu"})

# Pods pending (why: insufficient resources? see events)
sum by (namespace) (kube_pod_status_phase{phase="Pending"})
```

**Read it:** above ~80% requests/allocatable, the next normal deploy will leave pods Pending. Remember **allocatable** < capacity (kubelet reserves); memory is per-node, so cluster-wide ratios hide fragmentation — look at the per-node bar as well. Pending pods with a `FailedScheduling` event mean "0/N nodes have free resources" — scale the node pool or fix requests (M2.2).

---

## M2.5 — Node pressure and workload disruptions

```promql
# Node conditions (true = problem)
kube_node_status_condition{condition=~"MemoryPressure|DiskPressure|PIDPressure", status="true"} == 1
kube_node_status_condition{condition="Ready", status="true"} == 0

# Reboots / kernel issues on nodes (each node's uptime from node_exporter)
time() - node_boot_time_seconds

# Pods not restarting after eviction (Disruption budgets blocking drains?)
kube_poddisruptionbudget_status_current_healthy < kube_poddisruptionbudget_status_desired_healthy
```

**Read it:** DiskPressure evicts pods (image GC, logs, emptyDir) — check node disk usage. MemoryPressure = kubelet eviction; the evicted pods restart elsewhere (look for `Evicted` reason in `kubectl get pods`). A PDB with `currentHealthy < desiredHealthy` blocks voluntary disruptions (node drains, cluster autoscaler scale-down) — that is why a node cannot be drained during a maintenance window.

---

## M2.6 — Jobs, CronJobs and certificate expiry (the quiet failures)

```promql
# Failed jobs (CronJob/Job): latest failed status per job
max by (namespace, job_name) (kube_job_status_failed{namespace=~"$namespace"}) > 0

# CronJobs that have not run successfully recently (last successful completion age in seconds)
time() - kube_cronjob_status_last_successful_time{namespace=~"$namespace"}

# Namespace quota pressure: used vs hard
kube_resourcequota{namespace=~"$namespace", type="used"}
kube_resourcequota{namespace=~"$namespace", type="hard"}

# Ingress TLS certificate expiry (requires ingress-nginx metrics)
nginx_ingress_controller_ssl_expire_time_seconds < (time() + 14 * 86400)
```

**Read it:** a failed nightly backup Job does not page anyone unless you alert on it — this is one of the highest-value alerts you can add. `kube_cronjob_status_last_successful_time` older than 2× the schedule period = the CronJob is broken or suspended (check `kube_cronjob_spec_suspend`). ResourceQuota: pods will be rejected with `exceeded quota` once `used` reaches `hard` — alert at 90%.

---

## M2.7 — Kubernetes runbook (what to open, in order)

| Symptom | First check | Then |
|---|---|---|
| Service down / 5xx | Fleet Overview: is the app's `up` or its 5xx ratio the problem? | Deployment unavailable (M2.1) → pod restarts/OOM ([`common/03`](../common/03-containers-and-kubernetes-quick-checks.md)) → logs ([`common/04`](../common/04-log-triage.md)) |
| Slow response under load | Throttling ratio and CPU limit (M2.3) | Node request ratio (M2.4) → HPA at max (M2.1) → autoscaler / node pool |
| Pods stuck Pending | `kubectl describe pod` events | Requests too large vs nodes (M2.4), PDB/taints, PVC binding |
| Node NotReady / evictions | Node conditions (M2.5) | Cloud provider VM health ([`common/06`](../common/06-cloud-quick-checks.md)) |
| "It worked yesterday" after deploy | Rollout generation (M2.1) + Grafana annotations for the deploy | Compare spec replicas change time with the error spike |

**Pitfalls**

| Symptom | Cause | Fix |
|---|---|---|
| No `kube_*` series at all | kube-state-metrics not scraped or job name differs | Add KSM scrape job; verify `up{job="kube-state-metrics"}` |
| HPA panels empty | Older KSM uses `kube_hpa_*` | Upgrade KSM to v2 or change metric names |
| `container_*` series include infrastructure containers | Pause/init containers | Keep `container!=""`; add `container!="POD"` on very old cAdvisor |
| Pending pods from unschedulable nodes look like resource shortage | Taints, node selectors/affinity | `kubectl describe pod` events — read the message |
