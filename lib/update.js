// 查 GitHub 有沒有新版。只提示、不下載不安裝。
// 每天最多查一次，最多等 5 秒，查不到就算了，下次再說。
// 只連 api.github.com，不帶 cookie，也不送任何設定或分頁資料。

export const REPO = 'xupejcj6046-cmd/tab-tidy';
export const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASE_PAGE = `https://github.com/${REPO}/releases/tag/`;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const TIMEOUT_MS = 5000;
export const STATE_KEY = 'updateCheck';
export const ENABLED_KEY = 'updateCheckEnabled';

// 「1.2.3」「v1.2.3」都認，最多 4 段、每段 0～65535（Chrome 的版本規則）；其他格式當作不認得
export function parseVersion(text) {
  if (typeof text !== 'string') return null;
  const m = /^v?(\d{1,5}(?:\.\d{1,5}){0,3})$/.exec(text.trim());
  if (!m) return null;
  const parts = m[1].split('.').map(Number);
  if (parts.some((n) => n > 65535)) return null;
  while (parts.length < 4) parts.push(0);
  return parts;
}

export function compareVersions(a, b) {
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

export function releaseUrl(tag) {
  return RELEASE_PAGE + encodeURIComponent(tag);
}

// 存著的結果比目前版本新，就回 { version, tag, url }
export function newerRelease(state, currentVersion) {
  const tag = state?.latestTag;
  const latest = parseVersion(tag);
  const current = parseVersion(currentVersion);
  if (!latest || !current || compareVersions(latest, current) <= 0) return null;
  const version = tag.trim().replace(/^v/, '');
  return { version, tag: tag.trim(), url: releaseUrl(tag.trim()) };
}

// 有開、而且離上次超過一天（時鐘被調回去也重查）
export function isDue(enabled, now, lastCheck) {
  if (enabled === false) return false;
  const last = Number(lastCheck) || 0;
  return now - last >= DAY_MS || now < last;
}

// 問 GitHub 最新的 Release，回 tag。網路錯誤、逾時、HTTP 錯誤、看不懂的回應都丟錯誤
export async function fetchLatestTag(fetchImpl = fetch, timeoutMs = TIMEOUT_MS) {
  const ac = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    // 先記成逾時再中止，不然 fetch 的「中止」錯誤會先到
    timer = setTimeout(() => { reject(new Error('逾時')); ac.abort(); }, timeoutMs);
  });
  try {
    const res = await Promise.race([
      fetchImpl(API_URL, {
        credentials: 'omit',
        cache: 'no-store',
        headers: { Accept: 'application/vnd.github+json' },
        signal: ac.signal,
      }),
      timeout,
    ]);
    if (!res.ok) throw new Error(`GitHub 回 HTTP ${res.status}`);
    const data = await Promise.race([res.json(), timeout]);
    const tag = data?.tag_name;
    if (typeof tag !== 'string' || !parseVersion(tag)) throw new Error('看不懂 GitHub 的版本號');
    return tag.trim();
  } finally {
    clearTimeout(timer);
  }
}

// 還在查：開始了、沒寫結果，而且還沒超過逾時太久（背景被關掉時不會一直卡在「查詢中」）
export function isPending(state, now = Date.now()) {
  return !!state?.pending && now - (Number(state.startedAt) || 0) < TIMEOUT_MS * 3;
}

// 現在就查一次，結果存起來。查不到時保留上次查到的版本號。
// 關掉查新版就不查；比這次晚開始的查詢已經在跑，就不拿這次的結果蓋掉它
export async function checkNow({ storage, fetchImpl = fetch, now = Date.now(), timeoutMs = TIMEOUT_MS }) {
  const got = await storage.get([STATE_KEY, ENABLED_KEY]);
  const old = got[STATE_KEY] || {};
  if (got[ENABLED_KEY] === false) return old;
  // 先記下時間，查詢途中重開也不會一直重查
  await storage.set({ [STATE_KEY]: { ...old, lastCheck: now, startedAt: now, pending: true } });
  let tag = null;
  let error = null;
  try {
    tag = await fetchLatestTag(fetchImpl, timeoutMs);
  } catch (e) {
    error = String(e?.message || e);
  }
  const cur = (await storage.get(STATE_KEY))[STATE_KEY] || {};
  if ((Number(cur.startedAt) || 0) > now) return cur;
  const state = error
    ? { ...cur, lastCheck: now, startedAt: now, pending: false, lastError: error, latestTag: cur.latestTag ?? null }
    : { lastCheck: now, startedAt: now, pending: false, latestTag: tag, lastError: null };
  await storage.set({ [STATE_KEY]: state });
  return state;
}

// 開背景時呼叫：該查才查
export async function maybeCheck({ storage, fetchImpl = fetch, now = Date.now() }) {
  const got = await storage.get([STATE_KEY, ENABLED_KEY]);
  const enabled = got[ENABLED_KEY] !== false;
  if (!isDue(enabled, now, got[STATE_KEY]?.lastCheck)) return null;
  return checkNow({ storage, fetchImpl, now });
}
