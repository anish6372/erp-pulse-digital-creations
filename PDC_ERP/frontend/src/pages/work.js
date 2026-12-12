import { api } from '../lib/api.js';
import { state } from '../lib/state.js';
import { $, esc, dateNow, externalUrl, downloadUrl, fileLabel } from '../lib/dom.js';
import { paginate, bindPager } from '../lib/paginate.js';
import { openReportModal } from '../components/modals.js';

export async function renderWork() {
  const { me, boot } = state;
  if (me.role === 'Admin') return renderAdminWork();
  const pg = paginate('work', boot.reports);
  const rows = pg.rows;
  const hasAny = boot.reports.length > 0;
  $('page-work').innerHTML = `<div class="title"><h1>Submit Work</h1><p>Submit your completed work with Drive links or attachments.</p></div><div class="card"><div class="sectionHead"><h3>My Work Submissions</h3><button class="btn" id="submitWorkBtn2">+ Submit Work</button></div>${
    hasAny
      ? `<table class="table"><thead><tr><th>Date</th><th>Client</th><th>Task</th><th>Hours</th><th>Work</th><th>Links</th></tr></thead><tbody>${rows
          .map(
            (r) =>
              `<tr><td>${esc(r.work_date)}</td><td>${esc(r.client_short || '—')}</td><td>${esc(r.task_title || '—')}</td><td>${
                r.hours
              }</td><td class="wrap">${esc(r.work_text)}</td><td>${r.work_drive_link ? `<a href="${esc(externalUrl(r.work_drive_link))}" target="_blank">Work Drive</a>` : ''} ${
                r.poster_drive_link ? `<a href="${esc(externalUrl(r.poster_drive_link))}" target="_blank">Poster</a>` : ''
              } ${r.attachment_path ? `<a href="${esc(downloadUrl(r.attachment_path))}" download="${esc(fileLabel(r.attachment_path))}">Download attachment</a>` : ''}</td></tr>`
          )
          .join('')}</tbody></table>${pg.html}`
      : '<div class="empty">No work submitted yet.</div>'
  }</div>`;
  $('submitWorkBtn2').onclick = openReportModal;
  bindPager($('page-work'), 'work', renderWork);
}

// ---- Admin: pick an employee (and month) to see only that person's work ----
let month = ''; // both are remembered while moving between screens
let employee = ''; // '' = everyone
let monthRows = [];

const links = (r) =>
  [
    r.work_drive_link && `<a href="${esc(externalUrl(r.work_drive_link))}" target="_blank">Work Drive</a>`,
    r.poster_drive_link && `<a href="${esc(externalUrl(r.poster_drive_link))}" target="_blank">Poster</a>`,
    r.attachment_path && `<a href="${esc(downloadUrl(r.attachment_path))}" download="${esc(fileLabel(r.attachment_path))}">Download attachment</a>`,
  ]
    .filter(Boolean)
    .join(' ') || '—';
const sumHours = (rows) => Math.round(rows.reduce((a, r) => a + Number(r.hours || 0), 0) * 100) / 100;
const dayLabel = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

async function renderAdminWork() {
  month = month || dateNow().slice(0, 7);
  const wanted = month;
  const { rows } = await api('/api/reports?month=' + wanted);
  if (wanted !== month) return; // another month was picked while this one was loading
  monthRows = rows;
  // Active employees, plus anyone else who submitted work this month.
  const people = state.boot.users.filter((u) => (u.active && u.role !== 'Admin') || String(u.id) === employee || rows.some((r) => r.user_id === u.id));
  $('page-work').innerHTML = `<div class="title"><h1>Daily Work Reports</h1><p>Choose an employee to see what they did each day.</p></div>
    <div class="card"><div class="filters"><select id="workEmployee" aria-label="Employee"><option value="">All employees</option>${people
      .map((u) => `<option value="${u.id}" ${String(u.id) === employee ? 'selected' : ''}>${esc(u.name)}</option>`)
      .join('')}</select><input type="month" id="workMonth" aria-label="Month" value="${month}" max="${dateNow().slice(0, 7)}"></div><div id="workBody"></div></div>`;
  $('workEmployee').onchange = () => {
    employee = $('workEmployee').value;
    drawWork(people);
  };
  $('workMonth').onchange = () => {
    if (!$('workMonth').value) return;
    month = $('workMonth').value;
    renderAdminWork();
  };
  drawWork(people);
}

function drawWork(people) {
  $('workBody').innerHTML = employee ? employeeWork() : everyone(people);
  $('workBody')
    .querySelectorAll('[data-work-user]')
    .forEach((b) => (b.onclick = () => {
      employee = b.dataset.workUser;
      $('workEmployee').value = employee;
      drawWork(people);
    }));
}

// Summary: one line per employee, so it is clear who submitted and who did not.
function everyone(people) {
  const isCurrent = month === dateNow().slice(0, 7);
  return `<div class="tableWrap"><table class="table"><thead><tr><th>Employee</th>${isCurrent ? '<th>Today</th>' : ''}<th>Reports</th><th>Days</th><th>Hours</th><th>Latest work</th><th></th></tr></thead><tbody>${
    people
      .map((u) => {
        const mine = monthRows.filter((r) => r.user_id === u.id);
        const latest = mine[0];
        const today = mine.some((r) => r.work_date === dateNow());
        return `<tr><td><b>${esc(u.name)}</b><div class="mini">${esc(u.department || '')}</div></td>${
          isCurrent ? `<td><span class="badge ${today ? 'green' : 'gray'}">${today ? 'Submitted' : 'Not yet'}</span></td>` : ''
        }<td>${mine.length}</td><td>${new Set(mine.map((r) => r.work_date)).size}</td><td>${sumHours(mine)}</td><td class="wrap">${
          latest ? `<div class="mini">${dayLabel(latest.work_date)}</div>${esc(latest.work_text.length > 120 ? latest.work_text.slice(0, 120) + '…' : latest.work_text)}` : '<span class="mini">No work submitted</span>'
        }</td><td><button class="btn alt" data-work-user="${u.id}">View work</button></td></tr>`;
      })
      .join('') || '<tr><td colspan="7" class="empty">No employees yet.</td></tr>'
  }</tbody></table></div>`;
}

// One employee's month, grouped by day.
function employeeWork() {
  const mine = monthRows.filter((r) => String(r.user_id) === employee);
  const back = '<button class="btn alt" data-work-user="">← All employees</button>';
  const days = [...new Set(mine.map((r) => r.work_date))];
  const name = state.boot.users.find((u) => String(u.id) === employee)?.name || '';
  return `<div class="sectionHead"><div><h3>${esc(name)}</h3><div class="mini">${mine.length} report(s) • ${days.length} day(s) • ${sumHours(mine)} hours</div></div>${back}</div>${
    mine.length
      ? days
          .map((d) => {
            const rows = mine.filter((r) => r.work_date === d);
            return `<div class="sectionHead" style="margin:18px 0 6px"><b>${dayLabel(d)}</b><span class="mini">${sumHours(rows)} hours</span></div><div class="tableWrap"><table class="table"><thead><tr><th style="width:14%">Client</th><th style="width:20%">Task</th><th>Work done</th><th style="width:8%">Hours</th><th style="width:16%">Links</th></tr></thead><tbody>${rows
              .map((r) => `<tr><td>${esc(r.client_short || '—')}</td><td class="wrap">${esc(r.task_title || '—')}</td><td class="wrap">${esc(r.work_text)}</td><td>${r.hours}</td><td>${links(r)}</td></tr>`)
              .join('')}</tbody></table></div>`;
          })
          .join('')
      : '<div class="empty">No work submitted in this month.</div>'
  }`;
}
