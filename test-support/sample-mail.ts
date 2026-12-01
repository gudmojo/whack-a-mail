/**
 * Believable-looking inbox contents for the demo and the end-to-end tests. Deterministic: the
 * same count always yields the same messages (apart from their timestamps, which are relative
 * to `now`). Self-contained on purpose — see the note in fake-gmail-server.ts.
 */

interface SampleMessage {
  id: string;
  from: string;
  subject: string;
  snippet: string;
  date: number;
  labelIds: string[];
}

const TEMPLATES: { from: string; subject: string; snippet: string }[] = [
  {
    from: 'GitHub <notifications@github.com>',
    subject: '[acme/rocket] Fix flaky launch sequence test (#482)',
    snippet: 'mergify approved these changes. All checks have passed — ready to merge when you are.',
  },
  {
    from: '"Þórdís Jónsdóttir" <thordis@example.is>',
    subject: 'Kvöldmatur á föstudaginn?',
    snippet: 'Hæ! Eigum við að hittast klukkan sjö? Ég get komið með eftirrétt.',
  },
  {
    from: 'Stripe <receipts@stripe.com>',
    subject: 'Your receipt from Neon Coffee Roasters #2291-0042',
    snippet: 'Amount paid $18.50 · Visa ending 4242 · Thanks for your order, it ships tomorrow.',
  },
  {
    from: 'Linear <notifications@linear.app>',
    subject: 'ENG-1337 moved to In Review',
    snippet: 'Add retry with backoff to the sync worker — assigned to you by Dana.',
  },
  {
    from: 'Dana Whitfield <dana@example.com>',
    subject: "Re: Q1 roadmap — what's actually shippable",
    snippet: "I'd cut the import wizard and keep search. Can we talk tomorrow before standup?",
  },
  {
    from: 'The Weekly Byte <newsletter@weeklybyte.dev>',
    subject: '🕹️ Issue #214: Tiny tools, big wins',
    snippet: 'This week: a 200-line terminal multiplexer, why queues beat cron & more.',
  },
  {
    from: 'Calendar <calendar-notification@example.com>',
    subject: 'Reminder: Dentist @ Thu 10:30',
    snippet: 'You have an upcoming event. View details or reschedule from your calendar.',
  },
  {
    from: 'Marco Bianchi <marco.b@example.org>',
    subject: 'Photos from the hike',
    snippet: "Finally uploaded them — the one of you at the summit is great, don't hate me.",
  },
  {
    from: 'CloudHost Billing <billing@cloudhost.example>',
    subject: 'Invoice INV-88213 is available',
    snippet: 'Your invoice for November is ready. Total due: €42.17. No action needed if autopay is on.',
  },
  {
    from: 'Security Alerts <no-reply@accounts.example.com>',
    subject: 'New sign-in on Mac',
    snippet: "We noticed a new sign-in to your account. If this was you, you don't need to do anything.",
  },
];

/** Builds `count` inbox messages, the newest a few minutes before `now`. */
export function sampleMail(count: number, now: number = Date.now(), idPrefix = 'demo'): SampleMessage[] {
  const messages: SampleMessage[] = [];
  for (let i = 0; i < count; i++) {
    const template = TEMPLATES[i % TEMPLATES.length] as (typeof TEMPLATES)[number];
    const round = Math.floor(i / TEMPLATES.length);
    // Spread over a few days: early ones today, later ones further back.
    const ageMinutes = 7 + i * 53 + (i > 9 ? (i - 9) * 240 : 0);
    messages.push({
      id: `${idPrefix}-${String(i + 1).padStart(3, '0')}`,
      from: template.from,
      subject: round === 0 ? template.subject : `${template.subject} (${round + 1})`,
      snippet: template.snippet,
      date: now - ageMinutes * 60_000,
      labelIds: i % 3 === 0 ? ['INBOX'] : ['INBOX', 'UNREAD'],
    });
  }
  return messages;
}
