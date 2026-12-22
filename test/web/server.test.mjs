import assert from 'node:assert/strict';
import { symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { send, start } from './helpers.mjs';

describe('the local server', () => {
  let site;
  before(async () => { site = await start(); });
  after(() => site.close());

  const own = () => ({ cookie: site.cookie, origin: `http://127.0.0.1:${site.port}`, 'content-type': 'application/json' });

  it('serves the page with a strict session cookie and safe headers', async () => {
    const page = await send(site.port, 'GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.text, /Vesper/);
    assert.match(site.setCookie, /HttpOnly; SameSite=Strict/);
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  });

  it('refuses the API without the session cookie', async () => {
    assert.equal((await send(site.port, 'GET', '/api/state')).status, 401);
    const wrong = await send(site.port, 'GET', '/api/state', null, { cookie: site.cookie.slice(0, -1) });
    assert.equal(wrong.json.error.code, 'no_session');
    assert.equal((await send(site.port, 'GET', '/api/state', null, { cookie: site.cookie })).status, 200);
  });

  it('refuses a foreign or missing Origin, even with the cookie', async () => {
    for (const origin of ['https://evil.example', 'null', 'http://127.0.0.1:1', `http://localhost:${site.port}`]) {
      const reply = await send(site.port, 'POST', '/api/answers', '{}', { ...own(), origin });
      assert.equal(reply.status, 403, origin);
      assert.equal(reply.json.error.code, 'foreign_origin');
    }
    const { origin, ...missing } = own();
    assert.equal((await send(site.port, 'POST', '/api/answers', '{}', missing)).status, 403);
    assert.equal((await send(site.port, 'GET', '/api/state', null, { ...missing, 'sec-fetch-site': 'same-site' })).status, 403);
  });

  it('refuses a wrong Host, for pages too', async () => {
    for (const address of ['/', '/api/state']) {
      const reply = await send(site.port, 'GET', address, null, { cookie: site.cookie, host: `evil.example:${site.port}` });
      assert.equal(reply.status, 403);
      assert.equal(reply.headers['set-cookie'], undefined);
    }
  });

  it('never serves a file outside the public folder', async () => {
    symlinkSync(path.join(site.publicDir, '..', 'secret.txt'), path.join(site.publicDir, 'link.txt'));
    writeFileSync(path.join(site.publicDir, '.hidden'), 'secret');
    const escapes = ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/x/../../secret.txt', '/..%5csecret.txt', '/link.txt', '/.hidden', '//etc/passwd', '/%2fetc/passwd'];
    for (const address of escapes) {
      const reply = await send(site.port, 'GET', address);
      assert.equal(reply.status, 404, address);
      assert.ok(!reply.text.includes('secret'));
    }
    for (const address of ['/%00', '/%zz']) assert.equal((await send(site.port, 'GET', address)).status, 400);
  });

  it('accepts only JSON of a sane size for writes', async () => {
    const post = (body, headers = {}) => send(site.port, 'POST', '/api/answers', body, { ...own(), ...headers });
    assert.equal((await post('{}', { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post('{"a"')).json.error.code, 'bad_json');
    assert.equal((await post('[]')).status, 400);
    assert.equal((await post(JSON.stringify({ a: 'x'.repeat(140_000) }))).status, 413);
    const chunked = await post(JSON.stringify({ a: 'x'.repeat(140_000) }), { 'transfer-encoding': 'chunked' });
    assert.equal(chunked.status, 413);
  });

  it('refuses a resume over 10 MB before it is sent', async () => {
    const status = await new Promise((resolve, reject) => {
      const headers = { ...own(), 'content-type': 'application/pdf', 'content-length': 10 * 1024 * 1024 + 1 };
      const req = request({ host: '127.0.0.1', port: site.port, method: 'POST', path: '/api/resume', headers }, (res) => {
        resolve(res.statusCode);
        req.destroy();
      });
      req.on('error', reject);
      req.write('%PDF-');
    });
    assert.equal(status, 413);
    assert.equal((await site.call('POST', '/api/resume', '{}')).status, 415);
  });

  it('answers unknown addresses and methods plainly', async () => {
    assert.equal((await site.call('GET', '/api/nothing')).status, 404);
    assert.equal((await site.call('GET', '/api/answers')).status, 405);
    assert.equal((await site.call('GET', '/api/runs/..%2f..%2fetc/cases')).status, 404);
    assert.equal((await send(site.port, 'POST', '/')).status, 405);
  });

  it('takes the next free port', async () => {
    const second = await start({ port: site.port });
    assert.ok(second.port > site.port);
    await second.close();
  });

  it('hides the cause of an unexpected error and logs it', async () => {
    const broken = await start({ readResumePdf: async () => { throw new Error('secret cause at /Users/ada/x.mjs:1'); } });
    const reply = await broken.call('POST', '/api/resume', '%PDF-', { 'content-type': 'application/pdf' });
    assert.equal(reply.status, 500);
    assert.ok(!reply.text.includes('secret') && !reply.text.includes('.mjs'));
    assert.match(broken.errors[0].message, /secret cause/);
    await broken.close();
  });
});
