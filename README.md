# PresbyMail

Institutional webmail for the Presbyterian Church of Nigeria. **Laravel is the backend; React runs inside Laravel.** Existing `@pcnonline.ng` accounts connect directly to their IMAP/SMTP mail server. No application database is required.

Features include Inbox, Sent, drafts, starred mail, search, attachments, read flags, Trash/restore, bulk actions and browser notifications. Spam operations are supported by the API.

## Start locally

Requires PHP 8.2+, Composer, and a Node version compatible with Vite 7 for frontend builds.

```powershell
composer install
Copy-Item .env.example .env
php artisan key:generate
npm ci
npm run build
php artisan serve
```

Copy `.env` and generate the key only on first setup. Visit `http://localhost:8000`. For React hot reload, also run `npm run dev` and keep using Laravel's URL.

Node.js is used only to build frontend assets. Production serves Laravel/PHP and compiled assets without a Node backend. For XAMPP, point an Apache virtual host at this project's `public/` directory.

## Documentation

- [Backend specification](docs/BACKEND.md): original Express behaviour, every endpoint, validation, mail algorithms, response contracts and Laravel equivalents.
- [Laravel migration and operations](docs/LARAVEL-MIGRATION.md): setup, configuration, XAMPP, uploads, deployment, tests and live-mail acceptance checks.

## Checks

```sh
php artisan test
npm run build
```

Mail-provider calls are mocked in tests; real login, delivery and mailbox operations require a configured provider and test mailbox.
