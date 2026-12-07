const client = require('prom-client');

const labelNames = ['feature', 'model'];
const requests = new client.Counter({ name: 'ai_requests_total', help: 'AI API attempts, including retries', labelNames: [...labelNames, 'status'] });
const tokens = new client.Counter({ name: 'ai_tokens_total', help: 'AI tokens used', labelNames: [...labelNames, 'type']});
const cost = new client.Counter({ name: 'ai_cost_usd_total', help: 'Estimated AI cost in USD', labelNames });
const latency = new client.Histogram({
    name: 'ai_request_duration_seconds',
    help: 'Duration of each AI API attempt',
    labelNames,
    buckets: [0.5,1,2,5,10,20,30,60,120],

});

function recordAi({ feature, model, status, inputTokens, outputTokens, costUsd, latencyMs }) {
  const labels = { feature, model };
  requests.inc({ ...labels, status });
  tokens.inc({ ...labels, type: 'input' }, inputTokens);
  tokens.inc({ ...labels, type: 'output' }, outputTokens);
  if (costUsd !== null) cost.inc(labels, costUsd);
  latency.observe(labels, latencyMs / 1000);
}

module.exports = { register: client.register, recordAi };