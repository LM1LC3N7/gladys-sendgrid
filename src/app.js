// -----------------------------------------------------------------------------
// E-mails from Gladys scenes through the SendGrid Mail Send API v3. E-mails
// leave on two paths only, both started by a person:
//   - the "Send an e-mail with SendGrid" scene action, to the recipients fixed
//     in the configuration (all of them, or the one the action names);
//   - the Test button, in sandbox mode: SendGrid checks the request and
//     delivers nothing.
//
// What protects the account and the bill:
//   - recipients and sender fixed by the administrator: a scene cannot write to
//     anyone else;
//   - a daily limit (20 by default, 1 to 500, one per recipient) over a sliding
//     24 hours, counted before an e-mail leaves and kept in /data (an e-mail
//     that may have left stays counted);
//   - never sent twice: no retry, whatever the answer (202 = accepted);
//   - at most 2 requests in flight, 10 waiting, the others refused;
//   - after a throttling (429), a server error (5xx) or a denial (a 401 without
//     SendGrid's error body, a 403): a pause (60 s doubled up to 1 h, a
//     Retry-After up to 6 h), kept in /data, on every path, Test included;
//   - a key refused by SendGrid (401): nothing more sent with it (two 8-bit
//     prints of a salted HMAC in /data) until it changes or the Test button
//     succeeds.
// Addresses appear masked in the logs ("j***@e***.com"); no key, subject or
// text is ever logged, kept in /data or put in the status.
// Time: the limit and the pauses on the monotonic clock; the wall clock only
// for /data (across a restart) and the times shown to the user.
// -----------------------------------------------------------------------------

import { createHash, createHmac, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { cut, maskEmail, oneLine, parseEmail, readConfig } from './config.js';
import {
  ACTIONS,
  CONFIG_RETRY_MAX_MS,
  CONFIG_RETRY_MIN_MS,
  CONFIG_WAIT_MS,
  DAY_MS,
  MAX_DAILY_LIMIT,
  MAX_IN_FLIGHT,
  MAX_SUBJECT,
  MAX_TEXT,
  MAX_WAITING,
  PAUSE_MAX_MS,
  PAUSE_MIN_MS,
  REQUEST_TIMEOUT_MS,
  RETRY_AFTER_MAX_MS,
  SAVE_BUDGET_MS,
  SCENE_ACTIONS,
  SCENE_DEADLINE_MS,
  SPARE_EMAILS,
  STORE_LOAD_BUDGET_MS,
  STORE_RETRY_MS,
  TEST_DEADLINE_MS,
} from './constants.js';
import { bilingual, both } from './i18n.js';
import { SendGridError } from './sendgrid.js';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
// The region is part of the credentials: a key refused on one host is tried on the other.
const credsOf = (cfg) => `${cfg.region}\n${cfg.apiKey}`;
/** 8 bits of an HMAC of the credentials; `label` gives a second, independent print. */
export const fp8 = (salt, cfg, label = 'a') =>
  createHmac('sha256', salt)
    .update(`${label}\n${credsOf(cfg)}`)
    .digest()[0];
/** The same print over the credentials AND the sender (what a 401/403 pause is about). */
const fpSettings = (salt, cfg, label) =>
  createHmac('sha256', salt)
    .update(`${label}\n${credsOf(cfg)}\n${cfg.senderEmail}`)
    .digest()[0];
// Answers that pause every path (Test included): slow down, server failing,
// and the denials that a new try would only repeat (a 401 without SendGrid's
// error body, a 403): never hammered, never kept as a refusal of the key.
const PAUSING = new Set(['throttled', 'unavailable', 'unauthorized', 'sender', 'denied']);
// Shown as the plain pause once it is set (their own text says the cause).
const PAUSE_ONLY = new Set(['throttled', 'unavailable']);
// Pauses due to the key or the sender: lifted when the user changes them.
const SETTINGS_PAUSE = new Set(['unauthorized', 'sender', 'denied']);
const isInt = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
// Less than this left before the deadline: not sent (it could not be confirmed).
const MIN_REQUEST_MS = 2_000;

/** An error whose message (English / French) the user sees; `key` is its i18n key. */
class SendError extends Error {
  constructor(key, vars = {}, cause) {
    super(bilingual(key, vars), cause ? { cause } : undefined);
    this.key = key;
  }
}

/** Bounded wait: resolves `fallback` after `ms` if `promise` is slower. */
function within(promise, ms, timers, fallback) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = timers.setTimeout(() => resolve(fallback), Math.max(0, ms));
    }),
  ]).finally(() => timers.clearTimeout(timer));
}

/** The body cleaned: control characters (but tab and line breaks) removed, at most 10,000 characters. */
export function cleanText(text) {
  return (
    // Cut on a character, never in the middle of a surrogate pair.
    cut(
      String(text ?? '')
        .replace(/\r\n?/g, '\n')
        // eslint-disable-next-line no-control-regex -- control characters are what it removes
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' '),
      MAX_TEXT,
    ).trim()
  );
}

/**
 * The recipients of a scene action: all the configured ones when `to` is
 * empty, else the configured one it names (any case); null when it names
 * an address that is not in the list.
 */
export function recipientsOf(cfg, to) {
  if (to !== undefined && to !== null && typeof to !== 'string') return null;
  const wanted = (to ?? '').trim();
  if (!wanted) return [...cfg.recipients];
  const email = parseEmail(wanted);
  if (!email) return null;
  const match = cfg.recipients.find((e) => e.toLowerCase() === email.toLowerCase());
  return match ? [match] : null;
}

export class SendGridApp {
  constructor({
    gladys,
    store,
    sendgrid,
    logger = console,
    now = () => performance.now(),
    wallNow = () => Date.now(),
    timers = { setTimeout, clearTimeout },
  }) {
    Object.assign(this, { gladys, store, sendgrid, logger, now, wallNow, timers });
    this.stopped = false;
    // Configuration.
    this.config = null; // readConfig() result once read
    this.configRead = false;
    this.configLoop = null;
    this.configTimer = null;
    this.configWaiters = [];
    // /data.
    this.storeReady = false;
    this.loading = null;
    this.storeTimer = null;
    this.firstLoad = null;
    this.sends = []; // monotonic times of the e-mails that left (or may have), last 24 h
    this.spare = []; // those counted while /data could not keep them (in memory only)
    this.pauseUntil = 0; // monotonic
    this.pauseStep = 0;
    this.pauseGen = 0; // bumped by every pause set
    this.pauseCause = null; // the kind that set the pause (kept in /data)
    this.pauseVars = {};
    this.pausePrint = null; // { salt, fp, fp2 }: the key and sender a 401/403 pause is about
    this.refused = null; // { salt, fp, fp2 } (persisted)
    this.refusedFull = null; // sha256 of the refused credentials, this process only
    this.succeeded = null; // the credentials of the last success, to drop a stale refusal
    // Requests.
    this.inFlight = 0;
    this.waiting = [];
    this.controllers = new Set();
    // Status.
    this.outcome = 'ready';
    this.outcomeVars = {};
    this.lastStatus = null;
    this.statusTimer = null;
    this.persisted = undefined; // last write to /data: true, false, or none yet
  }

  /** Handlers first, then /data, then the connection. */
  async start() {
    const { gladys } = this;
    gladys.onSceneAction(SCENE_ACTIONS.SEND, (fields) => this.sceneSend(fields));
    gladys.onAction(ACTIONS.TEST, async (fields) => this.test(fields));
    gladys.onConfigUpdated(async (raw) => this.applyConfig(raw));
    gladys.on('connected', () => this.onConnected());
    this.firstLoad = this.loadStore();
    await gladys.connect();
  }

  async stop() {
    this.stopped = true;
    for (const timer of [this.configTimer, this.storeTimer, this.statusTimer]) {
      this.timers.clearTimeout(timer);
    }
    for (const w of this.waiting.splice(0)) {
      this.timers.clearTimeout(w.timer);
      w.reject(new SendError('stopped'));
    }
    for (const c of this.controllers) c.abort();
    for (const w of this.configWaiters.splice(0)) w();
    await this.store.flush?.();
  }

  // --- Configuration -----------------------------------------------------------

  /** Every (re)connection: the configuration read again, the status published again. */
  onConnected() {
    this.lastStatus = null;
    this.refreshConfig(CONFIG_RETRY_MIN_MS);
    this.publishStatus();
  }

  /** getConfig() until it answers, 5 s doubled up to 60 s between tries, without end. */
  refreshConfig(delay) {
    if (this.configLoop || this.stopped) return;
    this.timers.clearTimeout(this.configTimer);
    this.configTimer = null;
    this.configLoop = (async () => {
      try {
        const raw = await this.gladys.getConfig();
        if (this.stopped) return;
        this.applyConfig(raw);
      } catch (err) {
        if (this.stopped) return;
        this.logger.warn(`getConfig failed (${err?.name ?? 'error'}); retry in ${delay / 1000} s`);
        this.publishStatus();
        this.configTimer = this.timers.setTimeout(() => {
          this.configTimer = null;
          this.refreshConfig(Math.min(delay * 2, CONFIG_RETRY_MAX_MS));
        }, delay);
      } finally {
        this.configLoop = null;
      }
    })();
  }

  applyConfig(raw) {
    const cfg = readConfig(raw);
    const before = this.config;
    // A refusal read from /data is tied to the first credentials it matches:
    // other credentials are then always tried, even when their prints collide.
    this.pinRefusal(before);
    this.pinRefusal(cfg);
    const sameKey = before?.ok && cfg.ok && credsOf(before) === credsOf(cfg);
    const sameSender = sameKey && before.senderEmail === cfg.senderEmail;
    this.config = cfg;
    this.configRead = true;
    // Key, region or sender changed: the last outcome no longer says anything.
    // The same values saved again keep it (no false reason, no temporary refusal).
    if (!sameSender) {
      this.outcome = 'ready';
      this.outcomeVars = {};
      // A pause set by a 401 or a 403 is about these settings: lifted with
      // them (a 429/5xx pause stays, it is about SendGrid).
      if (before) this.liftSettingsPause();
    }
    // A pause read from /data was set for the key and sender of its time: other
    // ones (changed while the integration was stopped) lift it.
    this.checkPausePrint();
    for (const w of this.configWaiters.splice(0)) w();
    this.publishStatus();
  }

  /** Lifts a pause set by a 401 or a 403 (a 429/5xx pause stays, it is about SendGrid). */
  liftSettingsPause() {
    if (!SETTINGS_PAUSE.has(this.pauseCause) || this.pausedFor() <= 0) return;
    this.pauseUntil = 0;
    this.pauseStep = 0;
    this.pauseCause = null;
    this.pauseVars = {};
    this.pausePrint = null;
    this.pauseGen += 1;
    this.save();
  }

  /** The pause of a 401/403 read from /data, lifted when the settings are no longer those it was set for. */
  checkPausePrint() {
    const print = this.pausePrint;
    const cfg = this.config;
    if (!print || !cfg?.ok || !SETTINGS_PAUSE.has(this.pauseCause)) return;
    if (
      fpSettings(print.salt, cfg, 'a') === print.fp &&
      fpSettings(print.salt, cfg, 'b') === print.fp2
    ) {
      return;
    }
    this.liftSettingsPause();
  }

  /** Waits (bounded by `budget`) for the configuration and the first read of /data. */
  async ready(budget = CONFIG_WAIT_MS) {
    const waits = [];
    if (!this.configRead) {
      if (!this.configLoop && !this.configTimer) this.refreshConfig(CONFIG_RETRY_MIN_MS);
      waits.push(
        within(new Promise((resolve) => this.configWaiters.push(resolve)), budget, this.timers),
      );
    }
    if (!this.storeReady && this.firstLoad) {
      waits.push(within(this.firstLoad, Math.min(budget, STORE_LOAD_BUDGET_MS), this.timers));
    }
    await Promise.all(waits);
    if (this.stopped) throw new SendError('stopped');
    const cfg = this.config;
    if (!cfg) throw new SendError('config_unread');
    if (!cfg.ok) throw new SendError(cfg.reason);
    return cfg;
  }

  // --- /data ------------------------------------------------------------------------

  /** One read at a time; an unreadable /data is read again every 10 s, never overwritten. */
  loadStore() {
    if (this.loading || this.storeReady || this.stopped) return this.loading;
    this.loading = (async () => {
      try {
        const data = await this.store.load();
        if (this.stopped) return;
        this.merge(data);
      } catch (err) {
        if (this.stopped) return;
        this.logger.warn(`/data unreadable (${err?.message ?? 'error'}); read again in 10 s`);
        this.storeTimer = this.timers.setTimeout(() => {
          this.storeTimer = null;
          this.loadStore();
        }, STORE_RETRY_MS);
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  /** What /data says, merged with what happened since the start (never lost). */
  merge(data) {
    const now = this.now();
    const wall = this.wallNow();
    // A list of sends that does not read: /data is unreadable (never a zero count).
    if (data?.sends !== undefined && !Array.isArray(data.sends)) {
      throw new Error('the list of sends does not read');
    }
    const sends = Array.isArray(data?.sends) ? data.sends.slice(-MAX_DAILY_LIMIT) : [];
    const restored = [];
    for (const at of sends) {
      // A future time (clock jumped back) or a value that is not a time counts as
      // now: the limit stays on the safe side for a day at most. Older than a day, gone.
      const ago = Number.isFinite(at) ? Math.max(0, wall - at) : 0;
      if (ago < DAY_MS) restored.push(now - ago);
    }
    this.sends = [...restored, ...this.sends].sort((a, b) => a - b).slice(-MAX_DAILY_LIMIT);
    const pause = data?.pause;
    if (pause && Number.isFinite(pause.until)) {
      const left = pause.until - wall;
      // A date further than the longest pause is invalid (clock jumped, foreign file).
      if (left > 0 && left <= RETRY_AFTER_MAX_MS) {
        if (now + left > this.pauseUntil) {
          this.pauseUntil = now + left;
          this.pauseCause = PAUSING.has(pause.cause) ? pause.cause : 'throttled';
          this.pauseVars = {};
          const print = pause.print;
          this.pausePrint =
            SETTINGS_PAUSE.has(this.pauseCause) &&
            typeof print?.salt === 'string' &&
            /^[0-9a-f]{32}$/.test(print.salt) &&
            isInt(print.fp, 0, 255) &&
            isInt(print.fp2, 0, 255)
              ? { salt: print.salt, fp: print.fp, fp2: print.fp2 }
              : null;
        }
        this.pauseGen += 1;
      }
      if (isInt(pause.step, PAUSE_MIN_MS, PAUSE_MAX_MS)) {
        this.pauseStep = Math.max(this.pauseStep, pause.step);
      }
    }
    const refused = data?.refused;
    if (
      !this.refused &&
      refused &&
      typeof refused.salt === 'string' &&
      /^[0-9a-f]{32}$/.test(refused.salt) &&
      isInt(refused.fp, 0, 255) &&
      isInt(refused.fp2, 0, 255)
    ) {
      const kept = { salt: refused.salt, fp: refused.fp, fp2: refused.fp2 };
      // Credentials that succeeded since the start lift a refusal read late.
      if (!(this.succeeded && this.printsMatch(kept, this.succeeded))) {
        this.refused = kept;
        this.pinRefusal(this.config);
      }
    }
    this.storeReady = true;
    this.checkPausePrint();
    this.save();
    this.publishStatus();
  }

  snapshot() {
    const now = this.now();
    const wall = this.wallNow();
    const left = this.pauseUntil - now;
    return {
      sends: this.recentSends().map((at) => Math.round(wall - (now - at))),
      pause:
        left > 0 || this.pauseStep
          ? {
              until: wall + Math.max(0, left),
              step: this.pauseStep,
              cause: this.pauseCause,
              ...(SETTINGS_PAUSE.has(this.pauseCause) && this.pausePrint
                ? { print: this.pausePrint }
                : {}),
            }
          : null,
      refused: this.refused ? { ...this.refused } : null,
    };
  }

  /** Resolves true once written, false when /data is not read or the write failed. */
  save() {
    if (!this.storeReady) return Promise.resolve(false);
    return this.store.save(this.snapshot()).then(
      () => {
        this.setPersisted(true);
        return true;
      },
      (err) => {
        this.logger.warn(`/data not saved (${err?.message ?? 'error'})`);
        this.setPersisted(false);
        return false;
      },
    );
  }

  setPersisted(value) {
    if (this.persisted === value) return;
    this.persisted = value;
    this.publishStatus();
  }

  // --- Guards -------------------------------------------------------------------------

  printsMatch(refused, cfg) {
    return (
      fp8(refused.salt, cfg, 'a') === refused.fp && fp8(refused.salt, cfg, 'b') === refused.fp2
    );
  }

  /** Ties a refusal read from /data to these credentials when their prints match. */
  pinRefusal(cfg) {
    if (this.refusedFull || !this.refused || !cfg?.ok) return;
    if (this.printsMatch(this.refused, cfg)) this.refusedFull = sha256(credsOf(cfg));
  }

  isRefused(cfg) {
    if (this.refusedFull) return this.refusedFull === sha256(credsOf(cfg));
    return Boolean(this.refused) && this.printsMatch(this.refused, cfg);
  }

  /** E-mails counted in the last 24 hours while /data could not keep them. */
  spareUsed() {
    const since = this.now() - DAY_MS;
    this.spare = this.spare.filter((at) => at > since);
    return this.spare.length;
  }

  pausedFor() {
    return Math.max(0, this.pauseUntil - this.now());
  }

  /** The e-mails of the last 24 hours (monotonic times), older ones dropped. */
  recentSends() {
    const since = this.now() - DAY_MS;
    this.sends = this.sends.filter((at) => at > since);
    return this.sends;
  }

  /** The text of the current pause: its own cause for a 401 or a 403, else "paused". */
  pauseReason(left) {
    const cause = this.pauseCause;
    const key = PAUSING.has(cause) && !PAUSE_ONLY.has(cause) ? cause : 'paused';
    return { key, vars: { ...this.pauseVars, time: this.clockTime(left) } };
  }

  /** A time of day (UTC) `left` ms from now; the date too when it is not today. */
  clockTime(left) {
    const wall = this.wallNow();
    const at = new Date(wall + left).toISOString();
    return at.slice(0, 10) === new Date(wall).toISOString().slice(0, 10)
      ? at.slice(11, 16)
      : `${at.slice(0, 10)} ${at.slice(11, 16)}`;
  }

  /** When `count` more e-mails fit in the limit again (ms from now). */
  freeIn(sends, limit, count) {
    const oldest = sends[sends.length - (limit - count) - 1];
    return oldest === undefined ? 0 : Math.max(0, oldest + DAY_MS - this.now());
  }

  /** Throws the reason nothing can be sent now (the order is the status order). */
  gate(cfg, { allowRefused = false, count = 0 } = {}) {
    if (!allowRefused && this.isRefused(cfg)) throw new SendError('refused');
    const left = this.pausedFor();
    if (left > 0) {
      const { key, vars } = this.pauseReason(left);
      throw new SendError(key, vars);
    }
    if (count === 0) return;
    if (count > cfg.dailyLimit) {
      throw new SendError('limit_too_low', { limit: cfg.dailyLimit, count });
    }
    const sends = this.recentSends();
    if (sends.length + count > cfg.dailyLimit) {
      throw new SendError('limit_reached', {
        limit: cfg.dailyLimit,
        time: this.clockTime(this.freeIn(sends, cfg.dailyLimit, count)),
      });
    }
  }

  // --- Queue ----------------------------------------------------------------------------

  acquire(deadline) {
    if (this.inFlight < MAX_IN_FLIGHT) {
      this.inFlight += 1;
      return Promise.resolve();
    }
    if (this.waiting.length >= MAX_WAITING) return Promise.reject(new SendError('busy'));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      waiter.timer = this.timers.setTimeout(
        () => {
          this.waiting = this.waiting.filter((w) => w !== waiter);
          reject(new SendError('busy'));
        },
        Math.max(0, deadline - MIN_REQUEST_MS - this.now()),
      );
      this.waiting.push(waiter);
    });
  }

  release() {
    const next = this.waiting.shift();
    if (next) {
      this.timers.clearTimeout(next.timer);
      next.resolve(); // the slot passes on
    } else {
      this.inFlight -= 1;
    }
  }

  // --- Sending ------------------------------------------------------------------------

  /** The scene action: one e-mail to the configured recipients; outputs the SendGrid message id. */
  async sceneSend(fields = {}) {
    const deadline = this.now() + SCENE_DEADLINE_MS;
    const cfg = await this.ready();
    const to = recipientsOf(cfg, fields?.to);
    if (!to) throw new SendError('recipient_not_listed');
    const text = cleanText(fields?.text);
    if (!text) throw new SendError('empty_text');
    const subject = oneLine(fields?.subject, MAX_SUBJECT) || cfg.subject;
    const { messageId } = await this.deliver(cfg, { to, subject, text, deadline, path: 'scene' });
    return { message_id: messageId };
  }

  /** The Test button: a sandbox send (nothing delivered), even with a refused key (never during a pause). */
  async test() {
    const deadline = this.now() + TEST_DEADLINE_MS;
    const cfg = await this.ready();
    const started = this.now();
    await this.deliver(cfg, {
      to: [cfg.recipients[0]],
      subject: bilingual('test_subject'),
      text: bilingual('test_text'),
      deadline,
      sandbox: true,
      path: 'test',
    });
    return both('test_ok', {
      sender: maskEmail(cfg.senderEmail),
      ms: Math.round(this.now() - started),
    });
  }

  /** Gate, queue, gate again, count, send. Never retried. */
  async deliver(startCfg, { to, subject, text, deadline, sandbox, path }) {
    const count = sandbox ? 0 : to.length;
    this.gate(startCfg, { allowRefused: sandbox, count });
    await this.acquire(deadline);
    const marks = [];
    try {
      if (this.stopped) throw new SendError('stopped');
      // Things may have changed while waiting: the configuration, a refusal, a pause, the limit.
      const cfg = this.recheck(startCfg, { to, sandbox, count });
      if (deadline - this.now() < MIN_REQUEST_MS) throw new SendError('busy');
      // Counted in memory before it leaves (the limit always holds while the
      // process runs), and written to /data first, 1 s at most. When /data is
      // not read, unreadable, too slow or the write fails, the count could not
      // survive a restart: only the spare budget may leave (counted in memory),
      // the next e-mail is refused (`data_unsafe`).
      if (count) {
        const mark = this.now();
        for (let i = 0; i < count; i += 1) marks.push(mark);
        this.sends.push(...marks);
        const saved = await within(this.save(), SAVE_BUDGET_MS, this.timers, false);
        if (!saved) this.setPersisted(false);
        // Everything read again, this e-mail set apart: it was counted for the
        // save only. Back in the count just after, with no wait in between.
        this.unmark(marks);
        try {
          this.recheck(startCfg, { to, sandbox, count });
          if (!saved && this.spareUsed() + count > SPARE_EMAILS) throw new SendError('data_unsafe');
        } catch (err) {
          marks.length = 0;
          this.save();
          throw err;
        }
        this.sends.push(...marks);
        if (!saved) this.spare.push(...marks);
      }
      if (this.stopped) {
        this.uncount(marks);
        throw new SendError('stopped');
      }
      const left = Math.min(REQUEST_TIMEOUT_MS, deadline - this.now());
      if (left < MIN_REQUEST_MS) {
        this.uncount(marks);
        throw new SendError('busy');
      }
      const body = this.buildBody(cfg, { to, subject, text, sandbox });
      // A pause set while this request was on its way is not lifted by its success.
      const pauseGen = this.pauseGen;
      let result;
      try {
        result = await this.post(cfg, body, left);
      } catch (err) {
        if (err instanceof SendGridError && err.sent === false) this.uncount(marks);
        this.failed(err, cfg, { to, path });
        throw new SendError(this.reasonOf(err), this.varsOf(err), err);
      }
      this.succeededWith(cfg, { to, path, sandbox, pauseGen, status: result.status });
      return result;
    } finally {
      this.release();
    }
  }

  /**
   * The configuration, the refusal, the pause and the limit as they are now
   * (they may have changed while waiting for a slot or for /data). Returns the
   * configuration to send with, or throws the reason nothing may leave.
   */
  recheck(startCfg, { to, sandbox, count }) {
    if (this.stopped) throw new SendError('stopped');
    const cfg = this.config;
    if (!cfg?.ok) throw new SendError(cfg?.reason ?? 'config_unread');
    if (credsOf(cfg) !== credsOf(startCfg) || cfg.senderEmail !== startCfg.senderEmail) {
      throw new SendError('config_changed');
    }
    // The recipients must still be listed (the list may have changed while waiting).
    const listed = new Set(cfg.recipients);
    if (!to.every((e) => listed.has(e))) throw new SendError('recipient_not_listed');
    this.gate(cfg, { allowRefused: sandbox, count });
    return cfg;
  }

  /** Takes these marks out of the count and of the spare budget, without saving. */
  unmark(marks) {
    for (const mark of marks) {
      for (const list of [this.sends, this.spare]) {
        const i = list.indexOf(mark);
        if (i >= 0) list.splice(i, 1);
      }
    }
  }

  uncount(marks) {
    if (!marks.length) return;
    this.unmark(marks);
    marks.length = 0;
    this.save();
  }

  /** One personalization per recipient: they never see each other. */
  buildBody(cfg, { to, subject, text, sandbox }) {
    const from = { email: cfg.senderEmail };
    if (cfg.senderName) from.name = cfg.senderName;
    const body = {
      personalizations: to.map((email) => ({ to: [{ email }] })),
      from,
      subject,
      content: [{ type: 'text/plain', value: text }],
      // Plain text alerts: no tracking link or pixel added by SendGrid.
      tracking_settings: {
        click_tracking: { enable: false, enable_text: false },
        open_tracking: { enable: false },
      },
    };
    if (sandbox) body.mail_settings = { sandbox_mode: { enable: true } };
    return body;
  }

  async post(cfg, body, left) {
    const controller = new AbortController();
    const timer = this.timers.setTimeout(() => controller.abort(), left);
    this.controllers.add(controller);
    try {
      return await this.sendgrid.send({
        apiKey: cfg.apiKey,
        region: cfg.region,
        body,
        signal: controller.signal,
      });
    } finally {
      this.timers.clearTimeout(timer);
      this.controllers.delete(controller);
    }
  }

  succeededWith(cfg, { to, path, sandbox, pauseGen, status }) {
    if (pauseGen === this.pauseGen) {
      this.pauseStep = 0;
      this.pauseUntil = 0;
    }
    this.refused = null;
    this.refusedFull = null;
    this.succeeded = { region: cfg.region, apiKey: cfg.apiKey };
    this.outcome = sandbox ? 'tested' : 'working';
    this.outcomeVars = {};
    const who = to.map(maskEmail).join(', ');
    this.logger.info(
      sandbox
        ? `sandbox test accepted (HTTP ${status}, ${who})`
        : `e-mail accepted by SendGrid (HTTP ${status}, ${path}, to ${who})`,
    );
    this.save();
    this.publishStatus();
  }

  failed(err, cfg, { to, path }) {
    const kind = err instanceof SendGridError ? err.kind : 'network';
    // A 401 or a 403 answering a request that left with a key or a sender that
    // is no longer the current one says nothing about the current ones: no
    // pause, no outcome (the status keeps speaking for the new settings).
    const now = this.config;
    const current = now?.ok && credsOf(now) === credsOf(cfg) && now.senderEmail === cfg.senderEmail;
    if (!current && SETTINGS_PAUSE.has(kind)) {
      this.logger.warn(
        `e-mail not confirmed (${path}, to ${to.map(maskEmail).join(', ')}): ${kind}, settings changed since`,
      );
      return;
    }
    if (kind === 'refused') {
      const salt = randomBytes(16).toString('hex');
      this.refused = { salt, fp: fp8(salt, cfg, 'a'), fp2: fp8(salt, cfg, 'b') };
      this.refusedFull = sha256(credsOf(cfg));
      this.succeeded = null;
    } else if (PAUSING.has(kind)) {
      this.pauseStep = this.pauseStep ? Math.min(this.pauseStep * 2, PAUSE_MAX_MS) : PAUSE_MIN_MS;
      const asked = Number.isFinite(err.retryAfterMs)
        ? Math.min(err.retryAfterMs, RETRY_AFTER_MAX_MS)
        : 0;
      this.pauseUntil = this.now() + Math.max(this.pauseStep, asked);
      this.pauseGen += 1;
      this.pauseCause = kind;
      this.pauseVars = this.varsOf(err);
      if (SETTINGS_PAUSE.has(kind)) {
        const salt = randomBytes(16).toString('hex');
        this.pausePrint = { salt, fp: fpSettings(salt, cfg, 'a'), fp2: fpSettings(salt, cfg, 'b') };
      } else {
        this.pausePrint = null;
      }
    }
    // A refused e-mail (400, 413) says nothing about the channel: the status keeps its outcome.
    if (kind !== 'invalid') {
      this.outcome = kind;
      this.outcomeVars = this.varsOf(err);
    }
    this.logger.warn(
      `e-mail not confirmed (${path}, to ${to.map(maskEmail).join(', ')}): ${kind}${err?.status ? ` HTTP ${err.status}` : ''}`,
    );
    this.save();
    this.publishStatus();
  }

  reasonOf(err) {
    const kind = err instanceof SendGridError ? err.kind : 'network';
    if (PAUSE_ONLY.has(kind)) return 'paused';
    if (kind === 'network' && err.sent === false) return 'network_not_sent';
    return kind;
  }

  varsOf(err) {
    const kind = err instanceof SendGridError ? err.kind : 'network';
    if (PAUSE_ONLY.has(kind)) return { time: this.clockTime(this.pausedFor()) };
    return {
      time: this.clockTime(this.pausedFor()),
      detail: err?.detail || 'HTTP 400',
      status: err?.status ?? '?',
    };
  }

  // --- Status -------------------------------------------------------------------------

  status() {
    if (!this.configRead) return { ok: false, key: 'config_unread' };
    const cfg = this.config;
    if (!cfg.ok) return { ok: false, key: cfg.reason };
    if (this.isRefused(cfg)) return { ok: false, key: 'refused' };
    const left = this.pausedFor();
    if (left > 0) {
      // A 401 or a 403 behind the pause: its own text, with the end of the pause.
      return { ok: false, ...this.pauseReason(left), until: left };
    }
    const sends = this.recentSends();
    if (sends.length >= cfg.dailyLimit) {
      const until = this.freeIn(sends, cfg.dailyLimit, 1);
      return {
        ok: false,
        key: 'limit_reached',
        vars: { limit: cfg.dailyLimit, time: this.clockTime(until) },
        until,
      };
    }
    // /data not read, read-only or slow: the count is not saved (the limit,
    // the pause and a refusal kept there may also be unknown).
    const good = ['working', 'tested', 'ready'];
    if (!this.storeReady || this.persisted === false) {
      // Only the spare budget leaves; once used, nothing does.
      if (this.spareUsed() >= SPARE_EMAILS) return { ok: false, key: 'data_unsafe' };
      if (good.includes(this.outcome)) return { ok: true, key: 'not_persisted' };
    }
    if (this.outcome === 'working') {
      return { ok: true, key: 'working', vars: { count: sends.length, limit: cfg.dailyLimit } };
    }
    if (this.outcome === 'tested') return { ok: true, key: 'tested' };
    // A refusal lifted by a new key, a pause over: nothing known against the next e-mail.
    if (this.outcome === 'ready' || this.outcome === 'refused' || PAUSING.has(this.outcome)) {
      return { ok: true, key: 'ready', vars: { count: cfg.recipients.length } };
    }
    return { ok: false, key: this.outcome, vars: this.outcomeVars };
  }

  /** A pause or a full day ends by itself: the status is published again then. */
  scheduleStatus(until) {
    this.timers.clearTimeout(this.statusTimer);
    this.statusTimer = null;
    if (!(until > 0)) return;
    this.statusTimer = this.timers.setTimeout(() => {
      this.statusTimer = null;
      this.publishStatus();
    }, until + 1000);
  }

  /** One setConnectionStatus per change of state. */
  publishStatus() {
    if (this.stopped) return;
    const { ok, key, vars = {}, until } = this.status();
    this.scheduleStatus(until);
    const message = both(key, vars);
    const id = JSON.stringify([ok, message]);
    if (id === this.lastStatus) return;
    this.lastStatus = id;
    Promise.resolve()
      .then(() => this.gladys.setConnectionStatus(ok, message))
      .catch((err) => {
        if (this.lastStatus === id) this.lastStatus = null;
        this.logger.warn(`setConnectionStatus failed (${err?.name ?? 'error'})`);
      });
  }
}
