(key, subject, show) => {
  // Read-only (Outlook tab). Paycom's mails with this subject in the list, newest first, and the link in the open mail that
  // belongs to this very employer: its address names the employer's portal.
  const rows = [...document.querySelectorAll('[role=listbox] [role=option][data-convid]')].filter(e => e.offsetParent && e.innerText.toLowerCase().includes(subject)).slice(0, 8);
  rows.find(e => e.dataset.convid === show)?.scrollIntoView({ block: 'center' });      // a click below the window's edge reaches nothing
  if (show === 'more') [...document.querySelectorAll('[role=listbox] [role=option]')].pop()?.scrollIntoView({ block: 'start' });      // the list holds only what is on screen
  const at = e => { const r = e.getBoundingClientRect(); return { id: e.dataset.convid, x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
  const link = [...document.querySelectorAll('[aria-label="Message body"] a[href]')].map(a => a.href).find(u => { try { const x = new URL(u);
    return x.protocol === 'https:' && x.hostname === 'www.paycomonline.net' && /\/session\/index\/set$/.test(x.pathname) && (x.searchParams.get('clientkey') || '').toLowerCase() === key; } catch (e) { return false; } });
  return { list: !!document.querySelector('[role=listbox] [role=option]'), rows: rows.map(at), link: link || '' };
}
