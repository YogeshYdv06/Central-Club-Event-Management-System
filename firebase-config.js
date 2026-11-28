export const firebaseConfig = {
  apiKey: "AIzaSyAQPgWet09ttye3AdoefXRuI7Jl0ctitaE",
  authDomain: "campushub-1d993.firebaseapp.com",
  projectId: "campushub-1d993",
  storageBucket: "campushub-1d993.firebasestorage.app",
  messagingSenderId: "778362895180",
  appId: "1:778362895180:web:b9c0047ac3a26b45d12de9"
};

// Web Push VAPID key pair (Firebase Console → Project settings → Cloud
// Messaging → Web Push certificates → Generate key pair → Key pair value).
// Without it, push.js reports "no-vapid" and the Settings toggle explains
// how to finish setup; everything else in the portal keeps working.
export const VAPID_KEY =
  "BPag08ciLez_1C_G25AnRrgkmCX_JV4midG8QW-W9eGl6xQjQ66ffu6ylULTH4v5Vdb9TEt_sNkC5HL8_KZ6CVc";
