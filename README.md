<div align="center">
  <img src="icons/icon.svg" alt="Outlier icon" width="84" height="84" />
  <h1>Outlier</h1>
  <p><strong>Filter your YouTube feed by viral velocity to spot breakout channels worth studying and replicating.</strong></p>
  <p>
    <img src="https://img.shields.io/badge/Manifest-V3-E11D48?style=flat-square" alt="Manifest V3" />
    <img src="https://img.shields.io/badge/Dependencies-Zero-0F766E?style=flat-square" alt="Zero Dependencies" />
    <img src="https://img.shields.io/badge/Browser-Chrome%20%7C%20Edge%20%7C%20Brave-111827?style=flat-square" alt="Chrome, Edge, Brave" />
    <img src="https://img.shields.io/badge/Storage-100%25%20Local-475569?style=flat-square" alt="100% Local Storage" />
  </p>
</div>

<p align="center">
  <img src="docs/popup-preview.png" alt="Outlier extension dark studio popup showing telemetry strip, discovery presets, viral velocity slider, view count range, and recency filters" width="380" />
</p>

## Why Outlier?

Standard YouTube browsing mixes old evergreen uploads with videos from already-massive channels. **Outlier** turns your feed into an on-demand creator research tool by scoring video cards by **viral velocity**:

```text
velocity = views / max(age_in_hours, 0.5)
```

A `0.5h` floor keeps brand-new uploads from spiking artificially, while color-coded thumbnail pills highlight momentum at a glance:

- **Rising** — `500+` views/hr
- **Hot** — `2.5K+` views/hr
- **Exploding** — `10K+` views/hr

## Built-in Discovery Presets

Switch presets from the popup or directly from the floating YouTube HUD, or click **+ Save current** to save custom profiles.

| Preset | Min Views | Max Views | Max Age | Min Velocity | Length | Shorts |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Discovery** *(default)* | 10K | — | 14d | 100/hr | Any | Hidden |
| **Breakout 48h** | 25K | — | 48h | 1K/hr | Any | Hidden |
| **Viral Week** | 100K | — | 7d | 600/hr | Any | Hidden |
| **Rising Gems** | 15K | 1M | 30d | 100/hr | 8m+ | Hidden |
| **Viral Shorts** | 100K | — | — | — | Any | Only Shorts |
| **Observe** | — | — | — | — | Any | Shown |

## Features

### Manual, On-Demand Scanning
- **No automatic scanning or scrolling** — Your YouTube feed stays untouched until you click **Scan feed** in the floating HUD or popup.
- **Controlled batch loading** — Click **+ Load more** whenever you want to pull one more batch of YouTube cards, wait dynamically for YouTube to render them, and score them.
- **Instant Rescan & Clear** — Re-evaluate newly scrolled cards with **Rescan**, or restore your full native YouTube feed in one click with **Clear**.
- **Ranked Matches leaderboard** — Browse every viral match from your current scan inside the popup's **Matches** tab, sorted by highest viral velocity (`views/hr`) with 1-click Save and Mute.
- **Velocity feed sorting** — Optionally float the highest-velocity breakout matches straight to the top of your YouTube grid.
- **Empty-state diagnostics** — If 0 videos match strict filters, Outlier shows a helpful in-feed card explaining which rule filtered out the most videos with one-click shortcuts to load more, switch to Dim mode, or relax filters.

### Granular Feed Filtering
- **View count bounds** — Filter by min and max views using shorthand like `10K` or `1.5M`, plus quick `10K+` / `50K+` / `100K+` chips.
- **Upload recency & length** — Narrow results to `24h`–`30d` and `<4m`, `4–20m`, `20m+`, or custom minute bounds.
- **Feed hygiene** — Toggle Shorts on/off, Shorts-only mode, livestreams, watched videos, and ads/promos/mixes.
- **Include & exclude keywords** — Tag-style keyword chips matched against video titles and channel names.
- **Hide or Dim mode** — Completely hide non-matching cards (with automatic grid reflow so empty rows collapse) or dim them to compare outliers against the rest of the feed.

### On-YouTube Experience & Inspo Vault
- **4-layer YouTube DOM extractor** — Resilient parsing across both classic Polymer cards (`ytd-*`) and modern `yt-lockup-view-model` cards with class-agnostic leaf scanning and `aria-label` fallbacks.
- **Smart channel mode** — Opening a creator's channel page (`/@handle`, `/channel/`, `/c/`, `/user/`) leaves their full video catalog visible while showing velocity badges so you can study what worked for them.
- **Adaptive floating HUD** — Frosted glass dock matching YouTube Light and Dark themes with an inline preset selector, live match count, **Scan / Scan more**, **Hide / Dim**, and **Reset** controls.
- **Inspo Vault** — Hover over any video card and click **Save** to bookmark the channel and breakout video. Add inline replication notes, search saved entries, and export everything with **Export CSV**.
- **Mute mainstream channels** — Click the mute icon on any card (with instant Undo) or add a channel name/`@handle` in the **Channels** tab.

## Installation

Outlier is a dependency-free Manifest V3 extension and loads directly in Chrome, Edge, Brave, or any Chromium-based browser:

1. Clone this repository:
   ```bash
   git clone https://github.com/mahmudbuilds/outlier.git
   ```
2. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the cloned `outlier` folder.
5. Pin **Outlier** to your toolbar, open [YouTube](https://www.youtube.com/), and click **Scan feed**.

## Privacy & Permissions

Outlier runs **100% locally** inside your browser—no backend, no API keys, and no analytics or tracking. The only external URLs referenced are standard YouTube thumbnail images (`i.ytimg.com`) for videos you save in the Inspo Vault.

| Permission | Why it's needed |
| :--- | :--- |
| `storage` | Persist filter settings, custom presets, muted channels, and Inspo Vault entries in `chrome.storage.local`. |
| `tabs` | Update the toolbar badge after a scan and communicate with the active YouTube tab when the popup opens. |
| `scripting` | Automatically re-attach Outlier's content script if a YouTube tab was open before installing or reloading the extension. |
| `https://www.youtube.com/*`, `https://m.youtube.com/*` | Read card metadata on YouTube when you click Scan, apply visibility rules, and render velocity badges and the HUD. |

## Project Structure

```text
outlier/
├── manifest.json                 # Chrome Manifest V3 configuration
├── docs/
│   └── popup-preview.png         # Popup UI preview screenshot
├── icons/                        # Vector mark and 16/32/48/128px PNG icons
├── scripts/
│   ├── generate_icons.py         # Pure-Python anti-aliased PNG icon generator
│   └── verify_extension.py       # Manifest, icon, and asset integrity validator
├── src/
│   ├── background/
│   │   └── service-worker.js     # Default config seeding & live tab badge counts
│   ├── content/
│   │   ├── content.css           # Scoped YouTube overlays, empty-state banner & adaptive HUD
│   │   └── content.js            # Manual-scan YouTube DOM filter engine & 4-layer extractor
│   ├── popup/
│   │   ├── popup.html            # Extension popup markup (Telemetry / Filters / Vault / Channels)
│   │   ├── popup.css             # Dark Studio Telemetry design system styles
│   │   ├── popup.js              # Filter controls, presets, keyword chips & manual scan triggers
│   │   └── vault-panel.js        # Inspo Vault notes, CSV export & muted channel manager
│   └── shared/
│       ├── defaults.js           # Default settings & built-in viral discovery presets
│       ├── parser.js             # Metadata parser, velocity calculator & filter evaluator
│       └── storage.js            # chrome.storage.local wrapper
└── tests/
    └── parser.test.html          # Browser-runnable unit tests for parser & filter engine
```

## Verification & Development

Validate manifest schema, icon dimensions, and script references:

```bash
python scripts/verify_extension.py
```

Regenerate crisp anti-aliased PNG icons (`16px`–`128px`) from pure Python:

```bash
python scripts/generate_icons.py
```

Open `tests/parser.test.html` directly in Chrome to run the 11-case unit test suite covering view/age/duration parsing, combined metadata strings, velocity clamping, unparsed-metadata guards, Shorts handling, muted channels, and keyword filters.
