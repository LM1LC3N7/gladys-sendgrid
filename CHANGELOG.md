# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- The “Send an e-mail with SendGrid” scene action: a plain-text e-mail to the
  recipients fixed in the configuration (all, or the one named), with the
  SendGrid message id as output.
- The Test button, in SendGrid sandbox mode (nothing delivered).
- A daily limit (one e-mail per recipient, sliding 24 hours) kept in `/data`
  (2 e-mails per 24 hours at most while `/data` is unread, unreadable, slow or
  not writable; any 4xx other than 400, 401, 403, 413, 429 counts as sent);
  never an e-mail sent twice; a pause after a 429, a 5xx, a 401 without
  SendGrid's error body or a 403; a key refused by SendGrid never sent again
  by itself.
- Global or EU data region.
