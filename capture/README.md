# Capture engine

Job scrapers built into First Step of Income: one engine for four **tracks**.

| Track | Label | Run it |
|-------|-------|--------|
| `sf` | Salesforce | `npm run capture:sf` |
| `fs` | Full Stack | `npm run capture:fs` |
| `de` | Data Engineering | `npm run capture:de` |
| `ai` | AI / ML | `npm run capture:ai` |

Each track sets its own search queries, role titles, filters and source list (`tracks/<track>.js`).
The engine is in `src/`. Each run writes `download/jobs_latest.csv` and a per-source CSV for each
source. Captures skip LinkedIn.

## Install

```powershell
cd capture
npm ci
npx playwright install chromium
```

`python -m fsoi setup` does both for you. `scripts/setup-python.ps1` adds the optional JobSpy source.

## Home folder

Each track keeps its data in its own **home** folder:

- `FSOI_CAPTURE_HOME`, if set; otherwise
- `%LOCALAPPDATA%\FirstStepOfIncome\capture\<track>` (Linux: `~/.local/share/fsoi/capture/<track>`).

| File | What it is |
|------|------------|
| `download/jobs_latest.csv` | the jobs from the last run |
| `download/store.json` | jobs already seen, plus the health of each source in the last run |
| `settings.json` | the choices made on the dashboard |
| `.env` | local overrides and keys (start from `.env.example`; never commit it) |

**Precedence:** env / `.env` > `settings.json` > track default.

## Settings (`settings.json`)

On the hub, open **Captures → Settings** for a track. Saving there sends `capture.settings.set`,
which writes this file on the device. You can also edit the file by hand.

| Key | Type | Meaning |
|-----|------|---------|
| `sources` | `{id: bool}` | turn single sources on or off |
| `searchQueries`, `roleTitles` | list | replace the track's queries / titles |
| `recentDays`, `maxPages` | number | age limit and page depth |
| `diceMode` | `browser` \| `api` | Dice through Playwright, or through the public job API (no browser) |
| `schedule` | `["HH:MM", …]` | the times the agent starts this track (empty means manual) |
| `syncJobsSheet` | bool | `false` = CSV only (default), `true` = also write to a Google Sheet |
| `sheetMode` | `append` \| `replace` | add new jobs and keep existing rows (default), or clear and refill the tab every run |
| `jobsSheetWebappUrl`, `jobsSheetUrl`, `jobsSheetName` | string | sheet output, see below |
| `slackWebhookUrl` | string | Slack incoming webhook: a summary after each run, and a message if a run fails. A secret: keep it out of git |
| `bidTrackingSheetUrl`, `excludeBidTrackingSheet` | string, bool | skip jobs already on a bid-tracking sheet |

`node src/info.js --track <t>` prints the settings in effect. Sheet addresses appear only as
*set* / *not set*. The hub never stores them, and the agent masks them in logs.

## Output: CSV or Google Sheet

Each run always writes the CSV. On the dashboard (Captures → Settings → **Output**) you choose, per track:

| Output | What happens |
|--------|--------------|
| **CSV file only** (default) | jobs stay in `download/jobs_latest.csv` on the device |
| **Append to Google Sheet** | jobs not sent before are added below the existing rows; rows you edit or delete stay that way. Use a tab only for captured jobs: row 1 becomes the header |
| **Replace Google Sheet tab** | every run clears the tab and refills it with the current CSV |

To use a sheet:

1. Deploy `apps-script/Code.gs` as a web app in your own Google account (see `apps-script/README.md`).
2. On the dashboard, open Captures → Settings and choose one of the two sheet outputs.
   Then paste the web-app URL and the sheet URL (both required), change the tab name if you like, and save.

To stop writing, choose **CSV file only**. The saved addresses stay, unless you also tick
*remove the saved address*.

## Running

- **From the platform:** add a `[[capture]] name = "sf"  track = "sf"` entry to `agent.toml`. The
  agent runs one capture at a time per track, follows its `schedule`, and reports the last run,
  the job count and the source health to the hub.
- **On its own:** `node src/capture.js --track sf`, or `npm start` for the small local server
  (`CRON_SCHEDULE` turns on its built-in cron; it is off when empty).

## Browser extension

`extension/` is a generic Chrome extension that captures the job you're viewing into the same
engine through the local server (`/api/extension/track` picks the track).

## Tests

```powershell
node --test tests/
```
