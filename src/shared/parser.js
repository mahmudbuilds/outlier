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

  /**
   * Parse YouTube view strings like "142K views", "1.4M views", "8,200 views", "No views".
   * Also parses user input like "50k", "1.2m", "25000".
   */
  function parseViewCount(raw) {
    if (typeof raw === 'number') {
      return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
    }
    if (!raw || typeof raw !== 'string') return null;
    const text = raw.trim().toLowerCase();
    if (!text) return null;
    if (/\bno\s+views?\b/.test(text)) return 0;

    // Match abbreviated or comma-separated numbers (e.g. "1.4m", "142k", "12,345")
    const match = text.match(/(\d+(?:[.,]\d+)?)\s*([kmb])?\b(?:\s*(?:views?|watching))?/i);
    if (!match) return null;

    let numStr = match[1];
    const suffix = match[2] ? match[2].toLowerCase() : '';

    if (suffix) {
      // Abbreviated: comma may be decimal separator in some locales (e.g. "1,4M")
      numStr = numStr.replace(',', '.');
      const val = parseFloat(numStr);
      if (!Number.isFinite(val)) return null;
      return Math.round(val * VIEW_MULTIPLIERS[suffix]);
    }

    // No suffix: remove thousands commas like "12,345,678"
    const fullMatch = text.match(/(\d{1,3}(?:,\d{3})+|\d+)/);
    if (!fullMatch) return null;
    const cleaned = fullMatch[1].replace(/,/g, '');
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
    const text = raw.trim().toLowerCase();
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
   * Parse YouTube timestamp strings like "12:34", "1:04:20", "0:45" into seconds.
   */
  function parseDurationSeconds(raw) {
    if (typeof raw === 'number') {
      return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
    }
    if (!raw || typeof raw !== 'string') return null;
    const text = raw.trim();
    const match = text.match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/);
    if (!match) return null;

    if (match[3] !== undefined) {
      const h = parseInt(match[1], 10);
      const m = parseInt(match[2], 10);
      const s = parseInt(match[3], 10);
      return h * 3600 + m * 60 + s;
    }
    const m = parseInt(match[1], 10);
    const s = parseInt(match[2], 10);
    return m * 60 + s;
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

  function normalizeChannelKey(nameOrHandle) {
    if (!nameOrHandle) return '';
    return String(nameOrHandle).trim().toLowerCase().replace(/^@/, '');
  }

  /**
   * Evaluate a parsed video metadata object against active filter settings and muted channels.
   * @param {Object} meta
   * @param {Object} settings
   * @param {Set<string>} mutedChannelKeys
   * @returns {{ matches: boolean, reason: string|null, velocity: number|null, viralTier: string }}
   */
  function evaluateVideo(meta, settings, mutedChannelKeys) {
    const velocity = computeVelocity(meta.views, meta.ageHours);
    const viralTier = classifyViralTier(velocity);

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

    // View count range
    if (settings.minViews !== null && settings.minViews !== undefined) {
      if (meta.views === null || meta.views < settings.minViews) {
        return { matches: false, reason: 'min-views', velocity, viralTier };
      }
    }
    if (settings.maxViews !== null && settings.maxViews !== undefined) {
      if (meta.views === null || meta.views > settings.maxViews) {
        return { matches: false, reason: 'max-views', velocity, viralTier };
      }
    }

    // Upload recency
    if (settings.maxAgeHours !== null && settings.maxAgeHours !== undefined) {
      if (meta.ageHours === null || meta.ageHours > settings.maxAgeHours) {
        return { matches: false, reason: 'max-age', velocity, viralTier };
      }
    }

    // Viral velocity
    if (settings.minVelocityPerHour !== null && settings.minVelocityPerHour !== undefined) {
      if (velocity === null || velocity < settings.minVelocityPerHour) {
        return { matches: false, reason: 'min-velocity', velocity, viralTier };
      }
    }

    // Duration filtering (skip for Shorts when onlyShorts is active)
    if (!meta.isShort && settings.durationBucket && settings.durationBucket !== 'any') {
      const dur = meta.durationSec;
      if (dur === null || dur === undefined) {
        return { matches: false, reason: 'duration-unknown', velocity, viralTier };
      }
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
    normalizeChannelKey,
    evaluateVideo,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
