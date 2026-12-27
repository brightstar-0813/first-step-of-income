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
  // "Company \u2014 Title | September 2009 - October 2013" and "School | Degree | 2005 - 2009"
  const month = t => { const x = /^([a-z]{3})[a-z]*\.?\s+(\d{4})$/i.exec(t.trim()), n = x ? 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(x[1].toLowerCase()) : -1;
    return n >= 0 && n % 3 === 0 ? `${String(n / 3 + 1).padStart(2, '0')}/01/${x[2]}` : ''; };
  const jobs = text.split('\n').map(l => /^\W*(.+?)\s+[\u2014\u2013]\s+(.+?)\s*\|\s*([a-z]+\.? \d{4})\s*[-\u2013\u2014]\s*([a-z]+\.? \d{4}|present|current)\s*$/i.exec(l)).filter(Boolean)
    .map(x => ({ company: x[1], title: x[2], start: month(x[3]), end: month(x[4]) }));
  const schools = text.split('\n').map(l => /^\W*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*(\d{4})\s*[-\u2013\u2014]\s*(\d{4})\s*$/.exec(l)).filter(Boolean)
    .map(x => ({ school: x[1], degree: x[2].split(',')[0].trim(), major: x[2].split(',').slice(1).join(',').trim(), start: `01/01/${x[3]}`, end: `01/01/${x[4]}` }));
  const langs = (text.match(/^\W*(?:programming )languages\s*:\s*(.+)$/im) || [])[1] || '';
  return { person: p.id, jobs, schools, schoolStart: yrs ? yrs[1] : '', schoolEnd: yrs ? yrs[2] : '', languages: langs.replace(/\.\s*$/, ''), name: p.name || '', email: p.email || '', phone: p.phone || '', linkedin: p.linkedin || '',
    portfolio: p.portfolio || '', location: p.location || '', address: p.address || '', zip: p.zip || '',
    employer: e['current employer'] || '', job: e['current job title'] || '', school: e['school name'] || '',
    degree: e['highest degree'] || '', major: e['field of study'] || '', years: e['years of experience'] || '' };
}
