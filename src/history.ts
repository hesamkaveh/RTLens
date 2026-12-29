export const MAX_HISTORY = 10;

export class CaptureHistory<T> {
  private items: T[] = [];
  private index = -1;
  private readonly max: number;
  private readonly fingerprint: (item: T) => string;

  constructor(max = MAX_HISTORY, fingerprint: (item: T) => string = JSON.stringify) {
    this.max = Math.max(1, max);
    this.fingerprint = fingerprint;
  }

  push(item: T): void {
    const fp = this.fingerprint(item);
    const last = this.items[this.items.length - 1];
    if (last !== undefined && this.fingerprint(last) === fp) {
      this.items[this.items.length - 1] = item;
      this.index = this.items.length - 1;
      return;
    }

    this.items.push(item);
    if (this.items.length > this.max) {
      this.items.shift();
    }
    this.index = this.items.length - 1;
  }

  prev(): T | null {
    if (!this.canPrev()) return null;
    this.index -= 1;
    return this.items[this.index];
  }

  next(): T | null {
    if (!this.canNext()) return null;
    this.index += 1;
    return this.items[this.index];
  }

  current(): T | null {
    return this.index >= 0 ? this.items[this.index] : null;
  }

  canPrev(): boolean {
    return this.index > 0;
  }

  canNext(): boolean {
    return this.index >= 0 && this.index < this.items.length - 1;
  }

  get length(): number {
    return this.items.length;
  }

  position(): string {
    if (this.index < 0 || this.items.length === 0) return "";
    return `${this.index + 1}/${this.items.length}`;
  }
}
