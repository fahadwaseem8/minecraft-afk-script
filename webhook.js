// Rate-limited Discord webhook sender, plus optional console mirroring.
//
// Discord allows roughly 5 requests per 2s and 30 per minute to a single
// webhook, and the bot can easily produce log lines faster than that during an
// AFK probe. So everything goes through one queue: embeds are batched (Discord
// takes up to 10 per request), sends are spaced out, and 429s are obeyed rather
// than hammered.
//
// The other hazard is recursion - if a failed send logged through the patched
// console, that log line would queue another send, fail again, and spiral. This
// module only ever writes diagnostics with the *original* console methods, and
// trips a circuit breaker after repeated failures.

import { format } from 'node:util';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const COLORS = { log: 3447003, warn: 16776960, error: 16711680 };

const EMBEDS_PER_REQUEST = 10;
const MAX_DESCRIPTION = 3900;     // Discord's limit is 4096; leave room for fences
const MAX_LINE = 800;

function chunk(text, size) {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

export function createWebhook(url, opts = {}) {
  const {
    minIntervalMs = 2500,   // spacing between requests
    maxQueue = 100,         // drop oldest beyond this if Discord is unreachable
    maxFailures = 5,        // consecutive failures before the breaker trips
    breakerCooldownMs = 60000
  } = opts;

  const enabled = Boolean(url) && !url.includes('YOUR_WEBHOOK_URL');

  // Captured before any patching, so the module can always reach real stdout.
  const raw = {
    log: console.log.bind(console),
    error: console.error.bind(console)
  };

  const queue = [];
  let pumping = false;
  let failures = 0;
  let breakerUntil = 0;
  let restoreConsole = null;
  let stopped = false;

  async function post(embeds) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ embeds })
    });

    if (response.status === 429) {
      // Body is { retry_after: <seconds> }; fall back to a sane default if the
      // payload is not what we expect.
      let wait = 2;
      try {
        const body = await response.json();
        if (typeof body.retry_after === 'number') wait = body.retry_after;
      } catch {
        // keep the default
      }
      await sleep(Math.min(wait * 1000 + 250, 30000));
      return false;                 // caller re-queues this batch
    }

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return true;
  }

  async function pump() {
    if (pumping || stopped) return;
    pumping = true;

    try {
      while (queue.length && !stopped) {
        if (Date.now() < breakerUntil) {
          queue.length = 0;         // discard rather than pile up while broken
          break;
        }

        const batch = queue.splice(0, EMBEDS_PER_REQUEST);
        try {
          const sent = await post(batch);
          if (!sent) {
            queue.unshift(...batch); // rate limited: retry after the backoff
            continue;
          }
          failures = 0;
        } catch (err) {
          failures++;
          raw.error(`[webhook] send failed (${failures}/${maxFailures}): ${err.message}`);
          if (failures >= maxFailures) {
            breakerUntil = Date.now() + breakerCooldownMs;
            failures = 0;
            raw.error(`[webhook] too many failures, pausing for ${breakerCooldownMs / 1000}s`);
          }
        }

        if (queue.length) await sleep(minIntervalMs);
      }
    } finally {
      pumping = false;
    }
  }

  function enqueue(embed) {
    if (!enabled || stopped) return;
    queue.push(embed);
    while (queue.length > maxQueue) queue.shift();
    pump();
  }

  return {
    enabled,

    postEmbed(title, description, color = COLORS.log) {
      enqueue({
        title,
        description,
        color,
        timestamp: new Date().toISOString()
      });
    },

    // Mirror console output into the webhook. Lines are buffered and flushed on
    // an interval so a burst of logs becomes one embed instead of twenty
    // requests. Returns an uninstall function.
    mirrorConsole({ flushMs = 3000, levels = ['log', 'warn', 'error'] } = {}) {
      if (!enabled || restoreConsole) return () => {};

      let buffer = [];

      const flush = () => {
        if (!buffer.length) return;

        const lines = buffer;
        buffer = [];

        // Colour the batch by its most severe entry.
        const level = lines.some((l) => l.level === 'error')
          ? 'error'
          : lines.some((l) => l.level === 'warn') ? 'warn' : 'log';

        const body = lines
          .map((l) => (l.level === 'log' ? l.text : `[${l.level.toUpperCase()}] ${l.text}`))
          .join('\n');

        for (const part of chunk(body, MAX_DESCRIPTION)) {
          enqueue({
            description: '```\n' + part + '\n```',
            color: COLORS[level],
            timestamp: new Date().toISOString()
          });
        }
      };

      const timer = setInterval(flush, flushMs);
      if (timer.unref) timer.unref();

      const originals = {};
      for (const level of levels) {
        originals[level] = console[level].bind(console);
        console[level] = (...args) => {
          originals[level](...args);          // keep stdout/pm2 logs intact

          let text = format(...args);
          if (text.length > MAX_LINE) text = text.slice(0, MAX_LINE) + '... (truncated)';
          buffer.push({ level, text });
          if (buffer.length > 50) flush();    // do not let a burst grow unbounded
        };
      }

      restoreConsole = () => {
        clearInterval(timer);
        for (const level of levels) console[level] = originals[level];
        restoreConsole = null;
        flush();
      };

      return restoreConsole;
    },

    // Drain anything still queued - call before the process exits.
    async flush(timeoutMs = 5000) {
      if (restoreConsole) {
        // Push buffered console lines into the queue before draining it.
        const restore = restoreConsole;
        restore();
      }
      const deadline = Date.now() + timeoutMs;
      pump();
      while ((queue.length || pumping) && Date.now() < deadline) await sleep(100);
    },

    stop() {
      stopped = true;
      if (restoreConsole) restoreConsole();
    }
  };
}
