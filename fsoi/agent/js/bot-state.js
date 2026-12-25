// Read-only bot state per person (queue, batch, attention text up to 600 chars).
async () => {
  const d = await chrome.storage.local.get(["job_queue","batch_state","batch_run_mode","allowSubmitOnAssist","job_channel_filter","blocked_sites"]);
  const q = d.job_queue || [], by = {};
  for (const j of q) by[j.status] = (by[j.status]||0)+1;
  // Sites parked for a bot check (the bot's site-check.js): how many jobs wait and which tab shows it.
  const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; } };
  const sites = [];
  for (const [host, s] of Object.entries(d.blocked_sites || {})) {
    let url = '';
    try { url = (await chrome.tabs.get(Number(s?.tabId))).url || ''; } catch (e) { /* tab gone */ }
    sites.push({ host, url, jobs: q.filter(j => !j.applied && !j.skippedByHand && !j.setAside && /^(pending|error|done)$/.test(j.status) && hostOf(j.jdLink) === host).length });
  }
  return { sites, status: document.querySelector('#status')?.innerText.slice(0,200),
    now: document.querySelector('#queueNowWorking')?.innerText.slice(0,200),
    batch: d.batch_state?.state ?? d.batch_state, mode: document.querySelector('#batchModeApply')?.getAttribute('aria-pressed') === 'true' ? 'apply' : 'generate',
    modeSet: !!d.batch_run_mode, submit: d.allowSubmitOnAssist,
    filter: d.job_channel_filter, by, applied: q.filter(j=>j.applied).length,
    aside: q.filter(j => j.setAside && !j.applied && !j.skippedByHand).slice(0, 30)
      .map(j => ({ row: j.csvRow, at: j.setAsideAt || 0 })),
    attention: q.filter(j => j.status==="error" || (j.status==="done" && !j.applied && j.error && !/^Skipped/.test(j.error)))
      .map(j => `${j.csvRow} ${j.company}: ${String(j.error).replace(/\s+/g, " ").trim().slice(0,600)}`) };
}
