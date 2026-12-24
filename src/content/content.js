/**
 * Outlier — YouTube Content Script.
 * Scans YouTube feed cards, filters by viral discovery criteria, injects velocity badges
 * & one-click Vault/Mute controls, and renders a lightweight floating HUD.
 */
(function () {
  'use strict';

  const { Defaults, Parser, Storage } = globalThis.Outlier;

  const CARD_SELECTORS = [
    'ytd-rich-item-renderer',
    'ytd-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-grid-video-renderer',
    'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2',
  ].join(', ');

  const AD_AND_PROMO_SELECTORS = [
    'ytd-ad-slot-renderer',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-banner-promo-renderer',
    'ytd-statement-banner-renderer',
    'ytd-brand-video-shelf-renderer',
    'ytd-primetime-promo-renderer',
  ].join(', ');

  const SHORTS_SHELF_SELECTORS = [
    'ytd-reel-shelf-renderer',
    'ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])',
    'ytd-rich-section-renderer:has(ytm-shorts-lockup-view-model)',
    'ytd-rich-section-renderer:has(ytm-shorts-lockup-view-model-v2)',
    'grid-shelf-view-model:has(ytm-shorts-lockup-view-model)',
  ].join(', ');

  const state = {
    settings: Defaults.DEFAULT_SETTINGS,
    vault: [],
    vaultIdSet: new Set(),
    mutedChannels: [],
    mutedKeySet: new Set(),
    customPresets: [],
    stats: { matched: 0, hidden: 0, total: 0, enabled: true, pageType: 'feed' },
    hudMinimized: false,
    autoScanAttempts: 0,
    lastAutoScanAt: 0,
    scanTimer: null,
    toastTimer: null,
    observer: null,
  };

  let hudRoot = null;
  let hudToastEl = null;

  /**
   * Determine what type of YouTube page we're currently viewing.
   * Channel pages show velocity badges without hiding the channel's catalog so you
   * can study a discovered creator's full library undisturbed.
   */
  function getPageType() {
    const path = location.pathname || '/';
    if (
      path.startsWith('/@') ||
      path.startsWith('/channel/') ||
      path.startsWith('/c/') ||
      path.startsWith('/user/')
    ) {
      return 'channel';
    }
    if (path.startsWith('/shorts/')) {
      return 'shorts-player';
    }
    if (path.startsWith('/watch')) {
      return 'watch';
    }
    if (path.startsWith('/results')) {
      return 'search';
    }
    return 'feed';
  }

  function isFilterablePage(pageType) {
    return pageType === 'feed' || pageType === 'search' || pageType === 'watch';
  }

  function extractVideoId(href) {
    if (!href) return '';
    const match = href.match(/(?:[?&]v=|\/shorts\/)([a-zA-Z0-9_-]{11})/);
    return match ? match[1] : '';
  }

  function extractChannelHandle(href) {
    if (!href) return '';
    const match = href.match(/\/(@[^/?#]+)/);
    return match ? match[1] : '';
  }

  /**
   * Extract structured metadata from any supported YouTube video card element
   * (supports both classic Polymer ytd-* cards and modern yt-lockup-view-model).
   */
  function extractCardMetadata(card) {
    const tag = card.tagName.toLowerCase();

    // Detect embedded ads or promos inside a rich-item wrapper
    if (card.querySelector('ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ad-badge-view-model')) {
      return { isAd: true };
    }

    // Detect Mixes and Playlists
    const isPlaylist = Boolean(
      card.querySelector('ytd-radio-renderer, ytd-playlist-renderer, yt-collections-stack') ||
        card.querySelector('a[href*="/playlist?list="], a[href*="&list=RD"]')
    );

    // Primary video link
    const linkEl =
      card.querySelector('a#video-title-link') ||
      card.querySelector('a#video-title') ||
      card.querySelector('a.yt-lockup-metadata-view-model__title') ||
      card.querySelector('a.shortsLockupViewModelHostEndpoint') ||
      card.querySelector('a[href*="/watch?v="]') ||
      card.querySelector('a[href*="/shorts/"]');

    const rawHref = linkEl ? linkEl.getAttribute('href') || '' : '';
    const videoId = extractVideoId(rawHref);
    const videoUrl = videoId
      ? rawHref.includes('/shorts/')
        ? `https://www.youtube.com/shorts/${videoId}`
        : `https://www.youtube.com/watch?v=${videoId}`
      : '';

    const isShort = Boolean(
      tag.includes('shorts') ||
        rawHref.includes('/shorts/') ||
        card.querySelector('[overlay-style="SHORTS"], ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2')
    );

    // Title extraction
    const titleEl =
      card.querySelector('#video-title') ||
      card.querySelector('.yt-lockup-metadata-view-model__title') ||
      card.querySelector('.shortsLockupViewModelHostMetadataTitle span') ||
      linkEl;
    const title = titleEl ? (titleEl.getAttribute('title') || titleEl.textContent || '').trim() : '';

    // Channel extraction
    const channelLink =
      card.querySelector('ytd-channel-name a') ||
      card.querySelector('#channel-name a') ||
      card.querySelector('.yt-content-metadata-view-model__metadata-row a[href^="/@"]') ||
      card.querySelector('.yt-content-metadata-view-model__metadata-row a[href^="/channel/"]') ||
      card.querySelector('.yt-content-metadata-view-model__metadata-row a[href^="/c/"]') ||
      card.querySelector('a[href^="/@"]');

    let channelName = channelLink ? (channelLink.textContent || '').trim() : '';
    if (!channelName) {
      const channelTextEl =
        card.querySelector('ytd-channel-name #text') ||
        card.querySelector('#channel-name #text') ||
        card.querySelector('.yt-content-metadata-view-model__metadata-row .yt-core-attributed-string');
      channelName = channelTextEl ? (channelTextEl.textContent || '').trim() : '';
    }

    const channelHref = channelLink ? channelLink.getAttribute('href') || '' : '';
    const channelHandle = extractChannelHandle(channelHref);
    const channelUrl = channelHref
      ? channelHref.startsWith('http')
        ? channelHref
        : `https://www.youtube.com${channelHref}`
      : '';

    // Collect metadata text fragments (views, upload age, watching count)
    const metaNodes = card.querySelectorAll(
      '#metadata-line span.inline-metadata-item, ' +
        '.yt-content-metadata-view-model__metadata-text, ' +
        '.shortsLockupViewModelHostMetadataSubhead span, ' +
        '#metadata-line span'
    );

    let views = null;
    let ageHours = null;
    let ageText = '';
    let isLive = Boolean(
      card.querySelector(
        '[overlay-style="LIVE"], .badge-style-type-live-now-alternate, .yt-badge-shape--thumbnail-live, .yt-badge-shape--live'
      )
    );
    let isUpcoming = Boolean(card.querySelector('[overlay-style="UPCOMING"]'));

    for (const node of metaNodes) {
      const txt = (node.textContent || '').trim();
      if (!txt) continue;
      const lower = txt.toLowerCase();

      if (lower.includes('watching')) {
        isLive = true;
        if (views === null) views = Parser.parseViewCount(txt);
        continue;
      }
      if (lower.includes('scheduled') || lower.includes('upcoming') || lower.includes('premieres')) {
        isUpcoming = true;
        continue;
      }
      if (views === null && (lower.includes('view') || lower === 'no views')) {
        views = Parser.parseViewCount(txt);
        continue;
      }
      if (
        ageHours === null &&
        (lower.includes('ago') || lower.includes('just now') || lower.includes('streamed') || lower.includes('premiered'))
      ) {
        const parsedAge = Parser.parseAgeHours(txt);
        if (parsedAge !== null) {
          ageHours = parsedAge;
          ageText = txt;
        }
      }
    }

    // Fallback to aria-label on title link if structured spans missed views or age
    const ariaLabel = linkEl ? linkEl.getAttribute('aria-label') || '' : '';
    if (ariaLabel) {
      if (views === null) {
        const viewMatch = ariaLabel.match(/([\d,.]+(?:\s*[KMB])?\s+views?|No views)/i);
        if (viewMatch) views = Parser.parseViewCount(viewMatch[1]);
      }
      if (ageHours === null) {
        const ageMatch = ariaLabel.match(
          /((?:Streamed\s+|Premiered\s+)?\d+\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+ago)/i
        );
        if (ageMatch) {
          ageHours = Parser.parseAgeHours(ageMatch[1]);
          ageText = ageMatch[1];
        }
      }
    }

    // Duration extraction
    let durationSec = null;
    const badgeNodes = card.querySelectorAll(
      'ytd-thumbnail-overlay-time-status-renderer #text, ' +
        'span.ytd-thumbnail-overlay-time-status-renderer, ' +
        'yt-thumbnail-badge-view-model .yt-badge-shape__text, ' +
        'badge-shape .badge-shape-wiz__text, ' +
        '.yt-badge-shape__text'
    );
    for (const badge of badgeNodes) {
      const txt = (badge.textContent || '').trim();
      if (!txt) continue;
      if (txt.toUpperCase() === 'LIVE') {
        isLive = true;
        continue;
      }
      if (txt.toUpperCase() === 'UPCOMING') {
        isUpcoming = true;
        continue;
      }
      const parsedDur = Parser.parseDurationSeconds(txt);
      if (parsedDur !== null) {
        durationSec = parsedDur;
        break;
      }
    }

    // Watched state detection (red resume progress bar on thumbnail)
    const progressEl = card.querySelector(
      'ytd-thumbnail-overlay-resume-playback-renderer #progress, ' +
        '.ytThumbnailOverlayProgressBarHostWatchedProgressBarSegment'
    );
    const isWatched = Boolean(
      progressEl &&
        progressEl.style &&
        progressEl.style.width &&
        parseFloat(progressEl.style.width) > 5
    );

    const thumbnailUrl = videoId ? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg` : '';

    return {
      isAd: false,
      isMix: isPlaylist && rawHref.includes('list=RD'),
      isPlaylist,
      isShort,
      isLive,
      isUpcoming,
      isWatched,
      videoId,
      videoUrl,
      title,
      channelName,
      channelHandle,
      channelUrl,
      views,
      ageHours,
      ageText,
      durationSec,
      thumbnailUrl,
    };
  }

  function findThumbnailHost(card) {
    return (
      card.querySelector('ytd-thumbnail') ||
      card.querySelector('yt-thumbnail-view-model') ||
      card.querySelector('a.yt-lockup-view-model__content-image') ||
      card.querySelector('.shortsLockupViewModelHostThumbnailContainer') ||
      card.querySelector('#thumbnail')
    );
  }

  function clearCardOverlays(card) {
    const oldBadge = card.querySelector('.outlier-velocity-badge');
    if (oldBadge) oldBadge.remove();
    const oldActions = card.querySelector('.outlier-card-actions');
    if (oldActions) oldActions.remove();
  }

  function renderCardOverlays(card, meta, evalResult) {
    const thumbHost = findThumbnailHost(card);
    if (!thumbHost || !meta.videoId) return;

    card.classList.add('outlier-card-host');
    thumbHost.classList.add('outlier-thumb-host');

    // Velocity badge
    const existingBadge = thumbHost.querySelector('.outlier-velocity-badge');
    const shouldShowBadge =
      state.settings.showVelocityBadge &&
      evalResult.velocity !== null &&
      !meta.isLive &&
      !meta.isUpcoming;

    if (shouldShowBadge) {
      const badge = existingBadge || document.createElement('div');
      badge.className = 'outlier-velocity-badge';
      badge.dataset.tier = evalResult.viralTier;
      const vphLabel = Parser.formatVelocity(evalResult.velocity);
      badge.title = `Viral velocity: ${evalResult.velocity.toLocaleString()} views/hr`;
      badge.innerHTML = `<span class="outlier-velocity-badge__dot"></span><span>${vphLabel}</span>`;
      if (!existingBadge) {
        thumbHost.appendChild(badge);
      }
    } else if (existingBadge) {
      existingBadge.remove();
    }

    // Quick Save to Vault & Mute Channel controls
    const isSaved = state.vaultIdSet.has(meta.videoId);
    let actions = thumbHost.querySelector('.outlier-card-actions');
    if (!actions) {
      actions = document.createElement('div');
      actions.className = 'outlier-card-actions';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'outlier-action-btn outlier-action-btn--save';
      saveBtn.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        await handleToggleVault(card._outlierMeta, card._outlierEval);
      });

      const muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = 'outlier-action-btn outlier-action-btn--mute';
      muteBtn.title = 'Mute this channel from discovery feed';
      muteBtn.setAttribute('aria-label', 'Mute channel');
      muteBtn.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
      muteBtn.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        await handleMuteChannel(card._outlierMeta);
      });

      actions.appendChild(saveBtn);
      actions.appendChild(muteBtn);
      thumbHost.appendChild(actions);
    }

    // Store latest metadata on card for button click handlers
    card._outlierMeta = meta;
    card._outlierEval = evalResult;

    actions.dataset.saved = isSaved ? 'true' : 'false';
    const saveBtn = actions.querySelector('.outlier-action-btn--save');
    if (saveBtn) {
      saveBtn.dataset.saved = isSaved ? 'true' : 'false';
      saveBtn.title = isSaved ? 'Saved in Outlier Vault (click to remove)' : 'Save channel & video to Outlier Vault';
      saveBtn.innerHTML = isSaved
        ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M5 3h14a1 1 0 0 1 1 1v17l-8-4-8 4V4a1 1 0 0 1 1-1z"/></svg><span>Saved</span>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg><span>Save</span>';
    }
  }

  async function handleToggleVault(meta, evalResult) {
    if (!meta || !meta.videoId) return;
    const alreadySaved = state.vaultIdSet.has(meta.videoId);
    if (alreadySaved) {
      state.vault = await Storage.removeFromVault(meta.videoId);
      syncDerivedSets();
      showToast(`Removed "${meta.channelName || 'video'}" from Vault`);
    } else {
      state.vault = await Storage.saveToVault({
        id: meta.videoId,
        videoId: meta.videoId,
        videoUrl: meta.videoUrl,
        title: meta.title,
        channelName: meta.channelName,
        channelHandle: meta.channelHandle,
        channelUrl: meta.channelUrl,
        views: meta.views,
        ageText: meta.ageText,
        velocity: evalResult ? evalResult.velocity : null,
        viralTier: evalResult ? evalResult.viralTier : 'normal',
        thumbnailUrl: meta.thumbnailUrl,
      });
      syncDerivedSets();
      showToast(`Saved ${meta.channelName || 'channel'} to Vault`);
    }
    scheduleScan(20);
  }

  async function handleMuteChannel(meta) {
    if (!meta) return;
    const channelLabel = meta.channelName || meta.channelHandle;
    if (!channelLabel) {
      showToast('Could not detect channel name on this card');
      return;
    }
    const key = Parser.normalizeChannelKey(meta.channelHandle || meta.channelName);
    state.mutedChannels = await Storage.muteChannel({
      name: meta.channelName,
      handle: meta.channelHandle,
      url: meta.channelUrl,
    });
    syncDerivedSets();
    showToast(`Muted ${channelLabel}`, {
      label: 'Undo',
      onClick: async () => {
        state.mutedChannels = await Storage.unmuteChannel(key);
        syncDerivedSets();
        scheduleScan(20);
      },
    });
    scheduleScan(20);
  }

  function applyShelfVisibility(pageType) {
    const canFilter = state.settings.enabled && isFilterablePage(pageType);

    // Ads & promotional banners
    const adNodes = document.querySelectorAll(AD_AND_PROMO_SELECTORS);
    for (const node of adNodes) {
      const shouldHide = canFilter && state.settings.hideAdsAndMixes;
      node.classList.toggle('outlier-hidden', shouldHide);
    }

    // Shorts shelves (hide whole shelf when hideShorts is active)
    const shelfNodes = document.querySelectorAll(SHORTS_SHELF_SELECTORS);
    for (const shelf of shelfNodes) {
      const shouldHide = canFilter && state.settings.hideShorts && !state.settings.onlyShorts;
      shelf.classList.toggle('outlier-hidden', shouldHide);
    }
  }

  function scanFeed() {
    const pageType = getPageType();
    const canFilter = state.settings.enabled && isFilterablePage(pageType);

    applyShelfVisibility(pageType);

    const cards = document.querySelectorAll(CARD_SELECTORS);
    let matched = 0;
    let hidden = 0;
    let total = 0;

    for (const card of cards) {
      // Skip nested shorts lockups inside a ytd-rich-item-renderer to prevent double-counting
      if (
        card.tagName.toLowerCase().includes('shorts') &&
        card.closest('ytd-rich-item-renderer')
      ) {
        continue;
      }

      // Skip cards inside already-hidden shelves
      if (card.closest('.outlier-hidden') && !card.classList.contains('outlier-hidden')) {
        continue;
      }

      const meta = extractCardMetadata(card);

      if (meta.isAd) {
        card.classList.toggle('outlier-hidden', canFilter && state.settings.hideAdsAndMixes);
        card.classList.remove('outlier-dimmed');
        continue;
      }

      // Skip skeleton placeholders that haven't populated yet
      if (!meta.videoId && !meta.title) {
        continue;
      }

      total += 1;
      const evalResult = Parser.evaluateVideo(meta, state.settings, state.mutedKeySet);

      if (!canFilter || evalResult.matches) {
        matched += 1;
        card.classList.remove('outlier-hidden', 'outlier-dimmed');
        renderCardOverlays(card, meta, evalResult);
      } else {
        hidden += 1;
        if (state.settings.displayMode === 'dim') {
          card.classList.remove('outlier-hidden');
          card.classList.add('outlier-dimmed');
          renderCardOverlays(card, meta, evalResult);
        } else {
          card.classList.add('outlier-hidden');
          card.classList.remove('outlier-dimmed');
          clearCardOverlays(card);
        }
      }
    }

    state.stats = {
      matched,
      hidden,
      total,
      enabled: state.settings.enabled,
      pageType,
    };

    renderHud();
    reportStatsToBackground();
    maybeAutoScanFeed(pageType, matched, total);
  }

  /**
   * When filtering hides most of the feed, YouTube's infinite scroll spinner may sit
   * below the fold or fail to fire. Gently bring the continuation spinner into view
   * up to a bounded number of batches per page navigation.
   */
  function maybeAutoScanFeed(pageType, matched, total) {
    if (
      !state.settings.enabled ||
      !state.settings.autoScanFeed ||
      state.settings.displayMode !== 'hide' ||
      (pageType !== 'feed' && pageType !== 'search')
    ) {
      return;
    }

    const now = Date.now();
    if (total === 0 || matched >= 6 || state.autoScanAttempts >= 4 || now - state.lastAutoScanAt < 1800) {
      return;
    }

    const continuation = document.querySelector('ytd-continuation-item-renderer');
    if (!continuation) return;

    state.autoScanAttempts += 1;
    state.lastAutoScanAt = now;
    triggerLoadMore();
  }

  function triggerLoadMore() {
    const continuation = document.querySelector('ytd-continuation-item-renderer');
    if (continuation) {
      const prevY = window.scrollY;
      continuation.scrollIntoView({ behavior: 'instant', block: 'center' });
      setTimeout(() => {
        if (Math.abs(window.scrollY - prevY) > 120) {
          window.scrollTo({ top: prevY, behavior: 'instant' });
        }
        scheduleScan(450);
      }, 220);
    } else {
      window.scrollBy({ top: 900, behavior: 'smooth' });
      scheduleScan(550);
    }
  }

  function reportStatsToBackground() {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) return;
    try {
      chrome.runtime.sendMessage({
        type: 'OUTLIER_FEED_STATS',
        stats: state.stats,
      });
    } catch (_) {
      // Ignore transient extension context invalidation during reloads
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getActivePresetLabel() {
    const id = state.settings.activePreset;
    if (Defaults.BUILTIN_PRESETS[id]) return Defaults.BUILTIN_PRESETS[id].name;
    const custom = state.customPresets.find((p) => p.id === id);
    if (custom) return custom.name;
    return 'Custom';
  }

  function ensureHud() {
    if (hudRoot && document.body.contains(hudRoot)) return hudRoot;
    hudRoot = document.createElement('div');
    hudRoot.id = 'outlier-hud';
    hudRoot.innerHTML = `
      <div class="outlier-hud-toast" style="display:none;"></div>
      <div class="outlier-hud-bar"></div>
    `;
    document.body.appendChild(hudRoot);
    hudToastEl = hudRoot.querySelector('.outlier-hud-toast');
    return hudRoot;
  }

  function showToast(message, action) {
    ensureHud();
    if (!hudToastEl) return;
    hudToastEl.innerHTML = '';
    const textSpan = document.createElement('span');
    textSpan.textContent = message;
    hudToastEl.appendChild(textSpan);

    if (action && action.label && typeof action.onClick === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = action.label;
      btn.addEventListener('click', () => {
        action.onClick();
        hudToastEl.style.display = 'none';
      });
      hudToastEl.appendChild(btn);
    }

    hudToastEl.style.display = 'inline-flex';
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      if (hudToastEl) hudToastEl.style.display = 'none';
    }, 3600);
  }

  function renderHud() {
    const pageType = state.stats.pageType;
    const shouldShow =
      state.settings.showFloatingHud && pageType !== 'shorts-player';

    if (!shouldShow) {
      if (hudRoot) hudRoot.classList.add('outlier-hud--hidden');
      return;
    }

    const root = ensureHud();
    root.classList.remove('outlier-hud--hidden');
    root.dataset.enabled = state.settings.enabled ? 'true' : 'false';

    const bar = root.querySelector('.outlier-hud-bar');
    if (!bar) return;

    if (state.hudMinimized) {
      bar.innerHTML = `
        <span class="outlier-hud-brand">
          <span class="outlier-hud-signal"></span>
          <span>${state.stats.matched}</span>
        </span>
        <button type="button" class="outlier-hud-btn outlier-hud-btn--icon" data-action="expand" title="Expand Outlier bar">Expand</button>
      `;
    } else if (pageType === 'channel') {
      bar.innerHTML = `
        <span class="outlier-hud-brand">
          <span class="outlier-hud-signal"></span>
          <span>Outlier</span>
        </span>
        <span class="outlier-hud-divider"></span>
        <span class="outlier-hud-stats">Channel view · <strong>badges on</strong></span>
        <button type="button" class="outlier-hud-btn outlier-hud-btn--icon" data-action="minimize" title="Minimize">–</button>
      `;
    } else {
      const presetLabel = escapeHtml(getActivePresetLabel());
      bar.innerHTML = `
        <span class="outlier-hud-brand">
          <span class="outlier-hud-signal"></span>
          <span>Outlier</span>
        </span>
        <span class="outlier-hud-preset" title="Active preset">${presetLabel}</span>
        <span class="outlier-hud-divider"></span>
        <span class="outlier-hud-stats">
          <span><strong>${state.stats.matched}</strong> viral</span>
          <span>${state.stats.hidden} hidden</span>
        </span>
        <button type="button" class="outlier-hud-btn" data-action="scan" title="Load more videos from YouTube">Scan more</button>
        <button type="button" class="outlier-hud-btn ${state.settings.enabled ? '' : 'outlier-hud-btn--primary'}" data-action="toggle">
          ${state.settings.enabled ? 'Pause' : 'Resume'}
        </button>
        <button type="button" class="outlier-hud-btn outlier-hud-btn--icon" data-action="minimize" title="Minimize">–</button>
      `;
    }

    bar.querySelectorAll('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.dataset.action;
        if (act === 'toggle') {
          state.settings = await Storage.saveSettings({ enabled: !state.settings.enabled });
          scheduleScan(10);
        } else if (act === 'scan') {
          triggerLoadMore();
          showToast('Scanning more videos from feed…');
        } else if (act === 'minimize') {
          state.hudMinimized = true;
          renderHud();
        } else if (act === 'expand') {
          state.hudMinimized = false;
          renderHud();
        }
      });
    });
  }

  function scheduleScan(delayMs) {
    clearTimeout(state.scanTimer);
    state.scanTimer = setTimeout(() => {
      scanFeed();
    }, delayMs ?? 120);
  }

  function syncDerivedSets() {
    state.vaultIdSet = new Set(state.vault.map((v) => v.videoId || v.id).filter(Boolean));
    state.mutedKeySet = new Set(state.mutedChannels.map((c) => c.key).filter(Boolean));
  }

  async function hydrateState() {
    const loaded = await Storage.loadAllState();
    state.settings = loaded.settings;
    state.vault = loaded.vault;
    state.mutedChannels = loaded.mutedChannels;
    state.customPresets = loaded.customPresets;
    syncDerivedSets();
  }

  function setupObservers() {
    if (state.observer) state.observer.disconnect();
    state.observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.addedNodes && m.addedNodes.length > 0) {
          // Ignore mutations caused purely by our own HUD or badges
          const target = m.target;
          if (target && target.closest && target.closest('#outlier-hud')) continue;
          scheduleScan(140);
          return;
        }
      }
    });

    const rootTarget = document.querySelector('ytd-app') || document.body;
    if (rootTarget) {
      state.observer.observe(rootTarget, { childList: true, subtree: true });
    }

    // YouTube SPA navigation lifecycle events
    window.addEventListener('yt-navigate-finish', () => {
      state.autoScanAttempts = 0;
      scheduleScan(220);
    });
    window.addEventListener('yt-page-data-updated', () => {
      scheduleScan(220);
    });

    // Listen to storage changes from the popup or another tab
    Storage.subscribe(async () => {
      await hydrateState();
      state.autoScanAttempts = 0;
      scheduleScan(30);
    });

    // Respond to live stat queries and manual scan commands from popup
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (!message || !message.type) return false;
        if (message.type === 'OUTLIER_QUERY_STATS') {
          sendResponse({ stats: state.stats });
          return false;
        }
        if (message.type === 'OUTLIER_TRIGGER_SCAN') {
          triggerLoadMore();
          sendResponse({ ok: true });
          return false;
        }
        return false;
      });
    }
  }

  async function init() {
    await hydrateState();
    setupObservers();
    scheduleScan(180);
  }

  init();
})();
