# MITSConnect — Central Club & Event Management System

A Firebase-backed student portal for MITS Gwalior: browse clubs, request
membership, discover events and RSVP. Admins manage everything from the same
two pages — there is no separate admin panel.

## Pages

| File | Purpose |
| --- | --- |
| `index.html` | Sign-in (Student / Mentor tabs, Google auth) |
| `Dashboard.html` | Personal dashboard: quick stats, upcoming events, activity |
| `clubs.html` | Club directory — **student** card grid, or **admin** grid + management tools |
| `club-details.html` | Single club: info, WhatsApp invite/QR, join request |
| `events.html` | Event directory — **student** hero/grid/rail layout, or **admin** directory + management tools |
| `event-details.html` | Single event: full details; students request to join, organizers approve |
| `admin-students.html` | Student directory (admins): engaged students, CSV export |
| `settings.html` | Profile, account, and **Event reminders** (Web Push toggle) |

## What each role sees

**Student**

- `clubs.html` — hero banner, category chips, club cards (icon, tag, member
  count), "My Clubs" rail, club statistics, join CTA.
- `events.html` — hero banner, category chips and search, event cards with
  cover art, date/time/venue, attendee count and a **Request to Join** button,
  plus an "Upcoming Events" rail and "Event Categories" tiles. Requests show as
  *Requested* until an organizer approves them, then flip to *Registered*.

**Admin / organizer**

- `clubs.html` — keeps the classic club grid and adds inline management:
  *Create club*, *Join requests* (approve/reject), per-card *Edit club*,
  *View members* (with CSV export) and *Delete club*, plus the student
  directory link.
- `events.html` — keeps the classic event directory and adds inline
  management: *Post event*, **Join requests** (approve/reject student requests,
  with a live count badge), *Edit* / *Delete* on your own events,
  *View attendees* and *Download CSV*, together with event statistics.
  Approving a request registers the student (capacity still enforced).

Attendance and membership lists resolve full student details (roll number,
year, branch) from `users/{uid}` through `student-lookup.js`.

## Live data only — no sample content

The portal ships **no demo clubs or events** in Firestore. Both sections read
straight from Firestore and render whatever is stored there:

| Page | Read | Cards come from |
| --- | --- | --- |
| `clubs.html` | `collection(db, "clubs")` | one card per club document |
| `events.html` (student) | `query(collection(db, "events"), orderBy("date"))` | one card per event document |
| `events.html` (admin) | same query, live `onSnapshot` | one row per event document |

So the first time you sign in as an admin there is nothing to show but the
empty state ("No campus clubs yet. Use *Create club* above to add the first
one."). Create a club in **Clubs → Create club**, or post an event in
**Events → + Post event**, and the new document appears immediately as a card
in the same layout — the page even clears any active filters and spotlights the
card it just created. Students see the same card on their side as soon as the
document exists.

Fields the cards use (all optional except the ones the form requires):

- **Club**: `id`, `name`, `cat`, `desc`, `theme` (card colour), `icon` (Lucide
  name), `membersCount` / `members`, `leader`, `contactPhone`, `whatsappUrl`,
  `localCover` / `coverUrl` (optional card background).
- **Event**: `title`, `club`, `cat`, `date`, `time`, `location`, `capacity`,
  `rsvpCount` (transactional attendee counter, created as `0`), `description`,
  `createdBy`, `createdByName`, `organizer` (`{name, email, whatsappUrl}` —
  shown on the event page), `image` / `localCover` (cover background);
  attendee rows come from `events/{id}/rsvps`.

Every page still requires a real Google sign-in — there is no bypass.

## Starter clubs & events — seeded into the backend, never hardcoded

`seed-data.js` defines a starter set spanning **every domain** (Technical,
Cultural, Sports, Literary, Social, General): 7 clubs and 7 flagship events,
each led by **Yogesh Yadav** (`26ir1yo77@gmail.com`) with the campus WhatsApp
invite link, and each carrying a generated domain background from
`assets/events/bg-*.jpg`. The module is *data only* — no page renders it
directly. It is written **into Firestore** by either path:

1. **In the portal (no setup):** sign in as an admin (Mentor tab) and open
   **Clubs** and **Events** — an empty directory is seeded automatically on
   the first admin visit (once per browser). The **Load starter clubs** /
   **Load starter events** buttons re-run it manually at any time.
   The writes go through the ordinary client SDK and `firestore.rules`
   (`seed-firestore.js`), owned by the signed-in admin.
2. **From a terminal / CI:** `npm run seed` (or `npm run seed:dry` to preview)
   using `scripts/seed-campus-data.mjs` with the same service-account
   credentials as the reminders script (`FIREBASE_SERVICE_ACCOUNT` or
   `GOOGLE_APPLICATION_CREDENTIALS`). Events are owned by `--uid`, or the
   account behind `--email` (default: the portal's default admin).

Both paths are **idempotent** — documents whose id already exists are skipped,
never overwritten (the script's `--force` refreshes content but preserves
`rsvpCount`, membership counters, ownership and `createdAt`). Once seeded,
every club/event is an ordinary Firestore document: edit it (including its
background and WhatsApp link) or delete it from the admin UI like any other.
`npm run test:seed` validates the dataset offline against the rules'
constraints and the card renderers. `seed-preview.html` (`/seed-preview`)
renders the same dataset with the live card renderers so you can see the
backgrounds and layout without signing in — it never touches Firestore.

`preview-server.py` only maps friendly URLs to the real pages:

```bash
python3 preview-server.py 8000
# /              -> index.html (sign in)
# /clubs         -> clubs.html
# /clubs-admin   -> clubs.html (admin tools appear for admin accounts)
# /events        -> events.html
# /events-admin  -> events.html
```

## Waitlist (auto-promotion) & venue QR check-in

**Waitlist** — when an event is at capacity the card/button offers *Join
Waitlist* instead of a dead end. The entry lives in `events/{id}/waitlist/{uid}`
(ordered by `joinedAt`). Every portal page the student has open polls every 30s
(and on tab focus); the first free seat is claimed by `claimWaitlistSpot()` —
one transaction that creates the RSVP through the ordinary paired-counter rules
and deletes the waitlist entry, so capacity is still enforced by
`firestore.rules` exactly as before. Cancelling an RSVP therefore promotes the
next waiting student automatically as soon as their page notices.

**Venue QR check-in** — admins press *Check-in QR* on an event row to project a
QR code pointing at `event-details.html?id=…&checkin=CODE` (the code is minted
when the event is posted into the **admin-only** `events/{id}/adminData/checkin`
doc — never onto the readable event document — and rules validate scans
against it, with a legacy fallback for events pre-dating the move). An RSVP'd
student scans it with their phone camera, signs in
once — the link survives sign-in through the `?next=` return path — and their
check-in lands in `events/{id}/checkins/{uid}`. The RSVP requirement is absolute:
rules refuse a check-in without an RSVP **for admins too** — scanning proves you
are at the venue, not that you registered — and certificate issuance skips any
check-in row that has no RSVP. Organizers can remove a bad check-in with the ×
on the roster. The QR itself is drawn by a
vendored encoder (`assets/vendor/qrcode-generator.js`, MIT) rather than a
third-party CDN, so it renders even on flaky venue Wi-Fi; if it ever fails, the
modal falls back to showing the raw check-in link. The modal shows a live roster
and a one-click **Issue certificates** button that writes each attendee's
`users/{uid}/certificates` document (deterministic id `ev-{event}-{uid}`, so
re-running is idempotent) plus their credit totals.

Both features only *add* two subcollections to `firestore.rules`; the RSVP /
capacity rules were untouched by that change (later privacy/admin additions are
documented in the next section). Rule tests live in `tests/firestore.rules.test.js`
— 53 tests, run automatically on every PR by `.github/workflows/rules-tests.yml`
(or locally with `npm run test:rules`, requires Java).

## Sharing, privacy & admin controls

- **Short share links** — every event has a public `/e/{id}` URL (Netlify
  `_redirects` → event page). Cards and the event page share via the native
  share sheet, WhatsApp, or copy-link. Logged-out visitors get a read-only
  preview with a **Sign in to RSVP** CTA (the `?next=` path returns them to
  the event after sign-in). Static Open Graph tags give shared links a card.
- **Private events** — the post/edit form has a *Visible to everyone* checkbox
  (default on). Unchecking writes `public: false`; rules then restrict the
  event, its RSVPs, waitlist and check-ins to admins. Legacy events without the
  flag stay visible and are backfilled with `public: true` the next time an
  admin opens the Events page. Student queries use `where("public","==",true)`
  with a client-side sort, so **no composite index is needed**.
- **Admin waitlist controls** — the admin table shows `⏳ N waiting · Promote`
  per event; one click pulls the longest-waiting student into a free seat (the
  same paired-counter transaction as self-service claims; rules let admins write
  another student's RSVP and move the counter by exactly +1 — capacity is still
  enforced).
- **Test notification** — Settings → Event reminders → *Send test notification*
  proves the browser display path instantly. End-to-end FCM delivery is proven
  when the hourly cron fires for an event inside the 2h/24h windows.

## Setup

1. Create a Firebase project, enable **Google** sign-in under Authentication
   and add your deployment/preview hostname to *Authorized domains*.
2. Put the web app config in `firebase-config.js`.
3. Deploy the security rules: `npm install`, then `firebase deploy --only firestore:rules`.
   RSVPs need **no Cloud Functions**. Each toggle is one Firestore transaction in
   `rsvp-client.js` that writes the caller's `events/{id}/rsvps/{uid}` document
   and the event's `rsvpCount` counter in a single commit; `firestore.rules`
   proves the two writes happened together (`getAfter`/`existsAfter`) and refuses
   anything above `capacity`. See **[RSVP.md](RSVP.md)** for the full step-by-step
   design, deployment order and migration notes.
4. Add organizer emails to the `organizers` collection to grant admin access
   (the default addresses in `firebase-init.js` and `firestore.rules` are always admins).
   **Any `@mitsgwalior.in` address gets dual access** — its holder can choose
   Student or Mentor at sign-in and use either portal;
   deploy the site and Firestore rules for this access to take effect.
   > **Troubleshooting "Access Denied … not authorized for Mentor login":** the
   > toast names the exact email Google signed in with — if it isn't the one you
   > added, the account chooser picked a different account. If the email *is*
   > listed as an admin but still denied, the browser is running stale cached JS
   > (the PWA caches modules) or the host predates the change: redeploy, then
   > hard-refresh / clear the site data and sign in again.
5. Run the Firestore rules tests with `npm run test:rules`. The suite in
   `tests/firestore.rules.test.js` drives the same transaction the browser uses
   and asserts that capacity, the counter and the RSVP document cannot be
   forged (requires Java for the Firebase Emulator).
6. *(Optional)* **PWA + event reminders:** the portal is installable as a
   PWA (`manifest.json`, `sw.js`, icons) out of the box — no setup needed.
   To turn on Web Push reminders, paste a VAPID key into `firebase-config.js`
   and schedule `npm run reminders` (or enable the included GitHub Action).
   Full guide: **[PUSH.md](PUSH.md)**.

## Layout of the stylesheets

| File | Contents |
| --- | --- |
| `shell.css` | Shared student chrome: sidebar, top bar, hero, chips, right-rail panels, buttons, toast |
| `clubs.css` | Club cards, My Clubs list, admin toolbar/modals |
| `student-events.css` | Event cards, covers, upcoming rail, category tiles |
| `events.css` + `admin.css` | Classic event directory used by the admin view and the admin-only pages |
| `style.css` | Dashboard, club details |
