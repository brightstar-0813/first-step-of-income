/**
 * Google Jobs via SerpAPI (optional). Google has no free public Jobs API.
 * Set SERPAPI_KEY to enable: https://serpapi.com/google-jobs-api
 */

import { config } from "../config.js";
import { tryGetJson } from "../http.js";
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

function mapJob(j, index) {
  const id = j.job_id || j.place_id || `${j.title}_${index}`;
  const apply =
    (Array.isArray(j.apply_options) && j.apply_options[0]?.link) ||
    j.share_link ||
    "";
  const posted = j.detected_extensions?.posted_at || j.posted_at || "";
  const blob = `${j.location || ""} ${j.title || ""} ${j.description || ""}`;
  return {
    id: `googlejobs_${String(id).replace(/[^\w-]+/g, "_").slice(0, 80)}`,
    title: j.title || "",
    organization: j.company_name || "",
    location: j.location || "",
    work_arrangement: /\bhybrid\b/i.test(blob)
      ? "Hybrid"
      : /\bremote\b/i.test(blob)
        ? "Remote"
        : "Onsite",
    remote_restricted_to: "",
    experience_level: "",
    employment_type: j.detected_extensions?.schedule_type || "",
    salary_min: "",
    salary_max: "",
    salary_currency: "USD",
    salary_unit: "",
    key_skills: "",
    source: "googlejobs",
    date_posted: isoDate(posted),
    url: apply || "",
    description: stripHtml(j.description).slice(0, 20000),
  };
}

async function fetchPage(key, query, nextToken) {
  const params = new URLSearchParams();
  params.set("engine", "google_jobs");
  params.set("q", `${query} remote`);
  params.set("hl", "en");
  params.set("gl", "us");
  params.set("chips", "date_posted:week");
  params.set("api_key", key);
  if (nextToken) params.set("next_page_token", nextToken);
  const url = `https://serpapi.com/search.json?${params.toString()}`;
  console.log(
    `[googlejobs] serpapi google_jobs q=${params.get("q")}` +
      (nextToken ? " (next page)" : "")
  );
  return tryGetJson(url, { timeoutMs: 30000 });
}

export async function searchGoogleJobs() {
  const key = String(config.serpapiKey || "").trim();
  if (!key) {
    console.log(
      `[googlejobs] skipped — set SERPAPI_KEY to pull Google Jobs (no free Google API)`
    );
    return { jobs: [] };
  }

  const queries = config.searchQueries?.length
    ? config.searchQueries
    : [config.searchQ];
  const kept = [];
  const seen = new Set();
  const counts = emptySkipCounts();
  let scanned = 0;
  const maxPagesPerQuery = 2;

  for (const query of queries) {
    let nextToken = "";
    for (let page = 0; page < maxPagesPerQuery; page += 1) {
      const res = await fetchPage(key, query, nextToken);
      if (!res.ok) {
        console.warn(`[googlejobs] HTTP ${res.status} q=${query}`);
        break;
      }
      const list = Array.isArray(res.json?.jobs_results)
        ? res.json.jobs_results
        : [];
      if (!list.length) break;
      scanned += list.length;
      for (let i = 0; i < list.length; i += 1) {
        const job = mapJob(list[i], scanned + i);
        if (!job.id || seen.has(job.id)) continue;
        seen.add(job.id);
        if (keepFeedJob(job, counts)) kept.push(job);
      }
      nextToken = String(res.json?.serpapi_pagination?.next_page_token || "").trim();
      if (!nextToken) break;
      await sleep(400);
    }
  }

  logKept("googlejobs", kept.length, scanned, counts);
  return { jobs: kept };
}
