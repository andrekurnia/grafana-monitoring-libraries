# PostgreSQL Dashboard — `postgresql-database-overview.json`

An import-ready Grafana dashboard (23 panels, 23 SQL queries) that shows the live health of a PostgreSQL instance using only system catalog views. It lives in [`../dashboards/postgresql-database-overview.json`](../dashboards/postgresql-database-overview.json) and is generated from [`tools/boards/sql/postgresql.mjs`](../../tools/boards/sql/postgresql.mjs).

## Before you import

1. **Create a monitoring role** (or reuse one) — read-only, with access to statistics views:

   ```sql
   CREATE ROLE grafana_ro LOGIN PASSWORD 'change-me';
   GRANT pg_monitor TO grafana_ro;
   -- only if you want the pg_stat_statements panel:
   -- CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
   -- GRANT SELECT ON pg_stat_statements TO grafana_ro;
   ```

   `pg_monitor` (PostgreSQL 10+) inherits `pg_read_all_stats`, `pg_read_all_settings` and `pg_stat_scan_tables`, which covers everything this dashboard reads. `pg_stat_statements` needs its own grant and the extension to be preloaded.

2. **Add the data source** in Grafana: *Connections → Data sources → PostgreSQL*, host `db-host:5432`, database name, user `grafana_ro`, password, SSL mode `require` (or stricter). Or provision it from [`grafana/provisioning/datasources/postgresql.yml`](../../grafana/provisioning/datasources/postgresql.yml).

3. **Import the dashboard**: *Dashboards → New → Import → Upload dashboard JSON file* → pick `sql/dashboards/postgresql-database-overview.json` → select your PostgreSQL data source when Grafana asks for **PostgreSQL** (the `${DS_POSTGRES}` placeholder).

## Dashboard variables

| Variable | Type | Query | Purpose |
|---|---|---|---|
| `Database` (`$datname`) | Query (SQL) | `SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname` | Selects the database for the size, cache-hit-ratio, top-tables and table-stats panels. Refreshed on dashboard load. |

Panels that report **instance-wide** numbers (connections, max_connections, long-running queries, deadlocks, locks, replication) are intentionally not filtered by `$datname` — they describe the whole PostgreSQL server. Panels that read per-database views (`pg_stat_database`, `pg_statio_user_tables`, `pg_stat_user_tables`, `pg_stat_user_indexes`) are filtered by the selected database.

## Panels

### Row: PostgreSQL Summary

| Panel | Type | What it shows | Notes |
|---|---|---|---|
| Connections | stat | Client backends on the whole instance | `pg_stat_activity` |
| Long-Running Queries | stat | Active queries older than 1 minute | thresholds 1 / 5 |
| Idle In Transaction | stat | Sessions holding an open transaction without running a query | thresholds 1 / 3 — usually an app bug |
| Blocked Sessions | stat | Sessions waiting on a lock (`pg_blocking_pids`) | any sustained value > 0 is worth a look |
| Connections vs max_connections | gauge | `%` of `max_connections` in use | 70% yellow, 90% red |
| Buffer Cache Hit Ratio | gauge | `blks_hit / (blks_hit + blks_read)` for `$datname` | 90% yellow, 99% green |
| Database Size | stat | `pg_database_size($datname)` | unit: bytes |
| Deadlocks | stat | Sum of `pg_stat_database.deadlocks` | cumulative since stats reset |
| Rollback Ratio | stat | `xact_rollback / (xact_commit + xact_rollback)` | cumulative since stats reset |

### Row: Sessions, Waits & Locks

| Panel | Type | What it shows |
|---|---|---|
| Connections by State | pie | Active / idle / idle in transaction / … per state |
| Active Sessions by Wait Event | pie | Wait class of active sessions (CPU = on-CPU) |
| Locks by Mode | pie | `pg_locks` grouped by lock mode |
| Active Sessions (non-idle) | table | pid, user, app, client, state, wait event, transaction age, query age, query text |
| Long-Running Queries (> 1 min) | table | Active statements older than one minute with wait event and duration |
| Blocked Queries | table | Waiters with `blocked_by` (PIDs of blockers), query age and text |

### Row: Database Statistics, Storage & Tables

| Panel | Type | What it shows |
|---|---|---|
| Database Statistics (cumulative counters) | table | Full `pg_stat_database` row per database (commits, rollbacks, tuples, deadlocks, temp files, cache hit, `stats_reset`) |
| Top Tables by Size | bar gauge | 10 largest user tables in `$datname` by heap + TOAST + indexes |
| Table Sizes (detail) | table | Same tables with total / table / index sizes in human units |
| Table Scans & Dead Tuples | table | `seq_scan`, `idx_scan`, live/dead tuples, dead %, `last_autovacuum` |
| Unused Indexes | table | Indexes with `idx_scan = 0` that don't back PK/unique/exclusion constraints, largest first |
| Top Statements by Total Time (optional) | table | `pg_stat_statements` top 15 by total execution time (PG 13+ column names) |

### Row: Replication & Health

| Panel | Type | What it shows |
|---|---|---|
| Replication (primary only, optional) | table | Connected standbys, sync state, `replay_lag_bytes`, `replay_lag` — empty on standalone servers |
| Transaction ID Wraparound Age | table | `age(datfrozenxid)` per database and `%` of the 2.1 B limit |

## Reading the dashboard like an operator

1. **Start at the top row.** Yellow/red on *Idle In Transaction* or *Blocked Sessions* is almost always an application transaction issue — jump to *Blocked Queries* and *Active Sessions* below.
2. **Long queries with `Lock` waits** in *Long-Running Queries* = blocking; **with `IO` waits** = slow storage or a missing index; **no wait event** = CPU-bound query.
3. **Connections gauge close to 100%** → check *Connections by State* (are they idle sleepers?) and *Connections by application* from [`queries.md`](queries.md) §1.4.
4. **Cache hit ratio below ~99%** on a warm database → working set larger than `shared_buffers` + OS page cache; check `temp_files` in the statistics table too.
5. **Dead tuple % high + old `last_autovacuum`** → long transactions (see *Idle In Transaction*) or autovacuum starvation; check `pg_stat_progress_vacuum` from [`queries.md`](queries.md) §6.4.
6. **Unused indexes** → validate the stats window (`stats_reset` column) covers a full month/quarter before removing anything.

## Important limitation: these are live snapshots

System catalog views have no history. Every panel above runs its SQL when Grafana refreshes; a time-series graph of `xact_commit` would show one point, not a trend. That is why all panels use table-format queries and stat/gauge/pie/table/bar visualisations.

For **history, alerting and capacity trends**, run [`postgres_exporter`](https://github.com/prometheus-community/postgres_exporter) next to PostgreSQL, scrape it with Prometheus and use [`prometheus/dashboards/linux-hosts.json`](../../prometheus/dashboards/linux-hosts.json) + [`prometheus/dashboards/fleet-overview.json`](../../prometheus/dashboards/fleet-overview.json) (the Metric Explorer and generic boards work with any exporter). Section 10 of [`queries.md`](queries.md) shows how to chart **your own** timestamped tables with Grafana macros (`$__timeGroupAlias`, `$__timeFilter`, `$__interval`).

## Customising

Edit [`tools/boards/sql/postgresql.mjs`](../../tools/boards/sql/postgresql.mjs) (each panel is one `stat` / `gauge` / `pie` / `table` / `bar` call with a `sql(...)` target), then rebuild:

```bash
node tools/build.mjs --group sql
```

Useful helper options: `w`/`h` (grid size, 24 columns wide), `description`, `thresholds`, `unit`, `valueField` (for gauges whose SQL returns several columns), `rows: true` (for bar gauges/pies that chart one bar/slice per SQL row).
