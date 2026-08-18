import mineflayer from 'mineflayer';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = join(__dirname, 'config.json');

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

  return {
    port: 25565,          // Port (default 25565)
    auth: 'microsoft',
    version: '1.21.11',   // Highest version mineflayer supports; server is 26.1.2 via ViaVersion
    webhookUrl: '',
    ...config
  };
}

const CONFIG = loadConfig();

async function sendWebhook(title, description, color = 16711680) {
  if (!CONFIG.webhookUrl || CONFIG.webhookUrl.includes('YOUR_WEBHOOK_URL')) return;
  try {
    await fetch(CONFIG.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embeds: [{
          title: title,
          description: description,
          color: color, // Green: 65280, Yellow: 16776960, Red: 16711680
          timestamp: new Date().toISOString()
        }]
      })
    });
  } catch (err) {
    console.error('Webhook error:', err.message);
  }
}

function createBot() {
  console.log(`[${new Date().toLocaleTimeString()}] Connecting to ${CONFIG.host}...`);

  const bot = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username: CONFIG.username,
    auth: CONFIG.auth,
    version: CONFIG.version
  });

  let antiAfkInterval;

  bot.once('spawn', () => {
    console.log(`[${new Date().toLocaleTimeString()}] Bot joined as ${bot.username}`);
    sendWebhook('AFK Bot Online', `Bot **${bot.username}** successfully joined **${CONFIG.host}**.`, 65280);

    // Anti-AFK: Swing arm and jump periodically
    antiAfkInterval = setInterval(() => {
      bot.swingArm('right');
      bot.setControlState('jump', true);
      setTimeout(() => bot.setControlState('jump', false), 400);
    }, 45000);
  });

  bot.on('kicked', (reason) => {
    const kickMsg = typeof reason === 'string' ? reason : JSON.stringify(reason);
    console.log(`[${new Date().toLocaleTimeString()}] Kicked:`, kickMsg);
    sendWebhook('Kicked from Server', `**Reason:**\n\`\`\`${kickMsg}\`\`\``, 16711680);
  });

  bot.on('end', (reason) => {
    clearInterval(antiAfkInterval);
    console.log(`[${new Date().toLocaleTimeString()}] Disconnected:`, reason);
    sendWebhook('Server Maintenance / Disconnect', `Disconnected from **${CONFIG.host}** (Server restarting or closed connection).`, 16776960);
  });

  bot.on('error', (err) => {
    console.error(`[${new Date().toLocaleTimeString()}] Error:`, err.message);
    sendWebhook('Bot Error Encountered', `\`\`\`${err.message}\`\`\``, 16711680);
  });

  // Graceful shutdown handlers when PC turns off or script is terminated
  const handleShutdown = async (signal) => {
    console.log(`[${new Date().toLocaleTimeString()}] Received ${signal}, shutting down bot gracefully...`);
    clearInterval(antiAfkInterval);
    try {
      await sendWebhook('AFK Bot Offline', `Bot **${CONFIG.username}** gracefully shutting down (PC shutdown / stop signal).`, 16776960);
      bot.quit('PC Shutting Down');
    } catch (e) {
      // Ignore errors during emergency cleanup
    }
    setTimeout(() => {
      process.exit(0);
    }, 1000);
  };

  process.once('SIGINT', () => handleShutdown('SIGINT'));
  process.once('SIGTERM', () => handleShutdown('SIGTERM'));
}

createBot();
