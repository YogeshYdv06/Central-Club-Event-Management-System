// CampusConnect events page.
//
// Students get the redesigned Student Portal Events view (hero with 3D calendar,
// category filters, illustrated event cards, upcoming rail, 3x2 category tiles,
// and notifications/user menus). Admins who sign in via the Mentor tab keep the
// classic event directory with inline management (post, edit, delete, attendees, CSV).
import { auth, db, checkIsAdmin } from "./firebase-init.js";
import { ensureStudentProfile } from "./student-profile.js";
import {
  collection,
  collectionGroup,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  orderBy,
  serverTimestamp,
  where
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js";
import { loadStudentProfiles, findProfile, yearLabel } from "./student-lookup.js";
import {
  toggleEventRsvp,
  rsvpErrorMessage,
  joinWaitlist,
  leaveWaitlist,
  autoClaimWaitlistSpots,
  adminPromoteWaitlistSpot
} from "./rsvp-client.js?v=20261202b";
import {
  isDemoMode,
  clearDemoMode,
  DEMO_USER,
  demoEvents,
  demoRsvpsForEvents,
  toggleDemoGoing,
  mountDemoBanner,
  exitDemo
} from "./demo.js?v=20261127b";
import {
  USER_KEY,
  esc,
  safeHttpUrl,
  todayStr,
  parts,
  fmtShortDate,
  fmtTime,
  initThemeToggle,
  refreshIcons,
  showToast,
  sanitizeCsvCell,
  isSignedInAsStudent,
  getStoredSession
} from "./utils.js";
import {
  eventCardHTML,
  upcomingItemHTML,
  categoryTileHTML,
  eventCategory,
  eventHref,
  catMeta,
  FILTER_CATEGORIES
} from "./events-ui.js?v=20261203f";
import { isValidLocalCover } from "./seed-data.js";
import { seedStarterEvents, seedSummary, autoSeedEventsOnce, seedOutcome } from "./seed-firestore.js?v=20261203f";
import {
  requestEventJoin,
  cancelEventRequest,
  approveEventRequest,
  rejectEventRequest
} from "./event-requests-client.js?v=20261203f";

const $ = (id) => document.getElementById(id);
const toastEl = $("toast");
const toast = (msg, ms) => showToast(toastEl, msg, ms);

/* ---------- state ---------- */
let me = null;
let isAdmin = false;
let canSeed = false; // organizer capability, independent of the login tab
let events = [];
let rsvps = {}; // eventId -> [{ uid, name, email, rollNo, year, branch }]
let profiles = { byUid: new Map(), byEmail: new Map() };
let profilesLoaded = false;
let eventsUnsub = null;
let adminRsvpUnsub = null;
let adminWaitlistUnsub = null;
let waitlistCounts = {}; // eventId -> number of students waiting
let rsvpUnsubs = {};
let myWaitlist = new Set(); // event ids the student is waiting on
let waitlistUnsub = null;
let waitlistPoll = null;
let myRequests = new Set(); // event ids the student has a pending join request for
let myRequestsUnsub = null;
let pendingEventRequests = new Map(); // admin: `${eventId}::${uid}` -> request row
let requestCounts = {}; // admin: eventId -> pending request count
let adminRequestsUnsub = null;
let studentCat = "all"; // student: category filter
let onlyMineStudent = false; // student: "My Registrations" toggle from user menu
let adminFilter = "upcoming"; // admin: upcoming | mine | past | all
let searchQuery = "";
let sortMode = 0; // 0: soonest first, 1: most going
let editingId = null;
let loadNoticeTimer = null;
let notifAllRead = false;
const openLists = new Set();
const inFlightRsvps = new Set();
const requestsModal = $("requestsModal");
const requestsBody = $("requestsBody");
const reqCountEl = $("reqCount");

/* ---------- boot ---------- */

/**
 * Demo mode: student events view from in-memory sample data — no Firestore
 * listeners, no profile writes. Arm with events.html?demo=1 (or arrive from
 * the demo dashboard; the flag lives in sessionStorage).
 */
async function bootDemoEvents() {
  me = DEMO_USER;
  isAdmin = false;
  events = demoEvents();
  rsvps = demoRsvpsForEvents();

  paintStudentHeader(DEMO_USER.displayName, DEMO_USER.email, DEMO_USER.photoURL);
  await enterStudentView();

  if ($("authLoading")) $("authLoading").hidden = true;
  refreshIcons();
  renderStudent();
  mountDemoBanner();
}

// Returning signed-in user: reveal the right Events view instantly from the
// cached session (loads its CSS) so navigating here never flashes "Checking
// authentication…". onAuthStateChanged confirms the role and starts listeners.
const cachedSession = getStoredSession();
if (cachedSession && !isDemoMode()) {
  isAdmin = String(cachedSession.role || "").toLowerCase() === "mentor";
  const cachedName = cachedSession.name || cachedSession.email || "Student";
  if (isAdmin) {
    paintAdminHeader(cachedName);
    enterAdminView();
  } else {
    paintStudentHeader(cachedName, cachedSession.email || "", cachedSession.photo);
    enterStudentView();
  }
  if ($("authLoading")) $("authLoading").hidden = true;
  refreshIcons();
}

onAuthStateChanged(auth, async (user) => {
  cleanupListeners();

  if (!user) {
    if (isDemoMode()) {
      await bootDemoEvents();
      return;
    }
    window.location.replace("index.html");
    return;
  }

  clearDemoMode();
  me = user;

  let name = user.displayName || user.email || "Student";
  // Respect the role chosen at sign-in: if the user signed in through the Student
  // section on index.html, always render the Student Portal Events view.
  const forcedStudent = isSignedInAsStudent(user);
  const capable = await checkIsAdmin(user);
  isAdmin = forcedStudent ? false : capable;
  canSeed = capable;

  const profile = await ensureStudentProfile(user, { isAdmin });
  if (profile && profile.name) name = profile.name;

  if (isAdmin) {
    paintAdminHeader(name);
    await enterAdminView();
  } else {
    paintStudentHeader(name, user.email || "", user.photoURL);
    await enterStudentView();
  }

  if ($("authLoading")) $("authLoading").hidden = true;
  refreshIcons();

  startListeners();
});

/* ---------- role-specific chrome ---------- */

// Bump when shared CSS changes so browsers fetch the new file instead of a cached copy.
const ASSET_VERSION = "20261203f";

function loadCss(href) {
  return new Promise((resolve) => {
    if (document.querySelector(`link[data-role-css="${href}"]`)) return resolve();
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = `${href}?v=${ASSET_VERSION}`;
    link.dataset.roleCss = href;
    link.onload = resolve;
    link.onerror = resolve;
    document.head.appendChild(link);
  });
}

async function enterStudentView() {
  await loadCss("shell.css");
  await loadCss("student-events.css");
  document.body.style.background = "";
  document.body.style.color = "";
  document.body.style.fontFamily = "";
  if ($("adminApp")) $("adminApp").hidden = true;
  $("studentApp").hidden = false;
}

async function enterAdminView() {
  await loadCss("events.css");
  await loadCss("admin.css");
  document.body.style.background = "";
  document.body.style.color = "";
  document.body.style.fontFamily = "";
  if ($("studentApp")) $("studentApp").hidden = true;
  $("adminApp").hidden = false;
  initThemeToggle("theme");
}

function paintStudentHeader(name, email, photoURL) {
  const firstName = String(name || "Student").trim().split(/\s+/)[0] || "Student";
  const userNameEl = $("userName");
  const userRoleEl = $("userRole");
  const portalRoleEl = $("portalRole");
  const avatarEl = $("avatar");
  const ddNameEl = $("evDdName");
  const ddEmailEl = $("evDdEmail");

  if (userNameEl) userNameEl.textContent = firstName;
  if (userRoleEl) userRoleEl.textContent = "Student";
  if (portalRoleEl) portalRoleEl.textContent = "Student Portal";
  if (ddNameEl) ddNameEl.textContent = name;
  if (ddEmailEl) ddEmailEl.textContent = email;

  if (avatarEl) {
    if (photoURL) avatarEl.innerHTML = `<img src="${esc(photoURL)}" alt="${esc(name)}">`;
    else avatarEl.textContent = String(name || "?").charAt(0).toUpperCase();
  }
}

function paintAdminHeader(name, roleLabel = "") {
  if ($("adminName")) $("adminName").textContent = roleLabel ? `${name} · ${roleLabel}` : name;
  if ($("adminAv")) $("adminAv").textContent = String(name || "A").charAt(0).toUpperCase();
}

/* ---------- live data ---------- */

function cleanupListeners() {
  clearTimeout(loadNoticeTimer);
  if (eventsUnsub) {
    try { eventsUnsub(); } catch { /* ignore */ }
    eventsUnsub = null;
  }
  if (adminRsvpUnsub) {
    try { adminRsvpUnsub(); } catch { /* ignore */ }
    adminRsvpUnsub = null;
  }
  if (adminWaitlistUnsub) {
    try { adminWaitlistUnsub(); } catch { /* ignore */ }
    adminWaitlistUnsub = null;
  }
  if (waitlistUnsub) {
    try { waitlistUnsub(); } catch { /* ignore */ }
    waitlistUnsub = null;
  }
  if (myRequestsUnsub) {
    try { myRequestsUnsub(); } catch { /* ignore */ }
    myRequestsUnsub = null;
  }
  if (adminRequestsUnsub) {
    try { adminRequestsUnsub(); } catch { /* ignore */ }
    adminRequestsUnsub = null;
  }
  if (waitlistPoll) {
    clearInterval(waitlistPoll);
    waitlistPoll = null;
  }
  Object.values(rsvpUnsubs).forEach((unsub) => {
    try { unsub(); } catch { /* ignore */ }
  });
  rsvpUnsubs = {};
  myRequests = new Set();
  pendingEventRequests = new Map();
  requestCounts = {};
}

function startListeners() {
  if (isAdmin) {
    // Admin: one live query for events + a collection-group read for every RSVP.
    eventsUnsub = onSnapshot(
      query(collection(db, "events"), orderBy("date")),
      (snap) => {
        events = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        // Organizer account (either login tab): top up any missing starter
        // events once per browser; this live listener picks the new rows up.
        // Existing events stay untouched. Failures are reported, not swallowed.
        if (canSeed) {
          autoSeedEventsOnce(me, true).then((result) => {
            if (result?.created) {
              toast(`${result.created} starter events added to your campus. Edit or delete them like any event.`, 5200);
            } else if (result?.failed) {
              toast(seedOutcome("events", result), 6000);
            }
          });
        }
        // One-time backfill: events created before the visibility flag keep
        // working because rules treat a missing `public` as visible — mirror
        // that into the field so student queries (where public==true) see them.
        events.forEach((ev) => {
          if (!("public" in ev)) {
            updateDoc(doc(db, "events", ev.id), { public: true }).catch(() => {});
          }
        });
        renderAdmin();
      },
      (err) => onError(err, "list")
    );

    // Live waitlist counts per event → "⏳ N waiting · Promote" badge.
    try {
      adminWaitlistUnsub = onSnapshot(
        collectionGroup(db, "waitlist"),
        (snap) => {
          const counts = {};
          snap.forEach((d) => {
            const parts = d.ref.path.split("/"); // events/{id}/waitlist/{uid}
            if (parts[0] === "events" && parts[2] === "waitlist") {
              counts[parts[1]] = (counts[parts[1]] || 0) + 1;
            }
          });
          const changed =
            JSON.stringify(counts) !== JSON.stringify(waitlistCounts);
          waitlistCounts = counts;
          if (changed) renderAdmin();
        },
        (err) => console.warn("Waitlist read warning:", err)
      );
    } catch (err) {
      console.warn("Waitlist listener unavailable:", err);
    }

    adminRsvpUnsub = onSnapshot(
      collectionGroup(db, "rsvps"),
      (snap) => {
        const map = {};
        snap.forEach((d) => {
          const eid = d.ref.parent?.parent?.id;
          if (!eid) return;
          (map[eid] = map[eid] || []).push({ uid: d.id, ...d.data() });
        });
        rsvps = map;
        renderAdmin();
      },
      (err) => console.warn("RSVP read warning:", err)
    );

    // Live inbox of every pending event join request (collection-group).
    // Powers the "Join requests" badge, the per-event request counts, and the
    // Requests modal — the exact analogue of the club joinRequests inbox.
    try {
      adminRequestsUnsub = onSnapshot(
        query(collectionGroup(db, "eventRequests"), where("status", "==", "pending")),
        (snap) => {
          const map = new Map();
          const counts = {};
          snap.forEach((d) => {
            const eid = d.ref.parent?.parent?.id;
            if (!eid) return;
            const data = d.data() || {};
            const key = `${eid}::${d.id}`;
            map.set(key, {
              key,
              eventId: eid,
              userId: d.id,
              userName: data.userName || "Student",
              userEmail: data.userEmail || "",
              requestedAt: data.requestedAt || null
            });
            counts[eid] = (counts[eid] || 0) + 1;
          });
          pendingEventRequests = map;
          requestCounts = counts;
          updateRequestBadge();
          if (requestsModal && !requestsModal.hidden) renderEventRequestRows();
          renderAdmin();
        },
        (err) => console.warn("Event requests read warning:", err)
      );
    } catch (err) {
      console.warn("Event requests listener unavailable:", err);
    }
    return;
  }

  // Student: events plus a light RSVP listener per event.
  loadNoticeTimer = setTimeout(() => {
    const grid = $("evGrid");
    if (grid && grid.textContent.includes("Loading events")) {
      grid.innerHTML =
        '<p class="empty">Still connecting to Firestore… Check your internet connection if this persists.</p>';
    }
  }, 15000);

  // Students only see events flagged public (rules make the query provable);
  // sort client-side so no composite index is needed.
  eventsUnsub = onSnapshot(
    query(collection(db, "events"), where("public", "==", true)),
    (snap) => {
      clearTimeout(loadNoticeTimer);
      events = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      events.sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));

      const ids = new Set(events.map((e) => e.id));
      events.forEach((ev) => {
        if (rsvpUnsubs[ev.id]) return;
        rsvpUnsubs[ev.id] = onSnapshot(
          collection(db, "events", ev.id, "rsvps"),
          (rSnap) => {
            rsvps[ev.id] = rSnap.docs.map((rd) => ({ uid: rd.id, ...rd.data() }));
            renderStudent();
          },
          (err) => console.warn("RSVP read warning:", err)
        );
      });

      Object.keys(rsvpUnsubs).forEach((id) => {
        if (ids.has(id)) return;
        try { rsvpUnsubs[id](); } catch { /* ignore */ }
        delete rsvpUnsubs[id];
        delete rsvps[id];
      });

      renderStudent();
    },
    (err) => onError(err, "evGrid")
  );

  // Live view of MY waitlist entries (collection-group, self only).
  try {
    waitlistUnsub = onSnapshot(
      query(collectionGroup(db, "waitlist"), where("uid", "==", me?.uid || "___none___")),
      (snap) => {
        myWaitlist = new Set();
        snap.forEach((d) => {
          const eid = d.ref.parent?.parent?.id;
          if (eid) myWaitlist.add(eid);
        });
        renderStudent();
      },
      (err) => console.warn("Waitlist read warning:", err)
    );
  } catch (err) {
    console.warn("Waitlist listener unavailable:", err);
  }

  // Live view of MY pending event join requests (collection-group, self only).
  // When an organizer approves, the request vanishes and the RSVP listener
  // flips the card to "Registered" automatically.
  try {
    myRequestsUnsub = onSnapshot(
      query(collectionGroup(db, "eventRequests"), where("userId", "==", me?.uid || "___none___")),
      (snap) => {
        myRequests = new Set();
        snap.forEach((d) => {
          const eid = d.ref.parent?.parent?.id;
          if (eid && (d.data().status || "pending") === "pending") myRequests.add(eid);
        });
        renderStudent();
      },
      (err) => console.warn("Event requests read warning:", err)
    );
  } catch (err) {
    console.warn("Event requests listener unavailable:", err);
  }

  // Auto-claim: if a seat opens while someone waits, claim it within ~30s.
  const runClaim = async () => {
    if (isDemoMode() || !me || isAdmin) return;
    try {
      const claimed = await autoClaimWaitlistSpots();
      if (!claimed.length) return;
      const titles = claimed
        .map((id) => events.find((e) => e.id === id)?.title)
        .filter(Boolean);
      toast(
        titles.length
          ? `A spot opened — you're registered for ${titles[0]}! 🎉`
          : "A spot opened — you're registered! 🎉"
      );
    } catch (err) {
      console.warn("Waitlist auto-claim:", err);
    }
  };
  waitlistPoll = setInterval(runClaim, 30000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) runClaim();
  });
}

function onError(err, targetId) {
  console.error("Events load error:", err);
  clearTimeout(loadNoticeTimer);
  const el = $(targetId);
  if (!el) return;
  el.innerHTML =
    '<p class="empty">Couldn’t load events. Check your Firestore rules or internet connection.</p>';
}

/* ---------- shared helpers ---------- */

// `rsvpCount` on the event document is the transactional counter maintained by
// rsvp-client.js. Fall back to the RSVP subcollection for events that predate
// the counter (they are seeded automatically on the first RSVP).
function goingFor(id) {
  const ev = events.find((e) => e.id === id);
  if (ev && typeof ev.rsvpCount === "number") return Math.max(0, ev.rsvpCount);
  return (rsvps[id] || []).length;
}

function isMine(id) {
  return (rsvps[id] || []).some((g) => g.uid === me?.uid);
}

function attendeesFor(id) {
  return (rsvps[id] || []).map((g) => {
    const p = findProfile(profiles, g.uid, g.email);
    return {
      uid: g.uid,
      name: p?.name || g.name || "Student",
      email: p?.email || g.email || "",
      rollNo: p?.rollNo || g.rollNo || "",
      year: p?.year || g.year || 0,
      branch: p?.branch || g.branch || "",
      createdAt: g.createdAt
    };
  });
}

async function ensureProfiles() {
  if (profilesLoaded) return;
  profiles = await loadStudentProfiles();
  profilesLoaded = true;
}

/* ======================================================================
   STUDENT VIEW
   ====================================================================== */

function studentList() {
  const today = todayStr();
  let list = events.slice();

  if (onlyMineStudent) {
    list = list.filter((e) => isMine(e.id));
  }
  if (studentCat !== "all") {
    list = list.filter((e) => eventCategory(e) === studentCat);
  }
  if (searchQuery) {
    list = list.filter((e) =>
      `${e.title || ""} ${e.club || ""} ${e.description || ""} ${e.location || ""}`
        .toLowerCase()
        .includes(searchQuery)
    );
  }

  const key = (e) => `${e.date || ""} ${e.time || ""}`;
  const upcoming = list
    .filter((e) => (e.date || "") >= today)
    .sort((a, b) => (key(a) < key(b) ? -1 : 1));
  const past = list
    .filter((e) => (e.date || "") < today)
    .sort((a, b) => (key(a) < key(b) ? 1 : -1));

  let ordered = [...upcoming, ...past];
  if (sortMode === 1) ordered = [...ordered].sort((a, b) => goingFor(b.id) - goingFor(a.id));
  return ordered;
}

function renderStudent() {
  if (!me || isAdmin) return;

  const grid = $("evGrid");
  if (!grid) return;

  const today = todayStr();
  const list = studentList();

  if (!list.length) {
    const emptyMsg = events.length === 0
      ? "No campus events have been posted yet. Check back soon!"
      : onlyMineStudent
        ? "You haven't registered for any events matching this filter yet."
        : "No events match this filter yet. Try another category or clear the search.";
    grid.innerHTML = `<p class="empty">${esc(emptyMsg)}</p>`;
    renderStudentRail();
    renderStudentNotifications();
    refreshIcons();
    return;
  }

  grid.innerHTML = list
    .map((ev) =>
      eventCardHTML(ev, {
        going: goingFor(ev.id),
        capacity: ev.capacity,
        mine: isMine(ev.id),
        past: (ev.date || "") < today,
        busy: inFlightRsvps.has(ev.id),
        waitlisted: myWaitlist.has(ev.id),
        requested: myRequests.has(ev.id)
      })
    )
    .join("");

  renderStudentRail();
  renderStudentNotifications();
  refreshIcons();
}

function renderStudentRail() {
  const today = todayStr();
  const upcoming = events
    .filter((e) => (e.date || "") >= today)
    .sort((a, b) => (`${a.date} ${a.time || ""}` < `${b.date} ${b.time || ""}` ? -1 : 1))
    .slice(0, 4);

  const railEl = $("evUpcoming");
  if (railEl) {
    railEl.innerHTML = upcoming.length
      ? upcoming.map((ev, idx) => upcomingItemHTML(ev, idx)).join("")
      : '<li class="ev-up-empty">No upcoming events right now.</li>';
  }

  const catsEl = $("evCats");
  if (catsEl) {
    const pool = events.filter((e) => (e.date || "") >= today);
    // Order matches the 3x2 grid in the design: Technical, Cultural, Sports, Literary, Social, All Events
    const orderedKeys = [...FILTER_CATEGORIES, "all"];
    catsEl.innerHTML = orderedKeys
      .map((key) => {
        const count =
          key === "all"
            ? pool.length
            : pool.filter((e) => eventCategory(e) === key).length;
        return categoryTileHTML(key, count, studentCat === key);
      })
      .join("");
  }
}

function renderStudentNotifications() {
  const badgeEl = $("evNotifBadge");
  const listEl = $("evNotifList");
  if (!badgeEl || !listEl) return;

  const today = todayStr();
  const upcoming = events
    .filter((e) => (e.date || "") >= today)
    .sort((a, b) => (`${a.date} ${a.time || ""}` < `${b.date} ${b.time || ""}` ? -1 : 1))
    .slice(0, 3);

  const count = notifAllRead ? 0 : upcoming.length;
  badgeEl.textContent = String(count);
  badgeEl.hidden = count === 0;

  if (!upcoming.length) {
    listEl.innerHTML = '<li class="ev-notif-empty">No upcoming event alerts yet.</li>';
    return;
  }

  listEl.innerHTML = upcoming
    .map(
      (ev) => `
      <li>
        <a href="${eventHref(ev)}">
          <span class="ev-notif-dot"></span>
          <div>
            <b>${esc(ev.title || "Campus Event")} is open for registration</b>
            <small>${esc(fmtShortDate(ev.date))}${ev.club ? ` · ${esc(ev.club)}` : ""}</small>
          </div>
        </a>
      </li>`
    )
    .join("");
}

/* student interactions */
$("evChips")?.addEventListener("click", (ev) => {
  const chip = ev.target.closest(".chip");
  if (!chip) return;
  onlyMineStudent = false;
  studentCat = chip.dataset.cat || "all";
  $("evChips").querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === chip));
  renderStudent();
});

$("evCats")?.addEventListener("click", (ev) => {
  const tile = ev.target.closest(".ev-cat");
  if (!tile) return;
  onlyMineStudent = false;
  studentCat = tile.dataset.cat || "all";
  $("evChips")?.querySelectorAll(".chip").forEach((c) =>
    c.classList.toggle("active", c.dataset.cat === studentCat)
  );
  renderStudent();
  $("evGrid")?.scrollIntoView({ behavior: "smooth", block: "start" });
});

const SORT_LABELS = ["Soonest first", "Most going"];
$("evSort")?.addEventListener("click", () => {
  sortMode = (sortMode + 1) % SORT_LABELS.length;
  $("evSort").title = `Sort: ${SORT_LABELS[sortMode]}`;
  $("evSort").classList.toggle("active", sortMode === 1);
  toast(`Sorted by: ${SORT_LABELS[sortMode]}`);
  renderStudent();
});

$("evShowAll")?.addEventListener("click", resetStudentFilters);
$("evExplore")?.addEventListener("click", resetStudentFilters);

function resetStudentFilters() {
  onlyMineStudent = false;
  studentCat = "all";
  searchQuery = "";
  if ($("evSearch")) $("evSearch").value = "";
  if ($("globalSearch")) $("globalSearch").value = "";
  $("evChips")?.querySelectorAll(".chip").forEach((c) =>
    c.classList.toggle("active", c.dataset.cat === "all")
  );
  renderStudent();
  $("evGrid")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function syncSearch(value, other) {
  searchQuery = value.toLowerCase().trim();
  if (other && other.value !== value) other.value = value;
  renderStudent();
}

$("globalSearch")?.addEventListener("input", (e) => syncSearch(e.target.value, $("evSearch")));
$("evSearch")?.addEventListener("input", (e) => syncSearch(e.target.value, $("globalSearch")));

/* student RSVP + card 3-dots menu */
$("evGrid")?.addEventListener("click", async (ev) => {
  const menuBtn = ev.target.closest("[data-card-menu]");
  if (menuBtn) {
    ev.stopPropagation();
    const id = menuBtn.dataset.cardMenu;
    const dd = $("evGrid").querySelector(`[data-card-dd="${CSS.escape(id)}"]`);
    $("evGrid").querySelectorAll("[data-card-dd]").forEach((el) => {
      if (el !== dd) el.hidden = true;
    });
    if (dd) dd.hidden = !dd.hidden;
    return;
  }

  const shareBtn = ev.target.closest("[data-share-ev]");
  if (shareBtn) {
    ev.stopPropagation();
    const id = shareBtn.dataset.shareEv;
    // Short public link — resolves on Netlify via the /e/* redirect.
    const url = new URL(`/e/${encodeURIComponent(id)}`, window.location.origin).href;
    const title = events.find((e) => e.id === id)?.title || "MITS Connect event";
    if (navigator.share) {
      try {
        await navigator.share({ title, url });
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return; // user closed the sheet
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast("Event link copied — share it anywhere!");
    } catch {
      toast(url);
    }
    $("evGrid").querySelectorAll("[data-card-dd]").forEach((el) => (el.hidden = true));
    return;
  }

  const reqBtn = ev.target.closest("[data-request]");
  if (reqBtn) {
    requestJoin(reqBtn.dataset.request, reqBtn);
    return;
  }

  const cancelReqBtn = ev.target.closest("[data-cancel-request]");
  if (cancelReqBtn) {
    cancelRequest(cancelReqBtn.dataset.cancelRequest, cancelReqBtn);
    return;
  }

  const btn = ev.target.closest("[data-rsvp]");
  if (!btn) return;
  toggleRsvp(btn.dataset.rsvp, btn);
});

/* Topbar bell & user dropdowns */
function closeTopMenus() {
  if ($("evNotifMenu")) $("evNotifMenu").hidden = true;
  if ($("evUserMenu")) $("evUserMenu").hidden = true;
  $("evBellBtn")?.setAttribute("aria-expanded", "false");
  $("evUserBtn")?.setAttribute("aria-expanded", "false");
}

$("evBellBtn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  const menu = $("evNotifMenu");
  if (!menu) return;
  const open = menu.hidden;
  closeTopMenus();
  menu.hidden = !open;
  $("evBellBtn")?.setAttribute("aria-expanded", String(open));
});

$("evMarkRead")?.addEventListener("click", (e) => {
  e.stopPropagation();
  notifAllRead = true;
  renderStudentNotifications();
  toast("Notifications marked as read.");
});

$("evUserBtn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  const menu = $("evUserMenu");
  if (!menu) return;
  const open = menu.hidden;
  closeTopMenus();
  menu.hidden = !open;
  $("evUserBtn")?.setAttribute("aria-expanded", String(open));
});

$("evMyRegFilter")?.addEventListener("click", () => {
  onlyMineStudent = !onlyMineStudent;
  closeTopMenus();
  toast(onlyMineStudent ? "Showing your registered events" : "Showing all events");
  renderStudent();
});

document.addEventListener("click", (e) => {
  if (!e.target.closest(".ev-notif-wrap") && !e.target.closest(".ev-user-wrap")) {
    closeTopMenus();
  }
  if (!e.target.closest("[data-card-dd]") && !e.target.closest("[data-card-menu]")) {
    $("evGrid")?.querySelectorAll("[data-card-dd]").forEach((el) => (el.hidden = true));
  }
});

/* student drawer + logout */
function setDrawer(open) {
  $("sidebar")?.classList.toggle("open", open);
  $("sidebarBackdrop")?.classList.toggle("show", open);
  $("menuBtn")?.setAttribute("aria-expanded", String(open));
}
$("menuBtn")?.addEventListener("click", () => setDrawer(!$("sidebar")?.classList.contains("open")));
$("sidebarBackdrop")?.addEventListener("click", () => setDrawer(false));

async function logout() {
  if (isDemoMode()) {
    exitDemo();
    return;
  }
  cleanupListeners();
  try { await signOut(auth); } catch { /* ignore */ }
  try { localStorage.removeItem(USER_KEY); } catch { /* ignore */ }
  window.location.replace("index.html");
}
$("studentLogout")?.addEventListener("click", logout);
$("adminLogout")?.addEventListener("click", logout);

document.addEventListener("click", (e) => {
  const link = e.target.closest("[data-coming-soon]");
  if (!link) return;
  e.preventDefault();
  toast(`${link.dataset.comingSoon} page is coming soon.`);
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    setDrawer(false);
    closeTopMenus();
    $("evGrid")?.querySelectorAll("[data-card-dd]").forEach((el) => (el.hidden = true));
  }
});

/* ======================================================================
   ADMIN VIEW — event management lives here now
   ====================================================================== */

function renderAdmin() {
  if (!me) return;
  const list = $("list");
  if (!list) return;

  const today = todayStr();
  const key = (e) => `${e.date || ""} ${e.time || ""}`;

  if ($("sEvents")) $("sEvents").textContent = String(events.length);
  if ($("sUpcoming")) {
    $("sUpcoming").textContent = String(events.filter((e) => (e.date || "") >= today).length);
  }
  if ($("sRsvps")) {
    $("sRsvps").textContent = String(events.reduce((sum, e) => sum + goingFor(e.id), 0));
  }

  let rows = events.slice();
  if (adminFilter === "upcoming") {
    rows = rows.filter((e) => (e.date || "") >= today).sort((a, b) => (key(a) < key(b) ? -1 : 1));
  } else if (adminFilter === "past") {
    rows = rows.filter((e) => (e.date || "") < today).sort((a, b) => (key(a) < key(b) ? 1 : -1));
  } else if (adminFilter === "mine") {
    rows = rows.filter((e) => isMine(e.id)).sort((a, b) => (key(a) < key(b) ? -1 : 1));
  } else {
    rows.sort((a, b) => (key(a) < key(b) ? -1 : 1));
  }

  const empty = {
    upcoming: 'No upcoming events. Use “+ Post event” to create one.',
    past: "No past events.",
    mine: "You haven’t RSVP’d to any events yet.",
    all: "No events yet. Use “+ Post event” to create the first one."
  };

  list.innerHTML = rows.length
    ? rows.map((ev) => adminCard(ev, today)).join("")
    : `<p class="empty">${empty[adminFilter]}</p>`;

  refreshIcons();
}

function adminCard(ev, today) {
  const going = goingFor(ev.id);
  const mine = isMine(ev.id);
  const past = (ev.date || "") < today;
  const cap = Number(ev.capacity) || 0;
  const full = cap > 0 && going >= cap && !mine;
  const busy = inFlightRsvps.has(ev.id);
  const pct = cap > 0 ? Math.min(100, Math.round((going / cap) * 100)) : 0;
  const p = parts(ev.date);
  const when = [fmtTime(ev.time), ev.location].filter(Boolean).join(" · ");
  const own = ev.createdBy === me?.uid;
  const open = openLists.has(ev.id);

  let rsvpBtn;
  if (past) {
    rsvpBtn = '<button class="btn ghost" type="button" disabled>Event ended</button>';
  } else if (mine) {
    rsvpBtn = `<button class="btn on" type="button" data-rsvp="${esc(ev.id)}" ${busy ? "disabled" : ""}>✓ Going · Cancel</button>`;
  } else if (full) {
    rsvpBtn = '<button class="btn ghost" type="button" disabled>Full</button>';
  } else {
    rsvpBtn = `<button class="btn" type="button" data-rsvp="${esc(ev.id)}" ${busy ? "disabled" : ""}>RSVP</button>`;
  }

  let att = "";
  if (open) {
    const rows = attendeesFor(ev.id);
    att =
      '<div class="att">' +
      (rows.length
        ? `<div class="att-head"><span>Student</span><span>Roll no.</span><span>Year</span><span>Branch</span></div>` +
          rows
            .map(
              (g) => `<div class="att-row">
                <span class="att-who">
                  <span class="av grad">${esc(String(g.name || "?").charAt(0).toUpperCase())}</span>
                  <span class="att-name">${esc(g.name)}<small>${esc(g.email || "")}</small></span>
                </span>
                <span class="att-cell">${esc(g.rollNo || "—")}</span>
                <span class="att-cell">${esc(yearLabel(g.year) || "—")}</span>
                <span class="att-cell">${esc(g.branch || "—")}</span>
              </div>`
            )
            .join("")
        : '<span class="meta">No RSVPs yet. Be the first!</span>') +
      (rows.length
        ? `<div class="club-members-foot">
             <span>${rows.length} attendee${rows.length === 1 ? "" : "s"}</span>
             <a class="linkbtn" href="certificates.html">Award certificates / credits →</a>
           </div>`
        : "") +
      "</div>";
  }

  return (
    `<article class="card" data-event="${esc(ev.id)}"><div class="row">` +
    `<div class="date grad"><div>${esc(p.day)}<small>${esc(p.month)}</small></div></div>` +
    `<div class="info"><span class="club">${esc(ev.club || catMeta(eventCategory(ev)).label)}</span>` +
    `<h3>${esc(ev.title || "Untitled event")}</h3><div class="meta">${esc(when)}</div>` +
    (ev.description ? `<p class="desc">${esc(ev.description)}</p>` : "") +
    `<div class="by">Posted by ${esc(ev.createdByName || "an admin")}</div></div></div>` +
    (cap > 0 ? `<div class="meter"><i class="grad" style="width:${pct}%"></i></div>` : "") +
    `<div class="foot"><div class="count">${going} going` +
    (cap > 0 ? ` <span>/ ${cap} spots</span>` : "") +
    `</div><div class="acts">` +
    (requestCounts[ev.id]
      ? `<button class="linkbtn req-open" type="button" data-open-requests="${esc(ev.id)}" title="Review pending join requests for this event">📨 ${requestCounts[ev.id]} request${requestCounts[ev.id] === 1 ? "" : "s"}</button>`
      : "") +
    (waitlistCounts[ev.id]
      ? `<button class="linkbtn wl-promote" type="button" data-promote="${esc(ev.id)}" title="Move the longest-waiting student into a free seat">⏳ ${waitlistCounts[ev.id]} waiting · Promote</button>`
      : "") +
    `<a class="linkbtn" href="event-details.html?id=${encodeURIComponent(ev.id)}">Event Details</a>` +
    `<button class="linkbtn" type="button" data-att="${esc(ev.id)}">${open ? "Hide attendees" : "View attendees"}</button>` +
    `<button class="linkbtn" type="button" data-checkin="${esc(ev.id)}">Check-in QR</button>` +
    (going ? `<button class="btn ghost sm" type="button" data-csv="${esc(ev.id)}">Download CSV</button>` : "") +
    (own
      ? `<button class="btn ghost sm" type="button" data-edit="${esc(ev.id)}">Edit</button>` +
        `<button class="btn danger sm" type="button" data-del="${esc(ev.id)}">Delete</button>`
      : "") +
    `${rsvpBtn}</div></div>${att}</article>`
  );
}

/* ---------- waitlist promotion (admin) ---------- */

/** One click pulls the longest-waiting student into a free seat. */
async function promoteWaitlist(eventId) {
  try {
    const result = await adminPromoteWaitlistSpot(eventId);
    if (result.promoted) {
      toast(`🎉 Promoted ${result.name || "a student"} off the waitlist!`);
      return;
    }
    if (result.reason === "full") toast("Still no free seats — cancel an RSVP first.");
    else if (result.reason === "empty") toast("Nobody is waiting for this event.");
    else if (result.reason === "already") toast("That student is already registered.");
    else if (result.reason === "legacy") {
      toast("This event has no RSVP counter yet — ask a student to RSVP once first.");
    } else toast("Nothing to promote.");
  } catch (error) {
    console.error(error);
    toast(error?.message || "Couldn't promote — check your admin access.");
  }
}

/* ---------- event join requests (admin) ---------- */

/** Paint the "Join requests" badge with the total pending count. */
function updateRequestBadge() {
  if (!reqCountEl) return;
  const total = pendingEventRequests.size;
  reqCountEl.textContent = String(total);
  reqCountEl.hidden = total === 0;
}

function eventTitleFor(id) {
  return events.find((e) => e.id === id)?.title || "Event";
}

async function openRequestsModal() {
  if (!requestsModal || !requestsBody) return;
  requestsBody.innerHTML = '<p class="empty">Loading requests…</p>';
  requestsModal.hidden = false;
  refreshIcons();
  await ensureProfiles().catch(() => {});
  renderEventRequestRows();
}

function renderEventRequestRows() {
  if (!requestsBody) return;
  const rows = [...pendingEventRequests.values()].sort((a, b) => {
    const t = eventTitleFor(a.eventId).localeCompare(eventTitleFor(b.eventId));
    if (t !== 0) return t;
    const at = a.requestedAt?.toMillis ? a.requestedAt.toMillis() : 0;
    const bt = b.requestedAt?.toMillis ? b.requestedAt.toMillis() : 0;
    return at - bt;
  });

  if (!rows.length) {
    requestsBody.innerHTML = '<p class="empty">No pending event requests right now.</p>';
    return;
  }

  requestsBody.innerHTML = `<div class="req-list">${rows
    .map((req) => {
      const p = findProfile(profiles, req.userId, req.userEmail);
      const profileBits = [yearLabel(p?.year), p?.branch].filter(Boolean).join(" · ");
      const when =
        req.requestedAt && typeof req.requestedAt.toDate === "function"
          ? req.requestedAt.toDate().toLocaleString("en-IN")
          : "Requested recently";
      return `<div class="req-row" data-req="${esc(req.key)}">
        <span class="who2">
          <b>${esc(p?.name || req.userName)}<span class="event-pill">${esc(eventTitleFor(req.eventId))}</span></b>
          <small>${esc(req.userEmail || "No email")}${profileBits ? " · " + esc(profileBits) : ""}</small>
          <small>${esc(when)}</small>
        </span>
        <span class="acts2">
          <button class="btn req-approve" type="button" data-approve="${esc(req.key)}">Approve</button>
          <button class="btn req-reject" type="button" data-reject="${esc(req.key)}">Reject</button>
        </span>
      </div>`;
    })
    .join("")}</div>`;
  refreshIcons();
}

requestsBody?.addEventListener("click", async (ev) => {
  const approveBtn = ev.target.closest("[data-approve]");
  const rejectBtn = ev.target.closest("[data-reject]");
  if (!approveBtn && !rejectBtn) return;

  const key = (approveBtn || rejectBtn).dataset.approve || (approveBtn || rejectBtn).dataset.reject;
  const req = pendingEventRequests.get(key);
  if (!req) return;

  const row = requestsBody.querySelector(`[data-req="${CSS.escape(key)}"]`);
  row?.querySelectorAll("button").forEach((b) => (b.disabled = true));

  try {
    if (approveBtn) {
      const result = await approveEventRequest(req.eventId, req.userId);
      if (result.approved) {
        toast(`Approved ${result.name || req.userName} for ${eventTitleFor(req.eventId)}.`);
      } else if (result.reason === "already") {
        toast(`${result.name || req.userName} is already registered — request cleared.`);
      } else if (result.reason === "full") {
        toast("This event is full — free a seat (or raise capacity) before approving.");
        row?.querySelectorAll("button").forEach((b) => (b.disabled = false));
        return;
      } else if (result.reason === "legacy") {
        toast("This event has no RSVP counter yet — ask a student to RSVP once first.");
        row?.querySelectorAll("button").forEach((b) => (b.disabled = false));
        return;
      } else {
        toast("That request is no longer pending.");
      }
    } else {
      await rejectEventRequest(req.eventId, req.userId);
      toast("Join request rejected.");
    }

    pendingEventRequests.delete(key);
    row?.remove();
    if (!requestsBody.querySelector(".req-row")) {
      requestsBody.innerHTML = '<p class="empty">No pending event requests right now.</p>';
    }
    updateRequestBadge();
    renderAdmin();
  } catch (error) {
    console.error("Error processing event request:", error);
    toast(rsvpErrorMessage(error));
    row?.querySelectorAll("button").forEach((b) => (b.disabled = false));
  }
});

$("requestsBtn")?.addEventListener("click", openRequestsModal);

function closeRequestsModal() {
  if (requestsModal) requestsModal.hidden = true;
}

requestsModal?.addEventListener("click", (e) => {
  if (e.target === requestsModal || e.target.closest("[data-close-req]")) closeRequestsModal();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeRequestsModal();
});

/* ---------- QR check-in (admin) ---------- */

/** 12-hex venue code — 48 bits, enough to stop casual URL guessing. */
function newCheckinCode() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Read (or migrate / mint) the venue code from the admin-only store.
 * Events created before the migration still carry `checkinCode` on the
 * readable event document — adopt that value so existing QR links keep
 * working, then scrub the field from the event doc.
 */
async function ensureVenueCode(ev) {
  const secretRef = doc(db, "events", ev.id, "adminData", "checkin");
  const snap = await getDoc(secretRef);
  if (snap.exists() && snap.data()?.code) {
    scrubLegacyCodeField(ev);
    return String(snap.data().code);
  }
  const code =
    typeof ev.checkinCode === "string" && ev.checkinCode
      ? ev.checkinCode
      : newCheckinCode();
  await setDoc(secretRef, { code });
  scrubLegacyCodeField(ev);
  return code;
}

/** One-time cleanup: remove the code from the student-readable event doc. */
function scrubLegacyCodeField(ev) {
  if (!("checkinCode" in ev)) return;
  updateDoc(doc(db, "events", ev.id), { checkinCode: deleteField() })
    .then(() => {
      delete ev.checkinCode;
    })
    .catch(() => {
      /* next open retries */
    });
}

let ciUnsub = null;
let ciEvent = null;

/** Lazily load the QR encoder with a plain-URL fallback.
 *
 *  The encoder is vendored at assets/vendor/qrcode-generator.js (MIT,
 *  qrcode-generator 2.0.4) instead of a CDN URL: the previous CDN path
 *  (qrcode@1.5.3/build/qrcode.min.js) is not published to npm, so it 404'd
 *  and the modal silently fell back to plain text. A local copy also means
 *  the QR still renders at a venue with no/poor internet. */
let qrLibPromise = null;
function ensureQrLib() {
  if (typeof window.qrcode === "function") {
    return Promise.resolve(window.qrcode);
  }
  if (qrLibPromise) return qrLibPromise;

  qrLibPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = new URL("assets/vendor/qrcode-generator.js", document.baseURI).href;
    s.async = true;
    const timer = setTimeout(
      () => reject(new Error("QR encoder load timed out")),
      8000
    );
    s.onload = () => {
      clearTimeout(timer);
      if (typeof window.qrcode === "function") resolve(window.qrcode);
      else reject(new Error("QR encoder unavailable"));
    };
    s.onerror = () => {
      clearTimeout(timer);
      reject(new Error("QR encoder failed to load"));
    };
    document.head.appendChild(s);
  }).catch((err) => {
    qrLibPromise = null; // allow a retry next time the modal opens
    throw err;
  });
  return qrLibPromise;
}

function renderCiQr(url) {
  const img = $("ciQr");
  const fallback = $("ciQrFallback");
  if (!img || !fallback) return;

  // Clear any previous state so a re-open never shows a stale QR.
  img.hidden = true;
  img.removeAttribute("src");
  fallback.hidden = true;

  ensureQrLib()
    .then((makeQr) => {
      const qr = makeQr(0, "M"); // 0 = pick the smallest fitting version
      qr.addData(url, "Byte");
      qr.make();
      // 6px modules with the library's default 4-module quiet zone, so
      // phone cameras get a proper margin to lock onto.
      const dataUrl = qr.createDataURL(6);
      return new Promise((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("QR image failed to render"));
        img.src = dataUrl;
      });
    })
    .then(() => {
      img.hidden = false;
      fallback.hidden = true;
    })
    .catch((err) => {
      // Last resort — the link itself still works.
      console.warn("Check-in QR unavailable, showing the link instead:", err);
      img.hidden = true;
      fallback.hidden = false;
      fallback.textContent = url;
    });
}

async function openCheckinModal(id) {
  const evObj = events.find((e) => e.id === id);
  const modal = $("checkinModal");
  if (!evObj || !modal) return;
  ciEvent = evObj;
  modal.hidden = false;
  if ($("ciTitle")) $("ciTitle").textContent = evObj.title || "Event";

  // The venue code lives in the admin-only adminData/checkin doc — students
  // can read the event document, so the code must never sit there.
  // ensureVenueCode adopts any legacy field value (existing QR links keep
  // working) and scrubs it from the event doc.
  let venueCode;
  try {
    venueCode = await ensureVenueCode(evObj);
  } catch (error) {
    console.error("venue code:", error);
    toast("Couldn't set up check-in for this event — try again.");
    modal.hidden = true;
    return;
  }

  const url =
    `${location.origin}/event-details.html?id=${encodeURIComponent(id)}` +
    `&checkin=${encodeURIComponent(venueCode)}`;
  if ($("ciUrl")) $("ciUrl").value = url;
  renderCiQr(url);

  // Live roster of who has scanned in.
  if (ciUnsub) {
    try { ciUnsub(); } catch { /* ignore */ }
    ciUnsub = null;
  }
  ciUnsub = onSnapshot(
    collection(db, "events", id, "checkins"),
    (snap) => {
      const list = $("ciRoster");
      const countEl = $("ciCount");
      const issueBtn = $("ciIssueBtn");
      const rows = snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
      if (countEl) countEl.textContent = String(rows.length);
      if (issueBtn) {
        issueBtn.disabled = rows.length === 0;
        issueBtn.textContent = `Issue certificates (${rows.length})`;
      }
      if (list) {
        list.innerHTML = rows.length
          ? rows
              .map(
                (r) =>
                  `<li><b>${esc(r.name || "Student")}</b> <small>${esc(r.email || "")}</small>` +
                  `<button type="button" class="ci-remove" data-ci-remove="${esc(r.uid)}" ` +
                  `title="Remove this check-in" aria-label="Remove ${esc(r.name || "this check-in")}">×</button></li>`
              )
              .join("")
          : '<li class="ci-empty">No check-ins yet — display this QR at the venue.</li>';
      }
    },
    (err) => console.warn("Check-in roster warning:", err)
  );
}

function closeCheckinModal() {
  const modal = $("checkinModal");
  if (modal) modal.hidden = true;
  if (ciUnsub) {
    try { ciUnsub(); } catch { /* ignore */ }
    ciUnsub = null;
  }
  ciEvent = null;
}

$("checkinModal")?.addEventListener("click", (e) => {
  if (e.target === $("checkinModal") || e.target.closest("[data-close-ci]")) {
    closeCheckinModal();
  }
});

$("ciRoster")?.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-ci-remove]");
  if (!btn || !ciEvent) return;
  const uid = btn.dataset.ciRemove;
  if (
    !window.confirm(
      "Remove this check-in? Certificates already issued are not revoked."
    )
  ) {
    return;
  }
  btn.disabled = true;
  try {
    await deleteDoc(doc(db, "events", ciEvent.id, "checkins", uid));
    toast("Check-in removed");
  } catch (error) {
    console.error("Remove check-in error:", error);
    toast("Could not remove the check-in.");
    btn.disabled = false;
  }
});

$("ciCopy")?.addEventListener("click", async () => {
  const url = $("ciUrl")?.value || "";
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    toast("Check-in link copied");
  } catch {
    $("ciUrl")?.select();
    toast("Press Ctrl+C to copy the link");
  }
});

/** One click issues a certificate (and credits) to everyone checked in. */
async function issueCheckinCertificates() {
  if (!ciEvent) return;
  const credits = Math.max(0, parseInt($("ciCredits")?.value, 10) || 0);
  const btn = $("ciIssueBtn");
  let snap;
  let rsvpUids;
  try {
    const [checkinSnap, rsvpSnap] = await Promise.all([
      getDocs(collection(db, "events", ciEvent.id, "checkins")),
      getDocs(collection(db, "events", ciEvent.id, "rsvps"))
    ]);
    snap = checkinSnap;
    rsvpUids = new Set(rsvpSnap.docs.map((d) => d.id));
  } catch (error) {
    console.error(error);
    toast("Could not read the check-in list.");
    return;
  }
  if (!snap.size) {
    toast("No one has checked in yet.");
    return;
  }

  // Defense in depth: the rules refuse a check-in without an RSVP, but any
  // stale row (created before that rule, or by hand in the console) must
  // never earn a certificate.
  const targets = snap.docs.filter((d) => rsvpUids.has(d.id));
  const skipped = snap.size - targets.length;
  if (!targets.length) {
    toast("Nobody on the check-in list holds an RSVP — nothing to issue.");
    return;
  }
  if (
    !window.confirm(
      `Issue ${targets.length} certificate${targets.length === 1 ? "" : "s"} (${credits} credit${credits === 1 ? "" : "s"} each)?` +
        (skipped
          ? `\n\n${skipped} check-in${skipped === 1 ? "" : "s"} will be skipped — no RSVP.`
          : "")
    )
  ) {
    return;
  }
  if (btn) btn.disabled = true;
  let done = 0;
  try {
    for (const d of targets) {
      const c = d.data() || {};
      const uid = c.uid || d.id;
      const certId = `ev-${ciEvent.id}-${uid}`;
      await setDoc(
        doc(db, "users", uid, "certificates", certId),
        {
          id: certId,
          uid,
          studentName: c.name || "",
          studentEmail: c.email || "",
          title: ciEvent.title || "Event Participation",
          club: ciEvent.club || "Campus Club",
          cat: ciEvent.cat || "General",
          date: ciEvent.date || todayStr(),
          credits,
          badgeType: credits > 0 ? "credits" : "issued",
          eventId: ciEvent.id,
          source: "checkin",
          issuedAt: serverTimestamp()
        },
        { merge: true }
      );
      // Keep the student's summary counters honest (mirrors certificates.js).
      try {
        const all = await getDocs(collection(db, "users", uid, "certificates"));
        let total = 0;
        let creditSum = 0;
        all.forEach((x) => {
          total += 1;
          creditSum += Number(x.data().credits) || 0;
        });
        await updateDoc(doc(db, "users", uid), {
          certificates: total,
          credits: creditSum,
          updatedAt: serverTimestamp()
        });
      } catch (err) {
        console.warn("Counter sync failed:", err);
      }
      done += 1;
    }
    toast(
      `Issued ${done} certificate${done === 1 ? "" : "s"} 🎉` +
        (skipped
          ? ` · ${skipped} skipped (no RSVP)`
          : "")
    );
  } catch (error) {
    console.error(error);
    toast("Could not issue certificates — check permissions.");
  } finally {
    if (btn && btn.isConnected) {
      btn.disabled = false;
      const n = $("ciCount")?.textContent || "0";
      btn.textContent = `Issue certificates (${n})`;
    }
  }
}

$("ciIssueBtn")?.addEventListener("click", issueCheckinCertificates);

/* admin interactions */
$("filters")?.addEventListener("click", (ev) => {
  const chip = ev.target.closest(".chip");
  if (!chip) return;
  adminFilter = chip.dataset.f;
  $("filters").querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", c === chip));
  renderAdmin();
});

$("list")?.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("button");
  if (!btn) return;

  if (btn.dataset.att) {
    const id = btn.dataset.att;
    if (openLists.has(id)) openLists.delete(id);
    else openLists.add(id);
    if (!openLists.has(id)) return renderAdmin();
    await ensureProfiles();
    renderAdmin();
    return;
  }

  if (btn.dataset.csv) {
    await ensureProfiles();
    downloadCsv(btn.dataset.csv);
    return;
  }

  if (btn.dataset.checkin) {
    openCheckinModal(btn.dataset.checkin);
    return;
  }

  if (btn.dataset.promote) {
    await promoteWaitlist(btn.dataset.promote);
    return;
  }

  if (btn.dataset.openRequests) {
    openRequestsModal();
    return;
  }

  if (btn.dataset.edit) {
    openEventModal(btn.dataset.edit);
    return;
  }

  if (btn.dataset.del) {
    if (!window.confirm("Delete this event and its RSVPs? This cannot be undone.")) return;
    btn.disabled = true;
    try {
      await deleteEventWithRsvps(btn.dataset.del);
      toast("Event deleted");
    } catch (error) {
      console.error(error);
      toast("Could not delete the event.");
      btn.disabled = false;
    }
    return;
  }

  if (btn.dataset.rsvp) {
    toggleRsvp(btn.dataset.rsvp, btn);
  }
});

/* ---------- event join requests (student) ---------- */

/** Student asks to attend; an organizer approves it later (mirrors clubs). */
async function requestJoin(id, btn) {
  if (inFlightRsvps.has(id)) return;

  if (isDemoMode()) {
    myRequests.add(id);
    renderStudent();
    toast("Request sent! (demo) An organizer would approve it.");
    return;
  }

  inFlightRsvps.add(id);
  if (btn) btn.disabled = true;
  try {
    const result = await requestEventJoin(id);
    myRequests.add(id);
    renderStudent();
    toast(
      result.already
        ? "Your request is already pending approval."
        : "Request sent! Awaiting organizer approval."
    );
  } catch (error) {
    console.error(error);
    toast(rsvpErrorMessage(error));
  } finally {
    inFlightRsvps.delete(id);
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

/** Student withdraws their own pending request. */
async function cancelRequest(id, btn) {
  if (inFlightRsvps.has(id)) return;

  if (isDemoMode()) {
    myRequests.delete(id);
    renderStudent();
    toast("Join request cancelled. (demo)");
    return;
  }

  inFlightRsvps.add(id);
  if (btn) btn.disabled = true;
  try {
    await cancelEventRequest(id);
    myRequests.delete(id);
    renderStudent();
    toast("Join request cancelled.");
  } catch (error) {
    console.error(error);
    toast(rsvpErrorMessage(error));
  } finally {
    inFlightRsvps.delete(id);
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

/* ---------- RSVP (shared by both views) ---------- */
async function toggleRsvp(id, btn) {
  if (inFlightRsvps.has(id)) return;

  const going = isMine(id);
  const waitlisted = myWaitlist.has(id);
  const cap = Number(events.find((e) => e.id === id)?.capacity) || 0;
  const full = cap > 0 && goingFor(id) >= cap;

  // Demo mode: flip the local RSVP only — never touch Firestore.
  if (isDemoMode()) {
    if (!going && full) {
      toast("This event is already full.");
      return;
    }
    const nowGoing = toggleDemoGoing(id);
    events = demoEvents();
    rsvps = demoRsvpsForEvents();
    renderStudent();
    toast(nowGoing ? "You’re registered!" : "RSVP cancelled");
    return;
  }

  inFlightRsvps.add(id);
  if (btn) btn.disabled = true;

  try {
    if (going) {
      const result = await toggleEventRsvp(id);
      toast(result.going ? "You’re registered!" : "RSVP cancelled");
    } else if (waitlisted) {
      await leaveWaitlist(id);
      myWaitlist.delete(id);
      renderStudent();
      toast("You left the waitlist.");
    } else if (full) {
      const result = await joinWaitlist(id);
      if (!result.already) myWaitlist.add(id);
      renderStudent();
      toast(
        result.already
          ? "You’re already on the waitlist."
          : "Event is full — added to the waitlist. A free spot will be claimed automatically."
      );
    } else {
      const result = await toggleEventRsvp(id);
      toast(result.going ? "You’re registered!" : "RSVP cancelled");
    }
  } catch (error) {
    console.error(error);
    toast(rsvpErrorMessage(error));
  } finally {
    inFlightRsvps.delete(id);
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

/* ---------- post / edit / delete events ---------- */
const modal = $("modal");
const form = $("eform");
const saveBtn = $("saveBtn");

$("addBtn")?.addEventListener("click", () => openEventModal(null));

// One-click starter content: writes the domain events from seed-data.js into
// Firestore (idempotent — existing events are skipped, never overwritten).
// The admin directory's live onSnapshot picks the new rows up automatically;
// students see them the moment the documents exist.
const seedEventsBtn = $("seedEventsBtn");
seedEventsBtn?.addEventListener("click", async () => {
  if (!isAdmin || !me) return;
  const ok = confirm(
    "Add the starter events (Technical, Cultural, Sports, Literary, Social, General) to Firestore?\n\nExisting events are never changed or duplicated."
  );
  if (!ok) return;
  seedEventsBtn.disabled = true;
  try {
    const result = await seedStarterEvents(me);
    toast(seedSummary("events", result), 4200);
  } catch (error) {
    console.error("Seed events failed:", error);
    toast("Could not add starter events. Check admin permissions.");
  } finally {
    seedEventsBtn.disabled = false;
  }
});

function openEventModal(id) {
  editingId = id || null;
  if (!form) return;
  form.reset();
  const f = form.elements;

  if (editingId) {
    const ev = events.find((e) => e.id === editingId);
    if (!ev) return;
    $("mtitle").textContent = "Edit event";
    saveBtn.textContent = "Save changes";
    f.title.value = ev.title || "";
    f.club.value = ev.club || "";
    f.cat.value = catMeta(eventCategory(ev)).label;
    f.date.value = ev.date || "";
    f.time.value = ev.time || "";
    f.location.value = ev.location || "";
    f.capacity.value = ev.capacity ?? 0;
    if (f.tagline) f.tagline.value = ev.tagline || "";
    if (f.image) f.image.value = ev.image || ev.localCover || "";
    f.desc.value = ev.description || "";
    if (f.public) f.public.checked = ev.public !== false;
  } else {
    $("mtitle").textContent = "Post an event";
    saveBtn.textContent = "Post event";
    form.elements.date.min = todayStr();
    form.elements.cat.value = "Technical";
    form.elements.capacity.value = "100";
    if (f.public) f.public.checked = true;
  }

  modal.hidden = false;
  form.elements.title.focus();
  populateClubsDatalist();
}

function closeEventModal() {
  if (modal) modal.hidden = true;
  editingId = null;
}

modal?.addEventListener("click", (e) => {
  if (e.target === modal || e.target.closest("[data-close]")) closeEventModal();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && modal && !modal.hidden) closeEventModal();
});

form?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = form.elements;
  const rawImg = f.image ? f.image.value.trim() : "";
  const imgHttp = safeHttpUrl(rawImg);
  if (rawImg && !imgHttp && !isValidLocalCover(rawImg)) {
    toast("Cover must be an http(s) URL or a path like assets/events/bg-technical.jpg");
    return;
  }

  const rawTagline = f.tagline ? f.tagline.value.trim() : "";
  const data = {
    title: f.title.value.trim(),
    club: f.club.value.trim() || "General",
    cat: f.cat.value || "General",
    date: f.date.value,
    time: f.time.value,
    location: f.location.value.trim(),
    capacity: Math.max(0, parseInt(f.capacity.value, 10) || 0),
    description: f.desc.value.trim()
  };
  if (rawTagline) data.tagline = rawTagline;
  else if (editingId) data.tagline = "";
  // Cover: explicit URL wins; a bundled path is stored as localCover; on
  // edit, a blank field clears both so the category banner returns.
  if (imgHttp) {
    data.image = imgHttp;
    if (editingId) data.localCover = "";
  } else if (isValidLocalCover(rawImg)) {
    data.localCover = rawImg;
    if (editingId) data.image = "";
  } else if (editingId) {
    data.image = "";
    data.localCover = "";
  }
  // Visibility flag: unchecked → admin-only (private draft).
  data.public = f.public ? f.public.checked : true;

  if (!data.title || !data.date || !data.location) {
    toast("Title, date and location are required.");
    return;
  }

  saveBtn.disabled = true;
  let savedId = editingId;
  try {
    if (editingId) {
      // Moving the event in time re-arms its push reminders: clear the
      // remindersSent marks so scripts/send-reminders.mjs fires again for the
      // new date (see PUSH.md). Field deletes need deleteField(), not null.
      const previous = events.find((ev) => ev.id === editingId);
      const whenChanged =
        previous && (previous.date !== data.date || previous.time !== data.time);
      await updateDoc(
        doc(db, "events", editingId),
        whenChanged ? { ...data, remindersSent: deleteField() } : data
      );
      toast("Event updated");
    } else {
      const created = await addDoc(collection(db, "events"), {
        ...data,
        // Transactional RSVP counter — rules require it to start at 0.
        rsvpCount: 0,
        createdBy: me.uid,
        createdByName: me.displayName || me.email,
        createdAt: serverTimestamp()
      });
      savedId = created.id;
      // Venue QR code goes to the admin-only doc — never onto the event
      // document itself (every student can read that).
      setDoc(doc(db, "events", savedId, "adminData", "checkin"), {
        code: newCheckinCode()
      }).catch((err) => console.warn("venue code:", err));
      toast("Event posted");
    }
    closeEventModal();
    focusEventCard(savedId);
  } catch (error) {
    console.error(error);
    toast("Could not save the event. Check permissions.");
  } finally {
    saveBtn.disabled = false;
  }
});

/**
 * Brings a freshly posted / edited event into view in the admin directory.
 */
function focusEventCard(eventId) {
  if (!eventId) return;

  adminFilter = "all";
  $("filters")?.querySelectorAll(".chip").forEach((chip) => {
    chip.classList.toggle("on", chip.dataset.f === "all");
  });

  let tries = 0;
  const look = () => {
    renderAdmin();
    const card = $("list")?.querySelector(`[data-event="${CSS.escape(eventId)}"]`);
    if (!card) {
      if (tries++ < 20) setTimeout(look, 150);
      return;
    }
    card.scrollIntoView({ behavior: "smooth", block: "center" });
    card.classList.add("just-added");
    setTimeout(() => card.classList.remove("just-added"), 2400);
  };
  look();
}

async function deleteEventWithRsvps(eventId) {
  try {
    const snap = await getDocs(collection(db, "events", eventId, "rsvps"));
    await Promise.all(snap.docs.map((d) => deleteDoc(d.ref).catch(() => null)));
  } catch (error) {
    console.warn("Could not clean up event RSVPs before delete:", error);
  }
  await deleteDoc(doc(db, "events", eventId));
}

async function populateClubsDatalist() {
  const datalist = $("clubs");
  if (!datalist) return;
  try {
    const snap = await getDocs(collection(db, "clubs"));
    const names = new Set([
      "Technical Club",
      "Cultural Club",
      "Sports Club",
      "Literary Club",
      "Social Club"
    ]);
    snap.forEach((d) => {
      const n = d.data().name || d.data().title;
      if (n) names.add(n);
    });
    datalist.innerHTML = [...names].map((n) => `<option value="${esc(n)}"></option>`).join("");
  } catch {
    /* keep the defaults */
  }
}

function downloadCsv(id) {
  const ev = events.find((x) => x.id === id);
  if (!ev) return;
  const rows = [["Name", "Email", "Roll No", "Year", "Branch"]].concat(
    attendeesFor(id).map((g) => [g.name, g.email, g.rollNo, yearLabel(g.year), g.branch])
  );
  const csv = rows.map((r) => r.map(sanitizeCsvCell).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  a.download =
    (ev.title || "event").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() +
    "-attendees.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast("Attendee list downloaded.");
}
