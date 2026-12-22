import { row, text, ts, stat, tvar, mkInput } from '../../lib.mjs';

export const INFLUX_INPUT = mkInput('DS_INFLUXDB', 'InfluxDB', 'influxdb', 'InfluxDB');
export const INFLUX_DS = { type: 'influxdb', uid: '${DS_INFLUXDB}' };

// Flux target — Grafana interpolates v.timeRangeStart/Stop, v.windowPeriod, v.defaultBucket, v.organization.
const flux = (query) => ({ query, resultFormat: 'time_series' });

const range = `from(bucket: v.defaultBucket)
  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)
  |> filter(fn: (r) => r.host =~ /^${'${host:regex}'}$/)`;

const cpuUsage = `${range}
  |> filter(fn: (r) => r._measurement == "cpu" and r._field == "usage_idle")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> map(fn: (r) => ({ r with _value: 100.0 - r._value }))
  |> yield(name: "cpu_usage")`;

const memUsed = `${range}
  |> filter(fn: (r) => r._measurement == "mem" and r._field == "used_percent")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> yield(name: "mem_used")`;

const diskUsed = `${range}
  |> filter(fn: (r) => r._measurement == "disk" and r._field == "used_percent")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> yield(name: "disk_used")`;

const netRate = (field) => `${range}
  |> filter(fn: (r) => r._measurement == "net" and r._field == "${field}" and r.interface != "lo")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> derivative(unit: 1s, nonNegative: true)
  |> yield(name: "net_${field}_rate")`;

const load1 = `${range}
  |> filter(fn: (r) => r._measurement == "system" and r._field == "load1")
  |> aggregateWindow(every: v.windowPeriod, fn: mean, createEmpty: false)
  |> yield(name: "load1")`;

// Collapse the latest value of every series into one number (Stat panels).
const pooled = (q, fn = 'mean') => `${q}
  |> last()
  |> group()
  |> ${fn}()
  |> keep(columns: ["_value"])`;

export default {
  group: 'influxdb',
  slug: 'telegraf-overview',
  uid: 'reusable-influxdb-telegraf-overview',
  title: 'Host Metrics Overview (InfluxDB / Telegraf)',
  description:
    'InfluxDB dashboard using Flux over standard Telegraf measurements (cpu, mem, disk, net, system): pooled average CPU/memory, max disk usage, and time series for CPU, memory, disk, network throughput and load. Filter hosts with the $host variable.',
  tags: ['influxdb', 'flux', 'telegraf', 'reusable', 'overview'],
  inputs: [INFLUX_INPUT],
  ds: INFLUX_DS,
  refresh: '30s',
  time: { from: 'now-6h', to: 'now' },
  variables: [
    tvar('host', 'Host regex', '.*', {}),
  ],
  panels: [
    row('Host Summary (latest values across selected hosts)'),

    stat('Avg CPU Usage', [flux(pooled(cpuUsage, 'mean'))], {
      unit: 'percent',
      w: 8,
      h: 6,
      description: 'Mean of the latest per-host CPU usage values (100 - usage_idle), across all hosts matching $host. Flux: last() |> group() |> mean().',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 70 },
        { color: 'red', value: 90 },
      ],
    }),
    stat('Avg Memory Used', [flux(pooled(memUsed, 'mean'))], {
      unit: 'percent',
      w: 8,
      h: 6,
      description: 'Mean of the latest mem.used_percent per host.',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 80 },
        { color: 'red', value: 90 },
      ],
    }),
    stat('Max Disk Used', [flux(pooled(diskUsed, 'max'))], {
      unit: 'percent',
      w: 8,
      h: 6,
      description: 'Highest disk.used_percent across every host/path/device series — the fullest filesystem in the selected hosts.',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 75 },
        { color: 'red', value: 90 },
      ],
    }),

    row('Time Series'),

    ts('CPU Usage % by Host', [flux(cpuUsage)], {
      unit: 'percent',
      w: 12,
      h: 9,
      description: 'CPU utilization per host: cpu.usage_idle averaged per window, inverted to usage (100 - idle). One line per host (and CPU tag if present).',
    }),
    ts('Memory Used % by Host', [flux(memUsed)], {
      unit: 'percent',
      w: 12,
      h: 9,
      description: 'mem.used_percent per host over time (Telegraf mem input).',
    }),
    ts('Disk Used % by Path', [flux(diskUsed)], {
      unit: 'percent',
      max: 100,
      w: 12,
      h: 9,
      description: 'disk.used_percent per path/device (Telegraf disk input). Watch for series crossing the 80-90% band.',
    }),
    ts('Network Received (bytes/s)', [flux(netRate('bytes_recv'))], {
      unit: 'Bps',
      w: 12,
      h: 9,
      description: 'Inbound throughput per host/interface: net.bytes_recv derivative (bytes per second, non-negative). Loopback interface is excluded.',
    }),
    ts('Network Sent (bytes/s)', [flux(netRate('bytes_sent'))], {
      unit: 'Bps',
      w: 12,
      h: 9,
      description: 'Outbound throughput per host/interface: net.bytes_sent derivative. Loopback interface excluded.',
    }),
    ts('System Load (1m) by Host', [flux(load1)], {
      unit: 'short',
      w: 12,
      h: 9,
      description: 'system.load1 per host — compare with the CPU count of the host to judge saturation.',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 4 },
        { color: 'red', value: 8 },
      ],
    }),

    row('About this dashboard'),

    text(
      'Setup notes',
      [
        '## InfluxDB (Flux) dashboard notes',
        '',
        '- **Data expected**: Telegraf default metrics in the data source default bucket — measurements `cpu` (`usage_idle`), `mem` (`used_percent`), `disk` (`used_percent`), `net` (`bytes_recv`, `bytes_sent`, tag `interface`), `system` (`load1`). Every query also filters `r.host =~ /^$host$/` — Telegraf adds the `host` tag by default.',
        '- **Flux macros**: `v.timeRangeStart`, `v.timeRangeStop`, `v.windowPeriod`, `v.defaultBucket`, `v.organization` are interpolated by Grafana before the query is sent (InfluxDB 2.x / v1.8 with Flux).',
        '- **`$host` variable**: textbox with a regex — `.*` (all hosts), `web-01`, or `web-.*`. It is interpolated with the `:regex` format inside the Flux regex literal.',
        '- **Different bucket or measurement names**: set the bucket on the data source (`defaultBucket`), or edit the `filter` lines in `tools/boards/influxdb/telegraf-overview.mjs`.',
        '- **InfluxQL mode**: if your data source uses InfluxQL instead of Flux (InfluxDB 1.x), see `influxdb/influxdb-query-library.md` §4 for equivalent `$timeFilter` / `GROUP BY time($__interval)` queries.',
      ].join('\n'),
      { w: 24, h: 8 },
    ),
  ],
};
