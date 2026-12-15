// Same-origin test relay for the voice-interview page tests.
//
// The production worker allows exactly one origin: https://kirangaikwad.com
// (worker/src/worker.js). A page served from a local test origin cannot read
// the worker's responses directly, so this relay serves the UNMODIFIED site
// files (index.html, the icons, and voice/config.json with its worker_url
// rewritten to point at the relay itself) and forwards /session and /usage to
// the REAL worker, carrying the production Origin header and, for local
// Wrangler only, a fixed test identity in CF-Connecting-IP. Hosted requests
// leave that Cloudflare-owned header to the edge. The page code and worker are
// exactly what production runs; the browser's WebRTC call to
// GPT-Live's /v1/live/sessions API is called by the worker with its server key.
//
// The relay records every forwarded /usage body (relay.usageBodies) and every
// /session response (relay.sessionResponses) so the tests can assert on the
// page's usage reports and on what the worker minted.
import { createServer } from "node:https";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
};

export const relay = {
  usageBodies: [],
  sessionResponses: [],
};

// forwardTo: the real worker the /session and /usage calls are relayed to.
// configWorkerUrl: the worker_url the served voice/config.json carries. The
// two differ only for the no-worker degradation test ("" keeps the page's
// own empty value).
export async function startRelay(port, { forwardTo, forwardAuthorization, forwardClientIp = true, configWorkerUrl, configTurnstileSiteKey, certPem, keyPem }) {
  const workerBase = String(forwardTo || "").replace(/\/+$/, "");
  const server = createServer({ key: keyPem, cert: certPem }, (req, res) => {
    const url = new URL(req.url, "https://127.0.0.1");
    if ((url.pathname === "/session" || url.pathname === "/usage") && req.method === "POST") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", async () => {
        // Production origin. The identity header is honored by the deployed
        // Cloudflare edge (it sets CF-Connecting-IP authoritatively); on
        // `wrangler dev` it is ignored and every local request shares the
        // worker's "local" identity - which is what the cap phases rely on.
        const headers = {
          "content-type": "application/json",
          origin: "https://kirangaikwad.com",
        };
        if (forwardClientIp) headers["cf-connecting-ip"] = "198.51.100.24";
        if (forwardAuthorization) headers.authorization = forwardAuthorization;
        if (!workerBase) {
          res.writeHead(502, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "relay: no worker configured" }));
          return;
        }
        let upstream;
        try {
          upstream = await fetch(workerBase + url.pathname, {
            method: "POST", headers, body: body || "{}", redirect: "error",
          });
        } catch (e) {
          res.writeHead(502, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "relay: worker unreachable: " + e.message }));
          return;
        }
        const text = await upstream.text();
        if (url.pathname === "/usage") relay.usageBodies.push(body);
        if (url.pathname === "/session") relay.sessionResponses.push({ status: upstream.status, body: text });
        res.writeHead(upstream.status, {
          "content-type": upstream.headers.get("content-type") || "application/json",
          "cache-control": "no-store",
        });
        res.end(text);
      });
      return;
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    // Static site files, unmodified, from the repository root.
    const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
    try {
      let data = readFileSync(join(root, rel));
      if (rel === "voice/config.json") {
        // The only change: point the page at this relay, so its /session and
        // /usage calls land here and are forwarded to the real worker.
        const cfg = JSON.parse(data.toString("utf8"));
        cfg.worker_url = configWorkerUrl;
        if (configTurnstileSiteKey) cfg.turnstile_site_key = configTurnstileSiteKey;
        data = Buffer.from(JSON.stringify(cfg, null, 2));
      }
      const type = MIME[rel.slice(rel.lastIndexOf("."))] || "application/octet-stream";
      res.writeHead(200, { "content-type": type });
      res.end(data);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}
