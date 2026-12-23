// Pulse AI: business-development control room on top of the Client Hunter leads.
import { api } from '../lib/api.js';
import { state } from '../lib/state.js';
import { $, esc, toast, kpi, status, confirmDialog, animateCountUps } from '../lib/dom.js';

let tab = 'overview';
let leads = [];
const isAdmin = () => state.me.role === 'Admin';
const page = () => $('page-pulse');
const CATEGORY = { stop: 'Asked to stop', auto_reply: 'Auto-reply', interested: 'Interested', later: 'Later', other: 'Unclear' };

export async function renderPulse() {
  page().innerHTML = `<div class="title"><h1>Pulse AI</h1><p>Control room for business development: pause outreach, fix lead data with evidence, sort replies, research with sources, and approve what the AI learns.</p></div>
  <div id="pulsePause"></div>
  <div class="pnl" style="margin-bottom:14px;flex-wrap:wrap">${[
    ['overview', 'Overview'],
    ['reports', 'Reports'],
    ['replies', 'Replies'],
    ['corrections', 'Corrections'],
    ['research', 'Research'],
    ['rules', 'Learning rules'],
    ['bin', 'Recycle bin'],
  ]
    .map(([id, label]) => `<button class="btn ${tab === id ? '' : 'alt'}" data-ptab="${id}">${label}</button>`)
    .join('')}</div>
  <div id="pulseBody"><div class="empty">Loading…</div></div>`;
  page()
    .querySelectorAll('[data-ptab]')
    .forEach(
      (b) =>
        (b.onclick = () => {
          tab = b.dataset.ptab;
          page()
            .querySelectorAll('[data-ptab]')
            .forEach((x) => x.classList.toggle('alt', x.dataset.ptab !== tab));
          loadTab();
        })
    );
  try {
    leads = (await api('/api/hunter/leads')).rows || [];
  } catch (e) {
    leads = [];
  }
  await loadTab();
}

async function loadTab() {
  const body = $('pulseBody');
  if (!body) return;
  const want = tab;
  try {
    const ov = await api('/api/pulse/overview');
    paintPause(ov);
    const html = await TABS[want](ov);
    if (want !== tab || !$('pulseBody')) return; // the user moved to another tab meanwhile
    body.innerHTML = html;
    BIND[want]?.(body);
    animateCountUps(body);
  } catch (e) {
    body.innerHTML = `<div class="empty">${esc(e.message || 'Could not load')}</div>`;
  }
}

function leadOptions(selected = '') {
  return `<option value="">Choose a lead…</option>${leads
    .map((l) => `<option value="${l.id}" ${String(selected) === String(l.id) ? 'selected' : ''}>${esc(l.name)}${l.city ? ' · ' + esc(l.city) : ''}</option>`)
    .join('')}`;
}

// ---------- pause banner ----------

function paintPause(ov) {
  const box = $('pulsePause');
  if (!box) return;
  box.innerHTML = ov.paused
    ? `<div class="notice warn" style="display:flex;justify-content:space-between;align-items:center;gap:10px"><span><b>Outreach is paused for everyone.</b> ${esc(ov.pause_reason)} <span class="muted">(since ${esc(when(ov.paused_at))})</span></span>${isAdmin() ? '<button class="btn" id="pResume">Resume outreach</button>' : ''}</div>`
    : isAdmin()
      ? `<div class="card" style="display:flex;gap:10px;align-items:end;margin-bottom:14px"><div class="field" style="flex:1;margin:0"><label>Pause all outreach (nothing can be sent until resumed)</label><input id="pPauseReason" placeholder="Reason, e.g. wrong pricing in drafts"></div><button class="btn danger" id="pPause">Pause outreach</button></div>`
      : '';
  if ($('pResume')) $('pResume').onclick = () => setPause(false, '');
  if ($('pPause')) $('pPause').onclick = () => setPause(true, $('pPauseReason').value);
}

async function setPause(paused, reason) {
  try {
    await api('/api/pulse/pause', { method: 'PUT', body: JSON.stringify({ paused, reason }) });
    toast(paused ? 'Outreach paused' : 'Outreach resumed');
    loadTab();
  } catch (e) {
    toast(e.message);
  }
}

// ---------- tabs ----------

const TABS = {
  async overview(ov) {
    const r = await api('/api/pulse/report?period=daily');
    const c = ov.counts;
    return `<div class="grid g4">${kpi('Replies for a person', c.replies, 'interested or unclear')}${kpi('Correction tickets', c.corrections, 'waiting for review')}${kpi(
      'Rules to approve',
      c.rules,
      'Admin decides'
    )}${kpi('In recycle bin', c.bin, 'deleted leads')}</div>
    <div class="card" style="margin-top:14px"><h3>Today</h3>${reportTable(r)}</div>`;
  },

  async reports() {
    return `<div class="card"><div class="sectionHead"><h3>Report</h3><div class="pnl"><select id="pPeriod"><option value="daily">Daily</option><option value="weekly">Weekly (7 days)</option></select><input type="date" id="pDate"><button class="btn" id="pRun">Show</button></div></div><div id="pReport"><div class="empty">Loading…</div></div></div>`;
  },

  async replies() {
    const { rows } = await api('/api/pulse/replies');
    return `<div class="card"><h3>Log a reply</h3><p class="muted">Paste what the prospect wrote. Clear words decide the category; anything unclear goes to a person. Follow-ups not yet sent to that lead are stopped.</p>
      <div class="fgrid"><div class="field"><label>Lead</label><select id="rLead">${leadOptions()}</select></div><div class="field"><label>Channel</label><select id="rChannel"><option>email</option><option>whatsapp</option><option>instagram</option><option>call</option><option>linkedin</option></select></div></div>
      <div class="field"><label>Reply</label><textarea id="rBody" placeholder="Paste the reply here"></textarea></div><button class="btn" id="rSave">Sort reply</button></div>
      <div class="card" style="margin-top:14px"><h3>Replies</h3>${
        rows.length
          ? `<table class="table"><thead><tr><th>When</th><th>Lead</th><th>Category</th><th>Reply</th><th>Follow-ups stopped</th><th></th></tr></thead><tbody>${rows
              .map(
                (r) =>
                  `<tr><td>${esc(r.created_at.slice(0, 10))}</td><td>${esc(r.lead_name || 'Deleted lead')}</td><td>${status(CATEGORY[r.category] || r.category)}</td><td class="wrap">${esc(
                    r.body
                  )}</td><td>${r.stopped_followups}</td><td>${
                    r.needs_human && !r.handled_at
                      ? `<button class="btn" data-handled="${r.id}">Mark handled</button>`
                      : r.handled_at
                        ? `<span class="muted">Handled by ${esc(r.handled_by_name || '')}</span>`
                        : ''
                  }</td></tr>`
              )
              .join('')}</tbody></table>`
          : '<div class="empty">No replies logged yet.</div>'
      }</div>`;
  },

  async corrections() {
    const { rows, fields } = await api('/api/pulse/corrections');
    return `<div class="card"><h3>Raise a correction</h3><p class="muted">Say what is wrong on a lead and how you know. Someone else reviews it; the current value is saved so the change can be traced.</p>
      <div class="fgrid"><div class="field"><label>Lead</label><select id="cLead">${leadOptions()}</select></div><div class="field"><label>Field</label><select id="cField">${fields
        .map((f) => `<option value="${f}">${f.replace(/_/g, ' ')}</option>`)
        .join('')}</select></div></div>
      <div class="field"><label>Current value</label><input id="cOld" disabled></div>
      <div class="field"><label>Correct value</label><input id="cNew"></div>
      <div class="field"><label>Evidence (link or where you saw it)</label><input id="cEvidence" placeholder="https://…"></div><button class="btn" id="cSave">Raise ticket</button></div>
      <div class="card" style="margin-top:14px"><h3>Tickets and history</h3>${
        rows.length
          ? `<table class="table"><thead><tr><th>Raised</th><th>Lead</th><th>Field</th><th>Old</th><th>New</th><th>Evidence</th><th>Status</th><th></th></tr></thead><tbody>${rows
              .map(
                (c) =>
                  `<tr><td>${esc(c.created_at.slice(0, 10))}<div class="muted">${esc(c.requested_by_name || '')}</div></td><td>${esc(c.lead_name || 'Deleted lead')}</td><td>${esc(
                    c.field.replace(/_/g, ' ')
                  )}</td><td class="wrap">${esc(c.old_value || '—')}</td><td class="wrap">${esc(c.new_value || '—')}</td><td class="wrap">${linkify(c.evidence)}</td><td>${status(
                    c.status[0].toUpperCase() + c.status.slice(1)
                  )}${c.reviewed_by_name ? `<div class="muted">${esc(c.reviewed_by_name)}</div>` : ''}</td><td>${
                    c.status === 'pending'
                      ? `<div class="pnl"><button class="btn success" data-capprove="${c.id}">Approve</button><button class="btn danger" data-creject="${c.id}">Reject</button></div>`
                      : ''
                  }</td></tr>`
              )
              .join('')}</tbody></table>`
          : '<div class="empty">No correction tickets yet.</div>'
      }</div>`;
  },

  async research() {
    return `<div class="card"><h3>Research a lead</h3><p class="muted">Reads only the lead's own public website. Every fact shows the page it came from; anything not on the site is saved as NOT FOUND, never guessed.</p>
      <div style="display:flex;gap:10px;align-items:end"><div class="field" style="flex:1;margin:0"><label>Lead</label><select id="sLead">${leadOptions()}</select></div><button class="btn" id="sRun">Check website</button></div>
      <div id="sOut" style="margin-top:14px"></div></div>`;
  },

  async rules() {
    const { rows } = await api('/api/pulse/rules');
    return `<div class="card"><h3>Suggest a rule</h3><p class="muted">A lesson for the AI drafts, e.g. "Never promise results in a fixed number of days". Only rules an Admin approves are used.</p>
      <div style="display:flex;gap:10px;align-items:end"><div class="field" style="flex:1;margin:0"><label>Rule</label><input id="lRule" maxlength="300"></div><button class="btn" id="lSave">Suggest</button></div></div>
      <div class="card" style="margin-top:14px"><h3>Rules</h3>${
        rows.length
          ? `<table class="table"><thead><tr><th>Rule</th><th>Suggested by</th><th>Status</th><th></th></tr></thead><tbody>${rows
              .map(
                (r) =>
                  `<tr><td class="wrap">${esc(r.rule)}</td><td>${esc(r.suggested_by_name || '')}</td><td>${status(r.status[0].toUpperCase() + r.status.slice(1))}</td><td>${
                    !isAdmin()
                      ? ''
                      : r.status === 'pending'
                        ? `<div class="pnl"><button class="btn success" data-rule="${r.id}" data-d="approve">Approve</button><button class="btn danger" data-rule="${r.id}" data-d="reject">Reject</button></div>`
                        : r.status === 'approved'
                          ? `<button class="btn alt" data-rule="${r.id}" data-d="retire">Stop using</button>`
                          : ''
                  }</td></tr>`
              )
              .join('')}</tbody></table>`
          : '<div class="empty">No rules yet.</div>'
      }</div>`;
  },

  async bin() {
    const { rows } = await api('/api/pulse/bin');
    return `<div class="card"><h3>Recycle bin</h3><p class="muted">Leads deleted from Client Hunter wait here with their messages. Restore puts them back as they were.${isAdmin() ? ' Only an Admin can delete for good.' : ''}</p>${
      rows.length
        ? `<table class="table"><thead><tr><th>Lead</th><th>Deleted</th><th>By</th><th>Reason</th><th></th></tr></thead><tbody>${rows
            .map(
              (b) =>
                `<tr><td>${esc(b.name)}</td><td>${esc(b.deleted_at.slice(0, 10))}</td><td>${esc(b.deleted_by_name || '')}</td><td class="wrap">${esc(b.reason || '—')}</td><td><div class="pnl"><button class="btn" data-restore="${
                  b.id
                }">Restore</button>${isAdmin() ? `<button class="btn danger" data-purge="${b.id}" data-name="${esc(b.name)}">Delete for good</button>` : ''}</div></td></tr>`
            )
            .join('')}</tbody></table>`
        : '<div class="empty">The recycle bin is empty.</div>'
    }</div>`;
  },
};

// Stored times are UTC; show them in the viewer's local time.
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');

function linkify(v) {
  const s = String(v || '');
  return /^https?:\/\/\S+$/.test(s) ? `<a href="${esc(s)}" target="_blank" rel="noopener noreferrer">${esc(s)}</a>` : esc(s);
}

function reportTable(r) {
  const t = r.totals;
  const w = r.waiting;
  const line = (label, v) => `<tr><td>${label}</td><td><b>${v}</b></td></tr>`;
  return `<p class="muted">${esc(r.start)}${r.start !== r.end ? ' to ' + esc(r.end) : ''}${r.paused ? ' · outreach is paused' : ''}</p>
    <div class="fgrid" style="align-items:start"><table class="table"><thead><tr><th>Done</th><th></th></tr></thead><tbody>${line('Leads added', t.leads_added)}${line('Messages drafted', t.drafts)}${line(
      'Messages approved',
      t.approved
    )}${line('Messages sent', t.sent)}${line('Replies', t.replies)}${line('Corrections raised / closed', `${t.corrections_raised} / ${t.corrections_closed}`)}${line(
      'Leads deleted',
      t.deleted
    )}</tbody></table>
    <table class="table"><thead><tr><th>Waiting now</th><th></th></tr></thead><tbody>${line('Drafts to approve', w.approvals)}${line('Approved, not sent', w.to_send)}${line(
      'Replies for a person',
      w.replies_for_human
    )}${line('Correction tickets', w.corrections)}</tbody></table></div>
    ${
      r.replies.length
        ? `<h4>Replies by category</h4><p>${r.replies.map((x) => `${esc(CATEGORY[x.category] || x.category)}: <b>${x.c}</b>`).join(' · ')}</p>`
        : ''
    }
    ${r.by_person.length ? `<h4>Sent by</h4><p>${r.by_person.map((x) => `${esc(x.name)}: <b>${x.sent}</b>`).join(' · ')}</p>` : ''}
    ${r.by_channel.length ? `<h4>Sent via</h4><p>${r.by_channel.map((x) => `${esc(x.channel || 'unknown')}: <b>${x.c}</b>`).join(' · ')}</p>` : ''}`;
}

async function act(fn, ok) {
  try {
    const out = await fn();
    if (ok) toast(typeof ok === 'function' ? ok(out) : ok);
    await loadTab();
  } catch (e) {
    toast(e.message || 'Something went wrong');
  }
}

const post = (url, body, method = 'POST') => api(url, { method, body: JSON.stringify(body || {}) });

const BIND = {
  reports(body) {
    const run = async () => {
      const out = $('pReport');
      try {
        const r = await api(`/api/pulse/report?period=${$('pPeriod').value}${$('pDate').value ? '&date=' + $('pDate').value : ''}`);
        out.innerHTML = reportTable(r);
      } catch (e) {
        out.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
      }
    };
    body.querySelector('#pRun').onclick = run;
    run();
  },
  replies(body) {
    $('rSave').onclick = () =>
      act(
        () => post('/api/pulse/replies', { lead_id: $('rLead').value, channel: $('rChannel').value, body: $('rBody').value }),
        (o) => `Sorted as "${CATEGORY[o.category]}"${o.needs_human ? ' - a person should answer' : ''}${o.stopped_followups ? ` · ${o.stopped_followups} follow-up(s) stopped` : ''}`
      );
    body.querySelectorAll('[data-handled]').forEach((b) => (b.onclick = () => act(() => post(`/api/pulse/replies/${b.dataset.handled}/handled`, {}, 'PUT'), 'Marked handled')));
  },
  corrections(body) {
    const showOld = () => {
      const l = leads.find((x) => String(x.id) === $('cLead').value);
      $('cOld').value = l ? String(l[$('cField').value] ?? '') : '';
    };
    $('cLead').onchange = showOld;
    $('cField').onchange = showOld;
    $('cSave').onclick = () =>
      act(async () => {
        await post('/api/pulse/corrections', { lead_id: $('cLead').value, field: $('cField').value, new_value: $('cNew').value, evidence: $('cEvidence').value });
      }, 'Ticket raised');
    body.querySelectorAll('[data-capprove]').forEach(
      (b) =>
        (b.onclick = () =>
          act(async () => {
            await post(`/api/pulse/corrections/${b.dataset.capprove}/approve`, {}, 'PUT');
            leads = (await api('/api/hunter/leads')).rows || leads;
          }, 'Approved - the lead is updated'))
    );
    body.querySelectorAll('[data-creject]').forEach((b) => (b.onclick = () => act(() => post(`/api/pulse/corrections/${b.dataset.creject}/reject`, {}, 'PUT'), 'Rejected')));
  },
  research() {
    const show = (rows) => {
      $('sOut').innerHTML = rows.length
        ? `<table class="table"><thead><tr><th>Fact</th><th>Value</th><th>Source</th></tr></thead><tbody>${rows
            .map((f) => `<tr><td>${esc(f.fact)}</td><td>${f.value === 'NOT FOUND' ? '<span class="badge red">NOT FOUND</span>' : esc(f.value)}</td><td class="wrap">${linkify(f.source)}</td></tr>`)
            .join('')}</tbody></table>${rows[0].checked_at ? `<p class="muted">Checked ${esc(when(rows[0].checked_at))} by ${esc(rows[0].checked_by_name || '')}</p>` : ''}`
        : '<div class="empty">Not checked yet. Press "Check website".</div>';
    };
    $('sLead').onchange = async () => {
      if (!$('sLead').value) return ($('sOut').innerHTML = '');
      show((await api('/api/pulse/research/' + $('sLead').value)).rows);
    };
    $('sRun').onclick = async () => {
      if (!$('sLead').value) return toast('Choose a lead');
      $('sRun').disabled = true;
      $('sOut').innerHTML = '<div class="empty">Reading the website…</div>';
      try {
        show((await post('/api/pulse/research/' + $('sLead').value)).rows);
      } catch (e) {
        toast(e.message);
      } finally {
        if ($('sRun')) $('sRun').disabled = false;
      }
    };
  },
  rules(body) {
    $('lSave').onclick = () => act(() => post('/api/pulse/rules', { rule: $('lRule').value }), 'Rule suggested - an Admin will review it');
    body.querySelectorAll('[data-rule]').forEach((b) => (b.onclick = () => act(() => post(`/api/pulse/rules/${b.dataset.rule}/${b.dataset.d}`, {}, 'PUT'), 'Saved')));
  },
  bin(body) {
    body.querySelectorAll('[data-restore]').forEach(
      (b) =>
        (b.onclick = () =>
          act(async () => {
            await post(`/api/pulse/bin/${b.dataset.restore}/restore`);
            leads = (await api('/api/hunter/leads')).rows || leads;
          }, 'Lead restored to Client Hunter'))
    );
    body.querySelectorAll('[data-purge]').forEach(
      (b) =>
        (b.onclick = async () => {
          if (!(await confirmDialog(`Delete ${b.dataset.name} for good? This cannot be undone.`, { title: 'Delete for good', confirmText: 'Delete', danger: true }))) return;
          act(() => api('/api/pulse/bin/' + b.dataset.purge, { method: 'DELETE' }), 'Deleted for good');
        })
    );
  },
};
