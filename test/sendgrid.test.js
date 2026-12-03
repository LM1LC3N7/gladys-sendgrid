// -----------------------------------------------------------------------------
// The SendGrid client against a real local HTTP server (127.0.0.1): the
// request it writes, and how each answer of the Mail Send documentation is
// read. Never the network.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { API_URLS } from '../src/constants.js';
import { createSendGrid, errorsOf, retryAfterMs } from '../src/sendgrid.js';

// Made-up key of the SendGrid format: never a real one.
const API_KEY = [
  'SG',
  'abcdefghijklmnopqrstuv',
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq',
].join('.');
const BODY = {
  personalizations: [{ to: [{ email: 'b@example.com' }] }],
  from: { email: 'a@example.com' },
  subject: 'x',
  content: [{ type: 'text/plain', value: 'y' }],
};

/** A local server: `handler(req, res, body)`; `requests` keeps what came in. */
async function server(t, handler) {
  const requests = [];
  const srv = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      handler(req, res, body);
    });
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    srv.closeAllConnections();
    return new Promise((resolve) => srv.close(resolve));
  });
  const url = `http://127.0.0.1:${srv.address().port}/v3/mail/send`;
  return { url, requests, srv };
}

const reply =
  (status, body = '', headers = {}) =>
  (req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };

const errors = (...list) => ({ errors: list });

async function send(t, handler, { timeout = 5000, region = 'global' } = {}) {
  const srv = await server(t, handler);
  const asked = [];
  const client = createSendGrid({
    userAgent: 'gladys-sendgrid/test',
    urlOf: (r) => (asked.push(r), srv.url),
  });
  try {
    const result = await client.send({
      apiKey: API_KEY,
      region,
      body: BODY,
      signal: AbortSignal.timeout(timeout),
    });
    return { result, srv, asked };
  } catch (error) {
    return { error, srv, asked };
  }
}

test('the hosts: global and EU, https only, nothing else', () => {
  assert.deepEqual(API_URLS, {
    global: 'https://api.sendgrid.com/v3/mail/send',
    eu: 'https://api.eu.sendgrid.com/v3/mail/send',
  });
});

test('the request: POST JSON, Bearer key, User-Agent; 202 Accepted with its message id', async (t) => {
  const { result, srv, asked } = await send(t, reply(202, '', { 'X-Message-Id': 'Abc_12-x.Y' }), {
    region: 'eu',
  });
  assert.deepEqual(result, { messageId: 'Abc_12-x.Y', status: 202 });
  assert.deepEqual(asked, ['eu']);
  const [req] = srv.requests;
  assert.equal(req.method, 'POST');
  assert.equal(req.url, '/v3/mail/send');
  assert.equal(req.headers.authorization, `Bearer ${API_KEY}`);
  assert.equal(req.headers['content-type'], 'application/json');
  assert.equal(req.headers.accept, 'application/json');
  assert.equal(req.headers['user-agent'], 'gladys-sendgrid/test');
  assert.deepEqual(JSON.parse(req.body), BODY);
});

test('a sandbox 200 is accepted; a missing or odd message id is empty; a 2xx body is not read', async (t) => {
  const sandbox = await send(t, reply(200, ''));
  assert.deepEqual(sandbox.result, { messageId: '', status: 200 });
  const odd = await send(t, reply(202, '', { 'X-Message-Id': '<script>' }));
  assert.deepEqual(odd.result, { messageId: '', status: 202 });
  // A huge body after a 202: accepted all the same (the status line says it).
  const big = await send(t, reply(202, 'z'.repeat(200_000), { 'X-Message-Id': 'id1' }));
  assert.deepEqual(big.result, { messageId: 'id1', status: 202 });
});

test('401: a refusal of the key only when the answer is SendGrid’s', async (t) => {
  for (const [body, kind] of [
    [errors({ field: null, message: 'The provided authorization grant is invalid' }), 'refused'],
    [errors({ message: 'authorization required' }), 'refused'],
    ['', 'unauthorized'],
    [{ errors: [] }, 'unauthorized'],
    [{ message: 'nope' }, 'unauthorized'],
    ['<html>Proxy authentication</html>', 'unauthorized'],
    ['{"errors":[{"message":"x', 'unauthorized'],
  ]) {
    const { error } = await send(t, reply(401, body));
    assert.equal(error.kind, kind, JSON.stringify(body));
    assert.equal(error.sent, false);
  }
  // Too large to read: not SendGrid's (no refusal kept).
  const big = await send(t, reply(401, `{"errors":[{"message":"${'x'.repeat(70_000)}"}]}`));
  assert.equal(big.error.kind, 'unauthorized');
});

test('403, 400, 413: the sender, a denial, a refused e-mail; nothing sent; no text kept', async (t) => {
  for (const [status, body, kind, detail] of [
    [
      403,
      errors({ message: 'The from address does not match a verified Sender Identity.' }),
      'sender',
      '',
    ],
    [403, errors({ message: 'access forbidden' }), 'denied', ''],
    [403, '', 'denied', ''],
    [
      400,
      errors(
        { field: 'personalizations.0.to.0.email', message: 'Does not contain a valid address: x@' },
        { field: 'from.email', message: 'bad' },
      ),
      'invalid',
      'HTTP 400: personalizations.0.to.0.email, from.email',
    ],
    [400, errors({ field: 'a b <c>', message: 'x' }), 'invalid', 'HTTP 400'],
    [413, '', 'invalid', 'HTTP 413'],
  ]) {
    const { error } = await send(t, reply(status, body));
    assert.equal(error.kind, kind);
    assert.equal(error.sent, false);
    if (detail) assert.equal(error.detail, detail);
    assert.doesNotMatch(error.message + error.detail, /valid address|Sender Identity|x@/);
  }
});

test('429 and 5xx: Retry-After, X-RateLimit-Reset, against the Date of the answer', async (t) => {
  const a = await send(t, reply(429, '', { 'Retry-After': '120' }));
  assert.equal(a.error.kind, 'throttled');
  assert.equal(a.error.sent, false);
  assert.equal(a.error.retryAfterMs, 120_000);
  const date = 'Sat, 14 Nov 2026 10:00:00 GMT';
  const reset = String(Date.parse(date) / 1000 + 90);
  const b = await send(t, reply(429, '', { 'X-RateLimit-Reset': reset, Date: date }));
  assert.equal(b.error.retryAfterMs, 90_000);
  const c = await send(
    t,
    reply(503, '', { 'Retry-After': 'Sat, 14 Nov 2026 10:05:00 GMT', Date: date }),
  );
  assert.equal(c.error.kind, 'unavailable');
  assert.equal(c.error.sent, 'maybe');
  assert.equal(c.error.retryAfterMs, 300_000);
  const h = (o) => new Headers(o);
  assert.equal(retryAfterMs(h({ 'retry-after': 'Sat, 14 Nov 2026 10:05:00 GMT' })), undefined);
  assert.equal(retryAfterMs(h({ 'x-ratelimit-reset': reset })), undefined);
  assert.equal(retryAfterMs(h({ 'retry-after': 'soon', date })), undefined);
  assert.equal(retryAfterMs(h({})), undefined);
  assert.equal(retryAfterMs(undefined), undefined);
});

test('any 4xx that is not a documented refusal may have left: counted, never sent again', async (t) => {
  for (const status of [404, 408, 409, 418, 422, 425, 499]) {
    const { error } = await send(t, reply(status, ''));
    assert.equal(error.kind, 'unexpected', String(status));
    assert.equal(error.sent, 'maybe', String(status));
  }
  for (const status of [400, 401, 403, 413]) {
    const { error } = await send(t, reply(status, ''));
    assert.equal(error.sent, false, String(status));
  }
});

test('a redirect is not followed (the key would go with it)', async (t) => {
  const { error, srv } = await send(
    t,
    reply(302, '', { Location: 'http://127.0.0.1:1/elsewhere' }),
  );
  assert.equal(error.kind, 'unexpected');
  assert.equal(error.status, 302);
  assert.equal(srv.requests.length, 1);
});

test('no answer: a timeout, it may have left; a refused connection: nothing left', async (t) => {
  const { error } = await send(t, () => {}, { timeout: 300 });
  assert.equal(error.kind, 'timeout');
  assert.equal(error.sent, 'maybe');
  const closed = await server(t, () => {});
  const url = closed.url;
  closed.srv.closeAllConnections();
  await new Promise((resolve) => closed.srv.close(resolve));
  const client = createSendGrid({ userAgent: 'x', urlOf: () => url });
  const refused = await client
    .send({ apiKey: API_KEY, region: 'global', body: BODY, signal: AbortSignal.timeout(3000) })
    .catch((e) => e);
  assert.equal(refused.kind, 'network');
  assert.equal(refused.sent, false);
  assert.equal(refused.detail, 'ECONNREFUSED');
  // An unknown region: nothing leaves.
  const none = await createSendGrid({ userAgent: 'x' })
    .send({ apiKey: API_KEY, region: 'mars', body: BODY })
    .catch((e) => e);
  assert.equal(none.kind, 'unexpected');
  assert.equal(none.sent, false);
});

test('errors: SendGrid’s list only, bounded', () => {
  assert.equal(errorsOf(''), null);
  assert.equal(errorsOf('[]'), null);
  assert.equal(errorsOf('{"errors":[{"field":"x"}]}'), null);
  const many = JSON.stringify({ errors: Array.from({ length: 50 }, () => ({ message: 'm' })) });
  assert.equal(errorsOf(many).length, 10);
});

test('a 429 or 5xx whose body is too large or cut is still a 429 or 5xx', async (t) => {
  const big429 = await send(t, reply(429, 'z'.repeat(70_000), { 'Retry-After': '90' }));
  assert.equal(big429.error.kind, 'throttled');
  assert.equal(big429.error.retryAfterMs, 90_000);
  const big503 = await send(t, reply(503, 'z'.repeat(70_000)));
  assert.equal(big503.error.kind, 'unavailable');
  const cut = await send(t, (req, res) => {
    res.writeHead(503, { 'Content-Type': 'application/json', 'Content-Length': '500' });
    res.write('{"error');
    setTimeout(() => res.destroy(), 20);
  });
  assert.equal(cut.error.kind, 'unavailable');
});

test('a connection reset after the request was written: it may have left', async (t) => {
  const { error, srv } = await send(t, (req) => req.socket.destroy());
  assert.equal(srv.requests.length, 1);
  assert.equal(error.kind, 'network');
  assert.equal(error.sent, 'maybe');
});
