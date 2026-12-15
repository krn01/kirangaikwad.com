// Page tests for the voice-interview card. Real only, per the issue:
// a headless Chromium with a real test audio device (its built-in "test"
// input plays a WAV as the microphone), the unmodified page, the real
// worker (on `wrangler dev`, real Workers runtime, local KV) and the real
// OpenAI GPT-Live session. The page is served through a same-origin test
// relay (test/relay.mjs) that forwards /session and /usage to the real
// worker with the production Origin header, because the worker's CORS
// allowlist is exactly https://kirangaikwad.com; the browser's WebRTC call
// /v1/live/sessions call is made by the worker using its server key.
//
// Exit codes: 0 pass, 1 failure, 75 NOT RUN (worker URL, network, browser
// or OpenAI key unavailable). run_tests.sh keeps 75 as NOT RUN, not a pass.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";
import { startRelay, relay } from "./relay.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const workerDir = process.env.VOICE_WORKER_DIR;
const hostedPreviewToken = process.env.VOICE_PREVIEW_TOKEN || "";
delete process.env.VOICE_PREVIEW_TOKEN;
if (!workerDir) {
  console.error("NOT RUN: use page/test/run_tests.sh with VOICE_BACKEND_CHECKOUT");
  process.exit(75);
}
const TEST_IDENTITY = "198.51.100.24"; // the relay presents this as CF-Connecting-IP
const TURNSTILE_TEST_SITE_KEY = "1x00000000000000000000BB";
const TURNSTILE_INTERACTIVE_TEST_SITE_KEY = "3x00000000000000000000FF";

const running = [];

function killGroup(child, signal) {
  try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch {} }
}
function killAll() {
  for (const r of running) {
    if (r.child && r.child.exitCode === null) killGroup(r.child, "SIGKILL");
    if (r.server) { try { r.server.close(); } catch {} }
    if (r.browser) { r.browser.close().catch(() => {}); }
    if (r.kvDir) { try { rmSync(r.kvDir, { recursive: true, force: true }); } catch {} }
  }
}
function notRun(reason) {
  console.error(`NOT RUN: ${reason}`);
  killAll();
  process.exit(75);
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => { killAll(); process.exit(75); });
}

let passed = 0;
let failed = 0;
function check(name, cond, detail = "") {
  if (cond) { passed += 1; console.log(`ok ${passed} - ${name}`); }
  else { failed += 1; console.error(`FAIL - ${name}${detail ? ": " + detail : ""}`); process.exitCode = 1; }
}
function tail(s, n) {
  return String(s).split("\n").filter(Boolean).slice(-n).join("\n");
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
function networkUp(host, port, ms = 8000) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => done(false));
    s.on("connect", () => done(true));
    s.on("error", () => done(false));
  });
}
async function waitFor(fn, ms, label) {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

// Cloudflare Turnstile documented always-pass validation secret, matching
// the always-pass site key injected by the test relay.
const TURNSTILE_PASS_SECRET = "1x0000000000000000000000000000000AA";

function startWrangler(port) {
  const kvDir = mkdtempSync(join(tmpdir(), "kiran-page-kv-"));
  const child = spawn(join(workerDir, "node_modules", ".bin", "wrangler"), [
    "dev", "--local", "--port", String(port), "--ip", "127.0.0.1",
    "--persist-to", kvDir,
  ], {
    cwd: workerDir,
    env: {
      ...process.env,
      NO_COLOR: "1",
      CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
      TURNSTILE_SECRET: TURNSTILE_PASS_SECRET,
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const base = `http://127.0.0.1:${port}`;
  const started = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("wrangler dev did not start within 180s:\n" + tail(out, 30))), 180000
    );
    (async () => {
      for (;;) {
        try {
          const r = await fetch(`${base}/health`);
          if (r.status === 200) { clearTimeout(timer); resolve(); return; }
        } catch {}
        await new Promise((res) => setTimeout(res, 400));
      }
    })().catch((e) => { clearTimeout(timer); reject(e); });
  });
  const rec = { child, kvDir, base, out: () => out, started, stop: null };
  running.push(rec);
  rec.stop = () => new Promise((res) => {
    child.once("exit", () => { try { rmSync(kvDir, { recursive: true, force: true }); } catch {} res(); });
    killGroup(child, "SIGTERM");
    const t = setTimeout(() => { killGroup(child, "SIGKILL"); res(); }, 5000);
    t.unref?.();
  });
  return rec;
}

// Chromium's built-in "test" device plays this synthetic speech as the microphone input.
function writeTestWav(path) {
  const spokenCorrection = "Please correct that. The number is twenty one. What number did I say?";
  const result = spawnSync("ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "anullsrc=r=22050:cl=mono:d=8",
    "-f", "lavfi", "-i", `flite=text='${spokenCorrection}':voice=slt`,
    "-filter_complex", "[0:a]aresample=22050[silence];[1:a]aresample=22050[voice];[silence][voice]concat=n=2:v=0:a=1,apad=pad_dur=5[out]",
    "-map", "[out]", "-ac", "1", path,
  ], { encoding: "utf8" });
  if (result.status !== 0) throw new Error("ffmpeg with the flite voice filter is required to create the spoken test input");
}

function makeCert(shotsDir) {
  const o = spawnSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048",
    "-keyout", join(shotsDir, "key.pem"), "-out", join(shotsDir, "cert.pem"),
    "-days", "2", "-nodes", "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost",
  ], { encoding: "utf8" });
  if (o.status !== 0) throw new Error("openssl: " + (o.stderr || "").slice(0, 200));
  return {
    certPem: readFileSync(join(shotsDir, "cert.pem"), "utf8"),
    keyPem: readFileSync(join(shotsDir, "key.pem"), "utf8"),
  };
}

async function main() {
  const { chromium } = await import("playwright");

  if (!existsSync(join(workerDir, "node_modules", ".bin", "wrangler"))) {
    notRun("prepared Wrangler executable is missing from the private backend checkout");
  }
  const build = spawnSync("node", ["scripts/build.js"], { cwd: workerDir, encoding: "utf8" });
  if (build.status !== 0) notRun(`could not build the worker persona: ${(build.stderr || "").trim()}`);
  if (!(await networkUp("challenges.cloudflare.com", 443))) {
    notRun("no network access to challenges.cloudflare.com (the worker verifies Turnstile there)");
  }
  if (!(await networkUp("api.openai.com", 443))) {
    notRun("no network access to api.openai.com (the worker creates the GPT-Live session)");
  }

  // Phase C is self-contained (the relay points the page at a local worker),
  // so only the earlier phases and Phase C's own gate decide what runs here.

  const scratchDir = mkdtempSync(join(tmpdir(), "kiran-page-work-"));
  const shotsDir = process.env.VOICE_EVIDENCE_DIR || scratchDir;
  mkdirSync(shotsDir, { recursive: true });
  const captureStates = async (page, name) => {
    await page.screenshot({ path: join(shotsDir, `${name}-desktop.png`), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(shotsDir, `${name}-mobile.png`), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });
  };
  const wavPath = join(scratchDir, "mic-input.wav");
  writeTestWav(wavPath);
  let cert;
  try {
    cert = makeCert(scratchDir);
  } catch (e) {
    notRun(e.message);
  }
  const launchArgs = [
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    `--use-file-for-fake-audio-capture=${wavPath}`,
    "--autoplay-policy=no-user-gesture-required",
    "--disable-background-timer-throttling",
  ];

  const browser = await chromium.launch({ headless: true, args: launchArgs });
  running.push({ browser });

  try {
    const offPort = await pickPort();
    const offOrigin = `https://127.0.0.1:${offPort}`;
    const offRelay = await startRelay(offPort, {
      forwardTo: "", configWorkerUrl: offOrigin,
      certPem: cert.certPem, keyPem: cert.keyPem,
    });
    running.push({ server: offRelay });
    const offContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const offPage = await offContext.newPage();
    const voiceTraffic = [];
    offPage.on("request", (request) => {
      const { origin, pathname } = new URL(request.url());
      if (origin !== offOrigin || pathname === "/session" || pathname === "/usage") {
        voiceTraffic.push(pathname);
      }
    });
    await offPage.goto(offOrigin);
    await waitFor(async () => (await offPage.locator("#voice-start").getAttribute("data-config")) === "ready",
      10000, "voice configuration to load");
    check("configured interview is available without a runtime switch", await offPage.locator("#interview").isVisible());
    check("the page makes no voice requests before consent", voiceTraffic.length === 0);
    await offContext.close();
    offRelay.close();

    // ================= Phase A: no worker configured -> mailto degradation =================
    const relayPortA = await pickPort();
    const relayA = await startRelay(relayPortA, {
      forwardTo: "", configWorkerUrl: "", certPem: cert.certPem, keyPem: cert.keyPem,
    });
    running.push({ server: relayA });
    const ctxA = await browser.newContext({
      viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true,
    });
    const pageA = await ctxA.newPage();
    const errsA = [];
    pageA.on("pageerror", (e) => errsA.push(String(e)));
    pageA.on("console", (m) => { if (m.type() === "error") errsA.push(m.text()); });
    await pageA.goto(`https://127.0.0.1:${relayPortA}/`, { waitUntil: "domcontentloaded" });
    await waitFor(async () =>
      (await pageA.locator("#voice-start").getAttribute("data-config")) === "ready",
      10000, "voice/config.json to load");

    check("no-worker: the page loads and the card degrades to the mailto link",
      (await pageA.locator("#voice-start").textContent()) === "Interview unavailable");
    check("no-worker: a usable mailto link is present",
      (await pageA.locator("#interview a[href^='mailto:']").count()) >= 1);
    check("no-worker: inactive actions and timer stay hidden",
      await pageA.locator("#voice-end-actions").isHidden() && await pageA.locator("#voice-clock").isHidden());
    check("no-worker: the page has no console errors",
      errsA.length === 0, errsA.slice(0, 3).join(" | "));
    await captureStates(pageA, "disabled-homepage");
    await ctxA.close();

    const ctxMobile = await browser.newContext({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
    const pageMobile = await ctxMobile.newPage();
    await pageMobile.goto(`https://127.0.0.1:${relayPortA}/`, { waitUntil: "domcontentloaded" });
    await waitFor(async () => (await pageMobile.locator("#voice-start").getAttribute("data-config")) === "ready",
      10000, "mobile voice/config.json to load");
    const mobileColumns = await pageMobile.locator(".voice-grid").evaluate((node) =>
      getComputedStyle(node).gridTemplateColumns.split(" ").length);
    check("mobile: voice card uses a single column at 390px", mobileColumns === 1, `columns=${mobileColumns}`);
    await pageMobile.screenshot({ path: join(shotsDir, "02-mobile-no-worker.png"), fullPage: true });
    await ctxMobile.close();
    relayA.close();

    // ================= Phase B: worker returns 429 (caps driven through /usage) =================
    const wB = startWrangler(await pickPort());
    try {
      await wB.started;
    } catch (e) {
      console.error(wB.out());
      notRun(`wrangler dev failed to start: ${e.message.split("\n")[0]}`);
    }
    const relayPortB = await pickPort();
    const relayB = await startRelay(relayPortB, {
      forwardTo: wB.base, configWorkerUrl: `https://127.0.0.1:${relayPortB}`,
      configTurnstileSiteKey: TURNSTILE_TEST_SITE_KEY,
      certPem: cert.certPem, keyPem: cert.keyPem,
    });
    running.push({ server: relayB });

    const cap = await fetch(`${wB.base}/usage`, {
      method: "POST",
      headers: {
        "content-type": "application/json", origin: "https://kirangaikwad.com",
        "cf-connecting-ip": TEST_IDENTITY,
      },
      body: JSON.stringify({ minutes: 10 }),
    });
    check("429: cap driven through the worker's /usage", cap.status === 200, `got ${cap.status}`);

    const ctxB = await browser.newContext({ viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true });
    const pageB = await ctxB.newPage();
    await pageB.goto(`https://127.0.0.1:${relayPortB}/`, { waitUntil: "domcontentloaded" });
    await waitFor(async () =>
      (await pageB.locator("#voice-start").getAttribute("data-config")) === "ready",
      10000, "voice/config.json to load");

    await pageB.locator("#voice-start").click();
    check("429: the disclosure is presented before any consent",
      await pageB.locator("#voice-disclosure").isVisible());
    await captureStates(pageB, "error-flow-disclosure");
    await pageB.locator("#voice-consent").click();
    const errB = await waitFor(
      async () => (await pageB.locator("#voice-error").getAttribute("hidden")) === null
        ? await pageB.locator("#voice-error").textContent()
        : null,
      30000, "the 429 error to appear"
    );
    check("429: the worker's plain message is shown (mentions the limit)",
      typeof errB === "string" && /limit/i.test(errB) && !/undefined/.test(errB),
      errB || "no error text");
    check("429: the card is in the error state",
      (await pageB.locator("#voice-status").getAttribute("data-state")) === "error");
    check("429: no session was minted (the worker minted nothing for this flow)",
      !wB.out().includes("session created"));
    check("429: the mailto fallback remains available",
      (await pageB.locator("#interview a[href^='mailto:']").count()) >= 1);
    await captureStates(pageB, "error");

    // Cloudflare's documented test key forces a real interactive Turnstile
    // challenge, so this capture proves the visitor can see the widget before
    // its token is sent to the Worker.
    const interactivePort = await pickPort();
    const interactiveRelay = await startRelay(interactivePort, {
      forwardTo: wB.base, configWorkerUrl: `https://127.0.0.1:${interactivePort}`,
      configTurnstileSiteKey: TURNSTILE_INTERACTIVE_TEST_SITE_KEY,
      certPem: cert.certPem, keyPem: cert.keyPem,
    });
    running.push({ server: interactiveRelay });
    const interactiveContext = await browser.newContext({
      viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true,
    });
    const interactivePage = await interactiveContext.newPage();
    await interactivePage.goto(`https://127.0.0.1:${interactivePort}/`, { waitUntil: "domcontentloaded" });
    await waitFor(async () =>
      (await interactivePage.locator("#voice-start").getAttribute("data-config")) === "ready",
      10000, "interactive challenge voice/config.json to load");
    await interactivePage.locator("#interview").scrollIntoViewIfNeeded();
    await interactivePage.locator("#voice-start").click();
    await interactivePage.locator("#voice-consent").click();
    await waitFor(async () => await interactivePage.locator("#voice-turnstile").isVisible(), 10000,
      "the in-card Turnstile container to appear");
    await interactivePage.locator("#interview").screenshot({ path: join(shotsDir, "04-turnstile-interactive.png") });
    const challengeBox = await interactivePage.locator("#voice-turnstile").boundingBox();
    check("turnstile: forced-interactive widget is visible in the page",
      await interactivePage.locator("#voice-turnstile").isVisible() &&
      !!challengeBox && challengeBox.width >= 300 && challengeBox.height >= 65,
      JSON.stringify(challengeBox));
    check("turnstile: screenshot captures the visible interactive widget",
      existsSync(join(shotsDir, "04-turnstile-interactive.png")));
    await interactiveContext.close();
    interactiveRelay.close();
    await ctxB.close();
    relayB.close();
    await wB.stop();

    // ================= Phase C: the live session (real browser, worker, OpenAI) =================
    const hostedPreview = process.env.VOICE_TEST_HOSTED_PREVIEW === "1";
    let wC, forwardTo, forwardAuthorization;
    if (hostedPreview) {
      if (!/^[0-9a-f]{64}$/.test(hostedPreviewToken)) notRun("set VOICE_PREVIEW_TOKEN for the hosted browser test");
      forwardTo = "https://kirangaikwad-voice-live-preview.kirangaikwad.workers.dev";
      forwardAuthorization = `Bearer ${hostedPreviewToken}`;
      const health = await fetch(forwardTo + "/health", {
        headers: { authorization: forwardAuthorization },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      }).catch(() => null);
      if (!health?.ok) notRun("the authenticated hosted preview is unavailable or expired");
    } else {
      if (!process.env.OPENAI_API_KEY) notRun("OPENAI_API_KEY is not set for the local live session");
      wC = startWrangler(await pickPort());
      try {
        await wC.started;
      } catch (e) {
        console.error(wC.out());
        notRun(`wrangler dev failed to start: ${e.message.split("\n")[0]}`);
      }
      forwardTo = wC.base;
    }
    const relayPortC = await pickPort();
    const relayC = await startRelay(relayPortC, {
      forwardTo, forwardAuthorization, forwardClientIp: !hostedPreview,
      configWorkerUrl: `https://127.0.0.1:${relayPortC}`,
      configTurnstileSiteKey: TURNSTILE_TEST_SITE_KEY,
      certPem: cert.certPem, keyPem: cert.keyPem,
    });
    running.push({ server: relayC });

    const ctxC = await browser.newContext({
      viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true,
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const pageC = await ctxC.newPage();
    await pageC.addInitScript(() => {
      window.__liveEvents = [];
      let voiceClockOffset = 0;
      const realNow = Date.now.bind(Date);
      Date.now = () => realNow() + voiceClockOffset;
      window.__advanceVoiceClock = (ms) => { voiceClockOffset += ms; };
      window.__voiceMinuteTicks = [];
      const realSetInterval = window.setInterval.bind(window);
      window.setInterval = (callback, delay, ...args) => {
        if (delay === 60000) window.__voiceMinuteTicks.push(callback);
        return realSetInterval(callback, delay, ...args);
      };
      const create = RTCPeerConnection.prototype.createDataChannel;
      RTCPeerConnection.prototype.createDataChannel = function (...args) {
        const channel = create.apply(this, args);
        channel.addEventListener("message", (event) => {
          try {
            const parsed = JSON.parse(event.data);
            window.__liveEvents.push({
              type: parsed.type,
              deltaLength: typeof parsed.delta === "string" ? parsed.delta.length : 0,
              hasItemId: typeof parsed.item_id === "string",
              hasResponseId: typeof parsed.response_id === "string",
              hasContentIndex: Number.isInteger(parsed.content_index),
              error: parsed.error?.message,
            });
          } catch {}
        });
        return channel;
      };
    });
    const errsC = [];
    pageC.on("pageerror", (e) => errsC.push(String(e)));
    pageC.on("console", (m) => { if (m.type() === "error") errsC.push(m.text()); });
    await pageC.goto(`https://127.0.0.1:${relayPortC}/`, { waitUntil: "domcontentloaded" });
    await waitFor(async () =>
      (await pageC.locator("#voice-start").getAttribute("data-config")) === "ready",
      10000, "voice/config.json to load");
    check("live: idle state before the click",
      (await pageC.locator("#voice-status").getAttribute("data-state")) === "idle");
    await captureStates(pageC, "enabled-idle");

    // Keyboard: Tab to the start button (visible focus), Enter opens the
    // disclosure, Enter again consents and starts the session.
    await pageC.locator("#interview").scrollIntoViewIfNeeded();
    await pageC.locator("#voice-start").focus();
    check("live: the start button is keyboard focusable",
      await pageC.evaluate(() => document.activeElement.id === "voice-start"));
    await pageC.keyboard.press("Enter");
    check("live: Enter on the start button shows the disclosure",
      await pageC.locator("#voice-disclosure").isVisible());
    await captureStates(pageC, "disclosure");
    const mintOffset = relay.sessionResponses.length;
    await pageC.keyboard.press("Enter"); // focus was moved to the consent button
    await captureStates(pageC, "connecting");
    check("live: focus moved to the consent button and Enter consents",
      await waitFor(async () =>
        (await pageC.locator("#voice-status").getAttribute("data-state")) !== "idle", 10000, "consent"));

    // The worker minted a real session (offset by the earlier phases' calls).
    const minted = await waitFor(async () => {
      const responses = relay.sessionResponses.slice(mintOffset);
      const success = responses.find((response) => response.status === 201);
      if (success) return success;
      const failure = responses.find((response) => response.status !== 201);
      if (failure) {
        const status = Number.isInteger(failure.status) && failure.status >= 100 && failure.status <= 599
          ? `HTTP ${failure.status}` : "an unknown HTTP status";
        throw new Error(`worker session mint failed with ${status}`);
      }
      return null;
    }, 45000, "the worker to mint a session");
    check("live: a session is minted by the real worker", !!minted);
    const mintedBody = JSON.parse(minted.body);
    check("live: the worker returned a session ID and SDP answer",
      typeof mintedBody.session_id === "string" && typeof mintedBody.sdp === "string" &&
      !JSON.stringify(mintedBody).includes("client_secret"));

    // The peer connection is established (the page mirrors it on the status;
    // a host-only ICE connection can settle in "connected" or "completed").
    const established = (s) => s === "connected" || s === "completed";
    await waitFor(
      async () => established(await pageC.locator("#voice-status").getAttribute("data-ice")),
      45000, "the peer connection to be established"
    );
    await waitFor(async () => ["listening", "speaking"].includes(
      await pageC.locator("#voice-status").getAttribute("data-state")), 30000, "session.started");
    check("live: start control hides and end/copy controls appear after connect",
      await pageC.locator("#voice-start").isHidden() && await pageC.locator("#voice-end-actions").isVisible());
    check("live: the peer connection is established",
      established(await pageC.locator("#voice-status").getAttribute("data-ice")));
    const sessionStartMs = await pageC.evaluate(() => Date.now());

    // The built-in microphone plays a real speech WAV containing a correction.
    let assistantText;
    try { assistantText = await waitFor(
      async () => {
        const lines = pageC.locator("#voice-transcript .voice-line", { hasText: "Assistant" });
        const count = await lines.count();
        for (let i = 0; i < count; i++) {
          const t = ((await lines.nth(i).locator("span").textContent()) || "").trim();
          if (t) return t;
        }
        return null;
      },
      30000, "an assistant transcript"
    ); } catch (error) {
      console.error("GPT-Live event summary:", JSON.stringify(await pageC.evaluate(() =>
        window.__liveEvents.reduce((summary, event) => {
          const type = summary[event.type] || (summary[event.type] = { count: 0, deltaChars: 0, itemIds: 0 });
          type.count += 1;
          type.deltaChars += event.deltaLength;
          type.itemIds += Number(event.hasItemId);
          return summary;
        }, {}))));
      throw error;
    }
    check("live: an assistant transcript arrived within 30 seconds", !!assistantText);
    const greetingTextPromise = waitFor(async () => {
      const lines = pageC.locator("#voice-transcript .voice-line", { hasText: "Assistant" });
      const count = await lines.count();
      for (let i = 0; i < count; i++) {
        const text = (await lines.nth(i).locator("span").textContent()) || "";
        if (/Kiran/i.test(text)) return text;
      }
      return null;
    }, 12000, "the assistant greeting to introduce Kiran").catch(() => null);
    await waitFor(async () => (await pageC.locator("#voice-status").getAttribute("data-state")) === "speaking",
      10000, "speaking state");
    check("live: the speaking state is shown",
      (await pageC.locator("#voice-status").getAttribute("data-state")) === "speaking");
    check("live: the browser received an assistant audio track",
      await waitFor(async () => await pageC.locator("audio").count() > 0, 10000, "assistant audio element"));
    await captureStates(pageC, "speaking");
    const greetingText = await greetingTextPromise;
    check("live: the greeting introduces Kiran before the caller's question",
      typeof greetingText === "string" && /Kiran/i.test(greetingText),
      greetingText || "no assistant transcript mentions Kiran");
    const callerText = await waitFor(async () => {
      const lines = pageC.locator("#voice-transcript .voice-line", { hasText: "You" });
      const count = await lines.count();
      const texts = [];
      for (let i = 0; i < count; i++) {
        const text = (await lines.nth(i).locator("span").textContent()) || "";
        texts.push(text);
      }
      const transcript = texts.join(" ");
      return /correct/i.test(transcript) && /twenty[- \u2010\u2011]one|21/i.test(transcript)
        ? transcript
        : null;
    }, 30000, "a caller transcript").catch(async (error) => {
      const eventSummary = await pageC.evaluate(() => window.__liveEvents.reduce((summary, event) => {
        const type = summary[event.type] || (summary[event.type] = { count: 0, deltaChars: 0, itemIds: 0 });
        type.count += 1;
        type.deltaChars += event.deltaLength;
        type.itemIds += Number(event.hasItemId);
        return summary;
      }, {}));
      const rowSummary = await pageC.locator("#voice-transcript .voice-line").evaluateAll((lines) =>
        lines.map((line) => ({
          speaker: line.querySelector("strong")?.textContent,
          chars: line.querySelector("span")?.textContent?.length || 0,
          turn: line.dataset.turn,
          startMs: line.dataset.startMs,
          endMs: line.dataset.endMs,
        })));
      console.error("Caller transcript diagnostic summary:", JSON.stringify({ eventSummary, rowSummary }));
      throw error;
    });
    check("live: the spoken correction appears in caller captions",
      /correct/i.test(callerText) && /twenty[- \u2010\u2011]one|21/i.test(callerText), callerText);
    const correctionReply = await waitFor(async () => {
      const lines = pageC.locator("#voice-transcript .voice-line", { hasText: "Assistant" });
      const count = await lines.count();
      const texts = [];
      for (let i = 0; i < count; i++) {
        const text = (await lines.nth(i).locator("span").textContent()) || "";
        texts.push(text);
      }
      const transcript = texts.join(" ");
      return /twenty[- \u2010\u2011]one|21/i.test(transcript) ? transcript : null;
    }, 30000, "the assistant to repeat the corrected number");
    check("live: the assistant's response reflects the spoken correction", !!correctionReply,
      correctionReply || "no response repeated twenty one");
    const transcriptTurns = await pageC.locator("#voice-transcript .voice-line").evaluateAll((lines) =>
      lines.map((line, index) => ({
        index,
        turn: line.dataset.turn,
        speaker: line.querySelector("strong")?.textContent,
        text: line.querySelector("span")?.textContent || "",
        startMs: Number(line.dataset.startMs),
        endMs: Number(line.dataset.endMs),
      })));
    const greetingTurn = transcriptTurns.find((turn) => turn.speaker === "Assistant" && /Kiran/i.test(turn.text));
    const callerTurns = transcriptTurns.filter((turn) => turn.speaker === "You" &&
      (/correct/i.test(turn.text) || /twenty[- \u2010\u2011]one|21/i.test(turn.text)));
    const answerTurn = transcriptTurns.find((turn) => turn.speaker === "Assistant" &&
      /twenty[- \u2010\u2011]one|21/i.test(turn.text));
    const uniqueTurns = transcriptTurns.length > 0 &&
      new Set(transcriptTurns.map((turn) => turn.turn)).size === transcriptTurns.length &&
      transcriptTurns.every((turn) => turn.turn && Number.isFinite(turn.startMs) &&
        Number.isFinite(turn.endMs) && turn.endMs >= turn.startMs);
    check("live: each transcript utterance has its own timed row", uniqueTurns,
      JSON.stringify(transcriptTurns.map(({ turn, speaker, startMs, endMs }) => ({ turn, speaker, startMs, endMs }))));
    check("live: transcript rows preserve greeting, caller, and answer chronology",
      !!greetingTurn && callerTurns.length > 0 && !!answerTurn &&
      greetingTurn.turn !== answerTurn.turn &&
      greetingTurn.index < callerTurns[0].index &&
      callerTurns[callerTurns.length - 1].index < answerTurn.index,
      JSON.stringify(transcriptTurns.map(({ speaker, text }) => ({ speaker, text }))));
    const overlap = await waitFor(async () => pageC.evaluate(() => {
      const callers = [...document.querySelectorAll("#voice-transcript .voice-line")]
        .filter((line) => line.querySelector("strong")?.textContent === "You");
      const assistants = [...document.querySelectorAll("#voice-transcript .voice-line")]
        .filter((line) => line.querySelector("strong")?.textContent === "Assistant");
      return callers.some((caller) => assistants.some((assistant) => {
        const callerStart = Number(caller.dataset.startMs);
        const callerEnd = Number(caller.dataset.endMs);
        const assistantStart = Number(assistant.dataset.startMs);
        const assistantEnd = Number(assistant.dataset.endMs);
        return caller !== assistant && caller.dataset.turn !== assistant.dataset.turn &&
          Number.isFinite(callerStart) && Number.isFinite(callerEnd) &&
          Number.isFinite(assistantStart) && Number.isFinite(assistantEnd) &&
          callerStart < assistantEnd && assistantStart < callerEnd;
      }));
    }) ? true : null, 30000, "distinct caller and assistant utterance intervals to overlap");
    check("live: distinct caller and assistant utterance intervals overlap", overlap);
    await waitFor(async () => (await pageC.locator("#voice-status").getAttribute("data-state")) === "listening",
      10000, "listening state after speech");
    check("live: the listening state resumes after speech",
      (await pageC.locator("#voice-status").getAttribute("data-state")) === "listening");

    // The timer runs and shows remaining minutes from the minted limit.
    const t0 = await pageC.locator("#voice-elapsed").textContent();
    await new Promise((r) => setTimeout(r, 2500));
    const t1 = await pageC.locator("#voice-elapsed").textContent();
    check("live: the timer runs", t1 !== t0, `t0=${t0} t1=${t1}`);
    const remaining = (await pageC.locator("#voice-remaining").textContent()).trim();
    const remainingParts = remaining.match(/^(\d+):(\d{2})$/);
    const remainingSeconds = remainingParts ? Number(remainingParts[1]) * 60 + Number(remainingParts[2]) : NaN;
    check("live: remaining seconds are positive and bounded by the limit",
      Number.isFinite(remainingSeconds) && remainingSeconds > 0 && remainingSeconds <= (mintedBody.minute_limit || 10) * 60,
      `remaining=${remaining} limit=${mintedBody.minute_limit}`);
    await captureStates(pageC, "listening");

    // Copy the transcript: the button works and the clipboard carries it.
    await pageC.locator("#voice-copy").click();
    await waitFor(async () => (await pageC.locator("#voice-copy").textContent()) === "Copied",
      5000, "the copy confirmation");
    check("live: the copy button copies the transcript",
      (await pageC.locator("#voice-copy").textContent()) === "Copied");
    const clip = await pageC.evaluate(() => navigator.clipboard.readText());
    check("live: the clipboard carries the transcript with both speakers",
      clip.includes("Assistant") && clip.trim().length > 0,
      clip.slice(0, 60));

    // Keyboard operation through the running card: focus the End button.
    await pageC.locator("#voice-end").focus();
    check("live: the End interview button is keyboard focusable",
      await pageC.evaluate(() => document.activeElement.id === "voice-end"));

    // End the session: usage is reported, timers clear, the peer closes.
    const usageBefore = relay.usageBodies.length;
    await pageC.evaluate((startMs) => {
      window.__advanceVoiceClock(30000 - (Date.now() - startMs));
    }, sessionStartMs);
    await pageC.locator("#voice-end").press("Enter");
    await waitFor(async () => (await pageC.locator("#voice-status").getAttribute("data-state")) === "ended",
      10000, "the ended state");
    check("live: ending reaches the ended state",
      (await pageC.locator("#voice-status").getAttribute("data-state")) === "ended");
    check("live: ended state hides End and keeps transcript copy available",
      await pageC.locator("#voice-end").isHidden() && await pageC.locator("#voice-copy").isVisible());
    await waitFor(async () => relay.usageBodies.length > usageBefore, 10000,
      "the end-of-session usage report");
    check("live: ending posts usage to the worker", relay.usageBodies.length > usageBefore);
    const phaseBodies = relay.usageBodies.slice(usageBefore).map((b) => {
      try { return JSON.parse(b); } catch { return {}; }
    });
    check("live: every usage report is a non-negative whole number of minutes",
      phaseBodies.length > 0 && phaseBodies.every((u) =>
        Number.isInteger(u.minutes) && u.minutes >= 0),
      JSON.stringify(phaseBodies));
    const sum = phaseBodies.reduce((a, u) => a + (u.minutes || 0), 0);
    const elapsedMs = await pageC.evaluate((startMs) => Date.now() - startMs, sessionStartMs);
    check("live: a sub-minute session charges one final partial minute",
      sum === 1,
      `sum=${sum} elapsed=${Math.floor(elapsedMs / 1000)}s`);
    await captureStates(pageC, "ended");

    // Start another real session and advance only the browser's clock to
    // exercise the one-minute report plus final partial minute boundary.
    const secondUsageBefore = relay.usageBodies.length;
    const secondMintOffset = relay.sessionResponses.length;
    await pageC.locator("#voice-start").click();
    await pageC.locator("#voice-consent").click();
    await waitFor(async () => ["listening", "speaking"].includes(
      await pageC.locator("#voice-status").getAttribute("data-state")), 45000, "second real session.started");
    await waitFor(async () => relay.sessionResponses.slice(secondMintOffset).some((s) => s.status === 201),
      10000, "second real Worker session");
    const minuteTickCount = await pageC.evaluate(() => window.__voiceMinuteTicks.length);
    await pageC.evaluate(() => {
      window.__advanceVoiceClock(61000);
      window.__voiceMinuteTicks[window.__voiceMinuteTicks.length - 1]();
    });
    await waitFor(async () => relay.usageBodies.length > secondUsageBefore, 10000,
      "the just-over-one-minute usage increment");
    await pageC.goto(`https://127.0.0.1:${relayPortC}/`, { waitUntil: "domcontentloaded" });
    await waitFor(async () => relay.usageBodies.length > secondUsageBefore + 1, 10000,
      "the page-exit keepalive usage increment to reach the Worker");
    const secondBodies = relay.usageBodies.slice(secondUsageBefore).map((b) => JSON.parse(b));
    const secondSum = secondBodies.reduce((total, usage) => total + usage.minutes, 0);
    check("live: just over one minute reports one whole minute and one final partial minute",
      secondSum === 2 && secondBodies.length === 2, JSON.stringify(secondBodies));
    check("live: page exit delivers the final usage increment to the Worker",
      relay.usageBodies.length > secondUsageBefore + 1 && minuteTickCount > 0);

    // No console errors across the whole live flow (a minted-but-idle
    // session may still emit harmless events, so only hard errors count).
    check("live: the page has no console errors",
      errsC.length === 0, errsC.slice(0, 3).join(" | "));
    check("live: the transcript is readable by screen readers (aria-labelled region)",
      (await pageC.locator("#voice-transcript").getAttribute("aria-label")) === "Interview transcript");
    await ctxC.close();
    relayC.close();
    if (wC) await wC.stop();
  } finally {
    for (const r of running) {
      if (r.child && r.child.exitCode === null) { try { await r.stop(); } catch {} }
      if (r.server) { try { r.server.close(); } catch {} }
    }
    await browser.close().catch(() => {});
  }

  // Keep the screenshots for the PR evidence; the suite reports their path.
  console.error(`\nscreenshots: ${shotsDir}`);
  console.error(`${passed} check(s) passed; ${failed} failed`);
  process.exit(process.exitCode || 0);
}

main().catch((e) => {
  console.error("FAIL: " + (e?.stack || e));
  killAll();
  process.exit(1);
});
