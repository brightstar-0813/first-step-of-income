() => {
  // Read-only: the links of a company's job list with their texts, and how the page begins (title and place of one job).
  const clean = t => (t || '').replace(/\s+/g, ' ').trim();
  const links = [...document.querySelectorAll('a[href]')].filter(e => e.offsetParent !== null)
    .map(e => ({ text: clean(e.innerText).slice(0, 160), href: e.href })).filter(l => l.text && /^https:/.test(l.href)).slice(0, 600);
  return { links, text: clean(document.body?.innerText).slice(0, 3000) };
}
