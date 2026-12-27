<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;

class MailHeaders
{
    public function handle(Request $request, Closure $next)
    {
        if ($request->is('api/*') && $request->isJson() && strlen($request->getContent()) > 1024 * 1024) {
            return response()->json(['error' => 'The request body exceeds 1 MB.'], 413);
        }

        $response = $next($request);
        $response->headers->set('X-Content-Type-Options', 'nosniff');
        $response->headers->set('X-Frame-Options', 'SAMEORIGIN');
        $response->headers->set('Referrer-Policy', 'no-referrer');
        $response->headers->set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
        if ($request->is('api/*') || $request->is('/')) {
            $response->headers->set('Cache-Control', 'private, no-store');
        }
        if ($request->hasSession()) {
            $response->headers->set('X-CSRF-TOKEN', $request->session()->token());
        }
        if (app()->isProduction()) {
            $response->headers->set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
            $response->headers->set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: http:; frame-src 'self' about:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'");
        }

        return $response;
    }
}
