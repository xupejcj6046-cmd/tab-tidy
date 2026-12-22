// 端對端測試：開一個獨立的 Edge（暫存設定檔，跟你平常的瀏覽器完全分開），
// 載入這個擴充，自己建測試視窗和分頁，按面板上的按鈕，檢查結果並截圖。
// 所有網址都由測試攔下來回假網頁，不會真的連網。
// 用法：node test/e2e.mjs（HEADED=1 會顯示視窗）

import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 截圖預設放系統暫存資料夾（不放進倉庫）；想自己留著看就設 SHOTS_DIR
const SHOTS = process.env.SHOTS_DIR || path.join(os.tmpdir(), 'tab-tidy-e2e-shots');
mkdirSync(SHOTS, { recursive: true });

// Playwright 從這兩處找：環境變數 PLAYWRIGHT_DIR（放著 playwright 套件的 node_modules 資料夾）、或本資料夾的 node_modules
const PW_DIRS = [process.env.PLAYWRIGHT_DIR, path.join(ROOT, 'node_modules')].filter(Boolean);
let chromium;
for (const d of PW_DIRS) {
  if (!existsSync(path.join(d, 'playwright'))) continue;
  try { ({ chromium } = createRequire(path.resolve(d, 'x.js'))('playwright')); break; } catch { /* 試下一個 */ }
}
if (!chromium) { console.log('找不到 Playwright（找過：' + PW_DIRS.join('；') + '）。先在別處裝好 playwright，再把 PLAYWRIGHT_DIR 設成它的 node_modules 資料夾。'); process.exit(3); }

const profile = path.join(os.tmpdir(), 'tab-tidy-e2e-' + Date.now());
const ctx = await chromium.launchPersistentContext(profile, {
  channel: process.env.PW_CHANNEL || 'msedge',
  headless: !process.env.HEADED,
  viewport: { width: 380, height: 1000 },
  // 所有網域都指到不存在的位置，保證測試不連外網（分頁網址還是原本的，分類照樣判斷）
  args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`, '--host-resolver-rules=MAP * ~NOTFOUND'],
});

let pass = 0;
let fail = 0;
function check(name, ok, extra = '') {
  if (ok) { pass++; console.log('  過  ' + name); } else { fail++; console.log('  失敗 ' + name + (extra ? '：' + extra : '')); }
}

try {
  await ctx.route(/^https?:\/\//, (route) => {
    const u = new URL(route.request().url());
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<title>${u.hostname}${u.pathname}</title><h1>${u.href}</h1>` });
  });

  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = new URL(sw.url()).host;
  console.log('擴充 ID：' + extId);

  const popupUrl = `chrome-extension://${extId}/popup.html`;
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto(popupUrl);

  // ---------- 建測試環境 ----------
  const setup = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const me = await chrome.windows.getCurrent();
    const w1 = me.id;
    const mk = (url, opt = {}) => chrome.tabs.create({ windowId: w1, url, active: false, ...opt });
    await mk('https://www.youtube.com/watch?v=a');
    const gh = await mk('https://github.com/x/y');
    await mk('https://github.com/x/y'); // 重複
    await mk('http://localhost:5173/');
    await mk('https://claude.ai/new');
    await mk('https://share.dmhy.org/');
    await mk('https://en.wikipedia.org/wiki/A');
    await mk('https://en.wikipedia.org/wiki/B');
    const pin1 = await mk('https://example.com/pinned-w1', { pinned: true });

    // 視窗 2：一般分頁、自己的群組（收合）、釘選、靜音
    const w2 = await chrome.windows.create({ url: ['https://www.bilibili.com/video/1', 'https://shopee.tw/item'], focused: false });
    const g1 = await chrome.tabs.create({ windowId: w2.id, url: 'https://news.example.net/a', active: false });
    const g2 = await chrome.tabs.create({ windowId: w2.id, url: 'https://news.example.net/b', active: false });
    const myGroup = await chrome.tabs.group({ tabIds: [g1.id, g2.id], createProperties: { windowId: w2.id } });
    await chrome.tabGroups.update(myGroup, { title: '我的群組', color: 'yellow', collapsed: true });
    const pin2 = await chrome.tabs.create({ windowId: w2.id, url: 'https://example.com/pinned-w2', pinned: true, active: false });
    const muted = await chrome.tabs.create({ windowId: w2.id, url: 'https://www.twitch.tv/x', active: false });
    await chrome.tabs.update(muted.id, { muted: true });
    await chrome.tabs.update(g1.id, { muted: true });

    // 視窗 3：Claude 測試群組＋一個一般分頁
    const w3 = await chrome.windows.create({ url: 'https://x.com/someone', focused: false });
    const t1 = await chrome.tabs.create({ windowId: w3.id, url: 'http://localhost:9999/test-a', active: false });
    const t2 = await chrome.tabs.create({ windowId: w3.id, url: 'http://localhost:9999/test-b', active: false });
    const testGroup = await chrome.tabs.group({ tabIds: [t1.id, t2.id], createProperties: { windowId: w3.id } });
    await chrome.tabGroups.update(testGroup, { title: 'Claude (MCP)', color: 'orange' });

    await chrome.windows.update(w1, { focused: true });
    await wait(1500);
    return { w1, w2: w2.id, w3: w3.id, gh: gh.id, pin1: pin1.id, pin2: pin2.id, muted: muted.id, g1: g1.id, g2: g2.id, testGroup };
  });

  await page.reload();
  await page.waitForSelector('#testGroups li, #testGroups .empty');
  await page.screenshot({ path: path.join(SHOTS, '01-打開面板.png'), fullPage: true });

  const mergeInfo = await page.textContent('#mergeInfo');
  check('面板顯示另外 2 個視窗', mergeInfo.includes('2 個視窗'), mergeInfo);
  check('面板說明有幾個分頁在測試群組', mergeInfo.includes('其中 2 個在自動化測試群組'), mergeInfo);
  const tgText = await page.textContent('#testGroups');
  check('測試群組清單列出 Claude (MCP)', tgText.includes('Claude (MCP)') && tgText.includes('2 個分頁'), tgText);
  check('剛建好的測試群組預設不勾', !(await page.isChecked('#testGroups input[type=checkbox]')));
  const dupText = await page.textContent('#dupes');
  check('標出重複的 github 分頁', dupText.includes('開了 2 個'), dupText);

  // ---------- 合併 ----------
  await page.click('#merge');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('合併好了'));
  console.log('  狀態：' + await page.textContent('#status'));
  await page.screenshot({ path: path.join(SHOTS, '02-合併後.png'), fullPage: true });

  const afterMerge = await page.evaluate(async (s) => {
    const wins = await chrome.windows.getAll({ populate: true });
    const tabs = await chrome.tabs.query({});
    const byId = Object.fromEntries(tabs.map((t) => [t.id, t]));
    const groups = await chrome.tabGroups.query({});
    const mine = groups.find((g) => g.title === '我的群組');
    const tg = groups.find((g) => g.title === 'Claude (MCP)');
    const w1Tabs = tabs.filter((t) => t.windowId === s.w1).sort((a, b) => a.index - b.index);
    return {
      winIds: wins.map((w) => w.id),
      mine, tg,
      g1: byId[s.g1], g2: byId[s.g2], pin2: byId[s.pin2], pin1: byId[s.pin1], muted: byId[s.muted],
      pinnedPrefix: w1Tabs.findIndex((t) => !t.pinned),
      pinnedCount: w1Tabs.filter((t) => t.pinned).length,
      w3Tabs: tabs.filter((t) => t.windowId === s.w3).map((t) => t.url),
    };
  }, setup);

  check('視窗 2 搬空後自動關閉', !afterMerge.winIds.includes(setup.w2));
  check('視窗 3 留著（裡面是測試群組）', afterMerge.winIds.includes(setup.w3));
  check('測試群組沒被搬走', afterMerge.tg && afterMerge.tg.windowId === setup.w3);
  check('視窗 3 只剩測試群組的 2 個分頁', afterMerge.w3Tabs.length === 2 && afterMerge.w3Tabs.every((u) => u.includes('localhost:9999')), JSON.stringify(afterMerge.w3Tabs));
  check('我的群組搬到主視窗', afterMerge.mine?.windowId === setup.w1);
  check('我的群組名稱、顏色保留', afterMerge.mine?.title === '我的群組' && afterMerge.mine?.color === 'yellow');
  check('我的群組保持收合', afterMerge.mine?.collapsed === true);
  check('群組裡的 2 個分頁都還在群組裡', afterMerge.g1?.groupId === afterMerge.mine?.id && afterMerge.g2?.groupId === afterMerge.mine?.id);
  check('群組裡的靜音分頁還是靜音', afterMerge.g1?.mutedInfo?.muted === true);
  check('一般靜音分頁還是靜音', afterMerge.muted?.windowId === setup.w1 && afterMerge.muted?.mutedInfo?.muted === true);
  check('視窗 2 的釘選分頁還是釘選', afterMerge.pin2?.windowId === setup.w1 && afterMerge.pin2?.pinned === true);
  check('釘選分頁都在最前面', afterMerge.pinnedCount === 2 && afterMerge.pinnedPrefix === 2, `釘選 ${afterMerge.pinnedCount}，第一個非釘選在 ${afterMerge.pinnedPrefix}`);

  // ---------- 自動分類 ----------
  await page.click('#classify');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('分好了'));
  console.log('  狀態：' + await page.textContent('#status'));
  await page.screenshot({ path: path.join(SHOTS, '03-分類後.png'), fullPage: true });

  const afterClassify = await page.evaluate(async (s) => {
    const tabs = await chrome.tabs.query({ windowId: s.w1 });
    const groups = await chrome.tabGroups.query({ windowId: s.w1 });
    const title = Object.fromEntries(groups.map((g) => [g.id, g.title]));
    const color = Object.fromEntries(groups.map((g) => [g.title, g.color]));
    const where = {};
    for (const t of tabs) where[t.url] = { group: title[t.groupId] || null, pinned: t.pinned };
    return { where, color, titles: groups.map((g) => g.title) };
  }, setup);
  const W = afterClassify.where;
  const g = (u) => W[u]?.group;
  check('YouTube、Bilibili、Twitch 進「影音」', g('https://www.youtube.com/watch?v=a') === '影音' && g('https://www.bilibili.com/video/1') === '影音' && g('https://www.twitch.tv/x') === '影音');
  check('github、localhost 進「開發」', g('https://github.com/x/y') === '開發' && g('http://localhost:5173/') === '開發');
  check('claude.ai 進「AI」', g('https://claude.ai/new') === 'AI');
  check('shopee 進「購物」', g('https://shopee.tw/item') === '購物');
  check('同網站 2 個分頁照網域分（wikipedia.org）', g('https://en.wikipedia.org/wiki/A') === 'wikipedia.org' && g('https://en.wikipedia.org/wiki/B') === 'wikipedia.org');
  check('只有 1 個分頁的網站進「其他」', g('https://share.dmhy.org/') === '其他');
  check('原本的群組不動', g('https://news.example.net/a') === '我的群組' && g('https://news.example.net/b') === '我的群組');
  check('釘選分頁不分類', W['https://example.com/pinned-w1']?.group === null && W['https://example.com/pinned-w1']?.pinned === true);
  check('群組顏色照分類', afterClassify.color['影音'] === 'red' && afterClassify.color['開發'] === 'blue' && afterClassify.color['AI'] === 'purple');

  // 再按一次分類：沒有新的要分
  await page.click('#classify');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('沒有要分類'));
  check('再按一次分類不會亂動', true);

  // ---------- 關重複 ----------
  const dupBefore = await page.evaluate(async () => (await chrome.tabs.query({ url: 'https://github.com/x/y' })).length);
  await page.click('#dupes button');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('重複分頁'));
  const dupAfter = await page.evaluate(async () => (await chrome.tabs.query({ url: 'https://github.com/x/y' })).length);
  check('重複的 github 分頁關到剩 1 個', dupBefore === 2 && dupAfter === 1, `${dupBefore} → ${dupAfter}`);
  check('面板顯示沒有重複了', (await page.textContent('#dupes')).includes('沒有重複'));

  // ---------- 測試群組 ----------
  // 剛建好的群組算「正在用」，勾都不勾直接按 → 不會關
  await page.click('#closeTest');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('沒有勾選'));
  const stillThere = await page.evaluate(async () => (await chrome.tabGroups.query({ title: 'Claude (MCP)' })).length);
  check('沒勾的測試群組不會被關', stillThere === 1);

  // 把「正在用」的時間設成 0 分鐘，模擬群組已經放很久
  await page.evaluate(() => chrome.storage.local.set({ recentMinutes: 0 }));
  await page.reload();
  await page.waitForSelector('#testGroups li');
  check('放久的測試群組預設會勾', await page.isChecked('#testGroups input[type=checkbox]'));
  // 使用者手動取消勾選後，按別的按鈕讓清單重畫，勾選不能變回預設
  await page.uncheck('#testGroups input[type=checkbox]');
  await page.evaluate(() => { document.getElementById('status').textContent = ''; });
  await page.click('#classify');
  await page.waitForFunction(() => document.getElementById('status').textContent.length > 0);
  await page.waitForSelector('#testGroups li');
  check('手動取消的勾在清單重畫後還是取消', !(await page.isChecked('#testGroups input[type=checkbox]')));
  await page.check('#testGroups input[type=checkbox]');
  await page.screenshot({ path: path.join(SHOTS, '04-測試群組清單.png'), fullPage: true });
  await page.click('#closeTest');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('個群組'));
  console.log('  狀態：' + await page.textContent('#status'));
  const tgAfter = await page.evaluate(async (s) => ({
    groups: (await chrome.tabGroups.query({ title: 'Claude (MCP)' })).length,
    w3: (await chrome.windows.getAll()).some((w) => w.id === s.w3),
  }), setup);
  check('勾選的測試群組關掉了', tgAfter.groups === 0);
  check('視窗 3 關空後自動消失', !tgAfter.w3);
  await page.screenshot({ path: path.join(SHOTS, '05-關閉測試群組後.png'), fullPage: true });
  await page.evaluate(() => chrome.storage.local.remove('recentMinutes'));

  // ---------- 設定頁 ----------
  const opt = await ctx.newPage();
  await opt.setViewportSize({ width: 700, height: 900 });
  await opt.goto(`chrome-extension://${extId}/options.html`);
  await opt.waitForFunction(() => document.getElementById('rules').value.length > 100);
  await opt.fill('#rules', (await opt.inputValue('#rules')) + '\nexample.net = 新聞\n');
  await opt.click('#save');
  await opt.waitForFunction(() => document.getElementById('status').textContent.includes('已儲存'));
  check('設定頁存規則', true);
  await opt.fill('#recentMinutes', '');
  await opt.click('#save');
  await opt.waitForFunction(() => document.getElementById('status').textContent.includes('分鐘數'));
  check('分鐘欄位空白不會存成 0', true);
  await opt.fill('#recentMinutes', '10');
  await opt.fill('#rules', '亂寫一行');
  await opt.click('#save');
  await opt.waitForFunction(() => document.getElementById('status').textContent.includes('看不懂'));
  check('設定頁擋下寫錯的規則', true);
  await opt.goto(`chrome-extension://${extId}/options.html`);
  await opt.waitForFunction(() => document.getElementById('rules').value.length > 100);
  check('寫錯的沒存進去、上一次的規則還在', (await opt.inputValue('#rules')).includes('example.net = 新聞'));
  await opt.screenshot({ path: path.join(SHOTS, '06-設定頁.png') });

  // 自訂規則生效：把「我的群組」拆掉再分類
  await page.evaluate(async () => {
    const tabs = await chrome.tabs.query({ url: 'https://news.example.net/*' });
    await chrome.tabs.ungroup(tabs.map((t) => t.id));
  });
  await page.bringToFront();
  await page.reload();
  await page.click('#classify');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('分好了'));
  const custom = await page.evaluate(async () => {
    const tabs = await chrome.tabs.query({ url: 'https://news.example.net/*' });
    const titles = await Promise.all(tabs.map((t) => chrome.tabGroups.get(t.groupId).then((g) => g.title)));
    return titles;
  });
  check('自訂規則 example.net = 新聞 生效', custom.length === 2 && custom.every((t) => t === '新聞'), JSON.stringify(custom));

  // ---------- 查新版 ----------
  // 背景開機時自己查過一次：外網全擋，應該記成查不到、圖示沒有標記
  await opt.bringToFront();
  await opt.waitForFunction(async () => (await chrome.storage.local.get('updateCheck')).updateCheck?.lastError, null, { timeout: 15000 });
  const boot = await opt.evaluate(async () => ({
    state: (await chrome.storage.local.get('updateCheck')).updateCheck,
    badge: await chrome.action.getBadgeText({}),
  }));
  check('開機自動查一次，連不上就記原因、不加標記', boot.state.lastCheck > 0 && boot.state.latestTag === null && boot.badge === '', JSON.stringify(boot));

  // 假的 GitHub：回比目前新的版本
  let apiCalls = 0;
  let ghReply = { status: 200, body: { tag_name: 'v9.9.9', html_url: 'https://evil.example/' } };
  await ctx.route('https://api.github.com/**', (route) => {
    apiCalls++;
    route.fulfill({ status: ghReply.status, contentType: 'application/json', body: JSON.stringify(ghReply.body) });
  });
  await opt.reload();
  await opt.waitForSelector('#updateNow');
  check('設定頁預設開著查新版', await opt.isChecked('#updateEnabled'));
  await opt.click('#updateNow');
  await opt.waitForFunction(() => document.getElementById('updateInfo').textContent.includes('有新版 9.9.9'));
  const link = await opt.getAttribute('#updateInfo a', 'href');
  check('設定頁顯示新版號和下載頁', link === 'https://github.com/xupejcj6046-cmd/tab-tidy/releases/tag/v9.9.9', link);
  check('現在檢查只連一次 GitHub', apiCalls === 1, String(apiCalls));
  const badgeOf = () => opt.evaluate(async () => ({ text: await chrome.action.getBadgeText({}), title: await chrome.action.getTitle({}) }));
  await opt.waitForFunction(async () => (await chrome.action.getBadgeText({})) === '新', null, { timeout: 5000 }).catch(() => {});
  let badge = await badgeOf();
  check('圖示加「新」、提示寫新版號', badge.text === '新' && badge.title.includes('9.9.9'), JSON.stringify(badge));
  await opt.screenshot({ path: path.join(SHOTS, '07-設定頁有新版.png') });

  await page.bringToFront();
  await page.reload();
  await page.waitForSelector('#updateNote:not([hidden])');
  check('面板最上面說有新版', (await page.textContent('#updateNote')).includes('有新版 9.9.9'));
  await page.screenshot({ path: path.join(SHOTS, '08-面板有新版.png'), fullPage: true });

  // 關掉查新版：標記和面板提示都收起來
  await opt.bringToFront();
  await opt.uncheck('#updateEnabled');
  await opt.waitForFunction(async () => (await chrome.action.getBadgeText({})) === '', null, { timeout: 5000 }).catch(() => {});
  badge = await badgeOf();
  check('關掉後圖示標記消失', badge.text === '', JSON.stringify(badge));
  const offInfo = await opt.textContent('#updateInfo');
  check('關掉後設定頁不再顯示新版', !offInfo.includes('有新版') && offInfo.includes('已關閉'), offInfo);
  check('關掉後「現在檢查」不能按', await opt.isDisabled('#updateNow'));
  await page.bringToFront();
  await page.reload();
  check('關掉後面板不提示', await page.isHidden('#updateNote'));
  await opt.bringToFront();
  await opt.check('#updateEnabled');
  // 背景查到新結果時，開著的設定頁不用重新整理就會更新
  await page.evaluate(() => chrome.storage.local.set({ updateCheck: { lastCheck: Date.now(), startedAt: Date.now(), pending: false, latestTag: 'v8.8.8', lastError: null } }));
  const live = await opt.waitForFunction(() => document.getElementById('updateInfo').textContent.includes('有新版 8.8.8'), null, { timeout: 5000 }).then(() => true, () => false);
  check('設定頁開著時，查到新版會自己更新', live);

  // 沒新版、HTTP 錯誤、怪版本號
  for (const [name, r, want] of [
    ['同一版', { status: 200, body: { tag_name: 'v' + JSON.parse(readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')).version } }, '已經是最新版'],
    ['GitHub 限流', { status: 403, body: { message: 'API rate limit exceeded' } }, 'HTTP 403'],
    ['怪版本號', { status: 200, body: { tag_name: 'nightly-2026' } }, '看不懂'],
  ]) {
    ghReply = r;
    await opt.click('#updateNow');
    await opt.waitForFunction(() => !document.getElementById('updateNow').disabled);
    const info = await opt.textContent('#updateInfo');
    check(`現在檢查：${name}`, info.includes(want), info);
  }
  badge = await badgeOf();
  check('查不到時沿用上次結果（同一版，沒標記）', badge.text === '', JSON.stringify(badge));
} catch (e) {
  fail++;
  console.log('測試中斷：' + (e?.stack || e));
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}

console.log(`\n結果：過 ${pass} 項、失敗 ${fail} 項。截圖在 ${SHOTS}`);
process.exit(fail ? 1 : 0);
