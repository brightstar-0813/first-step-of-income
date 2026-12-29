() => {
  // Read-only form summary for an apply tab. Walks the page, open shadow roots (SmartRecruiters oneclick) and
  // same-origin iframes (iCIMS content frame, embedded boards); cross-origin frames stay invisible to it.
  const roots = [], seenRoots = new Set();      // TEKsystems (Salesforce) nests 25 deep, and one part can be reached in two ways
  const walk = (root, depth) => {
    if (!root || depth > 40 || roots.length > 3000 || seenRoots.has(root)) return; // SmartRecruiters oneclick: ~1800 shadow roots, 10 ms
    roots.push(root); seenRoots.add(root);
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
      else if (el.tagName === 'IFRAME') { try { if (el.contentDocument) walk(el.contentDocument, depth + 1); } catch (e) {} }
    }
  };
  walk(document, 0);
  const all = sel => roots.flatMap(r => [...r.querySelectorAll(sel)]);
  const vis = e => e.offsetParent !== null;
  // First label source with real text (a label that is only the required mark "*" does not count).
  const lab = e => ([e.labels?.[0]?.innerText, e.getAttribute('aria-label'), e.placeholder, e.name, e.id]
    .map(t => (t || '').replace(/\s+/g, ' ').trim()).find(t => t.replace(/[*\s]/g, '')) || '').slice(0, 70);
  // react-select keeps its <input> empty: the pick is a single-value / multi-value node inside the same control.
  const picked = e => e.getAttribute('role') === 'combobox' &&
    !!e.closest('[class*="__control"],[class*="-control"]')?.querySelector('[class*="single-value"],[class*="singleValue"],[class*="multi-value"],[class*="multiValue"]');
  const req = all('input,select,textarea').filter(e => vis(e) && e.type !== 'hidden' && (e.required || e.getAttribute('aria-required') === 'true'));
  const empty = req.filter(e => /checkbox|radio/.test(e.type)
    ? !e.checked && !(e.name && e.getRootNode().querySelector(`[name="${CSS.escape(e.name)}"]:checked`))
    : !e.value && !picked(e));
  // CAPTCHA = a challenge the user can see. Not one: the invisible reCAPTCHA v3 / Enterprise badge (~256x60,
  // size=invisible anchor) and a hidden / off-screen challenge frame (visibility:hidden parent, top:-10000px).
  // hCaptcha challenge frames carry size=invisible in their URL too, so that test is for reCAPTCHA only.
  const shown = e => {
    const src = e.src || '';
    if (e.closest('.grecaptcha-badge') || (/recaptcha/.test(src) && /[?&]size=invisible/.test(src))) return false;
    const w = e.ownerDocument.defaultView || window, r = e.getBoundingClientRect(), s = w.getComputedStyle(e);
    return s.visibility !== 'hidden' && s.display !== 'none' && r.width >= 100 && r.height >= 60 && r.bottom > 0 && r.top < w.innerHeight + 2000 && r.right > 0;
  };
  const found = [
    ['recaptcha', 'iframe[src*="recaptcha"]'],
    ['hcaptcha', 'iframe[src*="hcaptcha"]'],
    ['turnstile', 'iframe[src*="challenges.cloudflare.com"],#turnstile-container,.cf-turnstile'],
    ['datadome', 'iframe[src*="captcha-delivery.com"]']
  ].map(([kind, sel]) => [kind, all(sel)]).filter(([, els]) => els.length);
  // Turnstile inside a closed part of the page (Nebius): only its hidden answer field can be seen. The box around it is the widget;
  // with no size it checks silently, and is a CAPTCHA only once the page itself asks for it.
  const asksCheck = all('[role=alert]').some(e => e.getClientRects().length && /\b(complete|solve|pass)\b.{0,30}\b(verification|captcha|challenge)\b/i.test(e.innerText || ''));
  const cfBoxes = all('input[type=hidden][name="cf-turnstile-response"]').map(e => e.parentElement).filter(Boolean);
  if (cfBoxes.length && !found.some(([kind]) => kind === 'turnstile')) found.push(['turnstile', cfBoxes]);
  // Solved = the widget's answer field has something in it (only whether, never what). The ticked box stays on the page.
  const resp = { recaptcha: 'g-recaptcha-response', hcaptcha: 'h-captcha-response', turnstile: 'cf-turnstile-response' };
  const solved = found.map(([kind]) => kind).filter(kind => resp[kind] && all(`[name="${resp[kind]}"]`).some(e => e.value));
  const asked = kind => kind === 'turnstile' && asksCheck && !solved.includes(kind);
  const kinds = found.filter(([kind, els]) => !solved.includes(kind) && (els.some(shown) || asked(kind))).map(([kind]) => kind);
  // A small box inside the form can wait until the form is filled in; an open puzzle or a wall cannot.
  const box = e => /api2\/anchor|enterprise\/anchor|frame=checkbox|challenges\.cloudflare\.com/.test(e.src || '') || /turnstile/.test(e.id + e.className) || cfBoxes.includes(e);
  const open = found.some(([kind, els]) => kinds.includes(kind) && els.some(e => shown(e) && !box(e)));
  // Loaded but no challenge on screen (invisible hCaptcha on iCIMS / Paycom fires on Next; an expired challenge hides again).
  const idle = found.filter(([kind, els]) => kind !== 'recaptcha' && !els.some(shown) && !asked(kind)).map(([kind]) => kind);
  // iCIMS login (+ same-origin content iframe): the hCaptcha challenge fires on email Next and hides again at
  // top -9999 when it expires, so an idle hCaptcha there is a CAPTCHA wall too (BerryDunn, CTG, Gallagher).
  const captchaLikely = (idle.includes('hcaptcha') && /\.icims\.com\/jobs\/\d+\/[^/]+\/login/i.test(location.href)) || undefined;
  // Bot-protection block page (Cloudflare "Just a moment..." / "Additional Verification Required", DataDome "blocked").
  const text = document.body?.innerText || '';
  if (/^just a moment/i.test(document.title) ||
      (text.length < 3000 && /additional verification required|verify(ing)? you are human|you have been blocked/i.test(text))) kinds.push('block-page');
  // A page that wants an account: a sign-up address, or a short form whose button makes one or logs in.
  const inputs = all('input,select,textarea').filter(e => vis(e) && !/^(hidden|submit|button)$/.test(e.type));
  const says = (b, re) => vis(b) && re.test((b.innerText || b.value || '').trim());
  const guest = all('a,button').some(b => says(b, /\b(as (a )?guest|without (an account|(signing|logging) in|registering))\b/i));
  const asGuest = (!inputs.length && all('button,a,[role=button]').some(b => says(b, /^(apply|continue) (without (an )?account|as (a )?guest)$/i))) || undefined;
  // Paycom: "Apply" opens a box for name, e-mail and phone; its "Continue To Application" needs no account, whatever the page's head offers.
  const pay = /(^|\.)paycomonline\.net$/i.test(location.hostname), payBox = pay && all('button').some(b => says(b, /^continue to application$/i));
  const applyBox = (pay && !inputs.length && all('button').some(b => says(b, /^apply$/i))) || undefined;
  const trackBox = (pay && !inputs.length && all('button').some(b => says(b, /^track application$/i))) || undefined;       // begun or sent before
  const login = !guest && inputs.length > 0 && inputs.length <= 4 && all('form').some(f =>
    inputs.some(e => f.contains(e)) && [...f.querySelectorAll('button,input[type=submit]')].some(b => says(b, /^(log ?in|sign ?in)$/i)));
  // Workday (Etsy) first asks how to sign in: Apple, Google, LinkedIn or e-mail. There is no box to fill in yet.
  const account = payBox || applyBox || trackBox ? undefined : login || all('#fbclc_createAccountButton').some(vis) || all('[data-automation-id="SignInWithEmailButton"]').some(vis) || /\/(sign-?up|register|registration|create-?account|onboarding|my-profile)(\/|$)/i.test(location.pathname) ||
    (inputs.length > 0 && inputs.length <= 8 && all('button,input[type=submit]').some(b => vis(b) &&
      /^(create (an |my |your )?account|sign up|register)$/i.test((b.innerText || b.value || '').trim()))) || undefined;
  // Himalayas is a job board: its job page only leads to the employer's form ("I'm ready to apply", after Apply now).
  // Jobicy draws its "Apply Now" inside a closed part of the page: only the box around it can be seen.
  const jobicy = /^(www\.)?jobicy\.com$/i.test(location.hostname) && { site: 'jobicy.com', listing: /^\/jobs\/\d+/.test(location.pathname),
    button: all('#job-application [id^="_w_"],[id^="_w_"][data-t="Apply Now"]').filter(vis).map(e => '#' + CSS.escape(e.id))[0] || '' };
  const board = jobicy || (/(^|\.)himalayas\.app$/i.test(location.hostname) ? {
    site: 'himalayas.app',
    listing: /^\/companies\/[^/]+\/jobs\/[^/]+\/?$/i.test(location.pathname),
    quick: all('button').some(b => says(b, /^quick apply$/i)),       // the form is a box on Himalayas itself, no employer's page
    link: all('a[href*="/apply/"]').map(a => a.href).find(h => /^https:\/\/himalayas\.app\/apply\/[^/]/i.test(h)) || '' } : undefined);
  // A job page without a form of its own: where its Apply leads. An embedded Greenhouse form has its own address;
  // a board or careers page links to the employer's form. Two different targets = unclear, unless one is a known ATS.
  const follow = (() => {
    // The site's own job search (SuccessFactors: keyword and location above every posting) is no application form.
    if (board || account || inputs.filter(e => /^(text|email|tel|file|textarea)$/.test(e.type) && !e.closest('[role=search]')).length >= 2) return '';
    const ats = /(^|\.)(greenhouse\.io|ashbyhq\.com|lever\.co|myworkdayjobs\.com|workable\.com|applytojob\.com|icims\.com|smartrecruiters\.com|bamboohr\.com|jobvite\.com)$/i;
    const never = /(^|\.)(linkedin\.com|indeed\.[a-z.]+|facebook\.com|twitter\.com|x\.com|google\.com|aiapply\.co)$/i;
    const site = h => h.toLowerCase().split('.').slice(-2).join('.');
    const frame = [...document.querySelectorAll('iframe')].map(f => f.src || '')
      .find(u => /^https:\/\/(job-)?boards(\.eu)?\.greenhouse\.io\/embed\/job_app\?/i.test(u) && /[?&]token=\d+/.test(u));
    if (frame) {                       // without its validityToken, which expires
      const f = new URL(frame);
      return `${f.origin}${f.pathname}?for=${encodeURIComponent(f.searchParams.get('for') || '')}&token=${f.searchParams.get('token')}`;
    }
    // Breezy: the posting's "Apply To Position" opens the form at the same address + /apply.
    if (/\.breezy\.hr$/i.test(location.hostname) && /^\/p\/[^/]+\/?$/.test(location.pathname) &&
      all('a,button').some(b => says(b, /^apply( to (this )?position| now)?$/i))) return location.origin + location.pathname.replace(/\/$/, '') + '/apply';
    // Eightfold (Netflix): "Apply now" is a button without an address; its form stands at /careers/apply?pid=<job>.
    const pid = location.pathname.match(/^\/careers\/job\/(\d+)/)?.[1];
    if (pid && all('button.position-apply-button').some(vis)) return `${location.origin}/careers/apply?pid=${pid}`;
    const found = new Map(), own = new Map();
    // The same site's next page counts only when its address names this very job (a long number or id of this address).
    const ids = (location.pathname + location.search).match(/[0-9a-f]{8}-[0-9a-f-]{27}|\d{4,}/gi) || [];
    for (const a of all('a[href]').filter(vis)) {
      const t = (a.innerText || '').replace(/[^\w\s'\u2019]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!/^(apply( now| here| online)?|apply (for|to) (this |the )?(job|position|role)|apply (on|at) (the )?(company|employer)(['\u2019]?s)? (web)?site)$/i.test(t)) continue;
      let u; try { u = new URL(a.href); } catch (e) { continue; }
      if (u.protocol !== 'https:' || never.test(u.hostname)) continue;
      if (/(^|\.)myworkdayjobs\.com$/i.test(location.hostname) && /\/apply\/?$/i.test(u.pathname)) return u.origin + u.pathname.replace(/\/$/, '') + '/applyManually';
      if (/(^|\.)ashbyhq\.com$/i.test(location.hostname) && u.origin + u.pathname === location.origin + location.pathname.replace(/\/$/, '') + '/application') return u.href;
      // The page draws its form itself: only the part after "#" changes (Motional).
      if (u.origin + u.pathname + u.search === location.origin + location.pathname + location.search && u.hash !== location.hash && /\/apply\/?$/i.test(u.hash) && ids.some(i => u.hash.includes(i))) own.set(u.href, u);
      else if (site(u.hostname) !== site(location.hostname)) found.set(u.origin + u.pathname, u);
      else if (u.pathname + u.search !== location.pathname + location.search && ids.some(i => (u.pathname + u.search).includes(i))) own.set(u.origin + u.pathname + u.search, u);
    }
    const list = [...found.values()], known = list.filter(u => ats.test(u.hostname));
    const pick = list.length === 1 ? list[0] : known.length === 1 ? known[0] :
      !list.length && own.size === 1 ? [...own.values()][0] : null;
    return pick ? pick.href : '';
  })() || undefined;
  // Built In: its Apply button only asks for a code sent to the person's phone.
  const phoneCheck = all('button,a').some(b => vis(b) && /verify your phone( number)? to apply/i.test(`${b.getAttribute('aria-label') || ''} ${b.innerText || ''}`)) || undefined;
  const errors = [...new Set(all('[role=alert]').filter(e => e.getClientRects().length).map(e => (e.innerText || '').replace(/\s+/g, ' ').trim()).filter(t => t.length > 3 && t.length < 2000).map(t => t.slice(0, 300)))].slice(0, 8);
  const closed = !inputs.length && /\b(this|the) (job|position|role|posting|job posting|requisition)( posting)? (is|has been|was) (no longer (available|open|active|accepting applications)|closed|filled|expired|removed)\b/i.test((document.body?.innerText || '').slice(0, 3000)) || undefined;
  // Workday keeps the files of an earlier visit, and each visit uploads the resume again.
  const files = all('[data-automation-id="file-upload-item"]').map(e => (e.querySelector('[data-automation-id="file-upload-item-name"]')?.innerText || '').trim());
  const sameFiles = files.length > 1 && files[0] && files.every(n => n === files[0]) ? { name: files[0], n: files.length } : undefined;
  // Paycom lists what it misses at the very end: "1 Error Personal Information - Referral Source".
  const payErr = pay && document.body.innerText.replace(/\s+/g, ' ').match(/\b\d+ Errors? ((Personal Information|Education|Employment|(Professional|Personal) References?|Questions|Authorization|Voluntary)\b.{0,300})$/);
  if (payErr) errors.push(payErr[1]);
  return { sameFiles, closed, errors, url: location.href.slice(0, 150), inputs: inputs.length, asGuest, applyBox, trackBox, account, phoneCheck, resumeAsk: (!!document.querySelector('.upload-resume-dropzone') && all('[role=dialog] button').some(b => vis(b) && /^i acknowledge$/i.test((b.innerText || '').trim()))) || undefined, cookieBar: all('#onetrust-banner-sdk').some(vis) || all('#onetrust-banner-sdk button').some(vis) || undefined, board, follow, title: document.title.slice(0, 80),
    emptyRequired: [...new Set(empty.map(lab))].slice(0, 30),
    panel: document.querySelector('[data-brightstar-autofill-panel]')?.innerText.slice(0, 800),
    checkAsked: (asksCheck && kinds.length > 0) || undefined, captcha: kinds.length > 0, captchaSolved: solved.length > 0 || undefined,
    captchaLater: (kinds.length > 0 && !open && !kinds.includes('block-page') && inputs.length >= 2) || undefined, captchaKind: kinds.join('+') || undefined, captchaIdle: idle.join('+') || undefined, captchaLikely,
    deepRoots: roots.length > 1 ? roots.length - 1 : undefined,
    buttons: all('button,input[type=submit],a[role=button]').filter(vis).map(b => (b.innerText || b.value || b.getAttribute('aria-label') || b.getRootNode().host?.innerText || '').trim().slice(0, 40)).filter(Boolean).slice(0, 15) }; }
