/**
 * JustRemote — public remote-job inventory embedded as window.__PRELOADED_STATE__.
 * https://justremote.co/remote-jobs
 */

import { getText } from "../http.js";
import {
  emptySkipCounts,
  isoDate,
  keepFeedJob,
  logKept,
} from "../feeds/keep.js";

function extractPreloadedState(html) {
  const marker = "window.__PRELOADED_STATE__ = ";
  const idx = String(html || "").indexOf(marker);
  if (idx < 0) return null;
  let i = idx + marker.length;
  while (/\s/.test(html[i])) i += 1;
  if (html[i] !== "{") return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let j = i; j < html.length; j += 1) {
    const c = html[j];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      continue;
    }
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(i, j + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function locationOf(restrictions) {
  const list = Array.isArray(restrictions)
    ? restrictions.map((c) => String(c || "").trim()).filter(Boolean)
    : [];
  if (!list.length) return "Worldwide";
  return list.join(", ");
}

function mapJob(j) {
  const id = j.id;
  if (id == null) return null;
  const href = String(j.href || "").replace(/^\//, "");
  const remote = String(j.remote_type || "");
  return {
    id: `justremote_${id}`,
    title: j.title || "",
    organization: String(j.company_name || "").trim(),
    location: locationOf(j.location_restrictions),
    work_arrangement: /hybrid/i.test(remote)
      ? "Hybrid"
      : /remote/i.test(remote)
        ? "Remote"
        : "Remote",
    remote_restricted_to: "",
    experience_level: "",
    employment_type: j.job_type || "",
    salary_min: "",
    salary_max: "",
    salary_currency: "USD",
    salary_unit: "",
    key_skills: j.category || "",
    source: "justremote",
    date_posted: isoDate(j.date),
    url: href ? `https://justremote.co/${href}` : "",
    description: "",
  };
}

export async function searchJustremoteJobs() {
  const url = "https://justremote.co/remote-jobs";
  console.log(`[justremote] ${url}`);
  const html = await getText(url);
  const state = extractPreloadedState(html);
  const list = Array.isArray(state?.jobsState?.entity?.all)
    ? state.jobsState.entity.all
    : [];
  if (!list.length) {
    console.warn("[justremote] no jobs in __PRELOADED_STATE__");
    return { jobs: [], status: "empty", note: "preloaded state missing jobs" };
  }

  const kept = [];
  const seen = new Set();
  const counts = emptySkipCounts();
  let scanned = 0;

  for (const raw of list) {
    if (raw?.is_active === false) continue;
    const job = mapJob(raw);
    if (!job?.id || seen.has(job.id)) continue;
    seen.add(job.id);
    scanned += 1;
    if (keepFeedJob(job, counts)) kept.push(job);
  }

  logKept("justremote", kept.length, scanned, counts);
  return { jobs: kept };
}
