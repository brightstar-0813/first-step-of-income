(company) => {
  // Read-only (Outlook tab). The newest Greenhouse "Security code for your application to <company>" mail in the list and,
  // once that mail is the open one, the code in it. Rows stand newest first.
  const plain = t => (t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const want = `security code for your application to ${plain(company)}`;
  const row = plain(company) && [...document.querySelectorAll('[role=listbox] [role=option][data-convid]')].find(e => e.offsetParent && ` ${plain(e.innerText)} `.includes(` ${want} `));
  const time = row ? [...row.querySelectorAll('span[title]')].map(e => e.title).find(t => /\d{1,2}:\d{2}/.test(t)) || '' : '';
  row?.scrollIntoView({ block: 'center' });      // a click below the window's edge reaches nothing
  const r = row?.getBoundingClientRect(), open = !!row && row.getAttribute('aria-selected') === 'true';
  const bodies = open ? [...document.querySelectorAll('[aria-label="Message body"]')].map(b => b.innerText || '') : [];
  const codes = bodies.map(b => (b.match(/security code field on your application:?\s*([A-Za-z0-9]{8})\b/i) || [])[1]).filter(Boolean);
  return { list: !!document.querySelector('[role=listbox] [role=option]'), key: row ? `${row.getAttribute('data-convid')}|${time}` : '',
    row: r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null, code: codes.length === 1 ? codes[0] : '' };
}
