// Offline tests for the starter content pipeline (no emulator, no network).
//
//   npm run test:seed
//
// Checks that every seeded club/event would satisfy firestore.rules, that
// the organizer contact is exactly what was requested, that the bundled
// backgrounds exist, and that the shared card renderers pick them up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  ORGANIZER,
  STARTER_CLUBS,
  STARTER_EVENTS,
  isValidLocalCover
} from "../seed-data.js";
import { clubCardHTML, clubCover } from "../clubs-ui.js";
import { eventCardHTML, eventCategory, eventCover } from "../events-ui.js";
import { isValidClubId, safeHttpUrl, esc } from "../utils.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CATEGORIES = new Set(["Technical", "Cultural", "Sports", "Literary", "Social", "General"]);
const THEMES = new Set(["blue", "purple", "green", "orange", "pink", "teal"]);

test("organizer contact matches the requested details", () => {
  assert.equal(ORGANIZER.name, "Yogesh Yadav");
  assert.equal(ORGANIZER.email, "26ir1yo77@gmail.com");
  assert.equal(
    ORGANIZER.whatsappUrl,
    "https://chat.whatsapp.com/D5Ljplrv6mIGYDekoPav2f?mode=gi_t"
  );
  // The WhatsApp link must survive the portal's URL sanitizer unchanged.
  assert.equal(safeHttpUrl(ORGANIZER.whatsappUrl), ORGANIZER.whatsappUrl);
});

test("starter clubs span every domain with unique, rule-valid ids", () => {
  const ids = new Set();
  const cats = new Set();
  for (const club of STARTER_CLUBS) {
    assert.ok(isValidClubId(club.id), `club id "${club.id}" must be a valid slug`);
    assert.ok(!ids.has(club.id), `duplicate club id ${club.id}`);
    ids.add(club.id);
    cats.add(club.cat);
    assert.ok(CATEGORIES.has(club.cat), `unknown category ${club.cat}`);
    assert.ok(THEMES.has(club.theme), `unknown theme ${club.theme}`);
    assert.ok(club.name.length >= 2 && club.name.length <= 80);
    assert.ok(club.desc.length >= 10 && club.desc.length <= 500);
  }
  assert.deepEqual([...cats].sort(), [...CATEGORIES].sort(), "all six domains covered");
});

test("starter events satisfy the event-create security rules", () => {
  const ids = new Set();
  const clubNames = new Set(STARTER_CLUBS.map((c) => c.name));
  const cats = new Set();
  for (const ev of STARTER_EVENTS) {
    assert.ok(!ids.has(ev.id), `duplicate event id ${ev.id}`);
    ids.add(ev.id);
    cats.add(ev.cat);
    // rules: title is string, 1..80 chars
    assert.equal(typeof ev.title, "string");
    assert.ok(ev.title.length > 0 && ev.title.length <= 80, `title length for ${ev.id}`);
    // rules: date is string (portal uses YYYY-MM-DD)
    assert.match(ev.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(!Number.isNaN(new Date(ev.date + "T00:00:00").getTime()));
    assert.match(ev.time, /^\d{2}:\d{2}$/);
    // rules: location is string, capacity is int >= 0
    assert.equal(typeof ev.location, "string");
    assert.ok(Number.isInteger(ev.capacity) && ev.capacity >= 0);
    // description fits the form's maxlength
    assert.ok(ev.description.length <= 400, `description too long for ${ev.id}`);
    assert.ok(clubNames.has(ev.club), `event ${ev.id} references unknown club "${ev.club}"`);
    assert.ok(CATEGORIES.has(ev.cat));
  }
  assert.deepEqual([...cats].sort(), [...CATEGORIES].sort(), "events cover all six domains");
});

test("every bundled background exists on disk and passes the path guard", () => {
  const covers = [
    ...STARTER_CLUBS.map((c) => c.localCover),
    ...STARTER_EVENTS.map((e) => e.localCover)
  ];
  for (const cover of covers) {
    assert.ok(isValidLocalCover(cover), `invalid cover path ${cover}`);
    assert.ok(existsSync(path.join(ROOT, cover)), `missing background file ${cover}`);
  }
});

test("localCover guard rejects traversal and foreign paths", () => {
  assert.equal(isValidLocalCover("assets/events/../../secrets.jpg"), false);
  assert.equal(isValidLocalCover("https://evil.example/x.jpg"), false);
  assert.equal(isValidLocalCover("assets/other/x.jpg"), false);
  assert.equal(isValidLocalCover("assets/events/bg-technical.jpg"), true);
});

test("club cards render the Firestore-provided background and organizer data", () => {
  for (const club of STARTER_CLUBS) {
    const seeded = {
      ...club,
      leader: { name: ORGANIZER.name, email: ORGANIZER.email },
      whatsappUrl: ORGANIZER.whatsappUrl,
      membersCount: 0
    };
    assert.equal(clubCover(seeded), club.localCover);
    const html = clubCardHTML(seeded, {});
    assert.ok(html.includes("has-cover"), `card for ${club.id} should carry a cover`);
    assert.ok(html.includes(club.localCover), `card for ${club.id} should reference its background`);
    assert.ok(html.includes(esc(club.name)));
    assert.ok(!html.includes("undefined"));
  }
  // No cover → classic gradient card, no inline style.
  const bare = clubCardHTML({ id: "plain-club", name: "Plain", cat: "Technical", desc: "A plain club." });
  assert.ok(!bare.includes("has-cover"));
  // javascript: URLs are never emitted.
  assert.equal(clubCover({ coverUrl: "javascript:alert(1)" }), "");
});

test("event cards resolve category and background from the seeded fields", () => {
  for (const ev of STARTER_EVENTS) {
    const cat = eventCategory(ev);
    assert.equal(cat, ev.cat.toLowerCase(), `category for ${ev.id}`);
    assert.equal(eventCover(ev), ev.localCover, `cover for ${ev.id}`);
    const html = eventCardHTML({ ...ev, rsvpCount: 0 }, { going: 0, capacity: ev.capacity });
    assert.ok(html.includes(ev.localCover), `card for ${ev.id} should reference its background`);
    assert.ok(html.includes(esc(ev.title)));
    assert.ok(!html.includes("undefined"));
  }
});
