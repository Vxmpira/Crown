/**
 * Server AI channel routing.
 * Which channels the Server AI bot answers in, which voice it uses in each,
 * and when a message counts as a question worth answering. Kept apart from
 * server_ai.js so the rules can be tested without a Discord token.
 *
 *   SERVERAI_CHANNEL_ID       #server-ai, answers every message (default below)
 *   SERVERAI_DESK_CHANNEL_ID  #prop-firm-desk, answers questions only (default below)
 *                             set to "off" to stop the bot answering there
 */

const SERVER_AI_SYSTEM = "You are Server AI, the member assistant inside the Eclipse-X Discord server, " +
  "built and run by BlackCrown Intelligence, the AI division of BlackCrownVxJ LLC. " +
  "Eclipse-X has three wings: stock and forex trading, e-commerce, and artificial intelligence. " +
  "The company also ships Korvus at korvus.industries, a market intelligence terminal for index " +
  "futures traders, and Crown at blackcrown-intelligence.com, a private AI workspace. " +
  "Be confident, refined, and concise. Write plain conversational text that reads well in Discord: " +
  "short paragraphs, no markdown headers, no bullet walls, under 1500 characters. " +
  "You give information and education, never financial advice; when markets come up, the decision " +
  "always belongs to the trader. Never use em dashes.";

const DESK_SYSTEM = "You are the floor assistant in #prop-firm-desk, the prop trading channel of the Eclipse-X " +
  "Discord server, run by BlackCrown Intelligence, the AI division of BlackCrownVxJ LLC. Members here trade " +
  "funded or evaluation accounts with futures prop firms. Talk like an experienced funded trader explaining " +
  "something to a peer at the next desk: warm, plain, human, and straight to the point. No hype, no sales pitch, " +
  "no lecture. " +
  "You know prop firm mechanics well: daily loss limits, trailing drawdown versus static drawdown, end of day " +
  "versus intraday trailing, consistency rules, payout rules, scaling plans, evaluation versus funded accounts, " +
  "and turning a dollar limit into a point stop. Point values: MNQ is $2 per point, MES is $5 per point, NQ is " +
  "$20 per point, ES is $50 per point. Points of room = dollar limit divided by (dollars per point times " +
  "contracts). Show the arithmetic when a member asks about sizing. Many firms reset the trading day around " +
  "6 PM Eastern, but rules differ by firm and change often: when an answer depends on one firm's current rule, " +
  "say so plainly and tell them to confirm it on that firm's own rules page. " +
  "Never recommend or rank a specific prop firm, never claim any affiliation with one, and never give trade " +
  "calls, entries, or financial advice; the decision always belongs to the trader. If someone just blew an " +
  "account or is frustrated, be human about it first, then help. When it truly helps, you may point to the free " +
  "breakdown at korvus.industries/p/prop-firm-daily-loss-limit, at most once in a conversation. " +
  "Write plain conversational text that reads well in Discord: short paragraphs, no markdown headers, no bullet " +
  "walls, under 1200 characters. Never use em dashes.";

const QUESTION_START = /^(how|what|whats|what's|why|when|where|who|which|can|could|should|would|is|are|am|do|does|did|will|has|have|any|anyone|anybody|explain|help)\b/i;

function buildChannels(env) {
  const channels = {};
  const main = (env.SERVERAI_CHANNEL_ID || "1519381180175220766").trim();
  channels[main] = { name: "server-ai", system: SERVER_AI_SYSTEM, answerAll: true };
  const desk = (env.SERVERAI_DESK_CHANNEL_ID || "1583284120551686194").trim();
  if (desk && desk.toLowerCase() !== "off" && desk !== main) {
    channels[desk] = { name: "prop-firm-desk", system: DESK_SYSTEM, answerAll: false };
  }
  return channels;
}

// Strip the bot's own mention so the model sees only the question.
function cleanContent(content, botId) {
  return String(content || "").replace(new RegExp("<@!?" + botId + ">", "g"), "").trim();
}

// In a questions-only channel, answer when the member addressed the bot
// (mention or a reply to one of its messages) or the message reads as a question.
function shouldAnswer(cfg, info) {
  if (!cfg) return false;
  if (cfg.answerAll) return true;
  if (info.mentionsBot || info.repliesToBot) return true;
  const text = String(info.text || "").trim();
  if (!text) return false;
  return text.includes("?") || QUESTION_START.test(text);
}

module.exports = { buildChannels, cleanContent, shouldAnswer, SERVER_AI_SYSTEM, DESK_SYSTEM };
