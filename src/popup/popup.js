/**
 * Outlier — Popup Controller with Auto-Inject Recovery, Live Matches Leaderboard,
 * Clear Action Feedback, and Full Filter Controls.
 */
(function () {
  'use strict';

  const { Defaults, Parser, Storage } = globalThis.Outlier;

  const VELOCITY_STEPS = [null, 100, 250, 500, 1000, 2500, 5000, 10000, 25000];
  const CONTENT_SCRIPTS = [
    'src/shared/defaults.js',
    'src/shared/parser.js',
    'src/shared/storage.js',
    'src/content/content.js',
  ];

  const state = {
    settings: Defaults.DEFAULT_SETTINGS,
    vault: [],
    mutedChannels: [],
    customPresets: [],
    activeTabId: null,
    isYouTubeTab: false,
    liveStats: null,
    matches: [],
    isBusy: false,
    toastTimer: null,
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
    els.matchesCount = document.getElementById('matches-count');
    els.vaultCount = document.getElementById('vault-count');
    els.mutedCount = document.getElementById('muted-count');

    els.tabs = document.querySelectorAll('.tab');
    els.panels = document.querySelectorAll('.panel');
    els.matchesList = document.getElementById('matches-list');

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
    els.toggleSortVelocity = document.getElementById('toggle-sort-velocity');
    els.toggleVelocityBadge = document.getElementById('toggle-velocity-badge');
    els.toggleFloatingHud = document.getElementById('toggle-floating-hud');

    els.popupToast = document.getElementById('popup-toast');
    els.resetFiltersBtn = document.getElementById('reset-filters-btn');
    els.clearViewBtn = document.getElementById('clear-view-btn');
    els.rescanBtn = document.getElementById('rescan-btn');
    els.primaryActionBtn = document.getElementById('primary-action-btn');
  }

  function showPopupToast(message, isError = false) {
    if (!els.popupToast) return;
    els.popupToast.textContent = message;
    els.popupToast.className = `popup-toast${isError ? ' is-error' : ''}`;
    els.popupToast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      els.popupToast.hidden = true;
    }, 3400);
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

  /**
   * Reliable tab messaging with automatic content-script injection fallback
   * if the user reloaded the extension without refreshing YouTube.
   */
  function sendRawMessage(tabId, message) {
    return new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ error: chrome.runtime.lastError.message || 'Disconnected' });
        } else {
          resolve({ response });
        }
      });
    });
  }

  async function ensureContentScriptAndSend(tabId, message) {
    let result = await sendRawMessage(tabId, message);
    if (!result.error) return result.response;

    if (!chrome.scripting) return null;
    try {
      await chrome.scripting.insertCSS({ target: { tabId }, files: ['src/content/content.css'] });
      await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_SCRIPTS });
      await new Promise((r) => setTimeout(r, 180));
      result = await sendRawMessage(tabId, message);
      return result.error ? null : result.response;
    } catch (_) {
      return null;
    }
  }

  async function triggerScan() {
    if (!state.isYouTubeTab || !state.activeTabId || state.isBusy) return;
    state.isBusy = true;
    renderHeader();

    const res = await ensureContentScriptAndSend(state.activeTabId, { type: 'OUTLIER_TRIGGER_SCAN' });
    state.isBusy = false;

    if (!res) {
      renderHeader();
      showPopupToast('Could not connect to YouTube tab — refresh the tab once.', true);
      return;
    }

    state.liveStats = res.stats || null;
    state.matches = Array.isArray(res.matches) ? res.matches : [];
    renderHeader();
    renderMatches();

    if (state.liveStats) {
      showPopupToast(
        `Scanned ${state.liveStats.total} videos · ${state.liveStats.matched} viral matches`
      );
    }
  }

  async function triggerLoadMore() {
    if (!state.isYouTubeTab || !state.activeTabId || state.isBusy) return;
    state.isBusy = true;
    renderHeader();

    const res = await ensureContentScriptAndSend(state.activeTabId, {
      type: 'OUTLIER_TRIGGER_SCAN_MORE',
    });
    state.isBusy = false;

    if (!res) {
      renderHeader();
      showPopupToast('Could not load more on this tab — refresh YouTube once.', true);
      return;
    }

    state.liveStats = res.stats || null;
    state.matches = Array.isArray(res.matches) ? res.matches : [];
    renderHeader();
    renderMatches();

    const added = Number(res.added) || 0;
    const matched = state.liveStats ? state.liveStats.matched : 0;
    showPopupToast(
      added > 0
        ? `Loaded +${added} new videos · ${matched} viral matches`
        : `Rescanned feed · ${matched} viral matches`
    );
  }

  async function updateSettings(patch, markCustom = true) {
    const payload = { ...patch };
    if (markCustom && !('activePreset' in payload)) {
      payload.activePreset = 'custom';
    }
    state.settings = await Storage.saveSettings(payload);
    renderFilters();
    renderHeader();
    setTimeout(refreshActiveTabStats, 160);
  }

  function renderHeader() {
    els.app.dataset.enabled = state.settings.enabled ? 'true' : 'false';
    els.masterToggle.checked = state.settings.enabled;
    els.vaultCount.textContent = String(state.vault.length);
    els.mutedCount.textContent = String(state.mutedChannels.length);

    const hasScanned = Boolean(state.liveStats && state.liveStats.hasScanned);
    const matchCount = hasScanned ? state.liveStats.matched : 0;
    els.matchesCount.textContent = String(matchCount);
    els.matchesCount.classList.toggle('has-matches', matchCount > 0);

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

    els.primaryActionBtn.disabled = state.isBusy;
    els.rescanBtn.disabled = state.isBusy;
    els.clearViewBtn.disabled = state.isBusy;

    if (!state.isYouTubeTab) {
      els.liveStatus.textContent = state.settings.enabled ? 'Standby' : 'Paused';
      els.liveStatus.className = 'status-pill';
      els.liveSubtext.textContent = 'Open YouTube, then click Scan feed';
      els.primaryActionBtn.textContent = 'Open YouTube';
      els.clearViewBtn.hidden = true;
      els.rescanBtn.hidden = true;
      return;
    }

    if (state.isBusy) {
      els.liveStatus.textContent = 'Scanning…';
      els.liveStatus.className = 'status-pill is-live';
      els.liveSubtext.textContent = 'Reading YouTube feed cards…';
      els.primaryActionBtn.textContent = hasScanned ? 'Loading…' : 'Scanning…';
      return;
    }

    if (!state.settings.enabled) {
      els.liveStatus.textContent = 'Paused';
      els.liveStatus.className = 'status-pill is-paused';
      els.liveSubtext.textContent = 'Enable Outlier or click Scan feed';
      els.primaryActionBtn.textContent = 'Scan feed';
      els.clearViewBtn.hidden = true;
      els.rescanBtn.hidden = true;
      return;
    }

    if (hasScanned) {
      els.clearViewBtn.hidden = false;
      els.rescanBtn.hidden = false;
      els.primaryActionBtn.textContent =
        state.liveStats.pageType === 'channel' ? 'Rescan' : '+ Load more';

      if (state.liveStats.pageType === 'channel') {
        els.rescanBtn.hidden = true;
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
            : `Scanned ${state.liveStats.total} videos · ranked in Matches tab`;
      }
    } else {
      els.clearViewBtn.hidden = true;
      els.rescanBtn.hidden = true;
      els.primaryActionBtn.textContent = 'Scan feed';
      els.liveStatus.textContent = 'Ready';
      els.liveStatus.className = 'status-pill';
      els.liveSubtext.textContent = 'Manual scan — click Scan feed to filter';
    }
  }

  function renderMatches() {
    if (!els.matchesList) return;
    els.matchesList.innerHTML = '';

    const hasScanned = Boolean(state.liveStats && state.liveStats.hasScanned);

    if (!state.isYouTubeTab) {
      els.matchesList.innerHTML =
        '<div class="empty-state"><h3>Open YouTube first</h3><p>Navigate to YouTube and click <strong>Scan feed</strong> to rank breakout videos by viral velocity.</p></div>';
      return;
    }

    if (!hasScanned) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML =
        '<h3>Ready to scan your feed</h3><p>Outlier never scans automatically. Click below to score your YouTube feed and surface top breakout channels.</p>';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn--primary';
      btn.textContent = 'Scan feed now';
      btn.addEventListener('click', triggerScan);
      empty.appendChild(btn);
      els.matchesList.appendChild(empty);
      return;
    }

    if (state.matches.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML =
        '<h3>No videos matched your filters</h3><p>Try loading another batch from YouTube or relaxing your filters on the Filters tab.</p>';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn--primary';
      btn.textContent = '+ Load & scan more';
      btn.addEventListener('click', triggerLoadMore);
      empty.appendChild(btn);
      els.matchesList.appendChild(empty);
      return;
    }

    const savedSet = new Set(state.vault.map((v) => v.videoId || v.id));

    state.matches.forEach((item, index) => {
      const isSaved = savedSet.has(item.videoId);
      const card = document.createElement('article');
      card.className = 'match-card';

      const top = document.createElement('div');
      top.className = 'vault-item-top';

      const thumb = document.createElement('img');
      thumb.className = 'vault-thumb';
      thumb.src = item.thumbnailUrl || '';
      thumb.alt = '';
      thumb.loading = 'lazy';

      const info = document.createElement('div');
      info.className = 'vault-info';

      const titleLink = document.createElement('a');
      titleLink.className = 'vault-title';
      titleLink.href = item.videoUrl || '#';
      titleLink.target = '_blank';
      titleLink.rel = 'noopener noreferrer';
      titleLink.textContent = item.title || 'Untitled video';

      const metaRow = document.createElement('div');
      metaRow.className = 'vault-channel-row';

      if (item.channelUrl) {
        const chLink = document.createElement('a');
        chLink.className = 'vault-channel-link';
        chLink.href = item.channelUrl;
        chLink.target = '_blank';
        chLink.rel = 'noopener noreferrer';
        chLink.textContent = item.channelName || item.channelHandle || 'Channel';
        metaRow.appendChild(chLink);
      } else {
        const chSpan = document.createElement('span');
        chSpan.className = 'vault-channel-link';
        chSpan.textContent = item.channelName || 'Unknown channel';
        metaRow.appendChild(chSpan);
      }

      if (item.velocity !== null && item.velocity !== undefined) {
        const metric = document.createElement('span');
        metric.className = 'vault-metric';
        metric.dataset.tier = item.viralTier || 'rising';
        metric.textContent = Parser.formatVelocity(item.velocity);
        metaRow.appendChild(metric);
      }

      if (item.views !== null && item.views !== undefined) {
        const viewsSpan = document.createElement('span');
        viewsSpan.textContent = `${Parser.formatCompactNumber(item.views)} views`;
        metaRow.appendChild(viewsSpan);
      }

      if (item.ageText) {
        const ageSpan = document.createElement('span');
        ageSpan.textContent = item.ageText;
        metaRow.appendChild(ageSpan);
      }

      info.appendChild(titleLink);
      info.appendChild(metaRow);
      top.appendChild(thumb);
      top.appendChild(info);

      const actionRow = document.createElement('div');
      actionRow.className = 'match-actions-row';

      const rank = document.createElement('span');
      rank.className = 'match-rank';
      rank.textContent = `#${index + 1} by velocity`;

      const btns = document.createElement('div');
      btns.className = 'match-btns';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = `btn btn--sm ${isSaved ? 'btn--secondary' : 'btn--primary'}`;
      saveBtn.textContent = isSaved ? 'Saved' : 'Save to Vault';
      saveBtn.addEventListener('click', async () => {
        if (savedSet.has(item.videoId)) {
          state.vault = await Storage.removeFromVault(item.videoId);
          showPopupToast(`Removed ${item.channelName || 'video'} from Vault`);
        } else {
          state.vault = await Storage.saveToVault({
            id: item.videoId,
            videoId: item.videoId,
            videoUrl: item.videoUrl,
            title: item.title,
            channelName: item.channelName,
            channelHandle: item.channelHandle,
            channelUrl: item.channelUrl,
            views: item.views,
            ageText: item.ageText,
            velocity: item.velocity,
            viralTier: item.viralTier,
            thumbnailUrl: item.thumbnailUrl,
          });
          showPopupToast(`Saved ${item.channelName || 'channel'} to Vault`);
        }
        renderHeader();
        renderMatches();
        if (globalThis.Outlier.VaultPanel) {
          globalThis.Outlier.VaultPanel.renderAll(state);
        }
      });

      const muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = 'btn btn--ghost btn--sm';
      muteBtn.textContent = 'Mute';
      muteBtn.addEventListener('click', async () => {
        const label = item.channelName || item.channelHandle;
        if (!label) return;
        state.mutedChannels = await Storage.muteChannel({
          name: item.channelName,
          handle: item.channelHandle,
          url: item.channelUrl,
        });
        showPopupToast(`Muted ${label}`);
        renderHeader();
        if (globalThis.Outlier.VaultPanel) {
          globalThis.Outlier.VaultPanel.renderAll(state);
        }
        setTimeout(refreshActiveTabStats, 200);
      });

      btns.appendChild(saveBtn);
      btns.appendChild(muteBtn);
      actionRow.appendChild(rank);
      actionRow.appendChild(btns);

      card.appendChild(top);
      card.appendChild(actionRow);
      els.matchesList.appendChild(card);
    });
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
        setTimeout(refreshActiveTabStats, 160);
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
    els.toggleSortVelocity.checked = Boolean(s.sortByVelocity);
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
        showPopupToast(`Saved preset "${name}"`);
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
    els.toggleSortVelocity.addEventListener('change', () => {
      updateSettings({ sortByVelocity: els.toggleSortVelocity.checked }, false);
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
      showPopupToast('Filters reset to Discovery defaults');
      setTimeout(refreshActiveTabStats, 160);
    });

    els.clearViewBtn.addEventListener('click', async () => {
      if (!state.isYouTubeTab || !state.activeTabId || state.isBusy) return;
      const res = await ensureContentScriptAndSend(state.activeTabId, {
        type: 'OUTLIER_RESET_VIEW',
      });
      if (res) {
        state.liveStats = res.stats || null;
        state.matches = [];
        renderHeader();
        renderMatches();
        showPopupToast('YouTube feed restored');
      }
    });

    els.rescanBtn.addEventListener('click', triggerScan);

    els.primaryActionBtn.addEventListener('click', () => {
      if (!state.isYouTubeTab || !state.activeTabId) {
        chrome.tabs.create({ url: 'https://www.youtube.com/' });
        return;
      }
      const hasScanned = Boolean(state.liveStats && state.liveStats.hasScanned);
      if (hasScanned && state.liveStats.pageType !== 'channel') {
        triggerLoadMore();
      } else {
        triggerScan();
      }
    });
  }

  async function refreshActiveTabStats() {
    if (typeof chrome === 'undefined' || !chrome.tabs) return;
    chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab) return;
      state.activeTabId = tab.id;
      state.isYouTubeTab = /^https:\/\/(www|m)\.youtube\.com\//.test(tab.url || '');
      if (!state.isYouTubeTab) {
        state.liveStats = null;
        state.matches = [];
        renderHeader();
        renderMatches();
        return;
      }
      const res = await ensureContentScriptAndSend(tab.id, { type: 'OUTLIER_QUERY_STATS' });
      if (res) {
        state.liveStats = res.stats || null;
        state.matches = Array.isArray(res.matches) ? res.matches : [];
      } else {
        state.liveStats = null;
        state.matches = [];
      }
      renderHeader();
      renderMatches();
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
    renderMatches();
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
          renderMatches();
        },
      });
    }
    await hydrateAndRender();

    Storage.subscribe(() => {
      hydrateAndRender();
    });
  });
})();
