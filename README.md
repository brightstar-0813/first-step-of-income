# First Step of Income

One control platform for the job-application tooling:

- **BrightStar Bid Bot** — the Chrome extension, unchanged. You can still use it alone.
- **Capture bots** — Node + Playwright job scrapers, unchanged.
- **Control hub** — this repo. It runs on your **local PC** and manages every device.
- **Device agents** — this repo. One runs on each **Windows VPS**.

```
 local PC                                   Windows VPS (one or more)
 ┌────────────────────────┐   Tailscale    ┌──────────────────────────────────────┐
 │ Control hub (FastAPI)  │◀── outbound ───│ Device agent (Python)                │
 │  devices · tasks · Q&A │    WebSocket   │  ├─ CDP ─▶ user's Chrome + Bid Bot   │
 │  CAPTCHA screen · LLM  │                │  ├─ capture runner ─▶ capture bots   │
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
| Capture only | Capture bots, started and watched by the agent. *(phase 7)* |
| Remote view | The hub shows the bot state of every device. **(phase 1, available now)** |
| Remote control | Start, Pause and approvals from the hub, through the bot's own controls. *(phase 3+)* |
| Integrated auto | Capture → queue → generate → apply, run by the Python orchestrator; CAPTCHAs go to the hub screen. *(phase 3–6)* |
| Claude Code mode | apply-control skills, as today. The operator lock stops two controllers acting on one person. |

## Status: phases 0–1

- `fsoi/protocol`: JSON messages (`hello`, `state`, `command`, `result`, `event`).
- `fsoi/agent`:
  - attaches to the running Chrome through `DevToolsActivePort`, using one persistent CDP connection;
  - finds the bot windows and reads state **read-only** with the apply-control scripts (`scripts/cdp/bot-state.js`);
  - reads only people listed in `enabled_persons`;
  - holds the operator locks;
  - runs guards: read-only script check, LinkedIn block, person allowlist.
- `fsoi/hub`:
  - device registry (tokens stored as SHA-256 hashes), agent WebSocket, REST, live Devices page;
  - only read-only commands (`refresh`, `ping`) for now.

## Setup

Requirements: Python 3.11+ on both machines.

```powershell
py -3.12 -m pip install -e ".[hub,dev]"     # hub machine
py -3.12 -m pip install -e .                # VPS (agent only)
```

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
poll_seconds = 30
```

Then run:

```powershell
py -3.12 -m fsoi.agent --once    # one snapshot, printed
py -3.12 -m fsoi.agent           # run (state also in %LOCALAPPDATA%\FirstStepOfIncome\agent-state.json)
```

Chrome must already run with remote debugging on. Each new CDP connection triggers
"Allow remote debugging?", which the `BidBotAllowRemoteDebugging` task clicks.

## VPS runtime (phase 2) — no RDP session needed

Run once, from an elevated PowerShell, as the desktop user:

```powershell
vps\install-runtime.ps1     # power/screen-saver off, keeper + Chrome + agent tasks
vps\set-autologon.ps1       # YOU run this: prompts for the Windows password, stores it as an LSA secret
```

| Task | Trigger | Does |
|------|---------|------|
| `BidBotSessionWatch` (apply-control) | logon + every 5 min | RDP disconnect → `tscon` to console, so Chrome keeps drawing |
| `FSOI-Chrome` | logon | Chrome not running → starts it with `--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows` and opens the bot window; a running Chrome is never restarted |
| `FSOI-Agent` | logon + every 5 min | the agent (single instance; log `%LOCALAPPDATA%\FirstStepOfIncome\agent.log`) |

After a reboot: auto-logon → console session → the tasks above. The anti-throttle flags only apply
to a Chrome started by `start-chrome.ps1`; `runtime.log` says when a running Chrome lacks them.

## Rules enforced in code

These are the apply-control hard rules:

- Act only for enabled people.
- Bot page and service-worker evaluation is read-only: no `chrome.storage` writes, no clicks, no value writes, no `fetch`, never touch passwords.
- Never LinkedIn.
- Submit and Batch mode only from the profile file *(phase 3)*.
- Mark applied only after a confirmation page *(phase 3)*.
- Never invent EEO, authorization or salary answers → `Q<n>` *(phase 5)*.
- CAPTCHA is solved by a human on the hub screen, never bypassed *(phase 6)*.

## Roadmap

| # | Phase |
|---|-------|
| 3 | Orchestrator v1: queue gate, Start / Pause, hand-off detection, Mark applied after confirm-check |
| 4 | Hub: tasks, approvals, `Q<n>`, Mission Control views |
| 5 | Site playbooks + LLM gateway (provider = the user's selected AI engine) |
| 6 | CAPTCHA virtual screen (tab-only CDP screencast + input relay) |
| 7 | Capture-bot management |
| 8 | Mail lane; optional LLM browser-agent fallback |
| 9 | Multi-device, installers, Linux VPS |
