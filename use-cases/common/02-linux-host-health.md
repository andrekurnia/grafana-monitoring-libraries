# Common · 02 — Linux Host Health (node_exporter)

**Tier:** Common · **Plugins:** Prometheus (`node_exporter`) · **Dashboard:** [`prometheus/dashboards/linux-hosts.json`](../../prometheus/dashboards/linux-hosts.json) · **Queries:** [`prometheus/promql-library.md`](../../prometheus/promql-library.md) §host

**Assumed labels:** `instance="10.0.0.5:9100"`, `job="node"`, `mountpoint="/"`, `device="sda"`. In the dashboard the selector is `$job` + `$instance`, so every query below drops straight into a panel.

---

## C2.1 — Host CPU busy %

**Goal:** how loaded is the CPU right now? And *who* is burning it (user, system, iowait, steal)?

```promql
# Busy % per host (100 - idle)
100 - (avg by (instance) (rate(node_cpu_seconds_total{job=~"$job", instance=~"$instance", mode="idle"}[$__rate_interval])) * 100)

# Breakdown by CPU mode (one line per mode, fleet average)
avg by (mode) (rate(node_cpu_seconds_total{job=~"$job", instance=~"$instance", mode!="idle"}[$__rate_interval])) * 100
```

**Read it:** high `user` = workload; high `system` = syscalls/network stack; high `iowait` = **disk is the bottleneck, not CPU**; high `steal` on a VM = noisy hypervisor neighbour (scale up or move the VM).

**Alert idea:** busy > 90% for `10m` → warning. Add `Load Average per Core > 1` (next use case) to catch run-queue saturation.

---

## C2.2 — Load average per core (run-queue pressure)

```promql
node_load1{job=~"$job", instance=~"$instance"}
/
on(instance) count by (instance) (node_cpu_seconds_total{job=~"$job", instance=~"$instance", mode="idle"})
```

**Read it:** load ≈ number of runnable threads. **> 1.0 per core sustained** means work is queuing — even if CPU % looks acceptable (many short-lived processes). Compare `node_load1` and `node_load15`: rising 1m over flat 15m = a burst just started.

---

## C2.3 — Memory used % and swap pressure

```promql
# Memory used % (uses MemAvailable — the honest "can I allocate?" number)
100 * (1 - sum by (instance) (node_memory_MemAvailable_bytes{job=~"$job", instance=~"$instance"})
        / sum by (instance) (node_memory_MemTotal_bytes{job=~"$job", instance=~"$instance"}))

# Swap used % — climbing swap = memory pressure (performance cliff)
100 * (1 - sum by (instance) (node_memory_SwapFree_bytes{job=~"$job", instance=~"$instance"})
        / sum by (instance) (node_memory_SwapTotal_bytes{job=~"$job", instance=~"$instance"}))
```

**Read it:** Linux uses free RAM for page cache, so **do not** alarm on "used" without `MemAvailable`. > 90% used for minutes + swap climbing + iowait rising = memory pressure. On hosts with a JVM/DB, compare with the process's own metrics before adding RAM.

**Alert idea:** memory used > 92% for `10m` → warning; any swap-in activity (`rate(node_vmstat_pswpin[5m]) > 0`) on a database host → page.

---

## C2.4 — Disk filling (and time-to-full)

```promql
# Used % per host + mountpoint (ignore pseudo filesystems)
100 * (1 - max by (instance, mountpoint) (node_filesystem_avail_bytes{job=~"$job", instance=~"$instance", fstype!~"tmpfs|overlay|squashfs|ramfs|autofs"})
        / max by (instance, mountpoint) (node_filesystem_size_bytes{job=~"$job", instance=~"$instance", fstype!~"tmpfs|overlay|squashfs|ramfs|autofs"}))

# Filesystem running out within 4 hours at the current 6h trend
predict_linear(node_filesystem_avail_bytes{job=~"$job", instance=~"$instance", mountpoint="/", fstype!~"tmpfs|overlay|squashfs|ramfs"}[6h], 4*3600) < 0
```

**Read it:** the "> 80% used" alarm is too late for a fast-growing log or database volume — pair the percentage with **bytes free** and the **prediction**. Clean up the biggest consumer (`du -xh / | sort -h | tail`), rotate logs, then fix the root cause.

**Alert idea:** used > 85% (warning), > 92% (critical), and the `predict_linear` expression above (critical — *will fill soon*).

---

## C2.5 — Disk I/O saturation

```promql
# % of time the disk had I/O in flight (util) — > 80% means the device is the bottleneck
rate(node_disk_io_time_seconds_total{job=~"$job", instance=~"$instance", device!~"loop.*|dm-.*|ram.*"}[$__rate_interval])
* 100

# Read + write throughput (bytes/s)
sum by (instance, device) (rate(node_disk_read_bytes_total{job=~"$job", instance=~"$instance"}[$__rate_interval]))
sum by (instance, device) (rate(node_disk_written_bytes_total{job=~"$job", instance=~"$instance"}[$__rate_interval]))
```

**Read it:** util high + `iowait` high + CPU not busy = **I/O-bound**. On cloud VMs the queued IOPS/latency limit is arbitrary; check `Avg. Disk sec/Transfer`-style metrics or the provider's disk metrics before assuming a bigger VM fixes it.

---

## C2.6 — Network traffic and interface errors

```promql
# Throughput per instance (bits/s), excluding loopback
sum by (instance) (rate(node_network_receive_bytes_total{job=~"$job", instance=~"$instance", device!~"lo|veth.*|docker.*|cni.*|flannel.*"}[$__rate_interval])) * 8
sum by (instance) (rate(node_network_transmit_bytes_total{job=~"$job", instance=~"$instance", device!~"lo|veth.*|docker.*|cni.*|flannel.*"}[$__rate_interval])) * 8

# Errors and drops per second (any non-zero sustained rate is a problem)
sum by (instance, device) (rate(node_network_receive_errs_total{job=~"$job"}[$__rate_interval]))
+ sum by (instance, device) (rate(node_network_receive_drop_total{job=~"$job"}[$__rate_interval]))
```

**Read it:** compare throughput to your VM's NIC limit (e.g. 1 Gbps = 125 MB/s = 1e9 bits/s). Errors/drops climbing → cable/NIC/veth queue/MTU; on Kubernetes nodes also check `node_netstat_Tcp_RetransSegs` rate (retransmissions).

---

## C2.7 — Host health corner cases (bugs that look like ghosts)

```promql
# Failed systemd units
count by (instance) (node_systemd_unit_state{job=~"$job", state="failed"} == 1)

# OOM kills in the selected range
sum by (instance) (increase(node_vmstat_oom_kill{job=~"$job"}[$__range]))

# Recent reboot? (uptime in seconds drops)
time() - node_boot_time_seconds{job=~"$job"} < 3600

# Clock drift vs the Prometheus server (seconds) — breaks TLS/auth
node_timex_offset_seconds{job=~"$job"}
```

**Read it:** a host that "randomly restarted services" with OOM kills is memory-starved, not buggy in the app. Clock drift > 1s causes intermittent auth/TLS failures between services.

---

## C2.8 — Triage flow (run this in order when a host alarms)

1. **Up?** `up{instance="<host>"}` — if 0, skip to network/host liveness ([`common/01`](01-golden-signals.md) C1.1).
2. **CPU vs memory vs disk?** Open **Linux Hosts** → look at the three big charts. Note which one is pinned.
3. **I/O or CPU?** If `iowait` and disk util are high, it is I/O — go to process/disk ([`advanced/01`](../advanced/01-forecasting-and-advanced-promql.md) for forecasting).
4. **What changed?** Check reboot time, failed units, OOM kills (C2.7); check app logs in [`common/04`](04-log-triage.md).
5. **Is the app slow or the host?** Compare host CPU with the service latency panel ([`common/01`](01-golden-signals.md) C1.4).
6. **Record it.** Note the dashboard time range + panel screenshot in the incident ticket so the next person does not start from zero.

**Checklist**

- [ ] `node_exporter` scraped (`job="node"` appears in the dashboard dropdown)
- [ ] Filesystems list is sane (pseudo filesystems excluded)
- [ ] Alert rules for CPU / memory / disk / disk-full-soon enabled (copy from `prometheus/rules/alerting-rules.yml` *node* group)
