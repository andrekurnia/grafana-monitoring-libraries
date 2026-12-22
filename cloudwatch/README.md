# Grafana × AWS CloudWatch — Template Pack

EC2/EBS dashboard, query library and target-format reference for the Grafana **CloudWatch** data source (`pluginId: cloudwatch`).

```
cloudwatch/
  README.md                       ← you are here: auth/IAM, query model, dashboard guide, troubleshooting
  cloudwatch-query-library.md     metric targets, SEARCH, metric math, Metrics Insights SQL, PromQL, Logs Insights, OpenSearch SQL/PPL, per-service metric reference, variables
  dashboards/
    ec2-overview.json             AWS EC2 & EBS Overview — 10 query panels (stats, time series, Metrics Insights) + notes card
```

Generated from [`tools/boards/cloudwatch/ec2-overview.mjs`](../tools/boards/cloudwatch/ec2-overview.mjs); rebuild with `node tools/build.mjs --group cloudwatch`.

---

## 1. How Grafana queries CloudWatch (the mental model)

```
queryMode ──► "Metrics"     ──► metricQueryType 0 = Metrics search   (Builder: namespace + metricName + dimensions + statistic + period)
                             │                   1 = Metrics Insights (SQL: SELECT … FROM SCHEMA("AWS/EC2", InstanceId) …)
                             │                   2 = PromQL            (promqlExpression)
              "Logs"        ──► queryLanguage "CWLI" (Logs Insights QL) | "SQL" | "PPL" (OpenSearch)  → expression + logGroups
              "Annotations" ──► CloudWatch alarms as dashboard annotations (actionPrefix, alarmNamePrefix)
```

- **Namespace + metric + dimensions + statistic + period** identify one metric. Dimension values are exact unless `matchExact: false` with a `*` wildcard.
- CloudWatch returns **period-aggregated points** (e.g. 300 s Average). Statistics are per metric: `Average`, `Sum`, `Minimum`, `Maximum`, `SampleCount`, percentiles `p95`, `p99`, …
- **Cost/limits:** each metric query is an API call; SEARCH/Metrics Insights fan out over dimensions. Metrics Insights is billed per query and only covers the **last 3 hours**. Keep refresh at 1m+ and use `$__period_auto`.
- **Data source time handling:** Grafana maps the dashboard range to CloudWatch `StartTime`/`EndTime`; periods are chosen by the target's `period` field.

---

## 2. Authentication & IAM

The data source uses the AWS SDK credential chain. Recommended order:

1. **IAM role on the Grafana host** (EC2 instance profile, EKS IRSA / Pod Identity, ECS task role) — no keys in Grafana. `authType: default`.
2. **Access keys** (`authType: keys`) — store `accessKey` in `jsonData` and `secretKey` in `secureJsonData`.
3. **Shared credentials file** (`authType: credentials`, `sharedCredsFileName`).

Minimum policy: AWS managed **`CloudWatchReadOnlyAccess`** (metrics + logs read: `cloudwatch:ListMetrics`, `cloudwatch:GetMetricData`, `cloudwatch:GetMetricStatistics`, `cloudwatch:DescribeAlarms`, `logs:DescribeLogGroups`, `logs:StartQuery`, `logs:GetQueryResults`, `logs:StopQuery`, `tag:GetResources`). Cross-account: use `assumeRoleArn` or the data source's account switcher.

Provisioning file: [`../grafana/provisioning/datasources/cloudwatch.yml`](../grafana/provisioning/datasources/cloudwatch.yml) (uid `ds-cloudwatch`).

---

## 3. Before you import

1. **Data source** configured + *Save & test*; **default region** set.
2. **Resources emitting metrics**: EC2 instances have basic (5-minute) monitoring by default; detailed (1-minute) is optional. EBS metrics exist once a volume has I/O.
3. **Import** `cloudwatch/dashboards/ec2-overview.json` → map `${DS_CLOUDWATCH}`.
4. Pick a **region**, an **InstanceId** and a **VolumeId** in the dashboard variables (they load from your account).

---

## 4. Dashboard: `ec2-overview.json`

### 4.1 Variables (legacy CloudWatch variable functions)

| Variable | Query | Notes |
|---|---|---|
| `$region` | `regions()` | single select; gives the regions the credentials can see |
| `$instance` | `dimension_values($region, AWS/EC2, CPUUtilization, InstanceId)` | refreshes on dashboard load / region change |
| `$volume` | `dimension_values($region, AWS/EBS, VolumeReadOps, VolumeId)` | EBS volumes in the region |

Grafana migrates these string queries to structured variable queries (`queryType: regions | dimensionValues …`) when edited in the UI; the strings remain valid in imported JSON.

### 4.2 Panels

| Row | Panel | Type | Target (abbreviated) | Reading it |
|---|---|---|---|---|
| EC2 Summary | CPU Utilization | stat | `AWS/EC2 CPUUtilization` Average 300 | yellow 70%, red 90% |
| | Status Check Failed (max) | stat | `StatusCheckFailed` Maximum | red at 1 = instance/system check failing |
| | Network In (avg bytes/period) | stat | `NetworkIn` Average | bytes per 5-min period (×8/300 = bits/s) |
| EC2 Metrics | CPU Utilization (%) | timeseries | Average 300 | trend; compare with credit balance |
| | Network In / Out | timeseries | `NetworkIn`, `NetworkOut` Average | two series; bytes per period |
| | Disk Read / Write Ops | timeseries | `DiskReadOps`, `DiskWriteOps` Sum | instance-store disk ops |
| | CPU Credit Balance (min) | timeseries | `CPUCreditBalance` Minimum | burstable instances only; near 0 = throttled |
| EBS Metrics | Volume Read / Write Ops | timeseries | `AWS/EBS VolumeReadOps`, `VolumeWriteOps` Sum | volume activity |
| | Volume Queue Length (avg) | timeseries | `VolumeQueueLength` Average | > 1 sustained = volume saturated |
| Metrics Insights | Top 10 EC2 Instances by Avg CPU | timeseries | Insights SQL: `SELECT AVG(CPUUtilization) FROM SCHEMA("AWS/EC2", InstanceId) GROUP BY InstanceId ORDER BY AVG() DESC LIMIT 10` | account-wide ranking; last 3 h only; billed |

Every panel description states namespace, metric, statistic, period, unit and how to interpret the value.

### 4.3 Reading it like an operator

1. **StatusCheckFailed > 0** → instance-level problem first (network/host), before looking at CPU.
2. **CPU high + CPUCreditBalance falling** → burstable T instance out of credits; **CPU high + credits flat** → genuine load, scale up/out.
3. **VolumeQueueLength rising with VolumeReadOps** → EBS IOPS/throughput limit hit (check volume type baseline); raise IOPS or move to gp3/io2.
4. **Metrics Insights Top 10** is the account-wide "who is hottest" shortcut (replace `LIMIT 10` with `LIMIT 20`, add `WHERE` filters).

---

## 5. Provisioning checklist

- [ ] IAM role/policy attached (`CloudWatchReadOnlyAccess` + resource tagging read if using `ec2_instance_attribute`).
- [ ] Data source *Save & test* OK; default region correct.
- [ ] `$region` lists regions; `$instance` lists instances; `$volume` lists volumes.
- [ ] Dashboard imported with `${DS_CLOUDWATCH}` mapped.
- [ ] Metrics Insights panel returns series (if your account blocks Metrics Insights, remove that panel).
- [ ] Refresh interval ≥ 1m to stay within CloudWatch API rate limits.

## 6. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| *AccessDenied* / *AuthFailure* | Wrong credentials, missing IAM, wrong region | Attach `CloudWatchReadOnlyAccess`; verify region; for EKS check IRSA/ Pod Identity annotation |
| `$instance` empty | Region has no EC2 metrics or `$region` not selected yet | Pick `$region`; check credentials can call `cloudwatch:ListMetrics` |
| Panel *No data* with existing instance | Basic monitoring gap: period 300 over short range; or metric emits only on activity | Widen range; enable detailed monitoring; for NetworkOut/CPU check resource actually emits in that region |
| `CPUCreditBalance` empty | Not a burstable instance (M/C/R families don't emit credits) | Expected — ignore or remove the panel |
| Metrics Insights panel errors or empty | `ORDER BY` mismatch, limit missing, >3 h window, feature disabled | Match `ORDER BY AVG()` with `SELECT AVG()`; use ranges ≤ 3 h |
| Stat shows odd bytes value | EC2 `NetworkIn` is bytes *per period*, not per second | Multiply by 8/300 for bits/s (description says so) |
| EBS volume panels empty | Volume idle (no I/O) or wrong volume id | Pick another volume; check CloudWatch console for the volume's metrics |
| Throttled / slow dashboards | Many SEARCH/Insights queries with short refresh | Increase refresh to 1–5m, widen `period`, reduce `LIMIT`s |

## 7. Extending

Edit [`tools/boards/cloudwatch/ec2-overview.mjs`](../tools/boards/cloudwatch/ec2-overview.mjs) (`metric(namespace, metricName, dimensions, {statistic, period})`, `insights(sqlExpression)`) and run:

```bash
node tools/build.mjs --group cloudwatch
```

Per-service metric names, SEARCH, metric math, Logs Insights and OpenSearch SQL/PPL recipes: [`cloudwatch-query-library.md`](cloudwatch-query-library.md). Grafana basics: [`../grafana/README.md`](../grafana/README.md), [`../grafana/cheatsheet.md`](../grafana/cheatsheet.md).
