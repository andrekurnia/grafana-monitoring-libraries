import { row, text, ts, stat } from '../../lib.mjs';
import { mkInput } from '../../lib.mjs';

export const GCP_INPUT = mkInput('DS_GCP', 'Google Cloud Monitoring', 'stackdriver', 'Google Cloud Monitoring');
export const GCP_DS = { type: 'stackdriver', uid: '${DS_GCP}' };

// Google Cloud Monitoring PromQL target. Metric names in PromQL are rewritten:
//   "compute.googleapis.com/instance/cpu/utilization" -> "compute_googleapis_com:instance_cpu_utilization"
//   (dots in the service domain -> "_", "/" in the metric -> "_", ":" between domain and metric).
const gcp = (expr, step = '') => ({
  queryType: 'promQL',
  promQLQuery: { expr, projectName: '$project', step },
});

export default {
  group: 'google-cloud-monitoring',
  slug: 'gcp-compute-overview',
  uid: 'reusable-gcp-compute-overview',
  title: 'GCP Compute, Cloud SQL & Pub/Sub Overview (Google Cloud Monitoring)',
  description:
    'Google Cloud Monitoring (stackdriver) dashboard using PromQL targets: GCE CPU utilization, Ops Agent memory/disk %, GKE container CPU and memory request utilization, Cloud SQL CPU/memory/disk utilization and Pub/Sub undelivered messages. Uses $project and $instance textbox variables.',
  tags: ['gcp', 'google-cloud', 'stackdriver', 'promql', 'gce', 'gke', 'cloud-sql', 'pubsub', 'reusable', 'overview'],
  inputs: [GCP_INPUT],
  ds: GCP_DS,
  refresh: '1m',
  time: { from: 'now-6h', to: 'now' },
  variables: [
    {
      name: 'project',
      label: 'GCP project ID',
      type: 'textbox',
      query: '',
      options: [{ selected: true, text: '', value: '' }],
      current: { selected: true, text: '', value: '' },
      multi: false,
      includeAll: false,
      hide: 0,
      skipUrlSync: false,
      description: 'Leave empty to use the data source default project; otherwise the numeric or string project ID.',
    },
    {
      name: 'instance',
      label: 'Instance name regex',
      type: 'textbox',
      query: '.*',
      options: [{ selected: true, text: '.*', value: '.*' }],
      current: { selected: true, text: '.*', value: '.*' },
      multi: false,
      includeAll: false,
      hide: 0,
      skipUrlSync: false,
    },
  ],
  panels: [
    row('GCE Compute (compute.googleapis.com/instance/cpu/utilization)'),

    stat('Avg VM CPU Utilization', [
      gcp('avg(compute_googleapis_com:instance_cpu_utilization{instance_name=~"$instance"}) * 100'),
    ], {
      unit: 'percent',
      w: 8,
      h: 6,
      description: 'Average CPU utilization across GCE instances matching $instance. The underlying metric is a 0–1 fraction (ALIGN_MEAN over 60s), so * 100 converts it to percent.',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 70 },
        { color: 'red', value: 90 },
      ],
    }),
    stat('VM Instances Reporting', [
      gcp('count(count by (instance_name) (compute_googleapis_com:instance_cpu_utilization{instance_name=~"$instance"}))'),
    ], {
      unit: 'short',
      w: 8,
      h: 6,
      description: 'Number of distinct GCE instances with a CPU utilization series in the range — a coverage check. If this number drops, instances stopped running or the metric filter no longer matches.',
      sparkline: false,
    }),

    row('GCE Compute over Time'),

    ts('VM CPU Utilization by Instance', [
      gcp('avg by (instance_name) (compute_googleapis_com:instance_cpu_utilization{instance_name=~"$instance"}) * 100'),
    ], {
      unit: 'percent',
      min: 0,
      max: 100,
      w: 12,
      h: 9,
      description: 'compute.googleapis.com/instance/cpu/utilization (0–1) grouped by metric label instance_name. One line diverging = a hot VM; all lines rising = shared workload or batch window.',
    }),
    ts('GKE Container Memory Request Utilization by Namespace', [
      gcp('avg by (namespace_name) (kubernetes_io:container_memory_request_utilization)'),
    ], {
      unit: 'percent',
      min: 0,
      max: 100,
      w: 12,
      h: 9,
      description: 'kubernetes.io/container/memory_request_utilization: working set memory as a fraction of requested memory, per namespace. Values above 100% mean requests are too low (pods risk OOMKill / eviction); sustained low values mean wasted reservations.',
    }),

    row('Ops Agent Guest Metrics (agent.googleapis.com — needs the Cloud Monitoring Ops Agent on each VM)'),

    ts('Memory % Used by Instance', [
      gcp('avg by (instance_name) (agent_googleapis_com:memory_percent_used)'),
    ], {
      unit: 'percent',
      min: 0,
      max: 100,
      w: 12,
      h: 9,
      description: 'agent.googleapis.com/memory/percent_used (metric label state="used"), grouped by instance_name. Requires the Ops Agent (or a custom DCR equivalent) on the VM; instances without it show nothing.',
    }),
    ts('Disk % Used by Device', [
      gcp('max by (instance_name, device) (agent_googleapis_com:disk_percent_used{state="used"})'),
    ], {
      unit: 'percent',
      min: 0,
      max: 100,
      w: 12,
      h: 9,
      description: 'agent.googleapis.com/disk/percent_used (state="used"), per instance and device (mount point). Act before 85–90%; everything from the disk, the OS, to the application fails soon after.',
    }),

    row('GKE, Cloud SQL and Pub/Sub'),

    ts('GKE Container CPU Request Utilization by Namespace', [
      gcp('avg by (namespace_name) (kubernetes_io:container_cpu_request_utilization)'),
    ], {
      unit: 'percent',
      min: 0,
      max: 100,
      w: 12,
      h: 9,
      description: 'kubernetes.io/container/cpu/request_utilization: CPU used as a fraction of requested CPU, per namespace. Values above 100% mean containers are throttled or the limit is too low; far below ~30% means over-provisioned requests. GKE system metrics are available automatically.',
    }),
    ts('Cloud SQL CPU Utilization by Instance', [
      gcp('avg by (database_id) (cloudsql_googleapis_com:database_cpu_utilization) * 100'),
    ], {
      unit: 'percent',
      min: 0,
      max: 100,
      w: 12,
      h: 9,
      description: 'cloudsql.googleapis.com/database/cpu/utilization (0–1 fraction, * 100 = percent) per Cloud SQL instance (label database_id). Sustained > 80% usually means an undersized tier or a missing index.',
    }),
    ts('Cloud SQL Memory Utilization by Instance', [
      gcp('avg by (database_id) (cloudsql_googleapis_com:database_memory_utilization) * 100'),
    ], {
      unit: 'percent',
      min: 0,
      max: 100,
      w: 12,
      h: 9,
      description: 'cloudsql.googleapis.com/database/memory/utilization (0–1) per instance. Near 100% for minutes triggers the OOM killer on the Cloud SQL instance.',
    }),
    ts('Cloud SQL Disk Utilization by Instance', [
      gcp('avg by (database_id) (cloudsql_googleapis_com:database_disk_utilization) * 100'),
    ], {
      unit: 'percent',
      min: 0,
      max: 100,
      w: 12,
      h: 9,
      description: 'cloudsql.googleapis.com/database/disk/utilization (0–1) per instance. Enable storage auto-resize or alert before 90%.',
    }),
    ts('Pub/Sub Undelivered Messages by Subscription', [
      gcp('max by (subscription_id) (pubsub_googleapis_com:subscription_num_undelivered_messages)'),
    ], {
      unit: 'short',
      w: 12,
      h: 9,
      description: 'pubsub.googleapis.com/subscription/num_undelivered_messages (gauge) per subscription_id. A line that keeps climbing = consumer can\'t keep up (or is down); compare with the oldest_unacked_message_age metric.',
    }),

    row('About this dashboard'),

    text(
      'Setup notes',
      [
        '## Google Cloud Monitoring dashboard notes',
        '',
        '- **Data source**: plugin `stackdriver` (Google Cloud Monitoring). Auth: service-account JWT (provisioning file `grafana/provisioning/datasources/google-cloud-monitoring.yml`), GCE/GKE default service account, or workload identity. Least-privilege role: **roles/monitoring.viewer** (plus **roles/compute.viewer** if you use resource pickers).',
        '- **Project**: the `$project` textbox is passed as `promQLQuery.projectName`. Leave it empty to use the data source default project.',
        '- **PromQL metric names** are rewritten from the native metric type: `compute.googleapis.com/instance/cpu/utilization` → `compute_googleapis_com:instance_cpu_utilization` (`.` → `_` in the service domain, `/` → `_` in the metric, `:` separator). If a panel says *No data*, open Explore, switch to PromQL mode and check the autocomplete/name for your project.',
        '- **Units**: GCE CPU, Cloud SQL and GKE request utilization metrics are 0–1 fractions — the queries multiply by 100. Ops Agent `*_percent_used` metrics are already 0–100.',
        '- **Ops Agent**: memory/disk panels need the Cloud Monitoring **Ops Agent** on the VM (`agent.googleapis.com/...`). Without it those panels are empty, which is expected.',
        '- **More PromQL / builder / MQL / variables**: see `google-cloud-monitoring/query-library.md`.',
      ].join('\n'),
      { w: 24, h: 11 },
    ),
  ],
};
