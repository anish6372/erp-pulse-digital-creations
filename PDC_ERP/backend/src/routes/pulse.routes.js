// Pulse AI: the business-development control room on top of the Client Hunter leads.
// Recycle bin, a global outreach pause, correction tickets with evidence, daily/weekly
// reports, reply handling, website research with sources, and learning rules that a
// person must approve before the AI uses them. Same access as Client Hunter (Admin + Sales);
// the switches that change behaviour for everyone (pause, rules, permanent delete) are Admin only.
const express = require('express');
const { db, getSetting, setSetting } = require('../db');
const { now, today } = require('../utils/datetime');
const { audit } = require('../utils/audit');
const { requireAdmin, requireAdminOrDept } = require('../middleware/auth');
const { analyzeWebsite } = require('../utils/websiteSignals');
const { invalidate } = require('../utils/cache');

const router = express.Router();
const requireAccess = requireAdminOrDept('Sales');
const normalize = (v) => String(v || '').trim().toLowerCase();
const text = (v, max = 2000) => String(v ?? '').trim().slice(0, max);

// ---------- global outreach pause ----------

function outreachPaused() {
  return getSetting('outreach_paused', 'off') === 'on';
}

router.get('/pulse/overview', requireAccess, (req, res) => {
  const count = (sql) => db.prepare(sql).get().c;
  res.json({
    paused: outreachPaused(),
    pause_reason: getSetting('outreach_pause_reason', ''),
    paused_at: getSetting('outreach_paused_at', ''),
    counts: {
      bin: count('SELECT COUNT(*) c FROM pulse_bin'),
      corrections: count("SELECT COUNT(*) c FROM pulse_corrections WHERE status='pending'"),
      replies: count('SELECT COUNT(*) c FROM pulse_replies WHERE needs_human=1 AND handled_at IS NULL'),
      rules: count("SELECT COUNT(*) c FROM pulse_rules WHERE status='pending'"),
    },
  });
});

router.put('/pulse/pause', requireAdmin, (req, res) => {
  const paused = !!req.body?.paused;
  const reason = text(req.body?.reason, 300);
  if (paused && !reason) return res.status(400).json({ error: 'Say why outreach is paused' });
  setSetting('outreach_paused', paused ? 'on' : 'off');
  setSetting('outreach_pause_reason', paused ? reason : '');
  setSetting('outreach_paused_at', paused ? now() : '');
  audit(req.user, 'UPDATE', 'outreach_pause', null, paused ? `Paused: ${reason}` : 'Resumed');
  res.json({ ok: true, paused });
});

// ---------- recycle bin ----------
// Deleting a lead moves the whole row (and its messages) here; restore puts it back with the same id.

function binLead(id, user, reason) {
  const lead = db.prepare('SELECT * FROM hunter_leads WHERE id=?').get(id);
  if (!lead) return null;
  const touches = db.prepare('SELECT * FROM hunter_touches WHERE lead_id=?').all(id);
  const notes = db.prepare('SELECT id FROM hunter_notes WHERE lead_id=?').all(id).map((n) => n.id);
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO pulse_bin(lead_id,name,snapshot,reason,deleted_by,deleted_at) VALUES(?,?,?,?,?,?)').run(
      id, lead.name, JSON.stringify({ lead, touches, notes }), text(reason, 300), user.id, now());
    db.prepare('DELETE FROM hunter_leads WHERE id=?').run(id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  audit(user, 'DELETE', 'hunter_lead', id, `${lead.name} (moved to recycle bin)`);
  return lead;
}

function insertRow(table, row) {
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO ${table}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c]));
}

router.get('/pulse/bin', requireAccess, (req, res) => {
  const rows = db.prepare('SELECT b.id,b.lead_id,b.name,b.reason,b.deleted_at,u.name deleted_by_name FROM pulse_bin b LEFT JOIN users u ON u.id=b.deleted_by ORDER BY b.deleted_at DESC').all();
  res.json({ rows });
});

router.post('/pulse/bin/:id/restore', requireAccess, async (req, res) => {
  const item = db.prepare('SELECT * FROM pulse_bin WHERE id=?').get(Number(req.params.id));
  if (!item) return res.status(404).json({ error: 'Not found' });
  const { lead, touches = [], notes = [] } = JSON.parse(item.snapshot);
  if (db.prepare('SELECT 1 FROM hunter_leads WHERE id=?').get(lead.id)) return res.status(409).json({ error: 'A lead with this id already exists' });
  db.exec('BEGIN');
  try {
    insertRow('hunter_leads', lead);
    for (const t of touches) insertRow('hunter_touches', t);
    for (const n of notes) db.prepare('UPDATE hunter_notes SET lead_id=? WHERE id=? AND lead_id IS NULL').run(lead.id, n);
    db.prepare('DELETE FROM pulse_bin WHERE id=?').run(item.id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: 'Could not restore this lead: ' + e.message });
  }
  audit(req.user, 'UPDATE', 'hunter_lead', lead.id, `${lead.name} restored from recycle bin`);
  await invalidate('hunter:');
  res.json({ ok: true, lead_id: lead.id });
});

router.delete('/pulse/bin/:id', requireAdmin, (req, res) => {
  const item = db.prepare('SELECT * FROM pulse_bin WHERE id=?').get(Number(req.params.id));
  if (!item) return res.status(404).json({ error: 'Not found' });
  db.prepare('DELETE FROM pulse_bin WHERE id=?').run(item.id);
  audit(req.user, 'DELETE', 'hunter_lead', item.lead_id, `${item.name} deleted permanently`);
  res.json({ ok: true });
});

// ---------- correction tickets ----------

const FIELDS = ['name', 'city', 'website', 'instagram', 'linkedin', 'email', 'phone', 'contact_name', 'contact_role', 'niche', 'current_agency', 'services_needed', 'notes'];

router.get('/pulse/corrections', requireAccess, (req, res) => {
  const rows = db
    .prepare(
      `SELECT c.*, l.name lead_name, r.name requested_by_name, v.name reviewed_by_name FROM pulse_corrections c
       LEFT JOIN hunter_leads l ON l.id=c.lead_id LEFT JOIN users r ON r.id=c.requested_by LEFT JOIN users v ON v.id=c.reviewed_by
       ORDER BY (c.status='pending') DESC, c.created_at DESC`
    )
    .all();
  res.json({ rows, fields: FIELDS });
});

router.post('/pulse/corrections', requireAccess, (req, res) => {
  const b = req.body || {};
  const lead = db.prepare('SELECT * FROM hunter_leads WHERE id=?').get(Number(b.lead_id));
  if (!lead) return res.status(400).json({ error: 'Choose a lead' });
  if (!FIELDS.includes(b.field)) return res.status(400).json({ error: 'Choose which field is wrong' });
  const evidence = text(b.evidence, 1000);
  if (!evidence) return res.status(400).json({ error: 'Add the evidence (a link or where you saw it)' });
  const newValue = text(b.new_value, 1000);
  const oldValue = String(lead[b.field] ?? '');
  if (newValue === oldValue) return res.status(400).json({ error: 'The new value is the same as the current one' });
  const r = db.prepare('INSERT INTO pulse_corrections(lead_id,field,old_value,new_value,evidence,requested_by,created_at) VALUES(?,?,?,?,?,?,?)').run(
    lead.id, b.field, oldValue, newValue, evidence, req.user.id, now());
  audit(req.user, 'CREATE', 'pulse_correction', r.lastInsertRowid, `${lead.name}: ${b.field}`);
  res.json({ ok: true, id: r.lastInsertRowid });
});

router.put('/pulse/corrections/:id/:decision', requireAccess, async (req, res) => {
  const c = db.prepare('SELECT * FROM pulse_corrections WHERE id=?').get(Number(req.params.id));
  if (!c) return res.status(404).json({ error: 'Not found' });
  if (c.status !== 'pending') return res.status(409).json({ error: 'This ticket is already closed' });
  const decision = req.params.decision;
  if (!['approve', 'reject'].includes(decision)) return res.status(400).json({ error: 'Approve or reject' });
  if (c.requested_by === req.user.id && req.user.role !== 'Admin') return res.status(403).json({ error: 'Someone else must review your own ticket' });
  const note = text(req.body?.note, 300);
  if (decision === 'approve') {
    const lead = db.prepare('SELECT * FROM hunter_leads WHERE id=?').get(c.lead_id);
    if (!lead) return res.status(409).json({ error: 'That lead no longer exists' });
    if (String(lead[c.field] ?? '') !== c.old_value) return res.status(409).json({ error: 'This field changed since the ticket was raised. Reject it and raise a new one.' });
    db.prepare(`UPDATE hunter_leads SET ${c.field}=?, updated_at=?, updated_by=? WHERE id=?`).run(c.new_value, now(), req.user.id, c.lead_id);
    await invalidate('hunter:');
  }
  db.prepare('UPDATE pulse_corrections SET status=?, reviewed_by=?, reviewed_at=?, review_note=? WHERE id=?').run(
    decision === 'approve' ? 'approved' : 'rejected', req.user.id, now(), note, c.id);
  audit(req.user, 'UPDATE', 'pulse_correction', c.id, `${decision}d: ${c.field} "${c.old_value}" -> "${c.new_value}"`);
  res.json({ ok: true });
});

// ---------- reply handling ----------
// Rules, not AI: clear words decide the category; anything else goes to a person.
// Any reply stops the follow-ups still waiting for that lead.

const REPLY_RULES = [
  { category: 'stop', re: /\b(stop|unsubscribe|remove me|do not (contact|message|email)|don'?t (contact|message|email)|not interested)\b/i },
  { category: 'auto_reply', re: /\b(out of (the )?office|auto(matic)?[- ]?reply|on leave until|away until)\b/i },
  { category: 'interested', re: /\b(interested|let'?s talk|call me|sounds good|send (me )?(details|pricing|a quote)|book a (call|meeting)|yes please|how much)\b/i },
  { category: 'later', re: /\b(later|next (month|quarter|year)|not now|not right now|busy right now|after (diwali|the holidays))\b/i },
];

function classifyReply(body) {
  for (const r of REPLY_RULES) if (r.re.test(body)) return r.category;
  return 'other';
}

router.get('/pulse/replies', requireAccess, (req, res) => {
  const rows = db
    .prepare(
      `SELECT r.*, l.name lead_name, u.name logged_by_name, h.name handled_by_name FROM pulse_replies r
       LEFT JOIN hunter_leads l ON l.id=r.lead_id LEFT JOIN users u ON u.id=r.logged_by LEFT JOIN users h ON h.id=r.handled_by
       ORDER BY (r.needs_human=1 AND r.handled_at IS NULL) DESC, r.created_at DESC LIMIT 300`
    )
    .all();
  res.json({ rows });
});

router.post('/pulse/replies', requireAccess, async (req, res) => {
  const b = req.body || {};
  const lead = db.prepare('SELECT * FROM hunter_leads WHERE id=?').get(Number(b.lead_id));
  if (!lead) return res.status(400).json({ error: 'Choose a lead' });
  const body = text(b.body, 4000);
  if (!body) return res.status(400).json({ error: 'Paste the reply' });
  const channel = ['email', 'whatsapp', 'instagram', 'call', 'linkedin'].includes(b.channel) ? b.channel : 'email';
  const category = classifyReply(body);
  const needsHuman = category === 'interested' || category === 'other' ? 1 : 0;
  const ts = now();

  // Stop every follow-up that has not gone out yet.
  const stopped = db.prepare("UPDATE hunter_touches SET status='rejected', outcome_note='Stopped: the lead replied' WHERE lead_id=? AND sent_at IS NULL AND status IN ('draft','approved')").run(lead.id).changes;

  if (category === 'stop') {
    for (const [type, value] of [['email', lead.email], ['phone', lead.phone], ['instagram', lead.instagram]]) {
      if (!normalize(value)) continue;
      try {
        db.prepare('INSERT INTO do_not_contact(type,value,reason,added_by,created_at) VALUES(?,?,?,?,?)').run(type, normalize(value), 'Asked to stop (Pulse AI reply)', req.user.id, ts);
      } catch (e) {
        /* already on the list */
      }
    }
    db.prepare("UPDATE hunter_leads SET status='disqualified', updated_at=?, updated_by=? WHERE id=?").run(ts, req.user.id, lead.id);
  } else if (category === 'interested' || category === 'other' || category === 'later') {
    db.prepare("UPDATE hunter_leads SET status='replied', updated_at=?, updated_by=? WHERE id=?").run(ts, req.user.id, lead.id);
  }

  const r = db.prepare('INSERT INTO pulse_replies(lead_id,channel,body,category,needs_human,stopped_followups,logged_by,created_at) VALUES(?,?,?,?,?,?,?,?)').run(
    lead.id, channel, body, category, needsHuman, stopped, req.user.id, ts);
  audit(req.user, 'CREATE', 'pulse_reply', r.lastInsertRowid, `${lead.name}: ${category}`);
  await invalidate('hunter:');
  res.json({ ok: true, id: r.lastInsertRowid, category, needs_human: !!needsHuman, stopped_followups: stopped });
});

router.put('/pulse/replies/:id/handled', requireAccess, (req, res) => {
  const r = db.prepare('SELECT * FROM pulse_replies WHERE id=?').get(Number(req.params.id));
  if (!r) return res.status(404).json({ error: 'Not found' });
  db.prepare('UPDATE pulse_replies SET handled_by=?, handled_at=? WHERE id=?').run(req.user.id, now(), r.id);
  audit(req.user, 'UPDATE', 'pulse_reply', r.id, 'Handled');
  res.json({ ok: true });
});

// ---------- research with sources ----------
// Reads the lead's own public website only. Every fact keeps the page it came from;
// whatever the page does not show is saved as NOT FOUND, never guessed.

const NOT_FOUND = 'NOT FOUND';

function factsFrom(site) {
  const src = site.final_url || '';
  if (!site.reachable) return [{ fact: 'Website', value: NOT_FOUND, source: site.note || '' }];
  const yes = (v, label) => (v ? label : NOT_FOUND);
  return [
    { fact: 'Website title', value: site.title || NOT_FOUND, source: src },
    { fact: 'Instagram', value: site.instagram_handle || NOT_FOUND, source: src },
    { fact: 'Facebook link', value: yes(site.links_facebook, 'Linked on site'), source: src },
    { fact: 'WhatsApp link', value: yes(site.links_whatsapp, 'Linked on site'), source: src },
    { fact: 'Contact details', value: yes(site.has_contact_info, 'Phone or email on site'), source: src },
    { fact: 'Online ordering', value: yes(site.mentions_online_ordering, 'Mentioned on site'), source: src },
    { fact: 'Blog', value: yes(site.has_blog, 'Has a blog'), source: src },
    { fact: 'HTTPS', value: site.is_https ? 'Yes' : 'No', source: src },
    { fact: 'Mobile friendly tag', value: site.has_mobile_viewport_tag ? 'Yes' : 'No', source: src },
  ];
}

router.get('/pulse/research/:leadId', requireAccess, (req, res) => {
  const rows = db.prepare('SELECT r.*, u.name checked_by_name FROM pulse_research r LEFT JOIN users u ON u.id=r.checked_by WHERE r.lead_id=? ORDER BY r.id').all(Number(req.params.leadId));
  res.json({ rows });
});

router.post('/pulse/research/:leadId', requireAccess, async (req, res) => {
  const lead = db.prepare('SELECT * FROM hunter_leads WHERE id=?').get(Number(req.params.leadId));
  if (!lead) return res.status(404).json({ error: 'Not found' });
  const facts = lead.website ? factsFrom(await analyzeWebsite(lead.website)) : [{ fact: 'Website', value: NOT_FOUND, source: 'No website saved for this lead' }];
  const ts = now();
  db.prepare('DELETE FROM pulse_research WHERE lead_id=?').run(lead.id);
  for (const f of facts) db.prepare('INSERT INTO pulse_research(lead_id,fact,value,source,checked_by,checked_at) VALUES(?,?,?,?,?,?)').run(lead.id, f.fact, f.value, f.source, req.user.id, ts);
  audit(req.user, 'UPDATE', 'pulse_research', lead.id, `${lead.name}: website checked`);
  res.json({ ok: true, rows: facts });
});

// ---------- learning rules ----------

router.get('/pulse/rules', requireAccess, (req, res) => {
  const rows = db.prepare('SELECT r.*, s.name suggested_by_name, v.name reviewed_by_name FROM pulse_rules r LEFT JOIN users s ON s.id=r.suggested_by LEFT JOIN users v ON v.id=r.reviewed_by ORDER BY (r.status=\'pending\') DESC, r.created_at DESC').all();
  res.json({ rows });
});

router.post('/pulse/rules', requireAccess, (req, res) => {
  const rule = text(req.body?.rule, 300);
  if (rule.length < 5) return res.status(400).json({ error: 'Write the rule in a sentence' });
  const r = db.prepare('INSERT INTO pulse_rules(rule,suggested_by,created_at) VALUES(?,?,?)').run(rule, req.user.id, now());
  audit(req.user, 'CREATE', 'pulse_rule', r.lastInsertRowid, rule);
  res.json({ ok: true, id: r.lastInsertRowid });
});

router.put('/pulse/rules/:id/:decision', requireAdmin, (req, res) => {
  const r = db.prepare('SELECT * FROM pulse_rules WHERE id=?').get(Number(req.params.id));
  if (!r) return res.status(404).json({ error: 'Not found' });
  const status = { approve: 'approved', reject: 'rejected', retire: 'retired' }[req.params.decision];
  if (!status) return res.status(400).json({ error: 'Approve, reject or retire' });
  db.prepare('UPDATE pulse_rules SET status=?, reviewed_by=?, reviewed_at=? WHERE id=?').run(status, req.user.id, now(), r.id);
  audit(req.user, 'UPDATE', 'pulse_rule', r.id, `${status}: ${r.rule}`);
  res.json({ ok: true });
});

// Approved rules, for the AI drafting prompt.
function approvedRules() {
  return db.prepare("SELECT rule FROM pulse_rules WHERE status='approved' ORDER BY id LIMIT 30").all().map((r) => r.rule);
}

// ---------- daily / weekly report ----------

function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

router.get('/pulse/report', requireAccess, (req, res) => {
  const period = req.query.period === 'weekly' ? 'weekly' : 'daily';
  const end = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : today();
  const start = period === 'weekly' ? addDays(end, -6) : end;
  // Timestamps are stored in UTC (ISO); the days are office days in India, so turn the IST day edges into UTC.
  const istEdge = (d) => new Date(d + 'T00:00:00+05:30').toISOString();
  const from = istEdge(start);
  const to = istEdge(addDays(end, 1));
  const c = (sql, ...a) => db.prepare(sql).get(...a).c;
  const range = [from, to];
  const replies = db.prepare(`SELECT category, COUNT(*) c FROM pulse_replies WHERE created_at >= ? AND created_at < ? GROUP BY category`).all(...range);
  const byPerson = db
    .prepare(
      `SELECT u.name, COUNT(*) sent FROM hunter_touches t JOIN users u ON u.id=t.sent_by WHERE t.sent_at >= ? AND t.sent_at < ? GROUP BY u.id ORDER BY sent DESC`
    )
    .all(...range);
  const byChannel = db.prepare(`SELECT sent_via channel, COUNT(*) c FROM hunter_touches WHERE sent_at >= ? AND sent_at < ? GROUP BY sent_via`).all(...range);
  res.json({
    period,
    start,
    end,
    paused: outreachPaused(),
    totals: {
      leads_added: c('SELECT COUNT(*) c FROM hunter_leads WHERE created_at >= ? AND created_at < ?', ...range),
      drafts: c('SELECT COUNT(*) c FROM hunter_touches WHERE created_at >= ? AND created_at < ?', ...range),
      approved: c('SELECT COUNT(*) c FROM hunter_touches WHERE approved_at >= ? AND approved_at < ?', ...range),
      sent: c('SELECT COUNT(*) c FROM hunter_touches WHERE sent_at >= ? AND sent_at < ?', ...range),
      replies: replies.reduce((s, r) => s + r.c, 0),
      corrections_raised: c('SELECT COUNT(*) c FROM pulse_corrections WHERE created_at >= ? AND created_at < ?', ...range),
      corrections_closed: c('SELECT COUNT(*) c FROM pulse_corrections WHERE reviewed_at >= ? AND reviewed_at < ?', ...range),
      deleted: c('SELECT COUNT(*) c FROM pulse_bin WHERE deleted_at >= ? AND deleted_at < ?', ...range),
    },
    replies,
    by_person: byPerson,
    by_channel: byChannel,
    waiting: {
      approvals: c("SELECT COUNT(*) c FROM hunter_touches WHERE status='draft'"),
      to_send: c("SELECT COUNT(*) c FROM hunter_touches WHERE status='approved' AND sent_at IS NULL"),
      replies_for_human: c('SELECT COUNT(*) c FROM pulse_replies WHERE needs_human=1 AND handled_at IS NULL'),
      corrections: c("SELECT COUNT(*) c FROM pulse_corrections WHERE status='pending'"),
    },
  });
});

module.exports = { router, outreachPaused, binLead, approvedRules, classifyReply };
