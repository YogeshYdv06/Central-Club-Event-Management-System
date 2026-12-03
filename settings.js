import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js";
import { doc, getDoc, serverTimestamp, setDoc } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { auth, db, checkIsAdmin } from "./firebase-init.js";
import { ensureStudentProfile } from "./student-profile.js";
import { probePushSupport, enablePush, disablePush, hasLocalToken } from "./push.js";
import {
  isDemoMode,
  clearDemoMode,
  DEMO_USER,
  demoProfile,
  mountDemoBanner,
  exitDemo
} from "./demo.js?v=20261127b";
import { getStoredSession } from "./utils.js";

const $ = (id) => document.getElementById(id);
const loading = $("authLoading");
const app = $("settingsApp");
const form = $("profileForm");
const saveButton = $("saveButton");
const formAlert = $("formAlert");
const DOMAIN = "mitsgwl.ac.in";
const MENTOR_DOMAIN = "mitsgwalior.in";
let currentUser = null;
let toastTimer;

function showToast(message) {
  const toast = $("settingsToast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3200);
}

function setAlert(message, type) {
  formAlert.textContent = message;
  formAlert.className = `form-alert ${type}`;
  formAlert.hidden = !message;
}

function setFieldError(name, message = "") {
  const input = $(name);
  const error = $(`${name}Error`);
  if (input) input.setAttribute("aria-invalid", message ? "true" : "false");
  if (error) error.textContent = message;
}

function populate(data, user) {
  $("name").value = data.studentName || data.name || user.displayName || "";
  $("rollNo").value = data.rollNo || "";
  $("collegeEmail").value = (data.collegeEmail || data.email || user.email || "").toLowerCase();
  $("phone").value = data.phone || "";
  $("year").value = data.year ? String(data.year) : "";
  $("branch").value = data.branch || "";
  $("bio").value = data.bio || "";
  $("interests").value = data.interests || "";
  $("linkedin").value = data.linkedin || "";
  $("portfolio").value = data.portfolio || data.github || "";
  $("bioCount").textContent = String($("bio").value.length);
}

function readValues() {
  return {
    name: $("name").value.trim().replace(/\s+/g, " "),
    rollNo: $("rollNo").value.trim().toUpperCase(),
    collegeEmail: $("collegeEmail").value.trim().toLowerCase(),
    phone: $("phone").value.trim(),
    year: Number($("year").value) || 0,
    branch: $("branch").value,
    bio: $("bio").value.trim(),
    interests: $("interests").value.trim(),
    linkedin: $("linkedin").value.trim(),
    portfolio: $("portfolio").value.trim()
  };
}

function validWebUrl(value) {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch { return false; }
}

function validate(data) {
  ["name", "rollNo", "collegeEmail", "phone", "year", "branch", "linkedin", "portfolio"].forEach((key) => setFieldError(key));
  let ok = true;
  const fail = (field, message) => { setFieldError(field, message); ok = false; };
  if (!data.name) fail("name", "Full name is required.");
  else if (data.name.length < 3) fail("name", "Enter at least 3 characters.");
  else if (!/^[\p{L}][\p{L} .'-]*$/u.test(data.name)) fail("name", "Use letters, spaces, dots, apostrophes or hyphens.");
  if (!data.rollNo) fail("rollNo", "Enrollment / roll number is required.");
  else if (!/^[A-Z0-9/-]{4,20}$/.test(data.rollNo)) fail("rollNo", "Use 4–20 letters, numbers, slashes or hyphens.");
  if (!data.collegeEmail) fail("collegeEmail", "College email is required.");
  else if (!(new RegExp(`^[a-z0-9._%+-]+@${DOMAIN.replaceAll(".", "\\.")}$`, "i").test(data.collegeEmail) || ((data.collegeEmail || "").toLowerCase().endsWith("@" + MENTOR_DOMAIN) && (currentUser?.email || "").toLowerCase() === data.collegeEmail))) fail("collegeEmail", `Enter a valid @${DOMAIN} or @${MENTOR_DOMAIN} address.`);
  if (data.phone && !/^[6-9]\d{9}$/.test(data.phone)) fail("phone", "Enter a valid 10-digit Indian mobile number.");
  if (![1, 2, 3, 4].includes(data.year)) fail("year", "Select your current year.");
  if (!["CSE", "IT", "AIML", "DS", "ECE", "EE", "ME", "CE"].includes(data.branch)) fail("branch", "Select your branch.");
  if (!validWebUrl(data.linkedin)) fail("linkedin", "Enter a full link beginning with https://.");
  if (!validWebUrl(data.portfolio)) fail("portfolio", "Enter a full link beginning with https://.");
  return ok;
}

async function loadProfile(user) {
  let profile = {};
  try {
    const snapshot = await getDoc(doc(db, "users", user.uid));
    if (snapshot.exists()) profile = snapshot.data();
  } catch (error) {
    console.warn("Could not load student settings:", error);
    setAlert("We couldn't load your saved profile. You can still enter your details and try saving.", "error");
  }
  populate(profile, user);
}

/**
 * Demo mode: settings page with a prefilled sample profile — no Firestore
 * reads/writes. Arm with settings.html?demo=1 (or arrive from the demo
 * dashboard). Replicates the real boot's finally steps so the push card and
 * app shell always render.
 */
function bootDemoSettings() {
  currentUser = DEMO_USER;
  try {
    $("portalRole").textContent = "Student Portal";
    const accountEmail = DEMO_USER.email;
    $("accountEmail").textContent = accountEmail;
    $("userName").textContent = DEMO_USER.displayName;
    $("userEmail").textContent = accountEmail;
    $("avatar").textContent = DEMO_USER.displayName.charAt(0).toUpperCase();
    populate(demoProfile(), DEMO_USER);
  } catch (error) {
    console.error("Demo settings initialization failed:", error);
  } finally {
    initPushCard().catch((err) => console.warn("Push card init failed:", err));
    loading.hidden = true;
    app.hidden = false;
    if (window.lucide) window.lucide.createIcons();
    mountDemoBanner();
  }
}

// Returning signed-in user: reveal Settings instantly from the cached session
// (no "Checking authentication…" flash). onAuthStateChanged confirms + loads.
const cachedSession = getStoredSession();
if (cachedSession && !isDemoMode()) {
  const cachedAdmin = String(cachedSession.role || "").toLowerCase() === "mentor";
  const cachedName = cachedSession.name || cachedSession.email || "Student";
  const setText = (id, value) => { const el = $(id); if (el) el.textContent = value; };
  setText("portalRole", cachedAdmin ? "Organizer Portal" : "Student Portal");
  setText("accountEmail", cachedSession.email || "Google account");
  setText("userName", cachedName);
  setText("userEmail", cachedSession.email || "");
  setText("avatar", cachedName.trim().charAt(0).toUpperCase());
  if (loading) loading.hidden = true;
  if (app) app.hidden = false;
  if (window.lucide) window.lucide.createIcons();
}

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    if (isDemoMode()) {
      bootDemoSettings();
      return;
    }
    window.location.replace("index.html");
    return;
  }
  clearDemoMode();
  currentUser = user;
  try {
    const isAdmin = await checkIsAdmin(user);
    $("portalRole").textContent = isAdmin ? "Organizer Portal" : "Student Portal";
    const accountEmail = user.email || "Google account";
    $("accountEmail").textContent = accountEmail;
    $("userName").textContent = user.displayName || accountEmail;
    $("userEmail").textContent = accountEmail;
    $("avatar").textContent = (user.displayName || accountEmail || "?").trim().charAt(0).toUpperCase();

    // Students who haven't completed the required details are guided through the existing form first.
    await ensureStudentProfile(user, { isAdmin });
    await loadProfile(user);
  } catch (error) {
    console.error("Settings initialization failed:", error);
    setAlert("Your settings could not be fully loaded. Please refresh and try again.", "error");
  } finally {
    // Probe push support even if profile load failed — the card must never
    // sit on "Checking…" forever.
    initPushCard().catch((err) => console.warn("Push card init failed:", err));
    loading.hidden = true;
    app.hidden = false;
    if (window.lucide) window.lucide.createIcons();
  }
});

form.addEventListener("input", (event) => {
  if (event.target.id === "bio") $("bioCount").textContent = String(event.target.value.length);
  if (event.target.id) setFieldError(event.target.id);
  if (!formAlert.hidden) setAlert("", "");
});
form.addEventListener("change", (event) => { if (event.target.id) setFieldError(event.target.id); });

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentUser) return;
  const data = readValues();
  if (!validate(data)) {
    const firstInvalid = form.querySelector('[aria-invalid="true"]');
    firstInvalid?.focus();
    firstInvalid?.scrollIntoView({ behavior: "smooth", block: "center" });
    setAlert("Please check the highlighted fields and try again.", "error");
    return;
  }

  // Demo mode: validate the form but never write to Firestore.
  if (isDemoMode()) {
    showToast("Demo mode — changes aren't saved.");
    return;
  }

  saveButton.disabled = true;
  saveButton.querySelector("span").textContent = "Saving...";
  setAlert("", "");
  try {
    await setDoc(doc(db, "users", currentUser.uid), {
      uid: currentUser.uid,
      name: data.name,
      studentName: data.name,
      // Keep the Google sign-in address as the canonical account email.
      email: (currentUser.email || data.collegeEmail).toLowerCase(),
      collegeEmail: data.collegeEmail,
      rollNo: data.rollNo,
      phone: data.phone,
      year: data.year,
      branch: data.branch,
      bio: data.bio,
      interests: data.interests,
      linkedin: data.linkedin,
      portfolio: data.portfolio,
      studentProfileComplete: true,
      updatedAt: serverTimestamp()
    }, { merge: true });
    setAlert("Your profile has been updated successfully.", "success");
    showToast("Profile changes saved");
    $("userName").textContent = data.name;
    $("avatar").textContent = data.name.charAt(0).toUpperCase();
  } catch (error) {
    console.error("Saving student settings failed:", error);
    setAlert("We couldn't save your changes. Check your connection and try again.", "error");
  } finally {
    saveButton.disabled = false;
    saveButton.querySelector("span").textContent = "Save changes";
  }
});

$("logoutBtn").addEventListener("click", async () => {
  if (isDemoMode()) {
    exitDemo();
    return;
  }
  try { await signOut(auth); } catch (error) { console.error("Sign out failed:", error); }
});

const sidebar = $("sidebar");
const backdrop = $("sidebarBackdrop");
const menuButton = $("menuBtn");
function closeMenu() {
  sidebar?.classList.remove("open");
  backdrop?.classList.remove("show");
  menuButton?.setAttribute("aria-expanded", "false");
}
menuButton?.addEventListener("click", () => {
  const open = sidebar.classList.toggle("open");
  backdrop.classList.toggle("show", open);
  menuButton.setAttribute("aria-expanded", String(open));
});
backdrop?.addEventListener("click", closeMenu);
document.querySelectorAll(".sidebar a").forEach((link) => link.addEventListener("click", closeMenu));

/* ------------------------------------------------------------------ */
/* Event reminders (Web Push)                                          */
/* ------------------------------------------------------------------ */

const pushDot = $("pushStatusDot");
const pushText = $("pushStatusText");
const pushBtn = $("pushToggleBtn");
const pushTestBtn = $("pushTestBtn");
const pushHelp = $("pushHelp");
let pushState = "unknown"; // "on" | "off" | "blocked" | "unsupported" | "no-vapid"

function renderPushCard(state, message) {
  pushState = state;
  const dotState =
    state === "on" ? "on" :
    state === "off" || state === "blocked" ? "off" :
    state === "unsupported" || state === "no-vapid" ? "error" : "checking";
  pushDot.dataset.state = dotState;
  pushText.textContent = message;

  const label = pushBtn.querySelector("span");
  if (state === "on") {
    pushBtn.disabled = false;
    label.textContent = "Turn off reminders";
  } else if (state === "off") {
    pushBtn.disabled = false;
    label.textContent = "Enable reminders";
  } else {
    pushBtn.disabled = true;
    label.textContent = "Enable reminders";
  }

  // The test notification verifies the browser display path instantly —
  // useful in every state except "not supported at all".
  if (pushTestBtn) {
    pushTestBtn.disabled =
      state === "unsupported" || state === "no-vapid" || state === "checking";
  }

  if (state === "no-vapid") {
    pushHelp.textContent =
      "Finish setup: Firebase Console → Project settings → Cloud Messaging → Web Push certificates → Generate key pair, then paste it as VAPID_KEY in firebase-config.js.";
  } else if (state === "unsupported") {
    pushHelp.textContent =
      "This browser can't receive push notifications. Try Chrome, Edge or Firefox on desktop/Android, or add the portal to your home screen on iOS 16.4+.";
  } else if (state === "blocked") {
    pushHelp.textContent =
      "Notifications are blocked for this site. Allow them in your browser's address-bar lock icon, then try again.";
  } else if (state === "on") {
    pushHelp.textContent =
      "Reminders are on for this device. You'll get a push before events you've registered for.";
  } else {
    pushHelp.textContent =
      "Get a nudge on this device a few hours before an event you're attending — even when the portal isn't open.";
  }
}

async function initPushCard() {
  const probe = await probePushSupport();
  if (!probe.ok) {
    renderPushCard(
      probe.reason === "no-vapid" ? "no-vapid" : "unsupported",
      probe.reason === "no-vapid"
        ? "Push isn't configured yet (missing VAPID key)."
        : "Push notifications aren't supported on this browser."
    );
    return;
  }
  if (probe.permission === "denied") {
    renderPushCard("blocked", "Notifications are blocked for this site.");
    return;
  }
  if (probe.permission === "granted" && hasLocalToken()) {
    renderPushCard("on", "Reminders are on for this device.");
  } else {
    renderPushCard("off", "Reminders are off for this device.");
  }
}

pushBtn?.addEventListener("click", async () => {
  if (!currentUser) return;
  // Demo mode: never request a token or write fcmTokens.
  if (isDemoMode()) {
    showToast("Demo mode — reminders can't be enabled here.");
    return;
  }
  const uid = currentUser.uid;
  pushBtn.disabled = true;
  const label = pushBtn.querySelector("span");

  try {
    if (pushState === "on") {
      const result = await disablePush(uid);
      if (result.ok) {
        renderPushCard("off", "Reminders are off for this device.");
        showToast("Event reminders turned off");
      } else {
        renderPushCard("on", "Couldn't turn reminders off — try again.");
      }
    } else {
      const result = await enablePush(uid);
      if (result.ok) {
        renderPushCard("on", "Reminders are on for this device.");
        showToast("Event reminders enabled");
      } else if (result.reason === "denied") {
        renderPushCard("blocked", "Notifications are blocked for this site.");
      } else if (result.reason === "no-vapid") {
        renderPushCard("no-vapid", "Push isn't configured yet (missing VAPID key).");
      } else if (result.reason === "unsupported") {
        renderPushCard("unsupported", "Push notifications aren't supported on this browser.");
      } else {
        renderPushCard("off", "Couldn't enable reminders — please try again.");
      }
    }
  } finally {
    if (!pushBtn.disabled) {
      label.textContent = pushState === "on" ? "Turn off reminders" : "Enable reminders";
    }
  }
});

/**
 * Instant browser-side proof that the display path works (permission →
 * service-worker notification). End-to-end FCM delivery is proven when the
 * hourly cron fires for an event inside the 2h/24h windows.
 */
pushTestBtn?.addEventListener("click", async () => {
  if (isDemoMode()) {
    showToast("Demo mode — notifications aren't available here.");
    return;
  }
  if (!("Notification" in window)) {
    showToast("This browser can't show notifications.");
    return;
  }
  try {
    if (Notification.permission === "denied") {
      showToast("Notifications are blocked — allow them in your browser settings first.");
      return;
    }
    if (Notification.permission === "default") {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        showToast("Permission not granted — try again and choose Allow.");
        return;
      }
    }
    const options = {
      body: "Reminders will look like this before your events. 🎉",
      icon: "assets/mits-logo.png",
      tag: "cc-test"
    };
    const reg = await navigator.serviceWorker?.getRegistration?.();
    if (reg && "showNotification" in reg) {
      await reg.showNotification("MITS Connect — test", options);
    } else {
      new Notification("MITS Connect — test", options);
    }
    showToast("Test notification shown — check your notifications tray");
  } catch (err) {
    console.error(err);
    showToast("Couldn't show a test notification.");
  }
});

