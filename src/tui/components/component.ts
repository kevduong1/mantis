import type { Key } from '../term/keys.js';
import type { Theme } from '../text/theme.js';

export interface RenderContext {
  /** Terminal width in columns. */
  width: number;
  theme: Theme;
  /** True when this component is the top of the focus stack. */
  focused: boolean;
}

export interface CursorPos {
  /** Row within this component's rendered lines. */
  row: number;
  /** Visible column. */
  col: number;
}

/** Handle given to self-animating components (spinners). */
export interface UIHandle {
  invalidate(urgent?: boolean): void;
}

export interface Component {
  /** Render to pre-wrapped lines (each line must fit the context width). */
  render(ctx: RenderContext): string[];
  /** Hardware-cursor position, or null to keep the cursor hidden. */
  getCursor?(ctx: RenderContext): CursorPos | null;
  /** Return true when the key was consumed. */
  handleInput?(ev: Key): boolean;
  /** Called when added to / removed from the live region. */
  attach?(ui: UIHandle): void;
  detach?(): void;
}
