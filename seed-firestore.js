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
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { ORGANIZER, STARTER_CLUBS, STARTER_EVENTS } from "./seed-data.js";

/* ------------------------------------------------------------------ */
/* Auto-seed on first admin visit                                      */
/*                                                                     */
/* Called from the Dashboard, Clubs and Events pages. When an admin    */
/* opens a page and the collection is EMPTY, the starter content is    */
/* written once (per browser, via a localStorage guard). Idempotent:   */
/* existing documents are never touched, and students never trigger    */
/* it — the security rules only allow admins to create these anyway.   */
/* ------------------------------------------------------------------ */

const AUTOSEED_CLUBS_KEY = "mitsconnect_autoseed_clubs";
const AUTOSEED_EVENTS_KEY = "mitsconnect_autoseed_events";

/**
 * Seed clubs if the directory is empty. Pass knownEmpty=true when the
 * caller already holds an empty snapshot (saves a read). Returns the
 * {created, skipped, failed} result when something was created, else null.
 */
export async function autoSeedClubsIfEmpty(isAdmin, knownEmpty = false) {
  if (!isAdmin) return null;
  try {
    if (localStorage.getItem(AUTOSEED_CLUBS_KEY)) return null;
    if (!knownEmpty) {
      const snap = await getDocs(collection(db, "clubs"));
      if (!snap.empty) return null;
    }
    localStorage.setItem(AUTOSEED_CLUBS_KEY, "1");
  } catch {
    return null; // storage/read unavailable — the manual button still works
  }
  try {
    const result = await seedStarterClubs();
    return result.created > 0 ? result : null;
  } catch (error) {
    console.warn("Auto-seed clubs failed:", error);
    return null;
  }
}

/** Same for events; the seeder needs the admin user for createdBy. */
export async function autoSeedEventsIfEmpty(user, isAdmin, knownEmpty = false) {
  if (!isAdmin || !user?.uid) return null;
  try {
    if (localStorage.getItem(AUTOSEED_EVENTS_KEY)) return null;
    if (!knownEmpty) {
      const snap = await getDocs(collection(db, "events"));
      if (!snap.empty) return null;
    }
    localStorage.setItem(AUTOSEED_EVENTS_KEY, "1");
  } catch {
    return null;
  }
  try {
    const result = await seedStarterEvents(user);
    return result.created > 0 ? result : null;
  } catch (error) {
    console.warn("Auto-seed events failed:", error);
    return null;
  }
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
      failed += 1;
    }
  }

  return { created, skipped, failed };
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
      failed += 1;
    }
  }

  return { created, skipped, failed };
}

/** Human-readable one-line summary for the toast. */
export function seedSummary(kind, { created, skipped, failed }) {
  const parts = [`${created} ${kind} added to Firestore`];
  if (skipped) parts.push(`${skipped} already existed`);
  if (failed) parts.push(`${failed} failed (check permissions)`);
  return parts.join(" · ");
}
