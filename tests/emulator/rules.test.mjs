// Tests for firestore.rules, against the local Firebase emulators. Run:
//   firebase emulators:exec --project demo-doelenboek --only auth,firestore "node --test tests/emulator/rules.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { signUp, signUpConfirmed, signUpFromBefore, save, doc, profileOf } from './emulator.mjs';

const OK = 200, REFUSED = 403;
const CHILD = { name: 'Jan' };

/* ---------- a new account must confirm its address first ---------- */
for (const col of ['children', 'activities', 'photos']) {
  test(`a new account that has not confirmed its address cannot save ${col}`, async () => {
    const a = await signUp();
    assert.equal(await save(`users/${a.uid}/${col}/x1`, a.token, { name: 'Jan', data: 'abc' }), REFUSED);
  });
}
test('a new account that has not confirmed its address cannot make its own profile record', async () => {
  // the profile record is what marks an account from before: making one must not be a way round confirming
  const a = await signUp();
  assert.equal(await save(`users/${a.uid}/profile/main`, a.token, profileOf(a)), REFUSED);
});
test('once the address is confirmed the account can save its data and its profile record', async () => {
  const a = await signUpConfirmed();
  assert.equal(await save(`users/${a.uid}/children/k1`, a.token, CHILD), OK);
  assert.equal(await save(`users/${a.uid}/activities/a1`, a.token, { title: 'Wandeling' }), OK);
  assert.equal(await save(`users/${a.uid}/photos/p1`, a.token, { data: 'abc' }), OK);
  assert.equal(await save(`users/${a.uid}/profile/main`, a.token, profileOf(a)), OK);
});

/* ---------- accounts from before are left alone ---------- */
test('an account from before, never confirmed, can still save, change, read and delete its data', async () => {
  const a = await signUpFromBefore();
  assert.equal(await save(`users/${a.uid}/children/k1`, a.token, CHILD), OK);
  assert.equal(await save(`users/${a.uid}/children/k1`, a.token, { name: 'Jan Peeters' }), OK);
  assert.equal(await save(`users/${a.uid}/activities/a1`, a.token, { title: 'Wandeling' }), OK);
  assert.equal(await save(`users/${a.uid}/photos/p1`, a.token, { data: 'abc' }), OK);
  assert.equal(await doc('GET', `users/${a.uid}/children/k1`, a.token), OK);
  assert.equal(await doc('DELETE', `users/${a.uid}/children/k1`, a.token), OK);
});
test('an account from before can still update its profile record', async () => {
  const a = await signUpFromBefore();
  assert.equal(await save(`users/${a.uid}/profile/main`, a.token, { ...profileOf(a), lastSeen: 1764720000000, seen: ['m1'] }), OK);
});

/* ---------- what the rules guarded already still holds ---------- */
test('nobody can write into another account, confirmed or not', async () => {
  const owner = await signUpFromBefore(), confirmed = await signUpConfirmed(), fresh = await signUp();
  assert.equal(await save(`users/${owner.uid}/children/k1`, confirmed.token, CHILD), REFUSED);
  assert.equal(await save(`users/${owner.uid}/children/k1`, fresh.token, CHILD), REFUSED);
  assert.equal(await save(`users/${owner.uid}/profile/main`, confirmed.token, profileOf(confirmed)), REFUSED);
});
test('a profile record only takes the address of its own account', async () => {
  const confirmed = await signUpConfirmed(), before = await signUpFromBefore();
  assert.equal(await save(`users/${confirmed.uid}/profile/main`, confirmed.token, { ...profileOf(confirmed), email: 'iemand@anders.be' }), REFUSED);
  assert.equal(await save(`users/${before.uid}/profile/main`, before.token, { ...profileOf(before), email: 'iemand@anders.be' }), REFUSED);
});
test('a photo over 400 000 characters is refused', async () => {
  const a = await signUpConfirmed();
  assert.equal(await save(`users/${a.uid}/photos/p1`, a.token, { data: 'x'.repeat(400001) }), REFUSED);
  assert.equal(await save(`users/${a.uid}/photos/p1`, a.token, { data: 'x'.repeat(400000) }), OK);
});
