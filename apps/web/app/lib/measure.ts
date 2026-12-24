/** How much room a line takes, in ems: a Chinese character counts one, a Latin letter about half. */
export const measureOf = (text: string): number => [...text].reduce((n, c) => n + (c.codePointAt(0)! > 0x2e7f ? 1 : 0.5), 0);
