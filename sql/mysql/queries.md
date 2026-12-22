# MySQL Query Library (for the Grafana MySQL data source)

Copy-paste SQL for the Grafana **MySQL** data source, tested against MySQL 8.0 (MariaDB notes included where behaviour differs). Everything reads `performance_schema`, `information_schema` and `SHOW STATUS`-equivalent views — no application tables are touched.

## 0. Conventions

| Item | Notes |
|---|---|
| Panel **Format** | Snapshot queries → `Table` (stat, gauge, table, pie, bar gauge panels). |
| `performance_schema.global_status` | MySQL 8.0 replacement for `SHOW GLOBAL STATUS`; `VARIABLE_VALUE` is a **string** — MySQL converts it to a number automatically in arithmetic. |
| Privileges | The Grafana user needs `PROCESS` (to see all sessions in `PROCESSLIST`), `SELECT` on `performance_schema.*` and `information_schema.*`. |
| MariaDB | `performance_schema.global_status` exists in MariaDB 10.5+; on older versions use `information_schema.GLOBAL_STATUS` (with `VARIABLE_VALUE`). Some `performance_schema` tables below are 8.0-only — marked. |

> **Why no time-series for server counters?** MySQL's status counters are cumulative values for "right now". Grafana runs the SQL at refresh time — there is no history in the database. For charts over time scrape [`mysqld_exporter`](https://github.com/prometheus-community/mysqld_exporter) into Prometheus and use the [`prometheus/`](../../prometheus/) dashboards. §12 has macro-based recipes for **your own** timestamped tables.

---

## 1. Connections & limits

### 1.1 Connections used, maximum and utilisation

```sql
SELECT
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Threads_connected') AS connections,
  @@max_connections AS max_connections,
  ROUND(100 * (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Threads_connected') / @@max_connections, 1) AS used_pct,
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Threads_running') AS running;
```

Panel: stat (each numeric column becomes a value) or gauge on `used_pct`. `Threads_running` is the number actively executing — `connections` includes idle sleepers.

### 1.2 Connection errors

```sql
SELECT
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Aborted_connects') AS aborted_connects,
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Aborted_clients') AS aborted_clients,
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Connection_errors_max_connections') AS max_connection_errors,
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Max_used_connections') AS max_used_connections;
```

`Connection_errors_max_connections` growing ⇒ the server is refusing clients once `max_connections` is hit. `Aborted_clients` ⇒ clients disconnecting without `quit()` (timeouts, crashes, killed queries).

### 1.3 Server uptime and average QPS since start

```sql
SELECT
  VARIABLE_VALUE AS uptime_seconds,
  ROUND((SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Questions') / VARIABLE_VALUE, 1) AS avg_qps_since_start,
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Queries') AS queries
FROM performance_schema.global_status
WHERE VARIABLE_NAME = 'Uptime';
```

A **baseline**, not a live rate: `Questions / Uptime` is the average since the server started (excludes statements executed inside stored programs; `Queries` includes them).

### 1.4 Slow queries counter

```sql
SELECT VARIABLE_VALUE AS slow_queries
FROM performance_schema.global_status
WHERE VARIABLE_NAME = 'Slow_queries';
```

Only counts statements slower than `long_query_time`. Cumulative since start — compare against `uptime_seconds` (§1.3) for a rough ratio.

---

## 2. Sessions & processlist

### 2.1 Active (non-sleeping) sessions

```sql
SELECT ID AS thread_id, USER AS "user", HOST AS client, DB AS database,
       COMMAND, TIME AS time_sec, STATE, LEFT(INFO, 200) AS query
FROM information_schema.PROCESSLIST
WHERE COMMAND <> 'Sleep'
ORDER BY TIME DESC;
```

Panel: table. `INFO` is the statement currently running (NULL for some background commands).

### 2.2 Long-running statements

```sql
SELECT ID AS thread_id, USER AS "user", HOST AS client, DB AS database,
       COMMAND, TIME AS time_sec, STATE, LEFT(INFO, 200) AS query
FROM information_schema.PROCESSLIST
WHERE COMMAND <> 'Sleep'
  AND TIME > 60
ORDER BY TIME DESC;
```

`TIME` is seconds in the current state. Tune the 60s threshold to your SLO.

### 2.3 Sessions by state

```sql
SELECT COALESCE(STATE, 'none') AS metric, COUNT(*) AS value
FROM information_schema.PROCESSLIST
GROUP BY COALESCE(STATE, 'none')
ORDER BY value DESC;
```

Panel: pie chart. Typical states: `NULL` (idle), `executing`, `Sending data`, `Waiting for table metadata lock`, `Waiting for ...lock`, `Sleep`.

### 2.4 Sessions grouped by user / host

```sql
SELECT USER AS "user", SUBSTRING_INDEX(HOST, ':', 1) AS client_host, COUNT(*) AS connections
FROM information_schema.PROCESSLIST
GROUP BY USER, SUBSTRING_INDEX(HOST, ':', 1)
ORDER BY connections DESC;
```

Panel: table. One misbehaving app pool shows up immediately.

### 2.5 Wait-for-metadata-lock sessions (DDL blockers)

```sql
SELECT ID AS thread_id, USER AS "user", DB AS database, TIME AS time_sec, STATE, LEFT(INFO, 200) AS query
FROM information_schema.PROCESSLIST
WHERE STATE LIKE 'Waiting for%lock%'
ORDER BY TIME DESC;
```

Panel: table. A single `ALTER TABLE` can queue every other query on the table behind it.

---

## 3. Buffer pool & IO

### 3.1 InnoDB buffer pool hit ratio

```sql
SELECT ROUND(
  100 * (1 - (
    (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Innodb_buffer_pool_reads')
    / NULLIF((SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Innodb_buffer_pool_read_requests'), 0)
  )), 2) AS buffer_pool_hit_pct;
```

Panel: gauge (0–100, thresholds 99/99.9). Values below ~99% mean reads are hitting disk instead of RAM — check buffer pool size versus working set.

### 3.2 Buffer pool fill level

```sql
SELECT
  (SELECT VARIABLE_VALUE FROM information_schema.GLOBAL_STATUS WHERE VARIABLE_NAME = 'Innodb_buffer_pool_pages_total') AS total_pages,
  (SELECT VARIABLE_VALUE FROM information_schema.GLOBAL_STATUS WHERE VARIABLE_NAME = 'Innodb_buffer_pool_pages_free') AS free_pages,
  (SELECT VARIABLE_VALUE FROM information_schema.GLOBAL_STATUS WHERE VARIABLE_NAME = 'Innodb_buffer_pool_pages_data') AS data_pages,
  (SELECT VARIABLE_VALUE FROM information_schema.GLOBAL_STATUS WHERE VARIABLE_NAME = 'Innodb_buffer_pool_pages_dirty') AS dirty_pages;
```

`Innodb_buffer_pool_pages_*` are served from `SHOW STATUS`; use `information_schema.GLOBAL_STATUS` (available in MySQL 8.0 and MariaDB 10.5+; on newer MariaDB you can also use `performance_schema.global_status`). Panel: table / stat. `free_pages` near 0 ⇒ the pool is full and pages are being evicted.

### 3.3 Row operations (reads, inserts, updates, deletes)

```sql
SELECT
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Innodb_rows_read') AS rows_read,
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Innodb_rows_inserted') AS rows_inserted,
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Innodb_rows_updated') AS rows_updated,
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Innodb_rows_deleted') AS rows_deleted;
```

Panel: stat. Cumulative counters; compare growth across two refreshes of your own dashboard screenshots, or export with `mysqld_exporter` for real rates.

### 3.4 Tables with the most IO (performance_schema)

```sql
SELECT OBJECT_SCHEMA AS db, OBJECT_NAME AS "table",
       COUNT_READ, COUNT_WRITE, COUNT_FETCH, COUNT_INSERT, COUNT_UPDATE, COUNT_DELETE
FROM performance_schema.table_io_waits_summary_by_table
WHERE OBJECT_SCHEMA NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
ORDER BY COUNT_READ + COUNT_WRITE DESC
LIMIT 20;
```

Column counts are MySQL 8.0 names for read/write/fetch/insert/update/delete IO waits. Panel: table.

---

## 4. Sizes & storage

### 4.1 Database (schema) sizes

```sql
SELECT
  table_schema AS db,
  ROUND(SUM(data_length + index_length) / 1024 / 1024, 1) AS size_mb,
  ROUND(SUM(data_free) / 1024 / 1024, 1) AS free_mb,
  COUNT(*) AS table_count
FROM information_schema.TABLES
WHERE table_schema NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
GROUP BY table_schema
ORDER BY SUM(data_length + index_length) DESC;
```

Panel: bar gauge (value `size_mb`, **Calculate from → All values**) or table. `data_free` is InnoDB free space inside tablespaces (fragmentation / after mass deletes).

### 4.2 Largest tables

```sql
SELECT
  CONCAT(table_schema, '.', table_name) AS `table`,
  ROUND((data_length + index_length) / 1024 / 1024, 1) AS size_mb,
  ROUND(data_length / 1024 / 1024, 1) AS data_mb,
  ROUND(index_length / 1024 / 1024, 1) AS index_mb,
  ROUND(data_free / 1024 / 1024, 1) AS free_mb,
  table_rows AS approx_rows
FROM information_schema.TABLES
WHERE table_schema NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
ORDER BY data_length + index_length DESC
LIMIT 20;
```

Panel: table. `table_rows` is an **estimate** for InnoDB.

### 4.3 Table fragmentation / reclaimable space

```sql
SELECT
  CONCAT(table_schema, '.', table_name) AS `table`,
  ROUND(data_free / 1024 / 1024, 1) AS reclaimable_mb,
  ROUND(100 * data_free / NULLIF(data_length + index_length + data_free, 0), 1) AS free_pct,
  table_rows AS approx_rows
FROM information_schema.TABLES
WHERE table_schema NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
  AND data_free > 100 * 1024 * 1024
ORDER BY data_free DESC;
```

Tables with more than 100 MB free. `OPTIMIZE TABLE` / `ALTER TABLE ... ENGINE=InnoDB` rebuilds them (online DDL; plan the IO).

---

## 5. Transactions & locks

### 5.1 Open InnoDB transactions (oldest first)

```sql
SELECT
  trx_id, trx_state, trx_started,
  TIMESTAMPDIFF(SECOND, trx_started, NOW()) AS age_sec,
  trx_mysql_thread_id AS thread_id,
  LEFT(trx_query, 150) AS query
FROM information_schema.innodb_trx
ORDER BY trx_started;
```

Panel: table. Long-running transactions delay purge (history list length grows) and hold row locks. `trx_state = 'LOCK WAIT'` means it is waiting.

### 5.2 Row lock waits (blocker → waiter) — MySQL 8.0

```sql
SELECT
  r.trx_id AS waiting_trx,
  r.trx_mysql_thread_id AS waiting_thread,
  LEFT(r.trx_query, 100) AS waiting_query,
  b.trx_id AS blocking_trx,
  b.trx_mysql_thread_id AS blocking_thread,
  LEFT(b.trx_query, 100) AS blocking_query
FROM performance_schema.data_lock_waits w
JOIN information_schema.innodb_trx b ON b.trx_id = w.BLOCKING_ENGINE_TRANSACTION_ID
JOIN information_schema.innodb_trx r ON r.trx_id = w.REQUESTING_ENGINE_TRANSACTION_ID;
```

Panel: table. On MySQL 5.7 use `information_schema.innodb_lock_waits` (`blocking_trx_id`, `requesting_trx_id`).

### 5.3 InnoDB deadlocks counter

```sql
SELECT VARIABLE_VALUE AS innodb_deadlocks
FROM performance_schema.global_status
WHERE VARIABLE_NAME = 'Innodb_deadlocks';
```

Panel: stat. Cumulative since server start (MySQL 5.7+).

---

## 6. Statements (performance_schema digest)

### 6.1 Slowest statements by total time

```sql
SELECT
  LEFT(DIGEST_TEXT, 100) AS query,
  COUNT_STAR AS exec_count,
  ROUND(SUM_TIMER_WAIT / 1e12, 2) AS total_sec,
  ROUND(AVG_TIMER_WAIT / 1e9, 2) AS avg_ms,
  ROUND(MAX_TIMER_WAIT / 1e9, 2) AS max_ms,
  SUM_ROWS_EXAMINED AS rows_examined,
  SUM_ROWS_SENT AS rows_sent
FROM performance_schema.events_statements_summary_by_digest
WHERE DIGEST_TEXT IS NOT NULL
ORDER BY SUM_TIMER_WAIT DESC
LIMIT 20;
```

`*_TIMER_WAIT` values are in **picoseconds** (÷ 1e12 → seconds, ÷ 1e9 → milliseconds). Panel: table. `rows_examined / rows_sent` far above 1 ⇒ the statement scans too much (missing index / bad selective filter).

### 6.2 Statements that scan the most rows per result row

```sql
SELECT
  LEFT(DIGEST_TEXT, 100) AS query,
  COUNT_STAR AS exec_count,
  SUM_ROWS_EXAMINED,
  SUM_ROWS_SENT,
  ROUND(SUM_ROWS_EXAMINED / NULLIF(SUM_ROWS_SENT, 0), 1) AS examined_per_row,
  ROUND(AVG_TIMER_WAIT / 1e9, 2) AS avg_ms
FROM performance_schema.events_statements_summary_by_digest
WHERE DIGEST_TEXT IS NOT NULL
  AND COUNT_STAR > 10
ORDER BY examined_per_row DESC
LIMIT 20;
```

Requires `performance_schema` consumers enabled (`events_statements_history` / `..._current`). Panel: table.

### 6.3 Errors and warnings per statement class

```sql
SELECT
  LEFT(DIGEST_TEXT, 100) AS query,
  COUNT_STAR AS exec_count,
  SUM_ERRORS,
  SUM_WARNINGS,
  ROUND(AVG_TIMER_WAIT / 1e9, 2) AS avg_ms
FROM performance_schema.events_statements_summary_by_digest
WHERE DIGEST_TEXT IS NOT NULL
  AND (SUM_ERRORS > 0 OR SUM_WARNINGS > 0)
ORDER BY SUM_ERRORS DESC, SUM_WARNINGS DESC
LIMIT 20;
```

Panel: table.

---

## 7. Replication (replica servers)

### 7.1 Replica status (MySQL 8.0.22+)

```sql
SHOW REPLICA STATUS;
```

Columns include `Replica_IO_Running`, `Replica_SQL_Running`, `Seconds_Behind_Source`, `Last_SQL_Error`, `Last_IO_Error`. The statement returns one row per replication channel; Grafana renders it as a table. On MySQL < 8.0.22 and MariaDB use `SHOW SLAVE STATUS;` (`Slave_IO_Running`, `Seconds_Behind_Master`).

### 7.2 Channel health (performance_schema — MySQL 8.0, all versions)

```sql
SELECT CHANNEL_NAME, SERVICE_STATE, LAST_ERROR_NUMBER, LAST_ERROR_MESSAGE
FROM performance_schema.replication_connection_status;
```

```sql
SELECT CHANNEL_NAME, SERVICE_STATE, LAST_ERROR_NUMBER, LAST_ERROR_MESSAGE
FROM performance_schema.replication_applier_status;
```

Panel: table. `SERVICE_STATE = 'ON'` is healthy; the IO thread table shows connection errors, the applier table shows SQL errors. For lag use `SHOW REPLICA STATUS` → `Seconds_Behind_Source` (§7.1).

---

## 8. Temporary objects & misc counters

### 8.1 On-disk temporary tables (bad queries / missing indexes)

```sql
SELECT
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Created_tmp_tables') AS tmp_tables,
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Created_tmp_disk_tables') AS tmp_disk_tables,
  ROUND(100 * (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Created_tmp_disk_tables')
        / NULLIF((SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Created_tmp_tables'), 0), 2) AS disk_tmp_pct;
```

Panel: stat / gauge on `disk_tmp_pct`. High share of disk temp tables ⇒ `tmp_table_size`/`max_heap_table_size` too small or queries sorting large blobs.

### 8.2 Table-open cache misses

```sql
SELECT
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Table_open_cache') AS cache_size,
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Open_tables') AS open_tables,
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Opened_tables') AS opened_tables,
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Table_open_cache_hits') AS cache_hits,
  (SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME = 'Table_open_cache_misses') AS cache_misses;
```

Panel: table. `cache_misses` rising steadily with `open_tables ≈ cache_size` ⇒ raise `table_open_cache`.

### 8.3 Binary log inventory

```sql
SHOW BINARY LOGS;
```

Returns one row per binlog file (`Log_name`, `File_size`, `Encrypted`). Panel: table. If binlogs fill the disk, check `binlog_expire_logs_seconds` (MySQL 8) / `expire_logs_days` and whether a replica or CDC tool is lagging behind.

---

## 9. Configuration & health snapshot

### 9.1 Key server variables

```sql
SHOW VARIABLES WHERE Variable_name IN (
  'version', 'max_connections', 'innodb_buffer_pool_size', 'long_query_time',
  'slow_query_log', 'tmp_table_size', 'max_heap_table_size', 'table_open_cache',
  'transaction_isolation', 'innodb_flush_log_at_trx_commit', 'sync_binlog',
  'binlog_expire_logs_seconds', 'innodb_lock_wait_timeout', 'wait_timeout'
);
```

Panel: table. (`SHOW VARIABLES WHERE ...` is valid MySQL; column names come back as `Variable_name`, `Value`.)

### 9.2 Uptime / start time

```sql
SELECT VARIABLE_VALUE AS uptime_seconds
FROM performance_schema.global_status
WHERE VARIABLE_NAME = 'Uptime';
```

Panel: stat, unit seconds with `dtdurations`? Use plain `s` (Grafana converts large values when unit is `s`/`dtdurations`).

---

## 10. Time-series recipes for your own tables (Grafana macros)

Only **your tables with a timestamp column** can produce real trends from the MySQL data source. Use `format: "time_series"`.

### 10.1 Rows per time bucket

```sql
SELECT
  $__timeGroupAlias(created_at, $__interval),
  COUNT(*) AS value
FROM orders
WHERE $__timeFilter(created_at)
GROUP BY 1
ORDER BY 1;
```

### 10.2 One metric split by a dimension

```sql
SELECT
  $__timeGroupAlias(created_at, $__interval),
  status AS metric,
  COUNT(*) AS value
FROM orders
WHERE $__timeFilter(created_at)
GROUP BY 1, status
ORDER BY 1;
```

### 10.3 Average / max latency per minute from a log-like table

```sql
SELECT
  $__timeGroupAlias(started_at, $__interval),
  ROUND(AVG(duration_ms), 1) AS avg_ms,
  MAX(duration_ms) AS max_ms
FROM request_log
WHERE $__timeFilter(started_at)
GROUP BY 1
ORDER BY 1;
```

### 10.4 Top tables by writes over the window (table panel)

```sql
SELECT table_name AS `table`, COUNT(*) AS writes
FROM audit_log
WHERE $__timeFilter(changed_at)
GROUP BY table_name
ORDER BY writes DESC
LIMIT 10;
```

### 10.5 Variable-driven filter

```sql
SELECT
  $__timeGroupAlias(created_at, $__interval),
  COUNT(*) AS value
FROM orders
WHERE $__timeFilter(created_at)
  AND status IN (${status:csv})
GROUP BY 1
ORDER BY 1;
```

The `status` dashboard variable should be multi-value with SQL formatting so `${status:csv}` renders `'a', 'b'`.
