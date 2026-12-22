import { T, INSTANT, TABLE, row, ts, stat, bar, table, qvar } from '../../lib.mjs';

const JI = 'job=~"$job", instance=~"$instance"';
const NP = `${JI}, namespace=~"$namespace", pod=~"$pod"`;
const C = `${NP}, container=~"$container", container!="", container!="POD", image!=""`;
const NET = `${NP}, interface!~"lo"`;

export default {
  group: 'prometheus',
  slug: 'containers',
  uid: 'reusable-containers',
  title: 'Containers (cAdvisor / Docker)',
  description:
    'CPU, throttling, memory, limit headroom, network, filesystem and restarts for Docker and Kubernetes containers. Scoped by Job, Instance, Namespace, Pod and Container dropdowns; namespace/pod filters are harmless on plain Docker (labels are simply empty).',
  tags: ['prometheus', 'reusable', 'cadvisor', 'containers', 'docker'],
  refresh: '30s',
  time: { from: 'now-6h', to: 'now' },
  variables: [
    qvar('job', 'Job', 'label_values(container_cpu_usage_seconds_total, job)'),
    qvar('instance', 'Instance', 'label_values(container_cpu_usage_seconds_total{job=~"$job"}, instance)'),
    qvar('namespace', 'Namespace', 'label_values(container_cpu_usage_seconds_total{job=~"$job", instance=~"$instance"}, namespace)'),
    qvar('pod', 'Pod', 'label_values(container_memory_working_set_bytes{job=~"$job", instance=~"$instance", namespace=~"$namespace", container!=""}, pod)'),
    qvar('container', 'Container', 'label_values(container_memory_working_set_bytes{job=~"$job", instance=~"$instance", namespace=~"$namespace", pod=~"$pod", container!="", container!="POD"}, container)'),
  ],
  panels: [
    row('Container Summary'),

    stat('Containers (filtered)', [T(`count(container_memory_working_set_bytes{${C}})`)], {
      w: 4,
      h: 4,
      description: 'Number of containers matching the current filters (excludes pause/POD sandboxes and empty cgroups).',
    }),
    stat('CPU Used (cores)', [T(`sum(rate(container_cpu_usage_seconds_total{${C}}[$__rate_interval]))`)], {
      w: 4,
      h: 4,
      decimals: 3,
      description: 'Sum of CPU cores currently consumed by the filtered containers.',
    }),
    stat('Memory Working Set', [T(`sum(container_memory_working_set_bytes{${C}})`)], {
      w: 4,
      h: 4,
      unit: 'bytes',
      description: 'Sum of working set (memory that cannot be reclaimed) across filtered containers.',
    }),
    stat('OOM Events (selected range)', [T(`sum(increase(container_oom_events_total{${C}}[$__range]))`)], {
      w: 4,
      h: 4,
      thresholds: [{ color: 'green', value: null }, { color: 'red', value: 1 }],
      description: 'Container OOM kill events in the dashboard time range (recent cAdvisor versions).',
    }),
    stat('CPU Throttled %', [T(`100 * sum(rate(container_cpu_cfs_throttled_periods_total{${C}}[$__rate_interval])) / sum(rate(container_cpu_cfs_periods_total{${C}}[$__rate_interval]))`)], {
      w: 4,
      h: 4,
      unit: 'percent',
      thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 10 }, { color: 'red', value: 25 }],
      description: 'Share of CFS periods throttled across filtered containers. High values = CPU limit too tight.',
    }),
    stat('Containers near Memory Limit (>= 90%)', [T(`count((sum by (namespace, pod, container) (container_memory_working_set_bytes{${C}}) / (sum by (namespace, pod, container) (container_spec_memory_limit_bytes{${C}}) > 0)) > 0.9)`)], {
      w: 4,
      h: 4,
      thresholds: [{ color: 'green', value: null }, { color: 'red', value: 1 }],
      description: 'Containers whose working set is above 90% of their memory limit. Containers without a limit are ignored.',
    }),

    row('CPU'),

    ts(
      'CPU Usage (cores) by Container',
      [T(`sum by (namespace, pod, container) (rate(container_cpu_usage_seconds_total{${C}}[$__rate_interval]))`, '{{namespace}}/{{pod}}/{{container}}')],
      { description: 'CPU cores consumed per container over time.' }
    ),
    ts(
      'Top 15 Containers by CPU (cores)',
      [T(`topk(15, sum by (namespace, pod, container) (rate(container_cpu_usage_seconds_total{${C}}[$__rate_interval])))`, '{{namespace}}/{{pod}}/{{container}}')],
      { description: 'Only the 15 heaviest containers, keeps the chart readable on large clusters.' }
    ),
    ts(
      'CPU Usage vs Limit %',
      [T(`100 * sum by (namespace, pod, container) (rate(container_cpu_usage_seconds_total{${C}}[$__rate_interval])) / (sum by (namespace, pod, container) (container_spec_cpu_quota{${C}}) / sum by (namespace, pod, container) (container_spec_cpu_period{${C}}))`, '{{namespace}}/{{pod}}/{{container}}')],
      {
        unit: 'percent',
        thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 80 }, { color: 'red', value: 100 }],
        description: 'Usage as % of the CPU limit (quota/period). Containers without a limit are omitted.',
      }
    ),
    ts(
      'CPU Throttling % by Container',
      [T(`100 * sum by (namespace, pod, container) (rate(container_cpu_cfs_throttled_periods_total{${C}}[$__rate_interval])) / sum by (namespace, pod, container) (rate(container_cpu_cfs_periods_total{${C}}[$__rate_interval]))`, '{{namespace}}/{{pod}}/{{container}}')],
      {
        unit: 'percent',
        max: 100,
        thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 10 }, { color: 'red', value: 25 }],
        description: 'Throttled CFS periods / total CFS periods per container.',
      }
    ),
    ts(
      'CPU Usage (cores) by Instance / Node',
      [T(`sum by (instance) (rate(container_cpu_usage_seconds_total{${C}}[$__rate_interval]))`, '{{instance}}')],
      { description: 'How filtered container CPU is spread over scraped instances (nodes).' }
    ),
    ts(
      'CPU Throttled Seconds per Second by Container',
      [T(`sum by (namespace, pod, container) (rate(container_cpu_cfs_throttled_seconds_total{${C}}[$__rate_interval]))`, '{{namespace}}/{{pod}}/{{container}}')],
      {
        unit: 's',
        description: 'Wall-clock seconds lost to throttling per second (0..1).',
      }
    ),

    row('Memory'),

    ts(
      'Memory Working Set by Container',
      [T(`sum by (namespace, pod, container) (container_memory_working_set_bytes{${C}})`, '{{namespace}}/{{pod}}/{{container}}')],
      { unit: 'bytes', description: 'Working set = usage minus inactive file cache; what the OOM killer uses.' }
    ),
    ts(
      'Top 15 Containers by Memory',
      [T(`topk(15, sum by (namespace, pod, container) (container_memory_working_set_bytes{${C}}))`, '{{namespace}}/{{pod}}/{{container}}')],
      { unit: 'bytes', description: '15 largest working sets.' }
    ),
    ts(
      'Memory Working Set vs Limit %',
      [T(`100 * sum by (namespace, pod, container) (container_memory_working_set_bytes{${C}}) / (sum by (namespace, pod, container) (container_spec_memory_limit_bytes{${C}}) > 0)`, '{{namespace}}/{{pod}}/{{container}}')],
      {
        unit: 'percent',
        thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 80 }, { color: 'red', value: 90 }],
        description: 'Working set as % of memory limit. Containers with unlimited memory are omitted.',
      }
    ),
    ts(
      'Memory Breakdown: RSS vs Cache',
      [
        T(`sum by (namespace, pod, container) (container_memory_rss{${C}})`, '{{namespace}}/{{pod}}/{{container}} rss'),
        T(`sum by (namespace, pod, container) (container_memory_cache{${C}})`, '{{namespace}}/{{pod}}/{{container}} cache'),
      ],
      { unit: 'bytes', description: 'Anonymous resident memory vs page cache attributed to the container.' }
    ),
    ts(
      'Swap Usage by Container',
      [T(`sum by (namespace, pod, container) (container_memory_swap{${C}})`, '{{namespace}}/{{pod}}/{{container}}')],
      { unit: 'bytes', description: 'Per-container swap usage (when swap accounting is enabled).' }
    ),
    ts(
      'Major Page Faults per Second',
      [T(`sum by (namespace, pod, container) (rate(container_memory_failures_total{${C}, scope="hierarchy", failure_type="pgmajfault"}[$__rate_interval]))`, '{{namespace}}/{{pod}}/{{container}}')],
      { description: 'Major faults force disk IO; sustained spikes indicate memory pressure inside the container.' }
    ),

    row('Network'),

    ts(
      'Network Received (bytes/s)',
      [T(`sum by (namespace, pod) (rate(container_network_receive_bytes_total{${NET}}[$__rate_interval]))`, '{{namespace}}/{{pod}}')],
      { unit: 'Bps', description: 'Pod-level receive throughput (network metrics carry no container label).' }
    ),
    ts(
      'Network Transmitted (bytes/s)',
      [T(`sum by (namespace, pod) (rate(container_network_transmit_bytes_total{${NET}}[$__rate_interval]))`, '{{namespace}}/{{pod}}')],
      { unit: 'Bps', description: 'Pod-level transmit throughput.' }
    ),
    ts(
      'Network Packets per Second',
      [
        T(`sum by (namespace, pod) (rate(container_network_receive_packets_total{${NET}}[$__rate_interval]))`, '{{namespace}}/{{pod}} rx'),
        T(`sum by (namespace, pod) (rate(container_network_transmit_packets_total{${NET}}[$__rate_interval]))`, '{{namespace}}/{{pod}} tx'),
      ],
      { unit: 'pps', description: 'Pod-level packet rate.' }
    ),
    ts(
      'Network Errors & Drops per Second',
      [
        T(`sum by (namespace, pod) (rate(container_network_receive_errors_total{${NET}}[$__rate_interval]))`, '{{namespace}}/{{pod}} rx err/s'),
        T(`sum by (namespace, pod) (rate(container_network_transmit_errors_total{${NET}}[$__rate_interval]))`, '{{namespace}}/{{pod}} tx err/s'),
        T(`sum by (namespace, pod) (rate(container_network_receive_packets_dropped_total{${NET}}[$__rate_interval]))`, '{{namespace}}/{{pod}} rx drop/s'),
        T(`sum by (namespace, pod) (rate(container_network_transmit_packets_dropped_total{${NET}}[$__rate_interval]))`, '{{namespace}}/{{pod}} tx drop/s'),
      ],
      { description: 'Pod network errors and dropped packets.' }
    ),

    row('Filesystem & Lifecycle'),

    ts(
      'Filesystem Usage by Container',
      [T(`sum by (namespace, pod, container, device) (container_fs_usage_bytes{${C}})`, '{{namespace}}/{{pod}}/{{container}} {{device}}')],
      { unit: 'bytes', description: 'Container writable-layer usage per device. Not emitted by all cAdvisor builds (containerd/cgroup v2 often skips it).' }
    ),
    ts(
      'Filesystem I/O (bytes/s) by Container',
      [
        T(`sum by (namespace, pod, container) (rate(container_fs_reads_bytes_total{${C}}[$__rate_interval]))`, '{{namespace}}/{{pod}}/{{container}} read'),
        T(`sum by (namespace, pod, container) (rate(container_fs_writes_bytes_total{${C}}[$__rate_interval]))`, '{{namespace}}/{{pod}}/{{container}} write'),
      ],
      { unit: 'Bps', description: 'Block IO attributed to each container (may be empty on newer containerd/cgroup v2 scrapes).' }
    ),
    table(
      'Restarts in Selected Range (Kubernetes)',
      [TABLE(`topk(10, sum by (namespace, pod, container) (increase(kube_pod_container_status_restarts_total{namespace=~"$namespace", pod=~"$pod", container=~"$container"}[$__range])))`, 'restarts')],
      { unit: 'short', description: 'Top restarting containers over the dashboard time range. Requires kube-state-metrics; empty on plain Docker.' }
    ),
    ts(
      'Threads by Container',
      [T(`sum by (namespace, pod, container) (container_threads{${C}})`, '{{namespace}}/{{pod}}/{{container}}')],
      { description: 'Thread count per container (requires a cAdvisor build exposing container_threads).' }
    ),
  ],
};
