/* ==========================================================================
   moji: creative emoji metadata (0.0.6)

   the library's other ways into the same emoji catalog (js/emoji-data.js):
   five curated collections and colors. this file only refers to emoji;
   names, search keywords and the full catalog stay in emoji-data.js, so
   nothing is duplicated.

   - items are written as one string, emoji separated by spaces. an emoji
     may appear in any number of collections and colors.
   - references are matched to the catalog ignoring U+FE0F (the variation
     selector), so "❄" and "❄️" are the same emoji; multi-codepoint and
     zero-width-joiner emoji (🐦‍⬛) are written whole. an emoji that is not
     in the catalog is skipped when the library loads, so this file can name
     newer emoji before the catalog has them.
   - the catalog has no skin-tone variants; the default (yellow) hands and
     people are what the colors describe.
   - collections are small and hand-picked, not complete classifications:
     an emoji is in one when it clearly has that collection's character.
   - colors describe how an emoji looks, using apple's emoji as the main
     reference: an emoji is listed under a color when that color is a large
     part of what you see, and may be listed under several. not for its name,
     for the color the real thing could have, for a small accent, or for an
     association. emoji look different on apple, google, microsoft and other
     systems, so this is a dependable guide, not an exact measurement.
     "many colors" is for emoji made of several strong colors where no one
     or two of them lead.

   adding a collection: give it an id (stable, lowercase), a name, a short
   note, a cover (a few emoji placed in its card: [emoji, x %, y %, size
   px, rotation deg]) and its items. order here is the order in explore.
   explore's large card is 🎲 lucky draw, built by js/main.js from the
   whole catalog, not from this file. a color needs a swatch (css color)
   and a short sample row for its card.

   data only; it must load before js/main.js.
   ========================================================================== */

(function () {
  'use strict';

  window.MOJI_CREATIVE = {
    collections: [
      {
        id: 'shimmer',
        name: 'shimmer and shine',
        note: 'reflective, see-through and glowing',
        cover: [['🪩', 36, 50, 42, 0], ['🫧', 70, 34, 30, 0], ['🔮', 68, 74, 28, 6], ['✨', 16, 24, 18, 0]],
        items: '🪩 🫧 🪼 🔮 💎 💿 📀 🪞 🧊 🫙 🥂 🎐 🦪 🌈 ✨ 🌟 💫 🌠 🎇 🎆 💡 🏮 🌌',
      },
      {
        id: 'creatures',
        name: 'strange little creatures',
        note: 'odd, wiggly and imaginary',
        cover: [['🦠', 30, 52, 40, -8], ['🦑', 70, 46, 42, 14], ['🐌', 52, 78, 24, 0]],
        items: '🦠 🪸 🦑 🐙 🪼 🐌 🦐 🦞 🦀 🐡 🦂 🕷️ 🐛 🪱 🪲 🦗 🦟 🦎 🦤 🦥 🦇 🦕 🦖 🐉 🦄 👾 👽 👻 🧌',
      },
      {
        id: 'fluffy',
        name: 'soft and fluffy',
        note: 'fur, feathers, fleece and clouds',
        cover: [['☁️', 62, 40, 44, 0], ['🐑', 32, 60, 40, 0], ['🪶', 80, 74, 24, 30]],
        items: '☁️ 🪶 🪽 🐑 🦙 🐇 🐰 🐩 🐹 🐨 🐼 🐻‍❄️ 🧸 🐣 🐥 🐤 🦢 🕊️ 🪿 🦉 🧶 🧣 🧦 🛏️',
      },
      {
        id: 'treasures',
        name: 'little treasures',
        note: 'small, precious and finely made',
        cover: [['🗝️', 34, 52, 38, -20], ['💎', 66, 40, 34, 0], ['🐚', 70, 76, 26, 10]],
        items: '💎 💍 👑 📿 🧿 🪬 🪙 🥇 🏆 🐚 🦪 🔮 🗝️ 🔑 🏺 ⚱️ 🪆 🪭 🪔 🔔 🧭 ⏳ 🕰️ 📜',
      },
      {
        id: 'building',
        name: 'building blocks',
        note: 'simple shapes that fit together',
        cover: [['🟦', 30, 44, 30, 0], ['🔴', 56, 44, 30, 0], ['🔺', 44, 74, 28, 0], ['🟨', 76, 70, 26, 12]],
        items: '🟥 🟧 🟨 🟩 🟦 🟪 🟫 ⬛ ⬜ 🔴 🟠 🟡 🟢 🔵 🟣 🟤 ⚫ ⚪ 🔶 🔷 🔸 🔹 🔺 🔻 💠 🔘 🔳 🔲 ◼️ ◻️ ◾ ◽ ▪️ ▫️ ⭕ ❌ ➕ ✖️ 🧱 🧩',
      },
    ],

    colors: [
      { id: 'red', label: 'red', swatch: '#E5483F', sample: '🍓 🌹 🦞', items: '🍓 🌹 🍒 🍎 🌶️ 🦞 ❤️ 🎈 🍅 🦀 🐞 🍉 🧨 🧧 🚒 🚗 🏮 🛑 ⛔ 🚫 ❌ ⭕ 🔴 🟥 🔺 🔻 💋 🫦 🩸 🌺 🍁 🥊 📕 🧰 🧯 🍷 🥫 ♥️ ♦️ 🀄 💔 ❣️ 💘 🍄 😡 👹 🫀 🚨 🧣 🧲 🪀 ☎️ 🥤 🍟 🎅 🏓 💄 🧱 🫘 🎯 🥩 🌋 🎁 🍕 🥵 🤬 👺 💯 💢 👄 🤶 🥀 🥓 🪆 👠 ⛑️ 📮 📌 📍 ⛩️ ♨️ 🏎️ ⏰ ❗ ❓ ‼️ ⁉️ ㊗️ ㊙️ 🚩 💌 🍿' },
      { id: 'orange', label: 'orange', swatch: '#F28A2E', sample: '🍊 🦊 🎃', items: '🍊 🥕 🎃 🦊 🧡 🟠 🟧 🔶 🔸 🐅 🐯 🦧 🦐 🍑 🥭 🏀 🍁 🍂 🔥 🌅 🌇 🦺 🛟 🍤 🐱 🐆 🍹 🪸 🏵️ 🦁 🐈 🍠 🎸 🩳 💥 🐹 📙 🥉' },
      { id: 'yellow', label: 'yellow', swatch: '#F6CF45', sample: '🍋 🌻 🐤', items: '🍋 🌻 🌼 ⭐ 🌟 💛 🟡 🟨 🍌 🌽 🧀 🐤 🐥 🐣 🐝 ⚡ 🌞 ☀️ 🌕 🌝 🔆 🔅 🧽 🏆 🥇 🪙 👑 🔱 ⚜️ 📒 ✨ 💫 🌙 🌛 🌜 🍯 🧈 🍍 🚕 🐆 🦒 ⚠️ 🚸 🎗️ 🔔 🎷 🎺 🔑 🔒 📀 🎾 🥎 🍟 🐠 😀 😃 😄 😁 😆 😅 😂 🙂 🙃 😉 😊 😇 😍 🤩 😎 🥳 🫠 🤗 😴 🥹 👍 👏 🙌 👋 ✋ 🪐 🤠 🍳 🎁 🍕 🤣 🥰 😘 😗 ☺️ 😚 😙 🥲 😋 😛 😜 🤪 😝 🤑 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 🤥 😌 😔 😪 🤤 🤒 🤕 🤧 🥴 😵 🤯 🥸 🤓 🧐 😕 😟 🙁 ☹️ 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😠 🫢 🫣 🫡 🫤 🫨 😺 😸 😹 😻 😼 😽 🙀 😿 😾 🤚 🖐️ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 🖕 👇 ☝️ 👎 ✊ 👊 🤛 🤜 👐 🤲 🤝 🙏 ✍️ 💅 💪 🦵 🦶 👂 🦻 👃 🫱 🫲 🫳 🫴 🫷 🫸 🫰 🫵 🫶 👶 🧒 👦 👧 🧑 👱 👨 🧔 👩 🧓 👴 👵 😷 🐡 🌮 🍮 🍺 🍻 🏅 💡 ✏️ 🔓 🌠 🌒 🌓 🌔 🌖 🌗 🌘 🌤️ ⛅ 🌥️' },
      { id: 'green', label: 'green', swatch: '#5DBA62', sample: '🍀 🐸 🌵', items: '🍀 ☘️ 🌿 🌱 🪴 🌲 🌳 🌴 🌵 🍏 🥝 🥑 🥦 🥬 🥒 🫑 🫛 🐸 🐢 🦎 🐊 🐍 🦖 🦕 🐉 🐲 💚 🟢 🟩 🍃 🎄 🎋 🍐 🍈 🍉 🫒 🧩 🦗 🐛 🦚 🤢 🤮 ♻️ 🔋 💵 🧪 🦠 🎍 🌍 🌎 🌏 📗 🍵 🍾 🎾 🔫 🍡 🍍 🥗 🧟 🗽 🦆' },
      { id: 'blue', label: 'blue', swatch: '#4A8FE2', sample: '🪼 🦋 🫐', items: '🪼 🦋 🫐 🧿 💎 🌊 🪣 🐳 🐋 🐬 🐟 💙 🔵 🟦 🔷 🔹 💧 💦 🧊 🩵 🌀 🧢 👖 👕 🐠 🌍 🌎 🌏 🫧 💠 🚙 🌌 💺 🥶 📘 💤 🥏 🦈 ❄️ 🎽 🛋️ 🦚 🗻 🌃 🌉' },
      { id: 'purple', label: 'purple', swatch: '#9A6AD3', sample: '🍇 🔮 🪻', items: '🍇 🍆 💜 🟣 🟪 🔮 ☔ 🌂 ☂️ 🪻 🦄 😈 👿 👾 🌌 🍠 🫐 🐙 💟 🦑 🌆' },
      { id: 'pink', label: 'pink', swatch: '#F28DB2', sample: '🌸 🦩 🎀', items: '🌸 🩷 💗 💖 💕 💞 💓 💝 💘 💟 🎀 🦩 🐷 🐖 🐽 🌷 🪷 💮 🌺 🍑 🍥 🍡 🐙 🦐 🪸 👛 🩰 🧠 👅 🫁 🏩 🪭 🦄 🧼 🌂 💒 🫦 🍬 🦑 🎂 🐮 🪱' },
      { id: 'brown', label: 'brown', swatch: '#9A6A44', sample: '🐻 🌰 🍪', items: '🤎 🟤 🟫 🐻 🐒 🐵 🐴 🐎 🦌 🦫 🐿️ 🦔 🦉 🦅 🐌 🍂 🌰 🥔 🥜 🍞 🥐 🥖 🥨 🥯 🧇 🥞 🍪 🍫 🍩 🥥 🪵 🧱 🏺 🪘 🎻 🪕 🎸 🪑 🧸 🦘 🦬 🐂 🐪 🐫 🦥 🦦 🐗 🍖 🍗 ☕ 🧉 🫘 🫚 🪹 🪺 🏈 🪃 🧺 💼 👜 🥾 👞 🛖 💩 🦃 🪳 🐕 🐶 🦣 🤠 🌋 🦒 🙈 🙉 🙊 🦮 🫎 🧅 🫓 🍔 🧆 🍘 🥧 🧋 🥮 👢 📦 🚪 ⚰️ 🦆 🥉' },
      { id: 'white', label: 'white', swatch: '#F3F5FA', sample: '☁️ 🐑 🕊️', items: '🤍 ⚪ ⬜ ◻️ ◽ ▫️ ☁️ ❄️ ☃️ ⛄ 🐑 🐇 🐰 🕊️ 🦢 🐐 🦙 🐩 🦷 🦴 💀 ☠️ 👻 🥚 🍚 🍙 🥛 🍦 🍥 🧻 💮 🧄 🍶 🏐 ⚾ ⚽ 🐼 🐧 🐄 🦓 🦨 🎳 🗻 🏔️ 🧊 💭 💬 🌨️ 🪽 🥼 🎲 🍳 🦄 🫧 🥥 🍄 🎯 🍡 🎹 🎂 😷 🤡 💨 🗨️ 🗯️ 👀 👁️ 🐏 🐔 🐚 🌦️ 🌬️ 🍰 🥋 🚑 🚽 🏳️ 💌 🐮 🌤️ ⛅ 🌥️ 🍿 🏁' },
      { id: 'gray', label: 'gray', swatch: '#98A1B1', sample: '🐘 🪨 ⚙️', items: '🩶 🐘 🐀 🐁 🐭 🐺 🦏 🦛 🐨 🦈 🦭 🪨 🗿 🔩 ⚙️ 🔧 🔨 🪛 🪚 🗜️ ⛓️ 🔗 🥄 🍴 🔪 🗡️ ⚔️ 🪝 📎 🖇️ ✂️ 🌩️ 🌧️ 🌑 🌚 🦡 🦝 🐃 🗑️ 🛰️ 🪦 🔈 🔉 🔊 📡 💿 🥈 🎙️ 🎤 👽 🤖 🛞 🦍 🐬 🕸️ ⚱️ 🧲 🪤 🔬 🏗️ 🐦 🪩 🦾 🦿 👤 👥 🗣️ 🫂 👣 ⛈️ 🫏 🪿 🦪 ⛰️ 🌒 🌓 🌔 🌖 🌗 🌘' },
      { id: 'black', label: 'black', swatch: '#0B0F18', sample: '🎱 🕷️ 🎩', items: '🖤 ⚫ ⬛ ◼️ ◾ ▪️ 🎱 🕷️ 🐦‍⬛ 🦍 🎩 🕶️ 🎥 🎹 ♠️ ♣️ ♟️ 🎬 💣 🕳️ 🌑 🐧 🐼 🦨 🦓 🛞 🥷 🦇 🕴️ 🖋️ ✒️ 🎓 🕹️ 📷 📹 🐜 🪲 🏴 ⚽ 🐄 🐞 🎮 💻 📱 🔌 🐝 🐾 🕋 📲 📼 🏴‍☠️ 🏁' },
      { id: 'multicolor', label: 'many colors', swatch: 'conic-gradient(from 20deg, #E5483F, #F28A2E, #F6CF45, #5DBA62, #4A8FE2, #9A6AD3, #F28DB2, #E5483F)', sample: '🌈 🦜 🪅', items: '🌈 🦜 🪅 🍭 🎨 🎉 🎊 🪁 🎠 🎡 🎪 🎆 🎇 🎴 🎰 🃏 🎏 🗺️ 🍱 🐓 💐 🏳️‍🌈' },
    ],

  };
})();
