# Grafana × SQL databases — Template Pack

Query templates and a ready dashboard for the three built-in Grafana SQL data sources:

| Plugin | Grafana data source | Folder |
|---|---|---|
| PostgreSQL (incl. TimescaleDB) | **PostgreSQL** | [`postgresql/`](postgresql/) — query library + **importable dashboard** |
| MySQL / MariaDB | **MySQL** | [`mysql/`](mysql/) — query library |
| Microsoft SQL Server | **Microsoft SQL Server** | [`mssql/`](mssql/) — query library |

Every query in this folder is plain SQL executed by Grafana at query time. There is no query language to learn — only a handful of Grafana **macros** (documented below) that inject the dashboard time range and the interval between points.

---

## 1. What this folder gives you

```
sql/
  README.md                      ← you are here: how Grafana runs SQL + macros + conventions
  postgresql/
    queries.md                   ~25 categorized PostgreSQL templates (pg_stat_* views)
    README.md                    short guide specific to the PostgreSQL templates
  mysql/
    queries.md                   ~18 categorized MySQL 8 templates (performance_schema, information_schema)
  mssql/
    queries.md                   ~16 categorized SQL Server templates (DMVs)
  dashboards/                    (built from tools/boards/sql/) PostgreSQL Database Overview
```

---

## 2. How Grafana runs a SQL query

```
dashboard time range ──► macros expand ──► your SQL runs once per panel refresh ──► rows
                                                                                   │
                       format: "time_series"  ◄── needs a time column + ≥1 number ─┤
                       format: "table"        ◄── anything else (stats, tables, pies) ┘
```

Two things are different from Prometheus/Loki:

1. **Nothing is stored by Grafana.** Every panel refresh runs your SQL against the database. The dashboard time range is only what the macros inject — if your SQL ignores it, you get whatever the SQL returns.
2. **A panel query returns a table**, not a time series, unless you shape it. For `format: "time_series"` the result needs:
   - a time column named `time` (this is what `$__timeGroupAlias(...)` produces),
   - one or more numeric value columns,
   - optionally a string column named `metric` to split rows into separate series.

   ```sql
   SELECT
     $__timeGroupAlias(created_at, $__interval),
     status AS metric,
     count(*) AS value
   FROM orders
   WHERE $__timeFilter(created_at)
   GROUP BY 1, status
   ORDER BY 1
   ```

> **Snapshot vs. history.** System catalog views (`pg_stat_activity`, `information_schema.PROCESSLIST`, `sys.dm_exec_requests`, …) only hold the **current** state of the server. Querying them from Grafana gives a live snapshot — perfect for stat/gauge/table/pie panels, but it cannot draw a trend line: there is no history to read. For historical charts install the matching exporter (`postgres_exporter`, `mysqld_exporter`, `sql_exporter`, `mssql_exporter`, …) and scrape it with Prometheus — see [`../prometheus/`](../prometheus/). The dashboard and libraries in this folder are written with that in mind: live panels use `table` format; the few time-series recipes are for your **own** tables that contain a timestamp column.

---

## 3. Grafana macros (supported by PostgreSQL, MySQL and MySQL-compatible, and MSSQL)

| Macro | Expands to | Use it for |
|---|---|---|
| `$__timeFilter(column)` | `column BETWEEN <from> AND <to>` | The `WHERE` clause of time-series queries |
| `$__timeFrom()` | start of dashboard range as a timestamp literal | `WHERE created_at >= $__timeFrom()` |
| `$__timeTo()` | end of dashboard range as a timestamp literal | `WHERE created_at <= $__timeTo()` |
| `$__timeGroup(column, $__interval)` | dialect-specific time bucket expression (floor to interval) | Grouping rows into points |
| `$__timeGroupAlias(column, $__interval)` | same as `$__timeGroup(...)` **plus `AS "time"`** | The first column of a time-series query |
| `$__unixEpochFilter(column)` | `column BETWEEN <from_epoch> AND <to_epoch>` | `WHERE` on epoch-second integer columns |
| `$__unixEpochGroup(column, $__interval)` / `$__unixEpochGroupAlias(...)` | bucket expression on epoch-second columns (+ `AS "time"`) | Grouping epoch columns |
| `$__interval` | auto interval based on range ÷ panel width (e.g. `2m`, `1h`) | Bucket width |
| `$__interval_ms` | the same interval in milliseconds (number, no unit) | Arithmetic on intervals |
| `$__timezone` | the Grafana time zone (e.g. `UTC`) | `AT TIME ZONE '$__timezone'` on PostgreSQL if your columns are `timestamptz` |

Notes:

- The latest Grafana SQL plugins also support `$__timeGroup(column, '5m')`-style fixed intervals (e.g. `'1h'`). Prefer `$__interval` for reusable dashboards.
- Macro **names** are the same across engines, but the SQL they render is dialect-specific. Grafana picks the right rendering for the data source you attached the query to.
- On **PostgreSQL**, if your time column is `timestamptz` and the dashboard timezone differs from UTC, wrap the column or rely on Grafana's UTC timestamps; keep time columns `timestamptz` when possible.
- On **MSSQL**, the time column should be `datetime`/`datetime2`/`datetimeoffset`; `$__timeGroupAlias` renders a `DATEADD`/`DATEDIFF` bucket expression.

### Variable interpolation

Template variables (dashboard dropdowns) are substituted into the SQL **before** it is sent:

| Syntax | Rendered as | Typical use |
|---|---|---|
| `'${var}'` or `'$var'` | the selected value inside your quotes | `WHERE datname = '${datname}'` |
| `${var:sqlstring}` | the value wrapped and escaped as a SQL string literal | `WHERE name = ${name:sqlstring}` |
| `${var:csv}` | comma-separated values without quotes (numbers, or `'a', 'b'` when the variable is multi-value with SQL formatting) | `WHERE id IN (${ids:csv})` |
| `${var:singlequote}` / `${var:doublequote}` / `${var:pipe}` | joined multi-value with `'`, `"` or `\|` | custom lists |
| `${var:raw}` | value with no formatting (use sparingly) | identifiers you control |

Two rules that save hours of debugging:

- **A variable query returns the list of dropdown options.** For SQL data sources the variable's query is itself a SQL statement that must return **one column** (the values). Give it `refresh: 2` ("On dashboard load") so it re-runs when the dashboard opens.
- **Treat SQL dashboards as code.** Anyone who can edit the dashboard (or a textbox variable) controls SQL that runs with the data source's database user. Use a **read-only monitoring user** with `pg_monitor` / `SELECT` on the catalog views (PostgreSQL), `PROCESS` + `SELECT` on `performance_schema` (MySQL), `VIEW SERVER STATE` (SQL Server). Never point a Grafana SQL data source at a superuser "just in case".

---

## 4. Provisioning & connection checklist

Full provisioning YAML for every plugin lives in [`../grafana/provisioning/datasources/`](../grafana/provisioning/datasources/). Minimal example (PostgreSQL):

```yaml
apiVersion: 1
datasources:
  - name: PostgreSQL
    type: grafana-postgresql-datasource
    uid: ds-postgres
    url: db.example.internal:5432
    user: grafana_ro
    secureJsonData:
      password: ${DB_PASSWORD}
    jsonData:
      database: postgres
      sslmode: require
      postgresVersion: 1600
      timescaledb: false
```

Checklist before you import a dashboard:

1. The Grafana SQL data source can reach the database (network/firewall, TLS settings).
2. The user has permission to read the system views used by the queries:
   - PostgreSQL: role `pg_monitor` (covers `pg_stat_*`, `pg_locks`, `pg_settings`) — `GRANT pg_monitor TO grafana_ro;`; `pg_stat_statements` additionally needs `SELECT` on the extension view and the extension installed.
   - MySQL 8: `SELECT` on `performance_schema` and `information_schema`; `PROCESS` privilege to see all sessions in `PROCESSLIST`.
   - SQL Server: `VIEW SERVER STATE` (and `VIEW ANY DEFINITION` for database metadata).
3. The dashboard's datasource prompt (`${DS_POSTGRES}`, `${DS_MYSQL}`, `${DS_MSSQL}`) is mapped to that data source during import.
4. For provisioned (file-based) dashboards, replace the placeholder once — see the [root README](../README.md#4-provisioning-from-files-gitops).

---

## 5. Templates in this folder

| File | What you get | Panel types that fit |
|---|---|---|
| [`postgresql/queries.md`](postgresql/queries.md) | Connections & limits, sessions, long-running queries, blocking chains, locks, wait events, database/table sizes, cache hit ratio, transaction & deadlock counters, autovacuum / dead tuples, vacuum progress, unused indexes, XID wraparound, replication lag, `pg_stat_statements` top queries | stat, gauge, table, pie, bar gauge |
| [`postgresql/README.md`](postgresql/README.md) + [`dashboards/postgresql-database-overview.json`](dashboards/postgresql-database-overview.json) | 23 live panels wired together with a `$datname` dropdown | ready to import |
| [`mysql/queries.md`](mysql/queries.md) | Connections & limits, QPS baseline, buffer pool hit ratio, processlist / long queries, session states, schema & table sizes (with `data_free`), table IO, statements by digest, lock waits, open InnoDB transactions, replication health, temp tables | stat, table, pie, bar gauge |
| [`mssql/queries.md`](mssql/queries.md) | Sessions & requests, long-running requests, blocking, connections vs limit, memory, buffer pool per database, top CPU queries, wait stats, database & file sizes, tempdb, AG/replica lag, SQL Agent failures, uptime | stat, table, pie, bar gauge |

All three are **read-only** queries against catalog views; none of them touches your application tables.

---

## 6. FAQ / troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Panel shows *"Data is missing a time field"* / *"Failed to convert to time series"* | `format` is `time_series` but the query has no `time` column | Use `$__timeGroupAlias(...)` as first column, or switch the panel target's **Format** to `Table` |
| A time-series panel shows one point or a flat line | You queried a snapshot view (no history) | Use table/stat panels for snapshots; export with an exporter → Prometheus for trends |
| `permission denied for table pg_stat_activity` / empty DMVs | Monitoring user lacks privileges | PostgreSQL: `GRANT pg_monitor`; MySQL: `PROCESS`; MSSQL: `VIEW SERVER STATE` |
| `relation "pg_stat_statements" does not exist` | Extension not installed | `CREATE EXTENSION pg_stat_statements;` (needs `shared_preload_libraries`) or skip that panel |
| `ONLY_FULL_GROUP_BY` errors (MySQL) | `GROUP BY` omits non-aggregated columns | Include every non-aggregated column in `GROUP BY` |
| A variable dropdown is empty | Variable query returned 0 rows or wrong column count | Run the variable's SQL in the DB client first; it must return exactly one column |
| Huge `$__interval` buckets / slow queries | Long time range on large tables | Add an index on the time column, narrow the range, or pre-aggregate |

---

## 7. Extending

Add a query to any `queries.md`, or add a panel to the PostgreSQL dashboard:

```js
// tools/boards/sql/postgresql.mjs
table('My new panel', [sql(`SELECT ...`)], { w: 12, h: 8, description: 'What it shows' })
```

then rebuild only this group:

```bash
node tools/build.mjs --group sql
```
