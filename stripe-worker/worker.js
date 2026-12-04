// ═══════════════════════════════════════════════════════════════════════════
// LORDSGUIDE — Stripe Payment Worker (hardened)
//
// Endpoints:
//   POST /create-checkout   → Creates a Stripe Checkout Session
//   POST /verify-session    → Confirms a paid session and returns an access token
//   POST /status            → Subscription status for the token holder
//   POST /portal            → Stripe Customer Portal session for the token holder
//   POST /webhook           → Stripe webhook events
//   GET  /miracle-count     → Public gift counter (no personal data)
//
// Secrets (wrangler secret put):
//   STRIPE_SECRET_KEY        → sk_live_... / sk_test_...
//   STRIPE_WEBHOOK_SECRET    → whsec_...
//   STRIPE_SHEPHERD_PRICE    → price_... ($9/mo)
//   STRIPE_COMMISSION_PRICE  → price_... ($19/mo)
//   TOKEN_SECRET             → long random string; signs the access tokens.
//                              REQUIRED — /verify-session, /status and /portal fail closed without it.
//
// Deploy: cd stripe-worker && npx wrangler deploy
// ═══════════════════════════════════════════════════════════════════════════

const ALLOWED_ORIGINS = [
  'https://lordsguide.com',
  'https://www.lordsguide.com',
  'https://lordsguide.pages.dev',
  'http://localhost:3000',
  'http://localhost:5173',
];

const RATE_LIMIT_MAP = new Map();
const RATE_LIMIT_MAX = 30;
const RATE_LIMIT_WINDOW = 60000;

function checkRateLimit(ip) {
  const now = Date.now();
  if (RATE_LIMIT_MAP.size > 500) {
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
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function normalizeEmail(e) {
  return String(e || '').trim().toLowerCase();
}

function jsonResponse(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...cors },
  });
}

// ── Constant-time string compare ──
function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(payload, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ── Access tokens: HMAC over "email|tier|expiry", base64 payload + signature ──
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 365;

async function issueToken(email, tier, secret) {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  const payload = email + '|' + tier + '|' + exp;
  const sig = await hmacHex(payload, secret);
  return btoa(payload) + '.' + sig;
}

async function verifyToken(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  let payload;
  try { payload = atob(parts[0]); } catch { return null; }
  if (!timingSafeEqual(await hmacHex(payload, secret), parts[1])) return null;
  const [email, tier, exp] = payload.split('|');
  if (!email || !tier || !exp) return null;
  if (Number(exp) < Math.floor(Date.now() / 1000)) return null;
  return { email, tier };
}

// ── Stripe REST helpers (no SDK — pure fetch) ──
async function stripeRequest(path, params, secretKey, method = 'POST') {
  const body = new URLSearchParams();
  if (method !== 'GET') flattenParams(params, body);

  const res = await fetch('https://api.stripe.com/v1' + path, {
    method,
    headers: {
      'Authorization': 'Bearer ' + secretKey,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: method !== 'GET' ? body.toString() : undefined,
  });

  const data = await res.json();
  if (data.error) throw new Error(data.error.message);
  return data;
}

function flattenParams(obj, params, prefix = '') {
  for (const [key, val] of Object.entries(obj)) {
    const fullKey = prefix ? prefix + '[' + key + ']' : key;
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      flattenParams(val, params, fullKey);
    } else if (Array.isArray(val)) {
      val.forEach((v, i) => {
        if (typeof v === 'object') flattenParams(v, params, fullKey + '[' + i + ']');
        else params.append(fullKey + '[' + i + ']', v);
      });
    } else if (val !== undefined && val !== null) {
      params.append(fullKey, val);
    }
  }
}

// ── Webhook signature verification ──
async function verifyStripeSignature(payload, sigHeader, secret) {
  if (!secret) throw new Error('Webhook secret not configured');
  const parts = sigHeader.split(',').reduce((acc, part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return acc;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1);
    if (key === 'v1') (acc.v1 = acc.v1 || []).push(val);
    else acc[key] = val;
    return acc;
  }, {});

  const timestamp = parts.t;
  if (!timestamp || !parts.v1 || parts.v1.length === 0) throw new Error('Invalid signature header');

  const age = Math.floor(Date.now() / 1000) - parseInt(timestamp, 10);
  if (!Number.isFinite(age) || age > 300 || age < -300) throw new Error('Webhook timestamp out of range');

  const expected = await hmacHex(timestamp + '.' + payload, secret);
  if (!parts.v1.some((sig) => timingSafeEqual(expected, sig))) throw new Error('Invalid signature');
  return JSON.parse(payload);
}

// ── KV helpers ──
function requireKV(env) {
  if (!env.LORDSGUIDE_KV) throw new Error('LORDSGUIDE_KV is not bound — create the namespace and set its id in wrangler.toml');
  return env.LORDSGUIDE_KV;
}

async function getSubscription(kv, email) {
  try {
    return (await kv.get('sub:' + email, 'json')) || null;
  } catch { return null; }
}

async function setSubscription(kv, email, data) {
  await kv.put('sub:' + email, JSON.stringify(data), { expirationTtl: 86400 * 400 });
}

async function emailForCustomer(kv, customerId) {
  if (!customerId) return null;
  try { return (await kv.get('cust:' + customerId)) || null; } catch { return null; }
}

async function incrementMiracleCounter(kv, count = 1) {
  const current = parseInt((await kv.get('miracle-count')) || '0', 10) || 0;
  await kv.put('miracle-count', String(current + count));
  return current + count;
}

async function getMiracleCount(kv) {
  return parseInt((await kv.get('miracle-count')) || '0', 10) || 0;
}

async function alreadyProcessed(kv, eventId) {
  if (!eventId) return false;
  const seen = await kv.get('evt:' + eventId);
  if (seen) return true;
  await kv.put('evt:' + eventId, '1', { expirationTtl: 86400 * 7 });
  return false;
}

// ── Main Worker ──
export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    const clientIP = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (!checkRateLimit(clientIP)) {
      return jsonResponse({ error: 'Too many requests. Please wait a moment.' }, 429, cors);
    }

    try {
      // ━━━ CREATE CHECKOUT SESSION ━━━
      if (path === '/create-checkout' && request.method === 'POST') {
        const { tier, email, name } = await request.json();

        if (!tier || !email) {
          return jsonResponse({ error: 'Missing tier or email' }, 400, cors);
        }
        if (tier !== 'shepherd' && tier !== 'commission') {
          return jsonResponse({ error: 'Invalid tier' }, 400, cors);
        }

        const priceId = tier === 'commission' ? env.STRIPE_COMMISSION_PRICE : env.STRIPE_SHEPHERD_PRICE;
        if (!priceId) {
          return jsonResponse({ error: 'Price not configured' }, 500, cors);
        }

        // Redirect targets are built here, never taken from the client.
        const base = ALLOWED_ORIGINS.includes(origin) || origin.endsWith('.lordsguide.pages.dev')
          ? origin
          : ALLOWED_ORIGINS[0];
        const cleanEmail = normalizeEmail(email);

        const session = await stripeRequest('/checkout/sessions', {
          mode: 'subscription',
          'line_items[0][price]': priceId,
          'line_items[0][quantity]': '1',
          customer_email: cleanEmail,
          success_url: base + '/?payment=success&session_id={CHECKOUT_SESSION_ID}',
          cancel_url: base + '/?payment=cancelled',
          'metadata[tier]': tier,
          'metadata[name]': name || 'Beloved',
          'metadata[app]': 'lordsguide',
          'subscription_data[metadata][tier]': tier,
          'subscription_data[metadata][name]': name || 'Beloved',
          'subscription_data[metadata][email]': cleanEmail,
        }, env.STRIPE_SECRET_KEY);

        return jsonResponse({ url: session.url, sessionId: session.id }, 200, cors);
      }

      // ━━━ VERIFY A PAID SESSION ━━━
      // The app calls this after Stripe redirects back. The tier comes from Stripe, never from the URL.
      if (path === '/verify-session' && request.method === 'POST') {
        if (!env.TOKEN_SECRET) {
          return jsonResponse({ error: 'TOKEN_SECRET is not configured on the payment worker' }, 500, cors);
        }
        const { sessionId } = await request.json();
        if (!sessionId || !/^cs_[A-Za-z0-9_]+$/.test(sessionId)) {
          return jsonResponse({ error: 'Invalid session id' }, 400, cors);
        }

        const session = await stripeRequest('/checkout/sessions/' + sessionId, {}, env.STRIPE_SECRET_KEY, 'GET');
        if (session.status !== 'complete' || session.payment_status !== 'paid') {
          return jsonResponse({ error: 'Session is not paid', status: session.status }, 402, cors);
        }

        const email = normalizeEmail(session.customer_email);
        const tier = session.metadata?.tier === 'commission' ? 'commission' : 'shepherd';
        const name = session.metadata?.name || 'Beloved';
        if (!email) {
          return jsonResponse({ error: 'Session has no customer email' }, 422, cors);
        }

        const kv = requireKV(env);
        const stored = await getSubscription(kv, email);
        const status = stored?.status || 'active';
        if (status !== 'active' && status !== 'trialing') {
          return jsonResponse({ error: 'Subscription is not active', status }, 403, cors);
        }

        const token = await issueToken(email, tier, env.TOKEN_SECRET);
        return jsonResponse({
          email,
          tier,
          name,
          status,
          miraclesGifted: stored?.miraclesGifted || (tier === 'commission' ? 3 : 1),
          token,
        }, 200, cors);
      }

      // ━━━ SUBSCRIPTION STATUS (token required) ━━━
      if (path === '/status' && request.method === 'POST') {
        if (!env.TOKEN_SECRET) {
          return jsonResponse({ error: 'TOKEN_SECRET is not configured on the payment worker' }, 500, cors);
        }
        const { token } = await request.json();
        const claims = await verifyToken(token, env.TOKEN_SECRET);
        if (!claims) return jsonResponse({ error: 'Invalid or expired token' }, 401, cors);

        const kv = requireKV(env);
        const sub = await getSubscription(kv, claims.email);
        return jsonResponse({
          subscription: sub ? {
            tier: sub.tier,
            status: sub.status,
            miraclesGifted: sub.miraclesGifted,
            createdAt: sub.createdAt,
          } : null,
          globalMiracleCount: await getMiracleCount(kv),
        }, 200, cors);
      }

      // ━━━ CUSTOMER PORTAL (token required) ━━━
      if (path === '/portal' && request.method === 'POST') {
        if (!env.TOKEN_SECRET) {
          return jsonResponse({ error: 'TOKEN_SECRET is not configured on the payment worker' }, 500, cors);
        }
        const { token } = await request.json();
        const claims = await verifyToken(token, env.TOKEN_SECRET);
        if (!claims) return jsonResponse({ error: 'Invalid or expired token' }, 401, cors);

        const kv = requireKV(env);
        const sub = await getSubscription(kv, claims.email);
        if (!sub?.customerId) {
          return jsonResponse({ error: 'No subscription found' }, 404, cors);
        }

        const session = await stripeRequest('/billing_portal/sessions', {
          customer: sub.customerId,
          return_url: ALLOWED_ORIGINS[0],
        }, env.STRIPE_SECRET_KEY);

        return jsonResponse({ url: session.url }, 200, cors);
      }

      // ━━━ STRIPE WEBHOOK ━━━
      if (path === '/webhook' && request.method === 'POST') {
        const body = await request.text();
        const sig = request.headers.get('stripe-signature');
        if (!sig) return jsonResponse({ error: 'No signature' }, 400, cors);

        let event;
        try {
          event = await verifyStripeSignature(body, sig, env.STRIPE_WEBHOOK_SECRET);
        } catch (e) {
          return jsonResponse({ error: 'Invalid signature: ' + e.message }, 400, cors);
        }

        const kv = requireKV(env);
        if (await alreadyProcessed(kv, event.id)) {
          return jsonResponse({ received: true, duplicate: true }, 200, cors);
        }

        switch (event.type) {
          case 'checkout.session.completed': {
            const session = event.data.object;
            if (session.mode === 'subscription') {
              const email = normalizeEmail(session.customer_email);
              const tier = session.metadata?.tier === 'commission' ? 'commission' : 'shepherd';
              const name = session.metadata?.name || 'Beloved';
              const miraclesGifted = tier === 'commission' ? 3 : 1;

              if (email) {
                await setSubscription(kv, email, {
                  tier,
                  name,
                  customerId: session.customer,
                  subscriptionId: session.subscription,
                  status: 'active',
                  miraclesGifted,
                  createdAt: new Date().toISOString(),
                });
                if (session.customer) {
                  await kv.put('cust:' + session.customer, email, { expirationTtl: 86400 * 400 });
                }
                await incrementMiracleCounter(kv, miraclesGifted);
                console.log('New ' + tier + ' subscriber — ' + miraclesGifted + ' miracle(s) gifted');
              }
            }
            break;
          }

          case 'customer.subscription.updated':
          case 'customer.subscription.deleted': {
            const sub = event.data.object;
            // Resolve the email by customer id first; metadata.email is only a fallback.
            const email = normalizeEmail((await emailForCustomer(kv, sub.customer)) || sub.metadata?.email);
            if (email) {
              const existing = await getSubscription(kv, email);
              if (existing) {
                existing.status = event.type === 'customer.subscription.deleted' ? 'canceled' : sub.status;
                if (event.type === 'customer.subscription.deleted') {
                  existing.canceledAt = new Date().toISOString();
                }
                await setSubscription(kv, email, existing);
              }
            }
            break;
          }

          case 'invoice.payment_failed': {
            console.log('Payment failed for a subscription');
            break;
          }
        }

        return jsonResponse({ received: true }, 200, cors);
      }

      // ━━━ MIRACLE COUNT (public, no personal data) ━━━
      if (path === '/miracle-count' && request.method === 'GET') {
        const kv = requireKV(env);
        return jsonResponse({ count: await getMiracleCount(kv) }, 200, cors);
      }

      // ━━━ HEALTH CHECK ━━━
      if (path === '/' || path === '/health') {
        return jsonResponse({
          status: 'ok',
          service: 'LordsGuide Payment System',
          endpoints: ['/create-checkout', '/verify-session', '/status', '/portal', '/webhook', '/miracle-count'],
        }, 200, cors);
      }

      return jsonResponse({ error: 'Not found' }, 404, cors);

    } catch (e) {
      console.error('Payment worker error:', e.message);
      return jsonResponse({ error: e.message }, 500, cors);
    }
  },
};
