/// <reference types="node" />
import { describe, expect, it } from "vitest";
import { Store, TEAM, type Game } from "../src/db";
import { fakeD1 } from "./fake-d1";

const game = (id: string, mode: Game["mode"], channel = "chan", at = 1000): Game =>
  ({
    id, mode, guild_id: "guild", channel_id: channel, host_id: "host", word: "crane", word_source: "random", day: "2026-12-04",
    status: mode === "vs" ? "lobby" : "active", created_at: at, started_at: at, ended_at: null, hard: 0, long: 0, multi: 0, max_guesses: 6,
  }) as Game;

describe("Store.createGame", () => {
  it("won't start a second collab or vs game in a channel that already has one", async () => {
    const store = new Store(fakeD1());
    expect(await store.createGame(game("a", "collab"), TEAM)).toBe(true);
    // A second /wordy collab (or vs) that slipped past the earlier check, e.g. both sent at the same moment.
    expect(await store.createGame(game("b", "collab", "chan", 1001), TEAM)).toBe(false);
    expect(await store.createGame(game("c", "vs", "chan", 1002), "host")).toBe(false);
    expect(await store.getBoard("b", TEAM)).toBeNull();
    expect((await store.getSharedGame("chan"))?.id).toBe("a");

    // Other channels and solo games aren't affected.
    expect(await store.createGame(game("d", "collab", "other"), TEAM)).toBe(true);
    expect(await store.createGame(game("e", "solo"), "host")).toBe(true);
  });

  it("clears the channel once the collab game is won, so a new one can start", async () => {
    const store = new Store(fakeD1());
    await store.createGame(game("a", "collab"), TEAM);
    const board = (await store.getBoard("a", TEAM))!;
    expect(await store.saveGuess(board, [{ word: "crane", by: "p1", at: 2000 }], "won", 2000)).toBe(true);
    await store.finishGame("a", 2000);
    expect(await store.getSharedGame("chan")).toBeNull();
    expect(await store.createGame(game("b", "collab", "chan", 3000), TEAM)).toBe(true);
    expect((await store.getSharedGame("chan"))?.id).toBe("b");
  });
});
