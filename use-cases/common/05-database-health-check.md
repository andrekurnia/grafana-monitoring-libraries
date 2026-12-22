# Common · 05 — Database Health Check (PostgreSQL, MySQL, SQL Server)

**Tier:** Common · **Plugins:** `grafana-postgresql-datasource`, `mysql`, `mssql` · **Dashboards:** [`sql/dashboards/postgresql-database-overview.json`](../../sql/dashboards/postgresql-database-overview.json) · **Libraries:** [`sql/postgresql/queries.md`](../../sql/postgresql/queries.md), [`sql/mysql/queries.md`](../../sql/mysql/queries.md), [`sql/mssql/queries.md`](../../sql/mssql/queries.md) · **Guide:** [`sql/README.md`](../../sql/README.md)

**How Grafana SQL works (read this once):** every SQL target is a plain SQL query; Grafana wraps it with the dashboard time range only if you use the macros yourself (`$__timeFilter(col)`, `$__timeGroupAlias(col, $__interval)`, `$__timeFrom()`, `$__timeTo()`). Use **format: table** (`rawSql: true`) for snapshot queries like the ones below. The PostgreSQL dashboard uses a `$datname` variable and a read-only monitoring user (setup: [`sql/postgresql/README.md`](../../sql/postgresql/README.md)). MySQL / SQL Server equivalents are in their `queries.md` files and under each use case.

---

## C5.1 — Connections: how close to the limit are we?

```sql
-- Current client connections vs max_connections (PostgreSQL)
SELECT
  (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend') AS connections,
  current_setting('max_connections')::int AS max_connections,
  round(100.0 * (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend')
        / current_setting('max_connections')::int, 1) AS used_pct;
```

```sql
-- MySQL: threads connected vs max_connections
SELECT VARIABLE_VALUE AS connections, @@max_connections AS max_connections,
       ROUND(100 * VARIABLE_VALUE / @@max_connections, 1) AS used_pct
FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Threads_connected';
```

```sql
-- SQL Server: user sessions
SELECT COUNT(*) AS sessions FROM sys.dm_exec_sessions WHERE is_user_process = 1;
```

**Read it:** 80% used is the practical ceiling (leave headroom for admin + spikes). Hitting the limit gives `FATAL: sorry, too many clients already` / `Too many connections`. Causes: missing connection pool, connection leak in the app, too many app replicas × pool size. The shipped dashboard has **Connections**, **Connections vs max_connections** gauge and **Connections by State** pie.

---

## C5.2 — Long-running and active queries

```sql
-- PostgreSQL: queries running longer than 1 minute (excluding this dashboard's own queries)
SELECT pid, usename AS "user", application_name AS app, client_addr::text AS client,
       state, wait_event_type, wait_event,
       now() - query_start AS duration, left(query, 200) AS query
FROM pg_stat_activity
WHERE state = 'active'
  AND pid <> pg_backend_pid()
  AND now() - query_start > interval '1 minute'
ORDER BY duration DESC
LIMIT 50;
```

```sql
-- MySQL: running statements older than 5 seconds
SELECT ID, USER, HOST, DB, COMMAND, TIME AS seconds, LEFT(INFO, 200) AS query
FROM information_schema.PROCESSLIST
WHERE COMMAND <> 'Sleep' AND TIME > 5
ORDER BY TIME DESC LIMIT 50;
```

```sql
-- SQL Server: active requests over 5 seconds
SELECT r.session_id, r.status, r.command, r.wait_type, r.blocking_session_id,
       r.total_elapsed_time / 1000 AS elapsed_s, SUBSTRING(t.text, 1, 200) AS query
FROM sys.dm_exec_requests r CROSS APPLY sys.dm_exec_sql_text(r.sql_handle) t
WHERE r.session_id <> @@SPID AND r.total_elapsed_time > 5000;
```

**Read it:** look at `wait_event_type` / `wait_event`: `Lock` → blocked by another session (C5.3); `IO` → slow storage; `LWLock` → contention in shared buffers; `Client` → the app hasn't read the result. A *single* long query is often a report or a missing index; *many* long queries of the same shape are an application/plan problem (`EXPLAIN (ANALYZE, BUFFERS)` it).

**Alert idea:** count of queries > 5 minutes > 3 for `5m` → warning; any query > 30 minutes → critical (tune to your workloads).

---

## C5.3 — Blocked sessions and locks

```sql
-- PostgreSQL: sessions blocked by another session, with the blocker's pid
SELECT pid,
       usename AS "user",
       state,
       now() - query_start AS query_age,
       pg_blocking_pids(pid) AS blocked_by,
       left(query, 200) AS query
FROM pg_stat_activity
WHERE cardinality(pg_blocking_pids(pid)) > 0
ORDER BY query_age DESC;

-- Locks by mode (who holds what)
SELECT mode, count(*) AS locks FROM pg_locks GROUP BY mode ORDER BY 2 DESC;
```

```sql
-- SQL Server: blocking chains
SELECT r.session_id, r.blocking_session_id, r.wait_type, r.wait_time,
       r.total_elapsed_time / 1000 AS elapsed_s
FROM sys.dm_exec_requests r
WHERE r.blocking_session_id <> 0;
```

**Read it:** find the **root blocker** (the pid that is not blocked itself) and decide: kill it (`SELECT pg_terminate_backend(<pid>);` — confirm with the owner first) or let it finish. Recurring blocks between the same two statement shapes = lock-ordering or long-transaction issue (`idle in transaction` sessions are the usual culprit — see **Idle In Transaction** stat on the dashboard).

**Alert idea:** any blocked session for `2m` → warning; `> 10` blocked sessions → critical. Use `pg_blocking_pids` on a schedule via a Grafana Alerting SQL query (reduce: last).

---

## C5.4 — Buffer cache hit ratio

```sql
-- PostgreSQL: shared buffer hit ratio for the selected database (want > 0.99 for OLTP)
SELECT round(100.0 * sum(blks_hit) / NULLIF(sum(blks_hit) + sum(blks_read), 0), 2) AS cache_hit_pct
FROM pg_stat_database
WHERE datname = '$datname';
```

```sql
-- SQL Server: buffer cache hit ratio
SELECT CAST(a.counter AS float) AS buffer_cache_hit_ratio
FROM sys.dm_os_performance_counters a
WHERE a.counter_name = 'Buffer cache hit ratio'
  AND a.object_name LIKE '%Buffer Manager%';
```

**Read it:** cached reads are ~1000× faster than disk reads. A hit ratio < 95% on an OLTP database usually means: working set larger than RAM (scale up), a full-table scan pattern (missing index), or cold cache right after restart. Correlate with disk I/O on the host ([`common/02`](02-linux-host-health.md) C2.5) or the cloud instance's IOPS metric.

---

## C5.5 — Top tables by size and dead-tuple / bloat pressure

```sql
-- PostgreSQL: top 10 tables by total size (table + indexes + TOAST)
SELECT schemaname, relname AS "table",
       pg_size_pretty(pg_total_relation_size(relid)) AS total_size,
       pg_size_pretty(pg_table_size(relid)) AS table_size,
       pg_size_pretty(pg_indexes_size(relid)) AS indexes_size,
       pg_total_relation_size(relid) AS bytes
FROM pg_catalog.pg_statio_user_tables
ORDER BY bytes DESC
LIMIT 10;

-- Dead tuples and autovacuum activity (dead tuples rising + no recent vacuum = bloat)
SELECT schemaname, relname AS "table", n_live_tup, n_dead_tup,
       round(100.0 * n_dead_tup / NULLIF(n_live_tup + n_dead_tup, 0), 1) AS dead_pct,
       last_autovacuum, last_autoanalyze
FROM pg_stat_user_tables
ORDER BY n_dead_tup DESC
LIMIT 20;

-- Table/index scans: high seq_scan on a big table = missing index candidate
SELECT schemaname, relname AS "table", seq_scan, seq_tup_read,
       coalesce(idx_scan, 0) AS idx_scan, n_live_tup
FROM pg_stat_user_tables
ORDER BY seq_tup_read DESC
LIMIT 20;
```

**Read it:** growth = capacity conversation; dead tuples with `last_autovacuum` far in the past = autovacuum starved (tune `autovacuum_vacuum_scale_factor` on big tables, or check long-running transactions that hold back vacuum). `seq_tup_read` huge on a table with millions of rows → index that `WHERE`/join column. MySQL/SQL Server: see the `queries.md` files (information_schema tables, `sys.dm_db_index_usage_stats`).

---

## C5.6 — Deadlocks, rollbacks and transaction health

```sql
-- PostgreSQL: deadlocks and rollback ratio since stats reset
SELECT coalesce(sum(deadlocks), 0) AS deadlocks,
       round(100.0 * sum(xact_rollback) / NULLIF(sum(xact_commit + xact_rollback), 0), 2) AS rollback_pct
FROM pg_stat_database;
```

```sql
-- SQL Server: deadlock count from the default trace isn't reliable; use XE or the perf counter below
SELECT cntr_value AS deadlocks
FROM sys.dm_os_performance_counters
WHERE counter_name = 'Number of Deadlocks/sec' AND instance_name = '_Total';
```

**Read it:** deadlocks > 0 are per-period (stats reset on restart in PostgreSQL). Occasional deadlocks are normal; a rising rate = conflicting update order. The rollback ratio: an app bug (failing transactions) or lock timeouts. For "what caused it", the log is better than the counter — PostgreSQL `log_lock_waits`/`deadlock_timeout` messages, SQL Server `system_health` extended event — search them with [`common/04`](04-log-triage.md) if logs are shipped.

---

## C5.7 — Transaction ID wraparound (PostgreSQL) — the one that can stop your database

```sql
-- Wraparound age per database. > 1.0 billion = warning, > 1.5 billion = act now (max ~2.1 billion)
SELECT datname, age(datfrozenxid) AS xid_age,
       round(100.0 * age(datfrozenxid) / 2147483647, 2) AS wraparound_pct
FROM pg_database
ORDER BY xid_age DESC;
```

**Read it:** high age means autovacuum is not keeping up — usually blocked by a long-running transaction or idle-in-transaction session (C5.3), or autovacuum too slow for the write rate. At the limit PostgreSQL **refuses writes**. Fix: terminate the blocking session, run `VACUUM` (or `VACUUM(FREEZE)`) on the oldest table, tune autovacuum.

---

## C5.8 — Dashboard tour and first-run checklist

1. Import [`sql/dashboards/postgresql-database-overview.json`](../../sql/dashboards/postgresql-database-overview.json) and pick the PostgreSQL data source.
2. Create the read-only user first (`sql/postgresql/README.md`); the dashboard needs `pg_monitor` (or `pg_read_all_stats`) and `pg_stat_statements` for the optional Top Statements table.
3. Walk it top to bottom: **Connections / Long-Running / Idle in Tx / Blocked / Gauge** → **Sessions & Locks** → **Database** stats → **Top Tables & Indexes**.
4. Decide the two numbers your team will be alerted on — usually *connections %* and *blocked sessions* — and write them down.

**Pitfalls**

| Symptom | Cause | Fix |
|---|---|---|
| Dashboard shows *No data* on every panel | Wrong data source / user cannot see rows | *Save & test* the data source; check grants (`pg_monitor`, `SELECT` on tables used) |
| `pg_stat_activity` hides other users' queries | Non-superuser without `pg_read_all_stats` | Grant `pg_read_all_stats` or `pg_monitor` to the monitoring user |
| Top Statements empty | `pg_stat_statements` extension not installed | `CREATE EXTENSION pg_stat_statements;` + `shared_preload_libraries` + restart (optional panel) |
| SQL Server panels use wrong DB context | Queries run on the data source's configured database | Point the SQL Server data source at `master` for server-wide DMVs, or fully qualify names |
| Time-series SQL panels show a single point | Snapshot query without a time column | That is what table/stat panels are for; time series need `$__timeGroupAlias(<ts>, $__interval)` |
