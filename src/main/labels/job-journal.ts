import { jobKey, type LabelJob } from '../../shared/types';
import { readJsonFile, writeJsonFileAtomic } from '../storage/json-file';

function isLabelJob(value: unknown): value is LabelJob {
  const job = value as Partial<LabelJob> | null;
  return (
    typeof job === 'object' &&
    job !== null &&
    typeof job.accountId === 'string' &&
    typeof job.messageId === 'string' &&
    (job.action === 'whack' || job.action === 'star')
  );
}

/**
 * A write-ahead list of label jobs that have been accepted but not yet confirmed by Gmail.
 * It is saved on every change, so jobs survive quitting the app or a crash and are replayed
 * on the next start. It also tells the inbox loader which emails to keep hidden.
 */
export class JobJournal {
  private readonly jobs = new Map<string, LabelJob>();

  constructor(private readonly filePath: string) {
    const raw = readJsonFile(filePath);
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        if (isLabelJob(entry)) {
          const job = { accountId: entry.accountId, messageId: entry.messageId, action: entry.action };
          this.jobs.set(jobKey(job), job);
        }
      }
    }
  }

  /** Returns false when the same job is already journalled. */
  add(job: LabelJob): boolean {
    const key = jobKey(job);
    if (this.jobs.has(key)) return false;
    this.jobs.set(key, { ...job });
    this.save();
    return true;
  }

  remove(job: LabelJob): void {
    if (this.jobs.delete(jobKey(job))) this.save();
  }

  removeAccount(accountId: string): void {
    let changed = false;
    for (const [key, job] of this.jobs) {
      if (job.accountId === accountId) {
        this.jobs.delete(key);
        changed = true;
      }
    }
    if (changed) this.save();
  }

  list(): LabelJob[] {
    return [...this.jobs.values()].map((job) => ({ ...job }));
  }

  private save(): void {
    writeJsonFileAtomic(this.filePath, [...this.jobs.values()]);
  }
}
