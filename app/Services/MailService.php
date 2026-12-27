<?php

namespace App\Services;

use Carbon\Carbon;
use Closure;
use HTMLPurifier;
use HTMLPurifier_Config;
use Illuminate\Support\Facades\Log;
use RuntimeException;
use Symfony\Component\Mailer\Envelope;
use Symfony\Component\Mailer\Transport\Smtp\EsmtpTransport;
use Symfony\Component\Mime\Email;
use Throwable;
use TijsVerkoyen\CssToInlineStyles\CssToInlineStyles;
use Webklex\PHPIMAP\Client;
use Webklex\PHPIMAP\ClientManager;
use Webklex\PHPIMAP\Config;
use Webklex\PHPIMAP\Folder;
use Webklex\PHPIMAP\Header;
use Webklex\PHPIMAP\IMAP;
use Webklex\PHPIMAP\Message;

class MailService
{
    public const FOLDERS = ['inbox', 'sent', 'drafts', 'spam', 'trash'];

    private const DEFINITIONS = [
        'inbox' => ['\\Inbox', ['inbox']],
        'sent' => ['\\Sent', ['sent', 'sent items', 'sent messages', 'sent mail']],
        'drafts' => ['\\Drafts', ['drafts', 'draft']],
        'spam' => ['\\Junk', ['spam', 'junk', 'junk email', 'bulk mail']],
        'trash' => ['\\Trash', ['trash', 'deleted items', 'deleted messages', 'bin']],
    ];

    protected function imapConfig(): Config
    {
        return Config::make([
            'options' => ['rfc822' => false, 'debug' => false],
            // The default utf-8 decoder leaves encoded words untouched without ext-imap.
            'decoding' => ['options' => ['header' => 'iconv']],
        ]);
    }

    protected function client(array $account): Client
    {
        return (new ClientManager($this->imapConfig()))->make([
            'host' => config('mailbox.imap_host'), 'port' => config('mailbox.imap_port'),
            'encryption' => 'ssl', 'validate_cert' => true, 'protocol' => 'imap',
            'username' => $account['email'], 'password' => $account['password'],
            'timeout' => config('mailbox.timeout'), 'authentication' => null,
        ]);
    }

    protected function connected(array $account, Closure $operation): mixed
    {
        $client = $this->client($account);
        try {
            $client->connect();

            return $operation($client);
        } finally {
            try {
                $client->disconnect();
            } catch (Throwable) { /* Preserve original operation result. */
            }
        }
    }

    public function verify(array $account): void
    {
        $this->connected($account, fn () => true);
    }

    /** Discover paths from LIST special-use flags first, then conventional names. */
    protected function discover(Client $client): array
    {
        $listed = $client->getConnection()->folders('', '*')->validatedData();
        $result = [];
        foreach (self::DEFINITIONS as $id => [$specialUse, $names]) {
            $path = config("mailbox.folders.{$id}");
            if (! $path) {
                foreach ($listed as $candidate => $info) {
                    if (in_array(strtolower($specialUse), array_map('strtolower', $info['flags']), true)) {
                        $path = $candidate;
                        break;
                    }
                }
            }
            if (! $path) {
                foreach ($listed as $candidate => $info) {
                    $parts = explode($info['delimiter'] ?: '/', $candidate);
                    if (in_array(strtolower(end($parts)), $names, true)) {
                        $path = $candidate;
                        break;
                    }
                }
            }
            if (! $path && $id === 'inbox') {
                $path = 'INBOX';
            }
            if ($path) {
                $info = $listed[$path] ?? ['delimiter' => '/', 'flags' => []];
                $result[$id] = new Folder($client, $path, $info['delimiter'] ?: '/', $info['flags']);
            }
        }

        return $result;
    }

    public function folders(array $account): array
    {
        return $this->connected($account, function ($client) {
            $result = [];
            foreach ($this->discover($client) as $id => $folder) {
                $result[] = ['id' => $id, 'name' => $id, 'path' => $folder->path, 'specialUse' => self::DEFINITIONS[$id][0]];
            }

            return $result;
        });
    }

    private function emptyPage(): array
    {
        return ['messages' => [], 'hasMore' => false, 'nextBefore' => null];
    }

    public function page(array $account, string $folder, ?int $before): array
    {
        return $this->connected($account, function ($client) use ($folder, $before) {
            $mailbox = $this->discover($client)[$folder] ?? null;
            if (! $mailbox) {
                return $this->emptyPage();
            }
            $status = $client->openFolder($mailbox->path);
            $total = $status['exists'] ?? 0;
            $end = $before === null ? $total : min($total, $before - 1);
            if ($end < 1) {
                return $this->emptyPage();
            }
            $start = max(1, $end - 29);
            $rows = $client->getConnection()->fetch(['UID', 'BODY.PEEK[HEADER]', 'FLAGS', 'INTERNALDATE'], $start, $end, IMAP::ST_MSGN)->validatedData();
            krsort($rows, SORT_NUMERIC);

            return ['messages' => array_values(array_map(fn ($row) => $this->summary($row, $folder, $client), $rows)),
                'hasMore' => $start > 1, 'nextBefore' => $start];
        });
    }

    private function summary(array $row, string $folder, Client $client): array
    {
        $header = new Header($row['BODY[HEADER]'] ?? $row['RFC822.HEADER'] ?? '', $client->getConfig());
        $from = $header->get('from')->first();

        return [
            'uid' => (int) $row['UID'], 'folder' => $folder,
            'subject' => (string) $header->get('subject') ?: '(No subject)',
            'from' => $from?->mail ?: 'Unknown sender', 'fromName' => $from?->personal ?? '',
            'to' => implode(', ', $header->get('to')->map(fn ($address) => $address->mail)),
            'date' => isset($row['INTERNALDATE']) ? Carbon::parse($row['INTERNALDATE'])->toISOString() : null,
            'unread' => ! in_array('\\Seen', $row['FLAGS'] ?? [], true),
            'starred' => in_array('\\Flagged', $row['FLAGS'] ?? [], true),
        ];
    }

    public function search(array $account, string $folder, string $query, ?int $before): array
    {
        return $this->connected($account, function ($client) use ($folder, $query, $before) {
            $mailbox = $this->discover($client)[$folder] ?? null;
            if (! $mailbox) {
                return $this->emptyPage();
            }
            $client->openFolder($mailbox->path);
            $connection = $client->getConnection();
            $uids = $connection->search(['TEXT', $connection->escapeString($query)], IMAP::ST_UID)->validatedData();
            $uids = array_values(array_filter(array_map('intval', $uids), fn ($uid) => $uid > 0 && ($before === null || $uid < $before)));
            rsort($uids, SORT_NUMERIC);
            if (! $uids) {
                return $this->emptyPage();
            }
            $page = array_slice($uids, 0, 30);
            $rows = $connection->fetch(['UID', 'BODY.PEEK[HEADER]', 'FLAGS', 'INTERNALDATE'], $page, null, IMAP::ST_UID)->validatedData();
            krsort($rows, SORT_NUMERIC);

            return ['messages' => array_values(array_map(fn ($row) => $this->summary($row, $folder, $client), $rows)),
                'hasMore' => count($uids) > 30, 'nextBefore' => count($uids) > 30 ? min($page) : null];
        });
    }

    public function starred(array $account, ?string $before): array
    {
        return $this->connected($account, function ($client) use ($before) {
            $folders = $this->discover($client);
            $references = [];
            foreach ($folders as $id => $folder) {
                $client->openFolder($folder->path);
                $uids = $client->getConnection()->search(['FLAGGED'], IMAP::ST_UID)->validatedData();
                foreach ($uids as $uid) {
                    $references[] = ['uid' => (int) $uid, 'folder' => $id];
                }
            }
            usort($references, fn ($a, $b) => ($b['uid'] <=> $a['uid']) ?: strcmp($a['folder'], $b['folder']));
            if ($before !== null) {
                [$cursorUid, $cursorFolder] = array_pad(explode(':', $before, 2), 2, '');
                $references = array_values(array_filter($references, fn ($r) => $r['uid'] < (int) $cursorUid ||
                    ($r['uid'] === (int) $cursorUid && $cursorFolder !== '' && strcmp($r['folder'], $cursorFolder) > 0)));
            }
            $page = array_slice($references, 0, 30);
            $messages = [];
            foreach ($page as $reference) {
                $client->openFolder($folders[$reference['folder']]->path);
                $rows = $client->getConnection()->fetch(['UID', 'BODY.PEEK[HEADER]', 'FLAGS', 'INTERNALDATE'], [$reference['uid']], null, IMAP::ST_UID)->validatedData();
                foreach ($rows as $row) {
                    $messages[] = $this->summary($row, $reference['folder'], $client);
                }
            }
            $last = end($page);

            return ['messages' => $messages, 'hasMore' => count($references) > 30,
                'nextBefore' => count($references) > 30 ? $last['uid'].':'.$last['folder'] : null];
        });
    }

    protected function rawMessage(Client $client, int $uid): ?Message
    {
        $rows = $client->getConnection()->fetch(['UID', 'BODY.PEEK[]'], [$uid], null, IMAP::ST_UID)->validatedData();
        $row = $rows[$uid] ?? null;

        return $row ? Message::fromString($row['BODY[]'], $client->getConfig()) : null;
    }

    public function message(array $account, int $uid, string $folder): ?array
    {
        return $this->connected($account, function ($client) use ($uid, $folder) {
            $mailbox = $this->discover($client)[$folder] ?? null;
            if (! $mailbox) {
                return null;
            }
            $client->openFolder($mailbox->path);
            $parsed = $this->rawMessage($client, $uid);
            if (! $parsed) {
                return null;
            }
            if (! in_array($folder, ['sent', 'drafts'], true)) {
                $this->storeFlag($client, $uid, 'Seen', true);
            }
            $text = $parsed->getTextBody();
            $html = $parsed->getHTMLBody() ?: ($text !== '' ? nl2br(htmlspecialchars($text, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')) : null);

            return [
                'uid' => $uid, 'folder' => $folder, 'subject' => (string) $parsed->subject ?: '(No subject)',
                'from' => (string) $parsed->from ?: 'Unknown sender', 'to' => (string) $parsed->to,
                'cc' => (string) $parsed->cc, 'bcc' => (string) $parsed->bcc,
                'date' => $parsed->date->first()?->toISOString(), 'text' => $text,
                'html' => $html === null ? null : $this->sanitize($html),
                'attachments' => array_map(fn ($file, $index) => [
                    'index' => $index, 'filename' => $file['filename'], 'contentType' => $file['contentType'], 'size' => strlen($file['content']),
                ], $files = $this->files($parsed), array_keys($files)),
            ];
        });
    }

    public function sanitize(string $html): string
    {
        $config = HTMLPurifier_Config::createDefault();
        $config->set('Cache.SerializerPath', storage_path('framework/cache'));
        $config->set('URI.AllowedSchemes', ['http' => true, 'https' => true, 'mailto' => true]);
        $config->set('HTML.SafeIframe', false);
        $config->set('Attr.EnableID', false);

        // Apply embedded email styles before Purifier removes style blocks. The
        // resulting inline declarations still pass through its CSS sanitizer.
        if (preg_match('/<style\b/i', $html)) {
            $html = (new CssToInlineStyles)->convert($html);
        }

        return (new HTMLPurifier($config))->purify($html);
    }

    private function files(Message $message): array
    {
        $files = [];
        foreach ($message->getAttachments() as $index => $attachment) {
            $files[] = ['filename' => $attachment->name ?: 'attachment-'.(count($files) + 1),
                'contentType' => $attachment->content_type ?: 'application/octet-stream', 'content' => $attachment->content];
        }

        return $files;
    }

    public function attachment(array $account, int $uid, int $index, string $folder): ?array
    {
        return $this->connected($account, function ($client) use ($uid, $index, $folder) {
            $mailbox = $this->discover($client)[$folder] ?? null;
            if (! $mailbox) {
                return null;
            }
            $client->openFolder($mailbox->path);
            $message = $this->rawMessage($client, $uid);

            return $message ? ($this->files($message)[$index] ?? null) : null;
        });
    }

    private function storeFlag(Client $client, int $uid, string $flag, bool $enabled): void
    {
        $client->getConnection()->store(['\\'.$flag], $uid, $uid, $enabled ? '+' : '-', true, IMAP::ST_UID)->validate();
    }

    public function flag(array $account, int $uid, string $folder, string $flag, bool $enabled): void
    {
        $this->connected($account, function ($client) use ($uid, $folder, $flag, $enabled) {
            $mailbox = $this->required($this->discover($client), $folder);
            $client->openFolder($mailbox->path);
            $this->ensureExists($client, $uid);
            $this->storeFlag($client, $uid, $flag, $enabled);
        });
    }

    private function required(array $folders, string $id): Folder
    {
        return $folders[$id] ?? throw new RuntimeException("The {$id} folder could not be found.");
    }

    private function ensureExists(Client $client, int $uid): void
    {
        $uids = $client->getConnection()->search(['UID', (string) $uid], IMAP::ST_UID)->validatedData();
        if (! in_array($uid, array_map('intval', $uids), true)) {
            throw new RuntimeException('Message not found.');
        }
    }

    public function move(array $account, int $uid, string $source, string $target): void
    {
        $this->connected($account, function ($client) use ($uid, $source, $target) {
            $folders = $this->discover($client);
            $from = $this->required($folders, $source);
            $to = $this->required($folders, $target);
            $client->openFolder($from->path);
            $this->ensureExists($client, $uid);
            // Use MOVE directly: the library's fallback EXPUNGE can remove unrelated messages.
            $connection = $client->getConnection();
            $connection->requestAndResponse('UID MOVE', [(string) $uid, $connection->escapeString($to->path)], true)->validate();
        });
    }

    public function delete(array $account, int $uid, string $folder): void
    {
        if (! in_array($folder, ['drafts', 'trash'], true)) {
            throw new RuntimeException('Permanent deletion is restricted to Drafts and Trash.');
        }
        $this->connected($account, function ($client) use ($uid, $folder) {
            $mailbox = $this->required($this->discover($client), $folder);
            $client->openFolder($mailbox->path);
            $this->ensureExists($client, $uid);
            $capabilities = array_map('strtoupper', $client->getConnection()->getCapabilities()->validatedData());
            if (! in_array('UIDPLUS', $capabilities, true)) {
                throw new RuntimeException('UIDPLUS is required for safe permanent deletion.');
            }
            $this->storeFlag($client, $uid, 'Deleted', true);
            $client->getConnection()->requestAndResponse('UID EXPUNGE', [(string) $uid])->validate();
        });
    }

    protected function draftFiles(array $account, ?int $uid): array
    {
        if ($uid === null) {
            return [];
        }

        return $this->connected($account, function ($client) use ($uid) {
            $folder = $this->required($this->discover($client), 'drafts');
            $client->openFolder($folder->path);
            $message = $this->rawMessage($client, $uid);
            if (! $message) {
                throw new RuntimeException('The original draft could not be found.');
            }

            return $this->files($message);
        });
    }

    public function mergeAttachments(array $saved, array $uploaded): array
    {
        $byFilename = [];
        foreach ($saved as $file) {
            $byFilename[mb_strtolower($file['filename'])] = $file;
        }
        foreach ($uploaded as $file) {
            $name = $file->getClientOriginalName();
            $byFilename[mb_strtolower($name)] = ['filename' => $name, 'contentType' => $file->getMimeType() ?: 'application/octet-stream', 'content' => $file->getContent()];
        }
        $saved = array_values($byFilename);
        if (count($saved) > 5 || array_sum(array_map(fn ($f) => strlen($f['content']), $saved)) > 20 * 1024 * 1024 ||
            count(array_filter($saved, fn ($f) => strlen($f['content']) > 10 * 1024 * 1024))) {
            throw new RuntimeException('The saved and uploaded attachments exceed the attachment limits.');
        }

        return $saved;
    }

    protected function compose(array $account, array $options, bool $draft = false): Email
    {
        $email = (new Email)->from($account['email'])->subject($options['subject'] ?: ($draft ? '' : '(No subject)'))->text($options['text']);
        if (! empty($options['html'])) {
            $email->html($this->sanitize($options['html']));
        }
        foreach (['to', 'cc', 'bcc'] as $field) {
            if ($options[$field]) {
                $email->$field(...$options[$field]);
            }
        }
        foreach ($this->mergeAttachments($this->draftFiles($account, $options['draftUid']), $options['attachments']) as $file) {
            $email->attach($file['content'], $file['filename'], $file['contentType']);
        }
        $email->getHeaders()->addIdHeader('Message-ID', $email->generateMessageId());

        return $email;
    }

    protected function transmit(array $account, Email $email): string
    {
        $transport = new EsmtpTransport(config('mailbox.smtp_host'), config('mailbox.smtp_port'), true);
        $transport->setUsername($account['email']);
        $transport->setPassword($account['password']);
        $transport->getStream()->setTimeout(config('mailbox.timeout'));
        $transport->getStream()->setStreamOptions(['ssl' => ['verify_peer' => true, 'verify_peer_name' => true, 'crypto_method' => STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT | STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT]]);
        try {
            $sent = $transport->send($email, Envelope::create($email));

            return $sent->getMessageId();
        } finally {
            try {
                $transport->stop();
            } catch (Throwable) { /* SMTP acceptance remains successful. */
            }
        }
    }

    protected function append(array $account, string $folder, Email $email, array $flags): ?int
    {
        return $this->connected($account, function ($client) use ($folder, $email, $flags) {
            $mailbox = $this->required($this->discover($client), $folder);
            $client->openFolder($mailbox->path);
            $raw = $this->mailboxCopy($email);
            $mailbox->appendMessage($raw, $flags, Carbon::now());
            $connection = $client->getConnection();
            $messageId = $email->getHeaders()->get('Message-ID')->getBodyAsString();
            try {
                $uids = $connection->search(['HEADER', 'Message-ID', $connection->escapeString($messageId)], IMAP::ST_UID)->validatedData();

                return count($uids) === 1 ? (int) reset($uids) : null;
            } catch (Throwable $e) {
                Log::warning('Mailbox copy saved; UID could not be resolved', ['exception' => $e::class]);

                return null;
            }
        });
    }

    protected function mailboxCopy(Email $email): string
    {
        // Bcc belongs in the user's private Sent/Drafts copy, never in SMTP wire headers.
        $headers = $email->getPreparedHeaders();
        if ($email->getBcc()) {
            $headers->addMailboxListHeader('Bcc', $email->getBcc());
        }

        return $headers->toString().$email->getBody()->toString();
    }

    public function send(array $account, array $options): array
    {
        $email = $this->compose($account, $options);
        $messageId = $this->transmit($account, $email);
        $sentCopySaved = false;
        try {
            $this->append($account, 'sent', $email, ['\\Seen']);
            $sentCopySaved = true;
        } catch (Throwable $e) {
            Log::warning('SMTP accepted message; Sent copy failed', ['exception' => $e::class]);
        }

        return ['messageId' => $messageId, 'sentCopySaved' => $sentCopySaved];
    }

    public function saveDraft(array $account, array $options): array
    {
        $email = $this->compose($account, $options, true);
        $uid = $this->append($account, 'drafts', $email, ['\\Draft']);
        $replaced = false;
        if ($options['draftUid'] && $uid !== null) {
            try {
                $this->delete($account, $options['draftUid'], 'drafts');
                $replaced = true;
            } catch (Throwable $e) {
                Log::warning('Replacement draft saved; old draft retained', ['exception' => $e::class]);
            }
        }

        return ['uid' => $uid, 'previousDraftReplaced' => $replaced];
    }
}
