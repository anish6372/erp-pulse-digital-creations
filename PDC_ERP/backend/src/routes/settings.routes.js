const express = require('express');
const { defaultSettings, setSetting } = require('../db');
const { audit } = require('../utils/audit');
const { requireAdmin } = require('../middleware/auth');

const router = express.Router();

router.put('/settings', requireAdmin, (req, res) => {
  const b = req.body || {};
  if (b.login_alert_time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.login_alert_time)) return res.status(400).json({ error: 'A valid alert time is required' });
  if (b.holidays !== undefined && !/^(\d{4}-\d{2}-\d{2}(,\d{4}-\d{2}-\d{2})*)?$/.test(b.holidays)) return res.status(400).json({ error: 'Holidays must be valid dates' });
  for (const k of Object.keys(defaultSettings)) if (b[k] !== undefined) setSetting(k, b[k]);
  audit(req.user, 'UPDATE', 'settings', null);
  res.json({ ok: true });
});

module.exports = router;
