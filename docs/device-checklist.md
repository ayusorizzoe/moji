# moji 0.0.6: physical-device checklist

everything below was checked only in emulated viewports (headless chrome with
mobile emulation, the app's browser pane) and in desktop chrome 159 and firefox
159. nothing here has been confirmed on a real phone or tablet yet. firefox and
chrome on iphone use safari's engine (webkit), so the desktop firefox results
say nothing about them.

how to open the uncommitted build on a phone: see "trying an unreleased build
on a phone" in `README.md`. over plain `http://<computer address>` there's no
offline support and usually no mp4 (that needs a secure context). for those two
rows, use the trusted-https route.

for each row, note the device, os version, browser and version, and pass, fail
or "looks off" with a screenshot.

## first priority: iphone, firefox (your usual setup)

- [ ] first visit: the welcome screen, let’s play, the intro's three moments, then skip
- [ ] 🎨 opens the 4 × 2 toolbox: labels readable, nothing clipped, every tool easy to tap
- [ ] ➕ opens the library and folds the toolbox away; the library starts compact (or full height on a small iphone such as an se)
- [ ] library: drag the handle up (taller), down a little (follows your finger, settles), down a lot (closes); × closes; the keyboard doesn't hide search results
- [ ] explore: the lucky draw card and five collections. open lucky draw: 8 emoji. 🎲 shuffle, close, reopen (the shuffle is still there), today’s mix, then pick one and place it
- [ ] lucky draw at midnight (optional): leave moji open across local midnight, or come back to it the next day; the daily mix changes
- [ ] color: an emoji you know looks like it belongs in each color you open (report any that don't, with the color)
- [ ] ⭐ hold an emoji to favorite it; 🕘 recently used shows what you placed
- [ ] the intro on a fresh install (or after clearing site data): pick an emoji, tap to place it, then drag it straight away, with no other button first (adding stops by itself)
- [ ] adding: the glowing emoji circle and × sit side by side, centred just above the timeline pill, easy to hit with a thumb and not overlapping the pill. tap empty space several times (one emoji each, nothing selected). tap one of them → the circles go, it's selected. tap empty space → it only deselects, nothing appears
- [ ] adding again: drag an existing emoji → adding stops and it moves straight away. no extra emoji appears when a drag starts slightly off
- [ ] not adding: drag an emoji that isn't selected → it's selected and moves in one go (and the 🗑️ shows). drag a group the same way. drag a locked emoji → the view pans instead
- [ ] not adding: drag empty space with one finger → the view pans. tap, double-tap and tap rapidly on empty space → nothing new appears, the selection just clears
- [ ] adding: tap the glowing emoji → library → pick another → you're still adding, with the new one. tap it again → close the library → same emoji, still adding. × → stops, nothing changes
- [ ] bubble: tap a selected emoji again → its bubble (no floating 💬 on the canvas); drag the selected emoji → it moves, no bubble; tap outside the bubble → it closes, nothing is added
- [ ] overlap: drag two or three emoji on top of each other, hold a finger on them → the "which one?" list, front to back. choose the back one, then tap the spot → its bubble opens (even though it's covered). holding never moves or adds anything
- [ ] drag to delete: drag an emoji down to the 🗑️ (it turns red), let go → gone; ↶ undo → back where it was. drag onto the 🗑️, move away, let go → just moved. the 🗑️ sits low, centred just above the bottom edge (the timeline pill fades while it's there), in portrait and landscape; the canvas doesn't move when it appears; it doesn't appear while pinching
- [ ] repeat in a line → keep it: the whole arrangement is selected and moves as one; its bubble → ungroup
- [ ] 🥞 layers → select: tick two rows (check circles, "2 selected"), group; then tick and delete; swipe a row left to delete still works; a tap outside the panel closes it without changing anything
- [ ] ✍︎ draw a circle and hold still: it tidies; keep it → drawing stops and the drawing is selected: drag it straight away. cancel → still drawing
- [ ] ✍︎ while drawing: tap an existing emoji (no stroke) → drawing stops, it's selected. a stroke that starts on an emoji draws instead. × stops drawing
- [ ] ✍︎ draw a five-point star outline and a six-point one, holding still at the end: each tidies into a clean star (the sheet says "as a star"). a lopsided star stays as drawn
- [ ] make a reflection: drag the dotted line, and the slider moves with it; drag far right, then tap −: no jump
- [ ] repeat in a grid: the blue dot spreads it; cancel leaves the artwork untouched
- [ ] the canvas button → 🧹 delete all emoji → the confirmation → delete. then ↶ undo brings them back
- [ ] the canvas button → 🗑️ erase emoji, timeline and branches → read the confirmation → cancel (nothing changes). try it for real only on a throwaway project
- [ ] ⏳ timeline: it's shorter than before and nothing is cut off; drag along the line, play, ‹ ›, speeds
- [ ] 🌿 branches: grow a branch, edit, switch back: each card's picture is right
- [ ] 🎞️ animate: the preview stays at the top while you scroll to the format cards; drag the moment handles and watch the preview
- [ ] export gif: share sheet → save image → it plays in photos
- [ ] export mp4 (https only): does "video · MP4" say it's available? export, share → save video, play it in photos. if it says unavailable over https, note the ios and firefox versions
- [ ] png and 📦 editable project export; import that .moji in 👀 projects
- [ ] turn the phone sideways: library (search, tabs and × on one row), timeline docked to the right, animation dialog
- [ ] rotate while the library is open, and while dragging an emoji: nothing gets stuck
- [ ] leave moji (home screen) mid-gesture, come back: nothing is placed or moved by accident

## also worth a pass

- [ ] iphone safari: the same list, plus add to home screen; open it from the home screen offline (https only)
- [ ] ipad (portrait and landscape): the library beside the canvas when the screen is wide enough; the animation dialog in two columns
- [ ] android chrome: the library drag, the keyboard over search, mp4 export, share
- [ ] a mac or windows laptop with a trackpad: pinch zoom, ⌘Z / ctrl+z, ⇧⌘Z / ctrl+y, esc closing the library and the confirmations

## updating from 0.0.5 (data survives)

- [ ] on a device that already has moji 0.0.5 projects: open the new build. every project, favorite and recent is still there; the library opens on explore
- [ ] if it was added to the home screen over https: the "a new version of moji is ready" message, then the new version the next time it starts
