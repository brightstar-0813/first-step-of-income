// Read-only: every job of the selected person in the bot's queue, and the jobs recorded as applied earlier, for the bid log.
async () => {
  const d = await chrome.storage.local.get(["job_queue", "applied_companies"]);
  const person = document.querySelector('#profileSelect')?.value || '';
  if (!person) return null;
  const s = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const jobs = (d.job_queue || []).filter(j => !j.profileId || j.profileId === person).map(j => ({ csvRow: j.csvRow, jdLink: s(j.jdLink, 1000),
    company: s(j.company, 160), title: s(j.title, 240), location: s(j.location, 120), source: s(j.source, 40), salary: s(j.salary, 80),
    status: j.status, error: s(j.error, 400), applied: !!j.applied, appliedDate: j.appliedDate || '', atsScore: j.atsScore ?? null,
    skippedByHand: !!j.skippedByHand, inactive: !!j.inactive, setAside: !!j.setAside, finishedAt: j.finishedAt || 0 }));
  const history = Object.entries((d.applied_companies || {})[person] || {}).map(([k, e]) => ({ name: s(e?.name || k, 160), at: s(e?.at, 40),
    link: s(e?.link, 1000), links: (Array.isArray(e?.links) ? e.links : []).slice(0, 200).map(l => s(l, 1000)) }));
  return { person, jobs, history };
}
