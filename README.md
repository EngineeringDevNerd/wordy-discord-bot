# Wordy

A five-letter word-guessing game for your Discord server, played with slash commands. Three ways to play:

- **Solo**: your own private game. Only you see your board. When you finish, the bot posts your result for everyone. For the daily word that's colored squares only, so nobody gets spoiled. For a random word it shows your actual guesses.
- **Collaborative**: everyone in the channel guesses on one shared board. Collab always uses a random word, so it never gives away the daily word.
- **Vs**: any number of players race on the same word, each on a private board. Fewest guesses wins. If players tie on guesses, the fastest solve wins.

Every game gives you **6 guesses** (5 in hard mode). Run out and you lose.

Two options change the puzzle itself, and work in all three ways to play:

- **Long**: 6-letter words instead of 5.
- **Multi**: find **4 words at once** in **9 guesses** (8 in hard mode). Every guess is played on all four boards. A board stops once its word is found, and you win when all four are found. Combine it with Long for four 6-letter words.

**Pop-up board**: press **Open board** under a game (or type `/wordy open`) and a real Wordy board pops up inside Discord. Type your guess straight into the tiles and press Enter, no `/guess` needed. It works with every game type.

The bot draws your board as a picture with big colored tiles, with the keyboard underneath showing which letters you've used. Letters you've already found in the right spot are outlined in green in your next row as a reminder.

Each game uses either the **daily word** (the same word for everyone that day) or a **random word**. A new daily word starts at midnight Central Time. You can change that, see [Changing the time zone](#changing-the-time-zone).

The bot runs on Cloudflare Workers and stores games in Cloudflare D1. Both are free for a bot this size.

## Commands

| Command | What it does |
| --- | --- |
| `/wordy solo` | Start your own private game |
| `/wordy collab` | Start a shared game for the whole channel (always a random word) |
| `/wordy vs` | Open a vs lobby. Others press **Join**, then the host presses **Start** |
| `/guess word` | Make a guess (5 letters, or 6 in a Long game) |
| `/wordy board` | Show your current board |
| `/wordy open` | Pop up a board you can type guesses straight into (see below) |
| `/wordy end` | Give up your solo game, or end the channel's game (host or moderators only) |
| `/wordy help` | How to play |
| `/stats` | Your daily-word stats and guess distribution. Add `player:` to see someone else's, and `mode:` for Long, Multi or Long Multi |
| `/leaderboard` | This server's top players. Add `by:` to rank by win %, current streak, best streak, or average guesses, and `mode:` for Long, Multi or Long Multi |
| `/stats collab:True`, `/leaderboard collab:True` | Collab-game stats, kept separate from daily stats (see below) |

Add `word:Random` to `/wordy solo` or `/wordy vs` for a random word. Leave it off for the daily word.

Add `long:True` and/or `multi:True` to any start command for Long or Multi.

Add `hard:True` to any start command for **hard mode**: you get one fewer guess, and letters you've found must be used in every later guess (green letters stay in their spot, yellow letters must appear somewhere). In Multi, each guess must use all the hints from at least one board that isn't solved yet, since fitting every board at once is often impossible. Hard-mode scores are marked with a `*`. Hard games played before the 5-guess change kept their 6 guesses.

In a Multi vs game, whoever finds all four words in the fewest guesses wins (fastest breaks ties). If nobody finds all four, whoever found the most words wins.

A few rules worth knowing:

- Each channel can have one shared game (collab or vs) at a time. Solo games don't count toward that.
- Classic, Long, Multi and Long Multi each have their own daily puzzle. You can play each one in solo mode once per day.
- In vs, the clock starts when the host presses **Start**, and nobody can join after that.
- If you're in more than one game in the same channel, `/guess` goes to your vs game first, then your solo game, then the collab game.
- A shared game nobody finishes is cleared out automatically after 24 hours when someone starts a new one.

### The pop-up board

Press **Open board** under a game the bot posts, or type `/wordy open`. A board opens inside Discord, on desktop, mobile, or in the browser.

- Type on your keyboard and press **Enter**, or tap the on-screen keyboard (it's colored green, yellow and gray as you go; in Multi each key shows one corner per board). Words that aren't allowed shake and tell you why.
- It shows your games in that channel, one tab each: your solo game, the channel's collab game, and your vs game. **+ New** starts a solo, collab or vs game (daily or random, with Long, Multi and Hard toggles; collab is always random). A vs game opens a lobby in the chat as usual, and you can press **Join** and **Start** on the board or on the chat message.
- Guesses work exactly like `/guess`, and post in the channel the same way: collab guesses post the board for everyone, solo and vs guesses stay private, and finishing posts the usual result (squares only for the daily word).
- Your solo and vs boards are only ever shown to you. In vs you see the other players' colored squares, never their letters.
- It updates by itself every couple of seconds, so you see teammates' collab guesses and how your vs opponents are doing. A soft chime plays when a teammate or opponent guesses (your own guesses are quiet). The 🔊 button in the top corner mutes it, and the board remembers that on your device.
- Letters you've already found in the right spot show in faded green in the row you're typing, as a reminder. They're only hints: you still type every letter, and you can type over them. In Multi each board shows its own. The **💡 Hints** button turns them off (also remembered on your device).
- You can switch between the board and slash commands whenever you like.

Discord only lets people open a home-made Activity (one that hasn't been through Discord's app review) if they're on the app's team or added as an **App Tester**, and only in servers with fewer than 25 members. Everyone else can keep playing with the slash commands. See [Step 9](#step-9-turn-on-the-pop-up-board).

### Stats and the leaderboard

- Only **daily puzzle** games count, in **solo** or **vs**. Random words and collab games don't.
- Classic, Long, Multi and Long Multi have separate stats and leaderboards. Pick one with `mode:` (Classic is the default). Hard-mode games count together with normal ones.
- If you play the daily word more than once in a day (say solo, then a vs game), only the first one you finished counts.
- A **streak** is wins on back-to-back days. A loss, or a day you don't play, resets it. Your streak stays alive until the end of the day after your last win, so you have all of today to keep it going.
- **Average guesses** counts games you won.
- Win % needs at least 3 daily games, and average guesses at least 3 wins, before you show up on that leaderboard. That way one lucky game can't top it.
- The leaderboard lists everyone who has played the daily word in that server.

### Collab stats

Collab games have their own stats, kept fully separate from the daily ones above.

- `/stats collab:True` shows your collab stats: games played, wins, win %, and average guesses, one line per game type. Add `mode:` to see just one type, or `player:` for someone else.
- `/leaderboard collab:True` ranks this server's collab players by win % or average guesses (`by:`). Add `mode:` and `hard:True` to pick the game type.
- Everyone who made at least one guess in a finished collab game gets the team's result: a win if the board was solved, a loss if it ran out of guesses or was ended early.
- Classic, Long, Multi and Long Multi are tracked separately, and so is hard mode of each.
- Average guesses is the team's total guesses in games won. There are no streaks, since collab is always a random word.
- The same minimums apply: 3 collab games for win %, 3 collab wins for average guesses.

---

## Setup

This takes about 20 minutes the first time. You'll copy a few values between the Discord website, Cloudflare, and your terminal, so keep a notes file open to paste them into.

### What you need

- A **Discord** account, and a server where you can add apps (you own it, or you have "Manage Server").
- A free **Cloudflare** account: sign up at https://dash.cloudflare.com/sign-up
- **Node.js** version 20 or newer: download the LTS version from https://nodejs.org. To check it's installed, open a terminal and run `node -v`.
- **Git**: https://git-scm.com/downloads

"Terminal" means Terminal on a Mac, or PowerShell on Windows.

### Step 1: Download the code

```sh
git clone https://github.com/EngineeringDevNerd/wordle-discord-bot.git
cd wordle-discord-bot
npm install
```

Run every command from here on inside this `wordle-discord-bot` folder.

### Step 2: Create the Discord app

1. Go to https://discord.com/developers/applications and click **New Application**. Name it (for example "Wordy") and create it.
2. You land on **General Information**. Copy these two values into your notes:
   - **Application ID**
   - **Public Key**
3. In the left menu click **Bot**, then **Reset Token**, and copy the token into your notes.
   Treat the token like a password. Anyone who has it can control your bot. Never share it or commit it to GitHub.
4. In the left menu click **Installation**:
   - Under **Installation Contexts**, make sure **Guild Install** is checked.
   - Under **Default Install Settings → Guild Install**, add the scope `applications.commands`.
   - Click **Save Changes**, and copy the **Install Link** into your notes. You'll use it in Step 7.

Leave this browser tab open. You'll come back to it.

### Step 3: Log in to Cloudflare

```sh
npx wrangler login
```

A browser window opens. Click **Allow**. "Wrangler" is Cloudflare's command line tool. It was installed with `npm install`.

### Step 4: Create the database

```sh
npx wrangler d1 create wordle
```

The output includes a line like `"database_id": "1a2b3c4d-..."`. Copy that ID, open the file `wrangler.toml` in this folder, and replace the `database_id` value with it (keep the quotes). Save the file.

Then commit the change, so later `git pull`s don't trip over it: `git commit -am "Use my database"`. The ID isn't a secret. It only works with your Cloudflare account.

If Wrangler asks whether to add the database to your config for you, say **No**. The config already has it, and you just pasted the ID in.

Now create the tables:

```sh
npm run db:migrate
```

Type `y` if it asks to confirm.

### Step 5: Deploy the bot

```sh
npm run deploy
```

When it finishes it prints your bot's web address, something like `https://wordy-discord-bot.your-name.workers.dev`. Copy it into your notes.

Now give the bot its Discord public key (from Step 2):

```sh
npx wrangler secret put DISCORD_PUBLIC_KEY
```

Paste the **Public Key** when it asks, and press Enter.

Optional but recommended: the daily word is picked by code anyone can read on GitHub, so someone could work out tomorrow's word. To stop that, set a secret "salt" that only you know:

```sh
npx wrangler secret put DAILY_SALT
```

Type any random text (it doesn't matter what) and press Enter. If you change it later, the daily words change too.

### Step 6: Connect Discord to the bot

1. Back in the Discord Developer Portal, open **General Information**.
2. Paste your bot's web address from Step 5 into **Interactions Endpoint URL**.
3. Click **Save Changes**.

Discord checks the address right away. If it saves, everything is connected. If you get an error, see Troubleshooting below.

### Step 7: Invite the bot, then add the slash commands

First, open the **Install Link** from Step 2 in your browser, pick your server, and click **Authorize**. Do this before registering commands: Discord refuses to add commands to a server the app isn't in yet (you'd see `Missing Access`).

Next, tell Discord about the commands. Open `package.json` and set `"applicationId"` (under `"config"`) to your **Application ID** from Step 2, then save. It isn't secret, so it's fine to commit. You'll also need your **bot token**, which you should never save in the repo.

For testing, you'll also want your **server ID** so the commands show up instantly. To get it: in Discord, open **User Settings → Advanced**, turn on **Developer Mode**, then right-click your server's icon and click **Copy Server ID**.

On a **Mac or Linux**:

```sh
DISCORD_TOKEN="your-bot-token" DISCORD_GUILD_ID="your-server-id" npm run register
```

On **Windows PowerShell**:

```powershell
$env:DISCORD_TOKEN="your-bot-token"; $env:DISCORD_GUILD_ID="your-server-id"; npm run register
```

You should see `Registered 4 commands to server ...`.

Leaving out `DISCORD_GUILD_ID` registers the commands for every server the bot is in, but they can take up to an hour to show up the first time. Use the server ID while you're testing.

### Step 8: Play

In any channel, type `/wordy solo`. You should see an empty board. Then try `/guess crane`.

### Step 9: Turn on the pop-up board

This is a few one-time settings in the Discord Developer Portal (https://discord.com/developers/applications, then pick your app), plus two secrets for Cloudflare. Run the commands in PowerShell in the `wordle-discord-bot` folder.

1. **Bot permissions.** In **Installation → Default Install Settings → Guild Install**, add the scope `bot` next to `applications.commands`. Under **Permissions**, pick **View Channels**, **Send Messages** and **Attach Files**. Click **Save Changes**, then open the **Install Link** again and authorize it for your server. (The bot needs these to post guesses made on the board.)
2. **Client secret.** On the **OAuth2** page, click **Reset Secret** and copy it. While you're there, under **Redirects**, add `https://127.0.0.1` and save (Discord requires one redirect, even though the board doesn't use it). Then run:
   ```powershell
   npx wrangler secret put DISCORD_CLIENT_SECRET
   ```
   and paste the secret.
3. **Bot token.** On the **Bot** page, click **Reset Token**, copy it, then run:
   ```powershell
   npx wrangler secret put DISCORD_BOT_TOKEN
   ```
   and paste it. This one stays stored in Cloudflare (encrypted, and only the bot can read it). If you reset the token later, run this command again with the new one, or guesses made on the board won't show up in the channel.
4. **Activities.** In the left menu click **Activities → URL Mappings**. Set the **Root Mapping** (prefix `/`) target to your bot's address **without** `https://`, like `wordy-discord-bot.your-name.workers.dev`. Save. Then go to **Activities → Settings**, turn on **Enable Activities**, and save.
5. **Update and deploy.** Run:
   ```powershell
   git pull
   npm install
   npm run deploy
   ```
6. **Commands.** Register the commands again (Step 7's command, with `DISCORD_GUILD_ID`) so `/wordy open` shows up. You can use the same bot token you just stored:
   ```powershell
   $env:DISCORD_TOKEN="your-bot-token"; $env:DISCORD_GUILD_ID="your-server-id"; npm run register
   ```
7. **Testers.** To let a friend open the board, add them under **App Testers** in the Developer Portal (they accept the invite in Discord). Your server needs fewer than 25 members.

Now press **Open board** under a game, or type `/wordy open`. The first time, Discord asks you to authorize Wordy. Click **Authorize**.

---

## Updating the bot

To get the latest version, run these in the `wordle-discord-bot` folder, in this order:

```sh
git pull
npm install
npm run db:migrate
npm run deploy
```

`npm install` picks up any new packages (only needed when an update adds some, but it's harmless). `npm run deploy` also rebuilds the pop-up board. `npm run db:migrate` applies any database changes the new version needs, and does nothing if there aren't any. Run it **before** deploying, because the new code may expect the new database layout. Type `y` if it asks to confirm.

The Cloudflare Worker is called `wordy-discord-bot`. The folder and the database still use the bot's old name (`wordle-discord-bot` and `wordle`). That's on purpose: renaming the database would lose its data. The `name` in `wrangler.toml` must match the Worker's name in Cloudflare, or `npm run deploy` creates a second Worker instead of updating yours.

If the update changed the commands in `scripts/register-commands.mjs`, run the register command from Step 7 again too. The pull request will say when that's needed.

## Changing the time zone

The daily word, the once-a-day limit, and stats streaks all roll over at midnight in one time zone, set in `wrangler.toml`:

```toml
[vars]
DAILY_TIME_ZONE = "America/Chicago"
```

Change it to any name from the [time zone list](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones) (for example `America/New_York` or `Europe/London`), then run `npm run deploy`. Daylight saving time is handled automatically. Since everyone shares one daily word, pick the zone most of your players are in.

On the day you switch, anyone who already played that evening's word may see the same word again the next morning. It only happens once.

## Troubleshooting

**Discord won't save the Interactions Endpoint URL.**
Make sure you ran `npm run deploy` and `npx wrangler secret put DISCORD_PUBLIC_KEY`, and that the public key you pasted is the **Public Key** from General Information (not the bot token or Application ID). Then try saving again.

**The commands don't show up in Discord.**
Run the Step 7 register command again with `DISCORD_GUILD_ID` set. Then fully quit and reopen Discord. Also check that you opened the Install Link and authorized the bot in that server.

**"The application did not respond."**
Watch the bot's live logs while you try the command again:

```sh
npx wrangler tail
```

A message about a missing table or column (like `no such column: hard`) means the database hasn't been updated. Run `npm run db:migrate`.

**`Discord said no (403)` with `Missing Access` when registering commands.**
The bot isn't in that server yet. Open the Install Link, authorize it for the server, then register again.

**`Discord said no (401)` when registering commands.**
The bot token is wrong, or you reset it after copying it. Reset it again in the **Bot** page and use the new one.

**The board says "Open Wordy's board from Discord".**
You opened the bot's address in a normal browser. The board only works inside Discord.

**The board shows "Discord sign-in failed" or "isn't set up yet".**
Check Step 9's client secret and the `https://127.0.0.1` redirect.

**Guesses on the board don't show up in the channel.**
The bot token secret is missing or was reset (Step 9.3), or the bot lacks Send Messages / Attach Files in that channel (Step 9.1). `npx wrangler tail` shows which.

**"Open board" does nothing or shows an error.**
Activities aren't turned on, the URL mapping is wrong (Step 9.4), or the person isn't on the app's team or an App Tester.

**`/wordy open` is missing.**
Run `git pull`, `npm run deploy`, then register the commands again with `DISCORD_GUILD_ID` set (Step 9.5 and 9.6), and fully restart Discord.

## How it works

Discord sends each slash command to your Worker's web address as an HTTP request. The Worker checks Discord's signature on every request, so nobody else can fake commands. Then it reads and updates the game in D1 and replies. Nothing runs between commands, which is why it fits in Cloudflare's free plan.

```
src/
  index.ts      Receives requests from Discord and the pop-up board, and checks signatures
  activity.ts   The pop-up board's server side: sign-in, what the board shows, guesses
  handlers.ts   What each command and button does
  game.ts       Scoring, the daily word, text boards, vs ranking
  image.ts      Draws the board, keyboard, and stats chart as pictures
  glyphs.ts     Pre-drawn letter shapes for the picture (generated)
  db.ts         Database reads and writes
  discord.ts    Small helpers for Discord's API
  words.ts      Answer list and allowed guesses (5 letters)
  words6.ts     Answer list and allowed guesses for Long games (6 letters)
  respond.ts    Makes sure Discord always gets an answer within 3 seconds
  stats.ts      Player stats, streaks, and leaderboard ranking
scripts/
  register-commands.mjs   Registers the slash commands with Discord
  make-glyphs.py          Redraws the letter shapes in glyphs.ts (only if you want a different font)
activity/
  main.ts       The pop-up board itself (built into public/app.js)
public/         The pop-up board's page
migrations/     Database tables, plus one numbered file per later change (npm run db:migrate)
```

## Developing locally

```sh
npm test            # run the tests
npm run typecheck   # check types
```

To run the bot on your own computer, create a file called `.dev.vars` containing `DISCORD_PUBLIC_KEY=your-public-key`, then run `npm run db:migrate:local` once and `npm run dev`. Discord can't reach your computer directly, so you'd need a tunnel such as `npx cloudflared tunnel --url http://localhost:8787` and point the Interactions Endpoint URL at it while you test. Most of the time it's simpler to just deploy.

To try the pop-up board in a normal browser, add `DEV_LOGIN=1` to `.dev.vars` (never set it on Cloudflare), run `npm run dev`, and open `http://localhost:8787/?user=alice`.

## Credits

The lists of allowed guesses (5 and 6 letters) come from the MIT-licensed [word-list](https://github.com/sindresorhus/word-list) package by Sindre Sorhus.
