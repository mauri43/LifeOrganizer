const { test, before, beforeEach, after } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const {
  doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, getDocs, collection, arrayUnion, arrayRemove,
} = require('firebase/firestore');

let env;
const as = (uid) => env.authenticatedContext(uid).firestore();
const home = (db) => doc(db, 'households', 'HOME01');

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-lifeorganizer',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8') },
  });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(home(db), { name: 'Home', createdBy: 'admin', members: ['admin', 'bob'], admins: ['admin'] });
    await setDoc(doc(db, 'households/HOME01/items/milk'), { title: 'Milk' });
    for (const u of ['admin', 'bob']) await setDoc(doc(db, 'users', u), { name: u, email: `${u}@x.test`, householdId: 'HOME01' });
    await setDoc(doc(db, 'users/bob/personalTasks/t'), { title: 'secret' });
    await setDoc(doc(db, 'users/eve'), { name: 'eve' });
  });
});

test('members read and write household items', async () => {
  await assertSucceeds(getDocs(collection(as('bob'), 'households/HOME01/items')));
  await assertSucceeds(addDoc(collection(as('bob'), 'households/HOME01/items'), { title: 'Eggs' }));
  await assertSucceeds(updateDoc(doc(as('bob'), 'households/HOME01/items/milk'), { completed: true }));
});

test('outsiders and signed-out users cannot touch household items', async () => {
  await assertFails(getDocs(collection(as('eve'), 'households/HOME01/items')));
  await assertFails(deleteDoc(doc(as('eve'), 'households/HOME01/items/milk')));
  await assertFails(getDoc(home(env.unauthenticatedContext().firestore())));
});

test('nobody can enumerate households or users', async () => {
  await assertFails(getDocs(collection(as('eve'), 'households')));
  await assertFails(getDocs(collection(as('bob'), 'users')));
});

test('joining by code works, then items are visible', async () => {
  const db = as('eve');
  await assertSucceeds(getDoc(home(db)));
  await assertSucceeds(updateDoc(home(db), { members: arrayUnion('eve') }));
  await assertSucceeds(setDoc(doc(db, 'users/eve'), { householdId: 'HOME01' }, { merge: true }));
  await assertSucceeds(getDocs(collection(db, 'households/HOME01/items')));
});

test('joining cannot grant admin, replace members or add someone else', async () => {
  const db = as('eve');
  await assertFails(updateDoc(home(db), { members: arrayUnion('eve'), admins: arrayUnion('eve') }));
  await assertFails(updateDoc(home(db), { members: ['eve'] }));
  await assertFails(updateDoc(home(db), { members: arrayUnion('mallory') }));
  await assertFails(updateDoc(home(db), { members: arrayUnion('eve'), name: 'Pwned' }));
});

test('a plain member cannot promote themselves, rename or delete the household', async () => {
  await assertFails(updateDoc(home(as('bob')), { admins: arrayUnion('bob') }));
  await assertFails(updateDoc(home(as('bob')), { name: 'x' }));
  await assertFails(updateDoc(home(as('bob')), { members: arrayRemove('admin') }));
  await assertFails(deleteDoc(home(as('bob'))));
});

test('members can leave', async () => {
  await assertSucceeds(updateDoc(home(as('bob')), { members: arrayRemove('bob'), admins: arrayRemove('bob') }));
  await assertFails(getDocs(collection(as('bob'), 'households/HOME01/items')));
});

test('admins manage the household and can remove a member', async () => {
  const db = as('admin');
  await assertSucceeds(updateDoc(home(db), { name: 'New', permissionMode: 'collaborative' }));
  await assertSucceeds(updateDoc(home(db), { admins: arrayUnion('bob') }));
  await assertSucceeds(updateDoc(home(db), { members: arrayRemove('bob'), admins: arrayRemove('bob') }));
  await assertSucceeds(updateDoc(doc(db, 'users/bob'), { householdId: null }));
});

test('profiles are visible inside the household only', async () => {
  await assertSucceeds(getDoc(doc(as('bob'), 'users/admin')));
  await assertFails(getDoc(doc(as('eve'), 'users/bob')));
  await assertFails(getDoc(doc(as('bob'), 'users/eve')));
});

test('personal data stays private, even from the admin', async () => {
  await assertSucceeds(getDoc(doc(as('bob'), 'users/bob/personalTasks/t')));
  await assertFails(getDoc(doc(as('admin'), 'users/bob/personalTasks/t')));
  await assertFails(updateDoc(doc(as('admin'), 'users/bob'), { name: 'x' }));
  await assertFails(updateDoc(doc(as('admin'), 'users/bob'), { householdId: null, name: 'x' }));
});

test('creating a household requires being its only member and admin', async () => {
  const base = { name: 'H', code: 'NEW001', createdBy: 'eve', members: ['eve'], admins: ['eve'] };
  await assertSucceeds(setDoc(doc(as('eve'), 'households/NEW001'), base));
  await assertFails(setDoc(doc(as('eve'), 'households/NEW002'), { ...base, members: ['eve', 'bob'] }));
  // A colliding code must not overwrite an existing household.
  await assertFails(setDoc(home(as('eve')), { ...base, code: 'HOME01' }));
});

test('share extension keys are only readable by the server', async () => {
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'shareTokens/hash'), { uid: 'bob' }));
  await assertFails(getDoc(doc(as('bob'), 'shareTokens/hash')));
  await assertFails(setDoc(doc(as('bob'), 'shareTokens/other'), { uid: 'admin' }));
});
