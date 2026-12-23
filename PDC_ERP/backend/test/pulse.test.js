// Pulse AI: recycle bin, outreach pause, corrections, replies, research, rules, reports.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let s, admin, sales, emp;
before(async () => {
  s = await startServer();
  admin = await s.admin();
  sales = await s.sales();
  emp = await s.employee();
});
after(async () => { await s.stop(); });

function addLead(name, extra = {}) {
  const { db } = require('../src/db');
  const ts = new Date().toISOString();
  return Number(db.prepare("INSERT INTO hunter_leads(name,city,email,phone,website,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").run(name, 'Bhubaneswar', extra.email || '', extra.phone || '', extra.website || '', ts, ts).lastInsertRowid);
}
function addTouch(leadId, status = 'approved') {
  const { db } = require('../src/db');
  return Number(db.prepare("INSERT INTO hunter_touches(lead_id,channel,body,to_value,status,created_at) VALUES(?,'email','Hi',?,?,?)").run(leadId, 'x@cafe.test', status, new Date().toISOString()).lastInsertRowid);
}

test('pulse: only Admin and Sales can open it', async () => {
  assert.equal((await s.call('GET', '/api/pulse/overview', { token: emp })).status, 403);
  assert.equal((await s.call('GET', '/api/pulse/overview', { token: sales })).status, 200);
});

test('pulse: deleting a lead moves it to the bin with its messages, and restore brings it back', async () => {
  const id = addLead('Bin Cafe');
  addTouch(id, 'draft');
  assert.equal((await s.call('DELETE', `/api/hunter/leads/${id}`, { token: sales })).status, 200);
  assert.equal((await s.call('GET', `/api/hunter/leads/${id}`, { token: sales })).status, 404);
  const bin = (await s.call('GET', '/api/pulse/bin', { token: sales })).body.rows;
  const item = bin.find((b) => b.lead_id === id);
  assert.ok(item);
  assert.equal((await s.call('DELETE', `/api/pulse/bin/${item.id}`, { token: sales })).status, 403); // Admin only
  assert.equal((await s.call('POST', `/api/pulse/bin/${item.id}/restore`, { token: sales })).status, 200);
  const back = (await s.call('GET', `/api/hunter/leads/${id}`, { token: sales })).body;
  assert.equal(back.lead.name, 'Bin Cafe');
  assert.equal(back.touches.length, 1);
});

test('pulse: a global pause blocks sending until an Admin resumes', async () => {
  const id = addLead('Pause Cafe', { email: 'pause@cafe.test' });
  const t = addTouch(id);
  assert.equal((await s.call('PUT', '/api/pulse/pause', { token: sales, body: { paused: true, reason: 'x' } })).status, 403);
  assert.equal((await s.call('PUT', '/api/pulse/pause', { token: admin, body: { paused: true } })).status, 400); // needs a reason
  assert.equal((await s.call('PUT', '/api/pulse/pause', { token: admin, body: { paused: true, reason: 'Wrong prices' } })).status, 200);
  assert.equal((await s.call('POST', `/api/hunter/touches/${t}/send`, { token: sales, body: { via: 'whatsapp' } })).status, 423);
  await s.call('PUT', '/api/pulse/pause', { token: admin, body: { paused: false } });
  assert.equal((await s.call('GET', '/api/pulse/overview', { token: sales })).body.paused, false);
});

test('pulse: a correction keeps old and new values, needs evidence, and updates the lead on approval', async () => {
  const id = addLead('Fix Cafe', { phone: '111' });
  assert.equal((await s.call('POST', '/api/pulse/corrections', { token: sales, body: { lead_id: id, field: 'phone', new_value: '222' } })).status, 400);
  assert.equal((await s.call('POST', '/api/pulse/corrections', { token: sales, body: { lead_id: id, field: 'score', new_value: '99', evidence: 'x' } })).status, 400); // not editable
  const r = await s.call('POST', '/api/pulse/corrections', { token: sales, body: { lead_id: id, field: 'phone', new_value: '222', evidence: 'https://maps.example/fix' } });
  assert.equal(r.status, 200);
  assert.equal((await s.call('PUT', `/api/pulse/corrections/${r.body.id}/approve`, { token: sales })).status, 403); // not your own
  assert.equal((await s.call('PUT', `/api/pulse/corrections/${r.body.id}/approve`, { token: admin })).status, 200);
  const row = (await s.call('GET', '/api/pulse/corrections', { token: sales })).body.rows.find((c) => c.id === r.body.id);
  assert.equal(row.old_value, '111');
  assert.equal(row.status, 'approved');
  assert.equal((await s.call('GET', `/api/hunter/leads/${id}`, { token: sales })).body.lead.phone, '222');
});

test('pulse: replies are sorted by rules, stop follow-ups, and "stop" adds to do-not-contact', async () => {
  const { classifyReply } = require('../src/routes/pulse.routes');
  assert.equal(classifyReply('Please unsubscribe me'), 'stop');
  assert.equal(classifyReply('Sounds good, send pricing'), 'interested');
  assert.equal(classifyReply('Maybe next month'), 'later');
  assert.equal(classifyReply('I am out of office until Monday'), 'auto_reply');
  assert.equal(classifyReply('Who is this?'), 'other');

  const id = addLead('Reply Cafe', { email: 'Stop@Cafe.test' });
  addTouch(id, 'approved');
  addTouch(id, 'draft');
  const r = await s.call('POST', '/api/pulse/replies', { token: sales, body: { lead_id: id, body: 'Not interested, do not contact us' } });
  assert.equal(r.body.category, 'stop');
  assert.equal(r.body.stopped_followups, 2);
  const { db } = require('../src/db');
  assert.ok(db.prepare("SELECT 1 FROM do_not_contact WHERE value='stop@cafe.test'").get());
  assert.equal(db.prepare('SELECT status FROM hunter_leads WHERE id=?').get(id).status, 'disqualified');

  const id2 = addLead('Keen Cafe');
  const r2 = await s.call('POST', '/api/pulse/replies', { token: sales, body: { lead_id: id2, body: 'Who is this?' } });
  assert.equal(r2.body.needs_human, true);
  assert.equal((await s.call('PUT', `/api/pulse/replies/${r2.body.id}/handled`, { token: sales })).status, 200);
});

test('pulse: research saves NOT FOUND instead of guessing', async () => {
  const id = addLead('No Site Cafe');
  const r = await s.call('POST', `/api/pulse/research/${id}`, { token: sales });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.rows.map((f) => f.value), ['NOT FOUND']);
  assert.equal((await s.call('GET', `/api/pulse/research/${id}`, { token: sales })).body.rows.length, 1);
});

test('pulse: only approved rules reach the AI prompt', async () => {
  const r = await s.call('POST', '/api/pulse/rules', { token: sales, body: { rule: 'Never promise results in 7 days' } });
  const { approvedRules } = require('../src/routes/pulse.routes');
  assert.deepEqual(approvedRules(), []);
  assert.equal((await s.call('PUT', `/api/pulse/rules/${r.body.id}/approve`, { token: sales })).status, 403);
  await s.call('PUT', `/api/pulse/rules/${r.body.id}/approve`, { token: admin });
  assert.deepEqual(approvedRules(), ['Never promise results in 7 days']);
});

test('pulse: daily and weekly reports count the work', async () => {
  const d = await s.call('GET', '/api/pulse/report?period=daily', { token: sales });
  assert.equal(d.status, 200);
  assert.ok(d.body.totals.replies >= 2);
  assert.ok(d.body.totals.corrections_raised >= 1);
  const w = await s.call('GET', '/api/pulse/report?period=weekly', { token: sales });
  assert.equal(w.body.period, 'weekly');
  assert.notEqual(w.body.start, w.body.end);
});
