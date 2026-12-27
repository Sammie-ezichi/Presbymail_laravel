<?php

return [
    'domain' => env('INSTITUTIONAL_MAIL_DOMAIN', 'pcnonline.ng'),
    'imap_host' => env('IMAP_HOST', 'mail.pcnonline.ng'),
    'imap_port' => (int) env('IMAP_PORT', 993),
    'smtp_host' => env('SMTP_HOST', 'mail.pcnonline.ng'),
    'smtp_port' => (int) env('SMTP_PORT', 465),
    'timeout' => (int) env('MAIL_CONNECTION_TIMEOUT', 30),
    // Optional exact server paths, for providers using non-English folder names.
    'folders' => [
        'inbox' => env('IMAP_INBOX_FOLDER'),
        'sent' => env('IMAP_SENT_FOLDER'),
        'drafts' => env('IMAP_DRAFTS_FOLDER'),
        'spam' => env('IMAP_SPAM_FOLDER'),
        'trash' => env('IMAP_TRASH_FOLDER'),
    ],
];
