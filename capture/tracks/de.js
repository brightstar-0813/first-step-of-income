/**
 * Track "de" — Data Engineering roles.
 * Title rules come from the original de capture bot; location, remote and
 * date rules are shared (../src/filter.js). Users override the search lists
 * in <capture home>/settings.json or env (see ../README.md).
 */

const NON_ENG_TITLE_RE =
  /\b(account executive|sales|recruiter|recruiting|sourcer|customer success|marketing|product manager|program manager|project manager|designer|writer|intern(?!al)|teacher|instructor|data entry)\b/i;

const SKIP_NEAR_DE_RE =
  /\b(data[\s-]?scientists?|data[\s-]?analysts?|business[\s-]?analysts?|research[\s-]?scientists?|machine[\s-]?learning[\s-]?engineers?|ml[\s-]?engineers?)\b/i;

const DATA_CENTER_RE = /\bdata[\s-]?cent(?:er|re)s?\b/i;
const DATA_FETCHING_RE = /\bdata[\s-]?fetching\b/i;

const DATA_ENG_RE = new RegExp(
  [
    String.raw`\b(?:big[\s-]?data|analytics|etl|elt)\b.{0,32}\b(?:engineers?|engineering|developers?)\b`,
    String.raw`\b(?:engineers?|engineering|developers?)\b.{0,32}\b(?:big[\s-]?data|analytics|etl|elt)\b`,
    String.raw`\bdata[\s-]+(?:engineers?|engineering|developers?)\b`,
    String.raw`\bdata\b(?![\s-]?cent(?:er|re)).{0,28}\b(?:engineers?|engineering|developers?)\b`,
    String.raw`\b(?:engineers?|engineering|developers?)\b.{0,32}\bdata[\s-]?(?:platform|infrastructure|pipeline|warehouse|ops|migration|integration|engineering)\b`,
    String.raw`\bdata[\s-]?(?:platform|infrastructure|pipeline|warehouse|ops|migration|integration)(?:[\s-]*(?:engineers?|engineering|developers?))?\b`,
    String.raw`\b(?:snowflake|databricks|dbt|spark|lakehouse)[\s-]+(?:engineers?|engineering|developers?)\b`,
    String.raw`\b(?:engineers?|engineering|developers?)\b.{0,24}\b(?:snowflake|databricks|dbt|spark|lakehouse)\b`,
    String.raw`\b(?:data[\s-]?engineering|analytics)[\s-]+managers?\b`,
    String.raw`\b(?:de|data)[\s-]+managers?\b.{0,24}\b(?:data|engineering|platform|pipeline)\b`,
  ].join("|"),
  "i"
);



/**
 * Title is a data-engineering family role (or close variant). JD is ignored
 * so a backend SWE with "we use Spark" in the description is not kept.
 */
function isDataEngTitle(title, _description) {
  const t = String(title || "");
  if (!t.trim()) return false;
  if (NON_ENG_TITLE_RE.test(t)) return false;
  if (DATA_CENTER_RE.test(t) || DATA_FETCHING_RE.test(t)) return false;
  if (SKIP_NEAR_DE_RE.test(t) && !DATA_ENG_RE.test(t)) return false;
  return DATA_ENG_RE.test(t);
}

export const track = {
  id: "de",
  label: "Data Engineering",
  filePrefix: "de_jobs",
  jobsSheetName: "US-DE-Jobs",
  slugPattern: /data-engineer|analytics-engineer|data-platform|data-pipeline|data-warehouse|big-data|etl-|elt-|dataops|snowflake|databricks|dbt-|spark-|lakehouse/i,
  /** Cheap listing-title check before a detail page is fetched (lenient). */
  looksTrackTitle(title) {
    return isDataEngTitle(title);
  },
  /** Final title / JD relevance check. */
  matchesTrackTitle(title, description) {
    return isDataEngTitle(title, description);
  },
  /** Reason string when the employer is blocked for this track, else null. */
  blockedEmployerReason(organization) {
    return null;
  },
  defaults: {
    "searchQ": "Data Engineer",
    "searchQueries": [
      "Data Engineer",
      "Senior Data Engineer",
      "Staff Data Engineer",
      "Lead Data Engineer",
      "Principal Data Engineer",
      "Analytics Engineer",
      "ETL Engineer",
      "Data Platform Engineer",
      "Data Warehouse Engineer",
      "Data Pipeline Engineer",
      "Big Data Engineer",
      "Databricks Engineer",
      "Snowflake Data Engineer",
      "Spark Engineer",
      "Lakehouse Engineer",
      "Azure Data Engineer",
      "AWS Data Engineer",
      "GCP Data Engineer",
      "Data Ops Engineer"
    ],
    "roleTitles": [
      "Data Engineer",
      "Senior Data Engineer",
      "Staff Data Engineer",
      "Lead Data Engineer",
      "Principal Data Engineer",
      "Analytics Engineer",
      "ETL Engineer",
      "Data Platform Engineer",
      "Data Infrastructure Engineer",
      "Big Data Engineer",
      "Data Warehouse Engineer",
      "Data Pipeline Engineer",
      "Cloud Data Engineer",
      "Snowflake Data Engineer",
      "Databricks Engineer",
      "Spark Engineer",
      "Lakehouse Engineer",
      "Azure Data Engineer",
      "AWS Data Engineer",
      "GCP Data Engineer",
      "Data Integration Engineer",
      "Junior Data Engineer",
      "Python Data Engineer",
      "Data Engineering Manager",
      "Data Ops Engineer"
    ],
    "jobrightTitles": [
      "Data Engineer",
      "Senior Data Engineer",
      "Staff Data Engineer",
      "Lead Data Engineer",
      "Principal Data Engineer",
      "Analytics Engineer",
      "ETL Engineer",
      "Data Platform Engineer",
      "Data Infrastructure Engineer",
      "Big Data Engineer",
      "Data Warehouse Engineer",
      "Data Pipeline Engineer",
      "Cloud Data Engineer",
      "Snowflake Data Engineer",
      "Databricks Engineer",
      "Spark Engineer",
      "Lakehouse Engineer",
      "Azure Data Engineer",
      "AWS Data Engineer",
      "GCP Data Engineer",
      "Data Integration Engineer",
      "Junior Data Engineer",
      "Python Data Engineer",
      "Data Engineering Manager",
      "Data Ops Engineer"
    ],
    "maxPages": 8,
    "searchExtraPages": 3,
    "rolePages": 3,
    "pageSize": 50,
    "recentDays": 3,
    "jobrightMaxPages": 5,
    "jobicyTags": [
      "python",
      "data",
      "etl",
      "sql",
      "spark",
      "snowflake",
      "databricks",
      "airflow",
      "dbt"
    ],
    "greenhouseBoards": [
      "affirm",
      "stripe",
      "datadog",
      "notion",
      "figma",
      "hubspot",
      "twilio",
      "snowflakecomputing",
      "gitlab",
      "cloudflare",
      "doordash",
      "instacart",
      "asana",
      "coinbase",
      "gusto",
      "rippling",
      "ramp",
      "brex",
      "airbnb",
      "dropbox",
      "boxinc",
      "zendesk",
      "plaid",
      "calendly",
      "canva",
      "discord",
      "robinhood",
      "square",
      "block",
      "okta",
      "hashicorp",
      "databricks",
      "mongodb",
      "elastic",
      "confluent",
      "fivetran",
      "airbytehq",
      "dbtlabs",
      "prefect",
      "astronomer",
      "palantir",
      "docusign",
      "smartsheet",
      "qualtrics",
      "surveymonkey",
      "duolingo",
      "grammarly",
      "coursera",
      "udemy",
      "khanacademy",
      "vanta",
      "mercury",
      "flexport",
      "shippo",
      "faire",
      "whatnot",
      "amplitude",
      "mixpanel",
      "sentry",
      "launchdarkly",
      "fullstory",
      "spotify",
      "adobe",
      "intuit",
      "paypal",
      "sofi",
      "chime",
      "slack",
      "heroku",
      "crowdstrike",
      "samsara",
      "gong",
      "clari",
      "outreach",
      "braze",
      "iterable",
      "klaviyo",
      "informatica",
      "snaplogic",
      "workato"
    ],
    "leverBoards": [
      "resilinc",
      "padsplit",
      "railroad19",
      "massive-rocket",
      "coderio",
      "wealthfront",
      "linkedin",
      "neon",
      "fly",
      "docusign",
      "jetbrains",
      "pipedrive",
      "freshworks",
      "anduril",
      "samsara",
      "chime",
      "toast",
      "gong",
      "outreach",
      "lattice",
      "pagerduty",
      "launchdarkly",
      "snyk",
      "cockroachlabs",
      "clickhouse",
      "airtable",
      "webflow",
      "miro",
      "coda",
      "loom",
      "calendly",
      "typeform",
      "klaviyo",
      "braze",
      "iterable",
      "posthog",
      "retool",
      "scaleai"
    ],
    "ashbyBoards": [
      "databricks",
      "snowflake",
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
      "asana",
      "figma",
      "canva",
      "intercom",
      "retool",
      "cursor",
      "posthog",
      "dbtlabs",
      "fivetran",
      "airbyte",
      "prefect",
      "astronomer"
    ],
    "sources": {
      "dice": true,
      "jobright": true,
      "builtin": true,
      "greenhouse": true,
      "lever": true,
      "ashby": true,
      "himalayas": true,
      "remotive": true,
      "jobicy": true,
      "remoteok": true,
      "wwr": true,
      "jobgether": true,
      "arbeitnow": true,
      "themuse": true,
      "workingnomads": true,
      "jobspresso": true,
      "skipthedrive": true,
      "arc": true,
      "usajobs": true,
      "adzuna": true,
      "googlejobs": true,
      "ziprecruiter": true,
      "monster": true,
      "indeed": false,
      "careerbuilder": false
    }
  },
};

export default track;
