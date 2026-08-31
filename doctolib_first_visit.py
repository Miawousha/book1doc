#!/usr/bin/env python3
"""
doctolib_first_visit.py — show the slots a *new patient* can actually book.

Doctolib's search page advertises a practitioner's next availability for whatever
visit motive its ranking happened to match ("matchedVisitMotive"). For specialists
that motive is very often a follow-up or a technical exam (EMG, ENMG, ...), which a
brand-new patient is not allowed to book. You only discover this after picking the
practitioner, answering "je n'ai jamais consulté", choosing "première visite" and
landing on "aucun créneau disponible".

This tool replays the same public endpoints the website itself calls, applies the
same new-patient / insurance / age filtering rules the booking funnel applies
client-side, and prints the slots that survive.

Usage
    ./doctolib_first_visit.py "https://www.doctolib.fr/search?keyword=neurologue&location=grenoble-..."
    ./doctolib_first_visit.py <url> --sector public --age 34 --horizon 180 --json out.json

Public, unauthenticated endpoints used (no login, no cookies):
    GET  /search?...                                           -> window.place / window.speciality (SSR)
    POST /patient-health-search/api/v1/hcp/search?page=N       -> practitioners + matchedVisitMotive
    GET  /online_booking/api/slot_selection_funnel/v1/info.json?profile_slug=...
                                                               -> visit_motives + agendas + restrictions
    GET  /availabilities.json?visit_motive_ids=&agenda_ids=&...-> real slots (15-day window + next_slot)
"""

from __future__ import annotations

import argparse
import json
import re
import ssl
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

BASE = "https://www.doctolib.fr"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")

# availabilities.json silently returns an empty payload when limit > 15.
MAX_WINDOW_DAYS = 15

try:                                   # keep the tool dependency-free but TLS-correct
    import certifi
    _SSL = ssl.create_default_context(cafile=certifi.where())
except Exception:                      # pragma: no cover
    _SSL = ssl.create_default_context()


# --------------------------------------------------------------------------- http

class Http:
    def __init__(self, delay: float = 0.15, retries: int = 3):
        self.delay, self.retries = delay, retries

    def _open(self, req: urllib.request.Request) -> bytes:
        last = None
        for attempt in range(self.retries):
            try:
                time.sleep(self.delay)
                with urllib.request.urlopen(req, timeout=30, context=_SSL) as r:
                    return r.read()
            except urllib.error.HTTPError as e:
                if e.code in (400, 404, 410, 422):        # deterministic, don't retry
                    return e.read()
                last = e
            except Exception as e:                        # network hiccup / timeout
                last = e
            time.sleep(1.5 * (attempt + 1))
        raise RuntimeError(f"request failed after {self.retries} tries: {last}")

    def get(self, url: str, accept: str = "application/json") -> bytes:
        return self._open(urllib.request.Request(
            url, headers={"User-Agent": UA, "Accept": accept,
                          "Accept-Language": "fr-FR,fr;q=0.9"}))

    def get_json(self, url: str):
        raw = self.get(url)
        try:
            return json.loads(raw) if raw.strip() else None
        except json.JSONDecodeError:
            return None

    def post_json(self, url: str, body: dict, headers: dict | None = None):
        h = {"User-Agent": UA, "Content-Type": "application/json",
             "Accept": "application/json", "Accept-Language": "fr-FR,fr;q=0.9"}
        h.update(headers or {})
        raw = self._open(urllib.request.Request(
            url, data=json.dumps(body).encode(), headers=h, method="POST"))
        try:
            return json.loads(raw) if raw.strip() else None
        except json.JSONDecodeError:
            return None


# ------------------------------------------------------- booking-funnel rule port
#
# Ported 1:1 from Doctolib's own bundle (rspack chunk 3286, modules 516003 /
# 300719 / 661437). Names below map to the minified originals.

def _agendas_allowed_by_insurance(sector, agenda_ids, configurations,
                                  insurance_null_config_enabled=False):
    """module 300719 `o` — filter agendas by the motive's insurance configuration."""
    if configurations is None:
        return list(agenda_ids)

    known = set(agenda_ids)
    cfg: dict = {}
    for c in configurations:
        aid = "default_config" if c.get("agenda_id") is None else c["agenda_id"]
        ins = "null" if c.get("insurance") is None else c["insurance"]
        if aid == "default_config" or aid in known:
            cfg.setdefault(aid, {}).setdefault(
                ins, {"online_booking_status": c.get("online_booking_status"),
                      "disabled": c.get("disabled")})

    default = cfg.get("default_config")
    if default:
        for aid, per_ins in cfg.items():
            if not aid:
                continue
            for key in ("private", "public"):
                if per_ins.get(key) and default.get(key):
                    for f in ("online_booking_status", "disabled"):
                        if per_ins[key].get(f) is None:
                            per_ins[key][f] = default[key].get(f)
    for aid in agenda_ids:
        cfg.setdefault(aid, default)

    def enabled(entry):
        return bool(entry) and entry.get("disabled") is not True \
            and entry.get("online_booking_status") != "disabled"

    out = []
    for aid in agenda_ids:
        entry = (cfg.get(aid) or {})
        if entry.get(sector) and enabled(entry[sector]):
            out.append(aid); continue
        d = (default or {})
        if d.get(sector) and enabled(d[sector]):
            out.append(aid); continue
        if insurance_null_config_enabled:
            e = entry.get("null") or d.get("null")
            if enabled(e):
                out.append(aid); continue
        elif sector == "private" and enabled(entry.get("null")):
            out.append(aid)
    return out


def _drop_restricted(motive, agenda_ids, sector):
    """module 516003 `y` — remove agendas a new patient may not book."""
    r = next((x for x in (motive.get("new_patient_restrictions") or [])
              if x.get("insurance_sector") == sector), None)
    if not r:
        return list(agenda_ids)
    blocked = set(r.get("agenda_ids") or [])
    return [a for a in agenda_ids if a not in blocked]


def _bookable_for_sector(motive, sector, agenda_ids, ins_null=False):
    """module 516003 `A`."""
    allowed = _agendas_allowed_by_insurance(sector, agenda_ids,
                                            motive.get("configurations"), ins_null)
    allowed = _drop_restricted(motive, allowed, "all")
    return len(_drop_restricted(motive, allowed, sector)) > 0


def bookable_by_new_patient(motive, sector, agenda_ids, ins_null=False) -> bool:
    """
    module 516003 `I` — the exact predicate behind "je n'ai jamais consulté".
    True when a brand-new patient is allowed to book this motive on >=1 agenda.
    """
    if not agenda_ids:
        return False
    if motive.get("new_patient_restrictions") is None:
        return True
    if not sector:
        cfgs = motive.get("configurations")
        if cfgs and any(c.get("insurance") is not None for c in cfgs):
            return (_bookable_for_sector(motive, "public", agenda_ids, ins_null)
                    or _bookable_for_sector(motive, "private", agenda_ids, ins_null))
        return len(_drop_restricted(motive, agenda_ids, "all")) > 0
    return _bookable_for_sector(motive, sector, agenda_ids, ins_null)


def _age_predicates(motive, sector):
    """module 661437 `v6`."""
    return [r for r in (motive.get("age_referral_restrictions") or [])
            if "age" in r and r.get("insurance_sector") in (sector, "all")]


def age_allows(motive, agenda_id, sector, age_months) -> bool:
    """modules 661437 `gi` + 91582 `H`. Unknown age => not filtered out."""
    if age_months is None:
        return True
    ages = [r["age"] for r in _age_predicates(motive, sector)
            if agenda_id in (r.get("agenda_ids") or [])]
    if not ages:
        return True
    mixed = (any(a["unit"] == "years" for a in ages)
             and any(a["unit"] == "months" and a["operator"] == "lt" for a in ages))
    for a in ages:
        bound = a["age"] * (1 if a["unit"] == "months" else 12)
        if a["operator"] == "gt":
            if not age_months <= bound:
                return False
        elif a["operator"] == "lt":
            eff = age_months + 11 if (mixed and age_months % 12 == 0) else age_months
            if not eff >= bound:
                return False
    return True


def requires_referral(motive, sector) -> bool:
    """age_referral_restrictions entries without an `age` key are referral gates."""
    return any("age" not in r and r.get("insurance_sector") in (sector, "all")
               for r in (motive.get("age_referral_restrictions") or []))


# ------------------------------------------------------------ motive classifier
#
# Practices almost never name a motive "première consultation". A urologist lists
# symptoms ("Hématurie", "Adénome de prostate"); a neurologist lists technical acts
# ("Électromyogramme"). So classification LABELS and RANKS — it never hides:
# new_patient_restrictions alone decides who may book. Mirrors the web app exactly.

def _norm(s: str) -> str:
    s = unicodedata.normalize("NFD", s or "").encode("ascii", "ignore").decode()
    return re.sub(r"\s+", " ", s.lower().replace("’", "'")).strip()


# "second avis" first, or the follow-up rule below swallows it
RE_SECOND_OPINION = re.compile(
    r"\b(second|deuxieme|2e(me)?)\s+avis|avis\s+(complementaire|specialise)")

RE_FOLLOW = re.compile(
    r"\bsuivi\b|deja\s+(consulte|connu|venu|vu|suivi)|patient(e)?s?\s+(deja|connu|suivi)"
    r"|\bcontrole\b|post[\s-]?op|postoperatoire|\bresultats?\b|renouvellement"
    r"|\b(2e|2eme|deuxieme|second|seconde|3eme|troisieme)\s+(consultation|rdv|rendez|visite|seance)"
    r"|reevaluation|\brevision\b|\bre-?consultation\b")

RE_FIRST = re.compile(
    r"\b(premiere|1ere|1re)\s+(consultation|visite|rendez|rdv|seance|cs)"
    r"|\b(premier|1er)\s+(rendez|rdv|contact|bilan)"
    r"|primo[\s-]?consult|nouveau(x)?\s+patient|nouvelle(s)?\s+patiente(s)?"
    r"|jamais\s+(consulte|venu|vu)|bilan\s+initial|consultation\s+initiale")

RE_PEDI_FIRST = re.compile(
    r"\bvisite\s+(du|des|de)\s+(premier|1er|15|neuf|9|24|deux)\b|\bvisite\s+obligatoire")

# technical act — French medical morphology is highly regular
RE_EXAM = re.compile(
    r"\w+(scopie|graphie|gramme|metrie|metries)\b"
    r"|\b(echo|echographie|echodoppler|doppler|irm|scanner|tdm|radiographie|radio)\b"
    r"|\b(e?eg|emg|enmg|ecg|holter|oct|mapa)\b"
    r"|\b(champ\s+visuel|fond\s+d'?oeil|acuite\s+visuelle|bilan\s+de\s+la\s+vue|bilan\s+orthoptique)\b"
    r"|\b(biopsie|ponction|frottis|prelevement|exploration|epreuve\s+d'?effort)\b"
    r"|\b(urodynamique|allergologique|test(s)?\s+(cutane|allergi|d'?effort))\b"
    r"|\bdepistage\b")

RE_PROC = re.compile(
    r"\b(chirurgie|chirurgical(e)?|operation|operatoire|intervention|bloc)\b"
    r"|\b(vasectomie|circoncision|ablation|exerese|infiltration|ligature)\b"
    r"|\b(laser|injection(s)?|botox|toxine|acide\s+hyaluronique|mesotherapie|peeling"
    r"|cryotherapie|lifting|blepharoplastie|greffe|implant(s)?|detatouage|epilation"
    r"|microneedling)\b")

RE_URGENT = re.compile(r"\burgen(ce|t|tes|ces)\b|\bsos\b|\bnon\s+programme")
RE_ADMIN = re.compile(r"\bcertificat|\bordonnance\b|\bdevis\b|\bdossier\b|\bcourrier\b")

RE_CONDITION = re.compile(
    r"\w{4,}(ite|ites|ome|omes|ose|oses|urie|uries|algie|algies|pathie|pathies|emie|emies|isme|ptose)\b"
    r"|\b(douleur|douleurs|gene|genes|trouble|troubles|probleme|problemes|symptome|symptomes"
    r"|pathologie|pathologies|affection|atteinte|crise|crises|episode"
    r"|masse|tumeur|kyste|cancer|lesion|nodule|polype|infection|inflammation|saignement|sang"
    r"|fuite|fuites|incontinence|difficulte|blocage|retention|elevation|anomalie|anomalies"
    r"|maladie|syndrome|deficit|perte|chute|fatigue|insomnie|migraine|vertige|acouphene"
    r"|calcul|calculs|lithiase|hernie|reflux|apnee|asthme|allergie|allergique|acne|verrue|verrues|phimosis|prolapsus|varice|varices|hemorroide|hemorroides|goitre|ulcere|plaie|plaies|brulure|brulures|fracture|entorse|luxation|cataracte|glaucome|myopie|presbytie|astigmatisme|strabisme|secheresse|rougeur|gonflement|grosseur|boule|saignement)\b")

RE_GENERIC = re.compile(r"^(consultation|cs|rdv|rendez[\s-]?vous|avis|teleconsultation)\b")

# Doctolib's cross-practice taxonomy (set on ~48% of motives)
REF_FIRST = {619, 342}
REF_FOLLOW = {620, 344}


def classify(motive) -> str:
    if motive.get("ref_visit_motive_id") in REF_FIRST:
        return "first"
    if motive.get("ref_visit_motive_id") in REF_FOLLOW:
        return "follow_up"
    n = _norm(motive.get("name", ""))
    if RE_SECOND_OPINION.search(n): return "second_opinion"
    if RE_FOLLOW.search(n):         return "follow_up"
    if RE_FIRST.search(n) or RE_PEDI_FIRST.search(n): return "first"
    if RE_EXAM.search(n):           return "exam"
    if RE_PROC.search(n):           return "procedure"
    if RE_URGENT.search(n):         return "urgent"
    if RE_ADMIN.search(n):          return "admin"
    if RE_CONDITION.search(n):      return "reason"
    if RE_GENERIC.search(n):        return "generic"
    return "unknown"


# A new patient can legitimately turn up for these. "unknown" is deliberately in
# the set: a classification miss must never hide a bookable slot.
FIRST_ELIGIBLE = {"first", "reason", "generic", "second_opinion", "unknown"}
NEEDS_REFERRAL = {"exam", "procedure"}

KIND_LABEL = {
    "first": "première consultation", "reason": "motif de consultation",
    "generic": "consultation", "second_opinion": "second avis",
    "exam": "examen technique", "procedure": "geste / intervention",
    "follow_up": "suivi", "urgent": "urgence", "admin": "administratif", "unknown": "",
}
KIND_RANK = {"first": 0, "reason": 1, "generic": 2, "second_opinion": 3, "unknown": 4,
             "exam": 5, "procedure": 6, "urgent": 7, "admin": 8, "follow_up": 9}


# ------------------------------------------------------------------- API wrappers

@dataclass
class Practitioner:
    name: str
    slug: str
    practice_id: int | None
    profile_id: int | None
    city: str
    address: str
    distance_m: float | None
    sector: str | None
    link: str
    telehealth: bool
    matched_motive: str | None            # what the search page ranked them on
    matched_allows_new: bool | None
    bookable_online: bool
    # filled by enrichment
    error: str | None = None
    options: list = field(default_factory=list)


def parse_search_url(http: Http, url: str):
    """
    The SSR search page carries everything we need as globals:
      window.place   -> the place object the search API expects verbatim
      window.keyword -> {id, slug, name, type}; id is the speciality_id when
                        type == "speciality", which lets us ignore the motives of
                        other specialities inside multi-speciality centres.
    """
    html = http.get(url, accept="text/html").decode("utf-8", "replace")

    def blob(var):
        m = re.search(r"window\.%s\s*=\s*(\{.*?\});" % var, html, re.S)
        if not m:
            return None
        try:
            return json.loads(m.group(1))
        except json.JSONDecodeError:
            return None

    place, kw = blob("place"), blob("keyword")
    q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
    slug = (kw or {}).get("slug") or (q.get("keyword") or [None])[0]
    if not slug:
        raise SystemExit("could not determine the search keyword from that URL")
    spec_id = (kw or {}).get("id") if (kw or {}).get("type") == "speciality" else None
    return slug, place, spec_id


def build_location(place, wide=False):
    """
    The site sends the whole `place` object (its viewport form is only used once
    the user pans the map). `wide=True` switches to the bare gpsPoint, which drops
    the administrative boundary and surfaces practitioners just outside the commune
    — in Grenoble that is 17 results instead of 10.
    """
    if not place:
        return None
    if wide and place.get("gpsPoint"):
        return {"gpsPoint": place["gpsPoint"]}
    return {"place": place}


def search(http: Http, keyword, location, filters=None, max_pages=5):
    rows, seen = [], set()
    for page in range(max_pages):
        body = {"keyword": keyword}
        if location:
            body["location"] = location
        if filters:
            body["filters"] = filters
        data = http.post_json(
            f"{BASE}/patient-health-search/api/v1/hcp/search?page={page}",
            body, {"X-Experience-search-care-service": "excluded"})
        if not data or not data.get("healthcareProviders"):
            break
        for h in data["healthcareProviders"]:
            if h["id"] in seen:
                continue
            seen.add(h["id"])
            mv, ob = h.get("matchedVisitMotive"), h.get("onlineBooking")
            link = h.get("link") or ""
            rows.append(Practitioner(
                name=" ".join(x for x in (h.get("title"), h.get("firstName"), h.get("name")) if x).strip(),
                slug=link.split("?")[0].rstrip("/").split("/")[-1],
                practice_id=(h.get("references") or {}).get("practiceId"),
                profile_id=(h.get("references") or {}).get("id"),
                city=(h.get("location") or {}).get("city", ""),
                address=(h.get("location") or {}).get("address", ""),
                distance_m=(h.get("location") or {}).get("distanceInMeters"),
                sector=h.get("regulationSector"),
                link=BASE + link,
                telehealth=bool(ob and ob.get("telehealth")),
                matched_motive=mv and mv.get("name"),
                matched_allows_new=mv and mv.get("allowNewPatients"),
                bookable_online="onlineBooking" in (h.get("services") or []),
            ))
        if len(rows) >= (data.get("total") or 0):
            break
    return rows


def funnel_info(http: Http, slug: str):
    d = http.get_json(f"{BASE}/online_booking/api/slot_selection_funnel/v1/"
                      f"info.json?profile_slug={urllib.parse.quote(slug)}&locale=fr")
    if not d:
        return None, "no response"
    if "errors" in d:
        return None, "; ".join(e.get("error_code", "?") for e in d["errors"])
    return d.get("data"), None


def availabilities(http: Http, motive_ids, agenda_ids, practice_ids, start: date,
                   sector=None, days=MAX_WINDOW_DAYS):
    p = {
        "start_date": start.isoformat(),
        "visit_motive_ids": "-".join(str(i) for i in motive_ids),
        "agenda_ids": "-".join(str(i) for i in agenda_ids),
        "practice_ids": "-".join(str(i) for i in practice_ids if i),
        "limit": min(days, MAX_WINDOW_DAYS),
        "destroy_temporary": "true",
    }
    if sector:
        p["insurance_sector"] = sector
    return http.get_json(f"{BASE}/availabilities.json?{urllib.parse.urlencode(p)}") or {}


def next_real_slots(http: Http, motive_ids, agenda_ids, practice_ids, sector,
                    horizon_days: int, today: date):
    """
    Two requests at most: a 15-day window, then one jump to `next_slot` if empty.
    Returns (slots, next_slot_iso, reason).
    """
    r = availabilities(http, motive_ids, agenda_ids, practice_ids, today, sector)
    slots = [s for d in r.get("availabilities") or [] for s in (d.get("slots") or [])]
    if slots:
        return slots, slots[0], None
    nxt = r.get("next_slot")
    if not nxt:
        return [], None, r.get("reason") or "no_availabilities"
    try:
        nd = datetime.fromisoformat(nxt).date()
    except ValueError:
        return [], nxt, None
    if (nd - today).days > horizon_days:
        return [], nxt, "beyond_horizon"
    r2 = availabilities(http, motive_ids, agenda_ids, practice_ids, nd, sector)
    slots = [s for d in r2.get("availabilities") or [] for s in (d.get("slots") or [])]
    return slots, nxt, None


# ------------------------------------------------------------------- enrichment

def enrich(http: Http, p: Practitioner, sector, age_months, horizon, today,
           speciality_id=None):
    if not p.bookable_online:
        p.error = "profil non réservable en ligne"
        return p
    data, err = funnel_info(http, p.slug)
    if err or not data:
        p.error = err or "funnel indisponible"
        return p

    agendas = [a for a in data.get("agendas") or []
               if not a.get("booking_disabled") and not a.get("booking_temporary_disabled")]
    ins_null = bool(data.get("insurance_null_config_enabled"))

    for m in data.get("visit_motives") or []:
        # multi-speciality centres expose every speciality's motives; keep ours
        if speciality_id and m.get("speciality_id") not in (None, speciality_id):
            continue
        # agendas that actually serve this motive, restricted to this practice
        serving = []
        for a in agendas:
            by_practice = a.get("visit_motive_ids_by_practice_id") or {}
            ids = by_practice.get(str(p.practice_id)) if p.practice_id else None
            if ids is None:
                ids = a.get("visit_motive_ids") or []
            if m["id"] in ids:
                serving.append(a)
        if not serving:
            continue

        ids = [a["id"] for a in serving]
        allows_new = bookable_by_new_patient(m, sector, ids, ins_null)

        # agendas a new patient may actually use
        usable = _drop_restricted(m, _agendas_allowed_by_insurance(
            sector or "public", ids, m.get("configurations"), ins_null), "all")
        if sector:
            usable = _drop_restricted(m, usable, sector)
        usable = [a for a in usable if age_allows(m, a, sector, age_months)]

        kind = classify(m)
        opt = {
            "motive_id": m["id"], "name": m.get("name"), "kind": kind,
            "ref_visit_motive_id": m.get("ref_visit_motive_id"),
            "telehealth": bool(m.get("telehealth")),
            "open_to_new_patients": allows_new,
            "requires_referral": requires_referral(m, sector),
            "age_blocked": bool(allows_new and ids and not usable and age_months is not None),
            "slots": [], "next_slot": None, "reason": None,
        }
        if allows_new and usable:
            practices = sorted({a.get("practice_id") for a in serving
                                if a["id"] in usable and a.get("practice_id")})
            opt["slots"], opt["next_slot"], opt["reason"] = next_real_slots(
                http, [m["id"]], usable, practices or [p.practice_id],
                sector, horizon, today)
        elif not allows_new:
            opt["reason"] = "réservé aux patients déjà suivis"
        p.options.append(opt)

    p.options.sort(key=lambda o: (KIND_RANK[o["kind"]], o["next_slot"] or "9999"))
    return p


# ------------------------------------------------------------------------ output

REASONS = {
    "no_availabilities": "aucune disponibilité en ligne",
    "not_opened_availability": "agenda pas encore ouvert",
    "beyond_horizon": "au-delà de l'horizon demandé",
}


def fmt_slot(iso):
    if not iso:
        return "—"
    try:
        d = datetime.fromisoformat(iso)
    except ValueError:
        return iso
    days = ["lun", "mar", "mer", "jeu", "ven", "sam", "dim"]
    return f"{days[d.weekday()]} {d.day:02d}/{d.month:02d}/{d.year} {d:%H:%M}"


def report(rows, sector, age_months, horizon, today):
    G, R, Y, B, DIM, X = "\033[32m", "\033[31m", "\033[33m", "\033[1m", "\033[2m", "\033[0m"
    if not sys.stdout.isatty():
        G = R = Y = B = DIM = X = ""

    bookable, blocked, misleading = [], [], []
    for p in rows:
        openable = [o for o in p.options if o["open_to_new_patients"] and o["slots"]]
        eligible = [o for o in openable if o["kind"] in FIRST_ELIGIBLE]
        if eligible:
            bookable.append((p, eligible))
        elif openable:
            misleading.append((p, openable))
        else:
            blocked.append(p)

    print(f"\n{B}Créneaux réellement ouverts à un nouveau patient{X}")
    print(f"{DIM}secteur={sector or 'non filtré'}  âge="
          f"{age_months//12 if age_months is not None else '—'}  horizon={horizon}j  "
          f"référence={today}{X}\n")

    print(f"{B}{G}✓ RÉSERVABLE DÈS MAINTENANT EN TANT QUE NOUVEAU PATIENT{X}  ({len(bookable)})")
    if not bookable:
        print(f"  {DIM}aucun{X}")
    for p, opts in sorted(bookable, key=lambda t: t[1][0]["next_slot"] or "9999"):
        km = f"{p.distance_m/1000:.1f} km" if p.distance_m else "—"
        print(f"  {B}{p.name}{X} — {p.city} ({km})")
        for o in opts[:6]:
            tag = KIND_LABEL.get(o["kind"]) or "motif non étiqueté"
            extra = "  ⚠ souvent sur ordonnance" if (
                o["requires_referral"] or o["kind"] in NEEDS_REFERRAL) else ""
            print(f"      {G}{fmt_slot(o['next_slot'])}{X}  «{o['name']}»"
                  f"  {DIM}[{tag}] (+{len(o['slots'])-1} autres){X}{extra}")
        if len(opts) > 6:
            print(f"      {DIM}+ {len(opts)-6} autres motifs ouverts{X}")
        print(f"      {DIM}{p.link}{X}")

    print(f"\n{B}{Y}⚠ RÉSERVABLE, MAIS UNIQUEMENT POUR UN ACTE TECHNIQUE{X}  ({len(misleading)})")
    if not misleading:
        print(f"  {DIM}aucun{X}")
    for p, opts in misleading:
        print(f"  {B}{p.name}{X} — {p.city}")
        print(f"      {DIM}la recherche Doctolib affiche : «{p.matched_motive}»{X}")
        for o in opts[:4]:
            print(f"      {Y}{fmt_slot(o['next_slot'])}{X}  «{o['name']}»  "
                  f"{DIM}[{KIND_LABEL.get(o['kind'], o['kind'])}]{X}")
        eligible = [o for o in p.options if o["kind"] in FIRST_ELIGIBLE]
        if not eligible:
            print(f"      {R}→ uniquement des actes techniques — ordonnance ou orientation requise{X}")
        else:
            for o in eligible[:3]:
                why = REASONS.get(o["reason"], o["reason"]) or (
                    "aucun créneau" if o["open_to_new_patients"] else "fermé aux nouveaux patients")
                print(f"      {R}→ «{o['name']}» : {why}{X}")
        print(f"      {DIM}{p.link}{X}")

    print(f"\n{B}{R}✗ RIEN D'OUVERT AUX NOUVEAUX PATIENTS{X}  ({len(blocked)})")
    for p in blocked:
        why = p.error or "aucun motif ouvert avec des créneaux"
        print(f"  {p.name} — {p.city}  {DIM}({why}){X}")

    print(f"\n{DIM}{len(rows)} praticiens analysés — {len(bookable)} avec un motif "
          f"que vous pouvez présenter vous-même.{X}\n")


# ------------------------------------------------------------------ html report

HTML_CSS = """
:root{--bg:#fff;--fg:#12212e;--mut:#5b6b7a;--line:#e3e9ef;--card:#f7f9fb;
      --ok:#0a7d4b;--okbg:#e8f6ee;--warn:#8a5a00;--warnbg:#fdf3e0;--bad:#a3243a;--badbg:#fdeef0;}
@media(prefers-color-scheme:dark){:root:not([data-theme=light]){
      --bg:#0e1620;--fg:#e6edf4;--mut:#9aabbb;--line:#25323f;--card:#151f2b;
      --ok:#5fd39b;--okbg:#10281f;--warn:#e0b062;--warnbg:#2a2113;--bad:#f28ea0;--badbg:#2b151a;}}
:root[data-theme=dark]{--bg:#0e1620;--fg:#e6edf4;--mut:#9aabbb;--line:#25323f;--card:#151f2b;
      --ok:#5fd39b;--okbg:#10281f;--warn:#e0b062;--warnbg:#2a2113;--bad:#f28ea0;--badbg:#2b151a;}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);
     font:15px/1.55 ui-sans-serif,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
.wrap{max-width:900px;margin:0 auto;padding:40px 22px 80px}
h1{font-size:26px;margin:0 0 6px;letter-spacing:-.02em}
.sub{color:var(--mut);font-size:13.5px;margin-bottom:30px}
h2{font-size:14px;text-transform:uppercase;letter-spacing:.07em;margin:34px 0 12px;
   padding-bottom:7px;border-bottom:1px solid var(--line)}
h2 .n{color:var(--mut);font-weight:400}
.card{border:1px solid var(--line);border-radius:9px;padding:13px 15px;margin-bottom:9px;background:var(--card)}
.card.ok{border-left:3px solid var(--ok)}
.card.warn{border-left:3px solid var(--warn)}
.card.bad{border-left:3px solid var(--bad);opacity:.85}
.who{font-weight:650}
.where{color:var(--mut);font-size:13px;font-weight:400}
.slot{display:flex;gap:9px;align-items:baseline;flex-wrap:wrap;margin-top:7px;font-size:13.5px}
.t{font-variant-numeric:tabular-nums;font-weight:650;padding:1px 7px;border-radius:5px;white-space:nowrap}
.t.ok{background:var(--okbg);color:var(--ok)}
.t.warn{background:var(--warnbg);color:var(--warn)}
.mot{flex:1;min-width:180px}
.more{color:var(--mut);font-size:12px}
.why{margin-top:7px;font-size:13px;color:var(--bad);background:var(--badbg);
     padding:5px 9px;border-radius:5px;display:inline-block}
.shown{margin-top:6px;font-size:12.5px;color:var(--mut)}
a{color:inherit;text-decoration:none;border-bottom:1px solid var(--line)}
a:hover{border-color:currentColor}
.foot{margin-top:44px;padding-top:16px;border-top:1px solid var(--line);color:var(--mut);font-size:12.5px}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.9em}
"""


def _esc(s):
    return (str(s).replace("&", "&amp;").replace("<", "&lt;")
            .replace(">", "&gt;").replace('"', "&quot;"))


def write_html(path, rows, keyword, where, sector, age_months, horizon, today):
    bookable, misleading, blocked = [], [], []
    for p in rows:
        openable = [o for o in p.options if o["open_to_new_patients"] and o["slots"]]
        eligible = [o for o in openable if o["kind"] in FIRST_ELIGIBLE]
        (bookable if eligible else (misleading if openable else blocked)).append(
            (p, eligible or openable))

    def km(p):
        return f" · {p.distance_m/1000:.1f} km" if p.distance_m else ""

    h = [f'<title>Créneaux réels — {_esc(keyword)} {_esc(where)}</title>',
         f"<style>{HTML_CSS}</style>", '<div class="wrap">',
         f"<h1>Première consultation : {_esc(keyword)} à {_esc(where)}</h1>",
         f'<div class="sub">{len(rows)} praticiens analysés · '
         f"<strong>{len(bookable)}</strong> réellement réservables par un nouveau patient · "
         f"secteur {_esc(sector or 'non filtré')} · horizon {horizon} j · "
         f"généré le {today.isoformat()}</div>"]

    h.append(f'<h2>✓ Réservable dès maintenant en tant que nouveau patient '
             f'<span class="n">({len(bookable)})</span></h2>')
    if not bookable:
        h.append('<div class="card bad">Aucun praticien de cette recherche ne peut être '
                 "réservé en première consultation.</div>")
    for p, opts in sorted(bookable, key=lambda t: t[1][0]["next_slot"] or "9999"):
        h.append(f'<div class="card ok"><div class="who">{_esc(p.name)}'
                 f'<span class="where"> — {_esc(p.city)}{km(p)}</span></div>')
        for o in opts:
            ref = " ⚠ souvent sur ordonnance" if (
                o["requires_referral"] or o["kind"] in NEEDS_REFERRAL) else ""
            more = f'<span class="more">+{len(o["slots"])-1} autres</span>' if len(o["slots"]) > 1 else ""
            h.append(f'<div class="slot"><span class="t ok">{_esc(fmt_slot(o["next_slot"]))}</span>'
                     f'<span class="mot">{_esc(o["name"])}{ref}</span>{more}</div>')
        h.append(f'<div class="shown"><a href="{_esc(p.link)}">réserver sur Doctolib →</a></div></div>')

    h.append(f'<h2>⚠ Réservable, mais uniquement pour un acte technique '
             f'<span class="n">({len(misleading)})</span></h2>')
    for p, opts in misleading:
        h.append(f'<div class="card warn"><div class="who">{_esc(p.name)}'
                 f'<span class="where"> — {_esc(p.city)}{km(p)}</span></div>')
        if p.matched_motive:
            h.append(f'<div class="shown">La recherche Doctolib le classe sur '
                     f"«&#8239;{_esc(p.matched_motive)}&#8239;»</div>")
        for o in opts[:3]:
            h.append(f'<div class="slot"><span class="t warn">{_esc(fmt_slot(o["next_slot"]))}</span>'
                     f'<span class="mot">{_esc(o["name"])}</span></div>')
        eligible = [o for o in p.options if o["kind"] in FIRST_ELIGIBLE]
        if not eligible:
            h.append('<div class="why">uniquement des actes techniques — '
                     "ordonnance ou orientation requise</div>")
        for o in eligible[:3]:
            why = REASONS.get(o["reason"], o["reason"]) or (
                "aucun créneau" if o["open_to_new_patients"] else "fermé aux nouveaux patients")
            h.append(f'<div class="why">«&#8239;{_esc(o["name"])}&#8239;» : {_esc(why)}</div>')
        h.append(f'<div class="shown"><a href="{_esc(p.link)}">voir le profil →</a></div></div>')

    h.append(f'<h2>✗ Rien d\'ouvert aux nouveaux patients '
             f'<span class="n">({len(blocked)})</span></h2>')
    for p, _ in blocked:
        h.append(f'<div class="card bad"><span class="who">{_esc(p.name)}</span>'
                 f'<span class="where"> — {_esc(p.city)} · '
                 f'{_esc(p.error or "aucun motif ouvert avec des créneaux")}</span></div>')

    h.append('<div class="foot">Données lues sur les endpoints publics de doctolib.fr '
             "au moment de la génération. Les créneaux bougent en permanence : "
             "vérifiez sur Doctolib avant de vous déplacer.</div></div>")
    with open(path, "w") as f:
        f.write("\n".join(h))


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("url", help="a doctolib.fr /search?... URL (copy it from your browser)")
    ap.add_argument("--sector", choices=["public", "private"], default=None,
                    help="insurance sector used by the booking funnel (default: unfiltered)")
    ap.add_argument("--age", type=float, default=None, help="patient age in years")
    ap.add_argument("--horizon", type=int, default=120, help="max days ahead to report")
    ap.add_argument("--all-specialities", action="store_true",
                    help="in multi-speciality centres, keep motives of every speciality")
    ap.add_argument("--wide", action="store_true",
                    help="search around the coordinates instead of inside the commune "
                         "(finds practitioners the normal Doctolib search hides)")
    ap.add_argument("--pages", type=int, default=5, help="search result pages to scan")
    ap.add_argument("--workers", type=int, default=4, help="parallel practitioner lookups")
    ap.add_argument("--delay", type=float, default=0.15, help="delay between requests (s)")
    ap.add_argument("--json", metavar="FILE", help="also write the raw result as JSON")
    ap.add_argument("--html", metavar="FILE", help="also write a shareable HTML report")
    ap.add_argument("--today", help="override today's date (YYYY-MM-DD), for testing")
    a = ap.parse_args()

    today = date.fromisoformat(a.today) if a.today else date.today()
    age_months = int(round(a.age * 12)) if a.age is not None else None
    http = Http(delay=a.delay)

    keyword, place, spec_id = parse_search_url(http, a.url)
    if a.all_specialities:
        spec_id = None
    where = (place or {}).get("name", "?")
    print(f"recherche : «{keyword}» à {where}", file=sys.stderr)

    rows = search(http, keyword, build_location(place, a.wide), max_pages=a.pages)
    print(f"{len(rows)} praticiens — analyse des motifs de consultation…", file=sys.stderr)

    with ThreadPoolExecutor(max_workers=a.workers) as ex:
        rows = list(ex.map(
            lambda p: enrich(http, p, a.sector, age_months, a.horizon, today, spec_id), rows))

    report(rows, a.sector, age_months, a.horizon, today)

    if a.html:
        write_html(a.html, rows, keyword, where, a.sector, age_months, a.horizon, today)
        print(f"rapport HTML écrit dans {a.html}", file=sys.stderr)

    if a.json:
        with open(a.json, "w") as f:
            json.dump([{**p.__dict__} for p in rows], f, ensure_ascii=False, indent=1)
        print(f"JSON écrit dans {a.json}", file=sys.stderr)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
