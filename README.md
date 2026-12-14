# moji

a mobile-first, browser-based editor for emoji art.

## running

moji is plain html, css, and javascript with no build step or dependencies (the gif encoder and the mp4 packer are moji's own). the atkinson hyperlegible font (braille institute, sil open font license 1.1) is bundled in `assets/fonts/` with its license, `OFL.txt`; nothing is loaded from other sites.
serve the folder locally, for example with the command below. opening `index.html` straight from disk mostly works, but some browsers then block the project library (indexeddb) or the gif worker; moji falls back (single autosaved artwork, gif encoding on the page itself) and says so.

```
python3 -m http.server
```

offline support (`sw.js`) needs https or localhost. on localhost it is off by default, so your edits always show; open moji with `?sw=on` to try it, and `?sw=off` to turn it off again and remove moji's cached files (projects and preferences are never touched). moji works from any folder: every path is relative, including the manifest's start url and the service worker's scope, so it can live at a domain's root or in a subfolder (for example github pages).

**releasing a change:** whenever any file moji is made of changes, change `CACHE_VERSION` at the top of `sw.js` (and add new files to its `SHELL` list). that is what tells browsers there is an update; without it, people who have opened moji before keep the previous version.

## first visit

the very first time moji opens, a welcome screen shows what it is before any tools: the moji wordmark, a little composition of overlapping emoji, "a little playground for making things with emojis. arrange them, play with them, and see what happens.", one button, let’s play, and "free to explore. everything stays on your device." it asks for nothing: no account, no permissions, no personal details.

let’s play opens the real canvas and a short intro, one instruction at a time, with the emoji you choose:

1. pick an emoji you like (+ glows).
2. tap anywhere to place it (click, with a mouse). the new emoji is selected straight away.
3. drag the emoji to move it around (the hint adds: pinch to resize, twist to rotate; with a mouse, the corner dot resizes and the top dot rotates). no other button is needed first.

the first real move of the emoji (or got it) ends it, and the canvas is yours; you're still placing, so the next tap on empty space adds another. at step 3 a tap that just misses the emoji places nothing (it says to drag the emoji itself), so trying to move the first emoji never adds a second by accident. skip, or escape, ends it at any step. nothing is added for you: what you make is ordinary artwork with ordinary undo steps. ❓ → ✨ show me around replays it at any time without changing your artwork.

after that, moji opens straight to your most recent project. people who used an earlier version never see the welcome, and someone whose localstorage was cleared but who still has projects never sees it flash by: moji checks the project library first. both are remembered in localstorage (`moji.welcome`, `moji.tutorial`); if localstorage is unavailable, the welcome is skipped.

on an empty artwork, a quiet line near the bottom of the canvas says "tap 🎨 then + to add your first emoji" (or click). it steps aside during the intro, while placing, in the picker and with the timeline open, disappears with your first emoji, and is never exported.

### touch and mouse

moji follows the last input you used, wherever on the page, so a laptop with a touch screen or a tablet with a mouse works either way. with touch, selected emoji get an outline that follows their shape and are resized and rotated with two fingers; with a mouse they get a box with a corner dot (resize) and a top dot (rotate). the intro and help switch their words (tap or click, pinch or handles) to match, and keyboard shortcuts appear in help when a mouse is in use.

### trying an unreleased build on a phone

a phone can open the copy on your computer over your own wi-fi; nothing is uploaded anywhere.

1. serve the folder to your network, not just to the computer: `python3 -m http.server 8000 --bind 0.0.0.0`
2. find the computer's address (mac: system settings → wi-fi → details, or `ipconfig getifaddr en0`) and open `http://<that address>:8000` on the phone, on the same wi-fi.

that is enough to try the creative tools, the library, the timeline, projects, png and gif. it is not a secure context, though (only https and `localhost` are), so browsers turn off what needs one: offline support (the service worker) and, in most browsers, the webcodecs video encoder, so mp4 shows as unavailable there. that's expected over plain http and doesn't mean mp4 is broken.

to test those too, serve the folder over https with a certificate the phone trusts, still on your own network. one way is [mkcert](https://github.com/FiloSottile/mkcert): `mkcert -install` and `mkcert <that address>` make a local certificate authority and a certificate; install the authority's root certificate on the phone (iphone: send `rootCA.pem` to it, install the profile, then turn it on in settings → general → about → certificate trust settings), and serve the folder over https with that certificate and key (any small static server that takes a certificate will do). remove the root certificate from the phone when you're done testing. tunnelling services that put the build on a public address work too, but they send it through someone else's server, so moji's docs don't recommend one.

## phones, the home screen and offline

moji is a website first. it runs in safari, chrome and firefox on iphone and ipad, in chrome on android, and in desktop browsers, with the same creative tools everywhere.

- **the screen:** the canvas fills the visible screen and follows the browser's toolbars as they show and hide (`100dvh`); moji never tries to hide them. controls keep clear of notches, rounded corners and the home indicator, in portrait and landscape. turning the device only re-centers the view: the artwork, its size and history never change.
- **the keyboard:** while typing (emoji search, renaming a project or branch, canvas size), the timeline, picker and panels rise above the keyboard and the field stays in sight. the canvas does not resize or move for it.
- **gestures:** moji handles pinches and two-finger moves on the canvas itself; panels (help, projects, the picker) keep the browser's own pinch zoom. a gesture interrupted by a call, switching apps, rotating or a stray finger ends safely: a move already under way is kept as one undo step and nothing counts as a tap.
- **home screen (optional):** moji can be opened like an app, full screen with its own icon. iphone and ipad: share → add to home screen (in safari; recent chrome and firefox offer it in their share menu too). android: chrome's ⋮ menu → add to home screen or install app. computers: the install icon in chrome's or edge's address bar, or file → add to dock in safari on a mac. firefox on desktop does not install web apps. there is no install prompt; ❓ help → 📲 home screen explains it. opened from the home screen, moji's splash and status bar are midnight blue (`#171F30`), like the browser's toolbar tint.
- **offline:** once moji has been opened online (over https), it keeps its own files on the device and opens and works without a connection: editing, autosave, projects, png, mp4 and gif export, .moji import and export. sharing to other apps may still need the network, depending on the app.
- **updates:** a new version downloads quietly in the background while you work. the open moji keeps running unchanged and says "a new version of moji is ready. it opens the next time you start moji". it is used the next time moji starts, once every moji tab (or the home screen app) has been closed. moji never reloads by itself, so nothing unsaved is lost, and updates never touch your projects.
- **storage between browser and home screen:** where projects live depends on the platform. on iphone and ipad, moji added to the home screen keeps its own projects and preferences, separate from safari's (and from other browsers'), so projects made in one don't appear in the other. on android and computers the installed app normally shares storage with the browser it came from. to move an artwork, open it, export it with 💌 → 📦 editable project, then import it in the other with 👀 → import. adding moji to the home screen never erases or replaces anything. clearing a browser's website data (or removing the home screen app) can erase that context's projects, so keep .moji copies of work you love.

## current features (0.0.6, in progress)

- a 9:16 black canvas on a gray grid workspace. on phones the canvas fills the screen; pinch to zoom out and see all of it.
- touch: pinch to zoom; drag empty space (one finger or two) to pan; tap to select.
- desktop: drag to pan; scroll wheel, trackpad scrolling, or trackpad pinch to zoom around the pointer.
- the checkerboard swatch in canvas properties makes the background transparent (the checks show only while you edit).
- tap the `canvas` label (a round button in the top-left corner while the canvas fills the screen; a label just above the canvas once zoomed out) to change the aspect ratio, set a custom size, or pick a background color (simple swatches, or the color wheel for any color). resizing never moves or scales emoji.
- 🎨 opens a small toolbox, a 4 × 2 grid of labeled tools: creating on the first row (+ add, ✍︎ draw, ↶ undo, ↷ redo), the workspace on the second (🎯 recenter, 🥞 layers, 👀 projects, 💌 export). add, draw, undo and redo are drawn symbols (they read better on navy than ➕ ↩️ ↪️); the rest are emoji.
- the emoji library (+, draw's first time, or change) opens on **explore** the first time and afterwards wherever you left it. five places sit under one search field ("find an emoji"):
  - **explore** ("discover emojis through unexpected connections."): 🎲 lucky draw, then five hand-picked collections shown as little compositions: shimmer and shine, strange little creatures, soft and fluffy, little treasures and building blocks. open one to browse it; ← goes back.
  - **🎲 lucky draw**: "a handful of unexpected emojis. what will you make with them?" eight different emoji from the whole set, the same all day and new each day at local midnight (even with moji open). they are picked on the device from the date; nothing is downloaded or counted. 🎲 shuffle deals another eight; your shuffle stays while you move around the library, close it or reload, until the date changes, and "today’s mix" brings the daily eight back. no scores, streaks or goals: they are simply more emoji to use like any other.
  - **color**: twelve labeled swatches (red, orange, yellow, green, blue, purple, pink, brown, white, gray, black, many colors). inside a color, a row of chips switches colors without going back; the active chip has a check mark and an outline, not just its color.
  - **all**: the familiar categories and the whole set (1,426 emoji), built the first time it is opened.
  - **⭐ favorites** and **🕘 recently used**: hold an emoji anywhere in the library (or right-click it) to add or remove a favorite; it never picks it or closes the library. recently used lists the emoji you really placed or drew with (shared by placing and drawing).
  - search looks through every emoji, wherever you are. clearing it (✕, deleting the text, or escape) returns to the place you were browsing, scrolled where you were. the library always reopens without a search, so an old query never hides ordinary browsing.
  - moji remembers the place, the open collection and color, and the scroll position of each, across closing and reloading. browsing is never an undo step. (a library last left on the old form view, from earlier builds, opens on explore.)
  - on phones the library rises from the bottom: it opens compact on taller phones (drag the handle or tap it to make it taller) and at full height on short ones; × closes it, as do esc and dragging it down. focus returns to what opened it. on wider screens (900 × 560 and up) it opens beside the canvas instead, and the artwork glides into the space left of it if it would be covered, returning when the library closes.
- + opens the emoji library. pick an emoji and you're adding it: creative tools step aside as soon as you start editing.
  - tap empty space to place one more (one undo step); keep tapping to keep placing. nothing is selected meanwhile.
  - tap an emoji and adding stops at once, with that emoji selected (tap it again for its bubble). drag an emoji and adding stops too, and it moves straight away (one undo step). holding where emoji overlap opens the overlap chooser, also ending adding.
  - to overlap emoji, place them close together and drag one onto another.
  - once adding has stopped, a tap on empty space only deselects; nothing is placed, however many times or how fast you tap. new emoji only appear while adding (+ opens the library again, where 🕘 recently used keeps your last emoji; ✍︎ remembers the last emoji you drew with; neither starts by itself).
  - open panels, the bubble and the overlap chooser come before placing: a tap that only closes one of them does nothing else. a drag, a pinch, a second finger or an interrupted touch never places anything.
  - nothing is placed outside the canvas while the canvas fills the screen (it would be hidden there).
- while adding (or drawing), two small circles sit in the bottom right corner, beside the timeline (on the narrowest phones, × sits above the emoji):
  - the emoji in use, with a soft blue glow: tap it to open the library and pick another; you carry on adding (or drawing) with the new one. closing the library keeps the emoji and the tool as they were.
  - **×** (or esc, or + again) stops, changing nothing in the artwork. both circles go away.
  - undo and redo in 🎨 work without stopping. opening the timeline pauses the tool and closing it picks up where you were. selecting something from 🥞 layers or pasting stops it.
- draw turns an emoji into a brush. the first time it opens the picker; after that it remembers the last emoji you drew with (tap the glowing emoji circle to pick another). draw on the canvas with a finger or the mouse, starting on or crossing other emoji too; a tap on an emoji without drawing stops drawing and selects it (moji waits for the finger to move before treating a press as a stroke): a light trace follows you (it is never saved or exported), and when you let go the emoji are spread evenly along the line, by distance, not by speed. a closed shape gets no extra emoji where it closes.
  - hold still at the end of a stroke (about half a second) to tidy it: a wobbly straight line, circle, oval, triangle, rectangle or square (or another simple shape with up to six corners), or a star outline with four to ten points, becomes a clean one, and the trace glows blue. a star is found by its points and dents taking turns round a middle (one test for any number of points); the clean star keeps the drawing's middle, size, turn, number of points and depth of its dents. a drawing that only looks a bit like a star (uneven points, a wobbly turn) keeps its own shape rather than becoming a star or a polygon. drawings that are not clearly one of those keep their own shape, only lightly smoothed. moving on after tidying goes back to freehand. all of this is plain geometry, worked out on the device.
  - a sheet above the timeline then shows the result before anything is added: how many? (a slider with − and +), and upright or follow the path (each emoji turned along the line). keep it adds them all as one group in one undo step, and drawing stops with the drawing selected, ready to move, resize or turn. cancel (or esc, or undo) leaves the artwork exactly as it was and you can draw again; × (or draw again in 🎨) stops.
  - two fingers zoom and pan as usual; a second finger, an interrupted touch or leaving the app mid-stroke draws nothing.
- the canvas label also holds both ways to delete; each shows what it will do and asks first:
  - 🧹 **delete all emoji** clears the canvas in one step (locked and hidden emoji stay). the timeline keeps every moment and undo brings them back. to delete just some, select them and use 🗑️ in their menu.
  - 🗑️ **erase emoji, timeline and branches** starts the project over: every emoji, every moment of the timeline and every branch are erased and the canvas returns to the default 9:16 black. the project keeps its name and its place in 👀 projects. it cannot be undone; the confirmation says so and suggests exporting a 📦 editable project first.
- tapping any button briefly shows its name right next to it.
- 🎯 brings the whole canvas back into view.
- 💌 opens "take your creation with you": 🖼️ image (png), 🎞️ animation (mp4 · gif), 📦 editable project (.moji) (see exporting). emoji may be placed outside the canvas; only the canvas area is exported.
- your project saves automatically in this browser and reopens when you return.

### editing your artwork

- tap an emoji to select it (nothing moves); tap empty space to deselect. drag any emoji or group to move it straight away, selected or not (it becomes the selection; one undo step). the selection always comes first: a tap on it (even where other emoji cover it) opens its bubble, and a drag moves it. locked and hidden emoji can't be dragged; a drag there pans.
- where emoji overlap, hold a finger on them (or right-click, with a mouse) for the overlap chooser: a small list of everything under that spot, front to back, each shown as itself (a group as a little stack of its emoji, and chosen as a whole), with the frontmost and backmost marked. choose one to select it; holding never moves, places or opens the bubble. hidden and locked emoji are left out, as everywhere on the canvas. a right-click on a single emoji selects it and opens its bubble. on touch screens a thin white outline follows the emoji's shape; with a mouse it gets a rounded box (a 1.5px deep jellyfish blue line on a thin white band with a hairline dark edge, so it shows on any background) with small round handles.
- once an emoji is selected you can edit it right away: drag it to move it, put two fingers on it to resize and rotate, or with a mouse drag the corner handle to resize and the top handle to rotate. on touch screens the outline turns blue while you move it and back to white when you let go. the controls fade away while you move things.
- select several: shift-click on desktop; on touch, rest one finger on empty space and tap emoji with another finger.
- the emoji menu is a speech bubble beside the selection (to its side when there is room, otherwise above or below, always clear of the screen edges and the controls; it scrolls if the screen is short), pointing at what it acts on. open it by tapping the selected emoji again (or right-clicking it); a tap anywhere else closes it without doing anything else. there is no floating button on the canvas: the 💬 button at the selection's corner only appears for the keyboard, when tabbed to. each action has a small emoji scene showing what it does, and only actions that apply are shown:
  - duplicate, mirror › (flip side to side, flip upside down: one emoji flips in place, several around their shared center), make a reflection ›, repeat ›, arrange ›, group (two or more), ungroup (a group), delete.
  - arrange › bring forward, send backward, bring to front, send to back; with two or more things selected, line up › (left edges, centers, right edges, tops, middles, bottoms); with three or more, space evenly › (side to side, top to bottom).
  - choices with › open in the same bubble, with ‹ to go back. mirror and arrange keep the bubble open to try again.
- 🗑️ deletes everything selected (a whole group, or just the member picked in the layers panel) in one step; undo brings it back.
- drag to delete: while you move an emoji or group (one finger or the mouse), a 🗑️ appears near the bottom, above the bars there. it lights up red, and what you're dragging fades, when your finger is over it; let go there to delete it, as one undo step that puts it back where it was before the drag. move away first, let go anywhere else, or get interrupted, and it is an ordinary move. it never appears while resizing, turning, pinching, placing or drawing, and it only arms once your finger has been outside it, so a drag that starts near the bottom can't delete by accident.
- make a reflection adds a mirrored copy, side by side or above and below, on the other side of a dotted blue line. drag the line (it is easy to grab anywhere near it) or use the slider, and the copy follows. the original never changes; keep it adds the copy (one undo step) and selects it. unlike mirror, which flips the emoji itself.
- repeat makes copies of the selection, previewed live with a blue dot to drag:
  - in a line: how many (the original counts as the first), spacing and direction; drag the dot to stretch and turn the line. it starts toward the side of the screen with more room.
  - in a grid: across, down, and the space between them; the original is the top-left corner.
  - around a point: how many, distance, and where the middle is; all the same way, or turn around the middle like petals.
  - copies keep the emoji, size, turn, flips and stacking. up to 150 new emoji at once. keep it adds them and groups the whole arrangement (the original and every copy) in one undo step, and selects it, so it moves, resizes and turns as one; ungroup in its bubble gives you the emojis one by one. groups are one level deep, so repeating a group puts every emoji of the arrangement in the one new group. cancel leaves everything as it was.
- line up moves each selected thing (an emoji, or a whole group) so its edge or middle matches, within the selection's own box. space evenly keeps the first and last where they are and evens out the visible gaps between them, in their current order. sizes, turns and groups never change, and each is one undo step.
- while a drawing, repeat or reflection is waiting to be kept, it is only a preview: it is not saved, exported or written to history, and undo, esc, the timeline, another project, export or choosing something else cancels it (nothing is kept silently).

- desktop shortcuts: ⌘C / ctrl+c copies the selection, ⌘V / ctrl+v pastes it (each paste lands a step further away), ⌘D / ctrl+d duplicates it, delete or backspace deletes it.
- undo and redo from the keyboard: ⌘Z / ctrl+z undoes, ⇧⌘Z / ctrl+shift+z or ctrl+y redoes (also on non-latin layouts). they follow the same rules as ↶ and ↷: while a drawing, repeat or reflection is still being adjusted, undo (or redo) cancels it and nothing else; a stroke being drawn is dropped. in text fields (search, renaming a project or branch, canvas size) the browser's own undo applies, and while the timeline is open or something is being dragged the keys do nothing.

### layers

- 🥞 opens the layers panel: every emoji and group, frontmost first. ✕, esc or a tap anywhere outside it closes it (that tap does nothing else).
- tap a row to select that emoji (shift-click adds more on desktop). the eye hides an emoji (hidden emoji don't export); the lock keeps it from being selected, moved or deleted on the canvas.
- groups are folders: tap the arrow to see their members, and select, hide or lock one member without ungrouping.
- drag a row by its grip (≡) to restack it, or into, out of, or between groups. the canvas follows as you drag; escape cancels.
- swipe a row to the left (finger, pen or mouse) and a red delete grows in from its edge; let go past halfway and it stays open. delete removes that emoji, or the whole group (its locked members stay), as one undo step. a tap elsewhere, scrolling, escape or closing the panel puts it away. locked rows don't open: unlock first. with a keyboard, select the row and press ⌫.
- select (in the header) shows a check circle on every row: tap rows to tick them (they are the canvas selection, so both always agree), and the footer counts them. group (two or more) makes an ordinary, editable group and delete removes them, each as one undo step. grouped layers gather where the frontmost of them was, keeping their order. hidden and locked rows can't be ticked. eyes, locks, folders, ≡ and swiping still work meanwhile. done, esc or closing the panel ends it.
- emoji outside the canvas are hidden while the canvas fills the screen, and show faintly once you zoom out. exports always crop to the canvas.

### timeline

- while you create, a small ⏳ timeline pill waits at the bottom. it gives a little bump when a new moment is added. tap it to open the timeline; tap the ⌄ in its corner (or esc, or the pill again) to close it.
- the open timeline shows, from top to bottom:
  - what the moment did, with the real emoji from your artwork: added 🪼, moved 🪼, rotated 🌸, mirrored 🦋, moved 3 emojis, changed background, undo · deleted 🦋. where a record doesn't say which emoji it touched (to front, for example), no emoji is named.
  - the line of moments. drag anywhere along it. the first touch jumps there, then the knob follows your finger, so long histories (hundreds of moments) stay easy to explore. keyboard: arrows step, page up/down jump by tens, home/end go to the first and latest moment.
  - the big ▶️ play button, with quieter ‹ › to step one moment at a time (hold to keep stepping).
  - "45 of 51 moments" (just "45 of 51" on the narrowest phones) and the speed: 0.5×, 1×, 2× or 4×.
  - the sheet is compact (about a fifth shorter than before); play, step, collapse, the line of moments, branches and animate keep touch targets of at least 44px.
  - 🌿 branches and 🎞️ animate.
- looking back is exploring, never editing: nothing is undone, recorded, saved over or added to a branch, and a drawing, repeat or reflection you hadn't kept yet is set aside, not kept. closing the timeline brings back the latest state and your view. if the open timeline would hide the artwork, the view glides it into the space above (beside it on short landscape screens) and returns afterwards.
- starting a project over is no longer in the timeline: it is 🗑️ erase emoji, timeline and branches, in the canvas label.

### branches

- 🌿 branches opens "🌿 branch your ideas!", which explains branches in a sentence and shows each one as a card with a small picture of its latest artwork, its name and its number of moments. the one you're in says "currently exploring".
- 🌱 grow a new branch starts something different from the moment you're exploring. the card shows that moment's picture and says which moment it grows from. your other branches stay exactly as they were. switching to a card opens that branch where it left off.
- rename and delete work as before: the branch you're in can't be deleted, and deleting asks first.
- a project can have up to five branches. at five, the grow button rests and says why, kindly; delete one to grow another.
- the pictures are made on the device from the branch's own history, and kept only in memory until the branch changes.

### animation

- 🎞️ animate (in the timeline) and 💌 → 🎞️ animation open the same "🎞️ bring your creation to life". from 💌 it starts from the whole history; from the timeline the last moment is the one you were exploring.
- layout: on wider screens (860 × 560 and up) the dialog has two columns, the preview and its playback on the left and the moments, speed, format and export on the right, so every change shows in the preview without scrolling. on phones the preview is compact and stays pinned at the top while the settings scroll beneath it (on very short screens it scrolls with them).
- the preview plays the animation exactly as it will be exported: the canvas's own shape, no editing interface, and the background the export will have. the checkerboard only appears for gifs of transparent canvases, to show where the gif is see-through.
- choose your moments: two handles mark where the animation starts and ends. this selects, it doesn't trim: the history never changes. with the handles at moments 15 and 25, the animation starts from the artwork as it was at moment 15 and plays moments 16 to 25. the handles can't cross or swap, and each one says which moment it rests on.
- speed: 0.5×, 1× or 2×, with an estimate of how long the animation lasts. the first moment holds for half a second (at 1×), and the last for a little over a second when the animation repeats or is a video.
- take your animation with you:
  - video · MP4 (smooth, high-quality animation): 30 frames per second, up to 1080p on the short side (1080 × 1920 for a 9:16 canvas), the canvas's own shape. when the canvas is transparent, choose the video's background (black, white, midnight or jellyfish blue); the preview shows it, and the project keeps its transparency. most video players play it once.
  - animated GIF (little animations that can loop): 🔁 repeats forever or ➡️ plays once.
- 💌 export animation makes it on this device, with progress and a cancel button. when it's ready, 📱 share opens the share sheet where the browser can share files (save video or save image puts it in photos; moji never asks for photo library access), and ⬇️ download saves it. nothing is saved before you tap one of them, and cancelling saves nothing.
- a range in which nothing visible changes gets a friendly note instead of an empty file.

❓ (top left) opens quick help: "tap 🎨 then + to add your first emoji", ✨ show me around (the intro, again), and one line per topic (add and edit, emoji menu, layers, timeline and branches, projects, export, canvas, your art, and keyboard with a mouse) that opens to a few details. this readme is the full guide.

## projects

- 👀 in 🎨 shows every project on this device as a gallery. tap one to open it; + new starts a blank 9:16 black canvas named "untitled n".
- ⋯ on a project: rename or delete. delete asks first, naming the project. deleting the open project first opens another one (or a new blank one, if it was the last) and deletes only once that worked; if storage fails, nothing is deleted.
- select (in the gallery's header, next to + new and import) lets you tap several projects and delete them together: the bar at the bottom shows how many are chosen, ☑️ all / none, and 🗑️ delete, which asks first and names them. as with a single delete, the open project is only deleted after moji has opened another one (or a new blank one, if none would be left), and nothing is deleted if storage fails first.
- import (in the gallery) adds a `.moji` file as a new project.
- moji reopens the project you used last.

### backups (.moji)

💌 → 📦 editable project saves the open project as an editable `.moji` file, and import (in the gallery) adds one back as a new project; it never replaces an existing one. the file is json:

```json
{
  "format": "moji-project",
  "version": 1,
  "app": "moji 0.0.6",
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
- moji makes no outside requests: the font and icons are bundled with it. the service worker (`sw.js`) only keeps moji's own files for offline use; it caches no artwork or exports, sends nothing anywhere, and uses no push, sync or background tasks.

## exporting

- 💌 → 🖼️ png downloads a png at the canvas's own size, with full transparency when the background is transparent. where the browser can share files, a 📱 share chip appears for a moment to send it on (to photos, for example); the share sheet decides where it goes.
- 💌 → 🎞️ animation opens the animation (see animation).
  - **mp4:** h.264 video in an mp4 file, 30 fps, made with the browser's own video encoder (webcodecs) and packed into the mp4 by moji's own `js/mp4.js`. the video is the canvas's shape, up to 1920 on the long side and 1080 on the short side, even numbers (h.264 needs them), never cropped or stretched. every frame is drawn from the history, one after the other, so the result doesn't depend on how fast the device is. very long videos (over 10 minutes) are refused; if a device can't make 1080p, moji says so and offers 720p or a gif.
  - **gif:** 480px on the longer side (320px for long animations), 15 frames per second, with identical frames merged. gif allows only 256 colors per frame and no soft transparency: semi-transparent edges become either solid or clear.
- 💌 → 📦 editable project downloads the open project with its history and branches as a .moji file (see backups).
- the encoders are moji's own: `js/gif.js` (run in a worker by `js/gif-worker.js`) and `js/mp4.js`, which writes the mp4 container around the video the browser encodes (about 6 kb, no outside library, no license to track, works offline). nothing is uploaded, converted elsewhere or fetched while exporting.

### mp4 support

mp4 needs the browser's webcodecs video encoder with h.264. where it's missing, the menu says "GIF" instead of "MP4 · GIF" and the video choice says it isn't available; gif always works.

| browser | mp4 | how it was checked |
| --- | --- | --- |
| chrome 159 (mac) | yes, 1080p | exported and checked: real h.264 mp4, right size, 30 fps, right length, plays in chrome, firefox and apple's player |
| firefox 159 (mac) | yes, 1080p | the same checks |
| safari 16.4+ on mac, iphone and ipad, and every browser on iphone and ipad (they use safari's engine) | expected | webcodecs h.264 should be available; not yet tested on a device |
| older browsers without webcodecs | no, gif only | |

## the emoji library's data

`js/emoji-data.js` stays the full catalog (categories and search names). `js/emoji-creative.js` holds only the creative layer, `window.MOJI_CREATIVE = { collections, colors }`, each a list of emoji written as space-separated strings that are matched to the catalog (variation selectors ignored), so names and keywords live in one place. an emoji may be in several collections and colors; one the catalog does not know is skipped. to add a collection, add `{ id, name, note, cover, items }` to `collections` (`cover` places a few emoji on the card: `[emoji, x%, y%, size px, rotation°]`); the file's header comment describes every field. collections are hand-picked (an emoji belongs only if it clearly fits). colors follow what you see first on apple's emoji: an emoji is listed under each color that covers a large, clearly visible part of it (up to two or three), "many colors" holds only emoji where no one or two colors lead, and square sign tiles (keycaps, 🆒, zodiac tiles) are not filed under their background. lucky draw is built in `js/main.js` from the full catalog. other platforms may differ a little; nothing is analysed at runtime and nothing is downloaded.

## look

moji's interface is midnight blue: a softly lit, blue-tinted room that recedes behind the artwork. it is defined once as css custom properties in `css/styles.css`:

- navy, from deep to light: workspace `#171F30` (with a quiet grid in `#243049` and `#1C2639`), floating panels `#232E43` (translucent frosted glass), interactive surfaces `#303E56` (button fills are a blue tint that lands near it), `#3B4A65` raised.
- text and symbols `#DFE7F4`, secondary text `#9BA8BF`.
- jellyfish accents: primary blue `#8BCDF2` (primary buttons, active controls, the glowing emoji circle while adding or drawing, focus rings), lighter `#B5E5FA` (pressed), deeper `#729EE4` (selection lines on the canvas, which must read on any background) and lavender `#B6B5EF`. text on blue is navy `#171F30`. destructive buttons use a softer red, `#FF6B61`.
- the checkerboard for a transparent canvas is a soft light gray (`#EEF1F6` / `#D3D9E3`), so it stays distinct from the navy workspace.

the palette is interface only: your canvas colors, emoji and exports are never changed, and the default canvas stays black. there is no theme switch.

## assets

- `assets/fonts/`: atkinson hyperlegible regular and bold (braille institute), sil open font license 1.1, see `assets/fonts/OFL.txt`.
- the + ✍︎ ↶ ↷ symbols in the toolbox, help and projects are four small svg symbols written into `index.html` (the × that stops adding is inline svg); the 💬 button (keyboard only), the bubble's arrows and the scenes' guides are inline svg or css too (no files, no icon service).
- `assets/icons/`: moji's provisional app icon, an original jellyfish drawn for moji (not a copy of any vendor's emoji artwork), part of moji itself. `icon.svg` and `icon-maskable.svg` are the sources (the maskable one keeps the jellyfish inside the safe zone that launchers may crop to); `icon-32.png`, `apple-touch-icon.png` (180), `icon-192.png`, `icon-512.png` and `icon-maskable-512.png` are exported from them. to replace the icon, edit or swap the svgs, re-export the pngs at the same sizes and names, and change `CACHE_VERSION` in `sw.js`.

## emoji rendering

emoji are drawn with the device's own color emoji font, so they look like apple emoji on iphone, ipad, and mac, and use the platform's own emoji design elsewhere (for example noto on android, segoe on windows). no emoji artwork is bundled.
