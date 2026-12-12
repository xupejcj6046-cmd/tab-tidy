import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classify, parseRules, parseKeywords, siteOf, isTestGroup, colorFor,
  DEFAULT_RULES_TEXT, DEFAULT_TEST_KEYWORDS_TEXT, OTHER,
} from '../lib/rules.js';

const { rules, bad } = parseRules(DEFAULT_RULES_TEXT);
const kw = parseKeywords(DEFAULT_TEST_KEYWORDS_TEXT);

test('預設規則每行都看得懂', () => {
  assert.deepEqual(bad, []);
  assert.ok(rules.length > 50);
});

test('內建分類', () => {
  const c = (u) => classify(u, rules)?.name;
  assert.equal(c('https://www.youtube.com/watch?v=1'), '影音');
  assert.equal(c('https://m.youtube.com/'), '影音');
  assert.equal(c('https://ani.gamer.com.tw/animeVideo.php?sn=1'), '影音');
  assert.equal(c('https://forum.gamer.com.tw/B.php?bsn=60076'), '社群');
  assert.equal(c('https://www.bilibili.com/video/x'), '影音');
  assert.equal(c('https://github.com/a/b'), '開發');
  assert.equal(c('http://localhost:5173/'), '開發');
  assert.equal(c('http://127.0.0.1:8787/x'), '開發');
  assert.equal(c('https://dash.cloudflare.com/'), '開發');
  assert.equal(c('https://claude.ai/new'), 'AI');
  assert.equal(c('https://chatgpt.com/'), 'AI');
  assert.equal(c('https://gemini.google.com/app'), 'AI');
  assert.equal(c('https://shopee.tw/x'), '購物');
  assert.equal(c('https://24h.pchome.com.tw/x'), '購物');
  assert.equal(c('https://x.com/a'), '社群');
  assert.equal(c('https://www.threads.com/@a'), '社群');
});

test('沒對到的照網站分', () => {
  assert.deepEqual(classify('https://news.example.co.jp/a', rules), { name: 'example.co.jp', kind: 'domain' });
  assert.deepEqual(classify('https://www.wikipedia.org/', rules), { name: 'wikipedia.org', kind: 'domain' });
  assert.equal(classify('https://share.dmhy.org/', rules).name, 'dmhy.org');
});

test('不分類新分頁和空白頁；特殊頁面歸其他', () => {
  assert.equal(classify('chrome://newtab/', rules), null);
  assert.equal(classify('about:blank', rules), null);
  assert.equal(classify('', rules), null);
  assert.equal(classify('chrome://settings/', rules).name, OTHER);
  assert.equal(classify('file:///D:/a.html', rules).name, '本機檔案');
});

test('最長的規則優先', () => {
  const r = parseRules('google.com = 搜尋\ngemini.google.com = AI').rules;
  assert.equal(classify('https://gemini.google.com/app', r).name, 'AI');
  assert.equal(classify('https://www.google.com/search', r).name, '搜尋');
});

test('規則寫法容錯', () => {
  const p = parseRules('https://www.Foo.com/path = 甲\n*.bar.com = 乙\n壞掉的行\n= 沒網域\n# 註解');
  assert.deepEqual(p.rules, [{ domain: 'www.foo.com', name: '甲' }, { domain: 'bar.com', name: '乙' }]);
  assert.deepEqual(p.bad, [3, 4]);
  assert.equal(classify('https://a.bar.com/', p.rules).name, '乙');
});

test('siteOf', () => {
  assert.equal(siteOf('www.books.com.tw'), 'books.com.tw');
  assert.equal(siteOf('a.b.example.com'), 'example.com');
  assert.equal(siteOf('localhost'), 'localhost');
  assert.equal(siteOf('192.168.1.1'), '192.168.1.1');
});

test('測試群組判斷', () => {
  assert.ok(isTestGroup('Claude', kw));
  assert.ok(isTestGroup('Claude (MCP)', kw));
  assert.ok(isTestGroup('mcp-test', kw));
  assert.ok(!isTestGroup('影音', kw));
  assert.ok(!isTestGroup('', kw));
  assert.ok(!isTestGroup(undefined, kw));
});

test('顏色固定', () => {
  assert.equal(colorFor('影音'), 'red');
  assert.equal(colorFor('example.com'), colorFor('example.com'));
});
