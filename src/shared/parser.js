/**
 * Outlier — Pure YouTube metadata parser, velocity calculator, and filter evaluator.
 * Kept DOM-independent so it can be unit-tested cleanly outside Chrome.
 */
(function (root) {
  'use strict';

  const Outlier = (root.Outlier = root.Outlier || {});

  const VIEW_MULTIPLIERS = {
    k: 1e3,
    m: 1e6,
    b: 1e9,
  };

  const AGE_UNIT_HOURS = {
    second: 1 / 3600,
    seconds: 1 / 3600,
    sec: 1 / 3600,
    secs: 1 / 3600,
    minute: 1 / 60,
    minutes: 1 / 60,
    min: 1 / 60,
    mins: 1 / 60,
    hour: 1,
    hours: 1,
    hr: 1,
    hrs: 1,
    day: 24,
    days: 24,
    week: 24 * 7,
    weeks: 24 * 7,
    wk: 24 * 7,
    wks: 24 * 7,
    month: 24 * 30.4375,
    months: 24 * 30.4375,
    mo: 24 * 30.4375,
    year: 24 * 365.25,
    years: 24 * 365.25,
    yr: 24 * 365.25,
    yrs: 24 * 365.25,
  };

  const REASON_LABELS = {
    ad: 'ads/promos',
    mix: 'mixes/playlists',
    'muted-channel': 'muted channels',
    short: 'Shorts',
    'not-short': 'non-Shorts',
    live: 'livestreams',
    watched: 'watched videos',
    'min-views': 'min views',
    'max-views': 'max views',
    'max-age': 'upload age',
    'min-velocity': 'min velocity',
    duration: 'video length',
    'min-duration': 'min length',
    'max-duration': 'max length',
    'include-keyword': 'include keywords',
    'exclude-keyword': 'exclude keywords',
  };

  /**
   * Parse YouTube view strings like "142K views", "1.4M views", "8,200 views", "No views".
   * Also parses user input like "50k", "1.2m", "25000".
   */
  function parseViewCount(raw) {
    if (typeof raw === 'number') {
      return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
    }
    if (!raw || typeof raw !== 'string') return null;
    const text = raw.replace(/\u00A0/g, ' ').trim().toLowerCase();
    if (!text) return null;
    if (/\bno\s+views?\b/.test(text)) return 0;

    // Abbreviated format first (e.g. "142K", "1.4M views", "1,4M")
    const abbrMatch = text.match(/(\d+(?:[.,]\d+)?)\s*([kmb])\b(?:\s*(?:views?|watching))?/i);
    if (abbrMatch) {
      const val = parseFloat(abbrMatch[1].replace(',', '.'));
      const suffix = abbrMatch[2].toLowerCase();
      if (!Number.isFinite(val)) return null;
      return Math.round(val * VIEW_MULTIPLIERS[suffix]);
    }

    // Full integer format (e.g. "8,200 views", "1 234 views", "920")
    const fullMatch = text.match(/(\d{1,3}(?:[,\s]\d{3})+|\d+)(?:\s*(?:views?|watching))?/i);
    if (!fullMatch) return null;
    const cleaned = fullMatch[1].replace(/[,\s]/g, '');
    const parsed = parseInt(cleaned, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  /**
   * Parse YouTube relative upload time strings into hours.
   * Examples: "3 hours ago", "Streamed 2 days ago", "Premiered 1 week ago", "Just now".
   */
  function parseAgeHours(raw) {
    if (typeof raw === 'number') {
      return Number.isFinite(raw) && raw >= 0 ? raw : null;
    }
    if (!raw || typeof raw !== 'string') return null;
    const text = raw.replace(/\u00A0/g, ' ').trim().toLowerCase();
    if (!text) return null;
    if (text.includes('just now') || text.includes('moments ago')) return 0.1;
    if (text.includes('scheduled') || text.includes('upcoming')) return null;

    const match = text.match(
      /(\d+(?:\.\d+)?)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|mo|years?|yrs?)\s*ago/i
    );
    if (!match) return null;

    const amount = parseFloat(match[1]);
    const unit = match[2].toLowerCase();
    const factor = AGE_UNIT_HOURS[unit];
    if (!Number.isFinite(amount) || !factor) return null;
    return amount * factor;
  }

  /**
   * Parse YouTube timestamp strings ("12:34", "1:04:20") OR spoken aria-label durations
   * ("12 minutes, 34 seconds", "1 hour, 5 minutes") into seconds.
   */
  function parseDurationSeconds(raw) {
    if (typeof raw === 'number') {
      return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
    }
    if (!raw || typeof raw !== 'string') return null;
    const text = raw.replace(/\u00A0/g, ' ').trim();
    if (!text) return null;

    const colonMatch = text.match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/);
    if (colonMatch) {
      if (colonMatch[3] !== undefined) {
        return (
          parseInt(colonMatch[1], 10) * 3600 +
          parseInt(colonMatch[2], 10) * 60 +
          parseInt(colonMatch[3], 10)
        );
      }
      return parseInt(colonMatch[1], 10) * 60 + parseInt(colonMatch[2], 10);
    }

    // Spoken duration from aria-label (e.g. "1 hour, 12 minutes, 30 seconds")
    const lower = text.toLowerCase();
    const hMatch = lower.match(/(\d+)\s*hours?/);
    const mMatch = lower.match(/(\d+)\s*minutes?/);
    const sMatch = lower.match(/(\d+)\s*seconds?/);
    if (hMatch || mMatch || sMatch) {
      const h = hMatch ? parseInt(hMatch[1], 10) : 0;
      const m = mMatch ? parseInt(mMatch[1], 10) : 0;
      const s = sMatch ? parseInt(sMatch[1], 10) : 0;
      return h * 3600 + m * 60 + s;
    }

    return null;
  }

  /**
   * Compute viral velocity (views per hour). Uses a 0.5h floor so brand-new uploads
   * do not divide by near-zero and produce misleading spikes.
   */
  function computeVelocity(views, ageHours) {
    if (views === null || views === undefined || ageHours === null || ageHours === undefined) {
      return null;
    }
    if (!Number.isFinite(views) || !Number.isFinite(ageHours) || views < 0 || ageHours < 0) {
      return null;
    }
    const effectiveHours = Math.max(ageHours, 0.5);
    return Math.round(views / effectiveHours);
  }

  function classifyViralTier(velocityPerHour) {
    if (velocityPerHour === null || velocityPerHour === undefined) return 'normal';
    if (velocityPerHour >= 10000) return 'exploding';
    if (velocityPerHour >= 2500) return 'hot';
    if (velocityPerHour >= 500) return 'rising';
    return 'normal';
  }

  function formatCompactNumber(num) {
    if (num === null || num === undefined || !Number.isFinite(num)) return '—';
    if (num >= 1e9) return `${(num / 1e9).toFixed(num >= 1e10 ? 0 : 1).replace(/\.0$/, '')}B`;
    if (num >= 1e6) return `${(num / 1e6).toFixed(num >= 1e7 ? 0 : 1).replace(/\.0$/, '')}M`;
    if (num >= 1e3) return `${(num / 1e3).toFixed(num >= 1e4 ? 0 : 1).replace(/\.0$/, '')}K`;
    return String(Math.round(num));
  }

  function formatVelocity(vph) {
    if (vph === null || vph === undefined || !Number.isFinite(vph)) return '';
    if (vph >= 1000) {
      return `${formatCompactNumber(vph)}/hr`;
    }
    return `${Math.round(vph)}/hr`;
  }

  function formatDuration(seconds) {
    if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '';
    const total = Math.max(0, Math.round(seconds));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  function formatReasonLabel(reason) {
    return REASON_LABELS[reason] || reason || 'filters';
  }

  /**
   * Extract views, upload age, and live status from a combined or single YouTube metadata string
   * (e.g., "142K views 3 hours ago", "1.4M views • 2 days ago", "4.5K watching").
   */
  function extractMetricsFromText(raw) {
    if (!raw || typeof raw !== 'string') {
      return { views: null, ageHours: null, ageText: '', isLive: false, isUpcoming: false };
    }
    const text = raw.replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
    const lower = text.toLowerCase();

    let views = null;
    let ageHours = null;
    let ageText = '';
    let isLive = lower.includes('watching');
    let isUpcoming =
      lower.includes('scheduled') || lower.includes('upcoming') || lower.includes('premieres');

    const viewMatch = text.match(/(\bno\s+views?\b|\b\d+(?:[.,]\d+)?\s*[kmb]\b\s*(?:views?|watching)|\b\d{1,3}(?:[,\s]\d{3})+\s*(?:views?|watching)|\b\d+\s+(?:views?|watching))/i);
    if (viewMatch) {
      views = parseViewCount(viewMatch[1]);
    }

    const ageMatch = text.match(
      /((?:streamed\s+|premiered\s+)?\d+(?:\.\d+)?\s+(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|mo|years?|yrs?)\s+ago|\bjust\s+now\b|\bmoments\s+ago\b)/i
    );
    if (ageMatch) {
      ageHours = parseAgeHours(ageMatch[1]);
      ageText = ageMatch[1];
    }

    return { views, ageHours, ageText, isLive, isUpcoming };
  }

  function normalizeChannelKey(nameOrHandle) {
    if (!nameOrHandle) return '';
    return String(nameOrHandle).trim().toLowerCase().replace(/^@/, '');
  }

  /**
   * Evaluate a parsed video metadata object against active filter settings and muted channels.
   * When a card has not hydrated views/age metadata yet (both null on a standard video),
   * numeric thresholds are skipped rather than falsely wiping the feed blank.
   */
  function evaluateVideo(meta, settings, mutedChannelKeys) {
    const velocity = computeVelocity(meta.views, meta.ageHours);
    const viralTier = classifyViralTier(velocity);
    const hasNumericMeta = meta.views !== null && meta.views !== undefined;
    const hasAgeMeta = meta.ageHours !== null && meta.ageHours !== undefined;

    if (!settings || !settings.enabled) {
      return { matches: true, reason: null, velocity, viralTier };
    }

    if (settings.hideAdsAndMixes && (meta.isAd || meta.isMix || meta.isPlaylist)) {
      return { matches: false, reason: meta.isAd ? 'ad' : 'mix', velocity, viralTier };
    }

    if (mutedChannelKeys && mutedChannelKeys.size > 0) {
      const nameKey = normalizeChannelKey(meta.channelName);
      const handleKey = normalizeChannelKey(meta.channelHandle);
      if ((nameKey && mutedChannelKeys.has(nameKey)) || (handleKey && mutedChannelKeys.has(handleKey))) {
        return { matches: false, reason: 'muted-channel', velocity, viralTier };
      }
    }

    if (settings.onlyShorts && !meta.isShort) {
      return { matches: false, reason: 'not-short', velocity, viralTier };
    }
    if (settings.hideShorts && meta.isShort) {
      return { matches: false, reason: 'short', velocity, viralTier };
    }

    if (settings.hideLive && (meta.isLive || meta.isUpcoming)) {
      return { matches: false, reason: 'live', velocity, viralTier };
    }

    if (settings.hideWatched && meta.isWatched) {
      return { matches: false, reason: 'watched', velocity, viralTier };
    }

    // View count range (only reject when view count was actually parsed)
    if (hasNumericMeta) {
      if (settings.minViews !== null && settings.minViews !== undefined && meta.views < settings.minViews) {
        return { matches: false, reason: 'min-views', velocity, viralTier };
      }
      if (settings.maxViews !== null && settings.maxViews !== undefined && meta.views > settings.maxViews) {
        return { matches: false, reason: 'max-views', velocity, viralTier };
      }
    }

    // Upload recency (only reject when age was parsed; Shorts lockups often omit age)
    if (hasAgeMeta && settings.maxAgeHours !== null && settings.maxAgeHours !== undefined) {
      if (meta.ageHours > settings.maxAgeHours) {
        return { matches: false, reason: 'max-age', velocity, viralTier };
      }
    }

    // Viral velocity (only reject when velocity could be computed)
    if (velocity !== null && settings.minVelocityPerHour !== null && settings.minVelocityPerHour !== undefined) {
      if (velocity < settings.minVelocityPerHour) {
        return { matches: false, reason: 'min-velocity', velocity, viralTier };
      }
    }

    // Duration filtering (skip for Shorts, and skip if duration badge hasn't hydrated yet)
    if (
      !meta.isShort &&
      settings.durationBucket &&
      settings.durationBucket !== 'any' &&
      meta.durationSec !== null &&
      meta.durationSec !== undefined
    ) {
      const dur = meta.durationSec;
      if (settings.durationBucket === 'short' && dur >= 240) {
        return { matches: false, reason: 'duration', velocity, viralTier };
      }
      if (settings.durationBucket === 'medium' && (dur < 240 || dur > 1200)) {
        return { matches: false, reason: 'duration', velocity, viralTier };
      }
      if (settings.durationBucket === 'long' && dur <= 1200) {
        return { matches: false, reason: 'duration', velocity, viralTier };
      }
      if (settings.durationBucket === 'custom') {
        if (settings.minDurationSec !== null && dur < settings.minDurationSec) {
          return { matches: false, reason: 'min-duration', velocity, viralTier };
        }
        if (settings.maxDurationSec !== null && dur > settings.maxDurationSec) {
          return { matches: false, reason: 'max-duration', velocity, viralTier };
        }
      }
    }

    // Keyword include / exclude matching on title + channel name
    const searchable = `${meta.title || ''} ${meta.channelName || ''}`.toLowerCase();

    if (Array.isArray(settings.includeKeywords) && settings.includeKeywords.length > 0) {
      const hasAny = settings.includeKeywords.some((kw) => kw && searchable.includes(kw));
      if (!hasAny) {
        return { matches: false, reason: 'include-keyword', velocity, viralTier };
      }
    }

    if (Array.isArray(settings.excludeKeywords) && settings.excludeKeywords.length > 0) {
      const hasExcluded = settings.excludeKeywords.some((kw) => kw && searchable.includes(kw));
      if (hasExcluded) {
        return { matches: false, reason: 'exclude-keyword', velocity, viralTier };
      }
    }

    return { matches: true, reason: null, velocity, viralTier };
  }

  Outlier.Parser = {
    parseViewCount,
    parseAgeHours,
    parseDurationSeconds,
    computeVelocity,
    classifyViralTier,
    formatCompactNumber,
    formatVelocity,
    formatDuration,
    formatReasonLabel,
    extractMetricsFromText,
    normalizeChannelKey,
    evaluateVideo,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
