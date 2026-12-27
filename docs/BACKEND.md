# PresbyMail backend specification and Laravel migration

This document records the Express backend that existed before this migration and explains its Laravel replacement. The original implementation was `server.js` (HTTP layer) and `server/mailService.js` (mail operations). Those JavaScript backend files have been removed; their source remains in Git history. React is retained under `resources/js` and Laravel serves it from a Blade entry page.

## Application boundary

PresbyMail is a webmail client for existing `@pcnonline.ng` mailboxes. It does not create mail accounts, reset mailbox passwords, receive SMTP mail, run a mail server, or store email in an application database. The external IMAP/SMTP provider remains responsible for mailbox provisioning, incoming delivery, quotas, spam filtering and durable message storage. References to GO54 in the former backend were log labels, not a separate provider API integration.

Every mail operation authenticates to the provider using the signed-in user's email and password. Email, flags, drafts, Sent copies and attachments live on the external mail server. The application holds credentials in a server-side session so it can reconnect. No shared SMTP service account is used. Outgoing recipients may belong to any domain; only login is restricted to the institutional domain.

## Original HTTP server behaviour

- Express served static `public/` files and `public/index.html` at `/`. The original React/Vite development server was separate, on port 5173, proxying `/api` to Express on port 3000. The Express server never served the React `dist` build.
- `dotenv` loaded `.env`. The listener used `PORT`, default 3000.
- Helmet supplied its default HTTP security headers. JSON request bodies were limited to 1 MB.
- `trust proxy` was set to 1 in production.
- `express-session` used cookie name `pcn_mail_session`, `SESSION_SECRET`, no resave, and no uninitialised-session saving. The cookie was HTTP-only, SameSite Strict, secure only in production, with a 30-minute maximum age. No persistent session store was configured: Express's default in-memory store was used.
- Login regenerated the session before storing `{email, password}` and explicitly saved it before responding. Mail credentials were retained in memory on the server. Every protected route checked that `session.mailbox` existed; otherwise it returned 401 with `Your session has expired. Please sign in again.`
- Login allowed 10 requests per client IP in 15 minutes. Sending allowed 20 requests per client IP per hour. Both used standard draft-8 rate-limit headers, without legacy headers. The send limiter ran before authentication and upload parsing.
- Multer held uploads in memory: up to 5 files, 10 MB each, 10 fields and 20 multipart parts. Controllers additionally rejected combined uploaded file sizes over 20 MB. Multer errors returned 400. Unexpected errors returned 500 with a generic message.
- The original HTTP API had no explicit CSRF token exchange, signup, admin API, contacts API, queued sending, delivery tracking, session-inspection endpoint, websocket or database integration.

## API contract

All paths below are retained by Laravel. Success objects include `status: "success"`. Errors use `{ "error": "human-readable message" }`. Unless stated otherwise, mail-server operation failures return 502. Authentication is a same-origin session cookie, not an API bearer token.

| Method and path | Input | Successful response / behaviour |
| --- | --- | --- |
| `GET /api/health` | None; public | `{status, message: "PCN Institutional Mail backend is running."}`; checks application availability, not IMAP/SMTP connectivity |
| `POST /api/login` | JSON `email`, `password`; public, rate limited | Verifies an IMAP login, regenerates session, returns `{status, message, email}`. Bad input/domain: 400; rejected credentials or provider login failure: 401 |
| `POST /api/logout` | No payload required; public | Invalidates session, returns `{status, message}` |
| `GET /api/folders` | Session | `{status, folders: [{id, name, path, specialUse}]}` for recognised mailbox folders |
| `GET /api/inbox` | Optional query `before` | `{status, email, messages, hasMore, nextBefore}` |
| `GET /api/sent` | Optional query `before` | Same page shape as Inbox |
| `GET /api/folder/{folder}` | `folder` must be `drafts`, `spam` or `trash`; optional `before` | Page shape plus `folder` |
| `GET /api/search` | Query `q`, optional `folder` (default `inbox`), optional `before` | `{status, email, query, folder, messages, hasMore, nextBefore}` |
| `GET /api/starred` | Optional `before` | Page across all five recognised folders; each result carries its source `folder` |
| `GET /api/message/{uid}` | Optional query `folder`, default `inbox` | `{status, message: {uid, folder, subject, from, to, cc, bcc, date, text, html, attachments}}`; missing message: 404 |
| `GET /api/message/{uid}/attachment/{index}` | Query `folder`, default `inbox`; zero-based attachment index | Raw downloaded bytes; missing attachment: 404 |
| `POST /api/send` | Multipart composition fields below; rate limited | `{status, message, messageId, sentCopySaved, draftDeleted}` |
| `POST /api/drafts` | Multipart composition fields; recipients and body may be empty | `{status, message, uid, previousDraftReplaced}` |
| `DELETE /api/drafts/{uid}` | UID in Drafts | Permanently deletes that saved draft; `{status, message}` |
| `POST /api/message/{uid}/read-status` | JSON `folder` (default `inbox`), boolean `read` | Sets/removes `\Seen`; `{status, read}` |
| `POST /api/message/{uid}/star` | JSON `folder` (default `inbox`), boolean `starred` | Sets/removes `\Flagged`; `{status, starred, message}` |
| `POST /api/message/{uid}/delete` | JSON `folder`, default `inbox` | Moves message to Trash; rejects `folder=trash` with 400; `{status, message}` |
| `POST /api/message/{uid}/restore-spam` | No body needed | Moves UID from Spam to Inbox; `{status, message}` |
| `POST /api/message/{uid}/restore-trash` | No body needed | Moves UID from Trash to Inbox, regardless of its original location; `{status, message}` |
| `DELETE /api/message/{uid}/permanent` | No body needed | Permanently deletes UID only from Trash; `{status, message}` |

Only health, login and logout are public. Every other route requires the mailbox session. Laravel routes deliberately use the `web` middleware stack despite their `/api` prefix, so sessions and CSRF protection apply.

### Message summaries and identity

```json
{
  "uid": 123,
  "folder": "inbox",
  "subject": "Meeting notice",
  "from": "office@pcnonline.ng",
  "fromName": "Church Office",
  "to": "recipient@example.com",
  "date": "2026-12-27T11:00:00.000Z",
  "unread": true,
  "starred": false
}
```

UIDs are positive integers, unique only within one mailbox folder and UIDVALIDITY epoch. Always retain `folder` alongside `uid`. Moving a message can give it a new UID. Neither implementation persists UIDVALIDITY; clients should reload lists after moves or server mailbox recreation. The API validates IDs as positive safe integers up to JavaScript's maximum safe integer.

Summary dates come from IMAP INTERNALDATE; full-message dates come from the parsed Date header. Missing subjects display `(No subject)`. Summaries include the first From address and name and comma-separated To addresses. `unread` means the absence of `\Seen`; `starred` means the presence of `\Flagged`. Summary listing does not download message bodies or set read flags.

Full-message `attachments` contains `{index, filename, contentType, size}`. Bytes are downloaded separately. Full-message addresses include display names where present. Laravel uses Webklex's MIME parser; formatting/encoding of address text, HTML and malformed messages can differ from Node's mailparser.

### Pagination

All pages contain at most 30 messages. `hasMore` controls whether the client should request another page. Treat `nextBefore` as opaque and send it unchanged.

For ordinary folder pages, both implementations use message **sequence positions**, not UIDs: `end = before ? min(total, before - 1) : total`, `start = max(1, end - 29)`, fetch `start:end`, and reverse the results. `nextBefore` is `start` (including on the final nonempty page). Empty pages return `messages: []`, `hasMore: false`, `nextBefore: null`. Concurrent deletion can renumber sequence positions; refreshing is necessary if the mailbox changes between requests.

Search uses server-side IMAP `TEXT`, meaning the provider searches message headers and body. Matching UIDs are sorted descending and restricted to `uid < before`, then sliced to 30. The continuation is the smallest returned UID when more results remain; otherwise null. Search text must be nonblank and at most 200 characters. `folder=starred` is unsupported; Starred is an aggregate view, not a physical folder.

The old Starred implementation gathered flagged UIDs from all supported folders, sorted by descending UID and used a single numeric UID cursor. This could skip messages sharing the same UID in different folders at a page boundary, and UID order across folders is not chronological order. Laravel retains UID ordering but adds a folder tie-breaker and returns `uid:folder` continuation strings to avoid those skips. Old numeric cursors remain accepted, with the old strict `uid < before` meaning. React already forwards cursors without interpreting them.

### Login validation

Email/password must be nonempty strings. Email is trimmed and lowercased; password whitespace is preserved. The original accepted only `/^[^@\s]+@pcnonline\.ng$/i`. Laravel applies the same rule against configurable `INSTITUTIONAL_MAIL_DOMAIN`, default `pcnonline.ng`. Verification is an actual IMAP connection, not a local users-table lookup. No SMTP verification happens at login.

### Composition validation and uploads

Fields: `to`, `cc`, `bcc`, `subject`, `message`, optional `draftUid`, and file attachments. Recipients are split on commas or semicolons, trimmed, lowercased, and empty entries discarded. The original recipient expression `/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/` is retained. This accepts bare email addresses; display-name syntax such as `Name <address@example.com>` is rejected. Recipient duplicates are not removed. The aggregate To/CC/BCC limit is 50.

Subject is trimmed and limited to 200 characters; message text is limited to 100,000 characters and retains whitespace. Sending requires at least one To recipient and nonblank text, even if CC/BCC is present. Drafts permit empty recipients, subject and body. A supplied `draftUid` must be a positive safe integer. Laravel validation rejects arrays/objects for these scalar fields; it returns 400 to match the previous API instead of Laravel's default 422.

Uploads permit at most 5 files, 10 MB each, and 20 MB combined. In PHP, repeat the field as `attachments[]`; React has been updated accordingly. Unlike Multer's in-memory storage, PHP stages uploads in its temporary upload directory. Uploaded files are read for MIME composition and are not copied into permanent application storage. Configure PHP/web-server request limits as described in the migration guide; a request rejected upstream never reaches Laravel validation.

When editing/sending a draft, recover the old draft's attachments through IMAP before building its replacement. New filenames replace matching old filenames regardless of letter case; other saved files are retained. The old merge comparison was case-insensitive (lowercased filenames); Laravel's replacement comparison is also case-insensitive. A missing original draft fails the operation so attachments cannot be silently dropped. Laravel checks limits against the merged saved/uploaded set as well as fresh uploads. The old implementation checked only newly uploaded sizes/counts.

### Sending and partial success

1. Recover saved attachments if `draftUid` is present; merge new uploads.
2. Build a MIME email using the signed-in email as From. An empty subject becomes `(No subject)`; the body is plain text, not a rich-text editor's HTML.
3. Authenticate to SMTP using the current mailbox credentials and submit the message. SMTP uses implicit TLS on port 465 by default. SMTP acceptance does not guarantee final delivery to the recipient.
4. After SMTP accepts, locate Sent and append a private MIME copy marked `\Seen`. A failure here returns success with `sentCopySaved: false`, to avoid encouraging duplicate sends.
5. Only after successful sending, attempt to delete the old draft. Successful deletion returns `draftDeleted: true`; failure leaves the draft and returns false without changing send success. With no draft, this value is null.

The original Nodemailer implementation used 20-second connection/greeting timeouts, a 30-second socket timeout, and TLS 1.2 minimum. Laravel uses Symfony Mailer with the configurable connection timeout (default 30 seconds), certificate verification and TLS 1.2/1.3. BCC addresses go into the SMTP envelope while remaining absent from delivered headers. Laravel explicitly preserves BCC in the user's private Sent/Drafts copies. MIME libraries may differ in handling partial SMTP recipient rejection; the deployment checklist includes provider acceptance testing.

### Saving and replacing drafts

Drafts are MIME messages appended to the provider's Drafts folder with `\Draft`. The replacement is saved **before** deleting the old draft. A deletion failure should leave both copies rather than lose the only saved draft. The old code relied on APPEND metadata and reported `previousDraftReplaced: Boolean(draftUid)` even if old-draft deletion failed. Laravel looks up the new message by its generated Message-ID, reports the actual replacement outcome, and retains the old draft if the new UID cannot be resolved. New-draft UID may therefore be null even when append succeeded. No automatic draft saving or background job is implemented.

### Folder discovery and operations

Both implementations recognise the following logical folders. Prefer special-use flags, then conventional case-insensitive leaf names, with `INBOX` as the Inbox fallback.

| Logical folder | Special-use flag | Name fallbacks |
| --- | --- | --- |
| inbox | `\Inbox` | inbox |
| sent | `\Sent` | sent, sent items, sent messages, sent mail |
| drafts | `\Drafts` | drafts, draft |
| spam | `\Junk` | spam, junk, junk email, bulk mail |
| trash | `\Trash` | trash, deleted items, deleted messages, bin |

Laravel also supports exact folder-path overrides in `.env`. It uses the server's LIST delimiter, including nested folders. It does not create missing special folders. A missing folder produces an empty listing, but operations requiring it fail. Full message/attachment lookup returns null if the folder/message is absent, which the HTTP layer translates to 404.

Opening a full message marks it Seen except in Sent and Drafts. Downloading attachments does not mark read. Star/read changes are IMAP flag operations. Normal delete means move to Trash. Spam and Trash restore always move to Inbox. Permanent delete is restricted to Trash; saved-draft deletion is separately restricted to Drafts. Laravel validates message existence before flag/move/delete operations.

Laravel uses `UID MOVE` for moves and `UID STORE` plus `UID EXPUNGE` for permanent deletion. It intentionally avoids the library's broad EXPUNGE fallback, which could expunge other clients' messages already marked Deleted. The mail provider must support MOVE and UIDPLUS. Without those capabilities, the affected operation fails rather than broadening deletion scope. In the original implementation, ImapFlow handled these operations and provider fallbacks.

### HTML and attachment safety

The old backend parsed complete RFC822 messages with mailparser, selected HTML or a text-to-HTML fallback, and sanitised it with sanitize-html. It allowed normal document/table/image/formatting tags and inline styles, restricted URL schemes to http/https/mailto, rejected protocol-relative URLs, and set links to open with noopener/noreferrer. React additionally displayed email HTML inside an iframe with an empty `sandbox` attribute and no-referrer policy.

Laravel parses MIME with Webklex and sanitises HTML with HTML Purifier. It retains the sandboxed React iframe. Scripts, active event handlers, unsafe styles/schemes, frames and forms are not trusted. HTML Purifier normalises markup differently from sanitize-html; exact email HTML output is not byte-compatible. External HTTP(S) images are allowed as before and can contact remote hosts when rendered.

Attachment responses force `application/octet-stream`, set attachment disposition with an RFC5987 UTF-8 filename, remove path separators/control characters/quotes, set Content-Length, nosniff and private/no-store caching. Attachments are never executed or saved under `public/` by the backend. Neither implementation includes a malware scanner.

## Laravel implementation map

| Former Node responsibility | Laravel implementation |
| --- | --- |
| Express route definitions | `routes/mail.php`, included by `routes/web.php` |
| HTTP parsing, validation, responses | `app/Http/Controllers/MailController.php` |
| `requireMailbox()` | `app/Http/Middleware/RequireMailbox.php` |
| express-session | Laravel encrypted file sessions in `config/session.php` |
| express-rate-limit | Named Laravel rate limiters in `AppServiceProvider` with file cache |
| Helmet / body-size checks | `MailHeaders` middleware and server deployment configuration |
| Multer | Laravel UploadedFile validation and PHP temporary uploads |
| ImapFlow, mailparser | Webklex PHP IMAP protocol client and MIME parser in `MailService` |
| Nodemailer, MailComposer | Symfony Mailer, Email and MIME parts in `MailService` |
| sanitize-html | HTML Purifier in `MailService::sanitize()` |
| dotenv / mail settings | Laravel `.env`, `config/mailbox.php` |
| Static HTML interface + separate React entry | `resources/views/app.blade.php` + React/Vite under `resources/` |

`MailService` opens authenticated IMAP connections for operations and disconnects in `finally`, including failure paths. Logs record operation labels and exception classes, excluding credentials, message bodies and raw provider replies. Controllers return generic upstream errors. There are no queued tasks or shared provider connection pools.

## Deliberate migration differences

- Laravel is the only application backend. Express, its dependencies, Node mail libraries, the separate static JavaScript UI and the old root Vite entry have been removed.
- Sessions are encrypted at rest and survive PHP process restarts through file storage. Laravel's 30-minute lifetime is an idle timeout with sliding renewal, unlike the original cookie's default non-rolling lifetime. Existing Express sessions are invalid after migration; users sign in again.
- CSRF tokens are required for all mutations, including login/logout. The Blade page supplies the initial token; API responses refresh it through `X-CSRF-TOKEN` after session regeneration. React sends that header for requests.
- Laravel errors use the same `error` shape. CSRF failure adds 419; rate limits return 429; oversized requests may return 413. Framework validation returns 400. Exact human-readable wording can differ.
- Limits are IP-based as before, backed by persistent file cache. Laravel sends its own standard rate-limit/retry headers, not Express's draft-8 header format. The send limiter now runs after session authentication.
- Laravel applies framework/session headers plus application nosniff, framing, referrer and permissions headers; production adds HSTS and a content security policy. This is not an exact reproduction of every default Helmet header.
- Starred continuation includes a folder tie-breaker. Draft replacement reports actual deletion success. Combined retained/new attachments are validated. These correct limitations in the original implementation.
- File upload multipart field syntax becomes `attachments[]`, without changing the user-facing compose interface.
- PHP/Symfony/Webklex MIME parsing, address formatting and SMTP failure behaviour can differ from Node libraries. The API fields and the user workflows are preserved; live-provider compatibility still needs the acceptance checks in `LARAVEL-MIGRATION.md`.

## Tests and verification boundary

Feature tests cover the route contract, authentication, CSRF, login throttling, composition validation, binary downloads, flag/move scopes and partial-success responses. Mail-service tests use a mocked protocol boundary with real Webklex header/MIME parsing, real Symfony MIME generation and real HTML sanitisation. They cover sequence/UID pagination, repeated UIDs across folders, safe targeted deletion, attachment merging and save/send failure ordering.

These tests do not authenticate to or modify a live mailbox. Real TLS connections, server capabilities, folder naming, SMTP recipient acceptance, actual attachment transfer and message delivery must be verified with a dedicated test mailbox before production use.
