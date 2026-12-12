// 分類規則與共用小工具。除了 loadSettings 以外都不碰 chrome API，方便用 node 測。

export const OTHER = '其他';
export const DEFAULT_RECENT_MINUTES = 10;

export const DEFAULT_RULES_TEXT = `# 一行一條：網域 = 群組名稱
# 子網域也算，例如 youtube.com 也會對到 m.youtube.com
# 沒對到的分頁照網站分；只有 1 個分頁的網站放進「其他」

# 影音
youtube.com = 影音
youtu.be = 影音
ani.gamer.com.tw = 影音
bilibili.com = 影音
b23.tv = 影音
netflix.com = 影音
twitch.tv = 影音
nicovideo.jp = 影音
abema.tv = 影音
crunchyroll.com = 影音
disneyplus.com = 影音
spotify.com = 影音

# 開發
github.com = 開發
githubusercontent.com = 開發
gitlab.com = 開發
localhost = 開發
127.0.0.1 = 開發
cloudflare.com = 開發
workers.dev = 開發
pages.dev = 開發
stackoverflow.com = 開發
developer.mozilla.org = 開發
developer.chrome.com = 開發
npmjs.com = 開發

# AI
claude.ai = AI
claude.com = AI
chatgpt.com = AI
chat.openai.com = AI
gemini.google.com = AI
aistudio.google.com = AI
notebooklm.google.com = AI
perplexity.ai = AI

# 購物
shopee.tw = 購物
momoshop.com.tw = 購物
pchome.com.tw = 購物
books.com.tw = 購物
ruten.com.tw = 購物
rakuten.com.tw = 購物
tw.buy.yahoo.com = 購物
amazon.com = 購物
amazon.co.jp = 購物
taobao.com = 購物
melonbooks.co.jp = 購物
toranoana.jp = 購物

# 社群
facebook.com = 社群
instagram.com = 社群
threads.net = 社群
threads.com = 社群
x.com = 社群
twitter.com = 社群
reddit.com = 社群
plurk.com = 社群
ptt.cc = 社群
dcard.tw = 社群
discord.com = 社群
forum.gamer.com.tw = 社群
pixiv.net = 社群
`;

// 群組名稱含這些字（不分大小寫）就列進「整理自動化測試群組」
export const DEFAULT_TEST_KEYWORDS_TEXT = `claude
mcp
playwright
自動化
`;

const CATEGORY_COLORS = {
  影音: 'red',
  開發: 'blue',
  AI: 'purple',
  購物: 'orange',
  社群: 'pink',
  [OTHER]: 'grey',
  本機檔案: 'grey',
};
const HASH_COLORS = ['yellow', 'green', 'blue', 'pink', 'purple', 'orange', 'red', 'cyan'];

// 常見的兩層頂級網域，算「網站」時要多取一層
const SECOND_LEVEL = new Set([
  'com.tw', 'org.tw', 'net.tw', 'edu.tw', 'gov.tw', 'idv.tw',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp',
  'co.uk', 'org.uk', 'ac.uk',
  'com.cn', 'com.hk', 'com.au', 'co.kr',
]);

export function normalizeDomain(raw) {
  let d = String(raw || '').trim().toLowerCase();
  d = d.replace(/^[a-z]+:\/\//, '');
  d = d.replace(/[\/?#].*$/, '');
  d = d.replace(/:\d+$/, '');
  d = d.replace(/^\*\./, '');
  return d;
}

// 回傳 { rules: [{domain, name}], bad: [行號] }
export function parseRules(text) {
  const rules = [];
  const bad = [];
  String(text || '').split(/\r?\n/).forEach((line, i) => {
    const s = line.trim();
    if (!s || s.startsWith('#')) return;
    const eq = s.indexOf('=');
    if (eq < 0) { bad.push(i + 1); return; }
    const domain = normalizeDomain(s.slice(0, eq));
    const name = s.slice(eq + 1).trim();
    if (!domain || !name) { bad.push(i + 1); return; }
    rules.push({ domain, name });
  });
  return { rules, bad };
}

export function parseKeywords(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s && !s.startsWith('#'));
}

export function siteOf(host) {
  const h = String(host || '').toLowerCase().replace(/^www\./, '');
  if (!h.includes('.') || /^[\d.]+$/.test(h) || h.startsWith('[')) return h;
  const parts = h.split('.');
  const lastTwo = parts.slice(-2).join('.');
  if (parts.length >= 3 && SECOND_LEVEL.has(lastTwo)) return parts.slice(-3).join('.');
  return lastTwo;
}

function hostMatches(host, domain) {
  return host === domain || host.endsWith('.' + domain);
}

// 回傳 { name, kind: 'rule' | 'domain' }；新分頁、空白頁回傳 null（不分類）
export function classify(url, rules) {
  if (!url || url === 'about:blank') return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol === 'chrome:' && (u.hostname === 'newtab' || u.hostname === 'new-tab-page')) return null;
  if (u.protocol === 'file:') return { name: '本機檔案', kind: 'rule' };
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { name: OTHER, kind: 'rule' };
  const host = u.hostname.toLowerCase();
  let best = null;
  for (const r of rules) {
    if (hostMatches(host, r.domain) && (!best || r.domain.length > best.domain.length)) best = r;
  }
  if (best) return { name: best.name, kind: 'rule' };
  return { name: siteOf(host), kind: 'domain' };
}

export function colorFor(name) {
  if (CATEGORY_COLORS[name]) return CATEGORY_COLORS[name];
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return HASH_COLORS[h % HASH_COLORS.length];
}

export function isTestGroup(title, keywords) {
  const t = String(title || '').toLowerCase();
  if (!t) return false;
  return keywords.some((k) => t.includes(k));
}

export function formatAgo(ts, now = Date.now()) {
  if (!ts) return '不知道';
  const min = Math.floor((now - ts) / 60000);
  if (min < 1) return '剛剛';
  if (min < 60) return `${min} 分鐘前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小時前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export async function loadSettings() {
  const s = await chrome.storage.local.get(['rulesText', 'testKeywordsText', 'recentMinutes']);
  const rulesText = s.rulesText ?? DEFAULT_RULES_TEXT;
  const testKeywordsText = s.testKeywordsText ?? DEFAULT_TEST_KEYWORDS_TEXT;
  return {
    rulesText,
    testKeywordsText,
    rules: parseRules(rulesText).rules,
    testKeywords: parseKeywords(testKeywordsText),
    recentMinutes: Number.isFinite(s.recentMinutes) ? s.recentMinutes : DEFAULT_RECENT_MINUTES,
  };
}
