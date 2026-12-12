// Daily "has not logged in" emails.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.stop(); });

test('login alert: emails each missing employee, then the admins, once a day', async () => {
  const { db, setSetting } = require('../src/db');
  const { loginAlert } = require('../src/jobs/loginAlert');
  const date = '2030-01-07'; // Monday
  db.prepare("UPDATE users SET joining_date='2025-01-01', email='u'||id||'@test.local'").run();
  const people = db.prepare("SELECT id,name FROM users WHERE role='Employee' AND active=1 ORDER BY name").all();
  const [present, leave, noEmail, ...rest] = people;
  db.prepare("INSERT INTO attendance_days(user_id,date,status) VALUES(?,?,'Present')").run(present.id, date);
  db.prepare("INSERT INTO leave_requests(user_id,leave_date,leave_type,reason,status,requested_at) VALUES(?,?,'Full Day','x','Approved','x')").run(leave.id, date);
  db.prepare("UPDATE users SET email='' WHERE id=?").run(noEmail.id);
  const sent = [];
  const run = (o) => loginAlert({ date, time: '11:30', send: async (m) => sent.push(m), ...o });

  assert.equal(await run({ time: '11:29' }), null); // too early
  assert.equal(await run({ time: '15:00' }), null); // too late to be useful
  assert.equal(await run({ date: '2030-01-06' }), null); // Sunday
  setSetting('holidays', date);
  assert.equal(await run(), null);
  setSetting('holidays', '');
  setSetting('login_alert', 'off');
  assert.equal(await run(), null);
  setSetting('login_alert', 'on');
  assert.equal(sent.length, 0);

  await run({ time: '11:31' });
  assert.deepEqual(sent.slice(0, -1).map((m) => m.to), rest.map((p) => `u${p.id}@test.local`)); // one separate email each
  const admin = sent.at(-1);
  const notIn = admin.text.split('On approved leave:')[0];
  assert.ok(notIn.includes(noEmail.name) && !notIn.includes(`- ${present.name}`) && !notIn.includes(`- ${leave.name}`));
  assert.ok(admin.text.includes(leave.name) && admin.text.includes('except the following'));
  const notes = db.prepare("SELECT recipient_id FROM notifications WHERE type='login_reminder'").all().map((n) => n.recipient_id).sort();
  assert.deepEqual(notes, [noEmail, ...rest].map((p) => p.id).sort());

  const count = sent.length;
  assert.equal(await run({ time: '11:32' }), null); // never twice
  assert.equal(sent.length, count);
});

test('login alert: settings are Admin-only and validated', async () => {
  const admin = await s.admin();
  const put = (token, body) => s.call('PUT', '/api/settings', { token, body });
  assert.equal((await put(admin, { login_alert_time: '12:00', holidays: '2030-01-26,2030-08-15' })).status, 200);
  assert.equal((await put(admin, { login_alert_time: '' })).status, 400);
  assert.equal((await put(admin, { holidays: 'tomorrow' })).status, 400);
  assert.equal((await put(await s.employee(), { login_alert: 'off' })).status, 403);
});
