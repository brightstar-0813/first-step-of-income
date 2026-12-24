/**
 * NoDesk public RSS — remote jobs board.
 * https://nodesk.co/remote-jobs/index.xml
 */

import { getText } from "../http.js";
import { stripHtml } from "../filter.js";
import {
  emptySkipCounts,
  isoDate,
  keepFeedJob,
  logKept,
} from "../feeds/keep.js";

function rssTag(block, name) {
  const cdata = block.match(
    new RegExp(`<${name}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${name}>`, "i")
  );
  if (cdata) return cdata[1].trim();
  const plain = block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "i"));
  return plain ? plain[1].trim() : "";
}

function decodeEntities(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function splitTitle(rawTitle) {
  const text = decodeEntities(stripHtml(rawTitle)).trim();
  const lower = text.toLowerCase();
  const idx = lower.lastIndexOf(" at ");
  if (idx > 0) {
    return {
      title: text.slice(0, idx).trim(),
      organization: text.slice(idx + 4).trim(),
    };
  }
  return { title: text, organization: "" };
}

function parseRssItems(xml) {
  const items = [];
  const re = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const block = m[1];
    items.push({
      title: rssTag(block, "title"),
      url: rssTag(block, "link"),
      description: rssTag(block, "description"),
      date_posted: rssTag(block, "pubDate"),
    });
  }
  return items;
}

function mapItem(item, index) {
  const { title, organization } = splitTitle(item.title);
  const slug = String(item.url || "")
    .replace(/https?:\/\/(www\.)?nodesk\.co\//i, "")
    .replace(/[^\w/-]+/g, "_")
    .slice(0, 80);
  return {
    id: `nodesk_${slug || index}`,
    title,
    organization,
    location: "",
    work_arrangement: "Remote",
    remote_restricted_to: "",
    experience_level: "",
    employment_type: "",
    salary_min: "",
    salary_max: "",
    salary_currency: "USD",
    salary_unit: "",
    key_skills: "",
    source: "nodesk",
    date_posted: isoDate(item.date_posted),
    url: item.url || "",
    description: stripHtml(item.description).slice(0, 20000),
  };
}

export async function searchNodeskJobs() {
  const url = "https://nodesk.co/remote-jobs/index.xml";
  console.log(`[nodesk] ${url}`);
  const xml = await getText(url);
  const items = parseRssItems(xml);
  const kept = [];
  const seen = new Set();
  const counts = emptySkipCounts();

  for (let i = 0; i < items.length; i += 1) {
    const job = mapItem(items[i], i);
    if (!job.id || seen.has(job.id)) continue;
    seen.add(job.id);
    if (keepFeedJob(job, counts)) kept.push(job);
  }

  logKept("nodesk", kept.length, items.length, counts);
  return { jobs: kept };
}
