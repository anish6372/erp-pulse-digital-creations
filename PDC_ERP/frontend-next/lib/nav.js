// Sidebar structure: sections of [page id, icon, label]. Same menu as the original app. A `flat` section shows its screen directly, with no heading.
export const ADMIN_SECTIONS = [
  { id: 'home', flat: true, label: 'Home', icon: 'dashboard', items: [['dashboard', 'dashboard', 'Dashboard']] },
  { id: 'workspace', label: 'Workspace', icon: 'briefcase', items: [['marketing', 'at', 'Social'], ['content', 'film', 'Content'], ['tasks', 'tasks', 'Tasks'], ['work', 'work', 'Daily Work'], ['deliverables', 'deliverables', 'Deliverables'], ['meetings', 'meetings', 'Meetings'], ['chat', 'chat', 'Chat']] },
  { id: 'growth', label: 'Clients & Growth', icon: 'marketing', items: [['clients', 'clients', 'Clients'], ['leads', 'target', 'Leads'], ['hunter', 'radar', 'Client Hunter'], ['pulse', 'radar', 'Pulse AI'], ['reports', 'report', 'Client Reports']] },
  { id: 'people', label: 'People & HR', icon: 'team', items: [['team', 'team', 'Team'], ['ats', 'ats', 'ATS'], ['onboarding', 'onboarding', 'Onboarding'], ['hrms', 'hrms', 'HRMS'], ['attendance', 'attendance', 'Attendance'], ['leaves', 'leaves', 'Leave Requests'], ['payroll', 'payroll', 'Payroll']] },
  { id: 'settings', flat: true, label: 'Settings', icon: 'settings', items: [['settings', 'settings', 'Settings']] },
];

export const EMPLOYEE_SECTIONS = [
  { id: 'home', flat: true, label: 'Home', icon: 'dashboard', items: [['dashboard', 'dashboard', 'My Dashboard']] },
  { id: 'workspace', label: 'Workspace', icon: 'briefcase', items: [['content', 'film', 'My Content'], ['tasks', 'tasks', 'My Tasks'], ['work', 'work', 'Submit Work'], ['deliverables', 'deliverables', 'Deliverables'], ['meetings', 'meetings', 'Meetings'], ['chat', 'chat', 'Chat']] },
  { id: 'me', label: 'Me', icon: 'user', items: [['attendance', 'attendance', 'My Attendance'], ['leaves', 'leaves', 'My Leave'], ['settings', 'settings', 'My Profile']] },
];

// Leads is Admin's by default, but Sales runs it day to day.
export function sectionsFor(me) {
  if (!me) return [];
  if (me.role === 'Admin') return ADMIN_SECTIONS;
  if (String(me.department || '').toLowerCase() !== 'sales') return EMPLOYEE_SECTIONS;
  return [
    ...EMPLOYEE_SECTIONS.slice(0, 2),
    { id: 'growth', label: 'Growth', icon: 'marketing', items: [['leads', 'target', 'Leads']] },
    ...EMPLOYEE_SECTIONS.slice(2),
  ];
}

export const TITLES = (admin) => ({
  dashboard: admin ? 'Dashboard' : 'My Dashboard',
  tasks: admin ? 'Tasks & Assignments' : 'My Tasks',
  work: admin ? 'Daily Work Reports' : 'Submit Work',
  deliverables: 'Deliverables',
  attendance: 'Attendance',
  leaves: admin ? 'Leave Requests' : 'My Leave',
  chat: 'Company Chat',
  meetings: 'Meetings',
  payroll: 'Payroll',
  hrms: 'HRMS',
  onboarding: 'Employee Onboarding',
  ats: 'ATS',
  team: 'Team',
  clients: 'Clients',
  marketing: 'Social',
  leads: 'Leads',
  hunter: 'Client Hunter',
  pulse: 'Pulse AI',
  content: 'Content calendar',
  reports: 'Client report',
  settings: 'Settings',
});

export const PAGE_IDS = Object.keys(TITLES(true));
