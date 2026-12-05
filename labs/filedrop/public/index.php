<?php
declare(strict_types=1);

$uploadDir = __DIR__ . '/uploads';
$recent = [];
if (is_dir($uploadDir)) {
    $recent = array_values(array_filter(
        scandir($uploadDir) ?: [],
        static fn (string $f): bool => $f !== '.' && $f !== '..' && $f !== '.gitkeep'
    ));
    rsort($recent);
    $recent = array_slice($recent, 0, 8);
}
?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FileDrop - Meridian field reports</title>
<style>
  :root{--bg:#08090b;--panel:#101216;--line:#2a2d33;--text:#eceded;--muted:#9aa0a8;--red:#e02424;--reddim:#7f1d1d}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;color:var(--text);font-family:Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif;
    background:radial-gradient(900px 500px at 85% -10%,#1c1214 0,transparent 60%),var(--bg)}
  a{color:#f0a5a5}
  .top{display:flex;align-items:center;justify-content:space-between;gap:16px;
    padding:16px 26px;border-bottom:1px solid var(--line);background:#0b0c0f}
  .brand{display:flex;align-items:center;gap:11px}
  .mark{width:34px;height:34px;border-radius:8px;display:grid;place-items:center;
    background:var(--red);color:#fff;font-weight:800;font-family:ui-monospace,Menlo,Consolas,monospace}
  .brand b{display:block;font-size:13px;letter-spacing:.16em}
  .brand span{display:block;font-size:11px;color:var(--muted);letter-spacing:.06em}
  .wrap{max-width:760px;margin:0 auto;padding:26px 22px 60px}
  h1{font-size:22px;margin:0 0 6px;letter-spacing:-.01em}
  .sub{color:var(--muted);font-size:13px;margin:0 0 24px;line-height:1.55}
  .panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;margin-bottom:18px;overflow:hidden}
  .panel h2{margin:0;padding:13px 18px;font-size:11px;letter-spacing:.14em;text-transform:uppercase;
    color:var(--muted);border-bottom:1px solid var(--line)}
  .body{padding:18px}
  input[type=file]{width:100%;padding:12px;border:1px dashed var(--line);border-radius:10px;background:#0a0b0e;color:var(--text)}
  button{display:inline-flex;align-items:center;height:38px;padding:0 18px;margin-top:14px;
    border:0;border-radius:8px;background:var(--red);color:#fff;font-size:13px;font-weight:600;cursor:pointer}
  button:hover{background:#c81e1e}
  #err{margin-top:12px;color:#f2b8b8;font-size:13px}
  ul{margin:0;padding:0;list-style:none;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px}
  li{padding:9px 0;border-bottom:1px solid #1b1e23}
  li:last-child{border-bottom:0}
  .muted{color:var(--muted)}
  .foot{margin-top:26px;color:#5d636b;font-size:11px;font-family:ui-monospace,Menlo,Consolas,monospace}
</style>
</head>
<body>
<div class="top">
  <div class="brand"><div class="mark">F</div>
    <div><b>FILEDROP</b><span>Meridian field reports</span></div></div>
  <div class="muted mono">portal v2.1</div>
</div>
<div class="wrap">
  <h1>Submit a field report.</h1>
  <p class="sub">Upload a photo, scan or PDF from your last site visit. Accepted types: JPG, PNG, GIF, PDF.</p>

  <div class="panel">
    <h2>Upload</h2>
    <div class="body">
      <form id="up" action="/upload.php" method="post" enctype="multipart/form-data">
        <input type="file" name="report" id="report" required>
        <button type="submit">Upload report</button>
        <div id="err" role="alert"></div>
      </form>
    </div>
  </div>

  <div class="panel">
    <h2>Recent uploads</h2>
    <div class="body">
      <?php if ($recent): ?>
        <ul>
          <?php foreach ($recent as $file): ?>
            <li><a href="/uploads/<?= htmlspecialchars(rawurlencode($file), ENT_QUOTES) ?>"><?= htmlspecialchars($file, ENT_QUOTES) ?></a></li>
          <?php endforeach; ?>
        </ul>
      <?php else: ?>
        <p class="muted">No reports yet.</p>
      <?php endif; ?>
    </div>
  </div>

  <p class="foot">filedrop &middot; uploads are scanned asynchronously</p>
</div>
<script>
  var ALLOWED = ['image/jpeg', 'image/png', 'image/gif', 'application/pdf'];
  var input = document.getElementById('report');
  var err = document.getElementById('err');

  function check() {
    var file = input.files && input.files[0];
    if (file && ALLOWED.indexOf(file.type) === -1) {
      err.textContent = 'Only JPG, PNG, GIF or PDF reports are accepted.';
      input.value = '';
      return false;
    }
    err.textContent = '';
    return true;
  }

  input.addEventListener('change', check);
  document.getElementById('up').addEventListener('submit', function (event) {
    if (!check()) event.preventDefault();
  });
</script>
</body>
</html>
