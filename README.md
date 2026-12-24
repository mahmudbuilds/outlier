# Outlier

**Outlier** is a Chrome extension (Manifest V3) that filters your YouTube feed by view count, upload recency, video duration, keywords, and **viral velocity (views/hour)**—helping creators quickly discover breakout YouTube channels worth studying and replicating.

## What Outlier Does

- **Viral Velocity Filtering**: Automatically calculates views per hour (`views ÷ hours since upload`) for every card on your feed so you can surface fresh videos gaining explosive traction rather than stale evergreen hits.
- **One-Click Discovery Presets**:
  - **Breakout** — Fresh videos from the last 48h with ≥ 25K views and ≥ 1K views/hr.
  - **Viral Week** — High-momentum winners from the last 7 days (≥ 100K views).
  - **Rising Gems** — Replicable long-form 8m+ hits between 20K and 1M views in the last 14 days.
  - **Viral Shorts** — Fast-moving Shorts over 200K views this week.
  - **Observe** — Show everything while keeping velocity badges active.
  - **Custom Presets** — Save your own filter profiles anytime.
- **Granular Controls**: Min/Max view counts (`25K`, `1M`), upload recency (`24h`–`30d`), video length (`<4m`, `4–20m`, `20m+`, or custom minute bounds), feed hygiene toggles (hide Shorts, livestreams, watched videos, ads & mixes), and include/exclude keyword chips.
- **Hide or Dim Mode**: Cleanly hide non-matching videos with automatic grid reflow, or dim them to compare breakout videos against the rest of your feed.
- **Velocity Badges & Channel Mode**: Color-coded velocity pills (`Rising`, `Hot`, `Exploding`) directly on thumbnails. When you click into a discovered channel's page (`/@handle`), Outlier automatically keeps their full video catalog visible while showing velocity badges so you can study what worked for them.
- **Inspo Vault**: Hover over any YouTube video card and click **Save** to bookmark the channel and breakout video into Outlier's **Vault**—complete with replication notes, search, and one-click **Export CSV**.
- **Mute Mainstream Channels**: Click the mute icon on any card (or add a `@handle` in the Channels tab) to hide big legacy channels so smaller rising creators stand out.
- **Smart Auto-Scan & Floating HUD**: When strict filters leave only a few matches on screen, Outlier gently triggers YouTube to load more feed batches and gives you a minimal floating status bar (auto-adapts to YouTube Light/Dark mode).

## Installation (Chrome / Edge / Brave)

1. Open `chrome://extensions` in your browser.
2. Enable **Developer mode** (toggle in the top-right corner).
3. Click **Load unpacked** and select this repository folder (`extension`).
4. Pin **Outlier** to your toolbar and open [YouTube](https://www.youtube.com/).

## Project Structure

```text
extension/
├── manifest.json                 # Chrome Manifest V3 configuration
├── icons/                        # Vector mark and 16/32/48/128px PNG icons
├── scripts/
│   ├── generate_icons.py         # Pure-Python anti-aliased PNG icon generator
│   └── verify_extension.py       # Manifest, icon, and asset integrity validator
├── src/
│   ├── background/
│   │   └── service-worker.js     # Default config seeding & live tab badge counts
│   ├── content/
│   │   ├── content.css           # Scoped YouTube overlays, grid reflow & adaptive HUD
│   │   └── content.js            # YouTube DOM scanner, filter engine & quick actions
│   ├── popup/
│   │   ├── popup.html            # Extension popup markup (Filters / Vault / Channels)
│   │   ├── popup.css             # Studio Alabaster design system styles
│   │   ├── popup.js              # Filter controls, presets, keyword chips & tab sync
│   │   └── vault-panel.js        # Inspo Vault notes, CSV export & muted channel manager
│   └── shared/
│       ├── defaults.js           # Default settings & built-in viral discovery presets
│       ├── parser.js             # Metadata parser, velocity calculator & filter evaluator
│       └── storage.js            # chrome.storage.local wrapper
└── tests/
    └── parser.test.html          # Browser-runnable unit tests for parser & filter engine
```

## Verification

Run the structural validator:

```bash
python scripts/verify_extension.py
```

Open `tests/parser.test.html` in Chrome to run the parser and filter engine unit tests.
