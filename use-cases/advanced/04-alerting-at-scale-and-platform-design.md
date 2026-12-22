# Advanced · 04 — Alerting at Scale, Cost and Platform Design

**Tier:** Advanced · **Plugins:** all (`grafana` general + every data source) · **Where the examples live:** [`prometheus/rules/`](../../prometheus/rules/), [`loki/rules/`](../../loki/rules/), [`tempo/rules/`](../../tempo/rules/), [`grafana/README.md`](../../grafana/README.md), [`prometheus/README.md`](../../prometheus/README.md), [`tools/provision.mjs`](../../tools/provision.mjs)

The earlier tiers answer "what do I query?". This file answers the platform questions: **where do rules live, how do alerts reach the right person, how do we stop paying for cardinality we never read, and how does a team ship all of this safely?**

---

## A4.1 — Decide where an alert lives: Prometheus rules vs Grafana-managed rules

| | Prometheus / Loki / Mimir ruler rules (files) | Grafana-managed alerting |
|---|---|---|
| Written as | YAML rule files (`prometheus/rules/*.yml`) | UI / provisioning API / Terraform |
| Evaluated by | data-source side (Prometheus, Loki ruler) | Grafana's unified alerting engine |
| Multi-datasource conditions | one rule = one data source | one rule can combine queries from **different** data sources |
| Routing / notification | Alertmanager (external) or Grafana's Alertmanager integration | Grafana notification policies (built-in) |
| Testing | `promtool test rules`, `amtool` | UI preview / "Test rule" |
| Best for | PromQL/LogQL-native teams, SLO burn-rate rules, high-volume recording rules | cross-source conditions, SQL/cloud alerts, teams whose only UI is Grafana |

**Rule of thumb in this repo:** **recording rules always live next to the data source** (`prometheus/rules/recording-rules.yml`, `loki/rules/alerting-rules.yml`) because they exist to make queries cheap and are needed by both dashboards and alerting. **Alert rules** follow the same convention in the example files, but the expressions are written so they can be pasted into a Grafana-managed rule unchanged — the same PromQL text works in both engines.

**Never duplicate the same alert in both engines** — you get two pages for one incident, and the two break at different times. Pick one per signal, document it in the rule's annotation.

---

## A4.2 — The alert lifecycle and how to make it behave

```
query (instant) → condition → Pending (for: Xm) → Firing → Resolved
                                   ↑ repeats every evaluation interval
```

| Setting | What it does | Guidance |
|---|---|---|
| **Evaluate every** | how often the rule runs | `1m` default; `30s` for availability pages; `5m` for capacity tickets |
| **for / Pending period** | how long it must be true before firing | symptom alerts `2–5m`; "target down / no data" use `0m` so you page immediately |
| **Keep firing for** | keeps the alert Firing for N minutes after the condition clears (Grafana) | useful for flapping thresholds — no "resolved" 30 seconds before the next fire |
| **No data** | what to do when the query returns nothing | `Alerting` for heartbeat/up alerts (absence *is* the signal); `Normal` for optional metrics |
| **Error** | query execution failed | `Alerting` (can't prove it's healthy) — but fix noisy errors instead of masking them |
| **Labels** | routing keys | always `severity: warning|critical`, plus `team`, `service`, `slo` |
| **Annotations** | human text | summary (what + where) + description (value + trend) + runbook URL or dashboard UID |

**Label design is the contract:** notification policies route on labels only. If some rules emit `severity: warning` and others `sev: low`, one of them will silently land in the default receiver at 3am.

---

## A4.3 — Routing, grouping, inhibition, mute timings and silences

**Grafana notification policy (provisioned):**

```yaml
apiVersion: 1
policies:
  - orgId: 1
    receiver: team-email          # default receiver
    group_by: ['alertname', 'service']
    group_wait: 30s
    group_interval: 5m
    repeat_interval: 4h
    routes:
      - receiver: pagerduty-critical
        repeat_interval: 1h
        group_wait: 10s
        matchers:
          - severity = critical
      - receiver: slack-warnings
        object_matchers:
          - ['severity', '=', 'warning']
```

**Alertmanager equivalent (Prometheus-native path):**

```yaml
route:
  receiver: default-slack
  group_by: [alertname, cluster, service]
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 4h
  routes:
    - matchers: [severity="critical"]
      receiver: pagerduty
      repeat_interval: 1h
inhibit_rules:
  # if the target is down, suppress the CPU/latency/error warnings it causes
  - source_matchers: [alertname="TargetDown"]
    target_matchers: [severity="warning"]
    equal: [job]
```

**Grouping** combines alerts that share `group_by` labels into one notification (a node reboot produces 15 alerts → one message). **Inhibition** drops target alerts while a source alert is firing. **Mute timings** (Grafana) / **silences** (Alertmanager) suppress during planned maintenance — always with an expiry and a comment; never silence by `alertname` globally.

**Note on `object_matchers`:** current Grafana provisioning uses `matchers` (string list); `object_matchers` appears in older examples and in some API payloads. If the API rejects the policy, copy the exact schema the UI emits via the policy editor's export — do not guess between versions.

---

## A4.4 — Rule architecture, unit tests and CI gates

**Group by owning concern, not by "all alerts":** one group per signal family with its own `interval` (`reusable.node.recording`, `reusable.container.recording`, `reusable.kubernetes.recording`, `loki-logs-alerts`, …). Rules in a group share an evaluation pass, so an alert that depends on a recording rule must be in a group evaluated **later or at the same interval** (Prometheus evaluates groups sequentially in file order).

**Unit-test rules before they page people.** `promtool test rules` runs your PromQL against synthetic series:

```yaml
# prometheus/tests/recording_test.yml (example — create it, then `promtool test rules prometheus/tests/recording_test.yml`)
rule_files:
  - ../rules/recording-rules.yml
evaluation_interval: 1m
tests:
  - interval: 1m
    input_series:
      - series: 'node_cpu_seconds_total{instance="h1", job="node", mode="idle"}'
        values: '0+1x20'       # idle grows 1s per 60s → idle rate 1/60 → utilization = 1 - 1/60 ≈ 0.9833
      - series: 'node_cpu_seconds_total{instance="h1", job="node", mode="user"}'
        values: '0+59x20'
    promql_expr_test:
      - expr: instance:node_cpu_utilization:ratio{instance="h1"}
        eval_time: 10m
        exp_samples:
          - labels: '{instance="h1"}'
            value: 0.9833333333
```

**CI gate for this repo (no external services needed):**

```bash
node tools/build.mjs              # regenerate + validate every dashboard (grid, queries, datasource placeholders)
node tools/validate-rules.mjs     # structural check of all <plugin>/rules/*.yml
promtool check rules prometheus/rules/*.yml   # full PromQL parse (if promtool is installed)
promtool check config prometheus/prometheus.yml
```

**Failure modes worth knowing:** a syntax error in one rule makes Prometheus **skip the entire group** (the rest still load); a recording rule that references a series that does not exist silently produces no data (alert with `absent()` on the recorded name if it matters); a rule file with duplicate group names across files is rejected.

---

## A4.5 — Cardinality and cost control

**Prometheus cardinality** is the #1 reason a monitoring stack gets slow or expensive. Find the culprits:

```promql
# Number of active series per metric name — top 15 (heaviest first)
topk(15, count by (__name__) ({__name__=~".+"}))

# Series scraped per target vs accepted (drop ratio tells you if relabeling works)
scrape_samples_scraped - scrape_samples_post_metric_relabeling

# Head series (RAM driver) and chunks
prometheus_tsdb_head_series
```

**Drop at scrape time (`metric_relabel_configs`):** the only cheap place — it never reaches storage.

```yaml
scrape_configs:
  - job_name: api
    metric_relabel_configs:
      # drop a debug metric nobody queries
      - source_labels: [__name__]
        regex: 'http_request_duration_seconds_bucket'
        action: drop
      # drop low-value buckets from one histogram (chain __name__ and le so other metrics are untouched)
      - source_labels: [__name__, le]
        regex: 'http_request_duration_seconds_bucket;0\.001|http_request_duration_seconds_bucket;0\.005'
        action: drop
```

**Log & event stores:**

| Store | Levers | Watch out |
|---|---|---|
| Loki | per-tenant `limits_config` (ingestion rate, max streams, retention via `limits_config.retention_period`), drop debug streams at the collector (Alloy/Promtail pipeline stages), never label with high-cardinality values | more streams = more index; `| json` at query time is CPU, not storage |
| Elasticsearch | ILM (hot→warm→cold→delete), `rollover` size/age, disable `_source`/indexing of fields you never search, exclude debug indices from Grafana queries | per-field mappings explode with unbounded dynamic fields |
| Log Analytics | workspace **daily cap** + **table-level plan/basic logs**, drop noisy tables (`ContainerLog` → `ContainerLogV2`), filter at the DCR (data collection rule) | `search *` / `union *` scans cost more than indexed `where` |
| CloudWatch | metric resolution & retention (1m for 15 days, 5m for 63 days…), log group retention (never "never expire"), log insights scans | Metrics Insights only covers the last 3h ([`mid/04`](../mid/04-capacity-cost-and-rightsizing.md) M4.4) |
| GCP Cloud Monitoring | log sinks/exclusions, metric descriptor retention, PromQL range scans per read | each dashboard refresh = API reads against quota ([`google-cloud-monitoring/README.md`](../../google-cloud-monitoring/README.md)) |

**Process:** review `topk(15, count by (__name__) (...))` monthly; a new label on a busy counter (e.g. `user_id`, full `path`) can multiply series by 100× overnight — catch it in code review of the instrumentation, not in the bill.

---

## A4.6 — Provisioning and GitOps for dashboards, data sources and rules

The repo is already dashboard-as-code: `tools/boards/<plugin>/*.mjs` are the source, `node tools/build.mjs` emits JSON, `node tools/provision.mjs --out ./dist/dashboards` stamps real UIDs into the `${DS_*}` placeholders.

**Grafana data source provisioning (`grafana/provisioning/datasources/datasources.yml`):**

```yaml
apiVersion: 1
datasources:
  - name: Prometheus
    type: prometheus
    uid: ds-prometheus            # must match tools/provision.mjs --map DS_PROMETHEUS=ds-prometheus
    access: proxy
    url: ${PROM_URL}              # from the container environment — never hard-code hosts/creds in Git
    isDefault: false
    jsonData:
      httpMethod: POST
      timeInterval: 15s
      exemplarTraceIdDestinations:
        - name: trace_id
          datasourceUid: ds-tempo
    secureJsonData:
      httpHeaderValue1: ${PROM_TOKEN}
```

**Dashboard provider (`grafana/provisioning/dashboards/provider.yml`):** mount `./dist/dashboards`, `foldersFromFilesStructure: true`, `allowUiUpdates: false` (Git is the source of truth; UI edits are lost on restart by design), `updateIntervalSeconds: 30` for hot reload.

**Pipeline shape:**

```
PR: edit tools/boards/*.mjs → node tools/build.mjs → node tools/validate-rules.mjs → commit JSON
main: merge → CD copies dist/ + rules/ + provisioning/ to the Grafana/Prometheus/Loki hosts → reload
```

---

## A4.7 — Security, governance and multi-environment layout

- **One data source per environment/tier**, named consistently (`prom-prod`, `prom-staging`, `pg-warehouse`), provisioned with a **read-only credential** scoped to what the dashboards need (Prometheus: none by default; PostgreSQL: a `ro` role with `SELECT` only; Elasticsearch: a role restricted to `logs-*`; CloudWatch/Azure/GCP: read-only viewer roles — see each plugin README's auth section).
- **Secrets never enter Git or dashboard JSON.** Use environment substitution in provisioning (`${PROM_TOKEN}`), Grafana's secure JSON fields, or a secret manager. Dashboards reference data sources by **UID placeholder** (`${DS_PROMETHEUS}`) and nothing else.
- **Least privilege in Grafana:** *Viewer* for on-call consumers, *Editor* for dashboard owners, *Admin* for platform. Use folders + permissions per team in multi-tenant setups; alert rule permissions follow folders.
- **Sensitive data in logs/metrics:** mask at the collector (Loki pipeline `replace` stage, Fluent Bit filters, DCR transformations); never add `user_id`, `email`, `authorization` as metric labels; restrict who can run ad-hoc Explore queries against production logs.
- **Audit:** Grafana's audit log (Enterprise) / unified alerting history + versioned dashboards (Git commits) give "who changed what, when".
- **Environment naming:** the same dashboard with a `$env`-driven data source select is tempting but leaks prod data into a staging view accidentally; the safer pattern is **separate datasource UID per env** and *separate provisioned folders* (`prod/`, `staging/`) — or the chained `env` variable pattern from [`mid/05`](../mid/05-reusable-dashboards-and-variables.md) M5.1 when one Prometheus already carries an `env` label.

---

## A4.8 — Close the loop: post-incident review with the data you already have

**Timeline from signals (not from memory):**

```promql
# Deploy / restart markers in the window: counter resets show restarts
resets(process_start_time_seconds{job="api"}[24h]) > 0

# Config/state changes captured by node exporter (textfile collector or systemd restarts)
changes(node_systemd_unit_state{state="active", name=~"api.*\\.service"}[1h]) > 0

# Error budget consumed during the incident (28d budget vs incident window)
sum(increase(http_requests_total{job="api", status=~"5.."}[1h]))
/
(sum(increase(http_requests_total{job="api"}[1h])) * 0.001)
```

**Grafana annotations** are the cheapest timeline layer: fetch deploy events from CI (`POST /api/annotations` on each deploy, entity `deployment`), add a region tag for alert firings, and every dashboard graph shows a vertical line labelled "deploy v1.42 at 14:02" directly over the latency jump. Grafana can also auto-annotate from a Prometheus expression (Annotations → Prometheus query `changes(process_start_time_seconds[1m]) > 0`).

**The review checklist**

1. **Detect:** how long from first bad sample to first alert? Compare the incident's start on the graph with the alert's start — a gap means the `for:`/threshold/threshold-type is wrong, not the people.
2. **Diagnose:** which tier answered "why" fastest — metric, trace, log, or a dashboard link that was missing? Add the missing panel/link/exemplar.
3. **Mitigate:** was there a runbook link in the alert annotation that pointed to the right dashboard?
4. **Prevent:** does the signal deserve a new SLO rule, a recording rule, a capacity check, or just a `for:` change? Record action items on the issue and link the postmortem to the alert rule's annotation.
5. **Cost:** did the investigation require scanning huge log ranges because the time range was widened? A better label or recording rule would have avoided it — file it.
