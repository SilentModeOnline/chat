# SilentMode Chat — Example Colour Schemes

SilentMode Chat supports custom themes via the `/colour` command (alias: `/color`). Colour schemes are persisted locally in both the web client (`localStorage`) and the CLI client (`~/.cipherchat.json`).

## How to Apply a Scheme

1. Click the **Copy** button on any code block below.
2. Paste directly into the SilentMode Chat input bar (web or CLI) and press **Enter**.
3. To return to the default dark theme at any time, run:

```text
/colour reset
```

> **Building your own:** Run `/colour basic-template` or `/colour full-template` inside the app to inspect all supported keys. All custom schemes require strict double-quoted JSON and `#rrggbb` hex colours.

---

## Dark Mode Schemes

### 1. Midnight Amber (CRT Phosphor)
Warm charcoal background with retro amber phosphor borders and soft golden text.

![Midnight Amber (CRT Phosphor) preview](previews/midnight-amber.svg)

```text
/colour {"bg":"#0d0a07","text":"#ffb84d","borders":"#d98218","main-bg":"#0d0a07","main-text":"#ffd180","status-bg":"#1a130b","status-text":"#ffb84d","input-bg":"#140f09","input-text":"#ffe0a3","muted-text":"#8c6a3e","system-text":"#c49a5c","error-text":"#ff5252","palette":["#ff6b6b","#ff9f43","#feca57","#d4ff59","#48dbfb","#1dd1a1","#54a0ff","#a29bfe","#ff9ff3","#ff7979","#00d2d3","#7bed9f","#70a1ff","#f6e58d","#ffbe76","#e056fd"]}
```

### 2. Neon Volt (High-Contrast Black & Yellow)
Pure `#000000` background with sharp neon yellow borders, bright yellow text, and vivid handle colours.

![Neon Volt (High-Contrast Black & Yellow) preview](previews/neon-volt.svg)

```text
/colour {"bg":"#000000","text":"#fff466","borders":"#ffe600","main-bg":"#000000","main-text":"#fff466","status-bg":"#0a0a00","status-text":"#ffe600","input-bg":"#000000","input-text":"#ffffff","muted-text":"#99903d","system-text":"#d6cb5c","error-text":"#ff3355","palette":["#ff3b5c","#ff8c00","#ffe600","#b8ff00","#00ff9d","#00e5ff","#33a1ff","#9d6bff","#ff4dff","#ff66a3","#00ffd5","#76ff03","#66c2ff","#ffd54f","#ff6e40","#e040fb"]}
```

### 3. Matrix Phosphor (Classic Green)
Deep green-tinted black canvas with crisp phosphor green borders and terminal-style text.

![Matrix Phosphor (Classic Green) preview](previews/matrix-phosphor.svg)

```text
/colour {"bg":"#030a05","text":"#7dff9b","borders":"#00c853","main-bg":"#030a05","main-text":"#a8ffbc","status-bg":"#07170c","status-text":"#00e676","input-bg":"#051209","input-text":"#ccffd8","muted-text":"#3d7a4f","system-text":"#5cb874","error-text":"#ff5252","palette":["#ff6b6b","#ffa94d","#ffe066","#a9e34b","#40c057","#20c997","#22b8cf","#4dabf7","#748ffc","#9775fa","#da77f2","#f783ac","#63e6be","#c0eb75","#ffd43b","#ff8787"]}
```

### 4. Nordic Slate (Arctic Dark)
Low-glare dark slate panels accented with frosty cyan borders and clean off-white text.

![Nordic Slate (Arctic Dark) preview](previews/nordic-slate.svg)

```text
/colour {"bg":"#1d2129","text":"#e5e9f0","borders":"#88c0d0","main-bg":"#242933","main-text":"#eceff4","status-bg":"#2e3440","status-text":"#88c0d0","input-bg":"#2e3440","input-text":"#eceff4","muted-text":"#7b88a1","system-text":"#a3b1cc","error-text":"#bf616a","palette":["#eb6f77","#d08770","#ebcb8b","#a3be8c","#8fbcbb","#88c0d0","#81a1c1","#b48ead","#f28fad","#f8bd96","#fae3b0","#abe9b3","#89dceb","#96cdfb","#ddb6f2","#f5c2e7"]}
```

### 5. Dracula Dusk (Violet Dark)
Deep twilight slate with bright violet borders, pink status text, and pastel-vivid handles.

![Dracula Dusk (Violet Dark) preview](previews/dracula-dusk.svg)

```text
/colour {"bg":"#191a24","text":"#f8f8f2","borders":"#bd93f9","main-bg":"#21222c","main-text":"#f8f8f2","status-bg":"#282a36","status-text":"#ff79c6","input-bg":"#282a36","input-text":"#f8f8f2","muted-text":"#6272a4","system-text":"#8be9fd","error-text":"#ff5555","palette":["#ff5555","#ffb86c","#f1fa8c","#50fa7b","#8be9fd","#bd93f9","#ff79c6","#ff6e6e","#ffd180","#d6ff80","#69ff94","#a4ffff","#d6acff","#ff92df","#7aa2f7","#bb9af7"]}
```

### 6. Crimson Stealth (Obsidian Red)
Near-black obsidian panels framed in crimson with subtle rose-tinted status and input bars.

![Crimson Stealth (Obsidian Red) preview](previews/crimson-stealth.svg)

```text
/colour {"bg":"#090809","text":"#f2e9e9","borders":"#d93848","main-bg":"#0d0b0c","main-text":"#f5f0f0","status-bg":"#181113","status-text":"#ff5c6c","input-bg":"#140e10","input-text":"#ffffff","muted-text":"#8c6d71","system-text":"#c49ba0","error-text":"#ff3b3b","palette":["#ff595e","#ff924c","#ffca3a","#c5ca30","#8ac926","#52a675","#1982c4","#4267ac","#6a4c93","#b5539e","#ff758f","#ffb703","#38b000","#00bbf9","#9b5de5","#f15bb5"]}
```

---

## Light Mode Schemes

*(All light mode palettes use deepened, high-contrast handle colours for clear legibility on bright backgrounds.)*

### 7. Paper & Ink (Minimal High-Contrast Light)
Pure white background, dark charcoal borders, and sharp black text for maximum daylight clarity.

![Paper & Ink (Minimal High-Contrast Light) preview](previews/paper-ink.svg)

```text
/colour {"bg":"#ffffff","text":"#111111","borders":"#222222","main-bg":"#ffffff","main-text":"#111111","status-bg":"#f4f4f4","status-text":"#111111","input-bg":"#fafafa","input-text":"#111111","muted-text":"#666666","system-text":"#444444","error-text":"#c92a2a","palette":["#c92a2a","#d9480f","#b86b00","#5c940d","#2b8a3e","#087f5b","#0b7285","#1864ab","#364fc7","#5f3dc4","#862e9c","#a61e4d","#8c3b00","#005f73","#6d28d9","#be123c"]}
```

### 8. Solarized Cream (Warm Parchment)
Gentle warm sand background designed to cut eye strain during long daytime sessions.

![Solarized Cream (Warm Parchment) preview](previews/solarized-cream.svg)

```text
/colour {"bg":"#fdf6e3","text":"#073642","borders":"#93a1a1","main-bg":"#fdf6e3","main-text":"#073642","status-bg":"#eee8d5","status-text":"#586e75","input-bg":"#eee8d5","input-text":"#073642","muted-text":"#657b83","system-text":"#586e75","error-text":"#dc322f","palette":["#dc322f","#cb4b16","#b58900","#6b8e23","#2e7d32","#2aa198","#007791","#268bd2","#3f51b5","#6c71c4","#8e24aa","#d33682","#9c4221","#00695c","#5e35b1","#ad1457"]}
```

### 9. Nord Snow (Cool Frost Light)
Soft icy grey-blue surfaces paired with steel-blue borders and deep slate typography.

![Nord Snow (Cool Frost Light) preview](previews/nord-snow.svg)

```text
/colour {"bg":"#eceff4","text":"#2e3440","borders":"#5e81ac","main-bg":"#f5f7fa","main-text":"#2e3440","status-bg":"#e5e9f0","status-text":"#2e3440","input-bg":"#e5e9f0","input-text":"#2e3440","muted-text":"#616e88","system-text":"#4c566a","error-text":"#bf3b48","palette":["#bf3b48","#c45b2c","#a67200","#55822b","#2f7d4d","#1c7c7d","#2a6f97","#3b5998","#4c4c9d","#72499e","#9c3b83","#b53363","#8a4b2a","#1b6b80","#5a4fcf","#9e2a4b"]}
```

### 10. Matcha Paper (Botanical Light)
Pale sage-cream backdrop framed in forest green with deep pine text.

![Matcha Paper (Botanical Light) preview](previews/matcha-paper.svg)

```text
/colour {"bg":"#f3f7f0","text":"#1b3a2b","borders":"#2d6a4f","main-bg":"#f8faf6","main-text":"#1b3a2b","status-bg":"#e6efe2","status-text":"#1b4332","input-bg":"#ebf2e8","input-text":"#1b3a2b","muted-text":"#5c7a69","system-text":"#3b614d","error-text":"#bc2c2c","palette":["#b83227","#c85519","#a37000","#4d7c0f","#1f7a4c","#0d7377","#0e6ba8","#2b4c9b","#4e3ca6","#7a2e98","#a6266b","#9e2a2b","#8c5319","#146c60","#3f51b5","#8f1d4a"]}
```

### 11. Rose Quartz (Editorial Blush Light)
Warm blush paper tones accented with deep berry borders and dark plum text.

![Rose Quartz (Editorial Blush Light) preview](previews/rose-quartz.svg)

```text
/colour {"bg":"#fbf4f6","text":"#2d1b24","borders":"#a8325a","main-bg":"#fffafb","main-text":"#2d1b24","status-bg":"#f4e4e9","status-text":"#7a1f3d","input-bg":"#f7eaee","input-text":"#2d1b24","muted-text":"#855e6d","system-text":"#6b3f51","error-text":"#c81d25","palette":["#c81d25","#c8501c","#9e6b00","#4d7c0f","#1e7a48","#0d7377","#11679e","#2c4ca0","#5835a8","#83259c","#b51763","#8f1d3f","#8c4318","#006666","#6930c3","#a4133c"]}
```

### 12. Blueprint Daylight (Technical Indigo)
Crisp pale sky canvas with cobalt-blue borders and dark navy ink.

![Blueprint Daylight (Technical Indigo) preview](previews/blueprint-daylight.svg)

```text
/colour {"bg":"#eef4fb","text":"#0f1d36","borders":"#1d4ed8","main-bg":"#f7faff","main-text":"#0f1d36","status-bg":"#dfeaf8","status-text":"#1e3a8a","input-bg":"#e6effa","input-text":"#0f1d36","muted-text":"#52678a","system-text":"#334e7d","error-text":"#c92a2a","palette":["#c92a2a","#c84e0f","#9e6d00","#4b7f11","#1e7a3f","#09757a","#0b68a3","#1d4ed8","#4338ca","#6d28d9","#932494","#b81d5c","#8a4200","#00607a","#5b21b6","#9f1239"]}
```