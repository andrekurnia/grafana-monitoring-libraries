import prometheus from './prometheus/index.mjs';
import sql from './sql/index.mjs';
import grafana from './grafana/index.mjs';
import loki from './loki/index.mjs';
import tempo from './tempo/index.mjs';
import elasticsearch from './elasticsearch/index.mjs';
import influxdb from './influxdb/index.mjs';
import cloudwatch from './cloudwatch/index.mjs';
import azureMonitor from './azure-monitor/index.mjs';
import googleCloudMonitoring from './google-cloud-monitoring/index.mjs';

export default [...prometheus, ...sql, ...grafana, ...loki, ...tempo, ...elasticsearch, ...influxdb, ...cloudwatch, ...azureMonitor, ...googleCloudMonitoring];
