() => {
  // Read-only. Dayforce's Candidate Info page: which files are attached, and the jobs it read from the resume. null = some other page.
  const at = n => document.querySelector(`[test-id="${n}"]`);
  if (!at('resume-upload-section')) return null;
  const clean = e => (e?.innerText || '').replace(/\s+/g, ' ').trim();
  const file = n => clean(at(n)?.querySelector('.ant-upload-list-item-name'));
  return { resume: file('resume-upload-section'), cover: file('cover-letter-upload-section'),
    open: ['personal-info-update-button', 'educationHistory-update-button', 'workHistory-update-button'].filter(at),
    jobs: [...document.querySelectorAll('[test-id="workhistory-record"]')].filter(r => r.querySelector('[test-id="workHistory-edit-button"]')).map(r => ({
      title: clean(r.querySelector('[test-id="workHistory-read-position-title"]')), company: clean(r.querySelector('[test-id="work-history-read-company-detail-description"]')),
      dates: clean(r.querySelector('[test-id="work-history-read-dates-ranges"]')), edit: `[aria-label="${r.querySelector('[test-id="workHistory-edit-button"]').getAttribute('aria-label')}"]` })) };
}
