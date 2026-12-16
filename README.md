# moji

a little playground for making things with emojis. arrange them, play with them, and see what happens.

moji is a mobile-first emoji art editor that runs in the browser. there is nothing to install and no account to make: open it, pick an emoji and start placing. everything stays on your device.

**try it:** [ayusorizzoe.github.io/moji](https://ayusorizzoe.github.io/moji/)

## what you can make

- **emoji art** on a canvas of any shape (9:16 to start, square, wide or a custom size), on any background color or a transparent one.
- **drawings made of emoji:** draw a line with your finger and moji spreads an emoji evenly along it. hold still at the end and a wobbly circle, square, triangle or star becomes a clean one.
- **patterns and arrangements:** duplicate, flip, mirror, array in a line, a grid or around a point, group, line up and space evenly, reaching as far beyond the canvas as you like. optional 🧲 snapping centres things on the canvas and turns them in 15° steps.
- **dense compositions:** select more by drawing loops around overlapping emoji, open a group to change part of it without taking it apart, and tell groups apart by their real shape in the layers.
- **layers:** stack, lock, hide and reorder emoji.
- **animations:** the timeline remembers every step, so your artwork can play back the way it was made. branches let you try another direction without losing the first.
- an **emoji library** to browse by collection and color, with search, favorites and a fresh lucky draw every day.

## how to use it

1. tap 🎨 for the tools, then **+ add** and pick an emoji.
2. tap the canvas to place it, as many times as you like. the glowing circle above the timeline shows the emoji you're adding; tap it to pick another, or **×** to stop.
3. drag any emoji to move it. pinch to resize and twist to rotate (with a mouse, use the dots on its corner and top). tap a selected emoji for its menu of creative tools. the pill above the timeline shows what is selected; its **×** steps back out.
4. **✍︎ draw** works the same way: draw with your finger, then keep the result or cancel it.
5. **↶ undo**, **↷ redo**, the **⏳ timeline** and **🌿 branches** take you back to any moment.
6. **💌 export** saves a png image, an mp4 or gif animation, or an editable `.moji` project.

❓ in the top-left corner opens a short help guide, and ✨ show me around replays the intro. on a computer, help also lists keyboard shortcuts.

## storage and privacy

your art belongs to you. moji has no accounts, no tracking, no analytics, no cookies and no uploads, and it loads nothing from other sites.

- projects save automatically in your browser's storage on this device. 👀 projects lists them.
- your artwork only leaves moji when you export or share it.
- clearing your browser's website data can erase your projects, so export a `.moji` copy of work you want to keep. 👀 projects → import brings it back.
- on iphone and ipad, moji added to the home screen keeps its own projects, separate from the browser's.

## home screen and offline

moji can be added to the home screen (share → add to home screen on iphone and ipad, or install app in chrome) and then opens full screen like an app. once it has been opened online, it also works offline. new versions download in the background and open the next time moji starts; moji never reloads while you work.

## browsers

moji works in current versions of **chrome**, **firefox** and **safari**, on phones, tablets and computers. every browser on iphone and ipad uses safari's engine.

- mp4 export needs the browser's built-in video encoder (webcodecs). where it's missing, gif export is always available.
- emoji are drawn with your device's own emoji font, so they look like apple emoji on apple devices and use each platform's own design elsewhere. emoji newer than your system may appear as empty boxes.

## running it yourself

moji is plain html, css and javascript with no build step and no dependencies. serve the folder with any static server, for example:

```
python3 -m http.server
```

then open `http://localhost:8000`. on localhost, offline support is off unless you open moji with `?sw=on` (`?sw=off` turns it off again and removes moji's cached files, never your projects).

**releasing:** the version lives in three places that must match: the top entry of `CHANGELOG.md`, `APP_VERSION` in `js/main.js`, and `CACHE_VERSION` in `sw.js`. changing `CACHE_VERSION` is what tells browsers there is an update. new files must also be added to the `SHELL` list in `sw.js`.

## credits and licenses

- **font:** [atkinson hyperlegible](https://www.brailleinstitute.org/freefont/) by the braille institute, under the sil open font license 1.1. it is bundled in `assets/fonts/` with its license, `OFL.txt`.
- **emoji:** drawn by your device's emoji font. moji bundles no emoji artwork.
- **app icon:** an original jellyfish drawn for moji.
- the gif encoder and mp4 writer are moji's own. no third-party code is included.

see [CHANGELOG.md](CHANGELOG.md) for the history of every version.
