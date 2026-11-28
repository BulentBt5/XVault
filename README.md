# XVault — Twitter / X Media Downloader Pro

A fast, zero-dependency Chrome Manifest V3 extension for downloading **original-resolution photos**, **highest-bitrate MP4 videos**, and **GIFs** from X (Twitter) — individually or in bulk across full profiles, **Bookmarks**, and **Likes**.

![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-38bdf8?style=flat-square)
![Languages](https://img.shields.io/badge/Languages-English%20%7C%20T%C3%BCrk%C3%A7e-10b981?style=flat-square)
![License](https://img.shields.io/badge/License-GPLv3-818cf8?style=flat-square)
[![Downloads](https://img.shields.io/github/downloads/BulentBt5/XVault/total?style=flat-square&color=f59e0b&label=Downloads)](https://github.com/BulentBt5/XVault/releases)

---

## Features

- **Highest Quality Downloads:** Saves photos in original full resolution and videos/GIFs in the best available MP4 quality with a single click.
- **Bulk Download Profiles, Bookmarks & Likes:** Download an entire profile, your saved Bookmarks, or your Likes in the background — even while you switch tabs or minimize your browser.
- **No Duplicates:** Remembers everything you have already downloaded and automatically skips duplicates. Choose **Only New** to grab just the latest posts, or **Full Profile** to archive everything.
- **Clean Automatic Folders:** Organizes downloads neatly by username, and keeps your own **Bookmarks**, **Likes**, and **Posts** sorted in their own subfolders.
- **Pause & Resume Anytime:** Pause large downloads whenever you want and pick up right where you left off — even after closing your browser.
- **Easy Backup & Restore:** Automatically keeps a single backup file of your download history, queue, and settings so you can restore everything after a PC reset or on a new computer.
- **Live Side Panel & Dashboard:** Monitor active downloads in real time, open finished files directly in your file explorer, customize file naming templates, and stay protected against accidentally leaving a page mid-scan.
- **Automatic Language & Update Alerts:** Adapts to your browser language automatically and notifies you inside the extension whenever a new version is released.

---

## Screenshots

### Bulk Download HUD, Toolbar Popup & Live Side Panel Queue
![XVault Bulk Download HUD, Popup & Side Panel](docs/screenshots/02-bulk-hud-popup-sidepanel.png)

### Dashboard Overview (Dark Theme)
![XVault Dashboard Overview](docs/screenshots/01-dashboard-overview.png)

### Tracked Profiles & Deduplication History
![XVault Tracked Profiles](docs/screenshots/03-tracked-profiles.png)

### Settings & Appearance (Light Theme)
![XVault Settings Light Theme](docs/screenshots/04-settings-light-theme.png)

---

## Installation (Manual / GitHub Release)

1. Go to the [**Releases**](https://github.com/BulentBt5/XVault/releases/latest) page and download the latest `XVault-v*.zip` archive.
2. Extract the ZIP file to a permanent folder on your computer.
3. Open Chrome (or Edge / Brave / Opera) and navigate to `chrome://extensions`.
4. Enable **Developer mode** (top-right toggle).
5. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
6. Open [x.com](https://x.com) (or refresh any open X tabs) — download icons and the **Bulk Download** button will appear automatically.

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
