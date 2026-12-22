# Mid · 05 — Reusable Dashboards, Variables and Transformations

**Tier:** Mid · **Plugins:** Grafana general · **Guide:** [`grafana/README.md`](../../grafana/README.md) §5–§9 · **Cheat sheet:** [`grafana/cheatsheet.md`](../../grafana/cheatsheet.md) · **Starter template:** [`grafana/dashboards/starter-template.json`](../../grafana/dashboards/starter-template.json)

A dashboard that needs hand-editing for every environment is a liability. This file is the practical rulebook for dashboards that survive new clusters, new jobs and new team members — exactly the conventions used by every dashboard in this repo.

---

## M5.1 — One dashboard, many environments (variables do the copying)

**Goal:** one JSON file for prod/staging/dev instead of three copies that drift.

| Variable | Type | Query (`definition`) | Notes |
|---|---|---|---|
| `env` | Custom | `prod,staging,dev` | single-select (`multi: false`), no *All* — you always look at one env |
| `job` | Query (Prometheus) | `label_values(up{env="$env"}, job)` | chained: only jobs that exist in the selected env |
| `instance` | Query (Prometheus) | `label_values(up{job="$job", env="$env"}, instance)` | chained again; include *All* with value `.*` |

```promql
up{env="$env", job=~"$job", instance=~"$instance"}
```

**Rules that make it reusable**

1. **Never hard-code a datasource UID inside a dashboard JSON.** Use the import placeholder pattern (`${DS_PROMETHEUS}` in `__inputs`, `datasource.uid: "${DS_PROMETHEUS}"`), as every dashboard in this repo does. For provisioned files, `node tools/provision.mjs` substitutes them.
2. **Same variable names across dashboards** — `job`, `instance`, `namespace`, `pod`, `region`, `instance_id` — so dashboard links (`keepTime: true`, `includeVars: true`) carry the selection along.
3. **Always wrap multi-value variables in a regex matcher** (`job=~"$job"`) and give *All* the value `.*`; a single-value variable works with `=` too, but `=~` with `.*` is uniform.
4. **Custom variables for fixed option sets** (`env`, `cluster`, `agg`, `top`); **Query variables for things that change** (jobs, instances). Do not build dashboards whose options list only looks right in one cluster.

**Where the env label comes from:** Prometheus scrape config (`relabel_configs: - target_label: env`) or the exporter's own label. If your metrics have no `env` label, drop the env variable or derive it from `job` (`prod-api`, `stg-api`).

---

## M5.2 — Chained variables without the "cascading load" trap

| Chain | Queries |
|---|---|
| job → instance | `label_values(up, job)` → `label_values(up{job=~"$job"}, instance)` |
| namespace → pod → container | `label_values(kube_pod_info, namespace)` → `label_values(kube_pod_info{namespace=~"$namespace"}, pod)` → `label_values(container_memory_working_set_bytes{namespace=~"$namespace", pod=~"$pod", container!=""}, container)` |
| job → namespace → pod | `label_values(container_cpu_usage_seconds_total{job=~"$job"}, namespace)` → `label_values(kube_pod_info{namespace=~"$namespace"}, pod)` |
| region → instance → volume (CloudWatch) | `regions()` → `dimension_values($region, AWS/EC2, CPUUtilization, InstanceId)` → `dimension_values($region, AWS/EBS, VolumeReadOps, VolumeId)` |

**Rules**

- Set **Refresh** to *On time range change* (`refresh: 2`) on chained variables, *On dashboard load* (`1`) on the first one. Never *Never* for dynamic lists.
- **Sort** ascending (`sort: 1`) and set **Show:** All / multi-select deliberately. `includeAll: true` with `multi: true` is the default in the repo's `qvar()` helper; override for variables that must pick exactly one value.
- **Regex filter** on the variable (the *Regex* field) is useful: e.g. `instance` variable with regex `/^10\.0\.0\..*/` to hide localhost instances.
- **Every variable referenced in a query must exist in `templating.list`**, otherwise Grafana sends the literal `$name` to the data source → error or empty panels.

**Pitfall:** a chain with `=~` on an empty selection expands to `=~""` which matches nothing (empty string). That is correct behaviour — it means "no value selected"; fix the upstream variable whose options list is empty (usually a missing label or permissions).

---

## M5.3 — Repeating panels and rows (one panel, N copies)

**Goal:** 20 instances → 20 small panels without building 20 panels.

1. Build one panel using the variable, e.g. `Rate – $instance` with query `sum(rate(http_requests_total{instance="$instance"}[$__rate_interval]))`.
2. Panel editor → **Repeat options** → *Repeat by variable* → choose `instance`.
3. Grafana renders one panel per selected value (with multi-value + All, that is every instance) and interpolates `$instance` per copy. Title it with `$instance` so each copy is labelled.
4. Rows can repeat too: a row with *Repeat for* `namespace` repeats every panel in the row per namespace (collapse the row to keep it tidy).

**Use it for:** per-service small multiples, per-node capacity tiles, per-datasource overviews. **Do not** repeat a panel over a high-cardinality variable (pods, endpoints) — it renders hundreds of queries; use `topk()` instead.

---

## M5.4 — Transformations you will actually use

Transformations run on the query result *after* the data source, in the panel editor's **Transform data** tab. Stack them top to bottom (apply order matters).

| Need | Transformation | Notes |
|---|---|---|
| Rename `Value #A` → `Requests/s`, hide helper series | **Organize fields** | works per panel; lighter than field overrides for one-off views |
| One number from two queries (ratio, difference) | **Add field from calculation** (Binary: `A / B`) | also does unary ops / cumulative / window |
| Merge two queries into one table keyed by a field | **Join by field** (outer/inner join on `Time` or `instance`) | for SQL+Prometheus or two SQL results; timestamps must align |
| Pivot rows to columns | **Grouping to matrix** | e.g. rows = pod, columns = status, value = count |
| Sort a table by a column, drop zero rows | **Sort by** → **Filter data by value** | Filter by value: `> 0` |
| Reduce many rows to one | **Reduce** (Last, Mean, Max) | result is a single row |
| Merge two series with different label sets | **Merge** + **Add field from calculation** | or fix in the query with `sum(...)` |
| Percent of total | compute the ratio in the query | pie charts already show *percent* of the reduced values |

**Panel field overrides** (not transformations): colour one series red (`by name` → Standard options → Color → Fixed), set a per-series unit, hide a series, set custom thresholds for a single field (`by regex`). Overrides are stored in `fieldConfig.overrides` and travel with the JSON.

---

## M5.5 — Drill-downs: links that keep context

| Link type | Where | What it carries |
|---|---|---|
| Dashboard link (top right) | Dashboard settings → Links | `keepTime: true`, `includeVars: true`, `targetBlank: false` — the built-in links between sibling dashboards in this repo |
| Data link | Panel → Field → *Data links* | `${__value.time}`, `${__field.name}`, `${__data.fields.instance}`, `${__url_time_range}` → to another dashboard (`/d/<uid>?var-instance=${__data.fields.instance}&from=${__value.time}&to=...`) |
| Data link → Explore | Panel field | opens Explore with the same datasource + query so the on-call can tweak the query |
| Data link → Tempo/Jaeger trace | Panel field, after a `trace_id` exists in the table | `${__value.raw}` as the trace ID in `/explore?datasource=ds-tempo&query=...` |
| Panel link | Panel → Links | top-right corner icon on a stat (e.g. "Errors" stat → Loki dashboard filtered to the app) |

**Rule:** every drill-down passes **time range** and the **identifying label** (instance, pod, service). A link that lands on an unfiltered dashboard costs the on-call another minute; one that lands pre-filtered costs zero.

---

## M5.6 — Reusable template checklist and provisioning flow

Before you call a dashboard "reusable":

- [ ] **No hard-coded datasource UIDs** — placeholder + `__inputs` (import) or `tools/provision.mjs` (files).
- [ ] **No hard-coded environment values** in queries (no `instance="10.0.0.5:9100"`).
- [ ] Variables chained, sorted, All = `.*`, refresh set.
- [ ] Every panel has a **description** that says what it shows and the threshold meaning.
- [ ] Units set (percent 0–100 vs 0–1, bytes, seconds, Bps vs bps) — wrong units are the #1 confusion.
- [ ] Thresholds applied consistently (`fieldConfig.defaults.thresholds`).
- [ ] Notes card at the bottom: data source, required tables/labels, where the deeper docs live.
- [ ] Sibling links configured; `uid` short (`≤ 40` chars), stable, prefixed (`reusable-` in this repo).
- [ ] `node tools/build.mjs` passes for this dashboard (grid bounds, balanced queries, allowed datasource placeholder).
- [ ] Imported fresh into a *different* Grafana org/project at least once — if it breaks, something was still hard-coded.

**Provision it (GitOps):**

```bash
node tools/build.mjs                                  # regenerate JSON from tools/boards/<plugin>/*.mjs
node tools/validate-rules.mjs                         # rules still valid
node tools/provision.mjs --out ./dist/dashboards      # copy JSON with ${DS_*} → ds-* uids
```

Mount `./dist/dashboards` into Grafana's provisioned dashboards directory (`grafana/provisioning/dashboards/provider.yml` → `/var/lib/grafana/dashboards` with `foldersFromFilesStructure: true`): each plugin folder becomes a Grafana folder and updates roll out on file change (`updateIntervalSeconds`).
