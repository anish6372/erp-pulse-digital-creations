const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let s;
before(async () => {
  process.env.AI_MODEL = 'test-model';
  process.env.AI_PRICES = '{"test-model":{"input":1,"output":2}}'; // fake test prices
  s = await startServer({ ai: true });
});
after(async () => { await s.stop(); });

test('successful and invalid AI attempts are recorded', async () => {
  const { callJson } = require('../src/utils/llm');
  const { db } = require('../src/db');
  const input = { feature: 'metrics_test', system: 'test', user: 'private-prompt-text', validate: (o) => o };

  await callJson(input);
  s.mock.state.mode = 'garbage';
  await assert.rejects(callJson(input));

  const rows = db.prepare('SELECT * FROM ai_usage ORDER BY id').all();
  assert.deepEqual(rows.map((r) => r.status), ['ok', 'invalid_response', 'invalid_response', 'invalid_response']);
  assert.ok(rows.every((r) => r.latency_ms >= 0));
  assert.ok(Math.abs(rows[0].cost_usd - 0.000166) < 1e-9); // 100 input + 33 output tokens

  const res = await s.call('GET', '/metrics', { raw: true });
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.match(text, /ai_requests_total\{[^}]*status="invalid_response"[^}]*\} 3/);
  assert.match(text, /ai_cost_usd_total/);
  assert.ok(!text.includes('private-prompt-text'));
});