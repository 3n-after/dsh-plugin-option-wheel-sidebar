# Option Wheel Sidebar

> 中文版：[中文版.md](中文版.md)

A [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) UI plugin that replaces the shipped sidebar workspace browser with a **two-level option wheel**:

- **Left wheel** — your workspace folders.
- **Right wheel** — the sessions inside the folder the left wheel highlights.

Both wheels are a port of the [`OptionWheel`](https://reactbits.dev/) component from React Bits: options sit on a circle, the middle one is bright and sharp, and the neighbours curve away, blurred and faded.

![Option wheel sidebar](docs/sidebar.png)

## Install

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

Sessions are filtered the same way the shipped browser does (blank and archived sessions are excluded, the rest ordered by last update). A status dot marks sessions that are waiting, running, or finished with an unread result.

The double click is detected on the wheel layer rather than on each row: the first click re-centres the wheel, so the row slides out from under the pointer before a row-level `dblclick` could fire. Activating the centred option on the second click keeps the gesture reliable even when it lands on a neighbour.

See [docs/DETAIL.md](docs/DETAIL.md) for the design notes, slot-shadowing details and wheel math.

## Compatibility

- Uses only `--dsw-alias-*`, `--dsw-radius-*` and `--dsw-font-*` theme tokens, so it follows the host's light and dark themes.
- The collapsed sidebar renders a single expand button — a wheel has nothing to show at 36 px wide.

## Credits

The wheel motion is a direct behavioural port of React Bits' `OptionWheel` component ([reactbits.dev](https://reactbits.dev/)). React Bits is MIT-licensed. Two changes from the original: the tick sound is removed (it needs an asset this bundle does not ship), and labels clip to one line with the full text in `title` (session titles are not short words).

## License

MIT
