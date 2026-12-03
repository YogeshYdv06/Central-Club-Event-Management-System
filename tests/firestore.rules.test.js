// Security-rules tests for the Cloud-Function-free, transaction-based RSVP flow.
//
// Run with:  npm run test:rules
// (spins up the Firestore emulator, so Java must be installed)
//
// The helpers below mirror rsvp-client.js exactly: one transaction that writes
// the caller's RSVP document and the event's `rsvpCount` counter together.
const { readFileSync } = require('node:fs');
const { before, after, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds
} = require('@firebase/rules-unit-testing');
const {
  arrayUnion,
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
  runTransaction,
  writeBatch,
  serverTimestamp
} = require('firebase/firestore');

const projectId = 'mitsconnect-rules-test';
const EVENT_ID = 'event-1';
const STUDENT = { uid: 'student-1', email: 'student@mitsgwl.ac.in' };
const OTHER_STUDENT = { uid: 'student-2', email: 'student2@mitsgwl.ac.in' };
const ADMIN = { uid: 'organizer', email: 'mentor@mitsgwl.ac.in' };

let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: { rules: readFileSync('firestore.rules', 'utf8') }
  });
});

after(async () => env.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc('events/event-1').set({
      title: 'Test event',
      date: '2099-01-01',
      location: 'Campus',
      capacity: 2,
      rsvpCount: 0,
      createdBy: ADMIN.uid
    });
    await db.doc(`organizers/${ADMIN.email}`).set({ addedBy: ADMIN.uid });
  });
});

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function asUser(user) {
  return env
    .authenticatedContext(user.uid, { email: user.email, email_verified: true })
    .firestore();
}

function asOutsider() {
  return env.authenticatedContext('outsider', { email: 'outsider@example.com', email_verified: true }).firestore();
}

function rsvpPayload(user) {
  return {
    uid: user.uid,
    name: 'Test Student',
    email: user.email,
    photo: '',
    createdAt: serverTimestamp()
  };
}

/** Mirrors rsvp-client.js: RSVP document + rsvpCount move in one transaction. */
function toggleRsvp(db, eventId, user) {
  const eventRef = doc(db, 'events', eventId);
  const rsvpRef = doc(db, 'events', eventId, 'rsvps', user.uid);

  // Legacy (no-counter) events: Transaction.get doesn't accept queries in
  // this SDK build — resolve the fallback count before starting the tx.
  let legacyCount = 0;

  return (async () => {
    const pre = await getDoc(eventRef);
    if (pre.exists() && typeof pre.data().rsvpCount !== 'number') {
      legacyCount = (await getDocs(collection(db, 'events', eventId, 'rsvps'))).size;
    }

    return runTransaction(db, async (tx) => {
      const eventSnap = await tx.get(eventRef);
      if (!eventSnap.exists()) throw new Error('missing-event');
      const event = eventSnap.data();

      const rsvpSnap = await tx.get(rsvpRef);
      const hasCounter = typeof event.rsvpCount === 'number';
      const count = hasCounter ? Math.max(0, event.rsvpCount) : legacyCount;

    if (rsvpSnap.exists()) {
      const next = Math.max(0, count - 1);
      tx.delete(rsvpRef);
      if (hasCounter) tx.update(eventRef, { rsvpCount: next });
      return { going: false, count: next };
    }

    const capacity = Number(event.capacity) || 0;
    if (capacity > 0 && count >= capacity) throw new Error('full');

      tx.set(rsvpRef, rsvpPayload(user));
      tx.update(eventRef, { rsvpCount: count + 1 });
      return { going: true, count: count + 1 };
    });
  })();
}

/** Batched (non-transactional) variant used to attempt rule bypasses. */
function pairedJoin(db, eventId, user, newCount, overrides = {}) {
  const batch = writeBatch(db);
  batch.set(doc(db, 'events', eventId, 'rsvps', user.uid), {
    ...rsvpPayload(user),
    ...overrides.rsvp
  });
  batch.update(doc(db, 'events', eventId), { rsvpCount: newCount, ...overrides.event });
  return batch.commit();
}

/* ------------------------------------------------------------------ */
/* happy path                                                          */
/* ------------------------------------------------------------------ */

test('college student joins with one transaction that pairs the RSVP and the counter', async () => {
  const db = asUser(STUDENT);

  const result = await assertSucceeds(toggleRsvp(db, EVENT_ID, STUDENT));
  assert.deepEqual(result, { going: true, count: 1 });

  const rsvp = await assertSucceeds(getDoc(doc(db, 'events', EVENT_ID, 'rsvps', STUDENT.uid)));
  assert.ok(rsvp.exists());
  assert.equal(rsvp.data().uid, STUDENT.uid);

  const event = await assertSucceeds(getDoc(doc(db, 'events', EVENT_ID)));
  assert.equal(event.data().rsvpCount, 1);
});

test('a second student fills the last seat (capacity 2)', async () => {
  const first = asUser(STUDENT);
  const second = asUser(OTHER_STUDENT);

  await assertSucceeds(toggleRsvp(first, EVENT_ID, STUDENT));
  await assertSucceeds(toggleRsvp(second, EVENT_ID, OTHER_STUDENT));

  const event = await assertSucceeds(getDoc(doc(first, 'events', EVENT_ID)));
  assert.equal(event.data().rsvpCount, 2);
});

test('cancelling releases the seat and decrements the counter', async () => {
  const db = asUser(STUDENT);

  await assertSucceeds(toggleRsvp(db, EVENT_ID, STUDENT));
  const result = await assertSucceeds(toggleRsvp(db, EVENT_ID, STUDENT));

  assert.deepEqual(result, { going: false, count: 0 });
  const rsvp = await assertSucceeds(getDoc(doc(db, 'events', EVENT_ID, 'rsvps', STUDENT.uid)));
  assert.equal(rsvp.exists(), false);
  const event = await assertSucceeds(getDoc(doc(db, 'events', EVENT_ID)));
  assert.equal(event.data().rsvpCount, 0);
});

/* ------------------------------------------------------------------ */
/* capacity is enforced by the rules, not the UI                        */
/* ------------------------------------------------------------------ */

test('rules reject a third RSVP once capacity is reached', async () => {
  const db = asUser(STUDENT);
  await assertSucceeds(toggleRsvp(db, EVENT_ID, STUDENT));
  await assertSucceeds(toggleRsvp(asUser(OTHER_STUDENT), EVENT_ID, OTHER_STUDENT));

  const late = asUser({ uid: 'student-3', email: 'student3@mitsgwl.ac.in' });
  // Client-side guard: the transaction refuses to write at all.
  await assert.rejects(toggleRsvp(late, EVENT_ID, { uid: 'student-3', email: 'student3@mitsgwl.ac.in' }), /full/);

  // Rules-side guard: even a hand-rolled paired write cannot exceed capacity.
  await assertFails(pairedJoin(late, EVENT_ID, { uid: 'student-3', email: 'student3@mitsgwl.ac.in' }, 3));
});

/* ------------------------------------------------------------------ */
/* the counter cannot be forged                                        */
/* ------------------------------------------------------------------ */

test('student cannot bump the counter without creating their RSVP', async () => {
  const db = asUser(STUDENT);
  await assertFails(updateDoc(doc(db, 'events', EVENT_ID), { rsvpCount: 1 }));
});

test('student cannot create an RSVP without bumping the counter', async () => {
  const db = asUser(STUDENT);
  await assertFails(setDoc(doc(db, 'events', EVENT_ID, 'rsvps', STUDENT.uid), rsvpPayload(STUDENT)));
});

test('student cannot inflate the counter by more than one', async () => {
  const db = asUser(STUDENT);
  await assertFails(pairedJoin(db, EVENT_ID, STUDENT, 2));
});

test('student cannot touch any other event field', async () => {
  const db = asUser(STUDENT);

  const batch = writeBatch(db);
  batch.set(doc(db, 'events', EVENT_ID, 'rsvps', STUDENT.uid), rsvpPayload(STUDENT));
  batch.update(doc(db, 'events', EVENT_ID), { rsvpCount: 1, title: 'Hijacked' });
  await assertFails(batch.commit());

  await assertFails(updateDoc(doc(db, 'events', EVENT_ID), { title: 'Hijacked' }));
  await assertFails(deleteDoc(doc(db, 'events', EVENT_ID)));
});

test('student cannot RSVP on behalf of somebody else', async () => {
  const db = asUser(STUDENT);
  const batch = writeBatch(db);
  batch.set(doc(db, 'events', EVENT_ID, 'rsvps', OTHER_STUDENT.uid), rsvpPayload(OTHER_STUDENT));
  batch.update(doc(db, 'events', EVENT_ID), { rsvpCount: 1 });
  await assertFails(batch.commit());
});

test('student cannot spoof the email on their RSVP', async () => {
  const db = asUser(STUDENT);
  await assertFails(
    pairedJoin(db, EVENT_ID, STUDENT, 1, { rsvp: { email: 'someone.else@mitsgwl.ac.in' } })
  );
});

test('student cannot attach extra fields to an RSVP document', async () => {
  const db = asUser(STUDENT);
  await assertFails(
    pairedJoin(db, EVENT_ID, STUDENT, 1, { rsvp: { isAdmin: true } })
  );
});

test('student cannot delete their RSVP without releasing the seat', async () => {
  const db = asUser(STUDENT);
  await assertSucceeds(toggleRsvp(db, EVENT_ID, STUDENT));
  await assertFails(deleteDoc(doc(db, 'events', EVENT_ID, 'rsvps', STUDENT.uid)));
});

test('counter can never drop below zero', async () => {
  const db = asUser(STUDENT);
  await assertSucceeds(toggleRsvp(db, EVENT_ID, STUDENT));

  const batch = writeBatch(db);
  batch.delete(doc(db, 'events', EVENT_ID, 'rsvps', STUDENT.uid));
  batch.update(doc(db, 'events', EVENT_ID), { rsvpCount: -1 });
  await assertFails(batch.commit());
});

/* ------------------------------------------------------------------ */
/* legacy events without a counter                                     */
/* ------------------------------------------------------------------ */

test('legacy event without a counter is seeded by the first RSVP', async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc('events/legacy-1').set({
      title: 'Old event',
      date: '2099-01-01',
      location: 'Campus',
      capacity: 3,
      createdBy: ADMIN.uid
    });
    await db.doc('events/legacy-1/rsvps/other').set({
      uid: 'other',
      name: 'Other',
      email: 'other@mitsgwl.ac.in',
      photo: ''
    });
  });

  const db = asUser(STUDENT);
  const result = await assertSucceeds(toggleRsvp(db, 'legacy-1', STUDENT));
  assert.deepEqual(result, { going: true, count: 2 });

  const event = await assertSucceeds(getDoc(doc(db, 'events/legacy-1')));
  assert.equal(event.data().rsvpCount, 2);
});

test('26ir1go13 has admin access without an organizer document', async () => {
  const admin = asUser({ uid: 'new-admin', email: '26ir1go13@mitsgwl.ac.in' });
  await assertSucceeds(setDoc(doc(admin, 'clubs', 'new-admin-club'), { name: 'Admin club' }));
  await assertFails(updateDoc(doc(admin, 'events', EVENT_ID), { title: 'Not the owner' }));
});

test('Arun has admin privileges and college student access without an organizer document', async () => {
  const arun = { uid: 'arun', email: 'arun.vsrana@mitsgwalior.in' };
  const db = asUser(arun);
  await assertSucceeds(setDoc(doc(db, 'clubs', 'arun-admin-club'), { name: 'Admin club' }));
  await assertFails(updateDoc(doc(db, 'events', EVENT_ID), { title: 'Not the owner' }));
  await assertSucceeds(setDoc(doc(db, 'users', arun.uid), { uid: arun.uid, name: 'Arun' }));
  await assertSucceeds(setDoc(doc(db, 'clubs', 'club-1', 'joinRequests', arun.uid), { userId: arun.uid, status: 'pending' }));
  const oldAddress = asUser({ uid: 'old-arun', email: 'arun.vsrana@mitsgwl.ac.in' });
  await assertFails(setDoc(doc(oldAddress, 'clubs', 'unauthorized-club'), { name: 'Not an admin' }));
});

test('Any @mitsgwalior.in mentor account has admin and college student access', async () => {
  const mentor = { uid: 'mentor-x', email: 'new.mentor@mitsgwalior.in' };
  const db = asUser(mentor);
  // Admin powers: create a club without an organizer document.
  await assertSucceeds(setDoc(doc(db, 'clubs', 'mentor-x-club'), { name: 'Mentor club' }));
  // Student powers: own profile + a club join request.
  await assertSucceeds(setDoc(doc(db, 'users', mentor.uid), { uid: mentor.uid, name: 'Mentor X' }));
  await assertSucceeds(setDoc(doc(db, 'clubs', 'club-1', 'joinRequests', mentor.uid), { userId: mentor.uid, status: 'pending' }));
});

/* ------------------------------------------------------------------ */
/* admin & read access                                                 */
/* ------------------------------------------------------------------ */

test('non-college account cannot read campus events', async () => {
  await assertFails(getDoc(doc(asOutsider(), 'events', EVENT_ID)));
});

test('organizer can post an event with a zeroed counter, but not a pre-filled one', async () => {
  const db = asUser(ADMIN);
  const base = {
    title: 'New event',
    date: '2099-02-02',
    location: 'Auditorium',
    capacity: 50,
    createdBy: ADMIN.uid
  };

  await assertSucceeds(setDoc(doc(db, 'events/new-ok'), { ...base, rsvpCount: 0 }));
  await assertFails(setDoc(doc(db, 'events/new-bad'), { ...base, rsvpCount: 10 }));
});

test('organizer can edit their event and moderate attendee documents', async () => {
  const admin = asUser(ADMIN);
  await assertSucceeds(toggleRsvp(asUser(STUDENT), EVENT_ID, STUDENT));

  await assertSucceeds(updateDoc(doc(admin, 'events', EVENT_ID), { capacity: 40, title: 'Updated' }));
  await assertSucceeds(deleteDoc(doc(admin, 'events', EVENT_ID, 'rsvps', STUDENT.uid)));
});

test('outsider cannot read RSVP documents', async () => {
  const outsider = asOutsider();
  await assertFails(getDoc(doc(outsider, 'events', EVENT_ID, 'rsvps', STUDENT.uid)));
});

/* ------------------------------------------------------------------ */
/* Web Push tokens (push.js → users/{uid}.fcmTokens)                   */
/* ------------------------------------------------------------------ */

test('student can save a push token on their own profile', async () => {
  const db = asUser(STUDENT);
  await env.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(`users/${STUDENT.uid}`).set({ uid: STUDENT.uid });
  });

  await assertSucceeds(
    setDoc(
      doc(db, 'users', STUDENT.uid),
      { fcmTokens: arrayUnion('token-abc'), pushEnabled: true, pushUpdatedAt: serverTimestamp() },
      { merge: true }
    )
  );

  const saved = await assertSucceeds(getDoc(doc(db, 'users', STUDENT.uid)));
  assert.deepEqual(saved.data().fcmTokens, ['token-abc']);
  assert.equal(saved.data().pushEnabled, true);
});

test('student cannot write a push token onto somebody else\'s profile', async () => {
  const db = asUser(STUDENT);
  await env.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(`users/${OTHER_STUDENT.uid}`).set({ uid: OTHER_STUDENT.uid });
  });

  await assertFails(
    setDoc(
      doc(db, 'users', OTHER_STUDENT.uid),
      { fcmTokens: arrayUnion('token-abc') },
      { merge: true }
    )
  );
});

test('saving a push token cannot smuggle in admin fields', async () => {
  const db = asUser(STUDENT);
  await env.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(`users/${STUDENT.uid}`).set({ uid: STUDENT.uid });
  });

  await assertFails(
    setDoc(
      doc(db, 'users', STUDENT.uid),
      { fcmTokens: arrayUnion('token-abc'), isAdmin: true, permissions: ['all'] },
      { merge: true }
    )
  );
});

test('non-college account cannot create a profile with push tokens', async () => {
  await assertFails(
    setDoc(doc(asOutsider(), 'users/outsider'), {
      uid: 'outsider',
      fcmTokens: arrayUnion('token-abc')
    })
  );
});

/* ------------------------------------------------------------------ */
/* Waitlist (rsvp-client.js joinWaitlist / leaveWaitlist)              */
/* ------------------------------------------------------------------ */

test('student joins and leaves their own waitlist entry', async () => {
  const db = asUser(STUDENT);
  await assertSucceeds(
    setDoc(doc(db, 'events', EVENT_ID, 'waitlist', STUDENT.uid), {
      uid: STUDENT.uid,
      name: 'Test Student',
      joinedAt: serverTimestamp()
    })
  );
  await assertSucceeds(deleteDoc(doc(db, 'events', EVENT_ID, 'waitlist', STUDENT.uid)));
});

test('waitlist entry cannot smuggle extra fields', async () => {
  const db = asUser(STUDENT);
  await assertFails(
    setDoc(doc(db, 'events', EVENT_ID, 'waitlist', STUDENT.uid), {
      uid: STUDENT.uid,
      name: 'Test Student',
      email: STUDENT.email,
      joinedAt: serverTimestamp()
    })
  );
});

test('waitlist joinedAt must be the server clock', async () => {
  const db = asUser(STUDENT);
  await assertFails(
    setDoc(doc(db, 'events', EVENT_ID, 'waitlist', STUDENT.uid), {
      uid: STUDENT.uid,
      name: 'Test Student',
      joinedAt: new Date('2020-01-01T00:00:00Z')
    })
  );
});

test('nobody else can delete your waitlist entry', async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(`events/${EVENT_ID}/waitlist/${STUDENT.uid}`).set({
      uid: STUDENT.uid,
      name: 'Test Student',
      joinedAt: new Date()
    });
  });
  await assertFails(
    deleteDoc(doc(asUser(OTHER_STUDENT), 'events', EVENT_ID, 'waitlist', STUDENT.uid))
  );
  await assertSucceeds(
    deleteDoc(doc(asUser(STUDENT), 'events', EVENT_ID, 'waitlist', STUDENT.uid))
  );
});

test('non-college outsider cannot join a waitlist', async () => {
  await assertFails(
    setDoc(doc(asOutsider(), 'events', EVENT_ID, 'waitlist', 'outsider'), {
      uid: 'outsider',
      name: 'Outsider',
      joinedAt: serverTimestamp()
    })
  );
});

/* ------------------------------------------------------------------ */
/* Venue QR check-in (event-details.html?checkin=CODE)                 */
/* ------------------------------------------------------------------ */

async function seedCheckinEvent({ withCode = true, rsvpFor = [STUDENT] } = {}) {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc(`events/${EVENT_ID}`).set(
      {
        title: 'Test event',
        date: '2099-01-01',
        location: 'Campus',
        capacity: 2,
        rsvpCount: 1,
        createdBy: ADMIN.uid,
        ...(withCode ? { checkinCode: 'abc123' } : {})
      },
      { merge: true }
    );
    for (const u of rsvpFor) {
      await db.doc(`events/${EVENT_ID}/rsvps/${u.uid}`).set({
        uid: u.uid,
        name: 'Test',
        email: u.email,
        photo: '',
        createdAt: new Date()
      });
    }
  });
}

function checkinPayload(user, code) {
  return {
    uid: user.uid,
    name: 'Test Student',
    email: user.email,
    code,
    checkedInAt: serverTimestamp()
  };
}

test('RSVP holder checks in with the venue code', async () => {
  await seedCheckinEvent();
  await assertSucceeds(
    setDoc(
      doc(asUser(STUDENT), 'events', EVENT_ID, 'checkins', STUDENT.uid),
      checkinPayload(STUDENT, 'abc123')
    )
  );
});

test('wrong venue code is rejected', async () => {
  await seedCheckinEvent();
  await assertFails(
    setDoc(
      doc(asUser(STUDENT), 'events', EVENT_ID, 'checkins', STUDENT.uid),
      checkinPayload(STUDENT, 'nope')
    )
  );
});

test('check-in without an RSVP is rejected', async () => {
  await seedCheckinEvent({ rsvpFor: [] });
  await assertFails(
    setDoc(
      doc(asUser(STUDENT), 'events', EVENT_ID, 'checkins', STUDENT.uid),
      checkinPayload(STUDENT, 'abc123')
    )
  );
});

test('events without a checkinCode reject check-ins', async () => {
  await seedCheckinEvent({ withCode: false });
  await assertFails(
    setDoc(
      doc(asUser(STUDENT), 'events', EVENT_ID, 'checkins', STUDENT.uid),
      checkinPayload(STUDENT, 'abc123')
    )
  );
});

test('spoofed email on a check-in is rejected', async () => {
  await seedCheckinEvent();
  await assertFails(
    setDoc(doc(asUser(STUDENT), 'events', EVENT_ID, 'checkins', STUDENT.uid), {
      ...checkinPayload(STUDENT, 'abc123'),
      email: 'someoneelse@mitsgwl.ac.in'
    })
  );
});

test('checking in twice is rejected (overwrite counts as update)', async () => {
  await seedCheckinEvent();
  await env.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(`events/${EVENT_ID}/checkins/${STUDENT.uid}`).set({
      uid: STUDENT.uid,
      name: 'x',
      email: STUDENT.email,
      code: 'abc123',
      checkedInAt: new Date()
    });
  });
  await assertFails(
    setDoc(
      doc(asUser(STUDENT), 'events', EVENT_ID, 'checkins', STUDENT.uid),
      checkinPayload(STUDENT, 'abc123')
    )
  );
});

test('admin without an RSVP cannot check in either', async () => {
  await seedCheckinEvent({ rsvpFor: [] });
  await assertFails(
    setDoc(
      doc(asUser(ADMIN), 'events', EVENT_ID, 'checkins', ADMIN.uid),
      checkinPayload(ADMIN, 'abc123')
    )
  );
});

test('admin holding an RSVP may check in', async () => {
  await seedCheckinEvent({ rsvpFor: [ADMIN] });
  await assertSucceeds(
    setDoc(
      doc(asUser(ADMIN), 'events', EVENT_ID, 'checkins', ADMIN.uid),
      checkinPayload(ADMIN, 'abc123')
    )
  );
});

test('other students cannot read your check-in document', async () => {
  await seedCheckinEvent();
  await env.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(`events/${EVENT_ID}/checkins/${STUDENT.uid}`).set({
      uid: STUDENT.uid,
      name: 'x',
      email: STUDENT.email,
      code: 'abc123',
      checkedInAt: new Date()
    });
  });
  await assertFails(
    getDoc(doc(asUser(OTHER_STUDENT), 'events', EVENT_ID, 'checkins', STUDENT.uid))
  );
});

/* ------------------------------------------------------------------ */
/* Visibility flag — public events vs admin-only (private) drafts      */
/* ------------------------------------------------------------------ */

function asAdmin() {
  return env
    .authenticatedContext(ADMIN.uid, { email: ADMIN.email, email_verified: true })
    .firestore();
}

function asVisitor() {
  return env.unauthenticatedContext().firestore();
}

async function seedPublic(value) {
  await env.withSecurityRulesDisabled(async (context) => {
    await context
      .firestore()
      .doc(`events/${EVENT_ID}`)
      .set({ public: value }, { merge: true });
  });
}

test('signed-out visitors can open a public event (shared-link preview)', async () => {
  await seedPublic(true);
  await assertSucceeds(getDoc(doc(asVisitor(), 'events', EVENT_ID)));
  await assertSucceeds(getDoc(doc(asUser(STUDENT), 'events', EVENT_ID)));
});

test('legacy events without the public flag stay readable', async () => {
  // beforeEach seeds the event with no `public` field — treated as visible.
  await assertSucceeds(getDoc(doc(asVisitor(), 'events', EVENT_ID)));
});

test('private events are admin-only', async () => {
  await seedPublic(false);
  await assertFails(getDoc(doc(asVisitor(), 'events', EVENT_ID)));
  await assertFails(getDoc(doc(asUser(STUDENT), 'events', EVENT_ID)));
  await assertSucceeds(getDoc(doc(asAdmin(), 'events', EVENT_ID)));
});

test('students must filter their event list by public==true', async () => {
  await seedPublic(true);
  await assertFails(getDocs(collection(asUser(STUDENT), 'events')));
  await assertSucceeds(
    getDocs(query(collection(asUser(STUDENT), 'events'), where('public', '==', true)))
  );
});

test('private events never appear in a student list query', async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc('events/event-1').set({ public: true }, { merge: true });
    await db.doc('events/event-2').set({
      title: 'Secret event',
      date: '2099-02-01',
      location: 'Hidden room',
      capacity: 0,
      rsvpCount: 0,
      createdBy: ADMIN.uid,
      public: false
    });
  });
  const snap = await assertSucceeds(
    getDocs(query(collection(asUser(STUDENT), 'events'), where('public', '==', true)))
  );
  assert.deepEqual(snap.docs.map((d) => d.id), ['event-1']);
});

test('admins see every event, private included', async () => {
  await seedPublic(false);
  const snap = await assertSucceeds(getDocs(collection(asAdmin(), 'events')));
  assert.ok(snap.docs.some((d) => d.id === EVENT_ID));
});

test('attendee lists of a private event are admin-only', async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc(`events/${EVENT_ID}`).set({ public: false }, { merge: true });
    // Someone ELSE's RSVP — a student may always read their own document
    // (collection-group self rule), so the leak test needs another attendee.
    await db.doc(`events/${EVENT_ID}/rsvps/${OTHER_STUDENT.uid}`).set({
      uid: OTHER_STUDENT.uid,
      name: 'Other Attendee',
      email: OTHER_STUDENT.email,
      photo: '',
      createdAt: new Date()
    });
  });
  await assertFails(getDocs(collection(asUser(STUDENT), 'events', EVENT_ID, 'rsvps')));
  await assertSucceeds(getDocs(collection(asAdmin(), 'events', EVENT_ID, 'rsvps')));
});

test('students cannot RSVP into a private event', async () => {
  await seedPublic(false);
  await assertFails(toggleRsvp(asUser(STUDENT), EVENT_ID, STUDENT));
});

/* ------------------------------------------------------------------ */
/* Admin waitlist promotion (adminPromoteWaitlistSpot)                 */
/* ------------------------------------------------------------------ */

async function seedWaiting(student) {
  await env.withSecurityRulesDisabled(async (context) => {
    await context
      .firestore()
      .doc(`events/${EVENT_ID}/waitlist/${student.uid}`)
      .set({ uid: student.uid, name: 'Waiting Student', joinedAt: new Date() });
  });
}

test('admin can grant a seat to another student (paired +1 in one commit)', async () => {
  await seedWaiting(OTHER_STUDENT);
  const db = asAdmin();
  await assertSucceeds(
    runTransaction(db, async (tx) => {
      const eventRef = doc(db, 'events', EVENT_ID);
      const snap = await tx.get(eventRef);
      tx.set(
        doc(db, 'events', EVENT_ID, 'rsvps', OTHER_STUDENT.uid),
        rsvpPayload(OTHER_STUDENT)
      );
      tx.update(eventRef, { rsvpCount: (snap.data().rsvpCount || 0) + 1 });
      tx.delete(doc(db, 'events', EVENT_ID, 'waitlist', OTHER_STUDENT.uid));
    })
  );
});

test('a student cannot RSVP on behalf of someone else', async () => {
  const db = asUser(STUDENT);
  await assertFails(
    runTransaction(db, async (tx) => {
      const eventRef = doc(db, 'events', EVENT_ID);
      const snap = await tx.get(eventRef);
      tx.set(
        doc(db, 'events', EVENT_ID, 'rsvps', OTHER_STUDENT.uid),
        rsvpPayload(OTHER_STUDENT)
      );
      tx.update(eventRef, { rsvpCount: (snap.data().rsvpCount || 0) + 1 });
    })
  );
});

test('admin seat-grant still respects capacity', async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    await context
      .firestore()
      .doc(`events/${EVENT_ID}`)
      .set({ capacity: 1, rsvpCount: 1 }, { merge: true });
  });
  await seedWaiting(OTHER_STUDENT);
  const db = asAdmin();
  await assertFails(
    runTransaction(db, async (tx) => {
      const eventRef = doc(db, 'events', EVENT_ID);
      tx.set(
        doc(db, 'events', EVENT_ID, 'rsvps', OTHER_STUDENT.uid),
        rsvpPayload(OTHER_STUDENT)
      );
      tx.update(eventRef, { rsvpCount: 2 });
      tx.delete(doc(db, 'events', EVENT_ID, 'waitlist', OTHER_STUDENT.uid));
    })
  );
});

test('admin may move the counter by exactly +1 alone; students may not', async () => {
  // Branch 4 of pairedCounterWrite: the promotion writes the student's RSVP
  // in a commit the event rule cannot see, so admins are trusted for a
  // single +1 (capacity still enforced) — students must stay paired.
  await assertSucceeds(updateDoc(doc(asAdmin(), 'events', EVENT_ID), { rsvpCount: 1 }));
  await assertFails(updateDoc(doc(asUser(STUDENT), 'events', EVENT_ID), { rsvpCount: 1 }));
});

/* ------------------------------------------------------------------ */
/* Venue code lives admin-only (adminData/checkin); role is locked     */
/* ------------------------------------------------------------------ */

async function seedVenueCodeDoc(code = 'xyz789') {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc(`events/${EVENT_ID}`).set(
      {
        title: 'Test event',
        date: '2099-01-01',
        location: 'Campus',
        capacity: 2,
        rsvpCount: 1,
        createdBy: ADMIN.uid,
        public: true
      },
      { merge: true }
    );
    await db.doc(`events/${EVENT_ID}/adminData/checkin`).set({ code });
    await db.doc(`events/${EVENT_ID}/rsvps/${STUDENT.uid}`).set({
      uid: STUDENT.uid,
      name: 'Test',
      email: STUDENT.email,
      photo: '',
      createdAt: new Date()
    });
  });
}

test('students cannot read the admin-only venue code document', async () => {
  await seedVenueCodeDoc();
  await assertFails(getDoc(doc(asUser(STUDENT), 'events', EVENT_ID, 'adminData', 'checkin')));
  await assertFails(getDoc(doc(asVisitor(), 'events', EVENT_ID, 'adminData', 'checkin')));
  await assertSucceeds(getDoc(doc(asAdmin(), 'events', EVENT_ID, 'adminData', 'checkin')));
});

test('check-ins validate against the adminData code (migrated events)', async () => {
  await seedVenueCodeDoc('xyz789');
  await assertFails(
    setDoc(
      doc(asUser(STUDENT), 'events', EVENT_ID, 'checkins', STUDENT.uid),
      checkinPayload(STUDENT, 'wrong-code')
    )
  );
  await assertSucceeds(
    setDoc(
      doc(asUser(STUDENT), 'events', EVENT_ID, 'checkins', STUDENT.uid),
      checkinPayload(STUDENT, 'xyz789')
    )
  );
});

test('students cannot write an admin role onto their own profile', async () => {
  const newbie = env
    .authenticatedContext('newbie', { email: 'newbie@mitsgwl.ac.in', email_verified: true })
    .firestore();
  await assertFails(setDoc(doc(newbie, 'users', 'newbie'), { uid: 'newbie', role: 'admin' }));
  await assertSucceeds(setDoc(doc(newbie, 'users', 'newbie'), { uid: 'newbie', name: 'Newbie' }));
  await assertFails(updateDoc(doc(newbie, 'users', 'newbie'), { role: 'admin' }));
  await assertSucceeds(updateDoc(doc(newbie, 'users', 'newbie'), { name: 'Newbie B' }));
});

/* ------------------------------------------------------------------ */
/* Event join requests — the event analogue of club joinRequests.      */
/* Student asks (pending) → organizer approves (paired RSVP +1) or     */
/* rejects. Mirrors event-requests-client.js exactly.                  */
/* ------------------------------------------------------------------ */

function requestPayload(user) {
  return {
    userId: user.uid,
    userName: 'Test Student',
    userEmail: user.email,
    status: 'pending',
    requestedAt: serverTimestamp()
  };
}

async function seedRequest(student) {
  await env.withSecurityRulesDisabled(async (context) => {
    await context
      .firestore()
      .doc(`events/${EVENT_ID}/eventRequests/${student.uid}`)
      .set({
        userId: student.uid,
        userName: 'Test Student',
        userEmail: student.email,
        status: 'pending',
        requestedAt: new Date()
      });
  });
}

/** Mirrors approveEventRequest: RSVP + paired +1 + delete request, one tx. */
function approveRequestTx(db, student) {
  const eventRef = doc(db, 'events', EVENT_ID);
  const reqRef = doc(db, 'events', EVENT_ID, 'eventRequests', student.uid);
  const rsvpRef = doc(db, 'events', EVENT_ID, 'rsvps', student.uid);
  return runTransaction(db, async (tx) => {
    const eventSnap = await tx.get(eventRef);
    await tx.get(reqRef);
    await tx.get(rsvpRef);
    await tx.get(doc(db, 'users', student.uid));
    const count = Math.max(0, eventSnap.data().rsvpCount || 0);
    tx.set(rsvpRef, rsvpPayload(student));
    tx.update(eventRef, { rsvpCount: count + 1 });
    tx.delete(reqRef);
  });
}

test('college student creates their own pending event request', async () => {
  await assertSucceeds(
    setDoc(doc(asUser(STUDENT), 'events', EVENT_ID, 'eventRequests', STUDENT.uid), requestPayload(STUDENT))
  );
});

test('an event request must start as pending', async () => {
  await assertFails(
    setDoc(doc(asUser(STUDENT), 'events', EVENT_ID, 'eventRequests', STUDENT.uid), {
      ...requestPayload(STUDENT),
      status: 'approved'
    })
  );
});

test('student cannot create a request under another uid', async () => {
  await assertFails(
    setDoc(doc(asUser(STUDENT), 'events', EVENT_ID, 'eventRequests', OTHER_STUDENT.uid), requestPayload(STUDENT))
  );
});

test('student cannot spoof the userId on their request', async () => {
  await assertFails(
    setDoc(doc(asUser(STUDENT), 'events', EVENT_ID, 'eventRequests', STUDENT.uid), {
      ...requestPayload(STUDENT),
      userId: OTHER_STUDENT.uid
    })
  );
});

test('non-college outsider cannot request to join an event', async () => {
  await assertFails(
    setDoc(doc(asOutsider(), 'events', EVENT_ID, 'eventRequests', 'outsider'), {
      userId: 'outsider',
      userName: 'Outsider',
      userEmail: 'outsider@example.com',
      status: 'pending',
      requestedAt: serverTimestamp()
    })
  );
});

test('student reads their own request; another student cannot', async () => {
  await seedRequest(STUDENT);
  await assertSucceeds(getDoc(doc(asUser(STUDENT), 'events', EVENT_ID, 'eventRequests', STUDENT.uid)));
  await assertFails(getDoc(doc(asUser(OTHER_STUDENT), 'events', EVENT_ID, 'eventRequests', STUDENT.uid)));
  await assertSucceeds(getDoc(doc(asAdmin(), 'events', EVENT_ID, 'eventRequests', STUDENT.uid)));
});

test('student cancels their own request but not another student\'s', async () => {
  await seedRequest(STUDENT);
  await seedRequest(OTHER_STUDENT);
  await assertFails(deleteDoc(doc(asUser(STUDENT), 'events', EVENT_ID, 'eventRequests', OTHER_STUDENT.uid)));
  await assertSucceeds(deleteDoc(doc(asUser(STUDENT), 'events', EVENT_ID, 'eventRequests', STUDENT.uid)));
});

test('student cannot approve their own request (update is admin-only)', async () => {
  await seedRequest(STUDENT);
  await assertFails(
    updateDoc(doc(asUser(STUDENT), 'events', EVENT_ID, 'eventRequests', STUDENT.uid), { status: 'approved' })
  );
});

test('admin lists every pending request via a collection-group query', async () => {
  await seedRequest(STUDENT);
  await seedRequest(OTHER_STUDENT);
  await assertSucceeds(
    getDocs(query(collectionGroup(asAdmin(), 'eventRequests'), where('status', '==', 'pending')))
  );
});

test('student collection-group query is limited to their own userId', async () => {
  await seedRequest(STUDENT);
  await seedRequest(OTHER_STUDENT);
  await assertSucceeds(
    getDocs(query(collectionGroup(asUser(STUDENT), 'eventRequests'), where('userId', '==', STUDENT.uid)))
  );
  await assertFails(
    getDocs(query(collectionGroup(asUser(STUDENT), 'eventRequests'), where('userId', '==', OTHER_STUDENT.uid)))
  );
});

test('admin approves a request: paired RSVP +1 and the request is removed', async () => {
  await seedRequest(OTHER_STUDENT);
  await assertSucceeds(approveRequestTx(asAdmin(), OTHER_STUDENT));
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const rsvp = await db.doc(`events/${EVENT_ID}/rsvps/${OTHER_STUDENT.uid}`).get();
    const req = await db.doc(`events/${EVENT_ID}/eventRequests/${OTHER_STUDENT.uid}`).get();
    const ev = await db.doc(`events/${EVENT_ID}`).get();
    assert.equal(rsvp.exists, true);
    assert.equal(req.exists, false);
    assert.equal(ev.data().rsvpCount, 1);
  });
});

test('approving a request still respects capacity', async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(`events/${EVENT_ID}`).set({ capacity: 1, rsvpCount: 1 }, { merge: true });
  });
  await seedRequest(OTHER_STUDENT);
  await assertFails(approveRequestTx(asAdmin(), OTHER_STUDENT));
});

test('admin rejects a request by deleting it', async () => {
  await seedRequest(STUDENT);
  await assertSucceeds(deleteDoc(doc(asAdmin(), 'events', EVENT_ID, 'eventRequests', STUDENT.uid)));
});

test('a student cannot grant a seat to another student via the request inbox', async () => {
  await seedRequest(OTHER_STUDENT);
  // Only an organizer may turn a request into an RSVP for somebody else.
  await assertFails(approveRequestTx(asUser(STUDENT), OTHER_STUDENT));
});
