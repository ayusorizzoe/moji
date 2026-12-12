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
- [ ] the intro on a fresh install (or after clearing site data): pick an emoji, tap to place it, then drag it straight away, with no other button first
- [ ] place & move: tap empty space a few times quickly (each tap one emoji), drag any of them directly, pinch and twist the selected one, tap the same spot to reach covered emoji; 💬 opens the bubble. no extra emoji appears when a drag starts slightly off
- [ ] tap the bar's emoji → place anywhere (it breathes): tap rapidly on top of an existing emoji, and each tap stacks another. tap it again → place & move
- [ ] ✍︎ draw a circle and hold still: it tidies; keep it / cancel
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
