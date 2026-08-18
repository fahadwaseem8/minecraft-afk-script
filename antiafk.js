// Anti-AFK actions, AFK-state detection, and a reactive un-AFK routine.
//
// Different servers reset their AFK timer on different signals. The three
// families that matter, roughly in order of how often they are the one being
// checked:
//
//   1. Head rotation  - yaw/pitch changes. AFK pools move you without turning,
//                       so plugins that want to defeat them watch rotation only.
//   2. Displacement   - actual X/Z change. Holding 'forward' against a wall
//                       moves you zero blocks, so the server never sees it.
//   3. Interaction    - dig / use-item / hotbar / inventory packets. Used by
//                       plugins that ignore movement entirely.
//
// Because this server announces AFK status in chat, we do not have to guess
// which family it uses. We watch for the announcement and, when it fires, walk
// through the actions one at a time until the server says we are back. Whatever
// cleared it is recorded in the stats file and tried first next time.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

const rand = (min, max) => min + Math.random() * (max - min);
const randInt = (min, max) => Math.floor(rand(min, max + 1));
const pick = (arr) => arr[randInt(0, arr.length - 1)];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TAU = Math.PI * 2;

// --- individual actions -----------------------------------------------------

// Sweep the head around. `force: false` makes mineflayer turn smoothly over
// several ticks, which sends a whole burst of look packets instead of one.
async function lookAround(bot) {
  for (let i = 0; i < randInt(2, 4); i++) {
    await bot.look(rand(0, TAU), rand(-1.2, 1.2), false);
    await sleep(rand(200, 600));
  }
  await bot.look(bot.entity.yaw, 0, false);
}

// Strafe between the walls of the box. Each burst is short and we alternate
// opposing directions so we always end up somewhere different from where we
// started - that is the part a wall-hug misses.
async function shuffle(bot) {
  const pairs = [['forward', 'back'], ['left', 'right']];
  for (let i = 0; i < randInt(2, 4); i++) {
    const [a, b] = pick(pairs);
    const dir = Math.random() < 0.5 ? a : b;
    const start = bot.entity.position.clone();

    bot.setControlState(dir, true);
    await sleep(rand(150, 400));
    bot.setControlState(dir, false);
    await sleep(rand(100, 250));

    // Pinned against a wall: nothing moved, so try the opposite direction.
    if (start.distanceTo(bot.entity.position) < 0.05) {
      const other = dir === a ? b : a;
      bot.setControlState(other, true);
      await sleep(rand(200, 450));
      bot.setControlState(other, false);
      await sleep(rand(100, 250));
    }
  }
}

async function jump(bot) {
  for (let i = 0; i < randInt(1, 3); i++) {
    bot.setControlState('jump', true);
    await sleep(rand(150, 350));
    bot.setControlState('jump', false);
    await sleep(rand(400, 800));
  }
}

async function sneak(bot) {
  for (let i = 0; i < randInt(2, 4); i++) {
    bot.setControlState('sneak', true);
    await sleep(rand(200, 500));
    bot.setControlState('sneak', false);
    await sleep(rand(200, 500));
  }
}

async function swing(bot) {
  for (let i = 0; i < randInt(2, 5); i++) {
    bot.swingArm('right');
    await sleep(rand(150, 400));
  }
}

// Hotbar scrolling is a held-item-slot packet - cheap, safe, and counts as
// input on plugins that watch for any client action.
async function hotbar(bot) {
  for (let i = 0; i < randInt(2, 4); i++) {
    bot.setQuickBarSlot(randInt(0, 8));
    await sleep(rand(200, 500));
  }
}

// Opening your own inventory is a real window packet on the wire.
async function inventory(bot) {
  const window = await bot.openInventory();
  await sleep(rand(400, 900));
  window.close();
}

// Right-click with an empty hand: a use-item packet with no side effects.
// Skipped when holding something, so we never eat, shoot, or place anything.
async function useItem(bot) {
  if (bot.heldItem) return;
  bot.activateItem();
  await sleep(rand(200, 500));
  bot.deactivateItem();
}

// Start breaking the block under us and cancel before it breaks. This is the
// one that gets through interaction-only checks. Soft blocks (grass, snow)
// can still pop in a couple hundred ms, so stand on something solid or drop
// 'punch' from the action list.
async function punch(bot) {
  const target = bot.blockAt(bot.entity.position.offset(0, -1, 0));
  if (!target || target.name === 'air') return;

  bot.dig(target).catch(() => {});    // rejects when we cancel it - expected
  await sleep(rand(150, 300));
  bot.stopDigging();
}

export const ACTIONS = {
  look: lookAround,
  shuffle,
  jump,
  sneak,
  swing,
  hotbar,
  inventory,
  useItem,
  punch
};

// --- AFK state detection ----------------------------------------------------

// Servers phrase this differently, so match on intent rather than one format.
// The "off" patterns are checked first: "X is no longer AFK" would otherwise
// also match an "on" pattern.
const AFK_OFF = [
  /no longer (afk|away)/i,
  /(is|are) back\b/i,
  /returned from afk/i,
  /not afk anymore/i,
  /afk (mode )?(off|disabled)/i
];

const AFK_ON = [
  /(is|are) now afk/i,
  /(is|are) now away/i,
  /went afk/i,
  /marked .* as afk/i,
  /afk (mode )?(on|enabled)/i
];

function classify(message) {
  if (AFK_OFF.some((re) => re.test(message))) return false;
  if (AFK_ON.some((re) => re.test(message))) return true;
  return null;                        // unrelated line
}

// Only trust a line that is actually about us. Server AFK broadcasts name the
// player; messages addressed to us say "you".
function concernsSelf(bot, message) {
  return message.includes(bot.username) || /\byou\b/i.test(message);
}

// Essentials and most forks also tag the tab list, which is more reliable than
// chat parsing when it is present. Only the decoration around the name counts:
// a player literally called "AfkKing" must not read as permanently AFK.
function tabListSaysAfk(bot) {
  const self = bot.players?.[bot.username];
  if (!self?.displayName) return null;

  const shown = self.displayName.toString();
  const decoration = shown.split(bot.username).join(' ');
  if (!decoration.trim()) return false;
  return /afk/i.test(decoration);
}

// --- learned stats ----------------------------------------------------------

function loadStats(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { cleared: {}, failed: {}, thresholdMs: null };
  }
}

function saveStats(file, stats) {
  try {
    writeFileSync(file, JSON.stringify(stats, null, 2));
  } catch {
    // Stats are an optimisation, not worth crashing the bot over.
  }
}

// --- main -------------------------------------------------------------------

export function startAntiAfk(bot, opts = {}) {
  const {
    minDelay = 20000,     // ms between routine action bursts (randomised)
    maxDelay = 40000,
    drift = true,         // constant slow head movement between bursts
    reactive = true,      // probe through actions when the server marks us AFK
    probeGap = 4000,      // ms to wait for the server to react to each probe
    afkCommand = null,    // last-resort toggle, e.g. '/afk' on Essentials
    only = null,          // restrict the action list, e.g. ['look', 'shuffle']
    statsFile = join(__dirname, 'afk-stats.json'),
    onAfkChange = () => {},
    log = () => {}
  } = opts;

  const names = only ?? Object.keys(ACTIONS);
  const stats = loadStats(statsFile);

  let stopped = false;
  let busy = false;          // one action at a time, so the probe and the
  let afk = false;           // ...scheduler never fight over control states
  let probing = false;
  let recent = [];
  let lastActionAt = Date.now();
  let lastClearedAt = 0;     // when the server last took us out of AFK
  let tabTagSeen = false;    // does this server decorate the tab list at all?

  async function run(name) {
    if (busy) return false;
    busy = true;
    try {
      await ACTIONS[name](bot);
      lastActionAt = Date.now();
      return true;
    } catch (err) {
      log(`anti-afk: ${name} failed - ${err.message}`);
      return false;
    } finally {
      busy = false;
    }
  }

  // Continuous look drift. On its own this defeats every rotation-based check,
  // and it keeps look packets flowing during the gaps between bursts.
  const driftTimer = drift
    ? setInterval(() => {
        const yaw = (bot.entity.yaw + rand(-0.35, 0.35) + TAU) % TAU;
        const pitch = Math.max(-1.4, Math.min(1.4, bot.entity.pitch + rand(-0.15, 0.15)));
        bot.look(yaw, pitch, true).catch(() => {});
      }, 1000)
    : null;

  function setAfk(next, source) {
    if (next === afk) return;
    afk = next;

    if (afk) {
      // Time since our last action approximates the server's idle threshold,
      // which is what minDelay/maxDelay need to stay under.
      const idle = Date.now() - lastActionAt;
      if (!stats.thresholdMs || idle < stats.thresholdMs) stats.thresholdMs = idle;
      saveStats(statsFile, stats);
      log(`marked AFK (via ${source}, idle ~${Math.round(idle / 1000)}s)`);
    } else {
      lastClearedAt = Date.now();
      log(`no longer AFK (via ${source})`);
    }

    onAfkChange(afk);
    if (afk && reactive) probe();
  }

  bot.on('messagestr', (message) => {
    if (!bot.username || !concernsSelf(bot, message)) return;
    const verdict = classify(message);
    if (verdict !== null) setAfk(verdict, 'chat');
  });

  // A server that never tags the tab list would otherwise report "not AFK"
  // every 3s and cancel out what we learned from chat, so negative verdicts
  // only count once we have seen this server use a tag at least once.
  const tabTimer = setInterval(() => {
    const verdict = tabListSaysAfk(bot);
    if (verdict === true) {
      tabTagSeen = true;
      setAfk(true, 'tab list');
    } else if (verdict === false && tabTagSeen) {
      setAfk(false, 'tab list');
    }
  }, 3000);

  // Walk the actions one at a time, waiting after each to see whether the
  // server clears our AFK flag. Whichever one works is recorded and tried
  // first next time, so this converges after a round or two.
  async function probe() {
    if (probing) return;          // a second AFK notice must not race the first
    probing = true;

    try {
      const order = [...names].sort(
        (a, b) => (stats.cleared[b] ?? 0) - (stats.cleared[a] ?? 0)
      );

      for (const name of order) {
        if (stopped || !afk) break;

        while (busy && !stopped) await sleep(200);
        const startedAt = Date.now();
        log(`probing with '${name}' to clear AFK...`);
        await run(name);
        await sleep(probeGap);

        // Credit on an observed clear rather than on the current flag: a busy
        // server can mark us AFK again before the probe gap is even up, and
        // that must not rob the action of its win.
        if (lastClearedAt >= startedAt) {
          stats.cleared[name] = (stats.cleared[name] ?? 0) + 1;
          saveStats(statsFile, stats);
          log(`'${name}' cleared AFK (has worked ${stats.cleared[name]}x)`);
          return;
        }
        stats.failed[name] = (stats.failed[name] ?? 0) + 1;
      }

      saveStats(statsFile, stats);

      if (afk && afkCommand) {
        log(`no action cleared AFK, falling back to '${afkCommand}'`);
        bot.chat(afkCommand);
        return;
      }
      if (afk) log('no action cleared AFK - see afk-stats.json');
    } finally {
      probing = false;
    }
  }

  (async function loop() {
    while (!stopped) {
      await sleep(rand(minDelay, maxDelay));
      if (stopped || busy) continue;

      // Avoid repeating the last two actions so the pattern stays varied.
      const candidates = names.filter((n) => !recent.includes(n));
      const name = pick(candidates.length ? candidates : names);
      recent = [name, ...recent].slice(0, 2);

      if (await run(name)) log(`anti-afk: ${name}`);
    }
  })();

  return function stopAntiAfk() {
    stopped = true;
    if (driftTimer) clearInterval(driftTimer);
    clearInterval(tabTimer);
    for (const c of ['forward', 'back', 'left', 'right', 'jump', 'sneak']) {
      bot.setControlState(c, false);
    }
  };
}
