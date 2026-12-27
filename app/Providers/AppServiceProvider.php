<?php

namespace App\Providers;

use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register any application services.
     */
    public function register(): void
    {
        //
    }

    /**
     * Bootstrap any application services.
     */
    public function boot(): void
    {
        RateLimiter::for('mail-login', fn ($request) => Limit::perMinutes(15, 10)->by($request->ip()));
        RateLimiter::for('mail-send', fn ($request) => Limit::perHour(20)->by($request->ip())
            ->response(fn ($request, $headers) => response()->json([
                'error' => 'You have reached the sending limit. Please try again later.',
            ], 429, $headers)));
    }
}
