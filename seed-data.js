// seed-data.js — starter campus content for MITSConnect.
//
// This module is DATA ONLY (no Firebase imports) so it runs in both the
// browser and Node. It is the single source of truth for the starter clubs
// and events that get WRITTEN INTO FIRESTORE by:
//
//   • the admin-only "Load starter clubs / events" buttons (seed-firestore.js
//     → clubs.html / events.html), and
//   • the server-side script  `npm run seed`  (scripts/seed-campus-data.mjs).
//
// Nothing here is rendered directly: every page keeps reading live from
// Firestore, and once seeded each club/event is an ordinary database
// document that admins can edit or delete from the portal UI. Seeding is
// idempotent — existing documents are never overwritten.

/** Organizer / club leader contact used across the starter content. */
export const ORGANIZER = Object.freeze({
  name: "Yogesh Yadav",
  email: "26ir1yo77@gmail.com",
  whatsappUrl: "https://chat.whatsapp.com/D5Ljplrv6mIGYDekoPav2f?mode=gi_t"
});

/**
 * Starter clubs — one per campus domain (plus a second technical club).
 * Field names match the Create-club form in clubs.js exactly, so seeded
 * documents open cleanly in the admin edit modal.
 * `localCover` points at the generated domain background in assets/events/.
 */
export const STARTER_CLUBS = Object.freeze([
  {
    id: "codecraft",
    name: "CodeCraft Coding Club",
    cat: "Technical",
    theme: "blue",
    icon: "code",
    desc: "The home for programmers at MITS — weekly coding jams, DSA practice circles, open-source sprints and hackathon teams. All branches welcome, from first-year beginners to competitive coders.",
    localCover: "assets/events/bg-technical.jpg"
  },
  {
    id: "robotics-ai",
    name: "Robotics & AI Circle",
    cat: "Technical",
    theme: "teal",
    icon: "cpu",
    desc: "Build bots, train models and fly drones. Hands-on workshops with Arduino, Raspberry Pi and computer vision, plus a lab team that competes in national robotics and AI championships.",
    localCover: "assets/events/bg-technical.jpg"
  },
  {
    id: "rhythmz",
    name: "Rhythmz Cultural Crew",
    cat: "Cultural",
    theme: "purple",
    icon: "music",
    desc: "Music, dance, drama and fashion — the crew behind every stage at MITS. Open rehearsals, band jams, choreography sessions and the annual Fusion Night production.",
    localCover: "assets/events/bg-cultural.jpg"
  },
  {
    id: "arena-sports",
    name: "Arena Sports Club",
    cat: "Sports",
    theme: "green",
    icon: "ball",
    desc: "Cricket, football, basketball, athletics and e-sports. Regular practice matches, inter-branch leagues and fitness camps — play for fun or train for the university team.",
    localCover: "assets/events/bg-sports.jpg"
  },
  {
    id: "quill-verse",
    name: "Quill & Verse Literary Society",
    cat: "Literary",
    theme: "orange",
    icon: "book",
    desc: "Debates, poetry slams, creative-writing circles, quizzes and the campus magazine. A space for readers, writers and speakers to find their voice and share it on stage.",
    localCover: "assets/events/bg-literary.jpg"
  },
  {
    id: "udaan",
    name: "Udaan Social Impact Club",
    cat: "Social",
    theme: "pink",
    icon: "users",
    desc: "Service with a smile — blood-donation camps, teaching drives in nearby villages, cleanliness and plantation campaigns, and fundraising for causes that matter.",
    localCover: "assets/events/bg-social.jpg"
  },
  {
    id: "ecell",
    name: "E-Cell MITS",
    cat: "General",
    theme: "teal",
    icon: "flask",
    desc: "The entrepreneurship cell — idea validation workshops, founder talks, pitch practice and a campus incubator network that turns student projects into real startups.",
    localCover: "assets/events/bg-innovation.jpg"
  }
]);

/**
 * Starter events — one flagship event per club, spread across every domain.
 * Field names match the Post-event form in events.js. Dates are ahead of
 * the seeding date; admins can move them from the Edit-event modal.
 *
 * `id` is a deterministic Firestore document id so re-running a seed never
 * duplicates an event. `rsvpCount`, `createdBy`, `createdByName`, `public`
 * and timestamps are added by the seeder, not here.
 */
export const STARTER_EVENTS = Object.freeze([
  {
    id: "ev-hackmits-2026",
    title: "HackMITS 24-Hour Hackathon",
    club: "CodeCraft Coding Club",
    cat: "Technical",
    date: "2026-12-12",
    time: "09:00",
    location: "CSE Block, MITS",
    capacity: 120,
    tagline: "Code • Build • Innovate",
    description: "Teams of 2–4 get 24 hours to ship a working prototype around smart-campus and open-innovation tracks. Mentors on floor, midnight snacks, and prizes for the top three builds.",
    localCover: "assets/events/bg-technical.jpg"
  },
  {
    id: "ev-robo-soccer-2026",
    title: "Robo Soccer Challenge",
    club: "Robotics & AI Circle",
    cat: "Technical",
    date: "2026-12-19",
    time: "10:00",
    location: "Mechanical Lab Arena, MITS",
    capacity: 60,
    tagline: "Build • Bot • Battle",
    description: "Design a wired or wireless bot and take on rival teams in a knockout robo-football league. Starter kits available in the lab; judging on goals, control and design.",
    localCover: "assets/events/bg-technical.jpg"
  },
  {
    id: "ev-fusion-night-2026",
    title: "Fusion Night — Music & Dance Fest",
    club: "Rhythmz Cultural Crew",
    cat: "Cultural",
    date: "2026-12-20",
    time: "18:00",
    location: "Open Air Theatre, MITS",
    capacity: 300,
    tagline: "Dance • Music • Vibes",
    description: "The biggest stage of the semester — band performances, classical and hip-hop dance crews, a fashion walk and the headline DJ set under the winter sky.",
    localCover: "assets/events/bg-cultural.jpg"
  },
  {
    id: "ev-mits-premier-league-2026",
    title: "MITS Premier League — Cricket Tournament",
    club: "Arena Sports Club",
    cat: "Sports",
    date: "2026-12-14",
    time: "08:00",
    location: "Main Sports Ground, MITS",
    capacity: 220,
    tagline: "Play • Compete • Win",
    description: "Inter-branch T10 cricket league with group stages, semi-finals and a final under lights. Register your branch squad of 8; umpires and live scoring provided.",
    localCover: "assets/events/bg-sports.jpg"
  },
  {
    id: "ev-open-mic-2026",
    title: "Open Mic & Poetry Slam",
    club: "Quill & Verse Literary Society",
    cat: "Literary",
    date: "2026-12-16",
    time: "17:00",
    location: "Central Library Auditorium, MITS",
    capacity: 90,
    tagline: "Write • Speak • Inspire",
    description: "Five minutes on the mic — poetry, storytelling, stand-up or song. Sign up at the door for a slot, or just come listen; audience-choice award for the best act.",
    localCover: "assets/events/bg-literary.jpg"
  },
  {
    id: "ev-blood-donation-2026",
    title: "Blood Donation & Wellness Camp",
    club: "Udaan Social Impact Club",
    cat: "Social",
    date: "2026-12-18",
    time: "09:30",
    location: "Health Centre Hall, MITS",
    capacity: 150,
    tagline: "Donate Blood • Save Lives",
    description: "A certified hospital team runs safe donations with free health check-ups (BP, haemoglobin, BMI). Donors receive certificates and refreshments; volunteers welcome.",
    localCover: "assets/events/bg-social.jpg"
  },
  {
    id: "ev-startup-pitch-2026",
    title: "Startup Pitch Deck Showcase",
    club: "E-Cell MITS",
    cat: "General",
    date: "2026-12-22",
    time: "14:00",
    location: "Seminar Hall, Admin Block, MITS",
    capacity: 100,
    tagline: "Pitch • Build • Launch",
    description: "Student teams pitch to a panel of founders and alumni investors. Six minutes to pitch, four for questions — best idea wins incubation support and a mentor for a semester.",
    localCover: "assets/events/bg-innovation.jpg"
  }
]);

/**
 * Shared helper: validates a bundled cover path (assets/events/… or
 * assets/clubs/…). Kept here so the seeder, the card renderers and the
 * tests all agree on what a safe local background looks like.
 */
export function isValidLocalCover(path) {
  return (
    typeof path === "string" &&
    /^assets\/(events|clubs)\/[a-z0-9_-]+\.(jpg|jpeg|png|webp)$/i.test(path.trim())
  );
}
