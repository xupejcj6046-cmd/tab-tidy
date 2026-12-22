import { loadSettings, classify, colorFor, isTestGroup, formatAgo, OTHER } from './lib/rules.js';
import { newerRelease, STATE_KEY, ENABLED_KEY } from './lib/update.js';

const $ = (id) => document.getElementById(id);
const GROUP_DOT = {
  grey: '#80868b', blue: '#1a73e8', red: '#d93025', yellow: '#f9ab00', green: '#188038',
  pink: '#d01884', purple: '#a142f4', cyan: '#007b83', orange: '#fa903e',
};

let settings;
let curWin;
let testRowInfo = new Map(); // groupId -> { recentAtRender }

function setStatus(msg) { $('status').textContent = msg; }

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const c of children) e.append(c);
  return e;
}

async function run(fn) {
  const buttons = [...document.querySelectorAll('button')];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await fn();
  } catch (e) {
    setStatus('出錯了：' + (e?.message || e));
  } finally {
    try {
      await refresh();
    } catch (e) {
      setStatus('重新讀取失敗：' + (e?.message || e) + '。請關掉面板再打開。');
      buttons.forEach((b) => { b.disabled = false; });
    }
  }
}

// ---------- 合併視窗 ----------

async function otherWindows() {
  const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
  // 無痕視窗只跟無痕視窗合併，一般視窗只跟一般視窗合併
  return wins.filter((w) => w.id !== curWin.id && w.incognito === curWin.incognito);
}

async function renderMergeInfo() {
  const others = await otherWindows();
  const n = others.reduce((s, w) => s + w.tabs.length, 0);
  let inTest = 0;
  for (const w of others) {
    const testIds = new Set((await chrome.tabGroups.query({ windowId: w.id }))
      .filter((g) => isTestGroup(g.title, settings.testKeywords)).map((g) => g.id));
    inTest += w.tabs.filter((t) => testIds.has(t.groupId)).length;
  }
  let msg = others.length
    ? `另外還有 ${others.length} 個視窗、${n} 個分頁，會搬到這個視窗的最後面。`
    : '只有這一個視窗，不用合併。';
  if (inTest) msg += `其中 ${inTest} 個在自動化測試群組裡。`;
  $('mergeInfo').textContent = msg;
  $('merge').disabled = others.length === 0;
}

async function merge() {
  const skipTest = $('skipTest').checked;
  const target = curWin.id;
  let pinnedCount = (await chrome.tabs.query({ windowId: target, pinned: true })).length;
  let movedTabs = 0;
  let movedGroups = 0;
  let skipped = 0;
  let emptied = 0;
  let failed = 0;

  for (const w of await otherWindows()) {
    const groups = new Map((await chrome.tabGroups.query({ windowId: w.id })).map((g) => [g.id, g]));
    const tabs = [...w.tabs].sort((a, b) => a.index - b.index);
    const doneGroups = new Set();
    let left = tabs.length;

    for (const t of tabs) {
      if (t.groupId !== -1) {
        if (doneGroups.has(t.groupId)) continue;
        doneGroups.add(t.groupId);
        const g = groups.get(t.groupId);
        const members = tabs.filter((x) => x.groupId === t.groupId);
        if (g && skipTest && isTestGroup(g.title, settings.testKeywords)) { skipped++; continue; }
        // 整個群組一起搬，Chrome 會保留群組；搬完再把名稱、顏色、收合補回去以防萬一
        try {
          const moved = await chrome.tabGroups.move(t.groupId, { windowId: target, index: -1 });
          if (g) {
            await chrome.tabGroups.update(moved?.id ?? t.groupId, { title: g.title, color: g.color, collapsed: g.collapsed });
          }
          for (const m of members) await keepTabState(m);
          movedGroups++;
          movedTabs += members.length;
          left -= members.length;
        } catch {
          failed += members.length; // 群組在搬的途中被關掉或拆掉
        }
      } else {
        // 釘選分頁只能放在釘選區，接在目前視窗的釘選分頁後面
        try {
          await chrome.tabs.move(t.id, { windowId: target, index: t.pinned ? pinnedCount : -1 });
          if (t.pinned) pinnedCount++;
          await keepTabState(t);
          movedTabs++;
          left--;
        } catch {
          failed++; // 分頁在搬的途中被關掉
        }
      }
    }
    if (left === 0) emptied++;
  }

  let msg = `合併好了：搬了 ${movedTabs} 個分頁（其中 ${movedGroups} 個群組）`;
  if (emptied) msg += `，${emptied} 個視窗搬空後自動關閉`;
  msg += '。';
  if (skipped) msg += `有 ${skipped} 個自動化測試群組沒搬，留在原本的視窗。`;
  if (failed) msg += `有 ${failed} 個分頁在搬的時候不見了（可能剛好被關掉），已跳過。`;
  setStatus(msg);
}

// 搬完確認釘選、靜音沒跑掉
async function keepTabState(before) {
  let after;
  try { after = await chrome.tabs.get(before.id); } catch { return; }
  const fix = {};
  if (after.pinned !== before.pinned) fix.pinned = before.pinned;
  const wasMuted = !!before.mutedInfo?.muted;
  if (!!after.mutedInfo?.muted !== wasMuted) fix.muted = wasMuted;
  if (Object.keys(fix).length) await chrome.tabs.update(before.id, fix);
}

// ---------- 自動分類 ----------

async function classifyTabs() {
  const tabs = await chrome.tabs.query({ windowId: curWin.id });
  const groups = await chrome.tabGroups.query({ windowId: curWin.id });
  const existing = new Map();
  // 測試群組不當成分類的目的地，免得自己的分頁被塞進去、之後跟著測試群組被關
  for (const g of groups) {
    if (g.title && !existing.has(g.title) && !isTestGroup(g.title, settings.testKeywords)) existing.set(g.title, g.id);
  }

  const buckets = new Map(); // name -> { kind, ids }
  for (const t of tabs) {
    if (t.groupId !== -1 || t.pinned) continue;
    const c = classify(t.url || t.pendingUrl, settings.rules);
    if (!c) continue;
    if (!buckets.has(c.name)) buckets.set(c.name, { kind: c.kind, ids: [] });
    buckets.get(c.name).ids.push(t.id);
  }

  // 只有 1 個分頁的網站不另外開群組，放進「其他」（除非已經有同名群組）
  const final = new Map();
  const others = [];
  for (const [name, b] of buckets) {
    if (b.kind === 'domain' && b.ids.length < 2 && !existing.has(name)) others.push(...b.ids);
    else final.set(name, b.ids);
  }
  if (others.length) final.set(OTHER, [...(final.get(OTHER) || []), ...others]);

  let grouped = 0;
  let created = 0;
  for (const [name, ids] of final) {
    if (existing.has(name)) {
      await chrome.tabs.group({ groupId: existing.get(name), tabIds: ids });
    } else {
      const gid = await chrome.tabs.group({ tabIds: ids, createProperties: { windowId: curWin.id } });
      await chrome.tabGroups.update(gid, { title: name, color: colorFor(name), collapsed: false });
      created++;
    }
    grouped += ids.length;
  }

  setStatus(grouped
    ? `分好了：${grouped} 個分頁放進 ${final.size} 個群組（新開 ${created} 個）。`
    : '沒有要分類的分頁（都已經在群組裡、是釘選的，或是空白新分頁）。');
}

// ---------- 重複分頁 ----------

async function findDupes() {
  const tabs = await chrome.tabs.query({ windowId: curWin.id });
  const groups = await chrome.tabGroups.query({ windowId: curWin.id });
  // 自動化測試群組裡的分頁不算，避免關到正在跑的測試
  const testIds = new Set(groups.filter((g) => isTestGroup(g.title, settings.testKeywords)).map((g) => g.id));
  const byUrl = new Map();
  for (const t of tabs) {
    if (testIds.has(t.groupId)) continue;
    const url = t.url || t.pendingUrl;
    if (!url || url === 'about:blank' || url.startsWith('chrome://newtab')) continue;
    if (!byUrl.has(url)) byUrl.set(url, []);
    byUrl.get(url).push(t);
  }
  return [...byUrl.values()].filter((list) => list.length > 1);
}

// 留下：目前分頁 > 釘選 > 在群組裡 > 最前面那個；釘選的多餘分頁也不關
function extrasOf(list) {
  const score = (t) => (t.active ? 8 : 0) + (t.pinned ? 4 : 0) + (t.groupId !== -1 ? 2 : 0);
  const sorted = [...list].sort((a, b) => score(b) - score(a) || a.index - b.index);
  return sorted.slice(1).filter((t) => !t.pinned && !t.active);
}

async function closeDupes(sets) {
  const ids = sets.flatMap((list) => extrasOf(list).map((t) => t.id));
  if (!ids.length) { setStatus('沒有可以關的重複分頁。'); return; }
  await chrome.tabs.remove(ids);
  setStatus(`關掉 ${ids.length} 個重複分頁。按 Ctrl+Shift+T 可以救回來。`);
}

async function renderDupes() {
  const box = $('dupes');
  box.replaceChildren();
  const sets = await findDupes();
  if (!sets.length) { box.append(el('p', { className: 'empty', textContent: '沒有重複的分頁。' })); return; }
  const ul = el('ul', { className: 'list' });
  for (const list of sets) {
    const extra = extrasOf(list).length;
    const btn = el('button', { className: 'small', textContent: `關掉多的 ${extra} 個`, disabled: extra === 0 });
    const url = list[0].url || list[0].pendingUrl;
    // 按下去當下重新查一次，避免關到已經換網址、變成目前分頁或已經關掉的分頁
    btn.onclick = () => run(async () => closeDupes((await findDupes()).filter((l) => (l[0].url || l[0].pendingUrl) === url)));
    ul.append(el('li', {},
      el('div', { className: 'grow' },
        el('div', { className: 'name', textContent: list[0].title || list[0].url, title: list[0].url }),
        el('div', { className: 'meta', textContent: `開了 ${list.length} 個` })),
      btn));
  }
  box.append(ul);
  if (sets.length > 1) {
    const all = el('button', { className: 'small', textContent: '全部關掉多的' });
    all.onclick = () => run(async () => closeDupes(await findDupes()));
    box.append(all);
  }
}

// ---------- 整理自動化測試群組 ----------

async function testGroupList() {
  const groups = (await chrome.tabGroups.query({})).filter((g) => isTestGroup(g.title, settings.testKeywords));
  const activity = (await chrome.storage.session.get('groupActivity')).groupActivity || {};
  const allTabs = await chrome.tabs.query({});
  const now = Date.now();
  return groups.map((g) => {
    const tabs = allTabs.filter((t) => t.groupId === g.id);
    const last = Math.max(activity[g.id] || 0, ...tabs.map((t) => t.lastAccessed || 0));
    return { group: g, tabs, last, recent: now - last < settings.recentMinutes * 60000 };
  });
}

async function renderTestGroups() {
  const box = $('testGroups');
  // 重畫前記住使用者手動改過的勾選，避免按了別的按鈕後又變回預設
  const prevChecked = new Map([...box.querySelectorAll('input[type=checkbox]')].map((c) => [Number(c.value), c.checked]));
  const prevInfo = testRowInfo;
  box.replaceChildren();
  testRowInfo = new Map();
  const list = await testGroupList();
  $('closeTest').disabled = list.length === 0;
  if (!list.length) { box.append(el('p', { className: 'empty', textContent: '沒有找到自動化測試群組。' })); return; }
  list.sort((a, b) => a.last - b.last);
  const ul = el('ul', { className: 'list' });
  for (const item of list) {
    const g = item.group;
    const prev = prevInfo.get(g.id);
    // 已經顯示過的群組沿用第一次顯示時的「正在用」判斷和使用者的勾選；
    // 這樣之後才開始動的群組，就算還勾著，按關閉時也會被跳過
    testRowInfo.set(g.id, { recentAtRender: prev ? prev.recentAtRender : item.recent });
    const checked = prevChecked.has(g.id) ? prevChecked.get(g.id) : !item.recent;
    const cb = el('input', { type: 'checkbox', checked, value: String(g.id) });
    const dot = el('span', { className: 'dot' });
    dot.style.background = GROUP_DOT[g.color] || '#999';
    const meta = el('div', { className: 'meta' },
      `${item.tabs.length} 個分頁・最後動作：${formatAgo(item.last)}`);
    if (item.recent) meta.append(el('span', { className: 'recent', textContent: `（${settings.recentMinutes} 分鐘內有動過）` }));
    ul.append(el('li', {},
      el('label', { className: 'grow' },
        cb, ' ', dot,
        el('span', { className: 'name', textContent: g.title }),
        meta)));
  }
  box.append(ul);
}

async function closeCheckedTestGroups() {
  const checked = [...document.querySelectorAll('#testGroups input[type=checkbox]:checked')].map((c) => Number(c.value));
  if (!checked.length) { setStatus('沒有勾選任何群組。'); return; }
  const now = await testGroupList();
  const byId = new Map(now.map((x) => [x.group.id, x]));
  let closedGroups = 0;
  let closedTabs = 0;
  let skipped = 0;
  for (const id of checked) {
    const item = byId.get(id);
    if (!item) continue; // 已經不在了
    // 打開面板之後才開始有動作的，先跳過，免得關到剛開始跑的測試
    if (item.recent && !testRowInfo.get(id)?.recentAtRender) { skipped++; continue; }
    if (item.tabs.length) await chrome.tabs.remove(item.tabs.map((t) => t.id));
    closedGroups++;
    closedTabs += item.tabs.length;
  }
  let msg = `關掉 ${closedGroups} 個群組、${closedTabs} 個分頁。按 Ctrl+Shift+T 可以救回來。`;
  if (skipped) msg += `有 ${skipped} 個群組剛剛才有動作，先跳過。`;
  setStatus(msg);
}

// ---------- 啟動 ----------

async function refresh() {
  await Promise.all([renderMergeInfo(), renderDupes(), renderTestGroups()]);
  for (const b of [$('classify')]) b.disabled = false;
}

// 背景查到新版時，面板最上面說一聲，附下載頁
async function renderUpdateNote() {
  const got = await chrome.storage.local.get([STATE_KEY, ENABLED_KEY]);
  const next = got[ENABLED_KEY] === false ? null
    : newerRelease(got[STATE_KEY], chrome.runtime.getManifest().version);
  const note = $('updateNote');
  note.hidden = !next;
  if (!next) return;
  note.replaceChildren(`有新版 ${next.version}　`, el('a', { href: next.url, target: '_blank', rel: 'noopener', textContent: '下載頁' }));
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (STATE_KEY in changes || ENABLED_KEY in changes)) renderUpdateNote().catch(() => {});
});

async function init() {
  renderUpdateNote().catch(() => {});
  settings = await loadSettings();
  curWin = await chrome.windows.getCurrent();
  $('testHint').textContent = `名稱像 Claude、MCP、Playwright 的群組。${settings.recentMinutes} 分鐘內有動過的預設不勾，避免關到正在跑的測試。`;
  $('openOptions').onclick = (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); };
  $('merge').onclick = () => run(merge);
  $('classify').onclick = () => run(classifyTabs);
  $('closeTest').onclick = () => run(closeCheckedTestGroups);
  await refresh();
}

init().catch((e) => setStatus('讀取失敗：' + (e?.message || e)));
