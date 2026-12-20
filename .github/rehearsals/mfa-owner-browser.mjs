import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const origin = 'https://localhost';
const email = 'owner@example.test';
const directory = process.argv[2];
const password = readFileSync(0, 'utf8').replace(/\n$/, '');
const check = (value) => { if (!value) throw new Error('fixture assertion failed'); };
const localNode = (source, input) => spawnSync('./scripts/compose.sh',
  ['exec', '-T', 'app', 'node', '--input-type=module', '-e', source],
  { cwd: directory, input, encoding: 'utf8', timeout: 20_000 });
let phase = 'browser startup';
let browser;
try {
  check(directory?.startsWith('/tmp/gateway-clean-e2e.') && password.length > 0 && process.env.CHROMIUM_PATH);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
  const options = { ignoreHTTPSErrors: true, locale: 'en-US', viewport: { width: 1440, height: 900 } };
  const start = async (context) => {
    await context.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    const page = await context.newPage();
    await page.goto(origin + '/login?returnTo=%2Fadmin', { waitUntil: 'domcontentloaded' });
    await page.locator('input[autocomplete=email]').fill(email);
    await page.locator('input[autocomplete=current-password]').fill(password);
    return page;
  };
  const authMe = (context) => context.request.get(origin + '/api/v1/auth/me');
  const post = (context, path, data) => context.request.post(origin + path, { headers: { Origin: origin, 'Idempotency-Key': randomUUID() }, data });
  phase = 'password-only owner';
  const bootstrap = await browser.newContext(options);
  const initial = await start(bootstrap);
  await initial.locator('form button').click();
  await initial.locator('input[autocomplete=current-password]').waitFor({ state: 'hidden' });
  const me = await authMe(bootstrap);
  check(me.ok());
  const owner = await me.json();
  check(owner.user?.email === email && owner.membership?.roles?.includes('owner'));
  phase = 'enroll synthetic authenticator';
  const setup = await post(bootstrap, '/api/v1/identity/mfa/totp/setup', {});
  check(setup.status() === 201);
  const { secret } = await setup.json();
  check(typeof secret === 'string' && /^[A-Z2-7]+$/.test(secret));
  const code = () => {
    const result = localNode('import {totp} from "./dist/lib/identity/mfa.js"; import {readFileSync} from "node:fs"; process.stdout.write(totp(readFileSync(0,"utf8")));', secret);
    check(result.status === 0 && /^\d{6}$/.test(result.stdout));
    return result.stdout;
  };
  const enrolled = await post(bootstrap, '/api/v1/identity/mfa/totp/verify', { code: code() });
  check(enrolled.ok());
  await bootstrap.close();

  phase = 'verifier identifies pending MFA without passing';
  const verifier = spawnSync('./scripts/verify-install.sh',
    ['--insecure', '--password-stdin', origin, email],
    { cwd: directory, input: password + '\n', encoding: 'utf8', timeout: 90_000 });
  const diagnostic = (verifier.stdout ?? '') + (verifier.stderr ?? '');
  phase = 'verifier requires a nonpassing status';
  check(verifier.status === 1);
  phase = 'verifier classifies the enrolled account challenge';
  check(diagnostic.includes('administrator MFA required; authenticated checks remain unverified'));
  phase = 'verifier retains pre-auth proof and does not pass authenticated checks';
  check(diagnostic.includes('smoke: all checks passed') &&
    diagnostic.includes('application and Caddy have zero restarts') &&
    !diagnostic.includes('administrator login succeeds') &&
    !diagnostic.includes('verify-install: all checks passed'));

  phase = 'new browser password step has no session';
  const existing = await browser.newContext(options);
  const page = await start(existing);
  await page.locator('form button').click();
  const input = page.locator('input[autocomplete=one-time-code]');
  await input.waitFor();
  check((await authMe(existing)).status() === 401);
  phase = 'complete second step in the browser';
  await input.fill(code());
  await page.locator('form button').click();
  await input.waitFor({ state: 'hidden' });
  const signedIn = await authMe(existing);
  check(signedIn.ok());
  const identity = await signedIn.json();
  check(identity.user?.email === email && identity.membership?.roles?.includes('owner') && identity.mfa?.enabled === true);
  phase = 'authorized admin and audit';
  const admin = await page.goto(origin + '/admin', { waitUntil: 'domcontentloaded' });
  check(admin?.ok());
  await page.locator('#ui-admin-navigation nav').waitFor();
  check(new URL(page.url()).pathname === '/admin');
  const audit = await existing.request.get(origin + '/api/v1/audit/integrity');
  check(audit.ok());
  const proof = await audit.json();
  check(proof.valid === true && Number.isSafeInteger(proof.checkedRows) && proof.checkedRows > 0);
  await existing.close();
  console.log('mfa-owner-browser: PASS bootstrap, pending challenge, browser Owner, Admin and audit');
} catch {
  console.error('mfa-owner-browser: FAIL at ' + phase);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
