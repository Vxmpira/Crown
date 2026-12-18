/**
 * Server AI (Eclipse-X Discord assistant)
 * ---------------------------------------
 * Runs beside the Crown backend on the same box, as its own systemd service
 * (crown-serverai). Watches one Discord channel, answers each member as a
 * direct reply to their message, and follows reply chains so follow-ups keep
 * their context. Per-member quota: SERVERAI_WEEKLY_LIMIT calls per week,
 * resetting Monday 00:00 New York time. Usage lives in its own SQLite file so
 * it never touches crown.db.
 *
 * Secrets + config come from /etc/crown/crown.env via systemd:
 *   SERVERAI_DISCORD_TOKEN  required, the bot token for this listener
 *   ANTHROPIC_API_KEY       already present, shared with the Crown backend
 *   SERVERAI_MODEL          optional, falls back to MODEL, then the default
 *   SERVERAI_CHANNEL_ID     optional, defaults to #server-ai
 *   SERVERAI_DESK_CHANNEL_ID optional, defaults to #prop-firm-desk (questions only), "off" disables
 *   SERVERAI_WEEKLY_LIMIT   optional, defaults to 10
 *   SERVERAI_DB             optional, defaults to /var/lib/crown/serverai.db
 *   SERVERAI_MAX_TOKENS     optional, defaults to 700
 *   SERVERAI_CONTEXT_DEPTH  optional, defaults to 10 messages per thread
 *   OPENROUTER_API_KEY      optional, already present for Crown; when set, a failed Anthropic call
 *                           (for example, out of credits) falls back to OpenRouter
 *   SERVERAI_FALLBACK_MODEL optional, OpenRouter model for that fallback (default below)
 */
const fs   = require("fs");
const path = require("path");
const Database = require("better-sqlite3");
const { Client, GatewayIntentBits } = require("discord.js");
const { buildChannels, cleanContent, shouldAnswer } = require("./serverai_channels");

const DISCORD_TOKEN = process.env.SERVERAI_DISCORD_TOKEN;
const KEY           = process.env.ANTHROPIC_API_KEY;
const MODEL         = process.env.SERVERAI_MODEL || process.env.MODEL || "claude-sonnet-4-6";
const WEEKLY_LIMIT  = parseInt(process.env.SERVERAI_WEEKLY_LIMIT || "10", 10);
const MAX_TOKENS    = parseInt(process.env.SERVERAI_MAX_TOKENS || "1500", 10);
const CONTEXT_DEPTH = parseInt(process.env.SERVERAI_CONTEXT_DEPTH || "10", 10);
const UNLIMITED_ROLES = (process.env.SERVERAI_UNLIMITED_ROLES || "1493199724084461710,1493199789670535218")
  .split(",").map(s => s.trim()).filter(Boolean);   // Owner, Co-Owner
const CHUNK_LIMIT   = 1900;   // per-message ceiling, Discord hard-caps content at 2000
const MAX_CHUNKS    = 5;      // safety ceiling so one answer can never flood the channel
const WEB_ENABLED   = (process.env.SERVERAI_WEB || "on").toLowerCase() !== "off";
const WEB_MAX_USES  = parseInt(process.env.SERVERAI_WEB_MAX_USES || "3", 10);
const OR_KEY        = process.env.OPENROUTER_API_KEY || "";
const OR_MODEL      = process.env.SERVERAI_FALLBACK_MODEL || "deepseek/deepseek-v4-flash";

const CHANNELS = buildChannels(process.env);   // channel id -> voice + answer mode, see serverai_channels.js

// built per call so the assistant always knows today's date, plus web guidance when enabled
function systemNow(system, webOn = WEB_ENABLED) {
  const today = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "long", year: "numeric", month: "long", day: "numeric" }).format(new Date());
  const web = webOn ? " You can search the web when a question needs current or outside information; ground those answers in what you find and mention the source briefly." : "";
  return system + web + " Today's date is " + today + ", New York time.";
}

if (!DISCORD_TOKEN) { console.error("[serverai] SERVERAI_DISCORD_TOKEN is not set in /etc/crown/crown.env"); process.exit(1); }
if (!KEY && !OR_KEY) { console.error("[serverai] neither ANTHROPIC_API_KEY nor OPENROUTER_API_KEY is set in /etc/crown/crown.env"); process.exit(1); }

// ---- quota database (its own file, same conventions as crown.db) ----
const DB_PATH = process.env.SERVERAI_DB || "/var/lib/crown/serverai.db";
try { fs.mkdirSync(path.dirname(DB_PATH), { recursive: true }); } catch (_) {}
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("busy_timeout = 5000");
db.exec(`
CREATE TABLE IF NOT EXISTS serverai_usage (
  user_id  TEXT PRIMARY KEY,
  week_key TEXT NOT NULL,
  calls    INTEGER NOT NULL DEFAULT 0
);
`);
const q = {
  get:    db.prepare("SELECT * FROM serverai_usage WHERE user_id = ?"),
  upsert: db.prepare("INSERT INTO serverai_usage (user_id, week_key, calls) VALUES (?, ?, ?) " +
                     "ON CONFLICT(user_id) DO UPDATE SET week_key = excluded.week_key, calls = excluded.calls")
};

// ---- week key: ISO week (Monday start) computed on the New York calendar day ----
// Reset needs no cron: a stored key from last week simply stops matching on Monday.
function weekKey() {
  const ny = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date()); // YYYY-MM-DD
  const [y, m, d] = ny.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7) + 3);       // Thursday of this week
  const isoYear = t.getUTCFullYear();
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const week = 1 + Math.round(((t - jan4) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return isoYear + "-W" + String(week).padStart(2, "0");
}
function usageFor(userId) {
  const wk = weekKey();
  const row = q.get.get(String(userId));
  const calls = (row && row.week_key === wk) ? row.calls : 0;
  return { wk, calls, left: Math.max(0, WEEKLY_LIMIT - calls) };
}

// ---- context: walk the reply chain so follow-ups keep their thread ----
async function buildThread(message, botId) {
  const turns = [];
  let cur = message;
  for (let i = 0; i < CONTEXT_DEPTH && cur; i++) {
    const role = cur.author.id === botId ? "assistant" : "user";
    const text = cleanContent(cur.content, botId)
      .split("\n").filter(l => !l.startsWith("-#")).join("\n")   // drop the calls-left footer from old bot replies
      .trim();
    if (text) turns.unshift({ role, content: text });
    const refId = cur.reference && cur.reference.messageId;
    if (!refId) break;
    try { cur = await message.channel.messages.fetch(refId); } catch { break; }
  }
  // the API wants the conversation to start on a user turn, with roles merged when they repeat
  while (turns.length && turns[0].role !== "user") turns.shift();
  const merged = [];
  for (const t of turns) {
    if (merged.length && merged[merged.length - 1].role === t.role) merged[merged.length - 1].content += "\n" + t.content;
    else merged.push(t);
  }
  return merged.length ? merged : [{ role: "user", content: cleanContent(message.content, botId) }];
}

// ---- split a long answer into Discord-sized pieces on clean boundaries ----
function splitMessage(text, limit) {
  const out = [];
  let rest = text.trim();
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n\n", limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf("\n", limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf(" ", limit);
    if (cut < limit * 0.5) cut = limit;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
    if (out.length >= MAX_CHUNKS - 1) break;
  }
  if (rest) out.push(rest);
  return out;
}

// ---- OpenRouter, only providers that do not collect or train on prompts ----
// Web search uses OpenRouter's web plugin (a few results per question, billed by OpenRouter);
// if the plugin is refused the question is retried once without it.
const OFFLINE_NOTE = " You cannot look anything up right now, so if a question needs a live price or breaking news, say plainly that you cannot see it and suggest checking a live chart or news source.";
async function askOpenRouter(messages, base, web) {
  const system = web ? systemNow(base, true) : systemNow(base, false) + OFFLINE_NOTE;
  const body = {
    model: OR_MODEL, max_tokens: MAX_TOKENS, temperature: 0.5,
    provider: { data_collection: "deny" },
    messages: [{ role: "system", content: system }, ...messages]
  };
  if (web) body.plugins = [{ id: "web", max_results: WEB_MAX_USES }];
  const call = b => fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", "authorization": "Bearer " + OR_KEY,
               "HTTP-Referer": "https://blackcrown-intelligence.com", "X-Title": "Eclipse-X Server AI" },
    body: JSON.stringify(b)
  });
  let r = await call(body);
  if (!r.ok && body.plugins) {
    const errText = await r.text().catch(() => "");
    console.error("[serverai] OpenRouter web plugin rejected (" + r.status + "), retrying without it: " + errText.slice(0, 200));
    delete body.plugins;
    body.messages[0].content = systemNow(base, false) + OFFLINE_NOTE;
    r = await call(body);
  }
  if (!r.ok) {
    const detail = await r.text().catch(() => "");
    throw new Error("OpenRouter " + r.status + ": " + detail.slice(0, 300));
  }
  const data = await r.json();
  const msg = data.choices && data.choices[0] && data.choices[0].message;
  return String((msg && msg.content) || "").trim();
}

// Anthropic first; if it fails and an OpenRouter key is set, answer from there instead.
// After a billing error (credits out) Anthropic is skipped for a while, so members don't
// wait on two failed calls every time. It is tried again on its own once the pause ends.
const ANTHROPIC_PAUSE_MS = parseInt(process.env.SERVERAI_ANTHROPIC_PAUSE_MIN || "60", 10) * 60000;
let anthropicPausedUntil = 0;
const isBillingError = msg => /credit balance|billing|insufficient|quota/i.test(msg);

async function askModel(messages, system) {
  if (KEY && !(OR_KEY && Date.now() < anthropicPausedUntil)) {
    try {
      return await askAnthropic(messages, system);
    } catch (err) {
      if (!OR_KEY) throw err;
      if (isBillingError(err.message)) anthropicPausedUntil = Date.now() + ANTHROPIC_PAUSE_MS;
      console.error("[serverai] " + err.message.slice(0, 200) + " -> using OpenRouter " + OR_MODEL);
    }
  }
  return await askOpenRouter(messages, system, WEB_ENABLED);
}

// ---- the model call, same shape as the Crown backend uses ----
async function askAnthropic(messages, system) {
  const payload = { model: MODEL, max_tokens: MAX_TOKENS, system: systemNow(system), messages };
  if (WEB_ENABLED) payload.tools = [{ type: "web_search_20250305", name: "web_search", max_uses: WEB_MAX_USES }];
  const call = body => fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify(body)
  });
  let r = await call(payload);
  // if web search itself is the problem, drop it and retry once so the member still gets an answer
  if (!r.ok && payload.tools) {
    const errText = await r.text().catch(() => "");
    console.error("[serverai] web_search rejected (" + r.status + "), retrying without it: " + errText.slice(0, 200));
    delete payload.tools;
    r = await call(payload);
  }
  if (!r.ok) {
    const detail = await r.text().catch(() => "");
    throw new Error("Anthropic " + r.status + ": " + detail.slice(0, 300));
  }
  const data = await r.json();
  return (data.content || []).filter(b => b.type === "text").map(b => b.text).join("\n").trim();
}

// ---- Discord ----
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });

client.once("clientReady", () => console.log("[serverai] online as " + client.user.tag + ", watching " + Object.entries(CHANNELS).map(([id, c]) => "#" + c.name + " (" + id + ")").join(", ") + ", model " + MODEL));

client.on("messageCreate", async (message) => {
  try {
    if (message.author.bot) return;
    const cfg = CHANNELS[message.channelId];
    if (!cfg) return;

    const botId = client.user.id;
    const mentionsBot  = message.mentions.users.has(botId);
    const repliesToBot = !!(message.mentions.repliedUser && message.mentions.repliedUser.id === botId);
    const content = cleanContent(message.content, botId);
    // questions-only channels stay quiet on chatter, wins, and screenshots; no quota charge
    if (!shouldAnswer(cfg, { text: content, mentionsBot, repliesToBot })) return;

    if (!content) {
      await message.reply("Text only for now. Ask your question as a plain message.");
      return;   // no quota charge
    }

    const roleCache = message.member ? message.member.roles.cache : null;
    const unlimited = roleCache ? UNLIMITED_ROLES.some(id => roleCache.has(id)) : false;

    let wk = null, calls = 0, left = WEEKLY_LIMIT;
    if (!unlimited) {
      ({ wk, calls, left } = usageFor(message.author.id));
      if (left <= 0) {
        await message.reply("You are out of Server AI calls for this week. Your " + WEEKLY_LIMIT + " reset Monday.");
        return;   // no quota charge
      }
    }

    await message.channel.sendTyping();
    const thread = await buildThread(message, botId);
    const typing = setInterval(() => message.channel.sendTyping().catch(() => {}), 8000);

    let answer;
    try {
      answer = await askModel(thread, cfg.system);
    } catch (err) {
      clearInterval(typing);
      console.error("[serverai] model error: " + err.message);
      await message.reply("The engine hit a snag. Give it a minute and try again.");
      return;   // failed calls are free
    }
    clearInterval(typing);
    if (!answer) answer = "I came back empty on that one. Try rewording the question.";

    const footer = unlimited
      ? "\n-# Unlimited access"
      : "\n-# Calls left this week: " + (left - 1) + "/" + WEEKLY_LIMIT;
    const chunks = splitMessage(answer, CHUNK_LIMIT);
    if (chunks.length) chunks[chunks.length - 1] += footer;   // counter rides the final chunk only

    // first piece replies to the member; the rest chain off the previous piece so a
    // later reply to any of them still walks the whole thread back for context
    let anchor = message;
    for (const piece of chunks) {
      anchor = await anchor.reply({ content: piece, allowedMentions: { repliedUser: anchor.id === message.id } });
    }
    if (!unlimited) q.upsert.run(String(message.author.id), wk, calls + 1);   // charge once, non-unlimited only
  } catch (err) {
    console.error("[serverai] handler error: " + (err && err.message ? err.message : err));
  }
});

process.on("unhandledRejection", err => console.error("[serverai] unhandled: " + (err && err.message ? err.message : err)));

client.login(DISCORD_TOKEN);
