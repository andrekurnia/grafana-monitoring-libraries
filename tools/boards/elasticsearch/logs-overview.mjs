import { row, text, logs, ts, stat, table, tvar, mkInput } from '../../lib.mjs';

export const ES_INPUT = mkInput('DS_ELASTICSEARCH', 'Elasticsearch', 'elasticsearch', 'Elasticsearch');
export const ES_DS = { type: 'elasticsearch', uid: '${DS_ELASTICSEARCH}' };

// Elasticsearch target: Lucene query + date_histogram + count metric (time series)
const hist = (query, extraBuckets = [], metrics = [{ id: '1', type: 'count' }]) => ({
  queryType: 'lucene',
  editorType: 'code',
  timeField: '@timestamp',
  query,
  metrics,
  bucketAggs: [
    { id: '2', type: 'date_histogram', field: '@timestamp', settings: { interval: 'auto' } },
    ...extraBuckets,
  ],
});

const terms = (field, size = 10) => ({
  id: '3',
  type: 'terms',
  field,
  settings: { size: String(size), order: 'desc', orderBy: '_count' },
});

// Single total (no date histogram)
const total = (query) => ({
  queryType: 'lucene',
  editorType: 'code',
  timeField: '@timestamp',
  query,
  metrics: [{ id: '1', type: 'count' }],
});

// Logs panel metric
const esLogs = (query, limit = 500) => ({
  queryType: 'lucene',
  editorType: 'code',
  timeField: '@timestamp',
  query,
  metrics: [{ id: '1', type: 'logs', settings: { limit: String(limit) } }],
});

// ES|QL target (Grafana adds the time filter automatically)
const esql = (query) => ({ queryType: 'esql', query });

export default {
  group: 'elasticsearch',
  slug: 'logs-overview',
  uid: 'reusable-elasticsearch-logs-overview',
  title: 'Logs Overview (Elasticsearch)',
  description:
    'Elasticsearch dashboard driven by Lucene queries: total and error document counts, volume over time (by level, service.name and host.name with ECS fields), two log views (filtered + errors) and an ES|QL top-10 table. Uses the data source default index; edit targets to set a specific index pattern.',
  tags: ['elasticsearch', 'opensearch', 'logs', 'lucene', 'esql', 'reusable', 'overview'],
  inputs: [ES_INPUT],
  ds: ES_DS,
  refresh: '30s',
  time: { from: 'now-1h', to: 'now' },
  variables: [
    tvar('level', 'Level filter (Lucene value)', '*', {}),
  ],
  panels: [
    row('Elasticsearch Summary'),

    stat('Documents in Range', [total('')], {
      unit: 'short',
      w: 6,
      description: 'Total documents in the selected time range (@timestamp field) matching the data source default index. Empty Lucene query = match_all.',
      sparkline: false,
    }),
    stat('Error Documents in Range', [total('level:(ERROR OR FATAL)')], {
      unit: 'short',
      w: 6,
      description: 'Count of documents whose level field is ERROR or FATAL (Lucene: level:(ERROR OR FATAL)). Adjust the field/value case to your mapping.',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 1 },
        { color: 'red', value: 100 },
      ],
      sparkline: false,
    }),
    stat('Warn Documents in Range', [total('level:WARN')], {
      unit: 'short',
      w: 6,
      description: 'Count of documents with level:WARN in the selected range.',
      sparkline: false,
    }),
    stat('Info Documents in Range', [total('level:INFO')], {
      unit: 'short',
      w: 6,
      description: 'Count of documents with level:INFO in the selected range. If your logs use lowercase levels, use level:info in the query.',
      sparkline: false,
    }),

    row('Volume over Time'),

    ts('Documents over Time', [hist('')], {
      unit: 'short',
      w: 12,
      h: 9,
      description: 'Document count per auto time bucket (date_histogram on @timestamp, interval: auto).',
    }),
    ts('Error Volume over Time', [hist('level:(ERROR OR FATAL)')], {
      unit: 'short',
      w: 12,
      h: 9,
      description: 'ERROR/FATAL documents per time bucket — the trend of the error counter above.',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 1 },
        { color: 'red', value: 50 },
      ],
    }),
    ts('Log Volume by Level', [hist('level:$level', [terms('level.keyword')])], {
      unit: 'short',
      stack: true,
      w: 12,
      h: 9,
      description: 'Documents per bucket stacked by level (terms agg on level.keyword; Lucene filter level:$level — default * matches any level).',
    }),
    ts('Log Volume by Service', [hist('level:$level', [terms('service.name.keyword')])], {
      unit: 'short',
      stack: true,
      w: 12,
      h: 9,
      description: 'Documents per bucket stacked by ECS field service.name (terms on service.name.keyword). Requires the field to be mapped as keyword; edit the terms agg field for your mapping.',
    }),
    ts('Log Volume by Host', [hist('level:$level', [terms('host.name.keyword')])], {
      unit: 'short',
      stack: true,
      w: 12,
      h: 9,
      description: 'Documents per bucket stacked by ECS field host.name (terms on host.name.keyword).',
    }),
    table('Top 10 Services by Document Count (ES|QL)', [
      esql('FROM logs-* | STATS docs = COUNT(*) BY service.name | SORT docs DESC | LIMIT 10'),
    ], {
      w: 12,
      h: 9,
      description:
        'ES|QL query returning the 10 services with most documents in the dashboard range: FROM logs-* | STATS docs = COUNT(*) BY service.name | SORT docs DESC | LIMIT 10. Replace logs-* with your index pattern; Grafana adds the time filter on @timestamp.',
    }),

    row('Logs'),

    logs('Logs (level filter)', [esLogs('level:$level', 500)], {
      w: 24,
      h: 12,
      description: 'Newest 500 documents matching level:$level (default * = any). Set the $level variable to ERROR, WARN or (ERROR OR WARN) to narrow. Index = data source default; add `index` to the target to pin one.',
    }),
    logs('Errors & Fatals', [esLogs('level:ERROR OR level:FATAL', 500)], {
      w: 24,
      h: 12,
      description: 'Newest 500 documents with level ERROR or FATAL.',
    }),

    row('About this dashboard'),

    text(
      'Setup notes',
      [
        '## Elasticsearch dashboard notes',
        '',
        '- **Index**: targets do not set `index`, so the query uses the data source\'s configured default index. To pin an index or pattern (e.g. `logs-*`), edit a panel target and fill the *Index* field.',
        '- **Field names**: the terms aggregations assume ECS-style keyword fields (`level.keyword`, `service.name.keyword`, `host.name.keyword`) and a `@timestamp` time field. If your mapping differs (e.g. `@timestamp` + plain `level`), edit the aggregation field in each panel.',
        '- **Level filter variable `$level`**: a textbox holding a Lucene value — `*` (any), `ERROR`, or a grouped expression such as `(ERROR OR WARN)`.',
        '- **ES|QL panel**: `FROM logs-*` is an index pattern placeholder — replace it with your index. Grafana adds the time filter on `@timestamp` automatically for ES|QL.',
        '- **More query shapes** (DSL, metric aggregations, nested buckets, variables): see `elasticsearch/query-library.md` in this repository.',
      ].join('\n'),
      { w: 24, h: 7 },
    ),
  ],
};
