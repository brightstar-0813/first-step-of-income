async (want) => {
  // Read-only (bot page). Where the queue is loaded from, which sheets are configured (set / not set only)
  // and, for `want` = {storageKey: text}, whether the bot saved exactly that text.
  const d = await chrome.storage.local.get(["job_batch_source", "jobs_sheet_source_url", "jobs_sheet_source_tab",
    "spreadsheet_url", "sheets_web_app_url", "csv_source_settings", "person_sheet_config",
    "job_queue", "all_us_jobs", "job_channel_filter"]);
  const c = d.csv_source_settings || {};
  const tab = (d.person_sheet_config || {})[document.querySelector('#profileSelect')?.value]?.sheetTabName || '';
  const saved = {};
  for (const [k, v] of Object.entries(want || {})) saved[k] = String((k === 'bid_tab' ? tab : d[k]) || '').trim() === v;
  return { source: d.job_batch_source === 'sheet' ? 'sheet' : 'csv', jobsTab: d.jobs_sheet_source_tab || '',
    bidTab: document.querySelector('#sheetTabName')?.value || tab,
    jobsSheetSet: !!d.jobs_sheet_source_url, bidSheetSet: !!d.spreadsheet_url, webAppSet: !!d.sheets_web_app_url,
    csvSet: !!(c.pinFileName || (c.urlEnabled && c.url) || c.nativeEnabled), csvFile: c.pinFileName || '', lastIngest: Number(c.lastIngestAt) || 0,
    jobs: (d.all_us_jobs || []).length, queued: (d.job_queue || []).length, filter: d.job_channel_filter || '', saved };
}
