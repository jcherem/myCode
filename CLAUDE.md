# Comic Layout Master — Codebase Guide

## What this is

`ComicLayoutMaster.jsx` is a single-file React component: a BSP (Binary Space Partitioning) comic-panel layout editor. It runs entirely in the browser with no backend. Users split a canvas into panels, drag images into each panel, adjust colour correction, and export a high-resolution flat image.

No build system lives in this repo — drop the file into any Vite + React + Tailwind CSS v4 project.

**Dependencies (npm)**

```
react react-dom
lucide-react
tailwindcss @tailwindcss/vite   # Tailwind v4 Vite plugin
```

## Architecture

### Module-level (pure, stateless)

| Symbol | Purpose |
|---|---|
| `ROOT_POLY` | Constant unit square in percentage coords `{x,y}` used as the BSP root |
| `calcLayout(node, poly)` | Recursive BSP traversal — returns `{ panels[], lines[] }` |
| `updateProp(node, id, props)` | Immutable tree patch — finds a node by id and merges props |
| `getPolygonPoints(cx,cy,size,sides,aspect)` | Regular polygon in percentage space; `aspect = w/h` keeps it visually circular |
| `getFilterCSS(tint, exp)` | CSS filter string for hue-rotate + brightness |
| `triggerDownload(href, filename)` | Safe anchor download: appends to DOM, clicks, removes, revokes Blob URL |

### Components

**`ResolutionNode`** — sidebar widget for the canvas resolution. Two drag handles (white = scale-locked, blue = free). Local `inputW`/`inputH` string state so typing doesn't snap to `1` mid-entry; commits on blur.

**`ComicGeometryMaster`** (default export) — the full app. Key state:

| State | Type | Notes |
|---|---|---|
| `tree` | BSP node | Serialisable; persisted in JSON export |
| `floatingInsert` | object \| null | Polygon panel that floats above the BSP grid |
| `past / future` | array | Undo/redo stacks (max 30 entries, deep-cloned) |
| `layout` | computed | `useMemo(() => calcLayout(tree, ROOT_POLY), [tree])` |

### Refs used as mirrors

Three `useRef` values shadow their matching `useState` so global `window` listeners can read them without being in the effect's dependency array:

```
treeRef          mirrors  tree
floatingInsertRef mirrors  floatingInsert
hoverNodeRef     mirrors  hoverNode
```

This prevents the `keydown` and `paste` handlers from tearing down and re-registering on every image pan or zoom.

### Event handling notes

- **Wheel zoom** — a single non-passive `wheel` listener on `containerRef` (`{ passive: false }`) replaces per-panel `onWheel` JSX. This is the only way `e.preventDefault()` works reliably in React 17+.
- **Image drag** — `pointermove` / `pointerup` on `window` (added only while a drag is active, removed immediately after).
- **BSP line drag** — same pattern; drag state lives in `dragState`.
- **Insert drag** — `insertDragState`; moves the whole floating polygon.

### Undo / redo

`pushHistory()` deep-clones `{ tree, floatingInsert }` into `past`. Call it once **before** a mutation, not inside `onChange`. Sliders use `onPointerDown={pushHistory}` so one drag = one history entry.

### Export

`exportComic(format)` renders everything onto an off-screen `<canvas>` at full resolution:
1. BSP panels (clipped, with CC filters)
2. BSP divider lines
3. Floating insert polygon (clipped, stroked)
4. Outer border rect
5. Watermark

JSON state is **not** auto-saved alongside image exports. Use the **Guardar JSON** button separately.

## Coordinate system

All geometry lives in percentage space (`0–100`). Conversion to canvas pixels: `pxX = val/100 * canvas.width`. The BSP root is `ROOT_POLY = [{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}]`.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| `Ctrl/Cmd + C` | Copy hovered panel (image + position) |
| `Ctrl/Cmd + V` | Paste to hovered panel (or native image from clipboard) |
| `Ctrl/Cmd + Z` | Undo |
| `Ctrl/Cmd + Shift + Z` / `Ctrl + Y` | Redo |
| `Delete` / `Backspace` | Remove image from hovered panel |
| Scroll wheel | Zoom image inside hovered panel |

## Quick-start test environment

```bash
npm create vite@latest comic-test -- --template react
cd comic-test
npm install lucide-react
npm install -D tailwindcss @tailwindcss/vite

# vite.config.js: add tailwindcss() to plugins
# src/index.css: replace with  @import "tailwindcss";
# src/App.jsx: import ComicGeometryMaster from './ComicLayoutMaster.jsx'; export default ...

cp ../myCode/ComicLayoutMaster.jsx src/
npm run dev
```

## Bug fixes applied (branch `claude/fix-comic-layout-bugs-7I71x`)

| # | Severity | Fix |
|---|---|---|
| 1 | Critical | `URL.createObjectURL` Blob URLs now revoked via `triggerDownload` helper |
| 2 | Critical | `pushHistory` moved from slider `onChange` to `onPointerDown` — one undo entry per drag |
| 3 | High | Download anchor appended to DOM before `.click()` for Firefox/mobile compat |
| 4 | High | `tree` / `floatingInsert` / `hoverNode` removed from keydown effect deps — now via refs |
| 5 | High | `ResolutionNode` lock refs synced via `useEffect` instead of manual assignment |
| 6 | High | Per-panel `onWheel` replaced with single non-passive `containerRef` listener |
| 7 | High | `exportComic` no longer auto-calls `exportJSON` (blocked by popup blocker) |
| 8 | Medium | `calcLayout` wrapped in `useMemo([tree])` and moved to module scope |
| 9 | Medium | `substr` → `substring` (deprecated API) |
| 10 | Medium | ResolutionNode inputs use local string state, committed on blur |
| 11 | Low | `ROOT_POLY` extracted to module-level constant |
| 12 | Low | Temperature CC overlay `fillRect` now covers full canvas (clip handles containment) |
| 13 | Low | `onPointerCancel` added to ResolutionNode drag handles |
