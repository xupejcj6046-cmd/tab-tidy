import { loadSettings, parseRules, parseKeywords, DEFAULT_RULES_TEXT, DEFAULT_TEST_KEYWORDS_TEXT, DEFAULT_RECENT_MINUTES } from './lib/rules.js';
import { checkNow, newerRelease, isPending, STATE_KEY, ENABLED_KEY } from './lib/update.js';

const $ = (id) => document.getElementById(id);

async function init() {
  const s = await loadSettings();
  $('rules').value = s.rulesText;
  $('keywords').value = s.testKeywordsText;
  $('recentMinutes').value = s.recentMinutes;

  $('save').onclick = async () => {
    const { rules, bad } = parseRules($('rules').value);
    if (bad.length) {
      $('status').textContent = `第 ${bad.join('、')} 行看不懂，要寫成「網域 = 群組名稱」。沒有儲存。`;
      return;
    }
    const kw = parseKeywords($('keywords').value);
    const raw = $('recentMinutes').value.trim();
    const minutes = Number(raw);
    if (raw === '' || !Number.isInteger(minutes) || minutes < 0 || minutes > 1440) {
      $('status').textContent = '分鐘數要是 0～1440 的整數。沒有儲存。';
      return;
    }
    await chrome.storage.local.set({ rulesText: $('rules').value, testKeywordsText: $('keywords').value, recentMinutes: minutes });
    $('status').textContent = `已儲存：${rules.length} 條規則、${kw.length} 個關鍵字。`;
  };

  $('reset').onclick = async () => {
    $('rules').value = DEFAULT_RULES_TEXT;
    $('keywords').value = DEFAULT_TEST_KEYWORDS_TEXT;
    $('recentMinutes').value = DEFAULT_RECENT_MINUTES;
    await chrome.storage.local.remove(['rulesText', 'testKeywordsText', 'recentMinutes']);
    $('status').textContent = '已還原預設。';
  };
}

// 新版：開關、目前版本、查到的新版或上次查不到的原因
async function renderUpdate() {
  const got = await chrome.storage.local.get([STATE_KEY, ENABLED_KEY]);
  const state = got[STATE_KEY] || {};
  const current = chrome.runtime.getManifest().version;
  const enabled = got[ENABLED_KEY] !== false;
  $('updateEnabled').checked = enabled;
  $('updateNow').disabled = !enabled || isPending(state);
  const info = $('updateInfo');
  const parts = [`目前版本 ${current}。`];
  if (!enabled) {
    info.textContent = parts[0] + '已關閉查新版。';
    return;
  }
  const next = newerRelease(state, current);
  if (next) {
    const a = document.createElement('a');
    a.href = next.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = '開啟下載頁';
    info.replaceChildren(`${parts[0]}有新版 ${next.version}：`, a);
    return;
  }
  if (isPending(state)) {
    parts.push('正在查…');
  } else if (state.lastCheck) {
    const when = new Date(state.lastCheck).toLocaleString('zh-TW', { hour12: false });
    if (state.lastError) parts.push(`上次查不到（${when}）：${state.lastError}`);
    else if (state.latestTag) parts.push(`已經是最新版（${when} 查過）。`);
  }
  info.textContent = parts.join('');
}

// 背景查完、別的頁面改了開關，這裡跟著更新
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (STATE_KEY in changes || ENABLED_KEY in changes)) renderUpdate();
});

$('updateEnabled').onchange = async () => {
  await chrome.storage.local.set({ [ENABLED_KEY]: $('updateEnabled').checked });
  await renderUpdate();
};

$('updateNow').onclick = async () => {
  const b = $('updateNow');
  b.disabled = true; b.textContent = '查詢中…';
  try { await checkNow({ storage: chrome.storage.local }); } finally {
    b.textContent = '現在檢查';
    await renderUpdate();
  }
};

init();
renderUpdate();
