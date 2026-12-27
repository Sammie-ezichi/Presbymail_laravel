<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="csrf-token" content="{{ csrf_token() }}">
    <meta name="description" content="PresbyMail — institutional mail of the Presbyterian Church of Nigeria">
    <title>PresbyMail | Presbyterian Church of Nigeria</title>
    <link rel="icon" href="/presbymail-logo.png">
    @viteReactRefresh
    @vite('resources/js/main.jsx')
</head>
<body>
    <div id="root"></div>
</body>
</html>
