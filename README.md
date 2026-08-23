# minecraft-afk

A [mineflayer](https://github.com/PrismarineJS/mineflayer) bot that logs into a Minecraft
server and stays there, performing randomised human-like activity so the server's AFK
checks never kick it. It reconnects on its own when the server restarts, and connection
events, errors, and console output are mirrored to a Discord webhook so you can see what
the bot is doing without being at the machine.

- [antiafk.js](antiafk.js) — the activity loop: head drift, strafing, jumping, sneaking,
  arm swings, hotbar switches, item use, and cancelled digs.
- [webhook.js](webhook.js) — rate-limited Discord sender with batching, 429 backoff, and a
  circuit breaker.
- [bot.js](bot.js) — entry point: config loading, connection, auto-reconnect with backoff,
  event handlers, graceful shutdown.

---

## Requirements

- **Node.js 22 or newer** (mineflayer requires it) — <https://nodejs.org>
- A **Minecraft: Java Edition** account (Microsoft login)
- Optional: a **Discord webhook URL** for notifications

Check your version with:

```
node -v
```

---

## Setup — Windows

Open **PowerShell** and run:

```powershell
git clone https://github.com/YOUR_USER/minecraft-afk.git
cd minecraft-afk
npm install
Copy-Item config.example.json config.json
notepad config.json
```

Fill in the config (see [Configuration](#configuration) below), save, then start the bot:

```powershell
node bot.js
```

On the **first run** you will be asked to authenticate — see
[First run: Microsoft login](#first-run-microsoft-login).

## Setup — macOS / Linux

Open a terminal and run:

```bash
git clone https://github.com/YOUR_USER/minecraft-afk.git
cd minecraft-afk
npm install
cp config.example.json config.json
nano config.json    # or: vim config.json
```

Fill in the config, save, then start the bot:

```bash
node bot.js
```

If `node -v` reports anything below 22, install a newer Node first:

```bash
# macOS (Homebrew)
brew install node

# Debian / Ubuntu
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
```

---

## Setup — Android (Termux)

The bot runs well on a spare Android phone. Nothing here needs compiling — every dependency
is pure JavaScript, so there is no clang, python, or node-gyp involved.

Install both apps **from [F-Droid](https://f-droid.org/)**, not the Play Store — the Play
Store builds are unmaintained and the boot addon must be signed with the same key as Termux:

- [Termux](https://f-droid.org/packages/com.termux/)
- [Termux:Boot](https://f-droid.org/packages/com.termux.boot/) (only if you want it to start
  on its own; see [Running at startup](#android--magisk-serviced-rooted))

Then, in Termux:

```bash
pkg update && pkg upgrade
pkg install nodejs git
node -v                     # must be 22 or newer

git clone https://github.com/YOUR_USER/minecraft-afk.git
cd minecraft-afk
npm install --omit=dev --no-audit --no-fund
cp config.example.json config.json
nano config.json
```

`npm install` takes a while and wants roughly **1 GB of free space** during extraction —
`node_modules` ends up around 446 MB, almost all of it `minecraft-data`. This is download and
unpack time, not build time.

Then complete the Microsoft login interactively, exactly as on desktop:

```bash
node bot.js
```

See [First run: Microsoft login](#first-run-microsoft-login). Do this **before** setting up any
kind of autostart — a background launch has no console to print the device code to, so it will
just hang. Tokens cache to `~/.minecraft/nmp-cache` inside Termux and are not shared with your
desktop machine, so the phone needs its own login.

---

## Configuration

Copy `config.example.json` to `config.json` and edit it. `config.json` is gitignored — it
holds your account and webhook secrets, so it never gets committed.

```json
{
  "host": "mc.example.com",
  "port": 25565,
  "username": "you@example.com",
  "auth": "microsoft",
  "version": "1.21.11",
  "webhookUrl": "https://discord.com/api/webhooks/YOUR_WEBHOOK_URL",
  "mirrorLogs": true,
  "antiAfk": {
    "minDelay": 20000,
    "maxDelay": 40000,
    "drift": true,
    "only": null
  }
}
```

| Field | Required | Default | Description |
| --- | --- | --- | --- |
| `host` | yes | — | Server address. |
| `username` | yes | — | The **email address** of your Microsoft account, not your gamertag. |
| `port` | no | `25565` | Server port. |
| `auth` | no | `"microsoft"` | Auth method. Leave as `microsoft` for modern accounts. |
| `version` | no | `"1.21.11"` | Protocol version to speak. Servers running newer builds accept older clients via ViaVersion, but the newest version mineflayer supports is not always the one that translates most cleanly — see [Picking a version](#picking-a-version). |
| `webhookUrl` | no | `""` | Discord webhook. Leave blank or unset to disable notifications entirely. |
| `mirrorLogs` | no | `true` | Also relay every console line to the webhook. Set to `false` for connection events only. |
| `antiAfk` | no | `{}` | Activity loop tuning, below. |
| `reconnect` | no | `{}` | Auto-reconnect tuning, below. |

### `antiAfk` options

| Field | Default | Description |
| --- | --- | --- |
| `minDelay` / `maxDelay` | `20000` / `40000` | Milliseconds between action bursts, randomised in this range. Keep well below your server's idle threshold, which is often around five minutes. |
| `drift` | `true` | Constant slow head movement between bursts. Defeats rotation-only AFK checks on its own. |
| `only` | `null` | Restrict the action list, e.g. `["look", "shuffle", "jump"]`. `null` means use all of them. |

Available actions: `look`, `shuffle`, `jump`, `sneak`, `swing`, `hotbar`, `useItem`, `punch`.

> **Note on `punch`:** it starts breaking the block under the bot and cancels before the
> block breaks. On soft blocks such as grass or snow the block can still pop. Stand the bot
> on something solid, or leave `punch` out of `only`.

### Picking a version

mineflayer can only speak protocol versions it ships support for. When the server runs
something newer, a translation layer such as **ViaVersion** sits in between and rewrites
your packets on the way through — and that translation is where things go wrong.

Every serverbound packet ID shifts between protocol revisions. Minecraft 26.1 (protocol
775), for example, added three new serverbound packets, which renumbered everything after
them: `arm_animation` moved from `0x3c` to `0x3f`, `block_dig` from `0x28` to `0x29`, and so
on. If the translation gets a single ID wrong, the server reads one packet's bytes as a
different packet type and the connection dies.

**Newest is not safest.** The version mineflayer supports *most recently* is the one
ViaVersion has had the least time to get right. An older, widely-deployed protocol usually
translates far more reliably. Known-good spellings, newest first:

| Config value | Protocol | Notes |
| --- | --- | --- |
| `"1.21.11"` | 774 | The newest mineflayer supports. Closest to current servers, least ViaVersion mileage. |
| `"1.21.1"` | 767 | Long-established and heavily used. Same protocol as `"1.21"`, and the spelling mineflayer actually lists as tested. |
| `"1.20.6"` | 766 | Older still, if 767 also misbehaves. |

If the server accepts your client at all, dropping to an older protocol costs you nothing —
the bot only sends movement, rotation, and simple interaction packets, all of which have
existed unchanged for many versions.

To find out what your server actually runs, ping it:

```
node -e "require('minecraft-protocol').ping({host:'YOUR_SERVER',port:25565},(e,r)=>console.log(r.version))"
```

### `reconnect` options

When the connection drops — a server restart, a network blip, a kick — the bot waits and
reconnects by itself, with an exponential backoff so a long outage does not mean a retry
every few seconds for an hour. The delay resets as soon as it successfully rejoins.

| Field | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | Set to `false` to go back to the old behaviour: exit on disconnect and let the service manager restart the process. |
| `initialDelayMs` | `5000` | Wait before the first retry. Floored at 1000 so a typo cannot turn the retry loop into a hammer. |
| `maxDelayMs` | `300000` | Ceiling for the backoff — five minutes by default. |
| `factor` | `2` | Delay multiplier per consecutive failure: 5s, 10s, 20s, 40s, and so on up to the ceiling. |
| `jitter` | `0.25` | Randomise each delay by ± this fraction, so retries do not land on a fixed beat. |
| `maxAttempts` | `0` | Give up after this many consecutive failures and exit with status 1, so a service manager can take over. `0` means keep trying forever. |

To keep Discord readable during an outage, only the **first** failure of a run posts an
embed; the retries after it are console-only (still mirrored if `mirrorLogs` is on). Getting
back in posts an **AFK Bot Reconnected** embed, so a restart shows up as two messages rather
than dozens.

### Getting a Discord webhook URL

In Discord: **Server Settings → Integrations → Webhooks → New Webhook**, pick a channel,
then **Copy Webhook URL**. Paste it into `webhookUrl`.

---

## First run: Microsoft login

The first time the bot connects it prints a Microsoft device-code prompt to the console — a
URL and a short code. Open the URL in a browser, enter the code, and sign in with the
Minecraft account. This happens once; the token is cached and refreshed automatically
afterwards.

The cache lives in your Minecraft folder:

| OS | Path |
| --- | --- |
| Windows | `%APPDATA%\.minecraft\nmp-cache` |
| macOS | `~/Library/Application Support/minecraft/nmp-cache` |
| Linux | `~/.minecraft/nmp-cache` |

**Run `node bot.js` manually once and complete the login before setting up auto-start.** A
background service has no console for you to read the code from, so it will simply hang if
the account has never been authenticated on that machine.

If you ever need to re-authenticate — after a password change or a revoked session — delete
the `nmp-cache` folder and run the bot from a terminal again.

---

## Running at startup

Pick the section for your OS. Each one assumes the bot lives at the path you cloned it to;
substitute your own path everywhere it appears.

### Windows — Task Scheduler (recommended)

Task Scheduler can run the bot at boot even when nobody is logged in, and restart it if it
dies.

1. Press <kbd>Win</kbd>+<kbd>R</kbd>, run `taskschd.msc`.
2. **Create Task…** — not *Create Basic Task*.
3. **General** tab:
   - Name: `Minecraft AFK Bot`
   - Select **Run whether user is logged on or not**
   - Configure for: your Windows version
4. **Triggers** tab → **New…** → Begin the task: **At startup** → OK.
   Use **At log on** instead if you would rather it wait for your desktop session.
5. **Actions** tab → **New…**:
   - Action: **Start a program**
   - Program/script: `C:\Program Files\nodejs\node.exe`
     (confirm the real path with `(Get-Command node).Source` in PowerShell)
   - Add arguments: `bot.js`
   - Start in: `C:\Users\YOU\Projects\minecraft-afk`
6. **Settings** tab:
   - Tick **If the task fails, restart every:** `1 minute`, up to `3` times
   - Untick **Stop the task if it runs longer than:** — this bot is meant to run forever
7. **OK**, then enter your Windows password when prompted.

Start it immediately without rebooting: right-click the task → **Run**. To stop it:
right-click → **End**. To remove it: right-click → **Delete**.

<details>
<summary>Simpler alternative: Startup folder</summary>

Runs only when you log in, shows a console window, and will not restart on crash.

Press <kbd>Win</kbd>+<kbd>R</kbd>, run `shell:startup`, and create a `.bat` file in the
folder that opens:

```bat
@echo off
cd /d "C:\Users\YOU\Projects\minecraft-afk"
node bot.js
```

</details>

### macOS — launchd

Create `~/Library/LaunchAgents/com.user.minecraft-afk.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.user.minecraft-afk</string>

    <key>ProgramArguments</key>
    <array>
        <string>/opt/homebrew/bin/node</string>
        <string>bot.js</string>
    </array>

    <key>WorkingDirectory</key>
    <string>/Users/YOU/Projects/minecraft-afk</string>

    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>

    <key>StandardOutPath</key>
    <string>/Users/YOU/Projects/minecraft-afk/bot.log</string>
    <key>StandardErrorPath</key>
    <string>/Users/YOU/Projects/minecraft-afk/bot.err.log</string>
</dict>
</plist>
```

Confirm your Node path with `which node` — it is `/opt/homebrew/bin/node` on Apple Silicon
Homebrew and `/usr/local/bin/node` on Intel. Then load it:

```bash
launchctl load -w ~/Library/LaunchAgents/com.user.minecraft-afk.plist
```

Useful commands:

```bash
launchctl list | grep minecraft-afk                                      # is it running?
launchctl unload -w ~/Library/LaunchAgents/com.user.minecraft-afk.plist  # stop and disable
tail -f ~/Projects/minecraft-afk/bot.log                                 # watch output
```

The agent starts at login. For it to keep running afterwards the Mac must stay awake —
disable sleep in **System Settings → Displays → Advanced**, or wrap the launch in
`caffeinate`.

### Linux — systemd user service

Create `~/.config/systemd/user/minecraft-afk.service`:

```ini
[Unit]
Description=Minecraft AFK Bot
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/home/YOU/minecraft-afk
ExecStart=/usr/bin/node bot.js
Restart=always
RestartSec=30

[Install]
WantedBy=default.target
```

Confirm your Node path with `which node`. Then enable and start it:

```bash
systemctl --user daemon-reload
systemctl --user enable --now minecraft-afk

# Keep it running after you log out, and start it at boot without logging in:
sudo loginctl enable-linger $USER
```

Useful commands:

```bash
systemctl --user status minecraft-afk     # state plus the last few log lines
journalctl --user -u minecraft-afk -f     # follow the logs
systemctl --user restart minecraft-afk
systemctl --user disable --now minecraft-afk
```

### Android — Magisk service.d (rooted)

**Termux:Boot alone does not work on Android 12 and newer.** It receives `BOOT_COMPLETED`
and finds your script, but running it means starting `TermuxService`, a *foreground* service —
and the platform blocks background foreground-service starts. The receiver is then frozen by
the cached-app freezer with the work still pending, which is why the bot appears to "start
when you open Termux": tapping the icon puts the UID in the `TOP` state and the queued start
finally goes through. No battery or autostart setting fixes this. You can confirm it on your
own device with `su -c 'logcat -b all -d' | grep -i com.termux` after a reboot.

`am` is also unusable from a root shell on many Magisk setups — every call returns
`Failure calling service activity: Failed transaction`, because the process runs in
`u:r:magisk:s0` and ActivityManager rejects binder calls from that context. So driving Termux
from a boot script is out too.

The way through is to skip the Android app layer entirely: have Magisk start `node` directly,
as Termux's UID.

**1. Create the runner** at `~/run-afk.sh`. Substitute your own clone path on the `cd` line:

```bash
cat > ~/run-afk.sh <<'EOF'
#!/data/data/com.termux/files/usr/bin/sh
export HOME=/data/data/com.termux/files/home
export PREFIX=/data/data/com.termux/files/usr
export PATH=$PREFIX/bin:$PATH
export TMPDIR=$PREFIX/tmp
pgrep -f "node bot.js" >/dev/null 2>&1 && exit 0
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock 2>/dev/null
echo "started $(date)" >> $HOME/boot-marker.log
cd $HOME/minecraft-afk || exit 1
while true; do
  node bot.js >> $HOME/minecraft-afk.log 2>&1
  echo "--- exited $? at $(date), restarting in 30s ---" >> $HOME/minecraft-afk.log
  sleep 30
done
EOF

chmod +x ~/run-afk.sh
```

The environment is set explicitly because this runs outside a login shell — `TMPDIR` in
particular, since Android has no `/tmp`. The `pgrep` guard stops a second bot from connecting
alongside a running one; two clients on the same account get kicked with *"You are already
connected to this proxy!"*. The `while` loop is the outer safety net: the bot's own reconnect
handles the server going away, but it deliberately exits when `reconnect.maxAttempts` is
reached, and a hard crash exits too.

**2. Find your UID and groups.** In Termux:

```bash
id
```

```
uid=10289(u0_a289) gid=10289(u0_a289) groups=10289(u0_a289),1079(ext_obb_rw),3003(inet),9997(everybody),20289(u0_a289_cache),50289(all_a289)
```

Yours will differ. Note the UID and **every** number in `groups=`.

> **This step is not optional.** `su <uid>` grants the UID but drops supplementary groups, and
> on Android network access comes from membership in **gid 3003 (`inet`)** — that is what the
> `INTERNET` permission actually grants. Without it every socket fails, and the symptom is
> misleading: the bot reports `Failed to obtain profile data ... does the account own
> minecraft?` alongside `[webhook] send failed`. The account is fine; the HTTP request never
> left the device.

**3. Create the Magisk boot script.** Substitute your UID and one `-G` per group number:

```bash
cat > ~/mc-magisk.sh <<'EOF'
#!/system/bin/sh
until [ "$(getprop sys.boot_completed)" = "1" ] && [ -r /data/data/com.termux/files/home/run-afk.sh ]; do
  sleep 5
done
sleep 20
echo minecraft-afk > /sys/power/wake_lock 2>/dev/null
su 10289 -g 10289 -G 1079 -G 3003 -G 9997 -G 20289 -G 50289 -c '/data/data/com.termux/files/usr/bin/sh /data/data/com.termux/files/home/run-afk.sh' &
EOF

su -c 'cp /data/data/com.termux/files/home/mc-magisk.sh /data/adb/service.d/minecraft-afk.sh && chmod 755 /data/adb/service.d/minecraft-afk.sh && ls -l /data/adb/service.d/'
```

The `until` loop matters: `service.d` runs before the user unlocks, and on a
file-based-encryption device `/data/data/com.termux` does not exist yet at that point, so
firing immediately would silently do nothing.

`/sys/power/wake_lock` is a kernel partial wakelock — the root equivalent of
`termux-wake-lock`, which needs the Termux app and so is unavailable here. It stops the CPU
suspending and dropping the socket. It holds the CPU awake continuously, so keep the phone on
a charger. Release it by hand with:

```bash
su -c 'echo minecraft-afk > /sys/power/wake_unlock'
```

**4. Test the whole chain without rebooting:**

```bash
pkill -f "node bot.js"
su -c 'sh /data/adb/service.d/minecraft-afk.sh'
tail -f ~/minecraft-afk.log
```

Roughly 20 seconds of silence, then `Connecting to ...` and anti-AFK lines every 20–40s.
<kbd>Ctrl</kbd>+<kbd>C</kbd> stops the tail, not the bot.

**5. Verify across a reboot.** Kill the bot, reboot, unlock the phone but do not open Termux,
wait two minutes, then:

```bash
cat ~/boot-marker.log
uptime
```

The newest `started` line should be within about a minute of boot.

Since the process is forked from init rather than from an app, ActivityManager never manages
it — the cached-app freezer and the phantom-process killer, the two things that break every
other approach, do not apply. Running as Termux's own UID rather than root keeps the token
cache and log files correctly owned, so later interactive runs still work.

Day-to-day:

```bash
tail -f ~/minecraft-afk.log     # follow
pkill -f "node bot.js"          # restart (the loop respawns it in 30s)
pkill -f run-afk.sh; pkill -f "node bot.js"    # stop until next boot
```

### Any OS — pm2

If you would rather not touch OS-level service managers,
[pm2](https://pm2.keymetrics.io/) handles restarts and boot startup on Windows, macOS, and
Linux (not Android — see the section above):

```bash
npm install -g pm2
pm2 start bot.js --name minecraft-afk
pm2 save
pm2 startup      # prints a command to run; on Windows use pm2-windows-startup instead
```

```bash
pm2 logs minecraft-afk
pm2 restart minecraft-afk
pm2 delete minecraft-afk
```

---

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `Missing config.json` | Copy `config.example.json` to `config.json` and fill it in. |
| Service starts but nothing happens and no Discord messages arrive | The account was never authenticated on this machine. Stop the service, run `node bot.js` in a terminal, complete the device-code login, then start the service again. |
| `Unsupported protocol version` | `version` does not match what the server accepts. Try the server's actual version, or the highest one mineflayer supports if the server runs ViaVersion. |
| Kicked with `DecoderException` / `IndexOutOfBoundsException: readerIndex(...) exceeds writerIndex(...)` | **Version mismatch.** The server failed to decode a packet the bot sent, because ViaVersion mistranslated it between your protocol and the server's. The bot joins fine and then dies seconds or minutes later, whenever the offending packet is first sent. Fix by changing `version` — usually *downwards*, not up. See [Picking a version](#picking-a-version). |
| Joins, then repeatedly kicks and reconnects | Same cause as the row above. Auto-reconnect will keep it alive but it will churn; change `version` rather than living with it. |
| Bot connects then is immediately kicked | Whitelist, ban, anti-bot plugin, or the account is already logged in elsewhere. The kick reason is posted to the webhook. |
| Repeated disconnect and reconnect churn | The bot retries on its own with a growing backoff, so short outages sort themselves out. If it churns for a long time, check the kick reason — a whitelist or ban will never resolve by retrying. |
| Bot exits instead of reconnecting | Either `reconnect.enabled` is `false`, or `reconnect.maxAttempts` was reached. It exits with status 1 in both cases so a service manager can restart it. |
| No webhook messages at all | `webhookUrl` is blank or still contains `YOUR_WEBHOOK_URL`; the sender disables itself in that case. |
| `[webhook] too many failures, pausing` | Discord is unreachable or the webhook was deleted. The bot keeps playing; only notifications stop. |
| Bot gets kicked for being AFK anyway | Lower `minDelay` and `maxDelay`, and make sure `drift` is `true`. Some plugins only count real displacement, so put the bot somewhere it can actually move a block or two rather than in a 1×1 box. |
| **Android:** `Failed to obtain profile data ... does the account own minecraft?`, together with `[webhook] send failed` | The process has no network. `su <uid>` drops supplementary groups, and Android grants socket access through **gid 3003 (`inet`)**. Add one `-G` per group from `id` to the `su` line — see [Android — Magisk service.d](#android--magisk-serviced-rooted). |
| **Android:** bot only starts when you open the Termux app | Termux:Boot cannot start a foreground service from the background on Android 12+. Use the Magisk `service.d` route instead. |
| **Android:** `am` returns `Failure calling service activity: Failed transaction` | Expected from a Magisk root shell — ActivityManager rejects binder calls from `u:r:magisk:s0`. Do not drive Termux through `am`; launch `node` directly. |
| **Android:** bot dies silently after ~20 minutes | Phantom-process killer. Only affects app-spawned children, so the `service.d` route avoids it; if you launched from a Termux session instead, run `su -c 'settings put global settings_enable_monitor_phantom_procs false'`. |
| **Android:** `Hangup` and `exited 129` in the log | SIGHUP — the bot was started in the foreground and its terminal went away. Start it via the runner script rather than directly. |

---

## Notes

- Automating a Minecraft account may violate the rules of the server you are joining. Check
  first, and use this only where AFK bots are allowed.
- The bot exits cleanly on <kbd>Ctrl</kbd>+<kbd>C</kbd> or a shutdown signal, posting an
  offline notice to the webhook before it goes. A pending reconnect is cancelled rather than
  fired, so stopping the bot always stops it.
- A service manager is still worth setting up. Auto-reconnect handles the server going away;
  it cannot handle the process itself dying or the machine rebooting.
