async (row) => {
  // Read-only (bot page). Settings the orchestrator needs, one queue row (by csvRow) and the apply tabs the
  // bot holds for that row (storage held_apply_tabs + chrome.tabs.get -> url, to find the CDP target).
  const d = await chrome.storage.local.get(["ai_provider", "allowSubmitOnAssist", "batch_run_mode", "batch_state",
    "job_queue", "held_apply_tabs", "relocate_by_person", "last_company_name", "last_job_company"]);
  const status = document.querySelector('#status')?.innerText.slice(0, 400) || '';
  const m = status.match(/^Row\s+(\d+)\s*:/);
  const want = row ?? (m ? m[1] : null);
  const j = want == null ? null : (d.job_queue || []).find(x => String(x.csvRow) === String(want));
  const firm = x => String(x?.company || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/ (inc|llc|ltd|corp|corporation|co|gmbh|plc)\b.*$/, '').trim()
    .replace(/remoterocketship\.com\//i.test(x?.jdLink || '') ? / \d$/ : /$^/, '');       // that board calls Netflix "Netflix 3"
  const tabs = [], otherHeld = [];
  for (const [id, h] of Object.entries(d.held_apply_tabs || {})) {
    if (want != null && String(h?.csvRow) !== String(want)) {
      try { otherHeld.push((await chrome.tabs.get(Number(id))).url); } catch (e) { /* tab gone */ }
      continue;
    }
    try { const t = await chrome.tabs.get(Number(id)); tabs.push({ tabId: Number(id), url: t.url, reason: h.reason || '' }); }
    catch (e) { /* tab gone */ }
  }
  return { person: document.querySelector('#profileSelect')?.value || null,
    lastCompany: d.last_company_name || d.last_job_company || '', aiProvider: d.ai_provider || 'codex', submit: !!d.allowSubmitOnAssist,
    relocate: (d.relocate_by_person || {})[document.querySelector('#profileSelect')?.value] || '', modeSet: !!d.batch_run_mode,
    mode: d.batch_run_mode || (document.querySelector('#batchModeApply')?.getAttribute('aria-pressed') === 'true' ? 'apply' : 'generate'),
    batch: typeof d.batch_state === 'object' ? d.batch_state?.state : (d.batch_state || 'idle'),
    status, statusRow: m ? Number(m[1]) : null, heldTabs: tabs, otherHeld,
    // Other jobs of this company that were sent or wait: one mail must not count for both.
    siblings: j ? (d.job_queue || []).filter(x => x !== j && firm(x) === firm(j) && (x.applied || x.setAside)).length : 0,
    sentTo: (d.job_queue || []).filter(x => x.applied).map(x => ({ company: String(x.company || '').slice(0, 80), link: String(x.jdLink || '').slice(0, 200) })),
    row: j && { csvRow: j.csvRow, company: j.company || '', title: String(j.title || '').slice(0, 120),
      link: j.jdLink || '', status: j.status, applied: !!j.applied, hand: !!j.skippedByHand, aside: !!j.setAside,
      error: j.error ? String(j.error).slice(0, 300) : '', jobDir: j.jobDir || '' } };
}
