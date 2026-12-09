const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let s;
before(async () => {
  process.env.AI_TIMEOUT_MS = '200';      // the mock "slow" mode waits 1000ms
  process.env.AI_RETRY_BASE_MS = '10';    // keep retries fast in tests
  s = await startServer({ ai: true });
});
after(async () => { await s.stop(); });

test('a hanging AI call times out, is retried, and is recorded as timeout', async () => {
  const { callJson } = require('../src/utils/llm');
  const { db } = require('../src/db');
  s.mock.state.mode = 'slow';

  const started = Date.now();
  await assert.rejects(
    callJson({ feature: 'timeout_test', system: 'test', user: 'x', validate: (o) => o }),
    (e) => e.status === 504
  );
  assert.ok(Date.now() - started < 3000, 'should give up quickly, not hang');

  const rows = db.prepare("SELECT status, cost_usd FROM ai_usage WHERE feature='timeout_test'").all();
  assert.deepEqual(rows.map((r) => r.status), ['timeout', 'timeout', 'timeout']);
  assert.ok(rows.every((r) => r.cost_usd === null));
});