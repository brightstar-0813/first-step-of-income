() => {
  // Read-only. Oracle Recruiting: the education / work entries it made from the resume and marks "Fields to fix".
  // Each is a tile that opens a small form of its own; ``edit`` is the selector of its Edit button.
  const clean = t => (t || '').replace(/\s+/g, ' ').trim();
  return [...document.querySelectorAll('article.apply-flow-profile-item-tile--invalid')].filter(t => t.offsetParent && t.id).map(t => ({
    id: t.id, text: clean(t.querySelector('[data-profile-item-tile]')?.getAttribute('aria-label')).slice(0, 300),
    edit: `#${CSS.escape(t.id)} .apply-flow-profile-item-tile__edit-item-icon` }));
}
