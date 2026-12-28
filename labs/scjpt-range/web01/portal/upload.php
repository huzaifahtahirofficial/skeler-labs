<?php
$message = null;
$error = null;
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $field = null;
    if (isset($_FILES['document'])) {
        $field = 'document';
    } elseif (isset($_FILES['file'])) {
        $field = 'file';
    }
    if ($field === null) {
        $error = 'No file was uploaded.';
    } else {
        $file = $_FILES[$field];
        if (!empty($file['error']) && $file['error'] !== UPLOAD_ERR_OK) {
            $error = 'The upload did not complete. Please try again.';
        } else {
            $name = basename((string) $file['name']);
            if ($name === '' || $name === '.' || $name === '..') {
                $name = 'document.bin';
            }
            $dir = __DIR__ . '/uploads';
            if (!is_dir($dir)) {
                @mkdir($dir, 0775, true);
            }
            $dest = $dir . '/' . $name;
            if (move_uploaded_file($file['tmp_name'], $dest)) {
                $message = 'Document received and stored at /portal/uploads/' . $name;
            } else {
                $error = 'Unable to store the uploaded document.';
            }
        }
    }
}
?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Asterion Corp &mdash; Document Intake</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "Segoe UI", Arial, sans-serif; background: #0d1117; color: #c9d1d9; }
    .wrap { max-width: 760px; margin: 0 auto; padding: 0 20px; }
    header { background: #161b22; border-bottom: 1px solid #30363d; }
    header .wrap { display: flex; align-items: center; justify-content: space-between; height: 64px; }
    .brand { font-weight: 700; letter-spacing: .08em; color: #e6edf3; }
    nav a { color: #8b949e; text-decoration: none; margin-left: 18px; font-size: 14px; }
    nav a:hover { color: #e6edf3; }
    main { padding: 44px 0; }
    h1 { color: #e6edf3; font-size: 26px; margin: 0 0 10px; }
    p { color: #8b949e; line-height: 1.6; }
    form { border: 1px solid #30363d; border-radius: 6px; background: #161b22; padding: 22px; margin-top: 18px; }
    label { display: block; font-size: 13px; margin-bottom: 8px; color: #c9d1d9; }
    input[type=file] { width: 100%; padding: 10px; border: 1px solid #30363d; border-radius: 5px; background: #0d1117; color: #c9d1d9; }
    button { margin-top: 14px; padding: 9px 18px; border: 0; border-radius: 5px; background: #1f6feb; color: #fff; font-size: 14px; cursor: pointer; }
    .ok { border: 1px solid #238636; background: #12261e; color: #7ee787; padding: 12px; border-radius: 5px; margin-top: 18px; }
    .err { border: 1px solid #da3633; background: #2d1111; color: #ff7b72; padding: 12px; border-radius: 5px; margin-top: 18px; }
    .hint { font-size: 12px; color: #6e7681; margin-top: 10px; }
    footer { border-top: 1px solid #30363d; padding: 20px 0; color: #484f58; font-size: 12px; margin-top: 30px; }
  </style>
</head>
<body>
  <header>
    <div class="wrap">
      <div class="brand">ASTERION CORP</div>
      <nav>
        <a href="/">Home</a>
        <a href="/portal/">Employee Portal</a>
        <a href="/portal/upload.php">Document Intake</a>
      </nav>
    </div>
  </header>
  <main class="wrap">
    <h1>Partner Document Intake</h1>
    <p>Upload a signed agreement, delivery note or invoice for the corporate archive.</p>
    <?php if ($message !== null) { ?>
      <div class="ok"><?php echo htmlspecialchars($message, ENT_QUOTES); ?></div>
    <?php } ?>
    <?php if ($error !== null) { ?>
      <div class="err"><?php echo htmlspecialchars($error, ENT_QUOTES); ?></div>
    <?php } ?>
    <form action="/portal/upload.php" method="post" enctype="multipart/form-data">
      <label for="document">Select document (PDF, DOCX, XLSX, ZIP)</label>
      <input type="file" id="document" name="document">
      <button type="submit">Upload document</button>
      <div class="hint">Files are archived in the portal uploads directory for legal review.</div>
    </form>
  </main>
  <footer>
    <div class="wrap">Asterion Corp &mdash; internal use only.</div>
  </footer>
</body>
</html>
