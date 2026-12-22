import { T, INSTANT, TABLE, row, ts, stat, bar, pie, table, qvar } from '../../lib.mjs';

const NS = 'namespace=~"$namespace"';
const POD = 'namespace=~"$namespace", pod=~"$pod"';
const BY_NODE = 'and on(namespace, pod) kube_pod_info{node=~"$node"}';

export default {
  group: 'prometheus',
  slug: 'kubernetes',
  uid: 'reusable-kubernetes',
  title: 'Kubernetes Cluster (kube-state-metrics)',
  description:
    'Workload and capacity view of a Kubernetes cluster: node/pod readiness, deployments, statefulsets, daemonsets, jobs, cronjobs, HPAs, PVCs, namespace requests/limits and an optional control-plane row. Requires kube-state-metrics v2 metrics; control-plane panels require kube-prometheus-stack (or similar) scrape jobs.',
  tags: ['prometheus', 'reusable', 'kubernetes', 'kube-state-metrics'],
  refresh: '30s',
  time: { from: 'now-6h', to: 'now' },
  variables: [
    qvar('namespace', 'Namespace', 'label_values(kube_pod_info, namespace)'),
    qvar('node', 'Node', 'label_values(kube_node_info, node)'),
    qvar('pod', 'Pod', 'label_values(kube_pod_info{namespace=~"$namespace", node=~"$node"}, pod)'),
    qvar('deployment', 'Deployment', 'label_values(kube_deployment_spec_replicas{namespace=~"$namespace"}, deployment)'),
  ],
  panels: [
    row('Cluster Health'),

    stat('Nodes Ready', [T('sum(kube_node_status_condition{condition="Ready", status="true", node=~"$node"})')], {
      w: 3,
      h: 4,
      thresholds: [{ color: 'red', value: null }, { color: 'green', value: 1 }],
      description: 'Nodes reporting Ready=True.',
    }),
    stat('Nodes Not Ready', [T('count(kube_node_info{node=~"$node"}) - sum(kube_node_status_condition{condition="Ready", status="true", node=~"$node"})')], {
      w: 3,
      h: 4,
      thresholds: [{ color: 'green', value: null }, { color: 'red', value: 1 }],
      description: 'Total selected nodes minus Ready nodes.',
    }),
    stat('Pods Running', [T(`sum(kube_pod_status_phase{phase="Running", ${POD}} ${BY_NODE})`)], {
      w: 3,
      h: 4,
      plain: true,
      description: 'Pods in Running phase (filtered by namespace / pod / node).',
    }),
    stat('Pods Pending', [T(`sum(kube_pod_status_phase{phase="Pending", ${POD}} ${BY_NODE})`)], {
      w: 3,
      h: 4,
      thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 1 }],
      description: 'Pods waiting to be scheduled or started.',
    }),
    stat('Pods Failed', [T(`sum(kube_pod_status_phase{phase="Failed", ${POD}} ${BY_NODE})`)], {
      w: 3,
      h: 4,
      thresholds: [{ color: 'green', value: null }, { color: 'red', value: 1 }],
      description: 'Pods in Failed phase.',
    }),
    stat('Deployments Unavailable', [T('count(kube_deployment_status_replicas_unavailable{namespace=~"$namespace", deployment=~"$deployment"} > 0)')], {
      w: 3,
      h: 4,
      thresholds: [{ color: 'green', value: null }, { color: 'red', value: 1 }],
      description: 'Deployments that currently report unavailable replicas.',
    }),
    stat('Restarts (selected range)', [T(`sum(increase(kube_pod_container_status_restarts_total{${POD}}[$__range]))`)], {
      w: 3,
      h: 4,
      thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 1 }, { color: 'red', value: 5 }],
      description: 'Container restarts summed over the dashboard time range.',
    }),
    stat('OOMKilled (current)', [T(`sum(kube_pod_container_status_last_terminated_reason{${POD}, reason="OOMKilled"})`)], {
      w: 3,
      h: 4,
      thresholds: [{ color: 'green', value: null }, { color: 'red', value: 1 }],
      description: 'Containers whose last termination reason is OOMKilled (needs a recent kube-state-metrics v2).',
    }),

    row('Workload Health'),

    pie(
      'Pods by Phase',
      [T(`sum by (phase) (kube_pod_status_phase{${POD}} ${BY_NODE})`)],
      { description: 'Distribution of pod phases for the current filters.' }
    ),
    ts(
      'Pods Not Ready by Namespace',
      [T(`sum by (namespace) (kube_pod_status_ready{condition="false", ${POD}} ${BY_NODE})`, '{{namespace}}')],
      { description: 'Pods reporting Ready=false, grouped by namespace.' }
    ),
    bar(
      'Pods per Node',
      [INSTANT('count by (node) (kube_pod_info{namespace=~"$namespace", node=~"$node"})', '{{node}}')],
      {
        thresholds: [{ color: 'green', value: null }],
        description: 'Instant pod count scheduled on each node (namespace filter applied).',
      }
    ),
    ts(
      'Deployment Replicas: Available vs Desired',
      [
        T('kube_deployment_status_replicas_available{namespace=~"$namespace", deployment=~"$deployment"}', '{{namespace}}/{{deployment}} available'),
        T('kube_deployment_spec_replicas{namespace=~"$namespace", deployment=~"$deployment"}', '{{namespace}}/{{deployment}} desired'),
      ],
      { description: 'Available replicas should track the desired count. Gap = rollout stuck or pods crashing.' }
    ),
    ts(
      'StatefulSet Replicas: Ready vs Desired',
      [
        T('kube_statefulset_status_replicas_ready{namespace=~"$namespace"}', '{{namespace}}/{{statefulset}} ready'),
        T('kube_statefulset_replicas{namespace=~"$namespace"}', '{{namespace}}/{{statefulset}} desired'),
      ],
      { description: 'Ready vs spec replicas for StatefulSets.' }
    ),
    ts(
      'DaemonSet Replicas: Ready / Desired / Misscheduled',
      [
        T('kube_daemonset_status_number_ready{namespace=~"$namespace"}', '{{namespace}}/{{daemonset}} ready'),
        T('kube_daemonset_status_desired_number_scheduled{namespace=~"$namespace"}', '{{namespace}}/{{daemonset}} desired'),
        T('kube_daemonset_status_number_misscheduled{namespace=~"$namespace"}', '{{namespace}}/{{daemonset}} misscheduled'),
      ],
      { description: 'DaemonSet scheduling health across nodes.' }
    ),
    ts(
      'Restart Rate by Pod (Top 10)',
      [T(`topk(10, sum by (namespace, pod) (rate(kube_pod_container_status_restarts_total{${POD}}[$__rate_interval])))`, '{{namespace}}/{{pod}}')],
      { description: 'Containers restarting repeatedly appear at the top.' }
    ),
    table(
      'Containers Waiting (stuck)',
      [TABLE(`sum by (namespace, pod, container, reason) (kube_pod_container_status_waiting_reason{${POD}, reason!=""} == 1)`, 'waiting')],
      { description: 'Containers currently stuck waiting, with reason (CrashLoopBackOff, ImagePullBackOff, ContainerCreating...).' }
    ),
    table(
      'Containers Last Terminated (reason)',
      [TABLE(`sum by (namespace, pod, container, reason) (kube_pod_container_status_last_terminated_reason{${POD}, reason!=""} == 1)`, 'terminated')],
      { description: 'Last termination reason per container (OOMKilled, Error, Completed, ...).' }
    ),
    ts(
      'HPA Replicas: Current / Desired / Min / Max',
      [
        T('kube_horizontalpodautoscaler_status_current_replicas{namespace=~"$namespace"}', '{{namespace}}/{{horizontalpodautoscaler}} current'),
        T('kube_horizontalpodautoscaler_status_desired_replicas{namespace=~"$namespace"}', '{{namespace}}/{{horizontalpodautoscaler}} desired'),
        T('kube_horizontalpodautoscaler_spec_min_replicas{namespace=~"$namespace"}', '{{namespace}}/{{horizontalpodautoscaler}} min'),
        T('kube_horizontalpodautoscaler_spec_max_replicas{namespace=~"$namespace"}', '{{namespace}}/{{horizontalpodautoscaler}} max'),
      ],
      { description: 'HorizontalPodAutoscaler replica targets vs actual. Current pinned at max = scale ceiling reached.' }
    ),
    ts(
      'CronJob Time Since Last Successful Run (s)',
      [T(`time() - kube_cronjob_status_last_successful_time{namespace=~"$namespace"}`, '{{namespace}}/{{cronjob}}')],
      { unit: 's', description: 'Seconds since each CronJob last succeeded. Compare against its schedule interval.' }
    ),
    table(
      'Failed Jobs',
      [TABLE('sum by (namespace, job_name) (kube_job_status_failed{namespace=~"$namespace"} > 0)', 'failed pods')],
      { description: 'Jobs that currently have failed pods.' }
    ),
    table(
      'PVCs Not Bound',
      [TABLE('sum by (namespace, persistentvolumeclaim, phase) (kube_persistentvolumeclaim_status_phase{namespace=~"$namespace", phase!="Bound"} == 1)', 'pvc')],
      { description: 'PersistentVolumeClaims stuck in Pending/Lost.' }
    ),
    ts(
      'PVC Requested Storage by Namespace',
      [T('sum by (namespace) (kube_persistentvolumeclaim_resource_requests_storage_bytes{namespace=~"$namespace"})', '{{namespace}}')],
      { stack: true, unit: 'bytes', description: 'Sum of storage requests of all PVCs per namespace.' }
    ),
    table(
      'Deployments with Unavailable Replicas',
      [TABLE('kube_deployment_status_replicas_unavailable{namespace=~"$namespace", deployment=~"$deployment"} > 0', 'unavailable')],
      { description: 'Instant list of deployments reporting unavailable replicas.' }
    ),

    row('Capacity & Scheduling'),

    ts(
      'Node Pressure Conditions',
      [T('kube_node_status_condition{condition=~"MemoryPressure|DiskPressure|PIDPressure|NetworkUnavailable", status="true", node=~"$node"} == 1', '{{node}} {{condition}}')],
      { description: 'Any series here means a node is signalling resource pressure. Should normally be empty.' }
    ),
    ts(
      'Pods per Node vs Capacity %',
      [T('100 * count by (node) (kube_pod_info{node=~"$node"}) / max by (node) (kube_node_status_capacity{resource="pods", node=~"$node"})', '{{node}}')],
      {
        unit: 'percent',
        max: 100,
        thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 80 }, { color: 'red', value: 95 }],
        description: 'Scheduled pods as % of the node pod capacity (kubelet max-pods).',
      }
    ),
    ts(
      'CPU Requests by Namespace (cores)',
      [T('sum by (namespace) (kube_pod_container_resource_requests{namespace=~"$namespace", resource="cpu"})', '{{namespace}}')],
      {
        stack: true,
        decimals: 3,
        description: 'Sum of container CPU requests per namespace. On kube-state-metrics 2.9+ the generic metric may be replaced by kube_pod_container_resource_requests_cpu_cores.',
      }
    ),
    ts(
      'Memory Requests by Namespace',
      [T('sum by (namespace) (kube_pod_container_resource_requests{namespace=~"$namespace", resource="memory"})', '{{namespace}}')],
      {
        stack: true,
        unit: 'bytes',
        description: 'Sum of container memory requests per namespace. On KSM 2.9+ may be kube_pod_container_resource_requests_memory_bytes.',
      }
    ),
    ts(
      'CPU Limits by Namespace (cores)',
      [T('sum by (namespace) (kube_pod_container_resource_limits{namespace=~"$namespace", resource="cpu"})', '{{namespace}}')],
      {
        stack: true,
        decimals: 3,
        description: 'Sum of container CPU limits per namespace. On KSM 2.9+ may be kube_pod_container_resource_limits_cpu_cores.',
      }
    ),
    ts(
      'Memory Limits by Namespace',
      [T('sum by (namespace) (kube_pod_container_resource_limits{namespace=~"$namespace", resource="memory"})', '{{namespace}}')],
      {
        stack: true,
        unit: 'bytes',
        description: 'Sum of container memory limits per namespace. On KSM 2.9+ may be kube_pod_container_resource_limits_memory_bytes.',
      }
    ),
    ts(
      'Allocatable CPU by Node (cores)',
      [T('kube_node_status_allocatable{resource="cpu", node=~"$node"}', '{{node}}')],
      { description: 'CPU cores schedulable on each node (capacity minus kube/system reserved).' }
    ),
    ts(
      'Allocatable Memory by Node',
      [T('kube_node_status_allocatable{resource="memory", node=~"$node"}', '{{node}}')],
      { unit: 'bytes', description: 'Memory schedulable on each node.' }
    ),

    row('Control Plane (optional – kube-prometheus-stack)'),

    ts(
      'API Server Request Rate by Verb',
      [T('sum by (verb) (rate(apiserver_request_total[$__rate_interval]))', '{{verb}}')],
      { unit: 'reqps', description: 'kube-apiserver requests per second by HTTP verb. Requires apiserver scrape job.' }
    ),
    ts(
      'API Server 5xx Rate by Resource',
      [T('sum by (resource) (rate(apiserver_request_total{code=~"5.."}[$__rate_interval]))', '{{resource}}')],
      { unit: 'reqps', description: 'Server-side errors returned by the API server.' }
    ),
    ts(
      'API Server Request Latency p99',
      [T('histogram_quantile(0.99, sum by (le, verb) (rate(apiserver_request_duration_seconds_bucket{verb!~"WATCH|CONNECT"}[$__rate_interval])))', '{{verb}} p99')],
      { unit: 's', description: '99th percentile API server response time, WATCH/CONNECT excluded.' }
    ),
    ts(
      'Etcd Fsync & Backend Commit p99',
      [
        T('histogram_quantile(0.99, sum by (le) (rate(etcd_disk_wal_fsync_duration_seconds_bucket[$__rate_interval])))', 'wal fsync p99'),
        T('histogram_quantile(0.99, sum by (le) (rate(etcd_disk_backend_commit_duration_seconds_bucket[$__rate_interval])))', 'backend commit p99'),
      ],
      { unit: 's', description: 'Etcd disk latency. Fsync p99 above ~100ms usually means slow storage.' }
    ),
    ts(
      'Scheduler Pending Pods',
      [T('sum by (queue) (scheduler_pending_pods)', '{{queue}}')],
      { description: 'kube-scheduler pending queues (active, backoff, unschedulable).' }
    ),
    ts(
      'Etcd DB Size',
      [T('etcd_mvcc_db_total_size_in_bytes', '{{instance}}')],
      { unit: 'bytes', description: 'Etcd MVCC database size per member. Default quota is 2GB.' }
    ),
  ],
};
