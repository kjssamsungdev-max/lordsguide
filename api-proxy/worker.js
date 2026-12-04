// ═══════════════════════════════════════════════════════════════════════════
// LORDSGUIDE — Cloudflare Worker API Proxy v3
// Keeps ANTHROPIC_API_KEY server-side + MONTHLY BUDGET KILL SWITCH.
//
// Setup (one-time):
//   npx wrangler kv namespace create USAGE_KV
//   → paste the returned id into wrangler.toml kv_namespaces binding
// Deploy: cd api-proxy && npx wrangler deploy
// Secret: npx wrangler secret put ANTHROPIC_API_KEY
// Budget: set MONTHLY_CALL_CAP var in wrangler.toml (default 3000)
//
// The proxy accepts exactly one request shape:
//   { model, max_tokens, system?, messages: [{ role, content }] }
// Anything else is rejected — no other field is forwarded to Anthropic.
// ═══════════════════════════════════════════════════════════════════════════

const ALLOWED_ORIGINS = [
  'https://lordsguide.com',
  'https://www.lordsguide.com',
  'https://lordsguide.pages.dev',
  'http://localhost:3000',
  'http://localhost:5173',
];

const ALLOWED_MODELS = ['claude-sonnet-4-6', 'claude-haiku-4-5-20251001'];

// ── Request shape limits — a browser can send anything, so cap it here ──
const MAX_BODY_BYTES = 262144; // 256 KB
const MAX_SYSTEM_CHARS = 30000;
const MAX_MESSAGES = 8;
const MAX_MESSAGE_CHARS = 60000;
const MAX_TOKENS = 4096;

const RATE_LIMIT_MAP = new Map();
const RATE_LIMIT_MAX = 60;
const RATE_LIMIT_WINDOW = 60000;
const DEFAULT_MONTHLY_CAP = 3000; // ~$60-90 worst case at blended Haiku/Sonnet mix

function checkRateLimit(ip) {
  const now = Date.now();
  // Drop expired entries so a long-lived isolate cannot grow the map without bound.
  if (RATE_LIMIT_MAP.size > 1000) {
    for (const [key, entry] of RATE_LIMIT_MAP) {
      if (now > entry.resetAt) RATE_LIMIT_MAP.delete(key);
    }
  }
  const entry = RATE_LIMIT_MAP.get(ip);
  if (!entry || now > entry.resetAt) {
    RATE_LIMIT_MAP.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW });
    return true;
  }
  entry.count++;
  return entry.count <= RATE_LIMIT_MAX;
}

function corsHeaders(origin) {
  const allowed = origin && (ALLOWED_ORIGINS.includes(origin) || origin.endsWith('.lordsguide.pages.dev'));
  return {
    'Access-Control-Allow-Origin': allowed ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function jsonResponse(data, status, cors, extra) {
  return new Response(JSON.stringify(data), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json' }, cors, extra || {}),
  });
}

function monthKey() {
  const d = new Date();
  return 'calls-' + d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}

// Fails closed: an unbound USAGE_KV would silently disable the budget guard,
// which is exactly how a runaway bill happens.
async function getMonthlyCount(env) {
  if (!env.USAGE_KV) throw new Error('USAGE_KV is not bound');
  const v = await env.USAGE_KV.get(monthKey());
  const n = v ? parseInt(v, 10) : 0;
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

async function incrementMonthlyCount(env, current) {
  if (!env.USAGE_KV) return;
  try {
    // Approximate counter — KV has no atomic increment, so concurrent requests can lose a few
    // counts. Acceptable for a budget guard; move to a Durable Object if the drift matters.
    // 40-day TTL: the key self-cleans after the month rolls over.
    await env.USAGE_KV.put(monthKey(), String(current + 1), { expirationTtl: 3456000 });
  } catch { /* counting failure must never block a request */ }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405, cors);
    }

    const clientIP = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (!checkRateLimit(clientIP)) {
      return jsonResponse({ error: 'Rate limit exceeded. Please wait a moment.' }, 429, cors);
    }

    if (!env.ANTHROPIC_API_KEY) {
      return jsonResponse({ error: 'API key not configured' }, 500, cors);
    }

    // ── BUDGET KILL SWITCH ──
    const cap = parseInt(env.MONTHLY_CALL_CAP || '', 10) || DEFAULT_MONTHLY_CAP;
    let used;
    try {
      used = await getMonthlyCount(env);
    } catch (e) {
      return jsonResponse(
        { error: 'Service temporarily unavailable: ' + e.message },
        503,
        cors,
        { 'Retry-After': '3600' }
      );
    }
    if (used >= cap) {
      return jsonResponse(
        { error: "LordsGuide has reached this month's capacity. Please try again after the 1st — Bible reading remains fully available." },
        503,
        cors,
        { 'Retry-After': '86400' }
      );
    }

    try {
      const declared = parseInt(request.headers.get('Content-Length') || '0', 10);
      if (declared > MAX_BODY_BYTES) {
        return jsonResponse({ error: 'Request too large' }, 413, cors);
      }

      const raw = await request.text();
      if (raw.length > MAX_BODY_BYTES) {
        return jsonResponse({ error: 'Request too large' }, 413, cors);
      }

      let body;
      try { body = JSON.parse(raw); } catch { return jsonResponse({ error: 'Invalid JSON body' }, 400, cors); }
      if (!body || typeof body !== 'object') {
        return jsonResponse({ error: 'Invalid request body' }, 400, cors);
      }

      if (!ALLOWED_MODELS.includes(body.model)) {
        return jsonResponse({ error: 'Invalid model' }, 400, cors);
      }

      if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > MAX_MESSAGES) {
        return jsonResponse({ error: 'Invalid messages' }, 400, cors);
      }

      const messages = [];
      for (const m of body.messages) {
        if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string' || m.content.length === 0) {
          return jsonResponse({ error: 'Invalid message' }, 400, cors);
        }
        if (m.content.length > MAX_MESSAGE_CHARS) {
          return jsonResponse({ error: 'Message too long' }, 413, cors);
        }
        messages.push({ role: m.role, content: m.content });
      }

      let system;
      if (typeof body.system === 'string' && body.system.length > 0) {
        if (body.system.length > MAX_SYSTEM_CHARS) {
          return jsonResponse({ error: 'System prompt too long' }, 413, cors);
        }
        system = body.system;
      }

      // Only these fields reach Anthropic — nothing else from the browser is forwarded.
      const payload = {
        model: body.model,
        max_tokens: Math.min(parseInt(body.max_tokens, 10) || 4000, MAX_TOKENS),
        messages,
      };
      if (system) payload.system = system;

      const anthropicResponse = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(payload),
      });

      const data = await anthropicResponse.json();

      if (anthropicResponse.status === 200) {
        await incrementMonthlyCount(env, used);
      }

      return jsonResponse(data, anthropicResponse.status, cors);
    } catch (err) {
      return jsonResponse({ error: 'Proxy error: ' + err.message }, 500, cors);
    }
  },
};
