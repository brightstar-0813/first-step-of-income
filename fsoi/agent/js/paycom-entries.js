() => {
  // Read-only (Paycom form). What the site read in the resume it stores with "UNITEDSTATES" as country, and then its own server refuses
  // to save that job or school. Lists the country and phone-country buttons of jobs and schools, numbered as on the page.
  const own = e => { for (let n = e.parentElement, i = 0; n && i < 14; n = n.parentElement, i++) { const x = n.querySelector('input[id*="-field-"]'); if (x) return /^(education|employment)-/.test(x.id); } return false; };
  const list = sel => [...document.querySelectorAll(sel)].map((e, n) => ({ n, own: own(e), text: (e.innerText || '').replace(/\s+/g, ' ').trim() })).filter(x => x.own);
  return { countries: list('button[aria-label^="Country combo box"]'), phones: list('button[data-testid="international-phone-button"]') };
}
