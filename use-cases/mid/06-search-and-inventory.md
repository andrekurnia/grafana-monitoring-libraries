# Mid · 06 — Search, Discovery and Inventory

**Tier:** Mid · **Plugins:** `elasticsearch`, `grafana-azure-monitor-datasource` (Resource Graph), `loki` (label discovery), `prometheus` (metric discovery) · **Dashboards:** [`elasticsearch/dashboards/logs-overview.json`](../../elasticsearch/dashboards/logs-overview.json), [`azure-monitor/dashboards/vm-logs-overview.json`](../../azure-monitor/dashboards/vm-logs-overview.json), [`prometheus/dashboards/metric-explorer.json`](../../prometheus/dashboards/metric-explorer.json) · **Libraries:** [`elasticsearch/query-library.md`](../../elasticsearch/query-library.md), [`azure-monitor/kql-library.md`](../../azure-monitor/kql-library.md)

"Where is X, and what state is it in?" is a different question from "is X healthy?". This file covers finding things: documents in Elasticsearch, resources in Azure, metrics/series in Prometheus, labels in Loki.

---

## M6.1 — Elasticsearch: find the document (Lucene)

**Where:** [`elasticsearch/dashboards/logs-overview.json`](../../elasticsearch/dashboards/logs-overview.json) (`$level` textbox), or Explore → Elasticsearch (Lucene mode). Time field: `@timestamp`.

| Need | Lucene query |
|---|---|
| Errors for one service | `level:(ERROR OR FATAL) AND service.name:"checkout"` |
| Exact phrase in the message | `message:"connection refused"` |
| All terms (AND) | `level:ERROR AND message:timeout AND message:database` |
| Any term (OR) | `level:(ERROR OR WARN)` — parentheses matter! `level:ERROR OR WARN` means `(level:ERROR) OR (any field = WARN)` |
| Exclude health checks | `NOT message:"/healthz"` |
| Wildcard on a keyword field | `service.name:check*` (leading wildcard `*foo` is slow — avoid) |
| Numeric range | `status_code:[500 TO 599]` |
| Time relative to now | `@timestamp:[now-15m TO now]` (Grafana usually supplies the range; use this only in Explore/Discover) |
| Nested / ECS field | `http.response.status_code:500` |

**Read it:** Lucene syntax works best on **keyword-mapped** fields (exact match) and **text** fields (analyzed full-text). If `message:timeout` matches nothing but the text clearly says `timeout`, the field is probably `keyword`-mapped: use `message:"connection timeout"` or `message.keyword:*timeout*`. Check the field type in Kibana/Dev Tools (`GET logs-*/_mapping`) or by looking at what the ES dashboard's autocomplete suggests.

---

## M6.2 — Elasticsearch: aggregate logs into answers (bucket aggregations & ES|QL)

**Where:** panel editor → Elasticsearch target with `metrics` + `bucketAggs` (see [`elasticsearch/query-library.md`](../../elasticsearch/query-library.md) §3–§5). A saved search is not an answer; an aggregation is.

```json
{
  "query": "level:(ERROR OR FATAL)",
  "queryType": "lucene",
  "metrics": [{ "id": "1", "type": "count" }],
  "bucketAggs": [
    { "id": "2", "type": "date_histogram", "field": "@timestamp", "settings": { "interval": "auto" } },
    { "id": "3", "type": "terms", "field": "service.name.keyword", "settings": { "size": "10", "order": "desc", "orderBy": "_count" } }
  ]
}
```

That target produces one line per service over time (date histogram × terms). Swap `count` for `cardinality` (unique users/hosts), `percentiles` on a latency field, `avg`/`max` on a numeric field. Use the **table** panel with a single `terms` bucket to get a top-N table.

```text
# ES|QL — same question, faster to read, sorted top errors by service
FROM logs-*
| WHERE @timestamp >= NOW() - 24 HOURS
| WHERE level IN ("ERROR", "FATAL")
| STATS errors = COUNT(*) BY service.name
| SORT errors DESC
| LIMIT 20
```

**Read it:** ES|QL needs Elasticsearch **8.11+** and a Grafana version with the ES|QL target; it applies the dashboard time range automatically. For older stacks use Lucene + bucket aggregations.

---

## M6.3 — Azure Resource Graph: inventory everything (VMs, disks, IPs, tags)

**Where:** any panel → query type **Azure Resource Graph** (or Explore → Azure Monitor → Resource Graph). Target: `azureResourceGraph: { query, subscriptions: ["$subscription"] }`. Needs **Reader** on the subscription.

```kql
// 1. Resource count by type — the inventory in one table
Resources
| summarize Total = count() by type
| order by Total desc

// 2. VMs with size, power state and OS (see also the full recipes in azure-monitor/kql-library.md §11)
Resources
| where type =~ "microsoft.compute/virtualmachines"
| extend PowerState = tostring(properties.extended.instanceView.powerState.code)
| project name, resourceGroup, subscriptionId, location, vmSize = properties.hardwareProfile.vmSize, PowerState, osType = properties.storageProfile.osDisk.osType

// 3. Public IPs that expose something
Resources
| where type =~ "microsoft.network/publicipaddresses"
| where isnotempty(properties.ipAddress)
| project name, resourceGroup, ip = properties.ipAddress, allocation = properties.publicIPAllocationMethod, sku = sku.name

// 4. Tag compliance: resources missing the "env" tag
Resources
| where isnull(tags["env"])
| summarize Missing = count() by type
| order by Missing desc
```

**Read it:** Resource Graph has **no time dimension** — it is a point-in-time inventory (use it in table panels and variables, not time-series). Combine with metrics dashboards by using the same names: a table from Resource Graph listing VM names, and a time-series from Azure Monitor Metrics or Log Analytics per VM. Resource Graph is also the cheapest way to power a resource picker variable for a metrics dashboard (the legacy `ResourceNames(...)` / structured picker in `azure-monitor/kql-library.md` §12).

---

## M6.4 — Prometheus: which metric, which labels, which series? (Metric Explorer)

**Where:** [`prometheus/dashboards/metric-explorer.json`](../../prometheus/dashboards/metric-explorer.json) — variables `$job`, `$instance`, `$metric` (any metric name from Prometheus, regex `metrics(.+)`), `$group_by`, `$agg`, `$top`.

**Workflow**

1. Open **Metric Explorer**, type part of a metric name in `$metric` (Grafana completes it from Prometheus `/api/v1/label/__name__/values`).
2. The row of stats (**Matching Series / Minimum / Maximum / Average**) tells you whether the metric exists, how many series, and the value range.
3. **Raw Series** shows the label sets; switch `$group_by` (job, instance, namespace, pod, container, node, device, mode, mountpoint, le) to see how labels split the metric.
4. For counters, use the **Rate** / **Increase** panels; for gauges the **Aggregated** panel.
5. When a series looks interesting, copy the query and turn it into a permanent panel (or add an alert) — Metric Explorer is for discovery, not for on-call.

**Browse without a dashboard (Explore):** Prometheus → *Metric browser* lists every metric with its current results; the *Explain* tab shows the query plan and the raw series counts per step — invaluable when a panel is slow or returns *many-to-many* errors.

---

## M6.5 — Loki: discover labels, then stream selectors

Loki is **not** full-text indexed by default — the only fast filters are labels (stream selectors); line filters then scan the matching chunks. Find labels before writing queries:

- **Explore → Loki → Label browser:** lists every label name; pick `namespace`, `app`, `pod`… and it shows the values with series counts and log volume. That is where you confirm the label really exists.
- **Dashboards fill dropdowns from the same source** via *Label values* variable queries (`refId: StandardVariableQuery`, `type: 2`): `label_values(namespace)` → `label_values({namespace=~"$namespace"}, app)` — the `loki` dashboard does exactly this.
- **Logs volume histogram** above the Explore result: which streams carry traffic at each moment (useful to spot which pod is spamming).
- Typical Kubernetes label set: `namespace`, `pod`, `container`, `app` (or `app_kubernetes_io_name`), `stream` (stdout/stderr), `cluster`.

**Read it:** if a dashboard dropdown is empty, the label name does not exist on the streams — check the label browser before editing the variable query.

---

## M6.6 — Search hygiene and cost

| Store | What is cheap | What is expensive | Rule |
|---|---|---|---|
| Elasticsearch | keyword term filters, date range on `@timestamp`, aggregations on keyword fields | leading wildcards, `query_string` over all fields, deep `size` pagination, scripts | filter on `@timestamp` + keyword fields; aggregate, don't scroll |
| Loki | stream selectors on labels, `|=` literal line filters, short ranges | broad `{namespace=~".*"}`, regex `|~` over long ranges, parsing before filtering | narrow labels → `|=` → parse → aggregate |
| Log Analytics | `where` on time + indexed columns, `summarize` early | `search *`, `union *`, large `parse`/`mv-expand` | filter early; see `azure-monitor/README.md` §6 last row |
| Azure Monitor metrics | one resource, fixed grain, few dimensions | many resources × many dimensions × short refresh | pin grain; limit `resources[]` |
| Prometheus | indexed selectors, aggregated queries | regex matchers on high-cardinality labels, raw `__name__` browser on huge TSDB | use Metric Explorer, then write a narrow query |

**The find-anything checklist**

1. **Metrics first** — the cheapest and fastest way to know *whether* something exists / changed: Metric Explorer (Prometheus), Metrics Builder (Azure Monitor / CloudWatch / GCP), table panels on platform metrics.
2. **Inventory second** — "what exists": Resource Graph (Azure), ES term aggregations, Prometheus label discovery.
3. **Documents last** — "what exactly happened": Lucene / LogQL / KQL after narrowing time + labels.
4. **Always narrow time before broadening filters** — a 15-minute window with a broad filter is cheaper than a 7-day window with ten filters.
