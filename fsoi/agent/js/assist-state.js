() => {
  // Read-only (bot page). The bot's Custom Q&A box ("Apply Assist"): is it open, what stands in it, is it still working.
  const q = document.querySelector('#customQaQuestion'), a = document.querySelector('#customQaAnswer'), go = document.querySelector('#customQaGenerate');
  if (!q || !a || !go) return { found: false };
  return { found: true, open: !document.querySelector('#customQaAskPanel')?.hidden, question: q.value.trim(), answer: a.value.trim(),
    busy: go.dataset.busy === '1', off: go.disabled, status: document.querySelector('#status')?.innerText.slice(0, 200) || '' };
}
