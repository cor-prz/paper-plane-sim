/// <reference lib="webworker" />
/** Runs simulation tasks off the main thread. Planes are cached between tasks. */
import { PlaneCache, Task, executeTask } from '../sim/tasks';

const cache = new PlaneCache();

self.onmessage = async (e: MessageEvent<{ id: number; task: Task }>) => {
  const { id, task } = e.data;
  try {
    (self as DedicatedWorkerGlobalScope).postMessage({ id, result: await executeTask(task, cache) });
  } catch (err) {
    (self as DedicatedWorkerGlobalScope).postMessage({ id, error: String(err) });
  }
};
