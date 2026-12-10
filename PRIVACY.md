# Privacy Policy — XVault (Twitter / X Media Downloader Pro)

**Last Updated:** December 10, 2026

XVault ("the Extension") is a strictly local-first browser extension designed to help you download and organize media from X (Twitter). Your privacy is fundamental to how XVault is built.

## 1. Data Collection
**XVault does NOT collect, transmit, sell, or share any personal data, browsing history, credentials, cookies, or downloaded media with the developer or any third-party servers.**

## 2. Local Storage Only
All data used by XVault stays exclusively on your own device inside your browser's local storage (`IndexedDB` and `chrome.storage.local`):
- **Download History & Deduplication Database:** Tweet IDs, media IDs, usernames, and local filenames of media you chose to download, used solely to prevent duplicate downloads.
- **Download Queue & Profile Checkpoints:** Active/paused download tasks and profile scan counts so you can pause and resume reliably.
- **Preferences:** Your chosen language, theme, folder naming templates, and download speed settings.
- **Manual / Automatic JSON Backups:** Saved locally to your own browser Downloads folder (`Downloads/XVault/_Backups/`) so you can restore your history after a browser or PC reset.

## 3. Network Requests
XVault only communicates with:
- **X / Twitter (`x.com`, `twitter.com`, `pbs.twimg.com`, `video.twimg.com`):** Directly from your browser session to fetch and download the media you explicitly request.
- **GitHub Releases (`api.github.com` — non-store manual installs only):** Manually installed builds from GitHub periodically check `api.github.com/repos/BulentBt5/XVault/releases/latest` solely to notify you of new versions. Chrome Web Store and Edge Add-ons installs automatically disable this check and rely exclusively on the browser's built-in store updater.

## 4. Permissions Justification
- **`downloads`:** Saves requested photos, videos, GIFs, and local JSON backups into your configured Downloads subfolders.
- **`storage` & `unlimitedStorage`:** Stores your local settings and large deduplication history inside your browser without hitting small storage quotas.
- **`tabs`:** Coordinates active bulk scans on X tabs and opens the XVault Dashboard when clicked.
- **`sidePanel`:** Displays the live download queue in Chrome's native Side Panel.
- **`alarms`:** Keeps active download queues resilient when the Manifest V3 service worker sleeps.
- **`notifications`:** Optionally displays a local desktop notification when a large bulk download batch finishes.

## 5. Third-Party Links
XVault includes optional links to [Buy Me a Coffee](https://buymeacoffee.com/bulentbengi) for users who voluntarily choose to support development. Visiting external websites is governed by their respective privacy policies.

## 6. Contact
If you have any questions about this Privacy Policy, you may open an issue on the public repository:
https://github.com/BulentBt5/XVault/issues
