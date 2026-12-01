import type { EmailSummary } from '../../shared/types';
import { UNREAD_LABEL, type GmailMessage } from './gmail-client';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Gmail snippets arrive HTML-escaped (`&#39;`, `&amp;`…). Turn them back into plain text. */
export function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1]?.toLowerCase() === 'x';
      const codePoint = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

function decodeQ(text: string): Buffer {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (ch === '_') {
      bytes.push(0x20);
    } else if (ch === '=' && /^[0-9a-f]{2}$/i.test(text.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(ch.charCodeAt(0));
    }
  }
  return Buffer.from(bytes);
}

/** Decodes RFC 2047 encoded words such as `=?UTF-8?B?w54=?=` in header values. */
export function decodeMimeWords(input: string): string {
  // Whitespace between two adjacent encoded words is not part of the text.
  const joined = input.replace(/(\?=)\s+(=\?)/g, '$1$2');
  return joined.replace(
    /=\?([^?\s]+)\?([bq])\?([^?\s]*)\?=/gi,
    (whole, charset: string, encoding: string, text: string) => {
      try {
        const bytes = encoding.toLowerCase() === 'b' ? Buffer.from(text, 'base64') : decodeQ(text);
        return new TextDecoder(charset.toLowerCase()).decode(bytes);
      } catch {
        return whole;
      }
    },
  );
}

/** Splits a From header (`"Doe, Jane" <jane@example.com>`) into display name and address. */
export function parseAddress(raw: string): { name: string; email: string } {
  const value = decodeMimeWords(raw).trim();
  if (!value) return { name: '(unknown sender)', email: '' };

  const angle = /^(.*)<([^<>]+)>$/.exec(value);
  if (angle) {
    const email = (angle[2] as string).trim();
    const name = (angle[1] as string)
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .replace(/\\(.)/g, '$1')
      .trim();
    return { name: name || email, email };
  }
  return { name: value, email: value.includes('@') ? value : '' };
}

function header(message: GmailMessage, name: string): string | undefined {
  const wanted = name.toLowerCase();
  return message.payload?.headers?.find((h) => h.name.toLowerCase() === wanted)?.value;
}

export function toEmailSummary(message: GmailMessage): EmailSummary {
  const subject = decodeMimeWords(header(message, 'Subject') ?? '').trim();
  const receivedAt = Number(message.internalDate);
  return {
    id: message.id,
    threadId: message.threadId,
    from: parseAddress(header(message, 'From') ?? ''),
    subject: subject || '(no subject)',
    snippet: decodeEntities(message.snippet ?? '').trim(),
    receivedAt: Number.isFinite(receivedAt) ? receivedAt : 0,
    unread: message.labelIds?.includes(UNREAD_LABEL) ?? false,
  };
}
