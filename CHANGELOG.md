# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.2] - 2026-12-09

### Changed

- Trademark notice in the README, the docs and THIRD_PARTY_NOTICES.md

## [0.1.1] - 2026-12-03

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

[Unreleased]: https://github.com/LM1LC3N7/gladys-sendgrid/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-sendgrid/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-sendgrid/releases/tag/v0.1.1
