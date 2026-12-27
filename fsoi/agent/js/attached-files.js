() => {
  // Read-only. Taleo's Attachments page: its file box, its Attach button and the files already there, each with the box
  // that says "this one is the resume". null = some other page.
  const box = document.querySelector('input[type=file][id$="AttachedFilesBlock-uploadedFile"]');
  if (!box) return null;
  const css = e => e ? `[id="${e.id}"]` : '';
  const files = [...document.querySelectorAll('input[type=checkbox][id$=":resumeselectionid"]')].map(c => ({
    name: (c.closest('tr')?.querySelector('a[id*="commandLink"]')?.innerText || '').trim(), box: css(c), resume: c.checked }));
  return { input: css(box), attach: css(document.querySelector('[id$="AttachedFilesBlock-attachFileCommand"]')), files };
}
