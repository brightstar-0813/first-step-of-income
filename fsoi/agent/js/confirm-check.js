async () => { // re-reads for up to ~4 s: Workday's "Application Submitted" dialog loads late (2026-11-29)
  // Ashby "Your application was successfully submitted" / "We have successfully received your application", Breezy "Application Submitted", Manatal "Thank you for your application!", Dice "on its way" + /wizard/success
  // Never a bare "thank you": Jobicy's menu has a "Thank You Email Generator" (2026-12-25).
  const re = /.{0,80}((thank you|thanks)( so much| very much)? for (applying|submitting|your ((online )?job )?(application|interest|submission))|application (was |has been )?(successfully )?(received|submitted|sent)|we.ve received your application|we have received|successfully (submitted|received)|your application is on its way).{0,80}/i;
  // Greenhouse goes to .../confirmation only once it has the application; the text there is the company's own (Asana: "Task complete!").
  const green = () => /(^|\.)greenhouse\.io$/i.test(location.hostname) && /\/confirmation\/?$/i.test(location.pathname);
  const ok = () => /\/wizard\/success(?:[/?#]|$)/i.test(location.href) || green();
  let urlOk = ok();
  // Oracle Recruiting: "You're all set, <name>!", then the person's own page with the one application made today.
  const oracle = () => { if (!/(^|\.)oraclecloud\.com$/i.test(location.hostname)) return null;
    const t = document.body.innerText, set = t.match(/you.re all set, [^!\n]{1,60}!/i);
    const today = new Date().toLocaleDateString('en-US'), on = [...t.matchAll(/applied on (\d{1,2}\/\d{1,2}\/\d{4})/gi)].filter(x => x[1] === today);
    return set ? ['Application submitted: ' + set[0]] : /\/my-profile/i.test(location.pathname) && on.length === 1 ? ['Application submitted: ' + on[0][0]] : null; };
  // TEKsystems: "THANK YOU! We have everything needed for the time being." takes the form's place.
  // Its careers site goes to .../applythankyou, where only the page's title says it.
  const tek = () => /(^|\.)teksystems\.com$/i.test(location.hostname) && (/\/applythankyou\/?$/i.test(location.pathname) && /^thank you for applying\b/i.test(document.title) ? [document.title] : document.body.innerText.match(/thank you!?\s+we have everything needed for the time being/i) || null);
  let m = null;
  // Chrome lets a tab that is long in the background run only one timer a minute from the 5th in a row on: fewer, longer waits there.
  const [looks, wait] = document.hidden ? [4, 1300] : [9, 500];
  for (let i = 0; i < looks && !m && !urlOk; i++) { if (i) await new Promise((r) => setTimeout(r, wait)); urlOk = ok(); m = document.body.innerText.match(re) || oracle() || tek(); }
  if (urlOk && !m) m = document.body.innerText.match(re);
  return { url: location.href.slice(0, 150), confirmed: urlOk || !!m, text: m?.[0] || (urlOk ? green() ? 'Greenhouse /confirmation' : 'Dice /wizard/success' : undefined) }; }
