<?php
// Router for the PHP built-in server. Existing files (including uploaded PHP
// shells under /portal/uploads) are served/executed directly.
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if ($path === false || $path === null) {
    $path = '/';
}
$path = rawurldecode($path);
if (strpos($path, "\0") !== false || strpos($path, '..') !== false) {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    echo "Bad request\n";
    return true;
}
$target = __DIR__ . $path;
if ($path !== '/' && (is_file($target) || is_dir($target))) {
    return false;
}
if ($path === '/') {
    require __DIR__ . '/index.php';
    return true;
}
http_response_code(404);
header('Content-Type: text/html; charset=utf-8');
echo "<!doctype html><html><head><title>404 - Asterion Corp</title></head><body><h1>404 Not Found</h1><p>The requested resource was not found on this server.</p></body></html>";
return true;
