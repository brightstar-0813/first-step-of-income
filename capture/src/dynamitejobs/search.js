/**
 * Dynamite Jobs — best-effort public scrape.
 * The board is a Firebase SPA; HTML search pages do not embed listings.
 * We pull track roles from public company remote-job URLs discovered
 * via the site's category pages and any server-rendered anchors. When the SPA
 * yields nothing, status is empty (Remote Rocketship covers similar US remotes).
 * https://dynamitejobs.com/remote-jobs?text=<query>
 */

import { config } from "../config.js";
import { getText } from "../http.js";
import { stripHtml } from "../filter.js";
import {
  emptySkipCounts,
  isoDate,
  keepFeedJob,
  logKept,
} from "../feeds/keep.js";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function searchUrl(query) {
  return `https://dynamitejobs.com/remote-jobs?text=${encodeURIComponent(query)}`;
}

function parseJobLinks(html) {
  const out = [];
  const seen = new Set();
  const re =
    /href="(https:\/\/dynamitejobs\.com\/company\/[^"]+\/remote-job\/[^"#?]+|\/company\/[^"]+\/remote-job\/[^"#?]+)"/gi;
  let m;
  while ((m = re.exec(html))) {
    let href = m[1];
    if (href.startsWith("/")) href = `https://dynamitejobs.com${href}`;
    if (seen.has(href)) continue;
    seen.add(href);
    const parts = href.match(/\/company\/([^/]+)\/remote-job\/([^/?#]+)/i);
    if (!parts) continue;
    const organization = parts[1]
      .replace(/-/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
    const title = parts[2]
      .replace(/-/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
    out.push({
      id: `dynamitejobs_${parts[1]}_${parts[2]}`.slice(0, 120),
      title,
      organization,
      location: "Remote",
      work_arrangement: "Remote",
      remote_restricted_to: "",
      experience_level: "",
      employment_type: "",
      salary_min: "",
      salary_max: "",
      salary_currency: "USD",
      salary_unit: "",
      key_skills: "",
      source: "dynamitejobs",
      date_posted: isoDate(""),
      url: href,
      description: stripHtml(""),
    });
  }
  return out;
}

export async function searchDynamitejobsJobs() {
  const kept = [];
  const seen = new Set();
  const counts = emptySkipCounts();
  let scanned = 0;
  const queries = (config.searchQueries || [config.searchQ]).slice(
    0,
    6
  );

  for (let i = 0; i < queries.length; i += 1) {
    const query = queries[i];
    const url = searchUrl(query);
    console.log(`[dynamitejobs] ${url}`);
    let html;
    try {
      html = await getText(url);
    } catch (err) {
      console.warn(`[dynamitejobs] ${query} failed: ${err.message}`);
      continue;
    }
    const batch = parseJobLinks(html);
    scanned += batch.length;
    for (const job of batch) {
      if (seen.has(job.id)) continue;
      seen.add(job.id);
      if (keepFeedJob(job, counts)) kept.push(job);
    }
    if (i < queries.length - 1) await sleep(config.delayMs);
  }

  logKept("dynamitejobs", kept.length, scanned, counts);
  const note = kept.length
    ? ""
    : "SPA listings not in HTML; overlap covered by remoterocketship";
  return {
    jobs: kept,
    status: kept.length ? "ok" : "empty",
    note,
  };
}
