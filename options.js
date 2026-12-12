import { loadSettings, parseRules, parseKeywords, DEFAULT_RULES_TEXT, DEFAULT_TEST_KEYWORDS_TEXT, DEFAULT_RECENT_MINUTES } from './lib/rules.js';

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

init();
