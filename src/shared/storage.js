/**
 * Outlier — Persistent storage wrapper over chrome.storage.local.
 * Handles filter settings, Inspo Vault bookmarks, muted channels, and custom presets.
 */
(function (root) {
  'use strict';

  const Outlier = (root.Outlier = root.Outlier || {});

  function getKeys() {
    return Outlier.Defaults.STORAGE_KEYS;
  }

  function storageGet(keys) {
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({});
        return;
      }
      chrome.storage.local.get(keys, (result) => {
        resolve(result || {});
      });
    });
  }

  function storageSet(payload) {
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve();
        return;
      }
      chrome.storage.local.set(payload, () => resolve());
    });
  }

  async function getSettings() {
    const key = getKeys().SETTINGS;
    const data = await storageGet([key]);
    return Outlier.Defaults.normalizeSettings(data[key]);
  }

  async function saveSettings(nextSettings) {
    const key = getKeys().SETTINGS;
    const current = await getSettings();
    const merged = Outlier.Defaults.normalizeSettings({ ...current, ...nextSettings });
    await storageSet({ [key]: merged });
    return merged;
  }

  async function getVault() {
    const key = getKeys().VAULT;
    const data = await storageGet([key]);
    return Array.isArray(data[key]) ? data[key] : [];
  }

  async function saveToVault(item) {
    const key = getKeys().VAULT;
    const vault = await getVault();
    const id = item.id || item.videoId || `${item.channelName || 'channel'}-${Date.now()}`;
    const existingIdx = vault.findIndex(
      (entry) => entry.id === id || (item.videoId && entry.videoId === item.videoId)
    );

    const record = {
      id,
      videoId: item.videoId || '',
      videoUrl: item.videoUrl || '',
      title: item.title || 'Untitled video',
      channelName: item.channelName || 'Unknown channel',
      channelHandle: item.channelHandle || '',
      channelUrl: item.channelUrl || '',
      views: item.views ?? null,
      ageText: item.ageText || '',
      velocity: item.velocity ?? null,
      viralTier: item.viralTier || 'normal',
      thumbnailUrl: item.thumbnailUrl || '',
      note: existingIdx >= 0 ? vault[existingIdx].note || '' : item.note || '',
      savedAt: existingIdx >= 0 ? vault[existingIdx].savedAt : Date.now(),
    };

    const next = vault.filter((_, idx) => idx !== existingIdx);
    next.unshift(record);
    await storageSet({ [key]: next });
    return next;
  }

  async function updateVaultNote(id, note) {
    const key = getKeys().VAULT;
    const vault = await getVault();
    const next = vault.map((entry) =>
      entry.id === id ? { ...entry, note: String(note || '').slice(0, 300) } : entry
    );
    await storageSet({ [key]: next });
    return next;
  }

  async function removeFromVault(id) {
    const key = getKeys().VAULT;
    const vault = await getVault();
    const next = vault.filter((entry) => entry.id !== id && entry.videoId !== id);
    await storageSet({ [key]: next });
    return next;
  }

  async function getMutedChannels() {
    const key = getKeys().MUTED_CHANNELS;
    const data = await storageGet([key]);
    return Array.isArray(data[key]) ? data[key] : [];
  }

  async function muteChannel({ name, handle, url }) {
    const key = getKeys().MUTED_CHANNELS;
    const list = await getMutedChannels();
    const normKey = Outlier.Parser.normalizeChannelKey(handle || name);
    if (!normKey) return list;
    if (list.some((c) => c.key === normKey)) return list;

    const entry = {
      key: normKey,
      name: (name || handle || normKey).trim(),
      handle: (handle || '').trim(),
      url: url || '',
      mutedAt: Date.now(),
    };
    const next = [entry, ...list];
    await storageSet({ [key]: next });
    return next;
  }

  async function unmuteChannel(normKey) {
    const key = getKeys().MUTED_CHANNELS;
    const list = await getMutedChannels();
    const next = list.filter((c) => c.key !== normKey);
    await storageSet({ [key]: next });
    return next;
  }

  async function getCustomPresets() {
    const key = getKeys().CUSTOM_PRESETS;
    const data = await storageGet([key]);
    return Array.isArray(data[key]) ? data[key] : [];
  }

  async function saveCustomPreset(name, settings) {
    const key = getKeys().CUSTOM_PRESETS;
    const presets = await getCustomPresets();
    const cleanName = String(name || '').trim().slice(0, 28);
    if (!cleanName) return presets;

    const id = `custom-${Date.now()}`;
    const preset = {
      id,
      name: cleanName,
      description: 'Saved custom filter profile',
      filters: {
        minViews: settings.minViews,
        maxViews: settings.maxViews,
        maxAgeHours: settings.maxAgeHours,
        minVelocityPerHour: settings.minVelocityPerHour,
        durationBucket: settings.durationBucket,
        minDurationSec: settings.minDurationSec,
        maxDurationSec: settings.maxDurationSec,
        hideShorts: settings.hideShorts,
        onlyShorts: settings.onlyShorts,
        hideLive: settings.hideLive,
        hideWatched: settings.hideWatched,
        hideAdsAndMixes: settings.hideAdsAndMixes,
        includeKeywords: [...(settings.includeKeywords || [])],
        excludeKeywords: [...(settings.excludeKeywords || [])],
      },
    };
    const next = [...presets, preset];
    await storageSet({ [key]: next });
    return { presets: next, created: preset };
  }

  async function deleteCustomPreset(id) {
    const key = getKeys().CUSTOM_PRESETS;
    const presets = await getCustomPresets();
    const next = presets.filter((p) => p.id !== id);
    await storageSet({ [key]: next });
    return next;
  }

  async function loadAllState() {
    const keys = getKeys();
    const data = await storageGet([
      keys.SETTINGS,
      keys.VAULT,
      keys.MUTED_CHANNELS,
      keys.CUSTOM_PRESETS,
    ]);
    return {
      settings: Outlier.Defaults.normalizeSettings(data[keys.SETTINGS]),
      vault: Array.isArray(data[keys.VAULT]) ? data[keys.VAULT] : [],
      mutedChannels: Array.isArray(data[keys.MUTED_CHANNELS]) ? data[keys.MUTED_CHANNELS] : [],
      customPresets: Array.isArray(data[keys.CUSTOM_PRESETS]) ? data[keys.CUSTOM_PRESETS] : [],
    };
  }

  function subscribe(listener) {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.onChanged) {
      return () => {};
    }
    const handler = (changes, area) => {
      if (area !== 'local') return;
      listener(changes);
    };
    chrome.storage.onChanged.addListener(handler);
    return () => chrome.storage.onChanged.removeListener(handler);
  }

  Outlier.Storage = {
    getSettings,
    saveSettings,
    getVault,
    saveToVault,
    updateVaultNote,
    removeFromVault,
    getMutedChannels,
    muteChannel,
    unmuteChannel,
    getCustomPresets,
    saveCustomPreset,
    deleteCustomPreset,
    loadAllState,
    subscribe,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
