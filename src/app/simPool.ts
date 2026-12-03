/** A small pool of simulation workers with a shared queue. Starting a new batch cancels the old one. */
import { Task, TaskResult } from '../sim/tasks';

interface Pending { id: number; task: Task; batch: number; index: number }

export interface BatchProgress { done: number; total: number }

export class SimPool {
  private workers: { w: Worker; busy: boolean }[] = [];
  private queue: Pending[] = [];
  private inFlight = new Map<number, Pending>();
  private nextId = 1;
  private batch = 0;
  private handlers?: { results: (TaskResult | undefined)[]; onResult: (i: number, r: TaskResult | undefined) => void; resolve: () => void; done: number; total: number };

  constructor(size = Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 1))) {
    for (let i = 0; i < size; i++) {
      const w = new Worker(new URL('./simWorker.ts', import.meta.url), { type: 'module' });
      const slot = { w, busy: false };
      w.onmessage = (e: MessageEvent<{ id: number; result?: TaskResult; error?: string }>) => {
        slot.busy = false;
        const p = this.inFlight.get(e.data.id);
        this.inFlight.delete(e.data.id);
        if (p && p.batch === this.batch && this.handlers) {
          if (e.data.error) console.warn('simulation failed:', e.data.error);
          const h = this.handlers;
          h.results[p.index] = e.data.result;
          h.done++;
          h.onResult(p.index, e.data.result);
          if (h.done === h.total) h.resolve();
        }
        this.pump();
      };
      this.workers.push(slot);
    }
  }

  get size() { return this.workers.length; }

  /** Stop every worker; the pool cannot be used afterwards. */
  dispose() {
    this.batch++;
    this.queue = [];
    for (const { w } of this.workers) w.terminate();
    this.workers = [];
  }

  /**
   * Run tasks; results arrive through onResult as they finish (undefined if a task failed).
   * Resolves with all results, or never if a newer batch replaced this one.
   */
  run(tasks: Task[], onResult: (i: number, r: TaskResult | undefined) => void = () => {}): Promise<(TaskResult | undefined)[]> {
    this.batch++;
    this.queue = [];
    const results: (TaskResult | undefined)[] = new Array(tasks.length);
    return new Promise((resolve) => {
      if (!tasks.length) { resolve(results); return; }
      this.handlers = { results, onResult, resolve: () => resolve(results), done: 0, total: tasks.length };
      tasks.forEach((task, index) => this.queue.push({ id: this.nextId++, task, batch: this.batch, index }));
      this.pump();
    });
  }

  private pump() {
    for (const slot of this.workers) {
      if (slot.busy) continue;
      const p = this.queue.shift();
      if (!p) return;
      slot.busy = true;
      this.inFlight.set(p.id, p);
      slot.w.postMessage({ id: p.id, task: p.task });
    }
  }
}
