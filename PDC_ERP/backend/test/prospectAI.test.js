const {test, before, after}= require('node:test');
const assert= require('node:assert/strict');
const { startServer } = require('./helpers');

let s;
before(async () => {s = await startServer({ ai:true});});
after(async () => { await s.stop(); });

test('prospect and hunter calls are logged without contact details', async () => {
  const ai = require('../src/utils/prospectAI');
  const { db } = require('../src/db');

  await ai.generateProspectStrategy({ business_name: 'Test Cafe', signals: {}, userId: null });
  await ai.generateHunterReport({
    business_name: 'Test Cafe',
    channels: {},
    contacts: { email: 'owner@example.com', phone: '9999999999' },
    userId: null,
  });
   const features = db.prepare('SELECT feature FROM ai_usage').all().map((r) => r.feature).sort();
  assert.deepEqual(features, ['hunter_outreach', 'prospect_strategy']);
  const prompt = s.mock.state.requests.at(-1).user;
  assert.ok(!prompt.includes('owner@example.com'));
  assert.ok(!prompt.includes('9999999999'));
});