/**
 * Outlier — YouTube Content Script (Active-Page Scoped, Manual-Scan Architecture).
 * - Never auto-scans on page load or auto-scrolls in the background.
 * - Scopes all queries to the active visible YouTube SPA page (ignoring hidden cached pages).
 * - Cleans up stale HUDs/overlays on reload so controls always stay live.
 * - Dynamically waits for YouTube to fetch & render new cards on "Load & scan more".
 * - Returns ranked matched viral videos to the popup Matches leaderboard.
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

  const DURATION_LINE_RE = /^\d{1,2}:\d{2}(?::\d{2})?$/;

  const state = {
    settings: Defaults.DEFAULT_SETTINGS,
    vault: [],
    vaultIdSet: new Set(),
    mutedChannels: [],
    mutedKeySet: new Set(),
    customPresets: [],
    hasScanned: false,
    isBusy: false,
    busyLabel: '',
    hudMinimized: false,
    matches: [],
    stats: {
      matched: 0,
      hidden: 0,
      total: 0,
      unparsed: 0,
      enabled: true,
      hasScanned: false,
      pageType: 'feed',
      topReasons: [],
    },
    toastTimer: null,
  };

  let hudRoot = null;
  let hudToastEl = null;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function cleanText(str) {
    return String(str || '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
  }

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
    if (path.startsWith('/shorts/')) return 'shorts-player';
    if (path.startsWith('/watch')) return 'watch';
    if (path.startsWith('/results')) return 'search';
    return 'feed';
  }

  function isFilterablePage(pageType) {
    return pageType === 'feed' || pageType === 'search' || pageType === 'watch';
  }

  /**
   * Return the active visible YouTube SPA page container so we never scan or scroll
   * hidden cached <ytd-browse hidden> or <ytd-search hidden> elements.
   */
  function getActivePageRoot(pageType) {
    if (pageType === 'watch') {
      return (
        document.querySelector('ytd-watch-flexy:not([hidden]) #secondary') ||
        document.querySelector('ytd-watch-flexy:not([hidden])') ||
        document.body
      );
    }
    if (pageType === 'search') {
      return document.querySelector('ytd-search:not([hidden])') || document.body;
    }
    const visibleBrowses = Array.from(document.querySelectorAll('ytd-browse')).filter(
      (el) => !el.hasAttribute('hidden') && el.style.display !== 'none'
    );
    if (visibleBrowses.length > 0) {
      return visibleBrowses[visibleBrowses.length - 1];
    }
    return document.querySelector('ytd-page-manager') || document.body;
  }

  function isInsideHiddenSpaPage(el) {
    return Boolean(
      el.closest('ytd-browse[hidden], ytd-search[hidden], ytd-watch-flexy[hidden], ytd-page-manager > [hidden]')
    );
  }

  function getActiveCards(pageType) {
    const root = getActivePageRoot(pageType);
    return Array.from(root.querySelectorAll(CARD_SELECTORS)).filter(
      (card) => !isInsideHiddenSpaPage(card)
    );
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
   * 4-layer YouTube card metadata extractor compatible with Polymer & ViewModel cards.
   */
  function extractCardMetadata(card) {
    const tag = card.tagName.toLowerCase();

    if (
      card.querySelector(
        'ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ad-badge-view-model, feed-ad-metadata-view-model'
      )
    ) {
      return { isAd: true };
    }

    const isPlaylist = Boolean(
      card.querySelector('ytd-radio-renderer, ytd-playlist-renderer, yt-collections-stack') ||
        card.querySelector('a[href*="/playlist?list="], a[href*="&list=RD"]')
    );

    const linkEl =
      card.querySelector('a#video-title-link') ||
      card.querySelector('a#video-title') ||
      card.querySelector('a[class*="lockup-metadata"][href*="/watch"]') ||
      card.querySelector('a[class*="lockup"][href*="/watch"]') ||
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
        card.querySelector(
          '[overlay-style="SHORTS"], ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2'
        )
    );

    const titleEl =
      card.querySelector('#video-title') ||
      card.querySelector('h3 a') ||
      card.querySelector('[class*="lockup-metadata"][class*="title"]') ||
      card.querySelector('h3') ||
      linkEl;
    const title = titleEl ? cleanText(titleEl.getAttribute('title') || titleEl.textContent) : '';

    const channelLink =
      card.querySelector('ytd-channel-name a') ||
      card.querySelector('#channel-name a') ||
      card.querySelector('a[href^="/@"]') ||
      card.querySelector('a[href^="/channel/"]') ||
      card.querySelector('a[href^="/c/"]') ||
      card.querySelector('a[href^="/user/"]');

    const channelHref = channelLink ? channelLink.getAttribute('href') || '' : '';
    const channelHandle = extractChannelHandle(channelHref);
    const channelUrl = channelHref
      ? channelHref.startsWith('http')
        ? channelHref
        : `https://www.youtube.com${channelHref}`
      : '';

    let channelName = '';
    const explicitChannelText =
      card.querySelector('ytd-channel-name #text') ||
      card.querySelector('#channel-name #text') ||
      card.querySelector('ytd-channel-name a') ||
      card.querySelector('yt-content-metadata-view-model a[href^="/@"]') ||
      card.querySelector('yt-content-metadata-view-model a[href^="/channel/"]');
    if (explicitChannelText) {
      channelName = cleanText(explicitChannelText.textContent);
    }

    let views = null;
    let ageHours = null;
    let ageText = '';
    let durationSec = null;
    let isLive = Boolean(
      card.querySelector(
        '[overlay-style="LIVE"], .badge-style-type-live-now-alternate, [class*="thumbnail-live"], [class*="badge-shape--live"]'
      )
    );
    let isUpcoming = Boolean(card.querySelector('[overlay-style="UPCOMING"]'));

    const applyExtracted = (txt) => {
      if (!txt || txt.length > 140 || txt === title) return;
      const lower = txt.toLowerCase();
      if (lower === 'live') {
        isLive = true;
        return;
      }
      if (durationSec === null && DURATION_LINE_RE.test(txt)) {
        durationSec = Parser.parseDurationSeconds(txt);
        return;
      }
      const metrics = Parser.extractMetricsFromText(txt);
      if (metrics.isLive) isLive = true;
      if (metrics.isUpcoming) isUpcoming = true;
      if (views === null && metrics.views !== null) views = metrics.views;
      if (ageHours === null && metrics.ageHours !== null) {
        ageHours = metrics.ageHours;
        ageText = metrics.ageText;
      }
    };

    // Layers 1 & 2: Polymer + ViewModel metadata containers
    const targetedNodes = card.querySelectorAll(
      '#metadata-line, #metadata-line span, ' +
        'yt-content-metadata-view-model, yt-content-metadata-view-model span, ' +
        'yt-lockup-metadata-view-model span, ' +
        '[class*="metadata-row"], [class*="metadata-row"] span, ' +
        '[class*="MetadataRow"], [class*="MetadataRow"] span, ' +
        'ytd-thumbnail-overlay-time-status-renderer, ' +
        'yt-thumbnail-badge-view-model, ' +
        'badge-shape'
    );

    for (const node of targetedNodes) {
      if (node.closest('.outlier-velocity-badge, .outlier-card-actions')) continue;
      const txt = cleanText(node.textContent);
      applyExtracted(txt);

      if (
        !channelName &&
        txt &&
        txt !== title &&
        txt.length < 60 &&
        node.children.length === 0 &&
        !DURATION_LINE_RE.test(txt) &&
        !/views?|ago|watching|streamed|premiered|•|·/i.test(txt) &&
        node.closest('yt-content-metadata-view-model, [class*="metadata-row"], [class*="MetadataRow"]')
      ) {
        channelName = txt;
      }
    }

    // Layer 3: Class-agnostic leaf element scan
    if (views === null || ageHours === null || durationSec === null) {
      const leafNodes = card.querySelectorAll('span, yt-formatted-string, div');
      for (const node of leafNodes) {
        if (node.children.length > 0) continue;
        if (node.closest('.outlier-velocity-badge, .outlier-card-actions')) continue;
        if (titleEl && (node === titleEl || titleEl.contains(node))) continue;
        applyExtracted(cleanText(node.textContent));
        if (views !== null && ageHours !== null && durationSec !== null) break;
      }
    }

    // Layer 4: aria-label accessibility string fallback
    if (views === null || ageHours === null || durationSec === null) {
      const labeledEls = card.querySelectorAll('[aria-label]');
      for (const el of labeledEls) {
        if (el.closest('.outlier-velocity-badge, .outlier-card-actions')) continue;
        const label = cleanText(el.getAttribute('aria-label'));
        if (!label || label.length < 10) continue;
        applyExtracted(label);
        if (durationSec === null) {
          const spoken = Parser.parseDurationSeconds(label);
          if (spoken !== null) durationSec = spoken;
        }
        if (views !== null && ageHours !== null && durationSec !== null) break;
      }
    }

    if (!channelName && channelHandle) {
      channelName = channelHandle;
    }

    const progressEl = card.querySelector(
      'ytd-thumbnail-overlay-resume-playback-renderer #progress, ' +
        '.ytThumbnailOverlayProgressBarHostWatchedProgressBarSegment, ' +
        '[class*="WatchedProgressBarSegment"]'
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
      card.querySelector('a[class*="content-image"]') ||
      card.querySelector('[class*="ThumbnailContainer"]') ||
      card.querySelector('#thumbnail')
    );
  }

  function clearCardOverlays(card) {
    card.removeAttribute('data-outlier-tier');
    card.style.order = '';
    card.querySelectorAll('.outlier-velocity-badge, .outlier-card-actions').forEach((el) => el.remove());
  }

  function removeEmptyBanner() {
    document.querySelectorAll('#outlier-empty-banner').forEach((el) => el.remove());
  }

  function renderEmptyBanner(pageType, total, topReasons) {
    removeEmptyBanner();
    const root = getActivePageRoot(pageType);
    const host =
      root.querySelector('ytd-rich-grid-renderer #contents') ||
      root.querySelector('ytd-section-list-renderer #contents') ||
      root.querySelector('#primary-inner') ||
      root;
    if (!host) return;

    const banner = document.createElement('div');
    banner.id = 'outlier-empty-banner';

    const reasonText =
      topReasons.length > 0
        ? `Most filtered by: ${topReasons
            .slice(0, 3)
            .map(([reason, count]) => `${count} ${Parser.formatReasonLabel(reason)}`)
            .join(' · ')}.`
        : 'All scanned videos were outside your current filter thresholds.';

    banner.innerHTML = `
      <div class="outlier-empty-top">
        <span class="outlier-empty-dot"></span>
        <h3 class="outlier-empty-title">0 of ${total} videos matched your filters</h3>
      </div>
      <p class="outlier-empty-desc">${escapeHtml(reasonText)} Load another batch of videos, switch to Dim mode, or relax filters to the Discovery preset.</p>
      <div class="outlier-empty-actions">
        <button type="button" class="outlier-empty-btn outlier-empty-btn--primary" data-empty-action="load-more">+ Load &amp; scan more</button>
        <button type="button" class="outlier-empty-btn" data-empty-action="dim">Switch to Dim mode</button>
        <button type="button" class="outlier-empty-btn" data-empty-action="discovery">Use Discovery preset</button>
        <button type="button" class="outlier-empty-btn" data-empty-action="reset">Restore feed</button>
      </div>
    `;

    banner.querySelectorAll('button[data-empty-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.dataset.emptyAction;
        if (act === 'load-more') {
          await loadMoreAndScan();
        } else if (act === 'dim') {
          state.settings = await Storage.saveSettings({ displayMode: 'dim' });
          runScan();
        } else if (act === 'discovery') {
          const next = Defaults.applyPresetToSettings(state.settings, 'discovery', state.customPresets);
          state.settings = await Storage.saveSettings(next);
          runScan();
        } else if (act === 'reset') {
          resetFeedView();
        }
      });
    });

    host.prepend(banner);
  }

  function renderCardOverlays(card, meta, evalResult) {
    const thumbHost = findThumbnailHost(card);
    if (!thumbHost || !meta.videoId) return;

    card.classList.add('outlier-card-host');
    card.dataset.outlierTier = evalResult.viralTier || 'normal';
    thumbHost.classList.add('outlier-thumb-host');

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

    card._outlierMeta = meta;
    card._outlierEval = evalResult;

    actions.dataset.saved = isSaved ? 'true' : 'false';
    const saveBtn = actions.querySelector('.outlier-action-btn--save');
    if (saveBtn) {
      saveBtn.dataset.saved = isSaved ? 'true' : 'false';
      saveBtn.title = isSaved
        ? 'Saved in Outlier Vault (click to remove)'
        : 'Save channel & video to Outlier Vault';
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
    if (state.hasScanned) runScan();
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
        if (state.hasScanned) runScan();
      },
    });
    if (state.hasScanned) runScan();
  }

  function resetFeedView() {
    state.hasScanned = false;
    state.matches = [];
    removeEmptyBanner();

    document.querySelectorAll('.outlier-hidden, .outlier-dimmed, .outlier-card-host').forEach((el) => {
      el.classList.remove('outlier-hidden', 'outlier-dimmed', 'outlier-card-host');
      el.removeAttribute('data-outlier-tier');
      el.style.order = '';
    });
    document.querySelectorAll('.outlier-velocity-badge, .outlier-card-actions').forEach((el) => {
      el.remove();
    });

    state.stats = {
      matched: 0,
      hidden: 0,
      total: 0,
      unparsed: 0,
      enabled: state.settings.enabled,
      hasScanned: false,
      pageType: getPageType(),
      topReasons: [],
    };

    renderHud();
    reportStatsToBackground();
  }

  function applyShelfVisibility(pageType) {
    const root = getActivePageRoot(pageType);
    const canFilter = state.hasScanned && state.settings.enabled && isFilterablePage(pageType);

    root.querySelectorAll(AD_AND_PROMO_SELECTORS).forEach((node) => {
      if (isInsideHiddenSpaPage(node)) return;
      node.classList.toggle('outlier-hidden', canFilter && state.settings.hideAdsAndMixes);
    });

    root.querySelectorAll(SHORTS_SHELF_SELECTORS).forEach((shelf) => {
      if (isInsideHiddenSpaPage(shelf)) return;
      const shouldHide = canFilter && state.settings.hideShorts && !state.settings.onlyShorts;
      shelf.classList.toggle('outlier-hidden', shouldHide);
    });
  }

  function runScan() {
    const pageType = getPageType();
    state.hasScanned = true;
    const canFilter = state.settings.enabled && isFilterablePage(pageType);
    const shouldSort =
      canFilter &&
      state.settings.sortByVelocity &&
      state.settings.displayMode === 'hide' &&
      pageType !== 'watch';

    applyShelfVisibility(pageType);

    const cards = getActiveCards(pageType);
    let matched = 0;
    let hidden = 0;
    let total = 0;
    let unparsed = 0;
    const reasonCounts = new Map();
    const matchedList = [];
    const seenIds = new Set();

    for (const card of cards) {
      if (
        card.tagName.toLowerCase().includes('shorts') &&
        card.closest('ytd-rich-item-renderer')
      ) {
        continue;
      }

      if (card.closest('.outlier-hidden') && !card.classList.contains('outlier-hidden')) {
        continue;
      }

      const meta = extractCardMetadata(card);

      if (meta.isAd) {
        card.classList.toggle('outlier-hidden', canFilter && state.settings.hideAdsAndMixes);
        card.classList.remove('outlier-dimmed');
        card.style.order = '';
        continue;
      }

      if (!meta.videoId && !meta.title) {
        continue;
      }

      total += 1;
      if (meta.views === null && meta.ageHours === null) {
        unparsed += 1;
      }

      const evalResult = Parser.evaluateVideo(meta, state.settings, state.mutedKeySet);

      if (!canFilter || evalResult.matches) {
        matched += 1;
        card.classList.remove('outlier-hidden', 'outlier-dimmed');
        renderCardOverlays(card, meta, evalResult);

        if (shouldSort) {
          const score = evalResult.velocity !== null ? Math.min(evalResult.velocity, 9999999) : -1;
          card.style.order = score >= 0 ? String(10000000 - score) : '10000001';
        } else {
          card.style.order = '';
        }

        if (meta.videoId && !seenIds.has(meta.videoId)) {
          seenIds.add(meta.videoId);
          matchedList.push({
            videoId: meta.videoId,
            videoUrl: meta.videoUrl,
            title: meta.title,
            channelName: meta.channelName,
            channelHandle: meta.channelHandle,
            channelUrl: meta.channelUrl,
            views: meta.views,
            ageHours: meta.ageHours,
            ageText: meta.ageText,
            durationSec: meta.durationSec,
            velocity: evalResult.velocity,
            viralTier: evalResult.viralTier,
            thumbnailUrl: meta.thumbnailUrl,
            isSaved: state.vaultIdSet.has(meta.videoId),
          });
        }
      } else {
        hidden += 1;
        card.style.order = '';
        if (evalResult.reason) {
          reasonCounts.set(evalResult.reason, (reasonCounts.get(evalResult.reason) || 0) + 1);
        }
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

    // Sort matches leaderboard: highest viral velocity first, then highest views
    matchedList.sort((a, b) => {
      const av = a.velocity ?? -1;
      const bv = b.velocity ?? -1;
      if (bv !== av) return bv - av;
      return (b.views ?? -1) - (a.views ?? -1);
    });
    state.matches = matchedList.slice(0, 60);

    const topReasons = Array.from(reasonCounts.entries()).sort((a, b) => b[1] - a[1]);

    if (canFilter && state.settings.displayMode === 'hide' && total > 0 && matched === 0) {
      renderEmptyBanner(pageType, total, topReasons);
    } else {
      removeEmptyBanner();
    }

    state.stats = {
      matched,
      hidden,
      total,
      unparsed,
      enabled: state.settings.enabled,
      hasScanned: true,
      pageType,
      topReasons,
    };

    renderHud();
    reportStatsToBackground();
    return { stats: state.stats, matches: state.matches };
  }

  /**
   * Perform an explicit visual rescan with crisp feedback so the user sees it execute.
   */
  async function performVisualRescan() {
    if (state.isBusy) return { stats: state.stats, matches: state.matches };
    state.isBusy = true;
    state.busyLabel = 'Scanning…';
    renderHud();

    await new Promise((r) => setTimeout(r, 180));
    const result = runScan();
    state.isBusy = false;
    state.busyLabel = '';
    renderHud();

    showToast(`Scanned ${result.stats.total} videos · ${result.stats.matched} viral matches`);
    return result;
  }

  /**
   * Manually triggers YouTube's active-page continuation loader, waits dynamically
   * until YouTube actually renders new cards (up to 3.4s), then runs a fresh scan.
   */
  async function loadMoreAndScan() {
    if (state.isBusy) return { stats: state.stats, matches: state.matches, added: 0 };

    const pageType = getPageType();
    const activeRoot = getActivePageRoot(pageType);
    const prevCount = getActiveCards(pageType).length;
    const prevY = window.scrollY;

    state.isBusy = true;
    state.busyLabel = 'Loading batch…';
    renderHud();

    const continuations = Array.from(
      activeRoot.querySelectorAll('ytd-continuation-item-renderer')
    ).filter((el) => !isInsideHiddenSpaPage(el));
    const target = continuations[continuations.length - 1] || null;

    if (target) {
      target.scrollIntoView({ behavior: 'auto', block: 'center' });
    } else {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' });
    }

    // Dynamically wait for YouTube to fetch & append new video cards
    const startedAt = Date.now();
    let newCount = prevCount;
    while (Date.now() - startedAt < 3400) {
      await new Promise((r) => setTimeout(r, 220));
      newCount = getActiveCards(pageType).length;
      if (newCount > prevCount) {
        // Give Polymer a brief moment to hydrate metadata on newly inserted cards
        await new Promise((r) => setTimeout(r, 320));
        break;
      }
      // Nudge scroll once mid-wait in case IntersectionObserver needed a scroll event
      if (Date.now() - startedAt > 1100 && Date.now() - startedAt < 1400) {
        window.scrollBy({ top: 300, behavior: 'auto' });
      }
    }

    // Restore clean reading position
    window.scrollTo({ top: Math.min(prevY, document.documentElement.scrollHeight), behavior: 'auto' });

    const result = runScan();
    const added = Math.max(0, getActiveCards(pageType).length - prevCount);
    state.isBusy = false;
    state.busyLabel = '';
    renderHud();

    showToast(
      added > 0
        ? `Loaded +${added} new videos · ${result.stats.matched} viral matches`
        : `No more videos loaded yet · ${result.stats.matched} viral matches`
    );

    return { ...result, added };
  }

  function reportStatsToBackground() {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) return;
    try {
      chrome.runtime.sendMessage({
        type: 'OUTLIER_FEED_STATS',
        stats: state.stats,
      });
    } catch (_) {
      // Ignore transient extension context invalidation
    }
  }

  function ensureHud() {
    if (hudRoot && document.body.contains(hudRoot)) return hudRoot;
    document.querySelectorAll('#outlier-hud').forEach((el) => el.remove());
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
    }, 3800);
  }

  function buildPresetOptionsHtml() {
    const builtins = Object.values(Defaults.BUILTIN_PRESETS);
    const all = [...builtins, ...state.customPresets];
    const active = state.settings.activePreset;
    const options = all.map(
      (p) =>
        `<option value="${escapeHtml(p.id)}"${p.id === active ? ' selected' : ''}>${escapeHtml(
          p.name
        )}</option>`
    );
    if (!all.some((p) => p.id === active)) {
      options.push('<option value="custom" selected>Custom</option>');
    }
    return options.join('');
  }

  function renderHud() {
    const pageType = getPageType();
    const shouldShow = state.settings.showFloatingHud && pageType !== 'shorts-player';

    if (!shouldShow) {
      if (hudRoot) hudRoot.classList.add('outlier-hud--hidden');
      return;
    }

    const root = ensureHud();
    root.classList.remove('outlier-hud--hidden');
    root.dataset.scanned = state.hasScanned && state.settings.enabled ? 'true' : 'false';
    root.dataset.busy = state.isBusy ? 'true' : 'false';

    const bar = root.querySelector('.outlier-hud-bar');
    if (!bar) return;

    if (state.hudMinimized) {
      bar.innerHTML = `
        <span class="outlier-hud-brand">
          <span class="outlier-hud-signal"></span>
          <span>${state.hasScanned ? `${state.stats.matched} viral` : 'Outlier'}</span>
        </span>
        <button type="button" class="outlier-hud-btn outlier-hud-btn--icon" data-action="expand">Expand</button>
      `;
    } else if (state.isBusy) {
      bar.innerHTML = `
        <span class="outlier-hud-brand">
          <span class="outlier-hud-signal"></span>
          <span>${escapeHtml(state.busyLabel || 'Scanning…')}</span>
        </span>
      `;
    } else if (!state.hasScanned) {
      bar.innerHTML = `
        <span class="outlier-hud-brand">
          <span class="outlier-hud-signal"></span>
          <span>Outlier</span>
        </span>
        <select class="outlier-hud-select" data-action="preset" title="Choose discovery preset">
          ${buildPresetOptionsHtml()}
        </select>
        <button type="button" class="outlier-hud-btn outlier-hud-btn--primary" data-action="scan">
          Scan feed
        </button>
        <button type="button" class="outlier-hud-btn outlier-hud-btn--icon" data-action="minimize" title="Minimize">–</button>
      `;
    } else if (pageType === 'channel') {
      bar.innerHTML = `
        <span class="outlier-hud-brand">
          <span class="outlier-hud-signal"></span>
          <span>Outlier</span>
        </span>
        <span class="outlier-hud-divider"></span>
        <span class="outlier-hud-stats">Channel view · <strong>${state.stats.total}</strong> scored</span>
        <button type="button" class="outlier-hud-btn" data-action="scan">Rescan</button>
        <button type="button" class="outlier-hud-btn" data-action="reset">Clear</button>
        <button type="button" class="outlier-hud-btn outlier-hud-btn--icon" data-action="minimize" title="Minimize">–</button>
      `;
    } else {
      const dimLabel = state.settings.displayMode === 'dim' ? 'dimmed' : 'hidden';
      bar.innerHTML = `
        <span class="outlier-hud-brand">
          <span class="outlier-hud-signal"></span>
          <span>Outlier</span>
        </span>
        <select class="outlier-hud-select" data-action="preset" title="Switch discovery preset">
          ${buildPresetOptionsHtml()}
        </select>
        <span class="outlier-hud-divider"></span>
        <span class="outlier-hud-stats">
          <span class="outlier-hud-pill">${state.stats.matched} viral</span>
          <span>${state.stats.hidden} ${dimLabel}</span>
        </span>
        <button type="button" class="outlier-hud-btn outlier-hud-btn--primary" data-action="load-more" title="Fetch next YouTube batch and scan">
          + Load more
        </button>
        <button type="button" class="outlier-hud-btn" data-action="scan" title="Rescan currently visible cards">
          Rescan
        </button>
        <button type="button" class="outlier-hud-btn" data-action="toggle-mode" title="Switch Hide vs Dim">
          ${state.settings.displayMode === 'dim' ? 'Hide' : 'Dim'}
        </button>
        <button type="button" class="outlier-hud-btn" data-action="reset" title="Restore unfiltered feed">
          Clear
        </button>
        <button type="button" class="outlier-hud-btn outlier-hud-btn--icon" data-action="minimize" title="Minimize">–</button>
      `;
    }

    const selectEl = bar.querySelector('select[data-action="preset"]');
    if (selectEl) {
      selectEl.addEventListener('change', async () => {
        const nextId = selectEl.value;
        if (nextId === 'custom') return;
        const next = Defaults.applyPresetToSettings(state.settings, nextId, state.customPresets);
        state.settings = await Storage.saveSettings(next);
        if (state.hasScanned) {
          await performVisualRescan();
        } else {
          renderHud();
        }
      });
    }

    bar.querySelectorAll('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.dataset.action;
        if (act === 'scan') {
          if (!state.settings.enabled) {
            state.settings = await Storage.saveSettings({ enabled: true });
          }
          await performVisualRescan();
        } else if (act === 'load-more') {
          if (!state.settings.enabled) {
            state.settings = await Storage.saveSettings({ enabled: true });
          }
          await loadMoreAndScan();
        } else if (act === 'toggle-mode') {
          const nextMode = state.settings.displayMode === 'dim' ? 'hide' : 'dim';
          state.settings = await Storage.saveSettings({ displayMode: nextMode });
          runScan();
        } else if (act === 'reset') {
          resetFeedView();
          showToast('Feed restored');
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

  function setupListeners() {
    window.addEventListener('yt-navigate-finish', () => {
      resetFeedView();
    });

    Storage.subscribe(async () => {
      await hydrateState();
      if (!state.settings.enabled) {
        if (state.hasScanned) resetFeedView();
        else renderHud();
        return;
      }
      if (state.hasScanned) {
        runScan();
      } else {
        renderHud();
      }
    });

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (!message || !message.type) return false;

        if (message.type === 'OUTLIER_PING') {
          sendResponse({ ok: true });
          return false;
        }

        if (message.type === 'OUTLIER_QUERY_STATS') {
          sendResponse({ stats: state.stats, matches: state.matches });
          return false;
        }

        if (message.type === 'OUTLIER_TRIGGER_SCAN') {
          (async () => {
            if (!state.settings.enabled) {
              state.settings = await Storage.saveSettings({ enabled: true });
            }
            const res = await performVisualRescan();
            sendResponse({ ok: true, stats: res.stats, matches: res.matches });
          })();
          return true;
        }

        if (message.type === 'OUTLIER_TRIGGER_SCAN_MORE') {
          (async () => {
            if (!state.settings.enabled) {
              state.settings = await Storage.saveSettings({ enabled: true });
            }
            const res = await loadMoreAndScan();
            sendResponse({ ok: true, stats: res.stats, matches: res.matches, added: res.added });
          })();
          return true;
        }

        if (message.type === 'OUTLIER_RESET_VIEW') {
          resetFeedView();
          sendResponse({ ok: true, stats: state.stats, matches: [] });
          return false;
        }

        return false;
      });
    }
  }

  async function init() {
    // Clean up any orphaned DOM nodes left behind by an earlier extension reload
    document.querySelectorAll('#outlier-hud, #outlier-empty-banner').forEach((el) => el.remove());
    await hydrateState();
    setupListeners();
    renderHud();
  }

  init();
})();
