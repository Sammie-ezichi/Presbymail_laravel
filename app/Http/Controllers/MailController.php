<?php

namespace App\Http\Controllers;

use App\Services\MailService;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Throwable;

class MailController extends Controller
{
    public function __construct(private MailService $mail) {}

    public function health()
    {
        return response()->json(['status' => 'success', 'message' => 'PCN Institutional Mail backend is running.']);
    }

    public function login(Request $request)
    {
        $request->validate(['email' => 'required|string', 'password' => 'required|string']);
        $email = strtolower(trim($request->input('email')));
        $domain = preg_quote(config('mailbox.domain'), '/');
        if (! preg_match('/^[^@\s]+@'.$domain.'$/i', $email)) {
            throw ValidationException::withMessages(['email' => 'Please use your @'.config('mailbox.domain').' institutional email address.']);
        }
        try {
            $this->mail->verify(['email' => $email, 'password' => $request->input('password')]);
        } catch (Throwable $e) {
            Log::warning('Mailbox login failed', ['exception' => $e::class]);

            return response()->json(['error' => 'Unable to sign in. Please check your email and password.'], 401);
        }
        $request->session()->regenerate();
        $request->session()->put('mailbox', ['email' => $email, 'password' => $request->input('password')]);

        return $this->success(['message' => 'Login successful.', 'email' => $email]);
    }

    public function logout(Request $request)
    {
        $request->session()->invalidate();
        $request->session()->regenerateToken();

        return $this->success(['message' => 'You have signed out.']);
    }

    public function folders(Request $request)
    {
        return $this->attempt(fn () => ['folders' => $this->mail->folders($this->account($request))], 'Unable to retrieve your mailbox folders.');
    }

    public function inbox(Request $request)
    {
        return $this->page($request, 'inbox');
    }

    public function sent(Request $request)
    {
        return $this->page($request, 'sent');
    }

    public function folder(Request $request, string $folder)
    {
        $folder = strtolower($folder);
        abort_unless(in_array($folder, ['drafts', 'spam', 'trash'], true), 400, 'Please select a supported additional mailbox folder.');

        return $this->page($request, $folder);
    }

    private function page(Request $request, string $folder)
    {
        $before = $this->before($request);

        return $this->attempt(fn () => [
            'email' => $this->account($request)['email'],
            ...($folder === 'inbox' || $folder === 'sent' ? [] : ['folder' => $folder]),
            ...$this->mail->page($this->account($request), $folder, $before),
        ], "Unable to retrieve your {$folder} messages.");
    }

    public function search(Request $request)
    {
        $request->validate(['q' => 'required|string|max:200']);
        $query = trim($request->input('q'));
        abort_if($query === '', 400, 'Please enter something to search for.');
        $folder = $this->requestedFolder($request->query('folder'));
        $before = $this->before($request);

        return $this->attempt(fn () => [
            'email' => $this->account($request)['email'], 'query' => $query, 'folder' => $folder,
            ...$this->mail->search($this->account($request), $folder, $query, $before),
        ], 'Unable to search this mailbox. Please try again.');
    }

    public function starred(Request $request)
    {
        $before = $request->query('before');
        abort_unless($before === null || (is_string($before) && preg_match('/^[1-9][0-9]{0,15}(?::(?:inbox|sent|drafts|spam|trash))?$/', $before)), 400, 'Invalid message page reference.');

        return $this->attempt(fn () => [
            'email' => $this->account($request)['email'],
            ...$this->mail->starred($this->account($request), $before),
        ], 'Unable to retrieve your starred messages.');
    }

    public function message(Request $request, string $uid)
    {
        $uid = $this->uid($uid);
        $folder = $this->requestedFolder($request->query('folder'));

        return $this->attempt(function () use ($request, $uid, $folder) {
            $message = $this->mail->message($this->account($request), $uid, $folder);
            abort_if($message === null, 404, 'This message could not be found.');

            return ['message' => $message];
        }, 'Unable to open this email.');
    }

    public function attachment(Request $request, string $uid, string $index)
    {
        $uid = $this->uid($uid);
        abort_unless(ctype_digit($index) && (float) $index <= PHP_INT_MAX, 400, 'Invalid attachment reference.');
        $folder = $this->requestedFolder($request->query('folder'));

        return $this->attempt(function () use ($request, $uid, $index, $folder) {
            $file = $this->mail->attachment($this->account($request), $uid, (int) $index, $folder);
            abort_if($file === null, 404, 'Attachment not found.');
            $name = preg_replace('/[\x00-\x1f\x7f"\\\\\/]/u', '_', $file['filename']) ?: 'attachment';

            return response($file['content'])->withHeaders([
                'Content-Type' => 'application/octet-stream',
                'Content-Disposition' => "attachment; filename=\"attachment\"; filename*=UTF-8''".rawurlencode($name),
                'Content-Length' => strlen($file['content']),
                'Cache-Control' => 'private, no-store',
            ]);
        }, 'Unable to download this attachment.');
    }

    public function send(Request $request)
    {
        $options = $this->compose($request, true);

        return $this->attempt(function () use ($request, $options) {
            $result = $this->mail->send($this->account($request), $options);
            $draftDeleted = null;
            if ($options['draftUid']) {
                try {
                    $this->mail->delete($this->account($request), $options['draftUid'], 'drafts');
                    $draftDeleted = true;
                } catch (Throwable $e) {
                    $draftDeleted = false;
                    Log::warning('Message sent; old draft could not be removed', ['exception' => $e::class]);
                }
            }
            $message = $result['sentCopySaved']
                ? 'Your email has been sent and saved in Sent.'
                : 'Your email has been sent, but the Sent copy could not be saved.';
            if ($draftDeleted === true) {
                $message .= ' The saved draft was removed.';
            }
            if ($draftDeleted === false) {
                $message .= ' The original draft could not be removed and remains in Drafts.';
            }

            return [...$result, 'message' => $message, 'draftDeleted' => $draftDeleted];
        }, 'Your email could not be sent. Please check your connection and try again.');
    }

    public function saveDraft(Request $request)
    {
        $options = $this->compose($request, false);

        return $this->attempt(function () use ($request, $options) {
            $result = $this->mail->saveDraft($this->account($request), $options);

            return [...$result, 'message' => $options['draftUid']
                ? ($result['previousDraftReplaced'] ? 'Your draft has been updated.' : 'Your draft has been saved. The previous draft remains in Drafts.')
                : 'Your draft has been saved.'];
        }, 'Your draft could not be saved. Please try again.');
    }

    public function deleteDraft(Request $request, string $uid)
    {
        $uid = $this->uid($uid);

        return $this->attempt(function () use ($request, $uid) {
            $this->mail->delete($this->account($request), $uid, 'drafts');

            return ['message' => 'Draft deleted.'];
        }, 'Unable to delete this draft.');
    }

    public function readStatus(Request $request, string $uid)
    {
        return $this->flag($request, $uid, 'read', 'Seen');
    }

    public function star(Request $request, string $uid)
    {
        return $this->flag($request, $uid, 'starred', 'Flagged');
    }

    private function flag(Request $request, string $uid, string $field, string $flag)
    {
        $uid = $this->uid($uid);
        $folder = $this->requestedFolder($request->input('folder'));
        abort_unless(is_bool($request->input($field)), 400, 'Please provide a supported folder and boolean status.');
        $value = $request->input($field);

        return $this->attempt(function () use ($request, $uid, $folder, $flag, $field, $value) {
            $this->mail->flag($this->account($request), $uid, $folder, $flag, $value);

            return [$field => $value, ...($field === 'starred' ? [
                'message' => $value ? 'Email added to Starred.' : 'Email removed from Starred.',
            ] : [])];
        }, "Unable to update this email's status.");
    }

    public function trash(Request $request, string $uid)
    {
        $folder = $this->requestedFolder($request->input('folder'));
        abort_if($folder === 'trash', 400, 'This email is already in Trash.');

        return $this->move($request, $uid, $folder, 'trash', 'Email moved to Trash.');
    }

    public function restoreSpam(Request $request, string $uid)
    {
        return $this->move($request, $uid, 'spam', 'inbox', 'Email restored to Inbox.');
    }

    public function restoreTrash(Request $request, string $uid)
    {
        return $this->move($request, $uid, 'trash', 'inbox', 'Email restored to Inbox.');
    }

    private function move(Request $request, string $uid, string $source, string $target, string $message)
    {
        $uid = $this->uid($uid);

        return $this->attempt(function () use ($request, $uid, $source, $target, $message) {
            $this->mail->move($this->account($request), $uid, $source, $target);

            return ['message' => $message];
        }, 'Unable to move this email.');
    }

    public function permanent(Request $request, string $uid)
    {
        $uid = $this->uid($uid);

        return $this->attempt(function () use ($request, $uid) {
            $this->mail->delete($this->account($request), $uid, 'trash');

            return ['message' => 'Email permanently deleted.'];
        }, 'Unable to permanently delete this email.');
    }

    private function compose(Request $request, bool $sending): array
    {
        $request->validate([
            'to' => 'nullable|string', 'cc' => 'nullable|string', 'bcc' => 'nullable|string',
            'subject' => 'nullable|string|max:200', 'message' => 'nullable|string|max:100000',
            'messageHtml' => 'nullable|string|max:400000',
            'draftUid' => 'nullable|integer|min:1|max:9007199254740991',
            'attachments' => 'sometimes|array|max:5', 'attachments.*' => 'file|max:10240',
        ]);
        $options = [];
        foreach (['to', 'cc', 'bcc'] as $field) {
            $options[$field] = array_values(array_filter(array_map(fn ($s) => strtolower(trim($s)), preg_split('/[;,]/', $request->input($field) ?? ''))));
        }
        $recipients = [...$options['to'], ...$options['cc'], ...$options['bcc']];
        foreach ($recipients as $recipient) {
            abort_unless(preg_match('/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/', $recipient), 400, 'One or more recipient email addresses are invalid.');
        }
        abort_if(count($recipients) > 50, 400, 'You can specify a maximum of 50 recipients.');
        $options['subject'] = trim($request->input('subject') ?? '');
        $options['text'] = $request->input('message') ?? '';
        $options['html'] = $request->input('messageHtml');
        $options['draftUid'] = $request->filled('draftUid') ? $this->uid((string) $request->input('draftUid')) : null;
        $options['attachments'] = $request->file('attachments', []);
        abort_if(array_sum(array_map(fn ($f) => $f->getSize(), $options['attachments'])) > 20 * 1024 * 1024, 400, 'The combined attachment size cannot exceed 20 MB.');
        if ($sending) {
            abort_if(! count($options['to']), 400, 'Please enter at least one recipient.');
            abort_if(trim($options['text']) === '', 400, 'Please write your email message.');
        }

        return $options;
    }

    private function account(Request $request): array
    {
        return $request->session()->get('mailbox');
    }

    private function uid(string $value): int
    {
        abort_unless(ctype_digit($value) && (float) $value > 0 && (float) $value <= 9007199254740991, 400, 'Invalid message reference.');

        return (int) $value;
    }

    private function before(Request $request): ?int
    {
        $value = $request->query('before');
        if ($value === null || $value === '') {
            return null;
        }
        abort_unless(is_string($value), 400, 'Invalid message page reference.');

        return $this->uid($value);
    }

    private function requestedFolder(mixed $folder): string
    {
        $folder = is_string($folder) ? strtolower($folder) : ($folder === null ? 'inbox' : '');
        abort_unless(in_array($folder, MailService::FOLDERS, true), 400, 'Unsupported mailbox folder.');

        return $folder;
    }

    private function success(array $data)
    {
        return response()->json(['status' => 'success', ...$data]);
    }

    private function attempt(Closure $operation, string $message)
    {
        try {
            $result = $operation();

            return is_array($result) ? $this->success($result) : $result;
        } catch (HttpExceptionInterface $e) {
            throw $e;
        } catch (Throwable $e) {
            Log::warning($message, ['exception' => $e::class]);

            return response()->json(['error' => $message], 502);
        }
    }
}
