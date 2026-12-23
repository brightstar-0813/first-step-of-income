(max) => {
  // Read-only. Visible text of the page (job description context for open questions), trimmed.
  return { url: location.href.slice(0, 200), title: document.title.slice(0, 120),
    text: (document.body?.innerText || '').replace(/\s+\n/g, '\n').replace(/[ \t]+/g, ' ').slice(0, max || 6000) };
}
