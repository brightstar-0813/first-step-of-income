# Google Sheet web app (optional)

Writing captured jobs to a Google Sheet is **off by default**. Turn it on per
track in the dashboard (Captures → Settings → *Output*) or with
`SYNC_JOBS_SHEET=true` (and `SHEET_MODE=append` or `replace`), and give it **your own** sheet:

1. Open your spreadsheet → **Extensions → Apps Script**, paste [`Code.gs`](Code.gs).
2. **Deploy → New deployment → Web app** (execute as you; access as needed).
3. Put the web-app URL and the sheet URL in the track's local settings
   (dashboard, or `JOBS_SHEET_WEBAPP_URL` / `JOBS_SHEET_URL` in
   `<capture home>/.env`). Never commit them: anyone with the web-app URL can
   write to your sheet.

## Tabs

| Tab type | Columns | Action |
|----------|---------|--------|
| Bid tracker (one tab per person, e.g. `person-a`) | No \| Date \| Title \| Company \| Link \| Salary \| Status \| Bid mode | `append` / `markApplied` |
| Jobs warehouse (per track, default `US-<TRACK>-Jobs`) | **Role \| Company \| Link \| JD \| Salary** | `appendWarehouse` |

## Reset a warehouse tab

```bash
npm run sheet:sync -- --track sf --replace
```

This clears the tab, writes **Role | Company | Link | JD | Salary**, then
appends the jobs from the latest local CSV.
