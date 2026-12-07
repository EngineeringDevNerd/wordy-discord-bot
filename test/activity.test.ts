import { describe, expect, it } from "vitest";
import { boardState, makeSession, readSession, runAction, type Action } from "../src/activity";
import { Store, TEAM } from "../src/db";
import { ResponseType, type CommandOption, type Interaction } from "../src/discord";
import { handleCommand, handleComponent, type Ctx } from "../src/handlers";
import { fakeD1 } from "./fake-d1";

const NOW = Date.UTC(2026, 11, 6, 18);
const alice = { id: "alice", name: "Alice" };
const bob = { id: "bob", name: "Bob" };

function interaction(userId: string, name: string, options: CommandOption[] | undefined, customId?: string): Interaction {
  return {
    id: "i", application_id: "app", type: customId ? 3 : 2, token: "tok", guild_id: "guild", channel_id: "chan",
    member: { user: { id: userId, username: userId } },
    data: customId ? { custom_id: customId } : { name, options },
  };
}

function world() {
  const store = new Store(fakeD1());
  const ctx = (i: Interaction): Ctx => ({ store, interaction: i, dailySalt: "", timeZone: "America/Chicago", later: () => {}, now: NOW });
  const slash = (user: string, sub: string, values: Record<string, string | boolean> = {}) =>
    handleCommand(ctx(interaction(user, "wordy", [{ name: sub, type: 1, options: Object.entries(values).map(([name, value]) => ({ name, type: 3, value })) }])));
  const act = async (user: typeof alice, action: Action, channel = "chan") => {
    const posts: Array<{ content: string; components?: unknown[]; files: number }> = [];
    const later: Array<() => Promise<unknown>> = [];
    const res = await runAction(
      { store, dailySalt: "", timeZone: "America/Chicago", later: (t) => later.push(t), now: NOW },
      user, "guild", channel, "app", action,
      async (content, components, files) => {
        posts.push({ content, components, files: files?.length ?? 0 });
      },
    );
    for (const t of later) await t();
    return { res, posts };
  };
  const state = (user: typeof alice) => boardState(store, user, "chan", NOW);
  return { store, slash, act, state, ctx };
}

describe("sessions", () => {
  it("accepts its own tickets and rejects tampered or expired ones", async () => {
    const t = await makeSession("secret", alice, 1000);
    expect(await readSession("secret", t, 2000)).toEqual(alice);
    expect(await readSession("other", t, 2000)).toBeNull();
    expect(await readSession("secret", t.replace(/^./, "x"), 2000)).toBeNull();
    expect(await readSession("secret", t, 1000 + 13 * 3600_000)).toBeNull();
  });
});

describe("Open board", () => {
  it("launches the board from the button and from /wordy open", async () => {
    const w = world();
    expect((await handleComponent(w.ctx(interaction("alice", "", undefined, "open")))).type).toBe(ResponseType.LAUNCH_ACTIVITY);
    expect((await w.slash("alice", "open")).type).toBe(ResponseType.LAUNCH_ACTIVITY);
    const solo = await w.slash("alice", "solo", { word: "random" });
    expect(JSON.stringify(solo.data?.components)).toContain('"custom_id":"open"');
  });
});

describe("solo games on the board", () => {
  it("starts a game, rejects bad words, and posts the finish in the channel", async () => {
    const w = world();
    const start = await w.act(alice, { action: "solo", source: "random", long: true });
    expect(start.posts).toHaveLength(0);
    let s = await w.state(alice);
    expect(s.games).toHaveLength(1);
    const g = s.games[0];
    expect(g).toMatchObject({ mode: "solo", long: true, length: 6, canGuess: true, answers: null, guesses: [] });

    const bad = await w.act(alice, { action: "guess", game: g.id, word: "zzzzzz" });
    expect(bad.posts).toHaveLength(0);
    expect(bad.res.message).not.toBe("");
    expect((await w.state(alice)).games[0].guesses).toEqual([]);

    // Bob can't see or play Alice's solo game.
    expect((await w.state(bob)).games).toHaveLength(0);
    expect((await w.act(bob, { action: "guess", game: g.id, word: "planet" })).res.message).toContain("someone else's");

    const answer = (await w.store.getGame(g.id))!.word;
    const win = await w.act(alice, { action: "guess", game: g.id, word: answer });
    expect(win.res.posted).toBe(false);
    expect(win.posts).toHaveLength(1);
    expect(win.posts[0].content).toContain("<@alice> played the random word");
    expect(win.posts[0].files).toBe(1); // random words show the played board
    s = await w.state(alice);
    expect(s.games[0]).toMatchObject({ canGuess: false, result: "won", answers: [answer] });
  });

  it("keeps the daily word to squares in the channel", async () => {
    const w = world();
    await w.act(alice, { action: "solo", source: "daily" });
    const g = (await w.state(alice)).games[0];
    const answer = (await w.store.getGame(g.id))!.word;
    const guess = answer === "crane" ? "slate" : "crane";
    const first = await w.act(alice, { action: "guess", game: g.id, word: guess });
    expect(first.posts).toHaveLength(0); // solo guesses stay private
    const win = await w.act(alice, { action: "guess", game: g.id, word: answer });
    expect(win.posts).toHaveLength(1);
    expect(win.posts[0].files).toBe(0);
    expect(win.posts[0].content.toLowerCase()).not.toContain(answer);
    expect(win.posts[0].content.toLowerCase()).not.toContain(guess);

    // And you can't start today's daily again.
    const again = await w.act(alice, { action: "solo", source: "daily" });
    expect(again.res.message).toContain("already played");
  });

  it("gives up only your own solo game", async () => {
    const w = world();
    await w.slash("alice", "collab");
    const collab = (await w.state(alice)).games[0];
    const refused = await w.act(alice, { action: "giveup", game: collab.id });
    expect(refused.res.message).toContain("no solo game");
    expect((await w.store.getGame(collab.id))!.status).toBe("active");

    await w.act(alice, { action: "solo", source: "random" });
    const solo = (await w.state(alice)).games.find((g) => g.mode === "solo")!;
    await w.act(alice, { action: "giveup", game: solo.id });
    expect((await w.store.getGame(solo.id))!.status).toBe("finished");
  });
});

describe("collab on the board", () => {
  it("posts each guess's board in the channel and shows who guessed", async () => {
    const w = world();
    await w.slash("alice", "collab");
    const g = (await w.state(bob)).games[0];
    expect(g).toMatchObject({ mode: "collab", canGuess: true });
    const answer = (await w.store.getGame(g.id))!.word;
    const guess = answer === "crane" ? "slate" : "crane";

    const r = await w.act(bob, { action: "guess", game: g.id, word: guess });
    expect(r.res.posted).toBe(true);
    expect(r.posts).toHaveLength(1);
    expect(r.posts[0].files).toBe(1);
    expect(JSON.stringify(r.posts[0].components)).toContain('"custom_id":"open"');

    const seen = (await w.state(alice)).games[0];
    expect(seen.boards[0].rows).toEqual([expect.objectContaining({ word: guess, by: "bob" })]);
    expect(seen.guesses).toEqual([guess]);
    expect((await w.store.getBoard(g.id, TEAM))!.guesses).toHaveLength(1);
  });

  it("refuses a game from another channel", async () => {
    const w = world();
    await w.slash("alice", "collab");
    const g = (await w.state(alice)).games[0];
    const r = await w.act(alice, { action: "guess", game: g.id, word: "crane" }, "elsewhere");
    expect(r.res.message).toBe("That game is over.");
  });
});

describe("vs on the board", () => {
  it("shows opponents as squares only and keeps answers hidden until you're done", async () => {
    const w = world();
    const lobby = await w.slash("alice", "vs", { word: "random" });
    const gameId = JSON.stringify(lobby.data?.components).match(/vs_join:([\w-]+)/)![1];
    await handleComponent(w.ctx(interaction("bob", "", undefined, `vs_join:${gameId}`)));

    const inLobby = (await w.state(bob)).games[0];
    expect(inLobby).toMatchObject({ status: "lobby", joined: true, canGuess: false, players: ["alice", "bob"] });

    const started = await handleComponent(w.ctx(interaction("alice", "", undefined, `vs_start:${gameId}`)));
    expect(JSON.stringify(started.data?.components)).toContain('"custom_id":"open"');

    const answer = (await w.store.getGame(gameId))!.word;
    const guess = answer === "crane" ? "slate" : "crane";
    const r = await w.act(alice, { action: "guess", game: gameId, word: guess });
    expect(r.posts).toHaveLength(0);

    const bobView = await w.state(bob);
    const json = JSON.stringify(bobView);
    expect(json).not.toContain(guess);
    expect(json).not.toContain(answer);
    expect(bobView.games[0].opponents).toEqual([expect.objectContaining({ id: "alice", guessCount: 1, status: "playing" })]);
    expect(bobView.games[0].opponents[0].marks[0]).toHaveLength(5);

    const win = await w.act(alice, { action: "guess", game: gameId, word: answer });
    expect(win.posts.map((p) => p.content).join("\n")).toContain("<@alice> solved it in **2/6**");
    expect((await w.state(alice)).games[0]).toMatchObject({ canGuess: false, answers: [answer] });
    expect((await w.state(bob)).games[0].answers).toBeNull();

    // Bob finishing ends the game and posts the results.
    const lose = await w.act(bob, { action: "guess", game: gameId, word: answer });
    expect(lose.posts.map((p) => p.content).join("\n")).toContain("**Vs results**");
  });

  it("hides a vs game you're not in once it's over", async () => {
    const w = world();
    const lobby = await w.slash("alice", "vs", { word: "random" });
    const gameId = JSON.stringify(lobby.data?.components).match(/vs_join:([\w-]+)/)![1];
    await w.slash("alice", "end");
    expect((await w.store.getGame(gameId))!.status).toBe("finished");
    expect((await w.state(bob)).games).toHaveLength(0);
  });
});
