async () => {
  // Read-only (bot page). The active person's contact and history fields from the bot's own profile, so the agent
  // does not ask for what the user already typed there. Stays inside the agent: never sent to the hub.
  const m = await import(chrome.runtime.getURL('profiles.js'));
  const p = await m.getActivePerson(), e = p.autofillExtras || {};
  // From the person's own resume: the years at that school, and the programming languages in their order.
  const text = String(p.masterResume || '');
  const school = String(e['school name'] || '').toLowerCase();
  const line = school && text.split('\n').find(l => l.toLowerCase().includes(school) && /\b(19|20)\d\d\s*[-\u2013]\s*(19|20)\d\d\b/.test(l));
  const yrs = line ? line.match(/\b((?:19|20)\d\d)\s*[-\u2013]\s*((?:19|20)\d\d)\b/) : null;
  const langs = (text.match(/^\W*(?:programming )languages\s*:\s*(.+)$/im) || [])[1] || '';
  return { person: p.id, schoolStart: yrs ? yrs[1] : '', schoolEnd: yrs ? yrs[2] : '', languages: langs.replace(/\.\s*$/, ''), name: p.name || '', email: p.email || '', phone: p.phone || '', linkedin: p.linkedin || '',
    portfolio: p.portfolio || '', location: p.location || '', address: p.address || '', zip: p.zip || '',
    employer: e['current employer'] || '', job: e['current job title'] || '', school: e['school name'] || '',
    degree: e['highest degree'] || '', major: e['field of study'] || '', years: e['years of experience'] || '' };
}
