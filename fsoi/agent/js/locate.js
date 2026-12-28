(q) => {
  // Read-only. Finds one visible element: q = {css?, text?, within?, exact?, nth?}. Text matches innerText,
  // value, aria-label or title (case-insensitive regex source). Scrolls it into view and returns its centre in
  // top-window coordinates for a real mouse click, plus disabled / checked / aria-pressed state.
  const roots = [], seenRoots = new Set();      // TEKsystems (Salesforce) nests 25 deep, and one part can be reached in two ways
  const walk = (root, depth) => {
    if (!root || depth > 40 || roots.length > 3000 || seenRoots.has(root)) return;
    roots.push(root); seenRoots.add(root);
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
      else if (el.tagName === 'IFRAME') { try { if (el.contentDocument) walk(el.contentDocument, depth + 1); } catch (e) {} }
    }
  };
  walk(document, 0);
  let scope = roots;
  if (q.within) scope = roots.flatMap(r => [...r.querySelectorAll(q.within)]);
  const sel = q.css || 'button,a,[role=button],input[type=submit],input[type=button],label,[role=tab],[role=option]';
  const re = q.text ? new RegExp(q.exact ? `^\\s*(?:${q.text})\\s*$` : q.text, 'i') : null;
  // SmartRecruiters: the button itself is empty, its words sit on the <spl-button> around it.
  const outer = e => { const h = e.getRootNode().host; return e.tagName === 'BUTTON' && !(e.innerText || '').trim() && /-button$/i.test(h?.tagName || '') ? h.innerText : ''; };
  const srcs = e => [e.innerText, outer(e), e.value, e.getAttribute('aria-label'), e.title].filter(Boolean).map(t => String(t).replace(/\s+/g, ' ').trim());
  const txt = e => srcs(e).join(' | ');
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const hits = scope.flatMap(r => [...r.querySelectorAll(sel)]).filter(e => vis(e) && (!re || srcs(e).some(t => re.test(t))));
  // Dayforce: the step list has a disabled "Submit" of its own above the real button.
  const off = e => !!(e.disabled || e.getAttribute('aria-disabled') === 'true');
  const el = q.nth == null && hits[0] && off(hits[0]) && hits.find(e => !off(e) && txt(e) === txt(hits[0])) || hits[q.nth || 0];
  if (!el) return { found: false, count: 0 };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  let { x, y, width, height } = el.getBoundingClientRect();
  for (let w = el.ownerDocument.defaultView; w && w.frameElement; w = w.parent) {
    const fr = w.frameElement.getBoundingClientRect(); x += fr.left; y += fr.top;
  }
  return { found: true, count: hits.length, x: x + width / 2, y: y + height / 2,
    disabled: !!(el.disabled || el.getAttribute('aria-disabled') === 'true'),
    checked: el.checked ?? (el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed') ?? undefined),
    text: txt(el).replace(/\s+/g, ' ').slice(0, 80) };
}
