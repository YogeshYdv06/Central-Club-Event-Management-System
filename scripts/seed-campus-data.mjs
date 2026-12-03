#!/usr/bin/env node
/* seed-campus-data.mjs — write the starter clubs & events into Firestore.
 *
 * The content lives in ../seed-data.js (shared with the admin-only
 * "Load starter clubs / events" buttons in the portal). This script is the
 * server-side path: it uses the Firebase Admin SDK, so it can run from CI
 * or a maintainer machine without a browser sign-in.
 *
 * Credentials (either one, same as scripts/send-reminders.mjs):
 *   FIREBASE_SERVICE_ACCOUNT         JSON string of a service account key
 *   GOOGLE_APPLICATION_CREDENTIALS   path to that JSON file
 *
 * Usage:
 *   npm run seed                    # create anything missing (idempotent)
 *   npm run seed:dry                # show what would be created
 *   node scripts/seed-campus-data.mjs --email you@mitsgwl.ac.in
 *   node scripts/seed-campus-data.mjs --uid <adminUid> --force
 *
 * Ownership: seeded events get createdBy = the admin's uid so that admin
 * can edit/delete them in the portal (rules: only the creator may). The
 * uid is resolved from --uid, or by looking up --email (default: the
 * portal's default admin address).
 *
 * Safety: existing documents are NEVER overwritten unless --force, and
 * even then live counters (rsvpCount, members, membersCount), ownership
 * (createdBy) and createdAt are preserved.
 */
import admin from "firebase-admin";
import { randomBytes } from "node:crypto";
import { ORGANIZER, STARTER_CLUBS, STARTER_EVENTS } from "../seed-data.js";

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || "campushub-1d993";
// Mirrors DEFAULT_ADMIN_EMAIL in firebase-init.js (browser module — not
// importable from Node, so the default is repeated here).
const DEFAULT_OWNER_EMAIL = "26ir1yo77@mitsgwl.ac.in";

const args = process.argv.slice(2);
const DRY_RUN = args.includes("--dry-run");
const FORCE = args.includes("--force");
const flagValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const OWNER_UID_FLAG = flagValue("--uid");
const OWNER_EMAIL = flagValue("--email") || DEFAULT_OWNER_EMAIL;

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

function loadCredential() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    return admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT));
  }
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    return admin.credential.applicationDefault();
  }
  return null;
}

const credential = loadCredential();
if (!credential) {
  console.error(
    "[seed] Missing credentials.\n" +
      "  Set FIREBASE_SERVICE_ACCOUNT (JSON) or GOOGLE_APPLICATION_CREDENTIALS (path).\n" +
      "  Firebase Console → Project settings → Service accounts → Generate new private key.\n" +
      "  No service account? Sign in to the portal as an admin and use the\n" +
      "  'Load starter clubs' / 'Load starter events' buttons instead."
  );
  process.exit(1);
}

admin.initializeApp({ credential, projectId: PROJECT_ID });
const db = admin.firestore();

async function resolveOwnerUid() {
  if (OWNER_UID_FLAG) return OWNER_UID_FLAG;
  try {
    const user = await admin.auth().getUserByEmail(OWNER_EMAIL);
    return user.uid;
  } catch (error) {
    console.error(
      `[seed] Could not resolve an owner uid for ${OWNER_EMAIL}: ${error.message}\n` +
        "  Pass --uid <adminUid> (or --email <signed-in admin email>) so seeded\n" +
        "  events belong to a real admin who can edit/delete them in the portal."
    );
    process.exit(1);
  }
}

/* ------------------------------------------------------------------ */
/* seeding                                                             */
/* ------------------------------------------------------------------ */

const ts = () => admin.firestore.FieldValue.serverTimestamp();

async function seedClubs() {
  let created = 0;
  let updated = 0;
  let skipped = 0;

  for (const club of STARTER_CLUBS) {
    const ref = db.collection("clubs").doc(club.id);
    const snap = await ref.get();
    const content = {
      ...club,
      leader: { name: ORGANIZER.name, email: ORGANIZER.email },
      contactPhone: "",
      whatsappUrl: ORGANIZER.whatsappUrl,
      updatedAt: ts()
    };

    if (snap.exists && !FORCE) {
      skipped += 1;
      console.log(`  = club ${club.id} (exists — skipped)`);
      continue;
    }
    if (DRY_RUN) {
      console.log(`  ${snap.exists ? "~" : "+"} club ${club.id} — ${club.name} [${club.cat}]`);
      snap.exists ? updated++ : created++;
      continue;
    }
    if (snap.exists) {
      // --force: refresh content only; live membership counters stay intact.
      await ref.update(content);
      updated += 1;
      console.log(`  ~ club ${club.id} (content refreshed)`);
    } else {
      await ref.set({ ...content, members: 0, membersCount: 0, createdAt: ts() });
      created += 1;
      console.log(`  + club ${club.id} — ${club.name} [${club.cat}]`);
    }
  }
  return { created, updated, skipped };
}

async function seedEvents(ownerUid) {
  let created = 0;
  let updated = 0;
  let skipped = 0;

  for (const ev of STARTER_EVENTS) {
    const ref = db.collection("events").doc(ev.id);
    const snap = await ref.get();
    const content = {
      ...ev,
      public: true,
      createdByName: ORGANIZER.name,
      organizer: { ...ORGANIZER }
    };

    if (snap.exists && !FORCE) {
      skipped += 1;
      console.log(`  = event ${ev.id} (exists — skipped)`);
      continue;
    }
    if (DRY_RUN) {
      console.log(`  ${snap.exists ? "~" : "+"} event ${ev.id} — ${ev.title} [${ev.cat}] ${ev.date}`);
      snap.exists ? updated++ : created++;
      continue;
    }
    if (snap.exists) {
      // --force: refresh content only. rsvpCount, createdBy and createdAt
      // are never touched, so RSVPs and ownership survive a re-seed.
      await ref.update(content);
      updated += 1;
      console.log(`  ~ event ${ev.id} (content refreshed)`);
    } else {
      await ref.set({
        ...content,
        rsvpCount: 0,
        createdBy: ownerUid,
        createdAt: ts()
      });
      // Venue QR check-in code, admin-only doc (same as the Post-event form).
      await ref.collection("adminData").doc("checkin").set({
        code: randomBytes(6).toString("hex")
      });
      created += 1;
      console.log(`  + event ${ev.id} — ${ev.title} [${ev.cat}] ${ev.date}`);
    }
  }
  return { created, updated, skipped };
}

function summarize(kind, { created, updated, skipped }) {
  const bits = [`${created} created`];
  if (updated) bits.push(`${updated} refreshed`);
  if (skipped) bits.push(`${skipped} already existed`);
  console.log(`[seed] ${kind}: ${bits.join(", ")}${DRY_RUN ? " (dry run — nothing written)" : ""}`);
}

const ownerUid = await resolveOwnerUid();
console.log(`[seed] project=${PROJECT_ID} owner=${ownerUid}${DRY_RUN ? " DRY-RUN" : ""}${FORCE ? " FORCE" : ""}`);
console.log("[seed] clubs:");
summarize("clubs", await seedClubs());
console.log("[seed] events:");
summarize("events", await seedEvents(ownerUid));
console.log("[seed] done. Everything is now live Firestore data — manage it from the portal.");
