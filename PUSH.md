# Web Push event reminders (no Cloud Functions)

How MITSConnect nudges a student's phone **hours before an event they RSVP'd
to** — while staying true to the project's "nothing but Firestore + rules"
architecture. The sender is a plain Node script, not a Cloud Function.

```
Settings ──enable──▶ fcm token saved on users/{uid}.fcmTokens
                              │
RSVP (existing transaction)   │
                              ▼
              scripts/send-reminders.mjs  (cron / GitHub Action / manual)
                              │  finds due windows, reads attendees' tokens
                              ▼
                    FCM HTTP v1  ──push──▶  sw.js shows the notification
                                                    │ tap
                                                    ▼
                                          event-details.html?id=…
```

---

## 0. What's in the box

| File | Role |
| --- | --- |
| `manifest.json` | PWA manifest — "Install app", standalone display, icons |
| `sw.js` | Service worker: offline shell + **displays** pushes + click routing |
| `push.js` | Browser side: permission → FCM token → save/remove on the user doc |
| `firebase-config.js` | `VAPID_KEY` export (the one value you must paste in) |
| `firebase-init.js` | Registers `sw.js` on every page boot |
| `settings.html/js/css` | "Event reminders" card (enable / status / disable) |
| `scripts/send-reminders.mjs` | The sender — windows, fan-out, token pruning, stamps |
| `assets/icons/*`, `assets/apple-touch-icon.png` | 192/512/maskable/Apple icons |

The PWA parts (manifest + service worker + icons) work **immediately**, no
setup: students get an installable app and an offline fallback page. Push has
two one-time setup steps below.

---

## 1. Enable Web Push in the Firebase Console (one time)

1. Firebase Console → **Project settings** → **Cloud Messaging** tab.
2. Under *Web Push certificates* → **Generate key pair**.
3. Copy the **Key pair** value into `firebase-config.js`:

```js
export const VAPID_KEY = "BKx5…paste…8Q";
```

Until this is done the Settings card honestly reports
*"Push isn't configured yet (missing VAPID key)"* — everything else still works.

---

## 2. Create a service-account key for the sender (one time)

The script authenticates like any Google server: a service account JSON.

1. Firebase Console → **Project settings** → **Service accounts** →
   **Generate new private key** (download `…-firebase-adminsdk-….json`).
2. **Never commit it.** It's already covered by `.gitignore`
   (`service-account*.json`). Hand it to the script either way:

```bash
# option A — path
GOOGLE_APPLICATION_CREDENTIALS=./service-account.json npm run reminders

# option B — inline JSON (what GitHub Actions uses)
FIREBASE_SERVICE_ACCOUNT='{"type":"service_account",…}' npm run reminders
```

The key only needs what the Admin SDK already has: Firestore read/write +
FCM send. No new IAM roles beyond the default service account.

---

## 3. Running the sender

```bash
npm run reminders:dry     # show what WOULD be sent (still needs credentials)
npm run reminders         # send everything that is due
npm run reminders -- --test UID    # push a test message to one user's devices
```

**Scheduling** — any of these works, pick one:

| Option | How |
| --- | --- |
| **GitHub Action** (included) | Add repo secret `FIREBASE_SERVICE_ACCOUNT` = the JSON. The workflow in `.github/workflows/reminders.yml` runs hourly. |
| **crontab** | `7 * * * * cd /path/to/repo && GOOGLE_APPLICATION_CREDENTIALS=… npm run reminders` |
| **Manual** | Run it after posting a big event; harmless to re-run (stamps make it idempotent). |

> The script exits **0** in CI when the secret is missing (warns and skips), so
> the workflow never goes red before you've configured it.

---

## 4. How the reminder windows work

An event's start is parsed as **Asia/Kolkata** (`date` + `time`, `+05:30`;
missing time defaults to 09:00). Two windows per event:

| Window | Fires when | Notification title |
| --- | --- | --- |
| `h24h` | ≤ 24 h before start | *"…is tomorrow"* |
| `h2h` | ≤ 2 h before start | *"…starts in 2 hours"* |

After a successful fan-out the script stamps the event:

```
events/{id}.remindersSent = { h24h: <Timestamp>, h2h: <Timestamp> }
```

* **Idempotent** — re-running never double-sends a stamped window.
* **Dot-path writes** — both windows can fire in one run without clobbering
  each other's stamp.
* **Self-rearming** — if a mentor *moves* the event, `events.js` clears
  `remindersSent` (via `deleteField()`) so the new date gets fresh reminders.
* **No attendees yet?** — the window is *not* stamped; the next run retries,
  so a student who RSVPs 90 minutes before the event still gets the 2 h ping.

### Who receives it

Only students with an RSVP document **and** at least one saved token:

```
events/{id}/rsvps/{uid}   →   users/{uid}.fcmTokens[]
```

Tokens are per-device (arrayUnion), so a phone and a laptop each get their own.
Dead tokens are pruned automatically: FCM answers
`registration-token-not-registered` → the script `arrayRemove`s them, so the
array never rots.

---

## 5. What the student sees

**Settings → Event reminders**

| State | Card says |
| --- | --- |
| VAPID key missing | setup instructions (console → paste key) |
| Unsupported browser | use Chrome/Edge/Firefox, or iOS 16.4+ home-screen |
| Permission blocked | how to re-allow in the address bar |
| Off | *Enable reminders* button |
| On | *Turn off reminders* button |

Tapping **Enable** runs `Notification.requestPermission()` → mints the FCM
token against `sw.js` → `users/{uid}.fcmTokens: arrayUnion(token)`.

**The notification itself** is built by `sw.js` (data-only payload, so the
service worker owns the styling): MITS logo icon, event title as headline,
`date · time · location` as body, one tag per event+window so duplicates
coalesce. Tapping it focuses the open portal window and navigates to the
event page — or opens a new one if nothing is running.

---

## 6. Security model (why this doesn't weaken anything)

* **Tokens are private.** `users/{uid}` is readable only by its owner and
  admins (existing rule) — one student can never read another's tokens.
* **Writes stay self-scoped.** The four new tests in
  `tests/firestore.rules.test.js` prove: save token on *own* profile ✅,
  someone else's ❌, smuggle `isAdmin`/`permissions` alongside ❌,
  outsider create ❌.
* **The sender runs as the service account** (Admin SDK) — it bypasses rules
  by design, like every backend. It only *reads* events/rsvps/users and
  *writes* `remindersSent` + prunes dead tokens.
* **Payloads are data-only.** No notification payload is ever sent by FCM, so
  there's no second display path to spoof — `sw.js` renders everything and
  only ever opens same-origin URLs.

Run the suite with `npm run test:rules` (needs Java for the emulator).

---

## 7. Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Card says "missing VAPID key" | Step 1 not done, or key pasted with quotes/spaces |
| `getToken` throws `invalid-vapid-key` | Wrong value — it's the *Key pair*, not the *Public key* |
| Test push sent, nothing appears | Browser notifications disabled at OS level; or iOS PWA not added to home screen |
| Reminders never fire from cron | Secret not set — check the Actions log for the "skipping" warning |
| Old events remind twice after edit | Expected only if date/time changed — that *re-arms* on purpose |
| Want to re-test a window | Clear the stamp: `events/{id}` → delete `remindersSent.h2h` |

---

## 8. Design notes / non-goals

* **Why not Cloud Functions?** Same answer as [RSVP.md](RSVP.md): this project
  deliberately has no backend code. A cron'd Node script is easier to debug,
  runs anywhere, and costs nothing at rest.
* **Why data-only pushes?** Full control over rendering and click routing in
  one file (`sw.js`), and no dependence on `fcm_options.link` being set right.
* **Foreground messages:** if the portal tab is open, the SW still receives
  the push (service workers run independently of tabs), so behaviour is
  identical whether the app is open or closed. An `onMessage` in-page toast
  would be a nice-to-have, not a requirement.
* **Not in scope (yet):** per-reminder preferences (e.g. "only 2 h"), digest
  mode for many RSVPs in one notification, quiet hours. The stamp/window
  machinery leaves room for all three.
