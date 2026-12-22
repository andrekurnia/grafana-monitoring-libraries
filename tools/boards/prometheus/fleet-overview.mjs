import { T, INSTANT, row, ts, stat, bar, qvar } from '../../lib.mjs';

const J = 'job=~"$job", instance=~"$instance"';

export default {
  group: 'prometheus',
  slug: 'fleet-overview',
  uid: 'reusable-fleet-overview',
  title: 'Fleet Overview (Golden Signals)',
  description:
    'Single pane of glass for the whole Prometheus fleet: scrape health, host CPU/memory, top pods and capacity totals. Works for any exporter mix; scoped by the Job and Instance dropdowns.',
  tags: ['prometheus', 'reusable', 'overview', 'fleet'],
  refresh: '30s',
  time: { from: 'now-6h', to: 'now' },
  variables: [
    qvar('job', 'Job', 'label_values(up, job)'),
    qvar('instance', 'Instance', 'label_values(up{job=~"$job"}, instance)'),
  ],
  panels: [
    row('Fleet Health'),

    stat('Targets Up', [T(`sum(up{${J}})`)], {
      w: 4,
      h: 4,
      thresholds: [{ color: 'red', value: null }, { color: 'green', value: 1 }],
      description: 'Number of selected Prometheus targets currently scraped successfully (up == 1).',
    }),
    stat('Targets Down', [T(`sum(up{${J}} == 0)`)], {
      w: 4,
      h: 4,
      thresholds: [{ color: 'green', value: null }, { color: 'red', value: 1 }],
      description: 'Selected targets failing to scrape (up == 0). Anything above 0 needs attention.',
    }),
    stat('Target Availability', [T(`100 * avg(up{${J}})`)], {
      w: 4,
      h: 4,
      unit: 'percent',
      thresholds: [{ color: 'red', value: null }, { color: 'yellow', value: 99 }, { color: 'green', value: 99.9 }],
      description: 'Percentage of selected targets that are up.',
    }),
    stat('Hosts Reporting', [T('count(node_uname_info{instance=~"$instance"})')], {
      w: 4,
      h: 4,
      description: 'Linux hosts exposing node_uname_info (node_exporter).',
    }),
    stat('Running Containers', [T('count(container_memory_working_set_bytes{container!="", image!=""})')], {
      w: 4,
      h: 4,
      description: 'Containers currently reporting cAdvisor metrics.',
    }),
    stat('K8s Nodes Ready', [T('sum(kube_node_status_condition{condition="Ready", status="true"})')], {
      w: 4,
      h: 4,
      thresholds: [{ color: 'red', value: null }, { color: 'green', value: 1 }],
      description: 'Kubernetes nodes with Ready=True (requires kube-state-metrics).',
    }),

    row('Fleet Usage'),

    ts(
      'CPU Busy % by Host',
      [
        T(`100 - (avg by (instance) (rate(node_cpu_seconds_total{${J}, mode="idle"}[$__rate_interval])) * 100)`, '{{instance}}'),
        T(`100 - (avg (rate(node_cpu_seconds_total{${J}, mode="idle"}[$__rate_interval])) * 100)`, 'fleet average'),
      ],
      {
        unit: 'percent',
        min: 0,
        max: 100,
        description: '1 - idle fraction, per host plus the fleet-wide average across all selected hosts.',
      }
    ),
    ts(
      'Memory Used % by Host',
      [T(`100 * (1 - sum by (instance) (node_memory_MemAvailable_bytes{${J}}) / sum by (instance) (node_memory_MemTotal_bytes{${J}}))`, '{{instance}}')],
      {
        unit: 'percent',
        min: 0,
        max: 100,
        description: 'Used % = 1 - MemAvailable / MemTotal, computed per instance.',
      }
    ),
    bar(
      'Top 10 Hosts by CPU Busy %',
      [INSTANT(`topk(10, 100 - (avg by (instance) (rate(node_cpu_seconds_total{${J}, mode="idle"}[$__rate_interval])) * 100))`, '{{instance}}')],
      {
        w: 8,
        h: 8,
        unit: 'percent',
        min: 0,
        max: 100,
        thresholds: [{ color: 'green', value: null }, { color: 'yellow', value: 70 }, { color: 'red', value: 90 }],
        description: 'Instant snapshot of the 10 busiest hosts.',
      }
    ),
    bar(
      'Top 10 Pods by CPU (cores)',
      [INSTANT('topk(10, sum by (namespace, pod) (rate(container_cpu_usage_seconds_total{container!="", image!=""}[$__rate_interval])))', '{{namespace}}/{{pod}}')],
      {
        w: 8,
        h: 8,
        unit: 'short',
        decimals: 3,
        thresholds: [{ color: 'green', value: null }],
        description: 'Instant snapshot of the 10 pods consuming the most CPU cores (cAdvisor).',
      }
    ),
    bar(
      'Top 10 Pods by Memory (working set)',
      [INSTANT('topk(10, sum by (namespace, pod) (container_memory_working_set_bytes{container!="", image!=""}))', '{{namespace}}/{{pod}}')],
      {
        w: 8,
        h: 8,
        unit: 'bytes',
        thresholds: [{ color: 'green', value: null }],
        description: 'Instant snapshot of the 10 pods with the largest working set.',
      }
    ),

    row('Scrape Health'),

    ts(
      'Targets Up / Down by Job',
      [
        T(`sum by (job) (up{${J}})`, '{{job}} up'),
        T(`sum by (job) (up{${J}} == 0)`, '{{job}} down'),
      ],
      { description: 'Per-job breakdown of healthy vs failing scrape targets.' }
    ),
    ts(
      'Scrape Duration p95 (s) by Job',
      [T(`histogram_quantile(0.95, sum by (le, job) (rate(scrape_duration_seconds_bucket{${J}}[$__rate_interval])))`, '{{job}} p95')],
      {
        unit: 's',
        description: '95th percentile scrape duration per job. Rising values mean slow exporters or timeouts.',
      }
    ),
    ts(
      'Samples Scraped per Second by Job',
      [T(`sum by (job) (rate(scrape_samples_scraped{${J}}[$__rate_interval]))`, '{{job}}')],
      {
        w: 8,
        h: 8,
        description: 'Ingestion rate (samples/s) contributed by each job.',
      }
    ),
    ts(
      'Active Series per Job',
      [T(`sum by (job) (scrape_samples_scraped{${J}})`, '{{job}}')],
      {
        w: 8,
        h: 8,
        description: 'Number of series currently scraped per job.',
      }
    ),
    ts(
      'Targets Scraped per Job',
      [T(`count by (job) (up{${J}})`, '{{job}}')],
      {
        w: 8,
        h: 8,
        description: 'How many targets each job currently scrapes.',
      }
    ),

    row('Capacity Totals'),

    stat('CPU Cores (fleet)', [T(`sum(count by (instance, cpu) (node_cpu_seconds_total{${J}}))`)], {
      w: 6,
      h: 4,
      description: 'Total logical CPU cores across selected hosts.',
    }),
    stat('Memory (fleet)', [T(`sum(node_memory_MemTotal_bytes{${J}})`)], {
      w: 6,
      h: 4,
      unit: 'bytes',
      description: 'Total RAM across selected hosts.',
    }),
    stat('Root Disk (fleet)', [T(`sum(node_filesystem_size_bytes{${J}, mountpoint="/", fstype!~"tmpfs|overlay|squashfs|ramfs"})`)], {
      w: 6,
      h: 4,
      unit: 'bytes',
      description: 'Total size of the root ("/") filesystem across selected hosts.',
    }),
    stat('K8s Pods Running', [T('sum(kube_pod_status_phase{phase="Running"})')], {
      w: 6,
      h: 4,
      description: 'Pods currently in Running phase cluster-wide (kube-state-metrics).',
    }),
  ],
};
