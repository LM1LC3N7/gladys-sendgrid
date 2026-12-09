# SendGrid for Gladys Assistant

Unofficial [Gladys Assistant](https://gladysassistant.com) integration, not
affiliated with Twilio SendGrid: **e-mails from your scenes** through the
[SendGrid Mail Send API v3](https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send),
with your own SendGrid account and an API key limited to “Mail Send”.

- a “Send an e-mail with SendGrid” scene action (plain text), only to the
  recipients fixed in the configuration (1 to 10), from a verified sender
  fixed there too;
- a Test button in SendGrid sandbox mode (nothing delivered; not yet checked
  on a real account);
- a daily limit (one e-mail per recipient, sliding 24 hours) kept in `/data`
  (2 e-mails per 24 hours at most while `/data` cannot keep the count),
  never an e-mail sent twice (202 = accepted), a pause after a 429, a server
  error or a denial, a refused key never sent again by itself;
- global or EU data region.

Needs Gladys 5.1.0 or later. Never tested with a real SendGrid account yet.

Documentation: [English](docs/en.md) · [Français](docs/fr.md).

## Development

```bash
npm install
npm test            # node --test
npm run lint
npm run format:check
npm run mutants     # mutation check of the guards (scripts/mutants.json), with memcap
npm run cover       # regenerates cover.png
```

Rules for contributors and coding assistants: [CLAUDE.md](CLAUDE.md).
Open points and decisions: [TODO.md](TODO.md).

## Credits and license

Apache-2.0 ([LICENSE](LICENSE)). No third-party code besides the Gladys SDK:
see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

SendGrid and its logo are trademarks of Twilio Inc. This integration is unofficial and is not affiliated with, endorsed or sponsored by Twilio Inc.
