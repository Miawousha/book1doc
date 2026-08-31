#!/usr/bin/env node
// Local runner. Zero dependencies — Node 18+ only.
//   node server.mjs            -> http://127.0.0.1:8787
//   PORT=3000 node server.mjs
//
// Serves public/ and answers /api/* through the same shim the Worker uses.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize } from "node:path";
import { handleApi } from "./src/api.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "public");
const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || "127.0.0.1";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
                ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
                ".json": "application/json; charset=utf-8", ".ico": "image/x-icon" };

async function toNodeResponse(res, web) {
  res.writeHead(web.status, Object.fromEntries(web.headers));
  res.end(Buffer.from(await web.arrayBuffer()));
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname.startsWith("/api/")) {
    const body = ["GET", "HEAD"].includes(req.method) ? undefined
      : await new Response(req, { duplex: "half" }).arrayBuffer();
    const webReq = new Request(url, { method: req.method, headers: req.headers, body });
    const out = await handleApi(webReq, url);
    return toNodeResponse(res, out);
  }

  const rel = url.pathname === "/" ? "index.html" : normalize(url.pathname).replace(/^(\.\.[/\\])+/, "");
  const file = join(ROOT, rel);
  if (!file.startsWith(ROOT)) { res.writeHead(403).end("forbidden"); return; }
  try {
    const buf = await readFile(file);
    const ext = file.slice(file.lastIndexOf("."));
    res.writeHead(200, { "content-type": TYPES[ext] || "application/octet-stream" });
    res.end(buf);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("not found");
  }
}).listen(PORT, HOST, () => {
  console.log(`\n  Créneaux réels — http://${HOST}:${PORT}\n  ctrl-c pour arrêter\n`);
});
