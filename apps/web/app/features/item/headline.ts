// Where a headline may break: between words, in Chinese too, where a browser breaks between any two characters.
// Read on the server (item.tsx loader): browsers cut Chinese words by dictionaries of their own.

/** The headline cut into runs that stay on one line; joined, they are the headline. */
export function headlineRuns(text: string): string[] {
  const runs: string[] = [];
  let open = false;
  for (const { segment } of new Intl.Segmenter("zh", { granularity: "word" }).segment(text)) {
    const last = runs.length - 1;
    // Punctuation stays with the word before it, an opening mark with the word after it; "GPT-6.2" and "Opus 5.6" are one word.
    const joined = last >= 0 && (open || /^[^\p{L}\p{N}\p{Sc}@#~<>《「『（(“‘]/u.test(segment) || (/^\d/.test(segment) && /[A-Za-z][- ]$/.test(runs[last]!)) || (/^[A-Za-z\d]/.test(segment) && /-$/.test(runs[last]!)));
    if (joined) runs[last] += segment;
    else runs.push(segment);
    open = /[\p{Sc}@#~<>《「『（(“‘]$/u.test(segment);
  }
  return runs;
}
