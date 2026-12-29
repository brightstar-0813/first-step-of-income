# First Step of Income

One control platform for the job-application tooling:

- **BrightStar Bid Bot** — the Chrome extension, unchanged. You can still use it alone.
- **Capture engine** — Node + Playwright job scrapers for four tracks (Salesforce, Full Stack,
  Data Engineering, AI / ML), built into this repo under [`capture/`](capture/README.md).
- **Control hub** — this repo. It runs on your **local PC** and manages every device.
- **Device agents** — this repo. One runs on each **Windows VPS**.

```
 local PC                                   Windows VPS (one or more)
 ┌────────────────────────┐   Tailscale    ┌──────────────────────────────────────┐
 │ Control hub (FastAPI)  │◀── outbound ───│ Device agent (Python)                │
 │  devices · tasks · Q&A │    WebSocket   │  ├─ CDP ─▶ user's Chrome + Bid Bot   │
 │  CAPTCHA screen · LLM  │                │  ├─ capture runner ─▶ capture/       │
 │  browser UI            │                │  └─ guards (CLAUDE.md hard rules)    │
 └────────────────────────┘                └──────────────────────────────────────┘
```

Agents **dial out** to the hub, so a VPS needs no open inbound port. An agent keeps working
while the hub (your PC) is off: it writes its state to a local file and reconnects later.

## Modes

Each feature can be used on its own or combined.

| Mode | What runs |
|------|-----------|
| Bid-bot only | The extension, as today. The agent is optional. |
| Capture only | The built-in capture engine (`[[capture]] track = …` in agent.toml), set up, scheduled and started from the hub's Captures tab; **Download CSV** there saves a track's jobs to the computer the dashboard is open on. Output per track: CSV only (default), append to a Google Sheet, or replace a sheet tab. |
| Remote view | The hub shows the bot state of every device (orchestrator `off` / `observe`). |
| Remote control | Start / Pause / Stop, job source (CSV or Google Sheet) and Load jobs, the sheet addresses, Batch mode, Allow auto submit, Mark applied — from the hub, through the bot's own controls. |
| Integrated auto | Orchestrator `drive`: every form the bot could not finish is filled and advanced by the Python playbook; only what it cannot know → `Q<n>`, CAPTCHA → hub screen. |
| External controller | Any other controller (a person at the keyboard, another tool). The operator lock stops two controllers acting on one person. |

## What is built

- `fsoi/protocol`: JSON messages `hello`, `state`, `command`, `result`, `event`, `task`, `frame`;
  read actions vs control actions.
- `fsoi/agent` (device side):
  - `chrome` / `cdp` / `extension`: one persistent CDP connection; the unpacked bot is re-loaded if Chrome dropped it
    (never uninstalled). New bundled bot code is loaded by the agent while no batch runs; in
    `drive` it pauses the batch after the current job for that and starts it again.
  - `botreader`: read-only bot state per enabled person.
  - `actuator`: acts only like a user — CDP mouse / key / insertText events at positions found by read-only
    locate scripts (`fsoi/agent/js/*.js`, guard-checked); never LinkedIn.
  - `botcontrol`: Start (on the user's go, or by the agent in `drive`), Pause, Stop, Batch mode and Allow auto submit (only from the user),
    Mark applied (only after confirm-check; one click, then verify).
  - Unfinished forms: the bot sets a form it can't finish aside (its tab stays open) and goes on with the next job;
    it pauses only once 10 forms are waiting. Each one gets a single card on the hub: every required field still
    empty (answers are saved per person and reused), **Open screen**, **Submitted**, **Retry this row**, **Skip this
    row**. A form you submit yourself is marked applied when its confirmation page shows.
  - `orchestrator` (per person `off` / `observe` / `drive`): such a form → a card (`observe`) or first the
    playbook (`drive`): panel Autofill → Custom Q&A → remaining fields → Next → Submit only if Allow auto submit is
    on → confirm-check → Mark applied → close the tab → resume the batch.
  - `autopilot` (`drive` only): tries waiting forms again (after an agent restart, then every 30 min, 3 times in all;
    never once Submit may have gone through), goes on when a CAPTCHA was solved, and presses Start while jobs are
    pending: also after a reload, and 15 min after a rate limit. On a job page without a form it follows the Apply link
    to the employer's form. Pause or Stop holds it until the next Start. Left to
    you: creating accounts, solving bot checks, and facts it doesn't know.
  - `answers`: facts file + standard answers; EEO / authorization / sponsorship / years only from facts, else `Q<n>`;
    never a Decline-type option.
  - `tasks`: `Q<n>` questions / CAPTCHA / hand-offs and `M<n>` mail cards (`tasks.json`).
  - `screencast`: virtual screen — streams only the tab of an open form card or CAPTCHA; your clicks and
    keys are relayed as input events. Stops when the task is answered or after 15 min.
  - `capture`: runs capture projects (`node src\capture.js`), one at a time per project, output masked.
  - `bids`: the bid log (`bids.sqlite`): every job per person and what became of it, kept when a new job list replaces the
    bot's queue. `python -m fsoi.agent.bids import <backup.json>` adds older queues.
  - `mail`: reads the Outlook tab, turns unread positive job mail into `M<n>` cards. It never sends anything.
- `fsoi/llm`: LLM gateway; provider from your choice: `follow-bot` (the bot's AI engine), `openai`, `anthropic`,
  `codex` (CLI) or `none`. Used only for open text questions, grounded on the profile summary. Keys from env only.
- `fsoi/hub` (local PC): device registry (token hashes), agent WebSocket, REST, tasks table, UI tabs
  Devices & bots · Bid tracking (per profile, with search and pages) · Tasks · CAPTCHA screen · Captures · Mail · Components · Events. Control actions need the UI's
  `X-FSOI-Intent: user` header (no cross-site posts).

## Setup

Requirements: Python 3.11+ on both machines.

```powershell
hub\install-hub.ps1 [-BindHost <PC tailscale IP>]          # local PC: requirements + logon task FSOI-Hub
vps\install-agent.ps1 -DeviceId vps-1 -HubUrl ws://<PC tailscale IP>:8790/ws/agent -Persons person-a
                                                          # VPS: wrapper around `python -m fsoi setup` (below)
```

### One command: `python -m fsoi setup`

The platform is complete on its own. The capture engine is part of it (`capture/`). The bid-bot is
developed in its own repo ([brightstar-bid-bot](https://github.com/brightstar-0813/brightstar-bid-bot))
and keeps working without the platform; a reviewed snapshot of it is bundled here under `bid-bot/`
(see *Bundled bid-bot* below). `setup` uses the folder `bot_path` names, else the bundled copy, else
clones the bot repo. The bot manifest has a fixed `key`, so its extension id is always
`hhnemkpgmlfjhnclmlfbocblcnelhboo`, whichever folder Chrome loads it from:

1. `pip install -r requirements.txt`;
2. components — `bid-bot`: the folder `bot_path` names is used as it is (`--update` fast-forwards a
   checkout); else the bundled `bid-bot/` (the default); else the bot repo is cloned into
   `brightstar-bid-bot` in `C:\` / `~/fsoi` / `--components-dir`;
   `capture` (this repo's `capture/`): `npm ci` + Playwright Chromium when `node_modules` is missing;
3. `agent.toml` — written from a template, or only `bot_path` and missing `[[capture]]` track blocks
   are added (existing values are never changed; the token is never written). `--builtin-capture`
   turns old `dir = …` entries named after a track into built-in track entries;
4. Windows tasks — `install-runtime.ps1` (and `install-hub.ps1 -RequireKey [-Funnel]` with `--hub`);
5. Chrome — installed, remote debugging on.

```powershell
py -3.12 -m fsoi setup --check                 # report only
py -3.12 -m fsoi setup --person person-a       # do it
py -3.12 -m fsoi components --fetch            # versions, local changes, commits behind GitHub
py -3.12 -m fsoi components update bid-bot     # fast-forward one (refused with local changes)
```

The hub's **Components** tab shows the same per device, with *Check for updates* and *Update*.
Update is a `git pull --ff-only` (plus npm when package files change); it is refused while the
checkout has local changes, for the bot while a batch is not idle, and for the platform while a
capture runs. The capture engine is updated with the platform (npm runs when its package files change).
New bot code is loaded by the agent when no batch runs (a bot in its own folder: at the next bot reload); a platform update needs a restart of
`FSOI-Agent` / `FSOI-Hub`.

### Bundled bid-bot (`bid-bot/`)

The bot repo stays the place where the bot is developed (branch `develop`). `bid-bot/` in this repo
is a copy of one bot commit, so the platform repo holds all the code; `bid-bot/SOURCE.json` records
which commit. Bot development happens in a git clone inside the platform folder, `.dev/brightstar-bid-bot`
(gitignored; its `people/` can be a junction to `bid-bot/people`). Refresh the bundle from it with:

```powershell
git clone -b develop https://github.com/brightstar-0813/brightstar-bid-bot .dev\brightstar-bid-bot   # once
py -3.12 -m fsoi bidbot-sync --ref develop --check   # privacy scan only (default --from .dev\brightstar-bid-bot)
py -3.12 -m fsoi bidbot-sync --ref develop           # scan, then copy
```

Only committed, tracked files are copied (`git archive`; never `people/`, `.env`, `node_modules/`,
which stay local and are gitignored). Before copying, a privacy scan refuses the snapshot if it finds
secrets (Slack webhooks, Apps Script deployments, sheet ids, tokens, keys) or any name, email or phone
from the local `people/*/person.json` files (plus `%LOCALAPPDATA%\FirstStepOfIncome\private-terms.txt`);
it reports file and line, never the matched text. Fix such hits in the bot repo, then sync again.
The bundled copy is updated with the platform (refused while a batch is not idle when it is the bot in
use). A device that already loads the bot from its own checkout keeps that folder: an unpacked
extension's id depends on its path.

Use each part alone if you prefer: the bid-bot as a plain Chrome extension, the capture engine with
`node src/capture.js --track sf` in `capture/`, or the platform without either (empty `bot_path`,
no `[[capture]]`).

Or by hand: `py -3.12 -m pip install -r requirements.txt`.

### Hub (local PC)

```powershell
py -3.12 -m fsoi.hub add-device vps-1 --label "Windows VPS 1"   # prints the device token once
py -3.12 -m fsoi.hub serve --host <PC tailscale IP> --port 8790
```

- Open `http://127.0.0.1:8790/` on the PC.
- From another machine, use `http://<PC tailscale IP>:8790/?key=<admin key>`. The admin key is in `%LOCALAPPDATA%\FirstStepOfIncome\hub-admin.key`, or set it with env `FSOI_ADMIN_KEY`.
- Loopback requests skip the key, so don't put the hub behind a local reverse proxy.

### Agent (VPS)

Create `%LOCALAPPDATA%\FirstStepOfIncome\agent.toml`. It is never committed, because it holds the token.

```toml
[agent]
device_id = "vps-1"
hub_url = "ws://<PC tailscale IP>:8790/ws/agent"   # empty = standalone
token = "<token from add-device>"                  # or env FSOI_DEVICE_TOKEN
enabled_persons = ["person-a"]             # bot profile ids this device may touch
poll_seconds = 15
orchestrator_default = "observe"           # off | observe | drive (change per person on the hub)

[llm]
provider = "follow-bot"                    # follow-bot | openai | anthropic | codex | none
# openai_model = "gpt-5.1"   anthropic_model = "claude-sonnet-5-5"   codex_cmd = "codex"

[[capture]]
name = "ai"
track = "ai"                               # sf | fs | de | ai — the built-in engine (capture/)
# schedule = ["05:00", "17:00"]            # or set it on the dashboard
# [[capture]] name = "x"  dir = '...'      # an external capture project still works (dir mode)
```

API keys: env `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` only.

#### Person facts (local only, never committed)

`%LOCALAPPDATA%\FirstStepOfIncome\people\<person>.toml` — what the playbook may answer without asking:

```toml
work_authorized = "Yes"
sponsorship = "No"
sms_consent = "No"
gender = ""        # EEO values: the person's real value; empty = ask (Q<n>)
race = ""
hispanic = ""
veteran = ""
disability = ""
clearance = ""
how_heard = "Job board"
summary = "One paragraph about the person's real experience (for open questions)."

[years]
python = 8

[[qa]]
q = "notice period"
a = "Immediately"
```

Contact details, address, school and employer come from the person's own profile in the bot. Optional one-time
decisions in this file: `pronouns = "…"`, `portfolio = "N/A"`, `salary_year = 150000` and `accept_agreements = true` (also accepts NDAs, privacy notices, background / credit / drug checks and "not under contract with any other company")
(arbitration agreements and "I certify this is true" boxes; without it they are always asked).

A job site that shows a bot check is parked by the bot before any document is written: one card and one open tab per
site, its jobs wait and the batch goes on. Pass the check in that tab; the jobs then continue (press Start if the
batch has ended). The check is never answered or worked around by the platform.

Answers typed on a hub card are kept beside it in `<person>.answers.json` and win over this file for that exact
question. Relocation and required data-consent boxes are bot settings (hub: **Change settings**).

Then run:

```powershell
py -3.12 -m fsoi.agent --once    # one snapshot, printed
py -3.12 -m fsoi.agent           # run (state also in %LOCALAPPDATA%\FirstStepOfIncome\agent-state.json)
```

Chrome must already run with remote debugging on. Each new CDP connection triggers
"Allow remote debugging?", which the `FSOI-AllowRemoteDebugging` task clicks.

## VPS runtime (phase 2) — no RDP session needed

Run once, from an elevated PowerShell, as the desktop user:

```powershell
vps\install-runtime.ps1     # power/screen-saver off, watcher + Chrome + agent tasks (-ConsoleFallback: see below)
vps\set-autologon.ps1       # YOU run this: prompts for the Windows password, stores it as an LSA secret
```

| Task | Trigger | Does |
|------|---------|------|
| `FSOI-AllowRemoteDebugging` | logon + every 5 min | clicks Chrome's "Allow remote debugging?" prompt (single instance) |
| `FSOI-SessionWatch` | logon + every 5 min | logs the session state; with `-ConsoleFallback` (opt-in, runs elevated) an RDP disconnect → `tscon` to console, so Chrome keeps drawing |
| `FSOI-Chrome` | logon | Chrome not running → starts it with `--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows` and opens the bot window; a running Chrome is never restarted |
| `FSOI-Agent` | logon | the agent (single instance; log `%LOCALAPPDATA%\FirstStepOfIncome\agent.log`) |
| `FSOI-LiveStart` | startup + every 5 min | starts the agent and the hub if they are not running, always in the live Windows session (`vps\start-live.ps1`); a dead session left by a broken logoff no longer catches them. To keep one off, disable its task |

After a reboot: auto-logon → console session → the tasks above. The anti-throttle flags only apply
to a Chrome started by `start-chrome.ps1`; `runtime.log` says when a running Chrome lacks them.

### Hub on the VPS, opened by URL (nothing to install on your PC)

```powershell
hub\install-hub.ps1 -RequireKey -Funnel     # on the VPS: hub on 127.0.0.1:8790 + Tailscale Funnel on :8443
```

Agent config on the same VPS: `hub_url = "ws://127.0.0.1:8790/ws/agent"`. Open
`https://<machine>.<tailnet>.ts.net:8443/?key=<admin key>` from any browser and bookmark it. With
`--require-key` every request needs the admin key, also from the VPS itself; requests that come
through a proxy (Funnel headers / `X-Forwarded-For`) always need it. Keep the key private and
replace it by deleting `hub-admin.key` and restarting `FSOI-Hub`.

## Rules enforced in code

These are the platform hard rules:

- Act only for enabled people (`enabled_persons`).
- Bot page and service-worker evaluation is read-only: no `chrome.storage` writes, no clicks, no value writes,
  no `fetch`, never touch passwords. Acting = input events at located positions, plus choosing
  a capture's CSV in the bot's own Upload jobs CSV field.
- Never LinkedIn (targets, rows, Mark applied).
- Start only on the user's go; switching a person to `drive` is that go until Pause or Stop. Batch mode and Allow
  auto submit only from the user.
- Mark applied only after a confirmation page.
- Never invent EEO, authorization, sponsorship, years or salary beyond the standard rule → `Q<n>`; never "Decline".
- CAPTCHA is solved by a human on the hub screen, never bypassed; the screen streams only that tab.
- Accounts: only on employers' Workday sites and only for a person whose facts file says `create_accounts = true`. Random
  password per site, kept in Windows Credential Manager, never logged or sent to the hub
  (`python -m fsoi.agent.accounts <person>` lists them). Everywhere else the user signs up.
- Mail: read-only scan; replies only through the mail-check flow.

## Linux VPS

See `linux/README.md` (Xvfb + Chrome + agent as systemd user units).

## Open

- Phase 2 acceptance: one hour of generation with RDP disconnected.
- Tailscale between the PC and the VPS (needs your login).
- `drive` mode is off by default (`observe`); switch per person on the hub once you trust it.

## License

MIT — see [LICENSE](LICENSE).
