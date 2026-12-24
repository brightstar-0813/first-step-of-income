/**
 * Remote Rocketship — US remote openings via public sitemaps (no paid API).
 * Filters track slugs from us/sitemap_job_openings_us_*.xml.
 * https://www.remoterocketship.com/sitemap.xml
 */

import { config } from "../config.js";
import { getText } from "../http.js";
import {
  emptySkipCounts,
  isoDate,
  keepFeedJob,
  logKept,
} from "../feeds/keep.js";

const SITEMAPS = [
  "https://www.remoterocketship.com/us/sitemap_job_openings_us_1.xml",
  "https://www.remoterocketship.com/us/sitemap_job_openings_us_2.xml",
  "https://www.remoterocketship.com/sitemap_job_openings_worldwide.xml",
];

const TRACK_SLUG_RE = config.slugPattern;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function companyFromUrl(url) {
  const m = String(url || "").match(/\/company\/([^/]+)\//i);
  if (!m) return "";
  return m[1]
    .replace(/-/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bOrg\b/i, "")
    .trim();
}

function titleFromUrl(url) {
  const m = String(url || "").match(/\/jobs\/([^/]+)\/?$/i);
  if (!m) return "";
  let slug = m[1]
    .replace(/-united-states-remote(-\d+)?$/i, "")
    .replace(/-remote(-\d+)?$/i, "")
    .replace(/-/g, " ")
    .trim();
  return slug.replace(/\b\w/g, (c) => c.toUpperCase());
}

function mapEntry(url, lastmod, locationLabel = "United States") {
  const idSlug = String(url || "")
    .replace(/^https?:\/\/(www\.)?remoterocketship\.com\//i, "")
    .replace(/[^\w/-]+/g, "_")
    .slice(0, 120);
  return {
    id: `remoterocketship_${idSlug}`,
    title: titleFromUrl(url),
    organization: companyFromUrl(url),
    location: /\/us\//i.test(url) ? "United States" : locationLabel,
    work_arrangement: "Remote",
    remote_restricted_to: "",
    experience_level: "",
    employment_type: "",
    salary_min: "",
    salary_max: "",
    salary_currency: "USD",
    salary_unit: "",
    key_skills: "",
    source: "remoterocketship",
    date_posted: isoDate(lastmod),
    url,
    description: "",
  };
}

function parseSitemap(xml) {
  const out = [];
  const re =
    /<url>\s*<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>\s*<\/url>/gi;
  let m;
  while ((m = re.exec(xml))) {
    out.push({ url: m[1].trim(), lastmod: m[2].trim() });
  }
  return out;
}

export async function searchRemoterocketshipJobs() {
  const kept = [];
  const seen = new Set();
  const counts = emptySkipCounts();
  let scanned = 0;
  const cutoffMs =
    Date.now() - Math.max(1, config.recentDays || 7) * 24 * 60 * 60 * 1000;

  for (let i = 0; i < SITEMAPS.length; i += 1) {
    const smUrl = SITEMAPS[i];
    const locationLabel = /worldwide/i.test(smUrl)
      ? "Worldwide"
      : "United States";
    console.log(`[remoterocketship] ${smUrl}`);
    let xml;
    try {
      xml = await getText(smUrl, { timeoutMs: 90000 });
    } catch (err) {
      console.warn(`[remoterocketship] sitemap failed: ${err.message}`);
      continue;
    }
    const entries = parseSitemap(xml);
    for (const { url, lastmod } of entries) {
      if (!TRACK_SLUG_RE.test(url)) continue;
      const mod = Date.parse(lastmod);
      if (Number.isFinite(mod) && mod < cutoffMs) continue;
      const job = mapEntry(url, lastmod, locationLabel);
      if (!job.id || seen.has(job.id)) continue;
      seen.add(job.id);
      scanned += 1;
      if (keepFeedJob(job, counts)) kept.push(job);
    }
    if (i < SITEMAPS.length - 1) await sleep(400);
  }

  logKept("remoterocketship", kept.length, scanned, counts);
  return { jobs: kept };
}
