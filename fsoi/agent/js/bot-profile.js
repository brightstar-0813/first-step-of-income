async () => {
  // Read-only (bot page). The active person's contact and history fields from the bot's own profile, so the agent
  // does not ask for what the user already typed there. Stays inside the agent: never sent to the hub.
  const m = await import(chrome.runtime.getURL('profiles.js'));
  const p = await m.getActivePerson(), e = p.autofillExtras || {};
  return { person: p.id, name: p.name || '', email: p.email || '', phone: p.phone || '', linkedin: p.linkedin || '',
    portfolio: p.portfolio || '', location: p.location || '', address: p.address || '', zip: p.zip || '',
    employer: e['current employer'] || '', job: e['current job title'] || '', school: e['school name'] || '',
    degree: e['highest degree'] || '', major: e['field of study'] || '', years: e['years of experience'] || '' };
}
