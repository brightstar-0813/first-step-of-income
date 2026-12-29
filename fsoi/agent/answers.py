"""Answers for form questions the bot's Autofill / Custom Q&A left empty (CLAUDE.md rule 5 as code).

Order: the person's facts file → standard answers → (open questions only) the LLM → ask the user.
Backbone facts (authorization, sponsorship, demographics / EEO, years of X, clearances, identity,
education, work history) are never generated and never guessed: no fact → ``Ask``.
Self-ID options such as "Decline" / "Prefer not to say" are never chosen.

Facts file: ``<agent home>/people/<person>.toml`` (local only, never in the repo), e.g.::

    work_authorized = "Yes"        sponsorship = "No"        sms_consent = "No"
    gender = "Male"  race = "White"  hispanic = "No"  veteran = "No"  disability = "No"
    clearance = "None"
    [years]  python = "8"  aws = "6"
    [[qa]]  q = "willing to relocate"  a = "Yes"

Answers the user types on the hub are kept beside it in ``<person>.answers.json`` and reused for the same
question, so nothing is asked twice.
"""
from __future__ import annotations

import json
import os
import re
import tomllib
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

DECLINE_RE = re.compile(r"declin|prefer not|don.?t wish|do not wish|choose not|not to (say|disclose|answer)|"
                        r"rather not|not want to (say|disclose|answer)|no answer|not specified|i don.?t know", re.I)
PLACEHOLDER_RE = re.compile(r"^\s*(select|choose|please select|--|—|-)\b.*$|^\s*$", re.I)

DEFAULT_SALARY_YEAR = 150_000
DEFAULT_SALARY_HOUR = 72
DEFAULT_SALARY_MONTH = 12_500

# (category, pattern) — first match wins; order matters (specific before generic).
CATEGORIES: list[tuple[str, re.Pattern]] = [(c, re.compile(p, re.I)) for c, p in [
    ("sms", r"\b(sms|text messages?|texts?)\b.*\b(consent|opt|receive|agree)|\bopt.?in\b.*\btext|"
            r"\b(agree|consent|permission|may|sign up)\b.*\b(sms|whatsapp|text messages?)\b"),
    ("agreement", r"\barbitrat|^\W*I agree to the (candidate|applicant) (acknowledge?ment|certification|statement)\b|\b(certify|attest|affirm|declare)\b.{0,220}\b(true|accurate|complete|correct|withheld|misrepresent\w*|"
                  r"falsif\w*|omission|omitted)\b|\brel(y|ies) on my answers\b|"
                  r"\bif any (answer|information|statement)s?\b.{0,40}\b(inaccurate|incomplete|false|untrue)\b"),
    ("adult", r"^(?!.*\b(under|below|younger)\b).*(\b(over|at least|above|older than)\b.{0,20}\b18\b(?!.{0,12}(experience|months))|\b18 (years )?(of age|or older)|\bage of (18|majority)\b)"),
    ("sponsorship", r"sponsor|h-?1b|visa status|immigration (support|sponsorship)"),
    ("authorization", r"authori[sz]ed to (lawfully |legally )?work|authori[sz]ation to work|legally (able|eligible|permitted) to work|work authori[sz]ation|"
                      r"right to work|eligible to work|work permit|citizen"),
    ("relocate", r"\brelocat"),
    ("location", r"\b(where|which (city|state|country))\b.{0,40}\b(locat|based|resid|live|living)|"
                 r"\bcurrent(ly)? (working )?(location|located|based|residing|living)|^\W*(your |home |city |preferred )?location\b|^\W*(what is )?your (current )?work location\W*$"),
    ("pronouns", r"\bpronouns?\b"),
    ("clearance", r"clearance|polygraph|public trust"),
    ("hispanic", r"hispanic|latin[oax]"),
    ("race", r"\brace\b|ethnicity|ethnic"),
    ("gender", r"\bgender\b|\bsex\b"),
    ("veteran", r"veteran|military|armed forces|protected vet"),
    ("disability", r"disabilit"),
    ("orientation", r"sexual orientation|lgbt|transgender"),
    ("applied_before", r"^\W*are you (a |an )?(current|existing) .{0,120}\bemployee\b|(previously|ever|before|past).{0,40}(appl|employ|contracted|work(ed)? ((full|part)[- ]?time )?(for|at|here|with))|"
                       r"(appl|employ|work(ed)?).{0,30}(before|previously|in the past)|former employee"),
    ("relatives", r"\brelatives?\b|family member|\bfamil(y|ial) relation(ship)?s?\b|related to (any|an) (employee|someone)"),
    ("noncompete", r"non.?compete|non.?solicit|restrictive covenant"),
    ("client", r"(employed|work(ing)?) (by|for) (a |any )?(client|partner|customer|vendor)"),
    ("how_heard", r"how did you (first )?(hear|find|learn)|where (did|have) you (first )?(hear|heard|find|found|see|seen|learn|learned)|referral source|source of (this )?application"),
    ("start_date", r"start date|when can you start|available to start|earliest (start|availability)|notice period|availability"),
    ("salary", r"salary|compensation|pay (expectation|requirement)|desired (pay|rate|wage)|expected (pay|rate)|rate expectation"),
    ("years", r"\byears?\b.{0,30}(experience|exp\b)|how (many|long).{0,30}(experience|worked|used)"),
    ("identity", r"^\W*(your )?name\W*$|\b(first|last|full|middle|legal|preferred) name\b|e-?mail|phone|mobile|address|city|state|zip|postal|"
                 r"country|linkedin|github|portfolio|website|date of birth|\bdob\b|ssn|social security"),
    ("education", r"degree|university|college|school|gpa|graduat|major|field of study|^\W*discipline\b"),
    ("history", r"current (employer|company|title)|job title|employer|company name|supervisor|reason for leaving"),
    ("open", r"\bwhy\b|describe|tell us|explain|what (interests|excites|makes)|cover letter|summary|additional information|"
             r"anything else|motivat|share|elaborate"),
]]
BACKBONE = {"agreement", "adult", "noncompete", "location", "pronouns", "relocate", "sponsorship", "authorization", "clearance", "hispanic", "race", "gender", "veteran", "disability",
            "orientation", "years", "identity", "education", "history"}
AGREEMENT_RE = next(rx for c, rx in CATEGORIES if c == "agreement")
OTHER_TERMS_RE = re.compile(r"background|credit|drug|medical|criminal|waive|release|liab|authori[sz]e|third.part|investigat", re.I)
# "I have not, and I will not, use AI tools during the application process": this form is filled with the help of AI, so
# only the person can say yes to that. Not meant: questions about experience with AI.
_AI, _AI_USE, _AI_HERE = (re.compile(p, re.I) for p in (
    r"\b(a\.?i\.?|artificial intelligence|chat ?gpt|llms?|language models?)(?![a-z])",
    r"\b(us(e|es|ed|ing)|usage|assist(ed|ance)?|help|generated?|written|rely|relied)\b",
    r"\b(application (and|or|process|form|materials?|questions?)|(this|your|my|job) application|applying|interview(s|ing)?|"
    r"hiring process|recruit(ing|ment)( process)?|candidacy|cover letter|(these|your|my) (answers?|responses?|resume)|own (words|work))\b"))


def ai_use_statement(text: str) -> bool:
    if re.match(r"\W*(how|where) (did|have) you (first )?(hear|heard|learn|learned|find|found|discover|discovered)\b", text or "", re.I):
        return False                                 # "ChatGPT" may be one of the places
    if BUILT_RE.search(text or ""):                  # "an AI agent you built, used by recruiters": work, not this application
        return False
    return all(rx.search(text or "") for rx in (_AI, _AI_USE, _AI_HERE))


# The user's standing decision (2026-12-27): a yes / no question about skills or experience is answered Yes, and what else is
# asked about them is written by the bot's Apply Assist. Never meant: what the law, an employer's records or a paper decides.
BUILT_RE = re.compile(r"\b(you|you've|have you) (have )?(personally |ever |previously )?(built|shipped|designed|developed|led|deployed|implemented|created)\b|\bhave you (personally |ever |previously )?"
                      r"(built|shipped|designed|developed|led|deployed|implemented|created)\b", re.I)
_WORK = (r"(built|build|designed|design|developed|develop|implemented|implement|shipped|ship|deployed|deploy|led|lead|managed|manage|owned|own|created|create|maintained|maintain|improved|improve|"
         r"operated|operate|written|write|coded|code|trained|train|fine.?tuned|evaluated|evaluate|optimi[sz]ed|optimi[sz]e|scaled|scale|architected|architect|integrated|integrate|automated|automate|"
         r"debugged|debug|tested|test|migrated|migrate|launched|launch|delivered|deliver|mentored|mentor|published|publish|presented|present|analy[sz]ed|analy[sz]e|used|use|worked (with|on|in)|work (with|on|in))")
SKILL_RE = re.compile(
    r"^\W*(do|did) you (currently |personally |already |have )?" + _WORK + r"\b|\bhave you (ever |personally |previously |recently |successfully |already )*" + _WORK + r"\b|"
    r"\b(do|did) you (currently |already )?(have|possess|know|understand)\b.{0,90}\b(experience|expertise|skills?|knowledge|background in|understanding|proficien\w*|familiarity|track record|years|know|understand)\b|"
    r"\bare you (currently |very |highly )?(experienced|proficient|familiar|comfortable|skilled|knowledgeable|hands.on|able to (code|write|build|design|develop|lead))\b|"
    r"\bdo you (have|meet|satisfy)\b.{0,60}\b(required|minimum|qualifications?|requirements?)\b", re.I)
WILLING_RE = re.compile(r"\b(are you|would you be) (willing|able|comfortable|open|available)\b.{0,80}\b(on.?call|remote(ly)?|time ?zone|overtime|weekends?|hours|fast.paced|core hours)\b|"
                        r"\bhave you (ever |previously )?worked in a (fully )?(remote|hybrid)\b|\bdo you want to work in a (100% |fully )?remote\b", re.I)
NOT_SKILL_RE = re.compile(
    r"\b(licen[cs]e[ds]?|licensure|certifi(ed|cate|cates|cation|cations)|clearance|polygraph|degree|diploma|bachelor|master'?s|ph\.?d|gpa|visa|sponsor\w*|citizen\w*|authori[sz]ed to work|"
    r"right to work|convicted|conviction|arrest\w*|felon\w*|misdemeanor|crim(e|es|inal)|lawsuit|litigation|sued|terminated|fired|dismissed|disciplin\w*|debarred|excluded|sanction\w*|embargo\w*|"
    r"non.?compet\w*|non.?solicit\w*|agreements?|contract(s|ual)? (with|to|that)|restrict(ion|ions|ed|ive)|obligations?|conflicts? of interest|outside (work|business|employment|activit\w*)|"
    r"advisory|investments?|financial interest|disabilit\w*|accommodations?|bribes?|charges?|tobacco|employed (by|at|with)|children|pregnan\w*|veteran|military|armed forces|relatives?|family|related to|friends?|referred|referral|government (official|employee)|"
    r"public official|politically exposed|drugs?|tested positive|vaccin\w*|18|age|date of birth|passport|vehicle|car|relocat\w*|commut\w*|on.?site|in.office|hybrid|travel|located|resid\w*|"
    r"live in|based in|(this|your|job|the|an) application|appl(y|ied) (to|for|at|here|with|before)|interviewed|compensation|salary|violat\w*|breach of|consent|agree|acknowledge|privacy|"
    r"cuba|iran|syria|north korea|crimea|russia|belarus|china|countr(y|ies)|government|"
    r"spanish|french|german|mandarin|chinese|cantonese|japanese|korean|portuguese|italian|russian|arabic|hindi|hebrew|dutch|polish|turkish|vietnamese|bilingual)\b", re.I)
PRIVATE_RE = re.compile(r"\b(number|id\b|identification|references?|referees?|bank|password|initials|signature|birth\w*|emergency|how (many )?(days|hours)|pronoun\w*|self.?id\w*|gender|race|"
                        r"height|weight|religio\w*|marital|maiden|nationality|address|phone|zip|postal|url|link|date)\b", re.I)


def skill_question(text: str) -> bool:
    """A yes / no question about what the person can do or has done at work."""
    return bool(SKILL_RE.search(text or "") or WILLING_RE.search(text or "")) and not (NOT_SKILL_RE.search(text or "") and not WILLING_RE.search(text or ""))


# "Please answer without AI": what a model writes there would be a false statement in the person's name. An employer who only hopes
# for "a genuine, human response" is no such case: the user lets the agent write those (2026-12-27).
OWN_WORDS_RE = re.compile(r"\b(without|not|don.?t|never|avoid|refrain from|no)\b.{0,40}\b(a\.?i\.?|chat ?gpt|llms?)\b.{0,40}\b(answer|respon[ds]|writ|question|generated|tool|assist|help)|"
                          r"\b(answers?|responses?)\b.{0,60}\b(without|not|don.?t|no)\b.{0,40}\b(a\.?i\.?|chat ?gpt|llms?)\b", re.I)


IF_YES_RE = re.compile(r"^\W*if you (answered|selected|said)\b.*\bnot applicable\b.{0,20}\bn/?a\b|^\W*if yes to the (above|previous|preceding) question\b", re.I | re.S)


# Apply Assist talking about the resume or its own gaps instead of answering: nothing an employer may ever read.
NO_ANSWER_RE = re.compile(r"\b(r.sum.|cv|profile|information|context|materials?|details?)\b.{0,30}\b(does|do|did|is|are|was|were)(n.t| not)\b.{0,20}\b(specif\w+|mention\w*|stat(e|ed)|includ\w+|provid\w+|contain\w*|list\w*|indicat\w+|available)|"
                          r"\b(has|have|had|is|are|was|were)(n.t| not)( been)? (specified|established|provided|stated|documented|disclosed|listed)\b|\bnot (specified|stated|mentioned|listed) in\b|"
                          r"\b(based on|according to) (the|my|your) (provided )?r.sum.|\bno (information|details?|evidence) (is |are |was |were )?(provided|available|given)|"
                          r"\b(can.?not|can.t|unable to) (determine|confirm|verify|answer)\b|\bi (do not|don.t) have (enough |sufficient |any )?(information|context|details)\b", re.I)


def own_words(f: dict) -> bool:
    """A text box whose answer must not come from AI."""
    return f.get("kind") in ("text", "textarea") and bool(OWN_WORDS_RE.search(f"{f.get('full') or ''} {f.get('label') or ''}"))


def assist_may_answer(text: str) -> bool:
    """Whether the bot's Apply Assist may write or choose the answer: work, skills, motivation; nothing legal and nothing private."""
    return not NOT_SKILL_RE.search(text or "") and not PRIVATE_RE.search(text or "")


# "Tell us about a real bug you fixed", "Describe a time when ...": a true story, which a model would have to make up.
STORY_RE = re.compile(r"\b(tell (us|me)|describe|share|walk (us|me) through|give (us|me|an?))\b.{0,60}"
                      r"\b(a time|a real|an actual|real[- ](life|world) (example|situation)|specific (example|instance|situation|time))\b", re.I)


# The user's standing decision: whoever applies agrees to the employer's NDA and is under no other contract.
NDA_RE = re.compile(r"\bnon.?disclosure\b|\bNDA\b|\bconfidentiality agreement", re.I)
BOUND_RE = re.compile(r"\b(bound|subject|signed|existing|previous|former|current employer|party to|have you|violate|breach)\b", re.I)
CONTRACT_RE = re.compile(r"\bunder (a |any )?contract (with|to) (any |an)?other\b", re.I)
CHECKS_RE = re.compile(r"\b(background|credit|criminal|reference)\b.{0,30}\b(check|report|screen|investigation)|\bdrug\b.{0,20}\b(test|screen)", re.I)
CONSENT_RE = re.compile(r"\b(consent|agree|authori[sz]e|accept|willing|acknowledge|understand|submit to|undergo)\b", re.I)
PRIVACY_RE = re.compile(r"\b(read|agree|accept|acknowledge|consent)\b.{0,80}\bprivacy (notice|policy|statement)\b", re.I)


def applying_means(text: str) -> str | None:
    """"accept" for the employer's NDA, a consent to a background / credit / drug check, the privacy notice or a "not under
    contract with any other company" statement; "no" for the question whether the person is under such a contract; None =
    neither. What happened before ("have you ever failed a drug test?") is a fact, not a consent."""
    if m := CONTRACT_RE.search(text):
        if re.search(r"\bnot\b.{0,20}$", text[:m.start()], re.I) and "?" not in text:
            return "accept"
        return "no" if re.match(r"\W*are you (currently |presently )?$", text[:m.start()], re.I) else None
    if (CHECKS_RE.search(text) and CONSENT_RE.search(text) or PRIVACY_RE.search(text)) and not re.search(
            r"\b(have|has|did|were) you\b|\bever\b|\bnot (consent|agree|authori[sz]e|accept|willing)\b", text, re.I):
        return "accept"
    return "accept" if NDA_RE.search(text) and not ("?" in text and BOUND_RE.search(text)) else None


_FORCES = r"\b(armed forces?|military|uniformed services?|public health service|service ?member)\b"
OWN_FACTS = [(k, re.compile(p, re.I)) for k, p in (       # facts-file key, the yes / no question it answers
    ("outside_work", r"^(?!.*\bcurrently employ).*\boutside (employment|work|jobs?|commitments?)\b"),
    ("military_spouse", r"^\W*are you\b.{0,60}\b(spouse|partner)\b.*" + _FORCES),
    ("military_service", r"^\W*(have|did) you (ever |previously )?serv(ed?|ing)\b.*" + _FORCES),
    ("former_nda", r"^\W*are you (currently |presently )?(bound|subject|(a )?party)\b.*(\bnon.?disclosure\b|\bNDA\b|\bconfidentiality agreement)"))]


def signs_by_name(label: str, full: str = "") -> bool:
    """A text box that is signed by typing one's name (the user's standing decision: the agent signs with the person's name).
    Not meant: the date beside it, initials, someone else's signature, or a question about signature products."""
    text = f"{label} {full}" if re.search(r"\bname\b|\bsign", label, re.I) else label      # not a neighbour of the signing box
    if re.search(r"\b(date|initials?|title|e-?mail|phone|witness|guardian|parent|employer|manager|experience)\b", label, re.I) or "?" in label:
        return False
    return bool(re.search(r"\b(electronic|digital|e) ?-?signature\b|\b(type|typing|enter|entering|print)\b.{0,30}\bname\b.{0,60}\bsign|"
                          r"\bsign\b.{0,40}\b(type|typing|enter|entering)\b.{0,30}\bname\b", text, re.I)
                or re.fullmatch(r"(your |applicant s? ?|candidate s? ?)?signature( full name)?( required)?", norm(label)))


EEO = {"hispanic", "race", "gender", "veteran", "disability", "orientation"}

US_STATES = dict(x.split("=") for x in (
    "AL=Alabama|AK=Alaska|AZ=Arizona|AR=Arkansas|CA=California|CO=Colorado|CT=Connecticut|DE=Delaware|DC=District of Columbia|"
    "FL=Florida|GA=Georgia|HI=Hawaii|ID=Idaho|IL=Illinois|IN=Indiana|IA=Iowa|KS=Kansas|KY=Kentucky|LA=Louisiana|ME=Maine|"
    "MD=Maryland|MA=Massachusetts|MI=Michigan|MN=Minnesota|MS=Mississippi|MO=Missouri|MT=Montana|NE=Nebraska|NV=Nevada|"
    "NH=New Hampshire|NJ=New Jersey|NM=New Mexico|NY=New York|NC=North Carolina|ND=North Dakota|OH=Ohio|OK=Oklahoma|OR=Oregon|"
    "PA=Pennsylvania|RI=Rhode Island|SC=South Carolina|SD=South Dakota|TN=Tennessee|TX=Texas|UT=Utah|VT=Vermont|VA=Virginia|"
    "WA=Washington|WV=West Virginia|WI=Wisconsin|WY=Wyoming").split("|"))
YES = {"yes", "y", "true", "i am", "i do", "i have", "agree", "i agree", "accept"}
NO = {"no", "n", "false", "i am not", "i do not", "i don't", "i have not", "none"}


@dataclass
class Answer:
    value: str                       # text to type, or the option label to pick
    source: str                      # facts | standard | llm
    option: int | None = None        # index into field.options for select / radio / checkbox / combobox
    options: list[int] = field(default_factory=list)      # every box to tick, for "select all that apply"


@dataclass
class Ask:
    reason: str
    category: str = "unknown"
    value: str = ""                  # the known answer no listed option fits: a long menu may show it once it is typed


@dataclass
class Facts:
    data: dict = field(default_factory=dict)
    saved: dict = field(default_factory=dict)       # normalized question -> the user's answer

    @classmethod
    def load(cls, home: Path, person: str) -> "Facts":
        p = Path(home) / "people" / f"{person}.toml"
        if not _PERSON.fullmatch(person or ""):
            return cls()
        try:
            data = tomllib.loads(p.read_text(encoding="utf-8-sig"))
        except (FileNotFoundError, tomllib.TOMLDecodeError):
            data = {}
        return cls(data, _read_saved(home, person))

    @staticmethod
    def save_answers(home: Path, person: str, answers: dict[str, str]) -> int:
        """Keep the user's own answers for the same questions later. The facts file is never rewritten."""
        if not _PERSON.fullmatch(person or ""):
            raise ValueError(f"bad person id {person!r}")
        new = {norm(q): str(a).strip() for q, a in answers.items() if norm(q) and str(a).strip()}
        if new:
            p = Path(home) / "people" / f"{person}.answers.json"
            p.parent.mkdir(parents=True, exist_ok=True)
            tmp = p.with_suffix(f".{os.getpid()}.tmp")
            tmp.write_text(json.dumps({**_read_saved(home, person), **new}, indent=1, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, p)
        return len(new)

    def get(self, key: str) -> str | None:
        v = self.data.get(key)
        return None if v is None or str(v).strip() == "" else str(v)

    def place(self) -> dict:
        """City / state / country from the bot profile's location ("Austin, TX" or "Austin, United States"); the state
        may come from the facts file (``state = "Texas"``)."""
        parts = [x.strip() for x in str((self.data.get("profile") or {}).get("location") or "").split(",") if x.strip()]
        if len(parts) < 2:
            return {}
        usa = bool(re.fullmatch(r"(the )?(u\.?s\.?a?\.?|united states( of america)?)", parts[-1], re.I))
        said = parts[1] if len(parts) > 2 or not usa else self.get("state") or ""
        abbr = next((a for a, n in US_STATES.items() if said.upper() == a or said.lower() == n.lower()), "")
        return {"city": parts[0], "state": US_STATES.get(abbr, said), "abbr": abbr,
                "country": "United States" if abbr or usa else (parts[2] if len(parts) > 2 else "")}

    def whole_address(self) -> str | None:
        """Street, city, state and zip in one line, for a form that has a single box for all of it."""
        pr, at = self.data.get("profile") or {}, self.place()
        parts = [str(pr.get("address") or "").strip(), str(at.get("city") or "").strip(),
                 " ".join(str(x).strip() for x in (at.get("state"), pr.get("zip")) if x)]
        return ", ".join(x for x in parts if x and x.lower() not in parts[0].lower() or x == parts[0]) if parts[0] else None

    def profile(self, cat: str, label: str) -> str | None:
        """What the bot's own profile says for a contact / history question; None = not there."""
        pr, lab, at = self.data.get("profile") or {}, norm(label), self.place()
        first, last = (str(pr.get("name") or "").split() + ["", ""])[0], " ".join(str(pr.get("name") or "").split()[1:])
        table = {"location": [(r"", pr.get("location"))],
                 "identity": [(r"ssn|social security|birth|\bdob\b|github|middle name", None), (r"e ?mail", pr.get("email")),
                              (r"phone|mobile", pr.get("phone")), (r"linkedin", pr.get("linkedin")),
                              (r"portfolio|website", pr.get("portfolio") or self.get("portfolio")),
                              (r"\bfull name\b", pr.get("name")), (r"(last|family) name", last), (r"(first|preferred|given) name", first),
                              (r"\b(full|legal) name|^(your )?name$", pr.get("name")), (r"\bzip|postal", pr.get("zip")),
                              (r"address line 2|\b(apt|suite|unit)\b", None), (r"permanent legal address|\b(full|complete|physical mailing) address", self.whole_address()), (r"address", pr.get("address")),
                              (r"\bcity\b", at.get("city")), (r"\bstate\b", at.get("state")), (r"\bcountry\b", at.get("country"))],
                 "education": [(r"gpa|graduat", None), (r"major|field of study|discipline", pr.get("major")), (r"degree", pr.get("degree")),
                               (r"university|college|school", pr.get("school"))],
                 "history": [(r"supervisor|reason", None), (r"title", pr.get("job")), (r"employer|company", pr.get("employer"))]}
        return next((str(v).strip() or None if v else None for rx, v in table.get(cat, []) if re.search(rx, lab)), None)

    def years(self, label: str) -> str | None:
        yrs = self.data.get("years") or {}
        lab = norm(label)
        hits = [(len(k), v) for k, v in yrs.items() if re.search(rf"\b{re.escape(norm(k))}\b", lab)]
        return str(max(hits)[1]) if hits else None

    def qa(self, label: str) -> str | None:
        lab = norm(label)
        for item in self.data.get("qa") or []:
            q = norm(str(item.get("q", "")))
            if q and q in lab:
                return str(item.get("a", ""))
        return None


# "Are you authorized to work in the US without sponsorship?": a Yes says that none is needed.
WITHOUT_RE = re.compile(r"\b(authori[sz]ed|able|eligible|permitted|allowed|can you|right|authori[sz]ation)\b.{0,120}\bwithout\b.{0,60}\bsponsor", re.I | re.S)
# Two questions in one ("... and will you require sponsorship?"): one Yes or No cannot answer both.
BOTH_RE = re.compile(r"\b(authori[sz]ed|eligible|permitted|able|right) to (lawfully |legally )?work\b.{0,120}\b(and|or)\b,? (if so,? )?(do|will|would) you\b.{0,60}\bsponsor", re.I | re.S)


def norm(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9+#$ ]", " ", (s or "").lower())).strip()


_PERSON = re.compile(r"[a-z0-9][a-z0-9._-]{0,80}")


def _read_saved(home: Path, person: str) -> dict:
    try:
        d = json.loads((Path(home) / "people" / f"{person}.answers.json").read_text(encoding="utf-8"))
        return {str(k): str(v) for k, v in d.items()} if isinstance(d, dict) else {}
    except (FileNotFoundError, ValueError):
        return {}


def classify(label: str) -> str:
    for cat, rx in CATEGORIES:
        if rx.search(label or ""):
            return cat
    return "unknown"


def posted_salary_floor(text: str) -> dict | None:
    """Lowest value of a posted pay range ("$120,000 - $150,000", "$55-$65/hr", "120k–140k")."""
    rx = re.compile(r"\$\s?(\d[\d,]*(?:\.\d+)?)\s*([kK])?\s*(?:-|–|—|to)\s*\$?\s?(\d[\d,]*(?:\.\d+)?)\s*([kK])?"
                    r"(?:\s*(?:/|per|an|a)\s*(hour|hr|year|yr|annum|month|mo))?", re.I)
    best = None
    for m in rx.finditer(text or ""):
        lo = float(m.group(1).replace(",", "")) * (1000 if (m.group(2) or m.group(4)) else 1)
        hi = float(m.group(3).replace(",", "")) * (1000 if (m.group(4) or m.group(2)) else 1)
        if lo <= 0 or hi < lo:
            continue
        unit = (m.group(5) or "").lower()
        per = "hour" if unit in ("hour", "hr") or lo < 500 else "month" if unit in ("month", "mo") else "year"
        if per == "year" and lo < 20_000:
            continue
        cand = {"value": int(lo), "per": per}
        best = best or cand
    return best


def salary_text(label: str, jd_text: str, year: int = DEFAULT_SALARY_YEAR) -> str:
    floor = posted_salary_floor(jd_text)
    lab = (label or "").lower()
    wants_hour = bool(re.search(r"hour|hourly|/hr|per hr|rate", lab))
    wants_month = "month" in lab
    if floor:
        v, per = floor["value"], floor["per"]
        if wants_hour and per == "year":
            return str(round(v / 2080))
        if not wants_hour and per == "hour" and not re.search(r"rate", lab):
            return str(v * 2080) if re.search(r"annual|year|salary", lab) else str(v)
        return str(v)
    if wants_hour:
        return str(DEFAULT_SALARY_HOUR if year == DEFAULT_SALARY_YEAR else round(year / 2080))
    if wants_month:
        return str(DEFAULT_SALARY_MONTH if year == DEFAULT_SALARY_YEAR else round(year / 12))
    return str(year)


def pick_option(options: list[str], value: str, *, allow_any: bool = False) -> int | None:
    """Index of the option that means ``value``. Never a Decline-type option, never a placeholder."""
    cands = [(i, o) for i, o in enumerate(options or []) if not PLACEHOLDER_RE.match(o or "") and not DECLINE_RE.search(o or "")]
    if not cands:
        return None
    v = norm(value)
    if not v:
        return cands[0][0] if allow_any else None
    for i, o in cands:
        if norm(re.sub(r"\s*\(?\+\d[\d -]*\)?$", "", o)) == v:      # "United States +1" in a phone country list
            return i
    if v == "united states":                         # not its "Minor Outlying Islands"
        cands = [(i, o) for i, o in cands if "outlying" not in norm(o)]
        full = [i for i, o in cands if re.fullmatch(r"([+]?1 )?(the )?united states of america( [+]?1)?", norm(o))]
        if len(full) == 1:
            return full[0]
    yesno = "yes" if v in YES else "no" if v in NO else None
    if yesno:
        for i, o in cands:
            first = norm(o).split(" ")[0] if norm(o) else ""
            if first == yesno or norm(o) in (YES if yesno == "yes" else NO):
                return i
        said = {i: "no" if re.match(r"i (do not|don t) (consent|agree)\b", norm(o)) else "yes" for i, o in cands
                if re.match(r"i (do not |don t )?(consent|agree)\b", norm(o))}      # "I consent" / "I do not consent"
        if len(said) == len(cands) and list(said.values()).count(yesno) == 1:
            return next(i for i, x in said.items() if x == yesno)
    starts = [i for i, o in cands if norm(o).startswith(v) or f"{v} ".startswith(f"{norm(o)} ")]        # "New York" is not "NE"
    if len(starts) == 1:
        return starts[0]
    ends = [i for i, o in cands if re.search(r"\+\d", o) and norm(re.sub(r"[()]", " ", o)).endswith(f" {v}")]      # "(+1) UNITED STATES"
    if len(ends) == 1:
        return ends[0]
    word = [i for i, o in cands if re.search(rf"\b{re.escape(v)}\b", norm(o))]
    if len(word) == 1:
        return word[0]
    if allow_any:
        return cands[0][0]
    return None


def clear_choice(options: list[str], value: str) -> int | None:
    """Like ``pick_option``, but a bare yes / no counts only on a real yes / no list: "Yes" must not become
    "Yes, I live there" when "I would relocate" is offered too."""
    idx = pick_option(options, value)
    v = norm(value)
    if idx is None or not (v in YES or v in NO) or norm(options[idx]) in YES | NO:
        return idx
    first = [norm(o).split(" ")[0] for o in options if norm(o) and not PLACEHOLDER_RE.match(o) and not DECLINE_RE.search(o)]
    return idx if set(first) == {"yes", "no"} and first.count("yes" if v in YES else "no") == 1 else None


def relocate_choice(options: list[str], value: str) -> int | None:
    """The one option about moving that says the same as the person's yes / no; else a clear yes / no."""
    v = norm(value)
    if v in YES or v in NO:
        said = [i for i, o in enumerate(options) if re.search(r"\brelocat|\bmove\b", o, re.I)
                and bool(re.search(r"\b(no|not|unable|cannot|never)\b|n['’]t\b", o, re.I)) == (v in NO)]
        if len(said) == 1:
            return said[0]
    return clear_choice(options, value)


NEAR_RE = re.compile(r"\b(live|reside|located|based)\b.{0,40}\b(within|in)\b.{0,30}\b(miles?|mi|km|kilometers?|radius|commut\w+)\b", re.I)


def lives_near(text: str, at: dict) -> bool:
    """"Do you live within 60 miles of Brooklyn, NY, San Francisco, CA ...?": the person's own city stands there, with its state.
    Any other place says nothing: how far it is, the agent does not know."""
    city, abbr = norm(at.get("city", "")), at.get("abbr", "")
    if not city or not abbr or not NEAR_RE.search(text):
        return False
    names = ["new york city", "new york", "nyc", "brooklyn", "manhattan", "queens", "the bronx", "bronx", "staten island"] if city in ("new york", "new york city") and abbr == "NY" else [city]
    return bool(re.search(rf"\b({'|'.join(map(re.escape, names))}),? ({abbr}|{re.escape(at.get('state') or abbr)})\b", text, re.I))


def lives_elsewhere(text: str, at: dict) -> bool:
    """"Do you reside in the San Francisco, CA or Seattle, WA area?": every place named lies in another state than the person's."""
    if not at.get("abbr") or not re.match(r"\W*(do|are) you (currently |presently )?(live|living|reside|residing|located|based)\b.{0,20}\bin\b", text, re.I):
        return False
    named = re.findall(r"[A-Z][a-z.]+,? ([A-Z]{2})\b", text)
    return bool(named) and all(a in US_STATES and a != at["abbr"] for a in named) and not re.search(r"\b(relocat\w*|willing|within|or remote)\b", text, re.I)


OTHERS_RE = re.compile(r"\b(city|municipality|state|province|region|zip|postal|county|country|street|address|phone|e-?mail|name)\b", re.I)
HERE_RE = re.compile(r"\W*(are|do) you (currently |presently |now )?(live|living|reside|residing|located|based) in (the )?(united states|u\.?s\.?a?\.?)( of america)?( at present| currently| now| today)?\W*(required)?\W*$", re.I)


def lives_in_us(text: str, at: dict) -> str:
    """"Are you living in the United States at present?" and nothing else asked with it. "" = another question, or no country known."""
    if not at.get("country") or not HERE_RE.match(text):
        return ""
    return "yes" if at["country"] == "United States" else "no"


def apply_where(options: list[str], at: dict) -> int | None:
    """Which of the job's locations to apply for: the person's own city, else the one remote choice."""
    own = location_choice(options, at)
    far = [i for i, o in enumerate(options) if re.match(r"\W*remote\b(?!.*\b(canada|uk|europe|india|emea|apac)\b)", o, re.I)]
    return own if own is not None else far[0] if len(far) == 1 else None


def location_choice(options: list[str], at: dict) -> int | None:
    """The person's city in a place list ("Austin, Texas, United States"): same city and same state, never a near miss."""
    city = norm(at.get("city", ""))
    if city in ("new york", "new york city") and at.get("abbr") == "NY" and [norm(o) for o in options or []].count("nyc") == 1:
        return [norm(o) for o in options].index("nyc")
    for i, o in enumerate(options or []):
        parts = [norm(x) for x in o.split(",")]
        if city and parts[0] in (city, f"{city} city") and set(parts[1:]) & {norm(at.get("state", "")), norm(at.get("abbr", ""))} - {""}:
            return i
    if city and not at.get("state"):                 # state not known: only when the list has one such city
        same = [i for i, o in enumerate(options or []) if norm(o.split(",")[0]) == city]
        return same[0] if len(same) == 1 else None
    return None


DEGREES = [re.compile(p) for p in (
    r"\bph ?d\b|\bdoctor of philosophy\b|\bdoctora(l|te)\b", r"\bm ?b ?a\b|\bmaster s? ?(of|in) business",
    r"\bmaster|\bm ?sc?\b|\bm ?eng\b", r"\bbachelor|\bb ?sc?\b|\bb ?a\b|\bb ?eng\b", r"\bassociate", r"\bhigh school|\bged\b")]


def degree_choice(options: list[str], value: str) -> int | None:
    """The one option with the same kind of degree: "PhD, Physics" is "Doctor of Philosophy (Ph.D.)", never an M.D."""
    level = lambda s: next((n for n, rx in enumerate(DEGREES) if rx.search(norm(s))), None)
    want = level(value)
    same = [i for i, o in enumerate(options or []) if want is not None and level(o) == want]
    if want == 0 and len(same) > 1:                  # "Doctorate (Academic)" next to "Doctorate (Professional)" and "Post-Doctorate"
        same = [i for i in same if not re.search(r"\b(professional|post)\b", norm(options[i]))]
    if not same and want in (0, 2, 3):               # "Master's Degree or Higher" holds a PhD as well
        up = [(level(o), i) for i, o in enumerate(options or []) if level(o) is not None and level(o) >= want and re.search(r"\bor (higher|above)\b", o, re.I)]
        return min(up)[1] if up else None
    return same[0] if len(same) == 1 else None


def street_parts(address: str) -> tuple[str, str]:
    """"12 Main St Apt 4B" -> street and unit, for forms that keep them in two boxes."""
    m = re.match(r"(.*?)[\s,]+((?:apt|apartment|suite|ste|unit)\b.*|#.*)$", (address or "").strip(), re.I)
    return (m.group(1), m.group(2)) if m and m.group(1) else ((address or "").strip(), "")


REFERRED_RE = re.compile(r"^\W*were you referred\b", re.I)
WORK_PLACE_RE = re.compile(r"\bable to meet the work.?location expectations?\b", re.I)


# Export-control questions: "Is your most recent country of citizenship one of the following countries: Cuba, Iran, ...?"
CITIZEN_OF_RE = re.compile(r"\b(country|countries)\b.{0,30}\b(hold|have) (your )?(primary )?citizenship\b|^\W*(what is your |your |primary )*(country|nation) of citizenship\W*$", re.I)
# States that lie in one time zone only; anywhere else the agent asks.
TIME_ZONES = {"eastern": {"CT", "DE", "DC", "GA", "ME", "MD", "MA", "NH", "NJ", "NY", "NC", "OH", "PA", "RI", "SC", "VT", "VA", "WV"},
              "central": {"AL", "AR", "IL", "IA", "LA", "MN", "MS", "MO", "OK", "WI"}, "mountain": {"CO", "MT", "NM", "UT", "WY"}, "pacific": {"CA", "WA"}}
EMBARGO_RE = re.compile(r"(?:^\W*|[.] )(are you (currently |presently )?(located|a (citizen|national|resident|(legal )?permanent resident))\b|is your (current |most recent )?"
                        r"((country of )?(citizenship|residence)|legal permanent residency)\b)(?=.*\bcuba\b)(?=.*\biran\b)(?=.*\b(north korea|syria)\b)", re.I | re.S)
WORK_COUNTRIES_RE = re.compile(r"^\W*(in )?(what|which) countr(y|ies)\b.{0,40}\b(right|authori[sz]ed|eligible|able|permitted) to work\b", re.I)
HIGHEST_RE = re.compile(r"\bhighest\b.{0,30}\b(education|degree)\b", re.I)
IN_USA_RE = re.compile(r"^\W*(are you|do you) (currently |presently )?(located|based|living|residing|live|reside) in the (united states( of america)?|u\.?s\.?a?\.?)\W*$", re.I)


def fully_remote(jd: str) -> bool:
    """The posting itself says the job is remote, and nothing in its head says hybrid or on site."""
    head = "\n".join((jd or "").splitlines()[:12])
    said = re.search(r"\b(title|location|workplace( type)?|work(ing)? (type|arrangement))\b[^\n]*\bremote\b", head, re.I)
    return bool(said) and not re.search(r"\bhybrid\b|\bon.?site\b", head, re.I)


def range_choice(options: list[str], value: str) -> int | None:
    """The yearly pay range the amount falls in ("$141,000 - $150,000/yr"); at a border, the range that starts there."""
    if not re.fullmatch(r"\d{5,7}", value or ""):
        return None
    v, fits = int(value), []
    for i, o in enumerate(options or []):
        n = [float(a.replace(",", "")) * (1000 if k else 1) for a, k in re.findall(r"(\d[\d,]*(?:\.\d+)?)\s*(k)?", o, re.I)]
        if len(n) == 2 and n[0] >= 1000 and n[0] <= v <= n[1]:
            fits.append((n[0] != v, i))
        elif len(n) == 1 and n[0] >= 1000 and (re.search(r"\+|\b(above|over|more)\b", o, re.I) and v >= n[0]
                                               or re.search(r"\b(below|under|less|up to)\b", o, re.I) and v < n[0]):
            fits.append((n[0] != v, i))
    return min(fits)[1] if fits else None


def language_choice(label: str, options: list[str], known: str) -> list[int]:
    """The person's programming languages (their resume's order) among the boxes, at most "up to N"."""
    names = [norm(o) for o in options or []]
    if not re.search(r"\blanguages?\b", label, re.I) or len({"python", "java", "c++", "javascript", "sql", "go", "ruby"} & set(names)) < 3:
        return []
    most = re.search(r"up to (\d+)", label, re.I)
    got = [names.index(k) for k in dict.fromkeys(norm(x) for x in known.split(",")) if k in names]
    return got[:int(most.group(1))] if most else got


def accept_choice(options: list[str]) -> int | None:
    """The one option that agrees ("Yes", "I acknowledge and agree")."""
    yes = [i for i, o in enumerate(options or []) if re.match(r"(yes|(i )?(acknowledge|accept|agree|certify|confirm|understand))\b", norm(o))
           and not re.search(r"\bnot\b|\bdisagree|\bdon t\b", norm(o))]
    return yes[0] if len(yes) == 1 else None


class Answerer:
    def __init__(self, facts: Facts, *, llm=None, profile_summary: str = ""):
        self.facts, self.llm, self.profile_summary = facts, llm, profile_summary
        self.company = ""                            # whose form it is: an agreement counts for one employer only

    def standard(self, cat: str, label: str, jd_text: str) -> str | None:
        if cat == "start_date":
            if re.search(r"notice", label, re.I):
                return "Immediately"
            return "Immediately"
        if cat == "salary":
            return salary_text(label, jd_text, int(self.facts.get("salary_year") or DEFAULT_SALARY_YEAR))
        if cat in ("applied_before", "relatives", "client"):
            return "No"
        if cat == "sms":
            return self.facts.get("sms_consent") or "No"
        if cat == "how_heard":
            return self.facts.get("how_heard") or "Job board"
        return None

    def _routine(self, f: dict, full: str, options: list[str]) -> int | None:
        """What everyone who applies agrees to: the privacy text, the posted pay range, asking references, travel to the interview.
        Never a statement about AI in this application, and never one that gives something up."""
        kind, text = f.get("kind"), " ".join([full, *options])
        if self.facts.data.get("accept_agreements") is not True or ai_use_statement(text) or kind not in ("radio", "checkbox", "select", "combobox"):
            return None
        real = [i for i, o in enumerate(options) if not PLACEHOLDER_RE.match(o or "")]
        # The box itself names what is agreed to, and that is an NDA or a privacy notice (the user's standing decision). What the text
        # around it says about contact later ("if you wish not to be contacted") changes nothing.
        if len(real) == 1 and re.match(r"\W*(yes,? )?I (have read|acknowledge|agree|understand|confirm|accept)\b.*\b(confidentiality|privacy)\b", options[real[0]], re.I) \
                and not re.search(r"\b(not|don.?t|decline|marketing)\b", options[real[0]], re.I) \
                and not re.search(r"\b(waiv\w*|arbitrat\w*|biometric\w*|sell|non.?compet\w*|non.?solicit\w*)\b", text, re.I):
            return real[0]
        if len(real) == 1 and re.match(r"\W*(yes\W*$|acknowledge|confirm|((yes|by checking this box),? )?I (have read|acknowledge|agree|understand|confirm))", options[real[0]], re.I) \
                and re.search(r"(?<![a-z])(privacy|personal data|gdpr|data protection|(contact|check)\b.{0,40}\breferences?)(?![a-z])", text, re.I) \
                and not re.search(r"\b(not|don.?t|decline|refuse|opt.?out|waiv\w*|arbitrat\w*|biometric\w*|sell|marketing)\b", text, re.I):
            return real[0]
        if re.search(r"\btime ?zone\b.{0,30}\b(work|live|based|located|reside|are you)\b|\b(work|live|based|located|reside|are you)\b.{0,30}\btime ?zone\b", full, re.I):
            zone = next((z for z, states in TIME_ZONES.items() if self.facts.place().get("abbr") in states), None)
            hit = [i for i in real if zone and re.search(rf"\b{zone}\b", options[i], re.I)]
            return hit[0] if len(hit) == 1 else None
        if re.search(r"\b(base (pay|salary)|on.target earnings|ote)\b", full, re.I) and re.search(r"\breflects?\b", full, re.I):
            hit = [i for i in real if re.search(r"\bbase\b", options[i], re.I) and not re.search(r"\b(on.target|ote|bonus|commission)\b", options[i], re.I)]
            return hit[0] if len(hit) == 1 else None         # the facts name a yearly base salary
        if re.search(r"\b(type of employment|employment type)\b.{0,20}\b(desired|preferred|seeking|sought|looking)\b", full, re.I):
            hit = [i for i in real if re.fullmatch(r"full time( employment)?", norm(options[i]))]
            return hit[0] if len(hit) == 1 else None
        yes = [i for i in real if norm(options[i]) == "yes"]
        # "Is your desired compensation range between $200,000 - $260,000?": what is asked for is the lowest pay the job names.
        if len(yes) == 1 and re.search(r"\b(desired|expected) (salary|pay|compensation)( range)? (is )?(between|within|in)\b", full, re.I) and (low := posted_salary_floor(full)):
            least = int(self.facts.get("salary_year") or DEFAULT_SALARY_YEAR)
            return yes[0] if low["per"] == "year" and low["value"] >= least else None
        if len(yes) == 1 and (re.search(r"\baccept the (listed|posted|stated|advertised) (salary|pay|compensation) range\b", full, re.I)
                              or re.search(r"\bin.?person interview\b.{0,80}\btravel\b", full, re.I)):
            return yes[0]
        return None

    @staticmethod
    def _heard(options: list[str], value: str) -> int | None:
        """The place itself, else "Other": naming some other source would not be true. Without an "Other" any choice has to do."""
        idx = pick_option(options, value)
        other = [i for i, o in enumerate(options) if re.match(r"other\b", norm(o))]
        return idx if idx is not None else other[0] if other else pick_option(options, value, allow_any=True)

    @staticmethod
    def personal(f: dict) -> bool:
        """What the person said about it counts more than the bot's text: AI in this very application, or a story of theirs."""
        full = f.get("full") or f.get("label") or ""
        return own_words(f) or ai_use_statement(" ".join([full, *(f.get("options") or [])])) or bool(STORY_RE.search(full))

    def entry(self, f: dict) -> str | None:
        """The resume's answer for one field of "Work Experience 2", "Education 3" or "Language 1". A job is the one with the same
        company and title; schools stand in the resume's order (two degrees of one school look alike). None = not clear."""
        near, pr = f["near"], self.facts.data.get("profile") or {}
        what, n = re.sub(r"^.*?:\W*", "", f.get("label") or ""), int(re.search(r"\d+$", near["name"])[0])
        if near["name"].lower().startswith("language"):
            if n != 1 or norm(self.facts.get("english") or "") != "fluent":
                return None
            return "English" if re.match(r"language", what, re.I) else "Fluent" if re.match(r"(read|speak|writ|overall|compre)", what, re.I) else None
        if near["name"].lower().startswith("work"):
            same = [x for x in pr.get("jobs") or [] if norm(x["company"]) == norm(near.get("company") or "")
                    and norm(x["title"]) == norm(near.get("title") or "")]
        else:
            same = (pr.get("schools") or [])[n - 1:n]
            if same and near.get("school") and norm(same[0]["school"]) != norm(near["school"]):
                return None
        key = next((k for rx, k in ((r"(from|start|first)\b", "start"), (r"(to|end|last)\b", "end"), (r"school|university|college", "school"),
                                    (r"degree", "degree"), (r"field of study|major", "major")) if re.match(rx, what, re.I)), None)
        return same[0].get(key) or None if len(same) == 1 and key else None

    def spot(self, f: dict) -> str | None:
        """City, state or ZIP of an employer or school from the user's answers. The box is called "ZIP / Postal Code" until the entry
        has a country, then "ZIP Code"."""
        names = {"city": "City / Municipality", "state": "State / Province / Region", "zipcode": "ZIP / Postal Code"}
        name = names.get(f.get("spot") or "")
        return self.facts.saved.get(norm(f"{f['of']}: {name}")) if name else None

    def past_date(self, f: dict, first: int = 1) -> str | None:
        """Month, day or year of a job or school as the resume has it. Paycom reads "November 2024" as 10/31/2024. Schools stand in the
        resume's order, the first as number ``first``. None = not clear which one it is."""
        at, pr = f["past"], self.facts.data.get("profile") or {}
        if at["work"]:
            same = [x for x in pr.get("jobs") or [] if norm(x["company"]) == norm(f["of"]) and norm(x["title"]) == norm(at.get("title") or "")]
        else:
            same = [x for x in (pr.get("schools") or [])[max(at["n"] - first, 0):][:1] if norm(x["school"]) == norm(f["of"])]
        day = same[0].get(at["part"]) if len(same) == 1 else None
        return dict(zip(("month", "day", "year"), day.split("/")))[at["unit"]] if day and day.count("/") == 2 else None

    def listed(self, f: dict, today: datetime | None = None) -> str | None:
        """Taleo's lists start empty, so entry N is the Nth job or school of the resume, the newest first. None = not known;
        "" = belongs empty (the end of the current job)."""
        pr, at, today = self.facts.data.get("profile") or {}, f["listed"], today or datetime.now()
        n, part = int(re.search(r"\d+$", at["name"])[0]), at["part"]
        work = at["name"].startswith("Work")
        rows = (pr.get("jobs") if work else pr.get("schools")) or []
        if n > len(rows):
            return None
        x = rows[n - 1]
        if part.endswith(".day"):
            return x.get("start") if part.startswith("Begin") else x.get("end") or ""
        if part.endswith((".month", ".year")):
            day = x.get("start" if part.startswith("Begin") else "end") or ""
            if not day:
                return "" if part.startswith("End") else None
            when = datetime.strptime(day, "%m/%d/%Y")
            return when.strftime("%b") if part.endswith(".month") else str(when.year)
        if work:
            return {"CurrentEmployer": "" if x.get("end") else "Yes", "Employer": x.get("company"), "JobFunction": x.get("title")}.get(part)
        if part == "StudyLevel":
            idx = degree_choice(f.get("options") or [], x.get("degree") or "")
            return None if idx is None else f["options"][idx]
        if part == "Program" and f.get("options"):       # "Electrical Engineering and Computer Science": the list has one subject a line
            major = norm(x.get("major") or "")
            hits = [o for o in f["options"] if norm(o) and re.search(rf"\b{re.escape(norm(o))}\b", major)]
            return min(hits, key=lambda o: (norm(o) != major, major.index(norm(o)))) if hits else None
        if part.startswith("UDFEducation_Did"):
            return "Yes" if x.get("end") and datetime.strptime(x["end"], "%m/%d/%Y").year < today.year else None
        return {"Institution": x.get("school"), "Program": (x.get("major") or "")[:50] or None}.get(part)

    def job_company(self, title: str, dates: str) -> str | None:
        """The employer of the one job of the resume with this title and start ("Sep 2009 - Oct 2013")."""
        same = [x for x in (self.facts.data.get("profile") or {}).get("jobs") or [] if norm(x["title"]) == norm(title) and x.get("start")
                and dates.startswith(datetime.strptime(x["start"], "%m/%d/%Y").strftime("%b %Y"))]
        return same[0]["company"] if len(same) == 1 else None

    def tile_degree(self, text: str) -> str | None:
        """The degree of the one school of the resume that this entry ("... New York University 01/2005 - 12/2009") is about."""
        same = [x for x in (self.facts.data.get("profile") or {}).get("schools") or [] if norm(x["school"]) in norm(text)
                and re.search(rf"\b{x['start'][-4:]}\b.*\b{x['end'][-4:]}\b", text)]
        return same[0].get("degree") or None if len(same) == 1 else None

    def lives_wrong(self, f: dict) -> bool:
        """The bot answers "Are you located in the United States?" with its relocation setting ("No - NOT interested in relocation"),
        citizenship of an embargoed country with "Yes", the countries one may work in with "yes", and pronouns with the gender."""
        full, said = f.get("full") or f.get("label") or "", norm(f.get("value") or "")
        if f.get("empty") or not said:
            return False
        if f.get("kind") == "text":
            if not (WORK_COUNTRIES_RE.search(full) and said in ("yes", "no") or classify(full) == "pronouns" and said in ("male", "female", "man", "woman")):
                return False
        elif not (f.get("kind") == "radio" and (IN_USA_RE.search(full) or HIGHEST_RE.search(full)) or f.get("kind") in ("radio", "select", "combobox") and EMBARGO_RE.search(full)):
            return False
        ans = self.decide(f)
        return isinstance(ans, Answer) and norm(ans.value) != norm(f["value"])

    @staticmethod
    def sms_pair(options: list[str]) -> list[int]:
        """[yes, no] of "I agree to receive text messages" / "I do not want to receive text messages": the choices say what is asked."""
        if len(options) != 2 or not all(re.search(r"\b(text messages?|texts|sms)\b", o, re.I) for o in options):
            return []
        no = [bool(re.search(r"\b(not|don.?t|decline|opt.?out)\b", o, re.I)) for o in options]
        return [no.index(False), no.index(True)] if sum(no) == 1 else []

    def code_wrong(self, f: dict) -> bool:
        """The phone's country code: the first "+1" of the list is "United States Minor Outlying Islands"."""
        if f.get("empty") or f.get("kind") != "combobox" or not f.get("value") or not re.match(r"country code\W*$", f.get("label") or "", re.I):
            return False
        want = self.facts.place().get("country")
        return bool(want) and pick_option([f["value"]], want) is None

    def self_id_wrong(self, f: dict) -> bool:
        """Gender, race, veteran, disability ...: what the bot chose is not what the person's facts say."""
        full = f.get("full") or f.get("label") or ""
        if f.get("empty") or not f.get("value") or f.get("kind") not in ("radio", "select", "combobox") or len(f.get("options") or []) < 2 \
                or classify(full) not in EEO and not self.sms_pair(f["options"]):
            return False
        ans = self.decide(f)
        return isinstance(ans, Answer) and ans.source in ("facts", "you") and norm(ans.value) != norm(f["value"])

    def says_no(self, f: dict) -> bool:
        """The bot answered No to a skill question, which the user wants answered with Yes (2026-12-27)."""
        if f.get("empty") or f.get("kind") != "radio" or norm(f.get("value") or "") not in NO or not skill_question(f.get("full") or f.get("label") or ""):
            return False
        ans = self.decide(f)
        return isinstance(ans, Answer) and ans.source == "standard" and norm(ans.value) in YES

    def entry_wrong(self, f: dict) -> bool:
        """Filled in, but not with the user's own answer to this very question, or not with what the resume says for this entry."""
        own = self.facts.saved.get(norm(f.get("label") or ""))
        if own and f.get("kind") in ("combobox", "radio") and f.get("value") and not f.get("empty") and not f.get("near"):
            return pick_option([f["value"]], own) is None
        what = re.sub(r"^.*?:\W*", "", f.get("label") or "")
        if not f.get("near") or not f.get("value") or not f["near"]["name"].lower().startswith("education"):
            return False
        if re.match(r"degree", what, re.I):
            said = self.entry(f)
            return said is None or degree_choice([f["value"]], said) is None
        schools = (self.facts.data.get("profile") or {}).get("schools") or []
        n = int(re.search(r"\d+$", f["near"]["name"])[0])
        return bool(re.match(r"school", what, re.I)) and (n > len(schools) or norm(schools[n - 1]["school"]) != norm(f["value"]))

    def too_short(self, f: dict) -> bool:
        """A question that wants sentences, answered with a few words."""
        label = f.get("label") or ""
        return f.get("kind") == "textarea" and 0 < (f.get("words") or 0) < 6 and bool(re.match(
            r"\W*(why|describe|tell us|explain|walk us through|please indicate (your )?education)\b", label, re.I)) and norm(label) not in self.facts.saved and not self.facts.qa(label)

    def only_user(self, f: dict) -> bool:
        """A statement about AI in this very application, or words only the user can write, that the user has not answered yet."""
        label = f.get("label") or ""
        return (own_words(f) or ai_use_statement(" ".join([f.get("full") or label, *(f.get("options") or [])]))) \
            and norm(label) not in self.facts.saved and norm(f"{self.company} {label}") not in self.facts.saved and not self.facts.qa(label)

    def manages(self, f: dict, company: str) -> bool:
        """Whether a question that once stopped a job needs the user no longer: the rules answer it, or Apply Assist may."""
        full, options = f.get("full") or f.get("label") or "", f.get("options") or []
        if ai_use_statement(" ".join([full, *options])) and not isinstance(self.decide(f, company=company), Answer):
            return False
        if f.get("kind") in ("select", "combobox", "radio", "checkbox") and (not options or norm(f.get("label") or "") in map(norm, options)) \
                or IF_YES_RE.search(full):
            return True                              # its choices, its question or the answer before it could not be read then: look again
        said = self.decide(f, company=company)
        return isinstance(said, Answer) or said.category in ("open", "unknown", "years") and f.get("kind") in ("text", "textarea") \
            and not own_words(f) and assist_may_answer(f.get("full") or f.get("label") or "")

    def decide(self, f: dict, *, jd_text: str = "", company: str = "", title: str = "") -> Answer | Ask:
        label = f.get("label") or ""
        kind = f.get("kind")
        options = f.get("options") or []
        cat, full = classify(label), f.get("full") or label
        if f.get("of") and OTHERS_RE.search(label.split(": ", 1)[-1]):
            own = self.facts.saved.get(norm(label)) or self.spot(f)      # an employer's, school's or reference's address: never the person's own
            idx = pick_option(options, own) if own and options else None
            return Answer(options[idx] if options else own, "you", idx) if own and (idx is not None or not options) else Ask("where this was is not in the person's facts", "identity")
        if f.get("unit") and self.facts.saved.get(norm(label)) is None:
            now = datetime.now()                     # "Date available for employment?": the facts say from now on
            if re.match(r"\W*(date (you are |you're )?available|(earliest |available |desired )?start(ing)? date|when (can|could) you start|today.?s date)\b", full, re.I):
                return Answer({"month": f"{now:%m}", "day": f"{now:%d}", "year": f"{now:%Y}"}[f["unit"]], "standard")
            return Ask("a date that is not in the person's facts")
        if "?" not in full and cat != "sms" and AGREEMENT_RE.search(full):
            cat = "agreement"                        # said further down in a long statement
        if cat == "unknown" and kind == "radio" and re.match(r"\W*(are you (currently )?(subject to|bound by)|do you have an(y)? agreements? in place)\b", full, re.I) and classify(full) == "noncompete":
            cat = "noncompete"                       # its example "(a non-compete ...)" stands at the end
        if kind == "radio" and (pair := self.sms_pair(options)) and self.facts.saved.get(norm(label)) is None:
            idx = pair[0 if norm(self.facts.get("sms_consent") or "No") in YES else 1]
            return Answer(options[idx], "facts", idx)
        key = next((k for k, rx in OWN_FACTS if rx.search(full)), None)
        if key and (own := self.facts.get(key)) and self.facts.saved.get(norm(label)) is None:
            idx = pick_option(options, own) if options else None
            if idx is not None or not options and kind != "checkbox":
                return Answer(options[idx] if options else own, "facts", idx)
        company = company or self.company
        # What was agreed to with one employer ("AI Policy for Interviewers") says nothing about another one's text under the same name.
        mine = self.facts.saved.get(norm(f"{company} {label}")) if company else None
        if mine is not None:
            idx = next((i for i, o in enumerate(options) if norm(o) == norm(mine)), None)
            if idx is not None or not options:
                return Answer(options[idx] if options else mine, "you", idx)
        # The same consent with another employer's name in it ("I consent to Block ..." - "I consent to Asana ...").
        if (was := self.facts.saved.get(norm(label))) and company and len(options) == 1 and re.search(r"\bconsent\b", options[0], re.I):
            ends = norm(options[0]).split(f" {norm(company)} ")
            if len(norm(options[0])) >= 60 and len(ends) > 1 and re.match(" [a-z0-9 ]{2,30} ".join(map(re.escape, [*ends[:-1], ends[-1][:-30]])), norm(was)):
                return Answer(options[0], "you", 0)
        if len(options) > 2 and re.search(r"\b(previously |ever )?worked in an? (fully )?(remote|hybrid)\b", full, re.I) and self.facts.saved.get(norm(label)) is None:
            idx = next((i for w in ("remote", "hybrid", "") for i, o in enumerate(options) if re.match(rf"\W*yes\b.*{w}", o, re.I)), None)
            if idx is not None:
                return Answer(options[idx], "standard", idx)
        if options and self.facts.saved.get(norm(label)) is None and lives_near(full, self.facts.place()):
            yes = [i for i, o in enumerate(options) if norm(o) == "yes"]
            if len(yes) == 1:
                return Answer(options[yes[0]], "facts", yes[0])
        if options and self.facts.saved.get(norm(label)) is None and (us := lives_in_us(full, self.facts.place())):
            hit = [i for i, o in enumerate(options) if norm(o) == us]
            if len(hit) == 1:
                return Answer(options[hit[0]], "facts", hit[0])
        if options and self.facts.saved.get(norm(label)) is None and lives_elsewhere(full, self.facts.place()) and {"yes", "no"} == {norm(o) for o in options}:
            no = [norm(o) for o in options].index("no")
            return Answer(options[no], "facts", no)
        if len(options) > 1 and re.search(r"\blocations?\b.{0,30}\b(like|want|wish) to apply\b", full, re.I) and (at := apply_where(options, self.facts.place())) is not None:
            return Answer(options[at], "facts", at)
        if not options and kind == "text" and self.facts.saved.get(norm(label)) is None and re.match(r"\W*(expected |anticipated )?graduation (date|year)\b", label, re.I) \
                and (year := str((self.facts.data.get("profile") or {}).get("schoolEnd") or "")):
            return Answer(year, "facts")             # only the year is known; a box for text takes it
        if kind == "text" and self.facts.saved.get(norm(label)) is None:
            digits = re.sub(r"\D", "", str((self.facts.data.get("profile") or {}).get("phone") or ""))[-10:]
            if len(digits) == 10 and re.search(r"\barea code\b", label, re.I):
                return Answer(digits[:3], "facts")
            if len(digits) == 10 and f.get("national"):  # the country code has a box of its own
                return Answer(digits, "facts")
            if len(digits) == 10 and f.get("split"):     # the area code has a box of its own
                return Answer(digits[3:], "facts")
            if f.get("day") and re.match(r"\W*today.?s date\b", label, re.I):
                return Answer(datetime.now().strftime("%m/%d/%Y"), "standard")
        if cat == "relatives" and kind in ("text", "textarea") and self.facts.saved.get(norm(label)) is None \
                and re.search(r"\bif (you have )?(no|none|not)\b.{0,60}\b(write|type|enter|put)\b.{0,5}\bn/?a\b", full, re.I):
            return Answer("N/A", "standard")
        if own_words(f) and self.only_user(f):
            return Ask("the employer wants this written by you, without AI", "agreement")
        if self.facts.saved.get(norm(label)) is None and not self.facts.qa(label) and options and (said := self._routine(f, full, options)) is not None:
            return Answer(options[said], "standard", said)
        if f.get("before") and re.match(r"\W*no\b", f["before"], re.I) and IF_YES_RE.search(full) and kind in ("text", "textarea"):
            return Answer("N/A", "standard")         # it only asks for more when the question before it was answered with Yes
        if kind in ("text", "textarea") and re.search(r"\bgovernment official mentioned above\b", full, re.I) \
                and any("government official" in q and norm(a) == "no" for q, a in self.facts.saved.items()):
            return Answer("N/A", "standard")         # there is none
        means = applying_means(full) if self.facts.data.get("accept_agreements") is True and self.facts.saved.get(norm(label)) is None else None
        if means and options and (kind != "checkbox" or len(options) == 1):
            idx = pick_option(options, "No") if means == "no" else 0 if kind == "checkbox" else accept_choice(options)
            if idx is not None:
                return Answer(options[idx], "facts", idx)
        if f.get("terms"):                           # one box under a text: a yes to text messages covers only text messages
            only_sms = f["terms"] <= 600 and classify(full) == "sms" and not OTHER_TERMS_RE.search(full)
            if only_sms and (self.facts.get("sms_consent") or "").lower() == "yes" and len(options) == 1:
                return Answer(options[0], "facts", 0)
            if cat != "agreement" and self.facts.saved.get(norm(label)) is None:
                return Ask(f"these terms: {full[:300]}", "terms")
        if cat not in BACKBONE and kind in ("radio", "checkbox") and len(options) > 1 and any(
                re.search(r"\bI (do not )?have a disability\b", o, re.I) for o in options):
            cat = "disability"                       # "Please check one of the boxes below"
        if cat == "unknown" and re.search(r"\bself.?id", full, re.I) and any(norm(o) in ("man", "male") for o in options):
            cat = "gender"
        if cat == "unknown" and kind in ("radio", "checkbox") and len(options) == 1 and re.match(r"\W*I (have read|understand|acknowledge|agree)\b", options[0], re.I) \
                and not re.search(r"\b(not|don.?t|decline|refuse|opt.?out|waive\w*)\b", full + " " + options[0], re.I) and not ai_use_statement(full + " " + options[0]):
            cat = "agreement"
        if kind == "file":
            return Ask("file upload the bot did not fill", "file")
        if not options and kind in ("text", "textarea") and self.facts.saved.get(norm(label)) is None and signs_by_name(label, full):
            name = self.facts.profile("identity", label if re.search(r"\b(first|given|last|family) name\b", label, re.I) else "full name")
            return Answer(name, "facts") if name else Ask("a signature, and the person's name is not in the facts", "signature")
        if STORY_RE.search(full) and norm(label) not in self.facts.saved and not self.facts.qa(label) and kind in ("text", "textarea"):
            return Ask("asks for a true story", "story")         # Apply Assist writes it from the resume
        if self.only_user(f):
            return Ask("about AI in this application or interview: only you can answer. The agent and the bot use AI to fill forms, "
                       "so skip this job if the statement would not be true", "ai_use")
        if IN_USA_RE.search(full) and options and self.facts.saved.get(norm(label)) is None and self.facts.place().get("country") == "United States":
            idx = pick_option(options, "Yes")
            if idx is not None:
                return Answer(options[idx], "facts", idx)
        own = self.facts.saved.get(norm(label))
        usa = self.facts.place().get("country") == "United States" and re.match(r"(us|u s|american|united states) citizen", norm(self.facts.get("citizenship") or ""))
        if own is None and usa and EMBARGO_RE.search(full) and kind in ("radio", "select", "combobox"):
            idx = pick_option(options, "No") if options else None
            if idx is not None or not options:
                return Answer(options[idx] if options else "No", "facts", idx)
        if own is None and options and kind != "checkbox" and HIGHEST_RE.search(full) and (top := self.facts.qa("highest degree")):
            idx = degree_choice(options, top)
            if idx is not None:
                return Answer(options[idx], "facts", idx)
        if own is None and usa and CITIZEN_OF_RE.search(full) and kind in ("text", "select", "combobox"):
            idx = next((i for i, o in enumerate(options) if re.match(r"(the )?(united states( of america)?|usa?|u s a?)( \d+)?$", norm(o))), None)
            return Answer(options[idx] if options else "United States", "facts", idx) if idx is not None or not options \
                else Ask("no option fits 'United States'", "authorization", "United States")
        if own is None and usa and WORK_COUNTRIES_RE.search(full) and kind in ("text", "textarea"):
            return Answer("United States", "facts")
        if cat == "location" and not options and self.facts.saved.get(norm(label)) is None and re.search(r"example\W+[A-Z][a-z. ]+, [A-Z]{2}\b", full, re.I) \
                and (at := self.facts.place()).get("abbr"):
            return Answer(f"{at['city']}, {at['abbr']}", "facts")      # Example: "Chicago, IL"
        if re.search(r"\bpreferred (contact method|method of (contact|communication))\b|^\W*how (should|can|may) we (communicate with|contact|reach) you\b", label, re.I) and self.facts.saved.get(norm(label)) is None:
            idx = pick_option(options, "Email") if options else None
            if idx is not None or not options:
                return Answer(options[idx] if options else "Email", "standard", idx)
        yes_no = [i for i, o in enumerate(options) if norm(o) in YES], [i for i, o in enumerate(options) if norm(o) in NO]
        if own is None and kind != "checkbox" and len(yes_no[0]) == len(yes_no[1]) == 1:
            told = norm(self.facts.qa(label) or "")
            here = next((w for w in norm(company).split() if len(w) > 3), "")
            if here and re.match(r"\W*(have you (ever |previously )?(worked|been employed)|are you (currently |presently )?(working|employed))\b", full, re.I) \
                    and re.search(rf"\b(for|at|by|with) (the |an? )?{re.escape(here)}\b", norm(full)):
                cat = "applied_before"
            elif cat in ("unknown", "years", "open", "history") and told not in YES | NO and skill_question(full):
                return Answer(options[yes_no[0][0]], "standard", yes_no[0][0])
        many = kind == "checkbox" and len(options) > 1
        value = self.facts.saved.get(norm(label))
        if many:                                     # the user ticked several boxes on the card
            said = [norm(x) for x in (value if value is not None else self.facts.qa(label) or "").split("|") if norm(x)]
            ticks = [i for i, o in enumerate(options) if norm(o) in said]
            if ticks and len(ticks) == len(said):
                return Answer(" | ".join(options[i] for i in ticks), "you" if value is not None else "facts", ticks[0], ticks)
            if len(said) > 1:
                return Ask("the saved choices are not all offered here", cat)
            ticks = language_choice(label, options, str((self.facts.data.get("profile") or {}).get("languages") or ""))
            if value is None and ticks:
                return Answer(" | ".join(options[i] for i in ticks), "facts", ticks[0], ticks)
        if value is None and f.get("section") == "education" and (when := re.match(r"\W*(start|end) (date )?year\b", label, re.I)):
            year = (self.facts.data.get("profile") or {}).get("schoolStart" if when.group(1).lower() == "start" else "schoolEnd")
            return Answer(str(year), "facts") if year else Ask("the years at this school are not in the person's facts", "education")
        source = "you" if value is not None else "facts"
        if value is not None:                       # the user picked this very option for this very question
            same = [i for i, o in enumerate(options) if norm(o) == norm(value)]
            if same:
                return Answer(options[same[0]], source, same[0])
        else:
            value = self.facts.qa(label)
        if value is None and REFERRED_RE.search(label) and re.search(r"job board", self.facts.get("how_heard") or "", re.I):
            value = "No"                             # found on a job board: nobody referred the person
        if value is None and WORK_PLACE_RE.search(label) and norm(self.facts.get("work_arrangement") or "") == "remote" and fully_remote(jd_text):
            value = "Yes"
        if value is None and re.search(r"\bphone (device )?type\b", label, re.I):
            idx = pick_option(options, "Mobile")
            return Answer(options[idx], "standard", idx) if idx is not None else Ask("which kind of phone", cat)
        if value is None and re.search(r"\b(visa|immigration|citizenship) status\b", label, re.I) and not re.search(
                r"sponsor|require|^\W*(do|will|are|is|have)\b", label, re.I):
            value = self.facts.get("citizenship")    # "What is your current visa status?" wants a status, not a yes / no
            if value is None:
                return Ask("visa / citizenship status not in the person's facts", "authorization")
        if value is None and f.get("near"):
            said, what = self.entry(f), re.sub(r"^.*?:\W*", "", label)
            if said is None:
                return Ask("the resume does not say when (MM/DD/YYYY)" if kind == "date" else "not clear from the resume", "date" if kind == "date" else cat)
            if not options or kind == "date":
                return Answer(said, "facts")
            idx = degree_choice(options, said) if re.match(r"degree", what, re.I) else pick_option(options, said)
            return Answer(options[idx], "facts", idx) if idx is not None else Ask(f"no option fits {said!r}", cat, said)
        if value is None and kind == "date":
            if cat == "start_date" or re.fullmatch(r"\W*(today s |current |signature )?date\W*", norm(label)):
                return Answer(datetime.now().strftime("%m/%d/%Y"), "standard")
            return Ask("which date (MM/DD/YYYY)", "date")
        if value is None and cat == "adult" and self.facts.get("adult") is None:      # follows from a long career
            years = self.facts.qa("total years of experience") or str((self.facts.data.get("profile") or {}).get("years") or "")
            if (n := re.search(r"\d+", years)) and int(n[0]) >= 8:
                value = "Yes"
        if value is None and cat == "sponsorship" and ((both := bool(BOTH_RE.search(label))) or WITHOUT_RE.search(label)) \
                and not re.search(r"\b(unable|cannot|can.?t|not (able|authori[sz]ed|eligible|permitted|allowed))\b", label, re.I):
            may, needs = norm(self.facts.get("work_authorized") or ""), norm(self.facts.get("sponsorship") or "")
            if both or may not in ("yes", "no") or needs not in ("yes", "no"):
                return Ask("work authorization and sponsorship in one question", "sponsorship")
            value = "Yes" if may == "yes" and needs == "no" else "No"
        if value is None and cat in BACKBONE:
            value = self.facts.years(label) if cat == "years" else self.facts.get(cat)
            if cat == "authorization" and value is None:
                value = self.facts.get("work_authorized")
            if cat == "agreement":                  # the person's standing decision, else it is asked
                value = None
                if self.facts.data.get("accept_agreements") is True:
                    if kind == "checkbox" and len(options) == 1:
                        return Answer(options[0], "facts", 0)
                    idx = 0 if len(options) == 1 and re.match(r"\W*I have read and (understand|agree|accept)\b", options[0], re.I) else accept_choice(options)
                    if idx is not None:
                        return Answer(options[idx], "facts", idx)
                    if not options:
                        return Ask("asks you to sign by typing", cat)
            if value is None:
                value = self.facts.profile(cat, label)
            if value == "N/A" and f.get("inputType") == "url":
                value = None
        if value is None and cat == "applied_before":
            was = norm(str((self.facts.data.get("profile") or {}).get("employer") or ""))
            if any((w := norm(str(j.get("company") or ""))) and re.search(rf"\b{re.escape(w.split()[0])}\b", norm(label))
                   for j in (self.facts.data.get("profile") or {}).get("jobs") or []):
                return Ask("the resume names this employer", cat)
            here = next((w for w in norm(company).split() if len(w) > 3), "")
            now = re.match(r"\W*are you (a |an )?(current|existing)\b", label, re.I)
            if now and (not was or any(re.search(rf"\b{re.escape(w)}\b", norm(label)) for w in was.split() if len(w) > 3)):
                return Ask("whether the person works there now", cat)
            if here and re.search(rf"\b{re.escape(here)}\b", was):
                return Ask("the person's profile names this employer", cat)
        if value is None and cat not in BACKBONE:
            value, source = self.standard(cat, label, jd_text), "standard"
        if value is None and cat in BACKBONE:
            what = "EEO / self-ID" if cat in EEO else cat
            return Ask(f"{what} answer not in the person's facts", cat)
        if value is not None:
            if options and cat == "identity" and norm(value) == norm(self.facts.place().get("state") or "") and self.facts.place()["abbr"] in options:
                value = self.facts.place()["abbr"]      # a list of two-letter states
            if cat == "race" and options and not any(re.search(r"\b(white|black|asian|pacific|two or more)\b", o, re.I) for o in options) and all(re.search(r"hispanic|latin[oax]", o, re.I) or PLACEHOLDER_RE.match(o) or DECLINE_RE.search(o) for o in options):
                cat, value = "hispanic", self.facts.get("hispanic") or ""      # "Please identify your ethnicity": only this one is meant
                if not value:
                    return Ask("EEO / self-ID answer not in the person's facts", cat)
            if options:
                idx = (relocate_choice(options, value) if cat == "relocate"
                       else location_choice(options, self.facts.place()) if cat == "location" and source != "you"
                       else clear_choice(options, value) if source == "you"
                       else pick_option(options, f"Other {value}") if cat == "how_heard" and norm(f"Other {value}") in map(norm, options)
                       else self._heard(options, value) if cat == "how_heard" else pick_option(options, value))
                if idx is None and cat == "education" and re.search(r"\bdegree\b", label, re.I):
                    idx = degree_choice(options, value)
                if idx is None and cat == "salary":
                    idx = range_choice(options, value)
                if idx is None and cat == "veteran" and norm(value) == "i am not a protected veteran" and re.match(
                        r"\W*are you a protected veteran\b", label, re.I):
                    idx = pick_option(options, "No")
                if idx is None and cat == "veteran" and norm(value) == "i am not a protected veteran":
                    idx = next((i for i, o in enumerate(options) if re.match(r"\W*(i am neither\b.*\bveteran|(i am |i'm )?not a (u\.?s\.? |military )?veteran\b)", o, re.I)), None)
                if idx is None and cat == "start_date" and value == "Immediately":
                    idx = next((i for i, o in enumerate(options) if re.search(r"\b(immediate|now|asap|none|no notice|less than|0|1 ?(-|to|–) ?2 weeks|(1|2|one|two) weeks?)\b", o, re.I)), None)
                if idx is None and cat == "hispanic" and norm(value) == "no":
                    idx = next((i for i, o in enumerate(options) if re.match(r"\W*(no\b|not |i am not )", o, re.I) and not DECLINE_RE.search(o)), None)
                if idx is None and cat == "disability" and re.match(r"no\b", norm(value)):
                    no = [i for i, o in enumerate(options) if re.match(r"\W*no\b", o, re.I) and not DECLINE_RE.search(o)]
                    idx = no[0] if len(no) == 1 else None
                if idx is None and cat == "location" and re.search(r"\bmetro(politan)?\b", label, re.I):
                    idx = next((i for i, o in enumerate(options) if norm(o) == norm(self.facts.place().get("city") or "-")), None)
                if idx is None and cat == "gender":
                    idx = pick_option(options, {"male": "Man", "female": "Woman"}.get(norm(value), ""))
                if idx is None and value == "N/A" and re.match(r"\W*do you have\b.*\b(portfolio|website|work samples)", label, re.I):
                    idx = pick_option(options, "No")
                if idx is None:
                    return Ask(f"no option fits {value!r}", cat, value)
                return Answer(options[idx], source, idx)
            if kind == "checkbox":
                return Ask("checkbox without options", cat)
            return Answer(value, source)
        # Open questions: text / textarea only, grounded on the profile + JD.
        if kind in ("textarea", "text") and (cat == "open" or kind == "textarea") and self.llm is not None:
            text = self.llm.open_answer(question=label, company=company, title=title, jd=jd_text[:4000],
                                        profile=self.profile_summary)
            if text:
                return Answer(text.strip(), "llm")
        return Ask("unknown question", cat)
