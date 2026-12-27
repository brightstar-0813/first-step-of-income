() => {
  // Read-only. The form's structure for whoever teaches the agent this site: tags, ids, roles, questions and buttons.
  // Never what is typed in, and no other text of the page.
  const KEEP = ['id', 'name', 'type', 'role', 'aria-label', 'aria-haspopup', 'aria-expanded', 'aria-required', 'data-automation-id', 'data-testid', 'required', 'disabled', 'class'];
  const shown = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const out = [];
  const walk = (root, depth) => {
    for (const e of root.querySelectorAll('form,fieldset,legend,label,input,select,textarea,button,a[role=button],[role=combobox],[role=radiogroup],[role=dialog],iframe,h1,h2,h3,a[href]')) {
      if (out.length > 350) return;
      if (!shown(e) && e.type !== 'file') continue;
      const link = e.tagName === 'A' && e.getAttribute('role') !== 'button';
      if (link && !/\b(apply|application|continue|next|start|sign in|log ?in|resume)\b/i.test(`${e.innerText} ${e.getAttribute('aria-label') || ''}`)) continue;
      const to = link ? ` href="${(e.getAttribute('href') || '').split('#')[0].replace(/=[^&]*/g, '=…').slice(0, 160)}"` : '';
      const attrs = KEEP.map(k => [k, e.getAttribute(k)]).filter(([, v]) => v != null).map(([k, v]) => `${k}="${String(v).slice(0, 90)}"`).join(' ');
      const text = /^(LEGEND|LABEL|BUTTON|A|H1|H2|H3)$/.test(e.tagName) ? (e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120) : '';
      out.push('  '.repeat(depth) + `<${e.tagName.toLowerCase()} ${attrs}${to}>${text}`);
      if (e.shadowRoot) walk(e.shadowRoot, depth + 1);
    }
    for (const e of root.querySelectorAll('*')) if (e.shadowRoot && out.length <= 350) walk(e.shadowRoot, depth + 1);
  };
  walk(document, 0);
  return { host: location.hostname, lines: out };
}
