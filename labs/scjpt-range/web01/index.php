<?php
$page = 'home';
?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Asterion Corp</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "Segoe UI", Arial, sans-serif; background: #0d1117; color: #c9d1d9; }
    header { background: #161b22; border-bottom: 1px solid #30363d; }
    .wrap { max-width: 980px; margin: 0 auto; padding: 0 20px; }
    header .wrap { display: flex; align-items: center; justify-content: space-between; height: 64px; }
    .brand { font-weight: 700; letter-spacing: .08em; color: #e6edf3; }
    nav a { color: #8b949e; text-decoration: none; margin-left: 18px; font-size: 14px; }
    nav a:hover { color: #e6edf3; }
    main { padding: 48px 0; }
    h1 { color: #e6edf3; font-size: 30px; margin: 0 0 12px; }
    p.lead { color: #8b949e; max-width: 620px; line-height: 1.6; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; margin-top: 32px; }
    .card { display: block; border: 1px solid #30363d; border-radius: 6px; padding: 20px; background: #161b22; color: inherit; text-decoration: none; }
    .card:hover { border-color: #58a6ff; }
    .card h2 { font-size: 16px; margin: 0 0 8px; color: #e6edf3; }
    .card p { margin: 0; font-size: 13px; color: #8b949e; line-height: 1.5; }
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
        <a href="/robots.txt">robots.txt</a>
      </nav>
    </div>
  </header>
  <main class="wrap">
    <h1>Asterion Corp Internal Systems Gateway</h1>
    <p class="lead">Corporate services for Asterion employees, partners and suppliers. This gateway fronts the public web presence for the internal segment.</p>
    <div class="cards">
      <a class="card" href="/portal/">
        <h2>Employee Portal</h2>
        <p>Staff sign-in, internal announcements and the partner document intake workflow.</p>
      </a>
      <a class="card" href="/portal/upload.php">
        <h2>Document Intake</h2>
        <p>Submit signed partner agreements and delivery notes to the corporate archive.</p>
      </a>
      <a class="card" href="/portal/">
        <h2>IT Service Desk</h2>
        <p>Raise an internal ticket for account, endpoint or mailbox support.</p>
      </a>
    </div>
  </main>
  <footer>
    <div class="wrap">Asterion Corp &mdash; internal systems gateway (WEB01). Unauthorized access is prohibited.</div>
  </footer>
</body>
</html>
