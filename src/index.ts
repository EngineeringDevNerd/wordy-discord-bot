// Entry point. Cloudflare runs this for every request Discord sends us, and
// for the pop-up board app (its page and its /api/).

import { Store } from "./db";
import { InteractionType, ResponseType, json, reply, verifySignature, type Interaction } from "./discord";
import { handleCommand, handleComponent, type Ctx } from "./handlers";
import { respondInTime } from "./respond";
import { checkTimeZone } from "./game";
import { handleApi, type ActivityEnv } from "./activity";

export interface Env extends ActivityEnv {
  DB: D1Database;
  /** The board app's web page (public/). */
  ASSETS: Fetcher;
  /** From the Discord Developer Portal, "General Information" page. */
  DISCORD_PUBLIC_KEY: string;
  /** Optional. Any random text. Changes the daily word sequence so it can't be predicted from the code. */
  DAILY_SALT?: string;
  /** Time zone whose midnight starts a new daily word, from wrangler.toml. Default America/Chicago. */
  DAILY_TIME_ZONE?: string;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Discord's proxy may pass board-app requests through with a /.proxy prefix.
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/\.proxy(?=\/)/, "");
    if (path.startsWith("/api/")) return handleApi(request, env, path, ctx, checkTimeZone(env.DAILY_TIME_ZONE));
    if (path === "/health") return new Response("Wordy is running. Point Discord's Interactions Endpoint URL at the main address.");
    if (request.method === "GET" || request.method === "HEAD") {
      // The board app: index.html and app.js.
      if (path !== url.pathname) url.pathname = path;
      return env.ASSETS.fetch(new Request(url, request));
    }
    if (request.method !== "POST" || path !== "/") return new Response("Not found", { status: 404 });

    const body = await request.text();
    const ok = await verifySignature(
      body,
      request.headers.get("X-Signature-Ed25519"),
      request.headers.get("X-Signature-Timestamp"),
      env.DISCORD_PUBLIC_KEY,
    );
    if (!ok) return new Response("Bad request signature", { status: 401 });

    const interaction = JSON.parse(body) as Interaction;
    if (interaction.type === InteractionType.PING) return json({ type: ResponseType.PONG });

    if (interaction.type !== InteractionType.APPLICATION_COMMAND && interaction.type !== InteractionType.MESSAGE_COMPONENT) {
      return new Response("Unknown interaction type", { status: 400 });
    }

    // Follow-up jobs the handlers queue. They run after our reply is out.
    const queued: Array<() => Promise<unknown>> = [];
    const handlerCtx: Ctx = {
      store: new Store(env.DB),
      interaction,
      dailySalt: env.DAILY_SALT ?? "",
      timeZone: checkTimeZone(env.DAILY_TIME_ZONE),
      later: (task) => queued.push(task),
      now: Date.now(),
    };

    const work = (async () => {
      try {
        return interaction.type === InteractionType.APPLICATION_COMMAND
          ? await handleCommand(handlerCtx)
          : await handleComponent(handlerCtx);
      } catch (err) {
        console.error(err);
        return reply("Something went wrong on my end. Try again in a moment.", { ephemeral: true });
      }
    })();

    return respondInTime({
      interaction,
      work,
      afterReply: async () => {
        for (const task of queued) await task();
      },
      waitUntil: (p) => ctx.waitUntil(p),
    });
  },
};
