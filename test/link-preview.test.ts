import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isPrivateAddress, fetchLinkPreview } from '../electron/link-preview.ts';

// Hosts as the URL parser gives them: IPv6 literals come out in hex, so dotted forms never reach the check
const host = (url: string) => new URL(url).hostname.replace(/^\[|\]$/g, '');

test('private and special addresses are refused, also in the forms the URL parser writes', () => {
  for (const url of [
    'http://127.0.0.1/', 'http://127.1/', 'http://0x7f000001/', 'http://10.1.2.3/', 'http://192.168.0.1/',
    'http://172.16.0.1/', 'http://169.254.169.254/', 'http://100.64.0.1/', 'http://0.0.0.0/',
    'http://[::1]/', 'http://[::]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:192.168.1.1]/',
    'http://[::127.0.0.1]/', 'http://[::ffff:0:10.0.0.1]/', 'http://[64:ff9b::10.0.0.1]/', 'http://[64:ff9b:1::1]/',
    'http://[2002:7f00:1::1]/', 'http://[2001:0:4136:e378::1]/', 'http://[2001:db8::1]/', 'http://[100::1]/',
    'http://[fc00::1]/', 'http://[fd12:3456::1]/', 'http://[fe80::1]/', 'http://[fec0::1]/', 'http://[ff02::1]/'
  ]) assert.equal(isPrivateAddress(host(url)), true, url);
});

test('public addresses pass, also behind NAT64 and 6to4', () => {
  for (const url of [
    'http://8.8.8.8/', 'http://1.1.1.1/', 'http://[2606:4700:4700::1111]/', 'http://[2a00:1450::1]/',
    'http://[::ffff:8.8.8.8]/', 'http://[64:ff9b::8.8.8.8]/', 'http://[2002:808:808::1]/'
  ]) assert.equal(isPrivateAddress(host(url)), false, url);
});

test('addresses from the resolver in their usual forms', () => {
  assert.equal(isPrivateAddress('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateAddress('fe80::1%eth0'), true);
  assert.equal(isPrivateAddress('2606:4700::6810:84e5'), false);
  assert.equal(isPrivateAddress('not an address'), true);
});

test('a preview never reaches a local server through a mapped IPv6 address', async () => {
  let hits = 0;
  const server = http.createServer((_req, res) => {
    hits++;
    res.setHeader('content-type', 'text/html');
    res.end('<html><head><title>local</title></head></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    for (const url of [`http://[::ffff:127.0.0.1]:${port}/`, `http://[::ffff:7f00:1]:${port}/`, `http://127.0.0.1:${port}/`]) {
      assert.equal(await fetchLinkPreview(url), null, url);
    }
    assert.equal(hits, 0);
  } finally {
    server.close();
  }
});
