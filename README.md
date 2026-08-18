# minecraft-afk

A [mineflayer](https://github.com/PrismarineJS/mineflayer) bot that logs into a Minecraft
server and stays there, performing randomised human-like activity so the server's AFK
checks never kick it. Connection events, errors, and console output are mirrored to a
Discord webhook so you can see what the bot is doing without being at the machine.

- [antiafk.js](antiafk.js) — the activity loop: head drift, strafing, jumping, sneaking,
  arm swings, hotbar switches, item use, and cancelled digs.
- [webhook.js](webhook.js) — rate-limited Discord sender with batching, 429 backoff, and a
  circuit breaker.
- [bot.js](bot.js) — entry point: config loading, connection, event handlers, graceful shutdown.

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
| `version` | no | `"1.21.11"` | Protocol version to speak. Use the highest version mineflayer supports that your server accepts — servers running newer builds usually accept it via ViaVersion. |
| `webhookUrl` | no | `""` | Discord webhook. Leave blank or unset to disable notifications entirely. |
| `mirrorLogs` | no | `true` | Also relay every console line to the webhook. Set to `false` for connection events only. |
| `antiAfk` | no | `{}` | Activity loop tuning, below. |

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

### Any OS — pm2

If you would rather not touch OS-level service managers,
[pm2](https://pm2.keymetrics.io/) handles restarts and boot startup on all three platforms:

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
| Bot connects then is immediately kicked | Whitelist, ban, anti-bot plugin, or the account is already logged in elsewhere. The kick reason is posted to the webhook. |
| Repeated disconnect and reconnect churn | The bot does **not** reconnect on its own — it relies on the service manager restarting the process. Make sure `Restart=always` (systemd), `KeepAlive` (launchd), or the restart setting (Task Scheduler) is in place. |
| No webhook messages at all | `webhookUrl` is blank or still contains `YOUR_WEBHOOK_URL`; the sender disables itself in that case. |
| `[webhook] too many failures, pausing` | Discord is unreachable or the webhook was deleted. The bot keeps playing; only notifications stop. |
| Bot gets kicked for being AFK anyway | Lower `minDelay` and `maxDelay`, and make sure `drift` is `true`. Some plugins only count real displacement, so put the bot somewhere it can actually move a block or two rather than in a 1×1 box. |

---

## Notes

- Automating a Minecraft account may violate the rules of the server you are joining. Check
  first, and use this only where AFK bots are allowed.
- The bot exits cleanly on <kbd>Ctrl</kbd>+<kbd>C</kbd> or a shutdown signal, posting an
  offline notice to the webhook before it goes.
