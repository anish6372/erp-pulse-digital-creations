// Once each working day, at the time set in Settings: employees who have not logged in get their own
// email and notification, then the admins get one email with the whole list.
const { db, getSetting, setSetting } = require('../db');
const { today, istHM, workingDay, isHoliday } = require('../utils/datetime');
const { notify, notifyAdmins } = require('../utils/notify');
const { sendMailOrThrow, mailEnabled } = require('../utils/mailer');

const minutes = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

// No attendance row means no login and nothing marked by an Admin.
function notLoggedIn(date) {
  const people = db
    .prepare(
      `SELECT u.id,u.name,u.email,u.department,
        EXISTS(SELECT 1 FROM leave_requests l WHERE l.user_id=u.id AND l.leave_date=?1 AND l.status='Approved' AND l.leave_type='Full Day') on_leave,
        EXISTS(SELECT 1 FROM attendance_days a WHERE a.user_id=u.id AND a.date=?1) marked
       FROM users u WHERE u.active=1 AND u.role='Employee' AND COALESCE(u.joining_date,'')<=?1 ORDER BY u.name`
    )
    .all(date);
  return { missing: people.filter((p) => !p.on_leave && !p.marked), onLeave: people.filter((p) => p.on_leave) };
}

async function loginAlert({ date = today(), time = istHM(), send = mailEnabled() ? sendMailOrThrow : null } = {}) {
  if (getSetting('login_alert', 'on') !== 'on') return null;
  if (!workingDay(date, '1,2,3,4,5,6') || isHoliday(date)) return null;
  // Up to an hour late is fine (server restart); later than that the alert is no longer useful.
  const late = minutes(time) - minutes(getSetting('login_alert_time', '11:30'));
  if (!(late >= 0 && late <= 60) || getSetting('login_alert_last', '') === date) return null;
  setSetting('login_alert_last', date); // set first, so a restart half way never emails everyone twice

  const { missing, onLeave } = notLoggedIn(date);
  if (!missing.length) return { missing, failed: [] };
  const day = new Date(date + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const title = `${missing.length} employee${missing.length === 1 ? ' has' : 's have'} not logged in today`;
  for (const p of missing) notify(p.id, 'login_reminder', 'You have not logged in today', `No login was recorded for you by ${time}.`, 'attendance', null, `login_reminder:${date}`);
  notifyAdmins('login_missing', title, missing.map((p) => p.name).join(', '), 'attendance', null, `login_missing:${date}`);
  if (!send) return { missing, failed: [] };

  const failed = [];
  for (const p of missing) {
    try {
      if (!p.email) throw new Error('no email address');
      await send({
        to: p.email,
        subject: `Reminder: you have not logged in to PDC ERP today`,
        text: `Hi ${p.name},\n\nYou have not logged in to PDC ERP as of ${time} on ${day}.\n\nPlease log in now so your attendance is recorded${process.env.FRONTEND_URL ? ': ' + process.env.FRONTEND_URL : '.'}\n\nIf you are on leave today, submit a leave request or tell your admin.\n\nPulse Digital Creations`,
      });
    } catch (e) {
      failed.push(p);
      console.error('[loginAlert] could not email user', p.id, e.message);
    }
  }
  const admins = db.prepare("SELECT email FROM users WHERE role='Admin' AND active=1 AND email<>''").all().map((a) => a.email);
  if (admins.length) {
    const line = (p) => `- ${p.name}${p.department ? ' (' + p.department + ')' : ''}`;
    await send({
      to: admins.join(','),
      subject: `${title} - ${day}`,
      text: [
        `Not logged in as of ${time}:\n${missing.map(line).join('\n')}`,
        onLeave.length && `On approved leave:\n${onLeave.map(line).join('\n')}`,
        failed.length ? `A reminder was emailed to each of them except the following (check their email address on the Team page):\n${failed.map(line).join('\n')}` : 'A reminder was emailed to each of them.',
      ]
        .filter(Boolean)
        .join('\n\n'),
    });
  }
  return { missing, failed };
}

module.exports = { loginAlert };
