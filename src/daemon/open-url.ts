import { spawn } from 'node:child_process';

/** Open a URL in the user's default browser (fallback when no webview window). */
export function openInDefaultBrowser(url: string): void {
  if (process.platform === 'win32') {
    // rundll32 hands the URL straight to the shell's URL handler, bypassing
    // cmd.exe so query strings containing `&` are never parsed as commands.
    spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  }
}

/**
 * Normalize a user-supplied URL for the "Navigate" feature. Only http/https
 * are accepted — file:/javascript:/etc. are rejected so a paired client cannot
 * make the host open local files or run script via a protocol handler.
 */
export const normalizeHttpUrl = (raw: string): string | null => {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
};
