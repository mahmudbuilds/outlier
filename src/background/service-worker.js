/**
 * Outlier — Manifest V3 Background Service Worker.
 * Seeds default configuration and maintains live toolbar badge counts per YouTube tab.
 */
importScripts('../shared/defaults.js');

const { DEFAULT_SETTINGS, STORAGE_KEYS } = globalThis.Outlier.Defaults;

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get([STORAGE_KEYS.SETTINGS]);
  if (!existing[STORAGE_KEYS.SETTINGS]) {
    await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: DEFAULT_SETTINGS });
  }
});

function updateBadge(tabId, stats) {
  if (!tabId) return;
  if (!stats || !stats.hasScanned) {
    chrome.action.setBadgeText({ tabId, text: '' });
    return;
  }

  if (!stats.enabled) {
    chrome.action.setBadgeText({ tabId, text: 'OFF' });
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#475569' });
    chrome.action.setBadgeTextColor({ tabId, color: '#FFFFFF' });
    return;
  }

  const matched = Math.max(0, Number(stats.matched) || 0);
  const text = matched > 999 ? '999+' : String(matched);
  chrome.action.setBadgeText({ tabId, text });
  chrome.action.setBadgeBackgroundColor({
    tabId,
    color: matched > 0 ? '#E11D48' : '#475569',
  });
  chrome.action.setBadgeTextColor({ tabId, color: '#FFFFFF' });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'OUTLIER_FEED_STATS') {
    const tabId = sender.tab && sender.tab.id;
    updateBadge(tabId, message.stats);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'OUTLIER_CLEAR_BADGE') {
    const tabId = sender.tab && sender.tab.id;
    updateBadge(tabId, null);
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url && !/^https:\/\/(www|m)\.youtube\.com\//.test(changeInfo.url)) {
    chrome.action.setBadgeText({ tabId, text: '' });
  } else if (
    changeInfo.status === 'loading' &&
    tab &&
    !/^https:\/\/(www|m)\.youtube\.com\//.test(tab.url || '')
  ) {
    chrome.action.setBadgeText({ tabId, text: '' });
  }
});
