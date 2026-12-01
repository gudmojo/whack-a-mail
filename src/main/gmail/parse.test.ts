import { describe, expect, it } from 'vitest';
import type { GmailMessage } from './gmail-client';
import { decodeEntities, decodeMimeWords, parseAddress, toEmailSummary } from './parse';

describe('decodeEntities', () => {
  it.each([
    ['Tom &amp; Jerry', 'Tom & Jerry'],
    ['it&#39;s &quot;fine&quot;', 'it\'s "fine"'],
    ['a &lt;b&gt; c', 'a <b> c'],
    ['caf&#xE9; &#128075;', 'café 👋'],
    ['non&nbsp;breaking', 'non breaking'],
    ['&unknown; &#0; stays', '&unknown; &#0; stays'],
  ])('%s → %s', (input, expected) => {
    expect(decodeEntities(input)).toBe(expected);
  });
});

describe('decodeMimeWords', () => {
  it('decodes base64 and quoted-printable encoded words', () => {
    expect(decodeMimeWords('=?UTF-8?B?w57Ds3Jkw61z?=')).toBe('Þórdís');
    expect(decodeMimeWords('=?utf-8?Q?J=C3=B3n_Gunnar?=')).toBe('Jón Gunnar');
    expect(decodeMimeWords('=?ISO-8859-1?Q?Andr=E9?= Durand')).toBe('André Durand');
  });

  it('joins adjacent encoded words without the whitespace between them', () => {
    expect(decodeMimeWords('=?UTF-8?B?w54=?= =?UTF-8?B?w7M=?=')).toBe('Þó');
  });

  it('leaves plain text and undecodable words alone', () => {
    expect(decodeMimeWords('Plain subject')).toBe('Plain subject');
    expect(decodeMimeWords('=?x-nonsense?B?AAAA?=')).toBe('=?x-nonsense?B?AAAA?=');
  });
});

describe('parseAddress', () => {
  it.each([
    ['Jane Doe <jane@example.com>', { name: 'Jane Doe', email: 'jane@example.com' }],
    ['"Doe, Jane" <jane@example.com>', { name: 'Doe, Jane', email: 'jane@example.com' }],
    ['"Jane \\"JD\\" Doe" <jane@example.com>', { name: 'Jane "JD" Doe', email: 'jane@example.com' }],
    ['<jane@example.com>', { name: 'jane@example.com', email: 'jane@example.com' }],
    ['jane@example.com', { name: 'jane@example.com', email: 'jane@example.com' }],
    ['=?UTF-8?B?w57Ds3Jkw61z?= <thordis@example.is>', { name: 'Þórdís', email: 'thordis@example.is' }],
    ['Mailer Daemon', { name: 'Mailer Daemon', email: '' }],
    ['', { name: '(unknown sender)', email: '' }],
  ])('%s', (raw, expected) => {
    expect(parseAddress(raw)).toEqual(expected);
  });
});

describe('toEmailSummary', () => {
  const message: GmailMessage = {
    id: 'm1',
    threadId: 't1',
    labelIds: ['INBOX', 'UNREAD'],
    snippet: 'Don&#39;t forget &amp; reply ',
    internalDate: '1700000000000',
    payload: {
      headers: [
        { name: 'from', value: 'Jane Doe <jane@example.com>' },
        { name: 'SUBJECT', value: ' Lunch? ' },
      ],
    },
  };

  it('builds the row shown in the list', () => {
    expect(toEmailSummary(message)).toEqual({
      id: 'm1',
      threadId: 't1',
      from: { name: 'Jane Doe', email: 'jane@example.com' },
      subject: 'Lunch?',
      snippet: "Don't forget & reply",
      receivedAt: 1_700_000_000_000,
      unread: true,
    });
  });

  it('fills in sensible defaults for a bare message', () => {
    expect(toEmailSummary({ id: 'm2', threadId: 't2' })).toEqual({
      id: 'm2',
      threadId: 't2',
      from: { name: '(unknown sender)', email: '' },
      subject: '(no subject)',
      snippet: '',
      receivedAt: 0,
      unread: false,
    });
  });
});
