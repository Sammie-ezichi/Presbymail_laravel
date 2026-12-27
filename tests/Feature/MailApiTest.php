<?php

namespace Tests\Feature;

use App\Services\MailService;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Route;
use Mockery;
use Mockery\MockInterface;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

class MailApiTest extends TestCase
{
    private array $account = ['email' => 'office@pcnonline.ng', 'password' => '  mailbox password  '];

    private function mail(): MockInterface
    {
        $mock = Mockery::mock(MailService::class);
        $this->app->instance(MailService::class, $mock);

        return $mock;
    }

    public function test_laravel_serves_react_and_health(): void
    {
        $this->withoutVite();
        $this->get('/')->assertOk()->assertSee('id="root"', false)->assertSee('csrf-token', false);
        $this->getJson('/api/health')->assertOk()->assertJsonPath('status', 'success');
    }

    public static function protectedRoutes(): array
    {
        return array_map(fn ($route) => $route, [
            ['GET', '/api/folders'], ['GET', '/api/inbox'], ['GET', '/api/sent'],
            ['GET', '/api/folder/drafts'], ['GET', '/api/search?q=hello'], ['GET', '/api/starred'],
            ['GET', '/api/message/1'], ['GET', '/api/message/1/attachment/0'],
            ['POST', '/api/send'], ['POST', '/api/drafts'], ['DELETE', '/api/drafts/1'],
            ['POST', '/api/message/1/read-status'], ['POST', '/api/message/1/star'],
            ['POST', '/api/message/1/delete'], ['POST', '/api/message/1/restore-spam'],
            ['POST', '/api/message/1/restore-trash'], ['DELETE', '/api/message/1/permanent'],
        ]);
    }

    #[DataProvider('protectedRoutes')]
    public function test_mail_routes_require_a_session(string $method, string $url): void
    {
        $this->json($method, $url)->assertUnauthorized()->assertJsonStructure(['error']);
    }

    public function test_login_normalizes_email_preserves_password_and_logout_invalidates_session(): void
    {
        $this->mail()->shouldReceive('verify')->once()->with($this->account);
        $this->postJson('/api/login', ['email' => ' Office@PCNOnline.ng ', 'password' => $this->account['password']])
            ->assertOk()->assertJsonPath('email', $this->account['email'])->assertSessionHas('mailbox', $this->account)
            ->assertHeader('X-CSRF-TOKEN');
        $this->postJson('/api/logout')->assertOk()->assertSessionMissing('mailbox');
        $this->getJson('/api/inbox')->assertUnauthorized();
    }

    public function test_invalid_domain_and_failed_login_never_authenticate(): void
    {
        $this->mail()->shouldReceive('verify')->once()->andThrow(new \RuntimeException('private server error'));
        $this->postJson('/api/login', ['email' => 'office@example.com', 'password' => 'secret'])->assertStatus(400);
        $this->postJson('/api/login', $this->account)->assertUnauthorized()->assertDontSee('private server error')->assertSessionMissing('mailbox');
    }

    public function test_login_rate_limit_is_ten_attempts_per_fifteen_minutes(): void
    {
        for ($i = 0; $i < 10; $i++) {
            $this->postJson('/api/login', [])->assertStatus(400);
        }
        $this->postJson('/api/login', [])->assertStatus(429)->assertJsonStructure(['error'])->assertHeader('Retry-After');
    }

    public function test_pagination_search_and_starred_cursors_are_forwarded(): void
    {
        $page = ['messages' => [], 'hasMore' => false, 'nextBefore' => null];
        $mock = $this->mail();
        $mock->shouldReceive('page')->once()->with($this->account, 'inbox', 31)->andReturn($page);
        $mock->shouldReceive('search')->once()->with($this->account, 'sent', 'meeting', 51)->andReturn($page);
        $mock->shouldReceive('starred')->once()->with($this->account, '42:inbox')->andReturn($page);
        $this->withSession(['mailbox' => $this->account])->getJson('/api/inbox?before=31')->assertOk()->assertJsonPath('hasMore', false);
        $this->getJson('/api/search?folder=sent&q=meeting&before=51')->assertOk()->assertJsonPath('query', 'meeting');
        $this->getJson('/api/starred?before=42:inbox')->assertOk();
    }

    public function test_validation_rejects_bad_cursors_ids_folders_and_non_boolean_flags(): void
    {
        $this->withSession(['mailbox' => $this->account]);
        foreach (['/api/inbox?before=0', '/api/inbox?before[]=1', '/api/message/nope', '/api/message/0', '/api/message/1?folder=other', '/api/folder/inbox', '/api/search?q='] as $url) {
            $this->getJson($url)->assertStatus(400)->assertJsonStructure(['error']);
        }
        $this->postJson('/api/message/1/star', ['starred' => 'true'])->assertStatus(400);
        $this->postJson('/api/message/1/read-status', ['read' => 1])->assertStatus(400);
        $this->postJson('/api/message/1/delete', ['folder' => 'trash'])->assertStatus(400);
    }

    public function test_missing_messages_and_attachments_return_404(): void
    {
        $mock = $this->mail();
        $mock->shouldReceive('message')->with($this->account, 42, 'inbox')->andReturn(null);
        $mock->shouldReceive('attachment')->with($this->account, 42, 0, 'inbox')->andReturn(null);
        $this->withSession(['mailbox' => $this->account])->getJson('/api/message/42')->assertNotFound();
        $this->getJson('/api/message/42/attachment/0')->assertNotFound();
    }

    public function test_attachment_download_is_binary_and_sanitizes_filename(): void
    {
        $this->mail()->shouldReceive('attachment')->with($this->account, 7, 0, 'sent')->andReturn([
            'filename' => "folder/evil\r\n\"name.txt", 'content' => 'file contents',
        ]);
        $response = $this->withSession(['mailbox' => $this->account])->get('/api/message/7/attachment/0?folder=sent');
        $response->assertOk()->assertContent('file contents')->assertHeader('Content-Type', 'application/octet-stream')
            ->assertHeader('X-Content-Type-Options', 'nosniff');
        $this->assertStringNotContainsString('%0D', $response->headers->get('Content-Disposition'));
        $this->assertStringContainsString('private', $response->headers->get('Cache-Control'));
    }

    public function test_send_keeps_success_when_draft_deletion_fails_and_parses_recipients(): void
    {
        $mock = $this->mail();
        $mock->shouldReceive('send')->once()->with($this->account, Mockery::on(fn ($options) => $options['to'] === ['one@example.com', 'two@example.com'] && $options['text'] === "  body\n" && $options['draftUid'] === 42
        ))->andReturn(['messageId' => 'id@example.com', 'sentCopySaved' => false]);
        $mock->shouldReceive('delete')->once()->with($this->account, 42, 'drafts')->andThrow(new \RuntimeException('failed'));
        $this->withSession(['mailbox' => $this->account])->postJson('/api/send', [
            'to' => ' One@Example.com;two@example.com', 'message' => "  body\n", 'draftUid' => 42,
        ])->assertOk()->assertJsonPath('sentCopySaved', false)->assertJsonPath('draftDeleted', false)->assertJsonPath('status', 'success');
    }

    public function test_smtp_failure_does_not_delete_draft(): void
    {
        $mock = $this->mail();
        $mock->shouldReceive('send')->andThrow(new \RuntimeException('credentials must not leak'));
        $mock->shouldNotReceive('delete');
        $this->withSession(['mailbox' => $this->account])->postJson('/api/send', [
            'to' => 'one@example.com', 'message' => 'hello', 'draftUid' => 42,
        ])->assertStatus(502)->assertDontSee('credentials must not leak');
    }

    public function test_empty_drafts_and_multiple_uploaded_files_are_supported(): void
    {
        $mock = $this->mail();
        $mock->shouldReceive('saveDraft')->once()->with($this->account, Mockery::on(fn ($o) => $o['to'] === [] && $o['text'] === ''))
            ->andReturn(['uid' => 50, 'previousDraftReplaced' => false]);
        $mock->shouldReceive('send')->once()->with($this->account, Mockery::on(fn ($o) => count($o['attachments']) === 2))
            ->andReturn(['messageId' => 'id', 'sentCopySaved' => true]);
        $this->withSession(['mailbox' => $this->account])->postJson('/api/drafts', [])->assertOk()->assertJsonPath('uid', 50);
        $this->post('/api/send', ['to' => 'one@example.com', 'message' => 'hello', 'attachments' => [
            UploadedFile::fake()->createWithContent('one.txt', 'one'), UploadedFile::fake()->createWithContent('two.txt', 'two'),
        ]], ['Accept' => 'application/json'])->assertOk();
    }

    public function test_composition_limits_are_enforced_before_mail_access(): void
    {
        $this->withSession(['mailbox' => $this->account]);
        foreach ([[], ['to' => 'invalid', 'message' => 'hi'], ['to' => 'one@example.com'],
            ['to' => 'one@example.com', 'message' => 'hi', 'subject' => str_repeat('x', 201)],
            ['to' => 'one@example.com', 'message' => 'hi', 'messageHtml' => str_repeat('x', 400001)],
            ['to' => implode(',', array_fill(0, 51, 'one@example.com')), 'message' => 'hi'],
        ] as $data) {
            $this->postJson('/api/send', $data)->assertStatus(400);
        }
        $this->post('/api/drafts', ['attachments' => array_map(fn ($i) => UploadedFile::fake()->create("$i.txt", 1), range(1, 6))], ['Accept' => 'application/json'])->assertStatus(400);
        $this->post('/api/drafts', ['attachments' => [UploadedFile::fake()->create('big.txt', 10241)]], ['Accept' => 'application/json'])->assertStatus(400);
        $this->post('/api/drafts', ['attachments' => array_map(fn ($i) => UploadedFile::fake()->create("$i.txt", 8000), range(1, 3))], ['Accept' => 'application/json'])->assertStatus(400);
    }

    public function test_send_and_draft_accept_rich_html_with_a_plain_text_alternative(): void
    {
        $mock = $this->mail();
        $options = Mockery::on(fn ($o) => $o['text'] === 'Hello parish' && $o['html'] === '<p>Hello <strong>parish</strong></p>');
        $mock->shouldReceive('send')->once()->with($this->account, $options)
            ->andReturn(['messageId' => 'rich@example.com', 'sentCopySaved' => true]);
        $mock->shouldReceive('saveDraft')->once()->with($this->account, $options)
            ->andReturn(['uid' => 50, 'previousDraftReplaced' => false]);
        $data = ['to' => 'one@example.com', 'message' => 'Hello parish', 'messageHtml' => '<p>Hello <strong>parish</strong></p>'];
        $this->withSession(['mailbox' => $this->account])->postJson('/api/send', $data)->assertOk();
        $this->postJson('/api/drafts', $data)->assertOk();
    }

    public function test_flags_moves_and_deletes_keep_folder_scope(): void
    {
        $mock = $this->mail();
        $mock->shouldReceive('flag')->once()->with($this->account, 7, 'sent', 'Flagged', true);
        $mock->shouldReceive('flag')->once()->with($this->account, 7, 'inbox', 'Seen', false);
        $mock->shouldReceive('move')->once()->with($this->account, 7, 'sent', 'trash');
        $mock->shouldReceive('move')->once()->with($this->account, 7, 'trash', 'inbox');
        $mock->shouldReceive('move')->once()->with($this->account, 7, 'spam', 'inbox');
        $mock->shouldReceive('delete')->once()->with($this->account, 7, 'trash');
        $mock->shouldReceive('delete')->once()->with($this->account, 7, 'drafts');
        $this->withSession(['mailbox' => $this->account])->postJson('/api/message/7/star', ['folder' => 'sent', 'starred' => true])->assertOk()->assertJsonPath('starred', true);
        $this->postJson('/api/message/7/read-status', ['read' => false])->assertOk()->assertJsonPath('read', false);
        $this->postJson('/api/message/7/delete', ['folder' => 'sent'])->assertOk();
        $this->postJson('/api/message/7/restore-trash')->assertOk();
        $this->postJson('/api/message/7/restore-spam')->assertOk();
        $this->deleteJson('/api/message/7/permanent')->assertOk();
        $this->deleteJson('/api/drafts/7')->assertOk();
    }

    public function test_mutations_require_csrf_outside_testing_environment(): void
    {
        $this->app['env'] = 'local';
        $this->withSession(['_token' => 'known-token'])->postJson('/api/login', $this->account)->assertStatus(419);
        $this->mail()->shouldReceive('verify')->once()->with($this->account);
        $this->withHeaders(['X-CSRF-TOKEN' => 'known-token'])->postJson('/api/login', $this->account)->assertOk();
    }

    public function test_send_limit_is_twenty_requests_per_hour(): void
    {
        $this->withSession(['mailbox' => $this->account]);
        for ($i = 0; $i < 20; $i++) {
            $this->postJson('/api/send', [])->assertStatus(400);
        }
        $this->postJson('/api/send', [])->assertStatus(429)->assertJsonPath('error', 'You have reached the sending limit. Please try again later.');
    }

    public function test_oversized_json_is_rejected(): void
    {
        $this->withSession(['mailbox' => $this->account])->postJson('/api/drafts', ['message' => str_repeat('x', 1024 * 1024)])
            ->assertStatus(413)->assertJsonStructure(['error']);
    }

    public function test_unexpected_errors_keep_generic_error_shape(): void
    {
        Route::get('/api/test-failure', fn () => throw new \RuntimeException('private details'));
        $this->getJson('/api/test-failure')->assertStatus(500)->assertExactJson(['error' => 'An unexpected server error occurred.']);
    }
}
