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
  <img src="docs/popup-preview.png" alt="Outlier extension popup showing discovery presets, viral velocity slider, view count range, and recency filters" width="380" />
</p>

## Why Outlier?

Standard YouTube browsing surfaces videos from already-massive channels and years-old evergreen hits. **Outlier** flips the feed into a creator research tool by scoring every video card by **viral velocity**:

```text
velocity = views / max(age_in_hours, 0.5)
```

A `0.5h` floor keeps brand-new uploads from spiking artificially, while color-coded thumbnail pills highlight momentum at a glance:

- **Rising** — `500+` views/hr
- **Hot** — `2.5K+` views/hr
- **Exploding** — `10K+` views/hr

## Built-in Discovery Presets

Switch between curated profiles in one click, or dial in your own thresholds and click **+ Save current** to create custom presets.

| Preset | Min Views | Max Views | Max Age | Min Velocity | Length | Shorts |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Breakout** *(default)* | 25K | — | 48h | 1K/hr | Any | Hidden |
| **Viral Week** | 100K | — | 7d | 600/hr | Any | Hidden |
| **Rising Gems** | 20K | 1M | 14d | 200/hr | 8m+ | Hidden |
| **Viral Shorts** | 200K | — | 7d | 1.5K/hr | Any | Only Shorts |
| **Observe** | — | — | — | — | Any | Shown |

## Features

### Granular Feed Filtering
- **View count bounds** — Filter by min and max views using shorthand like `25K` or `1.5M`, plus quick `10K+` / `50K+` / `100K+` chips.
- **Upload recency & length** — Narrow results to `24h`–`30d` and `<4m`, `4–20m`, `20m+`, or custom minute bounds.
- **Feed hygiene** — Toggle Shorts on/off, Shorts-only mode, livestreams, watched videos, and ads/promos/mixes.
- **Include & exclude keywords** — Tag-style keyword chips matched against video titles and channel names.
- **Hide or Dim mode** — Completely hide non-matching cards (with automatic grid reflow so empty rows collapse) or dim them to compare outliers against the baseline feed.

### On-YouTube Experience
- **Velocity badges** — Clean, tabular-number velocity pills anchored on video thumbnails.
- **Smart channel mode** — Opening a channel page (`/@handle`, `/channel/`, `/c/`, `/user/`) automatically leaves that creator's full catalog visible while keeping velocity badges active so you can study what worked for them.
- **Adaptive floating HUD** — Minimal status bar matching YouTube's Light and Dark themes with live match counts, quick Pause/Resume, Minimize, and **Scan more** controls.
- **Auto-scan** — When strict filters leave fewer than 6 matches, Outlier gently prompts YouTube's infinite scroll (up to 4 bounded batches per navigation) to surface more candidates.
- **Live toolbar badge** — Shows the number of viral matches on the active YouTube tab, or `OFF` when paused.

### Research Workflow: Vault & Channel Muting
- **Inspo Vault** — Hover over any YouTube card and click **Save** to bookmark the channel and breakout video. Add inline replication notes (hooks, pacing, editing style), search saved entries, and export everything with **Export CSV**.
- **Mute mainstream channels** — Click the mute icon on any card (with instant Undo) or add a channel name/`@handle` in the **Channels** tab so established legacy creators stop crowding out emerging ones.

## Installation

Outlier is a dependency-free Manifest V3 extension and loads directly in Chrome, Edge, Brave, or any Chromium-based browser:

1. Clone this repository:
   ```bash
   git clone https://github.com/mahmudbuilds/outlier.git
   ```
2. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the cloned `outlier` folder.
5. Pin **Outlier** to your toolbar and open [YouTube](https://www.youtube.com/).

## Privacy & Permissions

Outlier runs **100% locally** inside your browser—no backend, no API keys, and no analytics or tracking. The only external URLs referenced are standard YouTube thumbnail images (`i.ytimg.com`) for videos you save in the Inspo Vault.

| Permission | Why it's needed |
| :--- | :--- |
| `storage` | Persist filter settings, custom presets, muted channels, and Inspo Vault entries in `chrome.storage.local`. |
| `tabs` | Clear/update the toolbar badge and check whether the active tab is YouTube when the popup opens. |
| `https://www.youtube.com/*`, `https://m.youtube.com/*` | Read card metadata on the YouTube page DOM, apply visibility rules, and render velocity badges and the HUD. |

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

## Verification & Development

Validate manifest schema, icon dimensions, and script references:

```bash
python scripts/verify_extension.py
```

Regenerate crisp anti-aliased PNG icons (`16px`–`128px`) from pure Python:

```bash
python scripts/generate_icons.py
```

Open `tests/parser.test.html` directly in Chrome to run the parser and filter engine unit test suite (8 test cases covering view/age/duration parsing, velocity clamping, tier classification, muted channels, and keyword filters).
