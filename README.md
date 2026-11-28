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
| `event-details.html` | Single event: full details and RSVP |
| `admin-students.html` | Student directory (admins): engaged students, CSV export |
| `settings.html` | Profile, account, and **Event reminders** (Web Push toggle) |

## What each role sees

**Student**

- `clubs.html` — hero banner, category chips, club cards (icon, tag, member
  count), "My Clubs" rail, club statistics, join CTA.
- `events.html` — hero banner, category chips and search, event cards with
  cover art, date/time/venue, attendee count and a Register button, plus an
  "Upcoming Events" rail and "Event Categories" tiles.

**Admin / organizer**

- `clubs.html` — keeps the classic club grid and adds inline management:
  *Create club*, *Join requests* (approve/reject), per-card *Edit club*,
  *View members* (with CSV export) and *Delete club*, plus the student
  directory link.
- `events.html` — keeps the classic event directory and adds inline
  management: *Post event*, *Edit* / *Delete* on your own events,
  *View attendees* and *Download CSV*, together with event statistics.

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

## Demo mode (opt-in, no sign-in)

Open **`Dashboard.html?demo=1`** (or click *Explore the demo* on the sign-in
page) to browse the student portal with built-in sample data — no Google
account, no popup, works inside an iframe. Demo mode is tab-local
(`sessionStorage`): it never reads or writes Firestore, never changes
`firestore.rules`, and shows a fixed *Demo mode* pill with an **Exit demo**
button. Every page's auth gate (dashboard, clubs, events, certificates,
settings, club & event details) falls back to the sample data when the flag is
set; RSVPs and join requests only flip local state. Signing in with a real
account clears the flag automatically.

Fields the cards use (all optional except the ones the form requires):

- **Club**: `id`, `name`, `cat`, `desc`, `theme` (card colour), `icon` (Lucide
  name), `membersCount` / `members`, `leader`, `contactPhone`, `whatsappUrl`.
- **Event**: `title`, `club`, `cat`, `date`, `time`, `location`, `capacity`,
  `rsvpCount` (transactional attendee counter, created as `0`), `description`,
  `createdBy`, `createdByName`; attendee rows come from `events/{id}/rsvps`.

Every page still requires a real Google sign-in — there is no bypass.

`preview-server.py` only maps friendly URLs to the real pages:

```bash
python3 preview-server.py 8000
# /              -> index.html (sign in)
# /clubs         -> clubs.html
# /clubs-admin   -> clubs.html (admin tools appear for admin accounts)
# /events        -> events.html
# /events-admin  -> events.html
```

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
   (the address in `firebase-init.js` is always an admin).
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
