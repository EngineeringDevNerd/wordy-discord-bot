// Small helpers for talking to Discord over HTTP interactions.
// Docs: https://discord.com/developers/docs/interactions/receiving-and-responding

export const InteractionType = {
  PING: 1,
  APPLICATION_COMMAND: 2,
  MESSAGE_COMPONENT: 3,
} as const;

export const ResponseType = {
  PONG: 1,
  CHANNEL_MESSAGE: 4,
  /** "Bot is thinking..." while we finish the work. */
  DEFERRED_CHANNEL_MESSAGE: 5,
  /** Acknowledge a button press now, edit the message later. */
  DEFERRED_UPDATE_MESSAGE: 6,
  UPDATE_MESSAGE: 7,
  /** Open the app's Activity (the pop-up board). */
  LAUNCH_ACTIVITY: 12,
} as const;

export const EPHEMERAL = 1 << 6;
const MANAGE_MESSAGES = 1n << 13n;

export interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
}

export interface CommandOption {
  name: string;
  type: number;
  value?: string | number | boolean;
  options?: CommandOption[];
}

export interface Interaction {
  id: string;
  application_id: string;
  type: number;
  token: string;
  guild_id?: string;
  channel_id?: string;
  channel?: { id: string };
  member?: { user: DiscordUser; permissions?: string };
  user?: DiscordUser;
  data?: {
    name?: string;
    options?: CommandOption[];
    custom_id?: string;
  };
}

export interface MessageBody {
  content?: string;
  flags?: number;
  components?: unknown[];
  allowed_mentions?: { parse: string[] };
  attachments?: unknown[];
}

export function getUser(i: Interaction): DiscordUser {
  const u = i.member?.user ?? i.user;
  if (!u) throw new Error("Interaction has no user");
  return u;
}

export function getChannelId(i: Interaction): string {
  const id = i.channel_id ?? i.channel?.id;
  if (!id) throw new Error("Interaction has no channel");
  return id;
}

/** True if the user can manage messages in this channel (lets mods end games). */
export function canModerate(i: Interaction): boolean {
  if (!i.member?.permissions) return false;
  return (BigInt(i.member.permissions) & MANAGE_MESSAGES) === MANAGE_MESSAGES;
}

/** Turn the nested options of a slash command into a flat lookup. */
export function readOptions(options: CommandOption[] | undefined): {
  sub?: string;
  values: Record<string, string>;
} {
  const values: Record<string, string> = {};
  let sub: string | undefined;
  for (const opt of options ?? []) {
    if (opt.type === 1) {
      // Subcommand
      sub = opt.name;
      for (const inner of opt.options ?? []) values[inner.name] = String(inner.value);
    } else {
      values[opt.name] = String(opt.value);
    }
  }
  return { sub, values };
}

// Mentions show up as names but never ping anyone.
const NO_PINGS = { parse: [] as string[] };

/** A file to attach to a message, such as the board picture. */
export interface FileUpload {
  name: string;
  data: Uint8Array;
}

/** What a handler wants to send back. Turned into an HTTP response by `toResponse`. */
export interface Reply {
  type: number;
  data?: MessageBody;
  files?: FileUpload[];
}

export function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}

/**
 * Discord takes files as multipart form data: the message as JSON in
 * `payload_json`, then each file as `files[n]`, listed in `attachments`.
 */
function withFiles(payload: Record<string, unknown>, target: Record<string, unknown>, files: FileUpload[]): FormData {
  target.attachments = files.map((f, id) => ({ id, filename: f.name }));
  const form = new FormData();
  form.append("payload_json", JSON.stringify(payload));
  files.forEach((f, n) => form.append(`files[${n}]`, new Blob([f.data], { type: "image/png" }), f.name));
  return form;
}

export function toResponse(r: Reply): Response {
  const body: Record<string, unknown> = { type: r.type };
  if (r.data) body.data = { ...r.data };
  if (!r.files?.length) return json(body);
  return new Response(withFiles(body, (body.data ??= {}) as Record<string, unknown>, r.files));
}

export function reply(
  content: string,
  opts: { ephemeral?: boolean; components?: unknown[]; files?: FileUpload[] } = {},
): Reply {
  return {
    type: ResponseType.CHANNEL_MESSAGE,
    data: {
      content,
      flags: opts.ephemeral ? EPHEMERAL : undefined,
      components: opts.components,
      allowed_mentions: NO_PINGS,
    },
    files: opts.files,
  };
}

export function updateMessage(content: string, components: unknown[] = []): Reply {
  return {
    type: ResponseType.UPDATE_MESSAGE,
    data: { content, components, allowed_mentions: NO_PINGS },
  };
}

/** Call Discord's webhook API for this interaction. Errors are logged, never thrown. */
async function webhook(
  i: Interaction,
  method: "POST" | "PATCH",
  path: string,
  body: MessageBody,
  files: FileUpload[] = [],
): Promise<void> {
  const url = `https://discord.com/api/v10/webhooks/${i.application_id}/${i.token}${path}`;
  const payload: Record<string, unknown> = { allowed_mentions: NO_PINGS, ...body };
  try {
    const res = await fetch(
      url,
      files.length
        ? { method, body: withFiles(payload, payload, files) }
        : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(payload) },
    );
    if (!res.ok) console.error(`Discord ${method} ${path || "/"} failed`, res.status, await res.text());
  } catch (err) {
    // A missed message shouldn't break the game.
    console.error(`Discord ${method} ${path || "/"} failed`, err);
  }
}

/** Post an extra message after the main reply (e.g. a public "I finished!" note). */
export function followUp(i: Interaction, content: string, opts: { ephemeral?: boolean; files?: FileUpload[] } = {}): Promise<void> {
  return sendFollowUp(i, { content, flags: opts.ephemeral ? EPHEMERAL : undefined }, opts.files);
}

export function sendFollowUp(i: Interaction, body: MessageBody, files?: FileUpload[]): Promise<void> {
  return webhook(i, "POST", "", body, files);
}

/** Replace the original reply (or, for a button press, the message the button is on). */
export function editOriginal(i: Interaction, body: MessageBody, files?: FileUpload[]): Promise<void> {
  return webhook(i, "PATCH", "/messages/@original", body, files);
}

/** The id of the reply to a slash command, so we can find that message later. Null if Discord won't say. */
export async function originalMessageId(i: Interaction): Promise<string | null> {
  try {
    const res = await fetch(`https://discord.com/api/v10/webhooks/${i.application_id}/${i.token}/messages/@original`);
    if (!res.ok) return null;
    return ((await res.json()) as { id?: string }).id ?? null;
  } catch {
    return null;
  }
}

/** Edit one of the bot's messages (needs the bot token). Returns false if it couldn't. */
export async function editChannelMessage(botToken: string, channelId: string, messageId: string, body: MessageBody): Promise<boolean> {
  try {
    const res = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages/${messageId}`, {
      method: "PATCH",
      headers: { authorization: `Bot ${botToken}`, "content-type": "application/json" },
      body: JSON.stringify({ ...body, allowed_mentions: body.allowed_mentions ?? NO_PINGS }),
    });
    if (!res.ok) console.error("Editing message failed", res.status, await res.text());
    return res.ok;
  } catch (err) {
    console.error("Editing message failed", err);
    return false;
  }
}

/** Post a message in a channel as the bot (needs the bot token). Returns the new message's id, or null. Errors are logged, never thrown. */
export async function postToChannel(botToken: string, channelId: string, body: MessageBody, files: FileUpload[] = []): Promise<string | null> {
  const url = `https://discord.com/api/v10/channels/${channelId}/messages`;
  const payload: Record<string, unknown> = { ...body, allowed_mentions: body.allowed_mentions ?? NO_PINGS };
  const auth = { authorization: `Bot ${botToken}` };
  try {
    const res = await fetch(
      url,
      files.length
        ? { method: "POST", headers: auth, body: withFiles(payload, payload, files) }
        : { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(payload) },
    );
    if (!res.ok) {
      console.error("Posting to channel failed", res.status, await res.text());
      return null;
    }
    return ((await res.json()) as { id?: string }).id ?? null;
  } catch (err) {
    console.error("Posting to channel failed", err);
    return null;
  }
}

export function button(customId: string, label: string, style: 1 | 2 | 3 | 4 = 1) {
  return { type: 2, custom_id: customId, label, style };
}

export function row(...components: unknown[]) {
  return { type: 1, components };
}

// ---------- Signature check ----------

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

/**
 * Discord signs every request. We must reject anything that doesn't verify,
 * or Discord will refuse to save our endpoint URL.
 */
export async function verifySignature(
  body: string,
  signature: string | null,
  timestamp: string | null,
  publicKeyHex: string,
): Promise<boolean> {
  if (!signature || !timestamp || !/^[0-9a-f]+$/i.test(signature)) return false;
  try {
    const key = await crypto.subtle.importKey("raw", hexToBytes(publicKeyHex), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      hexToBytes(signature),
      new TextEncoder().encode(timestamp + body),
    );
  } catch {
    return false;
  }
}
