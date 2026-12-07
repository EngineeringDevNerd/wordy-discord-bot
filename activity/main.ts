// The pop-up typing board (a Discord Activity). Built into public/app.js by
// `npm run build`. It signs the player in through Discord, then shows their
// games in this channel. Type on your keyboard (or tap the on-screen one) and
// press Enter: every guess goes to the same server code as /guess, so the
// rules are identical.

import { DiscordSDK } from "@discord/embedded-app-sdk";

type Mark = "correct" | "present" | "absent";

interface RowView {
  word: string;
  by?: string;
  marks: Mark[];
}

interface BoardView {
  rows: RowView[];
  solved: boolean;
}

interface OpponentView {
  id: string;
  status: "playing" | "won" | "lost";
  guessCount: number;
  wordsSolved: number;
  marks: Mark[][];
}

interface GameView {
  id: string;
  mode: "solo" | "collab" | "vs";
  status: "lobby" | "active" | "finished";
  source: "daily" | "random";
  day: string;
  hard: boolean;
  long: boolean;
  multi: boolean;
  length: number;
  maxGuesses: number;
  boards: BoardView[];
  guesses: string[];
  result: "playing" | "won" | "lost";
  answers: string[] | null;
  canGuess: boolean;
  joined: boolean;
  players: string[];
  opponents: OpponentView[];
  hostId: string;
  startedAt: number | null;
}

interface State {
  me: { id: string; name: string };
  now: number;
  games: GameView[];
  names: Record<string, string>;
}

interface ActionResult {
  message: string;
  posted: boolean;
  state: State;
}

// ---------- Talking to the server ----------

const params = new URLSearchParams(location.search);
const inDiscord = params.has("frame_id");
// Inside Discord, requests to our own server go through Discord's proxy.
const API = inDiscord ? "/.proxy/api" : "/api";
let session = "";
let guildId = "";
let channelId = "";

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-session": session },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

async function signIn(): Promise<void> {
  const config = await api<{ clientId: string; dev: boolean }>("/config");
  if (!inDiscord) {
    // Local testing only (the server refuses this unless DEV_LOGIN is on).
    if (!config.dev) throw new Error("Open Wordy's board from Discord: press “Open board” under a game, or use /wordy open.");
    const id = params.get("user") ?? "dev";
    const res = await api<{ session: string }>("/dev-session", { id, name: params.get("name") ?? id });
    session = res.session;
    guildId = params.get("guild") ?? "guild";
    channelId = params.get("channel") ?? "chan";
    return;
  }
  const sdk = new DiscordSDK(config.clientId);
  await sdk.ready();
  if (!sdk.guildId || !sdk.channelId) throw new Error("Open the board from a channel in a server.");
  guildId = sdk.guildId;
  channelId = sdk.channelId;
  const { code } = await sdk.commands.authorize({ client_id: config.clientId, response_type: "code", state: "", prompt: "none", scope: ["identify"] });
  const res = await api<{ access_token: string; session: string }>("/token", { code });
  session = res.session;
  await sdk.commands.authenticate({ access_token: res.access_token });
}

// ---------- Screen state ----------

let state: State | null = null;
/** Which tab is showing: a game id, or "start". */
let view = "";
/** What you've typed so far, per game. */
const typed: Record<string, string> = {};
/** How many guesses each game had last time we drew it, to animate new rows. */
const seenGuesses: Record<string, number> = {};
let busy = false;
let shakeNext = false;
let giveUpArmed = false;
const startOpts = { long: false, multi: false, hard: false };
let startMode: "solo" | "collab" | "vs" = "solo";

const $ = (sel: string) => document.querySelector(sel) as HTMLElement;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const nameOf = (id: string) => (id === state?.me.id ? "You" : (state?.names[id] ?? "Player"));

/** Discord formatting doesn't mean anything here, so tidy a bot message into plain text. */
function plain(text: string): string {
  return text
    .replace(/\*\*/g, "")
    .replace(/\|\|/g, "")
    .replace(/\\\*/g, "*")
    .replace(/^-# .*$/gm, "")
    .replace(/<@!?(\d+)>/g, (_, id) => nameOf(id))
    .replace(/`/g, "")
    .trim();
}

function toast(text: string, ms = 2600): void {
  const el = $("#toast");
  el.textContent = plain(text);
  if (!el.textContent) return;
  el.classList.add("show");
  clearTimeout((toast as unknown as { t?: number }).t);
  (toast as unknown as { t?: number }).t = window.setTimeout(() => el.classList.remove("show"), ms);
}

/** Games worth a tab. A vs game you're not in only shows while it's still a lobby you could join. */
function visibleGames(s: State): GameView[] {
  return s.games.filter((g) => g.mode !== "vs" || g.joined || g.status === "lobby");
}

function current(): GameView | null {
  return state ? (visibleGames(state).find((g) => g.id === view) ?? null) : null;
}

/** Same order as /guess: your vs game, then solo, then collab. Then lobbies, then recently finished games. */
function defaultView(s: State): string {
  const games = visibleGames(s);
  const order = { vs: 0, solo: 1, collab: 2 } as const;
  const playable = games.filter((g) => g.canGuess).sort((a, b) => order[a.mode] - order[b.mode]);
  return (playable[0] ?? games.find((g) => g.status === "lobby") ?? games[0])?.id ?? "start";
}

// ---------- Drawing ----------

function title(g: GameView): string {
  const mode = { solo: "Solo", collab: "Collab", vs: "Vs" }[g.mode];
  const words = g.multi ? "words" : "word";
  const date = new Date(`${g.day}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const source = g.source === "daily" ? `Daily ${words} · ${date}` : `Random ${words}`;
  const extras = [g.long && "Long", g.multi && "Multi", g.hard && "Hard"].filter(Boolean);
  return [mode, source, ...extras].join(" · ");
}

function subtitle(g: GameView): string {
  if (g.status === "lobby") return "";
  const left = g.maxGuesses - g.guesses.length;
  const found = g.multi ? ` · ${g.boards.filter((b) => b.solved).length}/4 words found` : "";
  if (g.canGuess) {
    const who = g.mode === "collab" ? "Everyone here shares this board. " : g.mode === "vs" ? "Your guesses are private. " : "";
    return `${who}${left} ${left === 1 ? "guess" : "guesses"} left${found}`;
  }
  if (g.result === "playing") return "This game is over.";
  return g.mode === "vs" && g.status === "active" ? "You're done. Waiting on the other players." : "";
}

function tabLabel(g: GameView): string {
  const base = { solo: "Solo", collab: "Collab", vs: "Vs" }[g.mode];
  const extra = g.multi ? " Multi" : g.long ? " Long" : "";
  const flag = g.status === "lobby" ? " (lobby)" : !g.canGuess ? (g.result === "won" ? " ✓" : g.result === "lost" ? " ✗" : "") : "";
  return `${base}${extra}${flag}`;
}

/**
 * Tile size that fits the boards, the keyboard and the header on screen.
 * Multi boards sit in one row, or 2 by 2 when that gives bigger tiles (phones).
 * Returns true for the 2 by 2 layout.
 */
function sizeTiles(g: GameView, withSide: boolean): boolean {
  const gap = 5;
  const labels = g.mode === "collab" && !g.multi ? 130 : 0;
  const availW = window.innerWidth - 24 - (withSide ? 180 : 0) - labels;
  const availH = window.innerHeight - 40 - 52 - (g.canGuess ? 190 : 120) - 10;
  const fit = (across: number, down: number) => {
    const cols = across * g.length;
    const rows = down * g.maxGuesses;
    const fromW = (availW - (cols - across) * gap - (across - 1) * gap * 3) / cols;
    const fromH = (availH - (rows - down) * gap - (down - 1) * gap * 3) / rows;
    return Math.min(fromW, fromH);
  };
  const n = g.boards.length;
  const grid = n === 4 && fit(2, 2) > fit(4, 1);
  const tile = Math.max(10, Math.min(62, Math.floor(grid ? fit(2, 2) : fit(n, 1))));
  document.documentElement.style.setProperty("--tile", `${tile}px`);
  document.documentElement.style.setProperty("--gap", `${tile < 32 ? 3 : 5}px`);
  return grid;
}

function boardHtml(g: GameView, b: BoardView, animateRow: number | null, shake: boolean): string {
  const input = (typed[g.id] ?? "").padEnd(g.length);
  const rows: string[] = [];
  for (let i = 0; i < g.maxGuesses; i++) {
    const r = b.rows[i];
    let cells = "";
    let cls = "r";
    let by = "";
    if (r) {
      cells = r.word
        .split("")
        .map((ch, c) => {
          const anim = i === animateRow ? ` flip" style="animation-delay:${c * 0.12}s` : "";
          return `<div class="t ${r.marks[c]}${anim}">${esc(ch)}</div>`;
        })
        .join("");
      if (r.by && g.mode === "collab" && !g.multi) by = `<span class="by">${esc(nameOf(r.by))}</span>`;
    } else if (i === b.rows.length && !b.solved && g.canGuess) {
      // Letters already found in the right spot show faintly as a reminder. Type over them as usual.
      const greens = showHints ? knownGreens(b, g.length) : [];
      cells = input
        .split("")
        .map((ch, c) =>
          ch.trim()
            ? `<div class="t f">${esc(ch)}</div>`
            : greens[c]
              ? `<div class="t hint">${esc(greens[c]!)}</div>`
              : `<div class="t"></div>`,
        )
        .join("");
      if (shake) cls += " shake";
    } else {
      cells = `<div class="t"></div>`.repeat(g.length);
    }
    rows.push(`<div class="${cls}">${cells}${by}</div>`);
  }
  return `<div class="board${b.solved && g.multi ? " solved" : ""}">${rows.join("")}</div>`;
}

/** For each spot, the letter already found there (green), if any. */
function knownGreens(b: BoardView, length: number): (string | null)[] {
  const out: (string | null)[] = Array(length).fill(null);
  for (const r of b.rows) r.marks.forEach((m, c) => m === "correct" && (out[c] = r.word[c]));
  return out;
}

const RANK: Record<Mark, number> = { absent: 0, present: 1, correct: 2 };

/** Best result per letter on one board (green beats yellow beats gray). */
function letterStates(b: BoardView): Record<string, Mark> {
  const best: Record<string, Mark> = {};
  for (const r of b.rows) {
    r.word.split("").forEach((ch, i) => {
      if (!best[ch] || RANK[r.marks[i]] > RANK[best[ch]]) best[ch] = r.marks[i];
    });
  }
  return best;
}

function keyboardHtml(g: GameView): string {
  const states = g.boards.map(letterStates);
  const key = (ch: string) => {
    if (!g.multi) return `<button class="k ${states[0][ch] ?? ""}" data-key="${ch}"><span class="l">${ch}</span></button>`;
    // Multi: one corner per board, like the picture the bot posts.
    const quads = g.boards.map((b, i) => `<span class="${b.solved ? "done" : (states[i][ch] ?? "")}"></span>`).join("");
    return `<button class="k" data-key="${ch}"><span class="q">${quads}</span><span class="l">${ch}</span></button>`;
  };
  const rows = ["qwertyuiop", "asdfghjkl", "zxcvbnm"].map((r) => r.split("").map(key).join(""));
  rows[2] = `<button class="k wide" data-key="enter">Enter</button>${rows[2]}<button class="k wide" data-key="back">⌫</button>`;
  return rows.map((r) => `<div class="kr">${r}</div>`).join("");
}

function opponentsHtml(g: GameView): string {
  if (g.mode !== "vs" || g.status === "lobby" || !g.opponents.length) return "";
  return g.opponents
    .map((o) => {
      const status =
        o.status === "won" ? `Solved in ${o.guessCount}` : o.status === "lost" ? "Out of guesses" : `${o.guessCount} ${o.guessCount === 1 ? "guess" : "guesses"}`;
      const words = g.multi ? ` · ${o.wordsSolved}/4 words` : "";
      let mini = "";
      if (!g.multi) {
        const cells: string[] = [];
        for (let i = 0; i < g.maxGuesses; i++) {
          for (let c = 0; c < g.length; c++) cells.push(`<div class="m ${o.marks[i]?.[c] ?? ""}"></div>`);
        }
        mini = `<div class="mini" style="grid-template-columns:repeat(${g.length},11px)">${cells.join("")}</div>`;
      }
      return `<div class="opp"><div class="n">${esc(nameOf(o.id))}</div><div class="s">${status}${words}</div>${mini}</div>`;
    })
    .join("");
}

function resultHtml(g: GameView): string {
  let text = "";
  if (g.result === "won") text = g.multi ? `🎉 All 4 words in ${g.guesses.length}!` : `🎉 Got it in ${g.guesses.length}!`;
  else if (g.result === "lost") text = g.multi ? `Out of guesses · ${g.boards.filter((b) => b.solved).length}/4 words` : "Out of guesses";
  else text = "Game over";
  const answers = g.answers ? `<div class="answers">${g.answers.length > 1 ? "The words were" : "The word was"} <b>${g.answers.map((a) => esc(a.toUpperCase())).join(", ")}</b></div>` : "";
  return `<div class="card" style="align-items:center"><div class="result">${text}</div>${answers}<div class="btns" style="width:100%"><button class="b primary" data-go="start">New game</button></div></div>`;
}

function lobbyHtml(g: GameView): string {
  const players = g.players.map((p) => esc(nameOf(p))).join(", ");
  const host = g.hostId === state?.me.id;
  let you: string;
  let btns = "";
  if (!g.joined) {
    you = "Join to play. Everyone plays the same word on their own private board.";
    btns = `<button class="b primary" data-lobby="join">Join</button>`;
  } else if (host) {
    you = g.players.length < 2 ? "Waiting for at least one more player to join." : "Start when everyone's in. Nobody can join after that.";
    btns = `<button class="b primary" data-lobby="start"${g.players.length < 2 ? " disabled" : ""}>Start</button>`;
  } else {
    you = "You're in. Waiting for the host to start.";
  }
  return `<div class="card"><h2>Vs lobby</h2><p>Players (${g.players.length}): ${players}</p><p>${you}</p>${btns ? `<div class="btns">${btns}</div>` : ""}<p style="font-size:13px">The Join and Start buttons in the chat work too.</p></div>`;
}

const START_INFO = {
  solo: "Only you can see your board. Finishing posts your result in the channel (squares only for the daily word).",
  collab: "Everyone in the channel shares one board, and every guess is posted in the chat. Always a random word.",
  vs: "Opens a lobby in the chat. Everyone plays the same word on their own private board. Fewest guesses wins, fastest breaks ties.",
} as const;

function startHtml(): string {
  const tg = (k: keyof typeof startOpts, label: string) => `<button class="tg${startOpts[k] ? " on" : ""}" data-toggle="${k}">${label}</button>`;
  const mode = (m: typeof startMode, label: string) => `<button class="tab${startMode === m ? " on" : ""}" data-mode="${m}">${label}</button>`;
  const go =
    startMode === "collab"
      ? `<button class="b primary" data-start="random">Start collab game</button>`
      : `<button class="b primary" data-start="daily">Daily word</button><button class="b" data-start="random">Random word</button>`;
  const busyShared = state?.games.some((g) => g.mode !== "solo" && g.status !== "finished");
  const note =
    startMode !== "solo" && busyShared
      ? `<p style="font-size:13px">There's already a collab or vs game in this channel. Finish it first, or the host can end it with <b>/wordy end</b>.</p>`
      : "";
  return `<div class="card">
    <div class="toggles">${mode("solo", "Solo")}${mode("collab", "Collab")}${mode("vs", "Vs")}</div>
    <p>${START_INFO[startMode]}</p>
    <div class="toggles">${tg("long", "Long (6 letters)")}${tg("multi", "Multi (4 words)")}${tg("hard", "Hard")}</div>
    <div class="btns">${go}</div>${note}
  </div>`;
}

function render(): void {
  if (!state) return;
  const games = visibleGames(state);
  if (view !== "start" && !games.some((g) => g.id === view)) view = defaultView(state);
  const g = current();

  const tabs = games
    .map((x) => `<button class="tab${x.id === view ? " on" : ""}" data-view="${x.id}">${esc(tabLabel(x))}</button>`)
    .concat(`<button class="tab${view === "start" ? " on" : ""}" data-view="start">+ New</button>`)
    .concat(`<button class="tab hints${showHints ? " on" : ""}" data-hints="1" title="Show letters you've found in the row you're typing">💡 Hints</button>`)
    .concat(`<button class="tab sound" data-sound="1" title="${muted ? "Sound off" : "Sound on"}">${muted ? "🔇" : "🔊"}</button>`)
    .join("");

  if (!g) {
    $("#app").innerHTML = `<div id="tabs">${tabs}</div><div id="middle">${startHtml()}</div>`;
    return;
  }

  const giveUp = g.mode === "solo" && g.canGuess ? ` <button class="b small" data-giveup="1">${giveUpArmed ? "Tap again to give up" : "Give up"}</button>` : "";
  const head = `<div id="head"><div id="title">${esc(title(g))}</div><div id="sub">${esc(subtitle(g))}${giveUp}</div></div>`;

  if (g.status === "lobby") {
    $("#app").innerHTML = `<div id="tabs">${tabs}</div>${head}<div id="middle">${lobbyHtml(g)}</div>`;
    return;
  }

  const side = opponentsHtml(g);
  const grid = sizeTiles(g, !!side);
  const before = seenGuesses[g.id];
  const animate = before !== undefined && g.guesses.length > before;
  seenGuesses[g.id] = g.guesses.length;
  const boards = g.boards
    .map((b) => {
      // Animate the newest row on boards that took the new guess.
      const row = animate && b.rows.length > 0 && b.rows[b.rows.length - 1].word === g.guesses[g.guesses.length - 1] ? b.rows.length - 1 : null;
      return boardHtml(g, b, row, shakeNext);
    })
    .join("");
  shakeNext = false;
  const bottom = g.canGuess ? `<div id="kb">${keyboardHtml(g)}</div>` : `<div id="kb">${resultHtml(g)}</div>`;
  $("#app").innerHTML =
    `<div id="tabs">${tabs}</div>${head}` +
    `<div id="middle"><div id="boards"${grid ? ' class="grid"' : ""}>${boards}</div>${side ? `<div id="side">${side}</div>` : ""}</div>${bottom}`;
}

// ---------- Typing and guessing ----------

function press(key: string): void {
  const g = current();
  if (!g || !g.canGuess || busy) return;
  const now = typed[g.id] ?? "";
  if (key === "enter") return void submit(g);
  if (key === "back") typed[g.id] = now.slice(0, -1);
  else if (/^[a-z]$/.test(key) && now.length < g.length) typed[g.id] = now + key;
  else return;
  render();
}

async function submit(g: GameView): Promise<void> {
  const word = typed[g.id] ?? "";
  if (word.length < g.length) {
    shakeNext = true;
    render();
    return toast("Not enough letters");
  }
  busy = true;
  try {
    const res = await api<ActionResult>("/action", { action: "guess", game: g.id, word, guild: guildId, channel: channelId });
    state = res.state;
    const after = state.games.find((x) => x.id === g.id);
    const went = !!after && after.guesses.length > g.guesses.length && after.guesses.includes(word);
    if (went) {
      typed[g.id] = "";
      // A finished game, or a found word in Multi, gets the bot's own message.
      const first = res.message.split("\n")[0];
      if (after && (!after.canGuess || first.startsWith("✅"))) setTimeout(() => toast(first, 4000), 700);
    } else {
      shakeNext = true;
      toast(res.message.split("\n")[0] || "That didn't go in. Try again.");
    }
  } catch (err) {
    toast((err as Error).message);
  } finally {
    busy = false;
    render();
  }
}

async function startGame(source: "daily" | "random"): Promise<void> {
  if (busy || !state) return;
  busy = true;
  const before = new Set(state.games.map((g) => g.id));
  try {
    const res = await api<ActionResult>("/action", { action: startMode, source, ...startOpts, guild: guildId, channel: channelId });
    state = res.state;
    const fresh = state.games.find((g) => g.mode === startMode && !before.has(g.id));
    if (fresh) view = fresh.id;
    else toast(res.message.split("\n")[0]);
  } catch (err) {
    toast((err as Error).message);
  } finally {
    busy = false;
    render();
  }
}

async function lobbyAction(g: GameView, action: "join" | "start"): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const res = await api<ActionResult>("/action", { action, game: g.id, guild: guildId, channel: channelId });
    state = res.state;
    toast(res.message);
  } catch (err) {
    toast((err as Error).message);
  } finally {
    busy = false;
    render();
  }
}

async function giveUp(g: GameView): Promise<void> {
  if (!giveUpArmed) {
    giveUpArmed = true;
    render();
    setTimeout(() => {
      giveUpArmed = false;
      render();
    }, 3000);
    return;
  }
  giveUpArmed = false;
  busy = true;
  try {
    const res = await api<ActionResult>("/action", { action: "giveup", game: g.id, guild: guildId, channel: channelId });
    state = res.state;
    toast(res.message, 4000);
  } catch (err) {
    toast((err as Error).message);
  } finally {
    busy = false;
    render();
  }
}

// Any tap or key press lets the board make sounds from then on.
document.addEventListener("pointerdown", unlockAudio, true);
document.addEventListener("keydown", unlockAudio, true);

document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === "enter") press("enter");
  else if (k === "backspace") press("back");
  else if (/^[a-z]$/.test(k)) press(k);
  else return;
  e.preventDefault();
});

document.addEventListener("click", (e) => {
  const el = (e.target as HTMLElement).closest("[data-key],[data-view],[data-go],[data-toggle],[data-mode],[data-start],[data-lobby],[data-giveup],[data-sound],[data-hints]") as HTMLElement | null;
  if (!el) return;
  const d = el.dataset;
  if (d.sound) toggleMute();
  else if (d.hints) toggleHints();
  else if (d.key) press(d.key);
  else if (d.view || d.go) {
    view = (d.view ?? d.go)!;
    giveUpArmed = false;
    render();
  } else if (d.toggle) {
    const k = d.toggle as keyof typeof startOpts;
    startOpts[k] = !startOpts[k];
    render();
  } else if (d.mode) {
    startMode = d.mode as typeof startMode;
    render();
  } else if (d.start) void startGame(d.start as "daily" | "random");
  else if (d.lobby) {
    const g = current();
    if (g) void lobbyAction(g, d.lobby as "join" | "start");
  }
  else if (d.giveup) {
    const g = current();
    if (g) void giveUp(g);
  }
  // Keep typing going to the page after tapping a button.
  (document.activeElement as HTMLElement | null)?.blur?.();
});

// ---------- Sound ----------
// A short chime when someone else guesses: a teammate in collab, or another
// player in vs. Your own guesses stay quiet. Made in the browser, no audio files.

let muted = false;
let showHints = true;
try {
  muted = localStorage.getItem("wordy-muted") === "1";
  showHints = localStorage.getItem("wordy-hints") !== "0";
} catch {
  // Storage can be blocked; then the choice lasts until the board closes.
}
let audio: AudioContext | null = null;

/** Browsers only allow sound after you've clicked or typed, so set it up then. */
function unlockAudio(): void {
  if (!audio) {
    try {
      audio = new AudioContext();
    } catch {
      return;
    }
  }
  if (audio.state === "suspended") void audio.resume();
}

function chime(): void {
  if (muted || !audio || audio.state !== "running") return;
  const t = audio.currentTime;
  // Two soft bell notes.
  [660, 880].forEach((freq, i) => {
    const osc = audio!.createOscillator();
    const gain = audio!.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    const start = t + i * 0.12;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.18, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
    osc.connect(gain).connect(audio!.destination);
    osc.start(start);
    osc.stop(start + 0.4);
  });
}

function toggleHints(): void {
  showHints = !showHints;
  try {
    localStorage.setItem("wordy-hints", showHints ? "1" : "0");
  } catch {
    // Storage can be blocked; then the choice lasts until the board closes.
  }
  render();
}

function toggleMute(): void {
  muted = !muted;
  try {
    localStorage.setItem("wordy-muted", muted ? "1" : "0");
  } catch {
    // See above.
  }
  if (!muted) chime();
  render();
}

/** Guesses made by other people in each game: the team's guesses in collab, everyone else's in vs. */
function othersGuesses(s: State): Record<string, number> {
  const out: Record<string, number> = {};
  for (const g of s.games) {
    if (g.mode === "collab") out[g.id] = g.guesses.length;
    else if (g.mode === "vs") out[g.id] = g.opponents.reduce((n, o) => n + o.guessCount, 0);
  }
  return out;
}

/** True if someone else guessed since the last state we had. */
function someoneGuessed(before: State | null, after: State): boolean {
  if (!before) return false;
  const was = othersGuesses(before);
  const now = othersGuesses(after);
  return Object.keys(now).some((id) => id in was && now[id] > was[id]);
}

// ---------- Live updates ----------

async function refresh(): Promise<void> {
  if (busy) return;
  try {
    const next = await api<State>(`/state?guild=${encodeURIComponent(guildId)}&channel=${encodeURIComponent(channelId)}`);
    if (busy) return;
    if (someoneGuessed(state, next)) chime();
    state = next;
    render();
  } catch (err) {
    console.warn("Refresh failed", err);
  }
}

window.addEventListener("resize", render);

async function main(): Promise<void> {
  try {
    await signIn();
    state = await api<State>(`/state?guild=${encodeURIComponent(guildId)}&channel=${encodeURIComponent(channelId)}`);
    view = defaultView(state);
    // Don't animate rows that were already there when the board opened.
    for (const g of state.games) seenGuesses[g.id] = g.guesses.length;
    render();
    setInterval(() => {
      if (!document.hidden) void refresh();
    }, 2000);
  } catch (err) {
    $("#app").innerHTML = `<div id="loading">${esc((err as Error).message)}</div>`;
  }
}

void main();
