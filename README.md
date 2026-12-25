# Option Wheel Sidebar

> 中文版：[中文版.md](中文版.md)

A [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) UI plugin that replaces the shipped sidebar workspace browser with a **two-level option wheel**:

- **Left wheel** — your workspace folders.
- **Right wheel** — the sessions inside the folder the left wheel highlights.

Both wheels are a port of the [`OptionWheel`](https://reactbits.dev/) component from React Bits: options sit on a circle, the middle one is bright and sharp, and the neighbours curve away, blurred and faded.

![Option wheel sidebar](docs/sidebar.png)

## Install

Any DSH build that renders the Web UI can run this plugin: the Windows/macOS desktop app, `dsh web`, or any profile that includes `@deepseek-ai/dsh-web-app`. A terminal-only build has no sidebar slot to inject into — the Host half still loads and stays idle.

### From GitHub (recommended)

```bash
git clone https://github.com/3n-after/dsh-plugin-option-wheel-sidebar.git
```

Then open **Plugins → Add plugin** in the Harness UI and pick the cloned directory.

Or install it straight from the profile's CLI:

```bash
dsh plugin --profile <profile> add git+https://github.com/3n-after/dsh-plugin-option-wheel-sidebar.git
```

`<profile>` is `desktop` for the desktop app; a Harness started with `dsh web --profile <name>` reads that profile instead. Each profile installs its own copy, so repeat the command for every profile you use.

The plugin is installed into the profile, not into the conversation: after installing, reload the UI (`Ctrl+R`) so the client bundle is served again, then check the **Plugins** page for the `Option wheel sidebar` row.

### Manual copy

1. Copy this whole directory into your profile's plugin folder, keeping the
   folder name `dsh-plugin-option-wheel-sidebar`:

   ```text
   <your DSH user dir>/.dsh/profiles/desktop/node_modules/dsh-plugin-option-wheel-sidebar/
   ```

   e.g. `C:\Users\<you>\.dsh\profiles\desktop\node_modules\` on Windows or
   `~/.dsh/profiles/desktop/node_modules/` on macOS/Linux.

2. Enable **Option wheel sidebar** on the **Plugins** page of the Harness UI.
3. Reload the UI (`Ctrl+R` or restart). The plugin registers itself into the
   `sidebar.workspaces` slot and shadows the shipped `WorkspaceBrowser`.

### Plugin market

If your DSH build ships a plugin market/package manager, search for
`dsh-plugin-option-wheel-sidebar` and install it — same result.

Uninstalling (disable or delete the folder) removes the injected styles, the
locale entries, the slot registration and every listener — nothing is left behind.

## Usage

| Gesture | Result |
| --- | --- |
| Scroll / drag / **single click** | Move the highlight only — never navigates away. |
| **Double click** the centred option | Open that workspace session directly. |
| <kbd>Enter</kbd> on the focused wheel | Open the centred option. |
| Footer `打开 · <title>` button | Open the highlighted session (fallback). |
| `+` button | Add a workspace folder via the host directory picker. |
| **Right-click** a folder or a session | Context menu: move it into the recycle bin. |
| Recycle bin → **Delete** / **Empty** | Inspect what the conversation(s) produced and choose, item by item, what to delete from disk along with the bin entry. |

### Recycle bin cleanup

Deleting a bin entry opens a checklist built by the Host half from the session logs: files the conversation wrote (config files are marked separately), packages installed with `npm/pnpm/yarn/bun` that exist under the project's `node_modules`, the conversation log directory, files the conversation only presented, recent unverified writes from shell tool calls, and existing files that were only modified. Nothing is deleted until you confirm.

Existing files that were only modified are never executable deletions. A dependency, file or config that is also used by another app, project folder, or conversation is listed with the concrete owners (for example “project «Other App»” or “conversation «…»”) and stays unticked by default. Items used by nobody are ticked by default, except conversation logs and unverified writes, which are opt-in. The Host re-plans every purge on its side and only deletes items that are still inside the allowed root; symlinks only remove the link itself.

Sessions are filtered the same way the shipped browser does (blank and archived sessions are excluded, the rest ordered by last update). A status dot marks sessions that are waiting, running, or finished with an unread result.

The double click is detected on the wheel layer rather than on each row: the first click re-centres the wheel, so the row slides out from under the pointer before a row-level `dblclick` could fire. Activating the centred option on the second click keeps the gesture reliable even when it lands on a neighbour.

### Stats cards

Under the wheels sits a 2×2 glass telemetry dashboard: **input tokens**, **cache hit rate**, **context usage** and **Token rate (tok/s)**. Cards use a per-card accent ambient glow, hairline top sheen, custom SVG icon badges and an accent donut/ring or pill indicator; the footer of each card is a full-bleed smooth area sparkline.

The numbers come from the host-side `tokenUsage` and `contextPressure` session projections, which are folded on the Host event log and cannot be derived in the browser. `contextPressure` is declared `summary: false`, so it never reaches a session list row; the panel therefore polls `/option-wheel-sidebar/stats` every second (paused while the tab is hidden), taking both projections in one request. Token generation rate is an EMA of `outputTokens` deltas per elapsed second: the first sample anchors the baseline, bursts are smoothed, counter jumps above 2000 tok/s are ignored, and idle periods decay to `0.0 tok/s` (with a pulsing status dot while live). Sparkline history is a 30-sample ring buffer the panel observes itself.

Below the cards, the hardware strip (wide layout) shows CPU and GPU utilization and temperatures, VRAM where available, and a mini history bar per device; click the GPU switch button to cycle between discrete and integrated graphics. Exact temperatures come from LibreHardwareMonitor when it is already running or `nvidia-smi` for NVIDIA cards; otherwise the OS ACPI thermal zone is shown with a `~` prefix. No drivers or extra apps are installed or launched.

With no active session, or on a host without those projections, the cards fall back to a "No token data yet" empty state rather than showing zeros.

See [docs/DETAIL.md](docs/DETAIL.md) for the design notes, slot-shadowing details and wheel math.

## Compatibility

- DSH builds: works in the desktop app and in `dsh web`; both render `sidebar.workspaces`. Terminal-only builds load the Host half but never inject, because they have no web surface.
- Profiles: the bundle is per-profile. Installing it for `desktop` does not make it available to `web`, and the reverse is also true.
- Uses only `--dsw-alias-*`, `--dsw-radius-*` and `--dsw-font-*` theme tokens, so it follows the host's light and dark themes.
- Recycle bin and stats: need the Host half's `/option-wheel-sidebar/*` routes (`/bin`, `/bin/inspect`, `/bin/add`, `/bin/restore`, `/bin/purge`, `/bin/empty`, `/stats`), which are mounted by the profile's web server. Each route declares `auth: 'required'`, so DSH's web server enforces the same-origin HttpOnly session cookie the GUI carries; a page open in a browser has no such credential and gets a 401. If a build serves the UI without those routes, the bin button reports itself unavailable instead of failing silently and the stats cards stay empty; deleting a session then asks before proceeding.
- The collapsed sidebar renders a single expand button — a wheel has nothing to show at 36 px wide.

## Credits

The wheel motion is a direct behavioural port of React Bits' `OptionWheel` component ([reactbits.dev](https://reactbits.dev/)). React Bits is MIT-licensed. Two changes from the original: the tick sound is removed (it needs an asset this bundle does not ship), and labels clip to one line with the full text in `title` (session titles are not short words).

## License

MIT
