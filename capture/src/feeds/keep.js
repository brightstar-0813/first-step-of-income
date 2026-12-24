import { config } from "../config.js";
import {
  matchesTrackTitle,
  hasHybridOrOnsiteSignal,
  isBlockedEmployer,
  isRemoteArrangement,
  isUsFriendlyLocation,
  isWithinRecentDays,
  parsePostedDate,
  isLinkedinLink,
} from "../filter.js";

export function emptySkipCounts() {
  return { employer: 0, nonRemote: 0, location: 0, offTrack: 0, stale: 0 };
}

export function isoDate(value) {
  const d = parsePostedDate(value);
  return d ? d.toISOString().slice(0, 10) : String(value || "");
}

/**
 * Shared keep/drop for JSON/RSS feed jobs. Mutates `counts`.
 */
export function keepFeedJob(job, counts, { skipRecency = false } = {}) {
  if (isBlockedEmployer(job.organization)) {
    counts.employer += 1;
    return false;
  }
  if (!isRemoteArrangement(job.work_arrangement) || hasHybridOrOnsiteSignal(job)) {
    counts.nonRemote += 1;
    return false;
  }
  if (!isUsFriendlyLocation(job.location, job.title, job.description)) {
    counts.location += 1;
    return false;
  }
  if (!matchesTrackTitle(job.title, job.description)) {
    counts.offTrack += 1;
    return false;
  }
  if (isLinkedinLink(job.url)) {
    counts.stale += 1;
    return false;
  }
  if (
    !skipRecency &&
    isWithinRecentDays(job.date_posted, config.recentDays) === false
  ) {
    counts.stale += 1;
    return false;
  }
  return true;
}

export function logKept(source, kept, scanned, counts) {
  console.log(
    `[${source}] kept ${kept} remote ${config.trackLabel} jobs` +
      ` (scanned=${scanned}, skipped employer=${counts.employer},` +
      ` non-remote=${counts.nonRemote}, location=${counts.location},` +
      ` off-track=${counts.offTrack}, stale=${counts.stale})`
  );
}
