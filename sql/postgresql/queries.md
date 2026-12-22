# PostgreSQL Query Library (for the Grafana PostgreSQL data source)

Copy-paste SQL for the Grafana **PostgreSQL** data source. All queries are read-only and use the standard `pg_stat_*` / `pg_catalog` views (PostgreSQL 12+, noted where a column requires a newer version).

## 0. Conventions

| Placeholder | Meaning |
|---|---|
| `current_database()` | The database the data source is connected to. Replace with `'${datname}'` if you add a dashboard variable (see the dashboard's `datname` variable). |
| `$__interval`, `$__timeFilter(col)`, `$__timeGroupAlias(col, $__interval)` | Grafana macros — only used in §10 (your own tables with timestamps). |
| Panel **Format** | All snapshot queries below are meant to be run with `Table` format (stat, gauge, table, pie, bar gauge panels). |
| Roles | A monitoring role with `GRANT pg_monitor TO grafana_ro;` can read every view used here. `pg_stat_statements` additionally needs the extension. |

> **Why no time-series queries for `pg_stat_*`?** These views hold *current* counters/snapshots, not history. Grafana runs SQL when it refreshes a panel — there is no past data to bucket. For history use [`postgres_exporter`](https://github.com/prometheus-community/postgres_exporter) → Prometheus → the [`prometheus/`](../../prometheus/) pack.

---

## 1. Connections & sessions

### 1.1 Connections used vs. `max_connections`

```sql
SELECT
  (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend') AS connections,
  (SELECT setting::int FROM pg_settings WHERE name = 'max_connections') AS max_connections,
  round(100.0 * (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend')
        / NULLIF((SELECT setting::int FROM pg_settings WHERE name = 'max_connections'), 0), 1) AS used_pct;
```

`backend_type` exists since PostgreSQL 10. On older servers use `WHERE usename IS NOT NULL`.
Panel: stat (columns `connections`, `max_connections`) or gauge on `used_pct`.

### 1.2 Connections by state

```sql
SELECT coalesce(state, 'unknown') AS metric, count(*) AS value
FROM pg_stat_activity
WHERE backend_type = 'client backend'
GROUP BY 1
ORDER BY 2 DESC;
```

Panel: pie chart. Typical states: `active`, `idle`, `idle in transaction`, `idle in transaction (aborted)`, `fastpath function call`, `disabled`.

### 1.3 Connections by user

```sql
SELECT coalesce(usename, 'unknown') AS metric, count(*) AS value
FROM pg_stat_activity
WHERE backend_type = 'client backend'
GROUP BY 1
ORDER BY 2 DESC;
```

Panel: table (or bar gauge with **Calculate from → All values**).

### 1.4 Connections by application

```sql
SELECT coalesce(application_name, '') AS application, usename AS "user", state, count(*) AS connections
FROM pg_stat_activity
WHERE backend_type = 'client backend'
GROUP BY 1, 2, 3
ORDER BY 4 DESC;
```

Panel: table. Shows which service (JDBC URL `ApplicationName`, `PGAPPNAME`, …) holds connections — the first thing to check when connections approach the limit.

### 1.5 Active (non-idle) sessions

```sql
SELECT
  pid,
  usename AS "user",
  application_name AS app,
  client_addr::text AS client,
  state,
  wait_event_type,
  wait_event,
  now() - xact_start AS xact_age,
  now() - query_start AS query_age,
  left(query, 150) AS query
FROM pg_stat_activity
WHERE state <> 'idle'
  AND pid <> pg_backend_pid()
ORDER BY query_start;
```

Panel: table. `xact_age` is how long the current transaction has been open (the real risk for bloat and locks — idle-in-transaction sessions hold snapshots).

### 1.6 Idle in transaction sessions

```sql
SELECT pid, usename AS "user", client_addr::text AS client, state,
       now() - xact_start AS xact_age, now() - state_change AS idle_age,
       left(query, 150) AS last_query
FROM pg_stat_activity
WHERE state IN ('idle in transaction', 'idle in transaction (aborted)')
ORDER BY xact_start;
```

Panel: table. Any session here for minutes is an application bug (transaction left open). Consider `idle_in_transaction_session_timeout` (§9.3).

---

## 2. Query activity & blocking

### 2.1 Long-running active queries

```sql
SELECT pid, usename AS "user", application_name AS app, client_addr::text AS client,
       now() - query_start AS duration, wait_event_type, wait_event,
       left(query, 200) AS query
FROM pg_stat_activity
WHERE state = 'active'
  AND pid <> pg_backend_pid()
  AND now() - query_start > interval '1 minute'
ORDER BY duration DESC;
```

Tune `interval '1 minute'` to your SLO. Panel: table or stat (`count(*)` of the same filter).

### 2.2 Count of long-running queries (single number)

```sql
SELECT count(*) AS long_running
FROM pg_stat_activity
WHERE state = 'active'
  AND pid <> pg_backend_pid()
  AND now() - query_start > interval '1 minute';
```

Panel: stat with thresholds.

### 2.3 Blocked sessions (blocker → waiter)

```sql
SELECT
  pid,
  usename AS "user",
  state,
  now() - query_start AS query_age,
  pg_blocking_pids(pid) AS blocked_by,
  wait_event_type,
  wait_event,
  left(query, 120) AS query
FROM pg_stat_activity
WHERE cardinality(pg_blocking_pids(pid)) > 0
ORDER BY query_age DESC;
```

(`pg_blocking_pids` exists since PostgreSQL 9.6.) Panel: table. `blocked_by` lists the PIDs holding the locks this session waits for.

### 2.4 Count of blocked sessions

```sql
SELECT count(*) AS blocked
FROM pg_stat_activity
WHERE cardinality(pg_blocking_pids(pid)) > 0;
```

Panel: stat with thresholds (any value > 0 deserves a look).

### 2.5 Blocking tree with blocker details

```sql
SELECT
  w.pid AS waiting_pid,
  w.usename AS waiting_user,
  left(w.query, 80) AS waiting_query,
  b.pid AS blocking_pid,
  b.usename AS blocking_user,
  b.state AS blocking_state,
  now() - b.xact_start AS blocking_xact_age,
  left(b.query, 80) AS blocking_query
FROM pg_stat_activity w
CROSS JOIN LATERAL unnest(pg_blocking_pids(w.pid)) AS bp(pid)
JOIN pg_stat_activity b ON b.pid = bp.pid
WHERE w.pid <> pg_backend_pid()
ORDER BY blocking_xact_age DESC;
```

Panel: table. Shows **who** blocks **whom** and what the blocker is doing.

---

## 3. Locks & wait events

### 3.1 Locks by mode

```sql
SELECT mode AS metric, count(*) AS value
FROM pg_locks
GROUP BY mode
ORDER BY value DESC;
```

Panel: pie chart or bar gauge. A pile-up on `RowExclusiveLock` / `ShareLock` usually accompanies blocking in §2.

### 3.2 Locks not yet granted (waiters)

```sql
SELECT pid, locktype, mode, relation::regclass::text AS relation, granted, query
FROM pg_locks l
JOIN pg_stat_activity a USING (pid)
WHERE NOT granted;
```

Panel: table. (Joining on `pid`: both views expose `pid`; PostgreSQL 14+ also has `pg_locks.waitstart` for wait duration.)

### 3.3 Active sessions by wait event

```sql
SELECT coalesce(wait_event_type, 'CPU') AS metric, count(*) AS value
FROM pg_stat_activity
WHERE state = 'active'
GROUP BY 1
ORDER BY 2 DESC;
```

Panel: pie chart. `CPU` = the session is on-CPU (no wait event); otherwise you see `Lock`, `IO`, `LWLock`, `Client`, `IPC`, `Timeout`, … (PG 9.6+ naming).

---

## 4. Sizes & storage

### 4.1 Current database size

```sql
SELECT pg_database_size(current_database()) AS size_bytes;
```

Panel: stat, unit `bytes` (Grafana renders GiB). For a chosen database use `pg_database_size('${datname}')`.

### 4.2 Size of every database

```sql
SELECT datname AS metric, pg_database_size(datname) AS value
FROM pg_database
WHERE NOT datistemplate
ORDER BY value DESC;
```

Panel: bar gauge (unit `bytes`, **Calculate from → All values**) or table.

### 4.3 Top tables by total size (table + indexes + toast)

```sql
SELECT
  schemaname,
  relname AS "table",
  pg_size_pretty(pg_total_relation_size(relid)) AS total_size,
  pg_size_pretty(pg_relation_size(relid)) AS table_size,
  pg_size_pretty(pg_indexes_size(relid)) AS indexes_size
FROM pg_catalog.pg_statio_user_tables
ORDER BY pg_total_relation_size(relid) DESC
LIMIT 15;
```

Panel: table. Add `WHERE schemaname NOT IN ('pg_catalog','information_schema')` — `statio_user_tables` already excludes system schemas.

### 4.4 Static object count (inventory)

```sql
SELECT schemaname, count(*) AS table_count,
       pg_size_pretty(sum(pg_total_relation_size(relid))) AS total_size
FROM pg_catalog.pg_statio_user_tables
GROUP BY schemaname
ORDER BY sum(pg_total_relation_size(relid)) DESC;
```

Panel: table. Good for "which schema is growing" reviews.

---

## 5. Cache, transactions & errors

### 5.1 Buffer cache hit ratio (current database)

```sql
SELECT round(100.0 * sum(blks_hit) / NULLIF(sum(blks_hit) + sum(blks_read), 0), 2) AS cache_hit_pct
FROM pg_stat_database
WHERE datname = current_database();
```

Panel: gauge (0–100%, thresholds 90/99 — below ~99% usually means a working set larger than `shared_buffers`; mind OS page cache too).

### 5.2 Cache hit ratio per database

```sql
SELECT datname AS metric,
       round(100.0 * blks_hit / NULLIF(blks_hit + blks_read, 0), 2) AS value
FROM pg_stat_database
WHERE datname IS NOT NULL
ORDER BY value;
```

Panel: table or bar gauge.

### 5.3 Transaction commit / rollback ratios

```sql
SELECT
  datname,
  xact_commit,
  xact_rollback,
  round(100.0 * xact_rollback / NULLIF(xact_commit + xact_rollback, 0), 2) AS rollback_pct
FROM pg_stat_database
WHERE datname = current_database();
```

Panel: stat / table. Counters accumulate since `stats_reset` (see §5.5).

### 5.4 Deadlocks, temp files, conflicts

```sql
SELECT
  datname,
  deadlocks,
  temp_files,
  pg_size_pretty(temp_bytes) AS temp_bytes,
  conflicts,
  stats_reset
FROM pg_stat_database
WHERE datname IS NOT NULL
ORDER BY deadlocks DESC, temp_files DESC;
```

Panel: table. `temp_files`/`temp_bytes` growing fast ⇒ `work_mem` too small for the queries you run. `conflicts` > 0 on a replica ⇒ hot-standby queries cancelled by WAL replay.

### 5.5 Full per-database statistics table

```sql
SELECT
  datname,
  numbackends AS connections,
  xact_commit,
  xact_rollback,
  round(100.0 * blks_hit / NULLIF(blks_hit + blks_read, 0), 1) AS cache_hit_pct,
  tup_returned,
  tup_fetched,
  tup_inserted,
  tup_updated,
  tup_deleted,
  deadlocks,
  temp_files,
  pg_size_pretty(temp_bytes) AS temp_bytes,
  stats_reset
FROM pg_stat_database
WHERE datname IS NOT NULL
ORDER BY datname;
```

Panel: table (wide). Handy when comparing databases on one instance.

---

## 6. Tables: scans, dead tuples, vacuum

### 6.1 Table activity: sequential vs index scans

```sql
SELECT
  schemaname,
  relname AS "table",
  seq_scan,
  seq_tup_read,
  coalesce(idx_scan, 0) AS idx_scan,
  n_live_tup,
  n_dead_tup,
  last_autovacuum,
  last_autoanalyze
FROM pg_stat_user_tables
ORDER BY seq_scan DESC
LIMIT 20;
```

Panel: table. A small table with high `seq_scan` is fine; a large table with `seq_scan` climbing and `idx_scan = 0` is usually a missing index. Counters reset when statistics are reset (`pg_stat_reset()`).

### 6.2 Dead tuple ratio (bloat indicator)

```sql
SELECT
  schemaname,
  relname AS "table",
  n_live_tup,
  n_dead_tup,
  round(100.0 * n_dead_tup / NULLIF(n_live_tup + n_dead_tup, 0), 2) AS dead_pct,
  last_autovacuum
FROM pg_stat_user_tables
WHERE n_live_tup + n_dead_tup > 1000
ORDER BY dead_pct DESC
LIMIT 20;
```

Panel: table. High `dead_pct` with an old `last_autovacuum` means autovacuum cannot keep up (long transactions, too few workers, or stats not updated).

### 6.3 Write churn (inserts / updates / deletes counters)

```sql
SELECT
  schemaname,
  relname AS "table",
  n_tup_ins,
  n_tup_upd,
  n_tup_del,
  n_tup_hot_upd,
  round(100.0 * n_tup_hot_upd / NULLIF(n_tup_upd, 0), 1) AS hot_update_pct
FROM pg_stat_user_tables
ORDER BY n_tup_upd DESC
LIMIT 20;
```

Panel: table. Low `hot_update_pct` on a heavily updated table ⇒ less HOT update efficiency (fillfactor / indexed columns).

### 6.4 Autovacuum progress

```sql
SELECT
  pid,
  datname,
  relid::regclass::text AS "table",
  phase,
  heap_blks_total,
  heap_blks_scanned,
  heap_blks_vacuumed,
  index_vacuum_count
FROM pg_stat_progress_vacuum;
```

Panel: table — empty when no vacuum is running. `heap_blks_scanned` / `heap_blks_total` gives progress.

### 6.5 Autovacuum activity per table

```sql
SELECT
  schemaname,
  relname AS "table",
  last_vacuum,
  last_autovacuum,
  vacuum_count,
  autovacuum_count,
  last_analyze,
  last_autoanalyze,
  analyze_count,
  autoanalyze_count
FROM pg_stat_user_tables
ORDER BY coalesce(last_autovacuum, last_vacuum) NULLS FIRST
LIMIT 20;
```

Panel: table. Tables with NULL vacuum timestamps have never been vacuumed.

---

## 7. Indexes & statements

### 7.1 Unused indexes (candidates for removal)

```sql
SELECT
  s.schemaname,
  s.relname AS "table",
  s.indexrelname AS index,
  s.idx_scan,
  pg_size_pretty(pg_relation_size(s.indexrelid)) AS index_size
FROM pg_stat_user_indexes s
WHERE s.idx_scan = 0
  AND s.indexrelid NOT IN (
    SELECT conindid FROM pg_constraint WHERE contype IN ('p', 'u', 'x')
  )
ORDER BY pg_relation_size(s.indexrelid) DESC
LIMIT 20;
```

Panel: table. Indexes never scanned since the last stats reset and not backing a primary key / unique / exclusion constraint. Verify "since stats reset" before dropping (a month-end report index can look unused on a Tuesday).

### 7.2 Index usage per table

```sql
SELECT schemaname, relname AS "table", indexrelname AS index, idx_scan, idx_tup_read, idx_tup_fetch
FROM pg_stat_user_indexes
ORDER BY idx_scan ASC
LIMIT 25;
```

Panel: table.

### 7.3 Top statements by total execution time (`pg_stat_statements`)

```sql
SELECT
  left(query, 100) AS query,
  calls,
  round(total_exec_time::numeric, 1) AS total_ms,
  round(mean_exec_time::numeric, 2) AS mean_ms,
  rows
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 15;
```

Requires `pg_stat_statements` (`shared_preload_libraries = 'pg_stat_statements'`, `CREATE EXTENSION`, and `GRANT SELECT ON pg_stat_statements TO grafana_ro`). **PostgreSQL 13+** column names (`total_exec_time`, `mean_exec_time`); on PostgreSQL ≤ 12 use `total_time` / `mean_time`.

### 7.4 Top statements by mean time (slowest queries)

```sql
SELECT
  left(query, 100) AS query,
  calls,
  round(mean_exec_time::numeric, 2) AS mean_ms,
  round(max_exec_time::numeric, 2) AS max_ms,
  rows / NULLIF(calls, 0) AS avg_rows
FROM pg_stat_statements
WHERE calls > 10
ORDER BY mean_exec_time DESC
LIMIT 15;
```

Panel: table. The `calls > 10` filter hides one-off maintenance queries.

---

## 8. Replication

### 8.1 Primary: standbys and replay lag

```sql
SELECT
  application_name,
  client_addr::text AS client,
  state,
  sync_state,
  sent_lsn,
  replay_lsn,
  pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) AS replay_lag_bytes,
  replay_lag
FROM pg_stat_replication
ORDER BY replay_lag_bytes DESC;
```

Run **on the primary** (connected to it). Empty on a standalone server. `replay_lag` (interval) requires PostgreSQL 10+.

### 8.2 Standby: WAL receiver status

```sql
SELECT status, sender_host, sender_port, slot_name, received_lsn, latest_end_lsn,
       last_msg_receipt_time, latest_end_time
FROM pg_stat_wal_receiver;
```

Run **on the standby**. `status = 'streaming'` is healthy.

### 8.3 Replication slot lag

```sql
SELECT slot_name, slot_type, active, restart_lsn,
       pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS retained_wal
FROM pg_replication_slots
ORDER BY pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn) DESC;
```

Panel: table. `active = false` slots with a large `retained_wal` are why the primary's `pg_wal` directory fills up.

---

## 9. Health & configuration

### 9.1 Transaction ID wraparound age

```sql
SELECT
  datname,
  age(datfrozenxid) AS xid_age,
  round(100.0 * age(datfrozenxid) / 2147483647, 2) AS wraparound_pct
FROM pg_database
WHERE NOT datistemplate
ORDER BY xid_age DESC;
```

Panel: table with threshold on `wraparound_pct` (autovacuum normally freezes at `autovacuum_freeze_max_age`, default 200 million ≈ 9.3% — values near it mean freezing is failing). Never let it approach 100% (the server stops accepting writes at ~2.1 billion).

### 9.2 `pg_settings` snapshot (current session / global)

```sql
SELECT name, setting, unit, source, pending_restart
FROM pg_settings
WHERE name IN (
  'max_connections', 'shared_buffers', 'work_mem', 'maintenance_work_mem',
  'effective_cache_size', 'statement_timeout', 'idle_in_transaction_session_timeout',
  'lock_timeout', 'autovacuum', 'autovacuum_max_workers', 'max_wal_size',
  'checkpoint_timeout', 'log_min_duration_statement'
)
ORDER BY name;
```

Panel: table. `pending_restart = true` means the value differs from what the server is actually running with.

### 9.3 Session timeout hygiene (one-row summary)

```sql
SELECT
  (SELECT setting FROM pg_settings WHERE name = 'statement_timeout') AS statement_timeout,
  (SELECT setting FROM pg_settings WHERE name = 'idle_in_transaction_session_timeout') AS idle_in_tx_timeout,
  (SELECT setting FROM pg_settings WHERE name = 'lock_timeout') AS lock_timeout;
```

Panel: table. A `0` means "disabled" — often the root cause behind §1.6 and §2.3.

---

## 10. Time-series recipes for your own tables (use Grafana macros)

Everything above reads current state. When you query **application tables that have a timestamp column**, use `format: "time_series"` and the Grafana macros (`$__timeFilter`, `$__timeGroupAlias`, `$__interval`).

### 10.1 Rows matching a filter per time bucket

```sql
SELECT
  $__timeGroupAlias(created_at, $__interval),
  count(*) AS value
FROM orders
WHERE $__timeFilter(created_at)
GROUP BY 1
ORDER BY 1;
```

### 10.2 Split one metric by a dimension (two columns: time, metric, value)

```sql
SELECT
  $__timeGroupAlias(created_at, $__interval),
  status AS metric,
  count(*) AS value
FROM orders
WHERE $__timeFilter(created_at)
GROUP BY 1, status
ORDER BY 1;
```

Set legend/alias none — Grafana uses the `metric` column for series names.

### 10.3 Hourly revenue from an events table

```sql
SELECT
  $__timeGroupAlias(created_at, $__interval),
  coalesce(sum(amount), 0) AS revenue
FROM payments
WHERE $__timeFilter(created_at)
  AND state = 'captured'
GROUP BY 1
ORDER BY 1;
```

### 10.4 Top N groups in the time range (for a table/bar panel, `format: table`)

```sql
SELECT customer_id, count(*) AS orders, sum(amount) AS revenue
FROM orders
WHERE $__timeFilter(created_at)
GROUP BY customer_id
ORDER BY revenue DESC
LIMIT 10;
```

### 10.5 Epoch-second columns

```sql
SELECT
  $__unixEpochGroupAlias(event_time, $__interval),
  count(*) AS value
FROM events
WHERE $__unixEpochFilter(event_time)
GROUP BY 1
ORDER BY 1;
```

### 10.6 Variable-driven multi-value filter

```sql
SELECT
  $__timeGroupAlias(created_at, $__interval),
  count(*) AS value
FROM orders
WHERE $__timeFilter(created_at)
  AND status IN (${status:csv})
GROUP BY 1
ORDER BY 1;
```

Here `status` is a multi-value dashboard variable; `${status:csv}` renders as `'paid', 'pending', …`.
