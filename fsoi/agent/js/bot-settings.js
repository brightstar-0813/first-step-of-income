async () => {
  // Read-only (bot page). The settings the dashboard can change, as the next job will use them.
  // null = this bot build has no such control. The template is the person's own choice first, like the bot does.
  const d = await chrome.storage.local.get(["ai_provider", "strong_humanize_mode", "ats_rewrite_max", "template_by_person",
    "selected_template_id", "chatgpt_pacing", "job_channel_filter", "skip_same_company_any_title", "skip_hybrid_onsite",
    "delete_ai_chat_history", "autofill_enabled", "apply_set_aside", "accept_required_data_consent", "relocate_by_person"]);
  const has = css => !!document.querySelector(css), when = (css, v) => has(css) ? v : null;
  const pressed = (css, key) => document.querySelector(`${css}[aria-pressed="true"]`)?.dataset[key];
  const templates = [...document.querySelectorAll('#templateSelect option')].map(o => ({ id: o.value, label: o.textContent.trim() }));
  const person = document.querySelector('#profileSelect')?.value || '';
  const own = String((d.template_by_person || {})[person] || '').trim();
  const pace = d.chatgpt_pacing || {};
  return { templates,
    engine: when('[data-provider]', d.ai_provider || pressed('[data-provider]', 'provider') || null),
    template: templates.length ? own || document.querySelector('#templateSelect').value : null,
    templateOwn: !!own,
    rewrites: when('[data-ats-rewrites]', String(d.ats_rewrite_max ?? 2)),
    humanize: when('[data-humanize]', d.strong_humanize_mode || 'auto'),
    filter: when('.channel-btn[data-filter]', d.job_channel_filter || 'dice'),
    filters: [...document.querySelectorAll('.channel-btn[data-filter]:not([hidden])')].map(b => b.dataset.filter),
    jobGap: when('#chatgptJobGapSec', Number(pace.jobGapSeconds) || 45),
    hardPause: when('#chatgptHardPauseHits', Number(pace.hardPauseAfterHits) || 3),
    skipSameCompany: when('#skipSameCompanyToggle', d.skip_same_company_any_title === true),
    skipHybrid: when('#skipHybridOnsiteToggle', d.skip_hybrid_onsite === true),
    setAside: when('#setAsideToggle', d.apply_set_aside !== false),
    dataConsent: when('#dataConsentToggle', d.accept_required_data_consent !== false),
    relocate: when('[data-relocate]', (d.relocate_by_person || {})[person] || 'ask'),
    autofill: when('#autofillEnabledToggle', d.autofill_enabled !== false),
    deleteChats: when('#deleteAiChatToggle', d.delete_ai_chat_history !== false) };
}
