// Accès aux API Doctolib depuis le script de contenu.
//
// Le script tourne sur www.doctolib.fr : les requêtes sont same-origin, donc pas
// de CORS, pas de proxy, aucun serveur. Elles partent du navigateur de la
// personne, avec sa session — exactement comme si elle cliquait elle-même.

(() => {
  "use strict";

  const MAX_WINDOW = 15;        // availabilities.json renvoie vide au-delà
  const THROTTLE_MS = 160;      // on reste largement sous le rythme d'un humain
  const FUNNEL_TTL = 12 * 3600 * 1000;   // motifs et agendas ne bougent presque pas

  let lastCall = 0;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function polite() {
    const wait = Math.max(0, lastCall + THROTTLE_MS - Date.now());
    lastCall = Date.now() + wait;
    if (wait) await sleep(wait);
  }

  /**
   * Une panne passagère ne doit jamais devenir « aucune disponibilité » :
   * on réessaie, et ce qui échoue encore est signalé comme non vérifié.
   */
  async function getJSON(url, tries = 3) {
    let last;
    for (let i = 0; i < tries; i++) {
      if (i) await sleep(400 * i);
      await polite();
      let r;
      try {
        r = await fetch(url, { credentials: "same-origin",
                               headers: { Accept: "application/json" } });
      } catch (e) { last = e; continue; }
      if (r.status === 429 || r.status >= 500) { last = new Error(`erreur ${r.status}`); continue; }
      const text = await r.text();
      try { return text ? JSON.parse(text) : null; }
      catch { throw new Error("réponse illisible"); }
    }
    throw last || new Error("réseau indisponible");
  }

  /* ── cache local : le gros levier pour ne pas surcharger Doctolib ────────
     Les motifs et agendas d'un praticien changent à l'échelle du jour ; seuls
     les créneaux sont volatils. Mettre le tunnel en cache supprime environ une
     requête par praticien à chaque relecture de la page.                     */

  async function cacheGet(key) {
    try {
      const box = await chrome.storage.local.get(key);
      const hit = box[key];
      if (hit && Date.now() - hit.t < FUNNEL_TTL) return hit.v;
    } catch { /* stockage indisponible : on refetch, sans bruit */ }
    return null;
  }

  async function cacheSet(key, v) {
    try { await chrome.storage.local.set({ [key]: { t: Date.now(), v } }); } catch { /* idem */ }
  }

  /** Motifs, agendas et restrictions d'un praticien. */
  async function funnel(slug) {
    const key = `f:${slug}`;
    const hit = await cacheGet(key);
    if (hit) return hit;
    const r = await getJSON(
      `/online_booking/api/slot_selection_funnel/v1/info.json` +
      `?profile_slug=${encodeURIComponent(slug)}&locale=fr`);
    if (r && r.errors) return { errors: r.errors };          // non mis en cache
    const data = r && r.data;
    if (data) await cacheSet(key, data);
    return data || null;
  }

  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-` +
                   `${String(d.getDate()).padStart(2, "0")}`;

  function availabilities(motiveIds, agendaIds, practiceIds, start, sector) {
    const q = new URLSearchParams({
      start_date: iso(start),
      visit_motive_ids: motiveIds.join("-"),
      agenda_ids: agendaIds.join("-"),
      limit: String(MAX_WINDOW),
      destroy_temporary: "true",
    });
    const pids = practiceIds.filter(Boolean);
    if (pids.length) q.set("practice_ids", pids.join("-"));
    if (sector) q.set("insurance_sector", sector);
    return getJSON(`/availabilities.json?${q}`);
  }

  /**
   * Deux requêtes au maximum : une fenêtre de 15 jours, puis un seul saut vers
   * `next_slot` si elle est vide. Aucun balayage de calendrier.
   */
  async function nextRealSlots(motiveIds, agendaIds, practiceIds, sector, horizon, today) {
    const r = await availabilities(motiveIds, agendaIds, practiceIds, today, sector) || {};
    let slots = (r.availabilities || []).flatMap(d => d.slots || []);
    if (slots.length) return { slots, next: slots[0], reason: null };

    const nxt = r.next_slot;
    if (!nxt) return { slots: [], next: null, reason: r.reason || "no_availabilities" };

    const nd = new Date(nxt);
    if (isNaN(nd)) return { slots: [], next: nxt, reason: null };
    if ((nd - today) / 86400000 > horizon)
      return { slots: [], next: nxt, reason: "beyond_horizon" };

    const r2 = await availabilities(motiveIds, agendaIds, practiceIds, nd, sector) || {};
    slots = (r2.availabilities || []).flatMap(d => d.slots || []);
    return { slots, next: nxt, reason: null };
  }

  /** Analyse complète d'un praticien : motifs ouverts + créneaux réels. */
  async function analyse(slug, practiceId, cfg) {
    const R = globalThis.DB_RULES;
    const data = await funnel(slug);
    if (!data) return { error: "tunnel indisponible", options: [] };
    if (data.errors) {
      const code = data.errors.map(e => e.error_code).join(", ");
      return { error: code === "profile_not_bookable"
        ? "profil non réservable en ligne" : code, options: [] };
    }

    const agendas = (data.agendas || [])
      .filter(a => !a.booking_disabled && !a.booking_temporary_disabled);
    const insNull = !!data.insurance_null_config_enabled;
    const options = [];

    for (const m of data.visit_motives || []) {
      if (cfg.specialityId && m.speciality_id != null && m.speciality_id !== cfg.specialityId)
        continue;

      const serving = agendas.filter(a => {
        const byPractice = a.visit_motive_ids_by_practice_id || {};
        const ids = (practiceId != null && byPractice[String(practiceId)])
          ? byPractice[String(practiceId)] : (a.visit_motive_ids || []);
        return ids.includes(m.id);
      });
      if (!serving.length) continue;

      const ids = serving.map(a => a.id);
      const openToNew = R.bookableByNewPatient(m, cfg.sector, ids, insNull);

      let usable = R.dropRestricted(
        m, R.agendasAllowedByInsurance(cfg.sector || "public", ids, m.configurations ?? null, insNull), "all");
      if (cfg.sector) usable = R.dropRestricted(m, usable, cfg.sector);
      usable = usable.filter(a => R.ageAllows(m, a, cfg.sector, cfg.ageMonths));

      const opt = {
        id: m.id, name: m.name, kind: R.classify(m),
        score: R.reasonScore(m.name, cfg.terms),
        openToNew, referral: R.requiresReferral(m, cfg.sector),
        slots: [], next: null, reason: null, failed: false,
      };

      if (openToNew && usable.length) {
        const usableSet = new Set(usable);
        const practices = [...new Set(serving.filter(a => usableSet.has(a.id)).map(a => a.practice_id))];
        try {
          Object.assign(opt, await nextRealSlots(
            [m.id], usable, practices.length ? practices : [practiceId],
            cfg.sector, cfg.horizon, cfg.today));
        } catch (e) {
          opt.reason = e.message;
          opt.failed = true;        // non vérifié — surtout pas « indisponible »
        }
      } else if (!openToNew) {
        opt.reason = "réservé aux patients déjà suivis";
      }
      options.push(opt);
    }

    options.sort((a, b) =>
      (b.score - a.score)
      || (R.KIND_RANK[a.kind] - R.KIND_RANK[b.kind])
      || String(a.next || "~").localeCompare(String(b.next || "~")));

    return { error: null, options };
  }

  globalThis.DB_API = { analyse };
})();
