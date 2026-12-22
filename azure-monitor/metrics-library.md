# Azure Monitor Platform Metrics — Target Model & Reference

Platform metrics are the **free, pre-aggregated numeric time series** every Azure resource emits automatically (no Data Collection Rule, no Log Analytics workspace). Use them for *rates, percentages, latency, availability*; use Log Analytics KQL (`kql-library.md`) for *events and logs*.

```
When the question is…                              Use
─────────────────────────────────────────────      ──────────────────────────────
"How much / how many / how fast" right now?        Platform metrics  (queryType "Azure Monitor")
"Why did it fail / who changed it / what logged?"  Logs              (queryType "Azure Log Analytics")
"What exists / where is it / which are unused?"    Resource Graph    (queryType "Azure Resource Graph")
"Which calls are slow / failing in my app?"        Traces            (queryType "Azure Traces")
```

---

## 1. The Metrics target model

Select *Azure Monitor* as the query type in the panel editor → **Builder** or **Code** mode. A Builder-created target is stored roughly like this (code mode target shape may vary slightly by Grafana version — build one in the UI, then *Inspect → Query* to confirm):

```json
{
  "queryType": "Azure Monitor",
  "subscription": "<subscription-id or $subscription>",
  "azureMonitor": {
    "metricNamespace": "Microsoft.Compute/virtualMachines",
    "resourceGroup": "rg-prod",
    "resourceName": "vm-web-01",
    "metricName": "Percentage CPU",
    "aggregation": "Average",
    "timeGrain": "auto",
    "dimensionFilters": [],
    "allowedTimeGrainsMs": [60000, 300000, 900000],
    "resources": []
  }
}
```

| Field | Meaning |
|---|---|
| `subscription` | subscription that contains the resource(s) |
| `azureMonitor.metricNamespace` | resource provider namespace, e.g. `Microsoft.Compute/virtualMachines`, `Microsoft.Storage/storageAccounts`, `microsoft.insights/components` |
| `azureMonitor.resourceGroup` + `resourceName` | single-resource target |
| `azureMonitor.resources[]` | **multi-resource** target — array of resource URIs (`/subscriptions/…/resourceGroups/…/providers/…/name`) or resource pickers; when set it replaces the single `resourceGroup`/`resourceName` pair |
| `azureMonitor.metricName` | metric as Azure names it (case-insensitive; `Percentage CPU`, `Http5xx`) |
| `azureMonitor.aggregation` | how raw samples in the time grain are combined: `Average`, `Minimum`, `Maximum`, `Total`, `Count`, `None` |
| `azureMonitor.timeGrain` | bucket size, `"auto"` (Grafana picks from panel range) or an ISO-8601 duration string such as `"PT1M"`, `"PT5M"` |
| `azureMonitor.dimensionFilters` | split series by a dimension, e.g. `{ "dimension": "ApiName", "filters": ["GetItem", "PutItem"], "operator": "eq" }` — one entry per dimension; `operator` also `ne`, `in`, `notin` in the UI |
| `azureMonitor.allowedTimeGrainsMs` | UI metadata: grains the picker offers for this metric |

### Choosing aggregation and time grain (the #1 reason a chart "looks wrong")

| Metric kind | Correct aggregation | Why |
|---|---|---|
| Gauges (CPU %, memory bytes, queue length, latency) | `Average` (sometimes `Maximum` for "worst in bucket") | summing a percentage is meaningless |
| Counters/events per period (requests, errors, transactions, bytes) | `Total` or `Average` *rate* — be consistent | `Total` with `timeGrain: PT1M` = count per minute; widening the grain **multiplies** the value, so keep the grain fixed in alert rules |
| Availability (0/1 or %) | `Average` + threshold | — |

> Metrics are **pre-aggregated** by Azure at the requested grain. If you switch the panel range from 1h to 7d with `timeGrain: "auto"`, the grain grows and `Total` values grow with it. For alert rules always pin an explicit grain (e.g. `PT5M`).

### Splitting by dimension and multi-resource charts

- **Split one resource by dimension** (e.g. App Service per HTTP status bucket, Storage per `ApiName`): add a dimension filter. Leave the filter list empty to include all dimension values.
- **Many resources in one panel** (e.g. CPU of all VMs in a resource group): choose *Select resource(s)* → pick multiple resources (fills `resources[]`), or filter by resource group/tag with a subscription variable.
- **Template variables** for metrics: `MetricNames($subscription, $rg, "microsoft.compute/virtualmachines", "vm-web-01", "Microsoft.Compute/virtualMachines", "azuremonitor")` and `Namespaces(...)` (see `kql-library.md` §12). For a reusable dashboard that must not break across Grafana versions, a textbox variable for resource name or a subscription picker + `resourceGroup` from `ResourceGroups($subscription)` is the safest.

### Traces targets (brief)

`queryType: "Azure Traces"` queries Application Insights `traces`/`requests`/`dependencies`/`exceptions` with `azureTraces: { query, resources: ["<app-insights-resource-id>"], filters: [{ key: "serviceName", value: "$service", operator: "=" }], traceTypes: ["requests","events"], resultFormat: "table" }`. For most "slow/failed call" panels the Log Analytics `App*` tables (`kql-library.md` §7) are easier to author; use Traces when you already have a clean TraceQL-like filter in mind.

---

## 2. Metric reference by resource type

Names below are the metrics as published in *Azure Monitor supported metrics*; dimension names are in parentheses. **Always verify with Explore** in your subscription — metric names differ by resource kind/version (e.g. `Microsoft.Sql/servers/databases` vs `microsoft.sql/managedinstances`, v1 vs v2 Application Gateway).

| Resource (metricNamespace) | Key metrics | Common dimensions |
|---|---|---|
| **Virtual Machines** `Microsoft.Compute/virtualMachines` | `Percentage CPU`, `Available Memory Bytes`, `Disk Read Operations/Sec`, `Disk Write Operations/Sec`, `Disk Read Bytes`, `Disk Write Bytes`, `Network In Total`, `Network Out Total`, `CPU Credits Remaining`, `CPU Credits Consumed`, `OS Disk Bandwidth Consumed Percentage`, `VM Availability Metric` | split by `LUN` on disk metrics; multi-VM via `resources[]` |
| **VM Scale Sets** `Microsoft.Compute/virtualMachineScaleSets` | same VM metrics + `Percentage CPU` per instance | `VMName` |
| **App Service (Web Apps)** `Microsoft.Web/sites` | `CpuTime` (Total, seconds), `CpuPercentage`, `MemoryWorkingSet`, `AverageMemoryWorkingSet`, `Requests`, `Http2xx`, `Http3xx`, `Http4xx`, `Http5xx`, `HttpResponseTime`, `AverageResponseTime`, `BytesReceived`, `BytesSent`, `AppConnections`, `IoOtherBytesPerSecond` | `Instance` (for per-instance split) |
| **App Service Plan** `Microsoft.Web/serverfarms` | `CpuPercentage`, `MemoryPercentage`, `DiskQueueLength`, `HttpQueueLength`, `NetworkIn`, `NetworkOut`, `BytesReceived`, `BytesSent` | — |
| **Functions** `Microsoft.Web/sites` (function app) | `FunctionExecutionCount`, `FunctionExecutionUnits`, `Http5xx`, `HttpResponseTime`, `Requests`, `BytesReceived`, `BytesSent` | `Instance` |
| **AKS** `Microsoft.ContainerService/managedClusters` | `node_cpu_usage_percentage`, `node_memory_working_set_percentage`, `node_disk_usage_percentage`, `kube_node_status_condition`, `kube_pod_status_phase`, `kube_pod_status_ready`, `kube_pod_container_status_restarts_total`, `kube_deployment_status_replicas_available`, `kube_pod_status_reason` | `node`, `namespace`, `pod`, `condition`, `phase` |
| **Container Apps** `Microsoft.App/containerApps` | `CpuUsage` (nanocores), `WorkingSetBytes`, `Requests`, `RestartCount`, `Replicas`, `RxBytes`, `TxBytes`, `UsageNanoCores` | `revisionName`, `podName` |
| **Azure SQL Database** `Microsoft.Sql/servers/databases` | `cpu_percent`, `dtu_consumption_percent` (DTU model), `storage_percent`, `storage_used`, `data_io_percent`, `log_write_percent`, `sessions_percent`, `workers_percent`, `deadlock`, `connection_successful_count`, `connection_failed_count`, `blocked_by_firewall`, `physical_data_read_percent` | `DatabaseResourceId` (elastic pool) |
| **SQL Elastic Pool** `Microsoft.Sql/servers/elasticPools` | `cpu_percent`, `dtu_consumption_percent`, `storage_percent`, `eDTU_used`, `sessions_percent`, `workers_percent` | `DatabaseResourceId` |
| **SQL Managed Instance** `microsoft.sql/managedinstances` | `cpu_percent`, `storage_space_used_mb`, `io_requests`, `io_bytes_read`, `io_bytes_written`, `reserved_storage_mb` | — |
| **PostgreSQL / MySQL Flexible Server** `Microsoft.DBforPostgreSQL/flexibleServers`, `Microsoft.DBforMySQL/flexibleServers` | `cpu_percent`, `memory_percent`, `storage_percent`, `storage_used`, `active_connections`, `connections_failed`, `iops`, `read_iops`, `write_iops`, `network_bytes_egress`, `network_bytes_ingress`, `backup_storage_used`, `is_db_alive` | `ServerName` |
| **Cosmos DB** `Microsoft.DocumentDB/databaseAccounts` | `TotalRequests`, `TotalRequestUnits`, `NormalizedRUConsumption`, `DocumentCount`, `DataUsage`, `IndexUsage`, `ServerSideLatency`, `ServerSideLatencyDirect`, `ServerSideLatencyGateway`, `ThrottledRequests` / `Http429`, `AvailableStorage` | `StatusCode`, `OperationType`, `DatabaseName`, `CollectionName`, `Region` |
| **Storage Account** `Microsoft.Storage/storageAccounts` | `UsedCapacity` (Average, bytes), `Transactions` (Total), `Ingress`, `Egress`, `SuccessE2ELatency` (Average, ms), `SuccessServerLatency`, `Availability`, `SuccessCount`, `ClientTimeoutError` → use `Transactions` split by `ApiName`/`ResponseType` | `ApiName`, `ResponseType`, `GeoType`, `FileShare`, `BlobType` |
| **Load Balancer** `Microsoft.Network/loadBalancers` | `DipAvailability` (Average, %), `HealthProbeStatus` (Average), `ByteCount`, `PacketCount`, `SnatConnectionCount`, `AllocatedSnatPorts`, `UsedSnatPorts` | `BackendIPAddress`, `FrontendIPAddress` |
| **Application Gateway** `Microsoft.Network/applicationGateways` | `TotalRequests`, `FailedRequests`, `UnhealthyHostCount`, `HealthyHostCount`, `AvgRequestLatency`, `ApplicationGatewayTotalTime`, `Throughput`, `BackendResponseStatus`, `ClientRtt` | `BackendSettingsPool`, `HttpStatus` / `BackendHttpStatus` |
| **Front Door / CDN** `Microsoft.Cdn/profiles` | `RequestCount`, `ByteHitRatio`, `OriginLatency`, `CacheHitRatio`, `TotalLatency` | `Endpoint`, `Origin` |
| **VPN / ExpressRoute / NAT Gateway** `Microsoft.Network/natGateways` | `SnatConnectionCount`, `TotalConnectionCount`, `ByteCount`, `PacketDropCount` | `Protocol`, `ConnectionState` |
| **Service Bus** `Microsoft.ServiceBus/namespaces` | `IncomingMessages`, `OutgoingMessages`, `ActiveMessages`, `DeadletteredMessages`, `ScheduledMessages`, `ThrottledRequests`, `ServerErrors`, `UserErrors`, `Size` | `EntityName`, `QueueName`, `TopicName`, `SubscriptionName` |
| **Event Hubs** `Microsoft.EventHub/namespaces` | `IncomingMessages`, `OutgoingMessages`, `IncomingBytes`, `OutgoingBytes`, `ThrottledRequests`, `ServerErrors`, `UserErrors`, `ActiveConnections` | `EntityName` |
| **Event Grid** `Microsoft.EventGrid/topics` | `PublishSuccessCount`, `PublishFailCount`, `DeliverySuccessCount`, `DeliveryFailedCount`, `DroppedEventCount`, `DeadLetteredCount` | `EventType`, `EventSubscriptionName`, `DeliveryStatus` |
| **Azure Cache for Redis** `Microsoft.Cache/redis` | `usedmemory`, `usedmemorypercentage`, `usedmemoryRss`, `cpu`, `connectedclients`, `serverLoad`, `cacheRead`, `cacheWrite`, `operationsPerSecond`, `evictedkeys`, `expiredkeys`, `errors`, `cacheLatency` (avg, µs) | `ShardId` (Premium/Enterprise) |
| **Key Vault** `Microsoft.KeyVault/vaults` | `ServiceApiHit`, `ServiceApiResult` (Total; split by `StatusCode`), `ServiceApiLatency` (ms), `Availability` | `ActivityType`, `StatusCode` |
| **Logic Apps** `Microsoft.Logic/workflows` | `RunsStarted`, `RunsCompleted`, `RunsFailed`, `RunsSucceeded`, `ActionsFailed`, `ActionsSucceeded`, `TriggerThrottled` | — |
| **Azure Monitor / Alerts** `Microsoft.Insights/components` | (App Insights) `requests/count`, `requests/failed`, `requests/duration`, `exceptions/count`, `dependencies/count`, `dependencies/duration`, `dependencies/failed`, `availabilityResults/availabilityPercentage` | `request/name`, `request/resultCode`, `cloud/roleName` |

> Metrics not listed here (or marked "verify"): open **Explore → Azure Monitor → Metrics**, pick the resource, and read the *Metric* dropdown — it lists exactly what your resource emits in your subscription. Add new families to this table as you adopt them.

---

## 3. Recipes (what to build)

| Goal | Resource | Target configuration |
|---|---|---|
| VM CPU % per VM, 5 min grain | Virtual Machines | `metricName: Percentage CPU`, `aggregation: Average`, `timeGrain: PT5M`, `resources: [<vm ids>]` |
| VM memory pressure | Virtual Machines | `Available Memory Bytes` (Average) — chart as bytes; alert when below X bytes (or convert in panel/transform prefs) |
| VM disk IOPS | Virtual Machines | `Disk Read Operations/Sec` + `Disk Write Operations/Sec` (Average, split by `LUN`) |
| Web app response time and errors | App Service | `AverageResponseTime` (Average) and `Http5xx` (Total) on two targets in one panel |
| Web app request breakdown | App Service | `Requests` (Total) split by `Instance` |
| AKS node CPU / memory | AKS | `node_cpu_usage_percentage` and `node_memory_working_set_percentage` (Average) split by `node` |
| AKS pod restarts | AKS | `kube_pod_container_status_restarts_total` (Total/Maximum) split by `namespace`, `pod` |
| SQL DB saturation | Azure SQL DB | `cpu_percent`, `dtu_consumption_percent` (or `vcore`-based `cpu_percent`), `storage_percent`, `sessions_percent` (Average) |
| SQL deadlocks | Azure SQL DB | `deadlock` (Total) > 0 |
| Storage latency + errors | Storage Account | `SuccessE2ELatency` (Average), `Transactions` (Total) split by `ResponseType`, `Availability` (Average) |
| Queue backlog | Service Bus | `ActiveMessages` (Average/Maximum), `DeadletteredMessages` (Maximum), `IncomingMessages` vs `OutgoingMessages` (Total) |
| Cache memory + evictions | Redis | `usedmemorypercentage` (Average), `evictedkeys` (Total), `cacheLatency` (Average) |
| Database health | PostgreSQL/MySQL Flexible | `cpu_percent`, `memory_percent`, `storage_percent`, `active_connections`, `connections_failed`, `is_db_alive` |
| Gateway health | Application Gateway | `UnhealthyHostCount` (Maximum > 0), `FailedRequests` (Total), `AvgRequestLatency` (Average) |
| App availability SLO | App Insights | `availabilityResults/availabilityPercentage` (Average) |

### Alert-rule style checks (pin the grain)

| Signal | Condition |
|---|---|
| VM CPU saturation | `Percentage CPU` Average over `PT5M` > 85 for 15m |
| VM memory low | `Available Memory Bytes` Average over `PT5M` < 500 MB for 10m (threshold in bytes) |
| App Service 5xx spike | `Http5xx` Total over `PT5M` > 20 for 10m |
| SQL CPU | `cpu_percent` Average over `PT5M` > 85 for 15m |
| SQL storage | `storage_percent` Average over `PT1H` > 85 |
| AKS node pressure | `node_memory_working_set_percentage` Average over `PT5M` > 90 for 15m |
| Storage latency | `SuccessE2ELatency` Average over `PT5M` > 1000 ms for 15m |
| Service Bus dead letters | `DeadletteredMessages` Maximum over `PT5M` > 0 |
| Gateway unhealthy hosts | `UnhealthyHostCount` Maximum over `PT1M` > 0 for 5m |
| Redis evictions | `evictedkeys` Total over `PT5M` > 0 |

In Grafana, Azure Monitor alert rules on these metrics are created in the **Alerting → Alert rules → Azure Monitor** query editor exactly as in a panel (same builder), with *Reduce* (e.g. mean) and threshold conditions — see `../grafana/README.md` for the generic alerting flow.

---

## 4. Common pitfalls

| Symptom | Cause | Fix |
|---|---|---|
| *No data* for a metric that exists in the portal | Wrong `metricNamespace` casing or resource name, or wrong `aggregation` (e.g. `Total` on a gauge) | Use the Builder picker once and Inspect the target JSON; ensure `resourceName` matches `name` exactly (not the full ARM ID, unless using `resources[]`) |
| Chart scales jump when changing time range | `timeGrain: "auto"` + `Total` aggregation | Pin `timeGrain` (e.g. `PT1M`/`PT5M`) for counters |
| Only one line where you expect many | Single resource target | Switch to *Select resource(s)* (`resources[]`) or add dimension filters |
| Empty list in resource/metric pickers | Missing RBAC | **Monitoring Reader** (+ **Reader** on the subscription for listing resources) |
| 403 *AuthorizationFailed* when querying metrics | Identity lacks access to that subscription/resource | Grant the role at subscription or resource-group scope, re-test the data source |
| `Allowed time grains` error | Requested grain unsupported by the metric (e.g. `PT10S`) | Use `auto` or one of `allowedTimeGrainsMs` |
| Metric shows `0` instead of blank | Azure emits zero for quiet periods | Acceptable; use `spanNulls` in the panel if gaps matter |

Related: [`README.md`](README.md) · [`kql-library.md`](kql-library.md) · provisioning: [`../grafana/provisioning/datasources/azure-monitor.yml`](../grafana/provisioning/datasources/azure-monitor.yml).
