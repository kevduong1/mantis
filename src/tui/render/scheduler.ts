/**
 * Coalesces invalidations into frames. Streaming deltas arrive at hundreds/sec
 * and collapse to ~30fps; keystrokes flush on the next macrotask so typing
 * echo feels instant.
 */
export class FrameScheduler {
  private timer: NodeJS.Timeout | null = null;
  private lastFlush = 0;

  constructor(
    private flushFn: () => void,
    private frameMs = 33,
  ) {}

  invalidate(urgent = false): void {
    if (this.timer) {
      if (!urgent) return;
      clearTimeout(this.timer);
      this.timer = null;
    }
    const elapsed = Date.now() - this.lastFlush;
    const delay = urgent ? 0 : Math.max(0, this.frameMs - elapsed);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.lastFlush = Date.now();
      this.flushFn();
    }, delay);
    this.timer.unref?.();
  }

  /** Flush immediately if a frame is pending (used before teardown). */
  flushNow(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.lastFlush = Date.now();
    this.flushFn();
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
