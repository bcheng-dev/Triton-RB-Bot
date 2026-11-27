/* Riftbound check-in, as a Cloudflare Worker.

   Nothing runs between clicks. Discord POSTs here when somebody presses the button,
   this answers, and the Worker goes away again. That is what makes it always
   available on a free plan: there is no process to keep alive and nothing to sleep. */
import {
  verify, T, R, EPHEMERAL, json, defer, deferUpdate, followUp, panelMessage, postPanel,
  ensureAllGuilds, resetCommandChecks, guildRoles
} from "./discord.js";
import { Sheet } from "./google.js";
import { commandList } from "./commands.js";
import {
  checkIn, amIIn, checkInFor, uncheck, attendance, signups,
  parseEvents, applyEvents, addEvent, removeEvent, listEvents, mySignups
} from "./logic.js";
import { myNexus, shopView, shopConfirm, shopRedeem, awardCheckedIn, enrollCheckedIn } from "./nexus.js";

function config(env) {
  const signupTab = env.SIGNUP_TAB || "Form Responses 1";
  return {
    tz: env.TIMEZONE || "America/Los_Angeles",
    signupTab,
    defaultTab: signupTab,
    oldTabs: String(env.OLD_SIGNUP_TABS || "").split("|").map((t) => t.trim()).filter(Boolean),
    attendanceTab: env.ATTENDANCE_TAB || "Attendance",
    eventsTab: env.EVENTS_TAB || "Events",
    opensMinutes: Number(env.CHECKIN_OPENS_MINUTES || 30),
    colName: env.COL_NAME || "Name",
    colDiscord: env.COL_DISCORD || "Discord",
    colVerifiedId: env.COL_VERIFIED_ID || "Discord ID (verified)",
    colChecked: env.COL_CHECKED || "Checked in",
    colEvent: env.COL_EVENT || "",
    formUrl: env.SIGNUP_FORM_URL || "",
    feedbackUrl: env.FEEDBACK_FORM_URL || "",
    rankingsUrl: env.RANKINGS_URL || "",
    mmrSheetId: env.MMR_SHEET_ID || ""
  };
}

/** Secrets piped in from Windows PowerShell can arrive with a byte order mark in
    front, and pasted ones with stray spaces. Either breaks a key, an ID or a URL in
    ways that only show up as Discord refusing to verify. Strip them once here. */
export function cleanEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    out[k] = typeof v === "string" ? v.replace(/^\uFEFF/, "").trim() : v;
  }
  return out;
}

/* ---------- Who may use the bot ----------

   Once a role is configured, holding it is the only way in. There is no
   administrator's pass: in another server nobody can hold the role, so nobody there
   gets in, its administrators included, and in the home server an administrator who
   wants in gives themselves the role. Without any roles configured, the old open
   behaviour applies. */
const ADMINISTRATOR = 1n << 3n;
const MANAGE_EVENTS = 1n << 33n;
const MANAGE_GUILD = 1n << 5n;
const idList = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);
const isAdmin = (body) => (BigInt(body.member?.permissions || "0") & ADMINISTRATOR) !== 0n;

/** This server's roles that count, i.e. not managed by Discord or a bot. */
async function serverRoles(body, env, loadRoles) {
  if (!body.guild_id) return [];
  return (await loadRoles(env.DISCORD_BOT_TOKEN, body.guild_id)).filter((r) => !r.managed);
}

/** The slash-command gate. With REQUIRED_ROLE_IDS set, only members holding one of
    those roles may use any slash command. Rank does not count, and neither does being
    an administrator: only the role itself. Buttons are not gated: members use the
    panel an officer has posted. */
export function hasRequiredRole(body, env) {
  const required = idList(env.REQUIRED_ROLE_IDS);
  if (!required.length) return true;
  const mine = body.member?.roles || [];
  return required.some((id) => mine.includes(id));
}

/** Organizer gate. With ORGANIZER_ROLE_IDS set (the Officer role; one ID per server
    when the bot is in several), a member passes with that role or any role ranked
    above it in a server where the role exists, so President and the like count
    without being listed. Being an administrator is not enough on its own. Without
    ORGANIZER_ROLE_IDS, Manage Events, Manage Server or Administrator is enough. */
export async function isOrganizer(body, env, loadRoles = guildRoles) {
  const perms = BigInt(body.member?.permissions || "0");
  const ids = idList(env.ORGANIZER_ROLE_IDS);
  if (!ids.length) {
    return isAdmin(body) || (perms & MANAGE_EVENTS) !== 0n || (perms & MANAGE_GUILD) !== 0n;
  }

  const mine = body.member?.roles || [];
  if (ids.some((id) => mine.includes(id))) return true;
  if (!body.guild_id || !mine.length) return false;

  try {
    const roles = await serverRoles(body, env, loadRoles);
    const position = new Map(roles.map((r) => [r.id, r.position]));
    const floors = ids.filter((id) => position.has(id)).map((id) => position.get(id));
    if (!floors.length) return false;   // not the home server: nobody gets in
    const floor = Math.min(...floors);
    return mine.some((id) => position.has(id) && position.get(id) >= floor);
  } catch (err) {
    console.error("could not read the server's roles", err);
    return false;
  }
}

/** The user who clicked. In a guild this is member.user; in a DM it is user. */
function who(body) {
  const u = body.member?.user || body.user || {};
  return {
    id: u.id,
    username: u.username,
    globalName: u.global_name,
    nickname: body.member?.nick || undefined
  };
}

function optionMap(body) {
  const out = {};
  (body.data?.options || []).forEach((o) => { out[o.name] = o.value; });
  return out;
}

/** The member an organizer picked with `member:`, if any. */
function pickedMember(body, opts) {
  const u = opts.member ? (body.data?.resolved?.users || {})[opts.member] : null;
  return u ? { id: u.id, username: u.username, globalName: u.global_name } : null;
}

/** Turn an exception into something a person can act on. */
function explain(err) {
  console.error(err);
  if (String(err.message) === "SHEET_FORBIDDEN") {
    return "I cannot open the signup sheet. An organizer needs to share it with the bot's service account address as an Editor.";
  }
  return "Something went wrong talking to the sheet. Tell an organizer; the Worker log has the detail.";
}

export default {
  async fetch(request, rawEnv, ctx) {
    const env = cleanEnv(rawEnv);
    if (request.method === "GET") {
      return new Response("Riftbound check-in worker is up.", { status: 200 });
    }
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    const raw = await request.text();
    if (!(await verify(request, raw, env.DISCORD_PUBLIC_KEY))) {
      return new Response("Bad request signature", { status: 401 });
    }

    const body = JSON.parse(raw);
    if (body.type === T.PING) return json({ type: R.PONG });

    /* BOT_PAUSED = "true" takes the bot out of service without breaking Discord's link
       to it: the PING above still answers, so the endpoint stays verified, and every
       click or command gets this one private reply. Nothing reads or writes the sheet. */
    if (env.BOT_PAUSED === "true") {
      return json({ type: R.MESSAGE, data: {
        content: "TNN Bot is paused for now. Please check back later.", flags: EPHEMERAL
      } });
    }

    if (body.type === T.COMMAND && !hasRequiredRole(body, env)) {
      return json({ type: R.MESSAGE, data: {
        content: "Commands are for officers. Use the buttons on the pinned TNN Bot panel instead.",
        flags: EPHEMERAL
      } });
    }

    const panelForEveryone = env.PANEL_FOR_EVERYONE === "true";
    const commands = commandList({ panelForEveryone });

    /* Any use of the bot quietly brings the slash commands up to date, in this server
       and in every other one it is in, so a server it just joined or a newly added
       command needs nobody to do anything. Runs after the reply; never slows it down. */
    if (body.guild_id) {
      ctx.waitUntil(
        ensureAllGuilds(env.DISCORD_BOT_TOKEN, env.DISCORD_APP_ID, body.guild_id, commands)
          .catch((err) => console.error("command check failed", err))
      );
    }

    const cfg = config(env);
    const links = { signupUrl: cfg.formUrl, feedbackUrl: cfg.feedbackUrl, rankingsUrl: cfg.rankingsUrl };
    const reply = (content) => json({ type: R.MESSAGE, data: { content, flags: EPHEMERAL } });

    /* A half-pasted secret would otherwise throw here, and Discord would only show
       "This interaction failed" with no hint why. */
    let creds;
    try {
      creds = JSON.parse(env.GOOGLE_CREDENTIALS);
      if (!creds.client_email || !creds.private_key) throw new Error("incomplete");
    } catch (err) {
      console.error("GOOGLE_CREDENTIALS is missing or not the full service account JSON", err);
      return reply("The bot's Google credentials are missing or incomplete. An organizer needs to re-run `wrangler secret put GOOGLE_CREDENTIALS` with the whole service account JSON.");
    }
    const sheet = new Sheet(creds, env.SHEET_ID, cfg);
    // The Triton MMR sheet, for Nexus Points and the shop.
    const mmr = cfg.mmrSheetId ? new Sheet(creds, cfg.mmrSheetId, cfg) : null;

    /* Work slower than Discord's three second deadline: acknowledge now, finish in
       the background, and edit the real answer in when it is ready. */
    const later = (work) => {
      ctx.waitUntil(
        work()
          .then((text) => followUp(env.DISCORD_APP_ID, body.token, text))
          .catch((err) => followUp(env.DISCORD_APP_ID, body.token, explain(err)))
      );
      return defer();
    };

    /* The same, for a button that edits the message it is on (the shop's steps). */
    const inPlace = (work) => {
      ctx.waitUntil(
        (async () => {
          applyEvents(cfg, parseEvents(await sheet.readEvents(), cfg));
          return work();
        })()
          .then((answer) => followUp(env.DISCORD_APP_ID, body.token, answer))
          .catch((err) => followUp(env.DISCORD_APP_ID, body.token, explain(err)))
      );
      return deferUpdate();
    };

    /* Most of what follows touches the sheet. The schedule is read first, because
       it decides which signup tab to use. */
    const background = (work) => later(async () => {
      applyEvents(cfg, parseEvents(await sheet.readEvents(), cfg));
      return work();
    });

    if (body.type === T.COMPONENT) {
      const id = body.data?.custom_id;
      if (id === "rb:checkin") return background(() => checkIn(sheet, cfg, who(body)));
      if (id === "rb:status")  return background(() => amIIn(sheet, cfg, who(body)));
      if (id === "rb:events")  return background(async () => listEvents(cfg));
      if (id === "rb:mine")    return background(() => mySignups(sheet, cfg, who(body)));
      // The Nexus Shop: the panel button opens it privately; its own buttons then
      // turn that one message into the confirm step and the receipt.
      if (id === "rb:shop")    return background(() => shopView(sheet, mmr, cfg, who(body)));
      if (id?.startsWith("rb:buy:")) return inPlace(() => shopConfirm(sheet, mmr, cfg, who(body), id));
      if (id?.startsWith("rb:ok:"))  return inPlace(() => shopRedeem(sheet, mmr, cfg, who(body), id, body.message?.id || body.id));
      if (id === "rb:no") {
        return json({ type: R.UPDATE, data: { content: "Cancelled. Nothing was spent.", embeds: [], components: [] } });
      }
      return reply("I do not know that button.");
    }

    if (body.type === T.COMMAND) {
      const name = body.data?.name;
      const opts = optionMap(body);

      // The panel for one person, privately. No sheet, no posting, no organizer
      // check: anybody can summon it, and its buttons work like the pinned one's.
      if (name === "rb-bot") {
        return json({ type: R.MESSAGE, data: { ...panelMessage(cfg.opensMinutes, links), flags: EPHEMERAL } });
      }
      // PANEL_FOR_EVERYONE opens /panel to every member; the rest stay with officers.
      const organizerOnly = ["event-add", "event-remove", "checkin-for", "uncheckin", "attendance", "signups", "nexus-award", "nexus-enroll"]
        .concat(panelForEveryone ? [] : ["panel"]);
      if (organizerOnly.includes(name) && !(await isOrganizer(body, env))) return reply("Officers only.");

      if (name === "checkin") return background(() => checkIn(sheet, cfg, who(body)));
      if (name === "events") return background(async () => listEvents(cfg));
      if (name === "mysignups") return background(() => mySignups(sheet, cfg, who(body)));
      if (name === "nexus") return background(() => myNexus(sheet, cfg, who(body), undefined, mmr));
      if (name === "nexus-enroll") {
        return background(() => enrollCheckedIn(sheet, mmr, cfg, { ...opts, by: who(body).username }));
      }
      if (name === "nexus-award") {
        return background(() => awardCheckedIn(sheet, mmr, cfg, { ...opts, by: who(body).username }));
      }

      // Officers: put the panel up in this channel for everyone, and bring every
      // server's commands up to date now rather than on the next ten-minute check.
      if (name === "panel") {
        return later(async () => {   // needs no sheet, so a Google hiccup cannot stop it
          await postPanel(env.DISCORD_BOT_TOKEN, body.channel_id, cfg.opensMinutes, links);
          let note;
          try {
            resetCommandChecks();
            const results = Object.values(
              await ensureAllGuilds(env.DISCORD_BOT_TOKEN, env.DISCORD_APP_ID, body.guild_id, commands)
            );
            const updated = results.filter((r) => r === "synced").length;
            const failed = results.filter((r) => r === "failed").length;
            note = `Commands checked in ${results.length} server${results.length === 1 ? "" : "s"}` +
              (updated ? `, ${updated} updated` : ", all current") +
              (failed ? `; ${failed} could not be reached (see the Worker log).` : ".");
          } catch (err) {
            console.error(err);
            note = "Could not check the command lists; the Worker log has the detail.";
          }
          return `Panel posted. Pin it so everyone can find it. ${note}`;
        });
      }

      if (name === "event-add") {
        return background(() => addEvent(sheet, cfg, { ...opts, by: who(body).username }));
      }
      if (name === "event-remove") return background(() => removeEvent(sheet, cfg, opts));

      if (name === "checkin-for") {
        return background(() => checkInFor(sheet, cfg, {
          target: pickedMember(body, opts), name: opts.name || null, by: who(body).username
        }));
      }

      if (name === "uncheckin") {
        // With nothing picked, an organizer is undoing their own test check-in.
        const target = pickedMember(body, opts) || (opts.name ? null : who(body));
        return background(() => uncheck(sheet, cfg, {
          target, name: opts.name || null, by: who(body).username
        }));
      }

      if (name === "attendance") return background(() => attendance(sheet, cfg));
      if (name === "signups") return background(() => signups(sheet, cfg, opts));

      return reply("Unknown command.");
    }

    return json({ type: R.PONG });
  }
};
