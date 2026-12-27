(site) => {
  // Read-only (Outlook tab). The newest "Verify your candidate account" mail in the list and, once such a mail is open,
  // the confirmation link in it. Only a link on this very Workday site counts.
  const row = [...document.querySelectorAll('[role=listbox] [role=option][data-convid]')].find(e => e.offsetParent && /verify your candidate account/i.test(e.innerText));
  row?.scrollIntoView({ block: 'center' });      // a click below the window's edge reaches nothing
  const r = row?.getBoundingClientRect(), body = document.querySelector('[aria-label="Message body"]')?.innerText || '';
  const link = (body.match(/https:\/\/\S+/g) || []).find(u => { try { const x = new URL(u); return x.hostname === site && /\/activate\//.test(x.pathname); } catch (e) { return false; } });
  return { list: !!document.querySelector('[role=listbox] [role=option]'), row: r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null, link: link || '' };
}
