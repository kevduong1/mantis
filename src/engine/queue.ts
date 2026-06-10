/**
 * Steering queue: user input that arrives while a turn is running.
 * The loop drains it at step boundaries (after tool execution) so the user
 * can redirect the agent without cancelling.
 */
export class SteeringQueue {
  private items: string[] = [];

  push(text: string): void {
    this.items.push(text);
  }

  drain(): string[] {
    const out = this.items;
    this.items = [];
    return out;
  }

  get size(): number {
    return this.items.length;
  }
}
