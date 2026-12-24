# Workday Application Assistant — Architecture

## Product decision (authoritative)

**All day-to-day apply workflows — including Workday — run inside the Brightstar Bid Chrome extension**, on the employer’s real Workday tab.

| Surface | Role |
|---------|------|
| Chrome extension (popup, queue, autofill panel, `content/autofill.js`) | **Primary product** |
| Employer Workday career site (open tab) | Where the application is filed |
| `content/workday-engine.js` | Page classify + field policy (ALLOW / REQUIRE_USER / BLOCK) |

There is **no** separate Next.js app or Playwright worker in the supported product path.

## Runtime pipeline (extension)

```
PROFILE (profiles.js / applicant info)
  → WORKDAY PAGE DETECT (workday-engine + detectWorkdayWizardState)
  → FIELD DISCOVERY / FILL (content/autofill.js)
  → POLICY (workday-engine) — skip consequential autofill; use Q&A / panel
  → VALIDATE / advance
  → USER ENABLES “Allow auto submit” (Workday defaults off)
  → SUBMIT
  → sheet Applied
```

Hard rules:

- Never invent qualifications or demographics.
- Never bypass CAPTCHA / MFA / bot protection.
- Workday submit only when the user enables **Allow auto submit**.
- Uncertain → stop → ask user → continue.

## Key files

- [`content/workday-engine.js`](content/workday-engine.js) — classify / map / policy
- [`content/autofill.js`](content/autofill.js) — DOM fill + Workday wizard
- [`content/autofill-panel.js`](content/autofill-panel.js) — in-page Autofill UI
- [`ats/adapters.js`](ats/adapters.js) — host + submit policy

## Module map (whole extension)

| Area | Files |
|------|-------|
| Service worker | `background.js` (batch loop, generation via ChatGPT/Claude/Codex tabs, sheet sync, Slack; messages dispatch through the `RUNTIME_MESSAGE_HANDLERS` map keyed by `message.type`). Split out: `pdf-render.js` (PDF via `chrome.debugger`, `configurePdfRender`), `native-csv.js` (native CSV watcher port, `configureNativeCsv`), `sw-async.js` (`withTimeout`, `waitForTabComplete`) |
| Recovery | `background.js` heartbeat alarm + `recoverInterruptedBatch` / `resumeBatchIfInterrupted`. Rate-limit state is mirrored to `chrome.storage.session`, so it survives a worker restart. `swallowed-errors.js` records ignored errors. |
| UI | `popup.html` / `popup.js` (popup and app window), `person-profile-form.js`, `content/autofill-panel.js` |
| People & answers | `profiles.js` (built-in persons; `ATS_PASSWORD` from `.env` via `env.js`), `qa-store.js`, `ai-answers.js` |
| Apply | `autofill-runner.js` (SW side: inject, scan, fill), `content/autofill.js` (DOM fill, classic script), `ats/adapters.js` + `batch-apply-policy.js` (submit policy) |
| Checks | `scripts/check.js`, `eslint.config.js`, `tests/` |
