// Turns real, observed signals (never invented ones) into a SWOT + outreach strategy,
// written for Pulse Digital Creations' own sales use - this is the one place in the app
// that calls an external AI model, kept isolated here rather than scattered through routes.
const { callJson } = require('./llm');

function validateReport(o) {
  for (const key of ['strengths', 'weaknesses', 'opportunities']) {
    if (!Array.isArray(o[key]) || !o[key].every((x) => typeof x === 'string')) {
      throw new Error(`invalid ${key}`);
    }
  }
  if (typeof o.elevator_pitch !== 'string') throw new Error('invalid elevator_pitch');
  return o;
}

function validateStrategy(o) {
  validateReport(o);
  if (typeof o.strategy !== 'string' || !o.strategy.trim()) throw new Error('invalid strategy');
  return o;
}

function validateHunter(o, contacts) {
  validateReport(o);
  if (!Array.isArray(o.drafts)) throw new Error('invalid drafts');
  const available = { ...contacts, call: contacts.phone };
  for (const d of o.drafts) {
    if (!d || !['email', 'instagram', 'linkedin', 'call'].includes(d.channel) || !available[d.channel] ||
        typeof d.body !== 'string' || !d.body.trim() ||
        (d.subject != null && typeof d.subject !== 'string')) {
      throw new Error('invalid draft');
    }
  }
  return o;
}
const SYSTEM_PROMPT = `You are a strategist for Pulse Digital Creations, a creative and digital marketing agency specializing in reel/content production, Instagram growth and social media management for cafes, restaurants and similar hospitality businesses.

You will be given real, observed signals about a prospective client's website and Instagram presence. Write a concise, specific SWOT analysis and a tailored outreach strategy that Pulse's sales team can use when pitching this business in person.

Rules:
- Only reference signals actually given to you. Never invent a number, a fact, or a claim that wasn't provided.
- If a signal is missing or unknown, treat it as unknown - don't guess a value or pretend it's absent evidence of a weakness unless that's a reasonable inference (e.g. "no Instagram link found on the website" is a fair observation).
- Be concrete and actionable, not generic marketing platitudes. Reference Pulse's actual services (reel production, content calendars, Instagram audience/reach analytics, client monthly reporting) where relevant.
- Write for someone about to walk into this business and pitch them in person - practical, confident, specific.

Respond with ONLY valid JSON, no markdown fences, no commentary, matching exactly this shape:
{
  "strengths": ["short specific point", ...],
  "weaknesses": ["short specific point", ...],
  "opportunities": ["short specific point - what Pulse could do for them", ...],
  "elevator_pitch": "One or two sentences to open the in-person conversation with, referencing something specific and real about this business.",
  "strategy": "A few short paragraphs (plain text, blank line between paragraphs) laying out the tailored growth strategy Pulse would propose, in priority order."
}`;

function buildUserMessage({ business_name, website_url, signals, instagram }) {
  const lines = [`Business: ${business_name}`, website_url ? `Website: ${website_url}` : 'Website: none given', '', 'Website signals observed:', JSON.stringify(signals, null, 2), ''];
  if (instagram?.handle) {
    lines.push(
      'Instagram (entered by hand by the salesperson, who looked at the real profile):',
      `Handle: ${instagram.handle}`,
      instagram.followers !== undefined && instagram.followers !== null && instagram.followers !== '' ? `Followers: ${instagram.followers}` : 'Followers: not noted',
      instagram.last_post ? `Last post date: ${instagram.last_post}` : 'Last post date: not noted',
      instagram.posting_frequency ? `Posting frequency (salesperson's impression): ${instagram.posting_frequency}` : 'Posting frequency: not noted',
      instagram.notes ? `Other notes: ${instagram.notes}` : ''
    );
  } else {
    lines.push('Instagram: not checked / no handle given.');
  }
  return lines.filter(Boolean).join('\n');
}

async function generateProspectStrategy({ userId, ...input }) {
  return callJson({
    feature: 'prospect_strategy',
    system: SYSTEM_PROMPT,
    user: buildUserMessage(input),
    validate: validateStrategy,
    userId,
    maxTokens: 2000,
  });
}

// ---- Client Hunter: same idea, plus draft first-touch outreach messages per channel ----

const HUNTER_SYSTEM_PROMPT = `You are Ram, a salesperson at Pulse Digital Creations, a creative and digital marketing agency (reel/content production, Instagram growth, social media management, paid ads) pitching cafes, salons, clinics, SaaS companies and similar businesses.

You will be given real, observed signals about a prospective client, and the exact contact channels that are actually available for them (only these - never invent a contact). Write a concise SWOT and draft one short first-touch outreach message for each channel listed.

Rules:
- Only reference signals actually given to you. Never invent a number, a fact, or a claim that wasn't provided.
- Only draft a message for a channel that is explicitly listed as available. Do not draft for email if no email was given, etc.
- Be concrete and specific, not generic marketing platitudes - reference the real signal that prompted the outreach.
- Each message should be short (2-4 sentences), warm, and end with a soft ask for a short call or to send a free one-page audit. Never promise specific results or numbers.

Respond with ONLY valid JSON, no markdown fences, no commentary, matching exactly this shape:
{
  "strengths": ["short specific point", ...],
  "weaknesses": ["short specific point", ...],
  "opportunities": ["short specific point - what Pulse could do for them", ...],
  "elevator_pitch": "One sentence to open an in-person conversation with, referencing something specific and real.",
  "drafts": [ { "channel": "email"|"instagram"|"linkedin"|"call", "subject": "subject line (email only, omit for other channels)", "body": "the message text" } ]
}`;

function buildHunterUserMessage({ business_name, niche_label, city, website_url, signal, channels, contacts }) {
  const lines = [
    `Business: ${business_name}`,
    niche_label ? `Category: ${niche_label}` : '',
    city ? `Location: ${city}` : '',
    website_url ? `Website: ${website_url}` : 'Website: none given',
    '',
    'Why we are reaching out now (the buying signal):',
    signal?.title ? `${signal.title}${signal.source ? ' (source: ' + signal.source + ')' : ''}` : 'No specific signal - added manually by the team',
    '',
    'Channel audit (what we observed about their online presence):',
    JSON.stringify(channels, null, 2),
    '',
    'Available contact channels - ONLY draft for channels marked true:',
    JSON.stringify(contacts, null, 2),
  ];
  return lines.filter(Boolean).join('\n');
}

// Lessons the team approved in Pulse AI. Loaded lazily so this file does not depend on the routes at start-up.
function withRules(prompt) {
  let rules = [];
  try {
    rules = require('../routes/pulse.routes').approvedRules();
  } catch (e) {
    rules = [];
  }
  return rules.length ? `${prompt}\n\nRules the team has approved (always follow them):\n${rules.map((r) => '- ' + r).join('\n')}` : prompt;
}

async function generateHunterReport({ userId, contacts, ...input }) {
  const available = {
    email: !!contacts.email,
    instagram: !!contacts.instagram,
    linkedin: !!contacts.linkedin,
    call: !!contacts.phone,
  };
  return callJson({
    feature: 'hunter_outreach',
    system: withRules(HUNTER_SYSTEM_PROMPT),
    user: buildHunterUserMessage({ ...input, contacts: available }),
    validate: (o) => validateHunter(o, contacts),
    userId,
    maxTokens: 2000,
  });
}

module.exports = { generateProspectStrategy, generateHunterReport };
