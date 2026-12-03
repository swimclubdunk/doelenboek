// Tests for confirming the email address at sign-up: the real app in a real (headless) Chrome, against the
// local Firebase emulators and the real firestore.rules. Run:
//   firebase emulators:exec --project demo-doelenboek --only auth,firestore "node --test tests/emulator/confirm-email.test.mjs"
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './browser.mjs';
import { serveApp } from './site.mjs';
import { FIRESTORE, PASSWORD, newEmail, signUp, signUpFromBefore, confirmationMails, clickLink, hasProfile, accountExists } from './emulator.mjs';

let app, browser;
before(async () => { [app, browser] = await Promise.all([serveApp(), launch()]); });
after(async () => { await browser?.close(); await app?.close(); }, { timeout: 30000 });

const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Waits until GET() returns something truthy. */
async function eventually(what, get) {
  for (const end = Date.now() + 15000; ;) {
    const v = await get();
    if (v) return v;
    if (Date.now() > end) throw new Error('waited in vain for: ' + what);
    await sleep(100);
  }
}

/* what a parent does and sees */
const onConfirmScreen = () => !!document.querySelector('#verify-form');
const onLoginForm = () => !!document.querySelector('#auth-form #au-pw') && !document.querySelector('#au-pw2');
const inApp = () => !document.body.classList.contains('auth-screen') && !!document.querySelector('[data-action="add-child"]');
async function fillIn(page, view, email) {
  await page.until('the login screen', () => !!document.querySelector('#auth-form'));
  if (view !== 'login') await page.run(v => document.querySelector(`[data-action="auth-view"][data-v="${v}"]`).click(), view);
  await page.run((email, pw) => {
    const f = document.querySelector('#auth-form');
    f.email.value = email; f.email.dispatchEvent(new Event('input', { bubbles: true }));
    f.password.value = pw;
    if (f.password2) f.password2.value = pw;
    f.querySelector('[type=submit]').click();
  }, email, PASSWORD);
}
const createAccount = (page, email) => fillIn(page, 'signup', email);
const logIn = (page, email) => fillIn(page, 'login', email);
const press = (page, selector) => page.run(s => document.querySelector(s).click(), selector);
const CONTINUE = '#verify-form [type=submit]', RESEND = '[data-action="verify-resend"]';
/** The label of the "send again" link as the parent reads it, or '' while it cannot be pressed. */
const canResend = () => { const b = document.querySelector('[data-action="verify-resend"]'); return b.disabled ? '' : (b.querySelector('.bi > :not(.off)') || b).textContent; };
const mustWait = () => { const b = document.querySelector('[data-action="verify-resend"]'); return b.disabled ? (b.querySelector('.bi > :not(.off)') || b).textContent : ''; };
/** Creates an account in a new window and waits for the confirm screen. */
async function signedUp(options) {
  const page = await browser.open(app.url, options), email = newEmail();
  await createAccount(page, email);
  await page.until('the confirm screen', onConfirmScreen);
  return { page, email };
}
/** Clicks the link in the confirmation email sent to EMAIL. */
const confirm = async email => clickLink((await eventually('the email', async () => (await confirmationMails(email))[0])));

test('after creating an account the parent is asked to confirm the address, and an email with a link is sent to it', async () => {
  const page = await browser.open(app.url), email = newEmail();
  await createAccount(page, email);
  await page.until('the confirm screen', onConfirmScreen);
  assert.equal(await page.run(() => document.querySelector('.auth .lede b').textContent), email);
  assert.equal(await page.run(inApp), false);
  await eventually('the email', async () => (await confirmationMails(email)).length);
  await page.close();
});

test('Verdergaan before the link is clicked: the parent stays on the confirm screen and reads why', async () => {
  const { page } = await signedUp();
  await press(page, CONTINUE);
  await page.until('the reason', () => document.querySelector('#verify-form .form-error')?.textContent === 'Je adres is nog niet bevestigd. Klik eerst op de link in de e-mail.');
  assert.equal(await page.run(onConfirmScreen), true);
  await page.close();
});

test('Verdergaan after the link is clicked: the app opens and the account can save', async () => {
  const { page, email } = await signedUp();
  await confirm(email);
  await press(page, CONTINUE);
  await page.until('the app', inApp);
  await eventually('the profile record', () => hasProfile(email));
  await page.close();
});

test('once the link in the email is clicked, the confirm screen moves on to the app by itself', async () => {
  const { page, email } = await signedUp();
  await confirm(email);
  await page.until('the app', inApp);
  await eventually('the profile record', () => hasProfile(email));
  await page.close();
});

test('coming back to the window after clicking the link opens the app at once', async () => {
  const { page, email } = await signedUp();
  await confirm(email);
  await page.run(() => { window.dispatchEvent(new Event('focus')); });
  await page.within(2500, 'the app', inApp);   // well before the next look of its own
  await page.close();
});

test('opening the app again after clicking the link goes straight in, and the account can save', async () => {
  const { page, email } = await signedUp();
  await confirm(email);
  await page.goto(app.url);
  await page.until('the app', inApp);
  await eventually('the profile record', () => hasProfile(email));
  await page.close();
});

test('an account from before confirming was asked logs in straight into the app, and gets no email', async () => {
  const { email } = await signUpFromBefore();
  const page = await browser.open(app.url);
  await logIn(page, email);
  await page.until('the app', inApp);
  assert.equal((await confirmationMails(email)).length, 0);
  await page.close();
});

test('an account from before opens the app from what the browser remembers, without waiting for the storeroom', async () => {
  const { email } = await signUpFromBefore();
  const page = await browser.open(app.url);
  await logIn(page, email);
  await page.until('the app', inApp);
  await sleep(1000);   // the browser has put away what it read
  await page.hold(new URL(FIRESTORE).host);
  await page.goto(app.url);
  await page.within(5000, 'the app', inApp);
  await page.close();
});

test('E-mail opnieuw versturen sends the email once more, says so, and then has to wait', async () => {
  const { page, email } = await signedUp();
  await eventually('the first email', async () => (await confirmationMails(email)).length === 1);
  assert.equal(await page.run(canResend), 'E-mail opnieuw versturen');
  await press(page, RESEND);
  await page.until('the message', () => document.querySelector('#verify-form .info')?.textContent === 'De e-mail is opnieuw verstuurd.');
  assert.equal((await confirmationMails(email)).length, 2);
  const seconds = async () => Number((await page.run(mustWait)).match(/^E-mail opnieuw versturen \(kan weer over (\d+) s\)$/)[1]);
  const before = await seconds();
  assert.ok(before > 50 && before <= 60, `waits a minute (${before} s)`);
  await sleep(2100);
  assert.ok(await seconds() < before, 'counts down');
  await page.close();
});

test('a minute after sending the email again, it can be sent once more', async () => {
  const { page, email } = await signedUp({ clock: 30 });   // a minute passes in two seconds
  await press(page, RESEND);
  await page.until('the wait', mustWait);
  await page.within(6000, 'the link to work again', () => { const b = document.querySelector('[data-action="verify-resend"]'); return !b.disabled && b.querySelector('.bi > :not(.off)').textContent === 'E-mail opnieuw versturen'; });
  await press(page, RESEND);
  await eventually('the third email', async () => (await confirmationMails(email)).length === 3);
  await page.close();
});

test('Verkeerd adres? Opnieuw beginnen removes the account and goes back to the sign-up form, with the address still filled in', async () => {
  const { page, email } = await signedUp();
  await press(page, '[data-action="verify-restart"]');
  await page.until('the sign-up form', () => !!document.querySelector('#auth-form #au-pw2'));
  assert.equal(await page.run(() => document.querySelector('#au-email').value), email);
  assert.equal(await accountExists(email), false);
  await page.close();
});

test('a new account that never confirmed and logs in later sees the confirm screen and gets a new email, but is not offered to start again', async () => {
  const { email } = await signUp();
  const page = await browser.open(app.url);
  await logIn(page, email);
  await page.until('the confirm screen', onConfirmScreen);
  await eventually('the email', async () => (await confirmationMails(email)).length === 1);
  assert.equal(await page.run(() => !!document.querySelector('[data-action="verify-restart"]')), false);
  await page.close();
});

test('Uitloggen on the confirm screen goes back to the login form, and the account stays', async () => {
  const { page, email } = await signedUp();
  await press(page, '[data-action="verify-logout"]');
  await page.until('the login form', onLoginForm);
  assert.equal(await accountExists(email), true);
  await page.goto(app.url);
  await page.until('the login form, still', onLoginForm);
  await page.close();
});

/** The app at an address that is on Firebase's list of authorized domains: localhost is on the emulator's list,
    as it is on the real one. The address the other tests use (app.url, with 127.0.0.1) is not, like the staging site. */
const listed = () => app.url.replace('127.0.0.1', 'localhost');

test("the email is asked in the language of the screen; from an address on Firebase's list its link holds the way back to the app", async () => {
  const page = await browser.open(listed()), email = newEmail();
  const asked = await page.watch('accounts:sendOobCode');
  await createAccount(page, email);
  await page.until('the confirm screen', onConfirmScreen);
  await eventually('the email', async () => (await confirmationMails(email)).length === 1);
  assert.equal(asked[0].headers['x-firebase-locale'], 'nl');
  assert.equal(new URL((await confirmationMails(email))[0].oobLink).searchParams.get('continueUrl'), listed());
  await press(page, '.auth-lang [data-lang="en"]');
  await press(page, RESEND);
  await eventually('the second email', async () => (await confirmationMails(email)).length === 2);
  assert.equal(asked[1].headers['x-firebase-locale'], 'en');
  await page.close();
});

/** An answer as Firebase gives it when it refuses a request. */
const refusal = message => ({ status: 400, json: { error: { code: 400, message, errors: [{ message, domain: 'global', reason: 'invalid' }] } } });
const shownError = () => document.querySelector('#verify-form .form-error').textContent;

test('when Firebase refuses the way back to the app, the email is sent without it', async () => {
  const page = await browser.open(listed()), email = newEmail();
  const asked = await page.watch('accounts:sendOobCode', req => JSON.parse(req.body).continueUrl ? refusal('UNAUTHORIZED_DOMAIN') : null);
  await createAccount(page, email);
  await page.until('the confirm screen', onConfirmScreen);
  const [mail] = await eventually('the email', async () => { const m = await confirmationMails(email); return m.length && m; });
  assert.equal(new URL(mail.oobLink).searchParams.get('continueUrl'), null);
  assert.equal(asked.length, 2);
  assert.equal(await page.run(shownError), '');
  await page.close();
});

/** Firebase as it really answers where it does not take the way back (the emulator takes any): it refuses the
    request, counts it all the same, and turns down the one right after it as one too many. Seen on the staging
    site on 2026-12-03, where for that reason no confirmation email ever left. */
function noWayBack() {
  let counted = false;
  return req => {
    if (counted) { counted = false; return refusal('TOO_MANY_ATTEMPTS_TRY_LATER'); }
    if (JSON.parse(req.body).continueUrl) { counted = true; return refusal('UNAUTHORIZED_DOMAIN : Domain not allowlisted by project'); }
    return null;
  };
}

test("from an address that is not on Firebase's list, the email is asked for once, without a way back", async () => {
  const page = await browser.open(app.url), email = newEmail();
  const asked = await page.watch('accounts:sendOobCode', noWayBack());
  await createAccount(page, email);
  await page.until('the confirm screen', onConfirmScreen);
  const [mail] = await eventually('the email', async () => { const m = await confirmationMails(email); return m.length && m; });
  assert.equal(new URL(mail.oobLink).searchParams.get('continueUrl'), null);
  assert.equal(asked.length, 1);
  await page.close();
});

test('after Firebase refused the way back once, "send again" asks without it and the email arrives', async () => {
  const page = await browser.open(listed()), email = newEmail();
  const asked = await page.watch('accounts:sendOobCode', noWayBack());
  await createAccount(page, email);
  await page.until('the confirm screen', onConfirmScreen);
  await eventually('the refused request and the one after it', () => asked.length === 2);
  await sleep(500);   // time for the answers to reach the app
  await press(page, RESEND);
  const [mail] = await eventually('the email', async () => { const m = await confirmationMails(email); return m.length && m; });
  assert.equal(new URL(mail.oobLink).searchParams.get('continueUrl'), null);
  assert.equal(asked.length, 3);
  await page.close();
});

test('when Firebase finds it too many emails, the parent only reads so after asking for one themselves', async () => {
  const page = await browser.open(app.url), email = newEmail();
  const asked = await page.watch('accounts:sendOobCode', () => refusal('TOO_MANY_ATTEMPTS_TRY_LATER'));
  await createAccount(page, email);
  await page.until('the confirm screen', onConfirmScreen);
  await eventually('the request for the email', () => asked.length === 1);
  await sleep(500);   // time for the refusal to reach the screen
  assert.equal(await page.run(shownError), '');
  await press(page, RESEND);
  await page.until('the reason', () => document.querySelector('#verify-form .form-error')?.textContent === 'Te veel pogingen. Wacht even en probeer opnieuw.');
  assert.equal(await page.run(canResend), 'E-mail opnieuw versturen');
  await page.close();
});

test('Verkeerd adres? Opnieuw beginnen when Firebase will not remove the account: logs out and goes back to the sign-up form all the same', async () => {
  const { page, email } = await signedUp();
  await page.watch('accounts:delete', () => refusal('CREDENTIAL_TOO_OLD_LOGIN_AGAIN'));
  await press(page, '[data-action="verify-restart"]');
  await page.until('the sign-up form', () => !!document.querySelector('#auth-form #au-pw2'));
  assert.equal(await page.run(() => document.querySelector('#au-email').value), email);
  assert.equal(await accountExists(email), true);
  await page.goto(app.url);
  await page.until('the login form', onLoginForm);   // logged out: not back on the confirm screen
  await page.close();
});

test('logging out in another tab brings the confirm screen in this one back to the login form, without what the confirm screen last said', async () => {
  const { page } = await signedUp();
  await press(page, RESEND);
  await page.until('the message', () => !!document.querySelector('#verify-form .info'));
  const other = await browser.open(app.url, { beside: page });
  await other.until('the confirm screen in the other tab', onConfirmScreen);
  await press(other, '[data-action="verify-logout"]');
  await page.until('the login form', onLoginForm);
  assert.equal(await page.run(() => document.querySelector('#auth-form .info')?.textContent || ''), '');
  await page.close();
});

test('opening the app again before the link is clicked shows the confirm screen again, and sends no second email', async () => {
  const { page, email } = await signedUp();
  await eventually('the email', async () => (await confirmationMails(email)).length === 1);
  await page.run(() => { window.before = true; });
  await page.goto(app.url);
  await page.until('the confirm screen, opened anew', email => !window.before && document.querySelector('.auth .lede b')?.textContent === email, email);
  await sleep(1000);   // time for an email to be asked
  assert.equal((await confirmationMails(email)).length, 1);
  await page.close();
});

test('what the confirm screen says follows the language when it is switched', async () => {
  const { page } = await signedUp();
  const says = (cls, text) => page.within(5000, `"${text}"`, (cls, text) => document.querySelector(`#verify-form .${cls}`)?.textContent === text, cls, text);
  await press(page, RESEND);
  await says('info', 'De e-mail is opnieuw verstuurd.');
  await press(page, '.auth-lang [data-lang="en"]');
  await says('info', 'The email has been sent again.');
  await press(page, CONTINUE);
  await says('form-error', "Your address isn't confirmed yet. Click the link in the email first.");
  await press(page, '.auth-lang [data-lang="nl"]');
  await says('form-error', 'Je adres is nog niet bevestigd. Klik eerst op de link in de e-mail.');
  await page.close();
});
