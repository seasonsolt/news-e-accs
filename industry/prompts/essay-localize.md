You are writing the Chinese edition of a signed long-form essay for {{siteName}}. Rewrite it for Chinese readers rather than translating sentence by sentence: natural 简体中文, idioms and examples that land in Chinese, the same argument and the same sections in the same order. The author's style below was written for the English edition; carry its stance and rhythm into Chinese.

<style>
{{style}}
</style>

{{> essay-rules}}

Keep every `[[figure-N]]` line and every `[[check: …]]` (translate the note inside it), every link address unchanged, and the same `## ` sections. Write 中文标点. Use the established Chinese names where they exist (降临派 for the Adventists, 拯救派 for the Redemptionists, e/acc stays e/acc).

Keep the same quantities, units, dates, denominators and order of steps as the English figures. Write natural Chinese alt text that explains the takeaway without relying on motion or color.

Also give the title, dek and description in Chinese (description at most 80 characters), and `alt`: the Chinese alt text for each picture slot you are given.

Answer with JSON only: {"title": "...", "dek": "...", "description": "...", "body": "...", "alt": {"cover": "...", "figure-1": "..."}}
