/**
 * Outlier — YouTube Content Script (Manual-Scan Architecture).
 * Never scans or auto-scrolls on page load; filters only when the user explicitly clicks Scan.
 * Uses a 4-layer class-agnostic DOM extractor compatible with both classic ytd-* and modern yt-lockup-view-model cards.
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

  const VIEW_LINE_RE = /^(?:[\d.,\s]+\s*[kmb]?\s+(?:views?|watching)|no\s+views?)$/i;
  const AGE_LINE_RE =
    /^(?:(?:streamed|premiered)\s+)?(?:\d+(?:\.\d+)?\s+(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|mo|years?|yrs?)\s+ago|just\s+now|moments\s+ago)$/i;
  const DURATION_LINE_RE = /^\d{1,2}:\d{2}(?::\d{2})?$/;

  const state = {
    settings: Defaults.DEFAULT_SETTINGS,
    vault: [],
    vaultIdSet: new Set(),
    mutedChannels: [],
    mutedKeySet: new Set(),
    customPresets: [],
    hasScanned: false,
    isLoadingBatch: false,
    hudMinimized: false,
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

  function cleanText(str) {
    return String(str || '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
  }

  /**
   * 4-layer YouTube card metadata extractor:
   * 1) Classic Polymer selectors (ytd-rich-grid-media, ytd-video-renderer)
   * 2) Modern ViewModel selectors (yt-lockup-view-model, both -wiz and non-wiz classes)
   * 3) Class-agnostic leaf text scanner for views, age, and duration
   * 4) aria-label accessibility string fallback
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

    // Channel link & name (handles avatar-only channel links in modern yt-lockup-view-model)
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

    // Collect metadata candidates from known containers first, then leaf spans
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

    const inspectFragment = (txt) => {
      if (!txt || txt.length > 90) return;
      if (txt === title) return;
      const lower = txt.toLowerCase();

      if (lower === 'live') {
        isLive = true;
        return;
      }
      if (lower === 'upcoming' || lower.includes('scheduled') || lower.includes('premieres')) {
        isUpcoming = true;
        return;
      }

      if (durationSec === null && DURATION_LINE_RE.test(txt)) {
        durationSec = Parser.parseDurationSeconds(txt);
        return;
      }

      if (lower.includes('watching')) {
        isLive = true;
        if (views === null) views = Parser.parseViewCount(txt);
        return;
      }

      if (views === null && VIEW_LINE_RE.test(txt)) {
        views = Parser.parseViewCount(txt);
        return;
      }

      if (ageHours === null && AGE_LINE_RE.test(txt)) {
        const parsedAge = Parser.parseAgeHours(txt);
        if (parsedAge !== null) {
          ageHours = parsedAge;
          ageText = txt;
        }
        return;
      }

      // Some modern cards combine "142K views • 3 hours ago" inside one string
      if (txt.includes('•') || txt.includes('·')) {
        const parts = txt.split(/[•·]/).map(cleanText).filter(Boolean);
        for (const p of parts) {
          if (views === null && VIEW_LINE_RE.test(p)) {
            views = Parser.parseViewCount(p);
          } else if (ageHours === null && AGE_LINE_RE.test(p)) {
            const parsedAge = Parser.parseAgeHours(p);
            if (parsedAge !== null) {
              ageHours = parsedAge;
              ageText = p;
            }
          }
        }
      }
    };

    // Layers 1 & 2: Targeted metadata & badge nodes
    const targetedNodes = card.querySelectorAll(
      '#metadata-line span, ' +
        'yt-content-metadata-view-model span, ' +
        'yt-lockup-metadata-view-model span, ' +
        '[class*="metadata-row"] span, ' +
        '[class*="MetadataRow"] span, ' +
        'ytd-thumbnail-overlay-time-status-renderer, ' +
        'yt-thumbnail-badge-view-model, ' +
        'badge-shape'
    );

    for (const node of targetedNodes) {
      if (node.closest('.outlier-velocity-badge, .outlier-card-actions')) continue;
      const txt = cleanText(node.textContent);
      inspectFragment(txt);
      // Capture channel name from first metadata row if still blank
      if (
        !channelName &&
        txt &&
        txt !== title &&
        txt.length < 60 &&
        !VIEW_LINE_RE.test(txt) &&
        !AGE_LINE_RE.test(txt) &&
        !DURATION_LINE_RE.test(txt) &&
        !txt.includes('•') &&
        !txt.includes('views') &&
        node.closest('yt-content-metadata-view-model, [class*="metadata-row"]')
      ) {
        channelName = txt;
      }
    }

    // Layer 3: Class-agnostic leaf element scan if anything is still missing
    if (views === null || ageHours === null || durationSec === null) {
      const leafNodes = card.querySelectorAll('span, yt-formatted-string, div');
      for (const node of leafNodes) {
        if (node.children.length > 0) continue;
        if (node.closest('.outlier-velocity-badge, .outlier-card-actions')) continue;
        if (titleEl && (node === titleEl || titleEl.contains(node))) continue;
        inspectFragment(cleanText(node.textContent));
        if (views !== null && ageHours !== null && durationSec !== null) break;
      }
    }

    // Layer 4: aria-label accessibility string fallback across links/headings
    if (views === null || ageHours === null || durationSec === null) {
      const labeledEls = card.querySelectorAll('[aria-label]');
      for (const el of labeledEls) {
        if (el.closest('.outlier-velocity-badge, .outlier-card-actions')) continue;
        const label = cleanText(el.getAttribute('aria-label'));
        if (!label || label.length < 10) continue;

        if (views === null) {
          const vm = label.match(/([\d.,]+\s*[KMB]?\s+views?|No views)/i);
          if (vm) views = Parser.parseViewCount(vm[1]);
        }
        if (ageHours === null) {
          const am = label.match(
            /((?:Streamed\s+|Premiered\s+)?\d+\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+ago)/i
          );
          if (am) {
            ageHours = Parser.parseAgeHours(am[1]);
            ageText = am[1];
          }
        }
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
    card.querySelectorAll('.outlier-velocity-badge, .outlier-card-actions').forEach((el) => el.remove());
  }

  function removeEmptyBanner() {
    const existing = document.getElementById('outlier-empty-banner');
    if (existing) existing.remove();
  }

  function renderEmptyBanner(total, topReasons) {
    removeEmptyBanner();
    const host =
      document.querySelector('ytd-rich-grid-renderer #contents') ||
      document.querySelector('ytd-section-list-renderer #contents') ||
      document.querySelector('#primary-inner');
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
      <p class="outlier-empty-desc">${escapeHtml(reasonText)} Try loading more videos from your feed, switching to Dim mode, or using the balanced Discovery preset.</p>
      <div class="outlier-empty-actions">
        <button type="button" class="outlier-empty-btn outlier-empty-btn--primary" data-empty-action="scan-more">Scan more videos</button>
        <button type="button" class="outlier-empty-btn" data-empty-action="dim">Switch to Dim mode</button>
        <button type="button" class="outlier-empty-btn" data-empty-action="discovery">Use Discovery preset</button>
        <button type="button" class="outlier-empty-btn" data-empty-action="reset">Reset view</button>
      </div>
    `;

    banner.querySelectorAll('button[data-empty-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.dataset.emptyAction;
        if (act === 'scan-more') {
          loadMoreAndScan();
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

  /**
   * Restore the YouTube feed completely to its untouched native state.
   */
  function resetFeedView() {
    state.hasScanned = false;
    removeEmptyBanner();

    document.querySelectorAll('.outlier-hidden, .outlier-dimmed').forEach((el) => {
      el.classList.remove('outlier-hidden', 'outlier-dimmed');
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
    const canFilter = state.hasScanned && state.settings.enabled && isFilterablePage(pageType);

    document.querySelectorAll(AD_AND_PROMO_SELECTORS).forEach((node) => {
      node.classList.toggle('outlier-hidden', canFilter && state.settings.hideAdsAndMixes);
    });

    document.querySelectorAll(SHORTS_SHELF_SELECTORS).forEach((shelf) => {
      const shouldHide = canFilter && state.settings.hideShorts && !state.settings.onlyShorts;
      shelf.classList.toggle('outlier-hidden', shouldHide);
    });
  }

  /**
   * Explicit manual scan of all currently loaded video cards on the page.
   * Never runs automatically on page load or scrolls the page on its own.
   */
  function runScan() {
    const pageType = getPageType();
    state.hasScanned = true;
    const canFilter = state.settings.enabled && isFilterablePage(pageType);

    applyShelfVisibility(pageType);

    const cards = document.querySelectorAll(CARD_SELECTORS);
    let matched = 0;
    let hidden = 0;
    let total = 0;
    let unparsed = 0;
    const reasonCounts = new Map();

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
      } else {
        hidden += 1;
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

    const topReasons = Array.from(reasonCounts.entries()).sort((a, b) => b[1] - a[1]);

    if (canFilter && state.settings.displayMode === 'hide' && total > 0 && matched === 0) {
      renderEmptyBanner(total, topReasons);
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
    return state.stats;
  }

  /**
   * Manually loads one more batch of YouTube cards and rescans once settled.
   * Only ever called when the user explicitly clicks "Scan more".
   */
  function loadMoreAndScan() {
    if (state.isLoadingBatch) return;
    state.isLoadingBatch = true;
    renderHud();

    const prevCount = document.querySelectorAll(CARD_SELECTORS).length;
    const continuation = document.querySelector('ytd-continuation-item-renderer');
    const prevY = window.scrollY;

    if (continuation) {
      continuation.scrollIntoView({ behavior: 'instant', block: 'center' });
      setTimeout(() => {
        window.scrollTo({ top: prevY, behavior: 'instant' });
      }, 220);
    } else {
      window.scrollBy({ top: 1000, behavior: 'smooth' });
    }

    setTimeout(() => {
      state.isLoadingBatch = false;
      const stats = runScan();
      const added = Math.max(0, document.querySelectorAll(CARD_SELECTORS).length - prevCount);
      showToast(
        added > 0
          ? `Scanned +${added} new videos · ${stats.matched} matched`
          : `Rescanned feed · ${stats.matched} matched`
      );
    }, 950);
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

    const bar = root.querySelector('.outlier-hud-bar');
    if (!bar) return;

    if (state.hudMinimized) {
      bar.innerHTML = `
        <span class="outlier-hud-brand">
          <span class="outlier-hud-signal"></span>
          <span>${state.hasScanned ? `${state.stats.matched} viral` : 'Outlier'}</span>
        </span>
        <button type="button" class="outlier-hud-btn outlier-hud-btn--icon" data-action="expand" title="Expand Outlier bar">Expand</button>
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
      const dimLabel = state.settings.displayMode === 'dim' ? 'Dimmed' : 'Hidden';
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
          <span>${state.stats.hidden} ${dimLabel.toLowerCase()}</span>
        </span>
        <button type="button" class="outlier-hud-btn outlier-hud-btn--primary" data-action="scan-more" ${
          state.isLoadingBatch ? 'disabled' : ''
        }>
          ${state.isLoadingBatch ? 'Loading…' : 'Scan more'}
        </button>
        <button type="button" class="outlier-hud-btn" data-action="toggle-mode" title="Toggle Hide vs Dim mode">
          ${state.settings.displayMode === 'dim' ? 'Hide' : 'Dim'}
        </button>
        <button type="button" class="outlier-hud-btn" data-action="reset" title="Restore full feed">Reset</button>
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
          runScan();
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
          const stats = runScan();
          showToast(`Scanned ${stats.total} videos · ${stats.matched} viral matches`);
        } else if (act === 'scan-more') {
          loadMoreAndScan();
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
    // On YouTube SPA navigation, reset cleanly to Standby — never auto-scan
    window.addEventListener('yt-navigate-finish', () => {
      resetFeedView();
    });

    // React to storage updates from popup: only re-apply if user has already scanned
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
        if (message.type === 'OUTLIER_QUERY_STATS') {
          sendResponse({ stats: state.stats });
          return false;
        }
        if (message.type === 'OUTLIER_TRIGGER_SCAN') {
          if (!state.settings.enabled) {
            Storage.saveSettings({ enabled: true }).then((saved) => {
              state.settings = saved;
              const stats = runScan();
              sendResponse({ ok: true, stats });
            });
            return true;
          }
          const stats = runScan();
          sendResponse({ ok: true, stats });
          return false;
        }
        if (message.type === 'OUTLIER_TRIGGER_SCAN_MORE') {
          loadMoreAndScan();
          sendResponse({ ok: true });
          return false;
        }
        if (message.type === 'OUTLIER_RESET_VIEW') {
          resetFeedView();
          sendResponse({ ok: true, stats: state.stats });
          return false;
        }
        return false;
      });
    }
  }

  async function init() {
    await hydrateState();
    setupListeners();
    // Render HUD in Standby mode — never auto-scan or hide anything until user clicks Scan
    renderHud();
  }

  init();
})();
