/**
 * Resume / cover-letter PDFs: keep body text justified to both margins but never split a word
 * across lines (user report 2026-12-04: words broken mid-word in printed PDFs).
 *
 * Causes handled here:
 *  - soft hyphens (U+00AD / &shy;) and zero-width spaces in AI text give Chrome break points
 *    inside words — removed from the HTML before printing;
 *  - `hyphens` / `word-break` / `overflow-wrap` on body copy — reset to no-split values.
 * Contact lines keep their own wrapping (long emails / URLs).
 */

/** Characters that let Chrome break inside a word. Word joiner (U+2060) and BOM are harmless. */
const WORD_SPLIT_CHARS_RE = /­|​|&shy;|&#173;|&#x0*ad;|&#8203;|&#x0*200b;/gi;

export const NO_WORD_SPLIT_CSS = `
p, li {
  hyphens: none !important;
  -webkit-hyphens: none !important;
  word-break: normal !important;
  overflow-wrap: normal !important;
  word-wrap: normal !important;
  text-justify: inter-word !important;
}
`;

const MARKER = "data-bb-no-word-split";

export function stripWordSplitChars(html) {
  return String(html ?? "").replace(WORD_SPLIT_CHARS_RE, "");
}

/** Strip split characters and append the no-split rule as the last style in <head>. */
export function applyNoWordSplit(html) {
  const clean = stripWordSplitChars(html);
  if (clean.includes(MARKER)) return clean;
  const style = `<style ${MARKER}>${NO_WORD_SPLIT_CSS}</style>`;
  if (/<\/head>/i.test(clean)) return clean.replace(/<\/head>/i, `${style}</head>`);
  if (/<body[^>]*>/i.test(clean)) return clean.replace(/<body[^>]*>/i, (m) => `${style}${m}`);
  return `${style}${clean}`;
}
