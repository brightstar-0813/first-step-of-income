() => {
  // Read-only (apply tab). State of the bot's in-page Autofill panel: present, buttons, short status text.
  const p = document.querySelector('[data-brightstar-autofill-panel]');
  if (!p) return { present: false };
  const btns = [...p.querySelectorAll('button')].filter(b => b.offsetParent !== null)
    .map(b => ({ text: (b.innerText || b.getAttribute('aria-label') || '').trim().slice(0, 40), disabled: b.disabled }));
  return { present: true, buttons: btns, text: (p.innerText || '').replace(/\s+/g, ' ').slice(0, 400),
    busy: /working|filling|generating|answering|thinking|…|\.\.\./i.test(p.innerText || '') };
}
