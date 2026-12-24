/**
 * Person data is local (people/<id>/ folders, gitignored). Tests that check one real
 * person's data skip when that file is absent (fresh clone = example person only).
 * Tests stay generic: they loop over whatever built-in people exist locally, so no
 * real name, id or personal fact is written into a test.
 */
import { BUILTIN_PROFILES } from "../../profiles.js";

export function localPerson(id) {
  return BUILTIN_PROFILES.find((p) => p.id === id && p.kind !== "coverLetter") || null;
}

export function masterOf(id) {
  return localPerson(id)?.masterResume || "";
}

/** node:test options: skip unless every listed person is present locally. */
export function needPeople(...ids) {
  const missing = ids.filter((id) => !localPerson(id));
  return missing.length ? { skip: `local person data missing: ${missing.join(", ")}` } : {};
}

/** Every built-in resume person present locally (the cover-letter generator excluded). */
export function builtinPeople(predicate = () => true) {
  return BUILTIN_PROFILES.filter((p) => p.kind !== "coverLetter" && predicate(p));
}

/** node:test options: skip unless at least one local built-in person matches `predicate`. */
export function needAnyPerson(predicate = () => true, what = "matching person") {
  return builtinPeople(predicate).length ? {} : { skip: `no local built-in ${what}` };
}

/** First local built-in on `track` (else the first built-in, else ""), for prompt-building tests. */
export function personIdForTrack(track) {
  const people = builtinPeople();
  return (people.find((p) => p.roleTrack === track) || people[0])?.id || "";
}
