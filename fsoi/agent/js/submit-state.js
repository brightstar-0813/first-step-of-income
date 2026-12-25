(q) => {
  // Read-only. After a click on Submit: did the button get it (a real press focuses the button), and what does the form say?
  const re = new RegExp(q, 'i');
  const clean = t => (t || '').replace(/\s+/g, ' ').trim();
  const vis = e => e.offsetParent !== null;
  const named = sel => [...document.querySelectorAll(sel)].find(b => vis(b) && re.test(clean(b.innerText || b.value || b.getAttribute('aria-label'))));
  const btn = named('button,[role=button],input[type=submit],input[type=button]') || named('a');
  const mute = !!btn && btn.tagName === 'A' && !btn.hasAttribute('href');      // never gets the focus: a press leaves no mark
  const said = [...document.querySelectorAll('[role=alert],[aria-live=assertive],[class*="error" i]')]
    .filter(e => vis(e) && !e.querySelector('input,select,textarea')).map(e => clean(e.innerText)).filter(t => t.length > 3);
  const errors = [...new Set(said)].filter((t, i, a) => !a.some((o, k) => k !== i && t.includes(o) && t !== o));
  const requests = performance.getEntriesByType('resource').length;
  return { url: location.href, requests, visible: document.visibilityState === 'visible', button: !!btn,
    pressed: !btn || mute || document.activeElement === btn || btn.contains(document.activeElement),
    busy: !!btn && (btn.disabled || btn.getAttribute('aria-disabled') === 'true' || btn.getAttribute('aria-busy') === 'true'),
    errors: errors.map(t => t.slice(0, 160)).slice(0, 8) };
}
