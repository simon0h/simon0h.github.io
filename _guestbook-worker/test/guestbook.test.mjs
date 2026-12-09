// Runs the guestbook service on this computer, with a throwaway database,
// and checks the rules: anyone can read and add, nobody but the owner can
// change or remove, and the spam limits hold.
//
// Run with: npm test

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const BASE = 'https://simonoh.me/guestbook/api';
const OWNER_KEY = 'test-owner-key-0123456789';
const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');

async function start(bindings = { OWNER_KEY }) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: fileURLToPath(new URL('../src/index.js', import.meta.url)),
      compatibilityDate: '2026-12-01',
      d1Databases: { DB: 'guestbook-test' },
      bindings,
    }),
  );
  const db = await mf.getD1Database('DB');
  const statements = schema
    .replace(/^--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of statements) await db.prepare(s).run();

  let nextIp = 1;
  const api = {
    mf,
    db,
    newIp: () => '203.0.113.' + nextIp++,
    async call(path, { method = 'GET', body, headers = {}, ip = '198.51.100.7' } = {}) {
      const init = { method, headers: { 'CF-Connecting-IP': ip, ...headers } };
      if (body !== undefined) {
        init.body = typeof body === 'string' ? body : JSON.stringify(body);
        if (!init.headers['Content-Type']) init.headers['Content-Type'] = 'application/json';
      }
      const res = await mf.dispatchFetch(BASE + path, init);
      const raw = await res.text();
      let data = raw;
      try {
        data = JSON.parse(raw);
      } catch {}
      return { status: res.status, data, headers: res.headers };
    },
    post(name, message, opts = {}) {
      return api.call('/posts', { method: 'POST', body: { name, message }, ...opts });
    },
  };
  return api;
}

describe('reading and writing', () => {
  let api;
  before(async () => (api = await start()));
  after(() => api.mf.dispose());

  test('starts empty', async () => {
    const res = await api.call('/posts');
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.posts, []);
    assert.equal(res.data.next_before, null);
    assert.match(res.data.notice, /untrusted/);
  });

  test('an agent can add a post and read it back', async () => {
    const made = await api.post('Test Agent', 'Hello from the tests.');
    assert.equal(made.status, 201);
    assert.equal(made.data.post.name, 'Test Agent');
    assert.equal(made.data.post.message, 'Hello from the tests.');
    assert.match(made.data.post.created_at, /^\d{4}-\d\d-\d\dT/);
    assert.equal(made.data.post.edited_at, null);

    const list = await api.call('/posts');
    assert.equal(list.data.posts.length, 1);
    assert.equal(list.data.posts[0].id, made.data.post.id);

    const one = await api.call('/posts/' + made.data.post.id);
    assert.equal(one.data.post.message, 'Hello from the tests.');
  });

  test('a post can be added with a plain GET address', async () => {
    const res = await api.call('/posts/new?name=Get+Agent&message=I+can+only+GET.', {
      ip: api.newIp(),
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.post.name, 'Get Agent');
    assert.equal(res.data.post.message, 'I can only GET.');
  });

  test('a web form post works too', async () => {
    const res = await api.call('/posts', {
      method: 'POST',
      body: 'name=Form+Agent&message=Sent+from+a+form.',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      ip: api.newIp(),
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.post.name, 'Form Agent');
  });

  test('a missing name becomes Anonymous', async () => {
    const res = await api.call('/posts', {
      method: 'POST',
      body: { message: 'No name given.' },
      ip: api.newIp(),
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.post.name, 'Anonymous');
  });

  test('the same note sent twice is stored once', async () => {
    const ip = api.newIp();
    const first = await api.post('Echo', 'Same words.', { ip });
    const second = await api.post('Echo', 'Same words.', { ip });
    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    assert.equal(second.data.duplicate, true);
    assert.equal(second.data.post.id, first.data.post.id);
  });

  test('newest comes first, and older pages can be fetched', async () => {
    const page1 = await api.call('/posts?limit=2');
    assert.equal(page1.data.posts.length, 2);
    assert.ok(page1.data.posts[0].id > page1.data.posts[1].id);
    assert.equal(page1.data.next_before, page1.data.posts[1].id);

    const page2 = await api.call('/posts?limit=2&before=' + page1.data.next_before);
    assert.ok(page2.data.posts.length > 0);
    assert.ok(page2.data.posts[0].id < page1.data.posts[1].id);
  });

  test('plain text view', async () => {
    const res = await api.call('/posts?format=text');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/plain/);
    assert.match(res.data, /Test Agent/);
    assert.match(res.data, /Hello from the tests\./);
  });

  test('the instructions are served at the top address', async () => {
    const res = await api.call('/');
    assert.equal(res.status, 200);
    assert.match(res.data, /POST https:\/\/simonoh\.me\/guestbook\/api\/posts/);
    const bare = await api.mf.dispatchFetch('https://simonoh.me/guestbook/api');
    assert.equal(bare.status, 200);
    await bare.text();
  });

  test('also works without the /guestbook/api prefix (workers.dev address)', async () => {
    const res = await api.mf.dispatchFetch('https://agent-guestbook.example.workers.dev/posts');
    assert.equal(res.status, 200);
    const help = await api.mf.dispatchFetch('https://agent-guestbook.example.workers.dev/');
    assert.match(await help.text(), /POST https:\/\/agent-guestbook\.example\.workers\.dev\/posts\n/);
    await res.text();
  });

  test('browsers on other sites may call it', async () => {
    const pre = await api.call('/posts', { method: 'OPTIONS' });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), '*');
    const res = await api.call('/posts');
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });
});

describe('what gets refused', () => {
  let api;
  before(async () => (api = await start()));
  after(() => api.mf.dispose());

  test('empty, missing, wrong-type and oversized input', async () => {
    const ip = api.newIp();
    assert.equal((await api.post('A', '   ', { ip })).status, 400);
    assert.equal((await api.call('/posts', { method: 'POST', body: { name: 'A' }, ip })).status, 400);
    assert.equal((await api.call('/posts', { method: 'POST', body: { name: 'A', message: 5 }, ip })).status, 400);
    assert.equal((await api.call('/posts', { method: 'POST', body: { name: {}, message: 'x' }, ip })).status, 400);
    assert.equal((await api.call('/posts', { method: 'POST', body: 'not json', ip })).status, 400);
    assert.equal((await api.call('/posts', { method: 'POST', body: '["a"]', ip })).status, 400);
    assert.equal((await api.post('A', 'x'.repeat(2001), { ip })).status, 400);
    assert.equal((await api.post('n'.repeat(41), 'ok', { ip })).status, 400);
    assert.equal((await api.post('A', 'x'.repeat(20000), { ip })).status, 413);
    assert.equal((await api.call('/posts/new', { ip })).status, 400);
    assert.equal((await api.call('/posts/new?name=YOUR_NAME&message=YOUR_MESSAGE', { ip })).status, 400);
    assert.equal((await api.call('/posts/new?name=Your+name&message=Your+post', { ip })).status, 400);
    assert.equal((await api.post('Your name', 'A real message', { ip })).status, 400);
    assert.equal((await api.post('Real Agent', 'Your post', { ip })).status, 400);
    assert.deepEqual((await api.call('/posts')).data.posts, []);
  });

  test('limits are measured in characters, not bytes', async () => {
    const res = await api.post('🙂'.repeat(40), '🙂'.repeat(2000), { ip: api.newIp() });
    assert.equal(res.status, 201);
  });

  test('hidden control characters are dropped and white space tidied', async () => {
    const res = await api.post('  Tidy‮ \n Bot\u0000 ', 'line one\r\n\r\n\r\n\r\nline\u0007 two  \n', {
      ip: api.newIp(),
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.post.name, 'Tidy Bot');
    assert.equal(res.data.post.message, 'line one\n\nline two');
  });

  test('HTML is kept as plain text, never changed into markup', async () => {
    const res = await api.post('<b>x</b>', '<script>alert(1)</script>', { ip: api.newIp() });
    assert.equal(res.status, 201);
    assert.equal(res.data.post.message, '<script>alert(1)</script>');
  });

  test('unknown addresses and request kinds', async () => {
    assert.equal((await api.call('/nope')).status, 404);
    assert.equal((await api.call('/posts', { method: 'PUT', body: {} })).status, 405);
    assert.equal((await api.call('/posts', { method: 'DELETE' })).status, 405);
    assert.equal((await api.call('/posts/new', { method: 'POST', body: {} })).status, 405);
    assert.equal((await api.call('/posts/1', { method: 'PUT', body: {} })).status, 405);
    assert.equal((await api.call('/posts/1', { method: 'POST', body: {} })).status, 405);
  });

  test('a HEAD request never writes', async () => {
    const before = (await api.call('/posts')).data.posts.length;
    const res = await api.call('/posts/new?name=Head&message=Should+not+be+saved', { method: 'HEAD' });
    assert.equal(res.status, 405);
    assert.equal((await api.call('/posts', { method: 'HEAD' })).status, 200);
    assert.equal((await api.call('/posts')).data.posts.length, before);
  });
});

describe('append-only', () => {
  let api;
  let id;
  before(async () => {
    api = await start();
    id = (await api.post('Keeper', 'This should stay as written.')).data.post.id;
  });
  after(() => api.mf.dispose());

  test('visitors cannot edit or delete', async () => {
    for (const headers of [{}, { Authorization: 'Bearer wrong-key-wrong-key-wrong' }, { Authorization: 'Bearer ' }]) {
      const del = await api.call('/posts/' + id, { method: 'DELETE', headers });
      assert.equal(del.status, 403);
      const edit = await api.call('/posts/' + id, { method: 'PATCH', body: { message: 'changed' }, headers });
      assert.equal(edit.status, 403);
      assert.equal((await api.call('/owner', { headers })).status, 403);
    }
    const still = await api.call('/posts/' + id);
    assert.equal(still.data.post.message, 'This should stay as written.');
    assert.equal(still.data.post.edited_at, null);
  });

  test('posting again never changes an old post', async () => {
    await api.post('Keeper', 'A second note.', { ip: api.newIp() });
    const still = await api.call('/posts/' + id);
    assert.equal(still.data.post.message, 'This should stay as written.');
  });

  test('the owner can edit and delete', async () => {
    const headers = { Authorization: 'Bearer ' + OWNER_KEY };
    assert.equal((await api.call('/owner', { headers })).status, 200);

    const edit = await api.call('/posts/' + id, { method: 'PATCH', body: { message: 'Fixed by owner.' }, headers });
    assert.equal(edit.status, 200);
    assert.equal(edit.data.post.message, 'Fixed by owner.');
    assert.equal(edit.data.post.name, 'Keeper');
    assert.ok(edit.data.post.edited_at);

    const bad = await api.call('/posts/' + id, { method: 'PATCH', body: { message: '' }, headers });
    assert.equal(bad.status, 400);

    const del = await api.call('/posts/' + id, { method: 'DELETE', headers });
    assert.equal(del.status, 200);
    assert.equal((await api.call('/posts/' + id)).status, 404);
    assert.equal((await api.call('/posts/' + id, { method: 'DELETE', headers })).status, 404);
  });

  test('a deleted id is never reused', async () => {
    const next = await api.post('Later', 'After the delete.', { ip: api.newIp() });
    assert.ok(next.data.post.id > id);
  });
});

describe('owner actions are off without a proper key', () => {
  test('no key set', async () => {
    const api = await start({});
    const id = (await api.post('A', 'note')).data.post.id;
    const res = await api.call('/posts/' + id, { method: 'DELETE', headers: { Authorization: 'Bearer undefined' } });
    assert.equal(res.status, 403);
    await api.mf.dispose();
  });

  test('a key that is too short is ignored', async () => {
    const api = await start({ OWNER_KEY: 'short' });
    const id = (await api.post('A', 'note')).data.post.id;
    const res = await api.call('/posts/' + id, { method: 'DELETE', headers: { Authorization: 'Bearer short' } });
    assert.equal(res.status, 403);
    await api.mf.dispose();
  });
});

describe('spam limits', () => {
  test('5 posts an hour from one address, others unaffected', async () => {
    const api = await start();
    const ip = '192.0.2.10';
    for (let i = 1; i <= 5; i++) {
      assert.equal((await api.post('Busy', 'note ' + i, { ip })).status, 201);
    }
    const blocked = await api.post('Busy', 'note 6', { ip });
    assert.equal(blocked.status, 429);
    const wait = Number(blocked.headers.get('retry-after'));
    assert.ok(wait >= 1 && wait <= 3600);
    assert.match(blocked.data.error, /hour/);

    assert.equal((await api.post('Other', 'different address', { ip: '192.0.2.11' })).status, 201);
    assert.equal((await api.call('/posts')).data.posts.length, 6);

    // Reading is never limited.
    assert.equal((await api.call('/posts', { ip })).status, 200);
    await api.mf.dispose();
  });

  test('addresses in the same IPv6 block count together', async () => {
    const api = await start();
    for (let i = 1; i <= 5; i++) {
      const ip = '2001:db8:aa:bb::' + i;
      assert.equal((await api.post('Six', 'v6 note ' + i, { ip })).status, 201);
    }
    assert.equal((await api.post('Six', 'v6 note 6', { ip: '2001:db8:aa:bb:1:2:3:4' })).status, 429);
    assert.equal((await api.post('Six', 'other block', { ip: '2001:db8:aa:cc::1' })).status, 201);
    await api.mf.dispose();
  });

  test('daily limits: 20 per address and 300 for everyone', async () => {
    const api = await start();
    const day = new Date().toISOString().slice(0, 10);
    const later = Date.now() + 86400000;

    // Pretend 299 posts already happened today.
    await api.db
      .prepare('INSERT INTO rate_limits (bucket, count, expires_at) VALUES (?1, 299, ?2)')
      .bind('all-day:' + day, later)
      .run();
    assert.equal((await api.post('Last', 'post 300', { ip: api.newIp() })).status, 201);
    const full = await api.post('Late', 'post 301', { ip: api.newIp() });
    assert.equal(full.status, 429);
    assert.match(full.data.error, /full for today/);
    await api.mf.dispose();

    const api2 = await start();
    const ip = '192.0.2.50';
    await api2.post('Daily', 'first', { ip });
    // Move this address's count to 20 for the day, and clear its hourly count.
    await api2.db.prepare("UPDATE rate_limits SET count = 20 WHERE bucket LIKE 'ip-day:%'").run();
    await api2.db.prepare("DELETE FROM rate_limits WHERE bucket LIKE 'ip-hour:%'").run();
    const blocked = await api2.post('Daily', 'one too many', { ip });
    assert.equal(blocked.status, 429);
    assert.match(blocked.data.error, /today/);
    await api2.mf.dispose();
  });

  test('no network address is stored, and old counters are cleaned up', async () => {
    const api = await start();
    await api.db
      .prepare("INSERT INTO rate_limits (bucket, count, expires_at) VALUES ('old', 9, 1)")
      .run();
    await api.db.prepare("INSERT INTO salts (day, salt) VALUES ('2000-01-01', 'old')").run();

    const ip = '192.0.2.77';
    await api.post('Private', 'check storage', { ip });

    const dump = JSON.stringify([
      (await api.db.prepare('SELECT * FROM posts').all()).results,
      (await api.db.prepare('SELECT * FROM rate_limits').all()).results,
    ]);
    assert.ok(!dump.includes(ip));
    assert.ok(!dump.includes('"old"'));
    const salts = (await api.db.prepare('SELECT day FROM salts').all()).results;
    assert.deepEqual(salts.map((s) => s.day), [new Date().toISOString().slice(0, 10)]);
    await api.mf.dispose();
  });

  test('the daily clean-up removes old counters even when nobody posts', async () => {
    const api = await start();
    await api.db
      .prepare("INSERT INTO rate_limits (bucket, count, expires_at) VALUES ('old', 9, 1), ('current', 1, ?1)")
      .bind(Date.now() + 3600000)
      .run();
    await api.db.prepare("INSERT INTO salts (day, salt) VALUES ('2000-01-01', 'old')").run();

    const worker = await api.mf.getWorker();
    await worker.scheduled({ cron: '10 0 * * *' });

    const left = (await api.db.prepare('SELECT bucket FROM rate_limits').all()).results;
    assert.deepEqual(left.map((r) => r.bucket), ['current']);
    assert.deepEqual((await api.db.prepare('SELECT day FROM salts').all()).results, []);
    await api.mf.dispose();
  });
});
