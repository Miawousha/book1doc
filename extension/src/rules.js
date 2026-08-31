// DoctoBook — règles de réservation Doctolib
//
// Deux blocs, volontairement séparés :
//   • le prédicat « nouveau patient » — porté 1:1 depuis le bundle de Doctolib,
//     c'est LUI qui décide qui peut réserver ;
//   • le classifieur de motifs — il ne fait qu'étiqueter et ordonner, jamais masquer.
//
// Partagé tel quel avec l'application web du même dépôt.

/* ══════════════════════════════════════════════════════════════════════════
   Les règles du tunnel de réservation, portées depuis le bundle de Doctolib
   (modules 516003 / 300719 / 661437). C'est ce qui décide, côté navigateur,
   si « je n'ai jamais consulté » vous laisse passer.
   ══════════════════════════════════════════════════════════════════════════ */

/** module 300719 `o` — agendas retenus par la configuration d'assurance du motif. */
function agendasAllowedByInsurance(sector, agendaIds, configurations, insNull = false) {
  if (configurations == null) return agendaIds.slice();

  const known = new Set(agendaIds);
  const cfg = Object.create(null);
  for (const c of configurations) {
    const aid = c.agenda_id == null ? "default_config" : c.agenda_id;
    const ins = c.insurance == null ? "null" : c.insurance;
    if (aid === "default_config" || known.has(aid)) {
      cfg[aid] ??= Object.create(null);
      cfg[aid][ins] ??= { online_booking_status: c.online_booking_status, disabled: c.disabled };
    }
  }
  const def = cfg["default_config"];
  if (def) {
    for (const [aid, perIns] of Object.entries(cfg)) {
      if (!aid) continue;
      for (const key of ["private", "public"]) {
        if (perIns[key] && def[key]) {
          for (const f of ["online_booking_status", "disabled"]) {
            if (perIns[key][f] == null) perIns[key][f] = def[key][f];
          }
        }
      }
    }
  }
  for (const aid of agendaIds) cfg[aid] ??= def;

  const enabled = e => !!e && e.disabled !== true && e.online_booking_status !== "disabled";

  return agendaIds.filter(aid => {
    const entry = cfg[aid] || {};
    if (entry[sector] && enabled(entry[sector])) return true;
    const d = def || {};
    if (d[sector] && enabled(d[sector])) return true;
    if (insNull) {
      const e = entry["null"] ?? d["null"];
      if (enabled(e)) return true;
    } else if (sector === "private" && enabled(entry["null"])) return true;
    return false;
  });
}

/** module 516003 `y` — retire les agendas interdits aux nouveaux patients. */
function dropRestricted(motive, agendaIds, sector) {
  const r = (motive.new_patient_restrictions || []).find(x => x.insurance_sector === sector);
  if (!r) return agendaIds.slice();
  const blocked = new Set(r.agenda_ids || []);
  return agendaIds.filter(a => !blocked.has(a));
}

/** module 516003 `A`. */
function bookableForSector(motive, sector, agendaIds, insNull) {
  let allowed = agendasAllowedByInsurance(sector, agendaIds, motive.configurations ?? null, insNull);
  allowed = dropRestricted(motive, allowed, "all");
  return dropRestricted(motive, allowed, sector).length > 0;
}

/** module 516003 `I` — le prédicat exact derrière « je n'ai jamais consulté ». */
function bookableByNewPatient(motive, sector, agendaIds, insNull = false) {
  if (!agendaIds || agendaIds.length === 0) return false;
  if (motive.new_patient_restrictions == null) return true;
  if (!sector) {
    const cfgs = motive.configurations;
    if (cfgs && cfgs.some(c => c.insurance != null)) {
      return bookableForSector(motive, "public", agendaIds, insNull)
          || bookableForSector(motive, "private", agendaIds, insNull);
    }
    return dropRestricted(motive, agendaIds, "all").length > 0;
  }
  return bookableForSector(motive, sector, agendaIds, insNull);
}

/** modules 661437 `v6` + `gi`, 91582 `H` — bornes d'âge du motif. */
function ageAllows(motive, agendaId, sector, ageMonths) {
  if (ageMonths == null) return true;
  const ages = (motive.age_referral_restrictions || [])
    .filter(r => "age" in r && (r.insurance_sector === sector || r.insurance_sector === "all"))
    .filter(r => (r.agenda_ids || []).includes(agendaId))
    .map(r => r.age);
  if (!ages.length) return true;

  const mixed = ages.some(a => a.unit === "years")
             && ages.some(a => a.unit === "months" && a.operator === "lt");
  return ages.every(a => {
    const bound = a.age * (a.unit === "months" ? 1 : 12);
    if (a.operator === "gt") return ageMonths <= bound;
    if (a.operator === "lt") {
      const eff = (mixed && ageMonths % 12 === 0) ? ageMonths + 11 : ageMonths;
      return eff >= bound;
    }
    return true;
  });
}

/** Entrées d'age_referral_restrictions sans clé `age` = orientation requise. */
function requiresReferral(motive, sector) {
  return (motive.age_referral_restrictions || [])
    .some(r => !("age" in r) && (r.insurance_sector === sector || r.insurance_sector === "all"));
}

/* ── classer un motif de consultation ──────────────────────────────────────
   Les cabinets ne nomment presque jamais leurs motifs « première consultation ».
   Un urologue liste des symptômes (« Hématurie », « Adénome de prostate »), un
   neurologue liste des actes (« Électromyogramme »). Le classement sert donc à
   ÉTIQUETTER et à ORDONNER — jamais à masquer : c'est new_patient_restrictions,
   et lui seul, qui décide si un nouveau patient peut réserver.
   ─────────────────────────────────────────────────────────────────────────── */

const norm = s => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
  .toLowerCase().replace(/’/g, "'").replace(/\s+/g, " ").trim();

// « second avis » d'abord, sinon la règle « second… » du suivi le capte à tort
const RE_SECOND_OPINION = /\b(second|deuxieme|2e(me)?)\s+avis|avis\s+(complementaire|specialise)/;

// suppose une relation déjà établie
const RE_FOLLOW = /\bsuivi\b|deja\s+(consulte|connu|venu|vu|suivi)|patient(e)?s?\s+(deja|connu|suivi)|\bcontrole\b|post[\s-]?op|postoperatoire|\bresultats?\b|renouvellement|\b(2e|2eme|deuxieme|second|seconde|3eme|troisieme)\s+(consultation|rdv|rendez|visite|seance)|reevaluation|\brevision\b|\bre-?consultation\b/;

const RE_FIRST = /\b(premiere|1ere|1re)\s+(consultation|visite|rendez|rdv|seance|cs)|\b(premier|1er)\s+(rendez|rdv|contact|bilan)|primo[\s-]?consult|nouveau(x)?\s+patient|nouvelle(s)?\s+patiente(s)?|jamais\s+(consulte|venu|vu)|bilan\s+initial|consultation\s+initiale/;

// visites pédiatriques calendaires
const RE_PEDI_FIRST = /\bvisite\s+(du|des|de)\s+(premier|1er|15|neuf|9|24|deux)\b|\bvisite\s+obligatoire/;

// acte technique — la morphologie du français médical est très régulière
const RE_EXAM = /\w+(scopie|graphie|gramme|metrie|metries)\b|\b(echo|echographie|echodoppler|doppler|irm|scanner|tdm|radiographie|radio)\b|\b(e?eg|emg|enmg|ecg|holter|oct|mapa)\b|\b(champ\s+visuel|fond\s+d'?oeil|acuite\s+visuelle|bilan\s+de\s+la\s+vue|bilan\s+orthoptique)\b|\b(biopsie|ponction|frottis|prelevement|exploration|epreuve\s+d'?effort)\b|\b(urodynamique|allergologique|test(s)?\s+(cutane|allergi|d'?effort))\b|\bdepistage\b/;

// geste / intervention
const RE_PROC = /\b(chirurgie|chirurgical(e)?|operation|operatoire|intervention|bloc)\b|\b(vasectomie|circoncision|ablation|exerese|infiltration|ligature)\b|\b(laser|injection(s)?|botox|toxine|acide\s+hyaluronique|mesotherapie|peeling|cryotherapie|lifting|blepharoplastie|greffe|implant(s)?|detatouage|epilation|microneedling)\b/;

const RE_URGENT = /\burgen(ce|t|tes|ces)\b|\bsos\b|\bnon\s+programme/;
const RE_ADMIN = /\bcertificat|\bordonnance\b|\bdevis\b|\bdossier\b|\bcourrier\b/;

// le nom décrit une pathologie ou un symptôme
const RE_CONDITION = /\w{4,}(ite|ites|ome|omes|ose|oses|urie|uries|algie|algies|pathie|pathies|emie|emies|isme|ptose)\b|\b(douleur|douleurs|gene|genes|trouble|troubles|probleme|problemes|symptome|symptomes|pathologie|pathologies|affection|atteinte|crise|crises|episode|masse|tumeur|kyste|cancer|lesion|nodule|polype|infection|inflammation|saignement|sang|fuite|fuites|incontinence|difficulte|blocage|retention|elevation|anomalie|anomalies|maladie|syndrome|deficit|perte|chute|fatigue|insomnie|migraine|vertige|acouphene|calcul|calculs|lithiase|hernie|reflux|apnee|asthme|allergie|allergique|acne|verrue|verrues|phimosis|prolapsus|varice|varices|hemorroide|hemorroides|goitre|ulcere|plaie|plaies|brulure|brulures|fracture|entorse|luxation|cataracte|glaucome|myopie|presbytie|astigmatisme|strabisme|secheresse|rougeur|gonflement|grosseur|boule|saignement)\b/;

const RE_GENERIC = /^(consultation|cs|rdv|rendez[\s-]?vous|avis|teleconsultation)\b/;

// taxonomie inter-cabinets de Doctolib (renseignée sur ~48 % des motifs)
const REF_FIRST = new Set([619, 342]);
const REF_FOLLOW = new Set([620, 344]);

function classify(motive) {
  if (REF_FIRST.has(motive.ref_visit_motive_id)) return "first";
  if (REF_FOLLOW.has(motive.ref_visit_motive_id)) return "follow_up";
  const n = norm(motive.name);
  if (RE_SECOND_OPINION.test(n)) return "second_opinion";
  if (RE_FOLLOW.test(n)) return "follow_up";
  if (RE_FIRST.test(n) || RE_PEDI_FIRST.test(n)) return "first";
  if (RE_EXAM.test(n)) return "exam";
  if (RE_PROC.test(n)) return "procedure";
  if (RE_URGENT.test(n)) return "urgent";
  if (RE_ADMIN.test(n)) return "admin";
  if (RE_CONDITION.test(n)) return "reason";
  if (RE_GENERIC.test(n)) return "generic";
  return "unknown";
}

// Un nouveau patient peut légitimement venir pour ça.
// « unknown » est délibérément inclus : une erreur de classement ne doit jamais
// masquer un créneau réservable — non étiqueté n'est pas non réservable.
const FIRST_ELIGIBLE = new Set(["first", "reason", "generic", "second_opinion", "unknown"]);

const KIND_LABEL = {
  first: "première consultation", reason: "motif de consultation",
  generic: "consultation", second_opinion: "second avis",
  exam: "examen technique", procedure: "geste / intervention",
  follow_up: "suivi", urgent: "urgence", admin: "administratif", unknown: "",
};
// ces motifs sont réservables, mais supposent en général une ordonnance
const NEEDS_REFERRAL = new Set(["exam", "procedure"]);

const KIND_RANK = { first: 0, reason: 1, generic: 2, second_opinion: 3, unknown: 4,
                    exam: 5, procedure: 6, urgent: 7, admin: 8, follow_up: 9 };

/* ── faire correspondre un motif à la raison donnée par l'utilisateur ────── */

const STOP = new Set(["pour","une","des","les","dans","avec","mon","mes","ma","le","la","de","du",
  "je","j'ai","ai","suis","au","aux","et","ou","que","qui","est","sur","par","plus","tres","depuis"]);

// équivalences courant / clinique
const SYNONYMS = [
  ["sang urine urines", "hematurie hematuries"],
  ["fuite fuites pipi incontinent", "incontinence"],
  ["caillou cailloux pierre pierres", "calcul calculs lithiase colique nephretique"],
  ["mal tete tetes", "migraine cephalee cephalees"],
  ["grain beaute bouton boutons tache taches", "naevus melanome dermatoscopie lesion"],
  ["vue voir floue flou", "acuite visuelle vision"],
  ["coeur palpitation palpitations", "cardiaque cardiologie rythme"],
  ["essouffle essoufflement souffle", "dyspnee effort"],
  ["prostate psa uriner", "prostatique adenome miction urinaire"],
  ["testicule testicules bourse bourses", "testiculaire scrotal hydrocele"],
  ["regles douloureuses ventre", "gynecologique pelvienne endometriose"],
  ["dos lombaire", "lombalgie rachis vertebral sciatique"],
  ["genou epaule hanche articulation", "arthrose articulaire tendinite"],
  ["peau demange demangeaison", "eczema psoriasis prurit dermatose"],
  ["cheveux chute", "alopecie calvitie"],
  ["ongle ongles", "onychomycose mycose"],
  ["fourmillement fourmillements engourdissement main", "canal carpien neuropathie paresthesie"],
  ["memoire oubli oublis", "cognitif alzheimer memoire"],
  ["tremblement tremblements", "parkinson tremblement essentiel"],
  ["epilepsie crise convulsion", "epileptique comitial"],
  ["sommeil dort ronfle ronflement", "apnee insomnie somnolence"],
  ["diabete sucre glycemie", "diabetique diabetologie"],
  ["thyroide goitre", "thyroidien parathyroide"],
  ["poids maigrir gros obese", "obesite surpoids nutrition"],
  ["angoisse anxiete stress deprime triste", "anxieux depressif depression psychiatrie"],
  ["oreille entend entendre bourdonnement", "auditive acouphene surdite"],
  ["nez sinus eternue", "rhinite sinusite allergique"],
  ["gorge avaler", "dysphagie pharynge amygdale"],
  ["enfant bebe nourrisson petit", "pediatrique pediatrie enfant nourrisson"],
  ["grossesse enceinte", "obstetrique prenatal grossesse"],
  ["contraception pilule sterilet", "contraceptif contraception"],
  ["verrue", "verrue papillome cryotherapie"],
  ["vasectomie sterilisation", "vasectomie contraception masculine"],
];
const SYN = (() => {
  const m = new Map();
  for (const [lay, clin] of SYNONYMS) {
    const l = lay.split(" "), c = clin.split(" ");
    for (const w of l) m.set(w, [...new Set([...l, ...c])]);
    for (const w of c) m.set(w, [...new Set([...l, ...c])]);
  }
  return m;
})();

const tokens = s => norm(s).split(/[^a-z0-9]+/).filter(t => t.length > 2 && !STOP.has(t));

/** Expand the user's words with their clinical / lay equivalents. */
function reasonTerms(query) {
  const out = new Set();
  for (const t of tokens(query)) {
    out.add(t);
    for (const s of (SYN.get(t) || [])) out.add(s);
  }
  return [...out];
}

/** 0 = no relation, higher = better. Only ever used to sort and badge. */
function reasonScore(motiveName, terms) {
  if (!terms.length) return 0;
  const hay = " " + norm(motiveName).replace(/[^a-z0-9]+/g, " ") + " ";
  let hits = 0;
  for (const t of terms) if (hay.includes(" " + t + " ") || hay.includes(" " + t)) hits++;
  return hits;
}


// exposé au script de contenu (monde isolé, pas de modules ES en MV3 content script)
globalThis.DB_RULES = {
  norm, classify, bookableByNewPatient, dropRestricted, agendasAllowedByInsurance,
  ageAllows, requiresReferral, reasonTerms, reasonScore,
  FIRST_ELIGIBLE, NEEDS_REFERRAL, KIND_LABEL, KIND_RANK,
};
