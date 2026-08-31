// Shared backend logic for both the Node server and the Cloudflare Worker.
//
// Doctolib sends no Access-Control-Allow-Origin header, so a browser on any other
// origin cannot read its responses. This module is the thin same-origin shim that
// fixes that — and nothing more. It is deliberately NOT an open proxy: only the
// four endpoints below can be reached, with parameters validated on the way through.

const DL = "https://www.doctolib.fr";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
           "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const HDRS = {
  "User-Agent": UA,
  "Accept-Language": "fr-FR,fr;q=0.9",
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8",
               "cache-control": "no-store" },
  });

const fail = (msg, status = 400) => json({ error: msg }, status);

/** Pull the two globals the SSR search page carries. */
function readGlobal(html, name) {
  const m = html.match(new RegExp(`window\\.${name}\\s*=\\s*(\\{.*?\\});`, "s"));
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

/** GET /api/resolve?url=<doctolib search url> -> { keyword, place } */
async function resolve(url) {
  let u;
  try { u = new URL(url); } catch { return fail("that is not a URL"); }
  if (!/(^|\.)doctolib\.fr$/.test(u.hostname))
    return fail("only doctolib.fr search links are accepted");
  if (u.pathname !== "/search")
    return fail("paste a search link — the address bar while you are looking at a list of practitioners");

  const r = await fetch(`${DL}/search${u.search}`, { headers: { ...HDRS, Accept: "text/html" } });
  if (!r.ok) return fail(`Doctolib answered ${r.status} for that search`, 502);
  const html = await r.text();

  const place = readGlobal(html, "place");
  const keyword = readGlobal(html, "keyword");
  const slug = keyword?.slug || u.searchParams.get("keyword");
  if (!slug) return fail("could not work out what speciality that link searches for");

  return json({
    keyword: slug,
    name: keyword?.name || slug,
    specialityId: keyword?.type === "speciality" ? keyword.id : null,
    place,
    placeName: place?.name || null,
  });
}

/** POST /api/search?page=N  -> practitioners for one page */
async function search(req, page) {
  let body;
  try { body = await req.json(); } catch { return fail("bad request body"); }
  if (typeof body?.keyword !== "string") return fail("missing keyword");

  const r = await fetch(`${DL}/patient-health-search/api/v1/hcp/search?page=${page}`, {
    method: "POST",
    headers: { ...HDRS, "Content-Type": "application/json", Accept: "application/json",
               "X-Experience-search-care-service": "excluded" },
    body: JSON.stringify({
      keyword: body.keyword,
      ...(body.location ? { location: body.location } : {}),
      filters: body.filters && typeof body.filters === "object" ? body.filters : {},
    }),
  });
  const text = await r.text();
  if (!r.ok && r.status !== 206) return fail(`search failed (${r.status})`, 502);
  return new Response(text, { status: 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

/** GET /api/funnel?slug=... -> visit motives, agendas and their restrictions */
async function funnel(slug) {
  if (!slug || !/^[a-z0-9-]{1,120}$/i.test(slug)) return fail("bad profile slug");
  const r = await fetch(
    `${DL}/online_booking/api/slot_selection_funnel/v1/info.json` +
    `?profile_slug=${encodeURIComponent(slug)}&locale=fr`,
    { headers: { ...HDRS, Accept: "application/json" } });
  const text = await r.text();
  return new Response(text || "{}", { status: 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

/** GET /api/availabilities?... -> real slots for one motive */
const NUM_LIST = /^\d+(-\d+)*$/;

async function availabilities(params) {
  const out = new URLSearchParams();
  for (const k of ["visit_motive_ids", "agenda_ids", "practice_ids"]) {
    const v = params.get(k);
    if (v && !NUM_LIST.test(v)) return fail(`bad ${k}`);
    if (v) out.set(k, v);
  }
  if (!out.get("visit_motive_ids") || !out.get("agenda_ids"))
    return fail("visit_motive_ids and agenda_ids are required");

  const start = params.get("start_date");
  if (!start || !/^\d{4}-\d{2}-\d{2}$/.test(start)) return fail("bad start_date");
  out.set("start_date", start);

  const limit = Math.min(parseInt(params.get("limit") || "15", 10) || 15, 15);
  out.set("limit", String(limit));

  const sector = params.get("insurance_sector");
  if (sector) {
    if (!["public", "private"].includes(sector)) return fail("bad insurance_sector");
    out.set("insurance_sector", sector);
  }
  out.set("destroy_temporary", "true");

  const r = await fetch(`${DL}/availabilities.json?${out}`, { headers: { ...HDRS, Accept: "application/json" } });
  const text = await r.text();
  return new Response(text || "{}", { status: 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

/** Route one /api/* request. Returns null when the path is not ours. */
export async function handleApi(req, url) {
  if (!url.pathname.startsWith("/api/")) return null;

  try {
    switch (url.pathname) {
      case "/api/resolve":
        if (req.method !== "GET") return fail("GET only", 405);
        return await resolve(url.searchParams.get("url") || "");
      case "/api/search": {
        if (req.method !== "POST") return fail("POST only", 405);
        const page = Math.min(Math.max(parseInt(url.searchParams.get("page") || "0", 10) || 0, 0), 20);
        return await search(req, page);
      }
      case "/api/funnel":
        if (req.method !== "GET") return fail("GET only", 405);
        return await funnel(url.searchParams.get("slug") || "");
      case "/api/availabilities":
        if (req.method !== "GET") return fail("GET only", 405);
        return await availabilities(url.searchParams);
      default:
        return fail("no such endpoint", 404);
    }
  } catch (e) {
    return fail(`upstream error: ${e && e.message ? e.message : e}`, 502);
  }
}
