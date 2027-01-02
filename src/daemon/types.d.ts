// Ambient declarations for optional native UI deps. They are loaded through
// `nativeRequire` (createRequire), which TypeScript types as the declared
// module shape below, so call sites stay typed without `any`. The packages
// ship loose/no types and may be absent (optionalDependencies) — at runtime a
// missing package throws inside nativeRequire and is caught by the caller.

declare module 'webview-nodejs' {
  /** Window size hints (mirrors webview.h). */
  export enum SizeHint {
    None = 0,
    Min = 1,
    Max = 2,
    Fixed = 3,
  }

  export class Webview {
    constructor(debug?: boolean, libPath?: string, target?: null);
    title(title: string): void;
    size(width: number, height: number, hint?: SizeHint): void;
    navigate(url: string): void;
    /** Blocks until the window is closed. */
    show(): void;
  }

  // Real CJS export shape (dist/webview.js has no `default`); the legacy
  // `mod.default?.Webview` fallbacks in index.ts stay for other builds.
  const _default: {
    Webview: typeof Webview;
    SizeHint: typeof SizeHint;
    getLibraryPath?: () => string;
  };
  export default _default;
}

declare module 'systray2' {
  export interface MenuItem {
    title: string;
    tooltip: string;
    checked?: boolean;
    enabled?: boolean;
    hidden?: boolean;
    items?: MenuItem[];
    icon?: string;
    isTemplateIcon?: boolean;
    /** Not part of systray2's protocol; carried through so click dispatch can bind to the item. */
    click?: (action?: unknown) => void | Promise<void>;
  }

  export interface Menu {
    icon: string;
    title: string;
    tooltip: string;
    items: MenuItem[];
    isTemplateIcon?: boolean;
  }

  export interface ClickEvent {
    type: 'clicked';
    item: MenuItem;
    seq_id: number;
    __id: number;
  }

  export interface UpdateItemAction {
    type: 'update-item';
    item: MenuItem;
    seq_id?: number;
  }

  export type Action =
    | UpdateItemAction
    | { type: 'update-menu'; menu: Menu }
    | { type: 'update-menu-and-item'; menu: Menu; item: MenuItem; seq_id?: number }
    | { type: 'exit' };

  export interface Conf {
    menu: Menu;
    debug?: boolean;
    copyDir?: boolean | string;
  }

  export default class SysTray {
    static separator: MenuItem;
    constructor(conf: Conf);
    ready(): Promise<void>;
    onClick(listener: (action: ClickEvent) => void): Promise<this>;
    sendAction(action: Action): Promise<this>;
    kill(exitNode?: boolean): Promise<void>;
  }
}
