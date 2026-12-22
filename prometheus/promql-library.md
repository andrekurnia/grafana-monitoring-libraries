# PromQL Query Library (reusable)

Copy-paste PromQL for Grafana panels, alerts and ad-hoc exploration. Every query is written against **Grafana template variables** so it works for any number of jobs, hosts, pods and clusters — replace `$job` / `$instance` with literals (e.g. `job="node"`) when running in the Prometheus UI.

- Dashboards in [`dashboards/`](dashboards/) are generated from the same patterns (see [`../tools/boards/prometheus/`](../tools/boards/prometheus/)).
- Recording rules and alert rules that pair with these queries live in [`rules/`](rules/).

## 0. Conventions

### 0.1 Template variables used below

| Variable | Meaning | Typical definition |
|---|---|---|
| `$job` | scrape job(s), multi-value `All` → `.*` | `label_values(up, job)` |
| `$instance` | target instance(s) | `label_values(up{job=~"$job"}, instance)` |
| `$namespace`, `$pod`, `$container` | Kubernetes scoping | `label_values(...)` chain |
| `$node` | Kubernetes node | `label_values(kube_node_info, node)` |
| `$metric`, `$agg`, `$group_by`, `$top` | Metric Explorer dynamic selectors | see `metric-explorer` dashboard |
| `$__rate_interval` | rate window that always covers ≥ 4 scrapes (Grafana) | built-in |
| `$__interval` | panel step (for `avg_over_time`, etc.) | built-in |
| `$__range` | dashboard time range (for "total in range") | built-in |

### 0.2 Reusable selector shorthands

```
NODE   = job=~"$job", instance=~"$instance"
POD    = job=~"$job", namespace=~"$namespace", pod=~"$pod"
CTR    = job=~"$job", namespace=~"$namespace", pod=~"$pod", container=~"$container", container!="", container!="POD", image!=""
FS_EXCL = fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"
DISK   = device!~"loop.*|ram.*|sr.*"
NETDEV = device!~"lo|veth.*|docker.*|br-.*|virbr.*|cni.*|flannel.*|cali.*|kube-.*|tun.*|tap.*"
```

Rules of thumb:

- Always exclude `container=""`, `container="POD"` and `image=""` in cAdvisor queries to avoid double counting (pause sandbox + cgroup parent).
- Use `$__rate_interval` (never a hard-coded `[1m]`) inside `rate()` / `increase()` / `irate()` so short time ranges don't break the query.
- Aggregate before dividing (both sides `sum by (...)` the same labels) — avoids "many-to-many matching not allowed" errors.
- `topk(N, expr)` on instant queries for bar gauges; on range queries it only keeps the current top N (lines appear/disappear).

## 1. Targets, scrape health & Prometheus itself

```promql
# Current target status: 1 = up, 0 = down
up{job=~"$job", instance=~"$instance"}
```

```promql
# Failing targets only
up{job=~"$job"} == 0
```

```promql
# Fleet availability % (0-100)
100 * avg(up{job=~"$job", instance=~"$instance"})
```

```promql
# Up / down targets per job
sum by (job) (up{job=~"$job"})
sum by (job) (up{job=~"$job"} == 0)
```

```promql
# Targets per job
count by (job) (up{job=~"$job"})
```

```promql
# p95 scrape duration per job (seconds)
histogram_quantile(0.95, sum by (le, job) (rate(scrape_duration_seconds_bucket{job=~"$job"}[$__rate_interval])))
```

```promql
# Samples ingested per second per job
sum by (job) (rate(scrape_samples_scraped{job=~"$job"}[$__rate_interval]))
```

```promql
# Active series per job (cardinality per job)
sum by (job) (scrape_samples_scraped{job=~"$job"})
```

```promql
# Series added per second per job (cardinality churn)
sum by (job) (rate(scrape_series_added{job=~"$job"}[$__rate_interval]))
```

```promql
# Prometheus TSDB head series (watch this for cardinality explosions)
prometheus_tsdb_head_series
```

```promql
# Prometheus samples appended per second
rate(prometheus_tsdb_head_samples_appended_total[5m])
```

```promql
# Prometheus query duration p99 (seconds)
histogram_quantile(0.99, sum by (le) (rate(prometheus_engine_query_duration_seconds_bucket[5m])))
```

```promql
# Prometheus config reload failed?
prometheus_config_last_reload_successful == 0
```

```promql
# Prometheus self CPU (cores) and RSS memory
rate(process_cpu_seconds_total{job=~"prometheus.*"}[$__rate_interval])
process_resident_memory_bytes{job=~"prometheus.*"}
```

```promql
# Is any target with this job registered at all? (1 = missing, empty = present)
absent(up{job="node"})
```

## 2. Linux hosts — CPU (node_exporter)

```promql
# CPU busy % per host: 1 - idle fraction
100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle", job=~"$job", instance=~"$instance"}[$__rate_interval])) * 100)
```

```promql
# Busy % per CPU core (find one hot core)
100 - (rate(node_cpu_seconds_total{mode="idle", job=~"$job", instance=~"$instance"}[$__rate_interval]) * 100)
```

```promql
# CPU time % by mode, stacked (avg across selected hosts/cores)
avg by (mode) (rate(node_cpu_seconds_total{job=~"$job", instance=~"$instance", mode!="idle"}[$__rate_interval])) * 100
```

```promql
# CPU busy time by mode for one host (idle excluded; sums to busy %)
sum by (mode) (rate(node_cpu_seconds_total{mode!="idle", job=~"$job", instance=~"$instance"}[$__rate_interval])) * 100
```

```promql
# Top 10 busiest hosts (instant)
topk(10, 100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle", job=~"$job", instance=~"$instance"}[$__rate_interval])) * 100))
```

```promql
# Logical cores per host
count by (instance) (node_cpu_seconds_total{mode="idle", job=~"$job", instance=~"$instance"})
```

```promql
# Total cores in fleet
sum(count by (instance, cpu) (node_cpu_seconds_total{job=~"$job", instance=~"$instance"}))
```

```promql
# Load average 1m / 5m / 15m
node_load1{job=~"$job", instance=~"$instance"}
node_load5{job=~"$job", instance=~"$instance"}
node_load15{job=~"$job", instance=~"$instance"}
```

```promql
# Load per core (handles hosts with different core counts)
node_load1{job=~"$job", instance=~"$instance"}
  / on(instance) count by (instance) (node_cpu_seconds_total{mode="idle", job=~"$job", instance=~"$instance"})
```

```promql
# iowait / steal / system % per host
avg by (instance) (rate(node_cpu_seconds_total{mode="iowait", job=~"$job", instance=~"$instance"}[$__rate_interval])) * 100
avg by (instance) (rate(node_cpu_seconds_total{mode="steal", job=~"$job", instance=~"$instance"}[$__rate_interval])) * 100
avg by (instance) (rate(node_cpu_seconds_total{mode="system", job=~"$job", instance=~"$instance"}[$__rate_interval])) * 100
```

```promql
# PSI – % of time tasks were stalled on CPU / memory / IO (saturation signal)
rate(node_pressure_cpu_waiting_seconds_total{job=~"$job", instance=~"$instance"}[$__rate_interval]) * 100
rate(node_pressure_memory_waiting_seconds_total{job=~"$job", instance=~"$instance"}[$__rate_interval]) * 100
rate(node_pressure_io_waiting_seconds_total{job=~"$job", instance=~"$instance"}[$__rate_interval]) * 100
```

```promql
# PSI "full": every non-idle task stalled (memory / IO only — the kernel has no CPU full)
rate(node_pressure_memory_stalled_seconds_total{job=~"$job", instance=~"$instance"}[$__rate_interval]) * 100
rate(node_pressure_io_stalled_seconds_total{job=~"$job", instance=~"$instance"}[$__rate_interval]) * 100
```

```promql
# Runnable vs blocked processes
node_procs_running{job=~"$job", instance=~"$instance"}
node_procs_blocked{job=~"$job", instance=~"$instance"}
```

```promql
# Context switches and interrupts per second
rate(node_context_switches_total{job=~"$job", instance=~"$instance"}[$__rate_interval])
rate(node_intr_total{job=~"$job", instance=~"$instance"}[$__rate_interval])
```

```promql
# CPU frequency (GHz avg) and max (needs cpufreq collector)
avg by (instance) (node_cpu_scaling_frequency_hertz{job=~"$job", instance=~"$instance"}) / 1e9
avg by (instance) (node_cpu_scaling_frequency_max_hertz{job=~"$job", instance=~"$instance"}) / 1e9
```

```promql
# Recording-rule equivalent (cheaper dashboards/alerts)
instance:node_cpu_utilization:ratio
instance:node_load1_per_core:ratio
```

## 3. Linux hosts — Memory

```promql
# Memory used % (1 - MemAvailable/MemTotal)
100 * (1 - sum by (instance) (node_memory_MemAvailable_bytes{job=~"$job", instance=~"$instance"})
           / sum by (instance) (node_memory_MemTotal_bytes{job=~"$job", instance=~"$instance"}))
```

```promql
# Memory used bytes / available bytes
node_memory_MemTotal_bytes{job=~"$job", instance=~"$instance"} - node_memory_MemAvailable_bytes{job=~"$job", instance=~"$instance"}
node_memory_MemAvailable_bytes{job=~"$job", instance=~"$instance"}
```

```promql
# Breakdown: Used / Buffers+Cache / Free (stack these three)
node_memory_MemTotal_bytes{job=~"$job", instance=~"$instance"} - node_memory_MemFree_bytes{job=~"$job", instance=~"$instance"} - node_memory_Buffers_bytes{job=~"$job", instance=~"$instance"} - node_memory_Cached_bytes{job=~"$job", instance=~"$instance"} - node_memory_SReclaimable_bytes{job=~"$job", instance=~"$instance"}
node_memory_Buffers_bytes{job=~"$job", instance=~"$instance"} + node_memory_Cached_bytes{job=~"$job", instance=~"$instance"} + node_memory_SReclaimable_bytes{job=~"$job", instance=~"$instance"}
node_memory_MemFree_bytes{job=~"$job", instance=~"$instance"}
```

```promql
# Swap used %
100 * (1 - node_memory_SwapFree_bytes{job=~"$job", instance=~"$instance"} / node_memory_SwapTotal_bytes{job=~"$job", instance=~"$instance"})
```

```promql
# Dirty / writeback / shmem / slab (page cache pressure details)
node_memory_Dirty_bytes{job=~"$job", instance=~"$instance"}
node_memory_Writeback_bytes{job=~"$job", instance=~"$instance"}
node_memory_Shmem_bytes{job=~"$job", instance=~"$instance"}
node_memory_Slab_bytes{job=~"$job", instance=~"$instance"}
```

```promql
# Memory overcommit pressure: Committed_AS / CommitLimit (>1 = overcommitted)
node_memory_Committed_AS_bytes{job=~"$job", instance=~"$instance"} / node_memory_CommitLimit_bytes{job=~"$job", instance=~"$instance"}
```

```promql
# OOM kills in the selected range / per second
sum(increase(node_vmstat_oom_kill{job=~"$job", instance=~"$instance"}[$__range]))
sum by (instance) (rate(node_vmstat_oom_kill{job=~"$job", instance=~"$instance"}[$__rate_interval]))
```

```promql
# Top 10 hosts by memory used % (instant)
topk(10, 100 * (1 - sum by (instance) (node_memory_MemAvailable_bytes{job=~"$job", instance=~"$instance"}) / sum by (instance) (node_memory_MemTotal_bytes{job=~"$job", instance=~"$instance"})))
```

```promql
# Recording-rule equivalent
instance:node_memory_utilization:ratio
```

## 4. Linux hosts — Disk & filesystem

```promql
# Filesystem used % per mountpoint (pseudo filesystems excluded)
100 * (1 - max by (instance, mountpoint) (node_filesystem_avail_bytes{job=~"$job", instance=~"$instance", fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"})
           / max by (instance, mountpoint) (node_filesystem_size_bytes{job=~"$job", instance=~"$instance", fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"}))
```

```promql
# Root filesystem used % per host
100 * (1 - max by (instance) (node_filesystem_avail_bytes{job=~"$job", instance=~"$instance", mountpoint="/", fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"})
           / max by (instance) (node_filesystem_size_bytes{job=~"$job", instance=~"$instance", mountpoint="/", fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"}))
```

```promql
# Mountpoints above 85% used (instant list)
100 * (1 - max by (instance, mountpoint) (node_filesystem_avail_bytes{job=~"$job", fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"}) / max by (instance, mountpoint) (node_filesystem_size_bytes{job=~"$job", fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"})) > 85
```

```promql
# Free / total bytes per filesystem
node_filesystem_avail_bytes{job=~"$job", instance=~"$instance", fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"}
node_filesystem_size_bytes{job=~"$job", instance=~"$instance", fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"}
```

```promql
# Inodes used % per mountpoint
100 * (1 - max by (instance, mountpoint) (node_filesystem_files_free{job=~"$job", instance=~"$instance", fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"})
           / max by (instance, mountpoint) (node_filesystem_files{job=~"$job", instance=~"$instance", fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"}))
```

```promql
# Predicted free space 24h from now (negative = filesystem fills within 24h)
predict_linear(node_filesystem_avail_bytes{job=~"$job", instance=~"$instance", mountpoint="/", fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"}[6h], 86400)
```

```promql
# Predicted free space 4h from now
predict_linear(node_filesystem_avail_bytes{job=~"$job", instance=~"$instance", mountpoint="/", fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"}[6h], 4 * 3600)
```

```promql
# Disk read / write throughput (bytes/s) per device
rate(node_disk_read_bytes_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval])
rate(node_disk_written_bytes_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval])
```

```promql
# Disk read / write IOPS per device
rate(node_disk_reads_completed_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval])
rate(node_disk_writes_completed_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval])
```

```promql
# Disk utilization % (share of time IO was in flight) — saturation metric
rate(node_disk_io_time_seconds_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval]) * 100
```

```promql
# Disk I/O queue depth (weighted time in queue)
rate(node_disk_io_time_weighted_seconds_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval])
```

```promql
# Average read latency (ms) per device (series drop when idle)
1000 * rate(node_disk_read_time_seconds_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval])
     / rate(node_disk_reads_completed_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval]) > 0
```

```promql
# Average write latency (ms) per device
1000 * rate(node_disk_write_time_seconds_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval])
     / rate(node_disk_writes_completed_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval]) > 0
```

```promql
# I/O size: bytes per operation
rate(node_disk_read_bytes_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval])
  / rate(node_disk_reads_completed_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval]) > 0
```

```promql
# Flush latency per device (seconds per flush; drops out when no flushes happened)
rate(node_disk_flush_requests_time_seconds_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval])
  / rate(node_disk_flush_requests_total{job=~"$job", instance=~"$instance", device!~"loop.*|ram.*|sr.*"}[$__rate_interval]) > 0
```

```promql
# Top 10 hosts by disk utilization % (instant)
topk(10, max by (instance) (rate(node_disk_io_time_seconds_total{job=~"$job", device!~"loop.*|ram.*|sr.*"}[$__rate_interval])) * 100)
```

```promql
# Filesystems that will be full in 24h (instant list, negative = will fill)
predict_linear(node_filesystem_avail_bytes{job=~"$job", fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"}[6h], 86400) < 0
```

```promql
# Recording-rule equivalents
instance_mountpoint:node_filesystem_utilization:ratio
instance_device:node_disk_io_utilization:ratio
```

## 5. Linux hosts — Network & sockets

```promql
# Throughput (bytes/s) per interface, virtual interfaces filtered out
rate(node_network_receive_bytes_total{job=~"$job", instance=~"$instance", device!~"lo|veth.*|docker.*|br-.*|virbr.*|cni.*|flannel.*|cali.*|kube-.*|tun.*|tap.*"}[$__rate_interval])
rate(node_network_transmit_bytes_total{job=~"$job", instance=~"$instance", device!~"lo|veth.*|docker.*|br-.*|virbr.*|cni.*|flannel.*|cali.*|kube-.*|tun.*|tap.*"}[$__rate_interval])
```

```promql
# Fleet or per-host total throughput (sum all interfaces)
sum by (instance) (rate(node_network_receive_bytes_total{job=~"$job", device!~"lo|veth.*|docker.*|br-.*|virbr.*|cni.*|flannel.*|cali.*|kube-.*|tun.*|tap.*"}[$__rate_interval]))
```

```promql
# Packets per second per interface
rate(node_network_receive_packets_total{job=~"$job", instance=~"$instance", device!~"lo|veth.*|docker.*|br-.*|virbr.*|cni.*|flannel.*|cali.*|kube-.*|tun.*|tap.*"}[$__rate_interval])
rate(node_network_transmit_packets_total{job=~"$job", instance=~"$instance", device!~"lo|veth.*|docker.*|br-.*|virbr.*|cni.*|flannel.*|cali.*|kube-.*|tun.*|tap.*"}[$__rate_interval])
```

```promql
# Errors and drops per second
rate(node_network_receive_errs_total{job=~"$job", instance=~"$instance"}[$__rate_interval])
rate(node_network_transmit_errs_total{job=~"$job", instance=~"$instance"}[$__rate_interval])
rate(node_network_receive_drop_total{job=~"$job", instance=~"$instance"}[$__rate_interval])
rate(node_network_transmit_drop_total{job=~"$job", instance=~"$instance"}[$__rate_interval])
```

```promql
# Multicast packets received per second (the kernel only tracks rx multicast)
rate(node_network_receive_multicast_total{job=~"$job", instance=~"$instance"}[$__rate_interval])
```

```promql
# NIC speed (bytes/s) — link speed, useful to compute % utilisation
node_network_speed_bytes{job=~"$job", instance=~"$instance"}
```

```promql
# Link utilisation % on an interface (needs a single device, e.g. $device = eth0)
100 * rate(node_network_receive_bytes_total{job=~"$job", instance=~"$instance", device=~"$device"}[$__rate_interval])
  / on(instance, device) (node_network_speed_bytes{job=~"$job", instance=~"$instance", device=~"$device"} > 0)
```

```promql
# TCP established connections per host
node_netstat_Tcp_CurrEstab{job=~"$job", instance=~"$instance"}
```

```promql
# TCP sockets in TIME_WAIT / allocated / in-use
node_sockstat_TCP_tw{job=~"$job", instance=~"$instance"}
node_sockstat_TCP_alloc{job=~"$job", instance=~"$instance"}
node_sockstat_TCP_inuse{job=~"$job", instance=~"$instance"}
node_sockstat_sockets_used{job=~"$job", instance=~"$instance"}
```

```promql
# UDP sockets in use
node_sockstat_UDP_inuse{job=~"$job", instance=~"$instance"}
```

```promql
# Conntrack table entries vs limit (and % used)
node_nf_conntrack_entries{job=~"$job", instance=~"$instance"}
node_nf_conntrack_entries_limit{job=~"$job", instance=~"$instance"}
100 * node_nf_conntrack_entries{job=~"$job", instance=~"$instance"} / node_nf_conntrack_entries_limit{job=~"$job", instance=~"$instance"}
```

```promql
# Softnet backlog drops / squeezed / processed per CPU
rate(node_softnet_dropped_total{job=~"$job", instance=~"$instance"}[$__rate_interval])
rate(node_softnet_times_squeezed_total{job=~"$job", instance=~"$instance"}[$__rate_interval])
rate(node_softnet_processed_total{job=~"$job", instance=~"$instance"}[$__rate_interval])
```

```promql
# TCP retransmits / resets rates (netstat collector)
rate(node_netstat_Tcp_RetransSegs{job=~"$job", instance=~"$instance"}[$__rate_interval])
rate(node_netstat_Tcp_OutRsts{job=~"$job", instance=~"$instance"}[$__rate_interval])
```

```promql
# UDP receive buffer errors
rate(node_netstat_Udp_RcvbufErrors{job=~"$job", instance=~"$instance"}[$__rate_interval])
```

```promql
# Recording-rule equivalents
instance:node_network_receive_bytes:rate5m
instance:node_network_transmit_bytes:rate5m
```

## 6. Linux hosts — System & inventory

```promql
# Uptime in seconds / days
time() - node_boot_time_seconds{job=~"$job", instance=~"$instance"}
(time() - node_boot_time_seconds{job=~"$job", instance=~"$instance"}) / 86400
```

```promql
# Hosts that rebooted in the selected range (boot time changed)
changes(node_boot_time_seconds{job=~"$job", instance=~"$instance"}[$__range]) > 0
```

```promql
# Open file descriptors %
100 * node_filefd_allocated{job=~"$job", instance=~"$instance"} / node_filefd_maximum{job=~"$job", instance=~"$instance"}
```

```promql
# File handles allocated / maximum (raw)
node_filefd_allocated{job=~"$job", instance=~"$instance"}
node_filefd_maximum{job=~"$job", instance=~"$instance"}
```

```promql
# Failed systemd units (series exists only while the unit is failed)
node_systemd_unit_state{job=~"$job", instance=~"$instance", state="failed"} == 1
```

```promql
# Count of failed units per host
count by (instance) (node_systemd_unit_state{job=~"$job", instance=~"$instance", state="failed"} == 1)
```

```promql
# Any active systemd unit currently activating/auto-restarting (flapping)
node_systemd_unit_state{job=~"$job", instance=~"$instance", state="activating"} == 1
```

```promql
# Clock offset vs NTP (seconds) — absolute value
abs(node_timex_offset_seconds{job=~"$job", instance=~"$instance"})
```

```promql
# Kernel entropy available (bits)
node_entropy_available_bits{job=~"$job", instance=~"$instance"}
```

```promql
# Temperatures: hwmon chips and thermal zones (°C)
node_hwmon_temp_celsius{job=~"$job", instance=~"$instance"}
node_thermal_zone_temp{job=~"$job", instance=~"$instance"}
```

```promql
# RAPL package power draw in Watts (rate of the joules counter; needs rapl collector)
rate(node_rapl_package_joules_total{job=~"$job", instance=~"$instance"}[$__rate_interval])
```

```promql
# Host inventory (table / info panel)
node_uname_info{job=~"$job", instance=~"$instance"}
node_os_info{job=~"$job", instance=~"$instance"}
```

```promql
# Run-queue pressure: tasks waiting for CPU right now
node_pressure_cpu_waiting_seconds_total{job=~"$job", instance=~"$instance"}
```

## 7. Containers (cAdvisor / Docker / Kubernetes)

```promql
# CPU cores used per container
sum by (namespace, pod, container) (rate(container_cpu_usage_seconds_total{job=~"$job", instance=~"$instance", namespace=~"$namespace", pod=~"$pod", container=~"$container", container!="", container!="POD", image!=""}[$__rate_interval]))
```

```promql
# Top 15 containers by CPU cores (instant)
topk(15, sum by (namespace, pod, container) (rate(container_cpu_usage_seconds_total{job=~"$job", container!="", container!="POD", image!=""}[$__rate_interval])))
```

```promql
# Top 10 pods by CPU cores
topk(10, sum by (namespace, pod) (rate(container_cpu_usage_seconds_total{job=~"$job", container!="", container!="POD", image!=""}[$__rate_interval])))
```

```promql
# CPU usage as % of CPU limit (quota / period)
100 * sum by (namespace, pod, container) (rate(container_cpu_usage_seconds_total{job=~"$job", container!="", container!="POD", image!=""}[$__rate_interval]))
    / (sum by (namespace, pod, container) (container_spec_cpu_quota{job=~"$job", container!="", container!="POD"})
       / sum by (namespace, pod, container) (container_spec_cpu_period{job=~"$job", container!="", container!="POD"}))
```

```promql
# CPU limit in cores per container
sum by (namespace, pod, container) (container_spec_cpu_quota{job=~"$job", container!="", container!="POD"})
  / sum by (namespace, pod, container) (container_spec_cpu_period{job=~"$job", container!="", container!="POD"})
```

```promql
# CPU throttling % (throttled periods / total periods)
100 * sum by (namespace, pod, container) (rate(container_cpu_cfs_throttled_periods_total{job=~"$job", container!="", container!="POD"}[$__rate_interval]))
    / sum by (namespace, pod, container) (rate(container_cpu_cfs_periods_total{job=~"$job", container!="", container!="POD"}[$__rate_interval]))
```

```promql
# Throttled time per second (0..1 per container)
sum by (namespace, pod, container) (rate(container_cpu_cfs_throttled_seconds_total{job=~"$job", container!="", container!="POD"}[$__rate_interval]))
```

```promql
# Memory working set per container (what the OOM killer looks at)
sum by (namespace, pod, container) (container_memory_working_set_bytes{job=~"$job", namespace=~"$namespace", pod=~"$pod", container=~"$container", container!="", container!="POD", image!=""})
```

```promql
# Memory working set vs memory limit %
100 * sum by (namespace, pod, container) (container_memory_working_set_bytes{job=~"$job", container!="", container!="POD"})
    / (sum by (namespace, pod, container) (container_spec_memory_limit_bytes{job=~"$job", container!="", container!="POD"}) > 0)
```

```promql
# RSS vs page cache per container
sum by (namespace, pod, container) (container_memory_rss{job=~"$job", container!="", container!="POD"})
sum by (namespace, pod, container) (container_memory_cache{job=~"$job", container!="", container!="POD"})
```

```promql
# Containers currently above 90% of their memory limit (instant list)
(sum by (namespace, pod, container) (container_memory_working_set_bytes{job=~"$job", container!="", container!="POD"})
 / (sum by (namespace, pod, container) (container_spec_memory_limit_bytes{job=~"$job", container!="", container!="POD"}) > 0)) > 0.9
```

```promql
# Swap usage per container
sum by (namespace, pod, container) (container_memory_swap{job=~"$job", container!="", container!="POD"})
```

```promql
# Major page faults per second (memory pressure inside a container)
sum by (namespace, pod, container) (rate(container_memory_failures_total{job=~"$job", container!="", container!="POD", scope="hierarchy", failure_type="pgmajfault"}[$__rate_interval]))
```

```promql
# OOM events in the selected range (cAdvisor)
sum(increase(container_oom_events_total{job=~"$job", container!="", container!="POD"}[$__range]))
```

```promql
# Number of running containers
count(container_memory_working_set_bytes{job=~"$job", container!="", container!="POD", image!=""})
```

```promql
# Threads / processes per container (recent cAdvisor only)
sum by (namespace, pod, container) (container_threads{job=~"$job", container!="", container!="POD"})
```

```promql
# Pod network receive / transmit (bytes/s) — network metrics have no container label
sum by (namespace, pod) (rate(container_network_receive_bytes_total{job=~"$job", namespace=~"$namespace", pod=~"$pod", interface!~"lo"}[$__rate_interval]))
sum by (namespace, pod) (rate(container_network_transmit_bytes_total{job=~"$job", namespace=~"$namespace", pod=~"$pod", interface!~"lo"}[$__rate_interval]))
```

```promql
# Pod network errors & drops per second
sum by (namespace, pod) (rate(container_network_receive_errors_total{job=~"$job", namespace=~"$namespace", pod=~"$pod", interface!~"lo"}[$__rate_interval]))
sum by (namespace, pod) (rate(container_network_transmit_errors_total{job=~"$job", namespace=~"$namespace", pod=~"$pod", interface!~"lo"}[$__rate_interval]))
sum by (namespace, pod) (rate(container_network_receive_packets_dropped_total{job=~"$job", namespace=~"$namespace", pod=~"$pod", interface!~"lo"}[$__rate_interval]))
sum by (namespace, pod) (rate(container_network_transmit_packets_dropped_total{job=~"$job", namespace=~"$namespace", pod=~"$pod", interface!~"lo"}[$__rate_interval]))
```

```promql
# Pod network throughput by namespace (sum of pods)
sum by (namespace) (rate(container_network_receive_bytes_total{job=~"$job", interface!~"lo"}[$__rate_interval]))
```

```promql
# Container filesystem usage (optional — not emitted by every cAdvisor build)
sum by (namespace, pod, container, device) (container_fs_usage_bytes{job=~"$job", container!="", container!="POD"})
```

```promql
# Container filesystem IO (bytes/s)
sum by (namespace, pod, container) (rate(container_fs_reads_bytes_total{job=~"$job", container!="", container!="POD"}[$__rate_interval]))
sum by (namespace, pod, container) (rate(container_fs_writes_bytes_total{job=~"$job", container!="", container!="POD"}[$__rate_interval]))
```

```promql
# Pod-level CPU (cores, all containers) for one specific pod
sum(rate(container_cpu_usage_seconds_total{job=~"$job", namespace="default", pod="my-app", container!="", container!="POD"}[$__rate_interval]))
```

```promql
# Recording-rule equivalents
namespace_pod_container:container_cpu_usage:rate5m
namespace_pod_container:container_memory_working_set_bytes:current
namespace_pod_container:container_cpu_throttling:ratio_rate5m
namespace_pod:container_network_receive_bytes:rate5m
namespace_pod:container_network_transmit_bytes:rate5m
```

## 8. Kubernetes (kube-state-metrics v2)

> Metric names below follow kube-state-metrics v2. HPA metrics were renamed from `kube_hpa_*` to `kube_horizontalpodautoscaler_*`. Resource request/limit metrics exist as `kube_pod_container_resource_requests{resource="cpu"}` in KSM ≤ 2.8; from 2.9 onward the split metrics `kube_pod_container_resource_requests_cpu_cores` / `..._memory_bytes` (and `_limits_...`) are preferred.

### Nodes

```promql
# Nodes Ready / NotReady counts
sum(kube_node_status_condition{condition="Ready", status="true"})
count(kube_node_info) - sum(kube_node_status_condition{condition="Ready", status="true"})
```

```promql
# Per-node Ready status (1 = ready)
kube_node_status_condition{condition="Ready", status="true"}
```

```promql
# Nodes under pressure / unreachable
kube_node_status_condition{condition=~"MemoryPressure|DiskPressure|PIDPressure|NetworkUnavailable", status="true"} == 1
```

```promql
# Cordoned (unschedulable) nodes
kube_node_spec_unschedulable == 1
```

```promql
# Allocatable CPU cores / memory bytes per node
kube_node_status_allocatable{resource="cpu"}
kube_node_status_allocatable{resource="memory"}
```

```promql
# Node capacity (pods, cpu, memory) per node
kube_node_status_capacity{resource="pods"}
kube_node_status_capacity{resource="cpu"}
kube_node_status_capacity{resource="memory"}
```

```promql
# Pods per node vs pod capacity %
100 * count by (node) (kube_pod_info) / max by (node) (kube_node_status_capacity{resource="pods"})
```

```promql
# Pods scheduled per node (instant bar gauge)
count by (node) (kube_pod_info)
```

```promql
# Top 10 nodes by pod count
topk(10, count by (node) (kube_pod_info))
```

### Pods

```promql
# Pods by phase (bind one query, legend {{phase}})
sum by (phase) (kube_pod_status_phase)
```

```promql
# Pods by phase within one namespace
sum by (phase) (kube_pod_status_phase{namespace=~"$namespace"})
```

```promql
# Pods not Ready by namespace
sum by (namespace) (kube_pod_status_ready{condition="false", namespace=~"$namespace"})
```

```promql
# Pods in Pending phase by namespace (unschedulable / waiting for resources)
sum by (namespace) (kube_pod_status_phase{phase="Pending", namespace=~"$namespace"})
```

```promql
# Filter pods by node: intersect with kube_pod_info (avoids label-collision joins)
sum(kube_pod_status_phase{phase="Running", namespace=~"$namespace"}) and on(namespace, pod) kube_pod_info{node=~"$node"}
```

```promql
# Count of pods per namespace
count by (namespace) (kube_pod_info)
```

```promql
# Total restarts per pod over the dashboard range (top 10)
topk(10, sum by (namespace, pod) (increase(kube_pod_container_status_restarts_total[$__range])))
```

```promql
# Restart rate per pod (find CrashLoopBackOff)
topk(10, sum by (namespace, pod) (rate(kube_pod_container_status_restarts_total[$__rate_interval])))
```

```promql
# Pods with >3 restarts in the last 15 minutes (instant list)
sum by (namespace, pod) (increase(kube_pod_container_status_restarts_total[15m])) > 3
```

```promql
# Containers stuck waiting, with reason
sum by (namespace, pod, container, reason) (kube_pod_container_status_waiting_reason{reason!=""} == 1)
```

```promql
# Containers stuck in bad waiting states only
sum by (namespace, pod, container, reason) (kube_pod_container_status_waiting_reason{reason=~"CrashLoopBackOff|ImagePullBackOff|ErrImagePull|CreateContainerConfigError|CreateContainerError"} == 1)
```

```promql
# Last termination reason per container (OOMKilled, Error, Completed...)
sum by (namespace, pod, container, reason) (kube_pod_container_status_last_terminated_reason{reason!=""} == 1)
```

```promql
# Containers last terminated by OOMKilled
kube_pod_container_status_last_terminated_reason{reason="OOMKilled"} == 1
```

```promql
# Terminated containers by reason
sum by (reason) (kube_pod_container_status_terminated_reason{reason!=""} == 1)
```

```promql
# Container ready status (0 = not ready)
kube_pod_container_status_ready{namespace=~"$namespace"} == 0
```

### Workloads: Deployments, StatefulSets, DaemonSets, Jobs, CronJobs, HPA

```promql
# Deployment available vs desired replicas
kube_deployment_status_replicas_available{namespace=~"$namespace"}
kube_deployment_spec_replicas{namespace=~"$namespace"}
```

```promql
# Deployment replica progress (available / desired ratio, 0..1)
kube_deployment_status_replicas_available{namespace=~"$namespace"} / kube_deployment_spec_replicas{namespace=~"$namespace"}
```

```promql
# Deployments with unavailable replicas (instant list)
kube_deployment_status_replicas_unavailable{namespace=~"$namespace"} > 0
```

```promql
# Deployments whose observed generation lags behind metadata (stale rollout status)
kube_deployment_status_observed_generation{namespace=~"$namespace"} != kube_deployment_metadata_generation{namespace=~"$namespace"}
```

```promql
# Deployments not Available condition
kube_deployment_status_condition{condition="Available", status="true", namespace=~"$namespace"} == 0
```

```promql
# StatefulSet ready vs desired
kube_statefulset_status_replicas_ready{namespace=~"$namespace"}
kube_statefulset_replicas{namespace=~"$namespace"}
```

```promql
# StatefulSet revision rollout not finished (updated replicas < replicas)
kube_statefulset_status_replicas_updated{namespace=~"$namespace"} < kube_statefulset_replicas{namespace=~"$namespace"}
```

```promql
# DaemonSet desired vs scheduled vs ready vs misscheduled
kube_daemonset_status_desired_number_scheduled{namespace=~"$namespace"}
kube_daemonset_status_current_number_scheduled{namespace=~"$namespace"}
kube_daemonset_status_number_ready{namespace=~"$namespace"}
kube_daemonset_status_number_misscheduled{namespace=~"$namespace"}
```

```promql
# DaemonSets that cannot schedule all pods
kube_daemonset_status_desired_number_scheduled - kube_daemonset_status_current_number_scheduled > 0
```

```promql
# ReplicaSets ready vs desired
kube_replicaset_status_ready_replicas{namespace=~"$namespace"}
kube_replicaset_spec_replicas{namespace=~"$namespace"}
```

```promql
# Failed / succeeded / active pods per Job
kube_job_status_failed{namespace=~"$namespace"}
kube_job_status_succeeded{namespace=~"$namespace"}
kube_job_status_active{namespace=~"$namespace"}
```

```promql
# Only failed jobs (instant list)
kube_job_status_failed{namespace=~"$namespace"} > 0
```

```promql
# CronJob: seconds since last successful run
time() - kube_cronjob_status_last_successful_time{namespace=~"$namespace"}
```

```promql
# CronJob: seconds until next scheduled run
kube_cronjob_next_schedule_time{namespace=~"$namespace"} - time()
```

```promql
# HPA current vs desired vs min/max replicas
kube_horizontalpodautoscaler_status_current_replicas{namespace=~"$namespace"}
kube_horizontalpodautoscaler_status_desired_replicas{namespace=~"$namespace"}
kube_horizontalpodautoscaler_spec_min_replicas{namespace=~"$namespace"}
kube_horizontalpodautoscaler_spec_max_replicas{namespace=~"$namespace"}
```

```promql
# HPAs pinned at their maximum (cannot scale further)
kube_horizontalpodautoscaler_status_current_replicas == kube_horizontalpodautoscaler_spec_max_replicas
```

### Capacity, requests, limits, storage

```promql
# Cluster-wide CPU / memory requests and limits
sum(kube_pod_container_resource_requests{resource="cpu"})
sum(kube_pod_container_resource_requests{resource="memory"})
sum(kube_pod_container_resource_limits{resource="cpu"})
sum(kube_pod_container_resource_limits{resource="memory"})
```

```promql
# CPU requests by namespace (stacked)
sum by (namespace) (kube_pod_container_resource_requests{resource="cpu"})
```

```promql
# Memory requests by namespace
sum by (namespace) (kube_pod_container_resource_requests{resource="memory"})
```

```promql
# CPU limits by namespace
sum by (namespace) (kube_pod_container_resource_limits{resource="cpu"})
```

```promql
# Namespace share of cluster allocatable CPU requested (%)
100 * sum by (namespace) (kube_pod_container_resource_requests{resource="cpu"})
    / sum(kube_node_status_allocatable{resource="cpu"})
```

```promql
# Cluster CPU requests vs allocatable %
100 * sum(kube_pod_container_resource_requests{resource="cpu"})
    / sum(kube_node_status_allocatable{resource="cpu"})
```

```promql
# Cluster memory requests vs allocatable %
100 * sum(kube_pod_container_resource_requests{resource="memory"})
    / sum(kube_node_status_allocatable{resource="memory"})
```

```promql
# Top 15 pods by memory requests
topk(15, sum by (namespace, pod) (kube_pod_container_resource_requests{resource="memory"}))
```

```promql
# Top 15 pods by CPU requests
topk(15, sum by (namespace, pod) (kube_pod_container_resource_requests{resource="cpu"}))
```

```promql
# PVCs not Bound (instant list)
sum by (namespace, persistentvolumeclaim, phase) (kube_persistentvolumeclaim_status_phase{phase!="Bound"} == 1)
```

```promql
# PVC requested storage by namespace
sum by (namespace) (kube_persistentvolumeclaim_resource_requests_storage_bytes)
```

```promql
# PVCs by phase (pie)
sum by (phase) (kube_persistentvolumeclaim_status_phase)
```

```promql
# PersistentVolumes by phase
sum by (phase) (kube_persistentvolume_status_phase)
```

```promql
# Recording-rule equivalents
namespace_deployment:kube_deployment_replicas_available:sum
namespace_deployment:kube_deployment_spec_replicas:sum
namespace_pod:kube_pod_container_restarts:rate5m
namespace:kube_pod_container_resource_requests_cpu:sum
namespace:kube_pod_container_resource_requests_memory:sum
namespace:kube_pod_container_resource_limits_cpu:sum
namespace:kube_pod_container_resource_limits_memory:sum
```

## 9. Control plane & kubelet

```promql
# kube-apiserver request rate by verb / resource / status code
sum by (verb) (rate(apiserver_request_total[$__rate_interval]))
sum by (resource) (rate(apiserver_request_total[$__rate_interval]))
sum by (code) (rate(apiserver_request_total[$__rate_interval]))
```

```promql
# API server 5xx rate and error ratio
sum(rate(apiserver_request_total{code=~"5.."}[$__rate_interval]))
sum(rate(apiserver_request_total{code=~"5.."}[$__rate_interval])) / sum(rate(apiserver_request_total[$__rate_interval]))
```

```promql
# API server latency p99 by verb (WATCH/CONNECT excluded)
histogram_quantile(0.99, sum by (le, verb) (rate(apiserver_request_duration_seconds_bucket{verb!~"WATCH|CONNECT"}[$__rate_interval])))
```

```promql
# API server inflight requests
sum by (request_kind) (apiserver_current_inflight_requests)
```

```promql
# Etcd has leader (1 = healthy; 0 = no quorum)
min(etcd_server_has_leader)
```

```promql
# Etcd leader changes (last hour)
increase(etcd_server_leader_changes_seen_total[1h])
```

```promql
# Etcd WAL fsync p99 (seconds)
histogram_quantile(0.99, sum by (le) (rate(etcd_disk_wal_fsync_duration_seconds_bucket[$__rate_interval])))
```

```promql
# Etcd backend commit p99 (seconds)
histogram_quantile(0.99, sum by (le) (rate(etcd_disk_backend_commit_duration_seconds_bucket[$__rate_interval])))
```

```promql
# Etcd database size (bytes) and pending/failed proposals
etcd_mvcc_db_total_size_in_bytes
sum(rate(etcd_server_proposals_failed_total[$__rate_interval]))
sum(etcd_server_proposals_pending)
```

```promql
# kube-scheduler pending pods by queue
sum by (queue) (scheduler_pending_pods)
```

```promql
# kube-scheduler schedule attempts by result (scheduled / error / unschedulable)
sum by (result) (rate(scheduler_schedule_attempts_total[$__rate_interval]))
```

```promql
# kube-scheduler scheduling latency p99
histogram_quantile(0.99, sum by (le) (rate(scheduler_scheduling_attempt_duration_seconds_bucket[$__rate_interval])))
```

```promql
# controller-manager workqueue add rate, depth and retries
sum by (name) (rate(workqueue_adds_total{job=~".*controller-manager.*"}[$__rate_interval]))
sum by (name) (workqueue_depth{job=~".*controller-manager.*"})
sum by (name) (rate(workqueue_retries_total{job=~".*controller-manager.*"}[$__rate_interval]))
```

```promql
# Kubelet running pods and containers
sum(kubelet_running_pods)
sum by (container_state) (kubelet_running_containers)
```

```promql
# PVC usage from kubelet volume stats (% used)
100 * kubelet_volume_stats_used_bytes / kubelet_volume_stats_capacity_bytes
```

```promql
# PVC predicted to fill within 24h
predict_linear(kubelet_volume_stats_available_bytes[6h], 24 * 3600) < 0
```

## 10. Generic patterns — monitor anything else

### 10.1 The RED / USE template

For any exporter metric `X`:

```promql
# RED: Rate (requests/events per second) grouped by a dimension
sum by (job) (rate(X_total[$__rate_interval]))

# RED: Errors (subset with an error label, or 5xx status)
sum by (job) (rate(X_total{code=~"5.."}[$__rate_interval]))

# RED: Duration p99 from a histogram
histogram_quantile(0.99, sum by (le, job) (rate(X_bucket[$__rate_interval])))

# USE: Utilization % (busy time / total time) from a counter
rate(X_seconds_total[$__rate_interval]) * 100

# USE: Saturation (current queue / limit ratio)
sum by (instance) (queue_depth) / clamp_min(sum by (instance) (queue_limit), 1)
```

### 10.2 Process & Go runtime metrics (most exporters expose these)

```promql
# Goroutines per process instance
go_goroutines{job=~"$job"}

# Average GC pause duration (seconds)
rate(go_gc_duration_seconds_sum{job=~"$job"}[$__rate_interval]) / rate(go_gc_duration_seconds_count{job=~"$job"}[$__rate_interval])

# Exporter CPU cores and RSS memory
rate(process_cpu_seconds_total{job=~"$job"}[$__rate_interval])
process_resident_memory_bytes{job=~"$job"}

# Open FDs as % of limit
100 * process_open_fds{job=~"$job"} / process_max_fds{job=~"$job"}
```

### 10.3 blackbox_exporter (probe any URL, TCP port, DNS record, ICMP host)

```promql
# Probe success (1 = ok) and 5-minute success ratio
probe_success{job=~"$job"}
avg_over_time(probe_success{job=~"$job"}[5m])
```

```promql
# Probe duration (seconds, it is a gauge — not a histogram)
probe_duration_seconds{job=~"$job"}
avg_over_time(probe_duration_seconds{job=~"$job"}[5m])
```

```promql
# HTTP status code of the last probe
probe_http_status_code{job=~"$job"}
```

```promql
# TLS certificate expiry: days remaining
(probe_ssl_earliest_cert_expiry{job=~"$job"} - time()) / 86400
```

```promql
# Phase breakdown of HTTP probe (connect, tls, processing...)
probe_http_duration_seconds{job=~"$job"}
```

### 10.4 nginx-ingress controller (if installed)

```promql
# Requests per second by status class
sum by (status) (rate(nginx_ingress_controller_requests{job=~"$job"}[$__rate_interval]))
```

```promql
# p99 request duration by ingress
histogram_quantile(0.99, sum by (le, ingress) (rate(nginx_ingress_controller_request_duration_seconds_bucket{job=~"$job"}[$__rate_interval])))
```

### 10.5 PromQL recipe book (works with any metric)

```promql
# Instant Top-N
topk(10, sum by (pod) (metric))

# Per-interval delta of a counter over the dashboard range
sum by (job) (increase(metric_total[$__range]))

# Peak rate inside the range (subquery)
max_over_time( (rate(metric_total{job=~"$job"}[5m]))[$__range:1m] )

# Linear forecast 1h ahead
predict_linear(metric[6h], 3600)

# Safe division (avoid Inf/NaN when denominator is 0)
numerator / clamp_min(denominator, 1)

# Filter series that are above a threshold (keeps only matching series)
metric > 0.9

# Boolean result instead of value (1 = condition true, 0 = false)
metric > bool 0.9

# Normalize a counter to a 0..1 ratio
rate(ok_total[$__rate_interval]) / (rate(ok_total[$__rate_interval]) + rate(err_total[$__rate_interval]))

# Join an info metric (e.g. add node name to pod metrics via kube_pod_info)
kube_pod_status_phase * on(namespace, pod) group_left(node) kube_pod_info

# Filter left series by presence in another metric (no label copying needed)
kube_pod_status_phase{phase="Running"} and on(namespace, pod) kube_pod_info{node="worker-1"}

# Rename / reshape labels for cleaner legends
label_replace(up{job=~"$job"}, "target", "$1", "instance", "([^:]+):.*")

# Detect process restarts: process_start_time_seconds changes when the process restarts
changes(process_start_time_seconds[$__range]) > 0

# Detect counter resets explicitly (restarts of a counter, pod replacements, etc.)
resets(container_cpu_usage_seconds_total{job=~"$job"}[$__range]) > 0

# Detect value changes on a gauge (reboot, config change, etc.)
changes(node_boot_time_seconds[$__range]) > 0

# Rank namespaces by growth between start and end of range
sum by (namespace) (increase(container_memory_working_set_bytes[$__range]))
```

## 11. Which query belongs to which dashboard?

| Dashboard file | UID | Focus | Main variables |
|---|---|---|---|
| `dashboards/fleet-overview.json` | `reusable-fleet-overview` | Scrape health, fleet CPU/mem, top pods, capacity totals | `job`, `instance` |
| `dashboards/linux-hosts.json` | `reusable-linux-hosts` | node_exporter USE metrics per host | `job`, `instance` |
| `dashboards/containers.json` | `reusable-containers` | cAdvisor CPU/mem/network/fs/restarts | `job`, `instance`, `namespace`, `pod`, `container` |
| `dashboards/kubernetes.json` | `reusable-kubernetes` | KSM workloads, capacity, control plane | `namespace`, `node`, `pod`, `deployment` |
| `dashboards/metric-explorer.json` | `reusable-metric-explorer` | Any metric via `$metric`, `$agg`, `$group_by`, `$top` | `job`, `instance`, `metric`, `group_by`, `agg`, `top` |

## 12. Rules quick map

- Recording rules (`rules/recording-rules.yml`, 20 rules): cheaper dashboards & alerts — swap raw expressions for `instance:node_cpu_utilization:ratio`, `namespace_pod_container:container_cpu_usage:rate5m`, etc.
- Alert rules (`rules/alerting-rules.yml`, 31 alerts): target down, host CPU/mem/disk/inodes/predictive fill, disk IO saturation, load per core, OOM, systemd failed, network errors/drops, clock drift, container throttling/memory near limit, pod crash/not-ready/OOM/waiting, deployment/statefulset/daemonset mismatch, node not ready/pressure, job failed, PVC filling up, HPA maxed out.
