// Helpers for the tests that run against the local Firebase emulators (see firebase.json in the project folder).
// They talk to the emulators over plain HTTP, the way the Firebase SDK does, so no packages are needed.
export const PROJECT = 'demo-doelenboek';
export const AUTH = 'http://127.0.0.1:9099';
export const FIRESTORE = 'http://127.0.0.1:8089';

const IDENTITY = `${AUTH}/identitytoolkit.googleapis.com/v1`;
const DOCS = `${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents`;
export const PASSWORD = 'geheim123';

async function post(url, body, headers = {}) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw new Error(`${url}: ${res.status} ${JSON.stringify(json)}`);
  return json;
}

let n = 0;
/** A new address on every call, so tests never share an account. */
export const newEmail = () => `ouder${Date.now()}-${++n}@voorbeeld.be`;

/** A new account, the way the sign-up form makes one: address not confirmed. Returns { uid, email, token }. */
export async function signUp(email = newEmail()) {
  const r = await post(`${IDENTITY}/accounts:signUp?key=demo`, { email, password: PASSWORD, returnSecureToken: true });
  return { uid: r.localId, email, token: r.idToken };
}

/** Logs in again; the token it returns holds the account's current state. */
export async function signIn(email) {
  const r = await post(`${IDENTITY}/accounts:signInWithPassword?key=demo`, { email, password: PASSWORD, returnSecureToken: true });
  return { uid: r.localId, email, token: r.idToken };
}

/** The confirmation emails the Auth emulator has "sent" to EMAIL, oldest first. */
export async function confirmationMails(email) {
  const res = await fetch(`${AUTH}/emulator/v1/projects/${PROJECT}/oobCodes`);
  return (await res.json()).oobCodes.filter(c => c.email === email && c.requestType === 'VERIFY_EMAIL');
}

/** What clicking the link in a confirmation email does. */
export async function clickLink(mail) {
  await post(`${IDENTITY}/accounts:update?key=demo`, { oobCode: mail.oobCode });
}

/** A new account that has confirmed its address: asks for the email, clicks its link and logs in again. */
export async function signUpConfirmed() {
  const a = await signUp();
  await post(`${IDENTITY}/accounts:sendOobCode?key=demo`, { requestType: 'VERIFY_EMAIL', idToken: a.token });
  await clickLink((await confirmationMails(a.email))[0]);
  return signIn(a.email);
}

/** The account with this address as Firebase keeps it (localId is its uid), or null when there is none. */
export async function account(email) {
  const r = await post(`${IDENTITY}/projects/${PROJECT}/accounts:lookup`, { email: [email] }, { Authorization: 'Bearer owner' });
  return (r.users && r.users[0]) || null;
}
export const accountExists = async email => !!await account(email);

/** Whether the account with this address has its profile record in the storeroom. Only a confirmed account can make one. */
export async function hasProfile(email) {
  const a = await account(email);
  return (await doc('GET', `users/${a.localId}/profile/main`, 'owner')) === 200;
}

/* Firestore's REST form of a plain object: { name: 'Jan', n: 1 } -> { fields: { name: { stringValue: 'Jan' }, n: { integerValue: '1' } } } */
const value = v => typeof v === 'number' ? { integerValue: String(v) }
  : Array.isArray(v) ? { arrayValue: { values: v.map(value) } }
  : { stringValue: v };
const fields = data => ({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, value(v)])) });

/** Reads or writes one document as the account that owns TOKEN ('owner' skips the rules, for setting a scene).
    Returns the HTTP status: 200 when the rules allow it, 403 when they refuse. */
export async function doc(method, path, token, data) {
  const res = await fetch(`${DOCS}/${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: data ? JSON.stringify(fields(data)) : undefined,
  });
  await res.arrayBuffer();
  return res.status;
}
export const save = (path, token, data) => doc('PATCH', path, token, data);

/** The profile record the app writes for an account (users/{uid}/profile/main). */
export const profileOf = a => ({ email: a.email, createdAt: 1764633600000, lastSeen: 1764633600000 });

/** An account from before confirmation was asked: address never confirmed, profile record already there. */
export async function signUpFromBefore() {
  const a = await signUp();
  const status = await save(`users/${a.uid}/profile/main`, 'owner', profileOf(a));
  if (status !== 200) throw new Error(`could not set the scene: ${status}`);
  return a;
}
