<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;

class RequireMailbox
{
    public function handle(Request $request, Closure $next)
    {
        if (! $request->session()->has('mailbox')) {
            return response()->json(['error' => 'Your session has expired. Please sign in again.'], 401);
        }

        return $next($request);
    }
}
