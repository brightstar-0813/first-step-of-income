/**
 * Track "ai" — AI roles.
 * Title rules come from the original ai capture bot; location, remote and
 * date rules are shared (../src/filter.js). Users override the search lists
 * in <capture home>/settings.json or env (see ../README.md).
 */

const NOT_ENG_TITLE_RE =
  /\b(account executive|sales|recruiter|recruiting|sourcer|customer success|marketing|product manager|program manager|project manager|designer|writer|intern(?!al)|teacher|instructor)\b/i;

const JUNIOR_TITLE_RE = /\b(junior|jr\.?|intern(?!al)|associate)\b/i;

const SENIORITY = String.raw`(?:senior|sr\.?|staff|lead|principal|head|distinguished|founding)\s+`;

/** Titles that are AI/ML roles by name. */
const AI_TITLE_FAMILY_RE = new RegExp(
  [
    String.raw`\b(?:${SENIORITY})?(?:applied\s+)?(?:gen(?:erative)?[\s-]*)?ai\s*(?:[\/&]\s*ml\s+)?(?:software\s+)?(?:engineers?|developers?|architects?|scientists?)\b`,
    String.raw`\b(?:${SENIORITY})?(?:applied\s+)?(?:ml|machine\s+learning)\s*(?:[\/&]\s*ai\s+)?(?:software\s+)?(?:engineers?|developers?|architects?|scientists?)\b`,
    String.raw`\b(?:${SENIORITY})?agentic(?:\s+ai)?\s+(?:engineers?|developers?)\b`,
    String.raw`\b(?:${SENIORITY})?llms?\s+(?:engineers?|developers?|scientists?)\b`,
    String.raw`\b(?:${SENIORITY})?(?:ai|ml|ai\s*[\/&]\s*ml|machine\s+learning)\s+(?:platform|infrastructure|systems|research)\s+engineers?\b`,
    String.raw`\b(?:${SENIORITY})?mlops\s+(?:engineers?|architects?)\b`,
    String.raw`\b(?:${SENIORITY})?(?:deep\s+learning|computer\s+vision|nlp|natural\s+language\s+processing)\s+(?:engineers?|scientists?)\b`,
    String.raw`\b(?:${SENIORITY})?applied\s+scientists?\b`,
    String.raw`\b(?:${SENIORITY})?research\s+(?:engineers?|scientists?)\b[^\n]{0,60}\b(?:ai|ml|machine\s+learning|llms?|gen(?:erative)?\s*ai|deep\s+learning|nlp|computer\s+vision)\b`,
    String.raw`\b(?:${SENIORITY})?(?:software|backend|full[\s-]?stack|data|systems)\s+engineers?\b[^\n]{0,60}\b(?:ai|ml|ai\s*[\/&]\s*ml|llms?|gen(?:erative)?\s*ai|machine\s+learning|deep\s+learning|nlp|computer\s+vision)\b`,
  ].join("|"),
  "i"
);

/** Backend / platform eng titles that need an AI signal in the JD. */
const BACKEND_TITLE_FAMILY_RE = new RegExp(
  [
    String.raw`\b(?:${SENIORITY})?python\s+backend\s+engineers?\b`,
    String.raw`\b(?:${SENIORITY})?backend\s+software\s+engineers?\b`,
    String.raw`\b(?:${SENIORITY})?software\s+engineers?\s*,?\s*python\b`,
    String.raw`\bpython\s+(?:${SENIORITY})?software\s+engineers?\b`,
    String.raw`\b(?:${SENIORITY})?distributed\s+systems\s+engineers?\b`,
    String.raw`\b(?:${SENIORITY})?platform\s+software\s+engineers?\b`,
    String.raw`\b(?:staff|senior|sr\.?|lead|principal)\s+backend\s+engineers?\b`,
  ].join("|"),
  "i"
);

const TITLE_FAMILY_RE = new RegExp(
  `(?:${AI_TITLE_FAMILY_RE.source})|(?:${BACKEND_TITLE_FAMILY_RE.source})`,
  "i"
);

function keywordPattern(phrase) {
  return phrase
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+")
    .replace(/\\\//g, "\\s*/\\s*");
}

/** AI/ML-specific signals — required for backend-only titles. */
const AI_SIGNAL_PHRASES = [
  "LangChain",
  "LangGraph",
  "RAG",
  "AI Agents",
  "LLM",
  "Model Serving",
  "LLM Inference",
  "Feature Store",
  "Kubeflow",
  "Feast",
  "Model Registry",
  "Model Deployment",
  "Generative AI",
  "GenAI",
  "Agentic AI",
  "OpenAI",
  "Anthropic",
  "vector database",
  "embeddings",
  "prompt engineering",
  "machine learning",
  "deep learning",
  "PyTorch",
  "TensorFlow",
  "scikit-learn",
  "MLOps",
  "MLflow",
  "computer vision",
  "NLP",
  "natural language processing",
  "neural network",
  "Hugging Face",
  "fine-tuning",
  "vLLM",
];

const AI_SIGNAL_RE = new RegExp(
  [
    ...AI_SIGNAL_PHRASES.map((p) => {
      if (p === "LLM") return String.raw`\bllms?\b`;
      return `\\b${keywordPattern(p)}\\b`;
    }),
    String.raw`\b(?:gen(?:erative)?[\s-]?ai|agentic[\s-]?ai|a\.i\.|ai\s*\/\s*ml)\b`,
    String.raw`\b(?:ai|ml)\b`,
  ].join("|"),
  "i"
);

const STACK_PHRASES = [
  "FastAPI",
  "Django",
  "Flask",
  "asyncio",
  "REST API",
  "GraphQL",
  "gRPC",
  "Microservices",
  "AWS",
  "Kubernetes",
  "Docker",
  "CI/CD",
  "Distributed Systems",
  "High Availability",
  "Event-Driven Systems",
  "Event Driven Systems",
  "Python",
  "backend",
];

/** Stack + AI tools from relevance_allow (any one keeps an AI-title role). */
const RELEVANCE_PHRASES = [
  ...STACK_PHRASES,
  "LangChain",
  "LangGraph",
  "RAG",
  "AI Agents",
  "LLM",
  "Model Serving",
  "LLM Inference",
  "Feature Store",
  "Kubeflow",
  "Feast",
  "Model Registry",
  "Model Deployment",
];

const RELEVANCE_RE = new RegExp(
  RELEVANCE_PHRASES.map((p) => {
    if (p === "LLM") return String.raw`\bllms?\b`;
    if (p === "CI/CD") return String.raw`\bci\s*/\s*cd\b`;
    if (p === "gRPC") return String.raw`\bgrpc\b`;
    return `\\b${keywordPattern(p)}\\b`;
  }).join("|"),
  "i"
);

/**
 * Title matches a senior/staff AI or backend eng family. Junior titles are rejected.
 */
function matchesTitleFamily(title) {
  const t = String(title || "");
  if (!t.trim()) return false;
  if (NOT_ENG_TITLE_RE.test(t)) return false;
  if (JUNIOR_TITLE_RE.test(t)) return false;
  return TITLE_FAMILY_RE.test(t);
}

function isAiTitleFamily(title) {
  const t = String(title || "");
  if (!t.trim() || NOT_ENG_TITLE_RE.test(t) || JUNIOR_TITLE_RE.test(t)) return false;
  return AI_TITLE_FAMILY_RE.test(t);
}

/** AI-related: AI title, or AI keywords in title/JD. */
function hasAiRelatedSignal(title, description) {
  if (isAiTitleFamily(title)) return true;
  return AI_SIGNAL_RE.test(`${title || ""}\n${description || ""}`);
}

/** At least one stack / relevance_allow keyword in the title or job description. */
function hasRelevanceKeyword(title, description) {
  return RELEVANCE_RE.test(`${title || ""}\n${description || ""}`);
}

/**
 * Keep any explicit AI/ML title, OR a backend/platform title with an AI/ML signal
 * and at least one stack/relevance keyword.
 * Backend-only titles without AI/ML signal (e.g. only AWS/Docker) are dropped.
 */
function matchesTitleAndKeywords(title, description) {
  if (isAiTitleFamily(title)) return true;
  return (
    matchesTitleFamily(title) &&
    hasAiRelatedSignal(title, description) &&
    hasRelevanceKeyword(title, description)
  );
}


export const track = {
  id: "ai",
  label: "AI",
  filePrefix: "ai_jobs",
  jobsSheetName: "US-AI-Jobs",
  slugPattern: /(-ai-|-ml-|ai-ml|ai-engineer|ai-developer|ml-engineer|ml-scientist|genai|generative-ai|llm|agentic|mlops|ml-platform|machine-learning|deep-learning|computer-vision|nlp|applied-scientist|python-backend|backend-engineer|distributed-systems|platform-engineer)/i,
  /** Cheap listing-title check before a detail page is fetched (lenient). */
  looksTrackTitle(title) {
    return !String(title || "").trim() || matchesTitleFamily(title);
  },
  /** Final title / JD relevance check. */
  matchesTrackTitle(title, description) {
    return matchesTitleAndKeywords(title, description);
  },
  /** Reason string when the employer is blocked for this track, else null. */
  blockedEmployerReason(organization) {
    return null;
  },
  defaults: {
    "searchQ": "Senior AI Engineer",
    "searchQueries": [
      "Senior AI Engineer",
      "Machine Learning Engineer",
      "Senior Machine Learning Engineer",
      "AI ML Engineer",
      "Senior LLM Engineer",
      "Senior Generative AI Engineer",
      "MLOps Engineer",
      "Deep Learning Engineer",
      "NLP Engineer",
      "Applied Scientist",
      "Senior Python Backend Engineer",
      "Senior Backend Software Engineer",
      "Staff Backend Engineer",
      "Distributed Systems Engineer"
    ],
    "jobrightTitles": [
      "Senior AI Engineer",
      "Machine Learning Engineer",
      "Senior Machine Learning Engineer",
      "Staff Machine Learning Engineer",
      "AI/ML Engineer",
      "Senior ML Engineer",
      "Applied ML Engineer",
      "Senior Applied AI Engineer",
      "Senior Generative AI Engineer",
      "Senior LLM Engineer",
      "Senior Agentic AI Engineer",
      "Senior AI Platform Engineer",
      "Senior MLOps Engineer",
      "Deep Learning Engineer",
      "NLP Engineer",
      "Computer Vision Engineer",
      "ML Research Engineer",
      "Applied Scientist",
      "Senior Python Backend Engineer",
      "Senior Backend Software Engineer",
      "Senior Software Engineer Python",
      "Staff Backend Engineer",
      "Senior Distributed Systems Engineer",
      "Senior Platform Software Engineer"
    ],
    "maxPages": 5,
    "searchExtraPages": 3,
    "pageSize": 20,
    "indeedMaxPages": 3,
    "recentDays": 3,
    "jobrightMaxPages": 5,
    "jobicyTags": [
      "ai",
      "ml",
      "llm",
      "machine-learning",
      "deep-learning",
      "python"
    ],
    "greenhouseBoards": [
      "openai",
      "anthropic",
      "huggingface",
      "scale",
      "scaleai",
      "cohere",
      "mistral",
      "perplexity",
      "together",
      "togetherai",
      "groq",
      "modal",
      "wandb",
      "langchain",
      "stability",
      "replicate",
      "cerebras",
      "sambanova",
      "inflection",
      "character",
      "elevenlabs",
      "runway",
      "adept",
      "xai",
      "databricks",
      "snowflakecomputing",
      "datadog",
      "elastic",
      "mongodb",
      "confluent",
      "cloudflare",
      "gitlab",
      "hashicorp",
      "stripe",
      "twilio",
      "okta",
      "notion",
      "figma",
      "asana",
      "airtable",
      "miro",
      "intercom",
      "hubspot",
      "affirm",
      "ramp",
      "brex",
      "plaid",
      "mercury",
      "vanta",
      "gusto",
      "rippling",
      "coinbase",
      "robinhood",
      "block",
      "square",
      "airbnb",
      "doordash",
      "instacart",
      "lyft",
      "dropbox",
      "boxinc",
      "zendesk",
      "calendly",
      "canva",
      "discord",
      "reddit",
      "pinterest",
      "duolingo",
      "grammarly",
      "coursera",
      "udemy",
      "khanacademy",
      "smartsheet",
      "qualtrics",
      "surveymonkey",
      "docusign",
      "flexport",
      "shippo",
      "faire",
      "whatnot",
      "sentry",
      "launchdarkly",
      "fullstory",
      "amplitude",
      "mixpanel",
      "gong",
      "clari",
      "outreach",
      "braze",
      "iterable",
      "klaviyo",
      "crowdstrike",
      "samsara",
      "spotify",
      "adobe",
      "intuit",
      "paypal",
      "sofi",
      "chime",
      "slack",
      "heroku",
      "mulesoft",
      "tableau",
      "workato",
      "celigo",
      "epam",
      "thoughtworks",
      "globant"
    ],
    "leverBoards": [
      "openai",
      "anthropic",
      "huggingface",
      "scaleai",
      "cohere",
      "mistral",
      "together",
      "groq",
      "modal",
      "wandb",
      "langchain",
      "stability",
      "replicate",
      "cerebras",
      "databricks",
      "snowflake",
      "gitlab",
      "cloudflare",
      "datadog",
      "stripe",
      "twilio",
      "zendesk",
      "okta",
      "hubspot",
      "notion",
      "figma",
      "canva",
      "vercel",
      "linear",
      "palantir",
      "anduril",
      "posthog",
      "loom",
      "netflix",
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
      "gong",
      "clari",
      "outreach",
      "docusign",
      "workato"
    ],
    "ashbyBoards": [
      "openai",
      "anthropic",
      "huggingface",
      "scale",
      "cohere",
      "mistral",
      "perplexity",
      "together",
      "groq",
      "modal",
      "wandb",
      "langchain",
      "stability",
      "replicate",
      "databricks",
      "snowflake",
      "notion",
      "linear",
      "vercel",
      "ramp",
      "rippling",
      "vanta",
      "mercury",
      "brex",
      "plaid",
      "asana",
      "figma",
      "canva",
      "intercom",
      "gong",
      "clari",
      "outreach"
    ],
    "roleTitles": [
      "Senior AI Engineer",
      "Machine Learning Engineer",
      "Senior Machine Learning Engineer",
      "Staff Machine Learning Engineer",
      "AI/ML Engineer",
      "Senior ML Engineer",
      "Applied ML Engineer",
      "Senior Applied AI Engineer",
      "Senior Generative AI Engineer",
      "Senior LLM Engineer",
      "Senior Agentic AI Engineer",
      "Senior AI Platform Engineer",
      "Senior MLOps Engineer",
      "Deep Learning Engineer",
      "NLP Engineer",
      "Computer Vision Engineer",
      "ML Research Engineer",
      "Applied Scientist",
      "Senior Python Backend Engineer",
      "Senior Backend Software Engineer",
      "Senior Software Engineer Python",
      "Staff Backend Engineer",
      "Senior Distributed Systems Engineer",
      "Senior Platform Software Engineer"
    ],
    "sources": {
      "dice": true,
      "jobright": true,
      "builtin": true,
      "greenhouse": true,
      "ziprecruiter": false,
      "monster": false,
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
      "justremote": true,
      "indeed": true,
      "usajobs": true,
      "adzuna": true,
      "googlejobs": true,
      "lever": true,
      "ashby": true
    }
  },
};

export default track;
