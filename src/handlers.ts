// What the bot does for each slash command and button press.

import {
  CLASSIC, MAX_GUESSES, MULTI_GUESSES, MULTI_WORDS, boardGuesses, dailyWords, dayKey, formatDuration, gameStatus, hardModeProblem,
  isSolved, maxGuessesFor, multiHardModeProblem, normalizeGuess, randomWords, rankVs, renderBoard, renderKeyboard,
  renderMultiShare, renderShareGrid, solvedCount, timeZoneLabel, validateGuess, variantName, wordLength, type Guess, type Variant,
} from "./game";
import { STALE_MS, Store, TEAM, answersOf, variantOf, type Board, type CollabGameResult, type CollabType, type Game, type Mode } from "./db";
import {
  ResponseType, button, canModerate, followUp, originalMessageId, getChannelId, getUser, readOptions, reply, row, updateMessage,
  type FileUpload, type Interaction, type Reply,
} from "./discord";
import { boardPicture, multiPicture, statsPicture } from "./image";
import {
  MIN_GAMES, RANKING_NAME, allCollabStats, allPlayerStats, collabRankingValue, collabStats, playerStats, rankCollab, rankPlayers,
  rankingValue, type CollabRanking, type Ranking,
} from "./stats";

export interface Ctx {
  store: Store;
  interaction: Interaction;
  dailySalt: string;
  /** The time zone whose midnight starts a new daily word, like "America/Chicago". */
  timeZone: string;
  /**
   * Run something after we've answered Discord (follow-up messages). It must
   * wait until our reply is out: if the reply was deferred, Discord would use
   * the first follow-up as the reply instead.
   */
  later: (task: () => Promise<unknown>) => void;
  now: number;
  /**
   * Post a public message in the channel. Slash commands post a follow-up to
   * the interaction; the pop-up board has no interaction, so it passes one
   * that posts as the bot.
   */
  publish?: (content: string, files?: FileUpload[]) => Promise<void>;
}

/** Post a public follow-up message, whether the action came from a slash command or the board app. */
const announce = (ctx: Ctx, content: string, files?: FileUpload[]) =>
  ctx.publish ? ctx.publish(content, files) : followUp(ctx.interaction, content, { files });

/** The "Open board" button that pops up the typing board (a Discord Activity). */
export const openBoardRow = () => row(button("open", "Open board", 2));

const MODE_NAME: Record<Mode, string> = { solo: "Solo", collab: "Collaborative", vs: "Vs" };

// ---------- Drawing the board ----------

interface DrawnBoard {
  /** Text to show with the picture (or the whole board as text if drawing failed). */
  text: string;
  files?: FileUpload[];
}

/**
 * The board as a picture (four small boards for Multi). The keyboard is drawn
 * under it while the game is still going. If drawing ever fails, fall back to
 * the text board so the game keeps working.
 */
function drawBoard(game: Game, guesses: Guess[], opts: { showBy?: boolean; playedRowsOnly?: boolean } = {}): DrawnBoard {
  const answers = answersOf(game);
  const maxGuesses = game.max_guesses;
  const keyboard = gameStatus(guesses, answers, maxGuesses) === "playing" && !opts.playedRowsOnly;
  try {
    const data = game.multi
      ? multiPicture({ guesses, answers, maxGuesses, keyboard, playedRowsOnly: opts.playedRowsOnly })
      : boardPicture({ guesses, answer: answers[0], maxGuesses, keyboard, playedRowsOnly: opts.playedRowsOnly });
    return { text: opts.showBy ? credits(guesses) : "", files: [{ name: "board.png", data }] };
  } catch (err) {
    console.error("Couldn't draw the board, sending text instead", err);
    const boards = answers.map((answer, i) => {
      const shown = boardGuesses(guesses, answer);
      let text = renderBoard(shown, answer, opts.showBy && !game.multi, maxGuesses);
      if (opts.playedRowsOnly || isSolved(guesses, answer)) text = text.split("\n").slice(0, Math.max(1, shown.length)).join("\n");
      return game.multi ? `**Board ${i + 1}**\n${text}` : text;
    });
    let text = boards.join("\n\n");
    if (opts.showBy && game.multi) text += `\n${credits(guesses)}`;
    if (keyboard && !game.multi) text += `\n\n${renderKeyboard(guesses, answers[0])}`;
    return { text };
  }
}

/** Who made each guess on a shared board, in small text. */
function credits(guesses: Guess[]): string {
  if (!guesses.length) return "";
  return `-# Guesses: ${guesses.map((g, n) => `${n + 1} <@${g.by}>`).join(" · ")}`;
}

/** Join message parts with blank lines, skipping empty ones. */
const lines = (...parts: string[]) => parts.filter(Boolean).join("\n\n");

const left = (game: Game, guesses: Guess[]) => {
  const n = game.max_guesses - guesses.length;
  const found = game.multi ? ` ${solvedCount(guesses, answersOf(game))}/${MULTI_WORDS} words found.` : "";
  return `${n} ${n === 1 ? "guess" : "guesses"} left.${found}`;
};

/** How many tries you get, for the start-of-game message. */
const triesText = (game: Game) =>
  game.multi
    ? `Find all ${MULTI_WORDS} words in ${game.max_guesses} guesses. Every guess counts on every board.`
    : `You get ${game.max_guesses} tries.`;

// ---------- Routing ----------

export async function handleCommand(ctx: Ctx): Promise<Reply> {
  const data = ctx.interaction.data ?? {};
  const { sub, values } = readOptions(data.options);

  if (data.name === "guess") return guess(ctx, values.word ?? "", values.game);
  if (data.name === "stats") {
    if (values.collab === "true") return showCollabStats(ctx, values.player, values.mode ? readVariant(values.mode) : null);
    return showStats(ctx, values.player, readVariant(values.mode));
  }
  if (data.name === "leaderboard") {
    const by = (values.by as Ranking) ?? "win";
    if (values.collab === "true") return showCollabLeaderboard(ctx, by, { ...readVariant(values.mode), hard: values.hard === "true" });
    return showLeaderboard(ctx, by, readVariant(values.mode));
  }
  // "wordle" was the command's old name. Accept it until Discord drops it.
  if (data.name !== "wordy" && data.name !== "wordle") return reply("I don't know that command.", { ephemeral: true });

  const setup: Setup = {
    source: values.word === "random" ? "random" : "daily",
    hard: values.hard === "true",
    long: values.long === "true",
    multi: values.multi === "true",
  };
  switch (sub) {
    case "solo":
      return startSolo(ctx, setup);
    case "collab":
      // Collab always uses a random word. A shared board on the daily word
      // would hand everyone in the channel today's answer.
      return startShared(ctx, "collab", { ...setup, source: "random" });
    case "vs":
      return startShared(ctx, "vs", setup);
    case "board":
      return showBoard(ctx);
    case "open":
      return { type: ResponseType.LAUNCH_ACTIVITY };
    case "end":
      return endGame(ctx);
    case "help":
    default:
      return reply(help(ctx.timeZone), { ephemeral: true });
  }
}

export async function handleComponent(ctx: Ctx): Promise<Reply> {
  const [action, gameId] = (ctx.interaction.data?.custom_id ?? "").split(":");
  if (action === "open") return { type: ResponseType.LAUNCH_ACTIVITY };
  if (action === "vs_join") return vsJoin(ctx, gameId);
  if (action === "vs_start") return vsStart(ctx, gameId);
  return reply("That button doesn't do anything any more.", { ephemeral: true });
}

// ---------- Starting games ----------

/** Today's date (YYYY-MM-DD) in the bot's time zone. */
const today = (ctx: Ctx) => dayKey(new Date(ctx.now), ctx.timeZone);

interface Setup extends Variant {
  source: "daily" | "random";
  hard: boolean;
}

/** The `mode:` choice on /stats and /leaderboard. */
function readVariant(mode: string | undefined): Variant {
  switch (mode) {
    case "long":
      return { long: true, multi: false };
    case "multi":
      return { long: false, multi: true };
    case "longmulti":
      return { long: true, multi: true };
    default:
      return CLASSIC;
  }
}

function newGame(ctx: Ctx, mode: Mode, setup: Setup, status: Game["status"]): Game {
  const { source, hard } = setup;
  const variant: Variant = { long: setup.long, multi: setup.multi };
  const day = today(ctx);
  const words = source === "daily" ? dailyWords(day, ctx.dailySalt, variant) : randomWords(variant);
  return {
    id: crypto.randomUUID(),
    mode,
    guild_id: ctx.interaction.guild_id ?? null,
    channel_id: getChannelId(ctx.interaction),
    host_id: getUser(ctx.interaction).id,
    word: words.join(","),
    word_source: source,
    day,
    status,
    created_at: ctx.now,
    started_at: status === "active" ? ctx.now : null,
    ended_at: null,
    hard: hard ? 1 : 0,
    long: variant.long ? 1 : 0,
    multi: variant.multi ? 1 : 0,
    max_guesses: maxGuessesFor({ ...variant, hard }),
  };
}

function wordLabel(game: Game): string {
  const words = game.multi ? "words" : "word";
  const base = game.word_source === "daily" ? `daily ${words} for ${game.day}` : `random ${words}`;
  const extras = [game.long && "Long", game.multi && "Multi", game.hard && "hard mode"].filter(Boolean);
  return extras.length ? `${base}, ${extras.join(", ")}` : base;
}

const hardNote = (game: Game) =>
  game.multi
    ? "Hard mode is on: every guess must use all the hints from at least one unsolved board."
    : "Hard mode is on: letters you've found must be used in every later guess.";

/** "The word was X" or "The words were W, X, Y, Z", in bold. */
function answerText(game: Game, spoiler = false): string {
  const answers = answersOf(game).map((w) => (spoiler ? `||${w.toUpperCase()}||` : `**${w.toUpperCase()}**`));
  return answers.length > 1 ? `The words were ${answers.join(", ")}.` : `The word was ${answers[0]}.`;
}

/** Reveal the answer. Daily words are hidden behind a spoiler so nobody gets it ruined. */
const reveal = (game: Game) => answerText(game, game.word_source === "daily");

async function startSolo(ctx: Ctx, setup: Setup): Promise<Reply> {
  const user = getUser(ctx.interaction);
  const channelId = getChannelId(ctx.interaction);

  const existing = await ctx.store.getSoloGame(channelId, user.id);
  if (existing) {
    return reply("You already have a solo game going here. Keep guessing with `/guess`, or give up with `/wordy end`.", {
      ephemeral: true,
    });
  }
  if (setup.source === "daily" && (await ctx.store.hasPlayedDailySolo(user.id, today(ctx), setup))) {
    const which = setup.long || setup.multi ? `${variantName(setup)} daily puzzle` : "daily word";
    return reply(`You've already played today's ${which}. Try \`word:Random\` for a fresh one.`, {
      ephemeral: true,
    });
  }

  const game = newGame(ctx, "solo", setup, "active");
  await ctx.store.createGame(game, user.id);
  const board = drawBoard(game, []);
  return reply(
    lines(
      `**Solo game started** (${wordLabel(game)}). Only you can see this board.\n` +
        `Guess with \`/guess\` or press **Open board** to type right into the tiles. ${triesText(game)}` +
        (game.hard ? `\n${hardNote(game)}` : ""),
      board.text,
    ),
    { ephemeral: true, files: board.files, components: [openBoardRow()] },
  );
}

const alreadyRunning = (mode: Mode) =>
  reply(
    `There's already a ${MODE_NAME[mode].toLowerCase()} game in this channel. ` +
      "Finish it first, or the host can stop it with `/wordy end`.",
    { ephemeral: true },
  );

async function startShared(ctx: Ctx, mode: "collab" | "vs", setup: Setup): Promise<Reply> {
  const user = getUser(ctx.interaction);
  const channelId = getChannelId(ctx.interaction);

  const existing = await ctx.store.getSharedGame(channelId);
  if (existing) {
    if (ctx.now - existing.created_at > STALE_MS) {
      // Nobody finished it in a day, so clear it out of the way.
      await ctx.store.forfeitRemaining(existing.id, ctx.now);
      await ctx.store.finishGame(existing.id, ctx.now);
    } else {
      return alreadyRunning(existing.mode);
    }
  }

  if (mode === "collab") {
    const game = newGame(ctx, "collab", setup, "active");
    // Someone else may have started one since we checked, if both requests were in flight together.
    if (!(await ctx.store.createGame(game, TEAM))) return alreadyRunning((await ctx.store.getSharedGame(channelId))?.mode ?? "collab");
    const board = drawBoard(game, [], { showBy: true });
    const shares = game.multi
      ? `Everyone here shares the boards. Find all ${MULTI_WORDS} words in ${game.max_guesses} guesses.`
      : `Everyone here shares one board and ${game.max_guesses} guesses.`;
    return reply(
      lines(
        `**Collaborative game started** by <@${user.id}> (${wordLabel(game)}).\n` +
          `${shares} Use \`/guess\` or **Open board** to play.` +
          (game.hard ? `\n${hardNote(game)}` : ""),
        board.text,
      ),
      { files: board.files, components: [openBoardRow()] },
    );
  }

  const game = newGame(ctx, "vs", setup, "lobby");
  if (!(await ctx.store.createGame(game, user.id))) return alreadyRunning((await ctx.store.getSharedGame(channelId))?.mode ?? "vs");
  // Remember the lobby message, so joining or starting from the pop-up board can update it.
  // (The board posts lobbies itself and records the id there.)
  if (!ctx.publish) {
    ctx.later(async () => {
      const id = await originalMessageId(ctx.interaction);
      if (id) await ctx.store.setMessageId(game.id, id);
    });
  }
  return reply(lobbyText(game, [user.id]), { components: lobbyButtons(game.id) });
}

// ---------- Vs lobby ----------

function lobbyText(game: Game, players: string[]): string {
  return (
    `**Vs game lobby** hosted by <@${game.host_id}> (${wordLabel(game)}).\n` +
    (game.multi
      ? `Everyone plays the same ${MULTI_WORDS} words on their own private boards. Whoever finds the most words wins, then fewest guesses, then fastest.\n`
      : "Everyone plays the same word on their own private board. Fewest guesses wins, and ties go to whoever solved it fastest.\n") +
    (game.hard ? `${hardNote(game)}\n` : "") +
    "\n" +
    `**Players (${players.length}):** ${players.map((p) => `<@${p}>`).join(", ")}\n\n` +
    "Press **Join** to play. The host presses **Start** when everyone's in."
  );
}

function lobbyButtons(gameId: string) {
  return [row(button(`vs_join:${gameId}`, "Join", 3), button(`vs_start:${gameId}`, "Start", 1), button("open", "Open board", 2))];
}

async function vsJoin(ctx: Ctx, gameId: string): Promise<Reply> {
  const user = getUser(ctx.interaction);
  const game = await ctx.store.getGame(gameId);
  if (!game || game.status !== "lobby") {
    return reply("This game has already started or ended, so you can't join it.", { ephemeral: true });
  }
  const joined = await ctx.store.joinGame(gameId, user.id, ctx.now);
  if (!joined) return reply("You're already in this game.", { ephemeral: true });

  const players = (await ctx.store.listBoards(gameId)).map((b) => b.user_id);
  return updateMessage(lobbyText(game, players), lobbyButtons(gameId));
}

async function vsStart(ctx: Ctx, gameId: string): Promise<Reply> {
  const user = getUser(ctx.interaction);
  const game = await ctx.store.getGame(gameId);
  if (!game || game.status !== "lobby") return reply("This game has already started or ended.", { ephemeral: true });
  if (user.id !== game.host_id) return reply("Only the host can start the game.", { ephemeral: true });

  const players = (await ctx.store.listBoards(gameId)).map((b) => b.user_id);
  if (players.length < 2) return reply("You need at least 2 players for vs. Get someone to press **Join**.", { ephemeral: true });

  if (!(await ctx.store.startGame(gameId, ctx.now))) return reply("This game has already started.", { ephemeral: true });

  return updateMessage(
    `**Vs game is on!** (${wordLabel(game)})\n` +
      `**Players:** ${players.map((p) => `<@${p}>`).join(", ")}\n\n` +
      `The clock is running. Use \`/guess\` or **Open board** to play. Your guesses are private. ${triesText(game)} ` +
      (game.multi ? "Most words found wins, then fewest guesses, then fastest." : "Fewest guesses wins, and ties go to the fastest solve."),
    [openBoardRow()],
  );
}

// ---------- Guessing ----------

interface Target {
  game: Game;
  board: Board;
}

/**
 * Work out which board a /guess is for. Order: your vs game in this channel,
 * then your solo game here, then the channel's collaborative game.
 */
async function findTarget(ctx: Ctx, gameId?: string): Promise<Target | string> {
  const user = getUser(ctx.interaction);
  const channelId = getChannelId(ctx.interaction);
  if (gameId) return pickedTarget(ctx, gameId, user.id, channelId);
  const shared = await ctx.store.getSharedGame(channelId);

  if (shared?.mode === "vs") {
    const board = await ctx.store.getBoard(shared.id, user.id);
    if (board) {
      if (shared.status === "lobby") return "The vs game hasn't started yet. The host needs to press **Start**.";
      if (board.status !== "playing") return "You've finished this vs game. Hang tight until everyone else is done.";
      return { game: shared, board };
    }
  }

  const solo = await ctx.store.getSoloGame(channelId, user.id);
  if (solo) {
    const board = await ctx.store.getBoard(solo.id, user.id);
    if (board) return { game: solo, board };
  }

  if (shared?.mode === "collab") {
    const board = await ctx.store.getBoard(shared.id, TEAM);
    if (board) return { game: shared, board };
  }

  if (shared?.mode === "vs") {
    return shared.status === "lobby"
      ? "There's a vs game lobby here. Press **Join** on it to play."
      : "There's a vs game running here that you're not in. You can start a solo game with `/wordy solo` while you wait.";
  }
  return "There's no game for you here. Start one with `/wordy solo`, `/wordy collab`, or `/wordy vs`.";
}

/**
 * The board app says exactly which game a guess is for (the one on screen),
 * so it doesn't depend on /guess's routing order. Same checks, though: it has
 * to be a game in this channel that you're playing.
 */
async function pickedTarget(ctx: Ctx, gameId: string, userId: string, channelId: string): Promise<Target | string> {
  const game = await ctx.store.getGame(gameId);
  if (!game || game.channel_id !== channelId || game.status === "finished") return "That game is over.";
  if (game.mode === "solo" && game.host_id !== userId) return "That's someone else's game.";
  if (game.status === "lobby") return "The vs game hasn't started yet. The host needs to press **Start**.";
  const board = await ctx.store.getBoard(game.id, game.mode === "collab" ? TEAM : userId);
  if (!board) return "You're not in that game.";
  if (board.status !== "playing") return "You've finished this game. Hang tight until everyone else is done.";
  return { game, board };
}

async function guess(ctx: Ctx, raw: string, gameId?: string): Promise<Reply> {
  const user = getUser(ctx.interaction);
  const target = await findTarget(ctx, gameId);
  if (typeof target === "string") return reply(target, { ephemeral: true });
  const { game, board } = target;

  const answers = answersOf(game);
  const word = normalizeGuess(raw);
  const problem = validateGuess(word, wordLength(variantOf(game)));
  if (problem) return reply(problem, { ephemeral: true });
  if (board.guesses.some((g) => g.word === word)) {
    return reply(`**${word.toUpperCase()}** has already been guessed.`, { ephemeral: true });
  }
  if (game.hard) {
    const hardProblem = game.multi ? multiHardModeProblem(word, board.guesses, answers) : hardModeProblem(word, board.guesses, answers[0]);
    if (hardProblem) return reply(hardProblem, { ephemeral: true });
  }

  const guesses: Guess[] = [...board.guesses, { word, by: user.id, at: ctx.now }];
  const status = gameStatus(guesses, answers, game.max_guesses);

  const saved = await ctx.store.saveGuess(board, guesses, status, ctx.now);
  if (!saved) return reply("Someone else guessed at the same moment. Check the board and try again.", { ephemeral: true });

  if (game.mode === "solo") return afterSoloGuess(ctx, game, guesses, status);
  if (game.mode === "collab") return afterCollabGuess(ctx, game, guesses, status);
  return afterVsGuess(ctx, game, guesses, status);
}

/** "3/6", "X/5*", or for an unfinished Multi "2/4 words". A * marks a hard-mode score. */
export function scoreText(game: Game, guesses: Guess[], status: Board["status"]): string {
  const star = game.hard ? "\\*" : "";
  if (status === "won") return `${guesses.length}/${game.max_guesses}${star}`;
  if (game.multi) return `X/${game.max_guesses}${star} (${solvedCount(guesses, answersOf(game))}/${MULTI_WORDS} words)`;
  return `X/${game.max_guesses}${star}`;
}

/** In Multi, a note when the latest guess found one of the words without ending the game. */
function foundNote(game: Game, guesses: Guess[]): string {
  const last = guesses.at(-1)?.word;
  if (!game.multi || !last || !answersOf(game).includes(last)) return "";
  return `✅ Found **${last.toUpperCase()}**!`;
}

/** Squares-only share for a daily puzzle, so nobody gets spoiled. */
function shareGrid(game: Game, guesses: Guess[]): string {
  return game.multi ? renderMultiShare(guesses, answersOf(game)) : renderShareGrid(guesses, game.word);
}

const winText = (game: Game, n: number) => (game.multi ? `🎉 You found all ${MULTI_WORDS} words in ${n}!` : `🎉 You got it in ${n}!`);

async function afterSoloGuess(ctx: Ctx, game: Game, guesses: Guess[], status: Board["status"]): Promise<Reply> {
  const user = getUser(ctx.interaction);
  const board = drawBoard(game, guesses);
  if (status === "playing") return reply(lines(`${foundNote(game, guesses)} ${left(game, guesses)}`.trim(), board.text), { ephemeral: true, files: board.files, components: [openBoardRow()] });

  await ctx.store.finishGame(game.id, ctx.now);
  const headline = `<@${user.id}> played the ${wordLabel(game)}: **${scoreText(game, guesses, status)}**`;
  if (game.word_source === "random") {
    // A random word is nobody else's puzzle, so show the actual guesses and the answer.
    const played = drawBoard(game, guesses, { playedRowsOnly: true });
    const answer = status === "lost" ? answerText(game) : "";
    ctx.later(() => announce(ctx, lines(`${headline}\n${answer}`.trim(), played.text), played.files));
  } else {
    // The daily word stays squares-only so nobody gets spoiled.
    ctx.later(() => announce(ctx, `${headline}\n${shareGrid(game, guesses)}`));
  }
  const result = status === "won" ? winText(game, guesses.length) : `Out of guesses. ${answerText(game)}`;
  return reply(lines(result, board.text), { ephemeral: true, files: board.files });
}

async function afterCollabGuess(ctx: Ctx, game: Game, guesses: Guess[], status: Board["status"]): Promise<Reply> {
  const user = getUser(ctx.interaction);
  const board = drawBoard(game, guesses, { showBy: true });
  if (status === "playing") {
    return reply(`${`${foundNote(game, guesses)} ${left(game, guesses)}`.trim()}\n${board.text}`.trim(), { files: board.files, components: [openBoardRow()] });
  }

  await ctx.store.finishGame(game.id, ctx.now);
  const result =
    status === "won"
      ? `🎉 Solved in **${guesses.length}/${game.max_guesses}**! <@${user.id}> landed the winning guess.`
      : `Out of guesses. ${reveal(game)}`;
  return reply(lines(result, board.text), { files: board.files });
}

async function afterVsGuess(ctx: Ctx, game: Game, guesses: Guess[], status: Board["status"]): Promise<Reply> {
  const user = getUser(ctx.interaction);
  const board = drawBoard(game, guesses);
  if (status === "playing") return reply(lines(`${foundNote(game, guesses)} ${left(game, guesses)}`.trim(), board.text), { ephemeral: true, files: board.files, components: [openBoardRow()] });

  const elapsed = formatDuration(ctx.now - (game.started_at ?? game.created_at));
  const note =
    status === "won"
      ? `<@${user.id}> solved ${game.multi ? "them all" : "it"} in **${guesses.length}/${game.max_guesses}** (${elapsed}).`
      : game.multi
        ? `<@${user.id}> ran out of guesses with ${solvedCount(guesses, answersOf(game))}/${MULTI_WORDS} words found.`
        : `<@${user.id}> ran out of guesses.`;

  const boards = await ctx.store.listBoards(game.id);
  const allDone = boards.every((b) => b.status !== "playing");
  // finishGame only succeeds once, so results are announced once even if two
  // players finish at the same moment.
  const allFinished = allDone && (await ctx.store.finishGame(game.id, ctx.now));
  ctx.later(async () => {
    await announce(ctx, note);
    if (allFinished) await announce(ctx, vsResults(game, boards));
  });

  const result = status === "won" ? `${winText(game, guesses.length).slice(0, -1)} (${elapsed})!` : `Out of guesses. ${answerText(game)}`;
  const waiting = allDone ? "That's everyone. Results are coming up." : "Waiting on the other players.";
  return reply(lines(`${result}\n${waiting}`, board.text), { ephemeral: true, files: board.files });
}

export function vsResults(game: Game, boards: Board[]): string {
  const start = game.started_at ?? game.created_at;
  const answers = answersOf(game);
  const ranked = rankVs(
    boards.map((b) => {
      const wordsSolved = solvedCount(b.guesses, answers);
      const solved = wordsSolved === answers.length;
      return {
        userId: b.user_id,
        solved,
        wordsSolved,
        guessCount: b.guesses.length,
        solveMs: solved && b.finished_at ? b.finished_at - start : null,
      };
    }),
  );
  const medals = ["🥇", "🥈", "🥉"];
  const lines = ranked.map((r, i) => {
    const place = r.solved ? (medals[i] ?? `${i + 1}.`) : "❌";
    const detail = r.solved
      ? `${r.guessCount}/${game.max_guesses} in ${formatDuration(r.solveMs ?? 0)}`
      : game.multi
        ? `X/${game.max_guesses} (${r.wordsSolved}/${MULTI_WORDS} words)`
        : `X/${game.max_guesses}`;
    return `${place} <@${r.userId}>: ${detail}`;
  });
  // In Multi, finding the most words wins even if nobody found them all.
  const top = ranked[0];
  const second = ranked[1];
  const partialWin = game.multi && top && !top.solved && (top.wordsSolved ?? 0) > 0 && (top.wordsSolved ?? 0) > (second?.wordsSolved ?? 0);
  const winner = top?.solved || partialWin ? `🏆 <@${top.userId}> wins!` : game.multi ? "Nobody won this time." : "Nobody solved it this time.";
  return `**Vs results** (${wordLabel(game)})\n${lines.join("\n")}\n\n${winner} ${reveal(game)}`;
}

// ---------- Board and end ----------

async function showBoard(ctx: Ctx): Promise<Reply> {
  const target = await findTarget(ctx);
  if (typeof target === "string") return reply(target, { ephemeral: true });
  const { game, board } = target;
  const drawn = drawBoard(game, board.guesses, { showBy: game.mode === "collab" });
  return reply(`**${MODE_NAME[game.mode]} game** (${wordLabel(game)}). ${left(game, board.guesses)}\n${drawn.text}`.trim(), {
    ephemeral: true,
    files: drawn.files,
    components: [openBoardRow()],
  });
}

async function endGame(ctx: Ctx): Promise<Reply> {
  const user = getUser(ctx.interaction);
  const channelId = getChannelId(ctx.interaction);

  // Your own solo game comes first.
  const solo = await ctx.store.getSoloGame(channelId, user.id);
  if (solo) {
    await ctx.store.forfeitRemaining(solo.id, ctx.now);
    await ctx.store.finishGame(solo.id, ctx.now);
    return reply(`Solo game ended. ${answerText(solo)}`, { ephemeral: true });
  }

  const shared = await ctx.store.getSharedGame(channelId);
  if (!shared) return reply("There's no game to end here.", { ephemeral: true });
  if (shared.host_id !== user.id && !canModerate(ctx.interaction)) {
    return reply("Only the host (or a moderator) can end this game.", { ephemeral: true });
  }

  await ctx.store.forfeitRemaining(shared.id, ctx.now);
  await ctx.store.finishGame(shared.id, ctx.now);

  if (shared.mode === "vs" && shared.status === "active") {
    const boards = await ctx.store.listBoards(shared.id);
    return reply(`Vs game ended early by <@${user.id}>.\n\n${vsResults(shared, boards)}`);
  }
  if (shared.mode === "vs") return reply(`<@${user.id}> cancelled the vs lobby.`);
  return reply(`Collaborative game ended by <@${user.id}>. ${reveal(shared)}`);
}

// ---------- Stats and leaderboard ----------

/** "daily word" or "Long Multi daily puzzle", for stats titles. */
const dailyName = (v: Variant) => (v.long || v.multi ? `${variantName(v)} daily puzzle` : "daily word");

async function showStats(ctx: Ctx, playerId: string | undefined, variant: Variant): Promise<Reply> {
  const me = getUser(ctx.interaction).id;
  const userId = playerId || me;
  const rows = variant.multi ? MULTI_GUESSES : MAX_GUESSES;
  const stats = playerStats(userId, await ctx.store.dailyResultsFor(userId, variant), today(ctx), rows);
  if (!stats.played) {
    const who = userId === me ? "You haven't" : `<@${userId}> hasn't`;
    return reply(
      `${who} finished a ${dailyName(variant)} yet. Stats count daily puzzles in solo and vs games. ` +
        "Pick Classic, Long, Multi or Long Multi with `/stats mode:`.",
      { ephemeral: true },
    );
  }

  const avg = stats.avgGuesses === null ? "-" : stats.avgGuesses.toFixed(2);
  const summary =
    `**Wordy stats for <@${userId}>** (${dailyName(variant)}, solo and vs)\n` +
    `Played **${stats.played}** · Win % **${stats.winPct}** · Current streak **${stats.currentStreak}** · ` +
    `Best streak **${stats.maxStreak}** · Average guesses **${avg}**`;
  const highlight = stats.last?.won ? stats.last.guesses : null;
  try {
    const data = statsPicture(stats.distribution, highlight);
    return reply(`${summary}\n\n**Guess distribution**`, { files: [{ name: "stats.png", data }] });
  } catch (err) {
    console.error("Couldn't draw the stats chart, sending text instead", err);
    return reply(`${summary}\n\n**Guess distribution**\n${distributionText(stats.distribution, highlight)}`);
  }
}

function distributionText(distribution: number[], highlight: number | null): string {
  const most = Math.max(1, ...distribution);
  return distribution
    .map((n, i) => {
      const bar = (highlight === i + 1 ? "🟩" : "⬛").repeat(Math.max(1, Math.round((n / most) * 10)));
      return `\`${i + 1}\` ${bar} ${n}`;
    })
    .join("\n");
}

async function showLeaderboard(ctx: Ctx, requested: Ranking, variant: Variant): Promise<Reply> {
  const guildId = ctx.interaction.guild_id;
  if (!guildId) return reply("The leaderboard only works in a server.", { ephemeral: true });
  const by: Ranking = requested in RANKING_NAME ? requested : "win";

  const maxRows = variant.multi ? MULTI_GUESSES : MAX_GUESSES;
  const stats = allPlayerStats(await ctx.store.dailyResultsInServer(guildId, variant), today(ctx), maxRows);
  const ranked = rankPlayers(stats, by);
  const title = `🏆 **Leaderboard: ${RANKING_NAME[by]}** (${dailyName(variant)}, solo and vs)`;
  const needs =
    by === "win" ? `-# Needs at least ${MIN_GAMES} daily games.` : by === "avg" ? `-# Needs at least ${MIN_GAMES} daily wins.` : "";
  const footer = [needs, "-# Pick another ranking with `/leaderboard by:`, or another game type with `mode:`"].filter(Boolean).join("\n");

  if (!ranked.length) {
    const empty =
      by === "streak"
        ? "Nobody has a streak going right now. Win today's daily word to start one."
        : by === "best"
          ? "Nobody has won a daily word yet."
          : "Nobody has played enough daily games yet.";
    return reply(lines(title, empty, footer));
  }

  const medals = ["🥇", "🥈", "🥉"];
  const rows = ranked.map((s, i) => `${medals[i] ?? `${i + 1}.`} <@${s.userId}>: ${rankingValue(s, by)}`);
  return reply(lines(title, rows.join("\n"), footer));
}

// ---------- Collab stats ----------

/** "Classic", "Long Multi hard", and so on. */
export const collabTypeName = (t: CollabType) => `${variantName(t)}${t.hard ? " hard" : ""}`;

/** Every collab type, in the order /stats lists them. */
const COLLAB_TYPES: CollabType[] = [false, true].flatMap((long) =>
  [false, true].flatMap((multi) => [false, true].map((hard) => ({ long, multi, hard }))),
).sort((a, b) => +a.multi - +b.multi || +a.long - +b.long || +a.hard - +b.hard);

const sameType = (a: CollabType, b: CollabType) => a.long === b.long && a.multi === b.multi && a.hard === b.hard;

/** One line per collab type the player has finished, or null if they haven't played any. */
export function collabStatsLines(userId: string, results: CollabGameResult[], only: Variant | null): string | null {
  const out: string[] = [];
  for (const type of COLLAB_TYPES) {
    if (only && (type.long !== only.long || type.multi !== only.multi)) continue;
    const s = collabStats(userId, results.filter((r) => sameType(r.type, type)));
    if (!s.played) continue;
    const avg = s.avgGuesses === null ? "-" : s.avgGuesses.toFixed(2);
    out.push(
      `**${collabTypeName(type)}**: Played **${s.played}** · Wins **${s.wins}** · Win % **${s.winPct}** · Average guesses **${avg}**`,
    );
  }
  return out.length ? out.join("\n") : null;
}

async function showCollabStats(ctx: Ctx, playerId: string | undefined, only: Variant | null): Promise<Reply> {
  const me = getUser(ctx.interaction).id;
  const userId = playerId || me;
  const body = collabStatsLines(userId, await ctx.store.collabResultsFor(userId), only);
  if (!body) {
    const who = userId === me ? "You haven't" : `<@${userId}> hasn't`;
    const which = only ? `${variantName(only)} ` : "";
    return reply(`${who} guessed in a finished ${which}collab game yet. Everyone who makes a guess gets the team's result.`, {
      ephemeral: true,
    });
  }
  return reply(
    lines(
      `**Wordy collab stats for <@${userId}>**`,
      body,
      "-# Counts every finished collab game you guessed in. Average guesses is the team's total in games won.",
    ),
  );
}

async function showCollabLeaderboard(ctx: Ctx, requested: Ranking, type: CollabType): Promise<Reply> {
  const guildId = ctx.interaction.guild_id;
  if (!guildId) return reply("The leaderboard only works in a server.", { ephemeral: true });
  if (requested === "streak" || requested === "best") {
    return reply("Collab games don't have streaks. Rank collab by win % or average guesses.", { ephemeral: true });
  }
  const by: CollabRanking = requested === "avg" ? "avg" : "win";

  const ranked = rankCollab(allCollabStats(await ctx.store.collabResultsInServer(guildId, type)), by);
  const title = `🏆 **Collab leaderboard: ${RANKING_NAME[by]}** (${collabTypeName(type)})`;
  const needs = by === "win" ? `-# Needs at least ${MIN_GAMES} collab games.` : `-# Needs at least ${MIN_GAMES} collab wins.`;
  const footer = [needs, "-# Pick another ranking with `by:`, game type with `mode:`, or hard-mode collab with `hard:True`"].join("\n");
  if (!ranked.length) return reply(lines(title, "Nobody has played enough of these collab games yet.", footer));

  const medals = ["🥇", "🥈", "🥉"];
  const rows = ranked.map((s, i) => `${medals[i] ?? `${i + 1}.`} <@${s.userId}>: ${collabRankingValue(s, by)}`);
  return reply(lines(title, rows.join("\n"), footer));
}

const help = (timeZone: string) => `**How to play Wordy**
Guess the hidden 5-letter word in ${MAX_GUESSES} tries (${MAX_GUESSES - 1} in hard mode). After each guess:
🟩 right letter, right spot · 🟨 in the word, wrong spot · ⬛ not in the word

**Commands**
\`/wordy solo\`: your own private game
\`/wordy collab\`: everyone in the channel works on one shared board (always a random word)
\`/wordy vs\`: open a lobby. Everyone plays the same word privately. Fewest guesses wins, fastest time breaks ties
\`/guess word\`: make a guess
\`/wordy board\`: see your current board
\`/wordy open\`: pop up a board you can type guesses straight into
\`/wordy end\`: give up your solo game, or (host or moderator) end the channel's game
\`/stats\`: your daily-word stats (add \`player:\` to see someone else's)
\`/leaderboard\`: this server's top players by win %, streak, or average guesses
Add \`collab:True\` to either for collab game stats

**Options** for \`/wordy solo\`, \`collab\` and \`vs\`:
\`long:True\`: 6-letter words instead of 5
\`multi:True\`: find ${MULTI_WORDS} words at once in ${MULTI_GUESSES} guesses. Every guess is played on every board. Works with \`long:True\` too
\`hard:True\`: one fewer guess (${MAX_GUESSES - 1}, or ${MULTI_GUESSES - 1} in Multi), and letters you've found must be used in every later guess. In Multi, each guess must use all the hints from at least one unsolved board
\`word:Random\` (solo and vs): a random word. The default is the daily puzzle, which is the same for everyone and changes at midnight ${timeZoneLabel(timeZone)}. Classic, Long, Multi and Long Multi each have their own daily puzzle

Stats and the leaderboard count your first finished daily puzzle each day, in solo or vs, with Classic, Long, Multi and Long Multi kept separate (pick one with \`mode:\`). Random words don't count. Collab stats are separate: everyone who guesses gets the team's result, each type and hard mode tracked on its own.
If you're in more than one game, \`/guess\` goes to your vs game first, then your solo game, then the channel's collab game.`;
