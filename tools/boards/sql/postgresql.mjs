import { row, ts, stat, gauge, bar, pie, table, qvar, mkInput } from '../../lib.mjs';

export const PG_INPUT = mkInput('DS_POSTGRES', 'PostgreSQL', 'grafana-postgresql-datasource', 'PostgreSQL');
export const PG_DS = { type: 'grafana-postgresql-datasource', uid: '${DS_POSTGRES}' };

// Plain SQL target executed by the Grafana PostgreSQL data source.
const sql = (rawSql, format = 'table') => ({ rawSql, rawQuery: true, format, editorMode: 'code' });

const D = "'${datname}'";

export default {
  group: 'sql',
  slug: 'postgresql-database-overview',
  uid: 'reusable-postgresql-overview',
  title: 'PostgreSQL Database Overview (live snapshot)',
  description:
    'Live overview of a PostgreSQL instance through its system catalog views: connections vs max_connections, long-running / idle-in-transaction / blocked sessions, wait events and locks, database statistics, table sizes, scans and dead tuples, unused indexes, pg_stat_statements top queries, replication lag and XID wraparound age. Snapshot queries (table format) — for historical trends export with postgres_exporter into Prometheus.',
  tags: ['reusable', 'postgresql', 'sql', 'database'],
  inputs: [PG_INPUT],
  ds: PG_DS,
  refresh: '30s',
  time: { from: 'now-1h', to: 'now' },
  variables: [
    qvar('datname', 'Database', 'SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname', {
      plain: true,
      ds: PG_DS,
      includeAll: false,
      multi: false,
      refresh: 2,
      current: { selected: true, text: 'postgres', value: 'postgres' },
    }),
  ],
  panels: [
    row('PostgreSQL Summary'),

    stat('Connections', [sql(`SELECT count(*) AS connections FROM pg_stat_activity WHERE backend_type = 'client backend'`)], {
      w: 4,
      h: 4,
      description: 'Client backends currently connected to the whole instance (all databases). Compare with max_connections in the gauge next to it.',
    }),

    stat('Long-Running Queries', [sql(`SELECT count(*) AS long_running FROM pg_stat_activity WHERE state = 'active' AND pid <> pg_backend_pid() AND now() - query_start > interval '1 minute'`)], {
      w: 4,
      h: 4,
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 1 },
        { color: 'red', value: 5 },
      ],
      description: 'Active queries running longer than 1 minute (excluding this dashboard\'s own session). See the detailed table below.',
    }),

    stat('Idle In Transaction', [sql(`SELECT count(*) AS idle_in_tx FROM pg_stat_activity WHERE state IN ('idle in transaction', 'idle in transaction (aborted)')`)], {
      w: 4,
      h: 4,
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 1 },
        { color: 'red', value: 3 },
      ],
      description: 'Sessions holding an open transaction without running a query. They block vacuum and hold row locks — normally an application bug (missing commit/rollback).',
    }),

    stat('Blocked Sessions', [sql(`SELECT count(*) AS blocked FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0`)], {
      w: 4,
      h: 4,
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 1 },
        { color: 'red', value: 3 },
      ],
      description: 'Sessions waiting on a lock held by another session (pg_blocking_pids). Any sustained value above zero deserves investigation.',
    }),

    gauge('Connections vs max_connections', [sql(`SELECT round(100.0 * (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend') / NULLIF((SELECT setting::int FROM pg_settings WHERE name = 'max_connections'), 0), 1) AS used_pct`)], {
      w: 6,
      h: 7,
      unit: 'percent',
      valueField: 'used_pct',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 70 },
        { color: 'red', value: 90 },
      ],
      description: 'Percentage of max_connections in use by client backends. Near 100% means new connections are refused; use a connection pooler (PgBouncer) or raise the limit carefully.',
    }),

    gauge('Buffer Cache Hit Ratio', [sql(`SELECT round(100.0 * sum(blks_hit) / NULLIF(sum(blks_hit) + sum(blks_read), 0), 2) AS cache_hit_pct FROM pg_stat_database WHERE datname = ${D}`)], {
      w: 6,
      h: 7,
      unit: 'percent',
      valueField: 'cache_hit_pct',
      thresholds: [
        { color: 'red', value: null },
        { color: 'yellow', value: 90 },
        { color: 'green', value: 99 },
      ],
      description: 'Share of data blocks served from PostgreSQL shared_buffers instead of the OS/disk for the selected database, since the statistics were last reset (pg_stat_database).',
    }),

    stat('Database Size', [sql(`SELECT pg_database_size(${D}) AS size_bytes`)], {
      w: 4,
      h: 4,
      unit: 'bytes',
      description: 'On-disk size of the selected database including indexes and TOAST (pg_database_size).',
    }),

    stat('Deadlocks', [sql(`SELECT coalesce(sum(deadlocks), 0) AS deadlocks FROM pg_stat_database WHERE datname IS NOT NULL`)], {
      w: 4,
      h: 4,
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 1 },
        { color: 'red', value: 10 },
      ],
      description: 'Cumulative deadlocks across all databases since the statistics were last reset. Rising values point to inconsistent lock ordering in transactions.',
    }),

    stat('Rollback Ratio', [sql(`SELECT round(100.0 * sum(xact_rollback) / NULLIF(sum(xact_commit + xact_rollback), 0), 2) AS rollback_pct FROM pg_stat_database WHERE datname IS NOT NULL`)], {
      w: 4,
      h: 4,
      unit: 'percent',
      thresholds: [
        { color: 'green', value: null },
        { color: 'yellow', value: 5 },
        { color: 'red', value: 20 },
      ],
      description: 'Rolled-back transactions as a percentage of all transactions (pg_stat_database counters since the last statistics reset).',
    }),

    row('Sessions, Waits & Locks'),

    pie('Connections by State', [sql(`SELECT coalesce(state, 'unknown') AS metric, count(*) AS value FROM pg_stat_activity WHERE backend_type = 'client backend' GROUP BY 1 ORDER BY 2 DESC`)], {
      w: 8,
      h: 8,
      rows: true,
      description: 'Distribution of client backends across states: active, idle, idle in transaction, idle in transaction (aborted), …',
    }),

    pie('Active Sessions by Wait Event', [sql(`SELECT coalesce(wait_event_type, 'CPU') AS metric, count(*) AS value FROM pg_stat_activity WHERE state = 'active' GROUP BY 1 ORDER BY 2 DESC`)], {
      w: 8,
      h: 8,
      rows: true,
      description: 'What active sessions are waiting on: CPU means on-CPU (no wait event); Lock, IO, LWLock, Client, IPC, Timeout are the usual wait classes.',
    }),

    pie('Locks by Mode', [sql(`SELECT mode AS metric, count(*) AS value FROM pg_locks GROUP BY mode ORDER BY 2 DESC`)], {
      w: 8,
      h: 8,
      rows: true,
      description: 'pg_locks grouped by lock mode. Many ungranted RowExclusiveLock/ShareLock entries indicate blocking — see the blocked queries table below.',
    }),

    table('Active Sessions (non-idle)', [sql(`SELECT pid, usename AS "user", application_name AS app, client_addr::text AS client, state, wait_event_type, wait_event, now() - xact_start AS xact_age, now() - query_start AS query_age, left(query, 150) AS query FROM pg_stat_activity WHERE state <> 'idle' AND pid <> pg_backend_pid() ORDER BY query_start`)], {
      w: 24,
      h: 9,
      description: 'Every session that is not idle, with transaction age, current query age and wait event. query_age keeps growing for long-running statements.',
    }),

    table('Long-Running Queries (> 1 min)', [sql(`SELECT pid, usename AS "user", application_name AS app, client_addr::text AS client, now() - query_start AS duration, wait_event_type, wait_event, left(query, 200) AS query FROM pg_stat_activity WHERE state = 'active' AND pid <> pg_backend_pid() AND now() - query_start > interval '1 minute' ORDER BY duration DESC`)], {
      w: 12,
      h: 8,
      description: 'Active queries older than one minute. Check wait_event: Lock waits mean blocking; IO waits mean slow storage or missing indexes; NULL wait type means on-CPU.',
    }),

    table('Blocked Queries', [sql(`SELECT pid, usename AS "user", state, now() - query_start AS query_age, pg_blocking_pids(pid) AS blocked_by, wait_event_type, wait_event, left(query, 120) AS query FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0 ORDER BY query_age DESC`)], {
      w: 12,
      h: 8,
      description: 'Sessions blocked by other sessions; blocked_by lists the PIDs holding the locks. Cross-reference those PIDs with the Active Sessions table.',
    }),

    row('Database Statistics, Storage & Tables'),

    table('Database Statistics (cumulative counters)', [sql(`SELECT datname, numbackends AS connections, xact_commit, xact_rollback, round(100.0 * blks_hit / NULLIF(blks_hit + blks_read, 0), 1) AS cache_hit_pct, tup_inserted, tup_updated, tup_deleted, deadlocks, temp_files, pg_size_pretty(temp_bytes) AS temp_bytes, stats_reset FROM pg_stat_database WHERE datname IS NOT NULL ORDER BY datname`)], {
      w: 24,
      h: 8,
      description: 'Everything pg_stat_database exposes per database. Counters are cumulative since stats_reset (pg_stat_reset()). temp_files/temp_bytes growing quickly means work_mem is too small for the workloads.',
    }),

    bar('Top Tables by Size', [sql(`SELECT relname AS metric, pg_total_relation_size(relid) AS value FROM pg_catalog.pg_statio_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 10`)], {
      w: 12,
      h: 9,
      unit: 'bytes',
      rows: true,
      valueField: 'value',
      description: 'Ten largest user tables by total size (heap + TOAST + indexes) in the selected database.',
      thresholds: [{ color: 'blue', value: null }],
    }),

    table('Table Sizes (detail)', [sql(`SELECT schemaname, relname AS "table", pg_size_pretty(pg_total_relation_size(relid)) AS total_size, pg_size_pretty(pg_relation_size(relid)) AS table_size, pg_size_pretty(pg_indexes_size(relid)) AS indexes_size FROM pg_catalog.pg_statio_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 15`)], {
      w: 12,
      h: 9,
      description: 'Same tables with heap, TOAST and index sizes broken out. A table whose indexes_size is larger than table_size often has redundant indexes.',
    }),

    table('Table Scans & Dead Tuples', [sql(`SELECT schemaname, relname AS "table", seq_scan, seq_tup_read, coalesce(idx_scan, 0) AS idx_scan, n_live_tup, n_dead_tup, round(100.0 * n_dead_tup / NULLIF(n_live_tup + n_dead_tup, 0), 2) AS dead_pct, last_autovacuum FROM pg_stat_user_tables ORDER BY seq_scan DESC LIMIT 20`)], {
      w: 12,
      h: 9,
      description: 'Sequential vs index scans, live/dead tuples and dead tuple percentage (bloat indicator). High dead_pct with an old last_autovacuum means autovacuum is falling behind; high seq_scan on a big table suggests a missing index.',
    }),

    table('Unused Indexes (candidates for removal)', [sql(`SELECT s.schemaname, s.relname AS "table", s.indexrelname AS index, s.idx_scan, pg_size_pretty(pg_relation_size(s.indexrelid)) AS index_size FROM pg_stat_user_indexes s WHERE s.idx_scan = 0 AND s.indexrelid NOT IN (SELECT conindid FROM pg_constraint WHERE contype IN ('p', 'u', 'x')) ORDER BY pg_relation_size(s.indexrelid) DESC LIMIT 20`)], {
      w: 12,
      h: 9,
      description: 'Indexes with zero scans since the last statistics reset that do not back a primary key, unique or exclusion constraint. Confirm the window covers a full business cycle before dropping anything.',
    }),

    table('Top Statements by Total Time (pg_stat_statements, optional)', [sql(`SELECT left(query, 100) AS query, calls, round(total_exec_time::numeric, 1) AS total_ms, round(mean_exec_time::numeric, 2) AS mean_ms, rows FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 15`)], {
      w: 12,
      h: 9,
      description: 'Requires the pg_stat_statements extension (shared_preload_libraries + CREATE EXTENSION + GRANT SELECT). PostgreSQL 13+ column names; on PG 12 and older use total_time / mean_time.',
    }),

    row('Replication & Health'),

    table('Replication (primary only, optional)', [sql(`SELECT application_name, client_addr::text AS client, state, sync_state, sent_lsn, replay_lsn, pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) AS replay_lag_bytes, replay_lag FROM pg_stat_replication ORDER BY replay_lag_bytes DESC`)], {
      w: 12,
      h: 8,
      description: 'Standbys connected to this primary and how far behind they are (pg_stat_replication). Empty on a standalone server. Run against a standby node for the standby-side view.',
    }),

    table('Transaction ID Wraparound Age', [sql(`SELECT datname, age(datfrozenxid) AS xid_age, round(100.0 * age(datfrozenxid) / 2147483647, 2) AS wraparound_pct FROM pg_database WHERE NOT datistemplate ORDER BY xid_age DESC`)], {
      w: 12,
      h: 8,
      description: 'How close each database is to transaction ID wraparound (percent of the 2.1 billion limit). Autovacuum normally keeps this below ~10%; a climbing value means freezing is stalled by long transactions or disabled autovacuum.',
    }),
  ],
};
