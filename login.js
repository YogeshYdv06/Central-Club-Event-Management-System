import {
  GoogleAuthProvider,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js";

import { auth, ALLOWED_DOMAIN, MENTOR_DOMAIN, DEFAULT_ADMIN_EMAILS, checkIsAdmin } from "./firebase-init.js";
import { USER_KEY, initThemeToggle } from "./utils.js";

const DASHBOARD_URL = "Dashboard.html";
const ROLE_SESSION_KEY = "campushub_pending_role";

const tabs = document.querySelectorAll(".tab");
const toast = document.getElementById("toast");
const googleBtn = document.getElementById("google");
const headSignin = document.getElementById("headSignin");
const noteText = document.getElementById("noteText");
const resumeLink = document.getElementById("resumeLink");

let role = "student";

function store(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    console.error("Storage error:", error);
  }
}

// Theme toggle
initThemeToggle("theme");

/**
 * Same-origin return path from ?next= (used by scanned check-in links).
 * Only relative absolute paths are honoured — never external URLs.
 */
function safeNextPath() {
  try {
    const p = new URLSearchParams(window.location.search).get("next");
    if (p && p.startsWith("/") && !p.startsWith("//") && !p.startsWith("/\\")) {
      return p;
    }
  } catch { /* ignore */ }
  return null;
}

// Show quick shortcut only if already authenticated
onAuthStateChanged(auth, (user) => {
  if (resumeLink) {
    resumeLink.hidden = !user;
    const next = user && safeNextPath();
    if (next) {
      resumeLink.href = next;
      resumeLink.textContent = "Continue →";
    }
  }
});

// Student / Mentor tabs
const notes = {
  student: `Secure sign-in with Google. Use your college email address (@${ALLOWED_DOMAIN}) or mentor address (@${MENTOR_DOMAIN}).`,
  mentor: `Secure sign-in with Google. Mentors: use your @${MENTOR_DOMAIN} address; organizers use an authorized whitelisted email address.`
};

tabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    tabs.forEach((t) => {
      t.setAttribute("aria-selected", String(t === tab));
    });

    role = tab.dataset.role;
    if (noteText) noteText.textContent = notes[role];
    if (toast) toast.textContent = "";
  });
});

// Authentication error messages
const errors = {
  "auth/popup-closed-by-user": "Sign-in was cancelled.",
  "auth/popup-blocked":
    "Pop-up was blocked. Allow pop-ups in your browser address bar, or open the site in a separate browser tab.",
  "auth/unauthorized-domain":
    "This domain is not authorized in Firebase Console (Authentication → Settings → Authorized domains).",
  "auth/network-request-failed": "Network error. Check your internet connection.",
  "auth/operation-not-allowed": "Google sign-in is not enabled in Firebase."
};

async function finalizeAuthenticatedUser(user, chosenRole) {
  const email = (user.email || "").toLowerCase().trim();

  if (chosenRole === "mentor") {
    const authorized = await checkIsAdmin(user);
    if (!authorized) {
      await signOut(auth);
      if (toast) {
        // Name the email Google actually returned — a mismatch here usually
        // means the account chooser picked a different account, not that the
        // intended mentor is missing from the admin list.
        toast.textContent =
          `Access Denied: ${email || "this account"} is not authorized for Mentor login. ` +
          "Ask an admin to add you to the organizers list, then try again.";
      }
      return;
    }
  } else if (
    !email.endsWith("@" + ALLOWED_DOMAIN) &&
    !email.endsWith("@" + MENTOR_DOMAIN) &&
    !DEFAULT_ADMIN_EMAILS.includes(email)
  ) {
    await signOut(auth);
    if (toast) {
      toast.textContent = `Please sign in with your college email (@${ALLOWED_DOMAIN}) or mentor email (@${MENTOR_DOMAIN}).`;
    }
    return;
  }

  store(
    USER_KEY,
    JSON.stringify({
      name: user.displayName || user.email,
      email: user.email,
      photo: user.photoURL || "",
      uid: user.uid,
      role: chosenRole === "mentor" ? "Mentor" : "Student"
    })
  );

  // Return to where the student came from (e.g. a scanned check-in link),
  // otherwise land on the dashboard.
  const next = safeNextPath();
  window.location.href = next || DASHBOARD_URL;
}

// Handle redirect sign-in completion (used as fallback when pop-ups are blocked on top-level tabs)
(async () => {
  try {
    const redirectResult = await getRedirectResult(auth);
    if (redirectResult && redirectResult.user) {
      let pendingRole = "student";
      try {
        pendingRole = sessionStorage.getItem(ROLE_SESSION_KEY) || "student";
        sessionStorage.removeItem(ROLE_SESSION_KEY);
      } catch { /* ignore */ }
      await finalizeAuthenticatedUser(redirectResult.user, pendingRole);
    }
  } catch (error) {
    console.error("Redirect authentication error:", error);
    if (toast) {
      toast.textContent = errors[error.code] || `Sign-in failed: ${error.message}`;
    }
  }
})();

async function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({
    prompt: "select_account"
  });

  if (googleBtn) googleBtn.disabled = true;
  if (headSignin) headSignin.disabled = true;
  if (toast) toast.textContent = "Opening Google...";

  try {
    const result = await signInWithPopup(auth, provider);
    await finalizeAuthenticatedUser(result.user, role);
  } catch (error) {
    console.error("Firebase authentication error:", error);

    const inIframe = window.self !== window.top;

    // On a normal top-level tab, fall back to redirect sign-in if pop-ups are blocked.
    if (error.code === "auth/popup-blocked" && !inIframe) {
      try {
        sessionStorage.setItem(ROLE_SESSION_KEY, role);
      } catch { /* ignore */ }
      if (toast) toast.textContent = "Pop-up blocked — redirecting to Google Sign-In...";
      await signInWithRedirect(auth, provider);
      return;
    }

    if (toast) {
      if (error.code === "auth/popup-blocked" && inIframe) {
        toast.textContent =
          "Pop-ups are blocked in the embedded preview iframe. Allow pop-ups in your browser address bar, or test from a direct tab/deployment.";
      } else {
        toast.textContent = errors[error.code] || `Sign-in failed: ${error.message}`;
      }
    }
  } finally {
    if (googleBtn) googleBtn.disabled = false;
    if (headSignin) headSignin.disabled = false;
  }
}

googleBtn?.addEventListener("click", signIn);
headSignin?.addEventListener("click", signIn);
