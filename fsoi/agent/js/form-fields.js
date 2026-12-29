(pick) => {
  // Read-only. Lists the visible form fields of an apply tab (page, open shadow roots, same-origin iframes).
  // pick = {i, option?} -> scrolls that field (or one radio/checkbox option of it) into view and returns its
  // centre in top-window coordinates, so the agent can click it with real input events.
  // Only the whitelisted kinds below are listed: secret fields are never read.
  const roots = [], seenRoots = new Set();      // TEKsystems (Salesforce) nests 25 deep, and one part can be reached in two ways
  const walk = (root, depth) => {
    if (!root || depth > 40 || roots.length > 3000 || seenRoots.has(root)) return;
    roots.push(root); seenRoots.add(root);
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
      else if (el.tagName === 'IFRAME') { try { if (el.contentDocument) walk(el.contentDocument, depth + 1); } catch (e) {} }
    }
  };
  walk(document, 0);
  const TEXT = new Set(['text', 'email', 'tel', 'url', 'number', 'date', 'search', 'month', '']);
  const vis = e => e.offsetParent !== null || e.id === 'resumator-resume-value' && !!document.querySelector('#resumator-resume')?.offsetParent || e.id === 'fileData-resume' && !!document.querySelector('#easyApplyForm') || (e.type === 'file' && e.closest('label,div')?.offsetParent !== null);
  const clean = t => (t || '').replace(/\s+/g, ' ').trim();
  const byId = (e, id) => { try { return e.getRootNode().getElementById?.(id) || e.ownerDocument.getElementById(id); } catch (x) { return null; } };
  // Ashby: the question and its "required" mark sit on the entry around the controls, not on the input.
  const entry = e => e.closest('[class*="fieldEntry"],[data-field-path]');
  const title = e => entry(e)?.querySelector('.ashby-application-form-question-title,label[class*="_heading_"]');
  const lead = e => entry(e)?.querySelector('input:not([type=file]),select,textarea,button[class*="_option_"]');
  const marked = e => { const l = lead(e); return !!l && (l === e || (!!e.name && l.name === e.name)) && /(^|_|\s)required/i.test(title(e)?.className || ''); };
  // Workday: the question is the legend or label of the field around the control ("Select One Required" is the button's own).
  const wdQ = e => { const w = e.closest('[data-automation-id^="formField"]'); return clean(w?.querySelector('legend,label')?.innerText); };
  // Workday: one entry of a list ("Education 2"). Which job or school it is says which answers belong there.
  const entryOf = e => {
    const g = e.closest('[role=group][aria-labelledby]:not([data-automation-id="dateInputWrapper"])');
    const name = clean(byId(e, g?.getAttribute('aria-labelledby') || '')?.innerText);
    if (!/^(work experience|education|languages?) ?\d+$/i.test(name)) return undefined;
    const part = n => { const w = g.querySelector(`[data-automation-id="formField-${n}"]`);
      return clean(w?.querySelector('[data-automation-id="selectedItem"]')?.innerText || [...(w?.querySelectorAll('input') || [])].map(x => x.value).find(Boolean)); };
    return { name, title: part('jobTitle'), company: part('companyName'), school: part('school') || part('schoolName') };
  };
  // Gravity UI (Nebius): the dropdown is a button, its hint is a placeholder part, and the label may point to an id nothing has.
  const gsel = e => e.tagName === 'BUTTON' && e.getAttribute('role') === 'combobox' && !!e.closest('.g-select,[class*="select-control"]');
  const boxQ = e => { for (let n = e.parentElement, i = 0; n && i < 6; n = n.parentElement, i++) {
    const ls = n.querySelectorAll('label'); if (ls.length) return ls.length === 1 ? clean(ls[0].innerText) : '';
  } return ''; };
  const labelOf = e => {
    if (gsel(e) && !e.labels?.length) { const q = boxQ(e); if (q) return q.slice(0, 1500); }
    const lb = e.getAttribute('aria-labelledby');
    const cands = [e.labels?.[0]?.innerText, lb && lb.split(/\s+/).map(id => byId(e, id)?.innerText || '').join(' '),
      e.getAttribute('aria-label'), e.closest('fieldset')?.querySelector('legend')?.innerText,
      e.closest('[role=group],[role=radiogroup]')?.getAttribute('aria-label'), title(e)?.innerText, e.placeholder, e.name, e.id];
    const own = cands.map(clean).find(t => t.replace(/[*\s]/g, '')) || '';
    // A Workday button is named "<question> <chosen> Required", sometimes without the question: that name changes with the answer.
    const bare = e.tagName === 'BUTTON' && own.replace(/\s*required$/i, '') === clean(e.innerText);
    return (bare && wdQ(e) || own).slice(0, 1500);
  };
  const optLabel = e => clean(e.labels?.[0]?.innerText || e.getAttribute('aria-label') || e.value).slice(0, 100);
  // Ant Design (Dayforce): the label of the form item around the buttons is the question.
  const antQ = e => e.closest('.ant-radio-group,.ant-checkbox-group')?.closest('.ant-form-item')?.querySelector('.ant-form-item-label label')?.innerText;
  const groupQ = e => clean(antQ(e) || title(e) && lead(e)?.name === e.name && title(e).innerText || e.closest('fieldset')?.querySelector('legend')?.innerText ||
    e.closest('[role=radiogroup],[role=group]')?.getAttribute('aria-label') ||
    byId(e, e.closest('[role=radiogroup],[role=group]')?.getAttribute('aria-labelledby') || '')?.innerText ||
    e.closest('fieldset,[role=radiogroup],[role=group],.field,.form-group,li,div')?.querySelector('label,legend,p,span')?.innerText || e.name).slice(0, 1500);
  // SmartRecruiters: the question's words are spread over the shadow parts of the box around the control.
  const words = n => {
    if (n.nodeType === 3) return n.data;
    if (n.nodeType !== 1 && n.nodeType !== 11 || /^(STYLE|SCRIPT|SVG|SPL-SELECT-OPTION|SPL-ICON|SPL-BUTTON|SPL-TAGS-LIST)$/i.test(n.tagName || '') || n.getAttribute?.('role') === 'alert') return '';
    if (n.tagName === 'SLOT' && n.assignedNodes().length) return n.assignedNodes().map(words).join(' ');
    return [...(n.shadowRoot || n).childNodes].map(words).join(' ');
  };
  const srQ = e => {
    for (let n = e.getRootNode().host, i = 0; n && i < 8; i++) {
      const box = n.closest('spl-checkbox,[data-test="question-container"]');
      if (box) return clean(words(box)).replace(/\s*(\d+ \/ \d+|Unselect all values)$/, '').slice(0, 1500);
      n = n.getRootNode().host;
    }
    return '';
  };
  // Taleo: a red star picture in the label is the only "required" mark, and the id names the entry and the field.
  const taleo = /(^|\.)taleo\.net$/i.test(location.hostname);
  const starred = e => { const id = e.id.replace(/\.(month|year)$/, '');
    if ([...document.querySelectorAll('label .mandatory-img,label .requiredimg')].some(i => i.closest('label').htmlFor === id)) return true;
    for (let s = e.closest('fieldset'), n = 0; s && n < 3; s = s.parentElement?.closest('fieldset'), n++) if (s.querySelector(':scope > legend .mandatory-img,:scope > legend .requiredimg')) return true;
    return false; };
  const listed = e => { const m = /-(\d+)-frm[-:]dv_cs_(education|experience)_(\w+?)(?:\.(month|year))?$/.exec(e.id);
    return m && { name: `${m[2] === 'education' ? 'Education' : 'Work Experience'} ${+m[1] + 1}`, part: m[3] + (m[4] ? '.' + m[4] : '') }; };
  // Meta marks nothing as required and names no radio button: the group around the choices is the question.
  const meta = /(^|\.)metacareers\.com$/i.test(location.hostname);
  const metaBox = e => meta && /^(radio|checkbox)$/.test(e.type) && e.closest(e.type === 'radio' ? '[role=radiogroup]' : '[role=group]');
  // SuccessFactors: which job or school a box belongs to is the place of its row in the section around it.
  const sfs = /(^|\.)(successfactors\.(com|eu)|sapsf\.com)$/i.test(location.hostname);
  const rowOf = (e, name) => {
    let h = e; while (h && !/_sectionComponent$/.test(h.id || '')) h = h.parentElement || h.getRootNode().host;
    const box = h?.closest('.rcmFormSection'), head = clean(box?.innerText), kind = /^previous employment/i.test(head) ? 'Work Experience' : /^education\b/i.test(head) ? 'Education' : '';
    const part = [[/^company/i, 'Employer'], [/^title/i, 'JobFunction'], [/^start date/i, 'BeginDate.day'], [/^end date/i, 'EndDate.day'], [/^institution/i, 'Institution'], [/^highest degree/i, 'StudyLevel'], [/^major/i, 'Program'], [/^city/i, 'City']].find(x => x[0].test(name))?.[1] || '';
    return kind && { name: `${kind} ${[...box.querySelectorAll('[id$="_sectionComponent"]')].indexOf(h) + 1}`, part, box: box.id };
  };
  // TEKsystems (Salesforce): every control sits alone in a part of its own; the question and the name stand some parts further out.
  const outer = (e, tag) => { for (let h = e.getRootNode().host, i = 0; h && i < 8; h = h.getRootNode().host, i++) if (h.tagName === tag) return h; return null; };
  const deepAll = (root, sel) => [...root.querySelectorAll(sel), ...[...root.querySelectorAll('*')].flatMap(x => x.shadowRoot ? deepAll(x.shadowRoot, sel) : [])];
  const tekNames = { firstName: 'First Name', lasttName: 'Last Name', lastName: 'Last Name', phone: 'Phone Number', email: 'Email Address', street1: 'Street Address', city: 'City', zipcode: 'Zip/Postal Code',
    state: 'State', country: 'Country', phoneType: 'Phone Type' };
  // Paycom: "2 * . Can you provide ...?" stands some boxes above the controls, which have only a number for a name.
  const paycom = /(^|\.)paycomonline\.net$/i.test(location.hostname);
  const payQ = e => { for (let n = e, i = 0; n.parentElement && i < 16; n = n.parentElement, i++) {
    const before = clean([...n.parentElement.children].slice(0, [...n.parentElement.children].indexOf(n)).map(x => x.innerText).join(' ')), m = before.match(/^\d+\s*(\*?)\s*\.\s*(.+)/);
    if (m) return { q: m[2].slice(0, 1500), must: !!m[1] };
  } return null; };
  const fields = [], seen = new Set();
  for (const r of roots) for (const e of r.querySelectorAll('input,select,textarea,spl-radio-group,[role=combobox],ul.cx-select-pills-container[role=radiogroup],[data-automation-id^="formField"] button[aria-haspopup=listbox],button.slds-button[aria-haspopup=true]')) {
    const choice = e.type === 'checkbox' && [...(entry(e)?.querySelectorAll('button[class*="_option_"]') || [])].some(vis);   // Ashby hides the box behind Yes / No
    if (seen.has(e) || !(vis(e) || choice)) continue;
    // react-select's own "required" helper; but Workable hides the real radio behind its YES / NO the same way
    if (e.getAttribute('aria-hidden') === 'true' && e.tabIndex < 0 && !(e.type === 'radio' && e.closest('[role=radio]'))) continue;
    const tag = e.tagName.toLowerCase(), type = (e.getAttribute('type') || '').toLowerCase();
    const required = e.required || e.getAttribute('aria-required') === 'true' || (type !== 'file' && marked(e));
    let f = null;
    const tekQ = outer(e, 'C-AS-APPLY-QUESTION'), tekMenu = tag === 'button' && outer(e, 'C-LWC-DROP-DOWN-MENU');
    if (tag === 'button' && e.matches('.slds-button') && !tekMenu) continue;
    const yesNo = type === 'checkbox' ? [...(entry(e)?.querySelectorAll('button[class*="_option_"]') || [])] : [];
    if (yesNo.length) f = { kind: 'radio', question: clean(title(e)?.innerText).slice(0, 1500), options: yesNo.map(b => clean(b.innerText)),
      empty: !yesNo.some(b => /_active_/.test(b.className) || b.getAttribute('aria-pressed') === 'true'), els: yesNo, value: clean(yesNo.find(b => /_active_/.test(b.className) || b.getAttribute('aria-pressed') === 'true')?.innerText),
      required: required || /(^|_|\s)required/i.test(title(e)?.className || '') };
    else if (tekQ && /^(radio|checkbox)$/.test(type)) {
      const els = deepAll(tekQ.shadowRoot, `input[type=${type}]`), h = tekQ.shadowRoot.querySelector('.as-question-title');
      els.forEach(x => seen.add(x));
      f = { kind: type, question: clean(h?.innerText).replace(/\s*\*$/, '').slice(0, 1500), options: els.map(optLabel), empty: !els.some(x => x.checked), els,
        value: type === 'radio' ? optLabel(els.find(x => x.checked) || els[0]) : undefined, required: required || /\*\s*$/.test(clean(h?.innerText)) };
    }
    else if (tekMenu) {
      const box = tekMenu.shadowRoot, said = clean(box.querySelector('lightning-button-menu')?.getAttribute('label')), id = tekMenu.getAttribute('data-id') || '';
      f = { kind: 'combobox', question: tekNames[id] || clean(box.querySelector('.labelTextDropDown')?.childNodes[0]?.data) || id, empty: !said || /^select\b/i.test(said), value: /^select\b/i.test(said) ? '' : said, els: [e],
        required: !!box.querySelector('.asterisk') };
    }
    else if (tag === 'spl-radio-group') {      // SmartRecruiters' own radio buttons: no input behind them
      const els = [...e.querySelectorAll('spl-radio')], box = e.closest('[data-test="question-container"]');
      if (els.length) f = { kind: 'radio', question: clean(box?.innerText).replace(/\s*\(definitions\)$/, '').slice(0, 1500), options: els.map(o => clean(o.getAttribute('label') || o.innerText)),
        empty: !els.some(o => o.checked || o.getAttribute('aria-checked') === 'true'), els, required: e.hasAttribute('required') };
    }
    else if (tag === 'ul') {                   // Oracle Recruiting: one button per answer
      const els = [...e.querySelectorAll('button[role=radio]')];
      if (els.length) f = { kind: 'radio', question: clean(e.getAttribute('aria-label')), options: els.map(o => clean(o.innerText)), els,
        empty: !els.some(o => o.getAttribute('aria-checked') === 'true'), required: !!e.closest('.input-row')?.querySelector('.input-row__label--required') };
    }
    else if (tag === 'select') f = { kind: 'select', options: [...e.options].map(o => clean(o.text)).filter(Boolean).slice(0, 60),
      empty: !e.value || e.selectedIndex <= 0 && /select|choose|--/i.test(e.options[0]?.text || ''), value: clean(e.selectedOptions[0]?.text), els: [e] };
    else if (e.getAttribute('role') === 'spinbutton' && e.closest('[data-automation-id="dateInputWrapper"]')) {
      // Workday date: Month / Day / Year boxes that are one answer.
      const all = [...e.closest('[data-automation-id="dateInputWrapper"]').querySelectorAll('input[role=spinbutton]')];
      all.forEach(x => seen.add(x));
      f = { kind: 'date', question: wdQ(e) || labelOf(e), els: all, parts: all.map(x => clean(x.getAttribute('aria-label'))),
        empty: all.some(x => !x.value && !/\d/.test(x.getAttribute('aria-valuetext') || '')), required: required || all.some(x => x.getAttribute('aria-required') === 'true') };
    }
    else if (tag === 'textarea') f = { kind: 'textarea', empty: !e.value, words: (e.value.match(/\S+/g) || []).length, els: [e] };
    else if (type === 'radio' || type === 'checkbox') {
      // Ashby: a "select up to 5" list gives every box its own name; the entry around them is the question.
      // Workday's tick boxes have no name at all; the field around them is the question.
      const wd = e.closest('[data-automation-id^="formField"]');
      const boxes = type === 'checkbox' ? [...((entry(e) || wd || e.closest('.ant-checkbox-group'))?.querySelectorAll('input[type=checkbox]') || [])] : [];
      const mb = metaBox(e);
      const grp = mb ? [...mb.querySelectorAll(`input[type=${type}]`)] : boxes.length > 1 ? boxes : e.name ? [...e.getRootNode().querySelectorAll(`input[name="${CSS.escape(e.name)}"]`)] : [e];
      grp.forEach(g => seen.add(g));
      f = { kind: type, question: grp.length > 1 && wd && wdQ(e) || groupQ(e), options: grp.map(optLabel), empty: !grp.some(g => g.checked), els: grp, value: type === 'radio' ? optLabel(grp.find(g => g.checked) || grp[0]) : undefined,
        required: required || grp.some(g => g.required || g.getAttribute('aria-required') === 'true') };
    } else if (type === 'file') {
      f = { kind: 'file', empty: !(e.files && e.files.length), els: [e] };
      // Workday empties the input again after the upload; the file then shows as a row in the same field.
      const cv = e.closest('[data-automation-id^="formField"][data-fkit-id="resumeAttachments--attachments"]');
      if (cv) Object.assign(f, { resume: '[data-fkit-id="resumeAttachments--attachments"] input[type=file]', question: 'Resume/CV', required: /\*/.test(cv.querySelector('label')?.textContent || ''),
        empty: f.empty && !cv.querySelector('[data-automation-id="file-upload-item"],[data-automation-id="delete-file"]') && !/\.(pdf|docx?)\b/i.test(cv.innerText) });
      // Greenhouse: the "required" mark sits on the group, or is only a star behind its name (Motional); an attached file takes the input's place.
      const gh = e.id === 'resume' && e.closest('.file-upload[aria-labelledby="upload-label-resume"]');
      if (gh) Object.assign(f, { resume: '#resume', question: 'Resume/CV', required: gh.getAttribute('aria-required') === 'true' || /\*\s*$/.test(document.getElementById('upload-label-resume')?.textContent || ''),
        empty: f.empty && !/\.(pdf|docx?|txt|rtf)\b/i.test(gh.innerText) });
      // Eightfold (Netflix): the box names the file once it is there; before that it lists only the endings it takes.
      // JazzHR keeps its file box hidden until "Attach resume" is pressed.
      const jazz = e.id === 'resumator-resume-value' && e.closest('#resumator-resume');
      if (jazz) Object.assign(f, { resume: '#resumator-resume-value', question: 'Resume/CV', required: !!jazz.querySelector('label .asterisk'),
        empty: f.empty && !document.querySelector('#resumator-two-stage-resume-toggle')?.offsetParent && !document.querySelector('#resumator-resumetext-value')?.value.trim() });
      const drop = e.closest('.upload-resume-dropzone');
      if (drop) Object.assign(f, { resume: '.upload-resume-dropzone input[type=file]', question: 'Resume/CV', required: true, empty: f.empty && !/[\w)-]\.(pdf|docx?|txt|rtf)\b/i.test(drop.innerText) });
      // Ashby empties the input as well; the box around it names the file.
      const ash = e.closest('.ashby-application-form-field-entry');
      if (ash) {
        const name = clean((ash.innerText.match(/[^\n]+\.(pdf|docx?|txt|rtf)\b/i) || [''])[0]);
        Object.assign(f, { empty: f.empty && !name, value: name });
        if (e.id === '_systemfield_resume') f.resume = '#_systemfield_resume';
        if (e.id === 'cover_letter') f.cover = '#cover_letter';
      }
      // TEKsystems: the file's name takes the place of "Click to browse & upload".
      const tek = outer(e, 'C-LWC-FILE-UPLOAD') || e.getRootNode().host?.tagName === 'C-LWC-FILE-UPLOAD' && e.getRootNode().host;
      if (tek) Object.assign(f, { resume: 'deep: input[type=file][id^="file-upload-input"]', question: 'Resume/CV', required: true, empty: f.empty && !/[\w)-]\.(pdf|docx?|txt|rtf)\b/i.test(tek.shadowRoot.textContent.replace(/<style.*?<\/style>/gs, '')) });
      // SmartRecruiters: the box under "Resume", not the one above it that only fills the form from a file.
      const sr = e.getRootNode().host?.closest?.('[data-test="resume-upload-container"]');
      if (sr) Object.assign(f, { resume: 'spl-dropzone[data-test="resume-upload"] >>> input[type=file]', question: 'Resume/CV',
        empty: f.empty && !/\.(pdf|docx?|txt|rtf)\b/i.test(words(sr)) });
    }
    else if (gsel(e)) { const said = e.querySelector('[class*="placeholder"]') ? '' : clean(e.innerText);
      f = { kind: 'combobox', empty: !said, els: [e], required }; }
    else if (tag === 'button') f = { kind: 'combobox', empty: !clean(e.innerText) || /^select one$/i.test(clean(e.innerText)), els: [e],     // Workday
      required: required || /\brequired$/i.test(e.getAttribute('aria-label') || '') };
    else if (e.closest('[data-automation-id="multiSelectContainer"]')) f = { kind: 'combobox', els: [e], inputType: type || 'text',
      empty: !/\b[1-9]\d* items? selected/i.test(e.closest('[data-automation-id="multiSelectContainer"]').textContent) };
    else if (e.getAttribute('role') === 'combobox' || tag === 'input' && TEXT.has(type)) {
      const isCombo = e.getAttribute('role') === 'combobox';
      const picked = isCombo && !!e.closest('[class*="__control"],[class*="-control"]')?.querySelector('[class*="single-value"],[class*="singleValue"],[class*="multi-value"],[class*="multiValue"]');
      f = { kind: isCombo ? 'combobox' : 'text', empty: !e.value && !picked, els: [e], inputType: type || 'text' };
      // What the bot chose, for the few questions it is known to answer wrongly.
      const known = /\bpronouns?\b|\bcountr(y|ies)\b.*\bright to work\b|\bcuba\b.*\biran\b/i;
      if (known.test(labelOf(e))) Object.assign(f, { value: isCombo ? clean(e.closest('[class*="__control"],[class*="-control"]')?.querySelector('[class*="single-value"],[class*="singleValue"]')?.innerText) : e.value.slice(0, 60) });
      // SmartRecruiters' postal code: typed text alone is refused, one of its suggestions has to be chosen.
      const ac = e.getRootNode().host?.getRootNode().host;
      if (isCombo && ac?.tagName === 'SPL-AUTOCOMPLETE' && /^location-/.test(ac.getAttribute('data-sr-id') || '')) Object.assign(f, { suggest: true, empty: !e.value || ac.classList.contains('ng-invalid') });
    }
    if (!f) continue;
    // Oracle Recruiting's address: one of its suggestions has to be chosen, and that fills city, state and postal code.
    if (e.closest('.geo-hierarchy-form-element') && /^(addressLine1|city|region2|postalCode)$/.test(e.name)) Object.assign(f, { required: true, ...(e.name === 'addressLine1' ? { suggest: true, street: true, empty: !e.value || !document.querySelector('.address-form input[name=city]')?.value } : {}) });
    // Ant Design (Dayforce): the choice stands beside its search box, which stays empty.
    const ant = f.kind === 'combobox' && e.closest('.ant-select');
    if (ant) { const said = clean(ant.querySelector('.ant-select-selection-item')?.innerText); Object.assign(f, { empty: !said, value: said, long: ant.classList.contains('ant-select-show-search') || undefined }); }
    // Dayforce: "Additional Details" belongs to the source chosen above it.
    if (/_candidateSourceDescription$/.test(e.id)) f.question = 'How did you hear about this job? Additional Details';
    // Dayforce: Submit does not go on without this box, though nothing marks it as required.
    if (e.id === 'jobPostingApplication_userAcknowledged') f.required = true;
    // Built In: the resume saved in the account is chosen already, its upload box is hidden, and the city comes from the account.
    if (/(^|\.)builtin\.com$/i.test(location.hostname)) {
      if (e.id === 'fileData-resume') { const said = clean(document.querySelector('#easyApplyForm input[name=resume]:checked')?.closest('label')?.innerText || document.querySelector('#easyApplyForm input[name=resume]:checked')?.closest('label')?.textContent);
        Object.assign(f, { resume: '#fileData-resume', question: 'Resume/CV', required: true, swap: true, value: said,
          fresh: [...document.querySelectorAll('#easyApplyForm label')].some(l => l.offsetParent && /^save this resume to my built in profile$/i.test(clean(l.innerText))),   // uploaded on this very page
          empty: f.empty && !said }); }
      if (e.id === 'locationDropdownInput-EasyApply') Object.assign(f, { town: true, value: e.value });
    }
    if (sfs) {
      const name = labelOf(e).replace(/^\W+/, ''), at = rowOf(e, name);
      f.question = at ? `${at.name}: ${name}` : name;
      if (e.placeholder === 'MM/DD/YYYY') f.day = true;
      if (at) Object.assign(f, { listed: at, value: e.value });
      if (f.kind === 'combobox') Object.assign(f, { value: e.value });
      if (/^home phone/i.test(name) && roots.some(r => [...r.querySelectorAll('input')].some(x => /area code/i.test(labelOf(x))))) f.split = true;
    }
    if (meta) {
      const mb = metaBox(e), own = mb && clean(byId(e, (mb.getAttribute('aria-labelledby') || '').split(/\s+/)[0])?.innerText || mb.getAttribute('aria-label'));
      if (mb && e.type === 'radio') Object.assign(f, { question: own || f.question, required: own !== 'Select an option' });     // that one: how to sign in to an account nobody has to make
      if (mb && e.type === 'checkbox') Object.assign(f, { question: 'Locations where you would like to apply', required: true });
      if (type === 'file') { let b = e; for (let i = 0; i < 6 && b.parentElement; i++) b = b.parentElement;
        Object.assign(f, { resume: 'input[type=file]', question: 'Resume/CV', required: true, empty: f.empty && !/[\w)-]\.(pdf|docx?)\b/i.test(b.innerText) }); }
      if (tag === 'input' && f.kind === 'combobox') {        // what is chosen leaves the list and stands beside the box as a button
        let b = e; for (let i = 0; i < 3 && b.parentElement; i++) b = b.parentElement;
        const tags = [...b.querySelectorAll('[role=button],button')].map(t => clean(t.innerText)).filter(Boolean);
        Object.assign(f, { empty: !tags.length, value: tags.join(' | ') });
      }
      if (/^(text|combobox)$/.test(f.kind) && !/^website\b/i.test(labelOf(e))) f.required = true;
    }
    // SmartRecruiters: the box is called only "*"; what it is about (the privacy notice) stands in the box around it.
    if (e.id === 'noPolicy' && /(^|\.)smartrecruiters\.com$/i.test(location.hostname)) Object.assign(f, { question: clean(e.getRootNode().host?.innerText).slice(0, 1500) || f.question, options: ['I acknowledge'] });
    // Dayforce refuses the slash of "N/A" in a name.
    if (/^jobPostingApplication_personalInfo_\w*name$/i.test(e.id)) Object.assign(f, { letters: true, empty: f.empty || e.value.includes('/') });
    // Breezy: the question stands above its controls; the chosen file's name stands on the Upload Resume button.
    if (/\.breezy\.hr$/i.test(location.hostname)) {
      const q = clean(e.closest('li.question')?.querySelector('h3')?.innerText);
      if (q) f.question = q.slice(0, 1500);
      if (e.id === 'main-attachment') Object.assign(f, { resume: '#main-attachment', question: 'Resume/CV',
        empty: f.empty && !/\.(pdf|docx?|txt|rtf)\b/i.test(document.querySelector('.apply-buttons a.resume')?.innerText || '') });
    }
    if (taleo) {
      if (tag === 'select') f.empty = !e.value || e.value === '-1';
      f.required = required || starred(e);
      f.listed = listed(e) || undefined;
      f.question = (f.question || labelOf(e)).replace(/\s*\.\s*Required$/i, '');
      if (f.listed) Object.assign(f, { question: `${f.listed.name}: ${f.listed.part.startsWith('CurrentEmployer') ? 'Current Job' : /\./.test(f.listed.part) ? f.listed.part.replace(/^(Begin|End)Date\./, '$1 date ') : f.question}`,
        value: f.empty ? '' : tag === 'select' ? clean(e.selectedOptions[0]?.text) : e.type === 'checkbox' ? 'Yes' : e.value });
    }
    // SmartRecruiters' menu for several choices: the input stays empty, each choice is a tag beside it.
    for (let h = e.getRootNode().host, i = 0; h && i < 4 && f.kind === 'combobox'; h = h.getRootNode().host, i++) if (h.tagName === 'SPL-MULTISELECT-AUTOCOMPLETE') {
      const tags = [...(h.shadowRoot?.querySelectorAll('spl-tags-list') || [])].flatMap(l => [...(l.shadowRoot?.querySelectorAll('spl-tag[label]') || [])]).map(t => clean(t.getAttribute('label')));
      Object.assign(f, { empty: !tags.length, value: tags.join(' | ') });
    }
    const tekBox = f.kind === 'text' && outer(e, 'C-LWC-TEXT-INPUTS')?.getAttribute('data-id');       // its only label is an example ("90210")
    if (tekBox) f.question = tekNames[tekBox] || labelOf(e);
    // TEKsystems careers: the country code has a box of its own, and Next does not go on with "+1 ..." in this one.
    if (e.id === 'phoneWidget1.phoneNumber') Object.assign(f, { national: true, empty: f.empty || /^\s*\+/.test(e.value) });
    const pq = paycom && (/^questions-/.test(e.name || e.id || '') || tag === 'textarea') && payQ(e);
    if (pq) Object.assign(f, { question: pq.q, required: pq.must });
    const pu = pq && (e.id || '').match(/^questions-\d+-field-(month|day|year)$/);      // one question, three boxes
    if (pu) Object.assign(f, { question: `${pq.q} (${pu[1]})`, unit: pu[1] });
    if (paycom && e.id === 'personal-information-referral-source-field') Object.assign(f, { required: true, empty: !clean(e.selectedOptions[0]?.text).replace(/^Referral Source$/, '') || undefined, question: 'How did you hear about this job? (Referral Source)' });
    if (paycom && e.id === 'personal-information-state-field') f.required = true;      // not marked; without it Submit does nothing
    // Its city and ZIP boxes for a past job, school or reference are not about the person's home: named after whom they belong to.
    const pe = paycom && (e.id || '').match(/^(employment|education|(?:personal-)?reference)-(?!has-opted).*-field-(\d+)/);
    if (paycom && f.kind === 'radio' && /^opt in for texts/i.test(f.question || '')) f.required = true;        // not marked, yet "Entry must be provided"
    if (paycom && /-middle-name-field$/.test(e.id || '') && /\d/.test(e.value)) f.empty = true;      // a street address got in there
    if (pe) {
      const who = document.getElementById(`${pe[1]}-${pe[1] === 'employment' ? 'employer' : 'institution'}-name-field-${pe[2]}`)?.value?.trim() || (/reference/.test(pe[1]) ? 'Reference' : pe[1] === 'employment' ? 'Employer' : 'School');
      Object.assign(f, { of: who, question: `${who}: ${labelOf(e)}` });
      const sp = e.id.match(/^(?:employment|education)-(city|state|zipcode)-field-\d+$/);
      if (sp) Object.assign(f, { spot: sp[1], value: tag === 'select' ? clean(e.selectedOptions[0]?.text) : e.value });
      const dp = e.id.match(/^(employment|education)-(start|end)-date-field-(\d+)-(month|day|year)$/);
      if (dp) Object.assign(f, { value: e.value, past: { work: dp[1] === 'employment', n: +dp[3], part: dp[2], unit: dp[4], title: document.getElementById(`employment-job-title-field-${dp[3]}`)?.value?.trim() } });
    }
    seen.add(e);
    // Ashby's date box takes a whole date only: a year alone looks filled in, but jumps to December of the year before.
    if (f.kind === 'text' && /ashby-application-form-input-date/.test(e.className)) Object.assign(f, { day: true, empty: !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(e.value.trim()) });
    if (f.kind === 'select' && tag === 'select') f.chosen = clean(e.selectedOptions[0]?.text);
    f.label = f.question || labelOf(e);
    // Lever: the employer's own questions stand beside the controls; the control itself is only called cards[...][field0].
    const lv = /^cards\[/.test(e.name || '') && clean(e.closest('.application-question')?.querySelector('.application-label')?.innerText);
    if (lv) f.label = lv.replace(/\s*\u2731\s*$/, ' *').slice(0, 1500);
    // Lever's resume: the site reads it and fills in boxes of its own, so it counts once that is over.
    if (e.id === 'resume-upload-input') { const li = e.closest('.application-question'), busy = li?.querySelector('.resume-upload-working');
      Object.assign(f, { resume: '#resume-upload-input', question: 'Resume/CV', required: !!li?.querySelector('.required'),
        empty: !clean(li?.querySelector('.filename')?.innerText) && !e.files?.length || !!busy && busy.offsetHeight > 0 }); }
    // Lever's city: only a chosen suggestion counts, typed text alone is wiped after some seconds.
    const place = e.matches('input.location-input') && e.parentElement?.querySelector('input[name=selectedLocation]');
    if (place) Object.assign(f, { city: true, empty: !e.value || !place.value });
    // Greenhouse: the text under a question ("AI Policy") says what one agrees to.
    const more = /^question_/.test(e.id) && clean(document.getElementById(`${e.id}-description`)?.innerText);
    if (more && !f.full) f.full = `${f.label}: ${more}`.slice(0, 1500);
    if (/^\s*(today|yesterday)\b.{0,12}\d:\d\d.*thinking\s*$/i.test(e.value || '')) f.empty = true;        // Apply Assist was read before it had written anything
    // "If you answered Yes, ...": what the question before it was answered with.
    if (/^if (you (answered|selected|said)|yes to the (above|previous|preceding) question)\b/i.test(f.label)) f.before = clean(e.closest('.field-wrapper')?.previousElementSibling?.querySelector('.select__single-value')?.innerText).slice(0, 160) || undefined;
    // Eightfold puts gender, race and orientation under one and the same heading: the choices say which it is.
    if (/^self-id questions$/i.test(f.label) && f.options) f.label += ': ' + (f.options.some(o => /^(wo)?man$/i.test(o)) ? 'gender' : f.options.some(o => /^white\b/i.test(o)) ? 'race and ethnicity' :
      f.options.some(o => /^heterosexual\b/i.test(o)) ? 'sexual orientation' : 'other');
    if (tag === 'button' && f.kind === 'combobox' && !tekMenu) Object.assign(f, { value: f.empty ? '' : clean(e.innerText) });
    if (/^(question_|spl-form-element_)/.test(f.label)) {
      f.label = srQ(e) || f.label;
      if (f.options?.length === 1 && !/\w/.test(f.options[0])) Object.assign(f, { options: ['I agree'] });
    }
    const near = entryOf(e);
    if (near) {
      f.near = near; f.label = `${near.name}: ${f.label}`;
      const w = e.closest('[data-automation-id^="formField"]');
      if (w?.querySelector('[data-automation-id="multiSelectContainer"]')) Object.assign(f, { search: true, value: clean(w.querySelector('[data-automation-id="selectedItem"]')?.innerText) });
    }
    if (f.kind === 'combobox' && tag === 'input' && e.value && /^country code\W*$/i.test(f.label)) Object.assign(f, { value: clean(e.value) });
    if (gsel(e) && /^phone\b/i.test(f.label) && /country/i.test(e.id)) f.label = f.label.replace(/^phone( number)?/i, 'Phone country code');      // the number beside it has the same label
    f.required = f.required ?? required;
    if (/\*\s*\(\s*required\s*\)\s*$/i.test(f.label)) { f.required = true; f.label = clean(f.label.replace(/\s*\*\s*\(\s*required\s*\)\s*$/i, '')); }
    if (!f.required && /\*\s*$/.test(f.label)) f.required = true;
    // Workday: "Acknowledged" under "Terms and Conditions" means nothing without the text above it.
    const terms = e.type === 'checkbox' && e.closest('[data-automation-id="formField-acceptTermsAndAgreements"]')?.closest('[role=group]');
    const said = terms && clean([...terms.querySelectorAll('[data-automation-id="instructionalText"]')].map(x => x.innerText).join(' '));
    if (said) { f.terms = said.length; f.full = `${f.label}: ${said}`.slice(0, 1500); }
    if (f.label.length > 160) { f.full = f.label; f.label = f.label.slice(0, 160); }   // what a long statement says at its end matters
    fields.push(f);
  }
  if (pick) {
    const f = fields[pick.i];
    if (!f) return { found: false };
    const el = pick.option != null ? f.els[pick.option] : f.els[0];
    if (!el) return { found: false };
    const target = (el.type === 'radio' || el.type === 'checkbox') && el.labels?.[0] && el.offsetWidth < 4 ? el.labels[0] : el;
    target.scrollIntoView({ block: 'center', inline: 'center' });
    let { x, y, width, height } = target.getBoundingClientRect();
    if (target.tagName === 'SPL-RADIO') width = Math.min(width, 20);      // as wide as the page; its circle is at the left
    for (let w = target.ownerDocument.defaultView; w && w.frameElement; w = w.parent) {
      const fr = w.frameElement.getBoundingClientRect(); x += fr.left; y += fr.top;
    }
    return { found: true, x: x + width / 2, y: y + height / 2, w: width, h: height, kind: f.kind };
  }
  return { url: location.href.slice(0, 200), title: document.title.slice(0, 100),
    fields: fields.map((f, i) => ({ i, kind: f.kind, label: f.label, full: f.full, required: f.required, empty: f.empty,
      options: f.options, before: f.before, parts: f.parts, near: f.near, value: f.value, search: f.search, resume: f.resume, cover: f.cover, terms: f.terms, suggest: f.suggest, city: f.city, street: f.street, long: f.long, letters: f.letters, swap: f.swap, fresh: f.fresh, day: f.day, split: f.split, national: f.national, of: f.of, past: f.past, spot: f.spot, unit: f.unit, chosen: f.chosen, town: f.town, listed: f.listed, words: f.words, inputType: f.inputType })).slice(0, 300) };
}
