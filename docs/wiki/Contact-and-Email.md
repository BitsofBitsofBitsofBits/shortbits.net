# Contact and email

[Wiki home](https://github.com/BitsofBitsofBitsofBits/shortbits.net/wiki) | [Source repository](https://github.com/BitsofBitsofBitsofBits/shortbits.net)

Both contact forms use the same Edge Function. After a message is saved, it
sends an owner notification and, when the visitor supplies an email address,
a confirmation through Resend. The owner notification uses the visitor's
address as Reply-To; confirmations use the owner's inbox as Reply-To.
Confirmations contain no visitor-supplied name, links, or message content.
The honeypot, validation and Turnstile apply before a database transaction
checks both quotas and stores the message. Email only follows confirmed storage.

Visitor-facing wording is at [Privacy: contact messages](https://www.shortbits.net/privacy/#contact)
and linked beside both forms and the public guestbook. It distinguishes private
contact records from immediately public guestbook entries and discloses
Supabase, Resend, Turnstile, and IP-derived rate limiting. Avoid describing
messages as visible only to the owner without accounting for service providers
and email processing; there is no published fixed message retention period.

To enable sending:

1. Add `shortbits.net` in the Resend dashboard and publish its required DNS
   records. Wait for domain verification. `contact@shortbits.net` does not need
   a paid mailbox; replies go to the configured owner inbox instead. Do not
   enable inbound mail or replace root MX records just to send notifications.
2. Create a Resend API key with sending access for that domain.
3. Add these secrets in Supabase's Edge Function settings (never in browser
   configuration or committed files), or set all three as GitHub **Supabase**
   environment secrets for the deployment workflow to sync:
   - `RESEND_API_KEY`: your Resend sending key
   - `CONTACT_EMAIL_FROM`: `shortbits.net <contact@shortbits.net>`
   - `CONTACT_EMAIL_TO`: `CalebKMasters@outlook.com`
4. Follow the contact release gate below before deploying `contact-message`.
   After an explicitly approved release, test once with an owner-controlled
   visitor address and once without, then check the inboxes and Resend delivery logs.

Resend's free transactional plan currently allows 100 emails/day and
3,000/month. A submission with a visitor email uses two sends; one without
uses one. Existing submission limits do not guarantee staying below that
daily quota.

Email requests have an eight-second timeout and run independently after
storage succeeds. The response distinguishes provider acceptance, failures,
and missing configuration. If sending fails, the form confirms the message
was saved, warns that email is unavailable, and tells visitors not to resend.
Safe failure categories and accepted Resend message IDs are logged in the Edge Function.
Provider acceptance is not proof of inbox delivery; consult Resend for
bounces or delivery events. There is no automatic retry queue: saved messages
remain available in Admin for manual follow-up even during an email outage.
Direct inbox inserts are denied to public clients and the service role; the
service role must use the private contact RPC instead.

## Verification configuration and release gate

These are required Edge Function settings, not browser settings:

| Setting | Required value |
| --- | --- |
| `TURNSTILE_SECRET_KEY` | Real secret for the existing site's Turnstile widget; nonempty, never a published Cloudflare dummy secret |
| `TURNSTILE_EXPECTED_HOSTNAMES` | `www.shortbits.net,shortbits.net` (or an explicit nonempty subset of those exact hostnames) |
| `TURNSTILE_EXPECTED_ACTION` | `contact` |
| `SUPABASE_URL` | Existing project's REST origin |
| `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEYS.default` | Existing backend-only service credential |

The workflow's **Supabase** environment must supply the Turnstile secret and
the two expected-context values for synchronization. Neither empty configuration
nor a claimed test environment disables verification. The existing shared widget
already sends `action: "contact"`; no HTML/widget update is needed. Successful
Siteverify responses must include an exact approved hostname and action, not just
`success: true`. Missing/misconfigured verification or upstream outages return
503; invalid/expired/replayed checks or the wrong context return 403. They never
reach storage or email. Keep both hostnames allowed in the Turnstile widget's
Cloudflare configuration if both are enabled here.

The migration `20261211010000_atomic_contact_submission.sql` is prepared for
reviewed deployment only. Local implementation/testing does **not** apply it
to production. On a separately authorized release:

1. Verify the three Turnstile settings without printing secrets; reject dummy
   secrets. Confirm the configured widget corresponds to the existing public
   site key and both intended hostnames.
2. Apply the migration **before** deploying the updated Edge Function, and
   confirm PostgREST exposes `submit_contact_message` to the service role only.
   The migration revokes direct inserts, so the old contact function fails
   safely during the transition. Use a short contact maintenance window rather
   than deploying the new function against a missing RPC. Rolling back only
   the function is not supported after this migration.
3. Deploy `contact-message` immediately after the migration, with the required
   settings present. Keep the existing PostgREST READ COMMITTED transaction
   isolation so the lock-protected quota queries see prior committed requests.
4. Verify missing-token, wrong-context, concurrent-quota, duplicate and
   storage/email-failure paths in an isolated staging PostgreSQL environment;
   then run an owner-controlled contact smoke test when release is authorized.

## Atomic limits, retries and privacy

`submit_contact_message` is a service-only `SECURITY DEFINER` RPC with a pinned
search path. A transaction-scoped, cross-visitor advisory lock protects **both**
the 3 messages per visitor per 10 minutes and the 40 messages globally per hour
limits. The transaction checks quotas, records the accepted attempt and inserts
the inbox record together. Any recording, cleanup or storage error rolls back
all of those writes; the function never continues to email after an RPC error
or malformed receipt. Rejected requests do not consume accepted-message quotas.
Existing pre-migration attempts still count toward the global window.

Visitor and submission fingerprints use domain-separated daily HMAC-SHA-256
hashes keyed with the backend service credential. Raw IP addresses and raw
Turnstile tokens are not stored or logged by this handler. Current and previous
UTC-day fingerprints bridge midnight without a visitor quota reset. Hash rows
older than 24 hours are pruned on the next validated database transaction (not
on a background schedule); this is not an inbox-message retention policy.
Changing the backend service key resets visitor/content fingerprints, so avoid
unnecessary rotation during a contact incident.

A repeated identical normalized name/email/message from the same
visitor within the retained 24-hour window returns an existing-save receipt,
not another message or email. This intentionally also suppresses deliberate
identical resends; a new message can use different content. Duplicate responses
report email as `not_retried`, never as provider-accepted. Reusing an already
stored token fingerprint with different details is rejected with 403, not
reported as a saved message. Honeypot responses
remain normal-looking success without storage/email; validation errors are
400, and a quota rejection is 429.

If a database connection fails after commit, the handler cannot know whether
the message was saved and returns an honest 502. Retrying with the same details
and a fresh valid Turnstile check avoids another inbox entry. Email cannot be
made atomic with PostgreSQL: if the function stops after commit or a receipt is
lost, a saved message may have no email, and a duplicate retry deliberately does
not send one. Admin remains the source of truth; there is no automatic delivery
retry queue and no claim of exactly-once email delivery.

## Focused local tests

Run on Node 22.13+ after restoring the existing development dependencies:

```text
node --test supabase/functions/contact-message/contact.test.mjs scripts/contact-database.test.mjs scripts/contact.test.mjs
```

The Edge Function tests use Node's TypeScript stripping and an isolated VM with
explicit synthetic `Deno.env` and `fetch` fixtures; they never contact Cloudflare,
Supabase or Resend. There is no deployable test/local verification bypass.
PGlite tests execute both contact migrations against synthetic inbox data and
cover queued concurrent callers, quota windows, UTC rollover, idempotency,
privileges and transaction rollback on recording/storage/cleanup failures.
PGlite has one connection: these tests also confirm that the transaction holds
the advisory lock, but cannot prove contention between independent PostgreSQL
sessions. The staging multi-connection check remains a release gate.
