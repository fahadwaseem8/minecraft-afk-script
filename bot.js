import mineflayer from 'mineflayer';
import { startAntiAfk } from './antiafk.js';
import { createWebhook } from './webhook.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = join(__dirname, 'config.json');

// Colours: green 65280, yellow 16776960, red 16711680
const GREEN = 65280;
const YELLOW = 16776960;
const RED = 16711680;

const time = () => new Date().toLocaleTimeString();
const log = (msg) => console.log(`[${time()}] ${msg}`);
const logError = (msg) => console.error(`[${time()}] ${msg}`);

function loadConfig() {
  let raw;
  try {
    raw = readFileSync(CONFIG_PATH, 'utf8');
  } catch (err) {
    console.error(`Missing config.json. Copy config.example.json to config.json and fill in your details.`);
    process.exit(1);
  }

  let config;
  try {
    config = JSON.parse(raw);
  } catch (err) {
    console.error(`config.json is not valid JSON: ${err.message}`);
    process.exit(1);
  }

  for (const key of ['host', 'username']) {
    if (!config[key]) {
      console.error(`config.json is missing required field: ${key}`);
      process.exit(1);
    }
  }

  const merged = {
    port: 25565,          // Port (default 25565)
    auth: 'microsoft',
    // Newest protocol mineflayer speaks. If the server runs something newer and
    // ViaVersion mistranslates (kicks with a DecoderException / IndexOutOfBounds),
    // drop to an older, better-worn protocol instead - see "Picking a version" in
    // the README. Older costs nothing: every packet this bot sends is ancient.
    version: '1.21.11',
    webhookUrl: '',
    antiAfk: {},          // Action set + timing, see antiafk.js
    mirrorLogs: true,     // Also relay every console line to the webhook
    ...config
  };

  // Spread separately: a `reconnect` block in config.json would otherwise
  // replace the whole default object instead of overriding single fields.
  merged.reconnect = {
    enabled: true,
    initialDelayMs: 5000,     // wait before the first retry
    maxDelayMs: 300000,       // ceiling for the backoff (5 minutes)
    factor: 2,                // delay multiplier per consecutive failure
    jitter: 0.25,             // +/- this fraction, so retries do not land on a fixed beat
    maxAttempts: 0,           // 0 = keep trying forever
    ...merged.reconnect
  };

  const r = merged.reconnect;
  // A misconfigured delay would turn the retry loop into a hammer, so floor it.
  r.initialDelayMs = Math.max(1000, Number(r.initialDelayMs) || 5000);
  r.maxDelayMs = Math.max(r.initialDelayMs, Number(r.maxDelayMs) || 300000);
  r.factor = Math.max(1, Number(r.factor) || 2);
  r.jitter = Math.min(0.9, Math.max(0, Number(r.jitter) || 0));
  r.maxAttempts = Math.max(0, Number(r.maxAttempts) || 0);

  return merged;
}

const CONFIG = loadConfig();

const WEBHOOK = createWebhook(CONFIG.webhookUrl);

function sendWebhook(title, description, color = RED) {
  WEBHOOK.postEmbed(title, description, color);
}

// Mirror console.log/warn/error into the webhook. Installed after the config
// loads so startup errors above still go to stdout only.
if (CONFIG.mirrorLogs) WEBHOOK.mirrorConsole();

// --- connection state -------------------------------------------------------

let bot = null;             // the live bot, or null while disconnected
let stopAntiAfk = null;
let reconnectTimer = null;
let attempts = 0;           // consecutive failures; reset the moment we spawn
let joins = 0;              // successful spawns, so a rejoin reads differently to the first join
let shuttingDown = false;

// Exponential backoff with jitter. A server restart is usually over in a minute
// or two, so we start small and climb; the ceiling stops a long outage from
// meaning a retry every five seconds for an hour.
function nextDelay(attempt) {
  const { initialDelayMs, maxDelayMs, factor, jitter } = CONFIG.reconnect;
  const base = Math.min(initialDelayMs * Math.pow(factor, attempt - 1), maxDelayMs);
  const spread = base * jitter;
  return Math.max(1000, Math.round(base + (Math.random() * 2 - 1) * spread));
}

async function flushAndExit(code) {
  try {
    await WEBHOOK.flush();
  } catch (e) {
    // Ignore errors during emergency cleanup
  }
  process.exit(code);
}

function scheduleReconnect() {
  if (!CONFIG.reconnect.enabled) {
    log('Auto-reconnect is disabled - exiting so the service manager can restart the process.');
    flushAndExit(1);
    return;
  }

  attempts++;

  const { maxAttempts } = CONFIG.reconnect;
  if (maxAttempts > 0 && attempts > maxAttempts) {
    logError(`Giving up after ${maxAttempts} reconnect attempt(s).`);
    sendWebhook(
      'Auto-reconnect Gave Up',
      `Could not get back onto **${CONFIG.host}** after **${maxAttempts}** attempt(s). Exiting so the service manager can restart the process.`,
      RED
    );
    flushAndExit(1);
    return;
  }

  const delay = nextDelay(attempts);
  const of = maxAttempts > 0 ? `/${maxAttempts}` : '';
  log(`Reconnecting in ${Math.round(delay / 1000)}s (attempt ${attempts}${of})...`);
  reconnectTimer = setTimeout(connect, delay);
}

function connect() {
  reconnectTimer = null;
  log(`Connecting to ${CONFIG.host}...`);

  const connection = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username: CONFIG.username,
    auth: CONFIG.auth,
    version: CONFIG.version
  });

  bot = connection;

  // 'end' can arrive on the heels of 'error' or 'kicked'; only tear down once.
  let ended = false;

  // True while this is a retry rather than a healthy connection. Keeps Discord
  // readable during an outage: every attempt still logs to the console, but
  // only the first failure posts an embed.
  const quiet = attempts > 0;

  connection.once('spawn', () => {
    joins++;
    attempts = 0;
    log(`Bot joined as ${connection.username}`);

    if (joins > 1) {
      sendWebhook('AFK Bot Reconnected', `Bot **${connection.username}** is back on **${CONFIG.host}**.`, GREEN);
    } else {
      sendWebhook('AFK Bot Online', `Bot **${connection.username}** successfully joined **${CONFIG.host}**.`, GREEN);
    }

    stopAntiAfk = startAntiAfk(connection, {
      ...CONFIG.antiAfk,
      log
    });
  });

  connection.on('kicked', (reason) => {
    const kickMsg = typeof reason === 'string' ? reason : JSON.stringify(reason);
    log(`Kicked: ${kickMsg}`);
    if (!quiet) sendWebhook('Kicked from Server', `**Reason:**\n\`\`\`${kickMsg}\`\`\``, RED);
  });

  connection.on('error', (err) => {
    logError(`Error: ${err.message}`);
    if (!quiet) sendWebhook('Bot Error Encountered', `\`\`\`${err.message}\`\`\``, RED);
  });

  connection.on('end', (reason) => {
    if (ended) return;
    ended = true;

    stopAntiAfk?.();
    stopAntiAfk = null;
    if (bot === connection) bot = null;

    log(`Disconnected: ${reason}`);

    if (shuttingDown) return;   // we asked for this one; the offline embed covers it

    if (!quiet) {
      sendWebhook(
        'Server Maintenance / Disconnect',
        `Disconnected from **${CONFIG.host}** (server restarting or connection closed). Trying to reconnect.`,
        YELLOW
      );
    }

    scheduleReconnect();
  });
}

// Graceful shutdown handlers when PC turns off or script is terminated.
// Registered once, at module level - not per connection, or every reconnect
// would stack another pair of listeners.
const handleShutdown = async (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  log(`Received ${signal}, shutting down bot gracefully...`);
  stopAntiAfk?.();
  stopAntiAfk = null;

  try {
    sendWebhook('AFK Bot Offline', `Bot **${CONFIG.username}** gracefully shutting down (PC shutdown / stop signal).`, YELLOW);
    bot?.quit('PC Shutting Down');
    await WEBHOOK.flush();
  } catch (e) {
    // Ignore errors during emergency cleanup
  }
  setTimeout(() => {
    process.exit(0);
  }, 1000);
};

process.once('SIGINT', () => handleShutdown('SIGINT'));
process.once('SIGTERM', () => handleShutdown('SIGTERM'));

connect();
