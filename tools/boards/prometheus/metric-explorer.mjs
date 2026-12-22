import { T, INSTANT, TABLE, row, ts, stat, bar, table, qvar, cvar } from '../../lib.mjs';

const JI = 'job=~"$job", instance=~"$instance"';

export default {
  group: 'prometheus',
  slug: 'metric-explorer',
  uid: 'reusable-metric-explorer',
  title: 'Metric Explorer (any metric)',
  description:
    'Pick any metric in Prometheus from the Metric dropdown, choose an aggregation and a grouping label, and get raw series, aggregated series, rate, increase and Top-N views. The escape hatch for exporters that do not have a dedicated dashboard yet.',
  tags: ['prometheus', 'reusable', 'explorer', 'generic'],
  refresh: '30s',
  time: { from: 'now-6h', to: 'now' },
  variables: [
    qvar('job', 'Job', 'label_values(up, job)'),
    qvar('instance', 'Instance', 'label_values(up{job=~"$job"}, instance)'),
    qvar('metric', 'Metric', 'metrics(.+)', {
      includeAll: false,
      multi: false,
      refresh: 1,
      sort: 1,
      current: { selected: true, text: 'up', value: 'up' },
    }),
    cvar('group_by', 'Group by', ['job', 'instance', 'namespace', 'pod', 'container', 'node', 'device', 'mode', 'mountpoint', 'le'], { current: 'instance' }),
    cvar('agg', 'Aggregation', ['sum', 'avg', 'max', 'min', 'count'], { current: 'sum' }),
    cvar('top', 'Top N', ['5', '10', '20'], { current: '10' }),
  ],
  panels: [
    row('Context'),

    stat('Matching Series', [T(`count($metric{${JI}})`)], {
      w: 6,
      h: 4,
      plain: true,
      description: 'Number of raw series the selected metric has for the current Job / Instance filters.',
    }),
    stat('Minimum', [T(`min($metric{${JI}})`)], {
      w: 6,
      h: 4,
      plain: true,
      description: 'Current minimum across all matching series.',
    }),
    stat('Maximum', [T(`max($metric{${JI}})`)], {
      w: 6,
      h: 4,
      plain: true,
      description: 'Current maximum across all matching series.',
    }),
    stat('Average', [T(`avg($metric{${JI}})`)], {
      w: 6,
      h: 4,
      plain: true,
      description: 'Current average across all matching series.',
    }),

    row('Explore'),

    ts('Raw Series', [T(`$metric{${JI}}`, '{{instance}}')], {
      w: 24,
      h: 9,
      description: 'The selected metric exactly as stored (no aggregation). Refine Job / Instance or pick a metric with few series, otherwise this chart gets crowded — use the aggregated panels below.',
    }),
    ts('Aggregated – $agg by $group_by', [T(`$agg by ($group_by) ($metric{${JI}})`, '{{$group_by}}')], {
      description: 'Gauge-style summary: sum/avg/max/min/count of the metric grouped by the chosen label. Works for any metric type.',
    }),
    ts('Rate – $agg of rate() by $group_by (counters)', [T(`$agg by ($group_by) (rate($metric{${JI}}[$__rate_interval]))`, '{{$group_by}}')], {
      description: 'Per-second rate — use for counters (_total metrics). On gauges the result is the derivative, which is still useful for spotting trend direction.',
    }),
    ts('Increase per Interval – $agg of increase() by $group_by (counters)', [T(`$agg by ($group_by) (increase($metric{${JI}}[$__rate_interval]))`, '{{$group_by}}')], {
      description: 'Amount added per $__rate_interval window — good for "how many events in this interval" charts.',
    }),
    bar('Top $top – $agg by $group_by', [INSTANT(`topk($top, $agg by ($group_by) ($metric{${JI}}))`, '{{$group_by}}')], {
      w: 12,
      h: 8,
      thresholds: [{ color: 'green', value: null }],
      description: 'Instant Top-N ranking of the aggregated metric by the selected grouping label.',
    }),
    table('Top $top Detail (instant)', [TABLE(`topk($top, $agg by ($group_by) ($metric{${JI}}))`, '$agg')], {
      w: 24,
      h: 9,
      description: 'Instant Top-N with all labels preserved — useful for drilling down into which pod/node/device dominates.',
    }),
  ],
};
