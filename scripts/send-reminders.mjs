#!/usr/bin/env node
/* send-reminders.mjs — Web Push fan-out for MITSConnect. NO Cloud Functions.
 *
 * Finds events whose reminder windows are due, resolves every RSVP'd
 * student's FCM tokens from users/{uid}.fcmTokens, sends a data-only push to
 * each, then stamps the event so the window never fires twice.
 *
 * Credentials (either one):
 *   FIREBASE_SERVICE_ACCOUNT   JSON string of a service account key
 *   GOOGLE_APPLICATION_CREDENTIALS   path to that JSON file
 * Without credentials in CI (process.env.CI) the script warns and exits 0 so
 * a scheduled workflow never goes red before secrets are configured.
 *
 * Usage:
 *   npm run reminders                 # send everything that is due
 *   npm run reminders -- --dry-run    # show what would be sent
 *   npm run reminders -- --test UID   # push a test message to one user
 *
 * Reminder windows (event start parsed as Asia/Kolkata, +05:30):
 *   24h  → "…is tomorrow"
 *    2h  → "…starts in 2 hours"
 * Both are marked per event in remindersSent.{h24h|h2h} so re-runs are safe.
 */
import admin from "firebase-admin";

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || "campushub-1d993";
const APP_ORIGIN = process.env.APP_ORIGIN || ""; // e.g. https://mitsconnect.web.app
const HOUR = 60 * 60 * 1000;
const WINDOWS = [
  { key: "h24h", lead: 24 * HOUR },
  { key: "h2h", lead: 2 * HOUR }
];

const args = process.argv.slice(2);
const DRY_RUN = args.includes("--dry-run");
const testIdx = args.indexOf("--test");
const TEST_UID = testIdx >= 0 ? args[testIdx + 1] : null;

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
  if (process.env.CI) {
    console.warn("[reminders] No service-account credentials configured — skipping (set FIREBASE_SERVICE_ACCOUNT).");
    process.exit(0);
  }
  console.error(
    "[reminders] Missing credentials.\n" +
      "  Set FIREBASE_SERVICE_ACCOUNT (JSON) or GOOGLE_APPLICATION_CREDENTIALS (path).\n" +
      "  See PUSH.md §2 for how to create the key."
  );
  process.exit(1);
}

admin.initializeApp({ credential, projectId: PROJECT_ID });
const db = admin.firestore();
const messaging = admin.messaging();

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/** Event start as epoch ms. date is YYYY-MM-DD, time is HH:MM (may be empty). */
function startMs(event) {
  const time = /^\d{1,2}:\d{2}$/.test(event.time || "") ? event.time : "09:00";
  const ms = Date.parse(`${event.date}T${time}:00+05:30`);
  return Number.isNaN(ms) ? null : ms;
}

function eventUrl(eventId) {
  const path = `event-details.html?id=${encodeURIComponent(eventId)}`;
  return APP_ORIGIN ? `${APP_ORIGIN.replace(/\/$/, "")}/${path}` : path;
}

/** "…is tomorrow" only when the IST calendar date really is tomorrow. */
function whenPhrase(event) {
  const istNow = new Date(Date.now() + 5.5 * HOUR);
  const eventDay = String(event.date || "");
  const todayIst = istNow.toISOString().slice(0, 10);
  const tomorrowIst = new Date(istNow.getTime() + 24 * HOUR).toISOString().slice(0, 10);
  if (eventDay === tomorrowIst) return `${event.title} is tomorrow`;
  if (eventDay === todayIst) return `${event.title} is later today`;
  return `${event.title} is coming up`;
}

function messageFor(event, windowKey) {
  const when =
    windowKey === "h2h" ? `${event.title} starts in 2 hours` : whenPhrase(event);
  const meta = [event.date, event.time || "TBA", event.location].filter(Boolean).join(" · ");
  return {
    title: when,
    body: meta,
    url: eventUrl(event.id),
    tag: `rem-${event.id}-${windowKey}`
  };
}

/** Data-only payload: our sw.js owns display (icon, tag, click target). */
function buildMessage(token, payload) {
  return {
    token,
    data: {
      title: payload.title,
      body: payload.body,
      url: payload.url,
      tag: payload.tag
    },
    // FCM HTTP v1: delivery priority lives under webpush.headers — not a
    // top-level `priority` field (unknown fields make v1 reject the message).
    webpush: {
      headers: {
        Urgency: "high",
        TTL: "86400"
      }
    }
  };
}

async function sendMulticast(tokens, payload) {
  const valid = [];
  const invalid = [];
  // Chunk to stay well under FCM's 500-token multicast limit.
  for (let i = 0; i < tokens.length; i += 400) {
    const chunk = tokens.slice(i, i + 400);
    const messages = chunk.map((token) => buildMessage(token, payload));
    const res = await messaging.sendEach(messages);
    res.responses.forEach((r, idx) => {
      if (r.success) {
        valid.push(chunk[idx]);
      } else {
        const code = r.error && r.error.code;
        if (
          code === "messaging/invalid-registration-token" ||
          code === "messaging/registration-token-not-registered"
        ) {
          invalid.push(chunk[idx]);
        } else {
          console.warn(`[reminders] send error (${code}):`, r.error && r.error.message);
          valid.push(chunk[idx]); // transient — keep the token, retry next run
        }
      }
    });
  }
  return { sent: valid.length, invalid };
}

async function tokensForAttendees(eventRef) {
  const rsvps = await eventRef.collection("rsvps").get();
  if (rsvps.empty) return { tokens: [], uidByToken: new Map() };

  const tokens = [];
  const uidByToken = new Map();
  const uids = rsvps.docs.map((d) => d.id);
  // getAll = one round-trip for the whole attendee list.
  const userRefs = uids.map((uid) => db.doc(`users/${uid}`));
  const users = await db.getAll(...userRefs);

  users.forEach((snap, i) => {
    if (!snap.exists) return;
    const list = snap.get("fcmTokens");
    if (!Array.isArray(list)) return;
    for (const token of list) {
      if (typeof token === "string" && token) {
        tokens.push(token);
        uidByToken.set(token, uids[i]);
      }
    }
  });
  return { tokens, uidByToken };
}

async function pruneInvalid(uidByToken, invalidTokens) {
  await Promise.all(
    invalidTokens.map((token) => {
      const uid = uidByToken.get(token);
      if (!uid) return null;
      return db
        .doc(`users/${uid}`)
        .update({ fcmTokens: admin.firestore.FieldValue.arrayRemove(token) })
        .catch(() => {});
    })
  );
}

/* ------------------------------------------------------------------ */
/* modes                                                               */
/* ------------------------------------------------------------------ */

async function runTest(uid) {
  const snap = await db.doc(`users/${uid}`).get();
  const tokens = snap.exists ? snap.get("fcmTokens") : null;
  if (!Array.isArray(tokens) || !tokens.length) {
    console.error(`[reminders] user ${uid} has no fcmTokens — enable reminders in Settings first.`);
    process.exit(1);
  }
  const payload = {
    title: "MITSConnect test reminder",
    body: "If you can read this, event reminders are working on this device.",
    url: APP_ORIGIN ? `${APP_ORIGIN}/Dashboard.html` : "Dashboard.html",
    tag: "mitsconnect-test"
  };
  const { sent, invalid } = await sendMulticast(tokens, payload);
  await pruneInvalid(new Map(tokens.map((t) => [t, uid])), invalid);
  console.log(`[reminders] test push sent to ${sent} device(s) of ${uid}.`);
}

async function runDue() {
  const now = Date.now();
  const today = new Date(now + 5.5 * HOUR).toISOString().slice(0, 10); // IST date
  const horizon = new Date(now + 3 * 24 * HOUR).toISOString().slice(0, 10);

  const snap = await db
    .collection("events")
    .where("date", ">=", today)
    .where("date", "<=", horizon)
    .get();

  let sentTotal = 0;
  let processed = 0;

  for (const doc of snap.docs) {
    const event = { id: doc.id, ...doc.data() };
    const start = startMs(event);
    if (start == null || start <= now) continue;

    const marks = event.remindersSent || {};
    for (const { key, lead } of WINDOWS) {
      const dueIn = start - now;
      if (dueIn > lead) continue;       // window not reached yet
      if (marks[key] != null) continue; // already sent for this event

      const { tokens, uidByToken } = await tokensForAttendees(doc.ref);
      if (!tokens.length) {
        // Nobody registered (yet) — don't stamp, retry next run so late
        // RSVPs inside the window still get the reminder.
        continue;
      }

      const payload = messageFor(event, key);
      if (DRY_RUN) {
        console.log(
          `[reminders] DRY-RUN ${key} · ${event.title} (${doc.id}) → ${tokens.length} device(s)`
        );
        continue;
      }

      const { sent, invalid } = await sendMulticast(tokens, payload);
      await pruneInvalid(uidByToken, invalid);
      processed += 1;
      sentTotal += sent;

      // Stamp AFTER the fan-out. Dot-path update touches only this window's
      // key, so if both 24h and 2h fire in one run neither stamp is clobbered
      // (a whole-map set would overwrite the sibling written moments earlier).
      await doc.ref.update({ [`remindersSent.${key}`]: admin.firestore.FieldValue.serverTimestamp() });
      console.log(`[reminders] sent ${key} · "${event.title}" → ${sent} device(s)`);
    }
  }

  if (!DRY_RUN) {
    console.log(`[reminders] done — ${sentTotal} push(es) across ${processed} event/window(s).`);
  }
}

try {
  if (TEST_UID) await runTest(TEST_UID);
  else await runDue();
} catch (error) {
  console.error("[reminders] failed:", error);
  process.exit(1);
}
