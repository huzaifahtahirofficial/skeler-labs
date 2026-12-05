<?php
declare(strict_types=1);

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    http_response_code(405);
    exit('POST required.');
}

if (!isset($_FILES['report']) || $_FILES['report']['error'] !== UPLOAD_ERR_OK) {
    http_response_code(400);
    exit('Upload failed or no file was sent.');
}

$original = (string) ($_FILES['report']['name'] ?? '');
$size = (int) ($_FILES['report']['size'] ?? 0);
$ext = strtolower(pathinfo($original, PATHINFO_EXTENSION));

// Extension blocklist. It covers the common PHP suffixes but the handler in
// apache-lab.conf executes .phtml as well, and this list never caught it.
$blocked = ['php', 'php3', 'php4', 'php5', 'phar'];
if (in_array($ext, $blocked, true)) {
    http_response_code(415);
    exit('PHP files are not allowed.');
}
if ($ext === '' || $size <= 0) {
    http_response_code(400);
    exit('A file with an extension is required.');
}
if ($size > 4 * 1024 * 1024) {
    http_response_code(413);
    exit('File is too large (4 MB limit).');
}

$uploadDir = __DIR__ . '/uploads';
if (!is_dir($uploadDir)) {
    mkdir($uploadDir, 0775, true);
}

$stored = bin2hex(random_bytes(8)) . '.' . $ext;
$dest = $uploadDir . '/' . $stored;

if (!move_uploaded_file($_FILES['report']['tmp_name'], $dest)) {
    http_response_code(500);
    exit('Could not store the upload.');
}

$url = '/uploads/' . $stored;
?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FileDrop - uploaded</title>
<style>
  :root{--bg:#08090b;--panel:#101216;--line:#2a2d33;--text:#eceded;--muted:#9aa0a8;--red:#e02424}
  body{margin:0;min-height:100vh;display:grid;place-items:center;color:var(--text);
    font-family:Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg)}
  .card{width:min(520px,92vw);background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:28px}
  h1{font-size:19px;margin:0 0 8px}
  p{color:var(--muted);font-size:13px;line-height:1.6}
  a{color:#f0a5a5}
  .mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px}
  .back{display:inline-block;margin-top:18px;color:var(--muted);text-decoration:none;font-size:12px}
</style>
</head>
<body>
  <div class="card">
    <h1>Report received</h1>
    <p>Stored as <span class="mono"><?= htmlspecialchars($stored, ENT_QUOTES) ?></span>
      from <span class="mono"><?= htmlspecialchars($original, ENT_QUOTES) ?></span>.</p>
    <p>View it at <a class="mono" href="<?= htmlspecialchars($url, ENT_QUOTES) ?>"><?= htmlspecialchars($url, ENT_QUOTES) ?></a></p>
    <a class="back" href="/">&larr; Back to FileDrop</a>
  </div>
</body>
</html>
