/**
 * dsh-plugin-option-wheel-sidebar — Client half.
 *
 * Replaces the shipped workspace/session browsing region (`sidebar.workspaces`)
 * with a two-level OptionWheel: the left wheel lists workspace folders, the
 * right wheel lists the sessions inside the folder the left wheel highlights.
 *
 * Selection semantics: scrolling, dragging and a single click only move the
 * highlight. Double-clicking the centred option (or pressing Enter on the
 * focused wheel) opens it directly; the footer button is kept as a fallback.
 * The double-click is detected on the wheel layer rather than on each row,
 * because the first click re-centres the wheel and the row slides out from
 * under the pointer before the second click lands.
 *
 * Constraints worth knowing before editing:
 *
 * 1. This is one `sidebar.workspaces` occupant. The slot is `single`, so this
 *    entry shadows the shipped WorkspaceBrowser (replaceRisk:
 *    shadows-shipped-ui). The slot registry gives a dynamically registered
 *    entry a LOWER effective priority than the shipped one, which makes it the
 *    winner — so this entry deliberately passes no `priority`. It also declares
 *    NO children: ui-workspace's own declaration keeps
 *    `sidebar.workspaces.session.row.action` and friends alive on the ledger,
 *    so other plugins' `slots.inject` into them never throws — those rows
 *    simply have nothing to render.
 * 2. Only `--dsw-alias-*` / `--dsw-radius-*` / `--dsw-font-*` tokens are used,
 *    so light and dark both follow the host theme.
 * 3. Everything is registered inside `apply` through `ctx.effect` /
 *    `ctx.slots.inject`, so unloading the plugin removes the style node, the
 *    slot entry and every listener.
 * 4. The wheel math is a direct port of React Bits' OptionWheel: one rAF loop,
 *    frame-rate independent exponential smoothing, options laid out on a
 *    circle whose radius keeps the arc between neighbours equal to one row
 *    height (`R = rowH / tiltRad`).
 */

window.__ModuleLoader__.load({
  id: 'dsh-plugin-option-wheel-sidebar',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useRef, useState, useCallback, useEffect, useMemo } = React

    const PLUGIN_ID = 'option-wheel-sidebar'
    const NS = 'option-wheel-sidebar'

    // ── Copy ───────────────────────────────────────────────────────────────
    //
    // Two layers on purpose. `DICT` is registered into the Client locale
    // service under NS, so the page follows the active language and picks up
    // the switch without a reload; the same table is also the fallback when a
    // profile has no locale service at all. The `locale/*.json` files are a
    // different thing entirely — those describe the plugin to the registry
    // (title, description, detail page).
    const DICT = {
      en: {
        regionTitle: 'Workspaces',
        open: 'Open',
        addWorkspace: 'New workspace',
        emptyFolder: 'No sessions in this folder',
        noWorkspaces: 'No workspaces yet',
        noWorkspaceHint: 'Add a folder to start.',
        pickFailed: 'Could not add that folder.',
        createFailed: 'Could not create the workspace.',
        openFailed: 'Could not open that session.',
        foldersLabel: 'Workspace folders',
        sessionsLabel: 'Sessions in this folder',
        railTitle: 'Workspaces',
      },
      zh: {
        regionTitle: '工作区',
        open: '打开',
        addWorkspace: '新建工作区',
        emptyFolder: '这个文件夹里还没有会话',
        noWorkspaces: '还没有工作区',
        noWorkspaceHint: '先添加一个文件夹。',
        pickFailed: '这个文件夹没能加进来。',
        createFailed: '工作区创建失败。',
        openFailed: '这个会话没能打开。',
        foldersLabel: '工作区文件夹',
        sessionsLabel: '该文件夹下的会话',
        railTitle: '工作区',
      },
    }

    /** The active language id, or `en` when the locale service is unavailable. */
    function activeLanguage(ctx) {
      try {
        const locale = ctx.get('locale')
        const snapshot = locale && typeof locale.getSnapshot === 'function' ? locale.getSnapshot() : null
        if (snapshot && typeof snapshot.active === 'string' && snapshot.active !== '') return snapshot.active
      } catch {
        // A profile without the locale service keeps the English copy.
      }
      return 'en'
    }

    /** Pick the dictionary for the active language, walking `zh-CN` → `zh` → `en`. */
    function dictFor(lang) {
      return DICT[lang] || DICT[String(lang).split('-')[0]] || DICT.en
    }

    /** Resolve one key against the active language at call time. */
    function resolveText(ctx, key) {
      const dict = dictFor(activeLanguage(ctx))
      return dict[key] ?? DICT.en[key] ?? key
    }

    /** Re-read copy whenever the locale revision changes. */
    function useText(ctx) {
      const [, bump] = useState(0)
      useEffect(() => {
        let locale = null
        try {
          locale = ctx.get('locale')
        } catch {
          locale = null
        }
        if (!locale || typeof locale.subscribe !== 'function') return undefined
        return locale.subscribe(() => { bump((value) => value + 1) })
      }, [ctx])
      return useCallback((key) => resolveText(ctx, key), [ctx])
    }

    // Stable selectors: an inline arrow would resubscribe on every render.
    const selectAll = (value) => value

    // ── Styles ─────────────────────────────────────────────────────────────
    const STYLE = `
.ows-root {
  position: relative;
  box-sizing: border-box;
  /* Height note: this region lands in a content-sized grid row inside the
     sidebar scroller, so nothing above it hands down a definite block size —
     a percentage height collapses and the cqh unit falls back to the whole
     viewport, which parks the wheel's centre below the fold. The wheel block
     therefore carries an explicit height of its own and this root hugs its
     content. */
  height: auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  font-family: var(--dsw-font-family);
}

.ows-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  font-size: 11px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--dsw-alias-label-tertiary);
}

.ows-head__title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ows-wheels {
  flex: none;
  /* Definite height, because everything above is content-sized (see the note on
     .ows-root). It is derived from the viewport minus the sidebar chrome
     (logo, new-session button, nav list) and this region's own head and foot, so
     head + wheels + foot fit the sidebar without the footer falling out of the
     scroll area. The clamp keeps the wheel usable on short windows. */
  height: clamp(170px, calc(100vh - 520px), 380px);
  display: flex;
  align-items: stretch;
  gap: 2px;
}

.ows-col {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.ows-col--folders { flex: 0 0 38%; }

.ows-col--sessions {
  flex: 1 1 auto;
  border-left: 1px solid var(--dsw-alias-border-l1);
}

.ows-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 12px;
  text-align: center;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary);
}

.ows-foot {
  flex: none;
  display: flex;
  gap: 6px;
  padding: 8px 10px 10px;
}

.ows-btn {
  flex: 1 1 auto;
  min-width: 0;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family);
  font-size: 12px;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ows-btn--primary {
  border-color: transparent;
  background: var(--dsw-alias-brand-primary);
  color: #ffffff;
  font-weight: 500;
}

.ows-btn--icon { flex: 0 0 auto; }

.ows-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.ows-btn:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}

@media (hover: hover) {
  .ows-btn:not(:disabled):not(.ows-btn--primary):hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.ows-error {
  flex: none;
  padding: 0 10px 8px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--dsw-alias-label-secondary);
}

.ows-rail {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 36px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

@media (hover: hover) {
  .ows-rail:hover { background: var(--dsw-alias-interactive-bg-hover); }
}

/* ── OptionWheel (ported) ─────────────────────────────────────────────── */

.ows-wheel {
  --ow-text-color: var(--dsw-alias-label-tertiary);
  --ow-active-color: var(--dsw-alias-label-primary);
  --ow-font-size: 1.15rem;
  --ow-inset: 10px;
  --ow-shift: 0px;

  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  overflow: hidden;
  cursor: grab;
  user-select: none;
  touch-action: none;
  outline: none;
}

.ows-wheel--dragging { cursor: grabbing; }

/* Each option is absolutely centered, then offset along the curve by the rAF
   loop through transform/opacity/filter, so everything stays in step. */
.ows-wheel__item {
  position: absolute;
  /* --ow-shift moves the whole wheel up or down so the centred option can sit
     wherever the region wants it. Both wheels use the same value, so the folder
     and session columns stay on one baseline. */
  top: calc(50% + var(--ow-shift, 0px));
  left: var(--ow-inset);
  max-width: calc(100% - var(--ow-inset) * 2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--ow-font-size);
  line-height: 1;
  font-weight: 200;
  transform-origin: left center;
  cursor: pointer;
  will-change: transform, opacity, filter;
  /* --ow-p goes 0 -> 1 as an option approaches the middle of the wheel */
  color: color-mix(in srgb, var(--ow-active-color) calc(var(--ow-p, 0) * 100%), var(--ow-text-color));
}

.ows-wheel--right .ows-wheel__item {
  left: auto;
  right: var(--ow-inset);
  transform-origin: right center;
}

.ows-wheel__item--selected { font-weight: 500; }

.ows-dot {
  display: inline-block;
  width: 5px;
  height: 5px;
  margin-left: 5px;
  border-radius: 50%;
  vertical-align: middle;
  background: var(--dsw-alias-brand-primary);
}

.ows-dot--waiting { background: var(--dsw-alias-state-warning-primary, var(--dsw-alias-brand-primary)); }
.ows-dot--done { background: var(--dsw-alias-state-success-primary, var(--dsw-alias-brand-primary)); }
`

    // ── OptionWheel ────────────────────────────────────────────────────────
    //
    // Port of React Bits' OptionWheel. Behaviour is unchanged from the original
    // except: empty lists are tolerated, labels clip to one line, the optional
    // tick sound is dropped, and `statusOf(index)` adds a small state dot.

    const DEFAULT_ITEMS = ['Ambient', 'House', 'Techno', 'Jazz']

    function OptionWheel(props) {
      const items = props.items || DEFAULT_ITEMS
      const defaultSelected = props.defaultSelected === undefined ? 0 : props.defaultSelected
      const selectedProp = props.selected
      const onChange = props.onChange
      const textColor = props.textColor || 'var(--dsw-alias-label-tertiary)'
      const activeColor = props.activeColor || 'var(--dsw-alias-label-primary)'
      const side = props.side || 'left'
      const fontSize = props.fontSize === undefined ? 0.95 : props.fontSize
      const spacing = props.spacing === undefined ? 1.3 : props.spacing
      const curve = props.curve === undefined ? 1 : props.curve
      const tilt = props.tilt === undefined ? 7 : props.tilt
      const blur = props.blur === undefined ? 1.5 : props.blur
      const fade = props.fade === undefined ? 0.18 : props.fade
      const minOpacity = props.minOpacity === undefined ? 0.05 : props.minOpacity
      const smoothing = props.smoothing === undefined ? 180 : props.smoothing
      const inset = props.inset === undefined ? 10 : props.inset
      // Vertical nudge: the wheel's centred row sits at `50%` of its box, and
      // `shift` moves that anchor. A number means pixels, a string is used as
      // a CSS length (e.g. '-4%'), so a percentage follows the box height.
      const shift = props.shift === undefined ? 0 : props.shift
      const loop = props.loop !== false
      const draggable = props.draggable !== false
      const className = props.className || ''
      const statusOf = props.statusOf
      // Optional activation: a double click on a row (or Enter on the focused
      // wheel) fires this instead of only moving the selection. Single clicks
      // keep selecting; the second click of a double click activates, so the
      // row the user pointed at is the one that opens.
      const onActivate = props.onActivate
      const ariaLabel = props.ariaLabel || 'Option wheel'

      const rootRef = useRef(null)
      const itemRefs = useRef([])
      // Controlled mode wins on mount: the wheel opens exactly where the parent
      // says, instead of animating there from `defaultSelected` on first paint.
      const mountIndex = selectedProp === undefined || selectedProp === null
        ? defaultSelected
        : selectedProp
      const posRef = useRef(mountIndex)
      const targetRef = useRef(mountIndex)
      const rafRef = useRef(null)
      const lastRef = useRef(0)
      const cfgRef = useRef({})
      const onChangeRef = useRef(onChange)
      const selectedRef = useRef(mountIndex)
      const wheelTimerRef = useRef(null)
      const dragRef = useRef(null)
      const dragMovedRef = useRef(false)
      // Timestamp of the last row click, for double-click activation. A DOM
      // dblclick is unreliable here: the first click snaps the wheel, so the row
      // that was under the pointer has moved away by the second click. Detecting
      // the second click by time and confirming whatever is centred avoids that.
      const lastClickRef = useRef(0)
      // Set when a double click already activated a row, so the click event that
      // follows that press does not also move the selection.
      const suppressClickRef = useRef(false)

      const [selectedIndex, setSelectedIndex] = useState(mountIndex)
      const [isDragging, setIsDragging] = useState(false)

      const remPx = typeof window !== 'undefined'
        ? parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
        : 16

      onChangeRef.current = onChange
      cfgRef.current = {
        count: items.length,
        items,
        rowH: Math.max(fontSize * spacing * remPx, 1),
        curve,
        tilt,
        blur,
        fade,
        minOpacity,
        side,
        loop,
        smoothing,
        draggable,
      }

      // Single rAF loop that eases the wheel position toward its target with
      // frame-rate independent exponential smoothing, then lays every option
      // out along the curve based on its distance from the current position.
      const runFrame = useCallback((now) => {
        const dt = Math.min((now - lastRef.current) / 1000, 0.05)
        lastRef.current = now
        const cfg = cfgRef.current
        const tau = Math.max(cfg.smoothing, 1) / 1000
        const k = 1 - Math.exp(-dt / tau)

        const target = targetRef.current
        const cur = posRef.current
        let next = cur + (target - cur) * k
        const settled = Math.abs(target - next) < 0.001
        if (settled) next = target
        posRef.current = next

        const els = itemRefs.current
        const n = cfg.count
        const mirror = cfg.side === 'right' ? -1 : 1
        // Options sit on a circle whose radius keeps the arc length between two
        // neighbours equal to one row height, so tilt controls how tightly it curls.
        const tiltRad = (cfg.tilt * Math.PI) / 180
        const R = tiltRad > 0.0005 ? cfg.rowH / tiltRad : 0
        for (let i = 0; i < n; i++) {
          const el = els[i]
          if (!el) continue
          let d = i - next
          if (cfg.loop && n > 1) {
            d = ((d % n) + n) % n
            if (d > n / 2) d -= n
          }
          const dist = Math.abs(d)
          let x = 0
          let y = d * cfg.rowH
          let rot = 0
          if (R > 0) {
            const ang = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, d * tiltRad))
            y = R * Math.sin(ang)
            x = -mirror * R * (1 - Math.cos(ang)) * cfg.curve
            rot = (mirror * ang * 180) / Math.PI
          }
          el.style.transform = 'translate(' + x.toFixed(2) + 'px, calc(' + y.toFixed(2)
            + 'px - 50%)) rotate(' + rot.toFixed(3) + 'deg)'
          el.style.opacity = String(Math.max(cfg.minOpacity, 1 - dist * cfg.fade))
          el.style.filter = cfg.blur > 0 ? 'blur(' + (dist * cfg.blur).toFixed(2) + 'px)' : 'none'
          el.style.setProperty('--ow-p', Math.max(0, 1 - Math.min(dist, 1)).toFixed(4))
        }

        rafRef.current = settled ? null : requestAnimationFrame(runFrame)
      }, [])

      const startLoop = useCallback(() => {
        if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
        lastRef.current = performance.now()
        rafRef.current = requestAnimationFrame(runFrame)
      }, [runFrame])

      const applyTarget = useCallback((value, snap, silent) => {
        const cfg = cfgRef.current
        if (cfg.count === 0) return
        let v = value
        if (!cfg.loop) v = Math.min(Math.max(v, 0), Math.max(cfg.count - 1, 0))
        if (snap) v = Math.round(v)
        targetRef.current = v
        const idx = ((Math.round(v) % cfg.count) + cfg.count) % cfg.count
        if (idx !== selectedRef.current) {
          selectedRef.current = idx
          setSelectedIndex(idx)
          if (!silent && onChangeRef.current) onChangeRef.current(idx, cfg.items[idx])
        }
        startLoop()
      }, [startLoop])

      // Wheel / touchpad scrolling, registered manually so it can be non-passive.
      useEffect(() => {
        const el = rootRef.current
        if (!el) return undefined
        const onWheel = (event) => {
          event.preventDefault()
          const cfg = cfgRef.current
          if (cfg.count === 0) return
          const delta = event.deltaMode === 1 ? event.deltaY * 24 : event.deltaY
          // Cap each event at one step so notchy mouse wheels move exactly one
          // option per click, while touchpads still scroll continuously.
          const step = Math.max(-1, Math.min(1, delta / cfg.rowH))
          applyTarget(targetRef.current + step, false)
          if (wheelTimerRef.current) clearTimeout(wheelTimerRef.current)
          wheelTimerRef.current = setTimeout(() => { applyTarget(targetRef.current, true) }, 140)
        }
        el.addEventListener('wheel', onWheel, { passive: false })
        return () => {
          el.removeEventListener('wheel', onWheel)
          if (wheelTimerRef.current) clearTimeout(wheelTimerRef.current)
        }
      }, [applyTarget])

      const handlePointerDown = useCallback((event) => {
        if (!cfgRef.current.draggable || cfgRef.current.count === 0) return
        dragRef.current = { y: event.clientY, start: targetRef.current, id: event.pointerId }
        dragMovedRef.current = false
        setIsDragging(true)
      }, [])

      const handlePointerMove = useCallback((event) => {
        const drag = dragRef.current
        if (!drag) return
        const dy = event.clientY - drag.y
        if (!dragMovedRef.current && Math.abs(dy) > 4) {
          dragMovedRef.current = true
          // Capture only once a real drag starts, so plain clicks still reach
          // the items and select them.
          if (rootRef.current) rootRef.current.setPointerCapture(drag.id)
        }
        if (dragMovedRef.current) applyTarget(drag.start - dy / cfgRef.current.rowH, false)
      }, [applyTarget])

      const activate = useCallback((index) => {
        if (dragMovedRef.current) return
        if (typeof onActivate !== 'function') return
        const cfg = cfgRef.current
        const item = cfg.items && cfg.items[index]
        onActivate(index, item)
      }, [onActivate])

      /** The row the wheel is currently settled on, wrapped into range. */
      const centredIndex = useCallback(() => {
        const cfg = cfgRef.current
        if (!cfg.count) return 0
        return ((Math.round(targetRef.current) % cfg.count) + cfg.count) % cfg.count
      }, [])

      // Double clicks are detected here, on the wheel rather than on a row: the
      // first click snaps the wheel, which moves the rows out from under the
      // pointer, so the second click often lands on a neighbour or in the gap
      // between two rows. What the user means is "confirm what just got
      // centred", so that is what gets activated.
      const handlePointerEnd = useCallback(() => {
        const wasDragging = dragMovedRef.current
        if (!dragRef.current) return
        dragRef.current = null
        setIsDragging(false)
        if (wasDragging) {
          applyTarget(targetRef.current, true)
          lastClickRef.current = 0
          return
        }
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        const previous = lastClickRef.current
        lastClickRef.current = now
        if (previous !== 0 && now - previous <= 450) {
          lastClickRef.current = 0
          // The browser still delivers a click for this press; swallow it so it
          // does not also select a neighbour after the activation.
          suppressClickRef.current = true
          activate(centredIndex())
        }
      }, [applyTarget, activate, centredIndex])

      const handleItemClick = useCallback((index) => {
        if (dragMovedRef.current) return
        if (suppressClickRef.current) {
          suppressClickRef.current = false
          return
        }
        const cfg = cfgRef.current
        if (cfg.count === 0) return
        const cur = targetRef.current
        let d = index - (((cur % cfg.count) + cfg.count) % cfg.count)
        if (cfg.loop && cfg.count > 1) {
          if (d > cfg.count / 2) d -= cfg.count
          else if (d < -cfg.count / 2) d += cfg.count
        }
        applyTarget(cur + d, true)
      }, [applyTarget])

      const handleKeyDown = useCallback((event) => {
        if (event.key === 'Enter' && typeof onActivate === 'function') {
          event.preventDefault()
          if (cfgRef.current.count === 0) return
          activate(centredIndex())
          return
        }
        let delta = null
        if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') delta = -1
        else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') delta = 1
        if (delta == null) return
        event.preventDefault()
        applyTarget(Math.round(targetRef.current) + delta, true)
      }, [applyTarget, activate, centredIndex, onActivate])

      useEffect(() => {
        applyTarget(targetRef.current, false)
      }, [items, fontSize, spacing, curve, tilt, blur, fade, minOpacity, side, loop, smoothing, applyTarget])

      // Optional controlled mode: when the parent moves `selected` (a folder
      // click, a data refresh), glide there silently. The `silent` flag keeps
      // this from echoing back as a fresh onChange, so the parent's value and
      // the wheel's position never chase each other.
      useEffect(() => {
        if (selectedProp === undefined || selectedProp === null) return
        if (selectedProp === selectedRef.current) return
        applyTarget(selectedProp, true, true)
      }, [selectedProp, applyTarget])

      useEffect(() => () => {
        if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }, [])

      const itemElements = items.map((label, index) => {
        const status = typeof statusOf === 'function' ? statusOf(index) : null
        return h('div', {
          key: label + '-' + index,
          ref: (el) => { itemRefs.current[index] = el },
          role: 'option',
          title: label,
          'aria-selected': selectedIndex === index,
          className: 'ows-wheel__item' + (selectedIndex === index ? ' ows-wheel__item--selected' : ''),
          onClick: () => handleItemClick(index),
        }, label, status ? h('span', { className: 'ows-dot ows-dot--' + status }) : null)
      })

      let rootClass = 'ows-wheel'
      if (side === 'right') rootClass += ' ows-wheel--right'
      if (isDragging) rootClass += ' ows-wheel--dragging'
      if (className) rootClass += ' ' + className

      return h('div', {
        ref: rootRef,
        role: 'listbox',
        tabIndex: 0,
        'aria-label': ariaLabel,
        className: rootClass,
        style: {
          '--ow-text-color': textColor,
          '--ow-active-color': activeColor,
          '--ow-font-size': fontSize + 'rem',
          '--ow-inset': inset + 'px',
          '--ow-shift': typeof shift === 'number' ? shift + 'px' : shift,
        },
        onPointerDown: handlePointerDown,
        onPointerMove: handlePointerMove,
        onPointerUp: handlePointerEnd,
        onPointerCancel: handlePointerEnd,
        onKeyDown: handleKeyDown,
      }, itemElements)
    }

    // ── Region ─────────────────────────────────────────────────────────────

    /** Last path segment, accepting both separators. */
    function baseName(path) {
      if (typeof path !== 'string' || path === '') return ''
      const parts = path.split(/[\\/]+/).filter((part) => part !== '')
      return parts.length === 0 ? path : parts[parts.length - 1]
    }

    /** One folder row's label: its title, else the folder name, else the path. */
    function folderLabel(workspace) {
      const title = typeof workspace.title === 'string' ? workspace.title.trim() : ''
      if (title !== '') return title
      const base = baseName(workspace.path)
      return base !== '' ? base : workspace.path
    }

    function OptionWheelRegion(props) {
      const ctx = props.context
      const t = useText(ctx)
      const wide = props.wide !== false
      const expandSidebar = props.expandSidebar
      const useWorkspaces = props.useWorkspaces
      const useSessions = props.useSessions
      const useSessionStatus = props.useSessionStatus

      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)

      // ── Data ───────────────────────────────────────────────────────────
      const workspaceSnapshot = typeof useWorkspaces === 'function'
        ? useWorkspaces(selectAll)
        : null
      const sessionList = typeof useSessions === 'function'
        ? useSessions(selectAll)
        : null
      const statusMap = typeof useSessionStatus === 'function'
        ? useSessionStatus(selectAll)
        : null

      // The Session the main column shows, resolved the way the shipped browser
      // does: the row with a live main-view retention.
      const currentSessionId = useMemo(() => {
        if (!sessionList || !sessionList.ids || !sessionList.byId) return undefined
        for (const id of sessionList.ids) {
          const summary = sessionList.byId[id]
          if (summary && (summary.retainedBy?.mainView ?? 0) > 0) return id
        }
        return undefined
      }, [sessionList])

      const folders = useMemo(() => {
        const items = workspaceSnapshot && Array.isArray(workspaceSnapshot.items)
          ? workspaceSnapshot.items
          : []
        return items.map((workspace) => ({
          workspaceId: workspace.workspaceId,
          label: folderLabel(workspace),
          sessionIds: Array.isArray(workspace.sessionIds) ? workspace.sessionIds : [],
        }))
      }, [workspaceSnapshot])

      const archivedSet = useMemo(() => {
        const ids = workspaceSnapshot && Array.isArray(workspaceSnapshot.archivedSessionIds)
          ? workspaceSnapshot.archivedSessionIds
          : []
        return new Set(ids)
      }, [workspaceSnapshot])

      /** One folder's sessions, newest first, minus blank and archived rows. */
      const sessionsOf = useCallback((sessionIds) => {
        if (!sessionList || !sessionList.byId) return []
        if (!Array.isArray(sessionIds)) return []
        const rows = []
        for (const id of sessionIds) {
          const summary = sessionList.byId[id]
          if (!summary) continue
          if (summary.blank) continue
          if (archivedSet.has(id)) continue
          rows.push(summary)
        }
        rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        return rows
      }, [sessionList, archivedSet])

      // ── Which folder the wheels point at ───────────────────────────────
      //
      // `folderIndex` stays `null` until something commits it. That matters:
      // workspaces and sessions arrive asynchronously, so the anchor has to be
      // computed from real data, not from the first (empty) paint. While it is
      // still `null` the wheel is keyed on the computed anchor, so a late
      // snapshot remounts it at the right row instead of leaving it at 0.
      const [folderIndex, setFolderIndex] = useState(null)
      const [pendingFolderIndex, setPendingFolderIndex] = useState(null)
      const [pendingSessionId, setPendingSessionId] = useState(undefined)

      /** The folder owning the Session the main column shows, or the first one. */
      const anchorFolderIndex = (() => {
        if (!currentSessionId) return 0
        const index = folders.findIndex((folder) => folder.sessionIds.includes(currentSessionId))
        return index < 0 ? 0 : index
      })()

      const settledFolderIndex = folderIndex === null ? anchorFolderIndex : folderIndex

      // Highlighting a folder only commits after a short pause, so flicking
      // through the folder wheel does not remount the session wheel repeatedly.
      useEffect(() => {
        if (pendingFolderIndex === null) return undefined
        if (pendingFolderIndex === settledFolderIndex) return undefined
        const timer = setTimeout(() => { setFolderIndex(pendingFolderIndex) }, 140)
        return () => clearTimeout(timer)
      }, [pendingFolderIndex, settledFolderIndex])

      useEffect(() => {
        if (folders.length === 0) return
        if (settledFolderIndex > folders.length - 1) setFolderIndex(folders.length - 1)
      }, [folders.length, settledFolderIndex])

      const activeFolder = folders[settledFolderIndex]
      const activeFolderKey = activeFolder ? activeFolder.workspaceId : ''

      const activeSessions = useMemo(
        () => (activeFolder ? sessionsOf(activeFolder.sessionIds) : []),
        [activeFolder, sessionsOf],
      )

      const sessionTitles = useMemo(
        () => activeSessions.map((summary) => summary.displayTitle || summary.id),
        [activeSessions],
      )

      // Where the session wheel points: the row of the Session the main column
      // shows. Computed per render (not memoized) because both the session list
      // and the active folder arrive asynchronously.
      const sessionStartIndex = (() => {
        if (!currentSessionId) return 0
        const index = activeSessions.findIndex((summary) => summary.id === currentSessionId)
        return index < 0 ? 0 : index
      })()

      // Keep the pending pick valid: on a folder switch (or a late data load)
      // fall back to the row the wheel is pointing at.
      useEffect(() => {
        if (activeSessions.length === 0) {
          if (pendingSessionId !== undefined) setPendingSessionId(undefined)
          return
        }
        if (pendingSessionId !== undefined
          && activeSessions.some((summary) => summary.id === pendingSessionId)) return
        const index = sessionStartIndex < activeSessions.length ? sessionStartIndex : 0
        setPendingSessionId(activeSessions[index].id)
      }, [activeFolderKey, activeSessions, pendingSessionId, sessionStartIndex])

      const pendingSession = useMemo(() => {
        if (!pendingSessionId) return undefined
        return activeSessions.find((summary) => summary.id === pendingSessionId)
      }, [pendingSessionId, activeSessions])

      /** The row the session wheel is on, as an index into `activeSessions`. */
      const sessionSelectedIndex = (() => {
        if (pendingSession) {
          const index = activeSessions.indexOf(pendingSession)
          if (index >= 0) return index
        }
        return sessionStartIndex < activeSessions.length ? sessionStartIndex : 0
      })()

      const sessionDot = useCallback((index) => {
        const summary = activeSessions[index]
        if (!summary) return null
        const status = statusMap && typeof statusMap.get === 'function' ? statusMap.get(summary.id) : null
        if (status) {
          if (status.pendingInteraction) return 'waiting'
          if (status.running) return 'running'
          if (status.completionUnread) return 'done'
        }
        if (summary.running) return 'running'
        return null
      }, [activeSessions, statusMap])

      // ── Actions ────────────────────────────────────────────────────────
      const openSession = useCallback((sessionId) => {
        if (!sessionId) return
        let uiWorkspace = null
        try {
          uiWorkspace = ctx.get('uiWorkspace')
        } catch {
          uiWorkspace = null
        }
        if (!uiWorkspace || typeof uiWorkspace.openSession !== 'function') {
          setError(resolveText(ctx, 'openFailed'))
          return
        }
        try {
          uiWorkspace.openSession(sessionId)
          setError('')
        } catch (reason) {
          console.error('[option-wheel-sidebar] open session failed:', reason)
          setError(resolveText(ctx, 'openFailed'))
        }
      }, [ctx])

      const addWorkspace = useCallback(async () => {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          let uiWorkspace = null
          let workspaces = null
          try {
            uiWorkspace = ctx.get('uiWorkspace')
            workspaces = ctx.get('workspaces')
          } catch {
            uiWorkspace = null
            workspaces = null
          }
          if (!uiWorkspace || typeof uiWorkspace.pickDirectory !== 'function'
            || !workspaces || typeof workspaces.create !== 'function') {
            setError(resolveText(ctx, 'pickFailed'))
            return
          }
          const path = await uiWorkspace.pickDirectory()
          if (!path) return
          await workspaces.create({ path })
        } catch (reason) {
          console.error('[option-wheel-sidebar] add workspace failed:', reason)
          setError(resolveText(ctx, 'createFailed'))
        } finally {
          setBusy(false)
        }
      }, [busy, ctx])

      const handleRootKeyDown = useCallback((event) => {
        if (event.key !== 'Enter') return
        if (!pendingSession) return
        event.preventDefault()
        openSession(pendingSession.id)
      }, [pendingSession, openSession])

      // ── Render ─────────────────────────────────────────────────────────
      if (!wide) {
        return h('button', {
          type: 'button',
          className: 'ows-rail',
          title: t('railTitle'),
          'aria-label': t('railTitle'),
          onClick: () => { if (typeof expandSidebar === 'function') expandSidebar() },
        }, h('svg', {
          viewBox: '0 0 24 24', width: 18, height: 18, 'aria-hidden': true,
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round',
        },
        h('circle', { cx: 12, cy: 12, r: 8.2 }),
        h('path', { d: 'M12 3.8v16.4' }),
        h('circle', { cx: 12, cy: 12, r: 1.6, fill: 'currentColor', stroke: 'none' })))
      }

      const hasWorkspaces = folders.length > 0
      const folderLabels = folders.map((folder) => folder.label)

      const head = h('div', { className: 'ows-head' },
        h('span', { className: 'ows-head__title' },
          activeFolder ? activeFolder.label : t('regionTitle')))

      // Both wheels are controlled. They stay mounted across scrolling, folder
      // switches and data refreshes; only `selected` moves, and the wheel glides
      // to it. A user scroll reports through onChange and the committed value
      // comes back down as `selected` — which is already where the wheel is, so
      // nothing snaps.
      const folderColumn = h('div', { className: 'ows-col ows-col--folders' },
        hasWorkspaces
          ? h(OptionWheel, {
            items: folderLabels,
            selected: settledFolderIndex,
            side: 'left',
            fontSize: 1.1,
            spacing: 1.85,
            tilt: 7,
            /* A narrow sidebar has no room for the original's heavy falloff:
               blur 1.4 per step blurred the neighbours into invisibility. */
            blur: 0.55,
            fade: 0.1,
            minOpacity: 0.18,
            inset: 10,
            shift: '-4%',
            ariaLabel: t('foldersLabel'),
            onChange: (index) => { setPendingFolderIndex(index) },
          })
          : h('div', { className: 'ows-empty' }, t('noWorkspaces')))

      const sessionColumn = h('div', { className: 'ows-col ows-col--sessions' },
        !hasWorkspaces
          ? h('div', { className: 'ows-empty' }, t('noWorkspaceHint'))
          : activeSessions.length === 0
            ? h('div', { className: 'ows-empty' }, t('emptyFolder'))
            : h(OptionWheel, {
              items: sessionTitles,
              selected: sessionSelectedIndex,
              side: 'left',
              fontSize: 1.0,
              spacing: 1.85,
              tilt: 7,
              blur: 0.55,
              fade: 0.1,
              minOpacity: 0.18,
              inset: 10,
              shift: '-4%',
              ariaLabel: t('sessionsLabel'),
              statusOf: sessionDot,
              onChange: (index) => {
                const summary = activeSessions[index]
                if (summary) setPendingSessionId(summary.id)
              },
              // Double click is the direct way in: the row you double-clicked
              // opens, without waiting for the selection to settle or for the
              // footer button.
              onActivate: (index) => {
                const summary = activeSessions[index]
                if (summary) openSession(summary.id)
              },
            }))

      const openLabel = pendingSession
        ? t('open') + ' · ' + (pendingSession.displayTitle || pendingSession.id)
        : t('open')

      const foot = h('div', { className: 'ows-foot' },
        h('button', {
          type: 'button',
          className: 'ows-btn ows-btn--primary',
          disabled: !pendingSession,
          title: openLabel,
          onClick: () => { if (pendingSession) openSession(pendingSession.id) },
        }, openLabel),
        h('button', {
          type: 'button',
          className: 'ows-btn ows-btn--icon',
          disabled: busy,
          title: t('addWorkspace'),
          'aria-label': t('addWorkspace'),
          onClick: () => { void addWorkspace() },
        }, '+'))

      const errorRow = error ? h('div', { className: 'ows-error' }, error) : null

      return h('div', { className: 'ows-root', onKeyDown: handleRootKeyDown },
        head,
        h('div', { className: 'ows-wheels' }, folderColumn, sessionColumn),
        errorRow,
        foot)
    }

    // ── Apply ──────────────────────────────────────────────────────────────

    function apply(ctx) {
      ctx.effect(() => {
        const element = document.createElement('style')
        element.id = 'dsh-plugin-' + PLUGIN_ID + '-styles'
        element.textContent = STYLE
        document.head.appendChild(element)
        return () => {
          try {
            element.remove()
          } catch {
            // The node may already be gone with the panel; nothing to undo.
          }
        }
      })

      // Register the copy with the Client locale service so the region follows
      // the active language. `register(ns, dicts)` requires both baseline
      // locales; extra languages are optional. A profile without the service
      // keeps `resolveText`'s own fallback.
      ctx.effect(() => {
        let locale = null
        try {
          locale = ctx.get('locale')
        } catch {
          locale = null
        }
        if (!locale || typeof locale.register !== 'function') return undefined
        try {
          return locale.register(NS, DICT)
        } catch (reason) {
          console.error('[option-wheel-sidebar] locale registration failed:', reason)
          return undefined
        }
      })

      if (!ctx.slots) return

      try {
        // On a `single` slot a dynamically registered entry is assigned a lower
        // priority than the shipped one, which makes it the winner — so no
        // explicit `priority` is passed. No `children` are declared either:
        // ui-workspace's own declaration keeps the row-action slots alive for
        // other plugins.
        ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register(
          { name: 'sidebar.workspaces' },
          (props) => h(OptionWheelRegion, { context: ctx, ...props }),
        ))
      } catch (reason) {
        console.error('[option-wheel-sidebar] sidebar region failed to register:', reason)
      }
    }

    return { apply, inject: ['slots'] }
  },
})
