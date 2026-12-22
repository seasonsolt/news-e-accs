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

export interface ReviewPage { slug: string; name: string; path: string; notes: Note[] }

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
}
