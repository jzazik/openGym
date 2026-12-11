/* The iOS keyboard leaves the page displaced.
 *
 * On iOS Safari (and the home-screen PWA) the keyboard does not resize the layout viewport;
 * it scrolls the page so the focused field is visible, even when the body is pinned by an
 * open sheet. When the keyboard goes away again, the scroll it made is not always undone:
 * the layout viewport stays offset inside the screen, everything `position:fixed` — the tab
 * bar, the rest timer — sits where the layout viewport ends, i.e. mid-screen, and the page's
 * first rows hide under the status bar. It stays like that until something scrolls.
 *
 * The exercise picker is where it bites: search, tap "+", the sheet stays open, the keyboard
 * closes — and the sheet's own restore (Modals.jsx) has not run because nothing closed. So the
 * correction lives here, on the window, and fires whenever the keyboard has just gone away or
 * a text field lost focus: if the visual viewport is not where the layout viewport is, ask for
 * the scroll position we already have. iOS treats that as a scroll and realigns the viewports;
 * on every other platform it is a no-op.
 */
const KEYBOARD_MIN_PX = 100
const SETTLE_MS = 350   // the keyboard's dismiss animation; the offset is only wrong after it
const LATE_SETTLE_MS = 600   // slower iOS keyboard dismisses can finish after 350 ms
const FIXED_DRIFT_PX = 24

const isText = el => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)

export function viewportDisplacement(win = window) {
  const vv = win.visualViewport
  if (!vv) return 0
  const offset = Math.abs(vv.offsetTop || 0)
  const scrolledPast = Math.abs((vv.pageTop || 0) - (win.scrollY || 0))
  return Math.max(offset, scrolledPast)
}

export function keyboardOpen(win = window) {
  const vv = win.visualViewport
  if (!vv) return false
  return (win.innerHeight - vv.height) > KEYBOARD_MIN_PX
}

/** Bottom-docked fixed element that should sit flush with the bottom of the screen right now. */
function dockedBottomBar(win) {
  const doc = win.document
  if (!doc?.getElementById) return null
  const noTabbar = !!doc.body?.classList?.contains?.('no-tabbar')
  return doc.getElementById(noTabbar ? 'timer' : 'tabbar')
}

/** True when WebKit stranded a `bottom: 0` fixed bar above the viewport bottom (e.g. `#timer`
 *  mounted on the same tap that blurred an input and started dismissing the iOS keyboard). */
export function fixedBottomDisplaced(win = window) {
  const vv = win.visualViewport
  if (!vv || !vv.height) return false
  const bar = dockedBottomBar(win)
  if (!bar?.getBoundingClientRect) return false
  const rect = bar.getBoundingClientRect()
  if (!(rect.height > 0)) return false
  return (vv.height - rect.bottom) > FIXED_DRIFT_PX
}

/** Force WebKit's compositor to re-anchor fixed bottom bars after a keyboard dismiss. */
function resnapFixed(win) {
  const doc = win.document
  if (!doc?.getElementById) return
  for (const id of ['timer', 'tabbar']) {
    const el = doc.getElementById(id)
    if (!el?.style) continue
    const prev = el.style.bottom
    el.style.bottom = '1px'
    void el.offsetHeight
    el.style.bottom = prev
  }
}

/** Realign the viewports if iOS left them apart. Returns true when a correction was issued. */
export function realign(win = window) {
  if (keyboardOpen(win)) return false
  // Pinched in (the web build allows zoom since 1.4.5): the visual viewport sits inside the layout
  // one because the reader put it there, so there is nothing to correct.
  if ((win.visualViewport?.scale || 1) > 1.01) return false
  const displaced = viewportDisplacement(win) > 1
  const stranded = fixedBottomDisplaced(win)
  if (!displaced && !stranded) return false
  // Never touch a page while a text field has focus — no blur, no scroll, no unpin (issue #242).
  // `keyboardOpen` cannot be trusted mid-animation: both sides of its subtraction move, because
  // the browser chrome collapses while the keyboard comes up. Measured on iOS 26.6 with the
  // keyboard animating in, `innerHeight` fell 684 → 374 while the visual viewport sat at 158,
  // so the difference dropped back under the threshold and the keyboard read as closed about
  // 100 ms after every tap. This used to blur the field there, which is why the login sheet's
  // name and invite-code fields threw the keyboard straight back out.
  // Nothing is lost by standing down: the correction still runs on `focusout`, which is when
  // iOS actually needs it, and the two cases the blur was written for let go of the field
  // themselves — Workout.jsx blurs when a set is ticked, Modals.jsx when a sheet opens.
  if (isText(win.document.activeElement)) return false
  if (bodyPinned(win)) return realignPinned(win)
  const x = win.scrollX || 0, y = win.scrollY || 0
  resnapFixed(win)
  if (stranded && fixedBottomDisplaced(win)) {
    // WebKit drops a same-coordinate scrollTo(x, y) as a no-op; a 1 px nudge forces a scroll
    // commit and snaps stranded `position: fixed; bottom: 0` layers back to the bottom edge.
    win.scrollTo(x, y > 0 ? y - 1 : 1)
  }
  win.scrollTo(x, y)
  return true
}

/** Run `realign` now and after the iOS keyboard dismiss animation settles. Returns a cleanup fn. */
export function settleViewport(win = typeof window !== 'undefined' ? window : null) {
  if (!win?.visualViewport) return () => {}
  const timers = new Set()
  const later = (fn, ms) => { const t = win.setTimeout(() => { timers.delete(t); fn() }, ms); timers.add(t) }
  realign(win)
  later(() => realign(win), SETTLE_MS)
  later(() => realign(win), LATE_SETTLE_MS)
  return () => { timers.forEach(t => win.clearTimeout(t)); timers.clear() }
}

const bodyPinned = win => win.document.body?.style?.position === 'fixed'

/** The same correction while Modals.jsx has the body pinned (`position:fixed; top:-y`): the
 *  document has no scroll range then, so asking for the current position is a no-op and iOS
 *  keeps the offset — the picker sheet left open after the keyboard closed. Let the page scroll
 *  for one call, land it where the pin says it was, and pin it again. */
export function realignPinned(win = window) {
  const b = win.document.body?.style
  if (!b || b.position !== 'fixed') return false
  const top = b.top
  const y = Math.max(0, -parseFloat(top || '0') || 0)
  b.position = ''
  win.scrollTo(win.scrollX || 0, y)
  b.top = top
  b.position = 'fixed'
  return true
}

export function installViewportGuard(win = window) {
  const vv = win.visualViewport
  if (!vv) return () => {}
  let wasOpen = keyboardOpen(win)
  const timers = new Set()
  const later = (fn, ms) => { const t = win.setTimeout(() => { timers.delete(t); fn() }, ms); timers.add(t) }
  const settle = () => {
    realign(win)
    later(() => realign(win), SETTLE_MS)
    later(() => realign(win), LATE_SETTLE_MS)
  }

  const onResize = () => {
    const open = keyboardOpen(win)
    if (wasOpen && !open) settle()
    wasOpen = open
  }
  const onScroll = () => { if (!wasOpen) realign(win) }
  const onFocusOut = e => { if (isText(e.target)) settle() }

  vv.addEventListener('resize', onResize)
  vv.addEventListener('scroll', onScroll)
  win.document.addEventListener('focusout', onFocusOut)
  return () => {
    vv.removeEventListener('resize', onResize)
    vv.removeEventListener('scroll', onScroll)
    win.document.removeEventListener('focusout', onFocusOut)
    timers.forEach(t => win.clearTimeout(t))
  }
}
