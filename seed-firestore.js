// seed-firestore.js — writes the starter clubs/events from seed-data.js INTO
// Firestore, through the signed-in admin's client SDK and the deployed
// security rules (no Admin SDK, no Cloud Function, no hardcoded rendering).
//
// Used by the admin-only "Load starter clubs" / "Load starter events"
// buttons. Idempotent: a document whose id already exists is skipped, so
// re-clicking never duplicates or overwrites live data. After seeding, the
// documents are ordinary backend rows — edit/delete them from the portal.
import { db } from "./firebase-init.js";
import {
  doc,
  getDoc,
  setDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { ORGANIZER, STARTER_CLUBS, STARTER_EVENTS } from "./seed-data.js";

/* ------------------------------------------------------------------ */
/* Auto-seed on first admin visit                                      */
/*                                                                     */
/* Called from the Dashboard, Clubs and Events pages. When an admin    */
/* opens a page, any MISSING starter documents are topped up once (per */
/* browser, via a localStorage guard) — even if the campus already has */
/* its own clubs/events. Idempotent: existing documents are never      */
/* touched, and students never trigger it — the security rules only    */
/* allow admins to create these anyway.                                */
/* ------------------------------------------------------------------ */

// v3 keys: the load is now an idempotent TOP-UP — it adds any missing starter
// documents alongside clubs/events the campus already created (an "only when
// empty" check wrongly skipped campuses that already had their own club).
// The guard is written only after a successful run, once per browser.
const AUTOSEED_CLUBS_KEY = "mitsconnect_autoseed_clubs_v3";
const AUTOSEED_EVENTS_KEY = "mitsconnect_autoseed_events_v3";

// Representative starter ids so the dashboard can detect whether the starter
// set is present from the data it already loaded (no extra reads).
export const STARTER_CLUB_ID = STARTER_CLUBS[0].id;
export const STARTER_EVENT_ID = STARTER_EVENTS[0].id;

/**
 * Add any missing starter clubs (once per browser). Existing clubs — including
 * ones the campus created itself — are never modified or removed. Returns the
 * {created, skipped, failed, firstError} result when a run happened, else null.
 */
export async function autoSeedClubsOnce(canSeed) {
  if (!canSeed) return null;
  try {
    if (localStorage.getItem(AUTOSEED_CLUBS_KEY)) return null;
  } catch {
    return null; // storage unavailable — the manual button still works
  }
  const result = await seedStarterClubs();
  if (result.created > 0 || (result.skipped > 0 && result.failed === 0)) {
    try { localStorage.setItem(AUTOSEED_CLUBS_KEY, "1"); } catch { /* ignore */ }
  }
  return result;
}

/** Same for events; the seeder needs the admin user for createdBy. */
export async function autoSeedEventsOnce(user, canSeed) {
  if (!canSeed || !user?.uid) return null;
  try {
    if (localStorage.getItem(AUTOSEED_EVENTS_KEY)) return null;
  } catch {
    return null;
  }
  const result = await seedStarterEvents(user);
  if (result.created > 0 || (result.skipped > 0 && result.failed === 0)) {
    try { localStorage.setItem(AUTOSEED_EVENTS_KEY, "1"); } catch { /* ignore */ }
  }
  return result;
}

/** One-line outcome for a seed result, for toasts/logs. */
export function seedOutcome(kind, result) {
  if (!result) return "";
  if (result.created > 0) {
    return `${result.created} starter ${kind} added to Firestore.`;
  }
  if (result.failed > 0) {
    return `Could not load starter ${kind}: ${result.firstError || "write failed"}. ` +
      "If this says 'permissions', sign in with the organizer college account.";
  }
  return `Starter ${kind} already exist — nothing to add.`;
}

/** Same 12-hex-char venue code the Post-event form mints (events.js). */
function newCheckinCode() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Creates every starter club that doesn't exist yet.
 * Returns { created, skipped, failed } counts.
 */
export async function seedStarterClubs() {
  let created = 0;
  let skipped = 0;
  let failed = 0;
  let firstError = "";

  for (const club of STARTER_CLUBS) {
    try {
      const ref = doc(db, "clubs", club.id);
      const existing = await getDoc(ref);
      if (existing.exists()) {
        skipped += 1;
        continue;
      }
      await setDoc(ref, {
        ...club,
        leader: { name: ORGANIZER.name, email: ORGANIZER.email },
        contactPhone: "",
        whatsappUrl: ORGANIZER.whatsappUrl,
        members: 0,
        membersCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      created += 1;
    } catch (error) {
      console.warn(`Seed club "${club.id}" failed:`, error);
      if (!firstError) firstError = error?.message || String(error);
      failed += 1;
    }
  }

  return { created, skipped, failed, firstError };
}

/**
 * Creates every starter event that doesn't exist yet, owned by the seeding
 * admin (rules require createdBy == request.auth.uid) and credited to the
 * organizer contact. Also mints the admin-only venue check-in code, exactly
 * like the Post-event form does.
 * Returns { created, skipped, failed } counts.
 */
export async function seedStarterEvents(user) {
  if (!user?.uid) throw new Error("Sign in as an admin before seeding events.");

  let created = 0;
  let skipped = 0;
  let failed = 0;
  let firstError = "";

  for (const ev of STARTER_EVENTS) {
    try {
      const ref = doc(db, "events", ev.id);
      const existing = await getDoc(ref);
      if (existing.exists()) {
        skipped += 1;
        continue;
      }
      await setDoc(ref, {
        ...ev,
        public: true,
        // Transactional RSVP counter — rules require it to start at 0.
        rsvpCount: 0,
        createdBy: user.uid,
        createdByName: ORGANIZER.name,
        organizer: { ...ORGANIZER },
        createdAt: serverTimestamp()
      });
      // Venue QR code lives in the admin-only doc, never on the event itself.
      await setDoc(doc(db, "events", ev.id, "adminData", "checkin"), {
        code: newCheckinCode()
      }).catch((err) => console.warn("venue code:", err));
      created += 1;
    } catch (error) {
      console.warn(`Seed event "${ev.id}" failed:`, error);
      if (!firstError) firstError = error?.message || String(error);
      failed += 1;
    }
  }

  return { created, skipped, failed, firstError };
}

/** Human-readable one-line summary for the toast. */
export function seedSummary(kind, { created, skipped, failed }) {
  const parts = [`${created} ${kind} added to Firestore`];
  if (skipped) parts.push(`${skipped} already existed`);
  if (failed) parts.push(`${failed} failed (check permissions)`);
  return parts.join(" · ");
}
