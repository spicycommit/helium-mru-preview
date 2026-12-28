# Helium MRU Preview

A browser extension for Helium and other Chromium-based browsers that switches between tabs in most recently used (MRU) order, with a visual preview of each tab.

<img width="3840" height="2160" alt="Helium MRU Preview tab switcher"  src="https://github.com/user-attachments/assets/aa27fc8d-fa1f-45e1-90b7-873021f5bc93" />

## Demo

https://github.com/user-attachments/assets/1815e125-68ca-43a2-aa23-1ac91f747671

## Features

- Tabs in the current window, ordered by most recent use
- Page thumbnails, titles, site names and icons
- On-page overlay, with a popup window for pages where extensions cannot draw an overlay
- Light and dark themes that follow your system setting

## Installation

1. Download or clone this repository.
2. Open `chrome://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the project folder (the one containing `manifest.json`).

## Usage

| Action                                     | Keys                            |
| ------------------------------------------ | ------------------------------- |
| Open the switcher and move to the next tab | `Ctrl+Tab`                        |
| Move to the previous tab                   | `Ctrl+Shift+Tab`                  |
| Switch to the selected tab                 | Release `Ctrl`, or click a card |
| Cancel                                     | `Esc`                           |

In the popup window, you can also use the arrow keys to move and `Enter` to switch.

Shortcuts can be changed at `chrome://extensions/shortcuts`.

## Permissions

| Permission               | Purpose                                                |
| ------------------------ | ------------------------------------------------------ |
| `tabs`                   | Read tab titles, URLs and icons                        |
| `activeTab`, `scripting` | Show the overlay on the current page                   |
| `<all_urls>`             | Capture thumbnails and show the overlay on any website |

Thumbnails are held in memory only. The extension does not upload them.

## Project structure

```
manifest.json
src/
  background.js   Tab order, thumbnails, sessions and on-page overlay
  panel.html      Popup window
  panel.js        Popup behaviour
  panel.css       Shared styles
```
