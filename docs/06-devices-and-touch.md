# 06 — Devices, Touch, and UX Contracts

Tablets were a day-one requirement, so these rules are constraints on the canvas layer from
Phase 3 onward — not a retrofit.

## 1. Input model

One code path: **Pointer Events** (`pointerdown/move/up/cancel`) with
`canvas.setPointerCapture(e.pointerId)` and CSS `touch-action: none` on the canvas.
Mouse, trackpad, pen and finger all produce the same events.

Explicitly rejected: `mousedown`/`touchstart` pairs (double-fire bugs), `click` for map
interaction (300 ms delay on older iOS), hover-only affordances.

## 2. Gestures

| Gesture | Result |
|---|---|
| Wheel / trackpad scroll | Zoom at cursor |
| One-finger drag on empty map | Pan |
| One-finger drag on own token | Move token (GM: any token) |
| Two-finger pinch | Zoom about the midpoint |
| Two-finger drag | Pan |
| Double-tap empty map | Zoom to fit (wall tool: finish the stroke) |
| Long-press (480 ms) | Context menu (GM: token/wall actions) |
| Right-click / ctrl-click | Context menu (desktop) |
| Two-finger tap | Same as long-press (iOS-friendly alternative) |
| Tap (wall tool) | Add a point / select a stroke / tap a `+` to insert a point |
| Drag a vertex handle (wall tool) | Move that vertex, snapped |

Gesture arbitration: the first `pointerdown` decides the mode for that pointer stream; a second
pointer arriving within 300 ms cancels any token drag and switches to pinch. Dragging a token
never pans the map, and panning never moves a token.

## 3. Hit targets and fat fingers

- Token hit radius = `max(24 px, screenRadius)` in **screen** space, independent of zoom.
- Wall/vertex handles: 12 px, scaled ×1.35 (≈ 16 px) on coarse pointers (`pointer: coarse`).
  Door toggle handles: 14 px (≈ 19 px on coarse pointers).
- Toolbar buttons: ≥ 44 × 44 CSS px.
- Destructive GM actions (delete token, end session) require a second tap, never a long-press.
  The first tap arms the control ("Tap again to confirm"); it disarms after 3 s. The desktop
  `Del` key is immediate.

## 4. Layout

- `100dvh` (not `100vh`) + `env(safe-area-inset-*)` for notches.
- No hover-only controls: any hover affordance has a tap equivalent. Keyboard-only wall
  actions (Enter, Esc, undo) have buttons in the wall panel, so drawing works on a tablet.
- Panels (roster, token sheet) become bottom sheets under 900 px width.
- Pinch-zoom must not be intercepted at the page level (`touch-action: none` only on the canvas,
  never on the whole document).
- Text ≥ 14 px; contrast ≥ 4.5:1 (WCAG AA) for anything a player must read in a dark room.

## 5. iOS/Safari specifics

| Issue | Handling |
|---|---|
| Canvas area/memory limits (tab kill) | Tiled maps, DPR capped at 2, texture budget guard, unload off-screen scenes |
| `getDisplayMedia` unavailable | GM is on desktop; the share button is disabled with an explanation on tablets, which only watch (`ontrack`) |
| Video autoplay | The shared-screen `<video>` is `muted playsinline autoplay`, which iOS allows without a gesture |
| WebGL context loss on backgrounding | `webglcontextlost` → rebuild renderer from state, restore camera |
| Audio requires a gesture | Dice/UI audio unlocked on first tap, never on load |
| `100vh` includes browser chrome | `dvh` + safe-area insets |
| Momentum scroll steals drags | `touch-action: none`, `overscroll-behavior: none` on canvas |
| Double-tap zoom on controls | `touch-action: manipulation` on buttons |

## 6. Performance targets

| Metric | Desktop | iPad (2022+) |
|---|---|---|
| Frame rate, 100 tokens + 12 lights | 60 fps | ≥ 40 fps |
| Initial JS (gzip) | < 350 KB | same |
| Dice module (lazy) | ≈ 600 KB gzip, loaded on first roll | same |
| Time to interactive map | < 2 s broadband | < 3 s |
| Texture memory | < 256 MB | < 128 MB |
| Battery | — | prefer 40 fps cap over 60 when on battery (`prefers-reduced-motion` respected) |

Techniques: single Pixi `Application`, static map as one texture (or tiles > 4096 px), grid drawn
once per zoom level, lighting recomputed only on change, `requestAnimationFrame` idle when
nothing is moving, dice canvas only mounted while rolling.

## 7. Accessibility and keyboard (desktop)

| Key | Action |
|---|---|
| `Space` + drag | Pan (alternative to middle-mouse) |
| `+` / `-` / `0` (or `F`) | Zoom in / out / fit |
| `G` | Toggle grid |
| `L` | See what players see (GM lighting preview) |
| `I` | Light tool (GM): tap to place, drag to move, `Del` to delete the selected light |
| `W` | Wall tool (GM) |
| `E` | Darkness eraser (GM) |
| `T` / `V` | Select-and-move tool |
| `Enter` | Finish the wall stroke |
| `Backspace` (wall tool) | Remove the last draft point, or delete the selected stroke |
| `Alt` held (wall tool) | Place points without snapping |
| `Ctrl/⌘ Z`, `Ctrl/⌘ ⇧ Z` or `Ctrl Y` | Undo / redo wall edits (GM) |
| `M` | Measure |
| `R` | Open the dice tray and focus the formula field |
| `Esc` | Cancel current tool / close panel |
| `Del` | Delete selection (GM) |

Reduced motion: no dice tumble, no door swing animation, no token easing — results appear
immediately. Not a degraded experience, just a quieter one.

## 8. Testing matrix (manual, per milestone)

| Device | Browser | What |
|---|---|---|
| MacBook | Chrome | GM: full toolkit, screen share |
| MacBook | Safari | GM + player: CSS/video quirks |
| iPad | Safari | Player: pinch, long-press, texture limits, backgrounding |
| Android tablet | Chrome | Player: pointer + touch parity |
| iPhone | Safari | Join + vote/chat + token nudge (not a primary play surface) |

Automated: Playwright with `hasTouch: true` and device descriptors for one iPad viewport; assert
that pan/pinch do not move tokens and that long-press opens the menu.
