/**
 * Track "fs" — Full Stack roles.
 * Title rules come from the original fs capture bot; location, remote and
 * date rules are shared (../src/filter.js). Users override the search lists
 * in <capture home>/settings.json or env (see ../README.md).
 */

const FULL_STACK_TITLE_RE =
  /\b(full[\s-]?stack|fullstack|mern|mean|mevn)\b/i;

const NEXT_STACK_TITLE_RE = /\bnext\.?js\b/i;

const REACT_NODE_TITLE_RE =
  /\b((react|reactjs).{0,24}(node|nodejs|express|nest)|(node|nodejs|express|nest).{0,24}(react|reactjs))\b/i;

const FULL_STACK_AI_TITLE_RE = new RegExp(
  [
    String.raw`\b(?:full[\s-]?stack|fullstack).{0,30}\b(?:ai|llm|genai|generative\s*ai|agentic)\b`,
    String.raw`\b(?:ai|llm|genai|generative\s*ai|agentic).{0,30}\b(?:full[\s-]?stack|fullstack)\b`,
  ].join("|"),
  "i"
);

const NON_ENG_TITLE_RE =
  /\b(account\s+executive|account\s+manager|sales\s+(representative|engineer|manager|director)|recruiter|recruiting|sourcer|customer\s+success|marketing\s+manager|product\s+manager|program\s+manager|project\s+manager|designer|ux\s+designer|ui\s+designer|writer|intern(?!al)|teacher|instructor)\b/i;

const DATA_SCIENCE_TITLE_RE =
  /\b(data\s+scientist|data\s+engineer|ml\s+researcher|research\s+scientist|machine\s+learning\s+(scientist|researcher)|applied\s+scientist|analytics\s+engineer)\b/i;

const FRONTEND_ONLY_TITLE_RE =
  /\b((front[\s-]?end|frontend|ui)\s+(engineers?|developers?)|react\s+(engineers?|developers?)|angular\s+(engineers?|developers?)|vue(?:\.?js)?\s+(engineers?|developers?))\b/i;

const BACKEND_ONLY_TITLE_RE =
  /\b((back[\s-]?end|backend)\s+(engineers?|developers?)|node(?:\.?js)?\s+(engineers?|developers?)|python\s+(engineers?|developers?)|java\s+(engineers?|developers?)|go(?:lang)?\s+(engineers?|developers?))\b/i;

const GENERIC_SWE_TITLE_RE = new RegExp(
  [
    String.raw`\b(?:software|application|web|product|platform)\s+(?:engineers?|developers?)\b`,
    String.raw`\b(?:engineers?|developers?)\b`,
    String.raw`\b(?:architects?|tech(?:nical)?\s+leads?)\b`,
    String.raw`\b(?:ai|llm|ml|genai|generative\s+ai|applied\s+ai|machine\s+learning)\s+(?:engineers?|developers?)\b`,
  ].join("|"),
  "i"
);

const FRONTEND_SIGNAL_RE =
  /\b(react(?:\.?js)?|next\.?js|vue(?:\.?js)?|angular|svelte|remix|typescript|javascript|html5?|css3?|front[\s-]?end|frontend|ui\s+(?:components?|development)|tailwind)\b/i;

const BACKEND_SIGNAL_RE =
  /\b(node(?:\.?js)?|express|nest(?:js)?|python|django|flask|fastapi|java\b|spring(?:\s+boot)?|golang|\bgo\b|ruby|rails|php|laravel|\.net|c#|rest(?:ful)?\s*apis?|\bapis?\b|graphql|microservices|postgres(?:ql)?|mysql|mongodb|sql|back[\s-]?end|backend|server[\s-]?side)\b/i;

const AI_SIGNAL_RE = new RegExp(
  [
    String.raw`\bllms?\b`,
    String.raw`\b(?:gen(?:erative)?[\s-]?ai|agentic(?:\s+ai)?|rag|retrieval[\s-]augmented)\b`,
    String.raw`\b(?:langchain|langgraph|openai|anthropic|huggingface|hugging\s+face|vector\s+(?:db|database|store)|embeddings?|prompt\s+engineering|ai\s+agents?|chatgpt|gpt-?\d*)\b`,
    String.raw`\b(?:full[\s-]?stack\s+ai|ai\s+full[\s-]?stack)\b`,
  ].join("|"),
  "i"
);

const EXPLICIT_FULL_STACK_JD_RE =
  /\b(full[\s-]?stack|fullstack|front[\s-]?end\s+and\s+back[\s-]?end|frontend\s+and\s+backend|both\s+front[\s-]?end\s+and\s+back[\s-]?end)\b/i;

function jobBlob(title, description) {
  return `${title || ""}\n${description || ""}`;
}

function hasFrontendSignal(title, description) {
  return FRONTEND_SIGNAL_RE.test(jobBlob(title, description));
}

function hasBackendSignal(title, description) {
  return BACKEND_SIGNAL_RE.test(jobBlob(title, description));
}

function hasFullStackJdSignal(title, description) {
  const blob = jobBlob(title, description);
  if (EXPLICIT_FULL_STACK_JD_RE.test(blob)) return true;
  return FRONTEND_SIGNAL_RE.test(blob) && BACKEND_SIGNAL_RE.test(blob);
}

function hasAiSignal(title, description) {
  return AI_SIGNAL_RE.test(jobBlob(title, description));
}

function isFullStackTitle(title) {
  const t = String(title || "");
  return (
    FULL_STACK_TITLE_RE.test(t) ||
    NEXT_STACK_TITLE_RE.test(t) ||
    REACT_NODE_TITLE_RE.test(t) ||
    FULL_STACK_AI_TITLE_RE.test(t)
  );
}

function isFullStackAiTitle(title) {
  return FULL_STACK_AI_TITLE_RE.test(String(title || ""));
}

/**
 * Cheap listing-title check used to skip irrelevant detail scrapes.
 * Generic SWE / AI engineer titles stay so the JD can confirm full-stack work.
 */
function looksFullStackTitle(title) {
  const t = String(title || "");
  if (!t.trim()) return true;
  if (isFullStackTitle(t)) return true;
  if (NON_ENG_TITLE_RE.test(t)) return false;
  if (DATA_SCIENCE_TITLE_RE.test(t)) return false;
  if (FRONTEND_ONLY_TITLE_RE.test(t) || BACKEND_ONLY_TITLE_RE.test(t)) {
    return true;
  }
  if (GENERIC_SWE_TITLE_RE.test(t)) return true;
  return false;
}

/**
 * True when the job is a Full Stack or Full Stack AI role.
 * Full-stack / MERN / Next.js / React+Node titles keep even with a thin JD.
 * Generic SWE, frontend, backend, and AI engineer titles need a full-stack JD.
 */
function containsFullStack(title, description) {
  const t = String(title || "");
  const d = String(description || "");
  if (!t.trim()) return hasFullStackJdSignal(t, d);
  if (isFullStackTitle(t)) return true;
  if (NON_ENG_TITLE_RE.test(t)) return false;
  if (DATA_SCIENCE_TITLE_RE.test(t) && !hasFullStackJdSignal(t, d)) return false;
  if (!looksFullStackTitle(t)) return false;
  return hasFullStackJdSignal(t, d);
}

export const track = {
  id: "fs",
  label: "Full Stack",
  filePrefix: "fs_jobs",
  jobsSheetName: "US-FS-Jobs",
  slugPattern: /full-stack|fullstack|full_stack|mern|mean|nextjs|next-js|react-node|llm-full|ai-full|generative-ai|full-stack-ai|ai-full-stack/i,
  /** Cheap listing-title check before a detail page is fetched (lenient). */
  looksTrackTitle(title) {
    return looksFullStackTitle(title);
  },
  /** Final title / JD relevance check. */
  matchesTrackTitle(title, description) {
    return containsFullStack(title, description);
  },
  /** Reason string when the employer is blocked for this track, else null. */
  blockedEmployerReason(organization) {
    return null;
  },
  defaults: {
    "searchQ": "Full Stack",
    "searchQueries": [
      "Full Stack",
      "Full Stack Engineer",
      "Full Stack Developer",
      "Full Stack AI",
      "AI Full Stack",
      "LLM Full Stack",
      "Generative AI Full Stack",
      "Next.js Full Stack",
      "React Node",
      "MERN",
      "TypeScript Full Stack"
    ],
    "roleTitles": [
      "Full Stack Engineer",
      "Full Stack Developer",
      "Senior Full Stack Engineer",
      "Full Stack Software Engineer",
      "Full Stack AI Engineer",
      "AI Full Stack Engineer",
      "Generative AI Full Stack Engineer",
      "LLM Full Stack Engineer",
      "Full Stack TypeScript Engineer",
      "MERN Developer",
      "Next.js Full Stack",
      "React Node Developer"
    ],
    "jobrightTitles": [
      "Full Stack Engineer",
      "Full Stack Developer",
      "Senior Full Stack Engineer",
      "Full Stack Software Engineer",
      "Full Stack AI Engineer",
      "AI Full Stack Engineer",
      "Generative AI Full Stack Engineer",
      "LLM Full Stack Engineer",
      "Full Stack TypeScript Engineer",
      "MERN Developer",
      "Next.js Full Stack",
      "React Node Developer"
    ],
    "maxPages": 8,
    "searchExtraPages": 3,
    "rolePages": 3,
    "pageSize": 50,
    "indeedMaxPages": 5,
    "recentDays": 3,
    "jobrightMaxPages": 5,
    "simplyhiredPages": 2,
    "jobicyTags": [
      "javascript",
      "react",
      "nodejs",
      "python",
      "typescript",
      "ai",
      "llm",
      "fullstack"
    ],
    "greenhouseBoards": [
      "stripe",
      "notion",
      "figma",
      "asana",
      "airtable",
      "intercom",
      "dropbox",
      "gitlab",
      "cloudflare",
      "datadog",
      "mongodb",
      "elastic",
      "confluent",
      "twilio",
      "okta",
      "zendesk",
      "hubspot",
      "gusto",
      "rippling",
      "affirm",
      "sofi",
      "chime",
      "plaid",
      "brex",
      "ramp",
      "mercury",
      "vanta",
      "airbnb",
      "doordash",
      "instacart",
      "coinbase",
      "robinhood",
      "discord",
      "reddit",
      "pinterest",
      "lyft",
      "spotify",
      "miro",
      "grammarly",
      "duolingo",
      "coursera",
      "calendly",
      "samsara",
      "crowdstrike",
      "flexport",
      "anthropic",
      "openai",
      "databricks",
      "snowflakecomputing",
      "hashicorp",
      "netlify",
      "vercel",
      "supabase",
      "posthog",
      "shopify",
      "huggingface",
      "scaleai",
      "cohere",
      "launchdarkly",
      "sentry",
      "pagerduty",
      "newrelic",
      "fastly",
      "digitalocean",
      "heroku",
      "intuit",
      "adobe",
      "paypal",
      "block",
      "square",
      "boxinc",
      "smartsheet",
      "qualtrics",
      "amplitude",
      "mixpanel",
      "pendo",
      "braze",
      "iterable",
      "klaviyo",
      "epam",
      "thoughtworks",
      "globant",
      "accenture",
      "ibm"
    ],
    "leverBoards": [
      "netflix",
      "canva",
      "figma",
      "notion",
      "vercel",
      "linear",
      "anthropic",
      "openai",
      "stripe",
      "twilio",
      "zendesk",
      "okta",
      "hubspot",
      "databricks",
      "snowflake",
      "gitlab",
      "cloudflare",
      "datadog",
      "airbnb",
      "coinbase",
      "robinhood",
      "plaid",
      "brex",
      "ramp",
      "gusto",
      "rippling",
      "intercom",
      "asana",
      "palantir",
      "anduril",
      "scaleai",
      "posthog",
      "loom",
      "floqast",
      "tipalti",
      "billcom",
      "retool",
      "cursor",
      "supabase",
      "shopify",
      "huggingface"
    ],
    "ashbyBoards": [
      "ramp",
      "notion",
      "linear",
      "vercel",
      "openai",
      "anthropic",
      "rippling",
      "vanta",
      "mercury",
      "brex",
      "plaid",
      "databricks",
      "snowflake",
      "asana",
      "figma",
      "canva",
      "intercom",
      "cursor",
      "retool",
      "sidecar",
      "supabase",
      "posthog",
      "huggingface",
      "cohere",
      "anyscale",
      "modal",
      "replicate"
    ],
    "sources": {
      "dice": true,
      "jobright": true,
      "builtin": true,
      "greenhouse": true,
      "ziprecruiter": false,
      "monster": false,
      "indeed": true,
      "simplyhired": true,
      "careerbuilder": false,
      "remotive": true,
      "jobicy": true,
      "remoteok": true,
      "wwr": true,
      "himalayas": true,
      "jobgether": true,
      "arbeitnow": true,
      "themuse": false,
      "workingnomads": true,
      "jobspresso": true,
      "skipthedrive": true,
      "arc": true,
      "remoterocketship": true,
      "nodesk": true,
      "dynamitejobs": true,
      "justremote": true,
      "usajobs": true,
      "adzuna": true,
      "googlejobs": true,
      "lever": true,
      "ashby": true
    }
  },
};

export default track;
