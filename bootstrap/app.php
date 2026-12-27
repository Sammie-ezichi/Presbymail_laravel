<?php

use App\Http\Middleware\MailHeaders;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
    )
    ->withMiddleware(function (Middleware $middleware) {
        $middleware->web(append: [MailHeaders::class]);
        $middleware->trimStrings(except: ['message']);
    })
    ->withExceptions(function (Exceptions $exceptions) {
        $exceptions->shouldRenderJsonWhen(fn ($request) => $request->is('api/*') || $request->expectsJson());
        $exceptions->render(function (ValidationException $e, $request) {
            if ($request->is('api/*')) {
                return response()->json(['error' => collect($e->errors())->flatten()->first()], 400);
            }
        });
        $exceptions->render(function (HttpExceptionInterface $e, $request) {
            if ($request->is('api/*')) {
                $message = match ($e->getStatusCode()) {
                    419 => 'Your session token has expired. Refresh the page and sign in again.',
                    429 => 'Too many requests. Please try again later.',
                    413 => 'The upload exceeds the server request size limit.',
                    default => $e->getStatusCode() >= 500 ? 'An unexpected server error occurred.' : ($e->getMessage() ?: 'Request failed.'),
                };

                return response()->json(['error' => $message], $e->getStatusCode(), $e->getHeaders());
            }
        });
        $exceptions->render(function (Throwable $e, $request) {
            if ($e instanceof HttpResponseException) {
                return $e->getResponse();
            }
            if ($request->is('api/*')) {
                return response()->json(['error' => 'An unexpected server error occurred.'], 500);
            }
        });
    })->create();
