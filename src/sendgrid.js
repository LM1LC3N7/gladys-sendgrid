// -----------------------------------------------------------------------------
// The SendGrid Mail Send v3 client: one POST, its answer read within 64 KB and
// classified. Never retried here: an e-mail that may have left is never sent
// twice (the caller decides nothing more is sent).
//
// Answers (https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send
// and https://www.twilio.com/docs/sendgrid/api-reference/how-to-use-the-sendgrid-v3-api/responses):
//   202 Accepted  queued for delivery (X-Message-Id header); 200 in sandbox mode
//   401 with SendGrid's own `errors` body  the API key is refused
//   403  the key lacks the "Mail Send" access, or the sender is not verified
//   400 / 413  the message was refused: nothing sent
//   429 / 5xx  slow down / SendGrid failing: the caller pauses
// A 401 without SendGrid's error body (empty, a proxy page, a cut answer) is
// not a refusal of the key. The bodies are read for classification only: their
// texts are never logged nor shown (they may quote an address).
// -----------------------------------------------------------------------------

import { API_URLS, MAX_RESPONSE_BYTES } from './constants.js';

/** Connection errors that prove nothing reached SendGrid. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH']);
// The texts of a 403 about the sender (Sender Identity), as documented.
const SENDER_TEXT = /sender identity|from address/i;
const FIELD = /^[A-Za-z0-9_.[\]]{1,64}$/;

export class SendGridError extends Error {
  /**
   * @param {string} kind refused | sender | denied | invalid | throttled | unavailable |
   *   unexpected | unauthorized | timeout | network
   * @param {object} info sent: false (nothing left), true or 'maybe'
   */
  constructor(kind, { status, sent = 'maybe', retryAfterMs, detail = '' } = {}) {
    super(`SendGrid: ${kind}${status ? ` (HTTP ${status})` : ''}`);
    this.name = 'SendGridError';
    Object.assign(this, { kind, status, sent, retryAfterMs, detail });
  }
}

/**
 * The wait asked by a 429: Retry-After (seconds, or an HTTP date), else
 * X-RateLimit-Reset (a Unix time); a date is compared to the Date of the answer.
 */
export function retryAfterMs(headers) {
  const get = (name) => {
    const v = headers?.get?.(name);
    return typeof v === 'string' ? v.trim() : '';
  };
  const retry = get('retry-after');
  if (/^\d{1,9}$/.test(retry)) return Number(retry) * 1000;
  const at = Date.parse(get('date'));
  // Without a readable Date, the server time is unknown: no deadline from it.
  if (!Number.isFinite(at)) return undefined;
  const until = Date.parse(retry);
  if (Number.isFinite(until)) return Math.max(0, until - at);
  const reset = get('x-ratelimit-reset');
  if (/^\d{9,11}$/.test(reset)) return Math.max(0, Number(reset) * 1000 - at);
  return undefined;
}

/** The body, at most `max` bytes; null beyond (the rest is never read). */
async function readBounded(response, max) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** SendGrid's error list (`{ errors: [{ message, field }] }`), or null when it is not one. */
export function errorsOf(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const errors = data && typeof data === 'object' ? data.errors : undefined;
  if (!Array.isArray(errors) || errors.length === 0) return null;
  const list = errors
    .slice(0, 10)
    .filter((e) => e && typeof e === 'object' && typeof e.message === 'string');
  return list.length ? list : null;
}

/** The fields named by a 400 (never their values), at most 3. */
function fieldsOf(errors) {
  const names = [];
  for (const e of errors ?? []) {
    if (typeof e.field === 'string' && FIELD.test(e.field) && !names.includes(e.field)) {
      names.push(e.field);
    }
  }
  return names.slice(0, 3).join(', ');
}

/** The id SendGrid gives the accepted message (X-Message-Id), or ''. */
function messageIdOf(headers) {
  const id = headers?.get?.('x-message-id');
  return typeof id === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(id) ? id : '';
}

/** Classifies an answer (`text` null: too large to read) or throws the matching SendGridError. */
export function classify(status, text, headers = new Headers()) {
  if (status >= 200 && status < 300) return { messageId: messageIdOf(headers), status };
  if (status === 429) {
    throw new SendGridError('throttled', {
      status,
      sent: false,
      retryAfterMs: retryAfterMs(headers),
    });
  }
  if (status >= 500) {
    throw new SendGridError('unavailable', {
      status,
      sent: 'maybe',
      retryAfterMs: retryAfterMs(headers),
    });
  }
  const errors = typeof text === 'string' ? errorsOf(text) : null;
  if (status === 401) {
    // Only SendGrid's own error body is a refusal of the key; an empty body,
    // an HTML page (a proxy) or a cut JSON are not: nothing is kept.
    throw new SendGridError(errors ? 'refused' : 'unauthorized', { status, sent: false });
  }
  if (status === 403) {
    const sender = (errors ?? []).some((e) => SENDER_TEXT.test(e.message));
    throw new SendGridError(sender ? 'sender' : 'denied', { status, sent: false });
  }
  if (status === 400 || status === 413) {
    const fields = fieldsOf(errors);
    throw new SendGridError('invalid', {
      status,
      sent: false,
      detail: fields ? `HTTP ${status}: ${fields}` : `HTTP ${status}`,
    });
  }
  // A redirect (never followed: the key would go with it) or any other 4xx
  // (404, 408, 409, 418, a relay's 499...): none is documented as a refusal
  // of this request, so the e-mail may have left (counted, never sent again).
  throw new SendGridError('unexpected', { status, sent: 'maybe' });
}

/**
 * @param {object} options
 * @param {string} options.userAgent
 * @param {(region: string) => string} [options.urlOf] the Mail Send endpoint of a region
 *   (a local server in the tests)
 * @param {typeof fetch} [options.fetch]
 */
export function createSendGrid({
  userAgent,
  urlOf = (region) => API_URLS[region],
  fetch = globalThis.fetch,
} = {}) {
  return {
    /**
     * POST the payload; resolves `{ messageId, status }`, or throws a SendGridError.
     * @param {{ apiKey: string, region: string, body: object, signal: AbortSignal }} request
     */
    async send({ apiKey, region, body, signal }) {
      const target = urlOf(region);
      if (!target) throw new SendGridError('unexpected', { sent: false });
      let response;
      try {
        response = await fetch(target, {
          method: 'POST',
          redirect: 'manual',
          signal,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent': userAgent,
          },
          body: JSON.stringify(body),
        });
      } catch (err) {
        if (signal?.aborted) throw new SendGridError('timeout', { sent: 'maybe' });
        const errCode = err?.cause?.code ?? err?.code;
        throw new SendGridError('network', {
          sent: NOT_SENT.has(errCode) ? false : 'maybe',
          detail: typeof errCode === 'string' && /^[A-Z_]{2,32}$/.test(errCode) ? errCode : '',
        });
      }
      // Accepted: known from the status line, the body is not needed.
      if (response.status >= 200 && response.status < 300) {
        response.body?.cancel().catch(() => {});
        return classify(response.status, '', response.headers);
      }
      let text;
      try {
        text = await readBounded(response, MAX_RESPONSE_BYTES);
      } catch {
        // Cut while reading: the status line still says what happened.
        text = null;
      }
      return classify(response.status, text, response.headers);
    },
  };
}
