import { T, INSTANT, row, ts, stat, bar, table, qvar } from '../../lib.mjs';

const S = 'job=~"$job", instance=~"$instance"';
const FS_EXCL = 'fstype!~"tmpfs|overlay|squashfs|ramfs|fuse.lxcfs|autofs|nsfs"';
const DISK = 'device!~"loop.*|ram.*|sr.*"';
const NETDEV = 'device!~"lo|veth.*|docker.*|br-.*|virbr.*|cni.*|flannel.*|cali.*|kube-.*|tun.*|tap.*"';

export default {
  group: 'prometheus',
  slug: 'linux-hosts',
  uid: 'reusable-linux-hosts',
  title: 'Linux Hosts (node_exporter)',
  description:
    'USE-method view of any number of Linux hosts: utilization, saturation and errors for CPU, memory, disk, filesystem, network and system state. Scoped by Job / Instance, works with any node_exporter job name.',
  tags: ['prometheus', 'reusable', 'node_exporter', 'linux'],
  refresh: '30s',
  time: { from: 'now-6h', to: 'now' },
  variables: [
    qvar('job', 'Job', 'label_values(node_uname_info, job)'),
    qvar('instance', 'Instance', 'label_values(node_uname_info{job=~"$job"}, instance)'),
  ],
  panels: [
    row('Host Summary'),

    stat('Uptime', [T(`time() - node_boot_time_seconds{${S}}`)], {
      w: 4,
      h: 4,
      unit: 'dtdurations',
      plain: true,
      description: 'Seconds since boot, per selected instance.',
    }),
    stat('CPU Busy %', [T(`100 - (avg by (instance) (rate(node_cpu_seconds_total{${S}, mode="idle"}[$__rate_interval])) * 100)`)], {
      w: 4,
      h: 4,
      unit: 'percent',
      thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 70 }, { color: 'red', value: 90 }],
      description: '1 - idle fraction, averaged over all cores of each host.',
    }),
    stat('Memory Used %', [T(`100 * (1 - sum by (instance) (node_memory_MemAvailable_bytes{${S}}) / sum by (instance) (node_memory_MemTotal_bytes{${S}}))`)], {
      w: 4,
      h: 4,
      unit: 'percent',
      thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 75 }, { color: 'red', value: 90 }],
      description: '1 - MemAvailable / MemTotal per host.',
    }),
    stat('Root FS Used %', [T(`100 * (1 - max by (instance) (node_filesystem_avail_bytes{${S}, mountpoint="/", ${FS_EXCL}}) / max by (instance) (node_filesystem_size_bytes{${S}, mountpoint="/", ${FS_EXCL}}))`)], {
      w: 4,
      h: 4,
      unit: 'percent',
      thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 75 }, { color: 'red', value: 85 }],
      description: 'Used % of the "/" filesystem per host.',
    }),
    stat('Load Average per Core (1m)', [T(`node_load1{${S}} / on(instance) count by (instance) (node_cpu_seconds_total{${S}, mode="idle"})`)], {
      w: 4,
      h: 4,
      decimals: 2,
      thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 1 }, { color: 'red', value: 2 }],
      description: 'load1 normalised by CPU core count. Above 1 means runnable tasks are waiting.',
    }),
    stat('Failed systemd Units', [T(`count(node_systemd_unit_state{${S}, state="failed"} == 1)`)], {
      w: 4,
      h: 4,
      thresholds: [{ color: 'green', value: null }, { color: 'red', value: 1 }],
      description: 'Number of systemd units in failed state (requires the systemd collector).',
    }),

    row('CPU'),

    ts(
      'CPU Usage % by Mode (avg across hosts)',
      [T(`avg by (mode) (rate(node_cpu_seconds_total{${S}, mode!="idle"}[$__rate_interval])) * 100`, '{{mode}}')],
      {
        stack: true,
        unit: 'percent',
        max: 100,
        description: 'Stacked per-mode CPU time as % of one CPU, averaged over all selected cores and hosts.',
      }
    ),
    ts(
      'CPU Busy % by Host',
      [T(`100 - (avg by (instance) (rate(node_cpu_seconds_total{${S}, mode="idle"}[$__rate_interval])) * 100)`, '{{instance}}')],
      {
        unit: 'percent',
        min: 0,
        max: 100,
        thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 70 }, { color: 'red', value: 90 }],
        description: 'Busy % per host; add a threshold at 70/90 to spot saturation.',
      }
    ),
    ts(
      'Load Average (1m / 5m / 15m)',
      [
        T(`node_load1{${S}}`, '{{instance}} load1'),
        T(`node_load5{${S}}`, '{{instance}} load5'),
        T(`node_load15{${S}}`, '{{instance}} load15'),
      ],
      { description: 'Run-queue length averaged over 1, 5 and 15 minutes per host.' }
    ),
    ts(
      'Pressure Stall (PSI) – % time some tasks stalled',
      [
        T(`rate(node_pressure_cpu_waiting_seconds_total{${S}}[$__rate_interval]) * 100`, '{{instance}} cpu'),
        T(`rate(node_pressure_memory_waiting_seconds_total{${S}}[$__rate_interval]) * 100`, '{{instance}} memory'),
        T(`rate(node_pressure_io_waiting_seconds_total{${S}}[$__rate_interval]) * 100`, '{{instance}} io'),
      ],
      {
        unit: 'percent',
        description: 'Linux PSI: share of wall-clock time at least one task was stalled on CPU / memory / IO. Requires kernel 4.20+ and node_exporter 1.2+.',
      }
    ),
    ts(
      'CPU iowait / steal / system % by Host',
      [
        T(`avg by (instance) (rate(node_cpu_seconds_total{${S}, mode="iowait"}[$__rate_interval])) * 100`, '{{instance}} iowait'),
        T(`avg by (instance) (rate(node_cpu_seconds_total{${S}, mode="steal"}[$__rate_interval])) * 100`, '{{instance}} steal'),
        T(`avg by (instance) (rate(node_cpu_seconds_total{${S}, mode="system"}[$__rate_interval])) * 100`, '{{instance}} system'),
      ],
      { unit: 'percent', description: 'High steal = noisy hypervisor neighbour; high iowait = storage bottleneck.' }
    ),
    ts(
      'Context Switches & Interrupts per Second',
      [
        T(`rate(node_context_switches_total{${S}}[$__rate_interval])`, '{{instance}} context switches/s'),
        T(`rate(node_intr_total{${S}}[$__rate_interval])`, '{{instance}} interrupts/s'),
      ],
      { description: 'Scheduler churn and hardware interrupt load per host.' }
    ),

    row('Memory'),

    ts(
      'Memory Breakdown (stacked)',
      [
        T(`node_memory_MemTotal_bytes{${S}} - node_memory_MemFree_bytes{${S}} - node_memory_Buffers_bytes{${S}} - node_memory_Cached_bytes{${S}} - node_memory_SReclaimable_bytes{${S}}`, '{{instance}} used'),
        T(`node_memory_Buffers_bytes{${S}} + node_memory_Cached_bytes{${S}} + node_memory_SReclaimable_bytes{${S}}`, '{{instance}} buffers/cache'),
        T(`node_memory_MemFree_bytes{${S}}`, '{{instance}} free'),
      ],
      { stack: true, unit: 'bytes', description: 'Classic /proc/meminfo split: Used, Buffers+Cache (reclaimable), Free.' }
    ),
    ts(
      'Memory Used % & Swap Used %',
      [
        T(`100 * (1 - node_memory_MemAvailable_bytes{${S}} / node_memory_MemTotal_bytes{${S}})`, '{{instance}} used %'),
        T(`100 * (1 - node_memory_SwapFree_bytes{${S}} / node_memory_SwapTotal_bytes{${S}})`, '{{instance}} swap %'),
      ],
      {
        unit: 'percent',
        min: 0,
        max: 100,
        thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 75 }, { color: 'red', value: 90 }],
        description: 'Available-based memory utilisation and swap usage. Swap shows no data on hosts without swap.',
      }
    ),
    ts(
      'Memory Details (dirty / writeback / shmem / slab)',
      [
        T(`node_memory_Dirty_bytes{${S}}`, '{{instance}} dirty'),
        T(`node_memory_Writeback_bytes{${S}}`, '{{instance}} writeback'),
        T(`node_memory_Shmem_bytes{${S}}`, '{{instance}} shmem'),
        T(`node_memory_Slab_bytes{${S}}`, '{{instance}} slab'),
      ],
      { unit: 'bytes', description: 'Writeback pressure, tmpfs/shm usage and kernel slab cache per host.' }
    ),
    stat('OOM Kills (selected range)', [T(`sum(increase(node_vmstat_oom_kill{${S}}[$__range]))`)], {
      w: 6,
      h: 8,
      thresholds: [{ color: 'green', value: null }, { color: 'red', value: 1 }],
      description: 'Total OOM kill events over the dashboard time range (from /proc/vmstat).',
    }),
    stat('Swap Used % (all hosts)', [T(`100 * (1 - sum(node_memory_SwapFree_bytes{${S}}) / sum(node_memory_SwapTotal_bytes{${S}}))`)], {
      w: 6,
      h: 8,
      unit: 'percent',
      thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 30 }, { color: 'red', value: 70 }],
      description: 'Aggregate swap utilisation across the selected hosts.',
    }),

    row('Disk & Filesystem'),

    bar(
      'Filesystem Used % by Mountpoint',
      [INSTANT(`100 * (1 - max by (instance, mountpoint) (node_filesystem_avail_bytes{${S}, ${FS_EXCL}}) / max by (instance, mountpoint) (node_filesystem_size_bytes{${S}, ${FS_EXCL}}))`, '{{instance}} {{mountpoint}}')],
      {
        unit: 'percent',
        min: 0,
        max: 100,
        thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 75 }, { color: 'red', value: 85 }],
        description: 'Instant used % for every real filesystem (pseudo filesystems excluded).',
      }
    ),
    ts(
      'Filesystem Free Space',
      [T(`node_filesystem_avail_bytes{${S}, ${FS_EXCL}}`, '{{instance}} {{mountpoint}}')],
      { unit: 'bytes', description: 'Available bytes per filesystem (excludes tmpfs/overlay/squashfs/ramfs).' }
    ),
    ts(
      'Disk I/O Throughput by Device',
      [
        T(`rate(node_disk_read_bytes_total{${S}, ${DISK}}[$__rate_interval])`, '{{instance}} {{device}} read'),
        T(`rate(node_disk_written_bytes_total{${S}, ${DISK}}[$__rate_interval])`, '{{instance}} {{device}} write'),
      ],
      { unit: 'Bps', description: 'Bytes read / written per second per block device.' }
    ),
    ts(
      'Disk IOPS by Device',
      [
        T(`rate(node_disk_reads_completed_total{${S}, ${DISK}}[$__rate_interval])`, '{{instance}} {{device}} read'),
        T(`rate(node_disk_writes_completed_total{${S}, ${DISK}}[$__rate_interval])`, '{{instance}} {{device}} write'),
      ],
      { unit: 'ops', description: 'Completed read / write operations per second per block device.' }
    ),
    ts(
      'Disk Utilization % by Device',
      [T(`rate(node_disk_io_time_seconds_total{${S}, ${DISK}}[$__rate_interval]) * 100`, '{{instance}} {{device}}')],
      {
        unit: 'percent',
        max: 100,
        thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 70 }, { color: 'red', value: 90 }],
        description: 'Share of time the device had IO in flight (util). Near 100% = saturated disk.',
      }
    ),
    ts(
      'Disk Latency by Device',
      [
        T(`1000 * rate(node_disk_read_time_seconds_total{${S}, ${DISK}}[$__rate_interval]) / rate(node_disk_reads_completed_total{${S}, ${DISK}}[$__rate_interval]) > 0`, '{{instance}} {{device}} read'),
        T(`1000 * rate(node_disk_write_time_seconds_total{${S}, ${DISK}}[$__rate_interval]) / rate(node_disk_writes_completed_total{${S}, ${DISK}}[$__rate_interval]) > 0`, '{{instance}} {{device}} write'),
      ],
      { unit: 'ms', description: 'Average per-operation latency. Series drop out when a device is idle (0 ops).' }
    ),
    ts(
      'Predictive Disk Fill – free space in 24h (negative = will fill)',
      [T(`predict_linear(node_filesystem_avail_bytes{${S}, mountpoint="/", ${FS_EXCL}}[6h], 86400)`, '{{instance}} {{mountpoint}}')],
      {
        unit: 'bytes',
        thresholds: [{ color: 'green', value: null }, { color: 'red', value: 0 }],
        description: 'Linear extrapolation of root filesystem free bytes 24h from now based on the last 6h of data. Values below zero will fill up.',
      }
    ),
    ts(
      'Inodes Used % by Mountpoint',
      [T(`100 * (1 - max by (instance, mountpoint) (node_filesystem_files_free{${S}, ${FS_EXCL}}) / max by (instance, mountpoint) (node_filesystem_files{${S}, ${FS_EXCL}}))`, '{{instance}} {{mountpoint}}')],
      {
        unit: 'percent',
        max: 100,
        thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 75 }, { color: 'red', value: 90 }],
        description: 'Inode exhaustion fills a disk just like byte exhaustion (many small files, logs, mail queues).',
      }
    ),

    row('Network'),

    ts(
      'Network Throughput by Interface',
      [
        T(`rate(node_network_receive_bytes_total{${S}, ${NETDEV}}[$__rate_interval])`, '{{instance}} {{device}} receive'),
        T(`rate(node_network_transmit_bytes_total{${S}, ${NETDEV}}[$__rate_interval])`, '{{instance}} {{device}} transmit'),
      ],
      { unit: 'Bps', description: 'Receive / transmit bytes per second, virtual and loopback interfaces filtered out.' }
    ),
    ts(
      'Network Packets per Second by Interface',
      [
        T(`rate(node_network_receive_packets_total{${S}, ${NETDEV}}[$__rate_interval])`, '{{instance}} {{device}} rx pkt/s'),
        T(`rate(node_network_transmit_packets_total{${S}, ${NETDEV}}[$__rate_interval])`, '{{instance}} {{device}} tx pkt/s'),
      ],
      { unit: 'pps', description: 'Packet rate per interface.' }
    ),
    ts(
      'Network Errors & Drops per Second',
      [
        T(`rate(node_network_receive_errs_total{${S}}[$__rate_interval])`, '{{instance}} {{device}} rx err/s'),
        T(`rate(node_network_transmit_errs_total{${S}}[$__rate_interval])`, '{{instance}} {{device}} tx err/s'),
        T(`rate(node_network_receive_drop_total{${S}}[$__rate_interval])`, '{{instance}} {{device}} rx drop/s'),
        T(`rate(node_network_transmit_drop_total{${S}}[$__rate_interval])`, '{{instance}} {{device}} tx drop/s'),
      ],
      { description: 'Interface-level errors and drops (errors = transmit/receive failures, drops = kernel queue overflow).' }
    ),
    ts(
      'TCP Established Connections',
      [T(`node_netstat_Tcp_CurrEstab{${S}}`, '{{instance}}')],
      { description: 'Current number of TCP connections in ESTABLISHED state.' }
    ),
    ts(
      'Socket Usage (TCP time-wait / allocated / total)',
      [
        T(`node_sockstat_TCP_tw{${S}}`, '{{instance}} TCP time-wait'),
        T(`node_sockstat_TCP_alloc{${S}}`, '{{instance}} TCP allocated'),
        T(`node_sockstat_sockets_used{${S}}`, '{{instance}} sockets used'),
      ],
      { w: 8, h: 8, description: 'Socket table pressure. A growing time-wait count can exhaust ephemeral ports.' }
    ),
    ts(
      'Conntrack Entries & Limit',
      [
        T(`node_nf_conntrack_entries{${S}}`, '{{instance}} entries'),
        T(`node_nf_conntrack_entries_limit{${S}}`, '{{instance}} limit'),
      ],
      { w: 8, h: 8, description: 'nf_conntrack table usage; entries close to limit causes packet drops. No data when conntrack is not loaded.' }
    ),
    ts(
      'Softnet (dropped / squeezed / processed)',
      [
        T(`rate(node_softnet_dropped_total{${S}}[$__rate_interval])`, '{{instance}} cpu{{cpu}} dropped/s'),
        T(`rate(node_softnet_times_squeezed_total{${S}}[$__rate_interval])`, '{{instance}} cpu{{cpu}} squeezed/s'),
        T(`rate(node_softnet_processed_total{${S}}[$__rate_interval])`, '{{instance}} cpu{{cpu}} processed/s'),
      ],
      { w: 8, h: 8, description: 'Per-CPU network stack backlog. Dropped or squeezed packets mean the backlog exceeded netdev_max_backlog.' }
    ),

    row('System'),

    ts(
      'Open File Descriptors %',
      [T(`100 * node_filefd_allocated{${S}} / node_filefd_maximum{${S}}`, '{{instance}}')],
      {
        w: 8,
        h: 8,
        unit: 'percent',
        max: 100,
        thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 70 }, { color: 'red', value: 90 }],
        description: 'Allocated file handles relative to fs.file-max.',
      }
    ),
    ts(
      'Processes Running / Blocked',
      [
        T(`node_procs_running{${S}}`, '{{instance}} running'),
        T(`node_procs_blocked{${S}}`, '{{instance}} blocked'),
      ],
      { w: 8, h: 8, description: 'Processes in R (running) and D (uninterruptible sleep, usually IO wait) state.' }
    ),
    ts(
      'Clock Offset (seconds)',
      [T(`node_timex_offset_seconds{${S}}`, '{{instance}}')],
      { w: 8, h: 8, unit: 's', description: 'NTP clock offset from node_exporter timex collector. Large offsets break TLS and log correlation.' }
    ),
    ts(
      'Temperatures (°C)',
      [
        T(`node_hwmon_temp_celsius{${S}}`, '{{instance}} {{chip}}'),
        T(`node_thermal_zone_temp{${S}}`, '{{instance}} {{type}}'),
      ],
      { unit: 'celsius', description: 'CPU / board temperatures from hwmon and thermal_zone collectors (whichever is available).' }
    ),
    ts(
      'Failed systemd Units',
      [T(`node_systemd_unit_state{${S}, state="failed"} == 1`, '{{instance}} {{name}}')],
      { description: 'Any unit currently in failed state. Series disappear automatically when the unit recovers.' }
    ),
    table(
      'Host Inventory',
      [T(`node_uname_info{${S}}`, 'info')],
      { h: 8, description: 'Kernel / nodename / architecture inventory for the selected hosts (instant snapshot).' }
    ),
    ts(
      'Uptime (days) by Host',
      [T(`(time() - node_boot_time_seconds{${S}}) / 86400`, '{{instance}}')],
      { unit: 'd', description: 'Days since last boot per host. A drop to near zero means the host rebooted.' }
    ),
  ],
};
