// Cloudflare Worker entry point.
//
// Static files are served from the [assets] binding; everything under /api/* is
// handled by the shared shim in api.mjs — the same code the Node server runs.
import { handleApi } from "./api.mjs";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const api = await handleApi(request, url);
    if (api) return api;

    // With `[assets]`, static files are normally matched before the Worker runs,
    // so this is only reached for paths that match no file.
    if (env?.ASSETS) return env.ASSETS.fetch(request);
    return new Response("not found", { status: 404 });
  },
};
