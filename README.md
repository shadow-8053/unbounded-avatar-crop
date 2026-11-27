# Unbounded Avatar Crop

A browser-side **SillyTavern** UI extension that removes the default `2:3` aspect-ratio lock and `512×768` resize cap, and lets you crop **beyond image borders** with padding so large or non-standard images fit without cutting sections off.

## Features

- **Full-dimension output**: Disables SillyTavern's `512×768` resize cap by default (toggleable per crop or in extension settings).
- **Unconstrained & preset aspect ratios**: `Free`, `Original`, `2:3`, `1:1`, `3:4`, `4:3`, `16:9`, and `9:16`.
- **Beyond-border cropping (outcropping)**: Zoom out or expand the crop box past the image edges and pad with:
  - **Transparent (PNG)**
  - **Solid color** (with color picker)
  - **Blurred image**
- **Quick cropper toolbar**: One-click **Full Image**, **Fit Full**, zoom **− / +**, **Center**, and a live output/original dimension readout.
- **Browser-side only**: No SillyTavern server plugin or `enableServerPlugins` setting required.

---

## Installation

### Option 1: Install via SillyTavern UI (Recommended)

1. Open **SillyTavern**.
2. Open the **Extensions** panel (plug icon) and click **Install Extension**.
3. Paste the repository URL:
   ```text
   https://github.com/shadow-8053/unbounded-avatar-crop
   ```
4. Click **Save** / **Install**, then refresh the page.

### Option 2: Manual Installation

Clone or copy this folder into one of SillyTavern's third-party extension directories, then refresh the page:

- **Global (all users):** `public/scripts/extensions/third-party/unbounded-avatar-crop`
- **Per-user:** `data/<your-user>/extensions/third-party/unbounded-avatar-crop`

> **Important Prerequisite:** SillyTavern's built-in **User Settings → Character Handling → Never resize avatars** skips the crop dialog altogether. Leave **Never resize avatars** unchecked if you want the cropper toolbar to appear.

---

## Cropper Toolbar Guide

When uploading or editing an avatar, the toolbar appears above the cropper canvas:

| Control | Description |
|---|---|
| `Free`, `Original`, `2:3`, `1:1`, `3:4`, `4:3`, `16:9`, `9:16` | Sets the cropper aspect ratio (`Free` unlocks aspect ratio completely; `Original` locks to the image's natural ratio). |
| `Full Image` | Switches to `Free` and selects 100% of the image at its original dimensions. |
| `Fit Full` | Fits the entire image inside the active aspect ratio (or `2:3` if `Free` is active) by expanding beyond the image edges with padding. |
| `−` / `+` / `Center` | Zooms out, zooms in, or re-centers the current crop selection in view. |
| `Keep full dims` | Keeps full cropped pixel dimensions instead of downscaling to `512×768`. |
| `Padding` | Chooses the fill for beyond-border areas: `Transparent`, `Solid color` (with color picker), or `Blurred image`. |
| Dimension readout | Displays live `Output: W × H px · Original: W × H` and a `Beyond borders` badge when the crop extends outside the image. |

---

## Extension Settings

Open **Extensions → Unbounded Avatar Crop** to configure defaults:

| Setting | Default | Description |
|---|---|---|
| Enable Unbounded Avatar Crop | `true` | Enables or disables the custom cropper hook. |
| Default aspect ratio | `free` | Initial aspect ratio when the crop popup opens. |
| Keep full dimensions | `true` | Disables SillyTavern's `512×768` resize cap by default. |
| Allow cropping beyond image borders | `true` | Uses `viewMode: 0` so the crop box and zoom can extend past image edges. |
| Out-of-bounds padding fill | `transparent` | Default fill mode (`transparent`, `solid`, or `blur`) and solid fill color (`#000000`). |

---

## Compatibility & Notes

- Works with **character avatars**, **persona/user avatars**, and **group avatars**.
- For in-bounds crops, coordinates are clamped to integer pixels and sent to SillyTavern's normal upload flow (preserving character card metadata).
- For out-of-bounds crops, the extension renders the padded PNG in the browser and attaches it to the avatar upload request while stripping `?crop=` so the server stores the padded full-dimension image.

## Running Tests

Unit tests for the crop math and URL-interception helpers require Node.js (v18+):

```bash
node --test crop-math.test.mjs
```

## License

[MIT](LICENSE)
