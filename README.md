# Helium MRU Preview

A browser extension for Helium and other Chromium-based browsers that switches between tabs in most recently used (MRU) order, with a visual preview of each tab.

<img width="3840" height="2160" alt="Helium MRU Preview tab switcher" src="https://github.com/user-attachments/assets/aa27fc8d-fa1f-45e1-90b7-873021f5bc93" />

## Demo

https://github.com/user-attachments/assets/1815e125-68ca-43a2-aa23-1ac91f747671

## Features

- Tabs in the current window, ordered by most recent use
- Page thumbnails, titles, site names and icons
- On-page overlay, with a popup window for pages where extensions cannot draw an overlay
- Light and dark themes that follow your system setting

## Installation

### Step 1: Download

[Download the latest release](https://github.com/spicycommit/helium-mru-preview/releases/latest) and unzip it. Keep the folder somewhere permanent, because the browser loads the extension from it.

### Step 2: Load the extension

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`.

### Step 3: Set Ctrl+Tab as the shortcut

The extension starts with `Ctrl+Q`. The browser does not allow `Ctrl+Tab` to be set automatically or from the shortcuts page, so set it once from the console.

1. Open `chrome://extensions/shortcuts`.
2. With that page in front, press `Ctrl+Shift+J` to open the console.
3. If pasting is blocked, type `allow pasting` and press Enter.
4. Paste the code below and press Enter.

```js
(async () => {
  const ext = (await chrome.developerPrivate.getExtensionsInfo({ includeDisabled: true })).find(e => e.name === "Helium MRU Preview");
  await chrome.developerPrivate.updateExtensionCommand({ extensionId: ext.id, commandName: "cycle-next", keybinding: "Ctrl+Tab" });
  await chrome.developerPrivate.updateExtensionCommand({ extensionId: ext.id, commandName: "cycle-prev", keybinding: "Ctrl+Shift+Tab" });
  console.log("UNLOCK DONE");
})();
```

5. When `UNLOCK DONE` appears, close the console.

This replaces the browser's normal `Ctrl+Tab` behaviour. Only paste code into the console if you understand or trust it.

### Step 4: Try it

Open a few websites, then hold `Ctrl`, tap `Tab`, and release `Ctrl` to switch.

## Usage

| Action                                     | Keys                            |
| ------------------------------------------ | ------------------------------- |
| Open the switcher and move to the next tab | `Ctrl+Tab`                      |
| Move to the previous tab                   | `Ctrl+Shift+Tab`                |
| Switch to the selected tab                 | Release `Ctrl`, or click a card |
| Cancel                                     | `Esc`                           |

In the popup window, you can also use the arrow keys to move and `Enter` to switch.

If you skip Step 3, use `Ctrl+Q` and `Ctrl+Shift+Q` instead.

## Updating

1. Download the latest release and unzip it.
2. Copy the new files into your existing extension folder, replacing the old ones.
3. Open `chrome://extensions` and click the reload icon on Helium MRU Preview.

Do not remove the extension to update it. Removing it resets the shortcut, and you will need to repeat Step 3.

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

## Known limitations

- A tab has no thumbnail until it has been viewed while the extension is running.
