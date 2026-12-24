/**
 * Dice search through Dice's public MCP job API (keyless, no browser).
 * Used when DICE_MODE=api (settings.json "diceMode": "api"); the default
 * "browser" mode keeps the Playwright search + detail scrape in search.js.
 */

import { config, pagesForSearchQuery } from "../config.js";
import {
  matchesTrackTitle,
  isRemoteArrangement,
  isWithinRecentDays,
} from "../filter.js";
import { searchDiceApi } from "./client.js";
import { postedDateToken, extractJobIdFromUrl, normalizeJobUrl } from "./search.js";

function postedDateApiToken(days) {
  const token = postedDateToken(days);
  return token === "THIRTY" ? "SEVEN" : token;
}

function parseSalary(raw) {
  const s = String(raw || "");
  if (!/\$|\d/.test(s) || /depend/i.test(s)) {
    return { min: "", max: "", unit: "" };
  }
  const hourly = /\/\s*h(?:ou)?r|per\s+hour/i.test(s);
  const nums = [...s.matchAll(/\$?\s*([\d,]+(?:\.\d+)?)\s*(k)?/gi)].map((m) => {
    const n = Number(String(m[1]).replace(/,/g, ""));
    return /k/i.test(m[2] || "") ? Math.round(n * 1000) : Math.round(n);
  });
  if (!nums.length) return { min: "", max: "", unit: "" };
  return {
    min: String(nums[0]),
    max: nums[1] != null ? String(nums[1]) : "",
    unit: hourly ? "HOUR" : "YEAR",
  };
}

function mapApiJob(row) {
  const url = normalizeJobUrl(
    String(row.detailsPageUrl || "").replace(/\?.*$/, "")
  );
  const id = row.guid || extractJobIdFromUrl(url) || row.id;
  const workplaces = Array.isArray(row.workplaceTypes) ? row.workplaceTypes : [];
  const work = workplaces.join(", ") || (row.isRemote ? "Remote" : "");
  const location =
    row.jobLocation?.displayName ||
    (row.isRemote || workplaces.includes("Remote") ? "Remote" : "");
  const salary = parseSalary(row.salary);
  const posted = String(row.postedDate || "");
  return {
    id: id ? String(id) : "",
    url,
    title: String(row.title || "").trim(),
    organization: String(row.companyName || "").trim(),
    location: String(location || "").trim(),
    work_arrangement: work,
    remote_restricted_to: "",
    experience_level: "",
    employment_type: String(row.employmentType || "").trim(),
    salary_min: salary.min,
    salary_max: salary.max,
    salary_currency: "USD",
    salary_unit: salary.unit,
    key_skills: "",
    source: "dice",
    date_posted: posted ? posted.slice(0, 10) : "",
    description: String(row.summary || "").trim(),
  };
}

/**
 * Paginate Dice's public search API and return the jobs that match the track.
 */
export async function searchDiceApiJobs() {
  const queries =
    config.searchQueries?.length > 0 ? config.searchQueries : [config.searchQ];
  const jobs = [];
  const seen = new Set();
  let scanned = 0;
  let nonRemote = 0;
  let nonRole = 0;
  let stale = 0;
  const pageSize = 100;

  console.log("[dice] public API https://mcp.dice.com/mcp (no browser)");

  for (let qi = 0; qi < queries.length; qi += 1) {
    const query = queries[qi];
    const pageCap = pagesForSearchQuery(qi);
    for (let p = 1; p <= pageCap; p += 1) {
      console.log(`[dice] query="${query}" page=${p}/${pageCap}`);
      let page;
      try {
        page = await searchDiceApi({
          keyword: query,
          workplace_types: ["Remote"],
          posted_date: postedDateApiToken(config.recentDays),
          jobs_per_page: pageSize,
          page_number: p,
        });
      } catch (err) {
        console.warn(`[dice] query="${query}" page=${p} failed: ${err.message}`);
        break;
      }
      const rows = page.data || [];
      console.log(
        `[dice] query="${query}" page=${p} api=${rows.length} total=${page.meta?.totalResults ?? "?"}`
      );
      if (!rows.length) break;
      scanned += rows.length;
      for (const row of rows) {
        const job = mapApiJob(row);
        if (!job.id || seen.has(job.id)) continue;
        seen.add(job.id);
        if (!isRemoteArrangement(job.work_arrangement)) {
          nonRemote += 1;
          continue;
        }
        if (isWithinRecentDays(job.date_posted, config.recentDays) === false) {
          stale += 1;
          continue;
        }
        if (!matchesTrackTitle(job.title, job.description)) {
          nonRole += 1;
          continue;
        }
        jobs.push(job);
      }
      const pageCount = Number(page.meta?.pageCount || 0);
      if (pageCount && p >= pageCount) break;
      if (rows.length < pageSize) break;
      if (p < pageCap && config.delayMs) {
        await new Promise((r) => setTimeout(r, config.delayMs));
      }
    }
  }

  console.log(
    `[dice] kept ${jobs.length} remote ${config.trackLabel} jobs (scanned=${scanned}, non-remote=${nonRemote}, non-role=${nonRole}, stale=${stale})`
  );
  return { jobs, appliedIds: [], unauthenticated: false };
}
