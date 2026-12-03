// -----------------------------------------------------------------------------
// The app: what leaves, to whom, when nothing leaves, what is never sent twice,
// what is kept in /data, and what the user reads. Fake Gladys, scripted
// SendGrid, virtual clock (every test moves it).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { cleanText, fp8, recipientsOf } from '../src/app.js';
import { maskEmail, oneLine, parseEmail, parseRecipients, readConfig } from '../src/config.js';
import { SendGridError, createSendGrid } from '../src/sendgrid.js';
import { createMemoryStore } from '../src/store.js';
import { testClock, waitFor } from './helpers/clock.js';
import {
  API_KEY,
  API_KEY_2,
  CONFIG,
  HOUR,
  MINUTE,
  SECOND,
  SELECTOR,
  SENDER,
  START,
  TO,
  TO_2,
  fakeSendGrid,
  gate,
  hangUntilAbort,
  lastStatus,
  makeApp,
  sceneSend,
  settle,
  success,
} from './helpers/app.js';

const err = (kind, info = {}) => new SendGridError(kind, info);
const DAY = 24 * HOUR;
// A key whose two 8-bit prints under SALT coincide with those of API_KEY (found once by search).
const SALT = '0123456789abcdef0123456789abcdef';
const COLLIDING = ['SG', 'collisioncollision00024141', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].join('.');

/** Moves the virtual clock in small steps (the work started by a step sets its own timers). */
async function tick(clock, ms, step = 100) {
  for (let done = 0; done < ms; done += step) await clock.advance(Math.min(step, ms - done));
}

/** Nothing secret or personal in the logs, the statuses or /data. */
function assertClean({ logger, gladys, store }, extra = []) {
  const all = [
    ...logger.lines,
    JSON.stringify(gladys.fake.connectionStatuses),
    JSON.stringify(store.data),
  ].join('\n');
  for (const secret of [API_KEY, API_KEY_2, 'SG.', TO, TO_2, SENDER, ...extra]) {
    assert.ok(!all.includes(secret), `leaked: ${secret}`);
  }
}

test('the scene action sends one plain-text e-mail to a listed recipient and outputs its id', async () => {
  const ctx = await makeApp();
  const { gladys, sendgrid, clock } = ctx;
  await clock.advance(SECOND);
  const ack = await sceneSend(gladys, {
    to: ' ALICE.martin@example.org ',
    subject: 'Garage\r\nBcc: x@evil.test',
    text: 'Open!',
  });
  assert.equal(ack.success, true, ack.error);
  assert.match(ack.data.outputs.message_id, /^msg-\d+$/);
  assert.equal(sendgrid.calls.length, 1);
  const call = sendgrid.calls[0];
  assert.equal(call.apiKey, API_KEY);
  assert.equal(call.region, 'global');
  assert.deepEqual(call.body, {
    personalizations: [{ to: [{ email: TO }] }],
    from: { email: SENDER, name: 'Gladys' },
    subject: 'Garage Bcc: x@evil.test',
    content: [{ type: 'text/plain', value: 'Open!' }],
    tracking_settings: {
      click_tracking: { enable: false, enable_text: false },
      open_tracking: { enable: false },
    },
  });
  assert.deepEqual(lastStatus(gladys), [
    true,
    'SendGrid accepted the last e-mail (1 sent in the last 24 hours, limit 20).',
  ]);
  assert.ok(ctx.logger.lines.some((l) => l.includes('a***@e***.org')));
  assertClean(ctx, ['Open!', 'Garage']);
});

test('no recipient given: every listed one, each alone, each counted', async () => {
  const { gladys, sendgrid, clock, app } = await makeApp();
  await clock.advance(SECOND);
  const ack = await sceneSend(gladys, { to: '' });
  assert.equal(ack.success, true, ack.error);
  assert.deepEqual(sendgrid.calls[0].body.personalizations, [
    { to: [{ email: TO }] },
    { to: [{ email: TO_2 }] },
  ]);
  assert.equal(app.sends.length, 2);
  assert.match(lastStatus(gladys)[1], /2 sent in the last 24 hours/);
});

test('a recipient outside the list, a bad one or no text: nothing sent', async () => {
  const { gladys, sendgrid, clock, app } = await makeApp();
  await clock.advance(SECOND);
  for (const fields of [
    { to: 'mallory@example.com' },
    { to: 'not-an-address' },
    { to: `${TO}, ${TO_2}` },
    { to: `${TO}\r\nBcc: y@example.com` },
    { to: 'alice.martin@example.org.evil.test' },
    { text: '   ' },
  ]) {
    const ack = await sceneSend(gladys, fields);
    assert.equal(ack.success, false, JSON.stringify(fields));
    assert.match(ack.error, /not one of the recipients|Nothing to send/);
  }
  assert.equal(sendgrid.calls.length, 0);
  assert.equal(app.sends.length, 0);
});

test('the Test button: sandbox mode, to the first recipient, not counted, masked', async () => {
  const ctx = await makeApp({ config: { ...CONFIG, daily_limit: 1 } });
  const { gladys, sendgrid, clock } = ctx;
  await clock.advance(SECOND);
  sendgrid.answer = () => ({ messageId: '', status: 200 });
  const ack = await gladys.fake.action('test_connection', {});
  assert.equal(ack.success, true, ack.error);
  assert.match(ack.data.message.en, /sandbox mode/);
  assert.match(ack.data.message.en, /h\*\*\*@e\*\*\*\.com/);
  assert.ok(!JSON.stringify(ack.data).includes(SENDER));
  assert.deepEqual(sendgrid.calls[0].body.mail_settings, { sandbox_mode: { enable: true } });
  assert.deepEqual(sendgrid.calls[0].body.personalizations, [{ to: [{ email: TO }] }]);
  assert.match(lastStatus(gladys)[1], /sandbox test/);
  // Not counted: the one e-mail of the day still leaves, without sandbox mode.
  sendgrid.answer = success;
  assert.equal((await sceneSend(gladys)).success, true);
  assert.equal(sendgrid.calls[1].body.mail_settings, undefined);
  // The daily limit reached: the Test still leaves (sandbox, not counted).
  assert.equal((await sceneSend(gladys)).success, false);
  sendgrid.answer = () => ({ messageId: '', status: 200 });
  assert.equal((await gladys.fake.action('test_connection', {})).success, true);
  assert.equal(sendgrid.calls.length, 3);
  assertClean(ctx);
});

test('the daily limit: counted per recipient before leaving, kept in /data, sliding 24 hours', async () => {
  const store = createMemoryStore();
  const clock = testClock({ start: START });
  const config = { ...CONFIG, daily_limit: 3 };
  const ctx = await makeApp({ config, store, clock });
  const { gladys, sendgrid } = ctx;
  await clock.advance(HOUR);
  assert.equal((await sceneSend(gladys, { to: '' })).success, true); // 2 at 11:00
  await clock.advance(HOUR);
  // Two more do not fit: refused whole, nothing sent.
  const whole = await sceneSend(gladys, { to: '' });
  assert.match(whole.error, /daily limit of 3 e-mails is reached.*before 2026-11-15 11:00/);
  assert.equal((await sceneSend(gladys)).success, true); // 1 at 12:00
  const refused = await sceneSend(gladys);
  assert.match(refused.error, /nothing more is sent before 2026-11-15 11:00 \(UTC\)/);
  assert.equal(sendgrid.calls.length, 2);
  assert.equal(lastStatus(gladys)[0], false);
  assert.equal(store.data.sends.length, 3);
  // Restarted: the count comes back from /data.
  await ctx.app.stop();
  const again = await makeApp({ config, store, clock });
  await clock.advance(SECOND);
  assert.equal((await sceneSend(again.gladys)).success, false);
  assert.equal(again.sendgrid.calls.length, 0);
  // The first two leave the window 24 hours after they left (11:00 the next day).
  await clock.advance(DAY - HOUR - 3 * SECOND);
  assert.equal((await sceneSend(again.gladys)).success, false);
  await clock.advance(3 * SECOND);
  assert.equal((await sceneSend(again.gladys, { to: '' })).success, true);
  assert.equal((await sceneSend(again.gladys)).success, false);
  assert.equal(again.sendgrid.calls.length, 1);
  await again.app.stop();
});

test('more recipients than the daily limit: refused, nothing sent', async () => {
  const { gladys, sendgrid, clock } = await makeApp({ config: { ...CONFIG, daily_limit: 1 } });
  await clock.advance(SECOND);
  const ack = await sceneSend(gladys, { to: '' });
  assert.match(ack.error, /goes to 2 recipients, more than the daily limit of 1/);
  assert.equal(sendgrid.calls.length, 0);
});

test('/data: a future time or a foreign value counts as now; at most 500 kept', async () => {
  const store = createMemoryStore({
    sends: [START + HOUR, START - 2 * DAY, 'x', START - MINUTE],
    pause: { until: START + 7 * HOUR, step: 5 },
    refused: { salt: 'nothex', fp: 3, fp2: 4 },
  });
  const ctx = await makeApp({ config: { ...CONFIG, daily_limit: 3 }, store });
  await ctx.clock.advance(SECOND);
  // The future time, 'x' and START - MINUTE count (the old one is gone): the limit of 3
  // is reached, nothing leaves. No pause (too far), no refusal.
  assert.match((await sceneSend(ctx.gladys)).error, /daily limit of 3 e-mails is reached/);
  assert.equal(ctx.sendgrid.calls.length, 0);
  assert.equal(ctx.store.data.pause, null);
  assert.equal(ctx.store.data.refused, null);
  // A list of sends that is not a list: /data is unreadable, never a zero count.
  const notList = createMemoryStore({ sends: 'x' });
  const ctxNot = await makeApp({ store: notList });
  await ctxNot.clock.advance(SECOND);
  assert.equal(ctxNot.app.storeReady, false);
  assert.equal(notList.saves, 0);
  // One print only (an older format, a foreign file): not a refusal.
  const one = createMemoryStore({ refused: { salt: SALT, fp: fp8(SALT, readConfig(CONFIG)) } });
  const ctx1 = await makeApp({ store: one });
  await ctx1.clock.advance(SECOND);
  assert.equal((await sceneSend(ctx1.gladys)).success, true);
  // The first print matches, the second does not: not this key.
  const cfg = readConfig(CONFIG);
  const half = createMemoryStore({
    refused: { salt: SALT, fp: fp8(SALT, cfg, 'a'), fp2: (fp8(SALT, cfg, 'b') + 1) % 256 },
  });
  const ctxHalf = await makeApp({ store: half });
  await ctxHalf.clock.advance(SECOND);
  assert.equal((await sceneSend(ctxHalf.gladys)).success, true);
  const big = createMemoryStore({ sends: Array.from({ length: 900 }, () => START - MINUTE) });
  const ctx2 = await makeApp({ store: big });
  await ctx2.clock.advance(SECOND);
  assert.ok(ctx2.app.sends.length <= 500);
});

test('never sent twice: one request whatever the answer; counted unless SendGrid refused it', async () => {
  const { gladys, sendgrid, clock, app } = await makeApp({
    config: { ...CONFIG, daily_limit: 50 },
  });
  await clock.advance(SECOND);
  const cases = [
    [err('network', { sent: 'maybe' }), /may have been sent/, 1],
    [err('network', { sent: false }), /could not be reached \(network\): nothing was sent/, 0],
    [
      err('invalid', { status: 400, sent: false, detail: 'HTTP 400: from.email' }),
      /refused the e-mail \(HTTP 400: from.email\): nothing was sent/,
      0,
    ],
    [err('invalid', { status: 413, sent: false, detail: 'HTTP 413' }), /HTTP 413/, 0],
    [err('unexpected', { status: 302, sent: 'maybe' }), /HTTP 302/, 1],
    [err('unexpected', { status: 408, sent: 'maybe' }), /HTTP 408/, 1],
    [err('unexpected', { status: 418, sent: 'maybe' }), /HTTP 418/, 1],
    [new Error('boom'), /may have been sent/, 1],
  ];
  for (const [error, pattern, counted] of cases) {
    const before = app.sends.length;
    const calls = sendgrid.calls.length;
    sendgrid.answer = () => {
      throw error;
    };
    const ack = await sceneSend(gladys);
    assert.equal(ack.success, false);
    assert.match(ack.error, pattern);
    assert.equal(sendgrid.calls.length, calls + 1, `${error.kind}: one request`);
    await clock.advance(5 * MINUTE);
    assert.equal(sendgrid.calls.length, calls + 1, `${error.kind}: never again`);
    assert.equal(app.sends.length - before, counted, error.kind);
  }
});

test('a request that hangs is aborted before the 30 s of the scene, counted, never sent again', async () => {
  const { gladys, sendgrid, clock, app } = await makeApp({
    sendgrid: fakeSendGrid(hangUntilAbort),
  });
  await clock.advance(SECOND);
  const pending = sceneSend(gladys);
  await settle();
  assert.equal(sendgrid.calls.length, 1);
  await clock.advance(19 * SECOND);
  assert.equal(sendgrid.calls[0].signal.aborted, false);
  await clock.advance(2 * SECOND);
  const ack = await pending;
  assert.equal(sendgrid.calls[0].signal.aborted, true);
  assert.equal(ack.success, false);
  assert.match(ack.error, /did not answer in time: the e-mail may have been sent/);
  assert.equal(app.sends.length, 1);
  await clock.advance(10 * MINUTE);
  assert.equal(sendgrid.calls.length, 1);
});

test('key refused: nothing more sent with it, kept in /data as two prints; Test lifts it', async () => {
  const store = createMemoryStore();
  const clock = testClock({ start: START });
  const ctx = await makeApp({ store, clock });
  const { gladys, sendgrid } = ctx;
  await clock.advance(SECOND);
  sendgrid.answer = () => {
    throw err('refused', { status: 401, sent: false });
  };
  const ack = await sceneSend(gladys);
  assert.match(ack.error, /refused this API key/);
  assert.match(lastStatus(gladys)[1], /refused this API key/);
  assert.equal(lastStatus(gladys)[0], false);
  sendgrid.answer = success;
  assert.equal((await sceneSend(gladys)).success, false);
  assert.equal(sendgrid.calls.length, 1);
  // Kept as two 8-bit prints of a salted HMAC, never the key.
  const { salt, fp, fp2 } = store.data.refused;
  assert.match(salt, /^[0-9a-f]{32}$/);
  const cfg = readConfig(CONFIG);
  assert.equal(fp, fp8(salt, cfg, 'a'));
  assert.equal(fp2, fp8(salt, cfg, 'b'));
  // The same key saved again: still refused (no false "ready").
  await gladys.fake.configUpdated({ ...CONFIG, daily_limit: 10 });
  assert.equal((await sceneSend(gladys)).success, false);
  assert.match(lastStatus(gladys)[1], /refused this API key/);
  // Restarted: still refused.
  await ctx.app.stop();
  const again = await makeApp({ store, clock });
  await clock.advance(SECOND);
  assert.equal((await sceneSend(again.gladys)).success, false);
  assert.equal(again.sendgrid.calls.length, 0);
  // The Test button always tries; its success lifts the refusal.
  again.sendgrid.answer = () => ({ messageId: '', status: 200 });
  assert.equal((await again.gladys.fake.action('test_connection', {})).success, true);
  assert.equal(again.store.data.refused, null);
  again.sendgrid.answer = success;
  assert.equal((await sceneSend(again.gladys)).success, true);
  assert.equal(again.sendgrid.calls.length, 2);
  assertClean(again);
  await again.app.stop();
});

test('a new key, or the other region, is always tried after a refusal', async () => {
  const { gladys, sendgrid, clock } = await makeApp();
  await clock.advance(SECOND);
  sendgrid.answer = () => {
    throw err('refused', { status: 401, sent: false });
  };
  await sceneSend(gladys);
  await gladys.fake.configUpdated({ ...CONFIG, region: 'eu' });
  assert.match(lastStatus(gladys)[1], /^Ready/);
  await sceneSend(gladys);
  assert.equal(sendgrid.calls[1].region, 'eu');
  sendgrid.answer = success;
  await gladys.fake.configUpdated({ ...CONFIG, api_key: API_KEY_2 });
  assert.equal((await sceneSend(gladys)).success, true);
  assert.equal(sendgrid.calls[2].apiKey, API_KEY_2);
  assert.equal(lastStatus(gladys)[0], true);
});

test('a new key whose prints collide with the refused one is still tried (in process)', async () => {
  const { gladys, sendgrid, clock, app } = await makeApp();
  await clock.advance(SECOND);
  sendgrid.answer = () => {
    throw err('refused', { status: 401, sent: false });
  };
  await sceneSend(gladys);
  // The salt drawn at the refusal replaced by a fixed one under which COLLIDING matches.
  const cfg = readConfig(CONFIG);
  app.refused = { salt: SALT, fp: fp8(SALT, cfg, 'a'), fp2: fp8(SALT, cfg, 'b') };
  const other = readConfig({ ...CONFIG, api_key: COLLIDING });
  assert.ok(other.ok);
  assert.equal(fp8(SALT, other, 'a'), app.refused.fp);
  assert.equal(fp8(SALT, other, 'b'), app.refused.fp2);
  sendgrid.answer = success;
  await gladys.fake.configUpdated({ ...CONFIG, api_key: COLLIDING });
  assert.equal((await sceneSend(gladys)).success, true);
  assert.equal(sendgrid.calls[1].apiKey, COLLIDING);
});

test('after a restart, the refusal is tied to the key it matched first: a colliding new key is tried', async () => {
  const cfg = readConfig(CONFIG);
  const store = createMemoryStore({
    refused: { salt: SALT, fp: fp8(SALT, cfg, 'a'), fp2: fp8(SALT, cfg, 'b') },
  });
  const { gladys, sendgrid, clock } = await makeApp({ store });
  await clock.advance(SECOND);
  assert.match(lastStatus(gladys)[1], /refused this API key/);
  assert.equal((await sceneSend(gladys)).success, false);
  await gladys.fake.configUpdated({ ...CONFIG, api_key: COLLIDING });
  assert.equal((await sceneSend(gladys)).success, true);
  assert.equal(sendgrid.calls.length, 1);
  // That success lifted the refusal (a change of key by the user lifts it too).
  assert.equal(store.data.refused, null);
});

test('a sender not verified or a 403 is not a refusal of the key, but pauses', async () => {
  const store = createMemoryStore();
  const { gladys, sendgrid, clock } = await makeApp({ store });
  await clock.advance(SECOND);
  sendgrid.answer = () => {
    throw err('sender', { status: 403, sent: false });
  };
  const ack = await sceneSend(gladys);
  assert.match(ack.error, /not the sender address.*Nothing is sent before 10:01 \(UTC\)/);
  assert.match(lastStatus(gladys)[1], /not the sender address.*before 10:01/);
  // Not hammered: 10 more e-mails, no request.
  for (let i = 0; i < 10; i += 1) {
    assert.match((await sceneSend(gladys)).error, /not the sender address.*before 10:01/);
  }
  assert.equal(sendgrid.calls.length, 1);
  assert.equal(store.data.refused, null);
  assert.ok(store.data.pause.until > START);
  await clock.advance(61 * SECOND);
  assert.match(lastStatus(gladys)[1], /^Ready/);
  sendgrid.answer = () => {
    throw err('denied', { status: 403, sent: false });
  };
  assert.match((await sceneSend(gladys)).error, /denied the sending \(HTTP 403\).*Mail Send/);
  await clock.advance(61 * SECOND);
  assert.equal((await sceneSend(gladys)).success, false, 'step doubled: 120 s');
  await clock.advance(60 * SECOND);
  sendgrid.answer = success;
  assert.equal((await sceneSend(gladys)).success, true);
  assert.equal(sendgrid.calls.length, 3);
});

test('429 and 5xx: a pause on every path, Retry-After honored, kept in /data', async () => {
  const store = createMemoryStore();
  const clock = testClock({ start: START });
  const ctx = await makeApp({ store, clock });
  const { gladys, sendgrid } = ctx;
  await clock.advance(SECOND);
  sendgrid.answer = () => {
    throw err('throttled', { status: 429, sent: false, retryAfterMs: 5 * MINUTE });
  };
  const ack = await sceneSend(gladys);
  assert.match(ack.error, /nothing is sent before 10:05 \(UTC\)/);
  sendgrid.answer = success;
  assert.equal((await sceneSend(gladys)).success, false);
  assert.equal((await gladys.fake.action('test_connection', {})).success, false);
  assert.equal(sendgrid.calls.length, 1);
  assert.ok(store.data.pause.until > START + 4 * MINUTE);
  // Restarted inside the pause: still paused.
  await ctx.app.stop();
  const again = await makeApp({ store, clock });
  await clock.advance(2 * MINUTE);
  assert.equal((await sceneSend(again.gladys)).success, false);
  await clock.advance(3 * MINUTE);
  assert.equal((await sceneSend(again.gladys)).success, true);
  // A 5xx: 60 s doubled each time (the step was reset by the success).
  again.sendgrid.answer = () => {
    throw err('unavailable', { status: 503 });
  };
  await sceneSend(again.gladys);
  await clock.advance(61 * SECOND);
  await sceneSend(again.gladys);
  await clock.advance(61 * SECOND);
  again.sendgrid.answer = success;
  assert.equal((await sceneSend(again.gladys)).success, false, 'paused 120 s');
  await clock.advance(60 * SECOND);
  assert.equal((await sceneSend(again.gladys)).success, true);
  // A Retry-After of 2 days is held to 6 hours.
  again.sendgrid.answer = () => {
    throw err('throttled', { status: 429, sent: false, retryAfterMs: 48 * HOUR });
  };
  await sceneSend(again.gladys);
  again.sendgrid.answer = success;
  await clock.advance(6 * HOUR - MINUTE);
  assert.equal((await sceneSend(again.gladys)).success, false);
  await clock.advance(2 * MINUTE);
  assert.equal((await sceneSend(again.gladys)).success, true);
  await again.app.stop();
});

test('a scene sending 5 e-mails through a slow SendGrid (500-900 ms): all 5 leave', async () => {
  const delays = [900, 500, 700, 800, 600];
  const sendgrid = fakeSendGrid(
    (call) =>
      new Promise((resolve) => {
        clock.timers.setTimeout(() => resolve(success()), delays[sendgrid.calls.length - 1]);
        call.signal.addEventListener('abort', () => resolve(undefined));
      }),
  );
  const clock = testClock({ start: START });
  const { gladys } = await makeApp({ sendgrid, clock });
  await clock.advance(SECOND);
  const acks = [TO, TO_2, TO, TO_2, TO].map((to) => sceneSend(gladys, { to }));
  await tick(clock, 5 * SECOND);
  const results = await Promise.all(acks);
  assert.deepEqual(
    results.map((r) => r.success),
    [true, true, true, true, true],
  );
  assert.equal(sendgrid.calls.length, 5);
  // One refused does not stop the others.
  let n = 0;
  sendgrid.answer = () => {
    n += 1;
    if (n === 1) throw err('invalid', { status: 400, sent: false });
    return success();
  };
  const more = await Promise.all([sceneSend(gladys), sceneSend(gladys), sceneSend(gladys)]);
  assert.deepEqual(
    more.map((r) => r.success),
    [false, true, true],
  );
});

test('too many at once: 2 in flight, 10 waiting, the next one refused without sending', async () => {
  const slow = gate();
  const { gladys, sendgrid, clock } = await makeApp({
    sendgrid: fakeSendGrid(slow.answer),
    config: { ...CONFIG, daily_limit: 50 },
  });
  await clock.advance(SECOND);
  const acks = Array.from({ length: 12 }, () => sceneSend(gladys));
  await settle();
  const extra = await sceneSend(gladys);
  assert.match(extra.error, /Too many e-mails at once/);
  for (let i = 0; i < 12; i += 1) {
    slow.release();
    await settle();
  }
  const results = await Promise.all(acks);
  assert.ok(results.every((r) => r.success));
  assert.equal(sendgrid.calls.length, 12);
  await clock.advance(SECOND);
});

test('a waiting e-mail past its deadline is given up, never sent later', async () => {
  // Two requests that never end (a stuck socket ignoring the abort): the slots stay taken.
  const { gladys, sendgrid, clock, app } = await makeApp({
    sendgrid: fakeSendGrid(() => new Promise(() => {})),
  });
  await clock.advance(SECOND);
  sceneSend(gladys);
  sceneSend(gladys);
  await settle();
  const late = sceneSend(gladys);
  await settle();
  assert.equal(app.waiting.length, 1);
  await tick(clock, 22_500);
  assert.equal(app.waiting.length, 1, 'still waiting at 22.5 s');
  await tick(clock, 1_000);
  const ack = await late;
  assert.match(ack.error, /Too many e-mails at once: this one was not sent/);
  assert.equal(app.waiting.length, 0);
  await clock.advance(MINUTE);
  assert.equal(sendgrid.calls.length, 2);
  assert.equal(app.sends.length, 2);
});

test('getConfig failing in connected: retried, spaced, without end; then ready', async () => {
  const gladys = createFakeGladys({ selector: SELECTOR, config: CONFIG });
  const real = gladys.getConfig.bind(gladys);
  // Call 1 is the resynchronization of the SDK; ours fail 3 times (2 to 4).
  let calls = 0;
  gladys.getConfig = async () => {
    calls += 1;
    if (calls >= 2 && calls <= 4) throw new Error('down');
    return real();
  };
  const { clock, app } = await makeApp({ gladys });
  assert.equal(calls, 2);
  assert.deepEqual(lastStatus(gladys), [
    false,
    'The configuration could not be read from Gladys yet; trying again.',
  ]);
  await clock.advance(4 * SECOND);
  assert.equal(calls, 2);
  await clock.advance(SECOND);
  assert.equal(calls, 3);
  await clock.advance(9 * SECOND);
  assert.equal(calls, 3, 'spaced: 10 s after the second failure');
  await clock.advance(SECOND + 20 * SECOND);
  assert.equal(calls, 5);
  assert.equal(app.configRead, true);
  assert.deepEqual(lastStatus(gladys)[0], true);
  assert.match(lastStatus(gladys)[1], /^Ready \(2 recipients\)/);
  // A reconnection reads it again.
  await gladys.disconnect();
  await gladys.connect();
  await settle();
  assert.equal(calls, 7);
});

test('/data unreadable: read again every 10 s, never written before, sending goes on', async () => {
  const store = createMemoryStore({ sends: [START - MINUTE] });
  store.unreadable = true;
  const { gladys, sendgrid, clock, app } = await makeApp({ store });
  await clock.advance(SECOND);
  assert.equal(store.saves, 0);
  const ack = await sceneSend(gladys);
  assert.equal(ack.success, true);
  assert.equal(store.saves, 0, 'never written before it is read');
  assert.match(lastStatus(gladys)[1], /daily counter is not saved/);
  const loads = store.loads;
  await clock.advance(8 * SECOND);
  assert.equal(store.loads, loads);
  await clock.advance(2 * SECOND);
  assert.equal(store.loads, loads + 1);
  store.unreadable = false;
  await clock.advance(10 * SECOND);
  assert.equal(app.storeReady, true);
  // Merged: the e-mail of /data and the one sent since.
  assert.equal(store.data.sends.length, 2);
  assert.match(lastStatus(gladys)[1], /accepted the last e-mail \(2 sent/);
  assert.equal(sendgrid.calls.length, 1);
});

test('/data hanging or read-only never blocks an e-mail', async () => {
  const store = createMemoryStore();
  store.hang = true;
  const { gladys, sendgrid, clock } = await makeApp({ store });
  const pending = sceneSend(gladys);
  await clock.advance(3 * SECOND);
  const ack = await pending;
  assert.equal(ack.success, true, ack.error);
  assert.equal(sendgrid.calls.length, 1);
  // Read fine, then every write hangs: the e-mail leaves after 1 s at most.
  const stuck = createMemoryStore();
  const stuckCtx = await makeApp({ store: stuck });
  await stuckCtx.clock.advance(SECOND);
  stuck.save = () => new Promise(() => {});
  const pendingStuck = sceneSend(stuckCtx.gladys);
  await settle();
  await stuckCtx.clock.advance(1100);
  const ackStuck = await pendingStuck;
  assert.equal(ackStuck.success, true, ackStuck.error);
  assert.equal(stuckCtx.sendgrid.calls.length, 1);
  // A write that is too slow is not a write: the spare budget (2) counts it, the third is refused.
  const second = sceneSend(stuckCtx.gladys);
  await settle();
  await stuckCtx.clock.advance(1100);
  assert.equal((await second).success, true);
  const third = sceneSend(stuckCtx.gladys);
  await settle();
  await stuckCtx.clock.advance(1100);
  assert.match((await third).error, /only 2 e-mails per 24 hours/);
  assert.equal(stuckCtx.sendgrid.calls.length, 2);
  const ro = createMemoryStore();
  ro.failSave = true;
  const ctx = await makeApp({ store: ro });
  await ctx.clock.advance(SECOND);
  const pending2 = sceneSend(ctx.gladys);
  await ctx.clock.advance(SECOND);
  assert.equal((await pending2).success, true);
  assert.match(lastStatus(ctx.gladys)[1], /daily counter is not saved/);
});

test('stop: requests aborted, waiting ones refused, no timer left', async () => {
  const clock = testClock({ start: START });
  const { gladys, sendgrid, app } = await makeApp({
    sendgrid: fakeSendGrid(hangUntilAbort),
    clock,
  });
  await clock.advance(SECOND);
  const acks = [sceneSend(gladys), sceneSend(gladys), sceneSend(gladys)];
  await settle();
  await app.stop();
  const results = await Promise.all(acks);
  assert.ok(results.every((r) => !r.success));
  assert.ok(sendgrid.calls.every((c) => c.signal.aborted));
  assert.equal(sendgrid.calls.length, 2);
  await waitFor(() => clock.pending === 0, 'no timer left', 1000);
});

test('the configuration: key format, region, recipients, strict limit, addresses checked', () => {
  assert.equal(readConfig({}).reason, 'not_configured');
  assert.equal(readConfig({ ...CONFIG, api_key: '' }).reason, 'api_key_missing');
  for (const bad of [
    'abc def',
    API_KEY.slice(3),
    `${API_KEY}\nX-Evil: 1`,
    ['SG', 'short', 'short'].join('.'),
    `SG.${'a'.repeat(65)}.${'b'.repeat(43)}`,
    `xx${API_KEY.slice(2)}`,
  ]) {
    assert.equal(readConfig({ ...CONFIG, api_key: bad }).reason, 'api_key_invalid', bad);
  }
  assert.equal(readConfig({ ...CONFIG, api_key: ` ${API_KEY}\n` }).apiKey, API_KEY);
  assert.equal(readConfig({ ...CONFIG, region: 'us' }).reason, 'region_invalid');
  assert.equal(readConfig({ ...CONFIG, region: '__proto__' }).reason, 'region_invalid');
  assert.equal(readConfig({ ...CONFIG, region: 'eu' }).region, 'eu');
  assert.equal(readConfig({ ...CONFIG, region: '' }).region, 'global');
  assert.equal(readConfig({ ...CONFIG, sender_email: '' }).reason, 'sender_missing');
  assert.equal(readConfig({ ...CONFIG, sender_email: 'me@localhost' }).reason, 'sender_invalid');
  assert.equal(readConfig({ ...CONFIG, recipients: ' ' }).reason, 'recipients_missing');
  assert.equal(readConfig({ ...CONFIG, recipients: `${TO}, nope` }).reason, 'recipients_invalid');
  const eleven = Array.from({ length: 11 }, (_, i) => `u${i}@example.com`).join(',');
  assert.equal(readConfig({ ...CONFIG, recipients: eleven }).reason, 'recipients_too_many');
  assert.deepEqual(parseRecipients(`${TO};\n${TO_2} ${TO.toUpperCase()}`).list, [TO, TO_2]);
  for (const bad of ['1.5', '0', '501', 'ten', 2.5, -1, ' 1 2']) {
    assert.equal(readConfig({ ...CONFIG, daily_limit: bad }).reason, 'limit_invalid', `${bad}`);
  }
  for (const [value, limit] of [
    ['', 20],
    [null, 20],
    ['7', 7],
    [500, 500],
    [1, 1],
  ]) {
    assert.equal(readConfig({ ...CONFIG, daily_limit: value }).dailyLimit, limit);
  }
  const cfg = readConfig({ ...CONFIG, sender_name: ' Home\nsweet ', default_subject: '' });
  assert.equal(cfg.senderName, 'Home sweet');
  assert.equal(cfg.subject, 'Gladys');
  assert.equal(readConfig(CONFIG).senderName, 'Gladys');
  assert.equal(
    parseEmail(' Jean.Dupont+alarm@sub.example.fr '),
    'Jean.Dupont+alarm@sub.example.fr',
  );
  for (const bad of [
    'a@b.c',
    'a@-b.com',
    'a@b..com',
    '@b.com',
    'a@@b.com',
    'a@[1.2.3.4]',
    'a@1.2.3.4',
    `${'x'.repeat(65)}@b.com`,
  ]) {
    assert.equal(parseEmail(bad), null, bad);
  }
  assert.equal(maskEmail('jean.dupont@example.fr'), 'j***@e***.fr');
  assert.equal(maskEmail('nothing'), '***');
  // An empty sender name: no name sent.
  assert.equal(readConfig({ ...CONFIG, sender_name: '' }).senderName, '');
});

test('texts cleaned and bounded; recipients resolved against the list only', () => {
  assert.equal(cleanText('a\u0000b\r\nc\u001b'), 'a b\nc');
  assert.equal(cleanText('x'.repeat(30_000)).length, 10_000);
  // Cut on a character: a surrogate pair is never split.
  assert.equal(cleanText(`${'x'.repeat(9_999)}\u{1F600}`), 'x'.repeat(9_999));
  assert.equal(cleanText(`${'x'.repeat(9_998)}\u{1F600}`).length, 10_000);
  assert.equal(oneLine(`${'x'.repeat(199)}\u{1F600}`, 200), 'x'.repeat(199));
  const cfg = readConfig(CONFIG);
  assert.deepEqual(recipientsOf(cfg, ''), [TO, TO_2]);
  assert.deepEqual(recipientsOf(cfg, undefined), [TO, TO_2]);
  assert.deepEqual(recipientsOf(cfg, TO_2.toUpperCase()), [TO_2]);
  assert.equal(recipientsOf(cfg, 'x@example.com'), null);
  assert.equal(recipientsOf(cfg, 42), null);
  assert.deepEqual(recipientsOf(cfg, null), [TO, TO_2]);
});

test('the limit checked again after waiting for a slot: the third of 3 at once is refused', async () => {
  const slow = gate();
  const { gladys, sendgrid, clock } = await makeApp({
    sendgrid: fakeSendGrid(slow.answer),
    config: { ...CONFIG, daily_limit: 2 },
  });
  await clock.advance(SECOND);
  const acks = [sceneSend(gladys), sceneSend(gladys), sceneSend(gladys)];
  await settle();
  assert.equal(slow.waiting.length, 2);
  slow.release();
  slow.release();
  const results = await Promise.all(acks);
  assert.deepEqual(
    results.map((r) => r.success),
    [true, true, false],
  );
  assert.match(results[2].error, /daily limit of 2/);
  assert.equal(sendgrid.calls.length, 2);
});

test('key refused while others waited: the waiting ones are not sent', async () => {
  const slow = gate();
  const { gladys, sendgrid, clock } = await makeApp({ sendgrid: fakeSendGrid(slow.answer) });
  await clock.advance(SECOND);
  const acks = [sceneSend(gladys), sceneSend(gladys), sceneSend(gladys)];
  await settle();
  slow.fail(err('refused', { status: 401, sent: false }));
  await settle();
  slow.release();
  const results = await Promise.all(acks);
  assert.deepEqual(
    results.map((r) => r.success),
    [false, true, false],
  );
  assert.match(results[2].error, /refused this API key/);
  assert.equal(sendgrid.calls.length, 2);
});

test('settings changed while an e-mail waited: key or sender changed, recipient removed: not sent', async () => {
  const slow = gate();
  const { gladys, sendgrid, clock } = await makeApp({ sendgrid: fakeSendGrid(slow.answer) });
  await clock.advance(SECOND);
  const acks = [sceneSend(gladys), sceneSend(gladys), sceneSend(gladys), sceneSend(gladys)];
  await settle();
  await gladys.fake.configUpdated({ ...CONFIG, api_key: API_KEY_2 });
  slow.release();
  await settle();
  // The third (key changed) is refused; the fourth is refused too (the slot passes on).
  slow.release();
  const results = await Promise.all(acks);
  assert.deepEqual(
    results.map((r) => r.success),
    [true, true, false, false],
  );
  assert.match(results[2].error, /changed while this e-mail was waiting/);
  assert.equal(sendgrid.calls.length, 2);
  // A recipient removed from the list while waiting.
  const acks2 = [sceneSend(gladys), sceneSend(gladys), sceneSend(gladys, { to: TO_2 })];
  await settle();
  await gladys.fake.configUpdated({ ...CONFIG, api_key: API_KEY_2, recipients: TO });
  slow.release();
  slow.release();
  const results2 = await Promise.all(acks2);
  assert.deepEqual(
    results2.map((r) => r.success),
    [true, true, false],
  );
  assert.match(results2[2].error, /not one of the recipients/);
  assert.equal(sendgrid.calls.length, 4);
});

test('the status comes back by itself when a pause or the full day ends', async () => {
  const { gladys, sendgrid, clock } = await makeApp({ config: { ...CONFIG, daily_limit: 1 } });
  await clock.advance(SECOND);
  assert.equal((await sceneSend(gladys)).success, true);
  assert.match(lastStatus(gladys)[1], /daily limit of 1 e-mails is reached/);
  await clock.advance(DAY + 2 * SECOND);
  assert.deepEqual(lastStatus(gladys), [
    true,
    'SendGrid accepted the last e-mail (0 sent in the last 24 hours, limit 1).',
  ]);
  sendgrid.answer = () => {
    throw err('throttled', { status: 429, sent: false });
  };
  await gladys.fake.action('test_connection', {});
  assert.match(lastStatus(gladys)[1], /slow down/);
  await clock.advance(62 * SECOND);
  assert.equal(lastStatus(gladys)[0], true);
  assert.match(lastStatus(gladys)[1], /^Ready/);
});

test('a pause set while another request was on its way is not lifted by its success', async () => {
  const slow = gate();
  const { gladys, sendgrid, clock } = await makeApp({ sendgrid: fakeSendGrid(slow.answer) });
  await clock.advance(SECOND);
  const a = sceneSend(gladys);
  const b = sceneSend(gladys);
  await settle();
  assert.equal(slow.waiting.length, 2);
  slow.fail(err('throttled', { status: 429, sent: false }));
  await settle();
  slow.release();
  assert.equal((await a).success, false);
  assert.equal((await b).success, true);
  const third = await sceneSend(gladys);
  assert.match(third.error, /slow down or failed/);
  assert.equal(sendgrid.calls.length, 2);
  assert.match(lastStatus(gladys)[1], /slow down/);
  await clock.advance(61 * SECOND);
  sendgrid.answer = success;
  assert.equal((await sceneSend(gladys)).success, true);
});

test('the pause step doubles up to 1 hour, never beyond, also in /data', async () => {
  const store = createMemoryStore();
  const { gladys, sendgrid, clock, app } = await makeApp({ store });
  await clock.advance(SECOND);
  sendgrid.answer = () => {
    throw err('unavailable', { status: 503 });
  };
  for (let i = 0; i < 8; i += 1) {
    await sceneSend(gladys);
    const left = app.pausedFor();
    assert.ok(left <= HOUR, `failure ${i + 1}: ${left}`);
    await clock.advance(left + SECOND);
  }
  assert.equal(app.pauseStep, HOUR);
  await sceneSend(gladys);
  assert.equal(store.data.pause.step, HOUR);
  assert.ok(store.data.pause.until - (START + clock.elapsed) <= HOUR + SECOND);
  assert.equal(sendgrid.calls.length, 9);
});

test('the real client: a connection cut after the request stays counted; a refused one is given back', async (t) => {
  const srv = createServer((req) => req.on('data', () => {}).on('end', () => req.socket.destroy()));
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    srv.closeAllConnections();
    return new Promise((resolve) => srv.close(resolve));
  });
  const url = `http://127.0.0.1:${srv.address().port}/v3/mail/send`;
  const store = createMemoryStore();
  const { gladys, app } = await makeApp({
    store,
    sendgrid: createSendGrid({ userAgent: 't', urlOf: () => url }),
  });
  const ack = await sceneSend(gladys);
  assert.equal(ack.success, false);
  assert.match(ack.error, /may have been sent/);
  assert.equal(app.sends.length, 1);
  await settle();
  assert.equal(store.data.sends.length, 1);
  // A port that refuses: nothing left, given back.
  const closed = createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  app.sendgrid = createSendGrid({
    userAgent: 't',
    urlOf: () => `http://127.0.0.1:${port}/v3/mail/send`,
  });
  const refused = await sceneSend(gladys);
  assert.match(refused.error, /nothing was sent/);
  assert.equal(app.sends.length, 1);
  await settle();
  assert.equal(store.data.sends.length, 1);
});

test('a 401 without SendGrid’s error body: not kept as a refusal, but a pause (Test included)', async () => {
  const store = createMemoryStore();
  const { gladys, sendgrid, clock } = await makeApp({ store });
  await clock.advance(SECOND);
  sendgrid.answer = () => {
    throw err('unauthorized', { status: 401, sent: false });
  };
  const first = await sceneSend(gladys);
  assert.match(first.error, /without a SendGrid error.*nothing is sent before 10:01 \(UTC\)/);
  for (let i = 0; i < 9; i += 1) assert.equal((await sceneSend(gladys)).success, false);
  assert.equal((await gladys.fake.action('test_connection', {})).success, false);
  assert.equal(sendgrid.calls.length, 1, '10 e-mails, 1 request');
  assert.match(lastStatus(gladys)[1], /without a SendGrid error/);
  assert.equal(store.data.refused, null);
  assert.ok(store.data.pause);
  await clock.advance(61 * SECOND);
  sendgrid.answer = success;
  assert.equal((await sceneSend(gladys)).success, true);
  assert.equal(sendgrid.calls.length, 2);
});

test('a 401/403 pause: lifted by a new key or sender, kept with its cause across a restart; a 429 pause stays', async () => {
  const store = createMemoryStore();
  const clock = testClock({ start: START });
  const ctx = await makeApp({ store, clock });
  const { gladys, sendgrid } = ctx;
  await clock.advance(SECOND);
  sendgrid.answer = () => {
    throw err('sender', { status: 403, sent: false });
  };
  await sceneSend(gladys);
  assert.equal(store.data.pause.cause, 'sender');
  // The same settings saved again: still paused, with its cause.
  await gladys.fake.configUpdated({ ...CONFIG });
  assert.match((await sceneSend(gladys)).error, /not the sender address/);
  // Restarted: the cause comes back from /data.
  await ctx.app.stop();
  const again = await makeApp({ store, clock });
  await clock.advance(SECOND);
  assert.match(lastStatus(again.gladys)[1], /not the sender address.*before 10:01/);
  assert.match((await sceneSend(again.gladys)).error, /not the sender address/);
  assert.equal(again.sendgrid.calls.length, 0);
  // A new sender: the pause is lifted at once.
  await again.gladys.fake.configUpdated({ ...CONFIG, sender_email: 'other@example.com' });
  assert.match(lastStatus(again.gladys)[1], /^Ready/);
  assert.equal((await sceneSend(again.gladys)).success, true);
  assert.equal(again.store.data.pause, null);
  // A 401 without SendGrid's body, then a new key: lifted too.
  again.sendgrid.answer = () => {
    throw err('unauthorized', { status: 401, sent: false });
  };
  await sceneSend(again.gladys);
  again.sendgrid.answer = success;
  await again.gladys.fake.configUpdated({
    ...CONFIG,
    sender_email: 'other@example.com',
    api_key: API_KEY_2,
  });
  assert.equal((await sceneSend(again.gladys)).success, true);
  // A 429 pause is about SendGrid: a new key does not lift it.
  again.sendgrid.answer = () => {
    throw err('throttled', { status: 429, sent: false });
  };
  await sceneSend(again.gladys);
  again.sendgrid.answer = success;
  await again.gladys.fake.configUpdated({ ...CONFIG });
  assert.match((await sceneSend(again.gladys)).error, /slow down or failed/);
  assert.equal(again.sendgrid.calls.length, 4);
  await again.app.stop();
});

test('nothing leaves on start, on a reconnection or on a configuration saved', async () => {
  const { gladys, sendgrid, clock } = await makeApp();
  await clock.advance(HOUR);
  await gladys.fake.configUpdated({ ...CONFIG, daily_limit: 5 });
  await gladys.disconnect();
  await gladys.connect();
  await clock.advance(HOUR);
  assert.equal(sendgrid.calls.length, 0);
});

const FAIL_SAVE_LIMIT = { ...CONFIG, daily_limit: 5 };

test('/data unreadable: spare budget of 2 e-mails per 24 h, then data_unsafe; counted again once read', async () => {
  const store = createMemoryStore({ sends: [START - MINUTE] });
  store.unreadable = true;
  const { gladys, sendgrid, clock, app } = await makeApp({ config: FAIL_SAVE_LIMIT, store });
  await clock.advance(SECOND);
  assert.equal((await sceneSend(gladys)).success, true);
  assert.equal((await sceneSend(gladys)).success, true);
  const third = await sceneSend(gladys);
  assert.match(third.error, /\/data is unread, unreadable or cannot be written.*only 2 e-mails/);
  assert.equal(sendgrid.calls.length, 2);
  assert.equal(app.sends.length, 2, 'the refused one is not counted');
  assert.equal(store.saves, 0, 'never written before it is read');
  assert.match(lastStatus(gladys)[1], /only 2 e-mails per 24 hours leave until it works/);
  // Not even a whole day later, until /data is read: the rolling 24 hours go on.
  await clock.advance(DAY - HOUR);
  assert.equal((await sceneSend(gladys)).success, false);
  // Once read, the normal limit (5, one of /data, two sent, the old one is gone): sends again.
  store.unreadable = false;
  await clock.advance(10 * SECOND);
  assert.equal(app.storeReady, true);
  assert.equal((await sceneSend(gladys)).success, true);
  assert.equal(store.data.sends.length, 4, 'the one of /data, the two spare ones, this one');
  // The Test button counts nothing: it is never refused for it.
  assert.equal((await gladys.fake.action('test_connection', {})).success, true);
});

test('a failing save: spare budget, then data_unsafe; a restart on an unreadable /data starts again from the spare budget', async () => {
  const store = createMemoryStore();
  store.failSave = true;
  const ctx = await makeApp({ config: FAIL_SAVE_LIMIT, store });
  const { gladys, sendgrid, clock } = ctx;
  await clock.advance(SECOND);
  assert.equal((await sceneSend(gladys)).success, true);
  assert.equal((await sceneSend(gladys)).success, true);
  assert.match((await sceneSend(gladys)).error, /nothing was sent/);
  assert.equal(sendgrid.calls.length, 2);
  assert.equal(lastStatus(gladys)[0], false);
  assert.match(lastStatus(gladys)[1], /only 2 e-mails per 24 hours leave/);
  // The write works again: the next e-mail is counted and kept, the normal limit applies.
  store.failSave = false;
  assert.equal((await sceneSend(gladys)).success, true);
  assert.equal(store.data.sends.length, 3);
  assert.equal(lastStatus(gladys)[0], true);
  // With the limit at 2, an unreadable /data and a restart: the spare budget is not a way
  // round the limit within one run, and says so after the restart.
  await ctx.app.stop();
  const bad = createMemoryStore({ sends: [START, START] });
  bad.unreadable = true;
  const again = await makeApp({ config: { ...CONFIG, daily_limit: 2 }, store: bad });
  await again.clock.advance(SECOND);
  assert.equal((await sceneSend(again.gladys)).success, true);
  assert.equal((await sceneSend(again.gladys)).success, true);
  assert.equal((await sceneSend(again.gladys)).success, false);
  assert.equal(again.sendgrid.calls.length, 2);
});

test('/data slow right after a restart: the e-mails of the spare budget leave, the next is refused', async () => {
  const store = createMemoryStore({ sends: [START - MINUTE, START - 2 * MINUTE] });
  store.hang = true;
  const { gladys, sendgrid, clock, app } = await makeApp({
    config: { ...CONFIG, daily_limit: 3 },
    store,
  });
  const results = [];
  for (let i = 0; i < 3; i += 1) {
    const pending = sceneSend(gladys);
    await settle();
    await clock.advance(1500);
    results.push(await pending);
  }
  assert.equal(app.storeReady, false);
  assert.deepEqual(
    results.map((r) => r.success),
    [true, true, false],
  );
  assert.match(results[2].error, /only 2 e-mails per 24 hours/);
  assert.equal(sendgrid.calls.length, 2);
});

test('/data missing at the first start: the normal limit, no spare budget', async () => {
  const { gladys, sendgrid, clock } = await makeApp({ config: { ...CONFIG, daily_limit: 4 } });
  await clock.advance(SECOND);
  for (let i = 0; i < 4; i += 1) assert.equal((await sceneSend(gladys)).success, true);
  assert.match((await sceneSend(gladys)).error, /daily limit of 4 e-mails is reached/);
  assert.equal(sendgrid.calls.length, 4);
});

test('a 401/403 pause is lifted when the key or the sender changed while stopped, not otherwise', async () => {
  const store = createMemoryStore();
  const first = await makeApp({ store });
  await first.clock.advance(SECOND);
  first.sendgrid.answer = () => {
    throw err('denied', { status: 403, sent: false });
  };
  assert.equal((await sceneSend(first.gladys)).success, false);
  assert.ok(store.data.pause.print, 'the print of the settings is kept');
  assert.ok(!JSON.stringify(store.data).includes(API_KEY));
  await first.app.stop();
  // Same settings after the restart: still paused.
  const same = await makeApp({ store, clock: testClock({ start: START + SECOND }) });
  await same.clock.advance(SECOND);
  assert.match((await sceneSend(same.gladys)).error, /denied the sending/);
  assert.equal(same.sendgrid.calls.length, 0);
  await same.app.stop();
  // Another key: tried at once, the pause is gone from /data too.
  const other = await makeApp({
    store,
    config: { ...CONFIG, api_key: API_KEY_2 },
    clock: testClock({ start: START + 2 * SECOND }),
  });
  await other.clock.advance(SECOND);
  assert.equal((await sceneSend(other.gladys)).success, true);
  assert.equal(store.data.pause, null);
  await other.app.stop();
  // Another sender, same way.
  const paused = createMemoryStore();
  const p1 = await makeApp({ store: paused });
  await p1.clock.advance(SECOND);
  p1.sendgrid.answer = () => {
    throw err('sender', { status: 403, sent: false });
  };
  await sceneSend(p1.gladys);
  await p1.app.stop();
  const p2 = await makeApp({
    store: paused,
    config: { ...CONFIG, sender_email: 'other@example.com' },
    clock: testClock({ start: START + SECOND }),
  });
  await p2.clock.advance(SECOND);
  assert.equal((await sceneSend(p2.gladys)).success, true);
});

test('a late 401 or 403 of an old key does not pause the new one', async () => {
  const held = gate();
  const { gladys, sendgrid, clock } = await makeApp({ sendgrid: fakeSendGrid(held.answer) });
  await clock.advance(SECOND);
  const pending = sceneSend(gladys);
  await settle();
  await gladys.fake.configUpdated({ ...CONFIG, api_key: API_KEY_2 });
  held.fail(err('unauthorized', { status: 401, sent: false }));
  assert.equal((await pending).success, false);
  sendgrid.answer = success;
  assert.equal((await sceneSend(gladys)).success, true);
  assert.equal(sendgrid.calls[1].apiKey, API_KEY_2);
  assert.match(lastStatus(gladys)[1], /accepted the last e-mail/);
});

test('everything is read again after the save: a key changed during the write is not sent', async () => {
  const store = createMemoryStore();
  const { gladys, sendgrid, clock, app } = await makeApp({ store });
  await clock.advance(SECOND);
  let finish;
  store.save = () => new Promise((resolve) => (finish = resolve));
  const pending = sceneSend(gladys);
  await settle();
  await gladys.fake.configUpdated({ ...CONFIG, api_key: API_KEY_2 });
  finish();
  const ack = await pending;
  assert.match(ack.error, /changed/i);
  assert.equal(sendgrid.calls.length, 0);
  assert.equal(app.sends.length, 0, 'not counted');
});

test('an e-mail on its way is already in /data (counted and written before it leaves)', async () => {
  const held = gate();
  const store = createMemoryStore();
  const { gladys, clock } = await makeApp({ store, sendgrid: fakeSendGrid(held.answer) });
  await clock.advance(SECOND);
  const pending = sceneSend(gladys);
  await settle();
  assert.equal(held.waiting.length, 1);
  assert.equal(store.data.sends.length, 1);
  held.release();
  assert.equal((await pending).success, true);
});

test('a pause of an older /data (no print of the settings) is lifted by a key changed while running', async () => {
  const store = createMemoryStore({
    pause: { until: START + HOUR, step: 60_000, cause: 'denied' },
  });
  const { gladys, sendgrid, clock } = await makeApp({ store });
  await clock.advance(SECOND);
  assert.match((await sceneSend(gladys)).error, /denied the sending/);
  await gladys.fake.configUpdated({ ...CONFIG, api_key: API_KEY_2 });
  assert.equal((await sceneSend(gladys)).success, true);
  assert.equal(sendgrid.calls.length, 1);
});
