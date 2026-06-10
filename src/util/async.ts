export class Deferred<T> {
  readonly promise: Promise<T>;
  resolve!: (value: T) => void;
  reject!: (err: unknown) => void;

  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

/** Runs async jobs strictly one at a time, in submission order. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    // Keep the chain alive even if a job rejects.
    this.tail = next.catch(() => {});
    return next;
  }

  /** Resolves once all currently queued jobs have settled. */
  async drain(): Promise<void> {
    await this.tail;
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function abortError(): Error {
  const err = new Error('aborted');
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

/** Simple counting semaphore with FIFO ordering. */
export class Semaphore {
  private queue: Array<() => void> = [];
  private active = 0;

  constructor(public permits: number) {}

  async acquire(): Promise<() => void> {
    if (this.active < this.permits) {
      this.active++;
      return this.release.bind(this);
    }
    await new Promise<void>((resolve) => this.queue.push(resolve));
    this.active++;
    return this.release.bind(this);
  }

  private release(): void {
    this.active--;
    const next = this.queue.shift();
    if (next) next();
  }

  setPermits(n: number): void {
    this.permits = Math.max(1, n);
    while (this.active < this.permits && this.queue.length > 0) {
      const next = this.queue.shift();
      if (next) next();
      else break;
    }
  }
}
