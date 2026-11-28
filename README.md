# XVault — Twitter / X Media Downloader Pro

A fast, zero-dependency Chrome Manifest V3 extension for downloading **original-resolution photos**, **highest-bitrate MP4 videos**, and **GIFs** from X (Twitter) — individually or in bulk across full profiles, **Bookmarks**, and **Likes**.

![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-38bdf8?style=flat-square)
![Languages](https://img.shields.io/badge/Languages-English%20%7C%20T%C3%BCrk%C3%A7e-10b981?style=flat-square)
![License](https://img.shields.io/badge/License-GPLv3-818cf8?style=flat-square)

---

## Features

- **Original-Quality Media:** Automatically downloads photos at `name=orig` resolution and selects the highest-bitrate MP4 stream for videos and GIFs.
- **Fast GraphQL API & Hybrid Bulk Engine:** Paginates full profiles, **Bookmarks** (`/i/history`, `/i/bookmarks`), and **Likes** (`/i/history/likes`, `/<user>/likes`) in the background without scrolling — keeps running seamlessly even when switching tabs or minimizing Chrome.
- **Only New vs. Full Profile Modes:** Stop automatically when reaching previously downloaded posts, or scan an entire profile while skipping duplicates.
- **Smart Own-Profile Organization:** Automatically organizes your own Bookmarks, Likes, and Posts under your handle (`Downloads/XVault/<your_handle>/Bookmarks/<author>/...`) with automatic folder naming based on your active X or extension language (`Bookmarks / Likes / Posts` or `Yer_Isaretleri / Begeniler / Gonderiler`).
- **Persistent Pause / Resume Queue & Deduplication DB:** Built on IndexedDB (`XVaultDB`) with index-optimized O(1)/O(log N) queries engineered for 20,000+ media archives.
- **Single-File Live JSON Database Backup:** Automatic and manual backups overwrite a single always-current file (`Downloads/XVault/_Backups/xvault-database.json`) so you can restore your entire history, profiles, settings, and paused queue after a PC reset or browser reinstall.
- **Side Panel, Dashboard & Navigation Guard:** Track live queue progress, open downloaded files directly in Explorer (*Show in Folder*), customize filename templates with live preview (`{folder}`, `{owner}`, `{collection}`, `{username}`, `{date}`, `{tweetId}`, `{index}`, `{type}`, `{text}`, `{ext}`), and stay protected against accidental tab navigation during active scans.
- **Multi-Language Support:** English (default) & Turkish, with automatic browser language detection and extensible i18n architecture.
- **Built-In GitHub Update Checker:** Automatically checks GitHub Releases every 12 hours (with a startup-friendly 7-minute delay) and notifies you inside the extension when a new release is available.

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
