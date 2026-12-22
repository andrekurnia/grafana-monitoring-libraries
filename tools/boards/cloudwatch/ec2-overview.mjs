import { row, text, ts, stat, qvar, mkInput } from '../../lib.mjs';

export const CW_INPUT = mkInput('DS_CLOUDWATCH', 'CloudWatch', 'cloudwatch', 'CloudWatch');
export const CW_DS = { type: 'cloudwatch', uid: '${DS_CLOUDWATCH}' };

// CloudWatch metric query (Builder mode: metricQueryType 0 = Metrics Search, metricEditorMode 0 = Builder)
const metric = (namespace, metricName, dimensions, opts = {}) => ({
  queryMode: 'Metrics',
  metricQueryType: 0,
  metricEditorMode: 0,
  region: '$region',
  namespace,
  metricName,
  dimensions,
  statistic: opts.statistic ?? 'Average',
  period: String(opts.period ?? 300),
  matchExact: true,
});

// Metrics Insights (metricQueryType 1 = Insights, metricEditorMode 1 = Code)
const insights = (sqlExpression, period = '300') => ({
  queryMode: 'Metrics',
  metricQueryType: 1,
  metricEditorMode: 1,
  region: '$region',
  sqlExpression,
  period: String(period),
});

const EC2 = { InstanceId: '$instance' };
const EBS = { VolumeId: '$volume' };

export default {
  group: 'cloudwatch',
  slug: 'ec2-overview',
  uid: 'reusable-cloudwatch-ec2-overview',
  title: 'AWS EC2 & EBS Overview (CloudWatch)',
  description:
    'AWS CloudWatch dashboard for one EC2 instance and one EBS volume: CPU utilization, network in/out, disk operations, status check failures, EBS read/write ops and queue length, plus a Metrics Insights panel ranking the top 10 EC2 instances by average CPU. Region and resources are selected with $region, $instance and $volume.',
  tags: ['cloudwatch', 'aws', 'ec2', 'ebs', 'reusable', 'overview'],
  inputs: [CW_INPUT],
  ds: CW_DS,
  refresh: '1m',
  time: { from: 'now-6h', to: 'now' },
  variables: [
    qvar('region', 'Region', 'regions()', {
      ds: CW_DS,
      plain: true,
      includeAll: false,
      multi: false,
      refresh: 1,
      sort: 1,
      definition: 'regions()',
    }),
    qvar('instance', 'InstanceId', 'dimension_values($region, AWS/EC2, CPUUtilization, InstanceId)', {
      ds: CW_DS,
      plain: true,
      includeAll: false,
      multi: false,
      refresh: 2,
      sort: 1,
      definition: 'dimension_values($region, AWS/EC2, CPUUtilization, InstanceId)',
    }),
    qvar('volume', 'VolumeId', 'dimension_values($region, AWS/EBS, VolumeReadOps, VolumeId)', {
      ds: CW_DS,
      plain: true,
      includeAll: false,
      multi: false,
      refresh: 2,
      sort: 1,
      definition: 'dimension_values($region, AWS/EBS, VolumeReadOps, VolumeId)',
    }),
  ],
  panels: [
    row('EC2 Summary'),

    stat('CPU Utilization', [metric('AWS/EC2', 'CPUUtilization', EC2, { statistic: 'Average' })], {
      unit: 'percent',
      w: 8,
      h: 6,
      description: 'Average CPUUtilization for $instance over 5-minute periods (AWS/EC2, statistic Average, period 300). Latest point is shown.',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 70 },
        { color: 'red', value: 90 },
      ],
    }),
    stat('Status Check Failed (max)', [metric('AWS/EC2', 'StatusCheckFailed', EC2, { statistic: 'Maximum' })], {
      unit: 'short',
      w: 8,
      h: 6,
      description: 'Maximum StatusCheckFailed (0 = healthy, 1 = instance or system check failing) for $instance.',
      thresholds: [
        { color: 'green', value: null },
        { color: 'red', value: 1 },
      ],
      decimals: 0,
      sparkline: false,
    }),
    stat('Network In (avg bytes/period)', [metric('AWS/EC2', 'NetworkIn', EC2, { statistic: 'Average' })], {
      unit: 'bytes',
      w: 8,
      h: 6,
      description: 'Average NetworkIn bytes per 5-minute period for $instance. AWS EC2 reports bytes per period: for bits/s multiply by 8 and divide by 300.',
      sparkline: false,
    }),

    row('EC2 Metrics over Time ($instance)'),

    ts('CPU Utilization (%)', [metric('AWS/EC2', 'CPUUtilization', EC2, { statistic: 'Average' })], {
      unit: 'percent',
      min: 0,
      max: 100,
      w: 12,
      h: 9,
      description: 'CPUUtilization (Average, 5m) for $instance. Sustained > 70% suggests rightsizing or a scaling event; spikes on burstable instances may be CPU credits.',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 70 },
        { color: 'red', value: 90 },
      ],
    }),
    ts('Network In / Out (avg bytes/period)', [
      metric('AWS/EC2', 'NetworkIn', EC2, { statistic: 'Average' }),
      metric('AWS/EC2', 'NetworkOut', EC2, { statistic: 'Average' }),
    ], {
      unit: 'bytes',
      w: 12,
      h: 9,
      description: 'NetworkIn and NetworkOut bytes per 5-minute period (Average) for $instance. Divide by 300 for bytes/s. For VPC flow/ENI detail use the NetworkIn/Out metrics of the network interface.',
    }),
    ts('Disk Read / Write Ops (count)', [
      metric('AWS/EC2', 'DiskReadOps', EC2, { statistic: 'Sum' }),
      metric('AWS/EC2', 'DiskWriteOps', EC2, { statistic: 'Sum' }),
    ], {
      unit: 'short',
      w: 12,
      h: 9,
      description: 'Instance-store DiskReadOps and DiskWriteOps (Sum over 5 minutes) for $instance. Note: EBS-backed volumes are tracked under AWS/EBS metrics below.',
    }),
    ts('CPU Credit Balance (min)', [metric('AWS/EC2', 'CPUCreditBalance', EC2, { statistic: 'Minimum' })], {
      unit: 'short',
      w: 12,
      h: 9,
      description: 'Minimum CPUCreditBalance per 5-minute period — only emitted for burstable (T-family) instances. A balance near 0 means CPU is being throttled.',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 100 },
        { color: 'red', value: 20 },
      ],
    }),

    row('EBS Metrics over Time ($volume)'),

    ts('Volume Read / Write Ops', [
      metric('AWS/EBS', 'VolumeReadOps', EBS, { statistic: 'Sum' }),
      metric('AWS/EBS', 'VolumeWriteOps', EBS, { statistic: 'Sum' }),
    ], {
      unit: 'short',
      w: 12,
      h: 9,
      description: 'VolumeReadOps and VolumeWriteOps (Sum per 5 minutes) for EBS volume $volume.',
    }),
    ts('Volume Queue Length (avg)', [metric('AWS/EBS', 'VolumeQueueLength', EBS, { statistic: 'Average' })], {
      unit: 'short',
      w: 12,
      h: 9,
      description: 'Average number of read/write requests waiting for EBS volume $volume (Average). Sustained queue length > 1 indicates the volume is the bottleneck (IOPS/throughput limit).',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 1 },
        { color: 'red', value: 4 },
      ],
    }),

    row('Metrics Insights (account-wide)'),

    ts('Top 10 EC2 Instances by Avg CPU (Metrics Insights)', [
      insights('SELECT AVG(CPUUtilization) FROM SCHEMA("AWS/EC2", InstanceId) GROUP BY InstanceId ORDER BY AVG() DESC LIMIT 10'),
    ], {
      unit: 'percent',
      min: 0,
      max: 100,
      w: 24,
      h: 9,
      description:
        'Metrics Insights SQL: SELECT AVG(CPUUtilization) FROM SCHEMA("AWS/EC2", InstanceId) GROUP BY InstanceId ORDER BY AVG() DESC LIMIT 10. Returns one time series per instance in the selected region (Metrics Insights is billed per query by AWS).',
    }),

    row('About this dashboard'),

    text(
      'Setup notes',
      [
        '## CloudWatch dashboard notes',
        '',
        '- **Authentication**: the data source uses the AWS SDK credential chain (instance role / IRSA / EKS Pod Identity recommended) or access keys — see `grafana/provisioning/datasources/cloudwatch.yml`. Minimum IAM: `CloudWatchReadOnlyAccess`.',
        '- **Variables**: `$region` uses the legacy `regions()` query, `$instance` uses `dimension_values($region, AWS/EC2, CPUUtilization, InstanceId)` and `$volume` uses `dimension_values($region, AWS/EBS, VolumeReadOps, VolumeId)`. Grafana migrates these to structured variable queries on edit; they still work as strings in the JSON.',
        '- **Query model**: metric panels are Builder-mode metric targets (`queryMode: Metrics`, `metricQueryType: 0`, `metricEditorMode: 0`) with `namespace`, `metricName`, `dimensions`, `statistic`, `period`, `matchExact: true`; the Metrics Insights panel uses `metricQueryType: 1`, `metricEditorMode: 1` and `sqlExpression`.',
        '- **Period 300**: EC2/Xen basic monitoring emits 5-minute data points; detailed monitoring (1-minute) works with period 60. Very long ranges with period 300 return fewer points — CloudWatch enforces retention rules (e.g. 1-minute data only for 15 days).',
        '- **More query languages** (SEARCH expressions, PromQL, Logs Insights QL, OpenSearch SQL/PPL, metrics math): see `cloudwatch/cloudwatch-query-library.md`.',
      ].join('\n'),
      { w: 24, h: 9 },
    ),
  ],
};
