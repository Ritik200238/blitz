// The demo AI program's memory of the questions it has asked: the live timeline and the result.
// In memory only. A restart forgets them (the server and the wallet still know what was paid).
import type { AskResult, Step } from '../client/types.ts';

export interface Job {
  /** Known once the server accepted the question. */
  taskId: string | null;
  state: 'running' | 'done';
  startedAt: number;
  timeline: Step[];
  result: AskResult | null;
}

export interface JobView {
  taskId: string | null;
  state: 'running' | 'done';
  timeline: Step[];
  result: JsonResult | null;
}

/** The result as it travels over HTTP: photos as fingerprints in the order of `receipts`, never as bytes. */
export type JsonResult = (Omit<Extract<AskResult, { ok: true }>, 'photos'> & { photos?: (string | null)[] }) | Extract<AskResult, { ok: false }>;

function jsonResult(r: AskResult | null): JsonResult | null {
  if (r === null || !r.ok) return r;
  const { photos, ...rest } = r;
  if (photos === undefined) return rest;
  return { ...rest, photos: r.receipts.map((id) => photos.find((p) => p.paymentId === id)?.sha256 ?? null) };
}

export const viewOf = (job: Job): JobView => ({ taskId: job.taskId, state: job.state, timeline: [...job.timeline], result: jsonResult(job.result) });

export class JobStore {
  private readonly byTask = new Map<string, Job>();
  private readonly finished: Job[] = [];
  private running = 0;
  private readonly keep: number;

  constructor(keep = 200) {
    this.keep = keep;
  }

  start(): Job {
    this.running += 1;
    return { taskId: null, state: 'running', startedAt: Date.now(), timeline: [], result: null };
  }

  /** Called when the server gave the question an id. */
  name(job: Job, taskId: string): void {
    job.taskId = taskId;
    this.byTask.set(taskId, job);
  }

  finish(job: Job, result: AskResult): void {
    job.state = 'done';
    job.result = result;
    this.running -= 1;
    this.finished.push(job);
    // Old finished questions are forgotten so a long-running program does not grow without end.
    while (this.finished.length > this.keep) {
      const old = this.finished.shift();
      if (old?.taskId) this.byTask.delete(old.taskId);
    }
  }

  get(taskId: string): Job | undefined {
    return this.byTask.get(taskId);
  }

  counts(): { running: number; finished: number } {
    return { running: this.running, finished: this.finished.length };
  }
}
