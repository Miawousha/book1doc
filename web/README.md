# Créneaux réels

A small web app that shows the Doctolib slots a **new patient** can actually book.

Doctolib advertises each practitioner's next free slot for whichever visit motive its
ranking engine matched. For specialists that is usually a follow-up or a technical
exam a first-time patient is not allowed to book — you find out four clicks later, on
*"La prise de rendez-vous en ligne n'est malheureusement pas disponible."*

Paste a Doctolib search URL; the app replays the same public endpoints, applies the
same new-patient rules the booking funnel applies in your browser, and sorts every
practitioner into three buckets: **really bookable**, **advertised but not for you**,
and **nothing online**.

## Run it locally

No install, no build, no dependencies — Node 18+ only.

```bash
node server.mjs
```

Then open <http://127.0.0.1:8787>. `PORT` and `HOST` are honoured.

## Deploy your own

```bash
npx wrangler deploy
```

Free Cloudflare Workers tier is more than enough — the app is static plus a handful
of proxied requests per search, with no storage and no state.

**Please deploy your own rather than sharing one instance.** Every scan goes out
through the deployment's IP, so one popular public instance concentrates everyone's
traffic into a single address that Doctolib can rate-limit or block. Self-hosting also
keeps the legal posture simple: you are looking up appointments for yourself.

`npx wrangler dev` runs the Worker locally. Wrangler v4 needs Node 22+; on Node 18–20
use `npx wrangler@3 dev`.

## Why it needs a backend at all

Doctolib sends **no `Access-Control-Allow-Origin` header**, so a browser on any other
origin cannot read its responses — a purely static page is impossible. `src/api.mjs`
is the minimum same-origin shim that fixes that, and it is deliberately *not* an open
proxy: exactly four routes exist, and each validates its parameters.

| route | forwards to | notes |
|---|---|---|
| `GET /api/resolve?url=` | `GET /search?…` | Host must be `doctolib.fr` and the path must be `/search`. Returns only the two `window.*` globals the app needs, not the 1.5 MB page. |
| `POST /api/search?page=` | `POST /patient-health-search/api/v1/hcp/search` | Body is rebuilt field by field. |
| `GET /api/funnel?slug=` | `GET /online_booking/api/slot_selection_funnel/v1/info.json` | Slug must match `[a-z0-9-]{1,120}`. |
| `GET /api/availabilities?…` | `GET /availabilities.json` | ID lists must be `\d+(-\d+)*`, `limit` capped at 15, sector restricted to `public`/`private`. |

## Files

```
public/index.html   the whole app — UI, and the booking rules ported to JS
src/api.mjs         the four-route shim, shared by both runtimes
src/worker.js       Cloudflare Workers entry point
server.mjs          local Node runner, zero dependencies
wrangler.toml       Workers config
```

## Classifying motives — and why it never gates the answer

Practices almost never name a motive *"première consultation"*. A urologist lists
symptoms (`Hématurie / Sang dans les urines`, `Adénome de prostate`); a neurologist
lists technical acts (`Électromyogramme des membres supérieurs`); a paediatrician
writes `Visite du premier mois`. An earlier version keyed on the word *première* and
consequently reported bookable urologists as unavailable — a false negative.

So the two jobs are kept strictly apart:

- **Who may book** is decided by `new_patient_restrictions` alone. Mechanical, exact,
  no guessing.
- **What the motive is** is a classifier, used only to label, order, and warn.

A motive lands in one of ten classes, matched most-specific first:

| class | examples | new patient can present it? |
|---|---|---|
| `second_opinion` | *SECOND AVIS chirurgie robot* | yes |
| `follow_up` | *Consultation de suivi*, *patient déjà venu*, *post-opératoire* | no |
| `first` | *Première consultation*, *Nouveau patient*, *Visite du premier mois* | yes |
| `exam` | *Électromyogramme*, *Capillaroscopie*, *Mammographie*, *OCT* | technically, but needs a prescription |
| `procedure` | *Chirurgie*, *Injection de botox*, *Vasectomie*, *Laser* | technically, but needs a consult first |
| `urgent` / `admin` | *Urgence — 04 78 …*, *Devis esthétique* | flagged |
| `reason` | *Hématurie*, *Migraine*, *Adénome de prostate*, *Uvéites* | yes |
| `generic` | *Consultation d'ophtalmologie* | yes |
| `unknown` | *Canal carpien*, *Oeil rouge et douloureux* | **yes — see below** |

`second_opinion` is matched before `follow_up` on purpose: otherwise *"2ème avis"* is
swallowed by the *"2ème consultation"* rule and a legitimate new-patient motive
disappears.

The `exam` rule leans on French medical morphology, which is unusually regular —
`-scopie`, `-graphie`, `-gramme`, `-métrie` are almost always technical acts, just as
`-ite`, `-ome`, `-ose`, `-urie`, `-algie`, `-pathie` are almost always conditions. That
generalises far better than a word list, and it is why `Capillaroscopie` and
`Manométrie anorectale` are caught without ever having been seen.

**`unknown` counts as presentable.** This is the important design decision. A
classification miss must never hide a bookable slot, so anything the rules cannot
place is shown, not suppressed. Measured on a 1130-motive corpus (9 specialities,
Lyon), this cut practitioners wrongly reported as having nothing from **32 to 16** —
and all 16 remaining are correct: 12 publish only exams, 3 only procedures, 1 only
follow-ups.

`ref_visit_motive_id`, Doctolib's cross-practice taxonomy, is checked first where
present — but it is set on only ~48% of motives, so the rules have to carry the tail.

### Matching what you are actually there for

Because motive names *are* reasons, the "pourquoi consultez-vous ?" box works by
matching your words against them, through a small lay↔clinical synonym table
(*sang dans les urines* → *hématurie*, *caillou* → *calcul, lithiase*, *fuites* →
*incontinence*). Matching motives are badged and sorted first. It only ever reorders —
it never filters anything out.

## How the rules work

The new-patient gate is **client-side** in Doctolib's own app, which is what makes
this possible. Each visit motive carries:

```json
"new_patient_restrictions":[{"insurance_sector":"all","agenda_ids":[1086044]}]
```

A motive is bookable by a brand-new patient if, after dropping the agendas listed for
`"all"` and for the chosen insurance sector, at least one agenda survives.
`bookableByNewPatient()` in `public/index.html` is a 1:1 port of Doctolib's own
predicate (minified module `516003`, exported as `gJ`), alongside the
insurance-configuration filter (`300719`) and the age predicates (`661437`).

`ref_visit_motive_id` is a cross-practice taxonomy — `619` is *"Première consultation
de neurologie"* at every practice in France, `620` is the follow-up — so it is checked
before falling back to matching French motive names.

### Looking a year ahead cheaply

`availabilities.json` silently returns an empty body when `limit > 15`. Rather than
walking the calendar, the app asks for the 15-day window; when that comes back empty
the response carries `next_slot` pointing at the first free appointment however far
out, and one follow-up request starting on that date returns the slots. **Two requests
per motive, maximum.**

An empty window with **no** `next_slot` and `"reason": "no_availabilities"` is the
machine-readable form of the dead end the UI shows after four clicks.

## What it will not do

- **It never books anything.** Every result links back to Doctolib for that.
- **It never claims "unavailable" when it failed to check.** Transient errors are
  retried, and anything still failing is shown as *"vérification incomplète"* — a
  false "no availability" would defeat the entire point.
- **It stores nothing.** No database, no accounts, no logs of who searched what.

## Fair use

Read-only. Requests are serialised with a ~110 ms delay and capped at 4 in flight; a
ten-practitioner search costs about 40 requests. Keep it that way — don't turn it into
a polling bot. These are undocumented internal endpoints that can change without
notice (the older `/booking/{slug}.json` route died exactly that way), and Doctolib's
terms prohibit automated data extraction, so this is for finding your own appointment,
not for redistributing their data.
