// event-requests-client.js — event "request to join → organizer approves"
// flow, the exact analogue of club membership requests (club-details.js /
// clubs.js). A student creates events/{id}/eventRequests/{uid} (pending);
// an organizer approves — which writes the student's RSVP through the same
// paired-counter transaction used for waitlist promotion (capacity still
// enforced by firestore.rules) — or rejects. No Cloud Functions.
import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  deleteDoc,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { auth, db } from "./firebase-init.js";
import { todayStr } from "./utils.js";
import { RSVP_ERRORS, rsvpErrorMessage } from "./rsvp-client.js";

export { rsvpErrorMessage };

function reqError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/**
 * STUDENT: ask to attend an event. Creates a pending request unless already
 * registered or already requested. Mirrors club submitJoinRequest.
 */
export async function requestEventJoin(eventId) {
  const user = auth.currentUser;
  if (!user) throw reqError(RSVP_ERRORS.AUTH, "Sign in to request.");
  if (!eventId) throw reqError(RSVP_ERRORS.MISSING, "A valid event ID is required.");

  const eventRef = doc(db, "events", eventId);
  const eventSnap = await getDoc(eventRef);
  if (!eventSnap.exists()) throw reqError(RSVP_ERRORS.MISSING, "This event no longer exists.");
  const event = eventSnap.data() || {};
  if (typeof event.date === "string" && event.date && event.date < todayStr()) {
    throw reqError(RSVP_ERRORS.ENDED, "This event has already ended.");
  }

  const rsvpSnap = await getDoc(doc(db, "events", eventId, "rsvps", user.uid));
  if (rsvpSnap.exists()) throw reqError(RSVP_ERRORS.ALREADY_IN, "You're already registered.");

  const reqRef = doc(db, "events", eventId, "eventRequests", user.uid);
  const existing = await getDoc(reqRef);
  if (existing.exists()) return { already: true };

  await setDoc(reqRef, {
    userId: user.uid,
    userName: String(user.displayName || user.email || "Student"),
    userEmail: String(user.email || ""),
    status: "pending",
    requestedAt: serverTimestamp()
  });
  return { already: false };
}

/** STUDENT: withdraw my own pending request. */
export async function cancelEventRequest(eventId) {
  const user = auth.currentUser;
  if (!user) throw reqError(RSVP_ERRORS.AUTH, "Sign in first.");
  await deleteDoc(doc(db, "events", eventId, "eventRequests", user.uid));
  return { cancelled: true };
}

/**
 * ADMIN: approve a request — one transaction creates the student's RSVP
 * (paired +1 on rsvpCount, capacity enforced by the rules' admin branch) and
 * deletes the request. Same shape as adminPromoteWaitlistSpot.
 * Returns { approved, name?, reason? } — reason: "full" | "already" | "gone" | "legacy".
 */
export async function approveEventRequest(eventId, targetUid) {
  const user = auth.currentUser;
  if (!user) throw reqError(RSVP_ERRORS.AUTH, "Sign in first.");

  const eventRef = doc(db, "events", eventId);
  const reqRef = doc(db, "events", eventId, "eventRequests", targetUid);
  const rsvpRef = doc(db, "events", eventId, "rsvps", targetUid);

  return runTransaction(db, async (tx) => {
    const [eventSnap, reqSnap, rsvpSnap, profileSnap] = [
      await tx.get(eventRef),
      await tx.get(reqRef),
      await tx.get(rsvpRef),
      await tx.get(doc(db, "users", targetUid))
    ];
    if (!eventSnap.exists()) throw reqError(RSVP_ERRORS.MISSING, "This event no longer exists.");
    if (!reqSnap.exists()) return { approved: false, reason: "gone" };

    const event = eventSnap.data() || {};
    const req = reqSnap.data() || {};
    const targetName = String(req.userName || "a student");

    if (rsvpSnap.exists()) {
      tx.delete(reqRef); // already registered — clear the stale request
      return { approved: false, reason: "already", name: targetName };
    }

    const hasCounter = typeof event.rsvpCount === "number";
    if (!hasCounter) return { approved: false, reason: "legacy" };
    const currentCount = Math.max(0, event.rsvpCount);
    const capacity = Number(event.capacity) || 0;
    if (capacity > 0 && currentCount >= capacity) {
      return { approved: false, reason: "full", name: targetName };
    }

    const profile = profileSnap.exists() ? profileSnap.data() || {} : {};
    const email = String(req.userEmail || profile.email || "").trim().toLowerCase();

    tx.set(rsvpRef, {
      uid: targetUid,
      name: targetName,
      email,
      photo: String(profile.photoURL || profile.photo || ""),
      createdAt: serverTimestamp()
    });
    tx.update(eventRef, { rsvpCount: currentCount + 1 });
    tx.delete(reqRef);
    return { approved: true, name: targetName };
  });
}

/** ADMIN: reject a request (delete it). The student can request again later. */
export async function rejectEventRequest(eventId, targetUid) {
  const user = auth.currentUser;
  if (!user) throw reqError(RSVP_ERRORS.AUTH, "Sign in first.");
  await deleteDoc(doc(db, "events", eventId, "eventRequests", targetUid));
  return { rejected: true };
}

/**
 * ADMIN: every pending request across all events, for the Requests inbox.
 * Returns [{ eventId, uid, userName, userEmail, requestedAt }].
 */
export async function loadPendingEventRequests() {
  const snap = await getDocs(
    query(collectionGroup(db, "eventRequests"), where("status", "==", "pending"))
  );
  const rows = [];
  snap.forEach((d) => {
    const eventId = d.ref.parent?.parent?.id;
    if (!eventId) return;
    const data = d.data() || {};
    rows.push({
      eventId,
      uid: d.id,
      userName: data.userName || "Student",
      userEmail: data.userEmail || "",
      requestedAt: data.requestedAt || null
    });
  });
  return rows;
}

/** STUDENT: the set of event ids I have a pending request for. */
export async function loadMyRequestEventIds() {
  const user = auth.currentUser;
  if (!user) return new Set();
  try {
    const snap = await getDocs(
      query(collectionGroup(db, "eventRequests"), where("userId", "==", user.uid))
    );
    const ids = new Set();
    snap.forEach((d) => {
      const eventId = d.ref.parent?.parent?.id;
      if (eventId && (d.data().status || "pending") === "pending") ids.add(eventId);
    });
    return ids;
  } catch {
    return new Set();
  }
}
