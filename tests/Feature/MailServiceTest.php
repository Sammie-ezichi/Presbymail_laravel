<?php

namespace Tests\Feature;

use App\Services\MailService;
use Illuminate\Http\UploadedFile;
use Mockery;
use Symfony\Component\Mime\Email;
use Tests\TestCase;
use Webklex\PHPIMAP\Client;
use Webklex\PHPIMAP\Config;
use Webklex\PHPIMAP\Connection\Protocols\ImapProtocol;
use Webklex\PHPIMAP\Connection\Protocols\Response;
use Webklex\PHPIMAP\IMAP;
use Webklex\PHPIMAP\Message;

class MailServiceTest extends TestCase
{
    private array $account = ['email' => 'office@pcnonline.ng', 'password' => 'secret'];

    private function response(mixed $data): Response
    {
        return Response::empty()->setResult($data)->setCanBeEmpty(true);
    }

    private function fixture(array $listed = []): array
    {
        $protocol = Mockery::mock(ImapProtocol::class);
        $client = Mockery::mock(Client::class);
        $client->shouldReceive('connect')->andReturnSelf();
        $client->shouldReceive('disconnect')->atLeast()->once()->andReturnSelf();
        $client->shouldReceive('getConnection')->andReturn($protocol);
        $client->shouldReceive('getDefaultEvents')->andReturn([]);
        $protocol->shouldReceive('folders')->with('', '*')->andReturn($this->response($listed));
        $service = new class($client) extends MailService
        {
            public function __construct(private Client $fixtureClient) {}

            protected function client(array $account): Client
            {
                return $this->fixtureClient;
            }

            public function parserConfig(): Config
            {
                return $this->imapConfig();
            }
        };
        $client->shouldReceive('getConfig')->andReturn($service->parserConfig());

        return [$service, $client, $protocol];
    }

    private function listed(string $path = 'INBOX', array $flags = []): array
    {
        return [$path => ['delimiter' => '/', 'flags' => $flags]];
    }

    private function row(int $uid, string $subject = 'Test'): array
    {
        return ['UID' => $uid, 'BODY[HEADER]' => "From: Church Office <office@pcnonline.ng>\r\nTo: User <user@example.com>\r\nSubject: $subject\r\nDate: Sun, 27 Dec 2026 12:00:00 +0100\r\n\r\n",
            'INTERNALDATE' => '27-Dec-2026 12:00:00 +0100', 'FLAGS' => ['\\Flagged']];
    }

    public function test_folder_special_use_flags_take_precedence_over_names(): void
    {
        [$service] = $this->fixture($this->listed('Archive', ['\\Sent']) + $this->listed('Sent') + $this->listed());
        $folders = $service->folders($this->account);
        $sent = array_values(array_filter($folders, fn ($f) => $f['id'] === 'sent'))[0];
        $this->assertSame('Archive', $sent['path']);
        $this->assertSame('\\Sent', $sent['specialUse']);
    }

    public function test_folder_page_uses_sequence_cursor_and_fetches_headers_without_marking_read(): void
    {
        [$service, $client, $protocol] = $this->fixture($this->listed());
        $client->shouldReceive('openFolder')->with('INBOX')->andReturn(['exists' => 60]);
        $protocol->shouldReceive('fetch')->once()->with(['UID', 'BODY.PEEK[HEADER]', 'FLAGS', 'INTERNALDATE'], 1, 30, IMAP::ST_MSGN)
            ->andReturn($this->response([1 => $this->row(101), 30 => $this->row(130)]));
        $protocol->shouldNotReceive('store');
        $page = $service->page($this->account, 'inbox', 31);
        $this->assertSame([130, 101], array_column($page['messages'], 'uid'));
        $this->assertSame('Church Office', $page['messages'][0]['fromName']);
        $this->assertSame('user@example.com', $page['messages'][0]['to']);
        $this->assertTrue($page['messages'][0]['unread']);
        $this->assertTrue($page['messages'][0]['starred']);
        $this->assertFalse($page['hasMore']);
        $this->assertSame(1, $page['nextBefore']);
    }

    public function test_missing_optional_folder_is_an_empty_page(): void
    {
        [$service] = $this->fixture($this->listed());
        $this->assertSame(['messages' => [], 'hasMore' => false, 'nextBefore' => null], $service->page($this->account, 'drafts', null));
    }

    public function test_mailbox_headers_decode_folded_mime_words_and_non_utf8_charsets(): void
    {
        [$service, $client, $protocol] = $this->fixture($this->listed());
        $client->shouldReceive('openFolder')->with('INBOX')->andReturn(['exists' => 2]);
        $subject = '=?UTF-8?B?'.base64_encode('Parish news ')."?=\r\n\t".
            '=?UTF-8?B?'.base64_encode('— Sunday').'?=';
        $encoded = $this->row(7, $subject);
        $encoded['BODY[HEADER]'] = str_replace('Church Office', '=?UTF-8?B?'.base64_encode('Église Office').'?=', $encoded['BODY[HEADER]']);
        $protocol->shouldReceive('fetch')->andReturn($this->response([
            1 => $encoded, 2 => $this->row(8, '=?ISO-8859-1?Q?Caf=E9_meeting?='),
        ]));

        $messages = $service->page($this->account, 'inbox', null)['messages'];

        $this->assertSame('Café meeting', $messages[0]['subject']);
        $this->assertSame('Parish news — Sunday', $messages[1]['subject']);
        $this->assertSame('Église Office', $messages[1]['fromName']);
    }

    public function test_html_email_styles_are_inlined_and_sanitized(): void
    {
        $html = '<html><head><style>
            .layout { width: 600px; border-collapse: separate; }
            .copy { color: #123456; padding: 20px; line-height: 24px; }
            .unsafe { background-image: url(javascript:alert(1)); }
            </style></head><body><table class="layout"><tr>
            <td class="copy unsafe" onclick="alert(1)">Café update<script>alert(1)</script>
            <a href="javascript:alert(1)">Read</a></td></tr></table></body></html>';

        $clean = (new MailService)->sanitize($html);

        $this->assertStringContainsString('width:600px', str_replace(' ', '', $clean));
        $this->assertStringContainsString('border-collapse:separate', str_replace(' ', '', $clean));
        $this->assertStringContainsString('padding:20px', str_replace(' ', '', $clean));
        $this->assertStringContainsString('line-height:24px', str_replace(' ', '', $clean));
        $this->assertStringContainsString('Café update', $clean);
        $this->assertStringNotContainsString('<style', $clean);
        $this->assertStringNotContainsString('<script', $clean);
        $this->assertStringNotContainsString('onclick', $clean);
        $this->assertStringNotContainsString('javascript:', $clean);
    }

    public function test_reading_encoded_multipart_mail_keeps_the_html_layout(): void
    {
        foreach (['base64', 'quoted-printable'] as $encoding) {
            [$service, $client, $protocol] = $this->fixture($this->listed());
            $html = '<html><head><style>.copy { padding: 16px; color: #123456; }</style></head>'.
                '<body><table><tr><td class="copy">Café newsletter</td></tr></table></body></html>';
            $body = $encoding === 'base64' ? chunk_split(base64_encode($html)) : quoted_printable_encode($html);
            $raw = "From: sender@example.com\r\nTo: office@pcnonline.ng\r\n".
                'Subject: =?UTF-8?B?'.base64_encode('Café newsletter')."?=\r\n".
                "Date: Sun, 27 Dec 2026 12:00:00 +0100\r\nMIME-Version: 1.0\r\n".
                "Content-Type: multipart/alternative; boundary=mail-test\r\n\r\n".
                "--mail-test\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nPlain version\r\n".
                "--mail-test\r\nContent-Type: text/html; charset=UTF-8\r\n".
                "Content-Transfer-Encoding: {$encoding}\r\n\r\n{$body}\r\n--mail-test--\r\n";
            $client->shouldReceive('openFolder')->with('INBOX')->andReturn([]);
            $protocol->shouldReceive('fetch')->with(['UID', 'BODY.PEEK[]'], [7], null, IMAP::ST_UID)
                ->andReturn($this->response([7 => ['UID' => 7, 'BODY[]' => $raw]]));
            $protocol->shouldReceive('store')->with(['\\Seen'], 7, 7, '+', true, IMAP::ST_UID)
                ->andReturn($this->response(true));

            $message = $service->message($this->account, 7, 'inbox');

            $this->assertSame('Café newsletter', $message['subject']);
            $this->assertSame('Plain version', trim($message['text']));
            $this->assertStringContainsString('Café newsletter', $message['html']);
            $this->assertStringContainsString('padding:16px', str_replace(' ', '', $message['html']));
            $this->assertStringContainsString('<table', $message['html']);
        }
    }

    public function test_search_escapes_text_and_uses_uid_cursor(): void
    {
        [$service, $client, $protocol] = $this->fixture($this->listed());
        $client->shouldReceive('openFolder')->with('INBOX')->andReturn([]);
        $protocol->shouldReceive('escapeString')->with('a "quote"')->andReturn('"a \\"quote\\""');
        $protocol->shouldReceive('search')->with(['TEXT', '"a \\"quote\\""'], IMAP::ST_UID)->andReturn($this->response([10, 20, 30]));
        $protocol->shouldReceive('fetch')->with(Mockery::any(), [20, 10], null, IMAP::ST_UID)
            ->andReturn($this->response([10 => $this->row(10), 20 => $this->row(20)]));
        $this->assertSame([20, 10], array_column($service->search($this->account, 'inbox', 'a "quote"', 30)['messages'], 'uid'));
    }

    public function test_starred_cursor_preserves_messages_sharing_uids_in_different_folders(): void
    {
        [$service, $client, $protocol] = $this->fixture($this->listed() + $this->listed('Sent', ['\\Sent']));
        $client->shouldReceive('openFolder')->andReturn([]);
        $protocol->shouldReceive('search')->with(['FLAGGED'], IMAP::ST_UID)->andReturn($this->response(range(1, 31)));
        $protocol->shouldReceive('fetch')->andReturnUsing(fn ($items, $uids) => $this->response([$uids[0] => $this->row($uids[0])]));
        $first = $service->starred($this->account, null);
        $second = $service->starred($this->account, $first['nextBefore']);
        $third = $service->starred($this->account, $second['nextBefore']);
        $all = [...$first['messages'], ...$second['messages'], ...$third['messages']];
        $keys = array_map(fn ($m) => $m['folder'].':'.$m['uid'], $all);
        $this->assertCount(62, $keys);
        $this->assertCount(62, array_unique($keys));
        $this->assertFalse($third['hasMore']);
    }

    public function test_reading_a_message_parses_mime_sanitizes_html_and_sets_seen(): void
    {
        [$service, $client, $protocol] = $this->fixture($this->listed());
        $email = (new Email)->from('sender@example.com')->to('office@pcnonline.ng')->subject('Message')->text('Plain body')
            ->html('<p>Hello<script>alert(1)</script><img src="x" onerror="alert(2)"></p>')->attach('contents', 'file.txt', 'text/plain');
        $client->shouldReceive('openFolder')->with('INBOX')->andReturn([]);
        $protocol->shouldReceive('fetch')->with(['UID', 'BODY.PEEK[]'], [7], null, IMAP::ST_UID)
            ->andReturn($this->response([7 => ['UID' => 7, 'BODY[]' => $email->toString()]]));
        $protocol->shouldReceive('store')->once()->with(['\\Seen'], 7, 7, '+', true, IMAP::ST_UID)->andReturn($this->response(true));
        $message = $service->message($this->account, 7, 'inbox');
        $this->assertSame('Plain body', $message['text']);
        $this->assertStringNotContainsString('<script', $message['html']);
        $this->assertStringNotContainsString('onerror', $message['html']);
        $this->assertSame('file.txt', $message['attachments'][0]['filename']);
        $this->assertSame(8, $message['attachments'][0]['size']);
    }

    public function test_permanent_delete_expunge_is_scoped_to_one_uid(): void
    {
        [$service, $client, $protocol] = $this->fixture($this->listed('Trash', ['\\Trash']));
        $client->shouldReceive('openFolder')->with('Trash')->andReturn([]);
        $protocol->shouldReceive('search')->with(['UID', '7'], IMAP::ST_UID)->andReturn($this->response([7]));
        $protocol->shouldReceive('getCapabilities')->andReturn($this->response(['IMAP4rev1', 'UIDPLUS']));
        $protocol->shouldReceive('store')->once()->with(['\\Deleted'], 7, 7, '+', true, IMAP::ST_UID)->andReturn($this->response(true));
        $protocol->shouldReceive('requestAndResponse')->once()->with('UID EXPUNGE', ['7'])->andReturn($this->response(true));
        $protocol->shouldNotReceive('expunge');
        $service->delete($this->account, 7, 'trash');
    }

    public function test_missing_uidplus_refuses_deletion_before_setting_deleted(): void
    {
        [$service, $client, $protocol] = $this->fixture($this->listed('Trash', ['\\Trash']));
        $client->shouldReceive('openFolder')->andReturn([]);
        $protocol->shouldReceive('search')->andReturn($this->response([7]));
        $protocol->shouldReceive('getCapabilities')->andReturn($this->response(['IMAP4rev1']));
        $protocol->shouldNotReceive('store');
        $this->expectException(\RuntimeException::class);
        $this->expectExceptionMessage('UIDPLUS');
        $service->delete($this->account, 7, 'trash');
    }

    public function test_move_uses_uid_move_without_global_expunge(): void
    {
        [$service, $client, $protocol] = $this->fixture($this->listed() + $this->listed('Trash', ['\\Trash']));
        $client->shouldReceive('openFolder')->with('INBOX')->andReturn([]);
        $protocol->shouldReceive('search')->with(['UID', '7'], IMAP::ST_UID)->andReturn($this->response([7]));
        $protocol->shouldReceive('escapeString')->with('Trash')->andReturn('"Trash"');
        $protocol->shouldReceive('requestAndResponse')->once()->with('UID MOVE', ['7', '"Trash"'], true)->andReturn($this->response(true));
        $protocol->shouldNotReceive('expunge');
        $service->move($this->account, 7, 'inbox', 'trash');
    }

    public function test_attachment_merge_retains_saved_files_and_replaces_matching_names(): void
    {
        $files = (new MailService)->mergeAttachments([
            ['filename' => 'old.txt', 'content' => 'old'], ['filename' => 'keep.txt', 'content' => 'keep'],
        ], [UploadedFile::fake()->createWithContent('OLD.txt', 'new')]);
        $this->assertSame(['OLD.txt', 'keep.txt'], array_column($files, 'filename'));
        $this->assertSame('new', $files[0]['content']);
    }

    private function lifecycleService(): MailService
    {
        return new class extends MailService
        {
            public array $events = [];

            public bool $appendFails = false;

            public bool $sendFails = false;

            public bool $deleteFails = false;

            public ?int $appendedUid = 99;

            protected function draftFiles(array $account, ?int $uid): array
            {
                return [];
            }

            protected function transmit(array $account, Email $email): string
            {
                $this->events[] = 'smtp';
                if ($this->sendFails) {
                    throw new \RuntimeException('smtp failure');
                }

                return 'id@example.com';
            }

            protected function append(array $account, string $folder, Email $email, array $flags): ?int
            {
                $this->events[] = 'append:'.$folder;
                if ($this->appendFails) {
                    throw new \RuntimeException('append failure');
                }

                return $this->appendedUid;
            }

            public function delete(array $account, int $uid, string $folder): void
            {
                $this->events[] = 'delete:'.$folder;
                if ($this->deleteFails) {
                    throw new \RuntimeException('delete failure');
                }
            }

            public function privateCopy(Email $email): string
            {
                return $this->mailboxCopy($email);
            }

            public function composed(array $account, array $options, bool $draft): Email
            {
                return $this->compose($account, $options, $draft);
            }
        };
    }

    private function composeOptions(): array
    {
        return ['to' => [], 'cc' => [], 'bcc' => [], 'subject' => '', 'text' => '', 'draftUid' => 7, 'attachments' => []];
    }

    public function test_rich_composition_preserves_formatting_in_sent_and_draft_mime_and_removes_scripts(): void
    {
        $service = $this->lifecycleService();
        $options = array_replace($this->composeOptions(), [
            'to' => ['one@example.com'], 'text' => "Hello parish\nFirst item",
            'html' => '<p><strong>Hello</strong> <em>parish</em> <u>news</u></p>'.
                '<ul><li>First item</li></ul><script>alert(1)</script><img src="x" onerror="alert(1)">',
        ]);
        foreach ([false, true] as $draft) {
            $email = $service->composed($this->account, $options, $draft);
            $parsed = Message::fromString($service->privateCopy($email), Config::make(['options' => ['rfc822' => false]]));
            $this->assertSame($options['text'], str_replace("\r\n", "\n", $parsed->getTextBody()));
            $html = $parsed->getHTMLBody();
            $this->assertStringContainsString('<strong>Hello</strong>', $html);
            $this->assertStringContainsString('<em>parish</em>', $html);
            $this->assertStringContainsString('<ul><li>First item</li></ul>', $html);
            $this->assertStringNotContainsString('<script', $html);
            $this->assertStringNotContainsString('onerror', $html);
        }
    }

    public function test_smtp_acceptance_stays_successful_when_sent_append_fails(): void
    {
        $service = $this->lifecycleService();
        $service->appendFails = true;
        $result = $service->send($this->account, $this->composeOptions());
        $this->assertSame(['smtp', 'append:sent'], $service->events);
        $this->assertFalse($result['sentCopySaved']);
    }

    public function test_smtp_failure_never_appends_a_sent_copy(): void
    {
        $service = $this->lifecycleService();
        $service->sendFails = true;
        try {
            $service->send($this->account, $this->composeOptions());
            $this->fail('SMTP failure expected');
        } catch (\RuntimeException) {
            $this->assertSame(['smtp'], $service->events);
        }
    }

    public function test_draft_replacement_saves_before_delete_and_preserves_old_on_failure(): void
    {
        $service = $this->lifecycleService();
        $service->deleteFails = true;
        $result = $service->saveDraft($this->account, $this->composeOptions());
        $this->assertSame(['append:drafts', 'delete:drafts'], $service->events);
        $this->assertSame(99, $result['uid']);
        $this->assertFalse($result['previousDraftReplaced']);
    }

    public function test_unknown_new_draft_uid_keeps_old_draft(): void
    {
        $service = $this->lifecycleService();
        $service->appendedUid = null;
        $result = $service->saveDraft($this->account, $this->composeOptions());
        $this->assertSame(['append:drafts'], $service->events);
        $this->assertFalse($result['previousDraftReplaced']);
    }

    public function test_blank_draft_and_bcc_serialize_for_private_copy_without_leaking_on_wire(): void
    {
        $service = $this->lifecycleService();
        $blank = (new Email)->from('office@pcnonline.ng')->text('');
        $this->assertStringContainsString('From:', $service->privateCopy($blank));
        $email = (new Email)->from('office@pcnonline.ng')->to('one@example.com')->bcc('hidden@example.com')->text('hello');
        $this->assertStringNotContainsString('Bcc:', $email->toString());
        $parsed = Message::fromString($service->privateCopy($email), Config::make(['options' => ['rfc822' => false]]));
        $this->assertSame('hidden@example.com', (string) $parsed->bcc);
    }
}
