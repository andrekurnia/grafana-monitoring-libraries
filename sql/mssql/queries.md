# Microsoft SQL Server Query Library (for the Grafana MSSQL data source)

Copy-paste T-SQL for the Grafana **Microsoft SQL Server** data source. Every query is read-only and uses Dynamic Management Views (`sys.dm_*`) plus catalog views. Tested against SQL Server 2016+ semantics; newer features are marked.

## 0. Conventions

| Item | Notes |
|---|---|
| Panel **Format** | Snapshot queries → `Table` (stat, gauge, table, pie, bar gauge panels). |
| Permissions | `GRANT VIEW SERVER STATE TO grafana_ro;` covers sessions, requests, query stats, waits, memory, buffer pool, IO stats and AG DMVs. `VIEW ANY DEFINITION` (or db `VIEW DEFINITION`) helps metadata. For §7.3 (`msdb`) grant `SELECT` on those tables. |
| `GROUP BY` | T-SQL has **no** positional `GROUP BY 1` — always repeat the expression (see §9 recipes, where Grafana's `$__timeGroup(column, $__interval)` is repeated). |
| Limits | T-SQL uses `SELECT TOP n`, not `LIMIT`. |
| Time | DMV time columns such as `total_elapsed_time` / `wait_time` / `cpu_time` are **milliseconds**. |

> **Snapshot vs. history.** DMVs describe the server *right now*. Grafana executes your SQL at refresh time, so these queries are live snapshots for stat/table panels. For trends scrape [`sql_exporter`](https://github.com/burningalchemist/sql_exporter) into Prometheus (see [`prometheus/`](../../prometheus/)) or use SQL Server's built-in Query Store / `sys.dm_os_performance_counters` with your own collector. §9 shows time-series recipes for **your own** tables that have a timestamp column.

---

## 1. Sessions, requests & blocking

### 1.1 User sessions overview

```sql
SELECT
  s.session_id,
  s.login_name,
  s.host_name,
  s.program_name,
  s.status,
  s.cpu_time AS cpu_ms,
  s.memory_usage * 8 AS memory_kb,
  s.total_elapsed_time / 1000.0 AS session_elapsed_sec,
  s.last_request_start_time,
  s.last_request_end_time
FROM sys.dm_exec_sessions s
WHERE s.is_user_process = 1
ORDER BY s.cpu_time DESC;
```

Panel: table. `memory_usage` is in 8-KB pages. `status`: `running`, `sleeping`, `suspended`, `dormant`.

### 1.2 Active requests with the SQL being executed

```sql
SELECT
  s.session_id,
  s.login_name,
  s.host_name,
  s.program_name,
  r.status,
  r.command,
  DB_NAME(r.database_id) AS db,
  r.wait_type,
  r.wait_time AS wait_ms,
  r.blocking_session_id,
  r.total_elapsed_time / 1000.0 AS elapsed_sec,
  r.cpu_time AS cpu_ms,
  r.logical_reads,
  SUBSTRING(
    t.text,
    (r.statement_start_offset / 2) + 1,
    ((CASE r.statement_end_offset WHEN -1 THEN DATALENGTH(t.text) ELSE r.statement_end_offset END - r.statement_start_offset) / 2) + 1
  ) AS running_sql
FROM sys.dm_exec_requests r
JOIN sys.dm_exec_sessions s ON s.session_id = r.session_id
OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
WHERE s.is_user_process = 1
  AND r.session_id <> @@SPID
ORDER BY r.total_elapsed_time DESC;
```

Panel: table. The `SUBSTRING(... statement_start_offset ...)` block extracts the *current statement* from the batch text — copy it verbatim.

### 1.3 Long-running requests (> 60 s)

```sql
SELECT
  r.session_id,
  s.login_name,
  s.host_name,
  r.status,
  r.wait_type,
  r.blocking_session_id,
  r.total_elapsed_time / 1000.0 AS elapsed_sec,
  r.cpu_time AS cpu_ms,
  r.logical_reads,
  SUBSTRING(t.text, (r.statement_start_offset / 2) + 1,
    ((CASE r.statement_end_offset WHEN -1 THEN DATALENGTH(t.text) ELSE r.statement_end_offset END - r.statement_start_offset) / 2) + 1) AS running_sql
FROM sys.dm_exec_requests r
JOIN sys.dm_exec_sessions s ON s.session_id = r.session_id
OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
WHERE r.session_id <> @@SPID
  AND r.total_elapsed_time > 60000
ORDER BY r.total_elapsed_time DESC;
```

### 1.4 Blocked requests (waiter → blocker)

```sql
SELECT
  r.session_id AS blocked_session,
  s.login_name AS blocked_login,
  r.blocking_session_id,
  r.wait_type,
  r.wait_time AS wait_ms,
  r.total_elapsed_time / 1000.0 AS elapsed_sec,
  SUBSTRING(t.text, (r.statement_start_offset / 2) + 1,
    ((CASE r.statement_end_offset WHEN -1 THEN DATALENGTH(t.text) ELSE r.statement_end_offset END - r.statement_start_offset) / 2) + 1) AS waiting_sql,
  wt.text AS blocker_sql
FROM sys.dm_exec_requests r
JOIN sys.dm_exec_sessions s ON s.session_id = r.session_id
OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
OUTER APPLY (
  SELECT r2.sql_handle
  FROM sys.dm_exec_requests r2
  WHERE r2.session_id = r.blocking_session_id
) b
OUTER APPLY sys.dm_exec_sql_text(b.sql_handle) wt
WHERE r.blocking_session_id <> 0
ORDER BY r.wait_time DESC;
```

Panel: table. Blockers that are **sleeping** sessions (open transaction, no active request) show `NULL` blocker SQL — find them in §1.5.

### 1.5 Open transactions (find idle blockers)

```sql
SELECT
  t.session_id,
  s.login_name,
  s.program_name,
  t.transaction_begin_time,
  DATEDIFF(SECOND, t.transaction_begin_time, GETDATE()) AS open_sec,
  t.transaction_state,
  t.transaction_type
FROM sys.dm_tran_active_transactions t
JOIN sys.dm_tran_session_transactions st ON st.transaction_id = t.transaction_id
JOIN sys.dm_exec_sessions s ON s.session_id = st.session_id
WHERE st.session_id IS NOT NULL
ORDER BY t.transaction_begin_time;
```

Panel: table. `transaction_state`: 0 not initialized, 1 initialized, 2 active, 3 ended, 4 commit, 5 rollback, 6 prepared, 7 committed, 8 rolled back.

### 1.6 Connections used vs. configured limit

```sql
SELECT
  (SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE is_user_process = 1) AS user_connections,
  @@MAX_CONNECTIONS AS max_connections,
  (SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE is_user_process = 1) * 100.0 / NULLIF(@@MAX_CONNECTIONS, 0) AS used_pct;
```

Panel: stat / gauge (`used_pct`). `@@MAX_CONNECTIONS` returns the configured maximum simultaneous user connections (32767 when set to 0/unlimited).

### 1.7 Connections by application / status

```sql
SELECT COALESCE(program_name, '') AS application, status, COUNT(*) AS sessions
FROM sys.dm_exec_sessions
WHERE is_user_process = 1
GROUP BY program_name, status
ORDER BY sessions DESC;
```

```sql
SELECT status AS metric, COUNT(*) AS value
FROM sys.dm_exec_sessions
WHERE is_user_process = 1
GROUP BY status;
```

Second query → pie chart. First → table.

---

## 2. Memory & buffer pool

### 2.1 SQL Server process memory

```sql
SELECT
  physical_memory_in_use_kb / 1024 AS memory_used_mb,
  locked_page_allocations_kb / 1024 AS locked_pages_mb,
  total_virtual_address_space_kb / 1024 AS vas_total_mb,
  virtual_address_space_committed_kb / 1024 AS vas_committed_mb,
  page_fault_count
FROM sys.dm_os_process_memory;
```

Panel: stat / table. Compare `memory_used_mb` against the instance's `max server memory` setting.

### 2.2 Key memory settings and server info

```sql
SELECT
  cpu_count,
  sqlserver_start_time,
  DATEDIFF(SECOND, sqlserver_start_time, GETDATE()) AS uptime_sec,
  (SELECT CAST(value_in_use AS int) FROM sys.configurations WHERE name = 'max server memory (MB)') AS max_server_memory_mb,
  (SELECT CAST(value_in_use AS int) FROM sys.configurations WHERE name = 'min server memory (MB)') AS min_server_memory_mb,
  @@VERSION AS version
FROM sys.dm_os_sys_info;
```

Panel: table. `value_in_use` reflects the running configuration (a changed-but-not-reconfigured value would show the old number).

### 2.3 Buffer pool usage by database

```sql
SELECT
  COALESCE(DB_NAME(database_id), 'unknown') AS db,
  COUNT_BIG(*) * 8 / 1024 AS mb_in_buffer_pool
FROM sys.dm_os_buffer_descriptors
GROUP BY database_id
ORDER BY mb_in_buffer_pool DESC;
```

Panel: bar gauge (**Calculate from → All values**, value field `mb_in_buffer_pool`) or pie. A single database eating the whole pool usually matches the top queries in §4.

### 2.4 Memory grants pending

```sql
SELECT
  session_id,
  request_time,
  grant_time,
  requested_memory_kb / 1024 AS requested_mb,
  granted_memory_kb / 1024 AS granted_mb,
  required_memory_kb / 1024 AS required_mb,
  queue_id,
  wait_order
FROM sys.dm_exec_query_memory_grants
WHERE grant_time IS NULL
ORDER BY requested_memory_kb DESC;
```

Panel: table or stat on `COUNT(*)`. Pending grants (large sorts/hashes waiting for memory) point to `max server memory` pressure or a single runaway query.

---

## 3. Storage, database & tempdb

### 3.1 Databases inventory

```sql
SELECT
  name,
  state_desc,
  recovery_model_desc,
  compatibility_level,
  log_reuse_wait_desc,
  is_read_only,
  snapshot_isolation_state_desc
FROM sys.databases
ORDER BY name;
```

Panel: table. `log_reuse_wait_desc` other than `NOTHING` (e.g. `LOG_BACKUP`, `ACTIVE_TRANSACTION`, `REPLICATION`, `AVAILABILITY_REPLICA`) explains why the log file keeps growing.

### 3.2 Database files and sizes

```sql
SELECT
  DB_NAME(database_id) AS db,
  name AS logical_name,
  type_desc,
  size * 8 / 1024 AS size_mb,
  CASE WHEN max_size = -1 THEN 'unlimited' ELSE CAST(max_size * 8 / 1024 AS varchar(20)) END AS max_size_mb,
  physical_name
FROM sys.master_files
ORDER BY size DESC;
```

Panel: table. `size` is in 8-KB pages. `type_desc`: `ROWS` (data), `LOG`, `FILESTREAM`.

### 3.3 Tempdb space usage

```sql
SELECT
  SUM(unallocated_extent_page_count) * 8 / 1024 AS free_mb,
  SUM(user_object_reserved_page_count) * 8 / 1024 AS user_objects_mb,
  SUM(internal_object_reserved_page_count) * 8 / 1024 AS internal_objects_mb,
  SUM(version_store_reserved_page_count) * 8 / 1024 AS version_store_mb,
  SUM(mixed_extent_page_count) * 8 / 1024 AS mixed_extent_mb
FROM tempdb.sys.dm_db_file_space_usage;
```

Panel: stat / table. `internal_objects_mb` = sorts/hashes spilling; `version_store_mb` = snapshot / RCSI row versions.

### 3.4 File IO and latency

```sql
SELECT
  DB_NAME(fs.database_id) AS db,
  mf.physical_name,
  mf.type_desc,
  fs.num_of_reads,
  fs.num_of_writes,
  CASE WHEN fs.num_of_reads = 0 THEN 0 ELSE fs.io_stall_read_ms / fs.num_of_reads END AS avg_read_ms,
  CASE WHEN fs.num_of_writes = 0 THEN 0 ELSE fs.io_stall_write_ms / fs.num_of_writes END AS avg_write_ms,
  fs.io_stall AS total_stall_ms
FROM sys.dm_io_virtual_file_stats(NULL, NULL) fs
JOIN sys.master_files mf ON mf.database_id = fs.database_id AND mf.file_id = fs.file_id
ORDER BY fs.io_stall DESC;
```

Panel: table. Latency averages are since the file was opened (or stats reset); sustained read/write latency above ~10–20 ms on data files is worth investigating.

### 3.5 Database state & size summary (single table)

```sql
SELECT
  d.name AS db,
  d.state_desc,
  d.recovery_model_desc,
  ROUND(SUM(CASE WHEN mf.type_desc = 'ROWS' THEN mf.size END) * 8 / 1024.0, 1) AS data_mb,
  ROUND(SUM(CASE WHEN mf.type_desc = 'LOG' THEN mf.size END) * 8 / 1024.0, 1) AS log_mb
FROM sys.databases d
LEFT JOIN sys.master_files mf ON mf.database_id = d.database_id
GROUP BY d.name, d.state_desc, d.recovery_model_desc
ORDER BY data_mb DESC;
```

Panel: table.

---

## 4. Query performance (`sys.dm_exec_query_stats`)

### 4.1 Top queries by CPU

```sql
SELECT TOP 20
  SUBSTRING(t.text, (s.statement_start_offset / 2) + 1,
    ((CASE s.statement_end_offset WHEN -1 THEN DATALENGTH(t.text) ELSE s.statement_end_offset END - s.statement_start_offset) / 2) + 1) AS query_text,
  s.execution_count,
  s.total_worker_time / 1000 AS total_cpu_ms,
  s.total_worker_time / NULLIF(s.execution_count, 0) / 1000 AS avg_cpu_ms,
  s.total_elapsed_time / 1000 AS total_elapsed_ms,
  s.last_execution_time
FROM sys.dm_exec_query_stats s
CROSS APPLY sys.dm_exec_sql_text(s.sql_handle) t
ORDER BY s.total_worker_time DESC;
```

Panel: table. Statistics are cumulative since the plan entered the cache (restart, `DBCC FREEPROCCACHE`, recompile, eviction).

### 4.2 Top queries by logical reads

```sql
SELECT TOP 20
  SUBSTRING(t.text, (s.statement_start_offset / 2) + 1,
    ((CASE s.statement_end_offset WHEN -1 THEN DATALENGTH(t.text) ELSE s.statement_end_offset END - s.statement_start_offset) / 2) + 1) AS query_text,
  s.execution_count,
  s.total_logical_reads,
  s.total_logical_reads / NULLIF(s.execution_count, 0) AS avg_logical_reads,
  s.total_physical_reads,
  s.total_elapsed_time / 1000 AS total_elapsed_ms
FROM sys.dm_exec_query_stats s
CROSS APPLY sys.dm_exec_sql_text(s.sql_handle) t
ORDER BY s.total_logical_reads DESC;
```

Panel: table. High logical reads per execution = scanning too many pages (missing/poor index, non-SARGable predicate, outdated stats).

### 4.3 Top queries by average elapsed time (≥ 10 executions)

```sql
SELECT TOP 20
  SUBSTRING(t.text, (s.statement_start_offset / 2) + 1,
    ((CASE s.statement_end_offset WHEN -1 THEN DATALENGTH(t.text) ELSE s.statement_end_offset END - s.statement_start_offset) / 2) + 1) AS query_text,
  s.execution_count,
  s.total_elapsed_time / NULLIF(s.execution_count, 0) / 1000.0 AS avg_elapsed_ms,
  s.max_elapsed_time / 1000.0 AS max_elapsed_ms,
  s.total_worker_time / NULLIF(s.execution_count, 0) / 1000.0 AS avg_cpu_ms,
  s.total_logical_reads / NULLIF(s.execution_count, 0) AS avg_logical_reads,
  (s.total_elapsed_time - s.total_worker_time) / NULLIF(s.execution_count, 0) / 1000.0 AS avg_wait_ms
FROM sys.dm_exec_query_stats s
CROSS APPLY sys.dm_exec_sql_text(s.sql_handle) t
WHERE s.execution_count >= 10
ORDER BY avg_elapsed_ms DESC;
```

Panel: table. `avg_elapsed_ms − avg_cpu_ms` ≈ time spent waiting (locks, IO, memory grants).

### 4.4 Currently cached plans (memory by plan)

```sql
SELECT TOP 20
  cp.objtype,
  cp.usecounts,
  cp.size_in_bytes / 1024 AS size_kb,
  SUBSTRING(t.text, 1, 120) AS batch_text
FROM sys.dm_exec_cached_plans cp
CROSS APPLY sys.dm_exec_sql_text(cp.plan_handle) t
ORDER BY cp.size_in_bytes DESC;
```

Panel: table. Many single-use ad-hoc plans (`usecounts = 1`, `objtype = 'Adhoc'`) ⇒ consider `optimize for ad hoc workloads`.

---

## 5. Waits

### 5.1 Top wait types

```sql
SELECT TOP 15
  wait_type,
  waiting_tasks_count,
  wait_time_ms,
  wait_time_ms / NULLIF(waiting_tasks_count, 0) AS avg_wait_ms,
  signal_wait_time_ms,
  wait_time_ms - signal_wait_time_ms AS resource_wait_ms
FROM sys.dm_os_wait_stats
WHERE waiting_tasks_count > 0
  AND wait_time_ms > 0
ORDER BY wait_time_ms DESC;
```

Panel: table. Cumulative since the last restart / `DBCC SQLPERF('sys.dm_os_wait_stats', CLEAR)`. Ignore known-benign idle waits (`SLEEP_TASK`, `LAZYWRITER_SLEEP`, `CHECKPOINT_QUEUE`, `BROKER_*`, `XE_*`, `SQLTRACE_*`, …) — add them to a `NOT IN (...)` list once you see them dominating. Common signals: `PAGEIOLATCH_*` (data file IO), `RESOURCE_SEMAPHORE` (memory grants), `CXPACKET`/`CXCONSUMER` (parallelism), `LCK_M_*` (blocking), `WRITELOG` (log flush).

### 5.2 Waits currently in progress (§1.2 is the detail; this is the aggregate)

```sql
SELECT
  COALESCE(wait_type, 'CPU') AS metric,
  COUNT(*) AS value
FROM sys.dm_exec_requests
WHERE session_id <> @@SPID
GROUP BY wait_type
ORDER BY value DESC;
```

Panel: pie chart. Requests with `wait_type IS NULL` are on-CPU.

---

## 6. Availability Groups (optional — returns no rows on standalone instances)

### 6.1 AG replica health and queues

```sql
SELECT
  ag.name AS availability_group,
  ar.replica_server_name,
  d.name AS database_name,
  drs.synchronization_state_desc,
  drs.synchronization_health_desc,
  drs.log_send_queue_size AS log_send_queue_kb,
  drs.log_send_rate AS log_send_rate_kb_s,
  drs.redo_queue_size AS redo_queue_kb,
  drs.redo_rate AS redo_rate_kb_s
FROM sys.dm_hadr_database_replica_states drs
JOIN sys.availability_replicas ar ON ar.replica_id = drs.replica_id
JOIN sys.availability_groups ag ON ag.group_id = ar.group_id
JOIN sys.databases d ON d.database_id = drs.database_id
ORDER BY drs.log_send_queue_size DESC, drs.redo_queue_size DESC;
```

Panel: table. Large `redo_queue_kb` ⇒ the secondary is applying log slower than the primary generates it.

### 6.2 Secondary lag in seconds (SQL Server 2016+)

```sql
SELECT
  ar.replica_server_name,
  d.name AS database_name,
  drs.secondary_lag_seconds,
  drs.synchronization_state_desc,
  drs.synchronization_health_desc
FROM sys.dm_hadr_database_replica_states drs
JOIN sys.availability_replicas ar ON ar.replica_id = drs.replica_id
JOIN sys.databases d ON d.database_id = drs.database_id
WHERE drs.is_local = 0
ORDER BY drs.secondary_lag_seconds DESC;
```

Run on the **primary**. `secondary_lag_seconds` requires SQL Server 2016 or later.

---

## 7. SQL Server Agent (optional — needs `msdb` read access)

### 7.1 Failing job steps (last outcome per job)

```sql
SELECT
  j.name AS job_name,
  j.enabled,
  msdb.dbo.agent_datetime(h.run_date, h.run_time) AS last_run_at,
  CASE h.run_status
    WHEN 0 THEN 'failed'
    WHEN 1 THEN 'succeeded'
    WHEN 2 THEN 'retry'
    WHEN 3 THEN 'canceled'
    WHEN 4 THEN 'in progress'
    ELSE CAST(h.run_status AS varchar(10))
  END AS outcome,
  h.run_duration,
  LEFT(h.message, 200) AS message
FROM msdb.dbo.sysjobs j
JOIN msdb.dbo.sysjobhistory h ON h.job_id = j.job_id
WHERE h.step_id = 0
  AND h.instance_id = (
    SELECT MAX(h2.instance_id) FROM msdb.dbo.sysjobhistory h2
    WHERE h2.job_id = j.job_id AND h2.step_id = 0
  )
  AND h.run_status <> 1
ORDER BY last_run_at DESC;
```

Panel: table. `step_id = 0` is the job-outcome row; `run_status` codes: 0 failed, 1 succeeded, 2 retry, 3 canceled, 4 in progress. `run_duration` is `HHMMSS` as an integer.

### 7.2 Jobs that have not succeeded recently

```sql
SELECT
  j.name AS job_name,
  j.enabled,
  msdb.dbo.agent_datetime(h.run_date, h.run_time) AS last_run_at,
  h.run_status
FROM msdb.dbo.sysjobs j
OUTER APPLY (
  SELECT TOP 1 h1.run_date, h1.run_time, h1.run_status
  FROM msdb.dbo.sysjobhistory h1
  WHERE h1.job_id = j.job_id AND h1.step_id = 0
  ORDER BY h1.instance_id DESC
) h
WHERE j.enabled = 1
ORDER BY last_run_at;
```

Panel: table. Jobs sorting at the top (NULL or oldest) either never ran or are stuck.

---

## 8. Configuration snapshot

### 8.1 Selected `sys.configurations`

```sql
SELECT name, value_in_use, value, is_dynamic, is_advanced
FROM sys.configurations
WHERE name IN (
  'max server memory (MB)', 'min server memory (MB)', 'max degree of parallelism',
  'cost threshold for parallelism', 'optimize for ad hoc workloads',
  'blocked process threshold (s)', 'remote query timeout (s)', 'default trace enabled'
)
ORDER BY name;
```

Panel: table. `value` vs `value_in_use` differ when `RECONFIGURE` has not been executed (or the option requires restart).

### 8.2 Database-scoped options worth watching

```sql
SELECT
  DB_NAME(database_id) AS db,
  is_auto_close_on,
  is_auto_shrink_on,
  is_read_committed_snapshot_on,
  snapshot_isolation_state_desc,
  is_query_store_on,
  delayed_durability_desc
FROM sys.databases
WHERE database_id > 4
ORDER BY DB_NAME(database_id);
```

Panel: table. `is_auto_shrink_on = 1` and `is_auto_close_on = 1` are usually misconfigurations on production databases; monitoring them keeps them from creeping back.

---

## 9. Time-series recipes for your own tables (use Grafana macros)

Only **your tables with a datetime column** produce real trends from the SQL Server data source. Use `format: "time_series"`. Remember: T-SQL needs the bucket expression repeated in `GROUP BY`.

### 9.1 Rows per time bucket

```sql
SELECT
  $__timeGroupAlias(created_at, $__interval),
  COUNT(*) AS value
FROM dbo.orders
WHERE $__timeFilter(created_at)
GROUP BY $__timeGroup(created_at, $__interval)
ORDER BY 1;
```

### 9.2 One metric split by a dimension

```sql
SELECT
  $__timeGroupAlias(created_at, $__interval),
  status AS metric,
  COUNT(*) AS value
FROM dbo.orders
WHERE $__timeFilter(created_at)
GROUP BY $__timeGroup(created_at, $__interval), status
ORDER BY 1;
```

### 9.3 Average and max duration per bucket

```sql
SELECT
  $__timeGroupAlias(started_at, $__interval),
  AVG(duration_ms) AS avg_ms,
  MAX(duration_ms) AS max_ms
FROM dbo.request_log
WHERE $__timeFilter(started_at)
GROUP BY $__timeGroup(started_at, $__interval)
ORDER BY 1;
```

### 9.4 Top N over the time range (table panel)

```sql
SELECT TOP 10 customer_id, COUNT(*) AS orders, SUM(amount) AS revenue
FROM dbo.orders
WHERE $__timeFilter(created_at)
GROUP BY customer_id
ORDER BY SUM(amount) DESC;
```

### 9.5 Variable-driven filter

```sql
SELECT
  $__timeGroupAlias(created_at, $__interval),
  COUNT(*) AS value
FROM dbo.orders
WHERE $__timeFilter(created_at)
  AND status IN (${status:csv})
GROUP BY $__timeGroup(created_at, $__interval)
ORDER BY 1;
```

`status` is a multi-value dashboard variable; `${status:csv}` renders `'paid', 'pending', …`.
