import { api } from '../lib/api.js';
import { state } from '../lib/state.js';
import { $, esc, dateNow, status, externalUrl, downloadUrl, fileLabel } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { paginate, bindPager, resetPage } from '../lib/paginate.js';

let cache = [];
// Admin filters, remembered while moving between screens.
let employee = ''; // '' = everyone
let month = null; // null = not opened yet, '' = all months

export async function renderDeliverables() {
  const admin = state.me.role === 'Admin';
  if (month === null) month = admin ? dateNow().slice(0, 7) : '';
  $('page-deliverables').innerHTML = `<div class="title"><h1>Deliverables</h1><p>${
    admin ? 'Choose an employee to see what they completed, with the links and files they submitted.' : 'Your completed tasks and the links you submitted for each.'
  }</p></div>
  <div class="card">
    <div class="sectionHead"><div><h3>Completed Work</h3><div class="mini" id="deliverablesCount"></div></div></div>
    <div class="filters">
      ${admin ? `<select id="delEmployee" aria-label="Employee"></select><input type="month" id="delMonth" aria-label="Month" title="Clear to see all months" value="${month}" max="${dateNow().slice(0, 7)}"><button class="btn alt" id="delAllMonths">All months</button>` : ''}
      <input id="deliverablesSearch" placeholder="Search by task, client${admin ? ' or employee' : ''}..." style="min-width:260px" />
    </div>
    <div id="deliverablesBody"></div>
  </div>`;
  $('deliverablesSearch').addEventListener('input', () => {
    resetPage('deliverables');
    renderList();
  });
  if (admin) {
    $('delEmployee').onchange = () => showEmployee($('delEmployee').value);
    $('delMonth').onchange = () => showMonth($('delMonth').value);
    $('delAllMonths').onclick = () => showMonth('');
  }
  await loadDeliverables();
}

function showEmployee(id) {
  employee = id;
  $('delEmployee').value = id;
  resetPage('deliverables');
  renderList();
}

function showMonth(m) {
  month = m;
  $('delMonth').value = m;
  resetPage('deliverables');
  renderList();
}

const doneOn = (t) => String(t.completed_at || t.due_date || '').slice(0, 10);
const dayLabel = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

// Active employees, plus anyone else who has completed a task.
const people = () => state.boot.users.filter((u) => (u.active && u.role !== 'Admin') || cache.some((t) => t.assignee_id === u.id));

// Admin summary: one line per employee, so it is clear who delivered what.
function summary(rows) {
  return `<div class="tableWrap"><table class="table"><thead><tr><th>Employee</th><th>Completed</th><th>Clients</th><th>With links / files</th><th>Latest deliverable</th><th></th></tr></thead><tbody>${
    people()
      .map((u) => {
        const mine = rows.filter((t) => t.assignee_id === u.id);
        const withFiles = mine.filter((t) => t.reports.some((r) => r.work_drive_link || r.poster_drive_link || r.attachment_path)).length;
        const clients = [...new Set(mine.map((t) => t.client_short || t.client_name || 'Internal'))];
        return `<tr><td><b>${esc(u.name)}</b><div class="mini">${esc(u.department || '')}</div></td><td>${mine.length}</td><td class="wrap">${esc(clients.join(', ') || '—')}</td><td>${
          mine.length ? `${withFiles} of ${mine.length}` : '—'
        }</td><td class="wrap">${mine[0] ? `<div class="mini">${dayLabel(doneOn(mine[0]))}</div>${esc(mine[0].title)}` : '<span class="mini">Nothing completed</span>'}</td><td><button class="btn alt" data-del-user="${
          u.id
        }">View work</button></td></tr>`;
      })
      .join('') || '<tr><td colspan="6" class="empty">No employees yet.</td></tr>'
  }</tbody></table></div>`;
}

async function loadDeliverables() {
  try {
    const d = await api('/api/deliverables');
    cache = d.tasks || [];
    if ($('delEmployee')) {
      $('delEmployee').innerHTML = `<option value="">All employees</option>${people().map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}`;
      $('delEmployee').value = employee;
      employee = $('delEmployee').value; // back to everyone if that person is gone
    }
  } catch (e) {
    cache = [];
    $('deliverablesBody').innerHTML = `<div class="empty">Could not load deliverables: ${esc(e.message)}</div>`;
    return;
  }
  renderList();
}

function linkChip(href, label) {
  return `<a class="btn alt" href="${esc(href)}" target="_blank" rel="noopener">${icon('link')}<span>${esc(label)}</span></a>`;
}

// An uploaded file: the main button downloads it; a small link beside it still opens it for a quick look.
function fileChip(path, label) {
  const name = fileLabel(path);
  return `<a class="btn alt" href="${esc(downloadUrl(path))}" download="${esc(name)}" title="Download ${esc(name)}">${icon('deliverables')}<span>Download ${esc(label)}</span></a><a class="mini" href="${esc(path)}" target="_blank" rel="noopener" style="align-self:center">View</a>`;
}

function renderList() {
  const admin = state.me.role === 'Admin';
  const q = ($('deliverablesSearch')?.value || '').trim().toLowerCase();
  const shown = admin ? cache.filter((t) => (!month || doneOn(t).startsWith(month)) && (!employee || String(t.assignee_id) === employee)) : cache;
  const rows = q
    ? shown.filter((t) => [t.title, t.client_name, t.client_short, t.assignee_name].filter(Boolean).some((s) => s.toLowerCase().includes(q)))
    : shown;

  $('deliverablesCount').textContent = `${rows.length} completed task${rows.length === 1 ? '' : 's'}`;

  // With no employee chosen the Admin gets the summary; a search lists the matching tasks straight away.
  if (admin && !employee && !q) {
    $('deliverablesBody').innerHTML = summary(rows);
    $('deliverablesBody')
      .querySelectorAll('[data-del-user]')
      .forEach((b) => (b.onclick = () => showEmployee(b.dataset.delUser)));
    return;
  }

  const pg = paginate('deliverables', rows);
  $('deliverablesBody').innerHTML = rows.length
    ? pg.rows
        .map(
          (t, i, list) => `${i === 0 || doneOn(list[i - 1]) !== doneOn(t) ? `<div style="margin:18px 0 8px"><b>${dayLabel(doneOn(t))}</b></div>` : ''}<div class="card" style="margin-bottom:12px;background:#f8f9fb">
        <div class="sectionHead">
          <div>
            <h3 style="font-size:14px">${esc(t.title)}</h3>
            <div class="mini">${esc(t.client_short || t.client_name || 'Internal')}${admin ? ' &bull; ' + esc(t.assignee_name) : ''} &bull; completed ${esc(
            t.completed_at || t.due_date
          )}</div>
          </div>
          ${status('Done')}
        </div>
        ${
          t.reports.length
            ? t.reports
                .map(
                  (r) => `<div class="statline" style="flex-direction:column;align-items:flex-start;gap:7px;padding:10px 0">
              <div class="mini wrap">${esc(r.work_text)} &bull; ${r.hours}h &bull; ${esc(r.work_date)}</div>
              <div class="pnl">
                ${r.work_drive_link ? linkChip(externalUrl(r.work_drive_link), 'Work Drive') : ''}
                ${r.poster_drive_link ? linkChip(externalUrl(r.poster_drive_link), 'Poster') : ''}
                ${r.attachment_path ? fileChip(r.attachment_path, r.attachment_name || 'attachment') : ''}
                ${!r.work_drive_link && !r.poster_drive_link && !r.attachment_path ? '<span class="mini">No links attached to this submission.</span>' : ''}
              </div>
            </div>`
                )
                .join('')
            : '<div class="empty">No work report was submitted against this task.</div>'
        }
      </div>`
        )
        .join('') + pg.html
    : `<div class="empty">${q ? 'No completed tasks match your search.' : month ? 'Nothing completed in this month.' : 'No completed tasks yet.'}</div>`;
  bindPager($('deliverablesBody'), 'deliverables', renderList);
}
