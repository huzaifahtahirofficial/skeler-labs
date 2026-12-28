<?php
?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Asterion Corp &mdash; Employee Portal</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "Segoe UI", Arial, sans-serif; background: #0d1117; color: #c9d1d9; }
    .wrap { max-width: 860px; margin: 0 auto; padding: 0 20px; }
    header { background: #161b22; border-bottom: 1px solid #30363d; }
    header .wrap { display: flex; align-items: center; justify-content: space-between; height: 64px; }
    .brand { font-weight: 700; letter-spacing: .08em; color: #e6edf3; }
    nav a { color: #8b949e; text-decoration: none; margin-left: 18px; font-size: 14px; }
    nav a:hover { color: #e6edf3; }
    main { padding: 44px 0; }
    h1 { color: #e6edf3; font-size: 26px; margin: 0 0 10px; }
    p { color: #8b949e; line-height: 1.6; }
    .panel { border: 1px solid #30363d; border-radius: 6px; background: #161b22; padding: 22px; margin-top: 22px; }
    .panel h2 { font-size: 16px; margin: 0 0 8px; color: #e6edf3; }
    a.btn { display: inline-block; margin-top: 12px; padding: 9px 16px; border-radius: 5px; background: #1f6feb; color: #fff; text-decoration: none; font-size: 14px; }
    .muted { font-size: 12px; color: #6e7681; margin-top: 18px; }
    footer { border-top: 1px solid #30363d; padding: 20px 0; color: #484f58; font-size: 12px; }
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
    <h1>Employee Portal</h1>
    <p>Welcome to the Asterion Corp employee portal. Single sign-on is provided by the corporate identity provider; partner users can use the document intake workflow below.</p>
    <div class="panel">
      <h2>Partner Document Intake</h2>
      <p>Submit signed agreements, invoices and delivery documentation for archiving. Documents are stored in the portal uploads directory and reviewed by the legal operations team.</p>
      <a class="btn" href="/portal/upload.php">Open document intake &rarr;</a>
    </div>
    <div class="panel">
      <h2>Service status</h2>
      <p>All corporate services are operating normally. For support contact the IT service desk on extension 4400.</p>
    </div>
    <p class="muted">Asterion Corp internal portal v2.4 &mdash; WEB01</p>
  </main>
  <footer>
    <div class="wrap">Asterion Corp &mdash; internal use only.</div>
  </footer>
</body>
</html>
