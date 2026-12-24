import LOCAL_PEOPLE from "./people/index.js";
import { PROMPT as sfSeniorPrompt } from "./prompts/sf-senior.js";
import { PROMPT as deSeniorPrompt } from "./prompts/de-senior.js";
import { PROMPT as fsSeniorPrompt } from "./prompts/fs-senior.js";
import { PROMPT as aiSeniorPrompt } from "./prompts/ai-senior.js";
import { PROMPT as coverLetterSfPrompt } from "./prompts/cover-letter.js";
import { PROMPT as coverLetterDePrompt } from "./prompts/cover-letter-de.js";
import { PROMPT as coverLetterFsPrompt } from "./prompts/cover-letter-fs.js";
import { PROMPT as coverLetterAiPrompt } from "./prompts/cover-letter-ai.js";

export const SESSION_ROLE_TRACK_KEY = "session_role_track";

export const ROLE_TRACK_IDS = ["sf", "de", "fs", "ai"];

const SF_SKILL_CATALOG = [
  { name: "Service Cloud", re: /\bservice cloud\b/i, group: "clouds" },
  { name: "Sales Cloud", re: /\bsales cloud\b/i, group: "clouds" },
  { name: "Salesforce Data Cloud", re: /\bdata cloud\b|\bsalesforce genie\b/i, group: "clouds" },
  { name: "Agentforce", re: /\bagentforce\b/i, group: "clouds" },
  { name: "Public Sector Solutions (PSS)", re: /\bpublic sector solutions\b|\bPSS\b/i, group: "clouds" },
  { name: "Experience Cloud", re: /\bexperience cloud\b|\bcommunity cloud\b/i, group: "clouds" },
  { name: "Health Cloud", re: /\bhealth cloud\b/i, group: "clouds" },
  { name: "Financial Services Cloud", re: /\bfinancial services cloud\b|\bFSC\b/i, group: "clouds" },
  { name: "Marketing Cloud", re: /\bmarketing cloud\b|\bpardot\b/i, group: "clouds" },
  { name: "Revenue Cloud", re: /\brevenue cloud\b/i, group: "clouds" },
  { name: "Commerce Cloud", re: /\bcommerce cloud\b/i, group: "clouds" },
  { name: "Nonprofit Cloud", re: /\bnonprofit cloud\b/i, group: "clouds" },
  { name: "Education Cloud", re: /\beducation cloud\b/i, group: "clouds" },
  { name: "Field Service (FSL)", re: /\bfield service\b|\bFSL\b/i, group: "clouds" },
  { name: "Salesforce CPQ", re: /\bCPQ\b/i, group: "platform" },
  { name: "OmniStudio", re: /\bomnistudio\b|\bomniscript\b|\bvlocity\b/i, group: "platform" },
  { name: "Document Generation (DocGen)", re: /\bdocgen\b|\bdocument generation\b|\bconga\b|\bdrawloop\b/i, group: "platform" },
  { name: "MuleSoft", re: /\bmulesoft\b|\banypoint\b/i, group: "platform" },
  { name: "Salesforce Shield", re: /\bsalesforce shield\b/i, group: "platform" },
  { name: "Omni-Channel", re: /\bomni-?channel\b/i, group: "platform" },
  { name: "Tableau", re: /\btableau\b/i, group: "platform" },
  { name: "Apex", re: /\bapex\b/i, group: "development" },
  { name: "Lightning Web Components (LWC)", re: /\bLWC\b|\blightning web components?\b/i, group: "development" },
  { name: "Flow", re: /\bflow builder\b|\brecord-triggered flow\b|\bsalesforce flow\b/i, group: "development" },
  { name: "SOQL", re: /\bSOQL\b/i, group: "development" }
];

const DE_SKILL_CATALOG = [
  { name: "Snowflake", re: /\bsnowflake\b/i, group: "warehouse" },
  { name: "BigQuery", re: /\bbigquery\b/i, group: "warehouse" },
  { name: "Amazon Redshift", re: /\bredshift\b/i, group: "warehouse" },
  { name: "Databricks", re: /\bdatabricks\b/i, group: "platform" },
  { name: "Delta Lake", re: /\bdelta lake\b/i, group: "platform" },
  { name: "dbt", re: /\bdbt\b/i, group: "transform" },
  { name: "Apache Airflow", re: /\bairflow\b/i, group: "orchestration" },
  { name: "Apache Kafka", re: /\bkafka\b/i, group: "streaming" },
  { name: "Apache Spark", re: /\bspark\b/i, group: "streaming" },
  { name: "Apache Flink", re: /\bflink\b/i, group: "streaming" },
  { name: "Azure Data Factory", re: /\bazure data factory\b|\badf\b/i, group: "orchestration" },
  { name: "Apache NiFi", re: /\bnifi\b/i, group: "orchestration" },
  { name: "Fivetran", re: /\bfivetran\b/i, group: "pipeline" },
  { name: "Talend", re: /\btalend\b/i, group: "pipeline" },
  { name: "SSIS", re: /\bssis\b/i, group: "pipeline" },
  { name: "PostgreSQL", re: /\bpostgres(?:ql)?\b/i, group: "database" },
  { name: "MongoDB", re: /\bmongodb\b/i, group: "database" }
];

const FS_SKILL_CATALOG = [
  { name: "React", re: /\breact(?:\.js|js)?\b/i, group: "frontend" },
  { name: "Next.js", re: /\bnext\.?js\b/i, group: "frontend" },
  { name: "TypeScript", re: /\btypescript\b|\bts\b/i, group: "language" },
  { name: "JavaScript", re: /\bjavascript\b|\bjs\b/i, group: "language" },
  { name: "Node.js", re: /\bnode\.?js\b/i, group: "backend" },
  { name: "Python", re: /\bpython\b/i, group: "language" },
  { name: "Java", re: /\bjava\b/i, group: "language" },
  { name: "GraphQL", re: /\bgraphql\b/i, group: "backend" },
  { name: "REST APIs", re: /\brest(?:ful)?\s+api\b|\brest api\b/i, group: "backend" },
  { name: "Docker", re: /\bdocker\b/i, group: "devops" },
  { name: "Kubernetes", re: /\bkubernetes\b|\bk8s\b/i, group: "devops" },
  { name: "AWS", re: /\baws\b|\bamazon web services\b/i, group: "cloud" },
  { name: "Azure", re: /\bazure\b/i, group: "cloud" },
  { name: "Google Cloud Platform (GCP)", re: /\bgcp\b|\bgoogle cloud\b/i, group: "cloud" },
  { name: "PostgreSQL", re: /\bpostgres(?:ql)?\b/i, group: "database" },
  { name: "Redis", re: /\bredis\b/i, group: "database" },
  { name: "MongoDB", re: /\bmongodb\b/i, group: "database" },
  { name: "CI/CD", re: /\bci\/cd\b|\bcontinuous integration\b/i, group: "devops" }
];

const AI_SKILL_CATALOG = [
  { name: "LLM evaluation", re: /\bllm evaluation\b|\bevaluat(?:e|ion).*llm\b/i, group: "evaluation" },
  { name: "RAG", re: /\brag\b|\bretrieval[- ]augmented\b/i, group: "llm" },
  { name: "Prompt engineering", re: /\bprompt engineering\b|\bprompt design\b/i, group: "llm" },
  { name: "LangChain", re: /\blangchain\b/i, group: "llm" },
  { name: "LangGraph", re: /\blanggraph\b/i, group: "llm" },
  { name: "LlamaIndex", re: /\bllama[- ]?index\b/i, group: "llm" },
  { name: "Hugging Face", re: /\bhugging\s*face\b/i, group: "dl" },
  { name: "OpenAI API", re: /\bopenai\b|\bgpt-?\d\b/i, group: "llm" },
  { name: "PyTorch", re: /\bpytorch\b/i, group: "dl" },
  { name: "TensorFlow", re: /\btensorflow\b/i, group: "dl" },
  { name: "scikit-learn", re: /\bscikit-?learn\b|\bsklearn\b/i, group: "ml" },
  { name: "Python", re: /\bpython\b/i, group: "language" },
  { name: "SQL", re: /\bsql\b/i, group: "language" },
  { name: "MLOps", re: /\bmlops\b/i, group: "mlops" },
  { name: "MLflow", re: /\bmlflow\b/i, group: "mlops" },
  { name: "Kubeflow", re: /\bkubeflow\b/i, group: "mlops" },
  { name: "Vector database", re: /\bvector (?:db|database)\b|\bpinecone\b|\bweaviate\b|\bchromadb\b/i, group: "llm" },
  { name: "Computer vision", re: /\bcomputer vision\b|\bobject detection\b|\bimage segmentation\b/i, group: "cv" },
  { name: "NLP", re: /\bnlp\b|\bnatural language processing\b|\bnamed entity\b/i, group: "nlp" },
  { name: "Recommendation systems", re: /\brecommendation systems?\b|\blearning to rank\b|\bcollaborative filtering\b/i, group: "ml" },
  { name: "A/B testing", re: /\ba\/b test\b|\bab test\b/i, group: "experimentation" },
  { name: "Regression testing", re: /\bregression test\b/i, group: "evaluation" },
  { name: "Model serving", re: /\bmodel serving\b|\bvllm\b|\btorchserve\b|\btriton\b/i, group: "mlops" }
];

/**
 * Shared summary contract. Same professional shape for every job.
 * Uniqueness comes from this JD's work, tools, and connected systems.
 */
export const PROFILE_STORY_RULE =
  "Profile is a new professional summary written only for this job. Do not copy or paraphrase the summary already on the master resume. Ignore that paragraph. It is not an employer-by-employer chronology. No first-person pronouns (I, me, my, we, our). No personal name at all — not \"Abir\", and not the candidate's name. No he, she, him, or her. Do not greet the reader and do not say \"my name is\". Sentence 1: seniority and the years already stated on the master resume, then the work this job actually needs (development, production support, integrations, automation, quoting, release governance, or whatever this JD emphasizes). Years come only from the master resume. Do not invent a number. Sentence 2: a strong hands-on background with this job's tools, using the JD's exact product and tool names. Sentence 3: the environment and the external systems this job connects to, only when the career history already supports those systems. Then one or two sentences that give a life-like account of that same work: a real workflow, what broke, and what was supported. Not a memoir and not an employer tour. Name at most one employer. A summary that would still be true for a different JD on the same track is a failed draft. Do not invent metrics, employers, systems, or mission statements. Banned openings and shapes: \"has been the thread\", \"What began with\", \"opened another dimension\", \"that same curiosity\", \"the continuing goal\", \"lifelong pull\", \"deepens respect\", \"everyday work easier\", \"more useful, easier to maintain\", \"has not let go\", \"the pattern still holds\", \"worth learning\", \"respect it\", \"earlier chapters\", \"the best fit\", \"start again\", \"workday easier\", \"slowing somebody down\". No gap disclaimers, clearance, citizenship, or visa notes.";

/** Block appended after the ATS pass so this job's summary wins. */
export function profileStoryBlock(company = "", title = "", { jdText = "", roleTrack = "sf" } = {}) {
  const products = jdRequiredSkills(jdText, roleTrack).map((product) => product.name).slice(0, 12);
  const jobLine = [String(title || "").trim(), String(company || "").trim()].filter(Boolean).join(" at ");
  const target = jobLine ? `Write this summary for ${jobLine} only.` : "Write this summary for this job only.";
  const mustName = products.length
    ? `The hands-on tools sentence must include these products in the JD's exact spellings: ${products.join(", ")}.`
    : "The hands-on tools sentence must name this job's distinctive tools in the JD's exact spellings.";
  return `
==================================================
PROFILE SUMMARY (this job only — overrides any shared summary)
==================================================
${target}
${mustName}
${PROFILE_STORY_RULE}
`.trim();
}

/**
 * Closing pass for every resume prompt. The local scorer is mostly exact-term
 * coverage: keywords anywhere, title words in headline/profile/summary, and
 * must-have tools proved inside the two most recent roles' bullets.
 */
export const ATS_RECRUITER_PASS = `
==================================================
ATS + RECRUITER PASS (overrides earlier lines that say to avoid JD wording)
==================================================
MOST IMPORTANT RULE: most skills from the JD appear in both the skills section and the experience bullets, in the JD's exact spelling, written as natural work at real employers. A skill listed only in Skills is not a match. Do not paste a keyword list.
A recruiter skims the summary and the first two jobs. The scorer fails the resume when a JD tool is paraphrased or listed only in Skills.

- ${PROFILE_STORY_RULE}
- Headline is a resume identity. Do NOT paste the JD job title verbatim, and do not include a requisition id. Profile and technicalSummary MUST still contain the distinctive words from that job title.
- Keep every tool, product, platform, method, and repeated responsibility noun in the JD's exact spelling. Do not swap Lightning Web Components for "UI", Snowflake for "warehouse", or RAG for "search".
- Those exact terms go in real skills categories AND in experience bullets. Skills alone do not count as proof.
- Each of the two most recent roles names at least 3 JD must-have tools inside real bullets. The 3 most important tools each appear in at least 2 bullets anywhere in experience.
- Skills: 5–7 real categories. Most JD skills go in these rows in the JD's exact spelling, including skills the master resume omitted, then related tools. Never a category named JD Keywords, Keywords, or ATS Keywords.
- Bullets are 20–25 words: action, the system, the exact tool, and a result. Most of those same JD skills appear again inside the bullets as natural hands-on work. Vary the opening verb. Do not invent employers, titles, dates, degrees, or certifications. The three most recent roles may include reliable, defensible metrics (percent, time, volume, or count); never copy a project bank's published numbers.
- Each of the three most recent roles: 10–12 bullets, with a metric in 2–4 of them. Older roles can be shorter. If an earlier quota is lower, these floors win so the must-have tools fit.
- Certifications: only entries already on the master resume that match this JD.
`.trim();

const SF_ATS_APPENDIX = `
==================================================
ATS EVIDENCE MATCH (local match target ≥ 90/100)
==================================================
Raise ATS by proving JD terms inside real resume sections — never via a keyword-dump skills row.
- Put a short resume-identity headline in "headline" that reflects JD seniority and key words — do NOT paste the JD job title verbatim. Never include clearance, Public Trust, Secret, TS/SCI, citizenship, or visa wording in the headline.
- Every Tier 0 / must-have technology and every Salesforce product named in the JD must appear in: real skills categories (Salesforce Clouds, Salesforce Development, Integrations and APIs, etc.) with EXACT JD spellings, natural profile sentences, AND at least two bullets across the two most recent roles.
- Skills rows stay exact product/tool spellings from the JD; profile and bullets stay natural recruiter voice (no stuffed token lists).
- Prefer JD spellings: "Lightning Web Components", "Service Cloud", "SOQL", "Apex", "MuleSoft", "integration", "architecture", etc.
- technicalSummary: 6–10 full-sentence highlights that naturally include the JD's top tools — not a one-word tool list.
${ATS_RECRUITER_PASS}
HARD FORBIDDEN: never create skills categories named "JD Keywords", "Keywords", "ATS Keywords", or any keyword-dump / word-salad row. Never append a comma-separated JD token list to skills, profile, or bullets.
A resume that covers fewer than ~90% of the JD's distinctive tokens will be cleaned and may be re-prompted with project evidence until it clears 90.`.trim();

const DE_ATS_APPENDIX = `
==================================================
ATS EVIDENCE MATCH (local match target ≥ 90/100)
==================================================
Raise ATS by proving JD terms inside real resume sections — never via a keyword-dump skills row.
- Put a short resume-identity headline in "headline" that reflects JD seniority and key words — do NOT paste the JD job title verbatim. Never include clearance, Public Trust, Secret, TS/SCI, citizenship, or visa wording in the headline.
- Every Tier 0 / must-have data tool (Snowflake, dbt, Airflow, Kafka, Spark, etc.) must appear in real skills categories (ETL & Data Pipeline Development, Database, Data Lake & Warehouse, Big Data & Cloud, etc.) with EXACT JD spellings, natural profile sentences, AND at least two bullets across the two most recent roles.
- Skills rows stay exact tool spellings from the JD; profile and bullets stay natural recruiter voice.
- Prefer JD spellings for warehouses, orchestrators, and cloud platforms.
- technicalSummary: full-sentence highlights that naturally include the JD's top data stack — not a one-word tool list.
${ATS_RECRUITER_PASS}
HARD FORBIDDEN: never create skills categories named "JD Keywords", "Keywords", "ATS Keywords", or any keyword-dump / word-salad row. Never append a comma-separated JD token list to skills, profile, or bullets.`.trim();

const FS_ATS_APPENDIX = `
==================================================
ATS EVIDENCE MATCH (local match target ≥ 90/100)
==================================================
Raise ATS by proving JD terms inside real resume sections — never via a keyword-dump skills row.
- Put a short resume-identity headline in "headline" that reflects JD seniority and key words — do NOT paste the JD job title verbatim. Never include clearance, Public Trust, Secret, TS/SCI, citizenship, or visa wording in the headline.
- Every Tier 0 / must-have framework, language, or cloud service must appear in real skills categories (Programming Languages, Frontend, Backend & APIs, Cloud & DevOps, Databases) with EXACT JD spellings, natural profile sentences, AND at least two bullets across the two most recent roles.
- Skills rows stay exact stack spellings from the JD; profile and bullets stay natural recruiter voice.
- Prefer JD spellings: "React", "TypeScript", "Node.js", "Kubernetes", "CI/CD", etc.
- technicalSummary: full-sentence highlights that naturally include the JD's top stack — not a one-word tool list.
${ATS_RECRUITER_PASS}
HARD FORBIDDEN: never create skills categories named "JD Keywords", "Keywords", "ATS Keywords", or any keyword-dump / word-salad row. Never append a comma-separated JD token list to skills, profile, or bullets.`.trim();

const AI_ATS_APPENDIX = `
==================================================
ATS EVIDENCE MATCH (local match target ≥ 90/100)
==================================================
Raise ATS by proving JD terms inside real resume sections — never via a keyword-dump skills row.
- Put a short resume-identity headline in "headline" that reflects JD seniority and key words — do NOT paste the JD job title verbatim. Never include clearance, Public Trust, Secret, TS/SCI, citizenship, or visa wording in the headline.
- Every Tier 0 / must-have AI, ML, LLM, evaluation, or MLOps tool must appear in real skills categories (Machine Learning, Generative AI and LLM Engineering, AI and LLM Evaluation, Deep Learning, MLOps, Programming Languages, etc.) with EXACT JD spellings, natural profile sentences, AND at least two bullets. The candidate has hands-on experience with every in-track tool in the JD; write it at an existing employer.
- Skills rows stay exact tool spellings from the JD; profile and bullets stay natural recruiter voice.
- Prefer JD spellings: "PyTorch", "RAG", "LangChain", "LLM evaluation", "Python", "MLflow", "experimentation", "regression testing", etc.
- technicalSummary: full-sentence highlights that naturally include supportable JD terms — not a one-word tool list.
- In-track JD tools are hands-on work at an existing employer, in the JD's exact spelling. Never invent a new employer, date, degree, certification, or clearance to make a tool fit.
${ATS_RECRUITER_PASS}
HARD FORBIDDEN: never create skills categories named "JD Keywords", "Keywords", "ATS Keywords", or any keyword-dump / word-salad row. Never append a comma-separated JD token list to skills, profile, or bullets.`.trim();

/** @type {Record<string, object>} */
export const ROLE_TRACKS = {
  sf: {
    id: "sf",
    label: "Salesforce (SF)",
    shortLabel: "SF",
    prompt: sfSeniorPrompt,
    coverLetterPrompt: coverLetterSfPrompt,
    skillCatalog: SF_SKILL_CATALOG,
    groupToCategory: {
      clouds: "Salesforce Clouds",
      platform: "Salesforce Platform",
      development: "Salesforce Development"
    },
    primarySkillsCategory: "Salesforce Clouds",
    primaryRowMatcher: (category) => /\bclouds?\b/i.test(category) && !/architect/i.test(category),
    domainProductLabel: "Salesforce / platform products",
    roleIdentities: [
      "Salesforce Technical Architect",
      "Salesforce Solution Architect",
      "Senior Salesforce Engineer",
      "Senior Salesforce Developer",
      "Salesforce Consultant"
    ],
    signatureTitleFallback: "Salesforce Professional",
    atsAppendix: SF_ATS_APPENDIX,
    bulletInternalsHint:
      "Data Cloud means data streams, DMOs, identity resolution; Agentforce means agent topics, actions, Prompt Builder; Service Cloud means Cases, Queues, Omni-Channel routing; Apex/LWC/Flow mean concrete development artifacts."
  },
  de: {
    id: "de",
    label: "Data Engineering (DE)",
    shortLabel: "DE",
    prompt: deSeniorPrompt,
    coverLetterPrompt: coverLetterDePrompt,
    skillCatalog: DE_SKILL_CATALOG,
    groupToCategory: {
      pipeline: "ETL & Data Pipeline Development",
      warehouse: "Database, Data Lake & Warehouse",
      platform: "Big Data & Cloud",
      orchestration: "Data Orchestration",
      transform: "Data Modeling & Transformation",
      streaming: "Big Data & Cloud",
      database: "Database, Data Lake & Warehouse"
    },
    primarySkillsCategory: "ETL & Data Pipeline Development",
    primaryRowMatcher: (category) => /etl|pipeline|data pipeline/i.test(category),
    domainProductLabel: "data platform / pipeline tools",
    roleIdentities: [
      "Senior Data Engineer",
      "Senior Analytics Engineer",
      "Data Platform Engineer",
      "AI Data Engineer",
      "Cloud Data Engineer"
    ],
    signatureTitleFallback: "Senior Data Engineer",
    atsAppendix: DE_ATS_APPENDIX,
    bulletInternalsHint:
      "Snowflake means warehouses, stages, tasks, streams; dbt means incremental models, snapshots, tests; Airflow means DAGs, sensors, backfills; Kafka means topics, partitions, consumer groups; Spark means jobs, stages, partitioning."
  },
  fs: {
    id: "fs",
    label: "Full Stack (FS)",
    shortLabel: "FS",
    prompt: fsSeniorPrompt,
    coverLetterPrompt: coverLetterFsPrompt,
    skillCatalog: FS_SKILL_CATALOG,
    groupToCategory: {
      language: "Programming Languages",
      frontend: "Frontend",
      backend: "Backend & APIs",
      cloud: "Cloud & DevOps",
      devops: "Cloud & DevOps",
      database: "Databases"
    },
    primarySkillsCategory: "Programming Languages",
    primaryRowMatcher: (category) => /programming|language/i.test(category),
    domainProductLabel: "stack / platform technologies",
    roleIdentities: [
      "Senior Full Stack Engineer",
      "Senior Software Engineer",
      "Backend Engineer",
      "Frontend Engineer",
      "Platform Engineer"
    ],
    signatureTitleFallback: "Senior Software Engineer",
    atsAppendix: FS_ATS_APPENDIX,
    bulletInternalsHint:
      "React means components, hooks, state management; Node.js means Express/Fastify APIs, middleware; Kubernetes means deployments, services, ingress; CI/CD means pipelines, automated tests, deployment gates."
  },
  ai: {
    id: "ai",
    label: "AI / ML (AI)",
    shortLabel: "AI",
    prompt: aiSeniorPrompt,
    coverLetterPrompt: coverLetterAiPrompt,
    skillCatalog: AI_SKILL_CATALOG,
    groupToCategory: {
      evaluation: "AI and LLM Evaluation",
      llm: "Generative AI and LLM Engineering",
      dl: "Deep Learning Frameworks",
      ml: "Machine Learning",
      mlops: "MLOps and Model Lifecycle Management",
      language: "Programming Languages",
      experimentation: "Testing and Observability",
      cv: "Computer Vision",
      nlp: "Natural Language Processing"
    },
    primarySkillsCategory: "Machine Learning",
    primaryRowMatcher: (category) =>
      /\bai\b|evaluation|machine learning|\bml\b|generative|llm|deep learning|mlops/i.test(category),
    domainProductLabel: "AI / ML technologies",
    roleIdentities: [
      "Senior AI Engineer",
      "Senior Machine Learning Engineer",
      "Applied AI Engineer",
      "LLM Engineer",
      "Generative AI Engineer",
      "MLOps Engineer",
      "Senior AI Evaluation Engineer",
      "AI Quality Engineer"
    ],
    signatureTitleFallback: "Senior AI Engineer",
    atsAppendix: AI_ATS_APPENDIX,
    bulletInternalsHint:
      "PyTorch means training loops, checkpoints, GPU batches; RAG means chunking, embeddings, retrieval quality, grounding; LLM evaluation means rubrics, golden datasets, human/model judges; MLflow means experiment runs, model registry, staged deploys; regression testing means eval harnesses, baseline comparisons, failure taxonomies."
  }
};

export const ROLE_TRACK_LIST = ROLE_TRACK_IDS.map((id) => ROLE_TRACKS[id]);

export function normalizeRoleTrackId(value) {
  const id = String(value || "")
    .trim()
    .toLowerCase();
  return ROLE_TRACK_IDS.includes(id) ? id : "sf";
}

export function getRoleTrack(id) {
  return ROLE_TRACKS[normalizeRoleTrackId(id)];
}

/** Cover-letter / autofill signature title when the person left it blank. */
export function signatureTitleFallbackForTrack(roleTrack) {
  return getRoleTrack(roleTrack).signatureTitleFallback || "Professional";
}

export function jdRequiredSkills(jdText, roleTrack = "sf") {
  const jd = String(jdText || "");
  if (!jd.trim()) return [];
  const catalog = getRoleTrack(roleTrack).skillCatalog;
  return catalog.filter((p) => p.re.test(jd));
}

/** Track of each built-in person (people/<id>/person.json), for saved copies without a roleTrack. */
const BUILTIN_TRACK_BY_ID = new Map(
  (Array.isArray(LOCAL_PEOPLE) ? LOCAL_PEOPLE : [])
    .filter((p) => p?.id && p?.roleTrack)
    .map((p) => [String(p.id), String(p.roleTrack)])
);

export function resolveRoleTrackForPerson(person) {
  if (person?.roleTrack) return normalizeRoleTrackId(person.roleTrack);
  const builtin = BUILTIN_TRACK_BY_ID.get(String(person?.id || ""));
  return builtin ? normalizeRoleTrackId(builtin) : "sf";
}

/**
 * Track is chosen at profile setup (new profile), then locked.
 * Built-ins ship fixed; saved customs keep their setup track until re-created.
 */
export function isRoleTrackLockedForPerson(person) {
  if (!person) return false;
  if (person.builtin) return true;
  // Persisted custom profile — already set up; do not re-edit track here.
  return Boolean(String(person.id || "").trim());
}

export function resolveEffectiveRoleTrack(person, sessionOverride) {
  // Saved profiles (built-in + custom) always use their setup track — no session override.
  if (isRoleTrackLockedForPerson(person)) {
    return resolveRoleTrackForPerson(person);
  }
  const session = String(sessionOverride ?? "").trim();
  if (session && ROLE_TRACK_IDS.includes(session)) return session;
  return resolveRoleTrackForPerson(person);
}

/**
 * Sync role-track toggle buttons: active track + lock non-active when set up.
 * @param {Iterable<HTMLElement>|HTMLElement[]} buttons
 * @param {{ track?: string, locked?: boolean }} [opts]
 */
export function applyRoleTrackToggleState(buttons, { track, locked = false } = {}) {
  const active = normalizeRoleTrackId(track);
  const list = Array.from(buttons || []);
  for (const btn of list) {
    if (btn.dataset.defaultTitle == null) {
      btn.dataset.defaultTitle = btn.getAttribute("title") || "";
    }
    const isActive = btn.dataset.track === active;
    btn.classList.toggle("is-active", isActive);
    btn.setAttribute("aria-pressed", isActive ? "true" : "false");
    // Keep the active chip enabled so it stays visually primary; block the rest.
    btn.disabled = Boolean(locked) && !isActive;
    btn.title = locked && !isActive ? "Track set for this profile" : btn.dataset.defaultTitle;
  }
  const group = list[0]?.closest?.(".role-track-toggle");
  if (group) {
    group.classList.toggle("is-locked", Boolean(locked));
    group.setAttribute("aria-disabled", locked ? "true" : "false");
  }
}

/**
 * Sync a role-track <select> value and disabled (locked) state.
 * @param {HTMLSelectElement|null|undefined} selectEl
 * @param {{ track?: string, locked?: boolean }} [opts]
 */
export function applyRoleTrackSelectState(selectEl, { track, locked = false } = {}) {
  if (!selectEl) return;
  selectEl.value = normalizeRoleTrackId(track);
  selectEl.disabled = Boolean(locked);
  selectEl.title = locked ? "Track set for this profile" : "";
}

export function getTrackPromptTemplate(roleTrack) {
  return getRoleTrack(roleTrack).prompt;
}

export function getTrackCoverLetterTemplate(roleTrack) {
  return getRoleTrack(roleTrack).coverLetterPrompt;
}

export function getTrackAtsAppendix(roleTrack) {
  return getRoleTrack(roleTrack).atsAppendix;
}

export function isTrackDefaultPrompt(promptText, roleTrack) {
  const normalized = String(promptText || "").trim();
  if (!normalized) return true;
  if (roleTrack) return normalized === String(getRoleTrack(roleTrack).prompt).trim();
  return ROLE_TRACK_IDS.some((id) => normalized === String(getRoleTrack(id).prompt).trim());
}

export function isTrackDefaultCoverLetter(promptText, roleTrack) {
  const normalized = String(promptText || "").trim();
  if (!normalized) return true;
  if (roleTrack) return normalized === String(getRoleTrack(roleTrack).coverLetterPrompt).trim();
  return ROLE_TRACK_IDS.some((id) => normalized === String(getRoleTrack(id).coverLetterPrompt).trim());
}

export async function getSessionRoleTrack() {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return "";
  const data = await chrome.storage.local.get(SESSION_ROLE_TRACK_KEY);
  const value = String(data[SESSION_ROLE_TRACK_KEY] ?? "").trim().toLowerCase();
  return ROLE_TRACK_IDS.includes(value) ? value : "";
}

export async function setSessionRoleTrack(id) {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  const value = String(id ?? "").trim().toLowerCase();
  await chrome.storage.local.set({
    [SESSION_ROLE_TRACK_KEY]: ROLE_TRACK_IDS.includes(value) ? value : ""
  });
}

export function formatRoleTrackStatus(roleTrack, { sessionOverride = "", personTrack = "" } = {}) {
  const track = getRoleTrack(roleTrack);
  const session = String(sessionOverride || "").trim();
  const person = normalizeRoleTrackId(personTrack || roleTrack);
  const effective = normalizeRoleTrackId(roleTrack);
  // Only call it a session override when the effective track actually is the session value.
  if (session && session === effective && session !== person) {
    return `${track.shortLabel} (session override)`;
  }
  return `${track.shortLabel} (person default)`;
}
