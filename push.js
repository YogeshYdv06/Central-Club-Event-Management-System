/* Web Push subscription helper for MITSConnect.
 *
 * One module, three jobs:
 *   • probePushSupport()  — can this browser do Web Push at all?
 *   • enablePush(uid)     — ask permission, mint an FCM token, save it on
 *                           users/{uid}.fcmTokens (arrayUnion, so a student can
 *                           own several devices).
 *   • disablePush(uid)    — revoke the local token and drop it from the doc.
 *
 * The token itself never leaves Firestore: scripts/send-reminders.mjs reads
 * users/{uid}.fcmTokens for every RSVP'd attendee and fans out via the FCM
 * HTTP v1 API. No Cloud Functions, consistent with RSVP.md.
 */
import { getMessaging, getToken, deleteToken, isSupported } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-messaging.js";
import { arrayRemove, arrayUnion, doc, serverTimestamp, setDoc } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { app, auth, db } from "./firebase-init.js";
import { VAPID_KEY } from "./firebase-config.js";

/** Where a delivered notification should take the student. */
const OPEN_URL = "event-details.html?id=";

export async function probePushSupport() {
  if (typeof Notification === "undefined") return { ok: false, reason: "unsupported" };
  if (!("serviceWorker" in navigator)) return { ok: false, reason: "unsupported" };
  try {
    if (!(await isSupported())) return { ok: false, reason: "unsupported" };
  } catch {
    return { ok: false, reason: "unsupported" };
  }
  if (!VAPID_KEY) return { ok: false, reason: "no-vapid" };
  return { ok: true, permission: Notification.permission };
}

async function ensureServiceWorker() {
  // sw.js registers itself at page load (see firebase-init.js); this only
  // waits until it is active so getToken() can bind a subscription to it.
  const ready = await navigator.serviceWorker.ready;
  return ready;
}

/** Enable reminders for the signed-in user. Returns { ok, reason? }. */
export async function enablePush(uid) {
  const probe = await probePushSupport();
  if (!probe.ok) return { ok: false, reason: probe.reason };

  const user = auth.currentUser;
  if (!user || user.uid !== uid) return { ok: false, reason: "auth" };

  const permission = await Notification.requestPermission();
  if (permission !== "granted") return { ok: false, reason: "denied" };

  try {
    const registration = await ensureServiceWorker();
    const messaging = getMessaging(app);
    const token = await getToken(messaging, {
      vapidKey: VAPID_KEY,
      serviceWorkerRegistration: registration
    });
    if (!token) return { ok: false, reason: "token" };

    await setDoc(
      doc(db, "users", uid),
      {
        fcmTokens: arrayUnion(token),
        pushEnabled: true,
        pushUpdatedAt: serverTimestamp()
      },
      { merge: true }
    );
    // Remember which token belongs to THIS browser so disable is precise.
    try {
      localStorage.setItem("mitsconnect_fcm_token", token);
    } catch { /* private mode */ }
    return { ok: true, token };
  } catch (error) {
    console.error("enablePush failed:", error);
    return { ok: false, reason: "failed" };
  }
}

/** Turn reminders off on this device (keeps other devices' tokens intact). */
export async function disablePush(uid) {
  let localToken = null;
  try {
    localToken = localStorage.getItem("mitsconnect_fcm_token");
  } catch { /* private mode */ }

  try {
    const messaging = getMessaging(app);
    await deleteToken(messaging).catch(() => {});
  } catch { /* already gone */ }

  try {
    const updates = { pushEnabled: false, pushUpdatedAt: serverTimestamp() };
    if (localToken) updates.fcmTokens = arrayRemove(localToken);
    await setDoc(doc(db, "users", uid), updates, { merge: true });
  } catch (error) {
    console.error("disablePush failed:", error);
    return { ok: false };
  }

  try {
    localStorage.removeItem("mitsconnect_fcm_token");
  } catch { /* private mode */ }
  return { ok: true };
}

/** True when THIS device already holds a live subscription we saved. */
export function hasLocalToken() {
  try {
    return Boolean(localStorage.getItem("mitsconnect_fcm_token"));
  } catch {
    return false;
  }
}

/** URL a reminder payload should open — used by the sender script too. */
export function reminderUrlFor(eventId) {
  return `${OPEN_URL}${encodeURIComponent(eventId)}`;
}
