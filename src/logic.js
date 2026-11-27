/* What a check-in means. No Discord or Google types in here, so it can be tested
   against a stub sheet. */
import { findRow, normName } from "./match.js";

export function eventDate(tz = "America/Los_Angeles", d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit"
  }).format(d);
}
export const stamp = (tz = "America/Los_Angeles") =>
  new Date().toLocaleString("en-US", { timeZone: tz });

/* ---------- Reading dates and times people type ---------- */

/** "2026-10-23", "10/23/2026" or "10/23" (this year) → "2026-10-23", else null. */
export function parseEventDate(s, tz = "America/Los_Angeles", now = new Date()) {
  const v = String(s ?? "").trim();
  let y, m, d;
  let hit = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  if (hit) [, y, m, d] = hit.map(Number);
  else if ((hit = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(v))) {
    [m, d] = [Number(hit[1]), Number(hit[2])];
    y = hit[3] ? Number(hit[3].length === 2 ? "20" + hit[3] : hit[3]) : Number(eventDate(tz, now).slice(0, 4));
  } else return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "18:30", "6:30pm", "6:30 PM", "6pm" → minutes after midnight, else null. */
export function parseTime(s) {
  const v = String(s ?? "").trim().toLowerCase().replace(/\s+/g, "").replace(/\./g, "");
  const hit = /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?(am|pm)?$/.exec(v);
  if (!hit) return null;
  let h = Number(hit[1]);
  const min = Number(hit[2] ?? 0);
  if (min > 59) return null;
  if (hit[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (hit[3] === "pm" ? 12 : 0);
  } else if (!hit[2] || h > 23) return null;   // a bare "6" is too ambiguous
  return h * 60 + min;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Every date written in a form answer: "10/23", "10/23/2026", "2026-10-23",
    "Thursday, Oct 23rd", or several of them from a checkbox question. A date with no
    year gets the one that puts it closest to now, so a December signup for a January
    event lands in the right year. */
export function datesIn(text, tz = "America/Los_Angeles", now = new Date()) {
  const s = String(text ?? "");
  const today = eventDate(tz, now);
  const thisYear = Number(today.slice(0, 4));
  const out = new Set();
  const add = (y, m, d) => {
    if (y === null) {
      const near = [thisYear - 1, thisYear, thisYear + 1]
        .map((yy) => ({ yy, gap: Math.abs(Date.UTC(yy, m - 1, d) - Date.parse(today)) }))
        .sort((a, b) => a.gap - b.gap)[0];
      y = near.yy;
    }
    const t = new Date(Date.UTC(y, m - 1, d));
    if (t.getUTCMonth() === m - 1 && t.getUTCDate() === d) {
      out.add(`${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
    }
  };
  for (const h of s.matchAll(/(\d{4})-(\d{1,2})-(\d{1,2})/g)) add(+h[1], +h[2], +h[3]);
  for (const h of s.matchAll(/(?<![\d/-])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])/g)) {
    add(h[3] ? Number(h[3].length === 2 ? "20" + h[3] : h[3]) : null, +h[1], +h[2]);
  }
  for (const h of s.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/gi)) {
    add(h[3] ? +h[3] : null, MONTHS.indexOf(h[1].toLowerCase()) + 1, +h[2]);
  }
  return out;
}

export const hhmm = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/* ---------- The schedule ----------

   Times are compared as local wall-clock minutes encoded with Date.UTC, so "6:30 PM
   in Los Angeles" never has to become a real instant and daylight saving cannot
   shift it. An event is open for check-in from cfg.opensMinutes before its start
   until its end; an end earlier than the start means it runs past midnight. */

function wallNow(tz, now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit"
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
}
const wallAt = (date, minutes) => {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d, 0, minutes);
};
const fmt = (ms, opts) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...opts }).format(new Date(ms));
const fmtDay = (ms) => fmt(ms, { weekday: "short", month: "short", day: "numeric" });
const fmtTime = (ms) => fmt(ms, { hour: "numeric", minute: "2-digit" });

/** Sheet rows from the Events tab → events. Lenient, because an organizer may have
    typed into that tab by hand; rows that do not parse are skipped. */
export function parseEvents(rows, cfg, now = new Date()) {
  return rows.map((r) => ({
    date: parseEventDate(r[0], cfg.tz, now),
    start: parseTime(r[1]),
    end: parseTime(r[2]),
    tab: String(r[3] ?? "").trim(),
    address: String(r[6] ?? "").trim(),
    place: String(r[7] ?? "").trim(),
    _line: r._line
  })).filter((e) => e.date && e.start !== null && e.end !== null);
}

function timed(ev, cfg) {
  const start = wallAt(ev.date, ev.start);
  const end = wallAt(ev.date, ev.end > ev.start ? ev.end : ev.end + 24 * 60);
  return { ev, start, end, opens: start - cfg.opensMinutes * 60000 };
}

/** The event open for check-in now, the next one, and the last one that ended. */
export function schedule(cfg, now = new Date()) {
  const t = wallNow(cfg.tz, now);
  const list = (cfg.events || []).map((e) => timed(e, cfg)).sort((a, b) => a.start - b.start);
  return {
    t, list,
    active: list.find((x) => t >= x.opens && t < x.end) || null,
    next: list.find((x) => x.opens > t) || null,
    last: [...list].reverse().find((x) => x.end <= t) || null
  };
}

/** The event organizer tools and the attendance list mean: the open one, else one
    that ended within the last 12 hours, else the next, else the last. */
export function currentEvent(cfg, now = new Date()) {
  const s = schedule(cfg, now);
  if (s.active) return s.active;
  if (s.last && s.t - s.last.end < 12 * 3600000) return s.last;
  return s.next || s.last;
}

/** The location as one Discord link that does not unfurl into a big preview: the
    place name as the text, going to the address. The address can be a pasted Google
    Maps link, used as is, or plain text, turned into a Maps search. With only one of
    the two, it stands in for both. Empty string when neither is set. */
export function locationLink(address, place) {
  const clean = (v) => String(v ?? "").replace(/[<>]/g, "").trim();
  const a = clean(address), p = clean(place);
  if (!a && !p) return "";
  const isUrl = /^https?:\/\/\S+$/i.test(a);
  const search = (q) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
  const target = isUrl ? a : search(a || p);
  const label = (p || (isUrl ? "Map" : a)).replace(/([\[\]*_~`|\\])/g, "\\$1");
  return `📍 [${label}](<${target}>)`;
}
const linkFor = (ev) => locationLink(ev.address, ev.place);
const where = (x) => (linkFor(x.ev) ? ` · ${linkFor(x.ev)}` : "");

export function describe(x) {
  const day = fmtDay(x.start);
  const opensDay = fmtDay(x.opens);
  return {
    when: `${day}, ${fmtTime(x.start)} to ${fmtTime(x.end)}`,
    opens: opensDay === day ? fmtTime(x.opens) : `${fmtTime(x.opens)} on ${opensDay}`
  };
}

/** The date check-ins are filed under: the current event's, else today. */
const dayOf = (cfg, now) => currentEvent(cfg, now)?.ev.date || eventDate(cfg.tz, now);

/** The event date an organizer means: the date they typed, else the current event's. */
export const eventDay = (cfg, date, now = new Date()) =>
  date ? parseEventDate(date, cfg.tz, now) : dayOf(cfg, now);

/** Point the sheet at the current event's signup tab. Call before reading signups. */
export function applyEvents(cfg, events, now = new Date()) {
  cfg.events = events;
  const cur = currentEvent(cfg, now);
  if (cur?.ev.tab) cfg.signupTab = cur.ev.tab;
  return cfg;
}

/** One form serves every event, so each signup says which date it is for. These are
    the rows for `date`. A tab without that column (an older per-event form) counts
    every row, so those tabs keep working. */
/** COL_EVENT can name several columns, split by |, for a form whose event question
    was reworded: old answers sit under the old header, new ones under the new. */
export const eventCols = (cfg) => String(cfg.colEvent || "").split("|").map((c) => c.trim()).filter(Boolean);

export function rowsFor(header, rows, cfg, date, now = new Date()) {
  const cols = eventCols(cfg).filter((c) => header.includes(c));
  if (!cols.length) return { rows, byDate: false };
  return { rows: rows.filter((r) => cols.some((c) => datesIn(r[c], cfg.tz, now).has(date))), byDate: true };
}

const signUpHint = (cfg) => (cfg.formUrl ? ` Sign up here: <${cfg.formUrl}>` : "");

/** findRow, except that a member found on both the current form and an old one (they
    signed up again on the new form) is matched to the current form's row. The rules
    stay findRow's: still exactly one row, by ID or handle. */
function findSignup(rows, who, cols) {
  let hit = findRow(rows, who, cols);
  if (hit.status === "ambiguous" && hit.rows.some((r) => r._old)) {
    const fresh = findRow(rows.filter((r) => !r._old), who, cols);
    if (fresh.status === "matched") return fresh;
  }
  // The same person sent the form twice: every row points at their account and
  // carries the same name. Use their latest. Rows under different names stay
  // ambiguous, since somebody may have typed another person's handle.
  if (hit.status === "ambiguous") {
    const names = new Set(hit.rows.map((r) => normName(r[cols.name])));
    if (names.size === 1 && !names.has("")) {
      const fresh = hit.rows.filter((r) => !r._old);
      return { status: "matched", row: (fresh.length ? fresh : hit.rows).at(-1), by: hit.by };
    }
  }
  return hit;
}

/** "2026-11-13" as the form writes it: "Friday, November 13th". */
export function formDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long" })
    .formatToParts(new Date(Date.UTC(y, m - 1, d)));
  const part = (t) => day.find((p) => p.type === t).value;
  const th = d % 10 === 1 && d !== 11 ? "st" : d % 10 === 2 && d !== 12 ? "nd" : d % 10 === 3 && d !== 13 ? "rd" : "th";
  return `${part("weekday")}, ${part("month")} ${d}${th}`;
}

/** Sign somebody up for `date` from their earlier signup. Returns the new row. */
const autoSignup = (sheet, cfg, row, date) =>
  sheet.portRow(row, { event: formDate(date), timestamp: stamp(cfg.tz) });

/** Of several rows, the one on the current form if exactly one is. */
const onlyFresh = (list) => {
  const fresh = list.filter((r) => !r._old);
  return fresh.length === 1 && list.length > 1 ? fresh[0] : null;
};

/* ---------- Member check-in ---------- */

export async function checkIn(sheet, cfg, who, now = new Date()) {
  const s = schedule(cfg, now);
  if (!s.active) {
    if (s.next) return earlyCheckIn(sheet, cfg, who, s.next, now);
    return "Check-in is not open: no upcoming events are scheduled. An organizer can add one with `/event-add`.";
  }

  const date = s.active.ev.date;
  const { header, rows: all } = await sheet.readSignups();
  if (!header.length) return "The signup sheet looks empty. Ping an organizer.";
  for (const need of [cfg.colName, cfg.colDiscord]) {
    if (!header.includes(need)) {
      return `The signup tab has no **${need}** column. An organizer needs to fix the column names in the bot's settings.`;
    }
  }

  const cols = { name: cfg.colName, discord: cfg.colDiscord, verifiedId: cfg.colVerifiedId };
  const { rows, byDate } = rowsFor(header, all, cfg, date, now);
  const hit = findSignup(rows, who, cols);

  // Not signed up for tonight, but signed up before: the bot already knows them,
  // so sign them up from their earlier details and check them in.
  if (hit.status === "none" && byDate) {
    const known = findSignup(all, who, cols);
    if (known.status === "matched") {
      await sheet.ensureAttendanceTab();
      const nm = known.row[cfg.colName] || who.username;
      if ((await sheet.alreadyIn(date)).has(who.id)) {
        return `You are already checked in for tonight as **${nm}**. Nothing more to do.`;
      }
      const line = await autoSignup(sheet, cfg, known.row, date);
      await sheet.markRow(header, line, { checkedValue: date, discordId: who.id });
      await sheet.logAttendance([stamp(cfg.tz), date, nm, who.id, who.username, known.by, line, "signed up at check-in"]);
      return `You were not signed up for tonight, so I signed you up with your details from before and checked you in as **${nm}**. 🎉`;
    }
  }

  if (hit.status === "ambiguous") {
    return `Found ${hit.rows.length} signup rows that all point at your account, so I will not guess which one is yours. An organizer can clean that up and you can try again.`;
  }

  if (hit.status === "none") {
    const near = (hit.rows || []).map((r) => r[cfg.colName]).filter(Boolean);
    let t = `I could not find a signup for you, so you are not in the system yet.${signUpHint(cfg)} Then press **Check in** again.\n\n` +
      `Your Discord is **${who.username}** (ID \`${who.id}\`). The sheet matches on what you typed in the Discord box on the form, so if you signed up before under something else, that is the mismatch.`;
    if (near.length) {
      t += `\n\nThere ${near.length === 1 ? "is a signup" : "are signups"} under **${near.join("**, **")}**, but ${near.length === 1 ? "its" : "their"} Discord box does not point at your account, so I cannot safely use ${near.length === 1 ? "it" : "them"}.`;
    }
    return t + "\n\nOr ask an organizer to run `/checkin-for` for you.";
  }

  const row = hit.row;
  await sheet.ensureAttendanceTab();
  const seen = await sheet.alreadyIn(date);
  if (seen.has(who.id)) {
    return `You are already checked in for tonight as **${row[cfg.colName] || who.username}**. Nothing more to do.`;
  }

  // A signup from an old form is copied onto the current tab first, so every
  // check-in mark lives on the current tab.
  const line = row._old ? await sheet.portRow(row) : row._line;
  await sheet.markRow(header, line, { checkedValue: date, discordId: who.id });
  await sheet.logAttendance([
    stamp(cfg.tz), date, row[cfg.colName] || who.username, who.id, who.username, hit.by, line,
    row._old ? `copied from ${String(row._line).split("!")[0]}` : ""
  ]);
  return `You are checked in for tonight as **${row[cfg.colName] || who.username}**.` +
    (hit.by === "handle"
      ? `\n\nI matched you by your Discord handle and have saved your account ID to the sheet, so next event is instant.`
      : "");
}

/** Check in pressed before check-in opens. Somebody the bot knows (signed up for
    an earlier event under this Discord account) is signed up for the next event on
    the spot; somebody already signed up is told so; somebody new gets the form. */
async function earlyCheckIn(sheet, cfg, who, next, now) {
  const d = describe(next);
  const head = `Check-in is not open yet. The next event is **${d.when}**, and check-in opens at **${d.opens}**.` +
    (linkFor(next.ev) ? `\n${linkFor(next.ev)}` : "");
  const cols = { name: cfg.colName, discord: cfg.colDiscord, verifiedId: cfg.colVerifiedId };
  const previousTab = cfg.signupTab;
  cfg.signupTab = next.ev.tab || cfg.defaultTab;
  try {
    const { header, rows: all } = await sheet.readSignups();
    if (!header.includes(cfg.colName) || !header.includes(cfg.colDiscord)) return head;
    const { rows, byDate } = rowsFor(header, all, cfg, next.ev.date, now);
    if (findSignup(rows, who, cols).status !== "none") {
      return `${head}\n\nYou are signed up for it. Press **Check in** again once check-in opens.`;
    }
    const known = byDate ? findSignup(all, who, cols) : { status: "none" };
    if (known.status === "matched") {
      await autoSignup(sheet, cfg, known.row, next.ev.date);
      return `${head}\n\nYou were not signed up yet, so I signed you up as **${known.row[cfg.colName] || who.username}** ` +
        "with your details from before. Press **Check in** again once check-in opens.";
    }
    return `${head}\n\nYou are not signed up yet, and I do not have your details from an earlier event.` +
      `${signUpHint(cfg) || " Ask an organizer for the signup form."}`;
  } finally {
    cfg.signupTab = previousTab;
  }
}

export async function amIIn(sheet, cfg, who, now = new Date()) {
  await sheet.ensureAttendanceTab();
  const seen = await sheet.alreadyIn(dayOf(cfg, now));
  return seen.has(who.id)
    ? "Yes, you are checked in for tonight."
    : "Not yet. Hit **Check in** on the panel.";
}

/** Every upcoming event, ticked or crossed by whether this member signed up for it.
    Same matching as check-in: their account ID or Discord username, never a name. */
export async function mySignups(sheet, cfg, who, now = new Date()) {
  const s = schedule(cfg, now);
  const upcoming = s.list.filter((x) => x.end > s.t).slice(0, 10);
  if (!upcoming.length) return `No upcoming events are scheduled yet.${signUpHint(cfg)}`;

  // Events normally share one form's tab; read each tab once.
  const tabs = new Map();
  const previousTab = cfg.signupTab;
  try {
    for (const x of upcoming) {
      const tab = x.ev.tab || cfg.defaultTab;
      if (!tabs.has(tab)) {
        cfg.signupTab = tab;
        tabs.set(tab, await sheet.readSignups());
      }
    }
  } finally {
    cfg.signupTab = previousTab;
  }

  const cols = { name: cfg.colName, discord: cfg.colDiscord, verifiedId: cfg.colVerifiedId };
  let yes = 0;
  const lines = upcoming.map((x) => {
    const { header, rows: all } = tabs.get(x.ev.tab || cfg.defaultTab);
    const { rows } = rowsFor(header, all, cfg, x.ev.date, now);
    const signed = findRow(rows, who, cols).status !== "none";
    if (signed) yes++;
    return `${signed ? "✅" : "❌"} **${describe(x).when}**${x === s.active ? " · check-in open now" : ""}${where(x)}`;
  });

  const foundAnywhere = [...tabs.values()].some(({ rows }) => findRow(rows, who, cols).status !== "none");
  let tail;
  if (!foundAnywhere) {
    tail = `I could not find any signup under your Discord username **${who.username}**. ` +
      `If you did sign up, check the username you typed on the form.${signUpHint(cfg)}`;
  } else if (yes < upcoming.length) {
    tail = `Want to come to more?${signUpHint(cfg)}`;
  } else {
    tail = "You are signed up for everything coming up.";
  }
  return `**Your signups**\n${lines.join("\n")}\n\n${tail}`;
}

/* ---------- Organizer tools ---------- */

/** The signup row an organizer means: by name if given, else by the member's account. */
function pickRow(rows, cfg, { target, name }) {
  if (name) {
    const want = normName(name);
    const exact = rows.filter((r) => normName(r[cfg.colName]) === want);
    if (exact.length === 1) return { row: exact[0] };
    if (onlyFresh(exact)) return { row: onlyFresh(exact) };
    const loose = rows.filter((r) => normName(r[cfg.colName]).includes(want));
    if (loose.length === 1) return { row: loose[0] };
    if (!exact.length && onlyFresh(loose)) return { row: onlyFresh(loose) };
    return {
      error: exact.length > 1 || loose.length > 1
        ? `More than one signup matches "${name}". Use the exact name as it appears on the sheet.`
        : `No signup found under "${name}".`
    };
  }
  if (target) {
    const cols = { name: cfg.colName, discord: cfg.colDiscord, verifiedId: cfg.colVerifiedId };
    const hit = findSignup(rows, target, cols);
    if (hit.status !== "matched") {
      return { error: `No signup row points at ${target.username}. Pass \`name:\` as well to say which row is theirs.` };
    }
    return { row: hit.row };
  }
  return { error: "Give me a `member`, a `name`, or both." };
}

/** Find the row among this event's signups; failing that, among everyone's, and say
    so, because an organizer may knowingly check in somebody who signed up for
    another date. */
function pickForEvent(header, all, cfg, date, who, now) {
  const { rows, byDate } = rowsFor(header, all, cfg, date, now);
  const first = pickRow(rows, cfg, who);
  if (!first.error || !byDate) return { ...first, note: "" };
  const wider = pickRow(all, cfg, who);
  return wider.error ? first : { ...wider, note: " (their signup is for a different date)" };
}

/** Organizer check-in. Works outside the window too: walk-ins and fixes. */
export async function checkInFor(sheet, cfg, { target, name, by }, now = new Date()) {
  const date = dayOf(cfg, now);
  const { header, rows } = await sheet.readSignups();
  const { row, error, note } = pickForEvent(header, rows, cfg, date, { target, name }, now);
  if (error) return error;

  await sheet.ensureAttendanceTab();
  if ((await sheet.checkinsFor(date)).has(String(row._line))) {
    return `**${row[cfg.colName]}** is already checked in for ${date}. Nothing more to do.`;
  }

  const line = row._old ? await sheet.portRow(row) : row._line;
  await sheet.markRow(header, line, { checkedValue: date, discordId: target ? target.id : "" });
  await sheet.logAttendance([
    stamp(cfg.tz), date, row[cfg.colName], target ? target.id : "", target ? target.username : "",
    "organizer", line, `added by ${by}` + (row._old ? `, copied from ${String(row._line).split("!")[0]}` : "")
  ]);
  return `Checked in **${row[cfg.colName]}** for ${date}${note}.`;
}

/** Undo a check-in. The log stays append-only: an "undo" row cancels the earlier
    one, so the history of what happened is kept. */
export async function uncheck(sheet, cfg, { target, name, by }, now = new Date()) {
  const date = dayOf(cfg, now);
  const { header, rows } = await sheet.readSignups();
  const { row, error } = pickForEvent(header, rows, cfg, date, { target, name }, now);
  if (error) return error;

  await sheet.ensureAttendanceTab();
  if (!(await sheet.checkinsFor(date)).has(String(row._line))) {
    return `**${row[cfg.colName]}** is not checked in for ${date}, so there is nothing to undo.`;
  }

  const id = target?.id || String(row[cfg.colVerifiedId] ?? "").trim();
  await sheet.markRow(header, row._line, { checkedValue: "", discordId: "" });
  await sheet.logAttendance([
    stamp(cfg.tz), date, row[cfg.colName], id, target ? target.username : "", "undo", row._line, `undone by ${by}`
  ]);
  return `Undid the check-in for **${row[cfg.colName]}** on ${date}. They can check in again.`;
}

/** Who is in, from the log rather than the Checked in column: one signup row can
    cover several dates when the form allows picking more than one. */
export async function attendance(sheet, cfg, now = new Date()) {
  const date = dayOf(cfg, now);
  const { header, rows: all } = await sheet.readSignups();
  const { rows } = rowsFor(header, all, cfg, date, now);
  await sheet.ensureAttendanceTab();
  const names = [...(await sheet.checkinsFor(date)).values()].filter(Boolean).sort();
  const body = names.length ? names.map((n, k) => `${k + 1}. ${n}`).join("\n") : "Nobody yet.";
  return `**${names.length} checked in for ${date}**\n` +
    (body.length > 1800 ? body.slice(0, 1800) + "\n…" : body) +
    `\n\n${rows.length} signed up for this date.`;
}

/** Who signed up for an event, for organizers: the event on `date`, else the current
    one (as /attendance picks it). Duplicate form submissions are listed once, and a
    ✅ marks who has checked in. */
export async function signups(sheet, cfg, { date } = {}, now = new Date()) {
  let d, x;
  if (date) {
    d = parseEventDate(date, cfg.tz, now);
    if (!d) return `I could not read the date "${date}". Use something like \`10/23\` or \`2026-10-23\`.`;
    const ev = (cfg.events || []).find((e) => e.date === d);
    x = ev ? timed(ev, cfg) : null;
  } else {
    x = currentEvent(cfg, now);
    if (!x) return "No events are scheduled. Add one with `/event-add`, or give `/signups` a date.";
    d = x.ev.date;
  }

  const previousTab = cfg.signupTab;
  cfg.signupTab = x?.ev.tab || cfg.defaultTab;
  let header, all;
  try {
    ({ header, rows: all } = await sheet.readSignups());
  } finally {
    cfg.signupTab = previousTab;
  }
  const { rows, byDate } = rowsFor(header, all, cfg, d, now);

  await sheet.ensureAttendanceTab();
  const inLines = await sheet.checkinsFor(d);
  const esc = (v) => String(v ?? "").trim().replace(/([\[\]*_~`|\\>])/g, "\\$1");
  const seen = new Set();
  const people = [];
  for (const r of rows) {
    const name = String(r[cfg.colName] ?? "").trim();
    const handle = String(r[cfg.colDiscord] ?? "").trim();
    const key = `${name.toLowerCase()}|${handle.toLowerCase()}`;
    if (!name && !handle) continue;
    if (seen.has(key)) {
      if (inLines.has(String(r._line))) people.find((p) => p.key === key).checked = true;
      continue;
    }
    seen.add(key);
    people.push({ key, name, handle, checked: inLines.has(String(r._line)) });
  }
  people.sort((a, b) => (a.name || a.handle).localeCompare(b.name || b.handle, "en", { sensitivity: "base" }));

  const title = x ? describe(x).when : `${fmtDay(wallAt(d, 0))} (not on the schedule)`;
  const loc = x && linkFor(x.ev) ? `\n${linkFor(x.ev)}` : "";
  if (!people.length) return `**Nobody has signed up for ${title} yet.**${loc}`;

  const checked = people.filter((p) => p.checked).length;
  let body = "";
  for (const [k, p] of people.entries()) {
    const line = `${k + 1}. ${esc(p.name) || "(no name)"}${p.handle ? ` · ${esc(p.handle)}` : ""}${p.checked ? " ✅" : ""}\n`;
    if (body.length + line.length > 1600) { body += `…and ${people.length - k} more\n`; break; }
    body += line;
  }
  return `**${people.length} signed up for ${title}**${loc}\n${body}\n` +
    `${checked} of them checked in.` +
    (byDate ? "" : `\nHeads up: that signup tab has no event-date column, so every signup on it is listed.`);
}

/* ---------- Managing the schedule ---------- */

/** Add an event, or edit the one already on that date. */
export async function addEvent(sheet, cfg, { date, start, end, tab, location, address, by }, now = new Date()) {
  const d = parseEventDate(date, cfg.tz, now);
  if (!d) return `I could not read the date "${date}". Use something like \`10/23\` or \`2026-10-23\`.`;
  const s = parseTime(start);
  if (s === null) return `I could not read the start time "${start}". Use something like \`6:30pm\` or \`18:30\`.`;
  const e = parseTime(end);
  if (e === null) return `I could not read the end time "${end}". Use something like \`9:30pm\` or \`21:30\`.`;
  if (e === s) return "The start and end times are the same.";

  const useTab = String(tab ?? "").trim() || cfg.defaultTab;

  // Make sure the tab is there and has the columns check-in needs.
  const previousTab = cfg.signupTab;
  cfg.signupTab = useTab;
  let signups, byDate;
  try {
    const { header, rows } = await sheet.readSignups();
    const missing = [cfg.colName, cfg.colDiscord].filter((c) => !header.includes(c));
    if (!header.length || missing.length) {
      return `The tab **${useTab}** is missing the ${missing.length ? missing.map((c) => `**${c}**`).join(" and ") : "header"} column. Nothing was changed.`;
    }
    ({ rows: { length: signups }, byDate } = rowsFor(header, rows, cfg, d, now));
  } catch (err) {
    if (/Unable to parse range/i.test(String(err.message))) {
      return `There is no tab named **${useTab}** in the signup sheet. Check the spelling. Nothing was changed.`;
    }
    throw err;
  } finally {
    cfg.signupTab = previousTab;
  }

  const existing = (cfg.events || []).find((x) => x.date === d);
  // `location` is the place name people see, `address` is where its link goes. Left
  // blank, an edit keeps what it had; "none" clears it, and location:none clears both.
  const typed = (v) => String(v ?? "").trim();
  const cleared = (v) => /^(none|clear|-)$/i.test(typed(v));
  const place = cleared(location) ? "" : typed(location) || existing?.place || "";
  const addr = cleared(location) || cleared(address) ? "" : typed(address) || existing?.address || "";
  // The usual tab is stored blank, so renaming SIGNUP_TAB later carries every event along.
  const savedTab = useTab === cfg.defaultTab ? "" : useTab;
  await sheet.writeEvent(existing ? existing._line : null, [d, hhmm(s), hhmm(e), savedTab, "", by || "", addr, place]);

  const x = timed({ date: d, start: s, end: e }, cfg);
  const desc = describe(x);
  return `${existing ? "Updated" : "Scheduled"} **${desc.when}**.\n` +
    (place || addr ? `${locationLink(addr, place)}\n` : "") +
    `Check-in opens at **${desc.opens}** and closes when the event ends.\n` +
    (byDate
      ? `${signups} signed up for this date so far.`
      : `Heads up: the **${useTab}** tab has no ${eventCols(cfg).map((c) => `**${c}**`).join(" or ")} column, so every signup there counts for this event.`) +
    (x.end <= schedule(cfg, now).t ? `\n\nHeads up: that event is already over.` : "");
}

export async function removeEvent(sheet, cfg, { date }, now = new Date()) {
  const d = parseEventDate(date, cfg.tz, now);
  if (!d) return `I could not read the date "${date}". Use something like \`10/23\` or \`2026-10-23\`.`;
  const hits = (cfg.events || []).filter((x) => x.date === d);
  if (!hits.length) return `There is no event scheduled on ${d}.`;
  for (const h of hits) await sheet.clearEvent(h._line);
  return `Removed the event on **${describe(timed(hits[0], cfg)).when}**. Check-ins already recorded for it stay on the sheet.`;
}

/** What members see under /events and the Events button. */
export function listEvents(cfg, now = new Date()) {
  const s = schedule(cfg, now);
  const upcoming = s.list.filter((x) => x.end > s.t).slice(0, 10);
  const link = cfg.formUrl ? `\n\nSign up for any of them: [signup form](<${cfg.formUrl}>)` : "";
  if (!upcoming.length) return `No upcoming events are scheduled yet.`;
  const lines = upcoming.map((x) => {
    const d = describe(x);
    const state = x === s.active ? "check-in **open now**" : `check-in opens ${d.opens}`;
    return `**${d.when}**, ${state}${where(x)}`;
  });
  return `**Upcoming events**\n${lines.join("\n")}${link}`;
}
