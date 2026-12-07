// The server side of the pop-up typing board (a Discord Activity).
//
// The board app is a small web page in public/ that Discord shows inside the
// chat. It talks to these /api/ endpoints. Guesses and new games go through
// the very same code as the slash commands, so the rules can't drift apart:
// each action is turned into the matching command, and whatever the command
// would have posted publicly is posted in the channel by the bot.
//
// Privacy: the board only ever gets the letters of your own solo and vs
// boards, plus the channel's collab board (which is posted publicly anyway).
// Other vs players show up as colored squares only, and answers are only sent
// once your board is finished, just like /guess.

import { boardGuesses, isSolved, scoreGuess, wordLength, type Mark } from "./game";
import { Store, TEAM, answersOf, variantOf, type Board, type Game } from "./db";
import { EPHEMERAL, ResponseType, editChannelMessage, postToChannel, type FileUpload, type Interaction } from "./discord";
import { handleCommand, handleComponent, openBoardRow, type Ctx } from "./handlers";

export interface ActivityEnv {
  DB: D1Database;
  /** The app's Application ID (also its OAuth2 client ID), from wrangler.toml. */
  DISCORD_APPLICATION_ID?: string;
  /** Secret: OAuth2 client secret, from the Developer Portal's OAuth2 page. */
  DISCORD_CLIENT_SECRET?: string;
  /** Secret: the bot token, so guesses made in the app can be posted in the channel. */
  DISCORD_BOT_TOKEN?: string;
  /** Only for local testing: "1" allows signing in without Discord. Never set this on Cloudflare. */
  DEV_LOGIN?: string;
  DAILY_TIME_ZONE?: string;
  DAILY_SALT?: string;
}

/** Keep finished games on screen for this long, so players see how they ended. */
const RECENT_MS = 30 * 60_000;
const SESSION_MS = 12 * 3600_000;

export interface SessionUser {
  id: string;
  name: string;
}

// ---------- Sessions ----------
// After Discord signs the player in, we hand the page a small signed ticket
// saying who they are, so we don't have to ask Discord on every request.

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data))));
}

export async function makeSession(secret: string, user: SessionUser, now: number): Promise<string> {
  const body = b64url(new TextEncoder().encode(JSON.stringify({ ...user, exp: now + SESSION_MS })));
  return `${body}.${await hmac(secret, body)}`;
}

export async function readSession(secret: string, token: string | null, now: number): Promise<SessionUser | null> {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig || (await hmac(secret, body)) !== sig) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(fromB64url(body))) as SessionUser & { exp: number };
    if (typeof data.id !== "string" || data.exp < now) return null;
    return { id: data.id, name: data.name };
  } catch {
    return null;
  }
}

// ---------- What the page shows ----------

export interface RowView {
  word: string;
  /** Who guessed it (collab only). */
  by?: string;
  marks: Mark[];
}

export interface BoardView {
  rows: RowView[];
  solved: boolean;
}

export interface OpponentView {
  id: string;
  status: Board["status"];
  guessCount: number;
  wordsSolved: number;
  /** Colors only, no letters. First board only for Multi. */
  marks: Mark[][];
}

export interface GameView {
  id: string;
  mode: Game["mode"];
  status: Game["status"];
  source: Game["word_source"];
  day: string;
  hard: boolean;
  long: boolean;
  multi: boolean;
  length: number;
  maxGuesses: number;
  /** One per word: 1, or 4 for Multi. */
  boards: BoardView[];
  /** Every guess so far, in order. */
  guesses: string[];
  /** Your (or your team's) result. */
  result: Board["status"];
  /** Only once you're done. */
  answers: string[] | null;
  /** True if you can guess right now. */
  canGuess: boolean;
  /** Vs: are you in it? (You might be watching a lobby or someone else's game.) */
  joined: boolean;
  players: string[];
  opponents: OpponentView[];
  hostId: string;
  startedAt: number | null;
}

function boardsFor(game: Game, b: Board | null): BoardView[] {
  const guesses = b?.guesses ?? [];
  return answersOf(game).map((answer) => ({
    solved: isSolved(guesses, answer),
    rows: boardGuesses(guesses, answer).map((g) => ({
      word: g.word,
      by: game.mode === "collab" ? g.by : undefined,
      marks: scoreGuess(g.word, answer),
    })),
  }));
}

export function gameView(game: Game, boards: Board[], userId: string): GameView {
  const mine = boards.find((b) => b.user_id === (game.mode === "collab" ? TEAM : userId)) ?? null;
  const answers = answersOf(game);
  const result = mine?.status ?? "playing";
  const done = game.status === "finished" || (!!mine && result !== "playing");
  const opponents =
    game.mode === "vs"
      ? boards
          .filter((b) => b.user_id !== userId)
          .map((b) => ({
            id: b.user_id,
            status: b.status,
            guessCount: b.guesses.length,
            wordsSolved: answers.filter((a) => isSolved(b.guesses, a)).length,
            marks: boardGuesses(b.guesses, answers[0]).map((g) => scoreGuess(g.word, answers[0])),
          }))
      : [];
  return {
    id: game.id,
    mode: game.mode,
    status: game.status,
    source: game.word_source,
    day: game.day,
    hard: !!game.hard,
    long: !!game.long,
    multi: !!game.multi,
    length: wordLength(variantOf(game)),
    maxGuesses: game.max_guesses,
    boards: boardsFor(game, mine),
    guesses: (mine?.guesses ?? []).map((g) => g.word),
    result,
    answers: done && mine ? answers : null,
    canGuess: game.status === "active" && !!mine && result === "playing",
    joined: !!mine,
    players: game.mode === "vs" ? boards.map((b) => b.user_id) : [],
    opponents,
    hostId: game.host_id,
    startedAt: game.started_at,
  };
}

export async function boardState(store: Store, user: SessionUser, channelId: string, now: number, names?: (ids: string[]) => Promise<Record<string, string>>) {
  const games = await store.boardGames(channelId, user.id, now - RECENT_MS);
  const views: GameView[] = [];
  for (const g of games) {
    const boards = await store.listBoards(g.id);
    const view = gameView(g, boards, user.id);
    // A finished vs game you weren't in has nothing for you to see.
    if (g.mode === "vs" && g.status === "finished" && !view.joined) continue;
    views.push(view);
  }
  const ids = new Set<string>();
  for (const v of views) {
    v.players.forEach((p) => ids.add(p));
    v.boards.forEach((b) => b.rows.forEach((r) => r.by && ids.add(r.by)));
  }
  ids.delete(user.id);
  return { me: user, now, games: views, names: names && ids.size ? await names([...ids]) : {} };
}

// ---------- Names ----------
// Games only store user ids. Look names up with the bot token, and remember
// them for a while (per Worker instance) so polling doesn't keep asking.

const nameCache = new Map<string, { name: string; at: number }>();

export async function lookUpNames(botToken: string | undefined, ids: string[], now: number): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const id of ids.slice(0, 12)) {
    const hit = nameCache.get(id);
    if (hit && now - hit.at < 3600_000) {
      out[id] = hit.name;
      continue;
    }
    if (!botToken) continue;
    try {
      const res = await fetch(`https://discord.com/api/v10/users/${id}`, { headers: { authorization: `Bot ${botToken}` } });
      if (!res.ok) continue;
      const u = (await res.json()) as { username: string; global_name?: string | null };
      const name = u.global_name || u.username;
      nameCache.set(id, { name, at: now });
      out[id] = name;
    } catch {
      // Names are nice to have. The page falls back to "Player".
    }
  }
  return out;
}

// ---------- Actions ----------

interface StartOptions {
  long?: boolean;
  multi?: boolean;
  hard?: boolean;
}

export type Action =
  | { action: "guess"; game: string; word: string }
  | ({ action: "solo" | "vs"; source: "daily" | "random" } & StartOptions)
  | ({ action: "collab" } & StartOptions)
  | { action: "join" | "start"; game: string }
  | { action: "giveup"; game: string };

/** A slash command, or (with `button`) a button press. */
type Command = { name: string; sub?: string; values: Record<string, string | boolean>; button?: string };

/** The slash command an action stands for. */
export function commandFor(a: Action): Command | null {
  switch (a.action) {
    case "guess":
      return { name: "guess", values: { word: String(a.word ?? ""), game: String(a.game ?? "") } };
    case "solo":
    case "vs":
      return {
        name: "wordy",
        sub: a.action,
        values: { word: a.source === "random" ? "random" : "daily", long: !!a.long, multi: !!a.multi, hard: !!a.hard },
      };
    case "collab":
      return { name: "wordy", sub: "collab", values: { long: !!a.long, multi: !!a.multi, hard: !!a.hard } };
    case "join":
      return { name: "", values: {}, button: `vs_join:${String(a.game ?? "")}` };
    case "start":
      return { name: "", values: {}, button: `vs_start:${String(a.game ?? "")}` };
    case "giveup":
      return { name: "wordy", sub: "end", values: {} };
    default:
      return null;
  }
}

/** A stand-in for the interaction Discord would send if the player had typed the command. */
export function fakeInteraction(user: SessionUser, guildId: string, channelId: string, appId: string, cmd: Command): Interaction {
  const opts = Object.entries(cmd.values).map(([name, value]) => ({ name, type: typeof value === "boolean" ? 5 : 3, value }));
  return {
    id: "activity",
    application_id: appId,
    type: cmd.button ? 3 : 2,
    token: "",
    guild_id: guildId,
    channel_id: channelId,
    member: { user: { id: user.id, username: user.name, global_name: user.name } },
    data: cmd.button ? { custom_id: cmd.button } : { name: cmd.name, options: cmd.sub ? [{ name: cmd.sub, type: 1, options: opts }] : opts },
  };
}

export interface ActionResult {
  /** What the command said, for the page to show. */
  message: string;
  /** True if the reply was a public post in the channel. */
  posted: boolean;
}

/** Post in the channel. `posted` gets the new message's id once it's out. */
export type Poster = (
  content: string,
  components: unknown[] | undefined,
  files: FileUpload[] | undefined,
  posted?: (messageId: string) => Promise<void>,
) => Promise<void>;

/** Edit one of the bot's messages in the channel. */
export type Editor = (messageId: string, content: string, components: unknown[] | undefined) => Promise<void>;

/**
 * Run an action from the board app as if it were a slash command. A public
 * reply (like the collab board after a guess) and any public follow-ups (like
 * "Dallas played the daily word: 4/6") are posted in the channel by the bot.
 * The page works out whether a guess went in by looking at the new state.
 */
export async function runAction(
  ctx: Omit<Ctx, "interaction" | "publish">,
  user: SessionUser,
  guildId: string,
  channelId: string,
  appId: string,
  action: Action,
  post: Poster,
  edit: Editor = async () => {},
): Promise<ActionResult> {
  const cmd = commandFor(action);
  if (!cmd) return { message: "Unknown action.", posted: false };

  if (action.action === "giveup") {
    // /wordy end would end the channel's shared game if you're its host, so only allow it on your own solo game.
    const game = await ctx.store.getGame(String(action.game));
    if (!game || game.mode !== "solo" || game.host_id !== user.id || game.status !== "active" || game.channel_id !== channelId) {
      return { message: "There's no solo game of yours to give up.", posted: false };
    }
  }

  const interaction = fakeInteraction(user, guildId, channelId, appId, cmd);
  const fullCtx: Ctx = { ...ctx, interaction, publish: (content, files) => post(content, [openBoardRow()], files) };
  const res = cmd.button ? await handleComponent(fullCtx) : await handleCommand(fullCtx);
  const data = res.data ?? {};
  if (((data.flags ?? 0) & EPHEMERAL) !== 0) return { message: data.content ?? "", posted: false };

  if (res.type === ResponseType.UPDATE_MESSAGE) {
    // Join or Start: update the lobby message in the chat, like pressing its button would.
    const game = await ctx.store.getGame(String((action as { game: string }).game));
    const message = action.action === "join" ? "You're in! The host starts the game." : "The game is on!";
    if (game?.message_id) {
      await edit(game.message_id, data.content ?? "", data.components);
      return { message, posted: true };
    }
    // Lobbies from before the board existed: we don't know which message to update.
    if (action.action === "start") {
      await post(data.content ?? "", data.components, undefined);
      return { message, posted: true };
    }
    return { message, posted: false };
  }

  // A new vs lobby: remember its message so Join and Start on the board can update it.
  const remember =
    action.action === "vs"
      ? async (messageId: string) => {
          const lobby = await ctx.store.getSharedGame(channelId);
          if (lobby?.status === "lobby" && lobby.host_id === user.id) await ctx.store.setMessageId(lobby.id, messageId);
        }
      : undefined;
  await post(data.content ?? "", data.components, res.files, remember);
  return { message: data.content ?? "", posted: true };
}

// ---------- HTTP ----------

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export async function handleApi(
  request: Request,
  env: ActivityEnv,
  path: string,
  ctx: { waitUntil(p: Promise<unknown>): void },
  timeZone: string,
  now = Date.now(),
): Promise<Response> {
  const store = new Store(env.DB);
  const appId = env.DISCORD_APPLICATION_ID ?? "";
  const secret = env.DISCORD_CLIENT_SECRET ?? "";

  if (path === "/api/config") return jsonRes({ clientId: appId, dev: env.DEV_LOGIN === "1" });

  if (path === "/api/token" && request.method === "POST") {
    if (!appId || !secret) return jsonRes({ error: "The board isn't set up yet (missing client secret). See the README." }, 500);
    const { code } = (await request.json().catch(() => ({}))) as { code?: string };
    if (!code) return jsonRes({ error: "Missing code" }, 400);
    const tokenRes = await fetch("https://discord.com/api/v10/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: appId, client_secret: secret, grant_type: "authorization_code", code }),
    });
    if (!tokenRes.ok) {
      console.error("OAuth token exchange failed", tokenRes.status, await tokenRes.text());
      return jsonRes({ error: "Discord sign-in failed" }, 401);
    }
    const { access_token } = (await tokenRes.json()) as { access_token: string };
    const meRes = await fetch("https://discord.com/api/v10/users/@me", { headers: { authorization: `Bearer ${access_token}` } });
    if (!meRes.ok) return jsonRes({ error: "Discord sign-in failed" }, 401);
    const me = (await meRes.json()) as { id: string; username: string; global_name?: string | null };
    const user = { id: me.id, name: me.global_name || me.username };
    return jsonRes({ access_token, session: await makeSession(secret, user, now), user });
  }

  if (path === "/api/dev-session" && request.method === "POST") {
    if (env.DEV_LOGIN !== "1") return jsonRes({ error: "Not found" }, 404);
    const { id, name } = (await request.json()) as SessionUser;
    return jsonRes({ session: await makeSession(secret || "dev", { id, name }, now), user: { id, name } });
  }

  const signingKey = secret || (env.DEV_LOGIN === "1" ? "dev" : "");
  if (!signingKey) return jsonRes({ error: "The board isn't set up yet (missing client secret). See the README." }, 500);
  const user = await readSession(signingKey, request.headers.get("x-session"), now);
  if (!user) return jsonRes({ error: "Please reopen the board." }, 401);

  const names = (ids: string[]) => lookUpNames(env.DISCORD_BOT_TOKEN, ids, now);
  const url = new URL(request.url);
  if (path === "/api/state" && request.method === "GET") {
    const channel = url.searchParams.get("channel");
    if (!url.searchParams.get("guild") || !channel) return jsonRes({ error: "Open the board from a server channel." }, 400);
    return jsonRes(await boardState(store, user, channel, now, names));
  }

  if (path === "/api/action" && request.method === "POST") {
    const body = (await request.json().catch(() => null)) as (Action & { guild?: string; channel?: string }) | null;
    if (!body?.guild || !body.channel) return jsonRes({ error: "Open the board from a server channel." }, 400);
    const botToken = env.DISCORD_BOT_TOKEN;
    const channel = body.channel;
    const later: Array<() => Promise<unknown>> = [];
    const posts: Array<() => Promise<unknown>> = [];
    const result = await runAction(
      { store, dailySalt: env.DAILY_SALT ?? "", timeZone, later: (t) => later.push(t), now },
      user,
      body.guild,
      channel,
      appId,
      body,
      async (content, components, files, posted) => {
        if (!botToken) {
          console.warn("DISCORD_BOT_TOKEN isn't set, so guesses from the board aren't posted in the channel");
          return;
        }
        // Posted in the background, in order, so the board feels instant.
        posts.push(async () => {
          const id = await postToChannel(botToken, channel, { content, components }, files ?? []);
          if (id && posted) await posted(id);
        });
      },
      async (messageId, content, components) => {
        if (!botToken) return;
        posts.push(() => editChannelMessage(botToken, channel, messageId, { content, components }));
      },
    );
    ctx.waitUntil(
      (async () => {
        let next = 0;
        const drain = async () => {
          while (next < posts.length) await posts[next++]();
        };
        await drain();
        // Follow-ups (like "finished the daily word") queue more posts as they run.
        for (const t of later) {
          await t();
          await drain();
        }
      })(),
    );
    return jsonRes({ ...result, state: await boardState(store, user, channel, now, names) });
  }

  return jsonRes({ error: "Not found" }, 404);
}
