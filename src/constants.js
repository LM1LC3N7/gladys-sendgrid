// -----------------------------------------------------------------------------
// Fixed values: the SendGrid endpoints and the limits the integration holds
// itself to (sizes, delays, the daily limit range, the recipients).
// -----------------------------------------------------------------------------

/**
 * Mail Send v3 (https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send):
 * the global host, or the EU host for an account (or subuser) created in the
 * EU data region (https://www.twilio.com/docs/sendgrid/for-developers/sending-email/regional-data-residency).
 */
export const API_URLS = {
  global: 'https://api.sendgrid.com/v3/mail/send',
  eu: 'https://api.eu.sendgrid.com/v3/mail/send',
};
export const DEFAULT_REGION = 'global';

export const ACTIONS = { TEST: 'test_connection' };
export const SCENE_ACTIONS = { SEND: 'send_email' };

// The daily limit of e-mails (one per recipient), a sliding 24 hours.
export const DEFAULT_DAILY_LIMIT = 20;
export const MIN_DAILY_LIMIT = 1;
export const MAX_DAILY_LIMIT = 500;
export const DAY_MS = 24 * 60 * 60 * 1000;

// The recipients fixed in the configuration.
export const MAX_RECIPIENTS = 10;

// Sizes.
export const MAX_TEXT = 10_000; // characters of the body
export const MAX_SUBJECT = 200; // characters of the subject
export const MAX_NAME = 100; // characters of the sender name
export const MAX_EMAIL = 254; // characters of an address (RFC 5321)
export const MAX_KEY = 200; // characters of an API key (69 today)
export const MAX_RESPONSE_BYTES = 64 * 1024;

// Delays.
export const SCENE_DEADLINE_MS = 25_000; // the scene action declares 30 s
export const TEST_DEADLINE_MS = 25_000; // the Test button declares 30 s
export const REQUEST_TIMEOUT_MS = 20_000; // one HTTP request, at most
export const CONFIG_WAIT_MS = 3_000;
export const CONFIG_RETRY_MIN_MS = 5_000;
export const CONFIG_RETRY_MAX_MS = 60_000;
export const STORE_LOAD_BUDGET_MS = 1_000;
export const STORE_RETRY_MS = 10_000;
export const SAVE_BUDGET_MS = 1_000;
// While /data is unread, unreadable, too slow or a save fails, the count cannot
// survive a restart: only this many e-mails (one per recipient) may leave per
// rolling 24 hours, counted in memory; the next one is refused (`data_unsafe`).
export const SPARE_EMAILS = 2;

// Pauses after a throttling (429), a server error (5xx) or a denial (401/403).
export const PAUSE_MIN_MS = 60_000;
export const PAUSE_MAX_MS = 60 * 60 * 1000;
export const RETRY_AFTER_MAX_MS = 6 * 60 * 60 * 1000;

// Requests at once, and waiting for a slot.
export const MAX_IN_FLIGHT = 2;
export const MAX_WAITING = 10;
