// Anti-AFK routine.
//
// The server's chat is encrypted, so the bot cannot read AFK announcements and
// there is no feedback signal to calibrate against. Instead of trying to detect
// state, we just keep a steady mix of real client activity going, covering the
// three families of signal an AFK check might watch:
//
//   1. Head rotation  - yaw/pitch changes. AFK pools move you without turning,
//                       so plugins that want to defeat them watch rotation only.
//   2. Displacement   - actual X/Z change. Holding 'forward' against a wall
//                       moves you zero blocks, so the server never sees it.
//   3. Interaction    - dig / use-item / hotbar packets. Used by plugins that
//                       ignore movement entirely.
//
// The observed idle threshold is roughly five minutes but varies, so the action
// interval is kept far below it rather than tuned close to the edge.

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

// Note: there is deliberately no "open inventory" action. Opening your own
// inventory is client-side in vanilla and sends no packet, so it could never
// register as activity - and mineflayer has no bot.openInventory to call.
export const ACTIONS = {
  look: lookAround,
  shuffle,
  jump,
  sneak,
  swing,
  hotbar,
  useItem,
  punch
};

// --- main -------------------------------------------------------------------

export function startAntiAfk(bot, opts = {}) {
  const {
    minDelay = 20000,     // ms between action bursts (randomised in this range)
    maxDelay = 40000,
    drift = true,         // constant slow head movement between bursts
    only = null,          // restrict the action list, e.g. ['look', 'shuffle']
    log = () => {}
  } = opts;

  const names = (only ?? Object.keys(ACTIONS)).filter((n) => ACTIONS[n]);
  if (!names.length) throw new Error('anti-afk: no valid actions configured');

  let stopped = false;
  let busy = false;         // one action at a time, so bursts cannot overlap
  let recent = [];

  async function run(name) {
    if (busy) return false;
    busy = true;
    try {
      await ACTIONS[name](bot);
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

  log(`anti-afk started (${names.length} actions, every ${minDelay / 1000}-${maxDelay / 1000}s, drift ${drift ? 'on' : 'off'})`);

  return function stopAntiAfk() {
    stopped = true;
    if (driftTimer) clearInterval(driftTimer);
    for (const c of ['forward', 'back', 'left', 'right', 'jump', 'sneak']) {
      bot.setControlState(c, false);
    }
  };
}
