<?php

use App\Http\Controllers\MailController;
use App\Http\Middleware\RequireMailbox;
use Illuminate\Support\Facades\Route;

Route::prefix('api')->controller(MailController::class)->group(function () {
    Route::get('health', 'health');
    Route::post('login', 'login')->middleware('throttle:mail-login');
    Route::post('logout', 'logout');
    Route::middleware(RequireMailbox::class)->group(function () {
        Route::get('folders', 'folders');
        Route::get('inbox', 'inbox');
        Route::get('sent', 'sent');
        Route::get('folder/{folder}', 'folder');
        Route::get('search', 'search');
        Route::get('starred', 'starred');
        Route::get('message/{uid}', 'message');
        Route::get('message/{uid}/attachment/{index}', 'attachment');
        Route::post('send', 'send')->middleware('throttle:mail-send');
        Route::post('drafts', 'saveDraft');
        Route::delete('drafts/{uid}', 'deleteDraft');
        Route::post('message/{uid}/read-status', 'readStatus');
        Route::post('message/{uid}/star', 'star');
        Route::post('message/{uid}/delete', 'trash');
        Route::post('message/{uid}/restore-spam', 'restoreSpam');
        Route::post('message/{uid}/restore-trash', 'restoreTrash');
        Route::delete('message/{uid}/permanent', 'permanent');
    });
});
