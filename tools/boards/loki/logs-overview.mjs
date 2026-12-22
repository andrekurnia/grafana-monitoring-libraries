import { row, logs, ts, stat, gauge, pie, qvar, tvar, mkInput } from '../../lib.mjs';

export const LOKI_INPUT = mkInput('DS_LOKI', 'Loki', 'loki', 'Loki');
export const LOKI_DS = { type: 'loki', uid: '${DS_LOKI}' };

const T = (expr, legend = '') => ({ expr, legend });

// Loki structured variable queries: type 1 = label names, type 2 = label values.
const labelValues = (label, stream = '') => ({
  label,
  stream,
  type: 2,
  refId: 'StandardVariableQuery',
});

const SEL = '{namespace=~"$namespace", app=~"$app"}';
const Q = `${SEL} |= "$search"`;
const ERR = `${SEL} |= "$search" |~ "(?i)error|exception|fatal|panic|critical"`;

export default {
  group: 'loki',
  slug: 'logs-overview',
  uid: 'reusable-loki-logs-overview',
  title: 'Logs Overview (Loki)',
  description:
    'Loki logs dashboard: log volume and error rates by app and level, byte ingestion, error share, and two live log panels (all logs + errors only). Uses the $namespace, $app and $search variables; log-level breakdowns expect JSON logs with a "level" label.',
  tags: ['loki', 'logs', 'logql', 'reusable', 'overview'],
  inputs: [LOKI_INPUT],
  ds: LOKI_DS,
  refresh: '30s',
  time: { from: 'now-1h', to: 'now' },
  variables: [
    qvar('namespace', 'Namespace', labelValues('namespace'), {
      ds: LOKI_DS,
      refresh: 2,
      sort: 1,
      includeAll: true,
      multi: true,
      allValue: '.*',
      definition: 'label_values(namespace)',
    }),
    qvar('app', 'App', labelValues('app', '{namespace=~"$namespace"}'), {
      ds: LOKI_DS,
      refresh: 2,
      sort: 1,
      includeAll: true,
      multi: true,
      allValue: '.*',
      definition: 'label_values({namespace=~"$namespace"}, app)',
    }),
    tvar('search', 'Search text', '', {}),
  ],
  panels: [
    row('Loki Summary'),

    stat('Log Rate (lines/s)', [T(`sum(rate(${Q} [$__auto]))`, 'lines/s')], {
      unit: 'short',
      w: 5,
      description: 'Total log lines per second across the selected namespace/app and search filter. Uses $__auto so the rate window adapts to the dashboard range.',
    }),
    stat('Error Log Rate (lines/s)', [T(`sum(rate(${ERR} [$__auto]))`, 'errors/s')], {
      unit: 'short',
      w: 5,
      description: 'Lines per second matching a case-insensitive error keyword (error, exception, fatal, panic, critical).',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 0.1 },
        { color: 'red', value: 1 },
      ],
    }),
    gauge('Error Ratio', [T(`100 * sum(rate(${ERR} [$__auto])) / sum(rate(${Q} [$__auto]))`, 'error %')], {
      unit: 'percent',
      w: 5,
      description: 'Share of log lines (0-100%) that match an error keyword. Shows No data when the selector matches no streams.',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 1 },
        { color: 'red', value: 5 },
      ],
    }),
    stat('Bytes Ingested', [T(`sum(bytes_rate(${Q} [$__auto]))`, 'bytes/s')], {
      unit: 'Bps',
      w: 5,
      description: 'Bytes per second matching the filter (bytes_rate over the same selector). Use it to watch log volume cost.',
    }),
    stat('Logs in Range', [T(`sum(count_over_time(${Q} [$__range]))`, 'lines')], {
      unit: 'short',
      w: 4,
      description: 'Total log lines in the whole dashboard time range.',
      sparkline: false,
    }),

    row('Log Volume'),

    ts('Log Volume by App', [T(`sum by (app) (rate(${Q} [$__auto]))`, '{{app}}')], {
      unit: 'short',
      stack: true,
      w: 12,
      h: 9,
      description: 'Lines per second stacked by the "app" label. Requires the app label on your streams (rename it in the variable and query if your label is "job" or "service_name").',
    }),
    ts('Log Volume by Level (JSON logs)', [T(`sum by (level) (rate(${SEL} |= "$search" | json | level=~".+" [$__auto]))`, '{{level}}')], {
      unit: 'short',
      stack: true,
      w: 12,
      h: 9,
      description: 'Lines per second by "level" extracted with the json parser. Only works when log lines are JSON objects containing a level field; shows No data for plain-text logs.',
    }),
    ts('Error & Fatal Rate by App', [T(`sum by (app) (rate(${ERR} [$__auto]))`, '{{app}}')], {
      unit: 'short',
      w: 12,
      h: 9,
      description: 'Error-keyword lines per second per app. A rising line here that is flat in the total volume means errors are increasing.',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 0.1 },
        { color: 'red', value: 1 },
      ],
    }),
    pie('Log Share by App (selected range)', [T(`sum by (app) (count_over_time(${Q} [$__range]))`, '{{app}}')], {
      unit: 'short',
      w: 12,
      h: 9,
      description: 'How many lines each app produced over the full dashboard range (count_over_time with $__range). Good for spotting one noisy app.',
    }),

    row('Logs'),

    logs('All Logs (filtered)', [T(Q)], {
      w: 24,
      h: 12,
      description: 'Live tail of every line matching $namespace, $app and $search. Click a line to open Log details and see labels.',
    }),
    logs('Error Logs', [T(ERR)], {
      w: 24,
      h: 12,
      description: 'Same selector, restricted to a case-insensitive regex for error|exception|fatal|panic|critical.',
    }),
  ],
};
