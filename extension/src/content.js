// DoctoBook — intégration dans la page de résultats Doctolib.
//
// Pour chaque carte de praticien, on ajoute une ligne qui dit ce que la carte
// ne dit pas : ce qu'un nouveau patient peut réellement réserver, et quand.
// On n'enlève jamais rien de la page ; on ajoute.

(() => {
  "use strict";

  const CONCURRENCY = 2;                 // on reste discret
  const MARK = "data-db-done";
  const memo = new Map();                // slug -> résultat, pour survivre aux re-rendus

  /* ── réglages ─────────────────────────────────────────────────────────── */

  const DEFAULTS = { sector: "public", age: "", horizon: 180, reason: "" };

  async function loadSettings() {
    try {
      const s = await chrome.storage.sync.get(DEFAULTS);
      return { ...DEFAULTS, ...s };
    } catch { return { ...DEFAULTS }; }
  }

  /**
   * speciality_id de la recherche, lu dans le `window.keyword` que la page
   * sérialise en clair. Un script de contenu vit dans un monde isolé et ne voit
   * pas les variables de la page — mais il voit bien le texte des balises.
   */
  function readSpecialityId() {
    for (const sc of document.querySelectorAll("script:not([src])")) {
      const m = sc.textContent.match(/window\.keyword\s*=\s*(\{.*?\});/s);
      if (!m) continue;
      try {
        const kw = JSON.parse(m[1]);
        return kw && kw.type === "speciality" ? kw.id : null;
      } catch { return null; }
    }
    return null;
  }

  /* ── mise en forme ────────────────────────────────────────────────────── */

  const DAYS = ["dim", "lun", "mar", "mer", "jeu", "ven", "sam"];
  const MONTHS = ["janv", "févr", "mars", "avr", "mai", "juin",
                  "juil", "août", "sept", "oct", "nov", "déc"];

  function fmtSlot(s) {
    if (!s) return "—";
    const d = new Date(s);
    if (isNaN(d)) return s;
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} · ${hh}:${mm}`;
  }

  const REASONS = {
    no_availabilities: "aucune disponibilité en ligne",
    not_opened_availability: "agenda pas encore ouvert",
    beyond_horizon: "au-delà de l'horizon choisi",
  };

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  /* ── la bande insérée dans la carte ───────────────────────────────────── */

  function strip(state) {
    const s = el("div", `db-strip db-${state}`);
    s.setAttribute("role", "status");
    return s;
  }

  function renderPending(card) {
    let s = card.querySelector(".db-strip");
    if (!s) { s = strip("pending"); card.appendChild(s); }
    s.className = "db-strip db-pending";
    s.replaceChildren(el("span", "db-label", "DoctoBook"),
                      el("span", "db-text", "vérification en cours…"));
    return s;
  }

  function render(card, res) {
    const R = globalThis.DB_RULES;
    const s = card.querySelector(".db-strip") || strip("pending");
    if (!s.isConnected) card.appendChild(s);

    if (res.error) {
      s.className = "db-strip db-bad";
      s.replaceChildren(el("span", "db-label", "DoctoBook"),
                        el("span", "db-text", res.error));
      return;
    }

    const open = res.options.filter(o => o.openToNew && o.slots.length);
    const eligible = open.filter(o => R.FIRST_ELIGIBLE.has(o.kind));
    const unsure = res.options.some(o => o.failed);

    // aucun créneau : dire pourquoi, sans jamais affirmer plus que ce qu'on sait
    if (!open.length) {
      const beyond = res.options.filter(o => o.openToNew && o.reason === "beyond_horizon" && o.next);
      s.className = "db-strip " + (unsure || beyond.length ? "db-unsure" : "db-bad");
      let msg;
      if (unsure) msg = "vérification incomplète — rechargez la page";
      else if (beyond.length) {
        msg = `rien avant ${fmtSlot(beyond.map(o => o.next).sort()[0])}`;
      } else msg = "rien d'ouvert aux nouveaux patients";
      s.replaceChildren(el("span", "db-label", "DoctoBook"), el("span", "db-text", msg));
      return;
    }

    const shown = (eligible.length ? eligible : open).slice(0, 3);
    s.className = "db-strip " + (eligible.length ? "db-ok" : "db-warn");
    s.replaceChildren();
    s.append(el("span", "db-label", eligible.length
      ? "Réservable en tant que nouveau patient"
      : "Uniquement des actes techniques"));

    const list = el("div", "db-list");
    for (const o of shown) {
      const row = el("div", "db-row");
      row.append(el("span", "db-when", fmtSlot(o.next)));
      const name = el("span", "db-motive", o.name);
      if (o.score > 0) name.append(el("span", "db-badge db-match", "votre motif"));
      const tag = R.KIND_LABEL[o.kind];
      if (tag && o.kind !== "first") name.append(el("span", "db-badge", tag));
      if (o.referral || R.NEEDS_REFERRAL.has(o.kind))
        name.append(el("span", "db-badge db-warnb", "souvent sur ordonnance"));
      row.append(name);
      list.append(row);
    }
    s.append(list);

    const extra = (eligible.length ? eligible : open).length - shown.length;
    if (extra > 0) s.append(el("div", "db-more", `+ ${extra} autres motifs ouverts`));
    if (unsure) s.append(el("div", "db-more", "certains motifs n'ont pas pu être vérifiés"));
  }

  /* ── découverte des cartes ────────────────────────────────────────────── */

  function cards() {
    const out = [];
    for (const a of document.querySelectorAll('a[href*="pid=practice-"]')) {
      const card = a.closest(".dl-card");
      if (!card || card.hasAttribute(MARK)) continue;
      const href = a.getAttribute("href") || "";
      const slug = href.split("?")[0].replace(/\/$/, "").split("/").pop();
      const pid = (href.match(/pid=practice-(\d+)/) || [])[1];
      if (!slug) continue;
      card.setAttribute(MARK, "1");
      out.push({ card, slug, practiceId: pid ? Number(pid) : null });
    }
    return out;
  }

  /* ── boucle de traitement ─────────────────────────────────────────────── */

  let cfg = null;
  const queue = [];
  let running = 0;

  async function work() {
    if (running >= CONCURRENCY) return;
    const job = queue.shift();
    if (!job) return;
    running++;
    try {
      renderPending(job.card);
      let res = memo.get(job.slug);
      if (!res) {
        res = await globalThis.DB_API.analyse(job.slug, job.practiceId, cfg);
        memo.set(job.slug, res);
      }
      if (job.card.isConnected) render(job.card, res);
    } catch (e) {
      if (job.card.isConnected)
        render(job.card, { error: "vérification impossible", options: [] });
    } finally {
      running--;
      work();
    }
  }

  function scan() {
    const found = cards();
    if (!found.length) return;
    queue.push(...found);
    for (let i = 0; i < CONCURRENCY; i++) work();
  }

  /* ── démarrage ────────────────────────────────────────────────────────── */

  async function start() {
    const s = await loadSettings();
    const age = s.age === "" || s.age == null ? null : Number(s.age);
    cfg = {
      sector: s.sector || null,
      ageMonths: age == null || isNaN(age) ? null : Math.round(age * 12),
      horizon: Math.max(7, Math.min(400, Number(s.horizon) || 180)),
      today: new Date(),
      specialityId: readSpecialityId(),
      terms: globalThis.DB_RULES.reasonTerms(s.reason || ""),
    };

    scan();
    // la page est une SPA : filtres, pagination et re-rendus remettent des cartes
    let t = null;
    new MutationObserver(() => {
      clearTimeout(t);
      t = setTimeout(scan, 400);
    }).observe(document.body, { childList: true, subtree: true });
  }

  // les réglages changent → on repart de zéro (le cache tunnel reste valide)
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    memo.clear();
    document.querySelectorAll(`[${MARK}]`).forEach(c => c.removeAttribute(MARK));
    document.querySelectorAll(".db-strip").forEach(s => s.remove());
    start();
  });

  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
