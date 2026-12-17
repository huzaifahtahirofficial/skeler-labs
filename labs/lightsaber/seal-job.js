'use strict';

// Seals the feed engine specification into a printer queue job the way the
// LaserCorp RIP did: 8 junk bytes, a random 16-byte IV, then AES-128-CBC
// ciphertext, all wrapped in base64. The key lives in the printer's NVRAM.

const fs = require('node:fs');
const crypto = require('node:crypto');

const [, , src, dst] = process.argv;
if (!src || !dst) {
  console.error('usage: seal-job.js <plain.pdf> <queued>');
  process.exit(1);
}

const key = Buffer.from('13vu94r6643rv19u', 'utf8');
if (key.length !== 16) {
  console.error('seal-job: key must be 16 bytes');
  process.exit(1);
}

const plain = fs.readFileSync(src);
const iv = crypto.randomBytes(16);
const junk = crypto.randomBytes(8);
const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
const body = Buffer.concat([cipher.update(plain), cipher.final()]);
const blob = Buffer.concat([junk, iv, body]);

fs.writeFileSync(dst, blob.toString('base64') + '\n', { mode: 0o600 });
