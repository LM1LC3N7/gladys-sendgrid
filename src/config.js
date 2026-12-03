// -----------------------------------------------------------------------------
// Configuration: the values of the `config_schema`, checked. `readConfig`
// never throws: it returns `{ ok: true, ... }` or `{ ok: false, reason }`, the
// reason being an i18n key (an invalid value is never shown back).
// Also the address checks and the masking used by the logs.
// -----------------------------------------------------------------------------

import {
  API_URLS,
  DEFAULT_DAILY_LIMIT,
  DEFAULT_REGION,
  MAX_DAILY_LIMIT,
  MAX_EMAIL,
  MAX_KEY,
  MAX_NAME,
  MAX_RECIPIENTS,
  MAX_SUBJECT,
  MIN_DAILY_LIMIT,
} from './constants.js';

export const DEFAULTS = {
  region: DEFAULT_REGION,
  sender_name: 'Gladys',
  default_subject: 'Gladys',
  daily_limit: DEFAULT_DAILY_LIMIT,
};

// A SendGrid API key: "SG.", an id, a dot, the secret part (69 characters
// today), letters, digits, "-" and "_" only (no space, no line break: it goes
// into an HTTP header).
const KEY = /^SG\.[A-Za-z0-9_-]{10,64}\.[A-Za-z0-9_-]{10,128}$/;

// An address: a local part without space, control, quote or bracket, and a
// domain of letters, digits and hyphens with at least one dot (no IP literal).
const EMAIL =
  // eslint-disable-next-line no-control-regex -- control characters are what it refuses
  /^[^\s@<>()",;:\\[\]\u0000-\u001f\u007f]{1,64}@(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

const text = (value) => (typeof value === 'string' ? value.trim() : '');

/** The address, trimmed, or null when it is not one. */
export function parseEmail(value) {
  const v = text(value);
  if (!v || v.length > MAX_EMAIL || !EMAIL.test(v)) return null;
  // The last label is a top-level domain: letters only.
  if (!/\.[A-Za-z]{2,63}$/.test(v)) return null;
  return v;
}

/** An address as the logs show it: never complete ("j***@e***.com"). */
export function maskEmail(value) {
  const v = typeof value === 'string' ? value : '';
  const at = v.lastIndexOf('@');
  if (at < 1) return '***';
  const domain = v.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const tld = dot > 0 ? domain.slice(dot) : '';
  return `${v[0]}***@${domain[0] ?? ''}***${tld}`;
}

/** One line: controls and line breaks become spaces, at most `max` characters. */
export function oneLine(value, max) {
  return cut(
    String(value ?? '')
      // eslint-disable-next-line no-control-regex -- control characters are what it removes
      .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    max,
  ).trim();
}

/** At most `max` UTF-16 units, never ending in half of a surrogate pair. */
export function cut(text, max) {
  const out = text.slice(0, max);
  const last = out.charCodeAt(out.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? out.slice(0, -1) : out;
}

/**
 * The recipients fixed by the administrator: addresses separated by commas,
 * semicolons, spaces or line breaks; duplicates (any case) dropped.
 * Returns the list, or the i18n key of the reason it is refused.
 */
export function parseRecipients(value) {
  const parts = text(value)
    .split(/[\s,;]+/)
    .filter(Boolean);
  if (parts.length === 0) return { reason: 'recipients_missing' };
  const list = [];
  for (const part of parts) {
    const email = parseEmail(part);
    if (!email) return { reason: 'recipients_invalid' };
    if (!list.some((e) => e.toLowerCase() === email.toLowerCase())) list.push(email);
  }
  if (list.length > MAX_RECIPIENTS) return { reason: 'recipients_too_many' };
  return { list };
}

/**
 * @param {Record<string, unknown>} raw the values from Gladys
 */
export function readConfig(raw = {}) {
  const config = raw && typeof raw === 'object' ? raw : {};
  const apiKey = text(config.api_key);
  if (!apiKey) {
    const anything = text(config.sender_email) || text(config.recipients);
    return { ok: false, reason: anything ? 'api_key_missing' : 'not_configured' };
  }
  if (apiKey.length > MAX_KEY || !KEY.test(apiKey)) return { ok: false, reason: 'api_key_invalid' };

  const rawRegion = config.region === undefined || config.region === null ? '' : config.region;
  const region = text(rawRegion) || DEFAULTS.region;
  if (!Object.hasOwn(API_URLS, region)) return { ok: false, reason: 'region_invalid' };

  if (!text(config.sender_email)) return { ok: false, reason: 'sender_missing' };
  const senderEmail = parseEmail(config.sender_email);
  if (!senderEmail) return { ok: false, reason: 'sender_invalid' };

  const recipients = parseRecipients(config.recipients);
  if (!recipients.list) return { ok: false, reason: recipients.reason };

  const senderName =
    config.sender_name === undefined || config.sender_name === null
      ? DEFAULTS.sender_name
      : oneLine(config.sender_name, MAX_NAME);
  const subject = oneLine(config.default_subject, MAX_SUBJECT) || DEFAULTS.default_subject;

  let limit = DEFAULTS.daily_limit;
  const rawLimit = config.daily_limit;
  if (rawLimit !== undefined && rawLimit !== null && rawLimit !== '') {
    // Strict: '' or a decimal is not a number of e-mails.
    const n = typeof rawLimit === 'number' ? rawLimit : Number(text(rawLimit));
    if (
      !Number.isInteger(n) ||
      (typeof rawLimit === 'string' && !/^\d+$/.test(text(rawLimit))) ||
      n < MIN_DAILY_LIMIT ||
      n > MAX_DAILY_LIMIT
    ) {
      return { ok: false, reason: 'limit_invalid' };
    }
    limit = n;
  }

  return {
    ok: true,
    apiKey,
    region,
    senderEmail,
    senderName,
    recipients: recipients.list,
    subject,
    dailyLimit: limit,
  };
}
