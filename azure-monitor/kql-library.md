# KQL Library — Azure Monitor (Log Analytics & Resource Graph)

Copy-paste KQL for the Grafana **Azure Monitor** data source. Two places KQL is used:

- **Log Analytics targets** — `queryType: "Azure Log Analytics"` with `azureLogAnalytics.resources: ["$workspace"]` (workspace resource IDs). Tables: `Heartbeat`, `Perf`, `InsightsMetrics`, `AzureDiagnostics`, `App*`, `ContainerLogV2`, `Kube*`, `Syslog`, `Event`, `SecurityEvent`, …
- **Resource Graph targets** — `queryType: "Azure Resource Graph"` with `azureResourceGraph.subscriptions`. Tables: `resources`, `resourcecontainers`, `advisorresources`, `healthresources`, … (Azure Resource Graph schema).

> **Portal vs Grafana:** inside Grafana use the macros `$__timeFilter(TimeGenerated)`, `$__interval`, `$__timeFrom()`, `$__timeTo()`, `$__contains`. When pasting a query directly into the Azure portal / Log Analytics playground, replace `$__timeFilter(TimeGenerated)` with `TimeGenerated > ago(6h)` (or any `datetime` literal) and `$__interval` with a fixed bin such as `5m`.

---

## 1. KQL in 10 minutes

| Clause | Purpose | Example |
|---|---|---|
| `Table` | start from one table | `Heartbeat` |
| `\| where` | row filter (put the **time filter first**) | `\| where TimeGenerated > ago(1h) and OSType == "Linux"` |
| `\| extend` | add calculated columns | `\| extend CpuPct = round(CounterValue, 1)` |
| `\| project` | pick / rename / reorder columns | `\| project TimeGenerated, Computer, CpuPct` |
| `\| summarize` | aggregate — `by` produces one row per group | `\| summarize AvgCPU = avg(CounterValue) by Computer` |
| `bin(col, step)` | time bucketing | `by bin(TimeGenerated, $__interval), Computer` |
| `\| sort by … desc` / `\| top N by …` | ordering | `\| top 10 by AvgCPU desc` |
| `\| take N` | cheap sample for debugging | `\| take 5` |
| `\| distinct col` | unique values (discover counters/columns) | `Perf \| distinct ObjectName, CounterName` |
| `\| render timechart` | chart hint for the portal (Grafana picks the panel type) | — |

**Result shape for Grafana time series:** a Log Analytics target with `resultFormat: "time_series"` needs a `TimeGenerated` column (time axis) plus at least one numeric column per series. Columns that identify a series (e.g. `Computer`) become the series name. With `resultFormat: "table"`, Grafana renders the raw tabular result (use for inventory/summary tables).

Handy scalar functions: `ago(15m)`, `now()`, `todatetime("2026-01-01")`, `round()`, `tostring()`, `parse_json()`, `iff()`, `case()`, `coalesce()`, `todynamic()`, `format_datetime()`, `datetime_diff()`. String operators: `==`, `!=`, `=~` (case-insensitive eq), `contains`, `has`, `startswith`, `endswith`, `matches regex` (and `!`-negations: `!contains`, `!has`, …).

---

## 2. Time macros and binning

| Macro / pattern | Expands to | Notes |
|---|---|---|
| `\| where $__timeFilter(TimeGenerated)` | `TimeGenerated ≥ from and ≤ to` | canonical range filter when `dashboardTime: false` |
| `$\_\_timeFrom()` / `$\_\_timeTo()` | range start / end as UTC datetime literal | for `between ($__timeFrom() .. $__timeTo())` or `datetime_diff("minute", $__timeTo(), StartTime)` |
| `$\_\_interval` | Grafana interval (e.g. `2m`) | `bin(TimeGenerated, $__interval)` — for ≤1h ranges Grafana usually picks seconds like `30s`, still valid in `bin()` |
| `$\_\_contains(col, 'a','b')` or `in ($var)` | multi-value list expansion | with variables: `Computer in ($computer)`; use `$\_\_contains` for large lists |
| `dashboardTime: true` | Grafana injects `where timeColumn between (…)` | then omit the explicit `\| where $__timeFilter(...)` |

Rule of thumb: **time filter first**, then ObjectName/CounterName equality filters (cheapest → most expensive), then `summarize`.

---

## 3. Agent Health — `Heartbeat`

Written every ~1 minute by Azure Monitor Agent (AMA) / Log Analytics agent. Columns: `TimeGenerated`, `Computer`, `OSType`, `Version`, `Category`, `ComputerIP`, `RemoteIP`, `ResourceId`, `SourceComputerId`, `ManagementGroupName`.

```kql
-- Compliant machines (heartbeat in the last 5 minutes)
Heartbeat
| where $__timeFilter(TimeGenerated)
| where TimeGenerated > ago(5m)
| summarize LastHeartbeat = max(TimeGenerated) by Computer, OSType, Version, _ResourceId
| extend Status = iff(LastHeartbeat > ago(6m), "Healthy", "Stale")
| order by LastHeartbeat asc

-- Count per bucket per computer (drop-outs become visible gaps)
Heartbeat
| where $__timeFilter(TimeGenerated)
| summarize Heartbeats = count() by bin(TimeGenerated, $__interval), Computer

-- Agent version distribution (find old agents to upgrade)
Heartbeat
| where TimeGenerated > ago(1d)
| summarize Machines = dcount(Computer) by Version, OSType
| order by Machines desc

-- Newly onboarded machines (first seen in range)
Heartbeat
| where $__timeFilter(TimeGenerated)
| summarize FirstSeen = min(TimeGenerated) by Computer
| where FirstSeen > $__timeFrom()
```

> `Computer` is the display name. Use `_ResourceId` (full ARM resource ID) when you need the exact VM/AKS node — names can collide across subscriptions.

---

## 4. Performance — `Perf`

Columns: `TimeGenerated`, `Computer`, `ObjectName`, `CounterName`, `InstanceName`, `CounterValue`, `_ResourceId`. **Always discover what is collected:**

```kql
Perf | summarize Rows = count() by ObjectName, CounterName | order by Rows desc
```

### 4.1 CPU

```kql
-- Per computer, averaged per interval
Perf
| where $__timeFilter(TimeGenerated)
| where ObjectName == "Processor" and CounterName == "% Processor Time" and InstanceName == "_Total"
| summarize CPU = avg(CounterValue) by bin(TimeGenerated, $__interval), Computer

-- Top 10 most CPU-hungry computers in the range
Perf
| where $__timeFilter(TimeGenerated)
| where ObjectName == "Processor" and CounterName == "% Processor Time" and InstanceName == "_Total"
| summarize AvgCPU = avg(CounterValue) by Computer
| top 10 by AvgCPU desc
```

### 4.2 Memory

```kql
-- % used (Windows AMA / VM insights)
Perf
| where $__timeFilter(TimeGenerated)
| where ObjectName == "Memory" and CounterName == "% Used Memory" and InstanceName == "_Total"
| summarize MemPct = avg(CounterValue) by bin(TimeGenerated, $__interval), Computer

-- Available MBytes (Windows)
Perf
| where TimeGenerated > ago(1h)
| where ObjectName == "Memory" and CounterName == "Available MBytes"
| summarize AvgAvailableMB = avg(CounterValue) by Computer

-- Linux AMA: "Available MBytes" is not collected; use VM insights InsightsMetrics
InsightsMetrics
| where TimeGenerated > ago(1h)
| where Origin == "vm.azm.ms" and Namespace == "Memory" and MetricName == "AvailableMB"
| summarize AvgAvailableMB = avg(Val) by Computer = tostring(Tags["vm.azm.ms/machineName"])
```

### 4.3 Disk

```kql
-- Free space % per volume (Windows: "% Free Space"; keep InstanceName to separate volumes)
Perf
| where $__timeFilter(TimeGenerated)
| where ObjectName == "LogicalDisk" and CounterName == "% Free Space"
| summarize FreePct = avg(CounterValue) by bin(TimeGenerated, $__interval), Computer, InstanceName

-- Disk latency (seconds per operation), Windows
Perf
| where $__timeFilter(TimeGenerated)
| where ObjectName == "LogicalDisk" and CounterName == "Avg. Disk sec/Transfer"
| summarize AvgSecPerIO = avg(CounterValue) by bin(TimeGenerated, $__interval), Computer, InstanceName

-- Disk IOPS read + write (VM insights InsightsMetrics, works on Windows & Linux)
InsightsMetrics
| where $__timeFilter(TimeGenerated)
| where Namespace == "LogicalDisk" and MetricName in ("DiskReadsPerSec", "DiskWritesPerSec")
| summarize IOPS = avg(Val) by bin(TimeGenerated, $__interval), Computer, MetricName

-- Linux AMA: "% Used Inodes" / "Disk Transfers/sec" etc. — check what exists
Perf
| where ObjectName in ("Logical Disk", "Filesystem")
| summarize Rows = count() by ObjectName, CounterName, InstanceName
```

### 4.4 Network

```kql
-- Bytes received per second per computer
Perf
| where $__timeFilter(TimeGenerated)
| where ObjectName == "Network Adapter" and CounterName == "Bytes Received/sec"
| summarize BpsIn = avg(CounterValue) by bin(TimeGenerated, $__interval), Computer

-- Both directions (VM insights; metric names NetworkInBytesPerSec / NetworkOutBytesPerSec)
InsightsMetrics
| where $__timeFilter(TimeGenerated)
| where Namespace == "Network" and MetricName in ("NetworkInBytesPerSec", "NetworkOutBytesPerSec")
| summarize Bps = avg(Val) by bin(TimeGenerated, $__interval), Computer, MetricName
```

---

## 5. VM insights — `InsightsMetrics`

`InsightsMetrics` is the pre-aggregated 1-minute table written by VM insights through a Data Collection Rule. Schemaless: `Namespace`, `MetricName`, `Val`, `Tags` (dynamic), `Computer`, `Origin`. Typical `Namespace` values: `Processor`, `Memory`, `LogicalDisk`, `Network`, `VMComputer`, `KubePod`, `KubeNode`, …. Query it with `Tags["vm.azm.ms/…"]`.

```kql
-- Available memory % (Linux + Windows)
InsightsMetrics
| where $__timeFilter(TimeGenerated)
| where Origin == "vm.azm.ms" and Namespace == "Memory" and MetricName == "AvailableMB"
| extend TotalMB = toreal(Tags["vm.azm.ms/total"])
| summarize AvailPct = 100.0 - avg(100.0 * Val / TotalMB) by bin(TimeGenerated, $__interval), Computer

-- Free space % per mount/volume
InsightsMetrics
| where $__timeFilter(TimeGenerated)
| where Origin == "vm.azm.ms" and Namespace == "LogicalDisk" and MetricName == "FreeSpacePercentage"
| summarize FreePct = avg(Val) by bin(TimeGenerated, $__interval), Computer, Disk = tostring(Tags["vm.azm.ms/mountId"])

-- CPU %, by VM (Processor namespace, UtilizationPercentage)
InsightsMetrics
| where $__timeFilter(TimeGenerated)
| where Namespace == "Processor" and MetricName == "UtilizationPercentage"
| summarize CPU = avg(Val) by bin(TimeGenerated, $__interval), Computer
```

List everything available: `InsightsMetrics | where TimeGenerated > ago(1d) | summarize count() by Namespace, MetricName | order by count_ desc`.

---

## 6. Azure resource logs — `AzureDiagnostics`, `AzureMetrics`

**Diagnostic settings** send resource logs into a Log Analytics workspace. Resource-specific tables (preferred in newer workspaces) are named after the resource, e.g. `AppServiceHTTPLogs`, `AppServiceConsoleLogs`, `AKSAudit`, `AzureFirewallApplicationRule`, `SQLSecurityAuditEvents`. Legacy workspaces put everything in the single **`AzureDiagnostics`** table with `Category`, `ResourceType`, `Resource`, `ResourceId`, `OperationName`, `ResultType`, plus dynamic columns like `requestUri_s`, `httpStatusCode_d`.

```kql
-- What is landing in AzureDiagnostics right now
AzureDiagnostics
| where TimeGenerated > ago(1h)
| summarize Rows = count(), LastSeen = max(TimeGenerated) by Category, ResourceType
| order by Rows desc

-- HTTP 5xx from Application Gateway / App Service
AzureDiagnostics
| where $__timeFilter(TimeGenerated)
| where Category in ("ApplicationGatewayAccessLog", "AppServiceHTTPLogs")
| where toint(httpStatusCode_d) >= 500
| summarize Errors = count() by bin(TimeGenerated, $__interval), Resource

-- Any failed operation (audit/control plane)
AzureDiagnostics
| where $__timeFilter(TimeGenerated)
| where ResultType != "Success" and ResultType != "Started"
| summarize Failures = count() by bin(TimeGenerated, $__interval), ResourceType, OperationName, Resource

-- Activity log (subscription control-plane events) — built-in table
AzureActivity
| where $__timeFilter(TimeGenerated)
| where ActivityStatusValue == "Failure"
| summarize Events = count() by bin(TimeGenerated, $__interval), OperationNameValue, Caller
```

> **Prefer platform metrics for rate/CPU/latency KPIs** when a metric exists (`metrics-library.md`); use logs for *events*: what failed, who did it, error messages, request IDs.

---

## 7. Application Insights tables (`App*`)

App Insights log tables are also standard Log Analytics tables. `AppMetrics` / `customMetrics` for custom metrics, `AppTraces` / `traces` and `AppRequests` / `requests` are **aliases** — both names work in Log Analytics; classic App Insights resources expose `requests`, `exceptions`, `dependencies`, `traces`.

```kql
-- Request rate and p95 latency per operation
AppRequests
| where $__timeFilter(TimeGenerated)
| summarize Requests = count(), P95ms = percentile(DurationMs, 95) by bin(TimeGenerated, $__interval), Name

-- Failure rate per operation
AppRequests
| where $__timeFilter(TimeGenerated)
| summarize Requests = count(), Failures = countif(Success == false) by bin(TimeGenerated, $__interval), Name
| extend FailureRate = round(100.0 * Failures / Requests, 2)

-- Exceptions by type and message (top 10)
AppExceptions
| where $__timeFilter(TimeGenerated)
| summarize Count = count() by ExceptionType, OuterMessage, ProblemId
| top 10 by Count desc

-- Slow dependencies (external calls)
AppDependencies
| where $__timeFilter(TimeGenerated)
| where Success == false or DurationMs > 1000
| summarize Calls = count(), P95ms = percentile(DurationMs, 95), Failed = countif(Success == false) by Target, Name, Type
| order by P95ms desc

-- Trace logs for one operation ID (drill-down from a failure)
AppTraces
| where TimeGenerated > ago(1h)
| where OperationId == "00000000000000000000000000000000" // replace
| order by TimeGenerated asc
| project TimeGenerated, SeverityLevel, Message, AppRoleName, OperationId
```

Typical column names (`AppRequests`): `TimeGenerated`, `Name`, `Success`, `ResultCode`, `DurationMs`, `Url`, `AppRoleName`, `OperationId`, `ClientIP`; typical dimension columns in the `AppMetrics`/`customMetrics` table are `Name`, `Value`, `Properties` (dynamic). Check real columns with `AppRequests | getschema` in Explore.

---

## 8. Containers and Kubernetes — `ContainerLogV2`, `Kube*`

Container insights writes (when enabled via DCR): `ContainerLogV2` (recommended), `KubePodInventory`, `KubeNodeInventory`, `KubeEvents`, `KubeServices`, `KubePodWorkloads`, `InsightsMetrics` (Namespace `KubePod`/`KubeNode`/`Kubelet`), and `ContainerInventory`, `ContainerNodeInventory`.

```kql
-- Log volume per container
ContainerLogV2
| where $__timeFilter(TimeGenerated)
| summarize Lines = count() by bin(TimeGenerated, $__interval), ContainerName = PodName

-- Error lines per pod (LogLevel values are Verbose/Info/Warning/Error; also filter the text)
ContainerLogV2
| where $__timeFilter(TimeGenerated)
| where LogLevel in ("Error", "Critical", "Fatal") or LogMessage contains "ERROR"
| summarize Errors = count() by bin(TimeGenerated, $__interval), PodNamespace, PodName

-- Pod restarts (container restart count from Pod inventory)
KubePodInventory
| where $__timeFilter(TimeGenerated)
| where ContainerRestartCount > 0
| summarize Restarts = max(ContainerRestartCount) by PodNamespace, Name, ContainerName

-- Pod phase / readiness snapshot
KubePodInventory
| where TimeGenerated > ago(10m)
| summarize arg_max(TimeGenerated, *) by Name
| summarize Pods = count() by PodStatus, PodNamespace

-- Kubernetes events (OOMKilled, FailedScheduling, BackOff…)
KubeEvents
| where $__timeFilter(TimeGenerated)
| where KubeEventType in ("Warning", "Error")
| summarize Events = count() by bin(TimeGenerated, $__interval), Reason, ObjectKind, Name
| order by Events desc

-- Node CPU / memory usage (container insights node metrics in InsightsMetrics)
InsightsMetrics
| where $__timeFilter(TimeGenerated)
| where Namespace == "KubeNode" or Namespace == "Kubelet"
| summarize Avg = avg(Val) by bin(TimeGenerated, $__interval), MetricName, Node = tostring(Tags["vm.azm.ms/machineName"])
```

> Column names vary with the container insights schema version (e.g. `ContainerName` vs `PodName`, `LogLevel`); run `ContainerLogV2 | take 1` / `getschema` in Explore to confirm before relying on a column in alert rules.

---

## 9. Host logs — `Syslog`, `Event`, `SecurityEvent`

```kql
-- Linux syslog by severity and facility
Syslog
| where $__timeFilter(TimeGenerated)
| where SeverityLevel in ("err", "crit", "alert", "emerg")
| summarize Events = count() by bin(TimeGenerated, $__interval), HostName, Facility, SeverityLevel

-- Windows event log errors / warnings
Event
| where $__timeFilter(TimeGenerated)
| where EventLevelName in ("Error", "Critical")
| summarize Events = count() by bin(TimeGenerated, $__interval), Computer, Source, EventID

-- Windows service crashes or unexpected shutdowns (EventID 7031/7034/6008)
Event
| where $__timeFilter(TimeGenerated)
| where EventID in (7031, 7034, 6008)
| project TimeGenerated, Computer, EventID, RenderedDescription

-- Security: failed logons (Windows 4625), grouped by account / source IP
SecurityEvent
| where $__timeFilter(TimeGenerated)
| where EventID == 4625
| summarize Failures = count() by bin(TimeGenerated, $__interval), Account, IpAddress
| order by Failures desc

-- Linux auth failures via syslog
Syslog
| where $__timeFilter(TimeGenerated)
| where Facility == "auth" or Facility == "authpriv"
| where SyslogMessage contains "Failed password" or SyslogMessage contains "Invalid user"
| summarize Failures = count() by bin(TimeGenerated, $__interval), HostName
```

> `Event`, `Syslog`, `SecurityEvent` are populated only when the matching DCR data source (Windows Event Logs / Syslog / Security Events) is configured on the AMA.

---

## 10. Patterns operators ask for

```kql
-- Compare this hour to the previous hour (per computer CPU)
let cur = Perf
| where TimeGenerated between (ago(1h) .. now())
| where ObjectName == "Processor" and CounterName == "% Processor Time" and InstanceName == "_Total"
| summarize Cur = avg(CounterValue) by Computer;
let prev = Perf
| where TimeGenerated between (ago(2h) .. ago(1h))
| where ObjectName == "Processor" and CounterName == "% Processor Time" and InstanceName == "_Total"
| summarize Prev = avg(CounterValue) by Computer;
cur
| join kind=leftouter prev on Computer
| extend DeltaPct = round(Cur - Prev, 1)
| order by DeltaPct desc

-- Quiet machines: computers that reported yesterday but not in the last 15 min
let seen = Heartbeat | where TimeGenerated > ago(1d) | distinct Computer;
Heartbeat
| where TimeGenerated > ago(15m)
| distinct Computer
| join kind=rightanti seen on Computer

-- Error budget style: failure ratio over the range (single value)
AppRequests
| where TimeGenerated between ($__timeFrom() .. $__timeTo())
| summarize Total = count(), Failed = countif(Success == false)
| extend FailurePct = round(100.0 * Failed / iif(Total == 0, 1, Total), 2)

-- Alerting-style check: disks below 10% free (latest value per computer/volume)
Perf
| where TimeGenerated > ago(15m)
| where ObjectName == "LogicalDisk" and CounterName == "% Free Space"
| summarize LastFree = min(CounterValue) by Computer, InstanceName
| where LastFree < 10

-- Materialize expensive subquery (reuse the result in a join)
let recent = materialize(
    Heartbeat | where TimeGenerated > ago(1h) | summarize LastSeen = max(TimeGenerated) by Computer
);
recent | where LastSeen < ago(10m)
```

**Performance rules:** filter the time column and one indexed column (`Computer`, `ResourceId`, `_ResourceId`) whenever possible; `summarize` before `join`; avoid `search *`, `union *`, and `parse` over huge ranges; use `take` while developing; aggregate at the source with summary rules / `materialized_view` only when a dashboard is too expensive. Log Analytics **Basic logs** plan tables are queried only when the target sets `basicLogsQuery: true`.

---

## 11. Resource Graph basics (`queryType: "Azure Resource Graph"`)

Resource Graph is a fast read-only inventory database over ARM resources; it is **not** Log Analytics data. Target shape:

```json
{
  "queryType": "Azure Resource Graph",
  "azureResourceGraph": { "query": "Resources | summarize count() by type", "subscriptions": ["$subscription"] }
}
```

```kql
-- Count resources by type (and check which are unhealthy)
Resources
| summarize Total = count() by type
| order by Total desc

-- Non-running VMs
Resources
| where type =~ "microsoft.compute/virtualmachines"
| extend PowerState = tostring(properties.extended.instanceView.powerState.code)
| where PowerState != "PowerState/running"
| project name, resourceGroup, subscriptionId, PowerState, location

-- VMs with a public IP (inventory exposure check)
Resources
| where type =~ "microsoft.network/publicipaddresses"
| where isnotempty(properties.ipAddress)
| project name, resourceGroup, ip = properties.ipAddress, sku = sku.name, location

-- Tag coverage (resources missing the "owner" / "env" tag)
Resources
| where isnull(tags["env"]) or isnull(tags["owner"])
| summarize Missing = count() by type
| order by Missing desc

-- Storage accounts not enforcing HTTPS-only or public network access
Resources
| where type =~ "microsoft.storage/storageaccounts"
| extend HttpsOnly = properties.supportsHttpsTrafficOnly, PublicNet = properties.publicNetworkAccess
| where HttpsOnly != true or PublicNet == "Enabled"
| project name, resourceGroup, HttpsOnly, PublicNet, location

-- Orphaned disks (managed disks not attached to a VM)
Resources
| where type =~ "microsoft.compute/disks"
| where properties.diskState == "Unattached"
| project name, resourceGroup, sizeGB = properties.diskSizeGB, sku = sku.name

-- Resource containers (subscriptions / resource groups inventory)
resourcecontainers
| where type == "microsoft.resources/subscriptions/resourcegroups"
| project name, subscriptionId, location, tags

-- Patch/health data (join with resourcehealth table is limited; use healthresources where enabled)
healthresources
| where type =~ "microsoft.resourcehealth/availabilitystatuses"
| where properties.availabilityState != "Available"
| project name, properties.availabilityState, properties.summary
```

Resource Graph charts for time series are not a natural fit (no `TimeGenerated` column) — use it for **inventory tables** (`resultFormat: "table"` via the table panel) and for variables (resource pickers). More tables: `advisorresources` (Azure Advisor recommendations, `properties.recommendationTypeId`, `properties.impact`), `policyresources`.

---

## 12. Template variables for Azure

Grafana's Azure Monitor data source supports **legacy function queries** (plain strings, used by the shipped dashboard) and **structured variable types** (pickers, selected in the UI via *Query type: Subscriptions / Resource Groups / Log Analytics Workspaces / Namespaces / Resource Names / Metric Namespace / Metric Names / …*).

| Legacy function | Returns | Typical use |
|---|---|---|
| `Subscriptions()` | subscription IDs visible to the credential | `$subscription` |
| `ResourceGroups($subscription)` | resource groups in one or all subscriptions | `$rg` |
| `Workspaces($subscription)` | Log Analytics workspaces (resource IDs + names) | `$workspace` for `resources: ["$workspace"]` |
| `ResourceNames($subscription, $rg, microsoft.compute/virtualmachines)` | ARM resource IDs for a resource type | metric / KQL `_ResourceId` filter |
| `Namespaces($subscription, $rg)` | resource namespaces (for metrics) | `$namespace` |
| `MetricNames($subscription, $rg, "microsoft.compute/virtualmachines", $resource, "Microsoft.Compute/virtualMachines", "azuremonitor")` | metric names for a namespace | metric dropdown |
| `MetricNamespace($subscription, $rg, "microsoft.compute/virtualmachines", $resource)` | namespaces | — |
| `regions($subscription)` | available Azure regions | region picker |
| `locations($subscription, $rg, "microsoft.compute/virtualmachines")` | locations of a resource type | — |
| `subscriptions()` / `resourceGroups()` / `workspaces()` lowercase aliases | same as above | older dashboards |

Use in queries:

```kql
Perf
| where $__timeFilter(TimeGenerated)
| where _ResourceId in ($vm)           -- $vm = ResourceNames(...) multi-value variable
| where ObjectName == "Processor" and CounterName == "% Processor Time"
| summarize avg(CounterValue) by bin(TimeGenerated, $__interval), Computer
```

Notes:

- Legacy variables are stored as `"query": "Subscriptions()"` (plain string) with `"definition"` set to the same string — exactly what `tools/boards/azure-monitor/vm-logs-overview.mjs` emits via `qvar(..., { plain: true })`.
- If your Grafana version shows them empty, open the variable → choose the structured query type and re-select the subscription/workspace; the JSON shape differs per Grafana version, so it is safer to make the change in the UI.
- For multi-value variables used in KQL, prefer `in ($var)` (Grafana expands it to a comma-separated list; with *All* selected it becomes all values) and `$__contains(column, $var)` for very large lists.

---

## 13. Quick reference

| I want… | Table | Pattern |
|---|---|---|
| Are VMs/agents reporting? | `Heartbeat` | `summarize max(TimeGenerated) by Computer` |
| CPU / memory / disk / network per VM | `Perf` (or `InsightsMetrics`) | `where ObjectName/CounterName … summarize avg(CounterValue) by bin(TimeGenerated, $__interval), Computer` |
| VM insights pre-aggregated | `InsightsMetrics` | `Namespace`, `MetricName`, `Val`, `Tags["vm.azm.ms/…"]` |
| Azure resource diagnostics | `AzureDiagnostics` / resource-specific | `Category`, `ResourceType`, `ResultType` |
| Control-plane / audit | `AzureActivity` | `OperationNameValue`, `ActivityStatusValue`, `Caller` |
| App requests / errors / traces | `AppRequests`, `AppExceptions`, `AppDependencies`, `AppTraces` | `Success`, `DurationMs`, `ResultCode`, `OperationId` |
| Container logs | `ContainerLogV2` | `PodName`, `LogLevel`, `LogMessage` |
| Kubernetes inventory/events | `KubePodInventory`, `KubeEvents`, `KubeNodeInventory` | `PodStatus`, `Reason`, `KubeEventType` |
| Linux / Windows host logs | `Syslog`, `Event`, `SecurityEvent` | `SeverityLevel`, `EventLevelName`, `EventID` |
| Inventory / compliance / unused resources | Resource Graph `Resources` | `type =~ "microsoft.…"`, `properties.*`, `tags["…"]` |

Related: [`README.md`](README.md) (data source, dashboard) · [`metrics-library.md`](metrics-library.md) (platform metrics).
