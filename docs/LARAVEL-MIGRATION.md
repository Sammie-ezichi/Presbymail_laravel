# Running and maintaining the Laravel replacement

## Architecture

Laravel 12 runs the entire application on PHP 8.2+. It renders `resources/views/app.blade.php`, which loads the existing React application through Laravel Vite. All `/api/*` endpoints run inside Laravel with cookie sessions and CSRF middleware. There is no Node application server, Express service, frontend proxy or server-side React rendering.

React remains JavaScript and uses npm/Vite to build browser assets. Node.js is a development/build dependency only. Production needs PHP, Composer-installed dependencies and compiled `public/build` assets; it does not need a running Node process or installed Node.js. Assets can be built in CI and copied into the deployment artifact.

Mail operations use `webklex/php-imap` (pure PHP protocol client; no PHP IMAP extension required), Symfony Mailer/Mime (included by Laravel) and HTML Purifier. No database migrations, local users table, queue worker or shared SMTP credentials are required. File sessions and rate-limit cache are the defaults.

## Local setup

Requirements: PHP 8.2 or newer, Composer, and Node compatible with Vite 7 (20.19+ or 22.12+). PHP needs the standard Laravel extensions plus mbstring, iconv, openssl, fileinfo and DOM/XML. This workspace's PHP CLI is XAMPP's `C:\xampp\php\php.exe`.

From the project root, in PowerShell:

```powershell
composer install
Copy-Item .env.example .env
php artisan key:generate
npm ci
npm run build
php artisan serve --host=127.0.0.1 --port=8000
```

Only copy `.env.example` and generate the key for a new installation. Do not overwrite a configured `.env` or regenerate APP_KEY during routine deployments: existing encrypted sessions require that key.

Open `http://127.0.0.1:8000`. For frontend hot reload, use two terminals: `php artisan serve` and `npm run dev`, then visit Laravel at `http://localhost:8000`. The Vite port serves assets; do not browse it as a standalone application. Use one consistent hostname in the browser so session cookies remain same-origin. Set APP_URL to the hostname actually used.

After stopping Vite, remove `public/hot` if it remains, then run `npm run build` so Laravel uses compiled assets.

This migration already installed dependencies, generated a local ignored `.env` and application key, and built assets in this checkout. No mailbox password was added to `.env`: users supply their own credentials on login.

## Environment configuration

| Variable | Default / purpose |
| --- | --- |
| `APP_NAME` | PresbyMail |
| `APP_ENV` | `local`; set `production` when deploying |
| `APP_KEY` | Generated with `php artisan key:generate`; keep secret and stable |
| `APP_DEBUG` | true locally; false in production |
| `APP_URL` | Laravel's application origin |
| `INSTITUTIONAL_MAIL_DOMAIN` | `pcnonline.ng`; allowed login domain |
| `IMAP_HOST`, `IMAP_PORT` | `mail.pcnonline.ng`, 993; implicit TLS with certificate validation |
| `SMTP_HOST`, `SMTP_PORT` | `mail.pcnonline.ng`, 465; implicit TLS with certificate validation |
| `MAIL_CONNECTION_TIMEOUT` | 30 seconds |
| `IMAP_INBOX_FOLDER` | Optional exact Inbox path |
| `IMAP_SENT_FOLDER` | Optional exact Sent path |
| `IMAP_DRAFTS_FOLDER` | Optional exact Drafts path |
| `IMAP_SPAM_FOLDER` | Optional exact Junk/Spam path |
| `IMAP_TRASH_FOLDER` | Optional exact Trash path |
| `SESSION_DRIVER` | file; server-side sessions under `storage/framework/sessions` |
| `SESSION_LIFETIME` | 30 minutes idle timeout |
| `SESSION_ENCRYPT` | true; encrypts stored session contents |
| `SESSION_COOKIE` | `pcn_mail_session` |
| `SESSION_SECURE_COOKIE` | false for local HTTP; **true for production HTTPS** |
| `SESSION_SAME_SITE` | strict |
| `CACHE_STORE` | file; rate-limit counters under `storage/framework/cache` |
| `QUEUE_CONNECTION` | sync; no background jobs are used |
| `LOG_CHANNEL`, `LOG_STACK`, `LOG_LEVEL` | stack, single, warning |

`PORT`, `NODE_ENV` and `SESSION_SECRET` from Express are obsolete. Use the PHP server/web-server port, `APP_ENV` and Laravel `APP_KEY` instead. There is no fixed MAIL_USERNAME/MAIL_PASSWORD: every send uses the signed-in mailbox.

Do not select the cookie session driver for this application: mailbox credentials must remain server-side. A multi-server deployment needs shared encrypted sessions and a shared rate-limit cache, such as Redis. File sessions/cache suit one server. Behind a reverse proxy, configure Laravel's trusted proxies for the actual proxy addresses in `bootstrap/app.php`; never assume the forwarded client IP from arbitrary callers. Configure HTTPS termination consistently with secure cookies and APP_URL.

## PHP upload configuration

In the `php.ini` used by Apache/PHP-FPM (and CLI if testing with Artisan), configure at least:

```ini
file_uploads = On
upload_max_filesize = 10M
post_max_size = 32M
max_file_uploads = 20
memory_limit = 256M
max_execution_time = 120
```

The application accepts a maximum of 5 attachments and 20 MB total. `post_max_size` leaves room for multipart overhead. Keep PHP's `max_file_uploads` above the application's limit so Laravel can reject excess files rather than PHP silently dropping them. Align nginx/Apache/proxy body limits, timeouts and PHP configuration. A larger memory limit may be needed for large MIME messages because incoming content and base64-encoded attachments are parsed in memory. Restart Apache/PHP after changing its configuration.

## XAMPP / Apache

The web root must be **`C:/xampp/htdocs/presbymail/public`**, not the project root. The app uses origin-root URLs such as `/api/inbox` and `/presbymail-logo.png`; use a virtual host or Artisan server instead of `http://localhost/presbymail/public`.

Example Apache virtual host:

```apache
<VirtualHost *:80>
    ServerName presbymail.test
    DocumentRoot "C:/xampp/htdocs/presbymail/public"

    <Directory "C:/xampp/htdocs/presbymail/public">
        AllowOverride All
        Require all granted
    </Directory>
</VirtualHost>
```

Add `127.0.0.1 presbymail.test` to the Windows hosts file and enable Apache `mod_rewrite`. Set `APP_URL=http://presbymail.test` and restart Apache. Changes to machine-wide Apache/hosts files were not made by this migration.

Ensure the PHP process can write `storage/` and `bootstrap/cache/`. Keep `.env`, logs, Composer files and `vendor/` outside the document root. Existing `public/index.html` has been removed so Apache reaches Laravel's `public/index.php`. A root `.htaccess` denies direct access through XAMPP's parent htdocs site; `public/.htaccess` permits the intended public directory.

## Production build and deployment

Build the React assets on a development/CI machine:

```sh
npm ci
npm run build
```

Deploy application code, Composer lockfile and `public/build`. On the PHP host:

```sh
composer install --no-dev --prefer-dist --optimize-autoloader
php artisan config:cache
php artisan route:cache
php artisan view:cache
```

Configure APP_KEY, APP_URL, mail endpoints, `APP_ENV=production`, `APP_DEBUG=false` and `SESSION_SECURE_COOKIE=true` before caching configuration. Use HTTPS and route the web server to `public/`. Never deploy `public/hot`. The production content security policy allows the bundled React application and inline styles, while disallowing active objects and third-party scripts. No Node process, PM2 service, Express port or Vite development server is required in production.

If configuration changes, rebuild the config cache. `php artisan optimize:clear` clears cached configuration/routes/views and the default cache; clearing rate-limit cache resets its counters. Secure backups and permissions for APP_KEY and encrypted session storage are required to preserve active sessions.

## How the replication is implemented

1. Keep the existing React component tree and design. Move code to `resources/js`, CSS to `resources/css`, and retain the logo under `public/`.
2. Let Laravel render a single Blade page with `@viteReactRefresh`, `@vite`, a React root and a CSRF-token meta tag. No Inertia rewrite is necessary because React already fetches the mail API.
3. Retain all 20 Express endpoint paths under the web middleware stack. `MailController` performs input validation, session management and response shaping. `RequireMailbox` guards all mail routes.
4. Replace provider code with `MailService`. Webklex supplies a certificate-validating IMAP connection and MIME parsing; Symfony composes and sends MIME messages; HTML Purifier sanitises received HTML.
5. Replace in-memory Node sessions with encrypted server-side Laravel file sessions, and Express throttling with Laravel named rate limiters.
6. Add CSRF headers to the shared React request helper. Refresh the token from response headers after Laravel regenerates the session at login/logout. Send attachments using PHP's `attachments[]` field syntax.
7. Preserve send/draft operation ordering and partial success. A successful SMTP operation must remain successful even if Sent append or draft cleanup fails.
8. Remove the old backend, dependencies, duplicate static UI and old Vite entry. Build with Laravel Vite, run contract/service tests, and verify with a provider test mailbox.

See `BACKEND.md` for exact endpoint inputs, response shapes, original algorithms and intentional differences.

## Verification commands

```sh
php artisan test
php vendor/laravel/pint/builds/pint --test
composer validate
php artisan route:list --path=api
npm run build
```

Tests use real Laravel HTTP middleware, mock the external mail-service/protocol boundary, and exercise real MIME parsing/generation/sanitisation. Tests run without a database and without mailbox credentials. They do not send mail or delete any real message.

## Live-provider acceptance checks

Use a dedicated test mailbox and another controlled recipient. These actions intentionally modify that test mailbox; do not run them against a user's working mailbox by accident.

1. Login with the correct domain, verify bad passwords fail, logout, then confirm protected requests return 401. Check a new session after restarting PHP and after the configured idle expiry.
2. Confirm TLS certificates, IMAP 993, SMTP 465, and IMAP MOVE/UIDPLUS support. Confirm discovered Sent, Drafts, Spam and Trash paths using `/api/folders`; configure overrides if needed.
3. List at least 31 messages, load subsequent pages, search for text including quotation marks, and star messages in more than one folder.
4. Open plain-text, HTML, Unicode and attachment-bearing messages. Verify read flags, sandbox rendering and binary attachment downloads.
5. Send To/CC/BCC messages and confirm delivery, recipient envelope handling, BCC privacy and Sent-copy contents. Test provider rejection and quota handling with controlled inputs.
6. Save an empty draft, update a populated draft, reopen it, replace an attachment using the same filename with different letter case, send it, and verify old-draft cleanup.
7. Move a test message to Trash, restore it, move a Spam test message to Inbox, and permanently delete a known test message from Trash. Ensure no unrelated message is affected.
8. With the browser page open, receive another message and verify the existing React polling/notification flow. React polls the first Inbox page every 60 seconds; the unread badge reflects fetched messages, not a separately queried complete-mailbox unread count.

No live mailbox credentials were available during this migration. Provider delivery and capability checks remain deployment acceptance work.

## References

- [Laravel 12 installation](https://laravel.com/docs/12.x/installation)
- [Laravel Vite and React integration](https://laravel.com/docs/12.x/vite)
- [Laravel deployment](https://laravel.com/docs/12.x/deployment)
- [Webklex PHP IMAP](https://www.php-imap.com/)

Dependency APIs were also checked against the versions installed in `composer.lock`; that lockfile is authoritative for reproducible installs.
