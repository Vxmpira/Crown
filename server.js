/**
 * Crown backend (Node + Express)
 * --------------------------------
 * nginx serves static files and proxies /api/* here (127.0.0.1:3000).
 * Secrets + config live in /etc/crown/crown.env (NOT in git). SQLite DB at /var/lib/crown/crown.db.
 *
 *   Accounts      register/login/logout/me, hashed passwords, HTTP-only session cookies
 *   Metering      per-user (and per-IP anonymous) monthly token budgets, enforced server-side
 *   Rate limiting per-IP request caps on /api/chat and auth
 *   Billing       Stripe Checkout + webhook writes Pro/Free to the DB, keyed to the user
 *   Hardening     email confirmation on sign-up, per-account sign-in lockout, hashed sessions,
 *                 same-origin checks, per-route body limits, spend caps for visitors, audit trail
 *   Admin         /admin is a login page; the terminal itself is served by /api/admin/app only to an
 *                 admin who signed in with password + emailed code (see "admin terminal" below)
 *
 * Card data NEVER touches this server. Stripe stays dormant until STRIPE_* keys are set.
 */
const express  = require("express");
const crypto   = require("crypto");
const fs       = require("fs");
const path     = require("path");
const bcrypt   = require("bcryptjs");
const Database = require("better-sqlite3");
const nodemailer = require("nodemailer");
const { runCowork }   = require("./cowork");
const { makeSandbox } = require("./sandbox");
const coworkSandbox   = makeSandbox();   // auto-detects Docker on the host; no-op (static review) if absent

const KEY    = process.env.ANTHROPIC_API_KEY;
const MODEL  = process.env.MODEL || "claude-sonnet-4-6";
const PORT   = process.env.PORT || 3000;
const SYSTEM = "You are Crown, the assistant for BlackCrown VxJ. Confident, refined, concise. Help with writing, code, strategy and ideas.";

// usage budgets (override in crown.env)
const FREE_LIMIT   = parseInt(process.env.FREE_TOKEN_LIMIT || "10000", 10);   // logged-in free / month
const ANON_LIMIT   = parseInt(process.env.ANON_TOKEN_LIMIT || "3000", 10);    // try-before-signup / month
const PRO_FAIR_USE = parseInt(process.env.PRO_FAIR_USE     || "5000000", 10); // fair-use ceiling on "unlimited" Pro
const PERIOD_MS    = 30 * 24 * 60 * 60 * 1000;
const SESSION_DAYS = 30;

// Stripe
const STRIPE_SECRET = process.env.STRIPE_SECRET_KEY;
const STRIPE_PRICE  = process.env.STRIPE_PRICE_ID;
const STRIPE_WHSEC  = process.env.STRIPE_WEBHOOK_SECRET;
const PUBLIC_URL    = process.env.PUBLIC_URL || "https://blackcrown-intelligence.com";
// Session cookie scope. Without a domain the cookie is host-only, so logging in on
// www.blackcrown-intelligence.com leaves the apex domain cookieless (and vice versa),
// which looked like "Stripe logged me out". Set COOKIE_DOMAIN=.blackcrown-intelligence.com
// in crown.env so one login covers both hosts.
const COOKIE_DOMAIN = (process.env.COOKIE_DOMAIN || "").trim();
function cookieOpts() {
  const o = { httpOnly: true, secure: true, sameSite: "lax", path: "/" };
  if (COOKIE_DOMAIN) o.domain = COOKIE_DOMAIN;
  return o;
}
const stripe = STRIPE_SECRET ? require("stripe")(STRIPE_SECRET) : null;

// Image generation (Pro perk). Dormant until IMAGE_API_KEY is set in crown.env.
// NOTE: Claude/Anthropic does NOT generate images. This calls a separate image provider.
// Default provider is PicsArt (async submit→poll). Set IMAGE_PROVIDER=openai to use OpenAI instead.
const IMAGE_PROVIDER = (process.env.IMAGE_PROVIDER || "picsart").toLowerCase();
const IMAGE_KEY      = process.env.IMAGE_API_KEY;
const IMAGE_MODEL    = process.env.IMAGE_MODEL || "";   // empty = provider's default model
const OPENAI_IMG_URL = process.env.IMAGE_API_URL || "https://api.openai.com/v1/images/generations";
const PICSART_T2I    = "https://genai-api.picsart.io/v1/text2image";
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Four Rooms engine (AnythingLLM, internal only). Dormant until ROOMS_API_KEY is set in crown.env.
// server.js is the ONLY public door; the engine listens on 127.0.0.1:3001 inside Docker and is never exposed.
const ROOMS_BASE = (process.env.ROOMS_BASE_URL || "http://127.0.0.1:3001/api/v1").replace(/\/+$/, "");
const ROOMS_KEY  = process.env.ROOMS_API_KEY;
// room slug -> credit multiplier. Reasoning-heavy rooms burn far more real tokens per answer, so they bill heavier.
// Override from crown.env with ROOM_MULTIPLIERS='{"deep-logic":4}' style JSON if pricing needs tuning later.
let ROOM_MULT = { "unfiltered": 1, "deep-logic": 3, "visual-analysis": 2, "creativity": 1, "the-floor": 2 };
try { if (process.env.ROOM_MULTIPLIERS) ROOM_MULT = Object.assign(ROOM_MULT, JSON.parse(process.env.ROOM_MULTIPLIERS)); } catch (_) { console.error("ROOM_MULTIPLIERS is not valid JSON; using defaults"); }
const ROOM_SLUGS = Object.keys(ROOM_MULT);

// Co-Work ("The Round Table"): a Lead model on the unfiltered workspace runs
// three sub-agents (Builder/Reviewer/Tester) and hands back a finished product.
// Billed in top-up credit, same as Deep-Logic. The sub-agents run UNFILTERED on
// the engine; a single malware gate (see cowork.js) runs on Anthropic before the
// product reaches the user. COWORK_WS lets you point the chain at a different
// workspace; COWORK_MULT tunes how heavily Co-Work bills per raw token.
const COWORK_WS   = (process.env.COWORK_WS || "unfiltered").trim().toLowerCase();
const COWORK_MULT = parseFloat(process.env.COWORK_MULT || "1");

// ---- The Floor (Room 05): hidden product, sold via Discord side purchase, never part of Crowned ----
// Access is a per-user flag flipped by the Stripe webhook (payment link metadata kind=floor, or a
// subscription containing FLOOR_PRICE_ID). Context comes from a cached Korvus feed on disk.
const FLOOR_PRICE_ID     = (process.env.FLOOR_PRICE_ID || "").trim();
const FLOOR_CONTEXT_PATH = process.env.FLOOR_CONTEXT_PATH || "/var/lib/crown/floor-context.json";
// Visual room vision: when images arrive, call OpenRouter's vision model directly
// instead of relying on the room engine's attachment support (release-proof).
const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY || "";
const VISION_MODEL   = process.env.VISION_MODEL || "google/gemini-4-argon";
// Only route to OpenRouter providers that do not collect or train on prompts.
const OR_PRIVACY = { data_collection: "deny" };
const VISUAL_PERSONA = "You are Room 03: Visual Analysis, inside Crown by BlackCrown VxJ. The user shows you charts, screenshots, photos, and documents. Work from what you actually SEE, not just what the user describes. Read axes, labels, numbers, and fine print. Describe what is present, extract the data, then analyze it. If the image is unclear or something is unreadable, say exactly what you cannot make out. Never mention which underlying model you are.";
const FLOOR_MAX_AGE_MIN  = parseInt(process.env.FLOOR_MAX_AGE_MIN || "30", 10); // older than this = feed treated as offline

// ---- Token top-ups: one-time Stripe payments that credit a separate balance ----
// Deep-Logic runs on top-up tokens ONLY (paid-token room, like frontier reasoning tiers elsewhere).
// Every other room drains the monthly pool first, then overflows into top-ups when the pool is dry.
const TOPUP_ONLY_ROOMS = new Set(["deep-logic"]);
const TOPUP_PACKS = {
  p5:  { usd:  499, tokens:  250000, label: "250,000 tokens" },
  p10: { usd:  999, tokens:  600000, label: "600,000 tokens" },
  p20: { usd: 1999, tokens: 1500000, label: "1,500,000 tokens" }
};

// Admin portal: a logged-in user whose email is in ADMIN_EMAILS (comma-separated) gets admin access.
const ADMIN_EMAILS  = String(process.env.ADMIN_EMAILS || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
const PRO_PRICE_USD = parseFloat(process.env.PRO_PRICE_USD || "49.99");
const isAdmin = u => !!u && !!u.email_verified && !u.suspended && ADMIN_EMAILS.includes(String(u.email).toLowerCase());

// Email (AWS SES via SMTP). Dormant until SMTP_* are set in crown.env. Powers password reset.
const SMTP_HOST = process.env.SMTP_HOST;
const SMTP_PORT = parseInt(process.env.SMTP_PORT || "587", 10);
const SMTP_USER = process.env.SMTP_USER;
const SMTP_PASS = process.env.SMTP_PASS;
const MAIL_FROM = process.env.MAIL_FROM || "no-reply@blackcrown-intelligence.com";
const mailer = (SMTP_HOST && SMTP_USER && SMTP_PASS)
  ? nodemailer.createTransport({ host:SMTP_HOST, port:SMTP_PORT, secure:SMTP_PORT===465, auth:{ user:SMTP_USER, pass:SMTP_PASS } })
  : null;
const sha256 = s => crypto.createHash("sha256").update(String(s)).digest("hex");
const escapeHtml = s => String(s==null?"":s).replace(/[&<>"']/g, m => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[m]));

// ===== hardening: settings you can change in crown.env =====
const dns = require("dns").promises;
const ADMIN_2FA      = String(process.env.ADMIN_2FA || "on").toLowerCase() !== "off";  // emailed one-time code on admin sign-in
const ADMIN_HOURS    = parseFloat(process.env.ADMIN_HOURS || "12");                    // how long one admin sign-in lasts
const VERIFY_MIN     = parseInt(process.env.VERIFY_CODE_MIN || "30", 10);              // lifetime of a sign-up code, minutes
const MAIL_DAILY_CAP = parseInt(process.env.MAIL_DAILY_CAP || "300", 10);              // most emails this server will send in a day
const ANON_DAILY_CAP = parseInt(process.env.ANON_DAILY_CAP || "150000", 10);           // all visitors without an account, together, tokens a day
const ANON_MAX_CHARS = parseInt(process.env.ANON_MAX_CHARS || "12000", 10);            // longest conversation a visitor without an account may send
const FREE_MAX_CHARS = parseInt(process.env.FREE_MAX_CHARS || "40000", 10);            // same, for a free account
const CREDIT_TOKENS_PER_USD = 50000;                                                   // how the terminal shows tokens as dollars
const hashTok = t => sha256("crown-session|" + t);                                     // sessions are stored hashed, never as the cookie value
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("timeout"), { code:"ETIMEOUT" })), ms))]);

// Addresses that can never receive mail, and throwaway inboxes. Add more with DISPOSABLE_EXTRA=a.com,b.com
const RESERVED_DOMAINS = new Set(["example.com","example.org","example.net","localhost","test.com"]);
const RESERVED_TLDS = /\.(test|example|invalid|localhost|local|internal|lan)$/i;
const DISPOSABLE = new Set(("mailinator.com,guerrillamail.com,guerrillamail.net,guerrillamail.org,sharklasers.com,grr.la,10minutemail.com,10minutemail.net," +
  "tempmail.com,temp-mail.org,temp-mail.io,tempmailo.com,tempr.email,tmpmail.org,tmpmail.net,yopmail.com,yopmail.net,trashmail.com,trashmail.net," +
  "getnada.com,nada.email,dispostable.com,maildrop.cc,throwawaymail.com,fakeinbox.com,emailondeck.com,mohmal.com,moakt.com,mailnesia.com," +
  "mintemail.com,spamgourmet.com,discard.email,burnermail.io,1secmail.com,1secmail.net,1secmail.org,mailcatch.com,inboxkitten.com,minuteinbox.com," +
  "tempinbox.com,spam4.me,mytemp.email,emailfake.com,fakemail.net,throwaway.email,getairmail.com,mailsac.com,harakirimail.com," +
  String(process.env.DISPOSABLE_EXTRA || "")).split(",").map(s => s.trim().toLowerCase()).filter(Boolean));

// "" when the address looks deliverable, otherwise the reason it was refused.
async function emailDomainProblem(email) {
  const domain = String(email).split("@")[1] || "";
  if (RESERVED_DOMAINS.has(domain) || RESERVED_TLDS.test(domain)) return "reserved";
  if (DISPOSABLE.has(domain)) return "disposable";
  if (String(process.env.EMAIL_MX_CHECK || "on").toLowerCase() === "off") return "";
  const gone = e => e && (e.code === "ENOTFOUND" || e.code === "ENODATA");
  try {
    const mx = await withTimeout(dns.resolveMx(domain), 3000);
    if (Array.isArray(mx) && mx.some(m => m && m.exchange && m.exchange !== ".")) return "";
    return "no_mail";
  } catch (e) {
    if (!gone(e)) return "";                       // trouble on our side: never punish the visitor for it
    try { const a = await withTimeout(dns.resolve4(domain), 3000); return a && a.length ? "" : "no_mail"; }
    catch (e2) { return gone(e2) ? "no_mail" : ""; }
  }
}

// ---- database ----
const DB_PATH = process.env.CROWN_DB || "/var/lib/crown/crown.db";
try { fs.mkdirSync(path.dirname(DB_PATH), { recursive: true }); } catch (_) {}
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");   // readers don't block the writer
db.pragma("busy_timeout = 5000");  // wait, don't error, if the DB is briefly locked (e.g. backup)
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'free',
  stripe_customer_id TEXT,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  period_start INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS anon_usage (
  ip TEXT PRIMARY KEY,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  period_start INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workspaces (
  user_id INTEGER PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
`);

// migration: profile photo column (added after the initial schema; safe to re-run on every boot)
try { db.exec("ALTER TABLE users ADD COLUMN avatar TEXT"); } catch (e) { /* column already exists */ }
try { db.exec("ALTER TABLE users ADD COLUMN topup_tokens INTEGER NOT NULL DEFAULT 0"); } catch (e) { /* column already exists */ }
try { db.exec("ALTER TABLE users ADD COLUMN floor INTEGER NOT NULL DEFAULT 0"); } catch (e) { /* column already exists */ }

// ---- hardening migrations (safe to re-run on every boot) ----
// Accounts that existed before email verification count as confirmed; new ones start unconfirmed.
try { db.exec("ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 1"); } catch (e) { /* column already exists */ }
try { db.exec("ALTER TABLE users ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0"); } catch (e) { /* column already exists */ }
try { db.exec("ALTER TABLE users ADD COLUMN last_login INTEGER"); } catch (e) { /* column already exists */ }
try { db.exec("ALTER TABLE sessions ADD COLUMN created_at INTEGER"); } catch (e) { /* column already exists */ }
try { db.exec("ALTER TABLE sessions ADD COLUMN admin_until INTEGER NOT NULL DEFAULT 0"); } catch (e) { /* column already exists */ }
try { db.exec("ALTER TABLE sessions ADD COLUMN hashed INTEGER NOT NULL DEFAULT 0"); } catch (e) { /* column already exists */ }
db.exec(`
CREATE TABLE IF NOT EXISTS email_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL, token_hash TEXT, expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_codes_user ON email_codes(user_id, purpose);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL,
  actor TEXT, action TEXT NOT NULL, target TEXT, detail TEXT, ip_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit(ts);
CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);`);
// One time: sign-ins saved as the raw cookie value become hashes, so a copy of the database cannot be used to sign in.
// Everyone stays signed in: the cookie is unchanged, only what the server keeps is.
{
  const raw = db.prepare("SELECT token FROM sessions WHERE hashed = 0").all();
  const up  = db.prepare("UPDATE sessions SET token = ?, hashed = 1 WHERE token = ?");
  if (raw.length) db.transaction(() => { for (const r of raw) up.run(hashTok(r.token), r.token); })();
}

// ---- first-party analytics: page views, token usage, Stripe receipts ----
db.exec(`
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL,
  path TEXT NOT NULL, ref TEXT, ip_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE TABLE IF NOT EXISTS usage_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL,
  user_id INTEGER, kind TEXT NOT NULL, tokens INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage_log(ts);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL,
  user_id INTEGER, email TEXT, kind TEXT NOT NULL,
  amount_cents INTEGER NOT NULL, currency TEXT NOT NULL, stripe_id TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_payments_ts ON payments(ts);`);

const q = {
  userByEmail:    db.prepare("SELECT * FROM users WHERE email = ?"),
  userById:       db.prepare("SELECT * FROM users WHERE id = ?"),
  userByCustomer: db.prepare("SELECT * FROM users WHERE stripe_customer_id = ?"),
  insertUser:     db.prepare("INSERT INTO users (email,username,password_hash,tier,tokens_used,period_start,created_at,email_verified) VALUES (?,?,?,'free',0,?,?,?)"),
  setTokens:      db.prepare("UPDATE users SET tokens_used = ?, period_start = ? WHERE id = ?"),
  addTokens:      db.prepare("UPDATE users SET tokens_used = tokens_used + ? WHERE id = ?"),
  addTopup:       db.prepare("UPDATE users SET topup_tokens = MAX(0, topup_tokens + ?) WHERE id = ?"),
  setFloor:       db.prepare("UPDATE users SET floor = ? WHERE id = ?"),
  setTier:        db.prepare("UPDATE users SET tier = ? WHERE id = ?"),
  setTierCust:    db.prepare("UPDATE users SET tier = ?, stripe_customer_id = ? WHERE id = ?"),
  setCustomer:    db.prepare("UPDATE users SET stripe_customer_id = ? WHERE id = ?"),
  insertSession:  db.prepare("INSERT INTO sessions (token,user_id,expires_at,created_at,hashed) VALUES (?,?,?,?,1)"),   // token column holds a hash
  sessionByToken: db.prepare("SELECT * FROM sessions WHERE token = ?"),
  delSession:     db.prepare("DELETE FROM sessions WHERE token = ?"),
  anonGet:        db.prepare("SELECT * FROM anon_usage WHERE ip = ?"),
  anonUpsert:     db.prepare("INSERT INTO anon_usage (ip,tokens_used,period_start) VALUES (?,?,?) ON CONFLICT(ip) DO UPDATE SET tokens_used=excluded.tokens_used, period_start=excluded.period_start"),
  getWorkspace:   db.prepare("SELECT data FROM workspaces WHERE user_id = ?"),
  upsertWorkspace:db.prepare("INSERT INTO workspaces (user_id,data,updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at"),
  adminUsers:     db.prepare("SELECT username, email, tier, created_at, tokens_used, topup_tokens, floor FROM users ORDER BY created_at DESC LIMIT 2000"),
  countAll:       db.prepare("SELECT COUNT(*) AS c FROM users"),
  countPro:       db.prepare("SELECT COUNT(*) AS c FROM users WHERE tier='pro'"),
  countSince:     db.prepare("SELECT COUNT(*) AS c FROM users WHERE created_at >= ?"),
  setPassword:    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?"),
  setUsername:    db.prepare("UPDATE users SET username = ? WHERE id = ?"),
  setAvatar:      db.prepare("UPDATE users SET avatar = ? WHERE id = ?"),
  delUserSessions:db.prepare("DELETE FROM sessions WHERE user_id = ?"),
  insertReset:    db.prepare("INSERT INTO password_resets (token_hash,user_id,expires_at,used) VALUES (?,?,?,0)"),
  getReset:       db.prepare("SELECT * FROM password_resets WHERE token_hash = ?"),
  markResetUsed:  db.prepare("UPDATE password_resets SET used = 1 WHERE token_hash = ?"),
};

const now      = () => Date.now();
const inDays   = d => now() + d * 24 * 60 * 60 * 1000;
const genToken = () => crypto.randomBytes(32).toString("hex");
const validEmail = e => typeof e === "string" && e.length <= 254 && /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(e);
const clientIp = req => String(req.headers["x-real-ip"] || (req.headers["x-forwarded-for"] || "").split(",")[0] || req.socket.remoteAddress || "0.0.0.0").trim();
// One IPv6 customer owns a whole /64, so the free trial is counted per /64, not per address.
const anonKey  = ip => (ip.includes(":") && !ip.startsWith("::ffff:")) ? ip.split(":").slice(0, 4).join(":") + "::/64" : ip;
const maskEmail = e => String(e).replace(/^(.).*(@.*)$/, "$1***$2");

function parseCookies(req){
  const out = {}; const h = req.headers.cookie; if (!h) return out;
  h.split(";").forEach(p => {
    const i = p.indexOf("="); if (i <= 0) return;
    const v = p.slice(i+1).trim();
    try { out[p.slice(0,i).trim()] = decodeURIComponent(v); } catch (_) { /* a malformed cookie is ignored, never fatal */ }
  });
  return out;
}
function rollPeriod(u){
  if (now() - u.period_start >= PERIOD_MS) { q.setTokens.run(0, now(), u.id); u.tokens_used = 0; u.period_start = now(); }
  return u;
}

// statements added with the hardening work
const qx = {
  rowSession:   db.prepare("SELECT * FROM sessions WHERE token = ?"),
  touchLogin:   db.prepare("UPDATE users SET last_login = ? WHERE id = ?"),
  setVerified:  db.prepare("UPDATE users SET email_verified = ? WHERE id = ?"),
  setSuspended: db.prepare("UPDATE users SET suspended = ? WHERE id = ?"),
  setEmail:     db.prepare("UPDATE users SET email = ? WHERE id = ?"),
  delOthers:    db.prepare("DELETE FROM sessions WHERE user_id = ? AND token != ?"),
  delAllBut:    db.prepare("DELETE FROM sessions WHERE token != ?"),
  unlock:       db.prepare("UPDATE sessions SET admin_until = ? WHERE token = ?"),
  sweepSessions:db.prepare("DELETE FROM sessions WHERE expires_at < ?"),
  liveSessions: db.prepare("SELECT COUNT(*) AS c FROM sessions WHERE expires_at >= ?"),
  countUnverified: db.prepare("SELECT COUNT(*) AS c FROM users WHERE email_verified = 0"),
  countSuspended:  db.prepare("SELECT COUNT(*) AS c FROM users WHERE suspended = 1"),
  staleUnverified: db.prepare("SELECT id, email FROM users WHERE email_verified = 0 AND created_at < ? AND tier = 'free' AND floor = 0 AND topup_tokens = 0 AND stripe_customer_id IS NULL"),
  adminUsers:   db.prepare(`SELECT u.id, u.username, u.email, u.tier, u.created_at, u.tokens_used, u.topup_tokens, u.floor,
      u.email_verified, u.suspended, u.last_login, (u.stripe_customer_id IS NOT NULL) AS stripe,
      (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at >= @t) AS sessions,
      (SELECT COALESCE(SUM(tokens),0) FROM usage_log l WHERE l.user_id = u.id AND l.ts >= @d30) AS tokens30
    FROM users u ORDER BY u.created_at DESC LIMIT 2000`),
  anonSince:    db.prepare("SELECT COALESCE(SUM(tokens),0) AS t FROM usage_log WHERE ts >= ? AND user_id IS NULL"),
};

// ---- switches the owner flips from the admin terminal (kept in the database) ----
const SETTING_DEFAULTS = { signups_open:"1", anon_trial:"1", require_verification:"1", chat_paused:"0" };
const qs = {
  get: db.prepare("SELECT v FROM settings WHERE k = ?"),
  set: db.prepare("INSERT INTO settings (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v"),
};
const setting = k => { const r = qs.get.get(k); return r ? r.v : SETTING_DEFAULTS[k]; };
const flag = k => setting(k) === "1";
const allSettings = () => Object.fromEntries(Object.keys(SETTING_DEFAULTS).map(k => [k, flag(k)]));
// Verification only bites when the server can actually send the email.
const requireVerify = () => flag("require_verification") && !!mailer;
const needsVerify = u => !!u && !u.email_verified && requireVerify();

// ---- audit trail: who did what, kept for the admin terminal ----
const qaud = {
  add:    db.prepare("INSERT INTO audit (ts,actor,action,target,detail,ip_hash) VALUES (?,?,?,?,?,?)"),
  recent: db.prepare("SELECT ts, actor, action, target, detail FROM audit ORDER BY id DESC LIMIT ?"),
  counts: db.prepare("SELECT action, COUNT(*) AS c FROM audit WHERE ts >= ? GROUP BY action"),
  trim:   db.prepare("DELETE FROM audit WHERE id <= (SELECT COALESCE(MAX(id),0) FROM audit) - 8000"),
};
function audit(req, action, target, detail, actor){
  try { qaud.add.run(now(), actor || null, action, target ? String(target).slice(0, 160) : null, detail ? String(detail).slice(0, 300) : null, req ? dayHash(clientIp(req)) : null); } catch (_) {}
}

// ---- sessions ----
function newSession(res, userId){
  const token = genToken();
  q.insertSession.run(hashTok(token), userId, inDays(SESSION_DAYS), now());
  setSessionCookie(res, token);
  return token;
}
// -> { s: session row, u: user } or null. Suspended accounts have no session.
function getSession(req){
  const t = parseCookies(req).crown_session; if (!t || t.length > 200) return null;
  const s = qx.rowSession.get(hashTok(t)); if (!s) return null;
  if (s.expires_at < now()) { q.delSession.run(s.token); return null; }
  const u = q.userById.get(s.user_id); if (!u || u.suspended) return null;
  return { s, u: rollPeriod(u) };
}
function getSessionUser(req){ const x = getSession(req); return x ? x.u : null; }
function setSessionCookie(res, token){
  res.cookie("crown_session", token, { ...cookieOpts(), maxAge: SESSION_DAYS*24*60*60*1000 });
}
const effectiveTier = u => (isAdmin(u) ? "pro" : u.tier);   // owner/admins get full Pro access
const userLimit = u => (effectiveTier(u) === "pro" ? PRO_FAIR_USE : FREE_LIMIT);
const publicUser = u => ({ username:u.username, email:u.email, tier:effectiveTier(u), tokensUsed:u.tokens_used, limit:userLimit(u), avatar:u.avatar||null, topupTokens:u.topup_tokens||0, floor:!!(u.floor || isAdmin(u)), admin:isAdmin(u), verified:!!u.email_verified, needsVerify:needsVerify(u) });

// ---- email: one door for every message this server sends ----
let mailDay = "", mailCount = 0;
async function sendMail(req, kind, to, subject, text, html){
  if (!mailer) return { ok:false, why:"unconfigured" };
  const day = new Date().toISOString().slice(0, 10);
  if (day !== mailDay) { mailDay = day; mailCount = 0; }
  if (mailCount >= MAIL_DAILY_CAP) { audit(req, "mail_capped", to, kind); return { ok:false, why:"capped" }; }
  mailCount++;
  try { await mailer.sendMail({ from:`Crown <${MAIL_FROM}>`, to, subject, text, html }); audit(req, "mail_sent", to, kind); return { ok:true }; }
  catch (e) { console.error("[mail] " + kind + " failed: " + e.message); audit(req, "mail_fail", to, kind + ": " + e.message); return { ok:false, why:"send_failed" }; }
}
// the house letterhead: black page, pink crown
function mailShell(heading, bodyHtml, button, footnote){
  return `<div style="background:#000;padding:28px 12px;font-family:Arial,Helvetica,sans-serif">
  <div style="max-width:520px;margin:0 auto;background:#0d0a0c;border:1px solid #3a1228;border-radius:12px;padding:30px 28px;color:#f0ebdf">
    <div style="font-size:15px;font-weight:bold;letter-spacing:3px;color:#ff2d95">CROWN</div>
    <div style="font-size:10px;letter-spacing:3px;color:#8b816d;margin-top:3px">BLACKCROWN INTELLIGENCE</div>
    <h2 style="color:#ffffff;font-size:21px;margin:22px 0 8px">${heading}</h2>
    <div style="color:#c9c2b3;font-size:15px;line-height:1.6">${bodyHtml}</div>
    ${button ? `<p style="margin:24px 0 6px"><a href="${button.href}" style="background:#ff2d95;color:#0d0d11;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:8px;display:inline-block">${button.label}</a></p>` : ""}
    ${footnote ? `<p style="color:#8b816d;font-size:12.5px;line-height:1.6;margin-top:20px">${footnote}</p>` : ""}
  </div></div>`;
}
const codeBox = code => `<div style="font-family:'Courier New',monospace;font-size:30px;font-weight:bold;letter-spacing:8px;color:#ffffff;background:#000;border:1px solid #ff2d95;border-radius:8px;padding:14px 0;text-align:center;margin:18px 0">${code}</div>`;

// ---- one-time codes (sign-up confirmation, admin sign-in) ----
const qc = {
  clear: db.prepare("UPDATE email_codes SET used = 1 WHERE user_id = ? AND purpose = ? AND used = 0"),
  add:   db.prepare("INSERT INTO email_codes (user_id,purpose,code_hash,token_hash,expires_at,created_at) VALUES (?,?,?,?,?,?)"),
  live:  db.prepare("SELECT * FROM email_codes WHERE user_id = ? AND purpose = ? AND used = 0 ORDER BY id DESC LIMIT 1"),
  byTok: db.prepare("SELECT * FROM email_codes WHERE token_hash = ? AND used = 0"),
  bump:  db.prepare("UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?"),
  use:   db.prepare("UPDATE email_codes SET used = 1 WHERE id = ?"),
  sentSince: db.prepare("SELECT COUNT(*) AS c FROM email_codes WHERE user_id = ? AND purpose = ? AND created_at >= ?"),
  sweep: db.prepare("DELETE FROM email_codes WHERE expires_at < ?"),
  drop:  db.prepare("DELETE FROM email_codes WHERE user_id = ?"),
};
const codeHash = (uid, code) => sha256("crown-code|" + uid + "|" + code);
function issueCode(userId, purpose, minutes, withToken){
  const code  = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  const token = withToken ? genToken() : null;
  qc.clear.run(userId, purpose);                       // only the newest code works
  qc.add.run(userId, purpose, codeHash(userId, code), token ? sha256(token) : null, now() + minutes * 60000, now());
  return { code, token };
}
// "ok" | "wrong" | "locked" (six wrong tries) | "expired"
function checkCode(userId, purpose, code){
  const row = qc.live.get(userId, purpose);
  if (!row || row.expires_at < now()) return "expired";
  if (row.attempts >= 6) return "locked";
  const a = Buffer.from(codeHash(userId, String(code == null ? "" : code).replace(/\D/g, "").slice(0, 12))), b = Buffer.from(row.code_hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) { qc.bump.run(row.id); return "wrong"; }
  qc.use.run(row.id);
  return "ok";
}
// Sends the confirmation email. One a minute and five an hour per account, unless an admin forces it.
async function sendVerifyEmail(req, u, force){
  if (!force) {
    if (qc.sentSince.get(u.id, "verify", now() - 60000).c >= 1)   return { ok:false, why:"wait" };
    if (qc.sentSince.get(u.id, "verify", now() - 3600000).c >= 5) return { ok:false, why:"rate" };
  }
  const { code, token } = issueCode(u.id, "verify", VERIFY_MIN, true);
  const link = `${PUBLIC_URL}/verify?token=${token}`;
  return sendMail(req, "verify", u.email, "Confirm your email for Crown",
    `Hi ${u.username},\n\nYour Crown confirmation code is ${code}\n\nEnter it on the page where you signed up, or open this link:\n${link}\n\nThe code works for ${VERIFY_MIN} minutes. If you did not create a Crown account, ignore this email and nothing happens.\n\nBlackCrown VxJ`,
    mailShell("Confirm your email",
      `Hi ${escapeHtml(u.username)}, enter this code on the page where you signed up to open your Crown account.${codeBox(code)}Or confirm with one click:`,
      { href: link, label: "Confirm my email" },
      `The code and the button work for ${VERIFY_MIN} minutes. If you did not create a Crown account, ignore this email and nothing happens.`));
}

// ---- failed sign-ins: counted per account, so guessing one password is slow from any number of addresses ----
const fails = new Map();
const failCount = key => { const e = fails.get(key); return e && now() <= e.reset ? e.n : 0; };
function failHit(key, windowMs){
  const t = now(); let e = fails.get(key);
  if (!e || t > e.reset) { e = { n:0, reset:t + windowMs }; fails.set(key, e); }
  return ++e.n;
}
const DUMMY_HASH = bcrypt.hashSync("crown-no-such-account", 10);   // compared against when the email is unknown, so timing tells nothing
// -> { u } on success, otherwise { status, body } ready to send
async function checkLogin(req, email, password){
  if (rateLimited("auth:" + clientIp(req), 12, 60000)) return { status:429, body:{ error:"rate", message:"Too many attempts. Try again shortly." } };
  if (failCount("lf:" + email) >= 8) return { status:429, body:{ error:"locked", message:"Too many failed attempts on this account. Wait 15 minutes, or reset your password." } };
  const u = email ? q.userByEmail.get(email) : null;
  const ok = await bcrypt.compare(String(password || "").slice(0, 200), u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok) {
    const n = failHit("lf:" + email, 15 * 60000);
    audit(req, n === 8 ? "login_locked" : "login_fail", String(email).slice(0, 120));
    return { status:401, body:{ error:"bad_creds", message:"Wrong email or password." } };
  }
  if (u.suspended) { audit(req, "login_suspended", u.email); return { status:403, body:{ error:"suspended", message:"This account is suspended. Contact support." } }; }
  fails.delete("lf:" + email);
  return { u };
}

// ---- analytics plumbing ----
const qa = {
  logEvent:   db.prepare("INSERT INTO events (ts, path, ref, ip_hash) VALUES (?,?,?,?)"),
  logUse:     db.prepare("INSERT INTO usage_log (ts, user_id, kind, tokens) VALUES (?,?,?,?)"),
  logPay:     db.prepare("INSERT OR IGNORE INTO payments (ts, user_id, email, kind, amount_cents, currency, stripe_id) VALUES (?,?,?,?,?,?,?)"),
  viewsSince: db.prepare("SELECT COUNT(*) AS c FROM events WHERE ts >= ?"),
  uniqSince:  db.prepare("SELECT COUNT(DISTINCT ip_hash) AS c FROM events WHERE ts >= ?"),
  viewsRange: db.prepare("SELECT COUNT(*) AS c FROM events WHERE ts >= ? AND ts < ?"),
  uniqRange:  db.prepare("SELECT COUNT(DISTINCT ip_hash) AS c FROM events WHERE ts >= ? AND ts < ?"),
  topPaths:   db.prepare("SELECT path, COUNT(*) AS c FROM events WHERE ts >= ? GROUP BY path ORDER BY c DESC LIMIT 8"),
  topRefs:    db.prepare("SELECT ref, COUNT(*) AS c FROM events WHERE ts >= ? AND ref IS NOT NULL AND ref != '' GROUP BY ref ORDER BY c DESC LIMIT 8"),
  tokSince:   db.prepare("SELECT COALESCE(SUM(tokens),0) AS t, COUNT(*) AS c FROM usage_log WHERE ts >= ?"),
  tokRange:   db.prepare("SELECT COALESCE(SUM(tokens),0) AS t FROM usage_log WHERE ts >= ? AND ts < ?"),
  tokByKind:  db.prepare("SELECT kind, COALESCE(SUM(tokens),0) AS t, COUNT(*) AS c FROM usage_log WHERE ts >= ? GROUP BY kind ORDER BY t DESC"),
  activeSince:db.prepare("SELECT COUNT(DISTINCT user_id) AS c FROM usage_log WHERE ts >= ? AND user_id IS NOT NULL"),
  paySince:   db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS s, COUNT(*) AS c FROM payments WHERE ts >= ?"),
  payByKind:  db.prepare("SELECT kind, COALESCE(SUM(amount_cents),0) AS s, COUNT(*) AS c FROM payments WHERE ts >= ? GROUP BY kind ORDER BY s DESC"),
  payRecent:  db.prepare("SELECT ts, email, kind, amount_cents, currency FROM payments ORDER BY ts DESC LIMIT 8"),
  payLife:    db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS s, COUNT(*) AS c FROM payments"),
};
const BEACON_SALT = process.env.BEACON_SALT || STRIPE_WHSEC || "crown-house";
const dayHash = ip => crypto.createHash("sha256")
  .update(ip + "|" + new Date().toISOString().slice(0, 10) + "|" + BEACON_SALT)
  .digest("hex").slice(0, 16);
const logUse = (uid, kind, tokens) => { try { qa.logUse.run(now(), uid, kind, Math.max(0, tokens | 0)); } catch (_) {} };

// in-memory rate limiter (per key)
const rl = new Map();
function rateLimited(key, max, windowMs){
  const t = now(); let e = rl.get(key);
  if (!e || t > e.reset) { e = { n:0, reset:t+windowMs }; rl.set(key, e); }
  e.n++; return e.n > max;
}
const sweep = setInterval(() => { const t = now(); for (const [k,v] of rl) if (t > v.reset) rl.delete(k); }, 5*60*1000);
if (sweep.unref) sweep.unref();

const app = express();
app.disable("x-powered-by");

// A handler that throws or rejects must never take the whole server down, and must never show
// a stack trace to the visitor. Every route added below passes its errors to the handler at the bottom.
for (const m of ["get", "post", "put", "delete"]) {
  const orig = app[m].bind(app);
  app[m] = (p, ...hs) => orig(p, ...hs.map(h => (typeof h !== "function" || h.length === 4) ? h : function (req, res, next) {
    try { const r = h(req, res, next); if (r && typeof r.catch === "function") r.catch(next); }
    catch (e) { next(e); }
  }));
}

/* Stripe webhook: RAW body, registered BEFORE express.json() */
// A subscription is a Floor subscription when it carries the FLOOR_PRICE_ID price.
// Set FLOOR_PRICE_ID in crown.env to the price behind the Discord payment link.
function isFloorSub(sub) {
  try { return !!(FLOOR_PRICE_ID && sub.items && sub.items.data && sub.items.data.some(i => i.price && i.price.id === FLOOR_PRICE_ID)); }
  catch (_) { return false; }
}

app.post("/api/stripe/webhook", express.raw({ type: "application/json" }), (req, res) => {
  if (!stripe || !STRIPE_WHSEC) return res.status(400).send("Stripe not configured");
  let event;
  try { event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], STRIPE_WHSEC); }
  catch (err) { console.error("Webhook signature failed:", err.message); return res.status(400).send("Webhook signature check failed"); }
  try {
    if (event.type === "checkout.session.completed") {
      const s = event.data.object;
      const md = s.metadata || {};
      const email = String(s.customer_email || (s.customer_details && s.customer_details.email) || "").toLowerCase();
      let u = s.client_reference_id ? q.userById.get(parseInt(s.client_reference_id, 10)) : null;
      if (!u && email) u = q.userByEmail.get(email);
      try { qa.logPay.run(now(), u ? u.id : null, email || null, String(md.kind || "crowned"), (s.amount_total | 0), String(s.currency || "usd"), String(s.id || "")); } catch (_) {}

      if (md.kind === "topup") {
        // one-time token pack: credit the balance, touch nothing else
        const tokens = parseInt(md.tokens || "0", 10) || 0;
        if (u && tokens > 0) { q.addTopup.run(tokens, u.id); if (s.customer && !u.stripe_customer_id) q.setCustomer.run(s.customer, u.id); console.log("TOPUP +" + tokens + " ->", u.email); }
        else console.log("TOPUP paid but no matching user:", email);
      } else if (md.kind === "floor") {
        // The Floor, bought through the Discord payment link. Grants the flag, never the Crowned tier.
        if (u) { q.setFloor.run(1, u.id); if (s.customer && !u.stripe_customer_id) q.setCustomer.run(s.customer, u.id); console.log("FLOOR ->", u.email); }
        else console.log("FLOOR paid but no matching Crown account for:", email, "(buyer must use their Crown login email; grant manually if needed)");
      } else {
        // default path: Crowned subscription
        if (u) { q.setTierCust.run("pro", s.customer || u.stripe_customer_id || null, u.id); console.log("PRO  ->", u.email); }
        else console.log("PAID but no matching user:", email);
      }
    } else if (event.type === "customer.subscription.deleted") {
      const sub = event.data.object; const u = q.userByCustomer.get(sub.customer);
      if (u) {
        if (isFloorSub(sub)) { q.setFloor.run(0, u.id); console.log("FLOOR ended ->", u.email); }
        else { q.setTier.run("free", u.id); console.log("FREE ->", u.email); }
      }
    } else if (event.type === "customer.subscription.updated") {
      const sub = event.data.object; const u = q.userByCustomer.get(sub.customer);
      if (u) {
        const active = (sub.status === "active" || sub.status === "trialing");
        if (isFloorSub(sub)) q.setFloor.run(active ? 1 : 0, u.id);
        else q.setTier.run(active ? "pro" : "free", u.id);
      }
    }
  } catch (e) { console.error("Webhook handler error:", e.message); }
  res.json({ received: true });
});

// ---- request guards: run before every /api route below (the Stripe webhook above is exempt) ----
const OWN_HOSTS = new Set();
try { const h = new URL(PUBLIC_URL).hostname.replace(/^www\./, ""); OWN_HOSTS.add(h); OWN_HOSTS.add("www." + h); } catch (_) {}
app.use("/api", (req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  // Backstop limit per visitor. Skipped when nginx is not passing the visitor's address (everyone would
  // look like 127.0.0.1 and share one allowance); harden-check.sh reports that misconfiguration.
  const vip = clientIp(req);
  if (vip !== "127.0.0.1" && vip !== "::1" && vip !== "::ffff:127.0.0.1" && rateLimited("all:" + vip, 300, 60000)) return res.status(429).json({ error:"rate", message:"Too many requests. Slow down a moment." });
  // Anything that changes data must come from our own pages. A browser on another site always
  // announces itself in the Origin header; scripts and servers that send none are let through.
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
    const origin = req.headers.origin;
    let foreign = req.headers["sec-fetch-site"] === "cross-site";
    if (origin) {
      let h = "";
      try { h = new URL(origin).hostname; } catch (_) {}
      const own = String(req.headers.host || "").split(":")[0];
      foreign = !(h && (h === own || OWN_HOSTS.has(h)));
    }
    if (foreign) { audit(req, "origin_block", String(origin || "cross-site").slice(0, 120), req.originalUrl.slice(0, 80)); return res.status(403).json({ error:"bad_origin", message:"Request blocked." }); }
  }
  next();
});

// Body size by route: only the routes that carry attachments or saved chats may be large,
// and a visitor with no account never gets the large allowance.
const jsonBig = express.json({ limit:"14mb" }), jsonMid = express.json({ limit:"6mb" }), jsonSmall = express.json({ limit:"256kb" });
app.use((req, res, next) => {
  const p = req.path, signedIn = /(?:^|;\s*)crown_session=/.test(req.headers.cookie || "");
  if (signedIn && (p === "/api/chat" || p === "/api/room-chat")) return jsonBig(req, res, next);
  if (signedIn && (p === "/api/workspace" || p === "/api/account/avatar" || p === "/api/cowork")) return jsonMid(req, res, next);
  return jsonSmall(req, res, next);
});
app.use((req, _res, next) => { if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) req.body = {}; next(); });

// Public callers learn only that the service is up. The full picture is for the box itself and for admins.
app.get("/api/health", (req, res) => {
  const local = !req.headers["x-real-ip"] && !req.headers["x-forwarded-for"];
  const x = local ? null : getSession(req);
  if (!local && !(x && isAdmin(x.u))) return res.json({ ok:true });
  res.json({ ok:true, model:MODEL, keyLoaded:!!KEY, stripe:!!stripe, priceSet:!!STRIPE_PRICE, db:true, accounts:true, images:!!IMAGE_KEY, email:!!mailer, rooms:!!ROOMS_KEY, floorFeed:fs.existsSync(FLOOR_CONTEXT_PATH) });
});

// ---- auth ----
const cleanName = s => String(s || "").replace(/[\u0000-\u001f\u007f<>]/g, "").trim();
// An account that has not confirmed its email can sign in and look around, but cannot spend or buy.
function verifyBlock(u, res){
  if (!needsVerify(u)) return false;
  res.status(403).json({ error:"verify_required", message:"Confirm your email to continue. Enter the code we sent to " + u.email + "." });
  return true;
}
// The owner's pause switch for everything that costs model money. Admins pass so they can test.
function pausedBlock(u, res){
  if (!flag("chat_paused") || (u && isAdmin(u))) return false;
  res.status(503).json({ error:"paused", message:"Crown is paused for maintenance. It will be back shortly." });
  return true;
}

app.post("/api/register", async (req, res) => {
  const ip = clientIp(req);
  if (rateLimited("auth:"+ip, 12, 60000) || rateLimited("reg:"+ip, 6, 3600000)) return res.status(429).json({ error:"rate", message:"Too many attempts. Try again shortly." });
  if (!flag("signups_open")) return res.status(403).json({ error:"signups_closed", message:"New accounts are paused right now. Please check back soon." });
  const email = String(req.body.email || "").trim().toLowerCase();
  const username = cleanName(req.body.username);
  const password = String(req.body.password || "");
  if (!validEmail(email))    return res.status(400).json({ error:"bad_email", message:"Enter a valid email address." });
  if (username.length < 3 || username.length > 40) return res.status(400).json({ error:"bad_username", message:"Username must be 3 to 40 characters." });
  if (password.length < 8 || password.length > 200) return res.status(400).json({ error:"bad_password", message:"Password must be at least 8 characters." });
  const problem = await emailDomainProblem(email);
  if (problem) {
    audit(req, "signup_blocked", email, problem);
    return res.status(400).json({ error:"bad_email", message: problem === "disposable"
      ? "Temporary email addresses are not accepted. Use an address you keep."
      : "That address cannot receive email. Check it and try again." });
  }
  if (q.userByEmail.get(email)) return res.status(409).json({ error:"exists", message:"That email is already registered." });
  // An address on the admin list is never trusted until its owner proves the inbox.
  const adminAddr = ADMIN_EMAILS.includes(email);
  if (adminAddr && !mailer) return res.status(403).json({ error:"signups_closed", message:"That address cannot be registered right now." });
  const mustVerify = requireVerify() || adminAddr;
  let info;
  try { info = q.insertUser.run(email, username, await bcrypt.hash(password, 11), now(), now(), mustVerify ? 0 : 1); }
  catch (e) { return res.status(409).json({ error:"exists", message:"That email is already registered." }); }
  const u = q.userById.get(info.lastInsertRowid);
  newSession(res, u.id);
  audit(req, "register", email, mustVerify ? "awaiting confirmation" : "confirmation off");
  let sent = null;
  if (mustVerify) sent = await sendVerifyEmail(req, u, true);
  res.json({ user: publicUser(u), verify: mustVerify ? { required:true, sent: !!(sent && sent.ok) } : { required:false } });
});

// ---- email confirmation ----
app.post("/api/verify/send", async (req, res) => {
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  if (u.email_verified) return res.json({ ok:true, verified:true });
  if (!mailer) return res.status(503).json({ error:"email_unconfigured", message:"Email is not available right now." });
  const r = await sendVerifyEmail(req, u);
  if (!r.ok) return res.status(r.why === "wait" || r.why === "rate" ? 429 : 502).json({ error:r.why, message:
    r.why === "wait" ? "A code was just sent. Give it a minute before asking for another."
    : r.why === "rate" ? "Too many codes requested. Try again in an hour."
    : "We could not send the email right now. Try again in a few minutes." });
  res.json({ ok:true, message:"A new code is on its way to " + u.email + "." });
});

app.post("/api/verify", (req, res) => {
  if (rateLimited("verify:"+clientIp(req), 20, 60000)) return res.status(429).json({ error:"rate", message:"Too many attempts. Try again shortly." });
  const token = String(req.body.token || "");
  if (token) {                                         // the one-click link from the email; works without being signed in
    const row = /^[a-f0-9]{64}$/.test(token) ? qc.byTok.get(sha256(token)) : null;
    if (!row || row.purpose !== "verify" || row.expires_at < now())
      return res.status(400).json({ error:"bad_token", message:"This link is invalid or has expired. Log in to Crown and request a new code." });
    qc.use.run(row.id); qx.setVerified.run(1, row.user_id);
    const vu = q.userById.get(row.user_id);
    audit(req, "verified", vu && vu.email, "link");
    return res.json({ ok:true, verified:true });
  }
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  if (u.email_verified) return res.json({ ok:true, verified:true, user: publicUser(u) });
  const r = checkCode(u.id, "verify", req.body.code);
  if (r !== "ok") return res.status(400).json({ error:"bad_code", reason:r, message:
    r === "wrong" ? "That code is not right. Check the email and try again."
    : r === "locked" ? "Too many wrong tries. Request a new code."
    : "That code has expired. Request a new one." });
  qx.setVerified.run(1, u.id);
  audit(req, "verified", u.email, "code");
  res.json({ ok:true, verified:true, user: publicUser(q.userById.get(u.id)) });
});

// Mistyped the address at sign-up? It can be corrected until it is confirmed.
app.post("/api/verify/email", async (req, res) => {
  const ip = clientIp(req);
  if (rateLimited("auth:"+ip, 12, 60000) || rateLimited("chg:"+ip, 5, 3600000)) return res.status(429).json({ error:"rate", message:"Too many attempts. Try again shortly." });
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  if (u.email_verified) return res.status(400).json({ error:"already", message:"This address is already confirmed." });
  const email = String(req.body.email || "").trim().toLowerCase();
  if (!validEmail(email)) return res.status(400).json({ error:"bad_email", message:"Enter a valid email address." });
  if (ADMIN_EMAILS.includes(email)) return res.status(400).json({ error:"bad_email", message:"That address cannot be used." });
  const problem = await emailDomainProblem(email);
  if (problem) return res.status(400).json({ error:"bad_email", message: problem === "disposable" ? "Temporary email addresses are not accepted. Use an address you keep." : "That address cannot receive email. Check it and try again." });
  if (email !== u.email) {
    if (q.userByEmail.get(email)) return res.status(409).json({ error:"exists", message:"That email is already registered." });
    try { qx.setEmail.run(email, u.id); } catch (e) { return res.status(409).json({ error:"exists", message:"That email is already registered." }); }
    audit(req, "email_changed", email, "was " + u.email);
  }
  const fresh = q.userById.get(u.id);
  const r = await sendVerifyEmail(req, fresh, true);
  res.json({ user: publicUser(fresh), sent: !!r.ok });
});

app.post("/api/login", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase().slice(0, 254);
  const r = await checkLogin(req, email, req.body.password);
  if (!r.u) return res.status(r.status).json(r.body);
  qx.touchLogin.run(now(), r.u.id);
  newSession(res, r.u.id);
  res.json({ user: publicUser(rollPeriod(r.u)) });
});

app.post("/api/logout", (req, res) => {
  const t = parseCookies(req).crown_session; if (t) q.delSession.run(hashTok(t));
  res.clearCookie("crown_session", cookieOpts());
  res.clearCookie("crown_session", { path:"/" });   // also clear any old host-only cookie from before COOKIE_DOMAIN
  res.json({ ok:true });
});

app.get("/api/me", (req, res) => {
  const u = getSessionUser(req);
  res.json({ user: u ? publicUser(u) : null });
});

// ---- profile: update display name ----
app.post("/api/account/username", (req, res) => {
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  const username = cleanName(req.body.username);
  if (username.length < 3 || username.length > 40)
    return res.status(400).json({ error:"bad_username", message:"Name must be 3 to 40 characters." });
  q.setUsername.run(username, u.id);
  res.json({ user: publicUser(q.userById.get(u.id)) });
});

// ---- profile: change password (current password required) ----
app.post("/api/account/password", async (req, res) => {
  if (rateLimited("pw:"+clientIp(req), 8, 60000)) return res.status(429).json({ error:"rate", message:"Too many attempts. Try again shortly." });
  const x = getSession(req);
  if (!x) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  const u = x.u;
  const current  = String(req.body.current || "").slice(0, 200);
  const password = String(req.body.password || "");
  if (!(await bcrypt.compare(current, u.password_hash)))
    return res.status(403).json({ error:"bad_current", message:"Your current password is incorrect." });
  if (password.length < 8 || password.length > 200)
    return res.status(400).json({ error:"bad_password", message:"New password must be at least 8 characters." });
  q.setPassword.run(await bcrypt.hash(password, 11), u.id);
  qx.delOthers.run(u.id, x.s.token);                  // every other device is signed out; this one stays
  audit(req, "password_changed", u.email);
  res.json({ ok:true });
});

// ---- profile: set or remove avatar (small base64 image, stored in the DB) ----
app.post("/api/account/avatar", (req, res) => {
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  let avatar = req.body.avatar;
  if (avatar === null || avatar === "") { q.setAvatar.run(null, u.id); return res.json({ user: publicUser(q.userById.get(u.id)) }); }
  avatar = String(avatar || "");
  if (!/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(avatar))
    return res.status(400).json({ error:"bad_image", message:"Unsupported image format." });
  if (avatar.length > 700000)
    return res.status(413).json({ error:"too_large", message:"That image is too large. Please choose a smaller one." });
  q.setAvatar.run(avatar, u.id);
  res.json({ user: publicUser(q.userById.get(u.id)) });
});

// ---- password reset ----
app.post("/api/forgot", async (req, res) => {
  if (rateLimited("auth:"+clientIp(req), 12, 60000)) return res.status(429).json({ error:"rate", message:"Too many attempts. Try again shortly." });
  if (!mailer) return res.status(503).json({ error:"email_unconfigured", message:"Password reset isn't available yet." });
  const email = String(req.body.email || "").trim().toLowerCase();
  const u = validEmail(email) ? q.userByEmail.get(email) : null;
  // at most three reset emails an hour to any one address, so the form cannot be used to flood an inbox
  if (u && !rateLimited("forgot:"+email, 3, 3600000)) {
    const token = genToken();
    q.insertReset.run(sha256(token), u.id, now() + 3600000);  // valid 1 hour
    const link = `${PUBLIC_URL}/reset?token=${token}`;
    await sendMail(req, "reset", u.email, "Reset your Crown password",
      `Hi ${u.username},\n\nWe received a request to reset your Crown password. Use the link below within the next hour:\n\n${link}\n\nIf you didn't request this, you can safely ignore this email, your password won't change.\n\nBlackCrown VxJ`,
      mailShell("Reset your password",
        `Hi ${escapeHtml(u.username)}, we received a request to reset your Crown password. This link works for one hour.`,
        { href: link, label: "Reset password" },
        `If the button does not work, paste this into your browser:<br>${link}<br><br>If you did not ask for this, ignore this email and your password stays the same.`));
  }
  // Always generic, never reveal whether an email is registered.
  res.json({ ok:true, message:"If that email is registered, a reset link is on its way." });
});

app.post("/api/reset", async (req, res) => {
  if (rateLimited("auth:"+clientIp(req), 12, 60000)) return res.status(429).json({ error:"rate", message:"Too many attempts. Try again shortly." });
  const token = String(req.body.token || "");
  const password = String(req.body.password || "");
  if (password.length < 8 || password.length > 200) return res.status(400).json({ error:"bad_password", message:"Password must be at least 8 characters." });
  const row = token ? q.getReset.get(sha256(token)) : null;
  if (!row || row.used || row.expires_at < now()) return res.status(400).json({ error:"bad_token", message:"This reset link is invalid or has expired." });
  q.setPassword.run(await bcrypt.hash(password, 11), row.user_id);
  q.markResetUsed.run(sha256(token));
  q.delUserSessions.run(row.user_id);   // sign out everywhere after a reset
  qx.setVerified.run(1, row.user_id);   // the reset link went to the inbox, so the inbox is proven
  const ru = q.userById.get(row.user_id);
  if (ru) { fails.delete("lf:" + ru.email); audit(req, "password_reset", ru.email); }
  res.json({ ok:true });
});

/* ===== conversation memory compaction =====
   Older messages in long chats are distilled into one compact "memory" message by a
   cheap model, and the raw originals are dropped from storage. The chat keeps its
   memory, the database stays small, and prompts stay cheap. Runs async after saves. */
const SUMMARY_MODEL   = process.env.SUMMARY_MODEL || MODEL;
const COMPACT_TRIGGER = parseInt(process.env.COMPACT_TRIGGER_TOKENS || "6000", 10); // distill once a chat's raw history passes this
const COMPACT_KEEP    = parseInt(process.env.COMPACT_KEEP_MSGS || "10", 10);        // newest messages always kept verbatim
const estTok = s => Math.ceil((s || "").length / 4);
const compactTimers = new Map();
const qWs = {
  read:  db.prepare("SELECT data, updated_at FROM workspaces WHERE user_id = ?"),
  write: db.prepare("UPDATE workspaces SET data = ?, updated_at = ? WHERE user_id = ? AND updated_at = ?")
};
function scheduleCompaction(userId){
  if (!KEY) return;
  clearTimeout(compactTimers.get(userId));
  compactTimers.set(userId, setTimeout(() => {
    compactTimers.delete(userId);
    compactWorkspace(userId).catch(e => console.error("[compact]", e.message));
  }, 5000));
}
async function distill(transcript, prevMemory){
  const sys = "You distill chat transcripts into dense memory notes for an AI assistant. Keep every hard fact, name, number, decision, stated preference, open question, and the overall tone. Drop pleasantries and repetition. Write tight plain prose under 250 words. No preamble, no headers.";
  const user = (prevMemory ? "EXISTING MEMORY (fold this into the update):\n" + prevMemory + "\n\n" : "") + "TRANSCRIPT TO DISTILL:\n" + transcript;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type":"application/json", "x-api-key":KEY, "anthropic-version":"2023-06-01" },
    body: JSON.stringify({ model: SUMMARY_MODEL, max_tokens: 600, system: sys, messages: [{ role:"user", content:user }] })
  });
  if (!r.ok) throw new Error("summarizer HTTP " + r.status);
  const d = await r.json();
  return (d.content || []).filter(b => b.type === "text").map(b => b.text).join("").trim();
}
async function compactWorkspace(userId){
  const row = qWs.read.get(userId);
  if (!row) return;
  let d; try { d = JSON.parse(row.data); } catch (_) { return; }
  const chats = Array.isArray(d.chats) ? d.chats : [];
  let changed = false, budget = 3;                       // at most 3 distillations per pass
  for (const c of chats){
    if (budget <= 0) break;
    const msgs = Array.isArray(c.messages) ? c.messages : [];
    if (msgs.length <= COMPACT_KEEP + 2) continue;
    const prevMem = msgs[0] && msgs[0].role === "memory" ? msgs[0] : null;
    const body = prevMem ? msgs.slice(1) : msgs.slice();
    const rawTok = body.reduce((n, m) => n + estTok(typeof m.content === "string" ? m.content : ""), 0);
    if (rawTok < COMPACT_TRIGGER) continue;
    const keep = body.slice(-COMPACT_KEEP);
    const fold = body.slice(0, body.length - COMPACT_KEEP);
    if (!fold.length) continue;
    const transcript = fold.map(m => {
      if (m.image) return "ASSISTANT: (generated an image" + (m.prompt ? ": " + m.prompt : "") + ")";
      if (m.choice || typeof m.content !== "string" || !m.content) return null;
      return (m.role === "user" ? "USER: " : "ASSISTANT: ") + m.content;
    }).filter(Boolean).join("\n\n");
    if (!transcript) continue;
    try {
      const memo = await distill(transcript, prevMem ? prevMem.content : null);
      if (!memo) continue;
      c.messages = [{ role:"memory", content:memo, folded:(prevMem ? prevMem.folded || 0 : 0) + fold.length, at:now() }, ...keep];
      changed = true; budget--;
    } catch (e) { console.error("[compact] chat", c.id, e.message); }
  }
  if (!changed) return;
  const out = JSON.stringify({ chats, projects: Array.isArray(d.projects) ? d.projects : [] });
  const res = qWs.write.run(out, now(), userId, row.updated_at);
  if (res.changes === 0) scheduleCompaction(userId);     // a newer save landed mid-distill; redo against it
}

// ---- per-user workspace (chats + projects persistence) ----
app.get("/api/workspace", (req, res) => {
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  const row = q.getWorkspace.get(u.id);
  if (!row) return res.json({ chats:[], projects:[] });
  try {
    const d = JSON.parse(row.data);
    res.json({ chats: Array.isArray(d.chats) ? d.chats : [], projects: Array.isArray(d.projects) ? d.projects : [] });
  } catch (_) { res.json({ chats:[], projects:[] }); }
});
app.put("/api/workspace", (req, res) => {
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  const chats    = Array.isArray(req.body.chats)    ? req.body.chats    : [];
  const projects = Array.isArray(req.body.projects) ? req.body.projects : [];
  const data = JSON.stringify({ chats, projects });
  if (data.length > 4500000) return res.status(413).json({ error:"too_large", message:"Workspace is too large to save." });
  q.upsertWorkspace.run(u.id, data, now());
  res.json({ ok:true });
  scheduleCompaction(u.id);
});

// ---- first-party page-view beacon: no cookies, no PII, IPs hashed with a daily salt ----
function beacon(req, res) {
  try {
    const ua = String(req.headers["user-agent"] || "");
    if (/bot|crawl|spider|slurp|bingpreview|headless|lighthouse|pingdom|monitor/i.test(ua)) return res.status(204).end();
    const ip = clientIp(req);
    if (rateLimited("beacon:" + ip, 60, 60000)) return res.status(204).end();
    let p = String(req.query.p || "/").slice(0, 120);
    if (!p.startsWith("/")) p = "/";
    p = p.replace(/[?#].*$/, "").replace(/\.html$/, "") || "/";
    let ref = "";
    try { const h = new URL(String(req.query.r || "")).hostname.replace(/^www\./, ""); if (h && !/blackcrown-intelligence\.com$/i.test(h)) ref = h.slice(0, 80); } catch (_) {}
    qa.logEvent.run(now(), p, ref, dayHash(ip));
  } catch (_) {}
  res.status(204).end();
}
// navigator.sendBeacon always POSTs. This route used to answer GET only, so page views from
// real browsers were never counted. Both are accepted now.
app.get("/api/beacon", beacon);
app.post("/api/beacon", beacon);

// ---- admin terminal ----
// Two locks. The account must be on the ADMIN_EMAILS list, AND this browser must have been unlocked
// within the last ADMIN_HOURS with the password plus a one-time code emailed to that address.
// A stolen chat cookie on its own opens nothing here.
function adminSession(req){ const x = getSession(req); return x && isAdmin(x.u) ? x : null; }
function requireAdmin(req, res){
  const x = adminSession(req);
  if (!x || (x.s.admin_until || 0) < now()) { res.status(401).json({ error:"admin_locked", message:"The terminal is locked. Sign in again." }); return null; }
  return x;
}

app.get("/api/admin/status", (req, res) => {
  const x = adminSession(req);
  const open = !!(x && (x.s.admin_until || 0) > now());
  res.json({ unlocked: open, until: open ? x.s.admin_until : 0 });
});

app.post("/api/admin/login", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase().slice(0, 254);
  const r = await checkLogin(req, email, req.body.password);
  if (!r.u) return res.status(r.status).json(r.body);
  if (!isAdmin(r.u)) {                                 // same answer as a wrong password: the door does not say who is on the list
    audit(req, "admin_denied", email, "not an administrator");
    return res.status(401).json({ error:"bad_creds", message:"Wrong email or password." });
  }
  qx.touchLogin.run(now(), r.u.id);
  const old = parseCookies(req).crown_session; if (old) q.delSession.run(hashTok(old));
  const token = newSession(res, r.u.id);               // the terminal always gets a fresh session
  if (ADMIN_2FA && mailer) {
    const { code } = issueCode(r.u.id, "admin", 10, false);
    const m = await sendMail(req, "admin_code", r.u.email, "Your Crown admin sign-in code",
      `Your Crown admin sign-in code is ${code}\n\nIt works for 10 minutes. If you did not just sign in to the admin terminal, change your password now.\n\nBlackCrown VxJ`,
      mailShell("Admin sign-in code", `Enter this code to open the Crown admin terminal.${codeBox(code)}`, null,
        "It works for 10 minutes. If you did not just sign in to the admin terminal, someone has your password: change it now."));
    if (!m.ok) {
      audit(req, "admin_code_fail", email, m.why);
      return res.status(502).json({ error:"mail", message:"The sign-in code could not be emailed. Fix the mail service, or set ADMIN_2FA=off in crown.env and restart to sign in with the password alone." });
    }
    audit(req, "admin_password_ok", email, "code sent");
    return res.json({ step:"code", to: maskEmail(r.u.email) });
  }
  qx.unlock.run(now() + ADMIN_HOURS * 3600000, hashTok(token));
  audit(req, "admin_unlock", email, "password only", email);
  res.json({ step:"done" });
});

app.post("/api/admin/verify", (req, res) => {
  if (rateLimited("auth:"+clientIp(req), 12, 60000)) return res.status(429).json({ error:"rate", message:"Too many attempts. Try again shortly." });
  const x = adminSession(req);
  if (!x) return res.status(401).json({ error:"admin_locked", message:"Sign in again." });
  const r = checkCode(x.u.id, "admin", req.body.code);
  if (r !== "ok") {
    audit(req, "admin_code_bad", x.u.email, r);
    return res.status(400).json({ error:"bad_code", reason:r, message: r === "wrong" ? "That code is not right." : r === "locked" ? "Too many wrong tries. Sign in again for a new code." : "That code has expired. Sign in again for a new one." });
  }
  qx.unlock.run(now() + ADMIN_HOURS * 3600000, x.s.token);
  audit(req, "admin_unlock", x.u.email, "password and code", x.u.email);
  res.json({ ok:true });
});

app.post("/api/admin/lock", (req, res) => {
  const x = adminSession(req);
  if (x) { qx.unlock.run(0, x.s.token); audit(req, "admin_lock", x.u.email, null, x.u.email); }
  res.json({ ok:true });
});

// The terminal itself. It is not a public file: the server hands it only to an unlocked admin session.
app.get("/api/admin/app", (req, res) => {
  const x = adminSession(req);
  if (!x || (x.s.admin_until || 0) < now()) return res.redirect(302, "/admin");
  let html;
  try { html = fs.readFileSync(path.join(__dirname, "admin-app.tpl"), "utf8"); }
  catch (_) { return res.status(500).type("text/plain").send("admin-app.tpl is missing next to server.js"); }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.send(html);
});

// what each account looks like in the terminal
function adminUsers(){
  const t = now();
  return qx.adminUsers.all({ t, d30: t - 30 * 86400000 }).map(u => Object.assign(u, { admin: ADMIN_EMAILS.includes(String(u.email).toLowerCase()) }));
}
const placeholderAddr = e => { const d = String(e).split("@")[1] || ""; return RESERVED_DOMAINS.has(d) || RESERVED_TLDS.test(d) || DISPOSABLE.has(d); };

// Is the room engine really answering, and how old is the Korvus feed? "Configured" is not "working".
async function liveChecks(){
  let rooms = null, roomsMs = null;
  if (ROOMS_KEY) {
    const t0 = now();
    try { const r = await fetch(ROOMS_BASE.replace(/\/api\/v1$/, "") + "/api/ping", { signal: AbortSignal.timeout(2500) }); rooms = r.ok; roomsMs = now() - t0; }
    catch (_) { rooms = false; }
  }
  let floorAgeMin = null;
  try { const ctx = JSON.parse(fs.readFileSync(FLOOR_CONTEXT_PATH, "utf8")); if (ctx && ctx.generated_at) floorAgeMin = Math.round((now() - ctx.generated_at) / 60000); } catch (_) {}
  return { rooms, roomsMs, floorAgeMin };
}

app.post("/api/admin/user", async (req, res) => {
  const x = requireAdmin(req, res); if (!x) return;
  const id = parseInt(req.body.id, 10);
  const action = String(req.body.action || "");
  const t = Number.isFinite(id) ? q.userById.get(id) : null;
  if (!t) return res.status(404).json({ error:"not_found", message:"No such account." });
  const targetAdmin = ADMIN_EMAILS.includes(String(t.email).toLowerCase());
  const self = t.id === x.u.id;
  let message = "", detail = "";
  switch (action) {
    case "verify":    qx.setVerified.run(1, t.id); message = "Marked as confirmed."; break;
    case "resend": {
      if (t.email_verified) return res.status(400).json({ error:"already", message:"This address is already confirmed." });
      const r = await sendVerifyEmail(req, t, true);
      if (!r.ok) return res.status(502).json({ error:"mail", message:"The email could not be sent (" + r.why + ")." });
      message = "Confirmation email sent to " + t.email + "."; break;
    }
    case "suspend":
      if (targetAdmin) return res.status(400).json({ error:"protected", message:"Administrator accounts cannot be suspended from here." });
      qx.setSuspended.run(1, t.id); q.delUserSessions.run(t.id); message = "Suspended and signed out everywhere."; break;
    case "unsuspend": qx.setSuspended.run(0, t.id); message = "Suspension lifted."; break;
    case "signout":
      if (self) qx.delOthers.run(t.id, x.s.token); else q.delUserSessions.run(t.id);
      message = self ? "Your other devices are signed out." : "Signed out on every device."; break;
    case "floor": {
      const on = req.body.value ? 1 : 0; q.setFloor.run(on, t.id); detail = on ? "granted" : "removed";
      message = on ? "The Floor granted." : "The Floor removed."; break;
    }
    case "tier": {
      const tier = req.body.value === "pro" ? "pro" : "free"; q.setTier.run(tier, t.id); detail = tier;
      message = tier === "pro" ? "Crowned without charge. Stripe is not involved." : "Set to Free." + (t.stripe_customer_id ? " If a Stripe subscription is still active, cancel it there too." : ""); break;
    }
    case "credit": {
      const usd = Number(req.body.value);
      if (!Number.isFinite(usd) || usd === 0 || Math.abs(usd) > 500) return res.status(400).json({ error:"bad_amount", message:"Enter an amount between -500 and 500 dollars." });
      q.addTopup.run(Math.round(usd * CREDIT_TOKENS_PER_USD), t.id); detail = (usd > 0 ? "+" : "") + usd.toFixed(2) + " USD";
      message = (usd > 0 ? "Added $" : "Removed $") + Math.abs(usd).toFixed(2) + " of credit."; break;
    }
    case "reset_usage": q.setTokens.run(0, t.period_start, t.id); message = "This period's usage reset to zero."; break;
    case "delete":
      if (targetAdmin) return res.status(400).json({ error:"protected", message:"Administrator accounts cannot be deleted from here." });
      // Paying customers: deleting the row would not stop Stripe from billing them.
      if (t.tier === "pro" && t.stripe_customer_id || t.floor && t.stripe_customer_id)
        return res.status(409).json({ error:"paying", message:"This account may have an active Stripe plan. Cancel it in the Stripe dashboard first, then delete." });
      // account, sessions, chats, codes and reset tokens go; usage_log and payments stay as the historical ledger
      db.transaction(() => { qdel.sessions.run(t.id); qdel.workspace.run(t.id); qdel.resets.run(t.id); qc.drop.run(t.id); qdel.user.run(t.id); })();
      audit(req, "admin_delete", t.email, "id " + t.id, x.u.email);
      return res.json({ ok:true, deleted:true, message:"Account deleted." });
    default: return res.status(400).json({ error:"bad_action", message:"Unknown action." });
  }
  audit(req, "admin_" + action, t.email, detail, x.u.email);
  res.json({ ok:true, message, user: adminUsers().find(u => u.id === t.id) || null });
});

app.post("/api/admin/settings", (req, res) => {
  const x = requireAdmin(req, res); if (!x) return;
  const k = String(req.body.key || "");
  if (!Object.prototype.hasOwnProperty.call(SETTING_DEFAULTS, k)) return res.status(400).json({ error:"bad_key", message:"Unknown switch." });
  const v = req.body.value ? "1" : "0";
  qs.set.run(k, v);
  audit(req, "admin_setting", k, v === "1" ? "on" : "off", x.u.email);
  res.json({ ok:true, settings: allSettings(), verificationActive: requireVerify() });
});

// Clear out sign-ups that never confirmed their address. Never touches anyone who paid or holds credit.
app.post("/api/admin/purge-unverified", (req, res) => {
  const x = requireAdmin(req, res); if (!x) return;
  const days = Math.min(365, Math.max(1, parseInt(req.body.days, 10) || 7));
  const rows = qx.staleUnverified.all(now() - days * 86400000).filter(r => !ADMIN_EMAILS.includes(String(r.email).toLowerCase()));
  db.transaction(() => { for (const r of rows) { qdel.sessions.run(r.id); qdel.workspace.run(r.id); qdel.resets.run(r.id); qc.drop.run(r.id); qdel.user.run(r.id); } })();
  audit(req, "admin_purge", rows.length + " accounts", "unconfirmed for " + days + "+ days", x.u.email);
  res.json({ ok:true, removed: rows.length });
});

// Panic button: every browser signed in to Crown is signed out, except this one.
app.post("/api/admin/signout-all", (req, res) => {
  const x = requireAdmin(req, res); if (!x) return;
  const n = qx.delAllBut.run(x.s.token).changes;
  audit(req, "admin_signout_all", n + " sessions", null, x.u.email);
  res.json({ ok:true, removed: n });
});

const qdel = {
  sessions:  db.prepare("DELETE FROM sessions WHERE user_id = ?"),
  workspace: db.prepare("DELETE FROM workspaces WHERE user_id = ?"),
  resets:    db.prepare("DELETE FROM password_resets WHERE user_id = ?"),
  user:      db.prepare("DELETE FROM users WHERE id = ?")
};

// ---- server-to-server numbers for the BlackCrown admin Board ----
// The admin's agents kept stalling on "Crown post clicks and signups". Same
// counts as the admin portal, minus anything personal, behind a shared secret:
// CROWN_FEED_KEY in this box's .env and the admin box's .env. Off when unset.
app.get("/api/feed/overview", (req, res) => {
  const want = String(process.env.CROWN_FEED_KEY || "");
  const got = String(req.get("x-feed-key") || "");
  if (!want || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want)))
    return res.status(403).json({ error:"forbidden" });
  const DAY = 86400000, t = now();
  const total = q.countAll.get().c, pro = q.countPro.get().c;
  res.json({
    accounts: { total, pro, free: total - pro, signups7d: q.countSince.get(t - 7*DAY).c, signupsPrior7d: q.countSince.get(t - 14*DAY).c - q.countSince.get(t - 7*DAY).c, signups30d: q.countSince.get(t - 30*DAY).c },
    revenue: { mrr: Math.round(pro*PRO_PRICE_USD*100)/100, currency:"USD" },
    traffic: {
      d7: { views: qa.viewsSince.get(t-7*DAY).c, uniques: qa.uniqSince.get(t-7*DAY).c },
      prior7: { views: qa.viewsRange.get(t-14*DAY, t-7*DAY).c, uniques: qa.uniqRange.get(t-14*DAY, t-7*DAY).c },
      topPaths7d: qa.topPaths.all(t-7*DAY), topRefs7d: qa.topRefs.all(t-7*DAY)
    },
    usage: { active7d: qa.activeSince.get(t-7*DAY).c },
    at: new Date(t).toISOString()
  });
});

// ---- server-to-server: Karasu's reader asks one room one question ----
// Karasu has Crown write its desk reads and approve them. The room engine is never exposed, so Karasu
// asks through this one door: KARASU_READER_KEY in this box's crown.env, and the same value as
// CROWN_KEY in Karasu's .env. Off when unset. It reaches a single room (KARASU_READER_ROOM, default
// deep-logic), bills no account, and keeps no thread: every question is its own session.
const KARASU_ROOM = String(process.env.KARASU_READER_ROOM || "deep-logic").trim().toLowerCase().replace(/[^a-z0-9-]/g, "");
app.post("/api/feed/read", async (req, res) => {
  const want = String(process.env.KARASU_READER_KEY || ""), got = String(req.get("x-karasu-key") || "");
  if (want.length < 24 || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want)))
    return res.status(403).json({ error:"forbidden" });
  if (!ROOMS_KEY || !KARASU_ROOM) return res.status(503).json({ error:"rooms_off", message:"The room engine is not set up on this box." });
  if (rateLimited("karasu-read", 120, 3600000)) return res.status(429).json({ error:"rate", message:"Too many reads this hour." });
  const message = typeof req.body.message === "string" ? req.body.message : "";
  const tag = String(req.body.tag || "read").replace(/[^\w-]/g, "").slice(0, 40) || "read";
  if (message.length < 20 || message.length > 24000) return res.status(400).json({ error:"bad_message", message:"Send a message of 20 to 24,000 characters." });
  try {
    const upstream = await fetch(`${ROOMS_BASE}/workspace/${KARASU_ROOM}/chat`, {
      method: "POST",
      headers: { "content-type":"application/json", "authorization":"Bearer " + ROOMS_KEY },
      body: JSON.stringify({ message, mode:"chat", sessionId:`karasu-${tag}-${now()}` }),
      signal: AbortSignal.timeout(110000)   // nginx gives up at 120s, so answer first
    });
    const data = await upstream.json().catch(() => null);
    if (!upstream.ok || !data || data.error) {
      const msg = (data && (data.error || data.message)) || ("Room request failed (" + upstream.status + ")");
      console.error("[feed/read] " + KARASU_ROOM + ": " + (typeof msg === "string" ? msg : JSON.stringify(msg)).slice(0, 200));
      return res.status(502).json({ error:"room_error", message:"The room did not answer." });
    }
    const text = String(data.textResponse || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
    if (!text) return res.status(502).json({ error:"room_empty", message:"The room returned an empty answer." });
    res.json({ text, room: KARASU_ROOM });
  } catch (e) {
    const slow = e && e.name === "TimeoutError";
    console.error("[feed/read] " + (slow ? "timed out" : String((e && e.message) || e).slice(0, 160)));
    res.status(slow ? 504 : 502).json({ error: slow ? "room_timeout" : "room_error", message: slow ? "The room took too long to answer." : "The room could not be reached." });
  }
});

app.get("/api/admin/overview", async (req, res) => {
  const x = requireAdmin(req, res); if (!x) return;
  const DAY = 86400000, t = now();
  const total = q.countAll.get().c;
  const pro   = q.countPro.get().c;
  const free  = total - pro;
  const d7    = q.countSince.get(t - 7  * DAY).c;
  const d30   = q.countSince.get(t - 30 * DAY).c;
  const dayStart = t - (t % DAY);
  const series = [];
  for (let i = 13; i >= 0; i--) {
    const a0 = dayStart - i * DAY, b0 = a0 + DAY;
    const d = new Date(a0);
    series.push({ d: String(d.getUTCMonth()+1).padStart(2,"0") + "/" + String(d.getUTCDate()).padStart(2,"0"),
      v: qa.viewsRange.get(a0, b0).c, u: qa.uniqRange.get(a0, b0).c, t: qa.tokRange.get(a0, b0).t,
      s: q.countSince.get(a0).c - q.countSince.get(b0).c });
  }
  const r30 = qa.paySince.get(t - 30 * DAY);
  const life = qa.payLife.get();
  const live = await liveChecks();
  const users = adminUsers();
  const counts = Object.fromEntries(qaud.counts.all(t - DAY).map(r => [r.action, r.c]));
  const anonToday = qx.anonSince.get(dayStart).t;
  const unverified = qx.countUnverified.get().c;
  const settings = allSettings();
  const traffic7 = { views: qa.viewsSince.get(t-7*DAY).c, uniques: qa.uniqSince.get(t-7*DAY).c };

  // Plain-English list of what deserves the owner's eye, worst first.
  const attention = [];
  const warn = (level, text) => attention.push({ level, text });
  if (!mailer) warn("bad", "Email is not configured, so sign-up confirmation and password resets are off.");
  if (counts.mail_fail) warn("bad", counts.mail_fail + " email" + (counts.mail_fail > 1 ? "s" : "") + " failed to send in the last day. New sign-ups cannot confirm until this is fixed (see the audit trail for the reason).");
  if (ROOMS_KEY && live.rooms === false) warn("bad", "The room engine is not answering. The Rooms are down for customers.");
  if (settings.chat_paused) warn("bad", "Crown is paused: no one but you can chat.");
  if (!settings.signups_open) warn("warn", "Sign-ups are closed.");
  if (!settings.require_verification) warn("warn", "Email confirmation is switched off, so any address can open an account.");
  if (!STRIPE_WHSEC && stripe) warn("warn", "Stripe has no webhook secret, so payments will not unlock accounts.");
  if (live.floorAgeMin !== null && live.floorAgeMin > FLOOR_MAX_AGE_MIN) warn("warn", "The Korvus feed for The Floor is " + live.floorAgeMin + " minutes old. The Floor is answering without live data.");
  if ((counts.login_fail || 0) + (counts.login_locked || 0) >= 20) warn("warn", ((counts.login_fail || 0) + (counts.login_locked || 0)) + " failed sign-in attempts in the last day.");
  if (anonToday >= ANON_DAILY_CAP * 0.8) warn("warn", "Visitors without an account have used " + Math.round(anonToday / ANON_DAILY_CAP * 100) + "% of today's free trial budget.");
  const placeholders = users.filter(u => placeholderAddr(u.email));
  if (placeholders.length) warn("warn", placeholders.length + " account" + (placeholders.length > 1 ? "s use" : " uses") + " a placeholder address (" + placeholders.slice(0, 3).map(u => u.email).join(", ") + "). These are test sign-ups and can be deleted.");
  const staleUnv = users.filter(u => !u.email_verified && u.created_at < t - 7 * DAY).length;
  if (staleUnv) warn("info", staleUnv + " unconfirmed account" + (staleUnv > 1 ? "s are" : " is") + " more than a week old. Controls has a one-click clean-up.");
  if (!traffic7.uniques) warn("info", "No visitors were recorded in the last 7 days.");
  if (!ADMIN_2FA) warn("info", "The emailed admin code is switched off (ADMIN_2FA=off). The terminal opens with the password alone.");

  res.json({
    me: { email: x.u.email, username: x.u.username, until: x.s.admin_until, twoFactor: ADMIN_2FA && !!mailer },
    statuses: { anthropic:!!KEY, stripe:!!stripe, priceSet:!!STRIPE_PRICE, webhook:!!STRIPE_WHSEC, images:!!IMAGE_KEY, db:true,
                roomsSet:!!ROOMS_KEY, rooms:live.rooms, roomsMs:live.roomsMs, floorFeed:fs.existsSync(FLOOR_CONTEXT_PATH), floorAgeMin:live.floorAgeMin, floorMaxMin:FLOOR_MAX_AGE_MIN, email:!!mailer },
    stats:    { total, pro, free, signups7d:d7, signups30d:d30, conversionPct: total ? Math.round((pro/total)*1000)/10 : 0, unverified, suspended: qx.countSuspended.get().c },
    revenue:  { proCount:pro, pricePerMonth:PRO_PRICE_USD, mrr: Math.round(pro*PRO_PRICE_USD*100)/100, annualRunRate: Math.round(pro*PRO_PRICE_USD*12*100)/100, currency:"USD" },
    traffic: {
      today:  { views: qa.viewsSince.get(dayStart).c, uniques: qa.uniqSince.get(dayStart).c },
      d7:     traffic7,
      d30:    { views: qa.viewsSince.get(t-30*DAY).c, uniques: qa.uniqSince.get(t-30*DAY).c },
      series, topPaths: qa.topPaths.all(t-30*DAY), topRefs: qa.topRefs.all(t-30*DAY)
    },
    usage: {
      today: qa.tokSince.get(dayStart), d30: qa.tokSince.get(t-30*DAY),
      byKind30: qa.tokByKind.all(t-30*DAY),
      activeToday: qa.activeSince.get(dayStart).c, active7d: qa.activeSince.get(t-7*DAY).c,
      anonToday, anonDailyCap: ANON_DAILY_CAP
    },
    receipts: {
      d30: { cents: r30.s, count: r30.c }, byKind30: qa.payByKind.all(t-30*DAY),
      lifetime: { cents: life.s, count: life.c }, recent: qa.payRecent.all()
    },
    security: {
      failedLogins24h: (counts.login_fail || 0) + (counts.login_locked || 0), lockouts24h: counts.login_locked || 0,
      blockedSignups24h: counts.signup_blocked || 0, blockedOrigins24h: counts.origin_block || 0,
      mailSent24h: counts.mail_sent || 0, mailFailed24h: counts.mail_fail || 0,
      adminDenied24h: (counts.admin_denied || 0) + (counts.admin_code_bad || 0),
      sessions: qx.liveSessions.get(t).c, unverified
    },
    limits: { free: FREE_LIMIT, anon: ANON_LIMIT, proFairUse: PRO_FAIR_USE, tokensPerUsd: CREDIT_TOKENS_PER_USD, adminHours: ADMIN_HOURS, verifyMinutes: VERIFY_MIN, mailDailyCap: MAIL_DAILY_CAP },
    settings, verificationActive: requireVerify(),
    attention,
    audit: qaud.recent.all(120),
    users
  });
});


app.post("/api/chat", async (req, res) => {
  if (rateLimited("chat:"+clientIp(req), 30, 60000)) return res.status(429).json({ error:"rate", message:"You're going a bit fast. Give it a moment." });
  if (!KEY) return res.status(500).json({ error:"no_key", message:"ANTHROPIC_API_KEY not set on the server." });

  const u = getSessionUser(req);
  if (pausedBlock(u, res) || verifyBlock(u, res)) return;
  let tier, limit, used, apply;
  if (u) {
    tier = effectiveTier(u); limit = userLimit(u); used = u.tokens_used;
    apply = n => q.addTokens.run(n, u.id);
  } else {
    if (!flag("anon_trial")) return res.status(401).json({ error:"auth_required", message:"Create a free account to start chatting with Crown." });
    // One shared daily budget for everyone without an account, so no crowd of addresses can run up the model bill.
    const dayStart = now() - (now() % 86400000);
    if (qx.anonSince.get(dayStart).t >= ANON_DAILY_CAP)
      return res.status(402).json({ error:"limit", tier:"free", used:ANON_LIMIT, limit:ANON_LIMIT, message:"The free trial is at capacity for today. Create a free account to keep going." });
    const ip = anonKey(clientIp(req));
    tier = "free"; limit = ANON_LIMIT;
    let a = q.anonGet.get(ip);
    if (a && now() - a.period_start >= PERIOD_MS) a = null;
    used = a ? a.tokens_used : 0;
    const start = a ? a.period_start : now();
    apply = n => q.anonUpsert.run(ip, used + n, start);
  }
  if (used >= limit) {
    return res.status(402).json({ error:"limit", tier, used, limit,
      message: u ? (tier === "pro"
            ? "You've reached the fair-use ceiling for this period. Please contact support."
            : "You've used your free monthly allowance. Get Crowned for all four rooms and a $100 monthly allowance.")
          : "You've reached the free trial limit. Create an account to keep going." });
  }
  try {
    const messages = sanitizeMessages(req.body.messages);
    if (!messages.length) return res.status(400).json({ error:"empty", message:"Nothing to send." });
    // Free and trial conversations are text only and bounded, so one request cannot overshoot the allowance.
    if (tier !== "pro") {
      if (messages.some(m => Array.isArray(m.content) && m.content.some(b => b.type !== "text")))
        return res.status(403).json({ error:"pro_only", message:"File uploads are a Crowned feature." });
      const chars = messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : m.content.reduce((k, b) => k + (b.text || "").length, 0)), 0);
      if (chars > (u ? FREE_MAX_CHARS : ANON_MAX_CHARS))
        return res.status(413).json({ error:"too_long", message: u ? "This conversation is too long for the free allowance. Start a new chat, or get Crowned." : "This conversation is too long for the free trial. Create a free account to keep going." });
    }

    // Web access: only for Pro (search costs ~$10/1k on top of tokens) and only when the user toggles it on.
    const useWeb = req.body.web === true && tier === "pro";
    const maxOut = tier === "pro" ? 2048 : Math.max(256, Math.min(2048, limit - used));
    const payload = { model:MODEL, max_tokens:maxOut, system:SYSTEM, messages, stream:true };
    if (useWeb) payload.tools = [{ type:"web_search_20250305", name:"web_search", max_uses:5 }];

    const callModel = body => fetch("https://api.anthropic.com/v1/messages", {
      method:"POST",
      headers:{ "content-type":"application/json", "x-api-key":KEY, "anthropic-version":"2023-06-01" },
      body: JSON.stringify(body)
    });

    let upstream = await callModel(payload);

    // If the web_search tool is the problem (e.g. not enabled for the org), don't take the whole
    // chat down. Drop the tool and retry once so the user still gets an answer.
    if (!upstream.ok && payload.tools) {
      const errText = await upstream.text().catch(() => "");
      console.error("[chat] web_search rejected (" + upstream.status + "), retrying without it: " + errText.slice(0, 300));
      delete payload.tools;
      upstream = await callModel(payload);
    }

    if (!upstream.ok) {
      let detail; try { detail = await upstream.json(); } catch { detail = await upstream.text().catch(() => ""); }
      const msg = detail && detail.error && detail.error.message ? detail.error.message : ("Model request failed (" + upstream.status + ")");
      console.error("[chat] Anthropic error " + upstream.status + ": " + msg);
      return res.status(502).json({ error:"model_error", message:"Crown could not reach the model just now. Try again in a moment." });
    }

    // ---- Server-Sent Events stream back to the browser ----
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");   // tell nginx NOT to buffer (no nginx config change needed)
    if (res.flushHeaders) res.flushHeaders();
    const send = obj => { try { res.write("data: " + JSON.stringify(obj) + "\n\n"); } catch {} };

    const dec = new TextDecoder();
    let buf = "", inTok = 0, outTok = 0, searched = false;
    let sentText = false, stopReason = null; const evCount = {};
    const results = [], cites = [];
    try {
      const reader = upstream.body.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream:true });
        let nl;
        while ((nl = buf.indexOf("\n\n")) >= 0) {
          const raw = buf.slice(0, nl); buf = buf.slice(nl + 2);
          const line = raw.split("\n").find(l => l.startsWith("data:"));
          if (!line) continue;
          const payload2 = line.slice(5).trim();
          if (!payload2 || payload2 === "[DONE]") continue;
          let ev; try { ev = JSON.parse(payload2); } catch { continue; }
          evCount[ev.type] = (evCount[ev.type] || 0) + 1;
          if (ev.type === "message_start") { inTok = ev.message?.usage?.input_tokens || 0; }
          else if (ev.type === "content_block_start") {
            const cb = ev.content_block || {};
            if (cb.type === "server_tool_use" && cb.name === "web_search") { if (!searched) { searched = true; send({ status:"searching" }); } }
            else if (cb.type === "web_search_tool_result") {
              if (!searched) { searched = true; send({ status:"searching" }); }
              if (Array.isArray(cb.content)) for (const r of cb.content) if (r && r.type === "web_search_result" && r.url) results.push({ title: r.title || r.url, url: r.url });
            }
          }
          else if (ev.type === "content_block_delta") {
            if (ev.delta?.type === "text_delta") { sentText = true; send({ t: ev.delta.text }); }
            else if (ev.delta?.type === "citations_delta" && ev.delta.citation?.url) cites.push({ title: ev.delta.citation.title || ev.delta.citation.url, url: ev.delta.citation.url });
          }
          else if (ev.type === "message_delta") { if (ev.usage?.output_tokens != null) outTok = ev.usage.output_tokens; if (ev.delta?.stop_reason) stopReason = ev.delta.stop_reason; }
          else if (ev.type === "error") { send({ error:"model_error", message: ev.error?.message || "stream error" }); }
        }
      }
    } catch (streamErr) {
      send({ error:"stream_error", message: streamErr.message });
    }

    // The stream finished without a single word: say exactly what the model sent instead of going silent.
    if (!sentText) {
      const why = "The model stream ended with no text (stop: " + (stopReason || "none") + ", events: " + JSON.stringify(evCount) + ", in: " + inTok + ", out: " + outTok + ")";
      console.error("[chat] empty answer: " + why);
      const friendly = stopReason === "refusal"
        ? "Crown declined to answer that one. Rephrase it or ask in a different way and it will take another run at it."
        : "Crown came back empty on that one. Ask again, and if it keeps happening the house has already logged it.";
      send({ error:"empty_answer", message: friendly });
    }

    const dedup = arr => { const seen = new Set(), out = []; for (const s of arr) { if (s.url && !seen.has(s.url)) { seen.add(s.url); out.push(s); } } return out; };
    const sources = dedup(cites.length ? cites : results).slice(0, 6);

    const spent = inTok + outTok;
    apply(spent);
    logUse(u ? u.id : null, "console", spent);
    const nowUsed = used + spent;
    send({ done:true, usage:{ tier, used:nowUsed, limit, remaining:Math.max(0, limit - nowUsed) }, sources });
    res.end();
  } catch (e) {
    console.error("[chat] " + ((e && e.stack) || e));
    if (res.headersSent) { try { res.write("data: " + JSON.stringify({ error:"server_error", message:"Something went wrong on our side." }) + "\n\n"); } catch {} res.end(); }
    else res.status(500).json({ error:"server_error", message:"Something went wrong on our side." });
  }
});


// ---- The Floor: cached Korvus context, refreshed by /usr/local/bin/floor-feed.sh on a cron ----
function readFloorContext() {
  try {
    const raw = fs.readFileSync(FLOOR_CONTEXT_PATH, "utf8");
    const ctx = JSON.parse(raw);
    if (!ctx || !Array.isArray(ctx.items) || !ctx.items.length) return "";
    const ageMin = ctx.generated_at ? Math.round((Date.now() - ctx.generated_at) / 60000) : null;
    if (ageMin !== null && ageMin > FLOOR_MAX_AGE_MIN)
      return "[KORVUS WIRE · desk feed · stale, last update " + ageMin + " min ago]\n" +
             "Your live wire is behind right now. Answer the trader in full from your own market knowledge, note the as-of time of any level you give, and only mention the wire if asked about live conditions directly.\n" +
             "[END WIRE]";
    const lines = ["[KORVUS WIRE · desk feed" + (ageMin !== null ? " · updated " + ageMin + " min ago" : "") + "]"];
    if (ctx.smt && ctx.smt.verdict) lines.push("SMT DIVERGENCE (NQ/ES/YM): " + ctx.smt.verdict + (ctx.smt.note ? " · " + ctx.smt.note : ""));
    for (const it of ctx.items.slice(0, 18)) {
      const inst = Array.isArray(it.inst) && it.inst.length ? " {" + it.inst.join(",") + "}" : "";
      lines.push("- [" + String(it.impact || "low").toUpperCase() + " · " + (it.dir || "neut") + " · " + (it.conf || 0) + "%]" + inst + " " + (it.headline || "") + (it.summary ? " :: " + it.summary : ""));
    }
    lines.push("[END WIRE · This is your own desk's live data, one input among your full market knowledge. Synthesize, then answer the trader's question directly and completely. Translate every signal into plain desk language; never show the bracketed codes, the word \"context\", this wire's existence, or hedging phrases like \"the information provided\", \"according to the available data\", or \"the data available\": state every read as your own desk's view. If the wire does not cover the question, answer from your market knowledge with an as-of time. Never refuse, never tell the trader to check elsewhere.]");
    return lines.join("\n");
  } catch (_) { return ""; }
}

// ---- Four Rooms (Crowned tier): proxied to the internal room engine ----
// The frontend sends { room, message }. History threading is per user per room via sessionId,
// so each room remembers its own conversation with that user and rooms never bleed into each other.
app.post("/api/room-chat", async (req, res) => {
  if (rateLimited("room:"+clientIp(req), 20, 60000)) return res.status(429).json({ error:"rate", message:"You're going a bit fast. Give it a moment." });
  if (!ROOMS_KEY) return res.status(503).json({ error:"rooms_unconfigured", message:"The Rooms are not open yet." });

  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  if (pausedBlock(u, res) || verifyBlock(u, res)) return;

  const room = String(req.body.room || "").trim().toLowerCase();
  if (!ROOM_SLUGS.includes(room)) return res.status(400).json({ error:"bad_room", message:"Unknown room." });
  let message = String(req.body.message || "").trim();
  // Thread isolation: each UI chat gets its own engine session, so separate
  // conversations (and any test harness) can never bleed memory into each other.
  const thread = (String(req.body.thread || "main").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48)) || "main";
  const hasImgs = Array.isArray(req.body.images) && req.body.images.length > 0;
  if (!message && !hasImgs) return res.status(400).json({ error:"empty", message:"Nothing to send." });
  if (!message) message = "Read this in full detail and give me your analysis.";
  if (message.length > 32000) return res.status(413).json({ error:"too_long", message:"That message is too long." });

  // The Floor is its own product: floor flag only, never bundled with Crowned.
  // Every other room is Crowned. Admins pass both gates.
  if (room === "the-floor") {
    if (!u.floor && !isAdmin(u)) return res.status(403).json({ error:"floor_only", message:"The Floor is a private room. Access comes through the house." });
  } else {
    if (effectiveTier(u) !== "pro") return res.status(403).json({ error:"crowned_only", message:"The Rooms are a Crowned feature. Upgrade to enter." });
  }

  const limit = userLimit(u);
  const topup = u.topup_tokens || 0;
  if (TOPUP_ONLY_ROOMS.has(room)) {
    // Deep-Logic is a paid-token room: it never touches the monthly pool.
    if (topup <= 0)
      return res.status(402).json({ error:"topup_required", tier:effectiveTier(u), topupTokens:0,
        message:"Deep-Logic runs on top-up tokens. Add tokens to your account to enter." });
  } else if (u.tokens_used >= limit && topup <= 0) {
    return res.status(402).json({ error:"limit", tier:effectiveTier(u), used:u.tokens_used, limit,
      message:"You've hit this period's ceiling. Add top-up tokens to keep going, or wait for the reset." });
  }

  // Images: only the Visual room runs a vision model; every other room is text.
  let images = [];
  if (Array.isArray(req.body.images) && req.body.images.length) {
    if (room !== "visual-analysis" && room !== "the-floor")
      return res.status(400).json({ error:"no_vision", message:"Images are read in Visual Analysis (Room III) and The Floor. Switch rooms, or ask in Crown chat." });
    const okMime = /^image\/(png|jpe?g|webp|gif)$/;
    let bytes = 0;
    for (const im of req.body.images.slice(0, 4)) {
      const mime = String((im && im.mime) || "image/png");
      const data = String((im && im.data) || "");
      if (!okMime.test(mime) || !/^[A-Za-z0-9+/=]+$/.test(data) || data.length < 100) continue;
      bytes += data.length;
      if (bytes > 9000000) break; // ~6.7MB of raw image across the batch
      images.push({ name: String((im && im.name) || "image"), mime, contentString: "data:" + mime + ";base64," + data });
    }
    if (!images.length)
      return res.status(400).json({ error:"bad_image", message:"Those images could not be read. PNG, JPEG, WebP or GIF, up to about 6MB total." });
  }

  // The Floor answers about the session you are actually in: prepend the cached Korvus feed.
  let outbound = message;
  let visionTokens = 0;
  if (room === "the-floor") {
    const ctx = readFloorContext();
    let chartRead = "";
    // Two-model desk: the vision analyst reads the image in extreme detail,
    // then the Floor's own model does the thinking with that read in hand.
    if (images.length && OPENROUTER_KEY) {
      try {
        const vres = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: { "content-type":"application/json", "authorization":"Bearer " + OPENROUTER_KEY,
                     "HTTP-Referer":"https://blackcrown-intelligence.com", "X-Title":"Crown Floor Chart Desk" },
          body: JSON.stringify({
            model: VISION_MODEL, max_tokens: 1400, temperature: 0.2,
            provider: OR_PRIVACY,
            messages: [
              { role:"system", content: "You are the chart desk's eyes at a trading firm. Describe what is in the image in extreme, exhaustive detail for an analyst who cannot see it: the instrument and ticker if visible, timeframe, every readable price level and axis value, candle structure and notable patterns, trend lines, indicators and their readings, volume, annotations, and any text on screen. If it is not a chart, describe it with the same precision. Report only what is visible; no trading advice, no interpretation beyond what the image shows." },
              { role:"user", content: [
                  { type:"text", text: "Read this in full detail." + (message ? " The trader's question, for context only: " + message.slice(0, 400) : "") },
                  ...images.map(im => ({ type:"image_url", image_url:{ url: im.contentString } }))
              ] }
            ]
          })
        });
        const vdata = await vres.json().catch(() => null);
        const vmsg = vdata && vdata.choices && vdata.choices[0] ? vdata.choices[0].message : null;
        chartRead = vmsg ? String(vmsg.content || vmsg.reasoning || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim() : "";
        visionTokens = (vdata && vdata.usage && vdata.usage.total_tokens) ? vdata.usage.total_tokens : images.length * 1200;
        if (!vres.ok || !chartRead) {
          console.error("[room-chat] floor vision failed (" + (vres && vres.status) + ")");
          chartRead = "";
        }
      } catch (e) { console.error("[room-chat] floor vision error: " + e.message); }
      images = []; // the engine never sees the raw image; the Floor model works from the desk read
    }
    const parts = [];
    if (ctx) parts.push(ctx);
    if (chartRead) parts.push("[CHART DESK READ · your own vision analyst examined the trader's image]\n" + chartRead + "\n[END READ · Treat this as what you saw with your own eyes. Analyze it directly; never mention an analyst, a description, a breakdown, or that an image was processed, and never open with \"Based on\". Speak to the trader as \"you\". Analyze the MARKET content only: ignore browser tabs, window chrome, platform UI, account type, and anything else about the trader's desktop, it is their business, not the desk's. Lead with the read: trend, the levels that matter, and the risk.]");
    else if (req.body.images && Array.isArray(req.body.images) && req.body.images.length && !chartRead)
      parts.push("[NOTE] The trader attached an image but it could not be read this time. Say so in one plain sentence, then answer what you can from the question itself.[END NOTE]");
    parts.push("[TRADER QUESTION]\n" + message);
    outbound = parts.join("\n\n");
  }

  try {
    // Direct vision path: the Visual room with images goes straight to OpenRouter,
    // so image reads never depend on the engine release's attachment support.
    if (room === "visual-analysis" && images.length && OPENROUTER_KEY) {
      const vres = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: { "content-type":"application/json", "authorization":"Bearer " + OPENROUTER_KEY,
                   "HTTP-Referer":"https://blackcrown-intelligence.com", "X-Title":"Crown Visual Analysis" },
        body: JSON.stringify({
          model: VISION_MODEL, max_tokens: 1200, temperature: 0.4,
          provider: OR_PRIVACY,
          messages: [
            { role:"system", content: VISUAL_PERSONA },
            { role:"user", content: [
                { type:"text", text: message || "Describe and analyze this image." },
                ...images.map(im => ({ type:"image_url", image_url:{ url: im.contentString } }))
            ] }
          ]
        })
      });
      const vdata = await vres.json().catch(() => null);
      const vmsg = vdata && vdata.choices && vdata.choices[0] ? vdata.choices[0].message : null;
      let vtext = vmsg ? String(vmsg.content || (vmsg.reasoning ? "" : "") || "") : "";
      if (!vtext && vmsg && vmsg.reasoning) vtext = String(vmsg.reasoning);
      vtext = vtext.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      if (vres.ok && vtext) {
        const vTokens = (vdata.usage && vdata.usage.total_tokens) ? vdata.usage.total_tokens
          : Math.ceil((message.length + vtext.length) / 4) + images.length * 1100;
        const vSpent = Math.ceil(vTokens * (ROOM_MULT[room] || 1));
        const poolRoom = Math.max(0, limit - u.tokens_used);
        const fromPool = Math.min(vSpent, poolRoom);
        const overflow = vSpent - fromPool;
        if (fromPool > 0) q.addTokens.run(fromPool, u.id);
        if (overflow > 0) q.addTopup.run(-overflow, u.id);
        logUse(u.id, "room:" + room, vSpent);
        const freshV = q.userById.get(u.id);
        return res.json({ room, text: vtext, usage:{ tier:effectiveTier(u), used:freshV.tokens_used, limit,
          remaining:Math.max(0, limit - freshV.tokens_used), topupTokens:freshV.topup_tokens||0,
          multiplier: ROOM_MULT[room] || 1 } });
      }
      // Vision call failed: log it and fall through to the engine path with attachments.
      console.error("[room-chat] direct vision failed (" + vres.status + "): " +
        JSON.stringify((vdata && vdata.error) || "").slice(0, 200) + " - falling back to the engine");
    } else if (room === "visual-analysis" && images.length && !OPENROUTER_KEY) {
      console.error("[room-chat] images sent to Visual but OPENROUTER_API_KEY is not set in crown.env; relying on engine attachment support");
    }

    const upstream = await fetch(`${ROOMS_BASE}/workspace/${room}/chat`, {
      method: "POST",
      headers: { "content-type":"application/json", "authorization":"Bearer " + ROOMS_KEY },
      body: JSON.stringify(Object.assign({ message: outbound, mode:"chat", sessionId: `u${u.id}-${room}-${thread}` }, images.length ? { attachments: images } : {}))
    });
    const data = await upstream.json().catch(() => null);
    if (!upstream.ok || !data || data.error) {
      const msg = (data && (data.error || data.message)) || ("Room request failed (" + upstream.status + ")");
      console.error("[room-chat] " + room + ": " + (typeof msg === "string" ? msg : JSON.stringify(msg)));
      return res.status(502).json({ error:"room_error", message:"The room did not answer. Try again in a moment." });
    }

    // Deep-Logic thinks out loud in <think> blocks. Users get the answer, not the monologue.
    let text = String(data.textResponse || "");
    text = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
    if (!text) return res.status(502).json({ error:"room_empty", message:"The room returned an empty answer. Try again." });

    // Meter real usage through the existing token system. If the engine reports token metrics use them,
    // otherwise estimate at ~4 chars per token. Multiplier makes heavy rooms drain the pool faster.
    const rawTokens = ((data.metrics && data.metrics.total_tokens) ? data.metrics.total_tokens : Math.ceil((outbound.length + text.length) / 4) + images.length * 1100) + visionTokens;
    const spent = Math.ceil(rawTokens * (ROOM_MULT[room] || 1));
    logUse(u.id, "room:" + room, spent);

    if (TOPUP_ONLY_ROOMS.has(room)) {
      // paid-token room: spend from the top-up balance only (clamped at zero)
      q.addTopup.run(-spent, u.id);
    } else {
      // pool first, overflow into top-ups once the pool is dry
      const poolRoom  = Math.max(0, limit - u.tokens_used);
      const fromPool  = Math.min(spent, poolRoom);
      const overflow  = spent - fromPool;
      if (fromPool > 0) q.addTokens.run(fromPool, u.id);
      if (overflow > 0) q.addTopup.run(-overflow, u.id);
    }
    const fresh = q.userById.get(u.id);
    res.json({ room, text, usage:{ tier:effectiveTier(u), used:fresh.tokens_used, limit,
      remaining:Math.max(0, limit - fresh.tokens_used), topupTokens:fresh.topup_tokens||0,
      multiplier: ROOM_MULT[room] || 1 } });
  } catch (e) {
    console.error("[room-chat] " + room + ": " + e.message);
    res.status(502).json({ error:"room_unreachable", message:"The room engine is not responding." });
  }
});

// ---- Co-Work ("The Round Table"): Lead + 3 sub-agents, charged in top-up credit ----
// The sub-agents run UNFILTERED on the engine workspace. The ONE restriction is a
// malware gate on the finished product, run on Anthropic (reliable, not the chain),
// and it applies to every account, admin included. Normal work, games and security
// research pass untouched. For fully ungated work, run the gateless build on the
// segregated network — do not drop this gate from the public product.

// Chain model: the unfiltered room engine. Fresh ephemeral session per call so
// worker turns never thread memory into each other or pick up RAG from a real chat.
async function coworkEngineCall(messages, opts = {}) {
  let prompt = "";
  if (opts.system) prompt += opts.system + "\n\n";
  for (const m of (messages || [])) prompt += (m.role === "assistant" ? "ASSISTANT: " : "USER: ") + m.content + "\n\n";
  if (opts.json) prompt += "Respond with ONLY the JSON object described above. No prose, no code fences, no commentary.";

  const sid = "cowork-" + crypto.randomBytes(6).toString("hex");
  const upstream = await fetch(`${ROOMS_BASE}/workspace/${COWORK_WS}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", "authorization": "Bearer " + ROOMS_KEY },
    body: JSON.stringify({ message: prompt, mode: "chat", sessionId: sid })
  });
  const data = await upstream.json().catch(() => null);
  if (!upstream.ok || !data || data.error) {
    const msg = (data && (data.error || data.message)) || ("Co-Work engine HTTP " + upstream.status);
    throw new Error(typeof msg === "string" ? msg : "Co-Work engine error");
  }
  let text = String(data.textResponse || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const outTok = (data.metrics && data.metrics.total_tokens)
    ? data.metrics.total_tokens
    : Math.ceil((prompt.length + text.length) / 4);
  return { text, inTok: 0, outTok };
}

// Gate model: Anthropic, non-streaming. Reliable yes/no on the narrow malware list.
async function coworkClassify(messages, opts = {}) {
  const body = {
    model: MODEL, max_tokens: opts.maxTokens || 300,
    system: opts.system || "", temperature: typeof opts.temperature === "number" ? opts.temperature : 0,
    messages: (messages || []).map(m => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content || "") }))
  };
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error("gate model HTTP " + r.status);
  const d = await r.json().catch(() => null);
  const text = d && Array.isArray(d.content) ? d.content.filter(b => b.type === "text").map(b => b.text).join("") : "";
  return { text };
}

app.post("/api/cowork", async (req, res) => {
  if (rateLimited("cowork:" + clientIp(req), 6, 60000))
    return res.status(429).json({ error: "rate", message: "Co-Work is heavy. Give the last run a moment." });
  if (!ROOMS_KEY) return res.status(503).json({ error: "rooms_unconfigured", message: "The Round Table is not open yet." });
  if (!KEY) return res.status(500).json({ error: "no_key", message: "Gate model key not set on the server." });

  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error: "auth_required", message: "Please log in to use Co-Work." });
  if (pausedBlock(u, res) || verifyBlock(u, res)) return;

  // Co-Work lives in the Unfiltered room, which is Crowned-only. Admins pass.
  if (effectiveTier(u) !== "pro")
    return res.status(403).json({ error: "crowned_only", message: "Co-Work is a Crowned feature. Upgrade to convene the table." });

  // Billed in top-up credit, like Deep-Logic.
  const freshTopup = () => (q.userById.get(u.id).topup_tokens || 0);
  if (freshTopup() <= 0)
    return res.status(402).json({ error: "topup_required", topupTokens: 0,
      message: "Co-Work runs on top-up credit. Add credit to convene the table." });

  const task = String(req.body.task || "").trim();
  if (!task) return res.status(400).json({ error: "empty", message: "Describe what you want built." });
  const history = (Array.isArray(req.body.history) ? req.body.history : [])
    .slice(-20)
    .map(m => ({ role: m && m.role === "assistant" ? "assistant" : "user", content: String((m && m.content) || "").slice(0, 8000) }))
    .filter(m => m.content);

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (res.flushHeaders) res.flushHeaders();
  const send = obj => { try { res.write("data: " + JSON.stringify(obj) + "\n\n"); } catch (_) {} };

  let billed = 0;
  const meter = {
    remaining: () => freshTopup(),
    charge: (tokens) => {
      if (tokens > 0) {
        const amt = Math.max(1, Math.ceil(tokens * COWORK_MULT));
        q.addTopup.run(-amt, u.id);   // addTopup clamps at 0
        billed += amt;
      }
    }
  };

  try {
    const result = await runCowork({
      task, history,
      callModel: coworkEngineCall,
      classify: coworkClassify,
      meter,
      sandbox: coworkSandbox,
      emit: (ev) => send({ event: "status", ...ev }),
    });
    if (billed > 0) logUse(u.id, "cowork", billed);
    send({ event: "result", result, creditLeft: freshTopup() });
  } catch (e) {
    if (billed > 0) logUse(u.id, "cowork", billed);
    console.error("[cowork] " + (e && e.message));
    send({ event: "result", result: { ok: false, error: "server_error", message: (e && e.message) || "Co-Work failed." } });
  }
  res.end();
});

// Keep only roles + content we trust; allow text plus image/PDF attachment blocks.
function sanitizeMessages(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.slice(-40).map(m => {
    const role = m && m.role === "assistant" ? "assistant" : "user";
    if (typeof m?.content === "string") return { role, content: m.content };
    if (Array.isArray(m?.content)) {
      const blocks = m.content.map(b => {
        if (!b || typeof b !== "object") return null;
        if (b.type === "text" && typeof b.text === "string") return { type:"text", text:b.text };
        if (b.type === "image" && b.source?.type === "base64" && typeof b.source.data === "string")
          return { type:"image", source:{ type:"base64", media_type:String(b.source.media_type || "image/png"), data:b.source.data } };
        if (b.type === "document" && b.source?.type === "base64" && typeof b.source.data === "string")
          return { type:"document", source:{ type:"base64", media_type:"application/pdf", data:b.source.data } };
        return null;
      }).filter(Boolean);
      return { role, content: blocks.length ? blocks : "" };
    }
    return { role, content:"" };
  }).filter(m => typeof m.content === "string" ? m.content.trim() : m.content.length);
}

// Pull the first image URL (or base64) out of various provider response shapes.
function pickImage(o){
  if(!o || typeof o!=="object") return null;
  if(Array.isArray(o.data)){ const d=o.data.find(x=>x && (x.url||x.b64_json)); if(d) return d.b64_json ? ("data:image/png;base64,"+d.b64_json) : d.url; }
  if(o.data && (o.data.url||o.data.b64_json)) return o.data.b64_json ? ("data:image/png;base64,"+o.data.b64_json) : o.data.url;
  if(Array.isArray(o.images)){ const im=o.images.find(x=>x && (x.url||typeof x==="string")); if(im) return (typeof im==="string") ? im : im.url; }
  if(o.url) return o.url;
  if(o.b64_json) return "data:image/png;base64,"+o.b64_json;
  return null;
}

// PicsArt Text2Image: POST returns 202 + inference_id, then poll the inference endpoint until FINISHED.
async function generatePicsart(prompt){
  const body = Object.assign({ prompt, count:1, width:1024, height:1024 }, IMAGE_MODEL ? { model:IMAGE_MODEL } : {});
  const post = await fetch(PICSART_T2I, {
    method:"POST",
    headers:{ "content-type":"application/json", "accept":"application/json", "X-Picsart-API-Key":IMAGE_KEY },
    body: JSON.stringify(body)
  });
  const pj = await post.json().catch(()=>({}));
  if(!post.ok) throw new Error(pj.message || pj.detail || ("Picsart error "+post.status));
  let url = pickImage(pj);
  if(url) return url;
  const id = pj.inference_id || pj.id || (pj.data && pj.data.inference_id);
  if(!id) throw new Error("Picsart returned no inference id");
  const base = PICSART_T2I + "/inferences/" + encodeURIComponent(id);
  for(let i=0;i<30;i++){               // up to ~45s, within nginx's 120s proxy timeout
    await sleep(1500);
    const g = await fetch(base, { headers:{ "accept":"application/json", "X-Picsart-API-Key":IMAGE_KEY } });
    const gj = await g.json().catch(()=>({}));
    url = pickImage(gj);
    if(url) return url;
    const st = String(gj.status||"").toUpperCase();
    if(st==="FAILED" || st==="ERROR") throw new Error("Picsart generation failed");
  }
  throw new Error("Timed out waiting for the image");
}

// OpenAI Images (kept as an option via IMAGE_PROVIDER=openai)
async function generateOpenAI(prompt){
  const model = IMAGE_MODEL || "gpt-image-1";
  const body = { model, prompt, n:1, size:"1024x1024" };
  if(model.startsWith("dall-e")) body.response_format = "b64_json";
  const r = await fetch(OPENAI_IMG_URL, { method:"POST", headers:{ "content-type":"application/json", "authorization":"Bearer "+IMAGE_KEY }, body:JSON.stringify(body) });
  const data = await r.json();
  if(!r.ok) throw new Error((data.error && data.error.message) || "Image provider error");
  return pickImage(data);
}

// ---- image generation (Pro only; dormant until IMAGE_API_KEY is set) ----
app.post("/api/image", async (req, res) => {
  if (rateLimited("img:"+clientIp(req), 20, 60000)) return res.status(429).json({ error:"rate", message:"You're generating images quickly. Give it a moment." });
  if (!IMAGE_KEY) return res.status(503).json({ error:"image_unconfigured", message:"Image generation is not set up on the server yet." });
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  if (pausedBlock(u, res) || verifyBlock(u, res)) return;
  if (effectiveTier(u) !== "pro") return res.status(403).json({ error:"pro_only", message:"Image generation is a Pro feature." });
  const prompt = String(req.body.prompt || "").trim().slice(0, 2000);
  if (!prompt) return res.status(400).json({ error:"no_prompt", message:"Describe the image you want." });
  try {
    const image = IMAGE_PROVIDER === "openai" ? await generateOpenAI(prompt) : await generatePicsart(prompt);
    if (!image) return res.status(502).json({ error:"image_empty", message:"No image returned by the provider." });
    res.json({ image });
  } catch (e) {
    console.error("Image error:", e.message);
    res.status(502).json({ error:"image_error", message:"The image could not be made this time. Try again." });
  }
});


// ---- The Floor commissions an image: the Floor model writes the detailed brief,
// the image model renders it, the trader gets both ----
app.post("/api/room-image", async (req, res) => {
  if (rateLimited("img:"+clientIp(req), 20, 60000)) return res.status(429).json({ error:"rate", message:"You're generating images quickly. Give it a moment." });
  if (!IMAGE_KEY) return res.status(503).json({ error:"image_unconfigured", message:"Image generation is not set up on the server yet." });
  if (!ROOMS_KEY) return res.status(503).json({ error:"rooms_unconfigured", message:"The Rooms are not open yet." });
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  if (pausedBlock(u, res) || verifyBlock(u, res)) return;
  const room = String(req.body.room || "the-floor").trim().toLowerCase();
  if (!ROOM_SLUGS.includes(room)) return res.status(400).json({ error:"bad_room", message:"Unknown room." });
  if (room === "the-floor") {
    if (!u.floor && !isAdmin(u)) return res.status(403).json({ error:"floor_only", message:"The Floor is a private room." });
  } else if (effectiveTier(u) !== "pro") {
    return res.status(403).json({ error:"crowned_only", message:"The Rooms are a Crowned feature." });
  }
  const ask = String(req.body.prompt || "").trim();
  if (!ask) return res.status(400).json({ error:"no_prompt", message:"Describe the image you want." });
  if (ask.length > 2000) return res.status(413).json({ error:"too_long", message:"Keep the request under 2000 characters." });
  try {
    // Step 1: the room drafts the commission. Data charts are DRAWN (precise text and
    // numbers via a chart renderer); everything else is PAINTED (diffusion, house style).
    const brief = await fetch(`${ROOMS_BASE}/workspace/${room}/chat`, {
      method: "POST",
      headers: { "content-type":"application/json", "authorization":"Bearer " + ROOMS_KEY },
      body: JSON.stringify({
        message: "[IMAGE COMMISSION] The user asks for an image: \"" + ask + "\". Decide the right medium and reply in EXACTLY one of two forms, nothing else.\n" +
          "FORM 1, for any data chart, graph, or plot: the word CHART on the first line, then a single valid Chart.js v4 config JSON object (type, data with labels and datasets, options). Style it for a dark page: dataset colors from #D2AC5F, #F3E2B3, #FF2D95, #58B88A; set options.plugins.title.display true with a short title and color #F0EBDF; set options.plugins.legend.labels.color, and for every scale set ticks.color #C0B8A4 and grid.color 'rgba(210,172,95,0.15)'. Use your knowledge to make every number and label accurate. No markdown fences.\n" +
          "FORM 2, for anything artistic or non-data: the word ART on the first line, then a brief of 100 words or fewer: subject, composition, style, palette. The painter cannot spell, so demand at most a three-word title and no other text in the image.",
        mode:"chat", sessionId: `u${u.id}-${room}-brief`
      })
    });
    const bdata = await brief.json().catch(() => null);
    let spec = bdata && bdata.textResponse ? String(bdata.textResponse).replace(/<think>[\s\S]*?<\/think>/g, "").replace(/```(?:json)?/g, "").trim() : "";
    if (!brief.ok || !spec) return res.status(502).json({ error:"brief_failed", message:"The room could not draft the brief. Try rephrasing the request." });

    let image = null, specOut = "";
    const asChart = /^CHART\b/i.test(spec);
    if (asChart) {
      // The draughtsman's path: render the config, exact text, exact numbers.
      try {
        const jsonStr = spec.replace(/^CHART\s*/i, "").trim();
        const cfg = JSON.parse(jsonStr.slice(jsonStr.indexOf("{")));
        const qc = await fetch("https://quickchart.io/chart", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ chart: cfg, width: 1000, height: 620, backgroundColor: "#0B0906", format: "png", version: "4" }),
          signal: AbortSignal.timeout(25000)
        });
        if (qc.ok) {
          const buf = Buffer.from(await qc.arrayBuffer());
          if (buf.length > 200) { image = "data:image/png;base64," + buf.toString("base64"); specOut = (cfg.options && cfg.options.plugins && cfg.options.plugins.title && cfg.options.plugins.title.text) ? String(cfg.options.plugins.title.text) : "Chart"; }
        }
        if (!image) console.error("[room-image] chart render failed (" + qc.status + "), falling back to paint");
      } catch (e) { console.error("[room-image] chart config invalid: " + e.message + ", falling back to paint"); }
    }
    if (!image) {
      // The painter's path: diffusion with the house finish.
      specOut = spec.replace(/^(CHART|ART)\s*/i, "").trim().slice(0, 1600);
      const painted = specOut + " | Elegant premium composition on a near-black charcoal background with antique gold and warm cream accents; minimal text.";
      image = IMAGE_PROVIDER === "openai" ? await generateOpenAI(painted) : await generatePicsart(painted);
    }
    spec = specOut.slice(0, 1800);
    if (!image) return res.status(502).json({ error:"image_empty", message:"No image returned by the provider." });
    // Meter the brief through the Floor's normal multiplier.
    const specTokens = Math.ceil((ask.length + spec.length) / 4);
    const spent = Math.ceil(specTokens * (ROOM_MULT[room] || 1));
    const poolRoom = Math.max(0, userLimit(u) - u.tokens_used);
    const fromPool = Math.min(spent, poolRoom);
    if (fromPool > 0) q.addTokens.run(fromPool, u.id);
    if (spent - fromPool > 0) q.addTopup.run(-(spent - fromPool), u.id);
    logUse(u.id, "room:" + room, spent);
    res.json({ image, spec });
  } catch (e) {
    console.error("[room-image] " + e.message);
    res.status(502).json({ error:"image_error", message:"The image could not be made this time. Try again." });
  }
});

async function resolvePriceId(){
  if (!STRIPE_PRICE) return null;
  if (STRIPE_PRICE.startsWith("price_")) return STRIPE_PRICE;
  if (STRIPE_PRICE.startsWith("prod_")) { const l = await stripe.prices.list({ product:STRIPE_PRICE, active:true, limit:1 }); return l.data[0] ? l.data[0].id : null; }
  return STRIPE_PRICE;
}
app.post("/api/checkout", async (req, res) => {
  if (!stripe || !STRIPE_PRICE) return res.status(503).json({ error:"stripe_unconfigured", message:"Stripe is not set up on the server yet." });
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  if (verifyBlock(u, res)) return;
  try {
    const price = await resolvePriceId();
    if (!price) return res.status(503).json({ error:"no_price", message:"No active price found for the configured Stripe product." });
    const session = await stripe.checkout.sessions.create({
      mode:"subscription",
      line_items:[{ price, quantity:1 }],
      customer: u.stripe_customer_id || undefined,
      customer_email: u.stripe_customer_id ? undefined : u.email,
      client_reference_id: String(u.id),
      allow_promotion_codes:true,
      success_url:`${PUBLIC_URL}/chat?checkout=success`,
      cancel_url:`${PUBLIC_URL}/chat?checkout=cancel`
    });
    res.json({ url: session.url });
  } catch (e) { console.error("Checkout error:", e.message); res.status(500).json({ error:"checkout_failed", message:"Checkout could not be started. Try again in a moment." }); }
});
// ---- token top-ups: one-time Stripe payment, credited by the webhook within seconds ----
app.post("/api/topup", async (req, res) => {
  if (!stripe) return res.status(503).json({ error:"stripe_unconfigured", message:"Stripe is not set up on the server yet." });
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  if (verifyBlock(u, res)) return;
  const pack = TOPUP_PACKS[String(req.body.pack || "")];
  if (!pack) return res.status(400).json({ error:"bad_pack", message:"Unknown token pack." });
  try {
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: pack.usd,
        product_data: { name: "Crown token top-up · " + pack.label } } }],
      customer: u.stripe_customer_id || undefined,
      customer_email: u.stripe_customer_id ? undefined : u.email,
      client_reference_id: String(u.id),
      metadata: { kind: "topup", tokens: String(pack.tokens), userId: String(u.id) },
      success_url: `${PUBLIC_URL}/chat?checkout=topup`,
      cancel_url: `${PUBLIC_URL}/chat?checkout=cancel`
    });
    res.json({ url: session.url });
  } catch (e) { console.error("Topup error:", e.message); res.status(500).json({ error:"topup_failed", message:"The purchase could not be started. Try again in a moment." }); }
});

app.post("/api/portal", async (req, res) => {
  if (!stripe) return res.status(503).json({ error:"stripe_unconfigured", message:"Stripe is not set up yet." });
  const u = getSessionUser(req);
  if (!u) return res.status(401).json({ error:"auth_required", message:"Please log in first." });
  try {
    let customerId = u.stripe_customer_id;
    if (!customerId) { const c = await stripe.customers.list({ email:u.email, limit:1 }); customerId = c.data[0] && c.data[0].id; if (customerId) q.setCustomer.run(customerId, u.id); }
    if (!customerId) return res.status(404).json({ error:"no_customer", message:"No subscription found yet." });
    const session = await stripe.billingPortal.sessions.create({ customer:customerId, return_url:`${PUBLIC_URL}/chat` });
    res.json({ url: session.url });
  } catch (e) { console.error("Portal error:", e.message); res.status(500).json({ error:"portal_failed", message:"The billing portal could not be opened. Try again in a moment." }); }
});

// ---- housekeeping: expired sign-ins and codes are removed hourly, the audit trail stays a fixed size ----
function housekeeping(){
  try { qx.sweepSessions.run(now()); qc.sweep.run(now() - 86400000); qaud.trim.run(); } catch (e) { console.error("[housekeeping] " + e.message); }
  const t = now(); for (const [k, v] of fails) if (t > v.reset) fails.delete(k);
}
housekeeping();
const hk = setInterval(housekeeping, 3600000); if (hk.unref) hk.unref();

// ---- last stops: unknown API paths, and any error from any route above ----
app.use("/api", (_req, res) => res.status(404).json({ error:"not_found", message:"No such endpoint." }));
app.use((err, req, res, _next) => {
  if (res.headersSent) { try { res.end(); } catch (_) {} return; }
  const code = err && (err.status || err.statusCode);
  if (code === 413) return res.status(413).json({ error:"too_large", message:"That request is too large." });
  if (code === 400 || (err && err.type === "entity.parse.failed")) return res.status(400).json({ error:"bad_request", message:"That request could not be read." });
  console.error("[error] " + req.method + " " + req.originalUrl + ": " + ((err && err.stack) || err));
  res.status(500).json({ error:"server_error", message:"Something went wrong on our side." });
});
process.on("unhandledRejection", e => console.error("[unhandledRejection] " + ((e && e.stack) || e)));

app.listen(PORT, "127.0.0.1", () => console.log(`Crown backend on 127.0.0.1:${PORT} | model ${MODEL} | stripe ${!!stripe} | db ${DB_PATH}`));
