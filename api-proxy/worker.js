// ═══════════════════════════════════════════════════════════════════════════
// LORDSGUIDE — Cloudflare Worker API Proxy v2
// Keeps ANTHROPIC_API_KEY server-side + MONTHLY BUDGET KILL SWITCH.
//
// Setup (one-time):
//   npx wrangler kv namespace create USAGE_KV
//   → paste the returned id into wrangler.toml kv_namespaces binding
// Deploy: cd api-proxy && npx wrangler deploy
// Secret: npx wrangler secret put ANTHROPIC_API_KEY
// Budget: set MONTHLY_CALL_CAP var in wrangler.toml (default 3000)
// ═══════════════════════════════════════════════════════════════════════════

const ALLOWED_ORIGINS = [
  'https://lordsguide.com',
  'https://www.lordsguide.com',
  'https://lordsguide.pages.dev',
  'http://localhost:3000',
  'http://localhost:5173',
];

const RATE_LIMIT_MAP = new Map();
const RATE_LIMIT_MAX = 60;
const RATE_LIMIT_WINDOW = 60000;
const DEFAULT_MONTHLY_CAP = 3000; // ~$60-90 worst case at blended Haiku/Sonnet mix

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = RATE_LIMIT_MAP.get(ip);
  if (!entry || now > entry.resetAt) {
    RATE_LIMIT_MAP.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW });
    return true;
  }
  entry.count++;
  return entry.count <= RATE_LIMIT_MAX;
}

function corsHeaders(origin) {
  if (origin && (ALLOWED_ORIGINS.includes(origin) || origin.endsWith('.lordsguide.pages.dev'))) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    };
  }
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

function monthKey() {
  const d = new Date();
  return `calls-${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function getMonthlyCount(env) {
  if (!env.USAGE_KV) return 0; // KV not bound — cap disabled, fail open
  try {
    const v = await env.USAGE_KV.get(monthKey());
    const n = v ? parseInt(v, 10) : 0;
    return Number.isFinite(n) && n >= 0 ? n : 0;
  } catch { return 0; }
}

async function incrementMonthlyCount(env, current) {
  if (!env.USAGE_KV) return;
  try {
    // Approximate counter — races lose a few counts, acceptable for a budget guard.
    // 40-day TTL: key self-cleans after month rolls over.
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
      return new Response(JSON.stringify({ error: 'Method not allowed' }), {
        status: 405, headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const clientIP = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (!checkRateLimit(clientIP)) {
      return new Response(JSON.stringify({ error: 'Rate limit exceeded. Please wait a moment.' }), {
        status: 429, headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    if (!env.ANTHROPIC_API_KEY) {
      return new Response(JSON.stringify({ error: 'API key not configured' }), {
        status: 500, headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    // ── BUDGET KILL SWITCH ──
    const cap = parseInt(env.MONTHLY_CALL_CAP || '', 10) || DEFAULT_MONTHLY_CAP;
    const used = await getMonthlyCount(env);
    if (used >= cap) {
      return new Response(JSON.stringify({
        error: "LordsGuide has reached this month's capacity. Please try again after the 1st — Bible reading remains fully available.",
      }), { status: 503, headers: { ...cors, 'Content-Type': 'application/json', 'Retry-After': '86400' } });
    }

    try {
      const body = await request.json();

      const allowedModels = ['claude-sonnet-4-6', 'claude-haiku-4-5-20251001'];
      if (!allowedModels.includes(body.model)) {
        return new Response(JSON.stringify({ error: 'Invalid model' }), {
          status: 400, headers: { ...cors, 'Content-Type': 'application/json' },
        });
      }

      body.max_tokens = Math.min(body.max_tokens || 4000, 4096);

      const anthropicResponse = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
      });

      const data = await anthropicResponse.json();

      if (anthropicResponse.status === 200) {
        await incrementMonthlyCount(env, used);
      }

      return new Response(JSON.stringify(data), {
        status: anthropicResponse.status,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: 'Proxy error: ' + err.message }), {
        status: 500, headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }
  },
};
