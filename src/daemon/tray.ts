import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { nativeRequire } from '../core/main/native-require';

export type TrayHandlers = {
  onShow: () => void;
  onToggleStartup: (enabled: boolean) => Promise<boolean> | boolean;
  onQuit: () => void;
  startupEnabled: boolean;
  iconIcoPath: string;
  pairCode: string;
};

export type TrayHandle = { kill: () => void } | null;

type TrayItem = {
  title: string;
  tooltip: string;
  checked: boolean;
  enabled: boolean;
  /** Invoked from `systray.onClick` when this item is clicked. */
  click?: (action?: unknown) => void | Promise<void>;
};

export type TrayMenuItems = {
  showItem: TrayItem;
  pairItem: TrayItem;
  startupItem: TrayItem;
  quitItem: TrayItem;
};

/**
 * Build the tray menu items. Pure so the pairing-code entry can be checked
 * without spawning the native tray helper. The pairing code is derived from
 * the machine identity and stays stable across restarts, so embedding it in
 * the menu title at startup is safe.
 *
 * Tray labels are English-only (systray2 has no locale support); the web UI
 * language toggle does not affect the tray menu.
 */
export const buildTrayItems = (
  handlers: Pick<TrayHandlers, 'startupEnabled' | 'pairCode'>,
): TrayMenuItems => ({
  showItem: { title: 'Show pairing screen', tooltip: '', checked: false, enabled: true },
  pairItem: {
    title: `Pairing code: ${handlers.pairCode}`,
    tooltip: 'Click to copy the pairing code',
    checked: false,
    enabled: true,
  },
  startupItem: {
    title: 'Start on login',
    tooltip: '',
    checked: handlers.startupEnabled,
    enabled: true,
  },
  quitItem: { title: 'Quit', tooltip: '', checked: false, enabled: true },
});

/** Best-effort clipboard copy; the tray menu must still work if it fails. */
const copyToClipboard = (text: string): void => {
  if (process.platform !== 'win32') return;
  try {
    const child = spawn('clip.exe', [], {
      stdio: ['pipe', 'ignore', 'ignore'],
      windowsHide: true,
    });
    child.on('error', () => {
      /* clipboard is best-effort */
    });
    child.stdin?.end(text, 'utf8');
  } catch {
    /* clipboard is best-effort */
  }
};

/**
 * Best-effort system tray via `systray2` (spawns a tiny helper binary; no
 * Chromium). Any failure here is non-fatal: the daemon and the pairing window
 * keep working without a tray. Replaces the Electron `Tray` used by the old
 * remote-host window.
 */
export async function startTray(handlers: TrayHandlers): Promise<TrayHandle> {
  try {
    const mod = nativeRequire('systray2') as unknown as {
      default?: typeof import('systray2').default;
    };
    // systray2's CJS build exports `exports.default = SysTray`; keep the bare
    // module as a fallback for builds that export the class directly.
    const SysTray = mod.default ?? (mod as unknown as typeof import('systray2').default);

    let iconBase64 = '';
    try {
      iconBase64 = readFileSync(handlers.iconIcoPath).toString('base64');
    } catch {
      /* icon optional */
    }

    const { showItem, pairItem, startupItem, quitItem } = buildTrayItems(handlers);

    // Click dispatch binds to the item objects themselves (via the `click`
    // callback below), not to titles: systray2 echoes back the clicked item by
    // its internal id and merges it onto the config item, so a title-based
    // match breaks as soon as a label changes (e.g. after a startup toggle).
    showItem.click = () => handlers.onShow();
    pairItem.click = () => copyToClipboard(handlers.pairCode);
    startupItem.click = async (action?: unknown) => {
      const next = !startupItem.checked;
      const applied = await handlers.onToggleStartup(next);
      startupItem.checked = applied;
      systray.sendAction({
        type: 'update-item',
        item: startupItem,
        seq_id: (action as { seq_id?: number } | undefined)?.seq_id,
      });
    };
    quitItem.click = () => handlers.onQuit();

    const systray = new SysTray({
      menu: {
        icon: iconBase64,
        isTemplateIcon: false,
        title: 'LocalTV Remote',
        tooltip: 'LocalTV Remote',
        items: [showItem, pairItem, startupItem, SysTray.separator ?? { title: '<SEPARATOR>' }, quitItem],
      },
      debug: false,
      copyDir: true,
    });

    systray.onClick(async (action: import('systray2').ClickEvent) => {
      const item = action?.item as TrayItem | undefined;
      if (item && typeof item.click === 'function') {
        await item.click(action);
        return;
      }
      // Fallback for items without a bound click callback.
      const title = action?.item?.title;
      if (title === showItem.title) {
        handlers.onShow();
      } else if (title === pairItem.title) {
        copyToClipboard(handlers.pairCode);
      } else if (title === startupItem.title) {
        const next = !startupItem.checked;
        const applied = await handlers.onToggleStartup(next);
        startupItem.checked = applied;
        systray.sendAction({ type: 'update-item', item: startupItem, seq_id: action.seq_id });
      } else if (title === quitItem.title) {
        handlers.onQuit();
      }
    });

    await systray.ready();
    return { kill: () => systray.kill(false) };
  } catch (err) {
    console.warn('[LocalTV] Tray unavailable (continuing without it):', err);
    return null;
  }
}
