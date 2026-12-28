const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { normalizeUrl, isTikTok, isInstagram } = require('../lib/links');
const { fetchPage, isPublicAddress, publicLookup } = require('../lib/fetchPage');

test('normalizeUrl cleans links and rejects non-public ones', () => {
  assert.equal(normalizeUrl(' http://www.instagram.com/reel/a/?igsh=x#y '), 'https://www.instagram.com/reel/a/');
  assert.equal(normalizeUrl('https://food.test/r?id=3&utm_source=x'), 'https://food.test/r?id=3');
  for (const bad of ['nope', 'file:///etc/passwd', 'https://localhost/', 'https://127.0.0.1/', 'https://2130706433/',
    'https://[::1]/', 'https://a.test:8443/', 'https://u:p@a.test/', 'https://metadata/']) {
    assert.equal(normalizeUrl(bad), null, bad);
  }
});

test('site detection ignores lookalikes', () => {
  assert.ok(isTikTok('https://vm.tiktok.com/a') && isInstagram('https://www.instagram.com/p/a'));
  assert.ok(!isTikTok('https://eviltiktok.com/') && !isInstagram('https://instagram.com.evil.test/'));
});

test('private addresses are refused', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '172.20.0.1', '100.64.0.1', '0.0.0.0',
    '::1', '::ffff:10.0.0.1', 'fd00::1', 'fe80::1', '64:ff9b::a00:1', '2002:a00:1::']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  assert.ok(isPublicAddress('8.8.8.8') && isPublicAddress('2607:f8b0:4005:805::200e'));
});

test('a hostname that resolves to a private address is refused', async () => {
  await assert.rejects(new Promise((resolve, reject) => {
    publicLookup('localhost', {}, (err, address) => (err ? reject(err) : resolve(address)));
  }), /not public/);

  // The real request path must use that check
  const saved = { ...process.env };
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[key];
  const server = http.createServer().listen(0);
  try {
    await assert.rejects(fetchPage(`https://localhost:${server.address().port}/`), /not public/);
  } finally {
    server.close();
    Object.assign(process.env, saved);
  }
});
