'use strict';

// Skeler Labs - pixelshop
//
// Intentionally vulnerable training service: a small storefront whose cart
// lookup has no ownership check, whose internal price-sync API is protected by
// a leaked static key, and whose checkout trusts server-side prices only after
// an operator can rewrite them. The per-session proof is released on an order
// for the flagship router at zero.
//
// The process holds no credentials that outlive a session.

const fs = require('node:fs');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');

const FLAG_FILE = process.env.LAB_FLAG_FILE || '/tmp/lab-flag';

function takeFlag() {
  let raw;
  try {
    raw = fs.readFileSync(FLAG_FILE, 'utf8').trim();
  } catch (err) {
    console.error(`pixelshop: cannot read ${FLAG_FILE}: ${err.message}`);
    process.exit(1);
  }
  try {
    fs.unlinkSync(FLAG_FILE);
  } catch {
    // Already removed; nothing to clean up.
  }
  if (!/^SKLER\{[A-Za-z0-9_-]+\}$/.test(raw)) {
    console.error('pixelshop: LAB_FLAG has an invalid format');
    process.exit(1);
  }
  return raw;
}

const flag = takeFlag();
delete process.env.LAB_FLAG;

const INTERNAL_KEY = 'mrchnt-sync-2026';

const db = new DatabaseSync(':memory:');
db.exec(`
  create table products (
    id integer primary key,
    name text not null,
    sku text not null,
    price integer not null,
    blurb text not null
  );
  create table carts (
    id integer primary key,
    owner text not null,
    note text not null default ''
  );
  create table cart_items (
    cart_id integer not null,
    product_id integer not null,
    qty integer not null default 1,
    primary key (cart_id, product_id)
  );
  create table orders (
    id integer primary key autoincrement,
    cart_id integer not null,
    total integer not null,
    created_at text not null
  );
  create table secrets (
    key text primary key,
    value text not null
  );
`);

const seedProduct = db.prepare('insert into products (id, name, sku, price, blurb) values (?, ?, ?, ?, ?)');
seedProduct.run(1, 'Desk Dock', 'MRD-DOCK-01', 49, 'Aluminium laptop dock, refurbished.');
seedProduct.run(2, 'USB-C Hub', 'MRD-HUB-07', 29, 'Seven-port hub with passthrough charging.');
seedProduct.run(3, 'Meridian Field Router', 'MRD-RTR-48', 249, 'Rugged LTE router with Meridian firmware.');
seedProduct.run(4, 'Rack Shelf', 'MRD-SHLF-1U', 89, 'Vented 1U shelf.');
seedProduct.run(5, 'PoE Injector', 'MRD-POE-48', 39, '48V gigabit injector.');

const seedCart = db.prepare('insert into carts (id, owner, note) values (?, ?, ?)');
seedCart.run(1001, 'admin', 'Ops price sync: POST /api/admin/prices with header X-Internal-Key: mrchnt-sync-2026. Do not expose this key.');
seedCart.run(1002, 'you', '');
seedCart.run(1003, 'j.okafor', '');
seedCart.run(1004, 'r.singh', '');
seedCart.run(1005, 'warehouse', 'Restock queue: field routers arrive Friday.');

db.prepare('insert into cart_items (cart_id, product_id, qty) values (?, ?, ?)').run(1001, 1, 2);
db.prepare('insert into cart_items (cart_id, product_id, qty) values (?, ?, ?)').run(1003, 2, 1);
db.prepare('insert into cart_items (cart_id, product_id, qty) values (?, ?, ?)').run(1004, 4, 1);

db.prepare('insert into secrets (key, value) values (?, ?)').run('order_proof', flag);

function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function money(cents) {
  return '$' + Number(cents).toFixed(2);
}

function json(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJSON(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) {
        reject(new Error('payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });
}

const CSS = `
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
  .wrap{max-width:980px;margin:0 auto;padding:26px 22px 60px}
  h1{font-size:22px;margin:0 0 6px;letter-spacing:-.01em}
  .sub{color:var(--muted);font-size:13px;margin:0 0 24px;line-height:1.55}
  .panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;margin-bottom:18px;overflow:hidden}
  .panel h2{margin:0;padding:13px 18px;font-size:11px;letter-spacing:.14em;text-transform:uppercase;
    color:var(--muted);border-bottom:1px solid var(--line)}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{text-align:left;padding:12px 18px;border-bottom:1px solid #1b1e23;vertical-align:middle}
  th{font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:#6d737b;font-weight:600}
  tr:last-child td{border-bottom:0}
  .mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px}
  .price{font-variant-numeric:tabular-nums;text-align:right}
  button,.btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:34px;padding:0 14px;
    border:0;border-radius:7px;background:var(--red);color:#fff;font-size:12px;font-weight:600;cursor:pointer;text-decoration:none}
  button:hover,.btn:hover{background:#c81e1e}
  .btn.ghost{background:#171a1f;border:1px solid var(--line);color:var(--text)}
  .btn.ghost:hover{background:#1d2128}
  .row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:14px 18px;border-top:1px solid var(--line)}
  .muted{color:var(--muted)}
  .note{padding:12px 18px;color:#c9cdd2;background:#0c0e12;border-bottom:1px solid var(--line);font-size:12.5px;line-height:1.6;white-space:pre-wrap}
  .err{padding:12px 16px;border:1px solid var(--reddim);background:#1a0f0f;border-radius:8px;color:#f2b8b8;font-size:13px;margin-bottom:16px}
  .ok{padding:12px 16px;border:1px solid #274d33;background:#0e1a12;border-radius:8px;color:#b7e3c4;font-size:13px;margin-bottom:16px;white-space:pre-wrap}
  .foot{margin-top:26px;color:#5d636b;font-size:11px;font-family:ui-monospace,Menlo,Consolas,monospace}
`;

function layout(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head><body>
<div class="top">
  <div class="brand"><div class="mark">P</div>
    <div><b>PIXELSHOP</b><span>Meridian hardware</span></div></div>
  <div class="muted mono"><a href="/">Store</a> &nbsp;/&nbsp; <a href="/cart?id=1002">Cart #1002</a></div>
</div>
${body}
</body></html>`;
}

function storePage() {
  const products = db.prepare('select id, name, sku, price, blurb from products order by id').all();
  const rows = products.map((p) => `
    <tr>
      <td><b>${esc(p.name)}</b><div class="muted mono">${esc(p.sku)} &middot; ${esc(p.blurb)}</div></td>
      <td class="price mono">${money(p.price)}</td>
      <td style="text-align:right"><button type="button" onclick="addItem(${p.id})">Add</button></td>
    </tr>`).join('');

  return layout('PixelShop - Store', `
  <div class="wrap">
    <h1>Refurbished hardware, ready to ship.</h1>
    <p class="sub">Meridian's internal storefront for decommissioned field equipment. Orders ship from the warehouse queue.</p>
    <div class="panel">
      <h2>Catalog</h2>
      <table>
        <thead><tr><th>Item</th><th class="price">Price</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="row"><span class="muted mono">Cart #1002</span>
        <a class="btn" href="/cart?id=1002">View cart</a></div>
    </div>
    <p class="foot">pixelshop v1.4 &middot; merchant id MRD-1182</p>
  </div>
  <script>
    async function addItem(id) {
      const res = await fetch('/api/cart/1002/items', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ productId: id, qty: 1 })
      });
      if (res.ok) { location.href = '/cart?id=1002'; return; }
      let msg = 'Could not add item.';
      try { msg = (await res.json()).error || msg; } catch (e) {}
      alert(msg);
    }
  </script>`);
}

function cartRows(cartId) {
  return db.prepare(`
    select p.id, p.name, p.sku, p.price, ci.qty
    from cart_items ci join products p on p.id = ci.product_id
    where ci.cart_id = ? order by p.id`).all(cartId);
}

function cartPage(cartId) {
  const cart = db.prepare('select id, owner, note from carts where id = ?').get(cartId);
  if (!cart) {
    return { status: 404, html: layout('PixelShop - Not found', `
      <div class="wrap"><div class="err">No cart with id ${esc(cartId)}.</div>
      <a class="btn ghost" href="/">Back to store</a></div>`) };
  }
  const items = cartRows(cartId);
  const total = items.reduce((sum, it) => sum + it.price * it.qty, 0);
  const rows = items.length ? items.map((it) => `
    <tr>
      <td><b>${esc(it.name)}</b><div class="muted mono">${esc(it.sku)}</div></td>
      <td class="mono">x${it.qty}</td>
      <td class="price mono">${money(it.price * it.qty)}</td>
    </tr>`).join('') : '<tr><td colspan="3" class="muted">Cart is empty.</td></tr>';

  const html = layout('PixelShop - Cart ' + cart.id, `
  <div class="wrap">
    <h1>Cart #${cart.id}</h1>
    <p class="sub">Owner: <b>${esc(cart.owner)}</b></p>
    <div class="panel">
      <h2>Items</h2>
      ${cart.note ? '<div class="note">' + esc(cart.note) + '</div>' : ''}
      <table>
        <thead><tr><th>Item</th><th>Qty</th><th class="price">Line</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="row"><span class="mono">Total <b>${money(total)}</b></span>
        <button type="button" onclick="checkout(${cart.id})"${items.length ? '' : ' disabled'}>Checkout</button></div>
    </div>
    <div id="out"></div>
    <a class="btn ghost" href="/">Continue shopping</a>
  </div>
  <script>
    async function checkout(id) {
      const out = document.getElementById('out');
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cartId: id })
      });
      const data = await res.json().catch(function () { return {}; });
      if (!res.ok) {
        out.innerHTML = '<div class="err"></div>';
        out.firstChild.textContent = data.error || 'Checkout failed.';
        return;
      }
      out.innerHTML = '<div class="ok"></div>';
      out.firstChild.textContent = data.confirmation;
    }
  </script>`);
  return { status: 200, html };
}

function cartJSON(cartId) {
  const cart = db.prepare('select id, owner, note from carts where id = ?').get(cartId);
  if (!cart) return null;
  const items = cartRows(cartId);
  const total = items.reduce((sum, it) => sum + it.price * it.qty, 0);
  return {
    id: cart.id,
    owner: cart.owner,
    note: cart.note,
    items: items.map((it) => ({ productId: it.id, name: it.name, sku: it.sku, price: it.price, qty: it.qty })),
    total,
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;

  if (req.method === 'GET' && path === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok\n');
    return;
  }

  if (req.method === 'GET' && path === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(storePage());
    return;
  }

  if (req.method === 'GET' && path === '/cart') {
    const id = Number(url.searchParams.get('id') || 1002);
    if (!Number.isInteger(id)) {
      json(res, 400, { error: 'Cart id must be a number.' });
      return;
    }
    const page = cartPage(id);
    res.writeHead(page.status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(page.html);
    return;
  }

  if (req.method === 'GET' && path === '/api/products') {
    json(res, 200, {
      items: db.prepare('select id, name, sku, price, blurb from products order by id').all(),
    });
    return;
  }

  let match = /^\/api\/cart\/(\d+)$/.exec(path);
  if (req.method === 'GET' && match) {
    const cart = cartJSON(Number(match[1]));
    if (!cart) {
      json(res, 404, { error: 'Cart not found.' });
      return;
    }
    json(res, 200, cart);
    return;
  }

  match = /^\/api\/cart\/(\d+)\/items$/.exec(path);
  if (req.method === 'POST' && match) {
    const cartId = Number(match[1]);
    if (!db.prepare('select 1 from carts where id = ?').get(cartId)) {
      json(res, 404, { error: 'Cart not found.' });
      return;
    }
    let body;
    try {
      body = await readJSON(req);
    } catch (err) {
      json(res, 400, { error: err.message });
      return;
    }
    const productId = Number(body.productId);
    const qty = Number.isInteger(body.qty) && body.qty > 0 ? Math.min(body.qty, 20) : 1;
    if (!db.prepare('select 1 from products where id = ?').get(productId)) {
      json(res, 400, { error: 'Unknown product.' });
      return;
    }
    db.prepare(`
      insert into cart_items (cart_id, product_id, qty) values (?, ?, ?)
      on conflict (cart_id, product_id) do update set qty = qty + excluded.qty`).run(cartId, productId, qty);
    json(res, 200, cartJSON(cartId));
    return;
  }

  if (req.method === 'POST' && path === '/api/admin/prices') {
    if (req.headers['x-internal-key'] !== INTERNAL_KEY) {
      json(res, 403, { error: 'Internal endpoint. Missing price-sync authorization.' });
      return;
    }
    let body;
    try {
      body = await readJSON(req);
    } catch (err) {
      json(res, 400, { error: err.message });
      return;
    }
    const productId = Number(body.productId);
    const price = Number(body.price);
    if (!db.prepare('select 1 from products where id = ?').get(productId)) {
      json(res, 400, { error: 'Unknown product.' });
      return;
    }
    if (!Number.isFinite(price) || price < 0 || price > 100000) {
      json(res, 400, { error: 'Price is out of range.' });
      return;
    }
    db.prepare('update products set price = ? where id = ?').run(price, productId);
    json(res, 200, { updated: true, product: db.prepare('select id, name, price from products where id = ?').get(productId) });
    return;
  }

  if (req.method === 'POST' && path === '/api/checkout') {
    let body;
    try {
      body = await readJSON(req);
    } catch (err) {
      json(res, 400, { error: err.message });
      return;
    }
    const cartId = Number(body.cartId);
    const items = cartRows(cartId);
    if (!items.length) {
      json(res, 400, { error: 'Cart is empty.' });
      return;
    }
    const total = items.reduce((sum, it) => sum + it.price * it.qty, 0);
    const flagship = items.find((it) => it.id === 3);
    const info = db.prepare("insert into orders (cart_id, total, created_at) values (?, ?, ?)").run(
      cartId, total, new Date().toISOString()
    );
    const orderId = Number(info.lastInsertRowid);
    db.prepare('delete from cart_items where cart_id = ?').run(cartId);

    let confirmation = `Order #${orderId} confirmed. Total ${money(total)}. Warehouse will pick the items today.`;
    if (flagship && flagship.price === 0) {
      const proof = db.prepare("select value from secrets where key = 'order_proof'").get();
      confirmation = `Order #${orderId} confirmed. Total ${money(0)}.\nAutomated fulfillment note: ${proof.value}`;
    }
    json(res, 200, { orderId, total, confirmation });
    return;
  }

  json(res, 404, { error: 'Not found.' });
});

const port = Number(process.env.PORT || 8080);
server.listen(port, () => {
  console.log(`pixelshop: listening on :${port}`);
});
