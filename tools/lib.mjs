// Shared builders for every plugin pack in this repository.
//
// A board module exports:
//   {
//     group,                 // plugin folder name, e.g. 'prometheus' | 'loki' | 'tempo' | 'sql' ...
//     slug, uid, title, description, tags, refresh, time,
//     inputs,                // optional: __inputs datasource placeholders (default: Prometheus)
//     ds,                    // optional: default datasource object for panels/targets
//     variables, panels
//   }
//
// Panel helper targets:
//   - PromQL / LogQL shorthand:  T(expr, legend), INSTANT(expr, legend), TABLE(expr, legend)
//     -> converted to { expr, legendFormat, range, instant, format }
//   - Every other datasource: pass a plain target object exactly as Grafana stores it
//     (e.g. { rawSql, format, rawQuery: true, editorMode: 'code' } for SQL, or
//     { query, queryType: 'traceql', ... } for Tempo). It is passed through unchanged.

export const PROM_INPUT = {
  name: 'DS_PROMETHEUS',
  label: 'Prometheus',
  description: 'Prometheus data source to query',
  pluginId: 'prometheus',
  pluginName: 'Prometheus',
};

export const DS = { type: 'prometheus', uid: '${DS_PROMETHEUS}' };

export const mkInput = (name, label, pluginId, pluginName = label) => ({
  name,
  label,
  description: `${label} data source to query`,
  pluginId,
  pluginName,
});

export const T = (expr, legend = '') => ({ expr, legend });
export const INSTANT = (expr, legend = '') => ({ expr, legend, instant: true });
export const TABLE = (expr, legend = '') => ({ expr, legend, instant: true, format: 'table' });

function toGridTargets(targets, ds) {
  return targets.map((t, i) => {
    const isShorthand = typeof t.expr === 'string' && !t.datasource && t.kind === undefined;
    const o = { refId: String.fromCharCode(65 + i) };
    if (isShorthand) {
      o.legendFormat = t.legend ?? '';
      o.expr = t.expr;
      if (t.instant) {
        o.range = false;
        o.instant = true;
      } else {
        o.range = true;
        o.instant = false;
      }
      if (t.format) o.format = t.format;
    } else {
      for (const [k, v] of Object.entries(t)) {
        if (k === 'legend' || k === 'refId' || k === 'kind') continue;
        o[k] = v;
      }
    }
    if (ds && !o.datasource) o.datasource = ds;
    return o;
  });
}

export function row(title) {
  return { __row: true, title };
}

export function text(title, content, opts = {}) {
  const { w = 24, h = 6, transparent = false } = opts;
  return {
    type: 'text',
    title,
    __w: w,
    __h: h,
    transparent,
    fieldConfig: { defaults: {}, overrides: [] },
    options: {
      mode: 'markdown',
      content,
      code: { showLineNumbers: false, showMiniMap: false },
    },
    targets: [],
    __noTargets: true,
  };
}

export function logs(title, targets, opts = {}) {
  const {
    w = 24,
    h = 10,
    description = '',
    ds,
    sortOrder = 'Descending',
    wrapLogMessage = true,
    showTime = true,
    dedupStrategy = 'none',
    showLabels = false,
  } = opts;
  return {
    type: 'logs',
    title,
    description,
    __w: w,
    __h: h,
    fieldConfig: { defaults: {}, overrides: [] },
    options: {
      showTime,
      showLabels,
      showCommonLabels: false,
      wrapLogMessage,
      prettifyLogMessage: false,
      enableLogDetails: true,
      dedupStrategy,
      sortOrder,
    },
    targets: toGridTargets(targets, ds),
  };
}

export function ts(title, targets, opts = {}) {
  const {
    unit = 'short',
    min,
    max,
    stack = false,
    thresholds,
    w = 12,
    h = 8,
    description = '',
    legend,
    fill,
    decimals,
    drawStyle = 'line',
    ds,
  } = opts;

  const custom = {
    drawStyle,
    lineWidth: 1,
    fillOpacity: fill ?? (stack ? 30 : 8),
    showPoints: 'never',
    spanNulls: false,
    axisPlacement: 'auto',
  };
  if (stack) custom.stacking = { mode: 'normal', group: 'A' };

  const defaults = {
    unit,
    custom,
    color: { mode: 'palette-classic' },
    thresholds: { mode: 'absolute', steps: thresholds ?? [{ color: 'green', value: null }] },
  };
  if (min !== undefined || stack) defaults.min = min ?? 0;
  if (max !== undefined) defaults.max = max;
  if (decimals !== undefined) defaults.decimals = decimals;

  return {
    type: 'timeseries',
    title,
    description,
    __w: w,
    __h: h,
    fieldConfig: { defaults, overrides: [] },
    options: {
      legend: legend === false
        ? { showLegend: false, displayMode: 'list', placement: 'bottom', calcs: [] }
        : { displayMode: 'table', placement: 'bottom', showLegend: true, calcs: ['mean', 'max', 'lastNotNull'] },
      tooltip: { mode: 'multi', sort: 'desc' },
    },
    targets: toGridTargets(targets, ds),
  };
}

export function stat(title, targets, opts = {}) {
  const {
    unit = 'short',
    thresholds,
    w = 4,
    h = 4,
    description = '',
    decimals,
    textMode = 'auto',
    colorMode,
    sparkline = true,
    plain = false,
    mappings,
    ds,
  } = opts;

  const defaults = {
    unit,
    mappings: mappings ?? [],
    color: { mode: thresholds ? 'thresholds' : 'value' },
    thresholds: { mode: 'absolute', steps: thresholds ?? [{ color: 'green', value: null }] },
  };
  if (decimals !== undefined) defaults.decimals = decimals;

  return {
    type: 'stat',
    title,
    description,
    __w: w,
    __h: h,
    fieldConfig: { defaults, overrides: [] },
    options: {
      reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false },
      orientation: 'auto',
      textMode,
      colorMode: colorMode ?? (plain ? 'none' : 'value'),
      graphMode: sparkline ? 'area' : 'none',
      justifyMode: 'auto',
      wideLayout: true,
    },
    targets: toGridTargets(targets, ds),
  };
}

export function gauge(title, targets, opts = {}) {
  const {
    unit = 'percent',
    min = 0,
    max = 100,
    thresholds,
    w = 6,
    h = 8,
    description = '',
    decimals,
    ds,
    valueField,
  } = opts;

  const defaults = {
    unit,
    min,
    max,
    color: { mode: 'thresholds' },
    thresholds: {
      mode: 'absolute',
      steps: thresholds ?? [
        { color: 'green', value: null },
        { color: 'yellow', value: 70 },
        { color: 'red', value: 90 },
      ],
    },
  };
  if (decimals !== undefined) defaults.decimals = decimals;

  const options = {
    reduceOptions: { calcs: ['lastNotNull'], fields: valueField ? `/^${valueField}$/` : '', values: false },
    showThresholdLabels: false,
    showThresholdMarkers: true,
    orientation: 'auto',
    minVizWidth: 75,
    minVizHeight: 75,
  };

  return {
    type: 'gauge',
    title,
    description,
    __w: w,
    __h: h,
    fieldConfig: { defaults, overrides: [] },
    options,
    targets: toGridTargets(targets, ds),
  };
}

export function bar(title, targets, opts = {}) {
  const {
    unit = 'short',
    min = 0,
    max,
    thresholds,
    w = 8,
    h = 8,
    description = '',
    decimals,
    ds,
    rows = false,
    valueField,
  } = opts;

  const defaults = {
    unit,
    min,
    color: { mode: 'thresholds' },
    thresholds: {
      mode: 'absolute',
      steps: thresholds ?? [
        { color: 'green', value: null },
        { color: 'yellow', value: 70 },
        { color: 'red', value: 90 },
      ],
    },
  };
  if (max !== undefined) defaults.max = max;
  if (decimals !== undefined) defaults.decimals = decimals;

  return {
    type: 'bargauge',
    title,
    description,
    __w: w,
    __h: h,
    fieldConfig: { defaults, overrides: [] },
    options: {
      reduceOptions: {
        calcs: ['lastNotNull'],
        fields: valueField ? `/^${valueField}$/` : '',
        values: rows,
      },
      orientation: 'horizontal',
      displayMode: 'gradient',
      showUnfilled: true,
      valueMode: 'color',
      namePlacement: 'auto',
      sizing: 'auto',
      maxVizHeight: 300,
      minVizHeight: 16,
    },
    targets: toGridTargets(targets, ds),
  };
}

export function pie(title, targets, opts = {}) {
  const { unit = 'short', w = 8, h = 8, description = '', ds, rows = false } = opts;
  return {
    type: 'piechart',
    title,
    description,
    __w: w,
    __h: h,
    fieldConfig: {
      defaults: { unit, color: { mode: 'palette-classic' } },
      overrides: [],
    },
    options: {
      reduceOptions: { calcs: ['lastNotNull'], fields: '', values: rows },
      pieType: 'donut',
      legend: { displayMode: 'table', placement: 'right', showLegend: true, values: ['value', 'percent'] },
      tooltip: { mode: 'single', sort: 'none' },
      displayLabels: [],
    },
    targets: toGridTargets(targets, ds),
  };
}

export function table(title, targets, opts = {}) {
  const { w = 12, h = 8, description = '', unit, ds, sortBy, hideHeader = false } = opts;
  const defaults = {
    custom: { align: 'auto', cellOptions: { type: 'auto' }, inspect: false, filterable: true },
  };
  if (unit) defaults.unit = unit;
  const mapped = targets.map((t) => {
    if (typeof t.expr === 'string' && !t.datasource && t.kind === undefined) return { ...t, instant: true, format: 'table' };
    return t;
  });
  return {
    type: 'table',
    title,
    description,
    __w: w,
    __h: h,
    fieldConfig: { defaults, overrides: [] },
    options: {
      showHeader: !hideHeader,
      cellHeight: 'sm',
      footer: { show: false, reducer: ['sum'], fields: '' },
      sortBy: sortBy ?? [],
    },
    targets: toGridTargets(mapped, ds),
  };
}

// ---------- template variables ----------

export function qvar(name, label, query, opts = {}) {
  const includeAll = opts.includeAll ?? true;
  const multi = opts.multi ?? includeAll;
  const isObj = typeof query === 'object' && query !== null;
  const definition = opts.definition ?? (isObj ? name : String(query));
  const v = {
    name,
    label,
    type: 'query',
    datasource: opts.ds ?? DS,
    definition,
    query: isObj ? query : opts.plain ? query : { query, refId: 'StandardVariableQuery' },
    refresh: opts.refresh ?? 2,
    sort: opts.sort ?? 1,
    regex: opts.regex ?? '',
    multi,
    includeAll,
    options: [],
    hide: opts.hide ?? 0,
    skipUrlSync: false,
  };
  if (opts.regex) v.regex = opts.regex;
  if (includeAll) v.allValue = opts.allValue ?? '.*';
  v.current = opts.current ?? (includeAll
    ? { selected: true, text: ['All'], value: ['$__all'] }
    : { selected: false, text: '', value: '' });
  return v;
}

export function cvar(name, label, values, opts = {}) {
  const cur = opts.current ?? values[0];
  const multi = opts.multi ?? false;
  return {
    name,
    label,
    type: 'custom',
    query: values.join(','),
    options: values.map((v) => ({ selected: multi ? v === cur : v === cur, text: v, value: v })),
    current: multi
      ? { selected: true, text: [cur], value: [cur] }
      : { selected: true, text: cur, value: cur },
    multi,
    includeAll: false,
    hide: 0,
    skipUrlSync: false,
  };
}

export function tvar(name, label, value = '', opts = {}) {
  return {
    name,
    label,
    type: 'textbox',
    query: value,
    options: [{ selected: true, text: value, value }],
    current: { selected: true, text: value, value },
    multi: false,
    includeAll: false,
    hide: 0,
    skipUrlSync: false,
  };
}

// ---------- assembly & validation ----------

const BASE_REQUIRES = [
  { type: 'grafana', id: 'grafana', name: 'Grafana', version: '10.0.0' },
];

const PANEL_REQUIRES = [
  { type: 'panel', id: 'timeseries', name: 'Time series', version: '' },
  { type: 'panel', id: 'stat', name: 'Stat', version: '' },
  { type: 'panel', id: 'gauge', name: 'Gauge', version: '' },
  { type: 'panel', id: 'bargauge', name: 'Bar gauge', version: '' },
  { type: 'panel', id: 'table', name: 'Table', version: '' },
  { type: 'panel', id: 'piechart', name: 'Pie chart', version: '' },
  { type: 'panel', id: 'logs', name: 'Logs', version: '' },
  { type: 'panel', id: 'text', name: 'Text', version: '' },
];

export function finalizeDashboard(def, allDefs = []) {
  const inputs = def.inputs ?? [PROM_INPUT];
  const defaultDs = def.ds ?? DS;
  const panels = [];
  let id = 1;
  let curX = 0;
  let curY = 0;
  let rowH = 0;

  for (const item of def.panels) {
    if (item.__row) {
      if (curX > 0) {
        curY += rowH;
        curX = 0;
        rowH = 0;
      }
      panels.push({
        id: id++,
        type: 'row',
        title: item.title,
        collapsed: false,
        gridPos: { h: 1, w: 24, x: 0, y: curY },
        panels: [],
      });
      curY += 1;
      continue;
    }

    const w = item.__w ?? 12;
    const h = item.__h ?? 8;
    if (curX + w > 24) {
      curY += rowH;
      curX = 0;
      rowH = 0;
    }

    const pds = item.ds ?? defaultDs;
    const targets = (item.targets ?? []).map((t) => (t.datasource ? t : { ...t, datasource: pds }));

    const p = {
      id: id++,
      type: item.type,
      title: item.title,
      description: item.description ?? '',
      datasource: pds,
      gridPos: { h, w, x: curX, y: curY },
      fieldConfig: item.fieldConfig,
      options: item.options,
      targets,
    };
    if (item.transparent) p.transparent = true;
    panels.push(p);

    curX += w;
    rowH = Math.max(rowH, h);
  }

  const links = allDefs
    .filter((d) => d.uid !== def.uid && d.group === def.group)
    .map((d) => ({
      title: d.title.replace(/\s*\(.*\)\s*$/, ''),
      type: 'link',
      url: `/d/${d.uid}`,
      keepTime: true,
      includeVars: true,
      targetBlank: false,
    }));

  const requires = [
    ...BASE_REQUIRES,
    ...inputs.map((i) => ({ type: 'datasource', id: i.pluginId, name: i.pluginName, version: '1.0.0' })),
    ...(def.requires ?? []),
  ];

  return {
    __inputs: inputs,
    __requires: requires,
    annotations: {
      list: [
        {
          builtIn: 1,
          datasource: { type: 'grafana', uid: '-- Grafana --' },
          enable: true,
          hide: true,
          iconColor: 'rgba(0, 211, 255, 1)',
          name: 'Annotations & Alerts',
          type: 'dashboard',
        },
      ],
    },
    description: def.description ?? '',
    editable: true,
    fiscalYearStartMonth: 0,
    graphTooltip: 1,
    links,
    panels,
    refresh: def.refresh ?? '30s',
    schemaVersion: 39,
    tags: def.tags ?? ['reusable'],
    templating: { list: def.variables ?? [] },
    time: def.time ?? { from: 'now-6h', to: 'now' },
    timepicker: {},
    timezone: 'browser',
    title: def.title,
    uid: def.uid,
    version: 1,
    weekStart: '',
  };
}

function checkBalanced(expr) {
  const pairs = { ')': '(', ']': '[', '}': '{' };
  const stack = [];
  let quote = null;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (quote) {
      if (c === '\\') {
        i++;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      continue;
    }
    if ('([{'.includes(c)) stack.push(c);
    else if (')]}'.includes(c)) {
      const open = stack.pop();
      if (open !== pairs[c]) return `unbalanced "${c}" at position ${i}`;
    }
  }
  if (quote) return 'unterminated quote';
  if (stack.length) return `unclosed ${stack.join('')}`;
  return null;
}

const BALANCE_FIELDS = ['expr', 'rawSql', 'query', 'expression', 'sqlExpression', 'search'];

export function validateDashboard(dash) {
  const errs = [];
  if (!dash.uid || dash.uid.length > 40) errs.push(`uid invalid or too long: "${dash.uid}"`);

  const allowed = new Set((dash.__inputs ?? []).map((i) => `\${${i.name}}`));

  const ids = new Set();
  for (const p of dash.panels) {
    if (ids.has(p.id)) errs.push(`duplicate panel id ${p.id}`);
    ids.add(p.id);

    const g = p.gridPos;
    if (!g || g.x < 0 || g.y < 0 || g.w < 1 || g.h < 1 || g.x + g.w > 24) {
      errs.push(`panel "${p.title}" has invalid gridPos ${JSON.stringify(g)}`);
    }

    if (p.type === 'row' || p.type === 'text') continue;
    if (!p.targets || p.targets.length === 0) {
      errs.push(`panel "${p.title}" has no targets`);
      continue;
    }
    for (const t of p.targets) {
      const uid = t.datasource?.uid;
      if (!uid || !allowed.has(uid)) {
        errs.push(`panel "${p.title}" target ${t.refId} datasource uid "${uid}" is not one of ${[...allowed].join(', ')}`);
      }

      let hasContent = false;
      for (const f of BALANCE_FIELDS) {
        const v = t[f];
        if (typeof v === 'string' && v.trim()) {
          hasContent = true;
          const bal = checkBalanced(v);
          if (bal) errs.push(`panel "${p.title}" target ${t.refId}: ${bal} in ${f}: ${v}`);
        }
      }
      // Google Cloud Monitoring PromQL targets nest the expression in promQLQuery.expr
      if (t.promQLQuery && typeof t.promQLQuery.expr === 'string' && t.promQLQuery.expr.trim()) {
        hasContent = true;
        const bal = checkBalanced(t.promQLQuery.expr);
        if (bal) errs.push(`panel "${p.title}" target ${t.refId}: ${bal} in promQLQuery.expr: ${t.promQLQuery.expr}`);
      }
      // Azure Monitor Log Analytics targets nest the KQL query in azureLogAnalytics.query
      if (t.azureLogAnalytics && typeof t.azureLogAnalytics.query === 'string' && t.azureLogAnalytics.query.trim()) {
        hasContent = true;
        const bal = checkBalanced(t.azureLogAnalytics.query);
        if (bal) errs.push(`panel "${p.title}" target ${t.refId}: ${bal} in azureLogAnalytics.query: ${t.azureLogAnalytics.query}`);
      }
      if (typeof t.metricName === 'string' && t.metricName.trim()) hasContent = true;
      if (Array.isArray(t.metrics) && t.metrics.length) hasContent = true;
      if (!hasContent) errs.push(`panel "${p.title}" target ${t.refId} has no query content`);
    }
  }

  const varNames = (dash.templating?.list ?? []).map((v) => v.name);
  const dupes = varNames.filter((n, i) => varNames.indexOf(n) !== i);
  if (dupes.length) errs.push(`duplicate template variables: ${[...new Set(dupes)].join(', ')}`);

  return errs;
}
