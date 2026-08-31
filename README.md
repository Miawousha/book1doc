# book1doc

Show the appointment slots a **new patient** can actually book on Doctolib.

*Not affiliated with Doctolib.*

Three front ends over the same findings:

| | what it is | run it with |
|---|---|---|
| **[`extension/`](extension/)** | **DoctoBook** — annotates the Doctolib results page in place | load unpacked, or `./build.sh` to package |
| **[`web/`](web/)** | a small web app — paste a search URL, results stream in | `node server.mjs`, or `npx wrangler deploy` for a public URL |
| **`doctolib_first_visit.py`** | a CLI for the same scan, with HTML/JSON export | `./doctolib_first_visit.py "<search url>"` |

**DoctoBook is the one to use.** Requests come from your own browser and session, so
there is no central server to rate-limit or block, and nothing is extracted anywhere —
see [extension/README.md](extension/README.md).

The web app needs a backend for one reason only: Doctolib sends no
`Access-Control-Allow-Origin` header, so a browser on any other origin cannot read its
responses. That backend is four validated routes and no state — see [web/README.md](web/README.md).

## The problem

Doctolib's search page ranks each practitioner on a `matchedVisitMotive` — whatever
visit motive its engine happened to match — and advertises *that* motive's next
availability. For specialists, the matched motive is very often a follow-up or a
technical exam (EMG, ENMG, EEG…), which a brand-new patient is not allowed to book.

You only discover this after four clicks: pick the practitioner → "Je n'ai jamais
consulté" → "Première visite" → **"La prise de rendez-vous en ligne n'est
malheureusement pas disponible pour ce rendez-vous."**

Measured on `neurologue / Grenoble` (2026-08-28): **10 practitioners listed, 8 shown
as having availability, 1 actually bookable for a first consultation.**

| Practitioner | Doctolib advertises | Reality for a new patient |
|---|---|---|
| Dr Uginet | *Première consultation de neurologie* | no online availability at all |
| Dr Job, Dr Gonthier, Dr Riggi | *Électro-neuromyogramme (ENMG)* | first consultation: none |
| Dr Duprat, Dr Duchêne, Dr Kholi | *Électromyogramme (EMG)* | first consultation: none |
| Dr Gleyze | *EMG du membre supérieur remplaçant* | publishes **no** first-consultation motive |
| **Dr Vergon** | *Électromyogramme (EMG)* | **31/08/2026 09:45** ✅ |

## Naming is not the signal

Practices rarely write *"première consultation"*. Urologists list symptoms
(`Hématurie / Sang dans les urines`), neurologists list acts (`Électromyogramme`).
So **`new_patient_restrictions` alone decides who may book**; the motive classifier
only labels, orders and warns, and anything it cannot place is shown rather than
hidden. Details and the measured effect are in [web/README.md](web/README.md).

## Usage (CLI)

```bash
./doctolib_first_visit.py "https://www.doctolib.fr/search?keyword=neurologue&location=grenoble-f60c6ddf-1a7b-4e83-80dc-6ef9a941d31a"
```

Copy any Doctolib search URL out of your browser and paste it. Useful flags:

| flag | effect |
|---|---|
| `--sector public\|private` | insurance sector, as the booking funnel asks |
| `--age 34` | apply the motive's age gates |
| `--horizon 400` | how many days ahead to look (Doctolib itself caps booking at ~6 months) |
| `--wide` | search around the coordinates instead of inside the commune — surfaces practitioners the normal search hides (Grenoble: 17 results instead of 10) |
| `--all-specialities` | in multi-speciality centres, keep every speciality's motives |
| `--html report.html` | self-contained shareable report |
| `--json out.json` | raw structured result |

Only dependency is `certifi` (already present in most Python installs); everything
else is standard library.

## How it works

Three public, unauthenticated endpoints — no login, no cookies, no scraping of
rendered HTML except for the two `window.*` globals on the search page.

| endpoint | gives |
|---|---|
| `GET /search?...` | `window.place` (the place object the search API wants verbatim) and `window.keyword` (`{id, slug}` — `id` is the `speciality_id`) |
| `POST /patient-health-search/api/v1/hcp/search?page=N` | practitioners + `matchedVisitMotive` (what the UI advertises) |
| `GET /online_booking/api/slot_selection_funnel/v1/info.json?profile_slug=…` | `visit_motives`, `agendas`, and the restriction rules |
| `GET /availabilities.json?visit_motive_ids=&agenda_ids=&practice_ids=&start_date=&limit=` | the real slots |

Search body:

```json
{"keyword":"neurologue",
 "location":{"place": <window.place>},
 "filters":{}}
```
with header `X-Experience-search-care-service: excluded`.

### The "je n'ai jamais consulté" rule

The new-patient gate is **client-side**. Every visit motive carries:

```json
"new_patient_restrictions":[{"insurance_sector":"all","agenda_ids":[1086044]}]
```

A motive is bookable by a new patient iff, after removing the agendas listed for
`"all"` **and** for the chosen insurance sector, at least one agenda remains.
`bookable_by_new_patient()` in this repo is a 1:1 port of Doctolib's own predicate
(minified module `516003`, exported as `gJ`), together with the insurance-configuration
filter (module `300719`) and the age predicates (module `661437`).

`age_referral_restrictions` entries carrying an `age` key are age gates
(`{"operator":"lt","age":15,"unit":"years"}` means *must be at least 15*);
entries without one mean a referral is required.

`ref_visit_motive_id` is a cross-practice taxonomy — `619` is
"Première consultation de neurologie" at every practice, `620` is the follow-up.
The tool uses it first and falls back to name matching.

### Slot lookup

`availabilities.json` silently returns an empty body when `limit > 15`, so it is
queried over a 15-day window; when that window is empty the response carries
`next_slot`, and one follow-up request starting at that date returns the real slots.
**Two requests maximum per motive**, no crawling.

An empty window with **no** `next_slot` and `reason: "no_availabilities"` is the
machine-readable form of the dead end the UI shows after four clicks.

## Verification

Both directions were checked against the live booking UI on 2026-08-28:

- **Dr Vergon** — the funnel greys out "Consultation de suivi de neurologie"
  (matching its `new_patient_restrictions`) and offers exactly one slot,
  *Lundi 31 août 2026 09:45*, identical to this tool's output.
- **Dr Uginet** — selecting "Première consultation de neurologie" as a new patient
  lands on *"Aucune disponibilité en ligne"*, matching `reason: "no_availabilities"`.

## Fair use

Read-only, and it books nothing. Requests are serialised with a delay
(`--delay`, default 150 ms) and capped at 4 workers; a full search costs roughly
two requests per practitioner per motive. Keep it that way — don't turn it into a
polling bot. Doctolib's terms prohibit automated data extraction, so this is for
personal appointment-hunting, not redistribution.
