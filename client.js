/**
 * dsh-plugin-option-wheel-sidebar — Client half.
 *
 * Replaces the shipped workspace/session region (`sidebar.workspaces`) with two
 * option wheels plus a recent-history strip:
 *
 *   ┌ 最近历史 ────────────────┐  recent sessions, newest first;
 *   │ 会话 A                 │  double-click opens one AND walks both
 *   │ 会话 B                 │  wheels to the folder/row it lives in
 *   └────────────────────────┘
 *   [文件夹轮盘] [会话轮盘]
 *
 * Single click / scroll / drag only moves the highlight; double-click (or
 * Enter on the focused wheel) opens. Data comes from the slot's own props
 * (`useWorkspaces`, `useSessions`, `useSessionStatus`), and opening goes
 * through the `uiWorkspace` service, which is what the shipped browser uses.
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
    const DICT = {
      en: {
        recent: 'Recent',
        noRecent: 'No recent conversations',
        folders: 'Folders',
        sessions: 'Projects',
        emptyFolder: 'No conversations in this folder',
        noWorkspaces: 'No workspaces yet',
        noWorkspaceHint: 'Add a folder from the workspace menu.',
        openFailed: 'Could not open that conversation.',
        newSession: 'New conversation',
        newWorkspace: 'Add folder',
        newSessionFailed: 'Could not start a conversation.',
        addWorkspaceFailed: 'Could not add that folder.',
        binTitle: 'Recycle bin',
        binEmpty: 'The recycle bin is empty',
        binUnavailable: 'The recycle bin host half is not mounted.',
        loading: 'Loading\u2026',
        restore: 'Restore',
        purge: 'Delete',
        clearAll: 'Empty',
        restoreFailed: 'Restore failed.',
        purgeFailed: 'Delete failed.',
        statsEmpty: 'No token data yet',
        inTokens: 'Input',
        outTokens: 'Output',
        cacheRead: 'Cache read',
        cacheWrite: 'Cache write',
        hitRate: 'Cache hit',
        context: 'Context',
        tokenRate: 'Token rate',
        rateLive: 'LIVE',
        rateIdle: 'Idle',
        ratePeak: 'Peak',
        contextLimit: 'Window',
        open: 'Open',
        moveToBin: 'Move to recycle bin',
        moveToBinFailed: 'Could not move that item to the recycle bin.',
        newSessionHere: 'New conversation here',
        cleanupTitle: 'What to remove along with it',
        cleanupIntro: 'Tick the files this conversation produced that should be deleted too. Unticked items stay on disk.',
        cleanupScanning: 'Scanning produced files\u2026',
        cleanupNone: 'Nothing produced by this conversation was found on disk.',
        cleanupNotes: 'Notes',
        cleanupConfirm: 'Delete permanently',
        cleanupCancel: 'Cancel',
        cleanupInspectFailed: 'Could not inspect what this conversation produced.',
        cleanupPartial: 'Some items could not be deleted:',
        cleanupDefaultKeep: 'kept by default',
        cleanupSharedTag: 'used by others',
        catProducedFile: 'Produced file',
        catProducedConfig: 'Produced config',
        catDependency: 'Dependency',
        catSession: 'Conversation log',
        catPresentedFile: 'Presented file',
        catUnverifiedFile: 'Recently written (unverified)',
        catModifiedFile: 'Existing file (modified, kept)',
        catProtectedFile: 'Protected (kept)',
        binEmptyConfirm: 'Empty the recycle bin? Nothing else on disk is deleted.',
        usageSession: 'conversation',
        usageWorkspace: 'project folder',
        usageProject: 'project',
        usageApp: 'application',
        usedBy: 'used by',
        hwTitle: 'Hardware',
        hwMem: 'Memory',
        hwFree: 'free',
        hwVram: 'VRAM',
        hwUnavailable: 'Hardware monitor unavailable',
        hwHintZone: 'ACPI thermal-zone reference (~approximate, not exact core temp)',
        hwHintExact: 'Direct sensor temperature',
        hwHintNone: 'Temperature not exposed by OS (run LibreHardwareMonitor for exact temps)',
        hwSwitchGpu: 'Click to switch between GPU and integrated graphics',
        hwHistory: 'Last 30 samples (~60s)',
      },
      zh: {
        recent: '最近历史',
        noRecent: '暂无最近对话',
        folders: '工作区文件夹',
        sessions: '该文件夹的项目',
        emptyFolder: '这个文件夹里还没有对话',
        noWorkspaces: '还没有工作区',
        noWorkspaceHint: '从工作区菜单里添加一个文件夹。',
        openFailed: '无法打开这个对话。',
        newSession: '新建对话',
        newWorkspace: '添加文件夹',
        newSessionFailed: '无法新建对话。',
        addWorkspaceFailed: '无法添加这个文件夹。',
        binTitle: '回收站',
        binEmpty: '回收站是空的',
        binUnavailable: '回收站宿主端没有挂载。',
        loading: '加载中…',
        restore: '恢复',
        purge: '删除',
        clearAll: '清空',
        restoreFailed: '恢复失败。',
        purgeFailed: '删除失败。',
        statsEmpty: '暂无 Token 数据',
        inTokens: '输入',
        outTokens: '输出',
        cacheRead: '缓存读取',
        cacheWrite: '缓存写入',
        hitRate: '缓存命中',
        context: '上下文',
        tokenRate: 'Token 速率',
        rateLive: '生成中',
        rateIdle: '待机',
        ratePeak: '峰值',
        contextLimit: '上限',
        open: '打开',
        moveToBin: '移入回收站',
        moveToBinFailed: '无法把这一项移入回收站。',
        newSessionHere: '在此新建对话',
        cleanupTitle: '同时清除该对话产生的文件',
        cleanupIntro: '勾选要随对话一起删除的、由该对话产生的文件；未勾选的会保留在磁盘上。',
        cleanupScanning: '正在扫描该对话产生的文件…',
        cleanupNone: '没有找到该对话在磁盘上产生的文件。',
        cleanupNotes: '说明',
        cleanupConfirm: '永久删除',
        cleanupCancel: '取消',
        cleanupInspectFailed: '无法检查该对话产生的文件。',
        cleanupPartial: '部分项目未能删除：',
        cleanupDefaultKeep: '默认保留',
        cleanupSharedTag: '被其他应用/项目使用',
        catProducedFile: '产生的文件',
        catProducedConfig: '产生的配置',
        catDependency: '依赖',
        catSession: '对话日志',
        catPresentedFile: '展示过的文件',
        catUnverifiedFile: '近期写入（未确认）',
        catModifiedFile: '已有文件（仅修改，保留）',
        catProtectedFile: '受保护（保留）',
        binEmptyConfirm: '清空回收站？不会删除磁盘上的其他内容。',
        usageSession: '对话',
        usageWorkspace: '项目文件夹',
        usageProject: '项目',
        usageApp: '应用',
        usedBy: '被以下使用/引用：',
        hwTitle: '硬件监控',
        hwMem: '内存',
        hwFree: '可用',
        hwVram: '显存',
        hwUnavailable: '硬件监控暂不可用',
        hwHintZone: 'ACPI 热区参考温度（~ 表示近似值，非精确核心温度；运行 LibreHardwareMonitor 可显示精确温度）',
        hwHintExact: '传感器实测温度',
        hwHintNone: '当前系统未开放该温度（运行 LibreHardwareMonitor 可读取精确温度）',
        hwSwitchGpu: '点击切换独立显卡 / 核心显卡',
        hwHistory: '最近 30 次采样（约 60 秒）',
      },
    }

    function language() {
      try {
        const lang = String(document.documentElement.lang || navigator.language || 'en')
        return lang.toLowerCase().startsWith('zh') ? 'zh' : 'en'
      } catch {
        return 'en'
      }
    }

    function text(key) {
      const table = DICT[language()] || DICT.en
      return table[key] !== undefined ? table[key] : (DICT.en[key] || key)
    }

    // ── Recycle-bin API ────────────────────────────────────────────────────
    //
    // The bin lives on the Host half (`/dsh-plugin-option-wheel-sidebar/bin…`).
    // Every call is best-effort: a profile without the Host half must leave the
    // wheels working and just report the bin as unavailable.
    const API_ROOT = '/' + PLUGIN_ID
    let apiBase = null
    let apiUnavailable = false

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
          const type = String(response.headers.get('content-type') || '')
          if (!type.includes('application/json')) {
            // The index fallback answered, not this plugin: no Host half here.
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
      if (hostMissing) apiUnavailable = true
      throw lastError || new Error('network error')
    }

    const postJson = (path, body) => api(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    })

    // ── Styles ─────────────────────────────────────────────────────────────
    //
    // Every colour has a literal fallback: a theme that does not define the
    // `--dsw-alias-*` tokens still paints readable text instead of an empty
    // panel.
    const STYLE = `
.ows-root {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  height: 100%;
  padding: 2px 2px 0;
  color: var(--dsw-alias-label-primary, CanvasText);
  font-size: 13px;
  min-height: 0;
  position: relative;
}

.ows-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 0;
}

.ows-section__title,
.ows-wheel__title {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: .04em;
  text-transform: uppercase;
  opacity: .6;
  padding: 0 4px;
}

.ows-recent { overflow-y: auto; overscroll-behavior: contain; }

/* Bottom action bar: sticky above the account footer, with popovers hanging
   right above it so they stay visible wherever the sidebar is scrolled. */
.ows-foot {
  position: sticky;
  bottom: 0;
  z-index: 15;
  flex: 0 0 auto;
  padding: 4px 2px 3px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--dsw-alias-bg-base, #111318) 82%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
}
.ows-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
}

/* Wide mode stretches at least to the bottom of the scrollport, and grows
   naturally into DSH's own sidebar scroll container when content is taller —
   never clipping wheels or painting over the account footer. */
.ows-root--wide { height: auto; overflow: visible; }

.ows-icon {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  height: 26px;
  padding: 0 6px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.ows-icon:hover { background: rgba(128, 128, 128, .16); }
.ows-icon[data-active="1"] { background: rgba(128, 128, 128, .22); }

.ows-badge {
  position: absolute;
  top: -3px;
  right: -3px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 7px;
  background: var(--dsw-alias-brand-primary, #4c8dff);
  color: #fff;
  font-size: 10px;
  line-height: 14px;
  text-align: center;
}

/* Popovers live inside the sticky .ows-foot wrapper, above its toolbar. */
.ows-pop {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + 5px);
  z-index: 20;
  display: flex;
  flex-direction: column;
  max-height: min(54vh, 380px);
  padding: 6px;
  border: 1px solid rgba(128, 128, 128, .3);
  border-radius: 10px;
  background: var(--dsw-alias-bg-elevated, Canvas);
  box-shadow: 0 10px 28px rgba(0, 0, 0, .22);
  overflow: hidden;
}

.ows-pop__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 4px 5px;
  font-size: 11px;
  font-weight: 600;
  opacity: .7;
}

.ows-pop__list { overflow-y: auto; overscroll-behavior: contain; min-height: 0; }

.ows-pop__row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 4px;
  border-radius: 6px;
}

.ows-pop__row:hover { background: rgba(128, 128, 128, .16); }

.ows-pop__label {
  flex: 1 1 auto;
  min-width: 0;
  padding: 2px 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.ows-pop__act {
  flex: 0 0 auto;
  padding: 2px 5px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 11px;
  opacity: .72;
  cursor: pointer;
}

.ows-pop__act:hover { background: rgba(128, 128, 128, .22); opacity: 1; }

.ows-recent__item {
  display: block;
  width: 100%;
  padding: 5px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.ows-recent__item:hover { background: rgba(128, 128, 128, .16); }
.ows-recent__item[data-current="1"] {
  color: var(--dsw-alias-brand-primary, inherit);
  font-weight: 600;
}
.ows-recent__empty { padding: 4px 8px; opacity: .55; font-size: 12px; }

/* The wheels take every pixel the dashboard and toolbar do not need, so the
   middle of the panel is all wheel and the cards sit at the bottom. */
.ows-wheels {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 8px;
  flex: 1 1 auto;
  min-height: 170px;
}

.ows-wheels > .ows-section {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

/* ── Dashboard: glass telemetry 2x2 cards above the hardware panel ── */
.ows-dash {
  flex: 0 0 auto;
  min-height: 0;
  overflow: visible;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 7px;
  align-content: start;
  padding: 4px 2px 3px;
}

.ows-card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 7px 9px 0;
  border: 1px solid color-mix(in srgb, var(--ows-accent, #7cc4ff) 25%, rgba(128, 128, 128, .12));
  border-radius: 13px;
  background:
    radial-gradient(105% 85% at 8% 0%, color-mix(in srgb, var(--ows-accent, #7cc4ff) 21%, transparent) 0%, transparent 70%),
    radial-gradient(80% 60% at 100% 100%, color-mix(in srgb, var(--ows-accent, #7cc4ff) 9%, transparent) 0%, transparent 75%),
    linear-gradient(168deg,
      color-mix(in srgb, var(--dsw-alias-bg-elevated, #181a22) 92%, var(--ows-accent, #7cc4ff) 8%),
      var(--dsw-alias-bg-elevated, #14161d));
  box-shadow:
    0 10px 24px -14px color-mix(in srgb, var(--ows-accent, #7cc4ff) 35%, rgba(0, 0, 0, .65)),
    inset 0 1px 0 rgba(255, 255, 255, .07);
  overflow: hidden;
  transition: transform .2s cubic-bezier(.2, .8, .2, 1), border-color .2s ease, box-shadow .2s ease;
  animation: ows-card-in .36s cubic-bezier(.2, .8, .2, 1) both;
}

.ows-card:hover {
  transform: translateY(-1.5px);
  border-color: color-mix(in srgb, var(--ows-accent, #7cc4ff) 50%, transparent);
  box-shadow:
    0 14px 30px -14px color-mix(in srgb, var(--ows-accent, #7cc4ff) 52%, rgba(0, 0, 0, .55)),
    inset 0 1px 0 rgba(255, 255, 255, .11);
}

/* Top hairline specular sheen fading from the accent color */
.ows-card::before {
  content: '';
  position: absolute;
  top: 0;
  left: 8%;
  right: 8%;
  height: 1px;
  background: linear-gradient(90deg, transparent,
    color-mix(in srgb, var(--ows-accent, #7cc4ff) 70%, transparent), transparent);
  opacity: .85;
  pointer-events: none;
}

@keyframes ows-card-in {
  from { opacity: 0; transform: translateY(5px); }
  to { opacity: 1; transform: translateY(0); }
}

@media (prefers-reduced-motion: reduce) {
  .ows-card, .ows-card__beat--on { animation: none; }
}

.ows-card--empty {
  grid-column: 1 / -1;
  align-items: center;
  justify-content: center;
  min-height: 60px;
  font-size: 11px;
  opacity: .65;
}

.ows-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
}

.ows-card__label {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 10px;
  font-weight: 550;
  letter-spacing: .02em;
  white-space: nowrap;
  overflow: hidden;
}

.ows-card__label-text {
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: .85;
}

.ows-card__ico {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 6px;
  line-height: 1;
  color: var(--ows-accent, #7cc4ff);
  background: linear-gradient(145deg,
    color-mix(in srgb, var(--ows-accent, #7cc4ff) 26%, transparent),
    color-mix(in srgb, var(--ows-accent, #7cc4ff) 10%, transparent));
  border: 1px solid color-mix(in srgb, var(--ows-accent, #7cc4ff) 30%, transparent);
  box-shadow: 0 0 12px -3px color-mix(in srgb, var(--ows-accent, #7cc4ff) 55%, transparent);
}

.ows-card__delta {
  flex: 0 0 auto;
  font-size: 9px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: .01em;
  color: var(--ows-accent, #7cc4ff);
  opacity: .9;
}

/* Compact glowing live dot (no text pill so narrow card labels never truncate) */
.ows-card__beat {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: rgba(128, 128, 128, .28);
  transition: background .25s ease, box-shadow .25s ease;
}

.ows-card__beat--on {
  background: var(--ows-accent, #34d399);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ows-accent, #34d399) 16%, transparent),
    0 0 8px color-mix(in srgb, var(--ows-accent, #34d399) 75%, transparent);
  animation: ows-pulse 1.6s ease-in-out infinite;
}

@keyframes ows-pulse {
  0%, 100% { transform: scale(1); opacity: 1; }
  50% { transform: scale(1.28); opacity: .78; }
}

.ows-card__valrow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  margin-top: 5px;
  min-height: 23px;
}

.ows-card__numwrap {
  display: flex;
  align-items: baseline;
  min-width: 0;
  overflow: hidden;
}

.ows-card__num {
  font-size: 20px;
  font-weight: 700;
  line-height: 1.1;
  letter-spacing: -.03em;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-primary, CanvasText);
  text-shadow: 0 0 18px color-mix(in srgb, var(--ows-accent, #7cc4ff) 22%, transparent);
  white-space: nowrap;
}

.ows-card__unit {
  margin-left: 4px;
  font-size: 9.5px;
  font-weight: 650;
  letter-spacing: 0;
  color: var(--ows-accent, #34d399);
  opacity: .95;
  white-space: nowrap;
}

.ows-card__unit--pct { font-size: 11px; }

.ows-card__pill {
  flex: 0 0 auto;
  padding: 1px 5px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  color: var(--ows-accent, #f5a524);
  background: color-mix(in srgb, var(--ows-accent, #f5a524) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--ows-accent, #f5a524) 28%, transparent);
}

.ows-card__ring { flex: 0 0 auto; display: block; }

.ows-card__sub {
  margin-top: 2px;
  padding-bottom: 4px;
  font-size: 9.5px;
  line-height: 1.25;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: .62;
}

/* Full-bleed area chart anchored to the card's bottom edge */
.ows-card__spark {
  margin: auto -9px 0;
  width: calc(100% + 18px);
  height: 22px;
  position: relative;
}
.ows-card__spark svg { display: block; width: 100%; height: 100%; }

.ows-wheel {
  position: relative;
  width: 100%;
  height: auto;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  cursor: grab;
  user-select: none;
  touch-action: none;
  outline: none;
  -webkit-mask-image: linear-gradient(to bottom, transparent, #000 12%, #000 88%, transparent);
  mask-image: linear-gradient(to bottom, transparent, #000 12%, #000 88%, transparent);
}

.ows-wheel:focus-visible { box-shadow: inset 0 0 0 2px var(--dsw-alias-brand-primary, #7cc4ff); border-radius: 8px; }
.ows-wheel--dragging { cursor: grabbing; }
.ows-wheel, .ows-wheel * { user-select: none; -webkit-user-select: none; }
.ows-wheel ::selection { background: transparent; color: inherit; }

.ows-wheel__item {
  position: absolute;
  top: 50%;
  left: var(--ow-inset, 10px);
  max-width: calc(100% - var(--ow-inset, 10px) - 6px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--ow-font-size, .95rem);
  line-height: 1.2;
  font-weight: 300;
  transform-origin: left center;
  cursor: pointer;
  will-change: transform, opacity, filter;
  color: inherit;
}

.ows-wheel__item--selected {
  color: var(--dsw-alias-brand-primary, inherit);
  font-weight: 600;
}
.ows-root .ows-wheel .ows-wheel__item,
.ows-root .ows-wheel .ows-wheel__item[aria-selected="true"] {
  background: transparent !important;
  box-shadow: none !important;
  border: 0;
  padding: 0;
}
.ows-root .ows-wheel .ows-wheel__item--selected {
  color: var(--dsw-alias-brand-primary, #7cc4ff);
  font-weight: 600;
  text-shadow: 0 0 18px color-mix(in srgb, var(--dsw-alias-brand-primary, #7cc4ff) 45%, transparent);
}

.ows-dot {
  display: inline-block;
  width: 5px; height: 5px;
  margin-left: 5px;
  border-radius: 50%;
  vertical-align: middle;
  background: var(--dsw-alias-brand-primary, #7cc4ff);
}
.ows-dot--waiting { background: var(--dsw-alias-state-warning-primary, #f5a524); }
.ows-dot--done { background: var(--dsw-alias-state-success-primary, #35c46a); }

.ows-empty { padding: 10px 8px; opacity: .65; font-size: 12px; line-height: 1.55; }
.ows-error { padding: 2px 8px; font-size: 12px; color: var(--dsw-alias-state-error-primary, #ff7b72); }

.ows-menu {
  position: fixed;
  z-index: 80;
  min-width: 168px;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 1px solid rgba(128, 128, 128, .3);
  border-radius: 9px;
  background: var(--dsw-alias-bg-elevated, Canvas);
  color: var(--dsw-alias-label-primary, CanvasText);
  box-shadow: 0 10px 28px rgba(0, 0, 0, .25);
}

.ows-menu__act {
  text-align: left;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  padding: 6px 8px;
  cursor: pointer;
}

.ows-menu__act:hover { background: rgba(128, 128, 128, .16); }
.ows-menu__act--danger { color: var(--dsw-alias-state-error-primary, #ff7b72); }

.ows-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 70;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, .35);
}

.ows-modal {
  width: min(440px, calc(100vw - 24px));
  max-height: min(78vh, 560px);
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid rgba(128, 128, 128, .3);
  background: var(--dsw-alias-bg-elevated, Canvas);
  color: var(--dsw-alias-label-primary, CanvasText);
  box-shadow: 0 14px 40px rgba(0, 0, 0, .3);
  font-size: 13px;
}

.ows-modal__title { font-weight: 600; font-size: 14px; }
.ows-modal__intro { opacity: .7; font-size: 12px; line-height: 1.5; }
.ows-modal__list { overflow-y: auto; min-height: 0; display: flex; flex-direction: column; gap: 8px; }

.ows-plan {
  border: 1px solid rgba(128, 128, 128, .25);
  border-radius: 8px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ows-plan__entry { font-weight: 600; font-size: 12px; padding: 0 2px; }

.ows-plan__row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: start;
  gap: 2px 6px;
  padding: 4px;
  border-radius: 6px;
  cursor: pointer;
}

.ows-plan__row:hover { background: rgba(128, 128, 128, .1); }
.ows-plan__row[data-disabled="1"] { cursor: default; opacity: .6; }
.ows-plan__row input { margin: 2px 0 0; }
.ows-plan__name { font-size: 12px; word-break: break-all; line-height: 1.45; }
.ows-plan__meta { font-size: 11px; opacity: .65; line-height: 1.45; word-break: break-all; }
.ows-plan__shared { font-size: 11px; line-height: 1.45; word-break: break-all; color: var(--dsw-alias-state-warning-primary, #b7791f); }
.ows-modal__notes { font-size: 11px; opacity: .7; white-space: pre-wrap; max-height: 84px; overflow-y: auto; }
.ows-modal__actions { display: flex; justify-content: flex-end; gap: 8px; }

.ows-modal__btn {
  border: 1px solid rgba(128, 128, 128, .35);
  border-radius: 8px;
  padding: 6px 12px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.ows-modal__btn--danger { background: var(--dsw-alias-state-error-primary, #d64545); border-color: transparent; color: #fff; }
.ows-modal__btn:disabled { opacity: .5; cursor: default; }

/* Hardware monitor panel: sits between the token dashboard and the bottom
   action bar, keeping a fixed natural height so the wheels get the rest. */
.ows-hw {
  flex: 0 0 auto;
  margin: 2px 2px 0;
  padding: 5px 9px 6px;
  border: 1px solid rgba(128, 128, 128, .16);
  border-radius: 11px;
  background: linear-gradient(165deg, rgba(128, 128, 128, .1), rgba(128, 128, 128, .03));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .04);
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.ows-hw__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 9.5px;
  letter-spacing: .08em;
  text-transform: uppercase;
  opacity: .7;
  cursor: pointer;
  user-select: none;
}

.ows-hw__head-left { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.ows-hw__chev { font-size: 10px; opacity: .8; transition: transform .18s ease; display: inline-block; }

.ows-hw__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #34d399;
  box-shadow: 0 0 6px rgba(52, 211, 153, .6);
  display: inline-block;
}

.ows-hw__row { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; }
.ows-hw__main { flex: 1 1 auto; min-width: 0; }

.ows-hw__name {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  min-width: 0;
}

.ows-hw__label {
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.ows-hw__chip {
  flex: 0 0 auto;
  font-size: 9px;
  font-weight: 700;
  line-height: 1.45;
  padding: 0 4px;
  border-radius: 4px;
  border: 1px solid var(--ows-hw-accent, rgba(128, 128, 128, .4));
  color: var(--ows-hw-accent, inherit);
}

.ows-hw__switch {
  border: 0;
  background: transparent;
  color: inherit;
  opacity: .55;
  padding: 0 1px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  flex: 0 0 auto;
}

.ows-hw__switch:hover { opacity: 1; color: var(--ows-hw-accent, inherit); }

.ows-hw__track {
  margin-top: 3px;
  height: 3px;
  border-radius: 999px;
  background: rgba(128, 128, 128, .18);
  overflow: hidden;
}

.ows-hw__bar {
  height: 100%;
  border-radius: 999px;
  background: var(--ows-hw-accent, #38bdf8);
  transition: width .35s ease;
}

.ows-hw__sub { margin-top: 2px; font-size: 9.5px; opacity: .6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ows-hw__side { flex: 0 0 auto; display: flex; align-items: center; gap: 5px; }

.ows-hw__pct {
  font-size: 14px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  min-width: 34px;
  text-align: right;
}

.ows-hw__temp {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 5px;
  background: rgba(128, 128, 128, .13);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.ows-hw__spark { width: 30px; height: 16px; flex: 0 0 auto; }
.ows-hw__spark svg { width: 100%; height: 100%; display: block; overflow: visible; }

.ows-hw__mem {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-top: 5px;
  border-top: 1px solid rgba(128, 128, 128, .12);
  font-size: 10px;
}

.ows-hw__memline { display: flex; justify-content: space-between; gap: 6px; white-space: nowrap; }
.ows-hw__memfree { opacity: .62; }
.ows-hw__mem .ows-hw__track { margin-top: 0; height: 3px; }
.ows-hw__empty { font-size: 11px; opacity: .55; padding: 4px 0; }
`

    // ── OptionWheel ────────────────────────────────────────────────────────
    //
    // Trimmed port of React Bits' OptionWheel: one rAF loop eases the wheel
    // toward its target, then lays every row on a circle whose radius keeps the
    // arc between neighbours equal to one row height. Finite lists only.
    function OptionWheel(props) {
      const items = props.items || []
      const selected = typeof props.selected === 'number' ? props.selected : 0
      const onSelect = props.onSelect
      const onActivate = props.onActivate
      const onItemContextMenu = props.onItemContextMenu
      const side = props.side === 'right' ? 'right' : 'left'
      const fontSize = props.fontSize === undefined ? 0.95 : props.fontSize
      const spacing = props.spacing === undefined ? 1.35 : props.spacing
      const curve = props.curve === undefined ? 1 : props.curve
      const tilt = props.tilt === undefined ? 7 : props.tilt
      const blur = props.blur === undefined ? 1.6 : props.blur
      const fade = props.fade === undefined ? 0.2 : props.fade
      const minOpacity = 0.06
      const ariaLabel = props.ariaLabel || 'Option wheel'

      const rootRef = useRef(null)
      const itemRefs = useRef([])
      const posRef = useRef(selected)
      const targetRef = useRef(selected)
      const rafRef = useRef(null)
      const lastRef = useRef(0)
      const dragRef = useRef(null)
      const dragMovedRef = useRef(false)
      const lastClickRef = useRef(0)
      const snapRef = useRef(null)
      const emitRef = useRef(selected)
      const cbRef = useRef({ onSelect, onActivate, count: items.length })
      cbRef.current = { onSelect, onActivate, count: items.length }

      const [dragging, setDragging] = useState(false)

      const rowH = Math.max(fontSize * spacing * 16, 1)
      const cfgRef = useRef({})
      cfgRef.current = { count: items.length, rowH, curve, tilt, blur, fade, minOpacity }

      const runFrame = useCallback((now) => {
        const dt = Math.min((now - lastRef.current) / 1000, 0.05)
        lastRef.current = now
        const cfg = cfgRef.current
        const tau = 0.16
        const k = 1 - Math.exp(-dt / tau)

        let next = posRef.current + (targetRef.current - posRef.current) * k
        const settled = Math.abs(targetRef.current - next) < 0.001
        if (settled) next = targetRef.current
        posRef.current = next

        const n = cfg.count
        const mirror = side === 'right' ? -1 : 1
        const tiltRad = (cfg.tilt * Math.PI) / 180
        const R = tiltRad > 0.0005 ? cfg.rowH / tiltRad : 0

        for (let i = 0; i < n; i++) {
          const el = itemRefs.current[i]
          if (!el) continue
          const d = i - next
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
      }, [side])

      const startLoop = useCallback(() => {
        if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
        lastRef.current = performance.now()
        rafRef.current = requestAnimationFrame(runFrame)
      }, [runFrame])

      /** Move the target, then report the settled index to the parent. */
      const aim = useCallback((value, snap) => {
        const count = cbRef.current.count
        if (count === 0) return
        let v = Math.min(Math.max(value, 0), count - 1)
        if (snap) v = Math.round(v)
        targetRef.current = v
        startLoop()
        const idx = Math.round(v)
        if (snap && idx !== emitRef.current) {
          emitRef.current = idx
          const cb = cbRef.current.onSelect
          if (typeof cb === 'function') cb(idx)
        }
      }, [startLoop])

      // External selection (e.g. a recent-history click) wins over the internal
      // target, so the wheel walks to the row the caller asked for.
      useEffect(() => {
        if (selected === emitRef.current && Math.round(targetRef.current) === selected) return
        emitRef.current = selected
        targetRef.current = selected
        startLoop()
      }, [selected, startLoop])

      useEffect(() => {
        targetRef.current = Math.min(targetRef.current, Math.max(items.length - 1, 0))
        posRef.current = Math.min(posRef.current, Math.max(items.length - 1, 0))
        startLoop()
      }, [items.length, startLoop])

      useEffect(() => () => {
        if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
        rafRef.current = null
        if (snapRef.current) clearTimeout(snapRef.current)
      }, [])

      // Non-passive wheel listener: one notch moves exactly one row, a touchpad
      // moves continuously, and the wheel snaps 140 ms after the last event.
      useEffect(() => {
        const el = rootRef.current
        if (!el) return undefined
        const onWheel = (event) => {
          event.preventDefault()
          event.stopPropagation()
          const cfg = cfgRef.current
          const delta = event.deltaMode === 1 ? event.deltaY * 24 : event.deltaY
          const step = Math.max(-1, Math.min(1, delta / cfg.rowH))
          aim(targetRef.current + step, false)
          if (snapRef.current) clearTimeout(snapRef.current)
          snapRef.current = setTimeout(() => aim(targetRef.current, true), 140)
        }
        el.addEventListener('wheel', onWheel, { passive: false })
        return () => {
          el.removeEventListener('wheel', onWheel)
          if (snapRef.current) clearTimeout(snapRef.current)
        }
      }, [aim])

      const onPointerDown = useCallback((event) => {
        if (event.button !== undefined && event.button !== 0) return
        dragRef.current = { y: event.clientY, start: targetRef.current, id: event.pointerId }
        dragMovedRef.current = false
        setDragging(true)
      }, [])

      const onPointerMove = useCallback((event) => {
        const drag = dragRef.current
        if (!drag) return
        const dy = event.clientY - drag.y
        if (!dragMovedRef.current && Math.abs(dy) > 4) {
          dragMovedRef.current = true
          try { rootRef.current.setPointerCapture(drag.id) } catch { /* pointer already gone */ }
        }
        if (dragMovedRef.current) aim(drag.start - dy / cfgRef.current.rowH, false)
      }, [aim])

      const endDrag = useCallback(() => {
        dragRef.current = null
        setDragging(false)
        if (dragMovedRef.current) aim(targetRef.current, true)
      }, [aim])

      const activate = useCallback((index) => {
        const cb = cbRef.current.onActivate
        if (typeof cb !== 'function') return
        if (index < 0 || index >= cbRef.current.count) return
        emitRef.current = index
        targetRef.current = index
        startLoop()
        cb(index)
      }, [startLoop])

      const handleItemClick = useCallback((index) => {
        if (dragMovedRef.current) return
        // The first click snaps; a second click on the (now centred) row within
        // 400 ms opens it. A DOM dblclick cannot be used: the row has already
        // slid out from under the pointer by then.
        const now = performance.now()
        const isSecond = now - lastClickRef.current < 400
        lastClickRef.current = now
        aim(index, true)
        if (isSecond) activate(index)
      }, [aim, activate])

      const handleKeyDown = useCallback((event) => {
        let delta = 0
        if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') delta = -1
        else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') delta = 1
        else if (event.key === 'Enter') {
          event.preventDefault()
          activate(Math.round(targetRef.current))
          return
        } else return
        event.preventDefault()
        aim(Math.round(targetRef.current) + delta, true)
      }, [aim, activate])

      const rootClass = 'ows-wheel' + (dragging ? ' ows-wheel--dragging' : '')

      return h('div', {
        ref: rootRef,
        role: 'listbox',
        tabIndex: 0,
        'aria-label': ariaLabel,
        className: rootClass,
        style: {
          '--ow-font-size': fontSize + 'rem',
          '--ow-inset': '10px',
        },
        onPointerDown,
        onPointerMove,
        onPointerUp: endDrag,
        onPointerCancel: endDrag,
        onKeyDown: handleKeyDown,
      }, items.map((item, index) => h('div', {
        key: (item && item.key !== undefined ? item.key : index) + '',
        ref: (el) => { itemRefs.current[index] = el },
        role: 'option',
        'aria-selected': selected === index,
        className: 'ows-wheel__item' + (selected === index ? ' ows-wheel__item--selected' : ''),
        title: item && item.label ? item.label : '',
        onClick: () => handleItemClick(index),
        onContextMenu: (event) => {
          if (typeof onItemContextMenu !== 'function') return
          event.preventDefault()
          event.stopPropagation()
          onItemContextMenu(index, event)
        },
      }, item && item.label ? item.label : String(item),
        item && item.dot ? h('span', { className: 'ows-dot' + (item.dot === 'running' ? '' : ' ows-dot--' + item.dot) }) : null)))
    }

    // ── Region ─────────────────────────────────────────────────────────────

    /** Session label: the titled projection, else the row title, else the id. */
    function sessionLabel(summary) {
      if (!summary) return ''
      const values = summary.projectionValues
      const projected = values && typeof values.title === 'string' ? values.title.trim() : ''
      if (projected !== '') return projected
      if (typeof summary.displayTitle === 'string' && summary.displayTitle.trim() !== '') return summary.displayTitle
      if (typeof summary.title === 'string' && summary.title.trim() !== '') return summary.title
      return String(summary.id || '')
    }

    function cleanupCategoryLabel(category) {
      const map = {
        producedFile: 'catProducedFile',
        producedConfig: 'catProducedConfig',
        dependency: 'catDependency',
        session: 'catSession',
        presentedFile: 'catPresentedFile',
        unverifiedFile: 'catUnverifiedFile',
        modifiedFile: 'catModifiedFile',
        protected: 'catProtectedFile',
      }
      return text(map[category] || category)
    }

    function usageLabel(usage) {
      if (!usage) return ''
      const map = { session: 'usageSession', workspace: 'usageWorkspace', source: 'usageProject', manifest: 'usageProject', app: 'usageApp' }
      const kind = map[usage.type] ? text(map[usage.type]) : String(usage.type || '')
      return kind + ' \u300c' + String(usage.name || '') + '\u300d'
    }

    /** Modal listing what a bin purge would additionally remove from disk. */
    function CleanupDialog(props) {
      const plans = Array.isArray(props.plans) ? props.plans : []
      const busy = props.busy === true
      const [checked, setChecked] = useState(() => {
        const next = new Set()
        for (const plan of plans) {
          for (const item of plan.items || []) {
            if (item.deletable === true && item.defaultDelete === true) next.add(item.id)
          }
        }
        return next
      })
      const toggle = (id) => {
        setChecked((previous) => {
          const next = new Set(previous)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return next
        })
      }
      const count = checked.size

      return h('div', {
        className: 'ows-modal-backdrop',
        onPointerDown: (event) => { if (event.target === event.currentTarget && !busy) props.onCancel() },
      }, h('div', { className: 'ows-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': text('cleanupTitle') },
        h('div', { className: 'ows-modal__title' }, text('cleanupTitle')),
        h('div', { className: 'ows-modal__intro' }, text('cleanupIntro')),
        h('div', { className: 'ows-modal__list' },
          plans.length === 0
            ? h('div', { className: 'ows-plan__meta' }, text('cleanupNone'))
            : plans.map((plan) => {
              const items = Array.isArray(plan.items) ? plan.items : []
              const notes = Array.isArray(plan.notes) ? plan.notes : []
              return h('div', { key: String(plan.entryId), className: 'ows-plan' },
                h('div', { className: 'ows-plan__entry' }, plan.label || plan.entryId),
                items.length === 0
                  ? h('div', { className: 'ows-plan__meta' }, text('cleanupNone'))
                  : items.map((item) => {
                    const deletable = item.deletable === true
                    const usageList = Array.isArray(item.usage) ? item.usage : []
                    const shared = item.shared === true || usageList.length > 0
                    return h('label', {
                      key: String(item.id),
                      className: 'ows-plan__row',
                      'data-disabled': deletable ? '0' : '1',
                    },
                      h('input', {
                        type: 'checkbox',
                        checked: deletable && checked.has(item.id),
                        disabled: !deletable || busy,
                        onChange: () => toggle(item.id),
                      }),
                      h('span', null,
                        h('div', { className: 'ows-plan__name', title: item.path }, String(item.path || '')),
                        h('div', { className: 'ows-plan__meta' },
                          cleanupCategoryLabel(item.category)
                          + (deletable && item.defaultDelete !== true ? ' \u00b7 ' + text('cleanupDefaultKeep') : '')
                          + (item.reason ? ' \u00b7 ' + String(item.reason) : '')),
                        shared ? h('div', { className: 'ows-plan__shared' },
                          text('usedBy') + ' ' + usageList.map(usageLabel).join(language() === 'zh' ? '\u3001' : ', ')) : null))
                  }),
                notes.length === 0 ? null : h('div', { className: 'ows-modal__notes' },
                  text('cleanupNotes') + (language() === 'zh' ? '\uff1a' : ': ') + '\n' + notes.map((note) => String(note && note.text ? note.text : note)).join('\n')))
            })),
        h('div', { className: 'ows-modal__actions' },
          h('button', {
            type: 'button',
            className: 'ows-modal__btn',
            disabled: busy,
            onClick: () => props.onCancel(),
          }, text('cleanupCancel')),
          h('button', {
            type: 'button',
            className: 'ows-modal__btn ows-modal__btn--danger',
            disabled: busy,
            onClick: () => props.onConfirm(Array.from(checked)),
          }, text('cleanupConfirm') + (count > 0 ? ' (' + count + ')' : '')))))
    }

    function HardwarePanel(props) {
      const visible = props.visible !== false
      const [data, setData] = useState(null)
      const [failed, setFailed] = useState(false)
      const [gpuId, setGpuId] = useState(() => {
        try { return localStorage.getItem('ows.hw.gpuId') || '' } catch { return '' }
      })
      const histRef = useRef({ cpu: [], gpus: {} })
      const lastTsRef = useRef(0)
      const hasDataRef = useRef(false)
      const [open, setOpen] = useState(() => {
        try { const saved = localStorage.getItem('ows.hw.open'); return saved === null ? true : saved === '1' } catch { return true }
      })
      const toggleOpen = () => {
        setOpen((prev) => {
          const next = !prev
          try { localStorage.setItem('ows.hw.open', next ? '1' : '0') } catch { /* ignore */ }
          return next
        })
      }

      useEffect(() => {
        if (!visible) return undefined
        let alive = true
        let timer = null
        const tick = async () => {
          if (!alive) return
          if (!document.hidden) {
            try {
              const result = await api('/hardware')
              if (!alive) return
              const payload = result && result.data
              if (result && result.ok && payload && payload.ok) {
                hasDataRef.current = true
                setData(payload)
                setFailed(false)
                if (payload.ts && payload.ts !== lastTsRef.current) {
                  lastTsRef.current = payload.ts
                  const push = (list, value) => {
                    if (typeof value !== 'number' || !Number.isFinite(value)) return list
                    const next = list.concat([Math.max(0, Math.min(100, value))])
                    return next.length > 30 ? next.slice(next.length - 30) : next
                  }
                  const cpuU = payload.cpu && payload.cpu.usage
                  histRef.current.cpu = push(histRef.current.cpu, cpuU)
                  const gpus = Array.isArray(payload.gpus) ? payload.gpus : []
                  for (const gpu of gpus) {
                    histRef.current.gpus[gpu.id] = push(histRef.current.gpus[gpu.id] || [], gpu.usage)
                  }
                }
              } else if (!hasDataRef.current) {
                setFailed(true)
              }
            } catch {
              if (alive && !hasDataRef.current) setFailed(true)
            }
          }
          if (alive) timer = setTimeout(tick, 2000)
        }
        tick()
        const onVisibility = () => {
          if (!document.hidden && alive) {
            if (timer) clearTimeout(timer)
            tick()
          }
        }
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          alive = false
          if (timer) clearTimeout(timer)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [visible])

      if (!visible) return null

      const gb = (bytes) => {
        if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '\u2014'
        return (bytes / 1073741824).toFixed(1).replace(/\.0$/, '')
      }

      const miniSpark = (series, accent) => {
        if (!series || series.length < 2) return null
        const step = 30 / (series.length - 1)
        const points = series
          .map((v, i) => (i * step).toFixed(2) + ',' + (15 - (v / 100) * 13).toFixed(2))
          .join(' ')
        return h('div', { className: 'ows-hw__spark', title: text('hwHistory') },
          h('svg', { viewBox: '0 0 30 16', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
            h('polyline', {
              points,
              fill: 'none',
              stroke: accent,
              'stroke-width': '1.4',
              'stroke-linecap': 'round',
              'stroke-linejoin': 'round',
              'vector-effect': 'non-scaling-stroke',
            })))
      }

      const tempBadge = (item) => {
        const t = item && item.temp
        if (typeof t !== 'number' || !Number.isFinite(t)) {
          return h('span', { className: 'ows-hw__temp', title: text('hwHintNone') }, '\u2014')
        }
        const approx = item.tempSource === 'thermal-zone'
        const color = t >= 85 ? '#f87171' : t >= 75 ? '#fbbf24' : undefined
        return h('span', {
          className: 'ows-hw__temp',
          style: color ? { color } : undefined,
          title: approx ? text('hwHintZone') : text('hwHintExact'),
        }, (approx ? '~' : '') + Math.round(t) + '\u00B0C')
      }

      const head = h('div', { className: 'ows-hw__head', onClick: toggleOpen },
        h('span', { className: 'ows-hw__head-left' },
          h('span', { className: 'ows-hw__dot', style: failed ? { background: '#f87171', boxShadow: 'none' } : undefined }),
          h('span', null, text('hwTitle'))),
        h('span', { className: 'ows-hw__chev' }, open ? '\u25B4' : '\u25BE'))

      if (!data) {
        if (!failed || !open) return null
        return h('div', { className: 'ows-hw' }, head,
          h('div', { className: 'ows-hw__empty' }, text('hwUnavailable')))
      }

      if (!open) return h('div', { className: 'ows-hw' }, head)

      const cpu = data.cpu || {}
      const cpuPct = typeof cpu.usage === 'number' ? Math.round(cpu.usage) : null
      const cpuRow = h('div', { key: 'cpu', className: 'ows-hw__row', style: { '--ows-hw-accent': '#38bdf8' } },
        h('div', { className: 'ows-hw__main' },
          h('div', { className: 'ows-hw__name', title: cpu.model || '' },
            h('span', { className: 'ows-hw__chip' }, 'CPU'),
            h('span', { className: 'ows-hw__label' }, cpu.shortModel || cpu.model || 'CPU')),
          h('div', { className: 'ows-hw__track' },
            h('div', { className: 'ows-hw__bar', style: { width: (cpuPct === null ? 0 : cpuPct) + '%' } }))),
        h('div', { className: 'ows-hw__side' },
          miniSpark(histRef.current.cpu, '#38bdf8'),
          h('span', { className: 'ows-hw__pct' }, cpuPct === null ? '\u2014' : cpuPct + '%'),
          tempBadge(cpu)))

      const gpus = Array.isArray(data.gpus) ? data.gpus : []
      let gpuIdx = gpus.findIndex((g) => g.id === gpuId)
      if (gpuIdx < 0) gpuIdx = 0
      const gpu = gpus[gpuIdx] || null
      let gpuRow = null
      if (gpu) {
        const accent = gpu.kind === 'nvidia' ? '#8cd600' : '#f472b6'
        const gpuPct = typeof gpu.usage === 'number' ? Math.round(gpu.usage) : null
        const switchGpu = (event) => {
          event.stopPropagation()
          if (gpus.length < 2) return
          const next = gpus[(gpuIdx + 1) % gpus.length]
          setGpuId(next.id)
          try { localStorage.setItem('ows.hw.gpuId', next.id) } catch { /* ignore */ }
        }
        gpuRow = h('div', { key: 'gpu', className: 'ows-hw__row', style: { '--ows-hw-accent': accent } },
          h('div', { className: 'ows-hw__main' },
            h('div', { className: 'ows-hw__name', title: gpu.name || '' },
              h('span', { className: 'ows-hw__chip' }, 'GPU'),
              h('span', { className: 'ows-hw__label' }, gpu.shortName || gpu.name || 'GPU'),
              gpus.length > 1 ? h('button', {
                type: 'button',
                className: 'ows-hw__switch',
                title: text('hwSwitchGpu') + ' (' + (gpuIdx + 1) + '/' + gpus.length + ')',
                'aria-label': text('hwSwitchGpu'),
                onClick: switchGpu,
              }, '\u21C4') : null),
            h('div', { className: 'ows-hw__track' },
              h('div', { className: 'ows-hw__bar', style: { width: (gpuPct === null ? 0 : gpuPct) + '%' } })),
            gpu.vramTotal
              ? h('div', { className: 'ows-hw__sub' },
                text('hwVram') + ' ' + gb(gpu.vramUsed) + ' / ' + gb(gpu.vramTotal) + ' GB')
              : null),
          h('div', { className: 'ows-hw__side' },
            miniSpark(histRef.current.gpus[gpu.id], accent),
            h('span', { className: 'ows-hw__pct' }, gpuPct === null ? '\u2014' : gpuPct + '%'),
            tempBadge(gpu)))
      }

      const mem = data.mem || {}
      const memPct = mem.total > 0 && typeof mem.used === 'number'
        ? Math.max(0, Math.min(100, Math.round((mem.used / mem.total) * 100)))
        : 0
      const memRow = mem.total ? h('div', {
        key: 'mem',
        className: 'ows-hw__mem',
        style: { '--ows-hw-accent': '#94a3b8' },
      },
        h('div', { className: 'ows-hw__memline' },
          h('span', null, text('hwMem') + ' ' + gb(mem.used) + ' / ' + gb(mem.total) + ' GB'),
          h('span', { className: 'ows-hw__memfree' }, text('hwFree') + ' ' + gb(mem.free) + ' GB')),
        h('div', { className: 'ows-hw__track' },
          h('div', { className: 'ows-hw__bar', style: { width: memPct + '%' } }))) : null

      return h('div', { className: 'ows-hw' }, head, open ? cpuRow : null, open ? gpuRow : null, open ? memRow : null)
    }

    /**
     * Pure EMA throughput estimator over cumulative `outputTokens` samples.
     * First sample only anchors the baseline (rate 0); counter jumps implying
     * >2000 tok/s (session reload / replay) are ignored, and an idle gap decays
     * to 0 within a few seconds. Never mutates `prev`.
     */
    function stepOutputRate(prev, outTokens, now) {
      const cur = {
        out: outTokens,
        at: now,
        rate: prev ? prev.rate : 0,
        lastActiveAt: prev ? prev.lastActiveAt : 0,
      }
      if (!prev || prev.out === null || prev.out === undefined || now <= prev.at) {
        cur.rate = 0
        cur.lastActiveAt = 0
        return cur
      }
      if (now - prev.at < 150) {
        cur.out = prev.out
        cur.at = prev.at
        return cur
      }
      const dt = (now - prev.at) / 1000
      const delta = outTokens - prev.out
      if (delta <= 0) {
        cur.rate = prev.rate * Math.exp(-dt / 1.4)
        if (now - prev.lastActiveAt > 6000 || cur.rate < 0.05) cur.rate = 0
        return cur
      }
      const instant = delta / dt
      if (instant > 2000) return cur
      cur.rate = prev.rate > 0 ? prev.rate * 0.3 + instant * 0.7 : instant
      cur.lastActiveAt = now
      return cur
    }

    /** Catmull-Rom-to-Bezier smooth line + closed area paths in a 100x30 box. */
    function smoothChartPaths(series, domain) {
      if (!Array.isArray(series)) return null
      const vals = series.slice(-30).filter(v => typeof v === 'number' && Number.isFinite(v))
      if (vals.length < 2) return null
      const fixed = Boolean(domain && typeof domain.min === 'number')
      const lo = fixed ? domain.min : Math.min(...vals)
      const rawHi = domain && typeof domain.max === 'number' ? domain.max : Math.max(...vals)
      const rawSpan = rawHi - lo
      const span = rawSpan < 1e-6 ? (lo !== 0 ? Math.abs(lo) * 0.05 : 1) : rawSpan
      const n = vals.length
      const pts = vals.map((v, i) => {
        const x = (i / (n - 1)) * 100
        const ratio = Math.max(0, Math.min(1, (v - lo) / span))
        const y = (!fixed && rawSpan < 1e-9) ? 19 : 25 - ratio * 21
        return { x, y: Math.max(3, Math.min(25, y)) }
      })
      let d = 'M ' + pts[0].x.toFixed(2) + ' ' + pts[0].y.toFixed(2)
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[i - 1] || pts[i]
        const p1 = pts[i]
        const p2 = pts[i + 1]
        const p3 = pts[i + 2] || p2
        const c1x = Math.min(100, Math.max(0, p1.x + (p2.x - p0.x) / 6))
        const c1y = Math.max(2, Math.min(26, p1.y + (p2.y - p0.y) / 6))
        const c2x = Math.min(100, Math.max(0, p2.x - (p3.x - p1.x) / 6))
        const c2y = Math.max(2, Math.min(26, p2.y - (p3.y - p1.y) / 6))
        d += ' C ' + c1x.toFixed(2) + ' ' + c1y.toFixed(2) + ', '
          + c2x.toFixed(2) + ' ' + c2y.toFixed(2) + ', '
          + p2.x.toFixed(2) + ' ' + p2.y.toFixed(2)
      }
      return { line: d, area: d + ' L 100 30 L 0 30 Z', end: pts[pts.length - 1] }
    }

    function OptionWheelRegion(props) {
      const ctx = props.context
      const useWorkspaces = props.useWorkspaces
      const useSessions = props.useSessions
      const useSessionStatus = props.useSessionStatus

      const all = useCallback((value) => value, [])

      const workspaceSnapshot = typeof useWorkspaces === 'function' ? useWorkspaces(all) : null
      const sessionList = typeof useSessions === 'function' ? useSessions(all) : null
      const statusMap = typeof useSessionStatus === 'function' ? useSessionStatus(all) : null

      const [folderIndex, setFolderIndex] = useState(0)
      const [sessionIndex, setSessionIndex] = useState(0)
      const [pendingSessionId, setPendingSessionId] = useState(null)
      const [error, setError] = useState('')
      const wide = props.wide !== false
      const rootRef = useRef(null)
      const [minFill, setMinFill] = useState(null)

      // DSH lays out the sidebar as grid rows sized to max-content, so `height: 100%`
      // collapses to the content height and leaves a gap above the account footer.
      // Measure the remaining height inside the sidebar scrollport and stretch the
      // root to fill it, pinning the action toolbar to the bottom.
      useEffect(() => {
        if (!wide) {
          setMinFill(null)
          return undefined
        }
        const el = rootRef.current
        if (!el || typeof ResizeObserver !== 'function') return undefined
        const area = el.closest ? el.closest('[data-sidebar-scrollport]') : null
        if (!area) return undefined
        let raf = 0
        const update = () => {
          raf = 0
          if (!rootRef.current) return
          const node = rootRef.current
          const box = area.getBoundingClientRect()
          if (box.height < 100 || node.getBoundingClientRect().width < 10) return
          const avail = Math.max(260, Math.floor(box.height - 10))
          setMinFill((prev) => (prev !== null && Math.abs(prev - avail) < 2 ? prev : avail))
        }
        const schedule = () => { if (!raf) raf = requestAnimationFrame(update) }
        const ro = new ResizeObserver(schedule)
        ro.observe(el)
        ro.observe(area)
        window.addEventListener('resize', schedule)
        schedule()
        return () => {
          ro.disconnect()
          window.removeEventListener('resize', schedule)
          if (raf) cancelAnimationFrame(raf)
        }
      }, [wide])

      const folders = useMemo(() => {
        const items = workspaceSnapshot && Array.isArray(workspaceSnapshot.items) ? workspaceSnapshot.items : []
        return items.map((workspace) => ({
          workspaceId: workspace.workspaceId,
          label: typeof workspace.title === 'string' && workspace.title.trim() !== ''
            ? workspace.title.trim()
            : (String(workspace.path || '').split(/[\\/]+/).filter(Boolean).pop() || String(workspace.path || '')),
          path: String(workspace.path || ''),
          sessionIds: Array.isArray(workspace.sessionIds) ? workspace.sessionIds : [],
        }))
      }, [workspaceSnapshot])

      const archived = useMemo(() => new Set(
        workspaceSnapshot && Array.isArray(workspaceSnapshot.archivedSessionIds)
          ? workspaceSnapshot.archivedSessionIds
          : [],
      ), [workspaceSnapshot])

      // Every non-blank, non-archived row, newest first.
      const rows = useMemo(() => {
        if (!sessionList || !Array.isArray(sessionList.ids) || !sessionList.byId) return []
        const out = []
        for (const id of sessionList.ids) {
          const summary = sessionList.byId[id]
          if (!summary || summary.blank) continue
          if (archived.has(id)) continue
          out.push(summary)
        }
        out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        return out
      }, [sessionList, archived])

      const recent = useMemo(() => rows.slice(0, 8), [rows])

      const currentId = useMemo(() => {
        if (!sessionList || !Array.isArray(sessionList.ids) || !sessionList.byId) return null
        for (const id of sessionList.ids) {
          const summary = sessionList.byId[id]
          if (summary && (summary.retainedBy && summary.retainedBy.mainView) > 0) return id
        }
        return null
      }, [sessionList])

      const activeFolder = folders.length === 0
        ? null
        : folders[Math.min(Math.max(folderIndex, 0), folders.length - 1)]

      const folderSessions = useMemo(() => {
        if (!activeFolder) return []
        const wanted = new Set(activeFolder.sessionIds)
        return rows.filter((summary) => wanted.has(summary.id))
      }, [activeFolder, rows])

      // A recent-history double click lands on a row in another folder: wait for
      // that folder's list, then move the session wheel onto the row.
      useEffect(() => {
        if (!pendingSessionId) return
        const index = folderSessions.findIndex((summary) => summary.id === pendingSessionId)
        if (index < 0) {
          // The row belongs to no folder (or was archived meanwhile): stop waiting
          // so a later folder switch cannot replay this reveal.
          if (!folders.some((folder) => folder.sessionIds.includes(pendingSessionId))) {
            setPendingSessionId(null)
          }
          return
        }
        setSessionIndex(index)
        setPendingSessionId(null)
      }, [pendingSessionId, folderSessions, folders])

      const openSession = useCallback((sessionId) => {
        if (!sessionId) return
        let service = null
        try { service = ctx.get('uiWorkspace') } catch { service = null }
        if (!service || typeof service.openSession !== 'function') {
          setError(text('openFailed'))
          return
        }
        try {
          service.openSession(sessionId)
          setError('')
        } catch (reason) {
          console.error('[option-wheel-sidebar] open session failed:', reason)
          setError(text('openFailed'))
        }
      }, [ctx])

      const dotOf = useCallback((summary) => {
        if (!summary) return null
        const status = statusMap && typeof statusMap.get === 'function' ? statusMap.get(summary.id) : null
        if (status) {
          if (status.pendingInteraction) return 'waiting'
          if (status.running) return 'running'
          if (status.completionUnread) return 'done'
        }
        return summary.running ? 'running' : null
      }, [statusMap])

      /** Reveal a session: pick its folder, wait for the row, then open it. */
      const reveal = useCallback((sessionId) => {
        const index = folders.findIndex((folder) => folder.sessionIds.includes(sessionId))
        if (index >= 0) setFolderIndex(index)
        setPendingSessionId(sessionId)
        openSession(sessionId)
      }, [folders, openSession])

      // ── Toolbar: bin state and actions ─────────────────────────────────
      const [panel, setPanel] = useState(null)
      const [binEntries, setBinEntries] = useState([])
      const [binBusy, setBinBusy] = useState(false)
      const [binError, setBinError] = useState('')

      const serviceOf = useCallback((name) => {
        try { return ctx.get(name) } catch { return null }
      }, [ctx])

      const refreshBin = useCallback(async () => {
        setBinBusy(true)
        try {
          const result = await api('/bin')
          const entries = result && result.data && Array.isArray(result.data.entries) ? result.data.entries : []
          setBinEntries(entries)
          setBinError('')
        } catch {
          setBinEntries([])
          setBinError(text('binUnavailable'))
        } finally {
          setBinBusy(false)
        }
      }, [])

      // Mount-time refresh also feeds the count badge.
      useEffect(() => { void refreshBin() }, [refreshBin])

      // ── Stats dashboard ────────────────────────────────────────────────
      // Token numbers live on Session projections, which only the host half can
      // read; so the panel polls one small route instead of duplicating state.
      const [stats, setStats] = useState(null)
      // Every poll also feeds a short ring buffer, which is what the cards'
      // sparklines draw: the projections themselves are cumulative totals with
      // no history, so the trend has to be observed rather than read.
      const historyRef = useRef({ inRate: [], hit: [], ctx: [], rate: [] })
      const rateRef = useRef({ out: null, at: 0, rate: 0, lastActiveAt: 0 })
      const inFlowRef = useRef({ v: null, at: 0, delta: 0 })

      useEffect(() => {
        // Never mix one session's curve or throughput baseline into another.
        historyRef.current = { inRate: [], hit: [], ctx: [], rate: [] }
        rateRef.current = { out: null, at: 0, rate: 0, lastActiveAt: 0 }
        inFlowRef.current = { v: null, at: 0, delta: 0 }
        if (!currentId) {
          setStats(null)
          return undefined
        }
        let alive = true
        let timer = null
        const push = (key, value) => {
          if (typeof value !== 'number' || !Number.isFinite(value)) return
          const series = historyRef.current[key]
          series.push(value)
          if (series.length > 30) series.shift()
        }
        const tick = async () => {
          if (!alive) return
          if (!document.hidden) {
            try {
              const result = await api('/stats?sessionId=' + encodeURIComponent(currentId))
              if (!alive) return
              const values = result && result.data && result.data.values ? result.data.values : null
              const usage = values && values.tokenUsage ? values.tokenUsage : null
              const pressure = values && values.contextPressure ? values.contextPressure : null
              const nowPerf = performance.now()
              rateRef.current = stepOutputRate(rateRef.current, usage ? usage.outputTokens : null, nowPerf)
              const inTotal = usage && typeof usage.uncachedInputTokens === 'number' ? usage.uncachedInputTokens : null
              let inFlow = 0
              if (inTotal !== null) {
                const prevIn = inFlowRef.current
                if (prevIn.v !== null && nowPerf - prevIn.at >= 200) {
                  const dt = (nowPerf - prevIn.at) / 1000
                  const d = inTotal - prevIn.v
                  inFlow = d > 0 && d / dt < 500000 ? d / dt : 0
                  inFlowRef.current = { v: inTotal, at: nowPerf, delta: Math.max(0, d) }
                } else if (prevIn.v === null) {
                  inFlowRef.current = { v: inTotal, at: nowPerf, delta: 0 }
                } else {
                  inFlow = historyRef.current.inRate.length ? historyRef.current.inRate[historyRef.current.inRate.length - 1] : 0
                }
              }
              push('inRate', inFlow)
              push('hit', usage && (usage.cacheReadTokens + usage.uncachedInputTokens) > 0
                ? usage.cacheReadTokens / (usage.cacheReadTokens + usage.uncachedInputTokens)
                : null)
              push('ctx', pressure ? pressure.pressureTokens : null)
              push('rate', rateRef.current.rate)
              setStats(values)
            } catch {
              if (alive) {
                rateRef.current = { out: null, at: 0, rate: 0, lastActiveAt: 0 }
                setStats(null)
              }
            }
          }
          if (alive) timer = setTimeout(tick, 1000)
        }
        void tick()
        const onVisibility = () => {
          // Re-anchor after tab sleep so a burst of unseen output is not
          // divided by one second and shown as a huge tok/s spike.
          rateRef.current = { out: null, at: 0, rate: 0, lastActiveAt: 0 }
          if (!document.hidden && alive) {
            if (timer) clearTimeout(timer)
            void tick()
          }
        }
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          alive = false
          document.removeEventListener('visibilitychange', onVisibility)
          if (timer) clearTimeout(timer)
        }
      }, [currentId])

      const newSession = useCallback(async () => {
        const service = serviceOf('uiWorkspace')
        if (!service || typeof service.startSession !== 'function' || !activeFolder) return
        try {
          await service.startSession(activeFolder.workspaceId)
          setError('')
        } catch (reason) {
          console.error('[option-wheel-sidebar] start session failed:', reason)
          setError(text('newSessionFailed'))
        }
      }, [serviceOf, activeFolder])

      const addWorkspace = useCallback(async () => {
        const service = serviceOf('uiWorkspace')
        const workspaces = serviceOf('workspaces')
        if (!service || typeof service.pickDirectory !== 'function') return
        if (!workspaces || typeof workspaces.create !== 'function') return
        try {
          const path = await service.pickDirectory()
          if (!path) return
          await workspaces.create({ path })
          setError('')
        } catch (reason) {
          console.error('[option-wheel-sidebar] add workspace failed:', reason)
          setError(text('addWorkspaceFailed'))
        }
      }, [serviceOf])

      const restoreEntries = useCallback(async (ids) => {
        if (ids.length === 0) return
        try {
          const result = await postJson('/bin/restore', { ids })
          if (!result.ok || !result.data || result.data.ok !== true) {
            setBinError(text('restoreFailed'))
            return
          }
          const service = serviceOf('uiWorkspace')
          const restored = Array.isArray(result.data.restored) ? result.data.restored : []
          if (service && typeof service.unarchiveSession === 'function') {
            for (const item of restored) {
              if (!item || item.kind !== 'session' || !item.refId) continue
              try { await service.unarchiveSession(item.refId) } catch { /* row may be gone */ }
            }
          }
          setBinError('')
          await refreshBin()
        } catch {
          setBinError(text('restoreFailed'))
        }
      }, [serviceOf, refreshBin])

      /** Move a workspace or one session into the recycle bin (right click). */
      const moveToBin = useCallback(async (target) => {
        if (!target) return
        const entry = target.kind === 'workspace'
          ? {
              kind: 'workspace',
              refId: target.workspaceId,
              label: target.label,
              path: target.path || '',
              sessionIds: target.sessionIds || [],
            }
          : {
              kind: 'session',
              refId: target.sessionId,
              label: target.label,
              path: '',
              sessionIds: [target.sessionId],
            }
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
          // Record first, act second: a failed archive leaves a restorable row
          // in the bin rather than losing the item with no way back.
          const added = await postJson('/bin/add', { entries: [entry] })
          if (!added.ok || !added.data || added.data.ok !== true) {
            setError(text('moveToBinFailed'))
            return
          }
          if (entry.kind === 'workspace') {
            if (workspaces && typeof workspaces.delete === 'function') {
              await workspaces.delete(entry.refId)
            }
            if (folders.some((folder) => folder.workspaceId === entry.refId)) {
              setSessionIndex(0)
            }
          } else if (uiWorkspace && typeof uiWorkspace.archiveSession === 'function') {
            await uiWorkspace.archiveSession(entry.refId, { stopActivity: true })
          }
          if (entry.kind === 'session' && pendingSessionId === entry.refId) {
            setPendingSessionId(null)
          }
          await refreshBin()
        } catch (reason) {
          console.error('[option-wheel-sidebar] move to bin failed:', reason)
          setError(text('moveToBinFailed'))
        }
      }, [ctx, folders, pendingSessionId, refreshBin])

      const [cleanupPlans, setCleanupPlans] = useState(null)
      const [cleanupBusy, setCleanupBusy] = useState(false)

      /** Ask the host what these bin entries produced before purging them. */
      const openCleanup = useCallback(async (ids) => {
        if (ids.length === 0) return
        setBinBusy(true)
        setBinError('')
        try {
          const result = await postJson('/bin/inspect', { ids })
          if (!result.ok || !result.data || result.data.ok !== true || !Array.isArray(result.data.plans)) {
            setBinError(text('cleanupInspectFailed'))
            return
          }
          setCleanupPlans(result.data.plans)
        } catch {
          setBinError(text('cleanupInspectFailed'))
        } finally {
          setBinBusy(false)
        }
      }, [])

      const confirmCleanup = useCallback(async (cleanupIds) => {
        const plans = cleanupPlans || []
        const ids = plans.map((plan) => plan.entryId).filter((id) => typeof id === 'string')
        if (ids.length === 0) return
        setCleanupBusy(true)
        try {
          const result = await postJson('/bin/purge', { ids, cleanup: cleanupIds })
          if (!result.ok || !result.data || result.data.ok !== true) {
            setBinError(text('purgeFailed'))
            return
          }
          const failed = Array.isArray(result.data.cleanup)
            ? result.data.cleanup.filter((item) => item && item.removed !== true && item.reason)
            : []
          setBinError(failed.length === 0
            ? ''
            : text('cleanupPartial') + ' ' + failed.map((item) => (item.path || item.itemId || '') + ' (' + item.reason + ')').join('; '))
          setCleanupPlans(null)
          await refreshBin()
        } catch {
          setBinError(text('purgeFailed'))
        } finally {
          setCleanupBusy(false)
        }
      }, [cleanupPlans, refreshBin])

      const [menu, setMenu] = useState(null)
      const openContextMenu = useCallback((index, event, kind) => {
        const width = 180
        const height = kind === 'session' ? 96 : 52
        const x = Math.max(4, Math.min(event.clientX, window.innerWidth - width - 4))
        const y = Math.max(4, Math.min(event.clientY, window.innerHeight - height - 4))
        if (kind === 'workspace') {
          const folder = folders[index]
          if (!folder) return
          setMenu({ x, y, kind: 'workspace', workspaceId: folder.workspaceId, label: folder.label, path: folder.path, sessionIds: folder.sessionIds })
        } else {
          const summary = folderSessions[index]
          if (!summary) return
          setMenu({ x, y, kind: 'session', sessionId: summary.id, label: sessionLabel(summary) })
        }
      }, [folders, folderSessions])

      useEffect(() => {
        if (!menu) return undefined
        const close = () => setMenu(null)
        const onKey = (event) => { if (event.key === 'Escape') close() }
        window.addEventListener('pointerdown', close)
        window.addEventListener('keydown', onKey)
        window.addEventListener('blur', close)
        window.addEventListener('resize', close)
        return () => {
          window.removeEventListener('pointerdown', close)
          window.removeEventListener('keydown', onKey)
          window.removeEventListener('blur', close)
          window.removeEventListener('resize', close)
        }
      }, [menu])

      // ── Render ─────────────────────────────────────────────────────────
      const folderItems = folders.map((folder) => ({ key: folder.workspaceId, label: folder.label }))
      const sessionItems = folderSessions.map((summary) => ({
        key: summary.id,
        label: sessionLabel(summary),
        dot: dotOf(summary),
      }))

      const wheels = folders.length === 0
        ? h('div', { className: 'ows-empty' },
          h('div', null, text('noWorkspaces')),
          h('div', { style: { opacity: 0.75 } }, text('noWorkspaceHint')))
        : h('div', { className: 'ows-wheels' },
          h('div', { className: 'ows-section' },
            h('div', { className: 'ows-wheel__title' }, text('folders')),
            h(OptionWheel, {
              items: folderItems,
              selected: Math.min(folderIndex, Math.max(folders.length - 1, 0)),
              onSelect: (index) => { setFolderIndex(index); setSessionIndex(0) },
              onActivate: () => {},
              onItemContextMenu: (index, event) => openContextMenu(index, event, 'workspace'),
              ariaLabel: text('folders'),
              fontSize: 1.3,
            })),
          h('div', { className: 'ows-section' },
            h('div', { className: 'ows-wheel__title' }, text('sessions')),
            sessionItems.length === 0
              ? h('div', { className: 'ows-wheel' }, h('div', { className: 'ows-empty' }, text('emptyFolder')))
              : h(OptionWheel, {
                items: sessionItems,
                selected: Math.min(sessionIndex, Math.max(sessionItems.length - 1, 0)),
                onSelect: setSessionIndex,
                onActivate: (index) => {
                  const summary = folderSessions[index]
                  if (summary) openSession(summary.id)
                },
                onItemContextMenu: (index, event) => openContextMenu(index, event, 'session'),
                ariaLabel: text('sessions'),
                fontSize: 1.3,
              })))

      const recentPop = panel !== 'recent' ? null : h('div', { className: 'ows-pop' },
        h('div', { className: 'ows-pop__head' }, h('span', null, text('recent'))),
        h('div', { className: 'ows-pop__list' },
          recent.length === 0
            ? h('div', { className: 'ows-recent__empty' }, text('noRecent'))
            : recent.map((summary) => h('div', {
              key: String(summary.id),
              className: 'ows-pop__row',
              'data-current': summary.id === currentId ? '1' : '0',
            }, h('span', {
              className: 'ows-pop__label',
              title: sessionLabel(summary),
              onClick: () => { reveal(summary.id); setPanel(null) },
            }, sessionLabel(summary))))))

      const binPop = panel !== 'bin' ? null : h('div', { className: 'ows-pop' },
        h('div', { className: 'ows-pop__head' },
          h('span', null, text('binTitle')),
          binEntries.length === 0 ? null : h('button', {
            type: 'button',
            className: 'ows-pop__act',
            onClick: () => {
              if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(text('binEmptyConfirm'))) return
              void openCleanup(binEntries.map((entry) => entry.id))
            },
          }, text('clearAll'))),
        h('div', { className: 'ows-pop__list' },
          binBusy
            ? h('div', { className: 'ows-recent__empty' }, text('loading'))
            : binEntries.length === 0
              ? h('div', { className: 'ows-recent__empty' }, binError || text('binEmpty'))
              : binEntries.map((entry) => h('div', { key: String(entry.id), className: 'ows-pop__row' },
                h('span', { className: 'ows-pop__label', title: entry.label || entry.path || entry.refId },
                  entry.label || entry.path || entry.refId),
                h('button', {
                  type: 'button',
                  className: 'ows-pop__act',
                  onClick: () => { void restoreEntries([entry.id]) },
                }, text('restore')),
                h('button', {
                  type: 'button',
                  className: 'ows-pop__act',
                  onClick: () => { void openCleanup([entry.id]) },
                }, text('purge'))))))

      const toolbar = h('div', { className: 'ows-toolbar' },
        h('button', {
          type: 'button',
          className: 'ows-icon',
          title: text('newSession'),
          'aria-label': text('newSession'),
          onClick: () => { void newSession() },
        }, '\uFF0B'),
        h('button', {
          type: 'button',
          className: 'ows-icon',
          title: text('newWorkspace'),
          'aria-label': text('newWorkspace'),
          onClick: () => { void addWorkspace() },
        }, '\u{1F4C1}'),
        h('button', {
          type: 'button',
          className: 'ows-icon',
          'data-active': panel === 'recent' ? '1' : '0',
          title: text('recent'),
          'aria-label': text('recent'),
          onClick: () => setPanel(panel === 'recent' ? null : 'recent'),
        }, '\u{1F550}'),
        h('button', {
          type: 'button',
          className: 'ows-icon',
          'data-active': panel === 'bin' ? '1' : '0',
          title: text('binTitle'),
          'aria-label': text('binTitle'),
          onClick: () => {
            const next = panel === 'bin' ? null : 'bin'
            setPanel(next)
            if (next) void refreshBin()
          },
        }, '\u{1F5D1}',
          binEntries.length === 0 ? null : h('span', { className: 'ows-badge' }, String(binEntries.length))))

      const fmtNum = (value) => (typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('en-US') : '\u2014')
      const usage = (stats && stats.tokenUsage) || null
      const pressure = (stats && stats.contextPressure) || null

      // Dashboard values. `compact` keeps a 21px number readable inside a
      // half-sidebar card: 49.3K instead of 49,318.
      const compact = (value) => {
        if (typeof value !== 'number' || !Number.isFinite(value)) return '\u2014'
        if (Math.abs(value) < 1000) return String(Math.round(value))
        if (Math.abs(value) < 1e6) return (value / 1e3).toFixed(1).replace(/\.0$/, '') + 'K'
        return (value / 1e6).toFixed(1).replace(/\.0$/, '') + 'M'
      }

      const strokeIcon = (paths) => h('svg', {
        viewBox: '0 0 16 16', width: 11, height: 11, fill: 'none',
        stroke: 'currentColor', 'stroke-width': 1.5,
        'stroke-linecap': 'round', 'stroke-linejoin': 'round',
        'aria-hidden': 'true',
      }, paths.map((d, i) => h('path', { key: i, d })))

      // Full-bleed smooth area sparkline anchored to the card's bottom edge.
      const areaSpark = (key, series, accent, domain) => {
        const shapes = smoothChartPaths(series, domain)
        return h('div', { className: 'ows-card__spark' },
          h('svg', { viewBox: '0 0 100 30', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
            shapes ? h('defs', null,
              h('linearGradient', {
                id: 'ows-grad-' + key, gradientUnits: 'userSpaceOnUse',
                x1: '0', y1: '4', x2: '0', y2: '30',
              },
                h('stop', { offset: '0%', 'stop-color': accent, 'stop-opacity': '0.42' }),
                h('stop', { offset: '100%', 'stop-color': accent, 'stop-opacity': '0' }))) : null,
            h('path', {
              d: 'M 0 28.5 L 100 28.5',
              fill: 'none', stroke: accent, 'stroke-opacity': '0.12',
              'stroke-width': '1', 'stroke-dasharray': '2 3',
              'vector-effect': 'non-scaling-stroke',
            }),
            shapes ? h('path', { d: shapes.area, fill: 'url(#ows-grad-' + key + ')' }) : null,
            h('path', {
              d: shapes ? shapes.line : 'M 0 25 L 100 25',
              fill: 'none',
              stroke: accent,
              'stroke-opacity': shapes ? '1' : '0.22',
              'stroke-width': shapes ? '1.7' : '1.2',
              'stroke-linecap': 'round',
              'stroke-linejoin': 'round',
              'vector-effect': 'non-scaling-stroke',
              style: shapes ? { filter: 'drop-shadow(0 0 2px ' + accent + '66)' } : undefined,
            }),
            shapes ? h('circle', {
              cx: shapes.end.x, cy: shapes.end.y, r: 3.6,
              fill: accent, 'fill-opacity': '0.22',
            }) : null,
            shapes ? h('circle', {
              cx: shapes.end.x, cy: shapes.end.y, r: 1.5,
              fill: accent, stroke: 'rgba(255,255,255,0.65)', 'stroke-width': 0.5,
            }) : null))
      }

      const card = (spec) => h('div', {
        key: spec.key,
        className: 'ows-card',
        style: { '--ows-accent': spec.accent, animationDelay: (spec.delay || 0) + 'ms' },
      },
        h('div', { className: 'ows-card__head' },
          h('div', { className: 'ows-card__label' },
            h('span', { className: 'ows-card__ico' }, strokeIcon(spec.iconPaths)),
            h('span', { className: 'ows-card__label-text' }, spec.label)),
          spec.badge || null),
        h('div', { className: 'ows-card__valrow' },
          h('div', { className: 'ows-card__numwrap' },
            h('span', { className: 'ows-card__num' }, spec.value),
            spec.unit ? h('span', {
              className: 'ows-card__unit' + (spec.pctUnit ? ' ows-card__unit--pct' : ''),
            }, spec.unit) : null),
          spec.trail || null),
        spec.sub ? h('div', { className: 'ows-card__sub' }, spec.sub) : null,
        areaSpark(spec.key, spec.series, spec.accent, spec.domain))

      const hitRate = usage && (usage.cacheReadTokens + usage.uncachedInputTokens) > 0
        ? Math.round((usage.cacheReadTokens / (usage.cacheReadTokens + usage.uncachedInputTokens)) * 100)
        : null
      const contextPct = pressure && pressure.contextWindow
        ? Math.min(100, Math.round((pressure.pressureTokens / pressure.contextWindow) * 100))
        : null
      const trend = historyRef.current
      const inDelta = inFlowRef.current.delta || 0

      const hitRing = hitRate === null ? null : h('svg', {
        className: 'ows-card__ring', width: 26, height: 26, viewBox: '0 0 28 28', 'aria-hidden': 'true',
      },
        h('circle', {
          cx: 14, cy: 14, r: 10, fill: 'none',
          stroke: '#a78bfa', 'stroke-opacity': '0.15', 'stroke-width': 3,
        }),
        h('circle', {
          cx: 14, cy: 14, r: 10, fill: 'none',
          stroke: '#a78bfa', 'stroke-width': 3, 'stroke-linecap': 'round',
          'stroke-dasharray': (2 * Math.PI * 10 * hitRate / 100).toFixed(2) + ' ' + (2 * Math.PI * 10).toFixed(2),
          transform: 'rotate(-90 14 14)',
          style: { filter: 'drop-shadow(0 0 3px rgba(167, 139, 250, .5))' },
        }))

      // Token generation speed (output tok/s): EMA of outputTokens deltas.
      const rateNow = rateRef.current.rate
      const rateLive = rateNow > 0.3
      const fmtRate = (v) => v >= 100 ? String(Math.round(v)) : v.toFixed(1)
      const peakRate = trend.rate.length > 0 ? Math.max(...trend.rate) : 0
      const rateBadge = h('span', {
        className: 'ows-card__beat' + (rateLive ? ' ows-card__beat--on' : ''),
        title: rateLive ? text('rateLive') : text('rateIdle'),
        'aria-label': rateLive ? text('rateLive') : text('rateIdle'),
      })

      const dashCards = usage === null && pressure === null
        ? [h('div', { key: 'empty', className: 'ows-card ows-card--empty' }, text('statsEmpty'))]
        : [
          card({
            key: 'in', label: text('inTokens'),
            iconPaths: ['M2.5 9.5v3a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-3', 'M8 2.5v7.5', 'M5.2 7.2L8 10l2.8-2.8'],
            value: compact(usage ? usage.uncachedInputTokens : null),
            sub: usage ? text('outTokens') + ' ' + compact(usage.outputTokens) : null,
            accent: '#60a5fa', series: trend.inRate, domain: { min: 0 }, delay: 0,
            badge: inDelta > 0 ? h('span', { className: 'ows-card__delta' }, '+' + compact(inDelta)) : null,
          }),
          card({
            key: 'hit', label: text('hitRate'),
            iconPaths: ['M8 1.8l1.8 4.4 4.4 1.8-4.4 1.8L8 14.2l-1.8-4.4L1.8 8l4.4-1.8z'],
            value: hitRate === null ? '—' : String(hitRate),
            unit: hitRate === null ? null : '%', pctUnit: true,
            sub: usage ? text('cacheRead') + ' ' + compact(usage.cacheReadTokens) : null,
            accent: '#a78bfa', series: trend.hit, domain: { min: 0.5, max: 1 }, trail: hitRing, delay: 35,
          }),
          card({
            key: 'ctx', label: text('context'),
            iconPaths: ['M8 2l6 3-6 3-6-3 6-3z', 'M2 8l6 3 6-3', 'M2 11l6 3 6-3'],
            value: pressure ? compact(pressure.pressureTokens) : '—',
            sub: pressure && pressure.contextWindow
              ? text('contextLimit') + ' ' + compact(pressure.contextWindow)
              : null,
            accent: '#f59e0b', series: trend.ctx, delay: 70,
            trail: contextPct !== null ? h('span', { className: 'ows-card__pill' }, contextPct + '%') : null,
          }),
          card({
            key: 'rate', label: text('tokenRate'),
            iconPaths: ['M8.8 1.8L3.5 8.6h3.6l-.9 5.6 5.3-6.8H7.9l.9-5.6z'],
            value: fmtRate(rateNow), unit: 'tok/s',
            sub: peakRate > 0.3
              ? text('ratePeak') + ' ' + fmtRate(peakRate) + ' tok/s'
              : (usage ? text('outTokens') + ' ' + compact(usage.outputTokens) : null),
            accent: '#34d399', series: trend.rate, domain: { min: 0 }, badge: rateBadge, delay: 105,
          }),
        ]

      const statsPanel = h('div', { className: 'ows-dash' }, dashCards)

      const menuView = !menu ? null : h('div', {
        className: 'ows-menu',
        style: { left: menu.x, top: menu.y },
        onPointerDown: (event) => event.stopPropagation(),
        onContextMenu: (event) => event.preventDefault(),
      },
        menu.kind === 'session' ? h('button', {
          type: 'button',
          className: 'ows-menu__act',
          onClick: () => { setMenu(null); openSession(menu.sessionId) },
        }, text('open')) : null,
        h('button', {
          type: 'button',
          className: 'ows-menu__act ows-menu__act--danger',
          onClick: () => { const target = menu; setMenu(null); void moveToBin(target) },
        }, text('moveToBin')))

      const cleanupDialog = cleanupPlans === null ? null : h(CleanupDialog, {
        plans: cleanupPlans,
        busy: cleanupBusy,
        onCancel: () => { if (!cleanupBusy) setCleanupPlans(null) },
        onConfirm: (ids) => { void confirmCleanup(ids) },
      })

      return h('div', {
        ref: rootRef,
        className: 'ows-root' + (wide ? ' ows-root--wide' : ''),
        style: wide && minFill !== null ? { minHeight: minFill + 'px' } : undefined,
      },
        wheels,
        statsPanel,
        wide ? h(HardwarePanel, { visible: wide }) : null,
        error ? h('div', { className: 'ows-error' }, error) : null,
        h('div', { className: 'ows-foot' },
          recentPop,
          binPop,
          toolbar),
        menuView,
        cleanupDialog)
    }

    // ── Apply ──────────────────────────────────────────────────────────────

    function apply(ctx) {
      ctx.effect(() => {
        const element = document.createElement('style')
        element.id = 'dsh-plugin-' + PLUGIN_ID + '-styles'
        element.textContent = STYLE
        document.head.appendChild(element)
        return () => {
          try { element.remove() } catch { /* already gone with the panel */ }
        }
      })

      ctx.effect(() => {
        let locale = null
        try { locale = ctx.get('locale') } catch { locale = null }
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
