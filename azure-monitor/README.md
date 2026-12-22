# Grafana × Azure Monitor — Template Pack

Azure VM / Log Analytics dashboard, KQL library and platform-metrics reference for the Grafana **Azure Monitor** data source (`pluginId: grafana-azure-monitor-datasource`).

```
azure-monitor/
  README.md                       ← you are here: auth/RBAC, query types, time-range rules, dashboard guide, troubleshooting
  kql-library.md                  KQL for Heartbeat, Perf, InsightsMetrics, AzureDiagnostics, App* tables, ContainerLogV2/Kube*, Resource Graph + Azure variables
  metrics-library.md              Azure Monitor platform metrics target model + metric reference per resource type
  dashboards/
    vm-logs-overview.json         Azure VM & Log Analytics Overview — 9 query panels (Log Analytics KQL) + notes card
```

Generated from [`tools/boards/azure-monitor/vm-logs-overview.mjs`](../tools/boards/azure-monitor/vm-logs-overview.mjs); rebuild with `node tools/build.mjs --group azure-monitor`.

> The current Azure Monitor data source (Metrics + Logs + Traces + Resource Graph) is available from **Grafana 12.3+**; older Grafana versions ship an earlier plugin with the same plugin ID and a compatible target model. See the official *Azure Monitor* data source docs for your Grafana version.

---

## 1. Query types (the mental model)

| `queryType` | What it queries | Main target fields |
|---|---|---|
| `"Azure Monitor"` | **Platform metrics** (CPU %, requests, storage bytes, …) | `azureMonitor` sub-object: resource URI, metric namespace, metric name, aggregation, time grain, dimension filters, allowed time grains |
| `"Azure Log Analytics"` | **Logs** via KQL over one or more workspaces | `azureLogAnalytics`: `query`, `resources[]` (workspace resource IDs), `resultFormat` (`logs`/`table`/`time_series`), `timeColumn` (default `TimeGenerated`), `dashboardTime`, `basicLogsQuery` |
| `"Azure Resource Graph"` | **Resource inventory** via KQL over ARM resources | `azureResourceGraph`: `query`, `subscriptions[]` |
| `"Azure Traces"` | **Application Insights traces** | `azureTraces`: `query`, `resources[]`, `filters`, `traceTypes`, `resultFormat` |

### Time range rules for Log Analytics (important)

- Grafana **always** sends the panel time range as the Log Analytics API **`timespan`** (`query` time span). Log Analytics restricts results to the **overlap** of `timespan` and any time filter inside the KQL.
- With `dashboardTime: false` (**Query** mode, the default) your KQL should contain its own time condition — the portable choice is the macro: `| where $__timeFilter(TimeGenerated)`.
- With `dashboardTime: true` (**Dashboard** mode) Grafana injects a filter on `timeColumn` (`TimeGenerated` by default) from the dashboard range — then you can omit the explicit filter.
- `$__timeFilter(col)`, `$__timeFrom()`, `$__timeTo()`, `$__contains`, `$__interval` are supported in KQL.

The shipped dashboard uses `dashboardTime: false` + explicit `$__timeFilter(TimeGenerated)` so every panel is self-describing.

---

## 2. Authentication and permissions

| Method | Use when |
|---|---|
| **Client secret** (service principal / app registration) | default for servers; `azureAuthType: clientsecret` |
| **Managed Identity** (system/user-assigned) | Grafana on Azure VM/AKS with a managed identity |
| **Workload Identity** | AKS with federated credentials (`azureAuthType: workloadidentity`) |
| Current user | per-user OAuth (not for shared dashboards) |

Supporting clouds: Azure public (`azuremonitor`), Azure China (`azuremonitorchina`), Azure US Government (`azuremonitorusgovernment`).

Least-privilege roles:

- **Monitoring Reader** — read platform metrics, metric namespaces/definitions, activity log.
- **Log Analytics Reader** — run KQL against workspaces (Reader is enough for queries; `Log Analytics Reader` adds saved searches).
- **Reader** on subscriptions/resource groups for Resource Graph and resource pickers.
- Application Insights trailing queries also need access to the App Insights component resource.

Provisioning file: [`../grafana/provisioning/datasources/azure-monitor.yml`](../grafana/provisioning/datasources/azure-monitor.yml) (uid `ds-azure-monitor`).

---

## 3. Before you import

1. **Data source** saved and *Save & test* OK.
2. **A Log Analytics workspace** with data: machines reporting to `Heartbeat`, and `Perf` counters collected by Azure Monitor Agent + Data Collection Rule (VM insights) or the legacy Log Analytics agent.
3. **Import** `azure-monitor/dashboards/vm-logs-overview.json` → map `${DS_AZURE_MONITOR}` → pick `$subscription` and `$workspace` in the variables.

---

## 4. Dashboard: `vm-logs-overview.json`

### 4.1 Variables (legacy template-variable functions)

| Variable | Query | Notes |
|---|---|---|
| `$subscription` | `Subscriptions()` | subscriptions visible to the credentials |
| `$workspace` | `Workspaces($subscription)` | Log Analytics workspaces in the subscription (resource IDs) |

These function-style queries are documented legacy syntax and are migrated to structured variable types (subscription / workspace pickers) when edited in the UI.

### 4.2 Panels

All targets are `queryType: "Azure Log Analytics"`, `resources: ["$workspace"]`, `dashboardTime: false`, `timeColumn: "TimeGenerated"`.

| Row | Panel | Type | KQL (abbreviated) | Reading it |
|---|---|---|---|---|
| Workspace Summary | Heartbeating Computers | stat | `Heartbeat \| where $__timeFilter(TimeGenerated) \| summarize Computers = dcount(Computer)` | agent coverage; drops = machines stopped reporting |
| | Avg CPU % (all computers) | stat | `Perf … ObjectName == "Processor" and CounterName == "% Processor Time" \| summarize AvgCPU = avg(CounterValue)` | yellow 70, red 90 |
| | Avg Memory % Used | stat | `Perf … ObjectName == "Memory" and CounterName == "% Used Memory" and InstanceName == "_Total" \| summarize AvgMem = avg(CounterValue)` | yellow 80, red 90 |
| VM Metrics | CPU % by Computer | timeseries | `summarize avg(CounterValue) by bin(TimeGenerated, $__interval), Computer` | per-VM CPU trend |
| | Memory % Used by Computer | timeseries | same shape on Memory counters | per-VM memory pressure |
| | Disk % Free Space by volume | timeseries | `LogicalDisk` `% Free Space` grouped by `Computer, InstanceName` | cheapest problem to predict (disk full) |
| | Network Bytes Received/sec | timeseries | `Network Adapter` `Bytes Received/sec` by Computer | throughput per VM (unit Bps) |
| Agent Health | Heartbeat Count by Computer | timeseries | `Heartbeat … summarize Heartbeats = count() by bin(TimeGenerated, $__interval), Computer` | a line vanishing = agent/machine down |
| | Agents (latest heartbeat) | table | `Heartbeat … summarize LastHeartbeat = max(TimeGenerated), OSType = any(OSType), Version = any(Version) by Computer` | inventory + agent versions |

Counter names differ between Windows and Linux agents and depend on the Data Collection Rule. To list what your workspace actually collects, run in Log Analytics or *Explore*: `Perf | distinct ObjectName, CounterName`.

### 4.3 Reading it like an operator

1. **Heartbeating Computers** compared to your VM count → immediate coverage gap; **Agents (latest heartbeat)** shows which machine/agent version is silent.
2. **CPU / Memory by Computer** — one VM diverging is a workload or leak on that VM; many VMs rising together is a shared dependency or batch window.
3. **Disk % Free Space** — act before 10%; per-volume (`InstanceName`) tells you exactly which disk.
4. For deep dives pivot to **Log Analytics / Resource Graph** queries in [`kql-library.md`](kql-library.md) and platform metrics in [`metrics-library.md`](metrics-library.md).

---

## 5. Provisioning checklist

- [ ] Service principal/identity granted **Monitoring Reader** + **Log Analytics Reader** at subscription scope (or resource-group scope).
- [ ] Data source saved; *Save & test* passes; default subscription set.
- [ ] Variables `$subscription` and `$workspace` populate.
- [ ] Machines onboarded to AMA with a DCR collecting `Heartbeat` + `Perf` counters (Processor, Memory, LogicalDisk, Network Adapter).
- [ ] Dashboard imported with `${DS_AZURE_MONITOR}` mapped.
- [ ] Refresh ≥ 1m; Log Analytics queries are billed by data scanned (use range-limited KQL, avoid `search *` in dashboards).

## 6. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| *Failed to authenticate* / `AADSTS…` | Wrong tenant/client/secret or expired secret | Re-enter credentials; check app registration secret expiry; verify `tenantId`, `clientId`, `subscriptionId` |
| *AuthorizationFailed* / empty variable lists | Missing RBAC for the identity | Grant Monitoring Reader + Log Analytics Reader (Reader for Resource Graph) at the subscription |
| Variables `$subscription` / `$workspace` empty | Legacy function not evaluated (older/newer plugin?) or no access | Check the data source *Settings* "Use legacy variable format" toggle in older plugin versions; verify access; alternatively create custom variables with literal subscription/workspace IDs |
| Panels *No data* | Workspace has no `Heartbeat`/`Perf` rows in range, or counters differ | Run `Heartbeat | take 5` in Explore; `Perf | distinct ObjectName, CounterName` to discover counters |
| Query returns data in Log Analytics but not Grafana | Time filter too narrow or `$__timeFilter` not supported in your Grafana | Remove the explicit filter temporarily (Grafana still applies `timespan`), or set `dashboardTime: true` |
| KQL syntax error near `$__timeFilter` | Query pasted into a non-Azure data source or KQL run outside Grafana | Macros are expanded by Grafana only — in Log Analytics portal use `ago(6h)` |
| Basic logs table not queried | `basicLogsQuery` false and table is Basic plan | Set the target's *Basic logs* option / `basicLogsQuery: true` for that query |
| Trace panels empty | `Azure Traces` requires an Application Insights resource + `traceTypes` / `filters` | See [`kql-library.md` §7](kql-library.md#7-application-insights-tables-app) for App Insights tables and §11 for Resource Graph |
| High cost on dashboards | KQL scans large tables every refresh | Restrict tables & time (`where $__timeFilter(TimeGenerated)` first), use `materialize()`, summary rules, or pre-aggregated `InsightsMetrics` |

## 7. Extending

Edit [`tools/boards/azure-monitor/vm-logs-overview.mjs`](../tools/boards/azure-monitor/vm-logs-overview.mjs) (`kql(query, resultFormat)`) and run:

```bash
node tools/build.mjs --group azure-monitor
```

KQL recipes: [`kql-library.md`](kql-library.md). Platform metric targets: [`metrics-library.md`](metrics-library.md). Grafana basics: [`../grafana/README.md`](../grafana/README.md), [`../grafana/cheatsheet.md`](../grafana/cheatsheet.md).
