/**
 * Track "sf" — Salesforce roles.
 * Title rules come from the original sf capture bot; location, remote and
 * date rules are shared (../src/filter.js). Users override the search lists
 * in <capture home>/settings.json or env (see ../README.md).
 */

const SF_PRODUCT_RE = new RegExp(
  [
    "salesforce",
    "salesfoce",
    "salseforce",
    "health\\s*cloud",
    "healthcloud",
    "salesforce\\s+data\\s*cloud",
    "datacloud",
    "marketing\\s*cloud",
    "service\\s*cloud",
    "commerce\\s*cloud",
    "experience\\s*cloud",
    "community\\s*cloud",
    "revenue\\s*cloud",
    "sales\\s*cloud",
    "industry\\s*cloud",
    "financial\\s*services\\s*cloud",
    "nonprofit\\s*cloud",
    "education\\s*cloud",
    "manufacturing\\s*cloud",
    "consumer\\s*goods\\s*cloud",
    "public\\s*sector\\s*cloud",
    "communications\\s*cloud",
    "\\bnpsp\\b",
    "agentforce",
    "omnistudio",
    "vlocity",
    "\\bsfmc\\b",
    "\\bsfcc\\b",
    "pardot",
    "account\\s+engagement",
    "lightning\\s+web\\s+components",
    "\\blwc\\b",
    "steelbrick",
    "salesforce\\s+cpq",
    "salesforce\\s+flow",
    "\\bsoql\\b",
    "\\bsosl\\b",
    "\\bmulesoft\\b",
    "einstein\\s+(gpt|copilot|analytics|for\\s+sales|for\\s+service)",
    "apex\\s+(class(?:es)?|trigger(?:s)?|code|developer|programming)",
  ].join("|"),
  "i"
);

/** Product names that are stronger than a passing "Salesforce" CRM mention. */
const SF_STRONG_JD_RE = new RegExp(
  [
    "health\\s*cloud",
    "healthcloud",
    "salesforce\\s+data\\s*cloud",
    "datacloud",
    "marketing\\s*cloud",
    "service\\s*cloud",
    "commerce\\s*cloud",
    "experience\\s*cloud",
    "community\\s*cloud",
    "revenue\\s*cloud",
    "sales\\s*cloud",
    "financial\\s*services\\s*cloud",
    "nonprofit\\s*cloud",
    "\\bnpsp\\b",
    "agentforce",
    "omnistudio",
    "vlocity",
    "\\bsfmc\\b",
    "\\bsfcc\\b",
    "pardot",
    "account\\s+engagement",
    "lightning\\s+web\\s+components",
    "\\blwc\\b",
    "steelbrick",
    "salesforce\\s+cpq",
    "\\bsoql\\b",
    "\\bsosl\\b",
    "\\bmulesoft\\b",
    "apex\\s+(class(?:es)?|trigger(?:s)?|code|developer|programming)",
  ].join("|"),
  "i"
);

const SF_ROLE_IN_JD_RE =
  /\bsalesforce\s+(admin(?:istrator)?|developer|architect|consultant|engineer|platform|cpq|commerce|flow|lightning|certified|experience|marketing\s+cloud|service\s+cloud|health\s+cloud|data\s+cloud)/i;

const OTHER_CRM_RE =
  /hubspot|microsoft\s*dynamics|dynamics\s*365|zoho|pipedrive|oracle\s*(crm|sales)?|sap\s*crm|freshsales|sugarcrm|zendesk|servicenow|veeva|salesloft/i;

const COMPETING_PLATFORM_RE =
  /\b(magento|shopify|woocommerce|servicenow|workday|veeva|hubspot|salesloft|docusign|sap\b|oracle|epic\b|netsuite)\b/i;

/** Liebao relevance_deny: sales titles that mention Salesforce are still not SF roles. */
const SALES_ROLE_DENY_RE =
  /\b(account\s+executive|account\s+manager|sales\s+representative|sales\s+force\s+effectiveness|sales\s+force\s+management|regional\s+sales)\b/i;

// Matches the Salesforce company as an employer, e.g. "Salesforce",
// "Salesforce.com", "Salesforce, Inc." — but NOT staffing/consulting firms
// that merely have "Salesforce" as part of a longer name.
const SALESFORCE_EMPLOYER_RE = /^\s*salesforce(?:\.com|,?\s*inc\.?)?\s*$/i;

// ICF / ICF International / ICF Consulting Group, etc. — permanently excluded.
const ICF_EMPLOYER_RE = /^\s*icf\b/i;

function isPassingCrmMention(description) {
  const d = String(description || "");
  if (/salesforce\s*[,;/|&]\s*/i.test(d) && OTHER_CRM_RE.test(d)) return true;
  if (OTHER_CRM_RE.test(d) && /[,;/|&]\s*salesforce\b/i.test(d)) return true;
  if (/(such as|including|e\.g\.|for example|like)\s+[^\n.]{0,60}salesforce/i.test(d)) {
    return true;
  }
  if (/salesforce\s+(or|and)\s+(similar|equivalent|other|hubspot|dynamics)/i.test(d)) {
    return true;
  }
  if (
    /(crms?|crm platforms?|crm tools?|crm systems?)\s*[:(\-]?[^\n.]{0,80}salesforce/i.test(d) &&
    OTHER_CRM_RE.test(d)
  ) {
    return true;
  }
  return false;
}

/**
 * Cheap listing-title check used to skip irrelevant detail scrapes.
 * CRM-titled roles are included unless they name a competing CRM.
 */
function looksSalesforceTitle(title) {
  const t = String(title || "");
  if (!t.trim()) return true;
  if (SALES_ROLE_DENY_RE.test(t)) return false;
  if (SF_PRODUCT_RE.test(t)) return true;
  if (/\bcpq\b/i.test(t) && !/\b(oracle|sap)\b/i.test(t)) return true;
  if (COMPETING_PLATFORM_RE.test(t) && !SF_PRODUCT_RE.test(t)) return false;
  if (/\bcrm\b/i.test(t) && !OTHER_CRM_RE.test(t)) return true;
  return false;
}

/**
 * True when the job is a Salesforce-ecosystem role (product keywords in the
 * title, or a Salesforce product/role in the JD with a technical title) —
 * not a passing CRM name-drop.
 */
function containsSalesforce(title, description) {
  const t = String(title || "");
  const d = String(description || "");
  if (SALES_ROLE_DENY_RE.test(t)) return false;
  if (SF_PRODUCT_RE.test(t)) return true;
  if (/\bcpq\b/i.test(t) && !/\b(oracle|sap)\b/i.test(t)) return true;
  if (COMPETING_PLATFORM_RE.test(t) && !SF_PRODUCT_RE.test(t)) return false;
  if (!t.trim()) {
    return (
      (SF_STRONG_JD_RE.test(d) || SF_ROLE_IN_JD_RE.test(d)) &&
      !isPassingCrmMention(d)
    );
  }
  if (!looksSalesforceTitle(t)) return false;
  if (isPassingCrmMention(d)) return false;
  return SF_STRONG_JD_RE.test(d) || SF_ROLE_IN_JD_RE.test(d);
}

function isSalesforceEmployer(organization) {
  return SALESFORCE_EMPLOYER_RE.test(String(organization || "").trim());
}

function isIcfEmployer(organization) {
  return ICF_EMPLOYER_RE.test(String(organization || "").trim());
}

/** Employers we never keep (Salesforce-the-company, ICF, …). */
function isBlockedEmployer(organization) {
  return isSalesforceEmployer(organization) || isIcfEmployer(organization);
}

function blockedEmployerReason(organization) {
  if (isSalesforceEmployer(organization)) return "employer is Salesforce";
  if (isIcfEmployer(organization)) return "employer is ICF";
  return null;
}

export const track = {
  id: "sf",
  label: "Salesforce",
  filePrefix: "sf_jobs",
  jobsSheetName: "US-SF-Jobs",
  slugPattern: /salesforce|mulesoft|health-cloud|data-cloud|marketing-cloud|service-cloud|agentforce|omnistudio|revenue-cloud|financial-services-cloud|\bsfmc\b|salesforce-cpq|apex-|npsp/i,
  /** Cheap listing-title check before a detail page is fetched (lenient). */
  looksTrackTitle(title) {
    return looksSalesforceTitle(title);
  },
  /** Final title / JD relevance check. */
  matchesTrackTitle(title, description) {
    return containsSalesforce(title, description);
  },
  /** Reason string when the employer is blocked for this track, else null. */
  blockedEmployerReason(organization) {
    return blockedEmployerReason(organization);
  },
  defaults: {
    "searchQ": "Salesforce",
    "searchQueries": [
      "Salesforce",
      "Health Cloud",
      "Data Cloud",
      "Marketing Cloud",
      "Service Cloud",
      "Agentforce",
      "OmniStudio",
      "Salesforce CPQ",
      "MuleSoft",
      "Apex",
      "Revenue Cloud",
      "Financial Services Cloud"
    ],
    "roleTitles": [
      "Salesforce Administrator",
      "Salesforce Developer",
      "Salesforce Consultant",
      "Salesforce Business Analyst",
      "Salesforce Architect",
      "Salesforce Solution Architect",
      "Salesforce Solutions Architect",
      "Salesforce Technical Architect",
      "Salesforce Engineer",
      "Salesforce Technical Lead",
      "Salesforce Technical Consultant",
      "Salesforce Functional Consultant",
      "Salesforce QA Engineer",
      "Salesforce Quality Assurance",
      "Salesforce Testing",
      "Salesforce DevOps Engineer",
      "Salesforce Support Engineer",
      "Salesforce Integration",
      "Salesforce Product Owner",
      "Salesforce Project Manager",
      "Salesforce Marketing Cloud",
      "Marketing Cloud Developer",
      "MuleSoft Developer",
      "Salesforce CPQ",
      "Salesforce CPQ Developer",
      "Health Cloud",
      "Data Cloud",
      "Service Cloud",
      "Revenue Cloud",
      "Financial Services Cloud",
      "OmniStudio",
      "Agentforce"
    ],
    "jobrightTitles": [
      "Salesforce Administrator",
      "Salesforce Developer",
      "Salesforce Consultant",
      "Salesforce Business Analyst",
      "Salesforce Architect",
      "Salesforce Solution Architect",
      "Salesforce Solutions Architect",
      "Salesforce Technical Architect",
      "Salesforce Engineer",
      "Salesforce Technical Lead",
      "Salesforce Technical Consultant",
      "Salesforce Functional Consultant",
      "Salesforce QA Engineer",
      "Salesforce Quality Assurance",
      "Salesforce Testing",
      "Salesforce DevOps Engineer",
      "Salesforce Support Engineer",
      "Salesforce Integration",
      "Salesforce Product Owner",
      "Salesforce Project Manager",
      "Salesforce Marketing Cloud",
      "Marketing Cloud Developer",
      "MuleSoft Developer",
      "Salesforce CPQ",
      "Salesforce CPQ Developer",
      "Health Cloud",
      "Data Cloud",
      "Service Cloud",
      "Revenue Cloud",
      "Financial Services Cloud",
      "OmniStudio",
      "Agentforce"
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
      "salesforce",
      "crm",
      "mulesoft",
      "apex",
      "agentforce",
      "sfmc"
    ],
    "greenhouseBoards": [
      "copado",
      "gearset",
      "ownbackup",
      "own",
      "ncino",
      "conga",
      "servicemax",
      "certinia",
      "financialforce",
      "heroku",
      "mulesoft",
      "tableau",
      "slack",
      "trailhead",
      "docusign",
      "workato",
      "celigo",
      "jitterbit",
      "informatica",
      "snaplogic",
      "odaseva",
      "flosum",
      "autorabit",
      "prodly",
      "salto",
      "slalom",
      "persistent",
      "osfdigital",
      "cloudkettle",
      "gong",
      "clari",
      "highspot",
      "seismic",
      "outreach",
      "salesloft",
      "zoominfo",
      "demandbase",
      "6sense",
      "braze",
      "iterable",
      "klaviyo",
      "gainsight",
      "pendo",
      "amplitude",
      "mixpanel",
      "launchdarkly",
      "fullstory",
      "sentry",
      "stripe",
      "twilio",
      "zendesk",
      "okta",
      "intuit",
      "adobe",
      "paypal",
      "block",
      "square",
      "snowflakecomputing",
      "databricks",
      "hubspot",
      "dropbox",
      "boxinc",
      "smartsheet",
      "qualtrics",
      "gusto",
      "rippling",
      "affirm",
      "sofi",
      "chime",
      "gitlab",
      "cloudflare",
      "datadog",
      "mongodb",
      "elastic",
      "confluent",
      "airbnb",
      "doordash",
      "instacart",
      "coinbase",
      "robinhood",
      "plaid",
      "brex",
      "ramp",
      "mercury",
      "vanta",
      "asana",
      "notion",
      "figma",
      "calendly",
      "intercom",
      "anthropic",
      "openai",
      "discord",
      "reddit",
      "pinterest",
      "lyft",
      "airtable",
      "miro",
      "grammarly",
      "duolingo",
      "coursera",
      "samsara",
      "crowdstrike",
      "flexport",
      "spotify",
      "epam",
      "thoughtworks",
      "globant",
      "cloudforgood",
      "blackthorn",
      "dealhub",
      "apolloio",
      "veeva",
      "salesforce",
      "trailheadservices",
      "accenture",
      "deloittedigital",
      "capgemini",
      "cognizant",
      "infosys",
      "wipro",
      "tcs",
      "ibm",
      "pwc",
      "ey",
      "kpmg"
    ],
    "leverBoards": [
      "copado",
      "gearset",
      "ownbackup",
      "ncino",
      "conga",
      "certinia",
      "mulesoft",
      "tableau",
      "slack",
      "docusign",
      "workato",
      "celigo",
      "gong",
      "clari",
      "outreach",
      "salesloft",
      "highspot",
      "seismic",
      "zoominfo",
      "slalom",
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
      "veeva",
      "blackthorn",
      "dealhub",
      "floqast",
      "tipalti",
      "billcom"
    ],
    "ashbyBoards": [
      "copado",
      "gearset",
      "ownbackup",
      "ncino",
      "conga",
      "certinia",
      "workato",
      "gong",
      "clari",
      "outreach",
      "salesloft",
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
      "veeva",
      "blackthorn",
      "dealhub",
      "cursor",
      "retool",
      "sidecar"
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
