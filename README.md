# moji

a mobile-first, browser-based editor for emoji art.

## running

moji is plain html, css, and javascript with no build step or dependencies (the gif encoder is moji's own). the atkinson hyperlegible font (braille institute, sil open font license 1.1) is bundled in `assets/fonts/` with its license, `OFL.txt`; nothing is loaded from other sites.
serve the folder locally, for example with the command below. opening `index.html` straight from disk mostly works, but some browsers then block the project library (indexeddb) or the gif worker; moji falls back (single autosaved artwork, gif encoding on the page itself) and says so.

```
python3 -m http.server
```

## current features (0.0.5, in progress)

- a 9:16 black canvas on a gray grid workspace. on phones the canvas fills the screen; pinch to zoom out and see all of it.
- touch: pinch to zoom, two fingers to pan, one finger to tap.
- desktop: drag to pan; scroll wheel, trackpad scrolling, or trackpad pinch to zoom around the pointer.
- the checkerboard swatch in canvas properties makes the background transparent (the checks show only while you edit).
- tap the `canvas` label (a round button in the top-left corner while the canvas fills the screen; a label just above the canvas once zoomed out) to change the aspect ratio, set a custom size, or pick a background color (simple swatches, or the color wheel for any color). resizing never moves or scales emoji.
- 🎨 opens a small toolbox, two rows of labeled tools: ➕ add, 🧹 delete all, ↩️ undo, ↪️ redo, then 🎯 recenter, 🥞 layers, 👀 projects, 💌 export.
- in the picker, hold an emoji (or right-click it on desktop) to add it to ⭐ favorites (until there are any, ⭐ is a single hint line); 🕘 recently used lists the emoji you placed last and appears once you have placed one.
- double-tap empty space to place an emoji right there (the one you last used, or pick one first).
- ➕ opens the emoji picker (search and categories). pick an emoji, then tap the canvas to place it: ➕ turns off and the new emoji is selected, ready to move, resize or rotate. tap ➕ again to place another of the same emoji; while placing, it sits in a tab to the left of ➕: tap the tab to choose a different emoji, or tap ➕ to cancel.
- 🧹 deletes every emoji at once (locked and hidden ones stay); ↩️ brings them back. to delete just some, select them and use 🗑️ in their menu.
- tapping any button briefly shows its name right next to it.
- 🎯 brings the whole canvas back into view.
- 💌 opens the export menu: 🖼️ png, 🎞️ gif, 📄 .moji (see exporting). emoji may be placed outside the canvas; only the canvas area is exported.
- your project saves automatically in this browser and reopens when you return.

### editing your artwork

- tap an emoji to select it (nothing moves). tap the same spot again to reach emoji underneath. tap empty space to deselect. on touch screens a white outline follows the emoji's shape; with a mouse it gets a box (blue, with a soft white halo so it shows on dark backgrounds).
- once an emoji is selected you can edit it right away: drag it to move it, put two fingers on it to resize and rotate, or with a mouse drag the corner handle to resize and the top handle to rotate. on touch screens the outline turns blue while you move it and back to white when you let go. the controls fade away while you move things.
- select several: shift-click on desktop; on touch, rest one finger on empty space and tap emoji with another finger.
- tap the selected emoji again for its menu: duplicate, 🪞 mirror, group, ungroup, 🗑️ delete, to front, forward, backward, to back. tap it once more to close it. where emoji overlap, taps there step through them instead; tap a part of the selected emoji that nothing covers for the menu.
- 🗑️ deletes everything selected (a whole group, or just the member picked in the layers panel) in one step; ↩️ brings it back.
- 🪞 shows ↔️ horizontal and ↕️ vertical: one emoji flips in place, several emoji or a group flip around their shared center. tap again to flip back; ‹ returns to the other actions.

- desktop shortcuts: ⌘C / ctrl+c copies the selection, ⌘V / ctrl+v pastes it (each paste lands a step further away), ⌘D / ctrl+d duplicates it, delete or backspace deletes it.

### layers

- 🥞 opens the layers panel: every emoji and group, frontmost first. it stays open while you work until you close it with ✕.
- tap a row to select that emoji (shift-click adds more on desktop). the eye hides an emoji (hidden emoji don't export); the lock keeps it from being selected, moved or deleted on the canvas.
- groups are folders: tap the arrow to see their members, and select, hide or lock one member without ungrouping.
- drag a row by its grip (≡) to restack it, or into, out of, or between groups. the canvas follows as you drag; escape cancels.
- emoji outside the canvas are hidden while the canvas fills the screen, and show faintly once you zoom out. exports always crop to the canvas.

### timeline

- every change leaves a little moment behind: the strip next to ⏳ shows them as small dots, like beads on a string. drag it, or tap ⏳, to open the timeline.
- in the open timeline, drag anywhere along the strip to move through your moments (your current artwork is not changed), or press ▶️ to watch it being made, mistakes and corrections included. the line above says what each moment did, with the real emoji from your artwork: added 🪼, moved 🪼, rotated 🌸, mirrored 🦋, moved 3 emojis, changed background, undo: deleted 🦋. where a record doesn't say which emoji it touched (to front, for example), no emoji is named. the speed button switches between 0.5×, 1×, 2× and 4×.
- 🌱 start from here (shown while looking at an earlier moment) starts a new branch from that moment; your original history is kept.
- 🌿 lists branches to switch between, rename, or delete. a project can have up to five branches.
- reset starts over completely: every emoji, step and branch is erased and the canvas returns to the default 9:16 black (tap it twice; it cannot be undone).
- 🎞️ (or 💌 → 🎞️ gif) makes an animated gif from a stretch of your moments: drag the two handles around the part you want. this selects, it doesn't trim: the history never changes. with the handles at moments 15 and 25, the animation starts from the artwork as it was after moment 15 and plays moments 16 to 25. drag between the handles to look at any moment inside; ▶️ previews from there (or from the start). choose 0.5× / 1× / 2× and 🔁 loop or ➡️ once, then make gif. 📱 opens the share sheet, where save image puts it in photos (moji never asks for photo library access), and ⬇️ downloads it.
- tap ⏳ again, or tap anywhere outside the timeline, to close; you return to the latest state of the current branch.

❓ (top left) opens a short guide to everything above, starting with "tap 🎨 then ➕ to add your first emoji", and ✨ show me around, a one-minute tour on your own canvas (add an emoji, move it, resize or rotate it, find 🎨). first-time visitors are offered the tour once; it never starts by itself.

## projects

- 👀 in 🎨 shows every project on this device as a gallery. tap one to open it; ➕ new starts a blank 9:16 black canvas named "untitled n".
- ⋯ on a project: rename or delete. delete asks first, naming the project. deleting the open project first opens another one (or a new blank one, if it was the last) and deletes only once that worked; if storage fails, nothing is deleted.
- select (in the gallery's header, next to ➕ new and import) lets you tap several projects and delete them together: the bar at the bottom shows how many are chosen, ☑️ all / none, and 🗑️ delete, which asks first and names them. as with a single delete, the open project is only deleted after moji has opened another one (or a new blank one, if none would be left), and nothing is deleted if storage fails first.
- import (in the gallery) adds a `.moji` file as a new project.
- moji reopens the project you used last.

### backups (.moji)

💌 → 📄 .moji saves the open project as an editable `.moji` file, and import (in the gallery) adds one back as a new project; it never replaces an existing one. the file is json:

```json
{
  "format": "moji-project",
  "version": 1,
  "app": "moji 0.0.5",
  "exportedAt": "2026-11-25T18:00:00.000Z",
  "name": "untitled 3",
  "project": { "app": "moji", "schema": 2, "canvas": {}, "objects": [], "project": { "branches": [] } }
}
```

`project` is exactly what moji stores for a project (see `js/history.js`, `serialize`): the canvas, the current artwork, and every branch with its full history. on import moji checks the format and version and replays the whole history before storing anything; a file that is not a moji backup, comes from a newer moji, or is damaged is refused with a message.

## saving and privacy

your art belongs to you. moji keeps your projects on your device. no accounts, no tracking, no uploads. your artwork only leaves moji when you choose to export or share it.

- projects are saved automatically a moment after each change and when you leave the page, in this browser's indexeddb (`js/library.js`): one record per project, its data (history, branches, artwork), and a small png thumbnail. a project's record and data are always written together; moji only treats a change as saved once the browser confirms it, and says so if saving fails (for example when storage is full).
- the first time 0.0.5 opens, an existing artwork (from localstorage) is moved into the library as "untitled 1": it is written, read back and compared before the move counts as done, and the original copy is kept.
- if indexeddb is unavailable (some private browsing modes), moji keeps the current artwork in localstorage, as before, and says that the project library is off.
- ⭐ favorites and 🕘 recently used emoji are small preferences in localstorage, shared by all projects.
- clearing your browser's website data may erase locally saved projects. export editable backups of artwork you want to keep. moji asks the browser once to keep its storage (`navigator.storage.persist`), which is a request, not a guarantee.
- moji makes no outside requests: the font is bundled with it, so it works offline once its files are on hand.

## exporting

- 💌 → 🖼️ png downloads a png at the canvas's own size, with full transparency when the background is transparent. where the browser can share files, a 📱 share chip appears for a moment to send it on (to photos, for example); the share sheet decides where it goes.
- 💌 → 🎞️ gif opens the timeline's animation range (also 🎞️ in the open timeline), which makes an animated gif from part of the history (see timeline). gifs are 480px on the longer side (320px for long animations), 15 frames per second, with identical frames merged. gif allows only 256 colors per frame and no soft transparency: semi-transparent edges become either solid or clear.
- 💌 → 📄 .moji downloads the open project with its history and branches (see backups).
- the gif encoder is moji's own (`js/gif.js`, run in a worker by `js/gif-worker.js`): no outside library, no conversion service.

## emoji rendering

emoji are drawn with the device's own color emoji font, so they look like apple emoji on iphone, ipad, and mac, and use the platform's own emoji design elsewhere (for example noto on android, segoe on windows). no emoji artwork is bundled.
