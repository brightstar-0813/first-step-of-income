() => {
  // Read-only (apply tab). The dropdown that has the focus: is its menu open, where is the control (a second click
  // closes it on Greenhouse, where Escape does not), and its options with their centres on screen.
  const sfs = /(^|\.)(successfactors\.(com|eu)|sapsf\.com)$/i.test(location.hostname);      // SuccessFactors
  const shown = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  let a = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;      // SmartRecruiters
  const byId = i => { for (let r = a.getRootNode(); r; r = r.host?.getRootNode()) { const e = r.getElementById?.(i); if (e) return e; } return null; };
  const id = a?.getAttribute?.('aria-controls') || a?.getAttribute?.('aria-owns');
  const own = id && byId(id), grav = !!a?.closest?.('.g-select-popup,.g-select-filter,.g-popup'),
    // Gravity UI (Nebius): the focus is in the search box of the open list; only the button outside knows whether it is open.
    said = grav ? String([...document.querySelectorAll('button[role=combobox][aria-expanded]')].some(b => b.getAttribute('aria-expanded') === 'true')) : a?.getAttribute?.('aria-expanded');
  const bi = a?.id === 'locationDropdownInput-EasyApply' && a.closest('.dropdown')?.querySelector('ul.dropdown-menu');      // Built In
  const sf = a?.getRootNode().host?.tagName === 'LIGHTNING-BUTTON-MENU' && a.getRootNode().host;      // TEKsystems: the choices are parts beside the button
  // In a covered tab a closed Gravity list stays drawn: only the list of the button that is open now counts.
  const opened = [...document.querySelectorAll('button[role=combobox][aria-expanded=true]')], lists = opened.map(o => o.getAttribute('aria-controls')).filter(Boolean);
  const live = e => { const pop = e.closest('.g-select-popup,.g-popup'); if (!pop) return true;
    const box = e.closest('[role=listbox]'); return opened.length > 0 && (!lists.length || !box?.id || lists.includes(box.id)); };
  const inner = e => e.shadowRoot?.querySelector('[role^=menuitem]') || e;
  const all = [...(sf ? [...sf.querySelectorAll('lightning-menu-item')].map(inner) : bi ? bi.querySelectorAll('label.list-group-item') : (own || document).querySelectorAll('[role=option],.select__option[id*="-option-"],spl-select-option,.cx-select__list[role=grid] [role=gridcell]'))].filter(e => live(e) && shown(e) && !e.closest('[aria-label="items selected" i],[data-automation-id="selectedItemList"]')), c = a?.getBoundingClientRect?.();
  // Workday: a button opens the list and Escape closes it (a second click could land on a choice).
  const esc = !!a && (sfs || a.tagName === 'BUTTON' || grav || /^(option|listbox)$/.test(a.getAttribute('role') || ''));
  return { hidden: document.visibilityState === 'hidden' || undefined, shut: (!sfs && said === 'false' && a?.tagName === 'INPUT' && a.getAttribute('role') === 'combobox') || undefined, open: said ? said === 'true' : all.length > 0, x: c ? c.x + c.width / 2 : 0, y: c ? c.y + c.height / 2 : 0, esc, keys: sfs || undefined, css: sf ? '[role^=menuitem]' : undefined, wheel: all.some(e => e.closest('.rc-virtual-list-holder')) || undefined,
    options: all.slice(0, sfs ? 400 : 80).map(e => {
      const r = e.getBoundingClientRect(), box = (e.closest('.rc-virtual-list-holder') || e.closest('[role=listbox],.cx-select__list,.select__menu-list'))?.getBoundingClientRect();
      return { text: (e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 160), x: r.x + r.width / 2, y: r.y + r.height / 2,
        inView: r.y >= 0 && r.bottom <= innerHeight && (!box || (r.y >= box.y - 1 && r.bottom <= box.bottom + 1)) };
    }) };
}
