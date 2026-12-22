import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseVersion, compareVersions, newerRelease, isDue, isPending, fetchLatestTag, checkNow, maybeCheck,
  API_URL, DAY_MS, STATE_KEY, ENABLED_KEY,
} from '../lib/update.js';

// 假的 chrome.storage.local
function fakeStorage(init = {}) {
  const data = structuredClone(init);
  return {
    data,
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((k) => k in data).map((k) => [k, structuredClone(data[k])]));
    },
    async set(obj) { Object.assign(data, structuredClone(obj)); },
  };
}

// 假的 GitHub 回應
const reply = (status, body) => async (url, opts) => {
  reply.last = { url, opts };
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  };
};

test('版本號', () => {
  assert.deepEqual(parseVersion('v1.2.3'), [1, 2, 3, 0]);
  assert.deepEqual(parseVersion('1.0'), [1, 0, 0, 0]);
  assert.deepEqual(parseVersion(' 2.0.0.7 '), [2, 0, 0, 7]);
  assert.equal(compareVersions(parseVersion('1.10.0'), parseVersion('1.9.9')), 1);
  assert.equal(compareVersions(parseVersion('1.0'), parseVersion('v1.0.0')), 0);
});

test('格式怪的版本號一律不認', () => {
  for (const t of ['', 'v', 'latest', '1.0.0-beta', '1.0.0+1', 'v1..0', '1.2.3.4.5', '70000.0.0',
    '１.0.0', '-1.0.0', 'vv1.0.0', null, undefined, 3, {}]) {
    assert.equal(parseVersion(t), null, String(t));
  }
});

test('只有比目前新的才提示', () => {
  assert.equal(newerRelease({ latestTag: 'v1.0.0' }, '1.0.0'), null);
  assert.equal(newerRelease({ latestTag: 'v0.9.0' }, '1.0.0'), null);
  assert.equal(newerRelease({ latestTag: '奇怪' }, '1.0.0'), null);
  assert.equal(newerRelease({}, '1.0.0'), null);
  assert.equal(newerRelease(undefined, '1.0.0'), null);
  const r = newerRelease({ latestTag: 'v1.1.0' }, '1.0.0');
  assert.deepEqual(r, { version: '1.1.0', tag: 'v1.1.0', url: 'https://github.com/xupejcj6046-cmd/tab-tidy/releases/tag/v1.1.0' });
});

test('每天最多查一次', () => {
  const now = 10 * DAY_MS;
  assert.equal(isDue(undefined, now, undefined), true, '沒查過');
  assert.equal(isDue(true, now, now - DAY_MS + 1), false);
  assert.equal(isDue(true, now, now - DAY_MS), true);
  assert.equal(isDue(true, now, now + 5000), true, '時鐘被調回去');
  assert.equal(isDue(false, now, 0), false, '關掉就不查');
});

test('假 GitHub：有新版', async () => {
  const s = fakeStorage();
  const state = await checkNow({ storage: s, fetchImpl: reply(200, { tag_name: 'v1.2.0', html_url: 'https://evil.example/' }), now: 123 });
  assert.deepEqual(state, { lastCheck: 123, startedAt: 123, pending: false, latestTag: 'v1.2.0', lastError: null });
  assert.equal(reply.last.url, API_URL);
  assert.equal(reply.last.opts.credentials, 'omit');
  // 網址自己組，不用回應給的 html_url
  assert.equal(newerRelease(s.data[STATE_KEY], '1.0.0').url, 'https://github.com/xupejcj6046-cmd/tab-tidy/releases/tag/v1.2.0');
});

test('假 GitHub：沒新版', async () => {
  const s = fakeStorage();
  await checkNow({ storage: s, fetchImpl: reply(200, { tag_name: 'v1.0.0' }), now: 1 });
  assert.equal(newerRelease(s.data[STATE_KEY], '1.0.0'), null);
});

test('網路錯誤：保留上次查到的版本，記下原因', async () => {
  const s = fakeStorage({ [STATE_KEY]: { lastCheck: 1, latestTag: 'v1.1.0', lastError: null } });
  const state = await checkNow({ storage: s, fetchImpl: async () => { throw new TypeError('Failed to fetch'); }, now: 2 });
  assert.deepEqual(state, { lastCheck: 2, startedAt: 2, pending: false, latestTag: 'v1.1.0', lastError: 'Failed to fetch' });
});

test('HTTP 錯誤和看不懂的回應', async () => {
  await assert.rejects(fetchLatestTag(reply(403, { message: 'API rate limit exceeded' })), /HTTP 403/);
  await assert.rejects(fetchLatestTag(reply(404, {})), /HTTP 404/);
  await assert.rejects(fetchLatestTag(reply(200, { tag_name: 'nightly' })), /版本號/);
  await assert.rejects(fetchLatestTag(reply(200, { tag_name: 5 })), /版本號/);
  await assert.rejects(fetchLatestTag(reply(200, [])), /版本號/);
  await assert.rejects(fetchLatestTag(reply(200, '<html>')), SyntaxError);
});

test('逾時：不理會中止的假伺服器也會在時間到放棄', async () => {
  let aborted = false;
  const hang = (url, opts) => new Promise(() => { opts.signal.addEventListener('abort', () => { aborted = true; }); });
  const t0 = Date.now();
  await assert.rejects(fetchLatestTag(hang, 100), /逾時/);
  assert.ok(Date.now() - t0 < 1000);
  assert.ok(aborted, '有送出中止');
  // 像 Chrome 一樣：中止時 fetch 自己也會丟「中止」錯誤，還是要報成逾時
  const abortable = (url, opts) => new Promise((_, rej) => { opts.signal.addEventListener('abort', () => rej(new DOMException('signal is aborted without reason', 'AbortError'))); });
  await assert.rejects(fetchLatestTag(abortable, 100), /逾時/);
  // 回應標頭到了、內容一直不來也算逾時
  const slowBody = async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) });
  await assert.rejects(fetchLatestTag(slowBody, 100), /逾時/);
});

test('maybeCheck：關掉或一天內查過就不連網', async () => {
  let calls = 0;
  const f = async () => { calls++; return { ok: true, status: 200, json: async () => ({ tag_name: 'v2.0.0' }) }; };
  await maybeCheck({ storage: fakeStorage({ [ENABLED_KEY]: false }), fetchImpl: f, now: DAY_MS * 5 });
  await maybeCheck({ storage: fakeStorage({ [STATE_KEY]: { lastCheck: DAY_MS * 5 - 1000 } }), fetchImpl: f, now: DAY_MS * 5 });
  assert.equal(calls, 0);
  const s = fakeStorage({ [STATE_KEY]: { lastCheck: DAY_MS } });
  await maybeCheck({ storage: s, fetchImpl: f, now: DAY_MS * 5 });
  assert.equal(calls, 1);
  assert.equal(s.data[STATE_KEY].latestTag, 'v2.0.0');
});

test('自動和手動交錯：較早開始的查詢失敗，不會蓋掉後來查到的新版', async () => {
  const s = fakeStorage();
  let failSlow;
  const slow = () => new Promise((_, rej) => { failSlow = () => rej(new TypeError('Failed to fetch')); });
  const bg = checkNow({ storage: s, fetchImpl: slow, now: 1000 });
  await new Promise((r) => setTimeout(r, 10));
  await checkNow({ storage: s, fetchImpl: reply(200, { tag_name: 'v9.9.9' }), now: 2000 });
  failSlow();
  await bg;
  assert.equal(s.data[STATE_KEY].latestTag, 'v9.9.9');
  assert.equal(s.data[STATE_KEY].lastCheck, 2000);
  assert.equal(s.data[STATE_KEY].lastError, null);
});

test('關掉查新版時，別的頁面按現在檢查也不連網', async () => {
  let calls = 0;
  const s = fakeStorage({ [ENABLED_KEY]: false });
  await checkNow({ storage: s, fetchImpl: async () => { calls++; return { ok: true, status: 200, json: async () => ({ tag_name: 'v2.0.0' }) }; }, now: 5 });
  assert.equal(calls, 0);
  assert.equal(s.data[STATE_KEY], undefined);
});

test('查詢中：還沒查完不算最新版，背景被關掉也不會一直卡著', async () => {
  const s = fakeStorage();
  let finish;
  const p = checkNow({ storage: s, fetchImpl: () => new Promise((r) => { finish = r; }), now: Date.now() });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(isPending(s.data[STATE_KEY]), true);
  finish({ ok: true, status: 200, json: async () => ({ tag_name: 'v1.0.0' }) });
  await p;
  assert.equal(isPending(s.data[STATE_KEY]), false);
  assert.equal(isPending({ pending: true, startedAt: Date.now() - 60000 }), false, '一分鐘前開始、沒寫結果');
});
