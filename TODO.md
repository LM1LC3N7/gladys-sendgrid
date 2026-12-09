# TODO

## Before announcing

- [ ] Test on a real Gladys 5.1+ with a real SendGrid account: the Test
      button (sandbox), the "Send an e-mail with SendGrid" scene action to
      one and to all recipients and its `message_id` output, a sender not
      verified, a wrong key, a key without "Mail Send", the EU region.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Add the `gladys-assistant-integration` topic to publish in the store
      (after the first release: the store validator needs the GHCR image).
- [ ] Store fields left out of the manifest on purpose (Louis' rule):
      keywords `SendGrid`, `Twilio`, `e-mail`, `email`, `notification`,
      `courriel`; no `countries` (SendGrid sends worldwide).

## To confirm on a real account (built without one)

- [ ] Sandbox mode (`mail_settings.sandbox_mode.enable`) answers 200 and
      checks the key (401) and the sender (403) like a real send; if it
      ignored the flag, the Test e-mail would really be delivered.
- [ ] The body of a 401 for a wrong or revoked key is SendGrid's
      `{ "errors": [{ "message": ... }] }`: only then is it a refusal; an
      empty or HTML 401 only sets the pause.
- [ ] The text of a 403 for a sender not verified matches
      `/sender identity|from address/i` (else it shows as "denied", same
      pause, other wording).
- [ ] The `Retry-After` / `X-RateLimit-Reset` headers on a 429 of Mail Send
      (without them, the pause is 60 s doubled).
- [ ] An EU-region key refused on the global host answers 401 with the error
      body (then kept as a refusal until the region changes, said in the
      status text).

## Later

- An HTML part, attachments (a camera image), dynamic templates.
- Relay of the Gladys messages (type `communication`) behind an option off by
  default, like gladys-mailjet, if asked.

## Decisions

- **0.1.0 set by hand** in package.json, package-lock.json and the manifest
  (`docker_image` `ghcr.io/lm1lc3n7/gladys-sendgrid:0.1.0`); the Release
  workflow takes over afterwards. The tests never pin the version.
- **Type `provider`, scene action only** (like gladys-synology-chat): the
  brief asks for e-mails from scenes; no `onSendMessage`, so system messages
  and forgotten password links never reach a billed service by surprise.
  `gladys_version: ">=5.1.0"` (scene actions). No `countries`, no `keywords`.
- **Recipients fixed in the configuration** (1 to 10, `recipients`); the scene
  field `to` is optional: empty = all, else it must be one of them (any case),
  otherwise refused before anything is counted. One personalization per
  recipient (nobody sees the others); each recipient counts one e-mail
  (SendGrid bills per recipient). The list is checked again after the wait
  for a slot.
- **Sender fixed in the configuration**; it must be verified in SendGrid
  (said in the manifest and the docs).
- **No library**: plain `fetch` to `https://api.sendgrid.com/v3/mail/send` or
  `https://api.eu.sendgrid.com/v3/mail/send` (`region` select), Bearer key,
  redirects not followed (the key would go with them), error answers read
  within 64 KB, request bounded by 20 s; a 2xx is known from its status line
  (its body is never read).
- **Never sent twice**: no retry anywhere. Counted before leaving; given back
  only when SendGrid answered 400, 401, 403, 413 or 429 (not sent) or the connection never opened
  (ECONNREFUSED, DNS). A timeout, a cut answer, a 5xx, a 3xx or any other 4xx (408, 418...) stay counted
  and fail with "it may have been sent".
- **Daily limit**: a sliding 24 hours on the monotonic clock, 20 by default
  (1 to 500); an e-mail to N recipients needs N free places or is refused
  whole; the Test (sandbox) excluded; times kept in `/data` as wall times (a
  future time is invalid) and restored at start.
- **Refusal of the key**: only a 401 carrying SendGrid's `errors` list. The
  credentials are region + key (a key refused on one host is tried on the
  other). Kept as two 8-bit prints (labels `a` and `b`) of an HMAC-SHA-256
  under a random salt in `/data`, the full hash in memory only: a new key is
  always tried in process; after a restart, the refusal is tied to the first
  configured key its prints match, so another key is tried even if its
  prints collide (1/65,536). The Test button, which always sends, clears it.
- **Pauses**: 429 and 5xx (60 s doubled up to 1 h, `Retry-After` or
  `X-RateLimit-Reset` up to 6 h), and a 401 without SendGrid's body or any 403
  (same pause, given back to the count, lifted when the key, the region or the
  sender changes, cause kept in `/data`). A pause set while another request
  was on its way is not lifted by that request's success.
- **Key, region or sender changed while an e-mail waited**: not sent
  (`config_changed`).
- **/data unread, unreadable, slow or not writable = spare budget** (as
  gladys-clicksend): the count is checked in memory, the write is awaited 1 s
  at most; when `/data` has not been read, cannot be read, or the write fails
  or is too slow, only 2 e-mails per rolling 24 hours leave (counted in memory,
  one per recipient), the next is refused (`data_unsafe`) and the status says
  so. A `/data` that does not exist yet is normal (the daily limit). Everything
  is read again after the write, just before the request. A list of sends that
  is not a list makes `/data` unreadable; a future or damaged time counts as
  now. A 401/403 pause keeps two 8-bit prints of key + sender (not the key) and
  is lifted when they changed while stopped; a late 401/403 of a key that is
  no longer the current one sets no pause.
- **Texts bounded**: subject one line, 200 characters; body 10,000
  characters, control characters removed; click and open tracking off. The
  texts of SendGrid's error answers are never logged nor shown (they may
  quote an address); only field names of a 400 are shown.
- **The API key is a `secret` field** (`SG.` + id + `.` + secret, letters,
  digits, `-`, `_`), never logged; checked locally so no CR/LF reaches the
  header.
- Logo (2026-12-09): none, Twilio Trademark Usage Guidelines (twilio.com/en-us/legal/trademark): logos only with express written permission, plain-text use allowed, own branding must stay more prominent; mention only; owner Twilio Inc. read in the footer and the existing notice.
