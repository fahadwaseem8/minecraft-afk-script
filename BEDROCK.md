# Dual-client AFK: one Microsoft account, Java + Bedrock through Geyser

> **Status: design doc.** Nothing here is implemented — the code is untouched. This is the
> worked-out approach for adding a Bedrock client alongside the existing Java one, kept for
> whenever it gets built.

## Context

Today [bot.js](bot.js) logs a single Java account into the server with mineflayer and runs
[antiafk.js](antiafk.js) against it. The goal is a second player online at the same time,
driven by the *same* Microsoft account's Bedrock entitlement, connecting through the
server's Geyser proxy — with Discord telling you which of the two did what, so you can see
at a glance that both are alive.

**Yes, this is possible**, but not with mineflayer. mineflayer speaks the Java protocol
only; Bedrock is a different protocol over RakNet/UDP. The Bedrock side needs
[`bedrock-protocol`](https://github.com/PrismarineJS/bedrock-protocol) (same PrismarineJS
family, same `prismarine-auth` for login), and it is a raw packet library — there is no
`bot.look()` / `setControlState()`, so the anti-AFK actions must be re-implemented as
packets.

Confirmed during research:

- The server runs Geyser: **`bedrock.peacefulvanilla.club:19132`** (UDP), advertised on
  their site. Java stays on `mc.peacefulvanilla.club:25565` (TCP).
- `bedrock-protocol` 3.58.2 supports Bedrock up to 1.26.40, so it is current enough.
- Your accounts are **not** Floodgate-linked, so the Bedrock login arrives as a distinct
  player (Floodgate prefixes it, typically `.YourGamertag`). This is the case where two
  simultaneous sessions work — a linked pair shares one identity and the server would
  refuse the second login.
- Java and Bedrock are separate entitlements with separate token types, so one Microsoft
  account can hold both sessions concurrently. Each needs its own device-code login once.

**One thing you should know before we build this.** The server's rules page says: *"Avoiding
AFK detection or laggy farm detection by any means is not permitted."* Alt accounts
themselves are explicitly allowed, but AFK-detection avoidance is named as a violation, and
a second client doubles the exposure. That is your call and your account — flagging it once,
then the plan proceeds as asked.

Starting point is the current committed tree (earlier multi-account edits were discarded, so
`bot.js` is back to its single-account form).

---

## Config shape

One config, one `antiAfk` block of shared defaults, a required `java` object and an optional
`bedrock` object. Either object may carry its own `username` and its own `antiAfk` overrides,
so the same login or two different logins both work.

```json
{
  "host": "mc.peacefulvanilla.club",
  "port": 25565,
  "version": "1.21.11",
  "webhookUrl": "https://discord.com/api/webhooks/...",
  "mirrorLogs": true,
  "antiAfk": { "minDelay": 20000, "maxDelay": 40000, "drift": true, "only": null },

  "java": {
    "username": "you@example.com",
    "label": "Java"
  },

  "bedrock": {
    "enabled": true,
    "host": "bedrock.peacefulvanilla.club",
    "port": 19132,
    "username": "you@example.com",
    "label": "Bedrock",
    "antiAfk": { "minDelay": 28000, "maxDelay": 55000 }
  }
}
```

Resolution rules:

- `java` is required. `bedrock` absent, or `enabled: false`, means Java-only — identical
  behaviour to today.
- `bedrock.host` / `bedrock.port` default to the top-level `host` and `19132`. They need to
  be separately settable because Geyser usually listens on a different hostname and always a
  different transport.
- Per-client `antiAfk` is merged over the shared block. **Give the two different delay
  ranges.** Two players making identical moves at the same instant is a louder signal than
  either alone; the randomisation only helps if they never line up.
- Backwards compatibility: a top-level `username` with no `java` object is read as
  `java.username`, so an existing `config.json` keeps working.

---

## File layout

| File | Change |
| --- | --- |
| [antiafk.js](antiafk.js) | Keep the scheduler, drop the mineflayer calls out of it |
| `afk-java.js` | **New.** The eight existing action functions, moved verbatim |
| `afk-bedrock.js` | **New.** Bedrock packet equivalents |
| `client-java.js` | **New.** The current mineflayer session logic lifted out of `bot.js` |
| `client-bedrock.js` | **New.** `bedrock-protocol` session + input loop |
| [bot.js](bot.js) | Config loading, webhook, starts one or both clients, shared shutdown |
| [webhook.js](webhook.js) | Unchanged |
| `package.json` | Add `bedrock-protocol` |
| [README.md](README.md), `config.example.json` | Document the new shape |

### Splitting `antiafk.js`

The scheduler in [antiafk.js:128-190](antiafk.js#L128-L190) — the delay loop, the `busy`
lock, the "avoid the last two actions" logic, the drift timer, `log`, and the stop function —
is protocol-agnostic already. Only the action bodies and `drift`/`release` touch mineflayer.

So `startAntiAfk(driver, opts)` takes a driver instead of a bot:

```js
// driver = { actions: { look, shuffle, jump, ... }, drift(), release() }
```

and each client module builds its own driver, closing over its connection:

- `afk-java.js` → `createJavaDriver(bot)`. The eight functions from
  [antiafk.js:29-118](antiafk.js#L29-L118) move across **unchanged** — the Java behaviour
  must not shift, this is purely a move. `drift()` is the body of the existing interval
  callback; `release()` is the `setControlState(..., false)` sweep from the stop function.
- `afk-bedrock.js` → `createBedrockDriver(session)`.

`opts` (`minDelay`, `maxDelay`, `drift`, `only`, `log`) and the `only` filter keep working
for both, so the Bedrock action list stays configurable from `config.json`.

---

## The Bedrock client

This is the substantial part. `client-bedrock.js` owns a small mutable `session` object —
`{ client, runtimeEntityId, position, yaw, pitch, headYaw, tick, moveVector, inputFlags }` —
that both the input loop and the action driver read and write.

**Connect.**

```js
bedrock.createClient({
  host, port, username,
  offline: false,
  profilesFolder: '.minecraft-cache/bedrock/<sanitised-username>',
  onMsaCode: (data) => { /* log + post the code and URL to Discord */ },
  conLog: null,          // library chatter goes through our own logger instead
  version                // optional pin; auto-detected from the server ping otherwise
})
```

`profilesFolder` **must** be separate from the Java one. Same email, two different token
types — sharing a folder is how one of them silently stops refreshing later. Use
`.minecraft-cache/java/<user>` and `.minecraft-cache/bedrock/<user>` and add
`.minecraft-cache/` to [.gitignore](.gitignore) (an entry already exists for it).

Surfacing `onMsaCode` to Discord matters here: the whole point is running headless, and
without it the first Bedrock login hangs on a prompt nobody is watching.

**Spawn.** Listen for `spawn`, and capture from the `start_game` packet:
`runtime_entity_id`, `player_position`, `rotation`, and
`player_movement_settings.movement_type`.

**The input loop — the piece that makes everything else work.** Modern Bedrock is
server-authoritative: the client sends `player_auth_input` every tick and the *server* runs
the physics. Geyser translates those into real Java movement packets for the backend server.
Without this loop nothing else registers, so it runs at 20 Hz (50 ms) from spawn until close.

`packet_player_auth_input` has ~20 fields, so one helper fills the defaults and the actions
only override what they need:

```
pitch, yaw, head_yaw, position, move_vector, tick (increment every send),
input_data (array of flag names), input_mode, play_mode, interaction_model,
interact_rotation, delta, analogue_move_vector, camera_orientation, raw_move_vector,
and the *_presence booleans (transaction, item_stack_request, block_action,
vehicle_rotation, predicted_vehicle) — all false unless an action sets one
```

Because the server owns physics, **do not simulate movement**. Track position from what the
server tells us: handle `correct_player_move_prediction` and `move_player` (teleport mode)
and write the corrected position back into `session.position`. Sending a position we invented
is what gets a client kicked for flying.

**Action mapping** (full parity, as chosen):

| Action | Bedrock implementation |
| --- | --- |
| `look` / `drift` | Change `yaw` / `pitch` / `head_yaw` on the session; the input loop carries them |
| `shuffle` | `move_vector` to a direction for N ticks + `input_data: ['up']` / `['down']` / `['left']` / `['right']`; read the corrected position back to detect a wall, mirroring the retry in [antiafk.js:47-59](antiafk.js#L47-L59) |
| `jump` | `input_data: ['jumping', 'start_jumping']` for a tick |
| `sneak` | `input_data: ['start_sneaking', 'sneak_down']`, then `['stop_sneaking']` |
| `swing` | `animate` packet, `action_id: 'swing_arm'`, `runtime_entity_id` |
| `hotbar` | `mob_equipment`, `selected_slot` + `slot`, `window_id: 'inventory'`, empty item |
| `punch` | `player_auth_input` with `block_action_presence: true` and `block_action: [{ action: 'start_break', position, face: 1 }]` on the block below, then `abort_break` a moment later. Same "cancel before it breaks" contract as the Java version, so the same soft-block caveat applies — stand on something solid |
| `useItem` | `inventory_transaction` → `TransactionUseItem` with `action_type: 'click_air'`, `trigger_type: 'player_input'`, `hotbar_slot`. Keep the Java guard from [antiafk.js:99-104](antiafk.js#L99-L104): skip entirely when holding an item, so it can never eat, shoot, or place |

`punch` and `useItem` are the two with real side effects and the fiddliest encoding. If
either misbehaves on first contact with the server, `"only"` in the Bedrock `antiAfk` block
drops it without touching code.

**Events.** `kick`, `close`, `error` map to the same embeds the Java side posts, tagged with
the Bedrock label.

---

## Naming in Discord

Each client gets a prefixed logger and embed helper:

```
[9:14:02 pm] [Java] anti-afk: punch
[9:14:20 pm] [Bedrock] anti-afk: hotbar
```

The label starts from `label` in config (or the part of the email before `@`) and upgrades to
the real in-game name once known — `bot.username` for Java, the Xbox gamertag for Bedrock.
Embed titles become `AFK Bot Online — <name>`, `Kicked from Server — <name>`, and so on.
`mirrorConsole` in [webhook.js](webhook.js) already relays every console line, so prefixing
the logger is all that is needed; one process means one rate-limited queue rather than two
fighting for Discord's budget.

Startup is staggered — Java first, then Bedrock a few seconds later — so two connections do
not arrive from one IP in the same instant, and so the two device-code prompts do not
interleave on first run.

Shutdown quits both clients, posts an offline embed per client, then flushes the webhook
once.

---

## Risks and fallbacks

1. **`raknet-native` is a native module.** `bedrock-protocol` pulls it and its install step
   runs a build check; on Windows without Visual Studio build tools this can fail. Fallback
   is documented and needs no toolchain: pass `raknetBackend: 'jsp-raknet'` (pure JS, already
   a dependency). Worth exposing as a config field so it can be switched without editing code.
2. **Node version.** You are on Node 20; [README.md](README.md) states mineflayer wants 22+.
   Java works today regardless, but if either library misbehaves this is the first thing to
   rule out.
3. **Bedrock protocol version drift.** Geyser accepts a narrow band of client versions. If
   auto-detection picks something `bedrock-protocol` cannot speak, the connection fails at
   handshake — pin `bedrock.version` as the escape hatch.
4. **Linking.** Confirmed not linked. If that ever changes (running `/linkaccount`), the two
   sessions collapse into one identity and the second login gets refused.

---

## Verification

1. **Regression first.** Run `node bot.js` with `bedrock` omitted. Behaviour must be
   identical to today — same single Java bot, same embeds. This proves the `antiafk.js` split
   moved the Java actions without changing them.
2. **Offline smoke test.** Point `host` at `127.0.0.1` with a dead port and `auth: "offline"`,
   confirm both clients start, stagger correctly, and route their errors under their own
   labels without taking the process down.
3. **Java login,** then check the Discord embed is tagged.
4. **Bedrock login.** First run in a terminal — complete the device code. Confirm the
   `spawn` event fires and the input loop starts.
5. **Both online.** `/list` on the server should show two players (the Bedrock one prefixed).
   Watch Discord for interleaved `[Java]` / `[Bedrock]` action lines with different timings.
6. **Leave it running** through at least one AFK-check interval and confirm neither is kicked.

---

## Out of scope

- Auto-reconnect. Neither client reconnects on its own today; it relies on the service
  manager restarting the process, and that stays true.
- More than two clients, or multiple Java accounts.
