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
"""
from __future__ import annotations

import re
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

DECLINE_RE = re.compile(r"declin|prefer not|don.?t wish|do not wish|choose not|not to (say|disclose|answer)|"
                        r"rather not|no answer|not specified|i don.?t know", re.I)
PLACEHOLDER_RE = re.compile(r"^\s*(select|choose|please select|--|—|-)\b.*$|^\s*$", re.I)

DEFAULT_SALARY_YEAR = 150_000
DEFAULT_SALARY_HOUR = 72
DEFAULT_SALARY_MONTH = 12_500

# (category, pattern) — first match wins; order matters (specific before generic).
CATEGORIES: list[tuple[str, re.Pattern]] = [(c, re.compile(p, re.I)) for c, p in [
    ("sms", r"\b(sms|text message|texts?)\b.*\b(consent|opt|receive|agree)|\bopt.?in\b.*\btext"),
    ("sponsorship", r"sponsor|h-?1b|visa status|immigration (support|sponsorship)"),
    ("authorization", r"authori[sz]ed to work|legally (able|eligible|permitted) to work|work authori[sz]ation|"
                      r"right to work|eligible to work|work permit|citizen"),
    ("clearance", r"clearance|polygraph|public trust"),
    ("hispanic", r"hispanic|latin[oax]"),
    ("race", r"\brace\b|ethnicity|ethnic"),
    ("gender", r"\bgender\b|\bsex\b|pronoun"),
    ("veteran", r"veteran|military|armed forces|protected vet"),
    ("disability", r"disabilit"),
    ("orientation", r"sexual orientation|lgbt|transgender"),
    ("applied_before", r"(previously|ever|before|past).{0,40}(appl|employ|work(ed)? (for|at|here))|"
                       r"(appl|employ|work(ed)?).{0,30}(before|previously|in the past)|former employee"),
    ("relatives", r"relative|family member|related to (any|an) (employee|someone)"),
    ("noncompete", r"non.?compete|non.?solicit|restrictive covenant"),
    ("client", r"(employed|work(ing)?) (by|for) (a |any )?(client|partner|customer|vendor)"),
    ("how_heard", r"how did you (hear|find|learn)|where did you (hear|find|see)|referral source|source of (this )?application"),
    ("start_date", r"start date|when can you start|available to start|earliest (start|availability)|notice period|availability"),
    ("salary", r"salary|compensation|pay (expectation|requirement)|desired (pay|rate|wage)|expected (pay|rate)|rate expectation"),
    ("years", r"\byears?\b.{0,30}(experience|exp\b)|how (many|long).{0,30}(experience|worked|used)"),
    ("identity", r"\b(first|last|full|middle|legal|preferred) name\b|e-?mail|phone|mobile|address|city|state|zip|postal|"
                 r"country|linkedin|github|portfolio|website|date of birth|\bdob\b|ssn|social security"),
    ("education", r"degree|university|college|school|gpa|graduat|major|field of study"),
    ("history", r"current (employer|company|title)|job title|employer|company name|supervisor|reason for leaving"),
    ("open", r"\bwhy\b|describe|tell us|explain|what (interests|excites|makes)|cover letter|summary|additional information|"
             r"anything else|motivat|share|elaborate"),
]]
BACKBONE = {"sponsorship", "authorization", "clearance", "hispanic", "race", "gender", "veteran", "disability",
            "orientation", "years", "identity", "education", "history"}
EEO = {"hispanic", "race", "gender", "veteran", "disability", "orientation"}

YES = {"yes", "y", "true", "i am", "i do", "i have", "agree", "i agree", "accept"}
NO = {"no", "n", "false", "i am not", "i do not", "i don't", "i have not", "none"}


@dataclass
class Answer:
    value: str                       # text to type, or the option label to pick
    source: str                      # facts | standard | llm
    option: int | None = None        # index into field.options for select / radio / checkbox / combobox


@dataclass
class Ask:
    reason: str
    category: str = "unknown"


@dataclass
class Facts:
    data: dict = field(default_factory=dict)

    @classmethod
    def load(cls, home: Path, person: str) -> "Facts":
        p = Path(home) / "people" / f"{person}.toml"
        if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,80}", person or ""):
            return cls()
        try:
            return cls(tomllib.loads(p.read_text(encoding="utf-8-sig")))
        except (FileNotFoundError, tomllib.TOMLDecodeError):
            return cls()

    def get(self, key: str) -> str | None:
        v = self.data.get(key)
        return None if v is None or str(v).strip() == "" else str(v)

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


def norm(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9+#$ ]", " ", (s or "").lower())).strip()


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


def salary_text(label: str, jd_text: str) -> str:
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
        return str(DEFAULT_SALARY_HOUR)
    if wants_month:
        return str(DEFAULT_SALARY_MONTH)
    return str(DEFAULT_SALARY_YEAR)


def pick_option(options: list[str], value: str, *, allow_any: bool = False) -> int | None:
    """Index of the option that means ``value``. Never a Decline-type option, never a placeholder."""
    cands = [(i, o) for i, o in enumerate(options or []) if not PLACEHOLDER_RE.match(o or "") and not DECLINE_RE.search(o or "")]
    if not cands:
        return None
    v = norm(value)
    if not v:
        return cands[0][0] if allow_any else None
    for i, o in cands:
        if norm(o) == v:
            return i
    yesno = "yes" if v in YES else "no" if v in NO else None
    if yesno:
        for i, o in cands:
            first = norm(o).split(" ")[0] if norm(o) else ""
            if first == yesno or norm(o) in (YES if yesno == "yes" else NO):
                return i
    starts = [i for i, o in cands if norm(o).startswith(v) or v.startswith(norm(o))]
    if len(starts) == 1:
        return starts[0]
    word = [i for i, o in cands if re.search(rf"\b{re.escape(v)}\b", norm(o))]
    if len(word) == 1:
        return word[0]
    if allow_any:
        return cands[0][0]
    return None


class Answerer:
    def __init__(self, facts: Facts, *, llm=None, profile_summary: str = ""):
        self.facts, self.llm, self.profile_summary = facts, llm, profile_summary

    def standard(self, cat: str, label: str, jd_text: str) -> str | None:
        if cat == "start_date":
            if re.search(r"notice", label, re.I):
                return "Immediately"
            return "Immediately"
        if cat == "salary":
            return salary_text(label, jd_text)
        if cat in ("applied_before", "relatives", "noncompete", "client"):
            return "No"
        if cat == "sms":
            return self.facts.get("sms_consent") or "No"
        if cat == "how_heard":
            return self.facts.get("how_heard") or "Job board"
        return None

    def decide(self, f: dict, *, jd_text: str = "", company: str = "", title: str = "") -> Answer | Ask:
        label = f.get("label") or ""
        kind = f.get("kind")
        options = f.get("options") or []
        cat = classify(label)
        if kind == "file":
            return Ask("file upload the bot did not fill", "file")
        value = self.facts.qa(label)
        source = "facts"
        if value is None and cat in BACKBONE:
            value = self.facts.years(label) if cat == "years" else self.facts.get(cat)
            if cat == "authorization" and value is None:
                value = self.facts.get("work_authorized")
        if value is None and cat not in BACKBONE:
            value, source = self.standard(cat, label, jd_text), "standard"
        if value is None and cat in BACKBONE:
            what = "EEO / self-ID" if cat in EEO else cat
            return Ask(f"{what} answer not in the person's facts", cat)
        if value is not None:
            if options:
                idx = pick_option(options, value, allow_any=(cat == "how_heard"))
                if idx is None:
                    return Ask(f"no option fits {value!r}", cat)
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
