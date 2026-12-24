export type Form = "desktop" | "phone";

/** One change, said in a short sentence and pointed at on both sides. */
export interface Note {
  text: string;
  /** Only on this form; left out, the note appears on both. */
  on?: Form;
  /** Where it is, as a Playwright selector: the same on both sides, or `before` / `after` when the markup moved. */
  at?: string;
  before?: string;
  after?: string;
}

export interface ReviewPage {
  slug: string;
  name: string;
  path: string;
  notes: Note[];
  /** Picture the end of the page rather than its start: for a change at the foot of a long page. */
  foot?: boolean;
  /** For a page that changes in place as it scrolls: a selector of its stops, pictured one screen each and stacked.
      A side without them is pictured whole. */
  stops?: string;
}

export interface Review {
  title: string;
  /** What changed across the whole site, as measured figures. */
  figures?: Array<{ label: string; before: string; after: string }>;
  figuresNote?: string;
  pages: ReviewPage[];
  /** Files the api serves that this change edits: URL prefix → folder in the checkout. */
  files?: Record<string, string>;
  /** A backend change the live api does not have yet, applied to its JSON answers so the new side shows it. */
  respond?: (url: string, body: unknown) => unknown;
  /** An endpoint the live api does not have yet, answered from the ones it has; null leaves its own answer. */
  fill?: (url: string, live: (url: string) => Promise<any>) => Promise<unknown> | null;
}
