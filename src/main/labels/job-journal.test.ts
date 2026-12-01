import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../../../test-support/tmp';
import type { LabelJob } from '../../shared/types';
import { JobJournal } from './job-journal';

const whack = (messageId: string, accountId = 'ada@example.com'): LabelJob => ({
  accountId,
  messageId,
  action: 'whack',
});

describe('JobJournal', () => {
  it('records jobs once and forgets them when removed', () => {
    const journal = new JobJournal(join(tempDir(), 'jobs.json'));
    expect(journal.add(whack('m1'))).toBe(true);
    expect(journal.add(whack('m1'))).toBe(false);
    expect(journal.add({ ...whack('m1'), action: 'star' })).toBe(true); // a different job
    expect(journal.list()).toHaveLength(2);

    journal.remove(whack('m1'));
    expect(journal.list()).toEqual([{ accountId: 'ada@example.com', messageId: 'm1', action: 'star' }]);
  });

  it('survives a restart', () => {
    const path = join(tempDir(), 'jobs.json');
    const first = new JobJournal(path);
    first.add(whack('m1'));
    first.add(whack('m2', 'bob@example.com'));
    first.remove(whack('m1'));

    expect(new JobJournal(path).list()).toEqual([whack('m2', 'bob@example.com')]);
  });

  it('drops every job of one account', () => {
    const path = join(tempDir(), 'jobs.json');
    const journal = new JobJournal(path);
    journal.add(whack('m1'));
    journal.add(whack('m2', 'bob@example.com'));
    journal.add(whack('m3'));

    journal.removeAccount('ada@example.com');
    expect(journal.list()).toEqual([whack('m2', 'bob@example.com')]);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual([whack('m2', 'bob@example.com')]);
  });

  it('ignores malformed entries in the file', () => {
    const path = join(tempDir(), 'jobs.json');
    writeFileSync(
      path,
      JSON.stringify([
        whack('good'),
        { accountId: 'ada@example.com', messageId: 'm', action: 'delete-forever' },
        { messageId: 'no-account', action: 'whack' },
        null,
        'nonsense',
      ]),
    );
    expect(new JobJournal(path).list()).toEqual([whack('good')]);
  });

  it('starts empty when the file holds something other than a list', () => {
    const path = join(tempDir(), 'jobs.json');
    writeFileSync(path, JSON.stringify({ not: 'a list' }));
    expect(new JobJournal(path).list()).toEqual([]);
  });

  it('hands out copies, so callers cannot corrupt the journal', () => {
    const journal = new JobJournal(join(tempDir(), 'jobs.json'));
    journal.add(whack('m1'));
    (journal.list()[0] as LabelJob).messageId = 'tampered';
    expect(journal.list()).toEqual([whack('m1')]);
  });
});
