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
        newSession: 'New session',
        newSessionHere: 'New session here',
        newWorkspace: 'New workspace',
        binTitle: 'Recycle bin',
        binEmpty: 'The recycle bin is empty',
        binCount: 'Recycle bin',
        moveToBin: 'Move to recycle bin',
        moveToBinWithCount: 'Move to recycle bin (with {n} sessions)',
        restore: 'Restore selected',
        purge: 'Delete forever',
        clearAll: 'Empty the bin',
        cancel: 'Cancel',
        confirm: 'Delete forever',
        selectAll: 'Select all',
        deselectAll: 'Clear selection',
        selectedCount: '{n} selected',
        noneSelected: 'Nothing selected',
        kindSession: 'Session',
        kindWorkspace: 'Workspace',
        confirmPurgeTitle: 'Delete forever?',
        confirmPurgeBody: 'These {n} items leave the recycle bin permanently. Restoring them afterwards is not possible.',
        confirmPurgeBodyOne: 'This item leaves the recycle bin permanently. Restoring it afterwards is not possible.',
        deleteDataOption: 'Also delete this project\u2019s stored conversation data',
        deleteDataHint: 'Removes session files under ~/.dsh/sessions. Your project folder is never touched.',
        deleteDataUnavailable: 'Stored conversation data can only be removed when the plugin host half is running.',
        binFailed: 'The recycle bin action failed.',
        binUnavailable: 'The recycle bin is not mounted in this build, so the item was deleted without a restore copy.',
        restoreFailed: 'Could not restore that item.',
        purgeFailed: 'Could not delete that item.',
        menuOpen: 'Open',
        close: 'Close',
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
        newSession: '新建对话',
        newSessionHere: '在这里新建对话',
        newWorkspace: '新建工作区',
        binTitle: '回收站',
        binEmpty: '回收站是空的',
        binCount: '回收站',
        moveToBin: '移入回收站',
        moveToBinWithCount: '移入回收站（连同 {n} 个对话）',
        restore: '恢复所选',
        purge: '永久删除',
        clearAll: '清空回收站',
        cancel: '取消',
        confirm: '永久删除',
        selectAll: '全选',
        deselectAll: '取消选择',
        selectedCount: '已选 {n} 项',
        noneSelected: '还没有选中',
        kindSession: '对话',
        kindWorkspace: '工作区',
        confirmPurgeTitle: '确定永久删除？',
        confirmPurgeBody: '这 {n} 项会从回收站彻底移除，之后无法恢复。',
        confirmPurgeBodyOne: '这一项会从回收站彻底移除，之后无法恢复。',
        deleteDataOption: '同时删除该项目下存储的对话数据',
        deleteDataHint: '只删除 ~/.dsh/sessions 下的会话文件，不会碰你的项目文件夹。',
        deleteDataUnavailable: '只有插件的宿主半边在运行时才能删除存储的对话数据。',
        binFailed: '回收站操作失败了。',
        binUnavailable: '这个版本没有挂载回收站，条目已直接删除，无法恢复。',
        restoreFailed: '这一项没能恢复。',
        purgeFailed: '这一项没能删除。',
        menuOpen: '打开',
        close: '关闭',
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

    // ── Recycle-bin API ────────────────────────────────────────────────────
    //
    // The recycle bin lives on the Host half: a browser page cannot delete a
    // session directory, and the list has to survive a reload. The Client keeps
    // only a cached copy for the badge count.
    //
    // Every call is best-effort by design: when the Host half is missing (an
    // older profile, a stripped runtime) the bin simply reports itself
    // unavailable and the rest of the region keeps working.
    const API_ROOT = '/' + PLUGIN_ID
    let apiBase = null
    let apiUnavailable = false

    /**
     * Candidate mount points.
     *
     * The web GUI can be served from a sub-path, in which case an absolute
     * `/option-wheel-sidebar/...` misses. Trying the document's own base first
     * covers that without needing to know the deployment shape.
     */
    function candidateBases() {
      const bases = [API_ROOT]
      try {
        const dir = new URL('.', document.baseURI).pathname.replace(/\/+$/, '')
        if (dir.length > 0 && dir !== '/') bases.push(dir + API_ROOT)
      } catch {
        // A document without a usable base keeps the absolute path.
      }
      return Array.from(new Set(bases))
    }

    async function api(path, init) {
      if (apiUnavailable) throw new Error('recycle bin API unavailable')
      const bases = apiBase === null ? candidateBases() : [apiBase]
      let lastError = null
      let hostMissing = false
      for (const base of bases) {
        try {
          const response = await fetch(base + path, Object.assign({ cache: 'no-store' }, init || {}))
          const contentType = String(response.headers.get('content-type') || '')
          if (!contentType.includes('application/json')) {
            // Served by the index fallback rather than by this plugin: the Host
            // half is not mounted.
            hostMissing = true
            lastError = new Error('no recycle bin API at ' + base)
            continue
          }
          apiBase = base
          return { ok: response.ok, status: response.status, data: await response.json() }
        } catch (error) {
          lastError = error
        }
      }
      // A transient network failure stays retryable; only a documented miss
      // (HTML instead of JSON) means this profile really has no Host half.
      if (hostMissing) apiUnavailable = true
      throw lastError || new Error('network error')
    }

    const postJson = (path, body) => api(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    })

    /** Whether the Host half answered at least once during this page's life. */
    function binAvailable() {
      return !apiUnavailable
    }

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
  align-items: center;
  gap: 6px;
  padding: 8px 10px 10px;
}

.ows-btn {
  flex: 0 0 auto;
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

/* The open button is the one that carries a label, so it takes the slack and
   the three icon buttons beside it stay at their intrinsic width. */
.ows-btn--open {
  flex: 1 1 auto;
  text-align: left;
}

.ows-btn--primary {
  border-color: transparent;
  background: var(--dsw-alias-brand-primary);
  color: #ffffff;
  font-weight: 500;
}

.ows-btn--icon {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 30px;
  padding: 0;
}

/* The recycle-bin button carries a count, so it needs to grow past the square
   icon width when there is something to report. */
.ows-btn--count {
  width: auto;
  min-width: 30px;
  padding: 0 7px;
}

.ows-btn__count {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  opacity: 0.85;
}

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

/* ── Context menu ─────────────────────────────────────────────────────── */

.ows-menu {
  position: fixed;
  z-index: 80;
  min-width: 160px;
  max-width: 260px;
  padding: 4px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-primary));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  font-family: var(--dsw-font-family);
}

.ows-menu__item {
  display: block;
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ows-menu__item--danger { color: var(--dsw-alias-state-error-primary, #d9534f); }

@media (hover: hover) {
  .ows-menu__item:hover { background: var(--dsw-alias-interactive-bg-hover); }
}

.ows-menu__sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--dsw-alias-border-l1);
}

/* ── Recycle bin ──────────────────────────────────────────────────────── */

.ows-bin {
  position: fixed;
  inset: 0;
  z-index: 70;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.35);
  font-family: var(--dsw-font-family);
}

.ows-bin__panel {
  display: flex;
  flex-direction: column;
  width: min(560px, 100%);
  max-height: min(70vh, 620px);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-primary));
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.28);
  overflow: hidden;
}

.ows-bin__head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.ows-bin__head-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.ows-bin__head-count {
  flex: none;
  font-size: 11px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}

.ows-bin__close {
  flex: none;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

@media (hover: hover) {
  .ows-bin__close:hover { background: var(--dsw-alias-interactive-bg-hover); }
}

/* The list is the rubber-band surface: a pointer drag that starts on the
   backdrop (not on a row) draws a marquee and selects the rows it crosses. */
.ows-bin__list {
  position: relative;
  flex: 1 1 auto;
  min-height: 90px;
  overflow: auto;
  padding: 4px 0;
  touch-action: none;
}

.ows-bin__marquee {
  position: absolute;
  z-index: 2;
  border: 1px solid var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent);
  pointer-events: none;
}

.ows-bin__row {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 14px;
  cursor: default;
  user-select: none;
}

@media (hover: hover) {
  .ows-bin__row:hover { background: var(--dsw-alias-interactive-bg-hover); }
}

.ows-bin__row--picked { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }

.ows-bin__check {
  flex: none;
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--dsw-alias-brand-primary);
  cursor: pointer;
}

.ows-bin__badge {
  flex: none;
  padding: 1px 5px;
  border-radius: 3px;
  background: var(--dsw-alias-bg-secondary, rgba(127, 127, 127, 0.14));
  color: var(--dsw-alias-label-tertiary);
  font-size: 10px;
  line-height: 1.5;
  white-space: nowrap;
}

.ows-bin__body { flex: 1 1 auto; min-width: 0; }

.ows-bin__label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
}

.ows-bin__path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  color: var(--dsw-alias-label-tertiary);
  direction: rtl;
  text-align: left;
}

.ows-bin__when {
  flex: none;
  font-size: 10px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}

.ows-bin__empty {
  padding: 28px 14px;
  text-align: center;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}

.ows-bin__foot {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 14px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}

.ows-bin__spacer { flex: 1 1 auto; }

.ows-bin__hint {
  flex: none;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}

.ows-bin__error {
  flex: none;
  padding: 0 14px 8px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--dsw-alias-state-error-primary, #d9534f);
}

/* ── Confirm dialog (nested above the bin) ────────────────────────────── */

.ows-confirm {
  position: fixed;
  inset: 0;
  z-index: 85;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.45);
}

.ows-confirm__panel {
  width: min(400px, 100%);
  padding: 16px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-primary));
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.32);
  font-family: var(--dsw-font-family);
}

.ows-confirm__title {
  margin: 0 0 8px;
  font-size: 14px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.ows-confirm__body {
  margin: 0 0 12px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
}

.ows-confirm__option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 4px;
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
}

.ows-confirm__option input { margin: 2px 0 0; accent-color: var(--dsw-alias-brand-primary); }

.ows-confirm__hint {
  margin: 0 0 12px 22px;
  font-size: 10px;
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary);
}

.ows-confirm__foot {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

.ows-btn--danger {
  border-color: transparent;
  background: var(--dsw-alias-state-error-primary, #d9534f);
  color: #ffffff;
  font-weight: 500;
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
      // Right click support. Fires with the index of the row under the pointer
      // and the raw event, so the caller can place its own menu.
      const onItemContextMenu = props.onItemContextMenu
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
        // Right and middle presses belong to the context menu, not to the
        // wheel: treating them as clicks would leave the double-click window
        // armed and open a session on the next left click.
        if (event.button !== 0) return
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

      // Right click on a row. The row under the pointer is the target, not the
      // centred one: a context menu has to act on what the user pointed at. The
      // wheel snaps to that row afterwards so the selection and the menu agree.
      const handleContextMenu = useCallback((index, event) => {
        if (typeof onItemContextMenu !== 'function') return
        event.preventDefault()
        event.stopPropagation()
        const cfg = cfgRef.current
        if (cfg.count === 0) return
        const cur = targetRef.current
        let d = index - (((cur % cfg.count) + cfg.count) % cfg.count)
        if (cfg.loop && cfg.count > 1) {
          if (d > cfg.count / 2) d -= cfg.count
          else if (d < -cfg.count / 2) d += cfg.count
        }
        applyTarget(cur + d, true)
        onItemContextMenu(index, event)
      }, [applyTarget, onItemContextMenu])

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
          onContextMenu: (event) => handleContextMenu(index, event),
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

    // ── Context menu ───────────────────────────────────────────────────────

    /**
     * A small self-drawn menu.
     *
     * The Host's own `contextMenus` service keys contributions on a target type
     * (`session`, `workspace`, ...), which only works for rows the shipped UI
     * renders. These rows are plain divs inside our wheel, so the menu is drawn
     * here instead — that also lets the workspace entry say "and its N
     * sessions", which a generic contribution could not.
     *
     * Positioned `fixed` so an ancestor's `overflow: hidden` cannot clip it.
     */
    function ContextMenu(props) {
      const items = props.items || []
      const x = props.x
      const y = props.y
      const onClose = props.onClose
      const menuRef = useRef(null)
      const [pos, setPos] = useState({ left: x, top: y })

      // Keep the menu inside the viewport: measure once after mount and flip
      // when it would overflow, rather than guessing the panel size.
      useEffect(() => {
        const el = menuRef.current
        if (!el) return
        const rect = el.getBoundingClientRect()
        const margin = 6
        let left = x
        let top = y
        if (left + rect.width > window.innerWidth - margin) left = Math.max(margin, window.innerWidth - rect.width - margin)
        if (top + rect.height > window.innerHeight - margin) top = Math.max(margin, window.innerHeight - rect.height - margin)
        setPos({ left, top })
      }, [x, y])

      // Dismiss on outside press, Escape, scroll and resize. `pointerdown` in
      // the capture phase beats the wheel's own pointer handling, so clicking a
      // row behind the menu closes it instead of also moving the wheel.
      useEffect(() => {
        const onPointerDown = (event) => {
          const el = menuRef.current
          if (el && el.contains(event.target)) return
          onClose()
        }
        const onKeyDown = (event) => { if (event.key === 'Escape') onClose() }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('blur', onClose)
        window.addEventListener('resize', onClose)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('blur', onClose)
          window.removeEventListener('resize', onClose)
        }
      }, [onClose])

      const rows = []
      items.forEach((item, index) => {
        if (item.separatorBefore && rows.length > 0) {
          rows.push(h('div', { key: 'sep-' + index, className: 'ows-menu__sep' }))
        }
        rows.push(h('button', {
          key: 'item-' + index,
          type: 'button',
          className: 'ows-menu__item' + (item.danger ? ' ows-menu__item--danger' : ''),
          title: item.title || item.label,
          onClick: () => { onClose(); item.run() },
        }, item.label))
      })

      return h('div', {
        ref: menuRef,
        className: 'ows-menu',
        role: 'menu',
        style: { left: pos.left + 'px', top: pos.top + 'px' },
        onContextMenu: (event) => { event.preventDefault() },
      }, rows)
    }

    // ── Recycle bin ────────────────────────────────────────────────────────

    /** `2026-12-08T04:19:00.000Z` → `12-08 12:19`, or an empty string. */
    function shortWhen(iso) {
      if (typeof iso !== 'string' || iso === '') return ''
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return ''
      const pad = (value) => String(value).padStart(2, '0')
      return pad(date.getMonth() + 1) + '-' + pad(date.getDate())
        + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
    }

    /**
     * The recycle bin.
     *
     * Two selection modes, because the list is meant to be worked on in bulk:
     * a per-row checkbox for a precise pick, and a rubber band for "all of
     * these". The band only starts on the list's own background, so dragging a
     * scrollbar or grabbing a row does not accidentally select things.
     */
    function RecycleBin(props) {
      const t = props.t
      const entries = props.entries
      const loading = props.loading
      const error = props.error
      const onClose = props.onClose
      const onRestore = props.onRestore
      const onPurge = props.onPurge
      const onClear = props.onClear

      const listRef = useRef(null)
      const [picked, setPicked] = useState(() => new Set())
      const [marquee, setMarquee] = useState(null)
      const [confirming, setConfirming] = useState(false)
      const [deleteData, setDeleteData] = useState(false)
      const dragRef = useRef(null)
      const suppressRowClickRef = useRef(false)

      // Drop ids that left the list, so a refresh after a restore cannot leave
      // a stale id behind that would make "restore selected" throw.
      useEffect(() => {
        const live = new Set(entries.map((entry) => entry.id))
        setPicked((previous) => {
          let changed = false
          const next = new Set()
          previous.forEach((id) => {
            if (live.has(id)) next.add(id)
            else changed = true
          })
          return changed ? next : previous
        })
      }, [entries])

      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          if (confirming) { setConfirming(false); return }
          onClose()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [confirming, onClose])

      const toggle = useCallback((id) => {
        setPicked((previous) => {
          const next = new Set(previous)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return next
        })
      }, [])

      // ── Rubber band ────────────────────────────────────────────────────
      //
      // Coordinates are client-space and the band is drawn relative to the list,
      // so the rectangle stays glued to the content while the list scrolls
      // (the drag itself is short enough that scrolling mid-band is not a case
      // worth supporting).
      const onListPointerDown = useCallback((event) => {
        if (event.button !== 0) return
        // The checkbox keeps its own click behaviour; everything else in the
        // list is a valid band origin. A plain click still reaches the row,
        // because the band only takes over after the pointer has moved.
        if (event.target && event.target.type === 'checkbox') return
        const list = listRef.current
        if (!list) return
        // Keep receiving moves even when the pointer leaves the list, so a band
        // dragged past the panel edge still tracks and still ends cleanly.
        try {
          list.setPointerCapture(event.pointerId)
        } catch {
          /* capture is an optimisation; the band works without it */
        }
        dragRef.current = {
          x0: event.clientX,
          y0: event.clientY,
          additive: event.shiftKey,
          origin: new Set(event.shiftKey ? picked : []),
          active: false,
        }
        setMarquee(null)
      }, [picked])

      const onListPointerMove = useCallback((event) => {
        const drag = dragRef.current
        const list = listRef.current
        if (!drag || !list) return
        const dx = event.clientX - drag.x0
        const dy = event.clientY - drag.y0
        // A few pixels of slop keeps a plain click on empty space from wiping
        // the selection.
        if (!drag.active && Math.abs(dx) < 4 && Math.abs(dy) < 4) return
        drag.active = true
        const box = list.getBoundingClientRect()
        const left = Math.min(drag.x0, event.clientX)
        const top = Math.min(drag.y0, event.clientY)
        const right = Math.max(drag.x0, event.clientX)
        const bottom = Math.max(drag.y0, event.clientY)
        setMarquee({
          left: left - box.left,
          top: top - box.top + list.scrollTop,
          width: right - left,
          height: bottom - top,
        })
        const next = new Set(drag.origin)
        const rows = list.querySelectorAll('[data-bin-id]')
        rows.forEach((row) => {
          const rect = row.getBoundingClientRect()
          const hit = rect.left < right && rect.right > left && rect.top < bottom && rect.bottom > top
          if (hit) next.add(row.getAttribute('data-bin-id'))
        })
        setPicked(next)
      }, [])

      const onListPointerUp = useCallback(() => {
        const drag = dragRef.current
        dragRef.current = null
        setMarquee(null)
        // A band that happens to end on a row still delivers a click to it. Mark
        // the gesture so that click does not toggle the row the user just
        // selected with the band.
        if (drag && drag.active) suppressRowClickRef.current = true
      }, [])

      const pickedEntries = entries.filter((entry) => picked.has(entry.id))
      const allPicked = entries.length > 0 && pickedEntries.length === entries.length
      const canDeleteData = pickedEntries.some((entry) => entry.kind === 'workspace' || entry.kind === 'session')

      const rows = entries.map((entry) => {
        const id = entry.id
        const isPicked = picked.has(id)
        return h('div', {
          key: id,
          className: 'ows-bin__row' + (isPicked ? ' ows-bin__row--picked' : ''),
          'data-bin-id': id,
          onClick: (event) => {
            if (event.target && event.target.type === 'checkbox') return
            if (suppressRowClickRef.current) {
              suppressRowClickRef.current = false
              return
            }
            toggle(id)
          },
        },
        h('input', {
          type: 'checkbox',
          className: 'ows-bin__check',
          checked: isPicked,
          onChange: () => toggle(id),
          'aria-label': entry.label,
        }),
        h('span', { className: 'ows-bin__badge' },
          entry.kind === 'workspace' ? t('kindWorkspace') : t('kindSession')),
        h('div', { className: 'ows-bin__body' },
          h('div', { className: 'ows-bin__label', title: entry.label }, entry.label),
          entry.path ? h('div', { className: 'ows-bin__path', title: entry.path }, entry.path) : null),
        h('span', { className: 'ows-bin__when' }, shortWhen(entry.deletedAt)))
      })

      const head = h('div', { className: 'ows-bin__head' },
        h('span', { className: 'ows-bin__head-title' }, t('binTitle')),
        h('span', { className: 'ows-bin__head-count' }, String(entries.length)),
        h('button', {
          type: 'button',
          className: 'ows-bin__close',
          title: t('close'),
          'aria-label': t('close'),
          onClick: onClose,
        }, '\u00d7'))

      const list = h('div', {
        ref: listRef,
        className: 'ows-bin__list',
        onPointerDown: onListPointerDown,
        onPointerMove: onListPointerMove,
        onPointerUp: onListPointerUp,
        onPointerCancel: onListPointerUp,
      },
      marquee ? h('div', {
        className: 'ows-bin__marquee',
        style: {
          left: marquee.left + 'px',
          top: marquee.top + 'px',
          width: marquee.width + 'px',
          height: marquee.height + 'px',
        },
      }) : null,
      loading && entries.length === 0
        ? h('div', { className: 'ows-bin__empty' }, '\u2026')
        : entries.length === 0
          ? h('div', { className: 'ows-bin__empty' }, t('binEmpty'))
          : rows)

      const foot = h('div', { className: 'ows-bin__foot' },
        h('button', {
          type: 'button',
          className: 'ows-btn',
          disabled: entries.length === 0,
          onClick: () => {
            setPicked(allPicked ? new Set() : new Set(entries.map((entry) => entry.id)))
          },
        }, allPicked ? t('deselectAll') : t('selectAll')),
        h('span', { className: 'ows-bin__spacer' }),
        h('span', { className: 'ows-bin__hint' },
          pickedEntries.length > 0 ? t('selectedCount').replace('{n}', String(pickedEntries.length)) : t('noneSelected')),
        h('button', {
          type: 'button',
          className: 'ows-btn',
          disabled: pickedEntries.length === 0,
          onClick: () => { onRestore(pickedEntries.map((entry) => entry.id)) },
        }, t('restore')),
        h('button', {
          type: 'button',
          className: 'ows-btn ows-btn--danger',
          disabled: pickedEntries.length === 0,
          onClick: () => { setDeleteData(false); setConfirming(true) },
        }, t('purge')))

      const confirmPanel = !confirming ? null : h('div', {
        className: 'ows-confirm',
        onPointerDown: (event) => { if (event.target === event.currentTarget) setConfirming(false) },
      },
      h('div', { className: 'ows-confirm__panel', role: 'dialog', 'aria-modal': 'true' },
        h('h2', { className: 'ows-confirm__title' }, t('confirmPurgeTitle')),
        h('p', { className: 'ows-confirm__body' },
          pickedEntries.length === 1
            ? t('confirmPurgeBodyOne')
            : t('confirmPurgeBody').replace('{n}', String(pickedEntries.length))),
        canDeleteData
          ? h('label', { className: 'ows-confirm__option' },
            h('input', {
              type: 'checkbox',
              checked: deleteData,
              onChange: (event) => setDeleteData(event.target.checked),
            }),
            h('span', null, t('deleteDataOption')))
          : null,
        canDeleteData ? h('p', { className: 'ows-confirm__hint' }, t('deleteDataHint')) : null,
        h('div', { className: 'ows-confirm__foot' },
          h('button', {
            type: 'button',
            className: 'ows-btn',
            onClick: () => setConfirming(false),
          }, t('cancel')),
          h('button', {
            type: 'button',
            className: 'ows-btn ows-btn--danger',
            onClick: () => {
              setConfirming(false)
              onPurge(pickedEntries.map((entry) => entry.id), deleteData)
            },
          }, t('confirm')))))

      return h('div', {
        className: 'ows-bin',
        onPointerDown: (event) => { if (event.target === event.currentTarget) onClose() },
      },
      h('div', { className: 'ows-bin__panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('binTitle') },
        head,
        error ? h('div', { className: 'ows-bin__error' }, error) : null,
        list,
        foot),
      confirmPanel)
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

      // ── Recycle bin state ──────────────────────────────────────────────
      const [menu, setMenu] = useState(null)
      const [binOpen, setBinOpen] = useState(false)
      const [binEntries, setBinEntries] = useState([])
      const [binLoading, setBinLoading] = useState(false)
      const [binError, setBinError] = useState('')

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
          path: typeof workspace.path === 'string' ? workspace.path : '',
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

      // ── New session ────────────────────────────────────────────────────
      //
      // `startSession` opens the Workspace's reusable blank draft, which is what
      // the shipped "new session" button does — the difference is the explicit
      // workspaceId, so the session lands in the folder the wheel points at
      // rather than in whatever was last used.
      const newSession = useCallback(async () => {
        let uiWorkspace = null
        try {
          uiWorkspace = ctx.get('uiWorkspace')
        } catch {
          uiWorkspace = null
        }
        if (!uiWorkspace || typeof uiWorkspace.startSession !== 'function') {
          setError(resolveText(ctx, 'openFailed'))
          return
        }
        // `startSession` is asynchronous: without awaiting it a rejection (or a
        // Host-side refusal) would be invisible and the button would look dead.
        try {
          const workspaceId = activeFolder ? activeFolder.workspaceId : undefined
          await uiWorkspace.startSession(workspaceId)
          setError('')
        } catch (reason) {
          console.error('[option-wheel-sidebar] new session failed:', reason)
          setError(resolveText(ctx, 'openFailed'))
        }
      }, [ctx, activeFolder])

      // ── Recycle bin plumbing ───────────────────────────────────────────

      const refreshBin = useCallback(async () => {
        setBinLoading(true)
        try {
          const result = await api('/bin')
          if (!result.ok || !result.data || result.data.ok !== true) {
            setBinError(resolveText(ctx, 'binFailed'))
            return
          }
          const entries = Array.isArray(result.data.entries) ? result.data.entries : []
          setBinEntries(entries)
          setBinError('')
        } catch (reason) {
          // A missing Host half is a normal state for a profile that only loads
          // the Client bundle; it must not look like a crash.
          console.error('[option-wheel-sidebar] recycle bin unavailable:', reason)
          setBinEntries([])
          setBinError('')
        } finally {
          setBinLoading(false)
        }
      }, [ctx])

      // The badge needs a count as soon as the region mounts, and again after
      // every mutation.
      useEffect(() => { void refreshBin() }, [refreshBin])

      /** Move one workspace (and its sessions) or one session into the bin. */
      const moveToBin = useCallback(async (entry) => {
        setError('')
        try {
          let workspaces = null
          let uiWorkspace = null
          try {
            workspaces = ctx.get('workspaces')
            uiWorkspace = ctx.get('uiWorkspace')
          } catch {
            workspaces = null
            uiWorkspace = null
          }

          // Record first, act second. If archiving or deleting then fails the
          // row stays in the bin and "restore" is a no-op — better than losing
          // the row with no way back.
          let recorded = false
          try {
            const added = await postJson('/bin/add', { entries: [entry] })
            if (!added.ok || !added.data || added.data.ok !== true) {
              setError(resolveText(ctx, 'binFailed'))
              return
            }
            recorded = true
          } catch {
            // The Host half's routes are not mounted here (a build that serves
            // the UI from another server). Deleting still has to work, so fall
            // through to a plain delete and tell the user the bin was skipped.
            setError(resolveText(ctx, 'binUnavailable'))
          }

          if (entry.kind === 'workspace') {
            if (workspaces && typeof workspaces.delete === 'function') {
              await workspaces.delete(entry.refId)
            }
          } else if (uiWorkspace && typeof uiWorkspace.archiveSession === 'function') {
            await uiWorkspace.archiveSession(entry.refId, { stopActivity: true })
          }

          if (entry.kind === 'workspace' && activeFolder && activeFolder.workspaceId === entry.refId) {
            setFolderIndex(null)
            setPendingFolderIndex(null)
          }
          if (entry.kind === 'session' && pendingSessionId === entry.refId) {
            setPendingSessionId(undefined)
          }
          if (recorded) await refreshBin()
        } catch (reason) {
          console.error('[option-wheel-sidebar] move to bin failed:', reason)
          setError(resolveText(ctx, 'binFailed'))
        }
      }, [ctx, activeFolder, pendingSessionId, refreshBin])

      const restoreEntries = useCallback(async (ids) => {
        if (ids.length === 0) return
        setBinError('')
        try {
          const result = await postJson('/bin/restore', { ids })
          if (!result.ok || !result.data || result.data.ok !== true) {
            setBinError(resolveText(ctx, 'restoreFailed'))
            return
          }
          // Unarchiving is a Client-side call the Host half cannot make on the
          // UI's behalf for the session rows the wheels read.
          let uiWorkspace = null
          try {
            uiWorkspace = ctx.get('uiWorkspace')
          } catch {
            uiWorkspace = null
          }
          const restored = Array.isArray(result.data.restored) ? result.data.restored : []
          if (uiWorkspace && typeof uiWorkspace.unarchiveSession === 'function') {
            for (const item of restored) {
              if (!item || item.kind !== 'session' || !item.refId) continue
              try {
                await uiWorkspace.unarchiveSession(item.refId)
              } catch (reason) {
                console.error('[option-wheel-sidebar] unarchive failed:', reason)
              }
            }
          }
          setFolderIndex(null)
          setPendingFolderIndex(null)
          await refreshBin()
        } catch (reason) {
          console.error('[option-wheel-sidebar] restore failed:', reason)
          setBinError(resolveText(ctx, 'restoreFailed'))
        }
      }, [ctx, refreshBin])

      const purgeEntries = useCallback(async (ids, deleteFiles) => {
        if (ids.length === 0) return
        setBinError('')
        try {
          const result = await postJson('/bin/purge', { ids, deleteFiles: deleteFiles === true })
          if (!result.ok || !result.data || result.data.ok !== true) {
            setBinError(resolveText(ctx, 'purgeFailed'))
            return
          }
          await refreshBin()
        } catch (reason) {
          console.error('[option-wheel-sidebar] purge failed:', reason)
          setBinError(resolveText(ctx, 'purgeFailed'))
        }
      }, [refreshBin])

      const clearBin = useCallback(async () => {
        setBinError('')
        try {
          const result = await postJson('/bin/empty', {})
          if (!result.ok || !result.data || result.data.ok !== true) {
            setBinError(resolveText(ctx, 'purgeFailed'))
            return
          }
          await refreshBin()
        } catch (reason) {
          console.error('[option-wheel-sidebar] empty bin failed:', reason)
          setBinError(resolveText(ctx, 'purgeFailed'))
        }
      }, [refreshBin])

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
            onItemContextMenu: (index, event) => {
              const folder = folders[index]
              if (!folder) return
              const count = sessionsOf(folder.sessionIds).length
              setMenu({
                x: event.clientX,
                y: event.clientY,
                items: [
                  {
                    label: t('newSessionHere'),
                    run: () => {
                      let uiWorkspace = null
                      try {
                        uiWorkspace = ctx.get('uiWorkspace')
                      } catch {
                        uiWorkspace = null
                      }
                      if (uiWorkspace && typeof uiWorkspace.startSession === 'function') {
                        uiWorkspace.startSession(folder.workspaceId)
                      }
                    },
                  },
                  {
                    label: count > 0
                      ? t('moveToBinWithCount').replace('{n}', String(count))
                      : t('moveToBin'),
                    danger: true,
                    separatorBefore: true,
                    run: () => {
                      void moveToBin({
                        kind: 'workspace',
                        refId: folder.workspaceId,
                        label: folder.label,
                        path: folder.path,
                        sessionIds: folder.sessionIds,
                      })
                    },
                  },
                ],
              })
            },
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
              onItemContextMenu: (index, event) => {
                const summary = activeSessions[index]
                if (!summary) return
                setMenu({
                  x: event.clientX,
                  y: event.clientY,
                  items: [
                    {
                      label: t('menuOpen'),
                      run: () => openSession(summary.id),
                    },
                    {
                      label: t('moveToBin'),
                      danger: true,
                      separatorBefore: true,
                      run: () => {
                        void moveToBin({
                          kind: 'session',
                          refId: summary.id,
                          label: summary.displayTitle || summary.id,
                          path: '',
                          sessionIds: [summary.id],
                        })
                      },
                    },
                  ],
                })
              },
            }))

      const openLabel = pendingSession
        ? t('open') + ' · ' + (pendingSession.displayTitle || pendingSession.id)
        : t('open')

      // One row, four actions, in the order they get used: open what the wheel
      // points at, then the two creation entries, then the bin.
      const foot = h('div', { className: 'ows-foot' },
        h('button', {
          type: 'button',
          className: 'ows-btn ows-btn--open ows-btn--primary',
          disabled: !pendingSession,
          title: openLabel,
          onClick: () => { if (pendingSession) openSession(pendingSession.id) },
        }, openLabel),
        h('button', {
          type: 'button',
          className: 'ows-btn ows-btn--icon',
          disabled: busy,
          title: t('newWorkspace'),
          'aria-label': t('newWorkspace'),
          onClick: () => { void addWorkspace() },
        }, '+'),
        h('button', {
          type: 'button',
          className: 'ows-btn ows-btn--icon',
          disabled: !hasWorkspaces,
          title: t('newSession'),
          'aria-label': t('newSession'),
          onClick: newSession,
        }, h('svg', {
          viewBox: '0 0 24 24', width: 15, height: 15, 'aria-hidden': true,
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round',
        },
        h('path', { d: 'M20 14.5a2.5 2.5 0 0 1-2.5 2.5H8l-4 3V6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5z' }),
        h('path', { d: 'M12 8.6v5M9.5 11.1h5' }))),
        h('button', {
          type: 'button',
          className: 'ows-btn ows-btn--icon ows-btn--count',
          title: t('binTitle'),
          'aria-label': t('binTitle') + ' (' + binEntries.length + ')',
          onClick: () => { setBinOpen(true); void refreshBin() },
        }, h('svg', {
          viewBox: '0 0 24 24', width: 15, height: 15, 'aria-hidden': true,
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round',
        },
        h('path', { d: 'M4 7h16M9.5 7V4.8h5V7M6.5 7l1 12.2h9l1-12.2' }),
        h('path', { d: 'M10.4 10.6v5.4M13.6 10.6v5.4' })),
        binEntries.length > 0
          ? h('span', { className: 'ows-btn__count' }, String(binEntries.length))
          : null))

      const errorRow = error ? h('div', { className: 'ows-error' }, error) : null

      // The context menu is rendered here rather than in an overlay slot: it is
      // positioned from pointer coordinates and has to close together with the
      // region it belongs to.
      const menuNode = menu ? h(ContextMenu, {
        x: menu.x,
        y: menu.y,
        items: menu.items,
        onClose: () => setMenu(null),
      }) : null

      const binNode = binOpen ? h(RecycleBin, {
        t,
        entries: binEntries,
        loading: binLoading,
        error: binError,
        onClose: () => setBinOpen(false),
        onRestore: (ids) => { void restoreEntries(ids) },
        onPurge: (ids, deleteFiles) => { void purgeEntries(ids, deleteFiles) },
        onClear: () => { void clearBin() },
      }) : null

      return h('div', { className: 'ows-root', onKeyDown: handleRootKeyDown },
        head,
        h('div', { className: 'ows-wheels' }, folderColumn, sessionColumn),
        errorRow,
        foot,
        menuNode,
        binNode)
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
