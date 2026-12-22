import { row, text, ts, stat, table, qvar, mkInput } from '../../lib.mjs';

export const AZ_INPUT = mkInput('DS_AZURE_MONITOR', 'Azure Monitor', 'grafana-azure-monitor-datasource', 'Azure Monitor');
export const AZ_DS = { type: 'grafana-azure-monitor-datasource', uid: '${DS_AZURE_MONITOR}' };

// Azure Monitor Log Analytics target (KQL). $workspace is a workspace resource id from the
// Workspaces($subscription) variable.
const kql = (query, resultFormat = 'time_series') => ({
  queryType: 'Azure Log Analytics',
  azureLogAnalytics: {
    query,
    resources: ['$workspace'],
    resultFormat,
    dashboardTime: false,
    timeColumn: 'TimeGenerated',
    basicLogsQuery: false,
  },
});

const TF = '$__timeFilter(TimeGenerated)';
const BIN = 'bin(TimeGenerated, $__interval)';

export default {
  group: 'azure-monitor',
  slug: 'vm-logs-overview',
  uid: 'reusable-azure-monitor-overview',
  title: 'Azure VM & Log Analytics Overview (Azure Monitor)',
  description:
    'Azure Monitor dashboard over a Log Analytics workspace: Node/agent heartbeats and Perf-based CPU, memory, disk and network counters per computer, plus a latest-heartbeat inventory table. Uses $subscription and $workspace (Log Analytics workspaces) variables and KQL with $__timeFilter / $__interval.',
  tags: ['azure', 'azure-monitor', 'log-analytics', 'kql', 'vm', 'reusable', 'overview'],
  inputs: [AZ_INPUT],
  ds: AZ_DS,
  refresh: '1m',
  time: { from: 'now-6h', to: 'now' },
  variables: [
    qvar('subscription', 'Subscription', 'Subscriptions()', {
      ds: AZ_DS,
      plain: true,
      includeAll: false,
      multi: false,
      refresh: 1,
      sort: 1,
      definition: 'Subscriptions()',
    }),
    qvar('workspace', 'Log Analytics workspace', 'Workspaces($subscription)', {
      ds: AZ_DS,
      plain: true,
      includeAll: false,
      multi: false,
      refresh: 2,
      sort: 1,
      definition: 'Workspaces($subscription)',
    }),
  ],
  panels: [
    row('Workspace Summary'),

    stat('Heartbeating Computers', [kql('Heartbeat | where $__timeFilter(TimeGenerated) | summarize Computers = dcount(Computer)', 'table')], {
      unit: 'short',
      w: 8,
      h: 6,
      description: 'Distinct Computer count in the Heartbeat table for the range (dcount(Computer)). Heartbeat is written by Azure Monitor Agent / Log Analytics agent on every connected machine.',
      sparkline: false,
    }),
    stat('Avg CPU % (all computers)', [kql('Perf | where $__timeFilter(TimeGenerated) | where ObjectName == "Processor" and CounterName == "% Processor Time" | summarize AvgCPU = avg(CounterValue)', 'table')], {
      unit: 'percent',
      w: 8,
      h: 6,
      description: 'Average of Processor "% Processor Time" across all instances/computers in the range (Perf table; requires a Data Collection Rule or VM insights collecting Perf counters).',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 70 },
        { color: 'red', value: 90 },
      ],
    }),
    stat('Avg Memory % Used', [kql('Perf | where $__timeFilter(TimeGenerated) | where ObjectName == "Memory" and CounterName == "% Used Memory" and InstanceName == "_Total" | summarize AvgMem = avg(CounterValue)', 'table')], {
      unit: 'percent',
      w: 8,
      h: 6,
      description: 'Average Memory "% Used Memory" (_Total instance) across computers in the range (Perf table). Counter availability depends on the agents/DC Rule in the workspace.',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 80 },
        { color: 'red', value: 90 },
      ],
    }),

    row('VM Metrics over Time (Perf table)'),

    ts('CPU % by Computer', [
      kql('Perf | where $__timeFilter(TimeGenerated) | where ObjectName == "Processor" and CounterName == "% Processor Time" | summarize avg(CounterValue) by bin(TimeGenerated, $__interval), Computer'),
    ], {
      unit: 'percent',
      min: 0,
      max: 100,
      w: 12,
      h: 9,
      description: 'Processor "% Processor Time" averaged per $__interval bucket, grouped by Computer (Perf | where ObjectName == "Processor" and CounterName == "% Processor Time" | summarize avg(CounterValue) by bin(TimeGenerated, $__interval), Computer).',
    }),
    ts('Memory % Used by Computer', [
      kql('Perf | where $__timeFilter(TimeGenerated) | where ObjectName == "Memory" and CounterName == "% Used Memory" and InstanceName == "_Total" | summarize avg(CounterValue) by bin(TimeGenerated, $__interval), Computer'),
    ], {
      unit: 'percent',
      min: 0,
      max: 100,
      w: 12,
      h: 9,
      description: 'Memory "% Used Memory" (_Total) per Computer over $__interval buckets.',
    }),
    ts('Disk % Free Space by volume', [
      kql('Perf | where $__timeFilter(TimeGenerated) | where ObjectName == "LogicalDisk" and CounterName == "% Free Space" | summarize avg(CounterValue) by bin(TimeGenerated, $__interval), Computer, InstanceName'),
    ], {
      unit: 'percent',
      min: 0,
      max: 100,
      w: 12,
      h: 9,
      description: 'LogicalDisk "% Free Space" per Computer and InstanceName (volume). Falling toward 10-15% is the action threshold; counter collection depends on the DCR.',
    }),
    ts('Network Bytes Received/sec', [
      kql('Perf | where $__timeFilter(TimeGenerated) | where ObjectName == "Network Adapter" and CounterName == "Bytes Received/sec" | summarize avg(CounterValue) by bin(TimeGenerated, $__interval), Computer'),
    ], {
      unit: 'Bps',
      w: 12,
      h: 9,
      description: 'Network Adapter "Bytes Received/sec" per Computer. Object/counter names vary by agent (Windows vs Linux AMA) — verify in your workspace with: Perf | distinct ObjectName, CounterName.',
    }),

    row('Agent Health (Heartbeat table)'),

    ts('Heartbeat Count by Computer', [
      kql('Heartbeat | where $__timeFilter(TimeGenerated) | summarize Heartbeats = count() by bin(TimeGenerated, $__interval), Computer'),
    ], {
      unit: 'short',
      w: 12,
      h: 9,
      description: 'Heartbeat rows per $__interval bucket per Computer. A computer whose line drops to zero (or disappears) stopped reporting — agent down, machine off, or network/DCR problem.',
    }),
    table('Agents (latest heartbeat)', [
      kql('Heartbeat | where $__timeFilter(TimeGenerated) | summarize LastHeartbeat = max(TimeGenerated), OSType = any(OSType), Version = any(Version), Category = any(Category) by Computer | sort by LastHeartbeat desc', 'table'),
    ], {
      w: 12,
      h: 9,
      description: 'Latest heartbeat per Computer with OS type, agent version and category — an inventory/health table (Heartbeat | summarize max(TimeGenerated), any(OSType), any(Version) by Computer).',
    }),

    row('About this dashboard'),

    text(
      'Setup notes',
      [
        '## Azure Monitor dashboard notes',
        '',
        '- **Data source**: plugin `grafana-azure-monitor-datasource`, Grafana 12.3+ for the current data source. Authentication: service principal client secret, managed identity, or workload identity — see `grafana/provisioning/datasources/azure-monitor.yml`. Least-privilege role: **Monitoring Reader** (+ **Log Analytics Reader** for workspace queries).',
        '- **Variables**: `$subscription` uses the legacy `Subscriptions()` query and `$workspace` uses `Workspaces($subscription)` (returns workspace resource IDs used in `resources: ["$workspace"]`). Grafana migrates them to structured variable types when edited in the UI.',
        '- **Targets**: Log Analytics (KQL) targets are `queryType: "Azure Log Analytics"` with `azureLogAnalytics.query`, `resources`, `resultFormat` (`time_series` or `table`), `timeColumn: "TimeGenerated"`, `dashboardTime: false`. Time is filtered explicitly with `$__timeFilter(TimeGenerated)` and buckets use `bin(TimeGenerated, $__interval)`.',
        '- **Tables required**: `Heartbeat` and `Perf`. They are populated when machines are onboarded to Azure Monitor Agent with a Data Collection Rule (VM insights) or the legacy Log Analytics agent. An empty workspace shows *No data*, not errors.',
        '- **More KQL & metrics**: see `azure-monitor/kql-library.md` (Heartbeat, Perf, InsightsMetrics, AzureDiagnostics, App* tables, ContainerLogV2 / Kube* tables, Resource Graph) and `azure-monitor/metrics-library.md` (Azure Monitor platform metrics, builder target model).',
      ].join('\n'),
      { w: 24, h: 10 },
    ),
  ],
};
