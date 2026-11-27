/* The slash commands, in one place. register.js sends them from Node for the very first
   setup; after that the Worker keeps every server's list matching this one by itself,
   so a new command goes live with a deploy and nobody needs the bot token. */

const MANAGE_EVENTS = String(1n << 33n);
const STRING = 3, USER = 6, NUMBER = 10;

const who = [
  { name: "member", description: "Their Discord account", type: USER },
  { name: "name", description: "Their name exactly as it is on the signup sheet", type: STRING }
];

/** The command list. With panelForEveryone (the PANEL_FOR_EVERYONE setting), /panel is
    shown to every member instead of only to those with Manage Events. */
export const commandList = ({ panelForEveryone = false } = {}) => [
  { name: "rb-bot", description: "Show the check-in panel with all its buttons (only you see it)", type: 1 },
  { name: "checkin", description: "Check yourself in for the Riftbound event", type: 1 },
  { name: "events", description: "Upcoming events, when check-in opens, and sign-up links", type: 1 },
  { name: "mysignups", description: "Which upcoming events you are signed up for", type: 1 },
  { name: "nexus", description: "How many Nexus Points you have", type: 1 },
  panelForEveryone
    ? { name: "panel", description: "Post the check-in panel in this channel for everyone", type: 1 }
    : { name: "panel", description: "Post the check-in panel in this channel for everyone (officers)", type: 1,
        default_member_permissions: MANAGE_EVENTS },
  { name: "event-add", description: "Schedule an event, or edit the one on that date (organizers)", type: 1,
    default_member_permissions: MANAGE_EVENTS,
    options: [
      { name: "date", description: "Event date, like 10/23 or 2026-10-23", type: STRING, required: true },
      { name: "start", description: "Start time, like 6:30pm or 18:30", type: STRING, required: true },
      { name: "end", description: "End time, like 9:30pm or 21:30", type: STRING, required: true },
      { name: "tab", description: "Signup tab, only if this event uses a different form", type: STRING },
      { name: "location", description: "Place name people see, like Price Center East. Type none to clear", type: STRING, max_length: 100 },
      { name: "address", description: "Where the location link goes: an address or a Google Maps link", type: STRING, max_length: 300 }
    ] },
  { name: "event-remove", description: "Take an event off the schedule (organizers)", type: 1,
    default_member_permissions: MANAGE_EVENTS,
    options: [
      { name: "date", description: "Date of the event to remove, like 10/23", type: STRING, required: true }
    ] },
  { name: "checkin-for", description: "Check somebody in by hand (organizers)", type: 1,
    default_member_permissions: MANAGE_EVENTS, options: who },
  { name: "uncheckin", description: "Undo a check-in; leave both blank to undo your own (organizers)", type: 1,
    default_member_permissions: MANAGE_EVENTS, options: who },
  { name: "attendance", description: "Who is checked in for the event (organizers)", type: 1,
    default_member_permissions: MANAGE_EVENTS },
  { name: "nexus-award", description: "Give Nexus Points to everyone checked in for an event (organizers)", type: 1,
    default_member_permissions: MANAGE_EVENTS,
    options: [
      { name: "points", description: "Points each, like 2. Negative takes points away", type: NUMBER, required: true },
      { name: "date", description: "Event date, like 11/13. Leave blank for the current or latest event", type: STRING },
      { name: "reason", description: "Shown in the ledger, like Volunteered. Defaults to Checked in", type: STRING, max_length: 80 }
    ] },
  { name: "nexus-enroll", description: "Add everyone checked in to Nexus Balances at 0 points, if not there yet (organizers)", type: 1,
    default_member_permissions: MANAGE_EVENTS,
    options: [
      { name: "date", description: "Event date, like 11/13. Leave blank for the current or latest event", type: STRING }
    ] },
  { name: "signups", description: "Who signed up for an event (organizers)", type: 1,
    default_member_permissions: MANAGE_EVENTS,
    options: [
      { name: "date", description: "Event date, like 11/13. Leave blank for the current or next event", type: STRING }
    ] }
];

/** The usual list, /panel for officers. register.js sends this one. */
export const COMMANDS = commandList();
