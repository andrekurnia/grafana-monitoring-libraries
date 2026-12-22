# Common · 03 — Containers & Kubernetes Quick Checks

**Tier:** Common · **Plugins:** Prometheus (`cAdvisor`, `kube-state-metrics`) · **Dashboards:** [`containers.json`](../../prometheus/dashboards/containers.json), [`kubernetes.json`](../../prometheus/dashboards/kubernetes.json) · **Queries:** [`prometheus/promql-library.md`](../../prometheus/promql-library.md) §containers, §kubernetes

**Label reminder:** cAdvisor series must be filtered with `container!=""` and `image!=""` (pause containers otherwise double-count). Container dashboard variables: `$job`, `$instance`, `$namespace`, `$pod`, `$container`. Kubernetes dashboard variables: `$namespace`, `$node`, `$pod`, `$deployment`.

---

## C3.1 — Which containers are being throttled?

**Goal:** CPU throttling is invisible in CPU-usage charts but is the reason your service is slow under load.

```promql
# CPU throttled % of periods per workload (0..100); > 10-25% is worth investigating
100 * sum by (namespace, pod, container) (rate(container_cpu_cfs_throttled_periods_total{job="cadvisor", container!=""}[$__rate_interval]))
    / sum by (namespace, pod, container) (rate(container_cpu_cfs_periods_total{job="cadvisor", container!=""}[$__rate_interval]))

# Top 10 throttled containers (instant bar)
topk(10, 100 * sum by (pod, container) (rate(container_cpu_cfs_throttled_periods_total{job="cadvisor", container!=""}[5m]))
        / sum by (pod, container) (rate(container_cpu_cfs_periods_total{job="cadvisor", container!=""}[5m])))
```

**Read it:** throttling happens when a container hits its **CPU limit**, even if the node has spare capacity. Fix: raise the limit (or remove it) — or optimise the workload. Throttling with low *usage* = limit is too tight for bursts.

**Alert idea:** > 25% throttled for `15m` on a production namespace → warning (`namespace_pod_container:container_cpu_throttling:ratio_rate5m` recording rule already exists in `prometheus/rules/recording-rules.yml`).

---

## C3.2 — Memory near limit and OOM kills

```promql
# Working set vs memory limit per container (ratio; ~1.0 = about to be OOMKilled)
sum by (namespace, pod, container) (container_memory_working_set_bytes{job="cadvisor", container!=""})
/
sum by (namespace, pod, container) (container_spec_memory_limit_bytes{job="cadvisor", container!=""} > 0)

# Containers currently >= 90% of their memory limit (count)
count(
  (sum by (pod, container) (container_memory_working_set_bytes{job="cadvisor", container!=""})
   / (sum by (pod, container) (container_spec_memory_limit_bytes{job="cadvisor", container!=""}) > 0)) >= 0.9
)

# OOM events in range
sum by (pod, container) (increase(container_oom_events_total{job="cadvisor", container!=""}[$__range]))
```

**Read it:** working set includes active + inactive file cache (what the kernel counts against the limit). A sawtooth approaching 1.0 then restart = OOM loop. `container_spec_memory_limit_bytes == 0` means **no limit set** — such containers are excluded from the ratio on purpose (they can consume the whole node).

**Alert idea:** OOM event count > 0 in 10m → warning; ratio > 0.95 for `10m` → warning (memory leak or limit too low).

---

## C3.3 — Pod restarts and *why* it restarted

```promql
# Restarts in the selected range per pod/container
sum by (namespace, pod, container) (increase(kube_pod_container_status_restarts_total{namespace=~"$namespace"}[$__range]))

# Last termination reason is OOMKilled (current state)
kube_pod_container_status_last_terminated_reason{namespace=~"$namespace", reason="OOMKilled"} == 1

# CrashLoopBackOff (container waiting with that reason)
kube_pod_container_status_waiting_reason{namespace=~"$namespace", reason="CrashLoopBackOff"} == 1
```

**Read it:** restarts > 0 alone can be benign (node drain). Cross-check the **reason**: `OOMKilled` → memory limit ([C3.2](#c32--memory-near-limit-and-oom-kills)); `Error` → app crash (read logs: [`common/04`](04-log-triage.md) with `{namespace="$namespace", pod=~"<pod>.*"}`); `Completed` → a Job, normal. `increase()` over `$__range` with `namespace=~"$namespace"` keeps this readable.

---

## C3.4 — Pods not running / deployments not fully available

```promql
# Pending + Failed pods by namespace
sum by (namespace, phase) (kube_pod_status_phase{namespace=~"$namespace", phase=~"Pending|Failed"}) > 0

# Deployments with fewer available replicas than desired
kube_deployment_status_replicas_unavailable{namespace=~"$namespace", deployment=~"$deployment"} > 0

# Rollout stuck: spec replicas not updated for > 10m (compare generations)
kube_deployment_metadata_generation{namespace=~"$namespace"}
- on(namespace, deployment) kube_deployment_status_observed_generation{namespace=~"$namespace"} > 0
```

**Read it:** Pending pods = scheduler cannot place them (insufficient CPU/memory, taints, PVC not bound, image pull). Use `kubectl describe pod` — the reason is an event. Unavailable replicas > 0 for a long time = crash loops, failed readiness probes, or insufficient capacity.

**Alert idea:** `kube_deployment_status_replicas_unavailable > 0` for `10m`; any Pending pod older than `15m` (`kube_pod_status_phase{phase="Pending"} == 1` with `for: 15m`) — note kube-state-metrics exposes `kube_pod_created` to compute age if needed.

---

## C3.5 — Node health and capacity

```promql
# Nodes not Ready
kube_node_status_condition{condition="Ready", status="true"} == 0

# Memory / disk / PID pressure on nodes
kube_node_status_condition{condition=~"MemoryPressure|DiskPressure|PIDPressure", status="true"} == 1

# Most-loaded nodes by CPU requests (scheduling pressure; 1.0 = full)
sum by (node) (kube_pod_container_resource_requests{resource="cpu"})
/ on(node) sum by (node) (kube_node_status_allocatable{resource="cpu"})
```

**Read it:** a NotReady node for < 40s is often normal (network blip); sustained NotReady evicts pods after the toleration timeout. Requests > ~85% of allocatable means new pods will go Pending even though the node's *usage* looks low.

**Alert idea:** `kube_node_status_condition{condition="Ready", status="true"} == 0` for `5m` → warning; MemoryPressure true for `10m` → warning.

---

## C3.6 — Top CPU / memory consumers in a namespace

```promql
# CPU cores by pod (top 10)
topk(10, sum by (pod) (rate(container_cpu_usage_seconds_total{job="cadvisor", namespace=~"$namespace", container!=""}[$__rate_interval])))

# Memory working set by pod (top 10)
topk(10, sum by (pod) (container_memory_working_set_bytes{job="cadvisor", namespace=~"$namespace", container!=""}))
```

**Read it:** use these two as the starting point for every "the namespace is slow / expensive" conversation. Compare with requests/limits to see over- vs under-provisioning (see [`mid/04`](../mid/04-capacity-cost-and-rightsizing.md)).

---

## C3.7 — Triage flow for "pod X is broken"

1. `kubectl get pod -n <ns> <pod> -o wide` — status, restarts, node.
2. Restarts / waiting reason → C3.3. Events → `kubectl describe pod`.
3. Logs (current + previous container): Loki `{namespace="<ns>", pod=~"<pod>.*"}` or `kubectl logs --previous`.
4. Resource: C3.1 (throttling), C3.2 (memory), C3.5 (node pressure).
5. Config: did a deploy just land? Check `kube_deployment_status_observed_generation` and the deploy annotations in Grafana (`mid/05`).
6. Open **Kubernetes** dashboard → filter `$namespace` + `$pod` to keep all charts aligned on the same workload.

**Pitfalls**

| Symptom | Cause | Fix |
|---|---|---|
| Container charts double / inflated | Pause containers counted | Always include `container!=""` (and `image!=""` where available) |
| No `container_cpu_cfs_*` series | cgroup v2 / containerd build lacks the metric, or node has no CFS quota | Throttling panels are optional; skip on such nodes |
| `container_oom_events_total` empty | Needs a recent cAdvisor | Rely on `kube_pod_container_status_last_terminated_reason{reason="OOMKilled"}` instead |
| Restarts look huge after a node drain | `increase()` counts planned moves | Filter by namespace/pod, or annotate deploys/drains in Grafana |
