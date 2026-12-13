// Voice interview backend for kirangaikwad.com.
//
// POST /session  Turnstile check -> caps -> create a GPT-Live WebRTC session
//                server-side (the browser's SDP offer in, the SDP answer out);
//                returns the answer with the remaining minutes.
// POST /usage    the page reports elapsed minutes; added to the per-IP daily
//                and the monthly counters in Workers KV.
//
// The browser never holds the OpenAI key: it sends its own SDP offer, and this
// worker is the only component that calls OpenAI's Live API. Secrets
// (OPENAI_API_KEY, TURNSTILE_SECRET) come from Worker secrets only.
// Logs: one line per created session (time, IP prefix, minutes remaining).
// No audio, SDP or transcripts are ever handled or logged.
import { INSTRUCTIONS, GREETING } from "./instructions.generated.js";

const ALLOWED_ORIGIN = "https://kirangaikwad.com";
const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const OPENAI_LIVE_SESSIONS_URL = "https://api.openai.com/v1/live/sessions";

const DAILY_MINUTE_CAP = 10; // conversation minutes per IP per UTC day
const SESSION_MINUTE_LIMIT = 10; // per-session limit, at most 10
const MAX_SDP_OFFER_BYTES = 64 * 1024; // the doc's example caps the offer here
const DEFAULT_MONTHLY_BUDGET = 300;

function json(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...extraHeaders },
  });
}

function corsHeaders(request) {
  const headers = { vary: "Origin" };
  if (request.headers.get("origin") === ALLOWED_ORIGIN) {
    headers["access-control-allow-origin"] = ALLOWED_ORIGIN;
    headers["access-control-allow-headers"] = "content-type";
    headers["access-control-allow-methods"] = "POST, OPTIONS, GET";
    headers["access-control-max-age"] = "86400";
  }
  return headers;
}

function utcStamp(date) {
  return date.toISOString();
}
function utcDay(date) {
  return date.toISOString().slice(0, 10);
}
function utcMonth(date) {
  return date.toISOString().slice(0, 7);
}

async function counter(env, key) {
  const raw = await env.USAGE.get(key);
  const n = raw === null ? 0 : Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function monthlyBudget(env) {
  const n = Number(env.MONTHLY_MINUTE_BUDGET);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MONTHLY_BUDGET;
}

// The visitor's IP. Cloudflare's edge sets the CF-Connecting-IP header
// authoritatively, overwriting any value a client sends, so it is not
// spoofable in production. `request.cf` carries no clientIp field in the
// bundled @cloudflare/workers-types, so the header is the supported source.
function clientIp(request) {
  const ip = (request.headers.get("cf-connecting-ip") || "").trim();
  return ip || "unknown";
}

// Never log the full IP: keep the /24 for IPv4, a short prefix otherwise.
function ipPrefix(ip) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    return ip.split(".").slice(0, 3).join(".");
  }
  return String(ip).slice(0, 8) || "unknown";
}

async function verifyTurnstile(env, token, ip) {
  const secret = env.TURNSTILE_SECRET;
  if (!secret) {
    return { ok: false, reason: "turnstile_not_configured" };
  }
  if (!token || typeof token !== "string" || token.length > 4096) {
    return { ok: false, reason: "missing_token" };
  }
  let resp;
  try {
    resp = await fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret, response: token, remoteip: ip }),
    });
  } catch {
    return { ok: false, reason: "turnstile_unreachable" };
  }
  if (!resp.ok) {
    return { ok: false, reason: "turnstile_error" };
  }
  const data = await resp.json().catch(() => null);
  if (!data || data.success !== true) {
    return { ok: false, reason: "token_rejected" };
  }
  return { ok: true };
}

// The browser-created SDP offer. It must be a non-empty string of a sane size
// before any session is created.
function validSdpOffer(body) {
  const sdp = body && body.sdp;
  if (typeof sdp !== "string" || sdp.trim().length === 0) return false;
  if (sdp.length > MAX_SDP_OFFER_BYTES) return false;
  return /^v=0\r?\n/.test(sdp) && /^m=audio /m.test(sdp) &&
    /^a=ice-ufrag:/m.test(sdp) && /^a=ice-pwd:/m.test(sdp) &&
    /^a=fingerprint:/m.test(sdp) && /^a=setup:actpass/m.test(sdp);
}

// Create the GPT-Live WebRTC session server-side. The worker is the only
// component that holds OPENAI_API_KEY; it sends the browser's offer plus the
// session configuration and returns the SDP answer for the browser to apply.
async function createLiveSession(env, sdp) {
  const body = {
    session: {
      model: env.LIVE_MODEL,
      instructions: INSTRUCTIONS,
      audio: { output: { voice: env.LIVE_VOICE } },
      delegation: {
        type: "responses",
        responses: { model: "gpt-5.6-terra", instructions: INSTRUCTIONS },
      },
      // A developer message seeds the greeting so the assistant opens the
      // conversation on its own, once the session has started.
      input: [
        {
          type: "message",
          role: "developer",
          content: [{ type: "input_text", text: GREETING }],
        },
      ],
    },
    transport: { type: "webrtc", sdp },
  };
  let resp;
  try {
    resp = await fetch(OPENAI_LIVE_SESSIONS_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.OPENAI_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0 };
  }
  const data = await resp.json().catch(() => null);
  if (
    !resp.ok ||
    !data ||
    !data.session ||
    typeof data.session.id !== "string" ||
    !data.transport ||
    typeof data.transport.sdp !== "string"
  ) {
    return { ok: false, status: resp.status };
  }
  return { ok: true, sessionId: data.session.id, answerSdp: data.transport.sdp };
}

async function handleSession(env, ip, body, cors) {
  const now = new Date();

  const turnstile = await verifyTurnstile(env, body && body.token, ip);
  if (!turnstile.ok) {
    return json(403, { error: "The Turnstile check did not pass. Please try again." }, cors);
  }

  if (!validSdpOffer(body)) {
    return json(400, { error: "An SDP offer is required to start a voice session." }, cors);
  }
  const sdp = body.sdp;

  const budget = monthlyBudget(env);
  const monthlyUsed = await counter(env, `month:${utcMonth(now)}`);
  if (monthlyUsed >= budget) {
    return json(429, {
      error: "The voice interview is at its monthly limit and will be back next month.",
    }, cors);
  }

  const dailyUsed = await counter(env, `day:${utcDay(now)}:${ip}`);
  if (dailyUsed >= DAILY_MINUTE_CAP) {
    return json(429, {
      error: "Today's voice interview limit (10 minutes) has been reached. Please come back tomorrow.",
    }, cors);
  }

  const live = await createLiveSession(env, sdp);
  if (!live.ok) {
    console.log(`session create failed at ${utcStamp(now)} ip=${ipPrefix(ip)} upstream_status=${live.status}`);
    return json(502, {
      error: "Could not start a voice session right now. Please try again.",
    }, cors);
  }

  const remainingMonthly = Math.max(0, budget - Math.floor(monthlyUsed));
  const remainingDaily = Math.max(0, DAILY_MINUTE_CAP - Math.floor(dailyUsed));
  const minuteLimit = Math.min(SESSION_MINUTE_LIMIT, remainingMonthly, remainingDaily);

  console.log(
    `session created at ${utcStamp(now)} ip=${ipPrefix(ip)} minutes_remaining=${remainingMonthly}`
  );

  return json(201, {
    session_id: live.sessionId,
    sdp: live.answerSdp,
    minute_limit: minuteLimit,
    minutes_remaining: remainingMonthly,
    minutes_remaining_today: remainingDaily,
  }, cors);
}

async function handleUsage(env, ip, body, cors) {
  const minutes = body && body.minutes;
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 0) {
    return json(400, { error: "minutes must be a non-negative whole number" }, cors);
  }

  const now = new Date();
  const dayKey = `day:${utcDay(now)}:${ip}`;
  const monthKey = `month:${utcMonth(now)}`;
  const [dailyUsed, monthlyUsed] = await Promise.all([
    counter(env, dayKey),
    counter(env, monthKey),
  ]);
  await Promise.all([
    env.USAGE.put(dayKey, String(dailyUsed + minutes)),
    env.USAGE.put(monthKey, String(monthlyUsed + minutes)),
  ]);

  return json(200, {
    ok: true,
    minutes: minutes,
    minutes_used_today: dailyUsed + minutes,
    minutes_remaining_today: Math.max(0, DAILY_MINUTE_CAP - (dailyUsed + minutes)),
    minutes_remaining: Math.max(0, monthlyBudget(env) - (monthlyUsed + minutes)),
  }, cors);
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    const ip = clientIp(request);
    let body = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }

    const path = new URL(request.url).pathname;
    if (path === "/session") {
      if (request.method !== "POST") {
        return json(405, { error: "method not allowed" }, cors);
      }
      return handleSession(env, ip, body, cors);
    }
    if (path === "/usage") {
      if (request.method !== "POST") {
        return json(405, { error: "method not allowed" }, cors);
      }
      return handleUsage(env, ip, body, cors);
    }
    if (path === "/health" && request.method === "GET") {
      return json(200, { ok: true }, cors);
    }
    return json(404, { error: "not found" }, cors);
  },
};
