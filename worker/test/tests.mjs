// Real-runtime tests for the voice-interview worker.
//
// The worker runs on `wrangler dev` (real Workers runtime, local KV) and every
// check calls it over HTTP. Turnstile is verified by the worker against
// Cloudflare's real endpoint using the documented always-pass / always-fail
// test keys (dummy tokens of the form XXXX.DUMMY.TOKEN.XXXX). The session mint
// calls the real OpenAI API with OPENAI_API_KEY from the environment.
//
// No mocks, fakes or stubs. When OPENAI_API_KEY or the network is unavailable
// the suite prints NOT RUN: <reason> and exits 75.
//
// Identity note: `wrangler dev` does not set request.cf.clientIp and does not
// honor the cf-connecting-ip header, so all local requests share one visitor
// identity - exactly what Cloudflare provides in production, set
// authoritatively by the edge. The cap tests therefore run each phase on a
// fresh wrangler instance (fresh local KV) instead of spoofed IPs.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

const here = dirname(fileURLToPath(import.meta.url));
const workerDir = join(here, "..");

// Cloudflare Turnstile documented test keys (developers.cloudflare.com/
// turnstile/troubleshooting/testing). Test secret keys accept the dummy
// token XXXX.DUMMY.TOKEN.XXXX and reject everything else.
const TURNSTILE_PASS_SECRET = "1x0000000000000000000000000000000AA";
const TURNSTILE_FAIL_SECRET = "2x0000000000000000000000000000000AA";
const DUMMY_TOKEN = "0000.DUMMY.TOKEN.0000";
const DUMMY_TOKEN_B = "1111.DUMMY.TOKEN.1111";

const SDP_OFFER = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:test\r\na=ice-pwd:testpassword\r\na=fingerprint:sha-256 00\r\na=setup:actpass\r\n";
const MONTHLY_MINUTE_BUDGET = 300;
const ALLOWED_ORIGIN = "https://kirangaikwad.com";
const TEST_INSTRUCTIONS = readFileSync(join(here, "instructions.md"), "utf8").trim();

const running = [];

// Signal the whole process group, not just the direct child: `npx wrangler`
// spawns the real CLI, which spawns workerd. Falls back to the child when the
// group is gone (ESRCH) or was never created.
function killGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {}
  }
}

function killAll() {
  for (const w of running) {
    killGroup(w.child, "SIGKILL");
    try {
      rmSync(w.kvDir, { recursive: true, force: true });
    } catch {}
  }
}

function notRun(reason) {
  console.error(`NOT RUN: ${reason}`);
  killAll();
  process.exit(75);
}

// An interrupted or terminated run must not leave servers behind either.
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    killAll();
    process.exit(75);
  });
}

function pickPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

// Worker secrets for the local runtime. wrangler dev reads .dev.vars from the
// project directory (the documented local stand-in for `wrangler secret put`);
// plain process environment variables are not mapped onto the worker env in
// wrangler 4.x.
function writeDevVars(turnstileSecret, openaiKey) {
  const lines = [`TURNSTILE_SECRET=${turnstileSecret}`];
  if (openaiKey) lines.push(`OPENAI_API_KEY=${openaiKey}`);
  writeFileSync(join(workerDir, ".dev.vars"), lines.join("\n") + "\n");
}

function startWrangler(port, turnstileSecret, openaiKey) {
  writeDevVars(turnstileSecret, openaiKey);
  // Removed when the instance stops. AI90's /tmp is a quota'd tmpfs and a test
  // that writes there without cleaning up has taken the factory down before;
  // 236 of these were found orphaned on 2026-12-12.
  const kvDir = mkdtempSync(join(tmpdir(), "kiran-voice-kv-"));
  const env = { ...process.env, NO_COLOR: "1" };
  // Output is piped, not written to a file inside worker/: wrangler watches
  // the project directory, and a log file inside it would trigger an endless
  // reload loop. --persist-to keeps local KV state out of the watched tree.
  const child = spawn(
    "npx",
    [
      "wrangler",
      "dev",
      "--local",
      "--port",
      String(port),
      "--ip",
      "127.0.0.1",
      "--persist-to",
      kvDir,
    ],
    {
      cwd: workerDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group. `npx wrangler` spawns the real CLI, which spawns
      // two workerd runtimes; signalling the direct child leaves all three
      // alive. Observed 2026-12-12: about 180 orphaned wrangler/workerd
      // processes on AI90 from this suite's acceptance runs, which exhausted
      // fs.inotify.max_user_instances and made later runs fail to start.
      detached: true,
    }
  );
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));

  const base = `http://127.0.0.1:${port}`;
  const started = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("wrangler dev did not start within 180s:\n" + tail(out, 30))),
      180000
    );
    (async () => {
      for (;;) {
        try {
          const r = await fetch(`${base}/health`);
          if (r.status === 200) {
            clearTimeout(timer);
            resolve();
            return;
          }
        } catch {
          // not up yet
        }
        await new Promise((res) => setTimeout(res, 400));
      }
    })().catch((e) => {
      clearTimeout(timer);
      reject(e);
    });
  });

  return {
    base,
    out: () => out,
    child,
    kvDir,
    started,
    stop: () =>
      new Promise((res) => {
        child.once("exit", () => {
          try {
            rmSync(kvDir, { recursive: true, force: true });
          } catch {}
          res();
        });
        killGroup(child, "SIGTERM");
        const t = setTimeout(() => {
          killGroup(child, "SIGKILL");
          res();
        }, 5000);
        t.unref?.();
      }),
  };
}

async function startInstance(port, turnstileSecret, openaiKey) {
  const w = startWrangler(port, turnstileSecret, openaiKey);
  running.push(w);
  try {
    await w.started;
  } catch (e) {
    console.error(w.out());
    notRun(`wrangler dev failed to start: ${e.message.split("\n")[0]}`);
  }
  return w;
}

function tail(s, n) {
  const lines = String(s).split("\n").filter(Boolean);
  return lines.slice(-n).join("\n");
}

let passed = 0;
function check(name, cond, detail = "") {
  if (cond) {
    passed += 1;
    console.log(`ok ${passed} - ${name}`);
  } else {
    console.error(`FAIL - ${name}${detail ? ": " + detail : ""}`);
    process.exitCode = 1;
  }
}

function client(base) {
  // `ip` sets the CF-Connecting-IP header. Cloudflare's edge sets it
  // authoritatively in production (overwriting client values); miniflare
  // honors it locally too, so distinct values here exercise true per-IP
  // isolation against one shared KV.
  const headersFor = ({ origin = null, ip = null } = {}) => {
    const headers = { "content-type": "application/json" };
    if (origin) headers["origin"] = origin;
    if (ip) headers["cf-connecting-ip"] = ip;
    return headers;
  };
  const sessionReq = async (token, opts = {}) => {
    const r = await fetch(`${base}/session`, {
      method: "POST",
      headers: headersFor(opts),
      body: JSON.stringify(token === undefined ? { sdp: SDP_OFFER } : { token, sdp: SDP_OFFER }),
    });
    let body = null;
    try {
      body = await r.json();
    } catch {}
    return { status: r.status, body, headers: r.headers };
  };
  const usageReq = async (minutes, opts = {}) => {
    const r = await fetch(`${base}/usage`, {
      method: "POST",
      headers: headersFor(opts),
      body: JSON.stringify({ minutes }),
    });
    let body = null;
    try {
      body = await r.json();
    } catch {}
    return { status: r.status, body, headers: r.headers };
  };
  const preflight = async (origin) => {
    const r = await fetch(`${base}/session`, {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "POST" },
    });
    return { status: r.status, headers: r.headers };
  };
  return { sessionReq, usageReq, preflight };
}

async function main() {
  const openaiKey = process.env.OPENAI_API_KEY || "";

  // Everything needs this machine and Cloudflare's Turnstile endpoint; only
  // the mint checks need the OpenAI API (and key).
  const networkUp = await new Promise((resolve) => {
    const s = net.connect({ host: "challenges.cloudflare.com", port: 443 });
    const done = (v) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(8000, () => done(false));
    s.on("connect", () => done(true));
    s.on("error", () => done(false));
  });
  if (!networkUp) {
    notRun("no network access to challenges.cloudflare.com (Turnstile verification needs it)");
  }

  try {
    // ---- Phase A: usage validation, daily cap + per-IP isolation, mint-fail, CORS ----
    // One wrangler instance (one shared KV) and two distinct visitor IPs via
    // the CF-Connecting-IP header. This proves true per-IP isolation: the
    // over-cap IP is 429'd while the fresh IP is unaffected. (In production
    // the edge sets this header authoritatively; miniflare honors it locally.)
    const w1 = await startInstance(await pickPort(), TURNSTILE_PASS_SECRET, "");
    const a = client(w1.base);
    const IP1 = "203.0.113.10"; // the visitor we will drive past the daily cap
    const IP2 = "203.0.113.20"; // an independent visitor, must stay under cap

    for (const [value, label] of [
      [undefined, "missing"],
      ["5", "string"],
      [-1, "negative"],
      [1.5, "fractional"],
    ]) {
      const r = await a.usageReq(value, { ip: IP1 });
      check(`/usage rejects ${label} minutes with 400`, r.status === 400, `got ${r.status}`);
      const after = await a.usageReq(0, { ip: IP1 });
      check(
        `/usage ${label} minutes not counted`,
        after.status === 200 && after.body.minutes_used_today === 0,
        JSON.stringify(after.body)
      );
    }

    const noToken = await a.sessionReq(undefined, { origin: ALLOWED_ORIGIN, ip: IP1 });
    check("/session without a token returns 4xx", noToken.status >= 400 && noToken.status < 500, `got ${noToken.status}`);
    const noOffer = await fetch(`${w1.base}/session`, {
      method: "POST", headers: { "content-type": "application/json", origin: ALLOWED_ORIGIN },
      body: JSON.stringify({ token: DUMMY_TOKEN }),
    });
    check("/session with a passing token but no SDP offer returns 400", noOffer.status === 400,
      `got ${noOffer.status}`);
    const invalidOffer = await fetch(`${w1.base}/session`, {
      method: "POST", headers: { "content-type": "application/json", origin: ALLOWED_ORIGIN },
      body: JSON.stringify({ token: DUMMY_TOKEN, sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" }),
    });
    check("/session rejects an incomplete SDP offer before calling OpenAI", invalidOffer.status === 400,
      `got ${invalidOffer.status}`);

    // Turnstile passed and caps have minutes left, but no OpenAI key is set:
    // the request must get past both checks and fail cleanly at the mint,
    // with no secret and no mint log line.
    const noKey = await a.sessionReq(DUMMY_TOKEN, { origin: ALLOWED_ORIGIN, ip: IP2 });
    check(
      "/session with a passing token and no OpenAI key returns 502 (past Turnstile and caps)",
      noKey.status === 502,
      `got ${noKey.status} ${JSON.stringify(noKey.body)}`
    );

    const u1 = await a.usageReq(6, { ip: IP1 });
    check(
      "/usage adds minutes to the per-IP daily counter",
      u1.status === 200 && u1.body.minutes_used_today === 6 && u1.body.minutes_remaining_today === 4,
      JSON.stringify(u1.body)
    );
    const u2 = await a.usageReq(4, { ip: IP1 });
    check(
      "/usage accumulates the daily counter to the 10-minute cap",
      u2.status === 200 && u2.body.minutes_used_today === 10 && u2.body.minutes_remaining_today === 0,
      JSON.stringify(u2.body)
    );
    const u3 = await a.usageReq(1, { ip: IP1 });
    check(
      "/usage still records minutes after the cap",
      u3.status === 200 && u3.body.minutes_used_today === 11,
      JSON.stringify(u3.body)
    );

    const overCap = await a.sessionReq(DUMMY_TOKEN, { origin: ALLOWED_ORIGIN, ip: IP1 });
    check(
      "/session returns 429 once the visitor reached 10 minutes today",
      overCap.status === 429,
      `got ${overCap.status} ${JSON.stringify(overCap.body)}`
    );
    check(
      "the daily-cap 429 carries a plain message and no client secret",
      typeof overCap.body?.error === "string" && overCap.body.error.length > 0 && overCap.body.client_secret === undefined,
      JSON.stringify(overCap.body)
    );

    // The other visitor is independent: IP1's daily cap must NOT 429 IP2.
    const isolated = await a.usageReq(0, { ip: IP2 });
    check(
      "per-IP isolation: the daily cap is per-IP, not global (fresh IP still has minutes)",
      isolated.status === 200 && isolated.body.minutes_used_today === 0 && isolated.body.minutes_remaining_today === 10,
      JSON.stringify(isolated.body)
    );

    check(
      "/session from the allowed origin gets the allow-origin header",
      overCap.headers.get("access-control-allow-origin") === ALLOWED_ORIGIN
    );
    const other = await a.sessionReq(DUMMY_TOKEN, { origin: "https://evil.example", ip: IP1 });
    check(
      "/session from another origin gets no allow-origin header",
      other.headers.get("access-control-allow-origin") === null
    );
    const pre = await a.preflight(ALLOWED_ORIGIN);
    check(
      "preflight from the allowed origin is accepted with the allow-origin header",
      pre.status === 204 && pre.headers.get("access-control-allow-origin") === ALLOWED_ORIGIN,
      `got ${pre.status}`
    );
    const preOther = await a.preflight("https://evil.example");
    check(
      "preflight from another origin gets no allow-origin header",
      preOther.status === 204 && preOther.headers.get("access-control-allow-origin") === null
    );

    check(
      "no mint log line appears for a rejected or failed session",
      !w1.out().includes("session created")
    );

    await w1.stop();

    // ---- Phase B: documented always-fail Turnstile key ----
    const w2 = await startInstance(await pickPort(), TURNSTILE_FAIL_SECRET, "");
    const b = client(w2.base);

    const failReq = await b.sessionReq(DUMMY_TOKEN, { origin: ALLOWED_ORIGIN });
    check(
      "/session with a Turnstile-failing token returns 4xx",
      failReq.status >= 400 && failReq.status < 500,
      `got ${failReq.status}`
    );
    check(
      "the Turnstile-failure response has no client secret",
      failReq.body && failReq.body.client_secret === undefined,
      JSON.stringify(failReq.body)
    );
    check(
      "no mint log line appears after a Turnstile failure",
      !w2.out().includes("session created")
    );

    await w2.stop();

    // ---- Phase D: monthly budget cap (fresh KV, no OpenAI key needed) ----
    // The monthly counter is global (not per-IP). Reporting 300 minutes brings
    // it to MONTHLY_MINUTE_BUDGET; the monthly check runs before the daily
    // one, so /session 429s for every IP from here on.
    const w4 = await startInstance(await pickPort(), TURNSTILE_PASS_SECRET, "");
    const d = client(w4.base);

    const uMonth = await d.usageReq(MONTHLY_MINUTE_BUDGET);
    check(
      "/usage can report the full monthly budget in one go",
      uMonth.status === 200 && uMonth.body.minutes_remaining === 0,
      JSON.stringify(uMonth.body)
    );
    const monthlyCap = await d.sessionReq(DUMMY_TOKEN, { origin: ALLOWED_ORIGIN });
    check(
      "/session returns 429 for every IP once the monthly budget is reached",
      monthlyCap.status === 429,
      `got ${monthlyCap.status} ${JSON.stringify(monthlyCap.body)}`
    );
    check(
      "the monthly 429 carries the monthly-limit message",
      typeof monthlyCap.body?.error === "string" && /monthly/i.test(monthlyCap.body.error) && monthlyCap.body.client_secret === undefined,
      JSON.stringify(monthlyCap.body)
    );
    await w4.stop();

    if (!openaiKey) {
      console.error(
        "NOT RUN: OPENAI_API_KEY is not set (the real-mint and log-line checks need it; the Turnstile, caps, CORS and /usage checks above ran against the real runtime and the real Turnstile endpoint)"
      );
      process.exit(75);
    }

    // ---- Phase C: real mint against the OpenAI API (pass key, fresh KV) ----
    const w3 = await startInstance(await pickPort(), TURNSTILE_PASS_SECRET, openaiKey);
    const c = client(w3.base);

    const ok = await c.sessionReq(DUMMY_TOKEN_B, { origin: ALLOWED_ORIGIN });
    check("the non-browser dummy SDP is rejected by OpenAI", ok.status === 502,
      `got ${ok.status} ${JSON.stringify(ok.body)}`);
    check("the failed session has a plain error", typeof ok.body?.error === "string");

    // ---- logging: one line per created session, nothing sensitive ----
    await new Promise((r) => setTimeout(r, 700)); // let the log line flush
    const logOut = w3.out();
    check("failed session is not logged as created", !logOut.includes("session created"));
    check("the OpenAI API key is not logged", !logOut.includes(openaiKey));
    check(
      "the Turnstile secret is not logged",
      !logOut.includes(TURNSTILE_PASS_SECRET) && !logOut.includes(TURNSTILE_FAIL_SECRET)
    );
    check("no persona instructions are logged", !logOut.includes(TEST_INSTRUCTIONS));

    console.error(`\n${passed} check(s) passed`);
  } finally {
    for (const w of running) {
      if (w.child.exitCode === null) {
        await w.stop();
      }
    }
    rmSync(join(workerDir, ".dev.vars"), { force: true });
    if (process.exitCode) {
      for (const w of running) {
        console.error(`\n--- wrangler output (${w.base}) ---\n` + tail(w.out(), 40));
      }
    }
  }
}

main().catch((e) => {
  console.error("FAIL: " + (e?.stack || e));
  process.exit(1);
});
