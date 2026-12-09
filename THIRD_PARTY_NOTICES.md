# Third-party notices

## Gladys integration SDK

`@gladysassistant/integration-sdk` (Apache-2.0) is installed from npm and
shipped in the Docker image under `node_modules/` with its own license file.
No code of it is copied into this repository.

## SendGrid

"SendGrid" and "Twilio" are trademarks of Twilio Inc., used only to name the
service this integration talks to. The integration calls the public SendGrid
Mail Send API v3 with plain `fetch`, written from the official documentation
(https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send, read
on 2026-12-03): no SendGrid library and no code of theirs is used or copied.

SendGrid and its logo are trademarks of Twilio Inc. This integration is unofficial and is not affiliated with, endorsed or sponsored by Twilio Inc.
