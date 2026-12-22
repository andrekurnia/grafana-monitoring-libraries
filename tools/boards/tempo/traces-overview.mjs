import { row, text, ts, stat, table, tvar, mkInput } from '../../lib.mjs';

export const TEMPO_INPUT = mkInput('DS_TEMPO', 'Tempo', 'tempo', 'Tempo');
export const TEMPO_DS = { type: 'tempo', uid: '${DS_TEMPO}' };

// Native Tempo data source target (TraceQL search or TraceQL metrics pipeline).
const tq = (query, opts = {}) => ({
  queryType: 'traceql',
  query,
  tableType: opts.tableType ?? 'traces',
  limit: opts.limit ?? 20,
  spss: opts.spss ?? 3,
  metricsQueryType: opts.metricsQueryType ?? 'range',
  step: '',
  exemplars: false,
});

const SVC = 'resource.service.name=~"$service"';

export default {
  group: 'tempo',
  slug: 'traces-overview',
  uid: 'reusable-tempo-traces-overview',
  title: 'Traces Overview (Tempo)',
  description:
    'Grafana Tempo dashboard: TraceQL metrics (span rate, error span rate, p95 span duration, total spans) plus TraceQL trace search panels (slow traces, error traces, HTTP 5xx spans, DB spans, service-to-service error dependencies). Requires Tempo with the metrics-generator local-blocks processor for the metrics row.',
  tags: ['tempo', 'traces', 'traceql', 'reusable', 'overview'],
  inputs: [TEMPO_INPUT],
  ds: TEMPO_DS,
  refresh: '30s',
  time: { from: 'now-1h', to: 'now' },
  variables: [
    tvar('service', 'Service regex', '.*', {}),
    tvar('minDuration', 'Slow trace threshold', '500ms', {}),
  ],
  panels: [
    row('TraceQL Metrics (metrics-generator with local-blocks)'),

    ts('Span Rate by Service', [tq('{} | rate() by (resource.service.name)')], {
      unit: 'short',
      w: 12,
      h: 8,
      description:
        'Spans per second grouped by resource.service.name, computed by Tempo from TraceQL metrics ({} | rate()). Requires metrics_generator with the local-blocks processor; otherwise this panel stays empty and you should use the Prometheus span-metrics panels instead.',
    }),
    ts('Error Span Rate by Service', [tq('{ status = error } | rate() by (resource.service.name)')], {
      unit: 'short',
      w: 12,
      h: 8,
      description: 'Error spans per second per service: { status = error } | rate() by (resource.service.name).',
    }),
    ts('p95 Span Duration by Service', [tq('{} | quantile_over_time(span:duration, .95) by (resource.service.name)')], {
      unit: 's',
      w: 12,
      h: 8,
      description: '95th percentile span duration per service from TraceQL metrics quantile_over_time(span:duration, .95). Duration values are returned in seconds.',
    }),
    stat('Total Spans in Range', [tq('{} | count_over_time()', { metricsQueryType: 'instant' })], {
      unit: 'short',
      w: 12,
      h: 8,
      description: 'Total spans stored in the selected dashboard range: {} | count_over_time() evaluated as an instant metrics query.',
      sparkline: false,
    }),

    row('Trace Search (TraceQL)'),

    table('Slow Traces (> $minDuration)', [tq(`{ ${SVC} && duration > $minDuration }`, { tableType: 'traces', limit: 20 })], {
      w: 12,
      h: 9,
      description:
        'Traces of the selected service whose root duration exceeds $minDuration (default 500ms). Click a row to open the trace waterfall (rootServiceName, rootTraceName, traceID, start time, duration).',
    }),
    table('Error Traces', [tq(`{ ${SVC} && status = error }`, { tableType: 'traces', limit: 20 })], {
      w: 12,
      h: 9,
      description: 'Traces containing at least one span with status=error. Open a trace and jump to the failing span.',
    }),
    table('HTTP 5xx Spans', [tq(`{ ${SVC} && span.http.status_code >= 500 }`, { tableType: 'spans', limit: 20 })], {
      w: 12,
      h: 9,
      description: 'Individual server/client spans with span.http.status_code >= 500 (requires HTTP semantic conventions on spans: span.http.status_code).',
    }),
    table('Database Spans (span.db.system present)', [tq(`{ ${SVC} && span.db.system != nil }`, { tableType: 'spans', limit: 20 })], {
      w: 12,
      h: 9,
      description: 'Database spans (span.db.system != nil). Sort or scan for long durations to find slow queries; requires db semantic conventions on spans.',
    }),

    row('Cross-Service Calls (structural operators)'),

    table('Downstream Errors (parent >> error child)', [tq(`{ ${SVC} } >> { status = error }`, { tableType: 'traces', limit: 20 })], {
      w: 12,
      h: 9,
      description: 'Traces where a span of the selected service is an ancestor of an error span (structural >> operator). Useful to find which downstream call fails.',
    }),
    table('Traces with spans from two services (parent > child)', [tq(`{ ${SVC} } > { resource.service.name != nil }`, { tableType: 'traces', limit: 20 })], {
      w: 12,
      h: 9,
      description: 'Traces where a selected-service span is the direct parent of another span (structural > operator). Narrow further by editing the query, e.g. { resource.service.name="frontend" } > { resource.service.name="checkout" }.',
    }),

    row('About this dashboard'),

    text(
      'Requirements & how to read',
      [
        '## Tempo setup requirements',
        '',
        '- **Trace search panels** need only a Tempo data source with traces stored (queryType `traceql`). Attribute filters (`span.http.status_code`, `span.db.system`) work when spans follow OpenTelemetry semantic conventions.',
        '- **TraceQL Metrics panels** (top row) need Tempo 2.4+ with the metrics-generator **local-blocks** processor enabled. Without it they return No data — not an error.',
        '- **Prometheus span metrics** (different source): enable the metrics-generator `span_metrics` and `service_graphs` processors and remote_write to Prometheus. Alerts for those metrics ship in `tempo/rules/span-metrics-alerts.yml`.',
        '',
        '## Reading flow',
        '',
        '1. Watch **Error Span Rate** and **p95 Span Duration** per service; pick the service in `$service`.',
        '2. Open **Slow Traces** or **Error Traces** — click a trace row to see the waterfall and the critical path.',
        '3. Use **Downstream Errors** to see whether the selected service is the origin of the error or a victim of a failing dependency.',
        '4. Set `$minDuration` (e.g. `2s`, `200ms`) to tune how many slow traces you see.',
      ].join('\n'),
      { w: 24, h: 11 },
    ),
  ],
};
