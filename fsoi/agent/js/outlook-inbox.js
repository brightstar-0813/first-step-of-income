// Rows of the folder that is open in Outlook on the web, newest first -> { folder, rows: [...] } or { error }.
// Used by fsoi.agent.mail (read-only scan -> M<n> cards).
// The message list is virtual (only the rows on screen exist), so the script scrolls it, collects as it goes
// and scrolls back to the top. It stops after 400 rows, at mail older than 8 days, at the end of the folder
// or after 45 s. Nothing is clicked or opened: no mail changes state.
// Row: { key, conv, from, addr, subject, preview, time, when, unread, pinned?, draft? }
//   key  = conversation id + time of its latest message: a new message in a thread gives a new key
//   when = that time in epoch ms, read as browser-local time (Outlook may show another zone; callers
//          keeps an overlap that covers the difference)
async () => {
  const HOSTS = ['outlook.live.com', 'outlook.office.com', 'outlook.office365.com', 'outlook.cloud.microsoft'];
  if (!HOSTS.includes(location.hostname) || !location.pathname.startsWith('/mail')) return { error: 'not an Outlook mail page: ' + location.hostname };
  const MAX_ROWS = 400, MAX_AGE_MS = 8 * 86400e3, BUDGET_MS = 45000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // previews are padded with invisible characters (zero-width joiners, soft hyphens, grapheme joiners)
  const INVISIBLE = new RegExp('[\\p{Cf}\\p{Co}' + String.fromCharCode(0x34f) + ']', 'gu');
  const clean = (s) => String(s || '').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();

  let box = null;
  for (let i = 0; i < 30 && !(box = document.querySelector('[role="listbox"]')); i++) await sleep(500);
  if (!box) return { error: 'no message list on this page (still loading, a sign-in page, or a dialog is open)', title: document.title.slice(0, 60) };

  const DATE = /(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s+(\d{1,2}):(\d{2})(?:\s*([AP])M)?/i; // title "Mon 11/30/2026 2:25 PM"
  const whenOf = (title) => {
    const m = String(title || '').match(DATE);
    if (!m) return null;
    let h = +m[4];
    if (m[6]) h = (h % 12) + (/p/i.test(m[6]) ? 12 : 0);
    return new Date(+m[3], +m[1] - 1, +m[2], h, +m[5]).getTime();
  };

  const rowOf = (el) => {
    const conv = el.getAttribute('data-convid') || '';
    if (!conv) return null;
    const sender = el.querySelector('span[title*="@"]');
    const timeEl = [...el.querySelectorAll('span[title]')].find((e) => DATE.test(e.title));
    // text leaves that are not the avatar initials, the sender or the time: [subject] before the time, [preview] after it
    const texts = [...el.querySelectorAll('span')].filter((e) => !e.children.length && !e.title && !e.id && !e.closest('button') && clean(e.textContent));
    const after = (e) => timeEl && (timeEl.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
    const subjectEl = timeEl ? texts.filter((e) => !after(e) && clean(e.textContent) !== '[Draft]').pop() : texts[0];
    const previewEl = timeEl ? texts.find(after) : texts[1];
    const label = el.getAttribute('aria-label') || '';
    const pin = [...el.querySelectorAll('button[title]')].map((b) => b.title).find((t) => /top of your folder|unpin/i.test(t)) || '';
    const when = timeEl ? whenOf(timeEl.title) : null;
    const row = {
      key: conv + '|' + (when ? new Date(when - new Date(when).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : clean(timeEl ? timeEl.title : label.slice(0, 40))),
      conv,
      from: clean(sender ? sender.textContent : '').slice(0, 80),
      addr: sender ? sender.title.trim().toLowerCase() : '',
      subject: clean(subjectEl ? subjectEl.textContent : '').slice(0, 160),
      preview: clean(previewEl ? previewEl.textContent : '').slice(0, 220),
      time: clean(timeEl ? timeEl.title : ''),
      when,
      unread: /^unread\b/i.test(label) || !!el.querySelector('button[title="Mark as read"]'),
    };
    if (pin && !/^keep /i.test(pin)) row.pinned = true;
    if (texts.some((e) => clean(e.textContent) === '[Draft]')) row.draft = true;
    return row;
  };

  // the element that scrolls: the nearest one around the rows whose content is taller than itself
  const first = box.querySelector('[role="option"]');
  let scroller = null;
  for (let e = first || box; e && e !== document.body; e = e.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 20) { scroller = e; break; }
  }

  const seen = new Map();
  const collect = () => { for (const el of box.querySelectorAll('[role="option"]')) { const r = rowOf(el); if (r && !seen.has(r.key)) seen.set(r.key, r); } };
  const t0 = Date.now(), cutoff = t0 - MAX_AGE_MS;
  let stopped = 'end', idle = 0;
  if (scroller) scroller.scrollTop = 0;
  await sleep(150);
  collect();
  while (scroller) {
    if (seen.size >= MAX_ROWS) { stopped = 'max rows'; break; }
    if (Date.now() - t0 > BUDGET_MS) { stopped = 'time'; break; }
    const tail = [...seen.values()].filter((r) => !r.pinned).slice(-5); // pinned mail sits on top whatever its age
    if (tail.length === 5 && tail.every((r) => r.when && r.when < cutoff)) { stopped = 'age'; break; }
    const before = seen.size, top = scroller.scrollTop;
    scroller.scrollTop = top + Math.max(200, Math.round(scroller.clientHeight * 0.85));
    await sleep(350);
    collect();
    if (seen.size > before) { idle = 0; continue; }
    if (++idle >= 5) break; // nothing new after five tries: the end of the folder
    await sleep(500);       // at the loaded end Outlook fetches the next rows
  }
  if (scroller) scroller.scrollTop = 0;

  const seg = /\/junkemail(\/|$)/i.test(location.pathname) ? 'junkemail' : (location.pathname.split('/')[3] || '').toLowerCase();
  const total = first ? +first.getAttribute('aria-setsize') || undefined : 0;
  const labels = [...document.querySelectorAll('button')].map((b) => clean(b.getAttribute('aria-label') || b.title || b.textContent));
  const sort = labels.find((t) => /^sort/i.test(t)) || '';     // expected: 'Sorted: By Date'
  const filter = labels.find((t) => /^filter/i.test(t)) || ''; // 'Filter' = none set
  return {
    folder: { '': 'Inbox', id: 'Inbox', inbox: 'Inbox', junkemail: 'Junk' }[seg] || seg,
    title: document.title.slice(0, 60), total, sort, filter, stopped, ms: Date.now() - t0, rows: [...seen.values()].slice(0, MAX_ROWS),
  };
}
