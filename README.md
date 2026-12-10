# XVault — Twitter / X Media Downloader Pro

A fast, zero-dependency Chrome Manifest V3 extension for downloading **original-resolution photos**, **highest-bitrate MP4 videos**, and **GIFs** from X (Twitter) — individually or in bulk across full profiles, **Bookmarks**, and **Likes**.

[![Chrome Web Store](https://img.shields.io/badge/Chrome%20Web%20Store-Install-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/nphengmnaekbfoemdmamoffnnpenpgmj)
![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-38bdf8?style=flat-square)
![Languages](https://img.shields.io/badge/Languages-English%20%7C%20T%C3%BCrk%C3%A7e-10b981?style=flat-square)
![License](https://img.shields.io/badge/License-GPLv3-818cf8?style=flat-square)
[![Downloads](https://img.shields.io/github/downloads/BulentBt5/XVault/total?style=flat-square&color=f59e0b&label=Downloads)](https://github.com/BulentBt5/XVault/releases)

---

## Features

- **Highest Quality Downloads:** Saves photos in original full resolution, videos/GIFs in the best available MP4 quality, and profile avatars & cover banners with a single click.
- **Bulk Download Profiles, Bookmarks & Likes:** Download an entire profile, your saved Bookmarks, or your Likes in the background — even while you switch tabs or minimize your browser, with isolated task tracking so tasks never mix.
- **No Duplicates:** Remembers everything you have already downloaded and automatically skips duplicates. Choose **Only New** to grab just the latest posts, or **Full Profile** to archive everything.
- **Clean Automatic Folders:** Organizes downloads neatly by username, and keeps your own **Bookmarks**, **Likes**, and **Posts** sorted in their own subfolders.
- **Direct Folder Write (Zero Extension Conflict):** Optional File System Access API mode writes directly to any chosen folder (including `D:\` or external drives) without using Chrome's download manager — completely preventing conflicts with other downloader extensions and keeping Chrome's download history clean.
- **Smart Pause & Resume:** Pausing during a bulk scan stops scanning while letting already-queued downloads finish cleanly; pause active downloads anytime and pick up right where you left off — even after closing your browser.
- **Easy Backup & Restore:** Automatically keeps a single backup file of your download history, queue, and settings so you can restore everything after a PC reset or on a new computer.
- **Live Side Panel & Dashboard:** Monitor active downloads in real time, open finished files directly in your file explorer, customize file naming templates, and stay protected against accidentally leaving a page mid-scan.
- **Automatic Language & Update Alerts:** Adapts to your browser language automatically and notifies you inside the extension whenever a new version is released.

---

## Screenshots

### Bulk Download HUD, Toolbar Popup & Live Side Panel Queue
![XVault Bulk Download HUD, Popup & Side Panel](docs/screenshots/02-bulk-hud-popup-sidepanel.png)

### Dashboard Overview (Dark Theme)
![XVault Dashboard Overview](docs/screenshots/01-dashboard-overview.png)

### Downloaded Profiles & Deduplication History
![XVault Downloaded Profiles](docs/screenshots/03-tracked-profiles.png)

### Settings & Appearance (Light Theme)
![XVault Settings Light Theme](docs/screenshots/04-settings-light-theme.png)

---

## Installation

### Option 1: Chrome Web Store (Recommended)

Install directly with automatic browser updates from the [**Chrome Web Store**](https://chromewebstore.google.com/detail/nphengmnaekbfoemdmamoffnnpenpgmj) (works on Chrome, Edge, Brave, and Opera).

### Option 2: Manual / GitHub Release

1. Go to the [**Releases**](https://github.com/BulentBt5/XVault/releases/latest) page and download the latest `XVault-v*.zip` archive.
2. Extract the ZIP file to a permanent folder on your computer.
3. Open Chrome (or Edge / Brave / Opera) and navigate to `chrome://extensions`.
4. Enable **Developer mode** (top-right toggle).
5. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
6. Open [x.com](https://x.com) (or refresh any open X tabs) — download icons and the **Bulk Download** button will appear automatically.

---

## Direct Folder Write & Folder Permissions

If you have other downloader extensions installed (such as Instagram or video downloaders) that conflict with Chrome's download naming, or if you want to save directly to a custom drive (e.g. `D:\XVault`), enable **Direct Folder Write** in **Dashboard → Settings**:

1. **Choose Target Folder:** Select **Direct Folder Write** in Settings (the folder picker opens automatically in your `Downloads` folder, or you can pick any folder/drive).
2. **Make Permission Permanent:** When Chrome prompts for folder access, choose **"Allow on every visit"** so XVault retains write access across browser restarts.
3. **Automatic Safety & Re-authorization:**
   - XVault checks your target folder shortly after browser startup (~30 seconds) and before every download.
   - If the folder is moved, deleted, unplugged, or if permission expires, XVault **never falls back to the wrong folder** — it automatically pauses the queue, shows an amber `!` badge and desktop notification, and displays a 1-click **Re-authorize Folder** / **Choose Folder** banner in the Popup, Side Panel, and Dashboard.
   - Once re-authorized, paused downloads automatically resume where they left off.
4. **Chrome Download History & Quick File Access:** Files saved in Direct Folder mode write directly to disk without cluttering `chrome://downloads`. Completed items in XVault's Side Panel and Dashboard provide **Open in New Tab** (`↗`) and **Copy File Path** (`📋`) buttons.
5. **Backup & Restore Note:** All folder/filename templates and mode preferences are saved inside your JSON backup. After a PC reset or fresh browser install, restore your JSON backup and simply re-select your target folder once (Chrome does not allow exporting OS folder permission handles into JSON files).

---

## Updating to a New Version

1. When a new release is published, XVault shows a **Download Update** banner in the Popup and Dashboard.
2. Download and extract the new ZIP over your existing XVault folder (replacing old files).
3. Open `chrome://extensions` and click the **Reload (`↻`)** button on XVault.
   *(Your download history, tracked profiles, queue, and settings are stored in Chrome's IndexedDB and remain completely intact.)*

---

## Development & Tests

XVault has **zero build steps** and zero runtime npm dependencies. To run the built-in Node.js test suite:

```bash
node --test tests/core.test.mjs
```

---

## Support the Project

XVault is free and open-source. If it saves you time and you would like to support ongoing development, you can contribute through:

<p>
  <a href="https://buymeacoffee.com/bulentbengi" target="_blank">
    <img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-Support-FFDD00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=000000" alt="Buy Me a Coffee" />
  </a>
</p>

**More platforms coming soon:**

<p>
  <img src="https://img.shields.io/badge/PayPal-Coming%20Soon-00457C?style=for-the-badge&logo=paypal&logoColor=white" alt="PayPal Coming Soon" />
  <img src="https://img.shields.io/badge/Patreon-Coming%20Soon-FF424D?style=for-the-badge&logo=patreon&logoColor=white" alt="Patreon Coming Soon" />
  <img src="https://img.shields.io/badge/Gumroad-Coming%20Soon-FF90E8?style=for-the-badge&logo=gumroad&logoColor=000000" alt="Gumroad Coming Soon" />
  <img src="https://img.shields.io/badge/Kreosus%20%2F%20Shopier-Coming%20Soon-1e293b?style=for-the-badge" alt="Kreosus / Shopier Coming Soon" />
  <img src="https://img.shields.io/badge/Crypto%20(USDT%20%2F%20BTC)-Coming%20Soon-26A17B?style=for-the-badge&logo=tether&logoColor=white" alt="Crypto Coming Soon" />
</p>

---

## Disclaimer

XVault is an independent, local-first browser extension and is not affiliated with or endorsed by X Corp. All media processing, deduplication, and backups happen strictly locally in your browser. Please respect content creators' rights and platform terms of service.
