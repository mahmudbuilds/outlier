/**
 * Outlier — Default settings, viral discovery presets, and schema helpers.
 * Loaded into globalThis.Outlier.Defaults across content scripts, popup, and service worker.
 */
(function (root) {
  'use strict';

  const Outlier = (root.Outlier = root.Outlier || {});

  const BUILTIN_PRESETS = {
    discovery: {
      id: 'discovery',
      name: 'Discovery',
      description: 'Balanced scout — 10K+ views within 14 days, ≥ 100/hr',
      filters: {
        minViews: 10000,
        maxViews: null,
        maxAgeHours: 336,
        minVelocityPerHour: 100,
        durationBucket: 'any',
        minDurationSec: null,
        maxDurationSec: null,
        hideShorts: true,
        onlyShorts: false,
        hideLive: true,
        hideWatched: false,
        hideAdsAndMixes: true,
      },
    },
    breakout: {
      id: 'breakout',
      name: 'Breakout 48h',
      description: 'Fresh videos exploding in the last 48 hours (25K+ views)',
      filters: {
        minViews: 25000,
        maxViews: null,
        maxAgeHours: 48,
        minVelocityPerHour: 1000,
        durationBucket: 'any',
        minDurationSec: null,
        maxDurationSec: null,
        hideShorts: true,
        onlyShorts: false,
        hideLive: true,
        hideWatched: true,
        hideAdsAndMixes: true,
      },
    },
    'viral-week': {
      id: 'viral-week',
      name: 'Viral Week',
      description: 'High-momentum hits from the past 7 days (100K+ views)',
      filters: {
        minViews: 100000,
        maxViews: null,
        maxAgeHours: 168,
        minVelocityPerHour: 600,
        durationBucket: 'any',
        minDurationSec: null,
        maxDurationSec: null,
        hideShorts: true,
        onlyShorts: false,
        hideLive: true,
        hideWatched: true,
        hideAdsAndMixes: true,
      },
    },
    'rising-gems': {
      id: 'rising-gems',
      name: 'Rising Gems',
      description: 'Replicable 8m+ long-form hits (15K–1M views, last 30d)',
      filters: {
        minViews: 15000,
        maxViews: 1000000,
        maxAgeHours: 720,
        minVelocityPerHour: 100,
        durationBucket: 'custom',
        minDurationSec: 480,
        maxDurationSec: null,
        hideShorts: true,
        onlyShorts: false,
        hideLive: true,
        hideWatched: false,
        hideAdsAndMixes: true,
      },
    },
    'viral-shorts': {
      id: 'viral-shorts',
      name: 'Viral Shorts',
      description: 'High-traction Shorts over 100K views',
      filters: {
        minViews: 100000,
        maxViews: null,
        maxAgeHours: null,
        minVelocityPerHour: null,
        durationBucket: 'any',
        minDurationSec: null,
        maxDurationSec: null,
        hideShorts: false,
        onlyShorts: true,
        hideLive: true,
        hideWatched: false,
        hideAdsAndMixes: true,
      },
    },
    all: {
      id: 'all',
      name: 'Observe',
      description: 'Show all videos with viral velocity badges',
      filters: {
        minViews: null,
        maxViews: null,
        maxAgeHours: null,
        minVelocityPerHour: null,
        durationBucket: 'any',
        minDurationSec: null,
        maxDurationSec: null,
        hideShorts: false,
        onlyShorts: false,
        hideLive: false,
        hideWatched: false,
        hideAdsAndMixes: true,
      },
    },
  };

  const DEFAULT_SETTINGS = {
    enabled: true,
    activePreset: 'discovery',
    ...BUILTIN_PRESETS.discovery.filters,
    includeKeywords: [],
    excludeKeywords: [],
    displayMode: 'hide', // 'hide' | 'dim'
    showVelocityBadge: true,
    showFloatingHud: true,
    sortByVelocity: true,
  };

  const STORAGE_KEYS = {
    SETTINGS: 'outlier_settings',
    VAULT: 'outlier_vault',
    MUTED_CHANNELS: 'outlier_muted_channels',
    CUSTOM_PRESETS: 'outlier_custom_presets',
    LAST_STATS: 'outlier_last_stats',
  };

  function normalizeSettings(raw) {
    const merged = Object.assign({}, DEFAULT_SETTINGS, raw || {});
    merged.minViews = sanitizeNullableNumber(merged.minViews, 0);
    merged.maxViews = sanitizeNullableNumber(merged.maxViews, 0);
    merged.maxAgeHours = sanitizeNullableNumber(merged.maxAgeHours, 1);
    merged.minVelocityPerHour = sanitizeNullableNumber(merged.minVelocityPerHour, 0);
    merged.minDurationSec = sanitizeNullableNumber(merged.minDurationSec, 0);
    merged.maxDurationSec = sanitizeNullableNumber(merged.maxDurationSec, 0);
    merged.includeKeywords = Array.isArray(merged.includeKeywords)
      ? merged.includeKeywords.map((k) => String(k).trim().toLowerCase()).filter(Boolean)
      : [];
    merged.excludeKeywords = Array.isArray(merged.excludeKeywords)
      ? merged.excludeKeywords.map((k) => String(k).trim().toLowerCase()).filter(Boolean)
      : [];
    merged.displayMode = merged.displayMode === 'dim' ? 'dim' : 'hide';
    delete merged.autoScanFeed;
    return merged;
  }

  function sanitizeNullableNumber(value, min) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < min) return null;
    return n;
  }

  function applyPresetToSettings(currentSettings, presetId, customPresets) {
    const base = normalizeSettings(currentSettings);
    const builtin = BUILTIN_PRESETS[presetId];
    if (builtin) {
      return normalizeSettings({
        ...base,
        ...builtin.filters,
        activePreset: builtin.id,
      });
    }
    const custom = Array.isArray(customPresets)
      ? customPresets.find((p) => p.id === presetId)
      : null;
    if (custom && custom.filters) {
      return normalizeSettings({
        ...base,
        ...custom.filters,
        activePreset: custom.id,
      });
    }
    return base;
  }

  Outlier.Defaults = {
    BUILTIN_PRESETS,
    DEFAULT_SETTINGS,
    STORAGE_KEYS,
    normalizeSettings,
    applyPresetToSettings,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
