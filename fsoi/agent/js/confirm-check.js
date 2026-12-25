async () => { // re-reads for up to ~4 s: Workday's "Application Submitted" dialog loads late (2026-11-29)
  // Ashby "Your application was successfully submitted" / "We have successfully received your application", Breezy "Application Submitted", Manatal "Thank you for your application!", Dice "on its way" + /wizard/success
  // Never a bare "thank you": Jobicy's menu has a "Thank You Email Generator" (2026-12-25).
  const re = /.{0,80}((thank you|thanks) for (applying|submitting|your (application|interest|submission))|application (was |has been )?(successfully )?(received|submitted|sent)|we.ve received your application|we have received|successfully (submitted|received)|your application is on its way).{0,80}/i;
  const urlOk = /\/wizard\/success(?:[/?#]|$)/i.test(location.href);
  let m = null;
  for (let i = 0; i < 9 && !m && !urlOk; i++) { if (i) await new Promise((r) => setTimeout(r, 500)); m = document.body.innerText.match(re); }
  if (urlOk && !m) m = document.body.innerText.match(re);
  return { url: location.href.slice(0, 150), confirmed: urlOk || !!m, text: m?.[0] || (urlOk ? 'Dice /wizard/success' : undefined) }; }
