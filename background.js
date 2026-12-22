import { maybeCheck, newerRelease, STATE_KEY, ENABLED_KEY } from './lib/update.js';

// 記錄每個分頁群組最後一次有動作的時間（換網址、載入、切到該分頁、加分頁）。
// Chrome 沒有「群組最後使用時間」，自動化測試在背景換頁也不會更新分頁的 lastAccessed，
// 所以自己記，給「整理自動化測試群組」判斷 10 分鐘內有沒有人在用。只存在這次開機的 session 裡。

const KEY = 'groupActivity';
let queue = Promise.resolve();

function touch(groupId) {
  if (typeof groupId !== 'number' || groupId < 0) return;
  const now = Date.now();
  // 排隊寫，避免同時兩個事件互相蓋掉
  queue = queue.then(async () => {
    const data = (await chrome.storage.session.get(KEY))[KEY] || {};
    data[groupId] = now;
    await chrome.storage.session.set({ [KEY]: data });
  }).catch(() => {});
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url || info.status || info.title || 'groupId' in info) touch(tab.groupId);
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try { touch((await chrome.tabs.get(tabId)).groupId); } catch { /* 分頁已關 */ }
});

chrome.tabs.onCreated.addListener((tab) => touch(tab.groupId));
chrome.tabGroups.onCreated.addListener((g) => touch(g.id));

chrome.tabGroups.onRemoved.addListener((g) => {
  queue = queue.then(async () => {
    const data = (await chrome.storage.session.get(KEY))[KEY] || {};
    delete data[g.id];
    await chrome.storage.session.set({ [KEY]: data });
  }).catch(() => {});
});

// ── 查新版：開背景時每天最多查一次 GitHub，有新版就在圖示加「新」──

async function refreshBadge() {
  const got = await chrome.storage.local.get([STATE_KEY, ENABLED_KEY]);
  const next = got[ENABLED_KEY] === false ? null
    : newerRelease(got[STATE_KEY], chrome.runtime.getManifest().version);
  await chrome.action.setBadgeText({ text: next ? '新' : '' });
  if (next) await chrome.action.setBadgeBackgroundColor({ color: '#b3261e' });
  await chrome.action.setTitle({ title: next ? `分頁整理（有新版 ${next.version}）` : '分頁整理' });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (STATE_KEY in changes || ENABLED_KEY in changes)) refreshBadge().catch(() => {});
});

refreshBadge().catch(() => {});
maybeCheck({ storage: chrome.storage.local }).catch(() => {});
