/**
 * Outlier — Popup Controller for Filters, Presets, Keyword Chips, Telemetry, and Manual Scan Triggers.
 */
(function () {
  'use strict';

  const { Defaults, Parser, Storage } = globalThis.Outlier;

  // 9 evenly spaced stops matching tick labels at indices 0, 2, 4, 6, 8:
  // Off, 100, 250, 500, 1K, 2.5K, 5K, 10K, 25K
  const VELOCITY_STEPS = [null, 100, 250, 500, 1000, 2500, 5000, 10000, 25000];

  const state = {
    settings: Defaults.DEFAULT_SETTINGS,
    vault: [],
    mutedChannels: [],
    customPresets: [],
    activeTabId: null,
    isYouTubeTab: false,
    liveStats: null,
  };

  const els = {};

  function cacheElements() {
    els.app = document.getElementById('app');
    els.masterToggle = document.getElementById('master-toggle');
    els.liveStatus = document.getElementById('live-status');
    els.liveSubtext = document.getElementById('live-subtext');
    els.statTotal = document.getElementById('stat-total');
    els.statMatched = document.getElementById('stat-matched');
    els.statHidden = document.getElementById('stat-hidden');
    els.vaultCount = document.getElementById('vault-count');
    els.mutedCount = document.getElementById('muted-count');

    els.tabs = document.querySelectorAll('.tab');
    els.panels = document.querySelectorAll('.panel');

    els.presetList = document.getElementById('preset-list');
    els.presetDescription = document.getElementById('preset-description');
    els.openSavePresetBtn = document.getElementById('open-save-preset-btn');
    els.presetCreator = document.getElementById('preset-creator');
    els.presetNameInput = document.getElementById('preset-name-input');
    els.confirmSavePresetBtn = document.getElementById('confirm-save-preset-btn');
    els.cancelSavePresetBtn = document.getElementById('cancel-save-preset-btn');

    els.velocitySlider = document.getElementById('velocity-slider');
    els.velocityDisplay = document.getElementById('velocity-display');
    els.velocityDaily = document.getElementById('velocity-daily');

    els.minViewsChips = document.getElementById('min-views-chips');
    els.minViewsInput = document.getElementById('min-views-input');
    els.maxViewsInput = document.getElementById('max-views-input');

    els.ageSegmented = document.getElementById('age-segmented');
    els.durationSegmented = document.getElementById('duration-segmented');
    els.customDurationRow = document.getElementById('custom-duration-row');
    els.minDurationInput = document.getElementById('min-duration-input');
    els.maxDurationInput = document.getElementById('max-duration-input');

    els.toggleHideShorts = document.getElementById('toggle-hide-shorts');
    els.toggleOnlyShorts = document.getElementById('toggle-only-shorts');
    els.toggleHideLive = document.getElementById('toggle-hide-live');
    els.toggleHideWatched = document.getElementById('toggle-hide-watched');
    els.toggleHideAds = document.getElementById('toggle-hide-ads');

    els.includeTagList = document.getElementById('include-tag-list');
    els.includeKeywordInput = document.getElementById('include-keyword-input');
    els.excludeTagList = document.getElementById('exclude-tag-list');
    els.excludeKeywordInput = document.getElementById('exclude-keyword-input');

    els.displayModeSegmented = document.getElementById('display-mode-segmented');
    els.toggleVelocityBadge = document.getElementById('toggle-velocity-badge');
    els.toggleFloatingHud = document.getElementById('toggle-floating-hud');

    els.resetFiltersBtn = document.getElementById('reset-filters-btn');
    els.clearViewBtn = document.getElementById('clear-view-btn');
    els.scanMoreBtn = document.getElementById('scan-more-btn');
    els.primaryActionBtn = document.getElementById('primary-action-btn');
  }

  function velocityToSliderIndex(vph) {
    if (vph === null || vph === undefined || vph <= 0) return 0;
    let bestIdx = 1;
    let bestDiff = Infinity;
    for (let i = 1; i < VELOCITY_STEPS.length; i++) {
      const diff = Math.abs(VELOCITY_STEPS[i] - vph);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  async function updateSettings(patch, markCustom = true) {
    const payload = { ...patch };
    if (markCustom && !('activePreset' in payload)) {
      payload.activePreset = 'custom';
    }
    state.settings = await Storage.saveSettings(payload);
    renderFilters();
    renderHeader();
    refreshActiveTabStats();
  }

  function renderHeader() {
    els.app.dataset.enabled = state.settings.enabled ? 'true' : 'false';
    els.masterToggle.checked = state.settings.enabled;
    els.vaultCount.textContent = String(state.vault.length);
    els.mutedCount.textContent = String(state.mutedChannels.length);

    const hasScanned = Boolean(state.liveStats && state.liveStats.hasScanned);

    if (hasScanned) {
      els.statTotal.textContent = String(state.liveStats.total);
      els.statMatched.textContent = String(state.liveStats.matched);
      els.statHidden.textContent = String(state.liveStats.hidden);
      const top = state.liveStats.topReasons && state.liveStats.topReasons[0];
      els.statHidden.title = top
        ? `Top filter reason: ${top[1]} ${Parser.formatReasonLabel(top[0])}`
        : '';
    } else {
      els.statTotal.textContent = '—';
      els.statMatched.textContent = '—';
      els.statHidden.textContent = '—';
      els.statHidden.title = '';
    }

    if (!state.isYouTubeTab) {
      els.liveStatus.textContent = state.settings.enabled ? 'Standby' : 'Paused';
      els.liveStatus.className = 'status-pill';
      els.liveSubtext.textContent = 'Open YouTube, then click Scan feed';
      els.primaryActionBtn.textContent = 'Open YouTube';
      els.clearViewBtn.hidden = true;
      els.scanMoreBtn.hidden = true;
      return;
    }

    if (!state.settings.enabled) {
      els.liveStatus.textContent = 'Paused';
      els.liveStatus.className = 'status-pill is-paused';
      els.liveSubtext.textContent = 'Enable Outlier and click Scan feed';
      els.primaryActionBtn.textContent = 'Scan feed';
      els.clearViewBtn.hidden = true;
      els.scanMoreBtn.hidden = true;
      return;
    }

    if (hasScanned) {
      els.clearViewBtn.hidden = false;
      els.scanMoreBtn.hidden = state.liveStats.pageType === 'channel';
      els.primaryActionBtn.textContent = 'Rescan';

      if (state.liveStats.pageType === 'channel') {
        els.liveStatus.textContent = 'Channel view';
        els.liveStatus.className = 'status-pill is-live';
        els.liveSubtext.textContent = 'Catalog preserved · velocity badges active';
      } else {
        els.liveStatus.textContent = `${state.liveStats.matched} viral`;
        els.liveStatus.className = 'status-pill is-live';
        const top = state.liveStats.topReasons && state.liveStats.topReasons[0];
        els.liveSubtext.textContent =
          state.liveStats.matched === 0 && top
            ? `0 matched · most filtered by ${Parser.formatReasonLabel(top[0])}`
            : `Scanned ${state.liveStats.total} videos on this feed`;
      }
    } else {
      els.clearViewBtn.hidden = true;
      els.scanMoreBtn.hidden = true;
      els.primaryActionBtn.textContent = 'Scan feed';
      els.liveStatus.textContent = 'Ready';
      els.liveStatus.className = 'status-pill';
      els.liveSubtext.textContent = 'Manual scan — click Scan feed to filter';
    }
  }

  function renderPresets() {
    const builtins = Object.values(Defaults.BUILTIN_PRESETS);
    const allPresets = [...builtins, ...state.customPresets];
    const activeId = state.settings.activePreset;

    els.presetList.innerHTML = '';
    let activeDescription = 'Custom filter criteria active';

    for (const preset of allPresets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `preset-pill${preset.id === activeId ? ' is-active' : ''}`;
      btn.textContent = preset.name;
      btn.addEventListener('click', async () => {
        const next = Defaults.applyPresetToSettings(
          state.settings,
          preset.id,
          state.customPresets
        );
        state.settings = await Storage.saveSettings(next);
        renderFilters();
        renderHeader();
        refreshActiveTabStats();
      });
      els.presetList.appendChild(btn);

      if (preset.id === activeId && preset.description) {
        activeDescription = preset.description;
      }
    }

    els.presetDescription.textContent = activeDescription;
  }

  function renderKeywordTags(listEl, keywords, isExclude) {
    listEl.innerHTML = '';
    for (const kw of keywords) {
      const chip = document.createElement('span');
      chip.className = `tag-chip${isExclude ? ' tag-chip--exclude' : ''}`;
      const text = document.createElement('span');
      text.textContent = kw;
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.setAttribute('aria-label', `Remove ${kw}`);
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => {
        const key = isExclude ? 'excludeKeywords' : 'includeKeywords';
        const next = state.settings[key].filter((item) => item !== kw);
        updateSettings({ [key]: next }, false);
      });
      chip.appendChild(text);
      chip.appendChild(removeBtn);
      listEl.appendChild(chip);
    }
  }

  function renderFilters() {
    const s = state.settings;
    renderPresets();

    // Velocity slider with visual progress fill
    const sliderIdx = velocityToSliderIndex(s.minVelocityPerHour);
    els.velocitySlider.value = String(sliderIdx);
    const pct = (sliderIdx / (VELOCITY_STEPS.length - 1)) * 100;
    els.velocitySlider.style.setProperty('--fill', `${pct}%`);

    if (s.minVelocityPerHour === null || s.minVelocityPerHour === 0) {
      els.velocityDisplay.textContent = 'Off';
      els.velocityDaily.textContent = 'Any pace';
    } else {
      els.velocityDisplay.textContent = `≥ ${Parser.formatVelocity(s.minVelocityPerHour)}`;
      els.velocityDaily.textContent = `${Parser.formatCompactNumber(s.minVelocityPerHour * 24)}/day`;
    }

    if (document.activeElement !== els.minViewsInput) {
      els.minViewsInput.value = s.minViews !== null ? Parser.formatCompactNumber(s.minViews) : '';
    }
    if (document.activeElement !== els.maxViewsInput) {
      els.maxViewsInput.value = s.maxViews !== null ? Parser.formatCompactNumber(s.maxViews) : '';
    }

    els.minViewsChips.querySelectorAll('.chip').forEach((chip) => {
      const target = chip.dataset.views === '' ? null : Number(chip.dataset.views);
      chip.classList.toggle('is-active', s.minViews === target);
    });

    els.ageSegmented.querySelectorAll('button').forEach((btn) => {
      const target = btn.dataset.age === '' ? null : Number(btn.dataset.age);
      btn.classList.toggle('is-active', s.maxAgeHours === target);
    });

    els.durationSegmented.querySelectorAll('button').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.duration === s.durationBucket);
    });
    els.customDurationRow.hidden = s.durationBucket !== 'custom';
    if (document.activeElement !== els.minDurationInput) {
      els.minDurationInput.value =
        s.minDurationSec !== null ? String(Math.round(s.minDurationSec / 60)) : '';
    }
    if (document.activeElement !== els.maxDurationInput) {
      els.maxDurationInput.value =
        s.maxDurationSec !== null ? String(Math.round(s.maxDurationSec / 60)) : '';
    }

    els.toggleHideShorts.checked = Boolean(s.hideShorts);
    els.toggleOnlyShorts.checked = Boolean(s.onlyShorts);
    els.toggleHideLive.checked = Boolean(s.hideLive);
    els.toggleHideWatched.checked = Boolean(s.hideWatched);
    els.toggleHideAds.checked = Boolean(s.hideAdsAndMixes);

    renderKeywordTags(els.includeTagList, s.includeKeywords || [], false);
    renderKeywordTags(els.excludeTagList, s.excludeKeywords || [], true);

    els.displayModeSegmented.querySelectorAll('button').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.mode === s.displayMode);
    });
    els.toggleVelocityBadge.checked = Boolean(s.showVelocityBadge);
    els.toggleFloatingHud.checked = Boolean(s.showFloatingHud);
  }

  function addKeywordsFromInput(inputEl, isExclude) {
    const raw = inputEl.value.trim();
    if (!raw) return;
    const parts = raw
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);
    if (parts.length === 0) return;

    const key = isExclude ? 'excludeKeywords' : 'includeKeywords';
    const existing = new Set(state.settings[key] || []);
    parts.forEach((p) => existing.add(p));
    inputEl.value = '';
    updateSettings({ [key]: Array.from(existing) }, false);
  }

  function bindFilterEvents() {
    els.masterToggle.addEventListener('change', () => {
      updateSettings({ enabled: els.masterToggle.checked }, false);
    });

    els.tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.tab;
        els.tabs.forEach((t) => {
          const active = t.dataset.tab === target;
          t.classList.toggle('is-active', active);
          t.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        els.panels.forEach((panel) => {
          const active = panel.id === `panel-${target}`;
          panel.classList.toggle('is-active', active);
          panel.hidden = !active;
        });
      });
    });

    els.openSavePresetBtn.addEventListener('click', () => {
      els.presetCreator.hidden = false;
      els.presetNameInput.value = '';
      els.presetNameInput.focus();
    });

    els.cancelSavePresetBtn.addEventListener('click', () => {
      els.presetCreator.hidden = true;
    });

    const confirmSavePreset = async () => {
      const name = els.presetNameInput.value.trim();
      if (!name) return;
      const result = await Storage.saveCustomPreset(name, state.settings);
      if (result && result.created) {
        state.customPresets = result.presets;
        state.settings = await Storage.saveSettings({ activePreset: result.created.id });
        els.presetCreator.hidden = true;
        renderFilters();
        if (globalThis.Outlier.VaultPanel) {
          globalThis.Outlier.VaultPanel.renderAll(state);
        }
      }
    };
    els.confirmSavePresetBtn.addEventListener('click', confirmSavePreset);
    els.presetNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') confirmSavePreset();
      if (e.key === 'Escape') els.presetCreator.hidden = true;
    });

    els.velocitySlider.addEventListener('input', () => {
      const idx = Number(els.velocitySlider.value);
      const val = VELOCITY_STEPS[idx] ?? null;
      updateSettings({ minVelocityPerHour: val });
    });

    els.minViewsChips.querySelectorAll('.chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const val = chip.dataset.views === '' ? null : Number(chip.dataset.views);
        updateSettings({ minViews: val });
      });
    });

    const commitViewInputs = () => {
      const minVal = els.minViewsInput.value.trim()
        ? Parser.parseViewCount(els.minViewsInput.value)
        : null;
      const maxVal = els.maxViewsInput.value.trim()
        ? Parser.parseViewCount(els.maxViewsInput.value)
        : null;
      updateSettings({ minViews: minVal, maxViews: maxVal });
    };
    els.minViewsInput.addEventListener('change', commitViewInputs);
    els.maxViewsInput.addEventListener('change', commitViewInputs);

    els.ageSegmented.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.age === '' ? null : Number(btn.dataset.age);
        updateSettings({ maxAgeHours: val });
      });
    });

    els.durationSegmented.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        updateSettings({ durationBucket: btn.dataset.duration });
      });
    });

    const commitDurationInputs = () => {
      const minMin = els.minDurationInput.value.trim();
      const maxMin = els.maxDurationInput.value.trim();
      updateSettings({
        durationBucket: 'custom',
        minDurationSec: minMin !== '' ? Math.max(0, Number(minMin) * 60) : null,
        maxDurationSec: maxMin !== '' ? Math.max(0, Number(maxMin) * 60) : null,
      });
    };
    els.minDurationInput.addEventListener('change', commitDurationInputs);
    els.maxDurationInput.addEventListener('change', commitDurationInputs);

    els.toggleHideShorts.addEventListener('change', () => {
      const hideShorts = els.toggleHideShorts.checked;
      updateSettings({
        hideShorts,
        onlyShorts: hideShorts ? false : state.settings.onlyShorts,
      });
    });
    els.toggleOnlyShorts.addEventListener('change', () => {
      const onlyShorts = els.toggleOnlyShorts.checked;
      updateSettings({
        onlyShorts,
        hideShorts: onlyShorts ? false : state.settings.hideShorts,
      });
    });
    els.toggleHideLive.addEventListener('change', () => {
      updateSettings({ hideLive: els.toggleHideLive.checked });
    });
    els.toggleHideWatched.addEventListener('change', () => {
      updateSettings({ hideWatched: els.toggleHideWatched.checked });
    });
    els.toggleHideAds.addEventListener('change', () => {
      updateSettings({ hideAdsAndMixes: els.toggleHideAds.checked });
    });

    const bindTagInput = (inputEl, isExclude) => {
      inputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ',') {
          e.preventDefault();
          addKeywordsFromInput(inputEl, isExclude);
        } else if (e.key === 'Backspace' && !inputEl.value) {
          const key = isExclude ? 'excludeKeywords' : 'includeKeywords';
          const current = state.settings[key] || [];
          if (current.length > 0) {
            updateSettings({ [key]: current.slice(0, -1) }, false);
          }
        }
      });
      inputEl.addEventListener('blur', () => addKeywordsFromInput(inputEl, isExclude));
    };
    bindTagInput(els.includeKeywordInput, false);
    bindTagInput(els.excludeKeywordInput, true);

    els.displayModeSegmented.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        updateSettings({ displayMode: btn.dataset.mode }, false);
      });
    });
    els.toggleVelocityBadge.addEventListener('change', () => {
      updateSettings({ showVelocityBadge: els.toggleVelocityBadge.checked }, false);
    });
    els.toggleFloatingHud.addEventListener('change', () => {
      updateSettings({ showFloatingHud: els.toggleFloatingHud.checked }, false);
    });

    els.resetFiltersBtn.addEventListener('click', async () => {
      state.settings = await Storage.saveSettings({ ...Defaults.DEFAULT_SETTINGS });
      renderFilters();
      renderHeader();
      refreshActiveTabStats();
    });

    els.clearViewBtn.addEventListener('click', () => {
      if (!state.isYouTubeTab || !state.activeTabId) return;
      chrome.tabs.sendMessage(state.activeTabId, { type: 'OUTLIER_RESET_VIEW' }, (res) => {
        if (!chrome.runtime.lastError && res && res.stats) {
          state.liveStats = res.stats;
        }
        renderHeader();
      });
    });

    els.scanMoreBtn.addEventListener('click', () => {
      if (!state.isYouTubeTab || !state.activeTabId) return;
      chrome.tabs.sendMessage(state.activeTabId, { type: 'OUTLIER_TRIGGER_SCAN_MORE' }, () => {
        void chrome.runtime.lastError;
        setTimeout(refreshActiveTabStats, 1100);
      });
    });

    els.primaryActionBtn.addEventListener('click', () => {
      if (state.isYouTubeTab && state.activeTabId) {
        chrome.tabs.sendMessage(state.activeTabId, { type: 'OUTLIER_TRIGGER_SCAN' }, (res) => {
          if (!chrome.runtime.lastError && res && res.stats) {
            state.liveStats = res.stats;
            renderHeader();
          } else {
            setTimeout(refreshActiveTabStats, 300);
          }
        });
      } else {
        chrome.tabs.create({ url: 'https://www.youtube.com/' });
      }
    });
  }

  function refreshActiveTabStats() {
    if (typeof chrome === 'undefined' || !chrome.tabs) return;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab) return;
      state.activeTabId = tab.id;
      state.isYouTubeTab = /^https:\/\/(www|m)\.youtube\.com\//.test(tab.url || '');
      if (!state.isYouTubeTab) {
        state.liveStats = null;
        renderHeader();
        return;
      }
      chrome.tabs.sendMessage(tab.id, { type: 'OUTLIER_QUERY_STATS' }, (response) => {
        if (chrome.runtime.lastError || !response) {
          state.liveStats = null;
        } else {
          state.liveStats = response.stats || null;
        }
        renderHeader();
      });
    });
  }

  async function hydrateAndRender() {
    const loaded = await Storage.loadAllState();
    state.settings = loaded.settings;
    state.vault = loaded.vault;
    state.mutedChannels = loaded.mutedChannels;
    state.customPresets = loaded.customPresets;

    renderHeader();
    renderFilters();
    if (globalThis.Outlier.VaultPanel) {
      globalThis.Outlier.VaultPanel.renderAll(state);
    }
    refreshActiveTabStats();
  }

  document.addEventListener('DOMContentLoaded', async () => {
    cacheElements();
    bindFilterEvents();
    if (globalThis.Outlier.VaultPanel) {
      globalThis.Outlier.VaultPanel.init(state, {
        onStateChange: () => {
          renderHeader();
          renderFilters();
        },
      });
    }
    await hydrateAndRender();

    Storage.subscribe(() => {
      hydrateAndRender();
    });
  });
})();
