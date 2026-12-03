// Cloud-Function-free RSVP engine.
//
// Every RSVP toggle is ONE Firestore transaction that, in a single commit:
//
//   1. creates  events/{eventId}/rsvps/{uid}   (join)  or deletes it (cancel)
//   2. moves    events/{eventId}.rsvpCount     by exactly +1 / -1
//
// Because both writes land in the same commit, Firestore's optimistic
// concurrency turns `rsvpCount` into the capacity lock: two students racing for
// the last seat both read the same count, only one commit survives, the loser's
// transaction retries, re-reads the new count and is rejected as "full".
//
// firestore.rules is the server-side authority for this pair:
//   • a student may only change `rsvpCount` and never any other event field,
//   • the change must be exactly ±1 and paired (via getAfter/existsAfter) with
//     the caller's own RSVP document appearing / disappearing,
//   • the resulting count may never exceed `capacity` (0 = unlimited).
import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  where
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { auth, db } from "./firebase-init.js";
import { todayStr } from "./utils.js";

/** Stable error codes so every page can show the same message. */
export const RSVP_ERRORS = {
  FULL: "rsvp/full",
  ENDED: "rsvp/ended",
  MISSING: "rsvp/not-found",
  AUTH: "rsvp/unauthenticated",
  CONFLICT: "rsvp/conflict",
  WAITING: "waitlist/already-waiting",
  NOT_WAITING: "waitlist/not-waiting",
  ALREADY_IN: "rsvp/already-in",
  CHECKIN_INVALID: "checkin/invalid",
  CHECKIN_ALREADY: "checkin/already",
  CHECKIN_NO_RSVP: "checkin/no-rsvp"
};

function rsvpError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/** Maps a thrown error (ours or Firebase's) to user-facing copy. */
export function rsvpErrorMessage(error) {
  const code = error?.code || "";
  if (code === RSVP_ERRORS.FULL) return "This event is full.";
  if (code === RSVP_ERRORS.ENDED) return "This event has already ended.";
  if (code === RSVP_ERRORS.MISSING) return "This event no longer exists.";
  if (code === RSVP_ERRORS.AUTH) return "Sign in to register.";
  if (code === RSVP_ERRORS.CONFLICT) return "Your RSVP changed in another tab. Please try again.";
  if (code === RSVP_ERRORS.ALREADY_IN) return "You’re already registered for this event.";
  if (code === RSVP_ERRORS.NOT_WAITING) return "You’re not on this waitlist.";
  if (code === RSVP_ERRORS.CHECKIN_INVALID) return "Invalid check-in link. Ask the organizer for a fresh QR code.";
  if (code === RSVP_ERRORS.CHECKIN_ALREADY) return "You’re already checked in.";
  if (code === RSVP_ERRORS.CHECKIN_NO_RSVP) return "RSVP to this event first, then check in at the venue.";
  if (code === "permission-denied") return "Only college (@mitsgwl.ac.in) or mentor (@mitsgwalior.in) accounts can RSVP to campus events.";
  if (code === "unavailable") return "You’re offline. Reconnect and try again.";
  return "Could not update your RSVP. Please try again.";
}

/**
 * Toggle the signed-in user's RSVP for an event.
 * @param {string} eventId
 * @returns {Promise<{ going: boolean, count: number }>}
 */
export async function toggleEventRsvp(eventId) {
  const user = auth.currentUser;
  if (!user) throw rsvpError(RSVP_ERRORS.AUTH, "Sign in to register.");
  if (typeof eventId !== "string" || !eventId) {
    throw rsvpError(RSVP_ERRORS.MISSING, "A valid event ID is required.");
  }

  const email = String(user.email || "").trim().toLowerCase();
  const eventRef = doc(db, "events", eventId);
  const rsvpRef = doc(db, "events", eventId, "rsvps", user.uid);
  const rsvpsRef = collection(db, "events", eventId, "rsvps");

  // Events created before this feature have no counter. Derive the fallback
  // count BEFORE the transaction — Transaction.get does not accept queries in
  // the JS SDK; the first join seeds `rsvpCount` for good.
  let legacyCount = 0;
  const preEvent = await getDoc(eventRef);
  if (preEvent.exists() && typeof (preEvent.data() || {}).rsvpCount !== "number") {
    legacyCount = (await getDocs(rsvpsRef)).size;
  }

  return runTransaction(db, async (tx) => {
    /* ---- all reads first (Firestore requirement), then all writes ---- */
    const eventSnap = await tx.get(eventRef);
    if (!eventSnap.exists()) {
      throw rsvpError(RSVP_ERRORS.MISSING, "This event no longer exists.");
    }
    const event = eventSnap.data() || {};
    const date = typeof event.date === "string" ? event.date : "";
    if (date && date < todayStr()) {
      throw rsvpError(RSVP_ERRORS.ENDED, "This event has already ended.");
    }

    const rsvpSnap = await tx.get(rsvpRef);

    const hasCounter = typeof event.rsvpCount === "number";
    const currentCount = hasCounter ? Math.max(0, event.rsvpCount) : legacyCount;

    /* ---- cancel: delete my RSVP, release the seat ---- */
    if (rsvpSnap.exists()) {
      const nextCount = Math.max(0, currentCount - 1);
      tx.delete(rsvpRef);
      // Legacy events simply have no counter to keep in sync yet.
      if (hasCounter) tx.update(eventRef, { rsvpCount: nextCount });
      return { going: false, count: nextCount };
    }

    /* ---- join: claim a seat, then write both documents ---- */
    const capacity = Number(event.capacity) || 0;
    if (capacity > 0 && currentCount >= capacity) {
      throw rsvpError(RSVP_ERRORS.FULL, "This event is full.");
    }

    tx.set(rsvpRef, {
      uid: user.uid,
      name: String(user.displayName || email || "Student"),
      email,
      photo: String(user.photoURL || ""),
      createdAt: serverTimestamp()
    });
    const nextCount = currentCount + 1;
    tx.update(eventRef, { rsvpCount: nextCount });
    return { going: true, count: nextCount };
  });
}

/* ==================================================================== */
/* Waitlist — join when full, auto-claim the next free seat             */
/* ==================================================================== */

/**
 * Put the signed-in student on an event's waitlist.
 * @param {string} eventId
 * @returns {Promise<{ already: boolean }>}
 */
export async function joinWaitlist(eventId) {
  const user = auth.currentUser;
  if (!user) throw rsvpError(RSVP_ERRORS.AUTH, "Sign in to join the waitlist.");
  if (typeof eventId !== "string" || !eventId) {
    throw rsvpError(RSVP_ERRORS.MISSING, "A valid event ID is required.");
  }

  const email = String(user.email || "").trim().toLowerCase();
  const eventRef = doc(db, "events", eventId);
  const rsvpRef = doc(db, "events", eventId, "rsvps", user.uid);
  const waitRef = doc(db, "events", eventId, "waitlist", user.uid);

  return runTransaction(db, async (tx) => {
    const eventSnap = await tx.get(eventRef);
    if (!eventSnap.exists()) {
      throw rsvpError(RSVP_ERRORS.MISSING, "This event no longer exists.");
    }
    const event = eventSnap.data() || {};
    if (typeof event.date === "string" && event.date && event.date < todayStr()) {
      throw rsvpError(RSVP_ERRORS.ENDED, "This event has already ended.");
    }

    const [rsvpSnap, waitSnap] = [await tx.get(rsvpRef), await tx.get(waitRef)];
    if (rsvpSnap.exists()) {
      throw rsvpError(RSVP_ERRORS.ALREADY_IN, "Already registered.");
    }
    if (waitSnap.exists()) return { already: true };

    tx.set(waitRef, {
      uid: user.uid,
      name: String(user.displayName || email || "Student"),
      joinedAt: serverTimestamp()
    });
    return { already: false };
  });
}

/** Remove the signed-in student from an event's waitlist. */
export async function leaveWaitlist(eventId) {
  const user = auth.currentUser;
  if (!user) throw rsvpError(RSVP_ERRORS.AUTH, "Sign in first.");
  const waitRef = doc(db, "events", eventId, "waitlist", user.uid);

  return runTransaction(db, async (tx) => {
    const snap = await tx.get(waitRef);
    if (!snap.exists()) {
      throw rsvpError(RSVP_ERRORS.NOT_WAITING, "Not on the waitlist.");
    }
    tx.delete(waitRef);
    return { left: true };
  });
}

/**
 * Claim a free seat while waiting: one transaction creates my RSVP (paired
 * with the ordinary +1 counter rules) and deletes my waitlist entry.
 * Returns { claimed } — false when the event is still full or has ended.
 */
export async function claimWaitlistSpot(eventId) {
  const user = auth.currentUser;
  if (!user) throw rsvpError(RSVP_ERRORS.AUTH, "Sign in first.");

  const eventRef = doc(db, "events", eventId);
  const rsvpRef = doc(db, "events", eventId, "rsvps", user.uid);
  const waitRef = doc(db, "events", eventId, "waitlist", user.uid);
  const rsvpsRef = collection(db, "events", eventId, "rsvps");

  // Legacy (no-counter) seat counts resolve before the tx — Transaction.get
  // does not accept queries in the JS SDK.
  let legacyCount = 0;
  const preEvent = await getDoc(eventRef);
  if (preEvent.exists() && typeof (preEvent.data() || {}).rsvpCount !== "number") {
    legacyCount = (await getDocs(rsvpsRef)).size;
  }

  return runTransaction(db, async (tx) => {
    const [eventSnap, waitSnap, rsvpSnap] = [
      await tx.get(eventRef),
      await tx.get(waitRef),
      await tx.get(rsvpRef)
    ];
    if (!waitSnap.exists()) return { claimed: false };
    if (rsvpSnap.exists()) {
      // Already registered but still waiting — clean the stale entry up.
      tx.delete(waitRef);
      return { claimed: false, cleaned: true };
    }
    if (!eventSnap.exists()) {
      tx.delete(waitRef);
      return { claimed: false, cleaned: true };
    }
    const event = eventSnap.data() || {};
    if (typeof event.date === "string" && event.date && event.date < todayStr()) {
      tx.delete(waitRef);
      return { claimed: false, cleaned: true };
    }

    const hasCounter = typeof event.rsvpCount === "number";
    const currentCount = hasCounter ? Math.max(0, event.rsvpCount) : legacyCount;
    const capacity = Number(event.capacity) || 0;
    if (capacity > 0 && currentCount >= capacity) {
      return { claimed: false }; // still full — keep waiting
    }

    const email = String(user.email || "").trim().toLowerCase();
    tx.set(rsvpRef, {
      uid: user.uid,
      name: String(user.displayName || email || "Student"),
      email,
      photo: String(user.photoURL || ""),
      createdAt: serverTimestamp()
    });
    const nextCount = currentCount + 1;
    if (hasCounter) tx.update(eventRef, { rsvpCount: nextCount });
    tx.delete(waitRef);
    return { claimed: true, count: nextCount };
  });
}

/**
 * Sweep every event the signed-in student is waiting on and claim any seat
 * that has opened up. Returns the event ids that were claimed.
 * Safe to call often (pages poll every 30s + on tab focus).
 */
export async function autoClaimWaitlistSpots() {
  const user = auth.currentUser;
  if (!user) return [];
  let snap;
  try {
    snap = await getDocs(
      query(collectionGroup(db, "waitlist"), where("uid", "==", user.uid))
    );
  } catch {
    return []; // rules/network hiccup — try again next poll
  }
  const claimed = [];
  for (const d of snap.docs) {
    const eventId = d.ref.parent?.parent?.id;
    if (!eventId) continue;
    try {
      const result = await claimWaitlistSpot(eventId);
      if (result.claimed) claimed.push(eventId);
    } catch {
      /* full / ended / offline — keep waiting */
    }
  }
  return claimed;
}

/* ==================================================================== */
/* QR check-in at the venue                                             */
/* ==================================================================== */

/**
 * One-shot venue check-in: validates the venue code (legacy field compare,
 * otherwise rules-side via the admin-only adminData doc), proves
 * the student holds an RSVP, then writes their check-in document.
 * @param {string} eventId
 * @param {string} code — the venue code from the QR link
 */
export async function submitCheckin(eventId, code) {
  const user = auth.currentUser;
  if (!user) throw rsvpError(RSVP_ERRORS.AUTH, "Sign in to check in.");
  if (!eventId || !code) {
    throw rsvpError(RSVP_ERRORS.CHECKIN_INVALID, "Invalid check-in link.");
  }

  const email = String(user.email || "").trim().toLowerCase();
  const eventRef = doc(db, "events", eventId);
  const checkinRef = doc(db, "events", eventId, "checkins", user.uid);
  const rsvpRef = doc(db, "events", eventId, "rsvps", user.uid);

  // No admin bypass: scanning the QR proves you are at the venue, not that
  // you registered. Everyone — organizers included — must hold an RSVP
  // before the rules accept a check-in.
  return runTransaction(db, async (tx) => {
    const [eventSnap, checkinSnap, rsvpSnap] = [
      await tx.get(eventRef),
      await tx.get(checkinRef),
      await tx.get(rsvpRef)
    ];
    if (!eventSnap.exists()) {
      throw rsvpError(RSVP_ERRORS.MISSING, "This event no longer exists.");
    }
    // Legacy events still carry the code on the student-readable event doc —
    // compare here for a precise error. Migrated events keep it in the
    // admin-only adminData/checkin doc (students can't read that), so the
    // rules validate it instead — see venueCode() in firestore.rules.
    const stored = eventSnap.data().checkinCode || "";
    if (stored && String(stored) !== String(code)) {
      throw rsvpError(RSVP_ERRORS.CHECKIN_INVALID, "Invalid check-in link.");
    }
    if (checkinSnap.exists()) {
      throw rsvpError(RSVP_ERRORS.CHECKIN_ALREADY, "Already checked in.");
    }
    if (!rsvpSnap.exists()) {
      throw rsvpError(
        RSVP_ERRORS.CHECKIN_NO_RSVP,
        "RSVP for this event first, then scan the QR at the venue."
      );
    }

    tx.set(checkinRef, {
      uid: user.uid,
      name: String(user.displayName || email || "Student"),
      email,
      code: String(code),
      checkedInAt: serverTimestamp()
    });
    return { ok: true };
  }).catch(async (error) => {
    // Migrated events: the venue code is checked in rules — a denial after
    // our own pre-checks is almost always a wrong/expired code. But if the
    // RSVP disappeared between our read and the commit (cancelled in another
    // tab), report that instead of blaming the link.
    if (error && error.code === "permission-denied") {
      const stillRsvpd = await getDoc(rsvpRef).catch(() => null);
      if (stillRsvpd && !stillRsvpd.exists()) {
        throw rsvpError(
          RSVP_ERRORS.CHECKIN_NO_RSVP,
          "RSVP for this event first, then scan the QR at the venue."
        );
      }
      throw rsvpError(RSVP_ERRORS.CHECKIN_INVALID, "Invalid check-in link.");
    }
    throw error;
  });
}

/**
 * ADMIN: pull the longest-waiting student into a free seat immediately
 * (instead of waiting for their open page to auto-claim within ~30s).
 *
 * Same paired-counter transaction as claimWaitlistSpot, but the admin's
 * session writes the STUDENT's RSVP — allowed by the admin branch on
 * rsvp-create in firestore.rules, with seatsLeft() + counterMovedWithJoin()
 * still enforcing capacity. Waitlist docs carry only {uid,name,joinedAt}, so
 * the student's email is read from their users/{uid} profile (admin-readable).
 *
 * Returns { promoted, name?, reason? } where reason is
 * "empty" | "full" | "already" | "legacy".
 */
export async function adminPromoteWaitlistSpot(eventId) {
  const user = auth.currentUser;
  if (!user) throw rsvpError(RSVP_ERRORS.AUTH, "Sign in first.");

  const eventRef = doc(db, "events", eventId);
  const waitQuery = query(
    collection(db, "events", eventId, "waitlist"),
    orderBy("joinedAt"),
    limit(1)
  );

  // First waiting student resolves BEFORE the transaction — Transaction.get
  // does not accept queries in the JS SDK.
  const waitSnap = await getDocs(waitQuery);
  if (waitSnap.empty) return { promoted: false, reason: "empty" };
  const waitingDoc = waitSnap.docs[0];

  return runTransaction(db, async (tx) => {
    const eventSnap = await tx.get(eventRef);
    const stillWaiting = await tx.get(waitingDoc.ref);
    if (!stillWaiting.exists()) return { promoted: false, reason: "empty" };

    const waiting = waitingDoc.data() || {};
    const targetUid = waitingDoc.id;
    const targetName = String(waiting.name || "a student");

    const event = eventSnap.data() || {};
    const hasCounter = typeof event.rsvpCount === "number";
    if (!hasCounter) {
      // paired-counter rule branch 4 can only move an EXISTING counter.
      return { promoted: false, reason: "legacy" };
    }
    const currentCount = Math.max(0, event.rsvpCount);
    const capacity = Number(event.capacity) || 0;
    if (capacity > 0 && currentCount >= capacity) {
      return { promoted: false, reason: "full" };
    }

    const rsvpRef = doc(db, "events", eventId, "rsvps", targetUid);
    const [rsvpSnap, profileSnap] = [
      await tx.get(rsvpRef),
      await tx.get(doc(db, "users", targetUid))
    ];
    if (rsvpSnap.exists()) {
      // Already registered but still waiting — clean the stale entry up.
      tx.delete(waitingDoc.ref);
      return { promoted: false, reason: "already", name: targetName };
    }

    const profile = profileSnap.exists() ? profileSnap.data() || {} : {};
    const email = String(profile.email || "").trim().toLowerCase();

    tx.set(rsvpRef, {
      uid: targetUid,
      name: targetName,
      email,
      photo: String(profile.photoURL || profile.photo || ""),
      createdAt: serverTimestamp()
    });
    tx.update(eventRef, { rsvpCount: currentCount + 1 });
    tx.delete(waitingDoc.ref);
    return { promoted: true, name: targetName };
  });
}
