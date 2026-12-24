/**
 * Outlier — Inspo Vault, Muted Channels, and Custom Presets Panel Controller.
 */
(function (root) {
  'use strict';

  const Outlier = (root.Outlier = root.Outlier || {});

  let sharedState = null;
  let hooks = {};
  let searchQuery = '';
  const noteTimers = new Map();

  const els = {};

  function cacheElements() {
    els.vaultSearchInput = document.getElementById('vault-search-input');
    els.vaultList = document.getElementById('vault-list');
    els.exportVaultCsvBtn = document.getElementById('export-vault-csv-btn');

    els.manualMuteInput = document.getElementById('manual-mute-input');
    els.manualMuteBtn = document.getElementById('manual-mute-btn');
    els.mutedList = document.getElementById('muted-list');
    els.customPresetManageList = document.getElementById('custom-preset-manage-list');
  }

  function formatDateShort(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    } catch (_) {
      return '';
    }
  }

  function escapeCsvCell(value) {
    const str = String(value ?? '').replace(/"/g, '""');
    return `"${str}"`;
  }

  function exportVaultToCsv() {
    if (!sharedState || !sharedState.vault || sharedState.vault.length === 0) return;

    const headers = [
      'Channel Name',
      'Channel Handle',
      'Channel URL',
      'Video Title',
      'Video URL',
      'Views',
      'Velocity (views/hr)',
      'Age When Spotted',
      'Notes',
      'Saved Date',
    ];

    const rows = sharedState.vault.map((entry) => [
      entry.channelName,
      entry.channelHandle,
      entry.channelUrl,
      entry.title,
      entry.videoUrl,
      entry.views ?? '',
      entry.velocity ?? '',
      entry.ageText,
      entry.note,
      entry.savedAt ? new Date(entry.savedAt).toISOString() : '',
    ]);

    const csv = [headers, ...rows]
      .map((row) => row.map(escapeCsvCell).join(','))
      .join('\r\n');

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `outlier-vault-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderVault() {
    if (!els.vaultList || !sharedState) return;
    const { Parser, Storage } = Outlier;
    const q = searchQuery.trim().toLowerCase();

    const items = (sharedState.vault || []).filter((entry) => {
      if (!q) return true;
      const hay = `${entry.channelName} ${entry.channelHandle} ${entry.title} ${entry.note}`.toLowerCase();
      return hay.includes(q);
    });

    els.exportVaultCsvBtn.disabled = sharedState.vault.length === 0;
    els.vaultList.innerHTML = '';

    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = q
        ? '<h3>No matching saved channels</h3><p>Try a different channel name, title, or note keyword.</p>'
        : '<h3>Your Inspo Vault is empty</h3><p>Hover over any breakout video on YouTube and click <strong>Save</strong> to collect viral channels you want to study or replicate.</p>';
      els.vaultList.appendChild(empty);
      return;
    }

    for (const entry of items) {
      const card = document.createElement('article');
      card.className = 'vault-item';

      const top = document.createElement('div');
      top.className = 'vault-item-top';

      const thumb = document.createElement('img');
      thumb.className = 'vault-thumb';
      thumb.src = entry.thumbnailUrl || '';
      thumb.alt = '';
      thumb.loading = 'lazy';

      const info = document.createElement('div');
      info.className = 'vault-info';

      const titleLink = document.createElement('a');
      titleLink.className = 'vault-title';
      titleLink.href = entry.videoUrl || '#';
      titleLink.target = '_blank';
      titleLink.rel = 'noopener noreferrer';
      titleLink.textContent = entry.title || 'Untitled video';

      const channelRow = document.createElement('div');
      channelRow.className = 'vault-channel-row';

      if (entry.channelUrl) {
        const chLink = document.createElement('a');
        chLink.className = 'vault-channel-link';
        chLink.href = entry.channelUrl;
        chLink.target = '_blank';
        chLink.rel = 'noopener noreferrer';
        chLink.textContent = entry.channelName || entry.channelHandle || 'Channel';
        channelRow.appendChild(chLink);
      } else {
        const chSpan = document.createElement('span');
        chSpan.className = 'vault-channel-link';
        chSpan.textContent = entry.channelName || 'Unknown channel';
        channelRow.appendChild(chSpan);
      }

      if (entry.velocity !== null && entry.velocity !== undefined) {
        const metric = document.createElement('span');
        metric.className = 'vault-metric';
        metric.dataset.tier = entry.viralTier || 'rising';
        metric.textContent = Parser.formatVelocity(entry.velocity);
        channelRow.appendChild(metric);
      }

      if (entry.views !== null && entry.views !== undefined) {
        const viewsSpan = document.createElement('span');
        viewsSpan.textContent = `${Parser.formatCompactNumber(entry.views)} views`;
        channelRow.appendChild(viewsSpan);
      }

      const savedDate = formatDateShort(entry.savedAt);
      if (savedDate) {
        const dateSpan = document.createElement('span');
        dateSpan.textContent = savedDate;
        channelRow.appendChild(dateSpan);
      }

      info.appendChild(titleLink);
      info.appendChild(channelRow);
      top.appendChild(thumb);
      top.appendChild(info);

      // Note & Remove row
      const noteRow = document.createElement('div');
      noteRow.className = 'vault-note-row';

      const noteInput = document.createElement('input');
      noteInput.type = 'text';
      noteInput.className = 'vault-note-input';
      noteInput.placeholder = 'Add replication note (format, hook, editing style...)';
      noteInput.value = entry.note || '';
      noteInput.addEventListener('input', () => {
        clearTimeout(noteTimers.get(entry.id));
        const val = noteInput.value;
        noteTimers.set(
          entry.id,
          setTimeout(async () => {
            sharedState.vault = await Storage.updateVaultNote(entry.id, val);
          }, 320)
        );
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'icon-delete-btn';
      removeBtn.textContent = 'Remove';
      removeBtn.addEventListener('click', async () => {
        sharedState.vault = await Storage.removeFromVault(entry.id);
        renderVault();
        if (hooks.onStateChange) hooks.onStateChange();
      });

      noteRow.appendChild(noteInput);
      noteRow.appendChild(removeBtn);

      card.appendChild(top);
      card.appendChild(noteRow);
      els.vaultList.appendChild(card);
    }
  }

  function renderMutedChannels() {
    if (!els.mutedList || !sharedState) return;
    const { Storage } = Outlier;
    const list = sharedState.mutedChannels || [];
    els.mutedList.innerHTML = '';

    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML =
        '<h3>No muted channels</h3><p>Mute mainstream channels you already know so smaller breakout creators rise to the top.</p>';
      els.mutedList.appendChild(empty);
      return;
    }

    for (const ch of list) {
      const row = document.createElement('div');
      row.className = 'list-row';

      const main = document.createElement('div');
      main.className = 'list-row-main';

      const title = document.createElement('div');
      title.className = 'list-row-title';
      title.textContent = ch.name || ch.handle || ch.key;

      const sub = document.createElement('div');
      sub.className = 'list-row-sub';
      sub.textContent = ch.handle ? `${ch.handle} · Muted ${formatDateShort(ch.mutedAt)}` : `Muted ${formatDateShort(ch.mutedAt)}`;

      main.appendChild(title);
      main.appendChild(sub);

      const unmuteBtn = document.createElement('button');
      unmuteBtn.type = 'button';
      unmuteBtn.className = 'btn btn--ghost btn--sm';
      unmuteBtn.textContent = 'Unmute';
      unmuteBtn.addEventListener('click', async () => {
        sharedState.mutedChannels = await Storage.unmuteChannel(ch.key);
        renderMutedChannels();
        if (hooks.onStateChange) hooks.onStateChange();
      });

      row.appendChild(main);
      row.appendChild(unmuteBtn);
      els.mutedList.appendChild(row);
    }
  }

  function renderCustomPresets() {
    if (!els.customPresetManageList || !sharedState) return;
    const { Parser, Storage } = Outlier;
    const presets = sharedState.customPresets || [];
    els.customPresetManageList.innerHTML = '';

    if (presets.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML =
        '<h3>No custom presets yet</h3><p>Dial in your favorite filters on the Filters tab and click <strong>+ Save current</strong> to reuse them anytime.</p>';
      els.customPresetManageList.appendChild(empty);
      return;
    }

    for (const preset of presets) {
      const row = document.createElement('div');
      row.className = 'list-row';

      const main = document.createElement('div');
      main.className = 'list-row-main';

      const title = document.createElement('div');
      title.className = 'list-row-title';
      title.textContent = preset.name;

      const f = preset.filters || {};
      const parts = [];
      if (f.minViews) parts.push(`≥ ${Parser.formatCompactNumber(f.minViews)} views`);
      if (f.maxAgeHours) parts.push(`≤ ${f.maxAgeHours >= 24 ? `${Math.round(f.maxAgeHours / 24)}d` : `${f.maxAgeHours}h`}`);
      if (f.minVelocityPerHour) parts.push(`≥ ${Parser.formatVelocity(f.minVelocityPerHour)}`);

      const sub = document.createElement('div');
      sub.className = 'list-row-sub';
      sub.textContent = parts.length > 0 ? parts.join(' · ') : 'Custom criteria';

      main.appendChild(title);
      main.appendChild(sub);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-delete-btn';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        sharedState.customPresets = await Storage.deleteCustomPreset(preset.id);
        if (sharedState.settings.activePreset === preset.id) {
          sharedState.settings = await Storage.saveSettings({ activePreset: 'custom' });
        }
        renderCustomPresets();
        if (hooks.onStateChange) hooks.onStateChange();
      });

      row.appendChild(main);
      row.appendChild(delBtn);
      els.customPresetManageList.appendChild(row);
    }
  }

  function bindEvents() {
    els.vaultSearchInput.addEventListener('input', () => {
      searchQuery = els.vaultSearchInput.value;
      renderVault();
    });

    els.exportVaultCsvBtn.addEventListener('click', exportVaultToCsv);

    const submitManualMute = async () => {
      const raw = els.manualMuteInput.value.trim();
      if (!raw) return;
      const isHandle = raw.startsWith('@');
      sharedState.mutedChannels = await Outlier.Storage.muteChannel({
        name: raw,
        handle: isHandle ? raw : '',
      });
      els.manualMuteInput.value = '';
      renderMutedChannels();
      if (hooks.onStateChange) hooks.onStateChange();
    };

    els.manualMuteBtn.addEventListener('click', submitManualMute);
    els.manualMuteInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submitManualMute();
    });
  }

  function init(stateRef, callbacks) {
    sharedState = stateRef;
    hooks = callbacks || {};
    cacheElements();
    bindEvents();
  }

  function renderAll(stateRef) {
    if (stateRef) sharedState = stateRef;
    renderVault();
    renderMutedChannels();
    renderCustomPresets();
  }

  Outlier.VaultPanel = {
    init,
    renderAll,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
