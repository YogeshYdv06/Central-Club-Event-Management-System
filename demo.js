// demo.js — opt-in demo mode for MITSConnect.
//
// Lets anyone browse the portal with realistic sample data without signing in
// and without touching Firestore. Enable it with `Dashboard.html?demo=1` (the
// login page links there) — the flag then persists in sessionStorage for the
// current tab so sidebar navigation keeps working. All state is tab-local;
// nothing is written to Firebase and firestore.rules are unchanged.

const FLAG = "mitsconnect-demo";
const STATE_KEY = "mitsconnect-demo-state";

export const DEMO_USER = Object.freeze({
  uid: "demo-user",
  displayName: "Aarav Sharma",
  email: "aarav.sharma@mitsgwl.ac.in",
  photoURL: ""
});

function readFlag() {
  try {
    return sessionStorage.getItem(FLAG) === "1";
  } catch {
    return false;
  }
}

function writeFlag(on) {
  try {
    if (on) sessionStorage.setItem(FLAG, "1");
    else sessionStorage.removeItem(FLAG);
  } catch {
    /* storage unavailable — demo simply won't persist */
  }
}

/** True when the URL carries ?demo=1 (which arms the flag) or the flag is set. */
export function isDemoMode() {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get("demo") === "1") {
      writeFlag(true);
      return true;
    }
  } catch {
    /* fall through to the flag check */
  }
  return readFlag();
}

/** Drop the demo flag (called when a real user signs in) and strip any
 *  ?demo=1 URL param so later isDemoMode() calls can't re-arm it. */
export function clearDemoMode() {
  writeFlag(false);
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has("demo")) {
      url.searchParams.delete("demo");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  } catch {
    /* ignore */
  }
}

/** Exit demo mode entirely and return to the login page. */
export function exitDemo() {
  writeFlag(false);
  try {
    sessionStorage.removeItem(STATE_KEY);
  } catch {
    /* ignore */
  }
  window.location.replace("index.html");
}

function dayOffset(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

// What the demo user starts out registered for / joined. Changes made while
// browsing are persisted here so state survives navigation between pages.
const BASE_GOING = ["demo-ev-hackathon", "demo-ev-cultural"];
const BASE_JOINED = ["demo-club-robotics", "demo-club-literary"];

const BASE_EVENTS = [
  {
    id: "demo-ev-cricket",
    title: "Inter-Hostel Cricket Finals",
    club: "Cricket Club",
    cat: "sports",
    date: dayOffset(2),
    time: "16:00",
    location: "Main Ground",
    description: "The annual inter-hostel cricket final — four hostels, one trophy. Come cheer for your team!",
    capacity: 0,
    rsvpCount: 88,
    createdByName: "Sports Mentor"
  },
  {
    id: "demo-ev-hackathon",
    title: "HackNova 2026",
    club: "Coding Club",
    cat: "technical",
    date: dayOffset(3),
    time: "09:00",
    location: "CSE Seminar Hall",
    description: "24-hour hackathon with mentors from industry. Teams of four, cash prizes, and free food.",
    capacity: 60,
    rsvpCount: 42,
    createdByName: "Coding Club Lead"
  },
  {
    id: "demo-ev-aivml",
    title: "AI/ML Bootcamp Workshop",
    club: "Robotics Club",
    cat: "technical",
    date: dayOffset(4),
    time: "14:00",
    location: "LT-3",
    description: "Hands-on intro to building your first ML model. Bring a laptop; seats are limited.",
    capacity: 20,
    rsvpCount: 20,
    createdByName: "Robotics Mentor"
  },
  {
    id: "demo-ev-cultural",
    title: "Spring Cultural Night",
    club: "Cultural Club",
    cat: "cultural",
    date: dayOffset(5),
    time: "18:00",
    location: "Open Air Theatre",
    description: "An evening of music, dance and drama performed by student clubs across campus.",
    capacity: 200,
    rsvpCount: 156,
    createdByName: "Cultural Secretary"
  },
  {
    id: "demo-ev-poetry",
    title: "Poetry Slam Evening",
    club: "Literary Circle",
    cat: "literary",
    date: dayOffset(7),
    time: "17:30",
    location: "Library Hall",
    description: "Open-mic poetry in English and Hindi. Five minutes per poet, audience votes for the winner.",
    capacity: 40,
    rsvpCount: 12,
    createdByName: "Literary Circle Lead"
  },
  {
    id: "demo-ev-blood",
    title: "Blood Donation Camp",
    club: "NSS Unit",
    cat: "social",
    date: dayOffset(10),
    time: "10:00",
    location: "Medical Block",
    description: "In association with the district blood bank. Certificate and refreshments for every donor.",
    capacity: 50,
    rsvpCount: 30,
    createdByName: "NSS Programme Officer"
  },
  {
    id: "demo-ev-alumni",
    title: "Alumni Meet & Greet",
    club: "MITS Alumni Cell",
    cat: "social",
    date: dayOffset(-4),
    time: "11:00",
    location: "Main Auditorium",
    description: "Alumni from the batch of 2015 share career paths, hiring tips and campus memories.",
    capacity: 100,
    rsvpCount: 74,
    createdByName: "Alumni Coordinator"
  }
];

const BASE_CLUBS = [
  {
    id: "demo-club-robotics",
    name: "Robotics Club",
    cat: "Technical",
    desc: "Buildbots, battle bots and line followers — from first solder joint to the national robotics league.",
    membersCount: 128,
    leader: { name: "Dr. R. K. Verma", email: "robotics.mentor@mitsgwl.ac.in" },
    contactPhone: "+91 98765 43210"
  },
  {
    id: "demo-club-coding",
    name: "Coding Club",
    cat: "Technical",
    desc: "Weekly CP sessions, hackathon squads and open-source sprints for every skill level.",
    membersCount: 210,
    leader: { name: "Prof. S. Agarwal", email: "coding.lead@mitsgwl.ac.in" },
    contactPhone: "+91 98200 11223"
  },
  {
    id: "demo-club-dramatics",
    name: "Dramatics Society",
    cat: "Cultural",
    desc: "Street plays, stage productions and mime — the loudest green room on campus.",
    membersCount: 95,
    leader: { name: "Ananya Joshi", email: "dramatics@mitsgwl.ac.in" },
    contactPhone: "+91 98270 55667"
  },
  {
    id: "demo-club-cricket",
    name: "Cricket Club",
    cat: "Sports",
    desc: "Net sessions every evening and the inter-hostel trophy every spring.",
    membersCount: 160,
    leader: { name: "Coach M. Singh", email: "cricket@mitsgwl.ac.in" },
    contactPhone: "+91 98900 44556"
  },
  {
    id: "demo-club-literary",
    name: "Literary Circle",
    cat: "Literary",
    desc: "Debates, quizzes, poetry slams and the campus literary magazine — Ink & Echo.",
    membersCount: 64,
    leader: { name: "Meera Patel", email: "literary@mitsgwl.ac.in" },
    contactPhone: "+91 98110 22334"
  },
  {
    id: "demo-club-nss",
    name: "NSS Volunteer Cell",
    cat: "Social",
    desc: "Blood drives, village visits and weekend clean-up marches. Service before self.",
    membersCount: 80,
    leader: { name: "Dr. P. Nair", email: "nss@mitsgwl.ac.in" },
    contactPhone: "+91 98060 77889"
  }
];

const BASE_CERTS = [
  {
    id: "demo-cert-1",
    title: "HackNova 2026 Finalist",
    club: "Coding Club",
    cat: "technical",
    date: dayOffset(-10),
    credits: 5,
    badgeType: "credits"
  },
  {
    id: "demo-cert-2",
    title: "Cultural Night Volunteer",
    club: "Cultural Club",
    cat: "cultural",
    date: dayOffset(-20),
    credits: 3,
    badgeType: "credits"
  },
  {
    id: "demo-cert-3",
    title: "Blood Donation Camp",
    club: "NSS Unit",
    cat: "social",
    date: dayOffset(-30),
    credits: 4,
    badgeType: "credits"
  },
  {
    id: "demo-cert-4",
    title: "Cricket Championship Participation",
    club: "Cricket Club",
    cat: "sports",
    date: dayOffset(-40),
    credits: 0,
    badgeType: "issued"
  },
  {
    id: "demo-cert-5",
    title: "Poetry Slam Winner",
    club: "Literary Circle",
    cat: "literary",
    date: dayOffset(-5),
    credits: 0,
    badgeType: "issued"
  }
];

function loadState() {
  try {
    const raw = sessionStorage.getItem(STATE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && Array.isArray(parsed.going) && Array.isArray(parsed.joined)) return parsed;
  } catch {
    /* corrupted or unavailable — fall back to defaults */
  }
  return { going: [...BASE_GOING], joined: [...BASE_JOINED] };
}

function saveState(state) {
  try {
    sessionStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    /* tab-local persistence is best-effort */
  }
}

/** Current demo registrations (event ids the demo user is going to). */
export function demoGoingIds() {
  return loadState().going;
}

/** Toggle the demo user's RSVP for an event. Returns true when now going. */
export function toggleDemoGoing(eventId) {
  const state = loadState();
  const at = state.going.indexOf(eventId);
  const nowGoing = at === -1;
  if (nowGoing) state.going.push(eventId);
  else state.going.splice(at, 1);
  saveState(state);
  return nowGoing;
}

/** Sample events, with rsvpCount adjusted for any RSVPs made in this session. */
export function demoEvents() {
  const going = loadState().going;
  return BASE_EVENTS.map((e) => {
    const base = BASE_GOING.includes(e.id);
    const now = going.includes(e.id);
    const delta = (now ? 1 : 0) - (base ? 1 : 0);
    return { ...e, rsvpCount: Math.max(0, (Number(e.rsvpCount) || 0) + delta) };
  });
}

/** Sample clubs. */
export function demoClubs() {
  return BASE_CLUBS.map((c) => ({ ...c }));
}

/** Sample certificates issued to the demo user. */
export function demoCerts() {
  return BASE_CERTS.map((c) => ({ ...c }));
}

/** RSVP map shaped like the dashboard's (`{ eventId: [uid, ...] }`). */
export function demoRsvpsForDashboard() {
  const map = {};
  loadState().going.forEach((id) => {
    map[id] = [DEMO_USER.uid];
  });
  return map;
}

/** RSVP map shaped like the events page's (`{ eventId: [{ uid, name, ... }] }`). */
export function demoRsvpsForEvents() {
  const map = {};
  loadState().going.forEach((id) => {
    map[id] = [
      { uid: DEMO_USER.uid, name: DEMO_USER.displayName, email: DEMO_USER.email }
    ];
  });
  return map;
}

/** Club ids the demo user belongs to. */
export function demoJoinedClubIds() {
  return [...loadState().joined];
}

/** Profile object for the settings form. */
export function demoProfile() {
  return {
    studentName: DEMO_USER.displayName,
    name: DEMO_USER.displayName,
    rollNo: "21CS1042",
    collegeEmail: DEMO_USER.email,
    email: DEMO_USER.email,
    phone: "+91 98765 43210",
    year: 3,
    branch: "Computer Science",
    bio: "Final-year CSE student who loves building things — hackathons by night, hostel cricket by evening.",
    interests: "Web development, cricket, photography",
    linkedin: "https://linkedin.com/in/aaravsharma",
    portfolio: "https://github.com/aaravsharma"
  };
}

/** Stat numbers used by the dashboard credits bar and the clubs stats rail. */
export function demoStats() {
  const certs = demoCerts();
  const credits = certs.reduce((sum, c) => sum + (Number(c.credits) || 0), 0);
  return { rsvps: loadState().going.length, certs: certs.length, credits };
}

const STYLE_ID = "demoBannerStyle";

function ensureBannerStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
#demoBanner{position:fixed;left:16px;bottom:16px;z-index:200;display:flex;align-items:center;gap:12px;padding:9px 14px;border-radius:999px;background:#0f172a;color:#e2e8f0;font:600 12.5px/1.2 system-ui,-apple-system,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.4);border:1px solid rgba(148,163,184,.4);max-width:calc(100vw - 32px)}
#demoBanner .demo-dot{width:8px;height:8px;border-radius:50%;background:#fbbf24;flex:none;box-shadow:0 0 8px rgba(251,191,36,.8)}
#demoBanner span{opacity:.95}
#demoBanner button{flex:none;cursor:pointer;border:1px solid rgba(226,232,240,.45);background:rgba(226,232,240,.12);color:#f8fafc;font:700 12px/1 system-ui,-apple-system,sans-serif;padding:6px 12px;border-radius:999px;transition:background .15s ease}
#demoBanner button:hover{background:rgba(226,232,240,.24)}
@media (max-width:520px){#demoBanner{left:10px;right:10px;bottom:10px;justify-content:center}}
`;
  document.head.appendChild(style);
}

/**
 * Show the fixed "demo mode" pill (bottom-left, above toasts). Idempotent —
 * safe to call from every page's boot path.
 */
export function mountDemoBanner() {
  if (document.getElementById("demoBanner")) return;
  ensureBannerStyle();
  const el = document.createElement("div");
  el.id = "demoBanner";
  el.setAttribute("role", "status");

  const dot = document.createElement("i");
  dot.className = "demo-dot";
  dot.setAttribute("aria-hidden", "true");

  const text = document.createElement("span");
  text.textContent = "Demo mode · sample data, nothing is saved";

  const exit = document.createElement("button");
  exit.type = "button";
  exit.textContent = "Exit demo";
  exit.addEventListener("click", exitDemo);

  el.append(dot, text, exit);
  document.body.appendChild(el);
}
