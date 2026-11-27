import test from "node:test";
import assert from "node:assert/strict";
import { checkIn, amIIn, checkInFor, uncheck, attendance, signups, eventDate } from "../src/logic.js";

const TODAY = eventDate("America/Los_Angeles");
const cfg = {
  tz: "America/Los_Angeles",
  signupTab: "Form Responses 1", attendanceTab: "Attendance",
  colName: "Name", colDiscord: "Discord",
  colVerifiedId: "Discord ID (verified)", colChecked: "Checked in",
  opensMinutes: 30,
  // An event running all of today (midnight to midnight), so check-in is open.
  events: [{ date: TODAY, start: 0, end: 0 }]
};

/** A spreadsheet that lives in memory and records what was written to it. */
function stubSheet(rows, header = ["Name", "Discord"]) {
  const log = [];
  return {
    marks: [], appended: [], log,
    async readSignups() {
      return { header: header.slice(), rows: rows.map((r, i) => ({ _line: i + 2, ...r })) };
    },
    async ensureAttendanceTab() { log.push("ensureTab"); },
    async alreadyIn(date) {
      const seen = new Set();
      this.appended.filter((a) => a[1] === date).forEach((a) => (a[5] === "undo" ? seen.delete(a[3]) : seen.add(a[3])));
      return seen;
    },
    async checkinsFor(date) {
      const out = new Map();
      this.appended.filter((a) => a[1] === date)
        .forEach((a) => (a[5] === "undo" ? out.delete(String(a[6])) : out.set(String(a[6]), a[2])));
      return out;
    },
    ported: [],
    async portRow(row, opts) { this.ported.push({ row, ...opts }); return 100 + this.ported.length; },
    async markRow(h, line, p) { this.marks.push({ line, ...p }); },
    async logAttendance(row) { this.appended.push(row); }
  };
}

test("a clean check-in ticks the row and logs attendance", async () => {
  const s = stubSheet([{ Name: "Ari", Discord: "arimain" }]);
  const out = await checkIn(s, cfg, { id: "284613901234567890", username: "arimain" });
  assert.match(out, /checked in for tonight as \*\*Ari\*\*/);
  assert.deepEqual(s.marks, [{ line: 2, checkedValue: TODAY, discordId: "284613901234567890" }]);
  assert.equal(s.appended.length, 1);
  assert.equal(s.appended[0][1], TODAY);
  assert.equal(s.appended[0][2], "Ari");
  assert.equal(s.appended[0][3], "284613901234567890");
  assert.equal(s.appended[0][5], "handle");
  assert.match(out, /saved your account ID/);   // tells them it gets faster next time
});

test("a second click is refused, not double-logged", async () => {
  const s = stubSheet([{ Name: "Ari", Discord: "arimain" }]);
  await checkIn(s, cfg, { id: "284613901234567890", username: "arimain" });
  const again = await checkIn(s, cfg, { id: "284613901234567890", username: "arimain" });
  assert.match(again, /already checked in/);
  assert.equal(s.appended.length, 1, "must not append a second attendance row");
  assert.equal(s.marks.length, 1, "must not re-stamp the signup row");
});

test("an ID match does not nag about saving the ID", async () => {
  const s = stubSheet([{ Name: "Luke Dinh", Discord: "539284017654321098" }]);
  const out = await checkIn(s, cfg, { id: "539284017654321098", username: "lukey" });
  assert.match(out, /Luke Dinh/);
  assert.doesNotMatch(out, /saved your account ID/);
  assert.equal(s.appended[0][5], "id");
});

test("no signup tells them exactly what the bot saw", async () => {
  const s = stubSheet([{ Name: "Ari", Discord: "arimain" }]);
  const out = await checkIn(s, cfg, { id: "771002938475610293", username: "stranger" });
  assert.match(out, /could not find a signup/);
  assert.match(out, /\*\*stranger\*\*/);
  assert.match(out, /771002938475610293/);
  assert.equal(s.appended.length, 0);
  assert.equal(s.marks.length, 0);
});

test("a name lookalike is surfaced but never checked in", async () => {
  const s = stubSheet([{ Name: "Alice Chen", Discord: "someoneelse" }]);
  const out = await checkIn(s, cfg, { id: "771002938475610293", username: "ac2027", globalName: "Alice Chen" });
  assert.match(out, /signup under \*\*Alice Chen\*\*/);
  assert.match(out, /cannot safely use/);
  assert.equal(s.marks.length, 0, "a name match must never write");
});

test("duplicate rows are refused rather than guessed", async () => {
  const s = stubSheet([{ Name: "A", Discord: "lucas" }, { Name: "B", Discord: "@lucas" }]);
  const out = await checkIn(s, cfg, { id: "612938475610293847", username: "lucas" });
  assert.match(out, /2 signup rows/);
  assert.equal(s.marks.length, 0);
});

test("a missing Discord column is reported as a config problem", async () => {
  const s = stubSheet([{ Name: "Ari" }], ["Name"]);
  const out = await checkIn(s, cfg, { id: "1", username: "ari" });
  assert.match(out, /no \*\*Discord\*\* column/);
});

test("an empty sheet does not crash", async () => {
  const s = { async readSignups() { return { header: [], rows: [] }; } };
  assert.match(await checkIn(s, cfg, { id: "1", username: "x" }), /looks empty/);
});

test("am I in reflects the log", async () => {
  const s = stubSheet([{ Name: "Ari", Discord: "arimain" }]);
  assert.match(await amIIn(s, cfg, { id: "284613901234567890" }), /Not yet/);
  await checkIn(s, cfg, { id: "284613901234567890", username: "arimain" });
  assert.match(await amIIn(s, cfg, { id: "284613901234567890" }), /Yes/);
});

test("organizer override works by name alone, for a walk-in with no account match", async () => {
  const s = stubSheet([{ Name: "Jun-Ting Chiang", Discord: "typo" }]);
  const out = await checkInFor(s, cfg, { target: null, name: "jun ting chiang", by: "brian" });
  assert.match(out, /Checked in \*\*Jun-Ting Chiang\*\*/);
  assert.equal(s.appended[0][5], "organizer");
  assert.match(s.appended[0][7], /added by brian/);
});

test("organizer override refuses an ambiguous name instead of picking one", async () => {
  const s = stubSheet([{ Name: "Alex Kim", Discord: "a" }, { Name: "Alex Kim", Discord: "b" }]);
  const out = await checkInFor(s, cfg, { target: null, name: "Alex Kim", by: "brian" });
  assert.match(out, /More than one signup/);
  assert.equal(s.marks.length, 0);
});

test("organizer override on somebody already in tonight does not double-log", async () => {
  const s = stubSheet([{ Name: "Ari", Discord: "a" }]);
  await checkInFor(s, cfg, { target: null, name: "Ari", by: "brian" });
  const out = await checkInFor(s, cfg, { target: null, name: "Ari", by: "brian" });
  assert.match(out, /already checked in/);
  assert.equal(s.marks.length, 1);
  assert.equal(s.appended.length, 1);
});

test("un-checkin undoes your own check-in so you can test again", async () => {
  const s = stubSheet([{ Name: "Ari", Discord: "arimain" }], ["Name", "Discord", "Checked in"]);
  const me = { id: "284613901234567890", username: "arimain" };
  await checkIn(s, cfg, me);
  const out = await uncheck(s, cfg, { target: me, name: null, by: "arimain" });
  assert.match(out, /Undid the check-in for \*\*Ari\*\*/);
  assert.deepEqual(s.marks.at(-1), { line: 2, checkedValue: "", discordId: "" });
  assert.equal(s.appended.at(-1)[5], "undo");
  assert.match(await amIIn(s, cfg, me), /Not yet/);
  assert.match(await checkIn(s, cfg, me), /You are checked in/, "can check in again after an undo");
});

test("un-checkin on somebody who is not in changes nothing", async () => {
  const s = stubSheet([{ Name: "Ari", Discord: "arimain" }]);
  const out = await uncheck(s, cfg, { target: null, name: "Ari", by: "brian" });
  assert.match(out, /not checked in/);
  assert.equal(s.marks.length, 0);
  assert.equal(s.appended.length, 0);
});

test("attendance counts only tonight, and respects undo", async () => {
  const s = stubSheet([{ Name: "Ari", Discord: "a" }, { Name: "Luke", Discord: "b" }, { Name: "Robbie", Discord: "c" }]);
  s.appended.push(
    ["t", TODAY, "Ari", "1", "a", "id", 2, ""],
    ["t", "2020-01-01", "Luke", "2", "b", "id", 3, ""],
    ["t", TODAY, "Robbie", "3", "c", "id", 4, ""],
    ["t", TODAY, "Robbie", "3", "c", "undo", 4, ""]
  );
  const out = await attendance(s, cfg);
  assert.match(out, /\*\*1 checked in/);
  assert.match(out, /1\. Ari/);
  assert.doesNotMatch(out, /Luke|Robbie/);
  assert.match(out, /3 signed up for this date/);
});

/* ---------- One form for every event: signups say which date ---------- */

const EVENT_COL = "Which event(date) are you signing up for?";
const dated = { ...cfg, colEvent: EVENT_COL, formUrl: "https://forms.example/x" };
const md = (iso) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;

test("check-in only counts signups for tonight's date", async () => {
  const s = stubSheet([
    { Name: "Ari (next week)", Discord: "arimain", [EVENT_COL]: "1/1/2099" },
    { Name: "Ari", Discord: "arimain", [EVENT_COL]: `Event on ${md(TODAY)}` }
  ], ["Name", "Discord", EVENT_COL]);
  const out = await checkIn(s, dated, { id: "1", username: "arimain" });
  assert.match(out, /checked in for tonight as \*\*Ari\*\*/, "two submissions, but only one for tonight");
  assert.equal(s.marks[0].line, 3);
});

test("a reworded event question: answers under either header count", async () => {
  const NEW_COL = "Which Event are you signing up for?";
  const both = { ...dated, colEvent: `${NEW_COL}|${EVENT_COL}` };
  const s = stubSheet([
    { Name: "Old", Discord: "oldform", [EVENT_COL]: md(TODAY) },
    { Name: "New", Discord: "newform", [NEW_COL]: `TNN ${md(TODAY)}` },
    { Name: "Elsewhere", Discord: "other", [NEW_COL]: "1/1/2099" }
  ], ["Name", "Discord", EVENT_COL, NEW_COL]);
  assert.match(await checkIn(s, both, { id: "1", username: "oldform" }), /checked in for tonight as \*\*Old\*\*/);
  assert.match(await checkIn(s, both, { id: "2", username: "newform" }), /checked in for tonight as \*\*New\*\*/);
  assert.match(await checkIn(s, both, { id: "3", username: "other" }), /signed you up with your details from before/);
});

test("signed up for another date: signed up for tonight from those details and checked in", async () => {
  const s = stubSheet([{ Name: "Ari", Discord: "arimain", [EVENT_COL]: "1/1/2099" }], ["Name", "Discord", EVENT_COL]);
  const out = await checkIn(s, dated, { id: "1", username: "arimain" });
  assert.match(out, /signed you up with your details from before and checked you in as \*\*Ari\*\*/);
  assert.equal(s.ported.length, 1);
  assert.equal(s.ported[0].row.Name, "Ari");
  assert.match(s.ported[0].event, /^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}(st|nd|rd|th)$/);
  assert.deepEqual(s.marks.map((m) => m.line), [101], "the check-in goes on the new row");
  assert.equal(s.appended[0][7], "signed up at check-in");
  assert.match(await checkIn(s, dated, { id: "1", username: "arimain" }), /already checked in/);
  assert.equal(s.ported.length, 1, "a second press does not sign them up again");
});

test("the same person's duplicate signups are not ambiguous; different names still are", async () => {
  const dup = stubSheet([{ Name: "Ari", Discord: "arimain" }, { Name: "ari", Discord: "@arimain" }]);
  assert.match(await checkIn(dup, cfg, { id: "1", username: "arimain" }), /checked in for tonight as \*\*ari\*\*/);
  assert.equal(dup.marks[0].line, 3, "the latest row");
  const two = stubSheet([{ Name: "Ari", Discord: "arimain" }, { Name: "Bea", Discord: "arimain" }]);
  assert.match(await checkIn(two, cfg, { id: "1", username: "arimain" }), /Found 2 signup rows/);
});

test("somebody the bot has never seen is sent to the signup form", async () => {
  const s = stubSheet([{ Name: "Ari", Discord: "arimain", [EVENT_COL]: md(TODAY) }], ["Name", "Discord", EVENT_COL]);
  const out = await checkIn(s, dated, { id: "9", username: "newbie" });
  assert.match(out, /not in the system yet\. Sign up here: <https:\/\/forms\.example\/x>/);
  assert.equal(s.ported.length, 0);
});

test("an organizer can still check in somebody who picked another date, and is told", async () => {
  const s = stubSheet([{ Name: "Ari", Discord: "arimain", [EVENT_COL]: "1/1/2099" }], ["Name", "Discord", EVENT_COL]);
  const out = await checkInFor(s, dated, { target: null, name: "Ari", by: "brian" });
  assert.match(out, /Checked in \*\*Ari\*\*.*different date/);
  assert.equal(s.appended.length, 1);
});

test("attendance's signup count is for tonight's date only", async () => {
  const s = stubSheet([
    { Name: "Ari", Discord: "a", [EVENT_COL]: md(TODAY) },
    { Name: "Luke", Discord: "b", [EVENT_COL]: "1/1/2099" }
  ], ["Name", "Discord", EVENT_COL]);
  assert.match(await attendance(s, dated), /1 signed up for this date/);
});

/* ---------- /signups ---------- */

test("signups lists tonight's signups once each, ticking who checked in", async () => {
  const s = stubSheet([
    { Name: "Bea", Discord: "beab", [EVENT_COL]: md(TODAY) },
    { Name: "Ari", Discord: "arimain", [EVENT_COL]: md(TODAY) },
    { Name: "Ari", Discord: "arimain", [EVENT_COL]: md(TODAY) },
    { Name: "Cy", Discord: "cy_", [EVENT_COL]: "1/1/2099" }
  ], ["Name", "Discord", EVENT_COL]);
  await checkIn(s, dated, { id: "1", username: "beab" });
  const out = await signups(s, dated);
  assert.match(out, /\*\*2 signed up for /);
  assert.match(out, /1\. Ari · arimain\n2\. Bea · beab ✅/);
  assert.doesNotMatch(out, /Cy/, "another date's signup is not listed");
  assert.match(out, /1 of them checked in/);
});

test("signups for another date, and a date nobody picked", async () => {
  const s = stubSheet([{ Name: "Cy", Discord: "cy_", [EVENT_COL]: "1/1/2099" }], ["Name", "Discord", EVENT_COL]);
  const out = await signups(s, dated, { date: "1/1/2099" });
  assert.match(out, /1 signed up for .*not on the schedule/);
  assert.match(out, /Cy · cy\\_/, "markdown in handles is escaped");
  assert.match(await signups(s, dated, { date: "2/2/2099" }), /Nobody has signed up/);
  assert.match(await signups(s, dated, { date: "someday" }), /could not read the date/);
});

/* ---------- Old signup tabs ---------- */

test("a signup on the old form is copied over and checked in on the new tab", async () => {
  const s = stubSheet([{ Name: "Ari", Discord: "arimain", _old: true, _line: "Old!5" }]);
  s.readSignups = async () => ({ header: ["Name", "Discord"], rows: [{ Name: "Ari", Discord: "arimain", _old: true, _line: "Old!5" }] });
  s.portRow = async (row) => { s.ported = row; return 9; };
  const out = await checkIn(s, cfg, { id: "1", username: "arimain" });
  assert.match(out, /checked in for tonight as \*\*Ari\*\*/);
  assert.equal(s.ported.Name, "Ari");
  assert.equal(s.marks[0].line, 9);
  assert.equal(s.appended[0][6], 9);
  assert.match(s.appended[0][7], /copied from Old/);
});

test("signed up on both forms: the new form's row wins instead of being ambiguous", async () => {
  const rows = [
    { Name: "Ari", Discord: "arimain", _line: 2 },
    { Name: "Ari", Discord: "arimain", _old: true, _line: "Old!5" }
  ];
  const s = stubSheet([]);
  s.readSignups = async () => ({ header: ["Name", "Discord"], rows });
  const out = await checkIn(s, cfg, { id: "1", username: "arimain" });
  assert.match(out, /checked in for tonight/);
  assert.equal(s.marks[0].line, 2);
  const s2 = stubSheet([]);
  s2.readSignups = async () => ({ header: ["Name", "Discord"], rows });
  assert.match(await checkInFor(s2, cfg, { target: null, name: "Ari", by: "brian" }), /Checked in \*\*Ari\*\*/);
  assert.equal(s2.marks[0].line, 2);
});
