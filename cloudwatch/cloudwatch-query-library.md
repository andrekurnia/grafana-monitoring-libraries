# CloudWatch Query Library — Grafana × AWS CloudWatch

Copy-paste patterns for the Grafana **CloudWatch** data source (`pluginId: cloudwatch`): metric queries (Builder, Metrics Insights SQL, PromQL), metric math, log queries (Logs Insights QL, OpenSearch SQL/PPL), template variables and a per-service metric reference for EC2, EBS, ALB, RDS, Lambda, S3, ECS, SQS, DynamoDB, API Gateway, NAT, ElastiCache and more.

## Contents

1. [Query modes overview](#1-query-modes-overview)
2. [Metric queries (Builder / Search)](#2-metric-queries-builder--search)
3. [SEARCH expressions](#3-search-expressions)
4. [Metric math (Expression)](#4-metric-math-expression)
5. [Metrics Insights (SQL)](#5-metrics-insights-sql)
6. [PromQL mode](#6-promql-mode)
7. [Log queries (Logs Insights QL, OpenSearch SQL/PPL)](#7-log-queries-logs-insights-ql-opensearch-sqlppl)
8. [Service metric reference](#8-service-metric-reference)
9. [Template variables](#9-template-variables)
10. [Annotations (CloudWatch alarms)](#10-annotations-cloudwatch-alarms)
11. [Alerting](#11-alerting)
12. [Troubleshooting](#12-troubleshooting)

---

## 1. Query modes overview

| `queryMode` | What it queries | Key fields |
|---|---|---|
| `"Metrics"` | CloudWatch metrics | `metricQueryType`: `0` = Metrics Search (Builder/Code), `1` = Metrics Insights (SQL), `2` = PromQL; `metricEditorMode`: `0` Builder, `1` Code |
| `"Logs"` | CloudWatch Logs Insights, OpenSearch | `queryLanguage`: `"CWLI"` (Logs Insights QL), `"SQL"`, `"PPL"`; `expression`, `logGroups[{arn,name,accountId}]`, `statsGroups` |
| `"Annotations"` | CloudWatch alarms as annotations | `actionPrefix`, `alarmNamePrefix`, `prefixMatching` |

Every query also carries `region` (string) and optionally `accountId` (cross-account observability). The Builder mode generates one metric request; Code mode edits the same fields as raw (`metricName` + optional `expression`).

---

## 2. Metric queries (Builder / Search)

Target for a metric (what the EC2 dashboard uses):

```json
{
  "queryMode": "Metrics",
  "metricQueryType": 0,
  "metricEditorMode": 0,
  "region": "$region",
  "namespace": "AWS/EC2",
  "metricName": "CPUUtilization",
  "dimensions": { "InstanceId": "$instance" },
  "statistic": "Average",
  "period": "300",
  "matchExact": true
}
```

| Field | Meaning | Notes |
|---|---|---|
| `namespace` | AWS service namespace (`AWS/EC2`, `AWS/EBS`, `AWS/ApplicationELB`, `AWS/RDS`, `AWS/Lambda`, …) | |
| `metricName` | metric inside the namespace | |
| `dimensions` | object of dimension name → value | all listed dimensions must match; use `"*"` wildcard with `matchExact: false` to fan out |
| `statistic` | `Average`, `Sum`, `Minimum`, `Maximum`, `SampleCount`, or percentile `p95`, `p99`, `p99.9`, … | must be valid for the metric type |
| `period` | seconds string: `"60"`, `"300"`, `"900"`, `"3600"` or `$__period_auto` | respect metric resolution (EC2 basic = 300s, detailed = 60s) |
| `matchExact` | `true` = only the exact dimension values; `false` = wildcard matching (`*` in dimensions) | use `false` with `"InstanceId": "*"` to aggregate all |
| `id` | metrics-math reference id (usually the refId) | needed when referenced from an `expression` |
| `label` / `alias` | legend name | `label` is the current field |

Single dimension wildcard (all instances, one series):

```json
{ "namespace": "AWS/EC2", "metricName": "CPUUtilization", "dimensions": { "InstanceId": "*" }, "statistic": "Average", "period": "300", "matchExact": false }
```

---

## 3. SEARCH expressions

When the metric list is dynamic (all instances, all volumes, all functions with a prefix), use a **SEARCH expression** — `metricQueryType: 0`, `metricEditorMode: 1` (Code) with an `expression`:

```text
SEARCH('{AWS/EC2,InstanceId} MetricName="CPUUtilization"', 'Average', $__period_auto)
```

```text
SEARCH('Namespace="AWS/EBS" MetricName="VolumeQueueLength"', 'Average', 300)
```

```text
SEARCH('{AWS/ApplicationELB,LoadBalancer} TargetResponseTime', 'p95', $__period_auto)
```

```text
SEARCH('Namespace="AWS/Lambda" MetricName="Errors" FunctionName LIKE "prod-"', 'Sum', 60)
```

Rules:

- `'{Namespace, Dimension1, Dimension2} MetricName="X"'` — returns one series per dimension tuple.
- `'Namespace="AWS/RDS" MetricName="CPUUtilization"'` — without braces, returns a single aggregated series.
- Optional search clause: `FunctionName LIKE "prefix-*"` / `=`, `!=`, `AND`, `OR`.
- `$__period_auto` (Grafana macro) sets a period matched to the panel width and dashboard range — use it in SEARCH queries instead of a fixed period.
- `id` is required on the target (set `"id": "searchexpr1"` in the editor — Grafana assigns the refId by default).
- SEARCH expressions are limited to 1024 characters. Large dimension sets fan out into many CloudWatch API calls per refresh.
- **Multi-value variables:** SEARCH and metric targets do not expand a variable into many dimension values automatically — use the `*` wildcard for All, or one target per selected value.

---

## 4. Metric math (Expression)

Set a target with an `expression` referencing other query ids (`refId`s like `a`, `b`) in place of `metricName`:

```json
{
  "queryMode": "Metrics",
  "metricQueryType": 0,
  "metricEditorMode": 1,
  "region": "$region",
  "expression": "100 * a / (a + b)",
  "period": "300"
}
```

Recipes (Visual editor: *Add query → Expression*; Code mode: type the expression):

| Goal | Expression | Queries needed |
|---|---|---|
| Error % (ALB) | `100 * e1 / req` | `e1` = HTTPCode_Target_5XX_Count (Sum), `req` = RequestCount (Sum) |
| Network bits/s from EC2 bytes-per-period | `a * 8 / 300` | `a` = NetworkIn (Average bytes per 300s) |
| Memory used % (CWAgent) | `mem_used_percent` directly | `CWAgent` metric (or `100 * used / total` with two queries) |
| Anomaly flag | `IF(a > b, 1, 0)` | `a`, `b` metrics |
| Fill gaps | `FILL(m1, REPEAT)` | `m1` |
| Difference between periods | `DIFF(m1)` | `m1` |
| Per-period rate of a counter | `RATE(m1)` | `m1` |
| Hide empty buckets | `REMOVE_EMPTY(m1)` | `m1` |

Common metrics-math functions: `IF`, `ABS`, `AVG`, `MAX`, `MIN`, `SUM`, `ROUND`, `CEIL`, `FLOOR`, `SQRT`, `LOG`, `EXP`, `DIFF`, `RATE`, `FILL`, `PERIOD`, `REMOVE_EMPTY` (the AWS Metrics Insights/metric-math docs list the full set).

---

## 5. Metrics Insights (SQL)

`metricQueryType: 1`, `metricEditorMode: 1`, `sqlExpression`:

```text
SELECT AVG(CPUUtilization) FROM SCHEMA("AWS/EC2", InstanceId) GROUP BY InstanceId ORDER BY AVG() DESC LIMIT 10
```

Grammar:

```text
SELECT FUNCTION(metricName)
FROM SCHEMA("Namespace", Dimension1, Dimension2, ...)
[ WHERE label operator value [AND ...] ]
[ GROUP BY label [, label ...] ]
[ ORDER BY FUNCTION() [DESC | ASC] ]
[ LIMIT n ]
```

| Clause | Notes |
|---|---|
| `FUNCTION` | `AVG`, `SUM`, `MIN`, `MAX`, `COUNT` |
| `FROM SCHEMA("AWS/RDS", DBInstanceIdentifier, DatabaseClass)` | namespace + **only the dimensions you want in the results** (they become labels) |
| `WHERE` | operators `=`, `!=`, `<`, `>`, `<=`, `>=`; labels = dimension names or metric names |
| `GROUP BY` | optional; group results by dimension labels |
| `ORDER BY` | must repeat the aggregate function, e.g. `ORDER BY MAX() DESC` or `ORDER BY AVG()` |
| `LIMIT` | max 500 (default 10 when ordering) |

More examples:

```sql
SELECT MAX(CPUUtilization) FROM SCHEMA("AWS/EC2", InstanceId) GROUP BY InstanceId ORDER BY MAX() DESC LIMIT 5

SELECT SUM(Errors), SUM(Invocations) FROM SCHEMA("AWS/Lambda", FunctionName) WHERE FunctionName LIKE 'prod-%' GROUP BY FunctionName

SELECT AVG(DatabaseConnections) FROM SCHEMA("AWS/RDS", DBInstanceIdentifier) GROUP BY DBInstanceIdentifier

SELECT SUM(NumberOfObjects) FROM SCHEMA("AWS/S3", BucketName, StorageType) GROUP BY BucketName

SELECT AVG(ApproximateNumberOfMessagesVisible) FROM SCHEMA("AWS/SQS", QueueName) GROUP BY QueueName
```

```json
{
  "queryMode": "Metrics",
  "metricQueryType": 1,
  "metricEditorMode": 1,
  "region": "$region",
  "sqlExpression": "SELECT AVG(CPUUtilization) FROM SCHEMA(\"AWS/EC2\", InstanceId) GROUP BY InstanceId ORDER BY AVG() DESC LIMIT 10",
  "period": "300"
}
```

Metrics Insights is a **paid** AWS feature (per query, per returned metric); results are limited to the 3 most recent hours of data. Use it for top-N ranking panels, and standard metric queries for fixed-resource charts.

---

## 6. PromQL mode

Recent Grafana CloudWatch data sources support **PromQL** against CloudWatch (including CloudWatch-managed Prometheus metrics): `metricQueryType: 2`, `metricEditorMode: 1` with `promqlExpression` and optional `legendFormat`, `interval`, `instant`, `range`, `format`.

```json
{
  "queryMode": "Metrics",
  "metricQueryType": 2,
  "metricEditorMode": 1,
  "region": "$region",
  "promqlExpression": "avg_over_time(AWS_EC2_CPUUtilization_Average[5m])",
  "legendFormat": "{{InstanceId}}"
}
```

Metric naming for CloudWatch→Prometheus is provider-managed and can differ per account/exporter; verify names in Explore before pinning them in dashboards. For plain AWS metrics without PromQL, use §2–§5.

---

## 7. Log queries (Logs Insights QL, OpenSearch SQL/PPL)

Target:

```json
{
  "queryMode": "Logs",
  "region": "$region",
  "queryLanguage": "CWLI",
  "expression": "fields @timestamp, @message | filter @message like /ERROR/ | sort @timestamp desc | limit 50",
  "logGroups": [
    { "arn": "arn:aws:logs:us-east-1:123456789012:log-group:/aws/lambda/checkout:*", "name": "/aws/lambda/checkout", "accountId": "123456789012" }
  ]
}
```

### 7.1 Logs Insights QL (`queryLanguage: "CWLI"`)

```text
# errors in the last dashboard range (Grafana sends the time range automatically)
fields @timestamp, @message, @logStream | filter @message like /(?i)error/ | sort @timestamp desc | limit 100

# parse JSON fields and count per status
fields @timestamp, @message | parse @message '{"status":*,"path":"*"}' as status, path | stats count(*) by status

# top 20 slowest Lambda invocations
fields @timestamp, @duration, @requestId | sort @duration desc | limit 20

# 5xx errors per 5 minutes
filter @message like /(?i)error/ | stats count(*) by bin(5m)

# count per HTTP status code from a JSON log
fields @message | parse @message '"status":*' as status | stats count(*) as requests by status | sort requests desc

# aggregation with multiple stats (Grafana renders these as numeric columns)
fields @duration | stats count(*) as requests, avg(@duration) as avg_ms, max(@duration) as max_ms, pct(@duration, 95) as p95_ms by bin(5m)
```

Key commands: `fields`, `filter`, `parse`, `stats … by …` (`count`, `sum`, `avg`, `min`, `max`, `pct`, `stddev`), `display`, `sort`, `limit`, `dedup`, `bin(5m)`. Use `stats` (numeric results) for alerts — panels and alerts over Logs Insights need a numeric `stats` output.

### 7.2 OpenSearch SQL / PPL (`queryLanguage: "SQL"` or `"PPL"`)

Used when the CloudWatch data source is connected to an **OpenSearch** domain (or OpenSearch Serverless collection) as the log source. The `$__source` macro resolves to the data source name.

```sql
-- SQL
SELECT * FROM `logs-*` WHERE `@timestamp` > NOW() - INTERVAL 15 MINUTE ORDER BY `@timestamp` DESC LIMIT 50
```

```text
# PPL
source = logs-* | where @timestamp > now() - 15m | sort - @timestamp | head 50
```

Fields: `queryLanguage: "SQL" | "PPL"`, `expression`, `logGroups` replaced by the OpenSearch source selection; `statsGroups` maps stats for time series (CloudWatch data source converts `stats` groups to series when configured).

---

## 8. Service metric reference

Namespaces, dimensions and typical dashboards. `Average` unless noted; pick period ≥ the metric's native resolution.

| Service | Namespace | Key metrics (statistic) | Dimensions | Typical panel / threshold |
|---|---|---|---|---|
| **EC2** | `AWS/EC2` | `CPUUtilization` (Avg) %, `NetworkIn`/`NetworkOut` (Avg/Sum) bytes, `NetworkPacketsIn/Out`, `DiskReadOps`/`DiskWriteOps` (Sum), `StatusCheckFailed` (Max), `StatusCheckFailed_Instance`, `StatusCheckFailed_System`, `CPUCreditBalance` (Min), `CPUCreditUsage`, `CPUUtilization` (p95) | `InstanceId` (and `AutoScalingGroupName` for ASG aggregates) | CPU: 70/90%; StatusCheckFailed: red at 1; credit balance: low is bad |
| **EBS** | `AWS/EBS` | `VolumeReadOps`/`VolumeWriteOps` (Sum), `VolumeReadBytes`/`VolumeWriteBytes`, `VolumeQueueLength` (Avg), `VolumeIdleTime` (Avg), `VolumeThroughputPercentage`, `BurstBalance` (gp2) | `VolumeId` | Queue length > 1 is saturated; BurstBalance low = throttling (gp2) |
| **Application ELB / ALB** | `AWS/ApplicationELB` | `RequestCount` (Sum), `TargetResponseTime` (Avg or p95/p99), `HTTPCode_Target_5XX_Count` (Sum), `HTTPCode_Target_4XX_Count`, `HTTPCode_ELB_5XX_Count`, `HTTPCode_ELB_4XX_Count`, `ActiveConnectionCount`, `TargetConnectionErrorCount`, `UnHealthyHostCount`/`HealthyHostCount`, `TargetResponseTime` p95, `ProcessedBytes` | `LoadBalancer` (value like `app/name/1234567890abcdef`), `TargetGroup`, `AvailabilityZone` | Error ratio = 5xx / RequestCount (%): 1% warn, 5% critical; UnHealthyHostCount > 0 |
| **Classic ELB** | `AWS/ELB` | `Latency` (Avg/p95), `RequestCount`, `HTTPCode_ELB_5XX_Count`, `HTTPCode_Backend_5XX_Count`, `UnHealthyHostCount`, `HealthyHostCount`, `SurgeQueueLength`, `SpilloverCount` | `LoadBalancerName` | SurgeQueueLength > 0 / SpilloverCount > 0 |
| **Network ELB** | `AWS/NetworkELB` | `ActiveFlowCount`, `ProcessedBytes`, `NewFlowCount`, `UnHealthyHostCount`, `HealthyHostCount` | `LoadBalancer` | UnHealthyHostCount |
| **RDS** | `AWS/RDS` | `CPUUtilization` (Avg) %, `FreeableMemory` (Avg) bytes, `FreeStorageSpace` (Avg) bytes, `DatabaseConnections` (Avg), `ReadIOPS`/`WriteIOPS` (Avg), `ReadLatency`/`WriteLatency` (Avg s), `DiskQueueDepth`, `BurstBalance`, `ReplicaLag` (s), `SwapUsage`, `TransactionLogsDiskUsage`, `DBLoad`, `Deadlocks` (Sum) | `DBInstanceIdentifier` (or `DBClusterIdentifier` for Aurora) | Connections vs max; FreeStorageSpace low; ReplicaLag > 30s; DiskQueueDepth > 10; CPU 70/90 |
| **Aurora** | `AWS/RDS` | `DatabaseConnections`, `CPUUtilization`, `AuroraReplicaLag`, `AuroraReplicaLagMaximum`, `BufferCacheHitRatio`, `CommitLatency`, `DDLThroughput`? use `Queries`, `SelectLatency`, `InsertLatency`, `LoginFailures`, `VolumeBytesUsed` | `DBClusterIdentifier`, `Role` (`WRITER`/`READER`) | Latency; replica lag |
| **Lambda** | `AWS/Lambda` | `Invocations` (Sum), `Errors` (Sum), `Throttles` (Sum), `Duration` (Avg / p95 / Maximum), `ConcurrentExecutions` (Max), `UnreservedConcurrentExecutions`, `IteratorAge` (Maximum), `DeadLetterErrors`, `AsyncEventsReceived`, `ProvisionedConcurrencyUtilization` | `FunctionName` (+ `Resource`, `ExecutedVersion`) | Error rate = Errors / Invocations; Throttles > 0; Duration vs timeout/memory |
| **API Gateway (REST)** | `AWS/ApiGateway` | `Count` (Sum), `4XXError` (Sum), `5XXError` (Sum), `Latency` (Avg/p95/p99), `IntegrationLatency`, `CacheHitCount`/`CacheMissCount`, `ActiveConnectionCount` | `ApiName`, `Stage`, `Method`, `Resource` | 5XXError / Count; Latency p95 |
| **API Gateway (HTTP API)** | `AWS/ApiGateway` | `Count`, `4xx`, `5xx`, `Latency`, `IntegrationLatency`, `DataProcessed` | `ApiId`, `Stage` | same |
| **S3** | `AWS/S3` | `BucketSizeBytes` (Avg, `StorageType`=StandardStorage), `NumberOfObjects` (Avg, `StorageType`=AllStorageTypes), `AllRequests` (Sum), `GetRequests`, `PutRequests`, `4xxErrors`/`5xxErrors` (Sum, `FilterId`), `BytesDownloaded`, `BytesUploaded`, `FirstByteLatency` (Avg), `TotalRequestLatency` | `BucketName`, `StorageType`, `FilterId` | S3 daily metrics (no 5-minute resolution); 5xxErrors > 0 |
| **ECS** | `AWS/ECS` | `CPUUtilization` (Avg) %, `MemoryUtilization` (Avg) %, `RunningCount`/`DesiredCount`/`PendingCount` | `ClusterName`, `ServiceName` | CPU/mem 70/90; RunningCount < DesiredCount |
| **SQS** | `AWS/SQS` | `ApproximateNumberOfMessagesVisible` (Max), `ApproximateAgeOfOldestMessage` (Max s), `NumberOfMessagesSent/Received/Deleted` (Sum), `NumberOfMessagesSent` (Sum), `ApproximateNumberOfMessagesNotVisible`, `NumberOfEmptyReceives` | `QueueName` | Age oldest > SLO; DLQ visible > 0 (query your DLQ queue name) |
| **DynamoDB** | `AWS/DynamoDB` | `ConsumedReadCapacityUnits` (Sum), `ConsumedWriteCapacityUnits` (Sum), `ThrottledRequests` (Sum), `ProvisionedReadCapacityUnits`, `ProvisionedWriteCapacityUnits`, `SuccessfulRequestLatency` (Avg), `UserErrors`, `SystemErrors`, `AccountProvisionedReadCapacityUtilization`, `ReturnedBytes`, `ReadThrottleEvents`/`WriteThrottleEvents` | `TableName`, `Operation` | ThrottledRequests > 0; account utilization > 80% |
| **NAT Gateway** | `AWS/NATGateway` | `ActiveConnectionCount`, `BytesInFromDestination`, `BytesOutToDestination`, `PacketsDropCount`, `ErrorPortAllocation`, `ConnectionAttemptCount` | `NatGatewayId` | ErrorPortAllocation > 0 |
| **ElastiCache (Redis/Valkey)** | `AWS/ElastiCache` | `CPUUtilization`, `CurrConnections`, `FreeableMemory`, `SwapUsage`, `CacheHitRate`, `Evictions`, `ReplicationLag`, `BytesUsedForCache`, `DatabaseMemoryUsagePercentage`, `EngineCPUUtilization` | `CacheClusterId` / `ReplicationGroupId` | CacheHitRate < 90%; Evictions > 0; DatabaseMemoryUsagePercentage > 80% |
| **ElastiCache (Memcached)** | `AWS/ElastiCache` | `CPUUtilization`, `CurrConnections`, `FreeableMemory`, `CacheHitRate`, `Evictions`, `CurrItems` | `CacheClusterId` | as above |
| **EKS (control plane)** | `AWS/EKS` | `cluster_failed_node_count`, `cluster_node_count`, `apiserver_request_total` (Container Insights metric names under `AWS/EKS` only for control plane metrics) | `ClusterName` | failed node count > 0 |
| **Route 53 / CloudFront / WAF** | `AWS/CloudFront`, `AWS/WAFV2` | CloudFront `Requests` (Sum), `4xxErrorRate`, `5xxErrorRate`; WAF `BlockedRequests`, `AllowedRequests` | `DistributionId`, `Region`, `WebACL`, `Rule` | error rate, blocked spikes |
| **EC2 CloudWatch agent** | `CWAgent` | `mem_used_percent`, `mem_used`, `mem_total`, `disk_used_percent`, `disk_inodes_free`, `diskio_io_time`, `netstat_tcp_established`; Windows: `LogicalDisk % Free Space`, `Memory % Committed Bytes In Use` | `InstanceId`, `ImageId`, `InstanceType`, `path`, `device`, `fstype` | mem_used_percent 80/90; disk_used_percent > 85 |
| **SNS** | `AWS/SNS` | `NumberOfMessagesPublished` (Sum), `NumberOfNotificationsFailed` (Sum), `NumberOfNotificationsDelivered` (Sum) | `TopicName` | Failed > 0 |
| **Step Functions** | `AWS/States` | `ExecutionFailed` (Sum), `ExecutionSucceeded`, `ExecutionTime` (Avg), `ExecutionsThrottled`, `ActivitiesFailed` | `StateMachineArn` | ExecutionFailed > 0 |
| **Kinesis Data Streams** | `AWS/Kinesis` | `IncomingRecords`/`OutgoingRecords` (Sum), `IncomingBytes`/`OutgoingBytes`, `ReadProvisionedThroughputExceeded`, `WriteProvisionedThroughputExceeded`, `IteratorAgeMilliseconds` (Max), `GetRecords.IteratorAgeMilliseconds`, `GetRecords.Success` | `StreamName`, `ShardId` | IteratorAge high; throughput exceeded > 0 |
| **Kinesis Firehose** | `AWS/Firehose` | `DeliveryToS3.Success`, `DeliveryToS3.DataFreshness`, `IncomingRecords`, `IncomingBytes`, `DeliveryToS3.Records`, `ThrottledRecords` | `DeliveryStreamName` | DataFreshness vs buffer interval; errors |
| **Logs (metric filters)** | custom namespace (e.g. `MyApp/Logs`) | your filter metrics, e.g. `ErrorCount` (Sum) | your dimensions | alert on patterns not covered by native metrics |

> Not every metric exists for every class/engine (e.g. `BurstBalance` only on burstable EC2/RDS; S3 storage metrics are daily). Missing metrics show *No data* — check the CloudWatch console's metric list for the exact name.

---

## 9. Template variables

### 9.1 Legacy string functions (still parsed; auto-migrated in the UI)

```text
regions()
namespaces()
metrics(namespace, region)
dimension_keys(namespace, region)
dimension_values(region, namespace, metric, dimension_key, {filters})
ebs_volume_ids(region, instanceId)
ec2_instance_attribute(region, attributeName, {filters})
resource_arns(region, resourceType, {tags})
statistics()
```

Examples:

```text
dimension_values($region, AWS/EC2, CPUUtilization, InstanceId)
dimension_values($region, AWS/EBS, VolumeReadOps, VolumeId)
dimension_values($region, AWS/ApplicationELB, RequestCount, LoadBalancer)
dimension_values($region, AWS/RDS, CPUUtilization, DBInstanceIdentifier)
dimension_values($region, AWS/Lambda, Invocations, FunctionName)
ec2_instance_attribute($region, InstanceId, {"tag:Environment": "prod"})
resource_arns($region, ec2:instance, {"tag:Environment": "prod"})
```

### 9.2 Current structured variable model

Target/query object `{ queryType, ...fields }` with `queryType` in:
`regions`, `namespaces`, `metrics`, `dimensionKeys`, `dimensionValues`, `ebsVolumeIDs`, `ec2InstanceAttributes`, `resourceARNs`, `statistics`, `logGroups`, `accounts`; fields include `region`, `namespace`, `metricName`, `dimensionKey`, `dimensionFilters`, `ec2Filters`, `instanceID`, `attributeName`, `resourceType`, `tags`, `logGroupPrefix`, `accountId`.

### 9.3 Multi-value variables

- Metric targets (Builder): `dimensions: { InstanceId: "$instance" }` works with a **single** value; for multiple, use SEARCH expressions or `*`.
- SEARCH: supports `*` wildcard for All.
- Logs Insights: `logGroups` is a fixed array in the target; use a *Logs group* variable or hard-code groups per panel.

---

## 10. Annotations (CloudWatch alarms)

Add a query with:

```json
{ "queryMode": "Annotations", "region": "$region", "actionPrefix": "", "alarmNamePrefix": "prod-", "prefixMatching": true }
```

(datasource: CloudWatch) — every alarm state change for alarms whose name starts with `prod-` appears as an annotation on the dashboard. Both `actionPrefix` and `alarmNamePrefix` can be used together (AND).

---

## 11. Alerting

Grafana-managed alert rules work with CloudWatch metric targets:

1. Query: EC2 `StatusCheckFailed` (Maximum, period 60/300) or a SEARCH/Insights expression returning a numeric series, or a Logs Insights query whose final stage is `stats` (numeric).
2. Reduce (`last`) → condition (e.g. `IS ABOVE 0`) → evaluate every 1m for 5m.
3. Labels (`severity: critical`) + annotations.

For logs alerts use queries ending in `stats count(*) by bin(5m)` (Logs Insights) or numeric SQL/PPL stats, since the alert engine needs numeric frames.

---

## 12. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| All panels *No data* / *AccessDenied* | IAM permissions or region | Ensure `CloudWatchReadOnlyAccess` (+ `logs:StartQuery`, `logs:GetQueryResults`, `logs:DescribeLogGroups` for Logs); set the correct `$region` / data source default region |
| `$instance` variable empty | `dimension_values` could not list dimensions in `$region` | Check that `$region` is selected and the region has EC2 instances with CloudWatch metrics; allow cross-region |
| Metric shows *No data* but resource is busy | Wrong dimension value (e.g. ALB `LoadBalancer` needs the full `app/name/id`) or wrong statistic | Copy the exact dimension value from the CloudWatch console; check statistic (`Sum` vs `Average`) |
| `InvalidParameterValue: ... not a valid statistic` | Metric doesn't support that statistic (percentiles not all metrics) | Try `Average`/`Sum`; percentiles `p95` only for supported metrics |
| Too many data points / slow | Small period over long range | Use `$__period_auto` or a larger period; CloudWatch has max 1440 datapoints per request via Grafana (auto-adjusts) |
| Metrics Insights panel errors | `ORDER BY` missing or uses different function than SELECT | `ORDER BY AVG()` must match `SELECT AVG(...)`; add `LIMIT` |
| Metrics Insights returns nothing older than 3h | Feature limit | Use standard metric query for longer ranges |
| Logs Insights panel returns raw lines in a Stat/Time series panel | Query has no `stats` | Add `| stats count(*) by bin(5m)` etc. |
| SEARCH expression error | Syntax (braces/quotes) or missing `id` | Use `'{Namespace,Dim} MetricName="X"'`; set target id/refId |
| Throttling / `Rate exceeded` | Many panels querying many metrics | Increase refresh interval, widen periods, reduce SEARCH fan-out |

---

See [`README.md`](README.md) for the dashboard guide and IAM/authentication setup, and [`../grafana/cheatsheet.md`](../grafana/cheatsheet.md) for shared Grafana concepts.
