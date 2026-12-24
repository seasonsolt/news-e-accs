# e/acc Growth Analytics (`eacc-growth`)

When investigating `e-acc.ai` traffic, reader retention, SEO / Google Search Console indexing, newsletter funnel conversion, public MCP usage, or bot/crawler leakage:

1. **Prefer the `eacc-growth` MCP tools** (`growth_brief`, `growth_overview`, `growth_acquisition`, `growth_content`, `growth_conversion`, `growth_retention`, `growth_weekly_report`, `growth_outlets`, `growth_cloudflare_traffic`) over opening `/admin/metrics` in a browser or writing ad-hoc SSH SQL.
2. **Always cross-verify traffic before drawing conclusions**:
   - Compare counted site UV/PV (`growth_overview`) against server-side filtered bot counts (`filtered`), Google Search Console clicks (`growth_weekly_report`), and Cloudflare raw request logs (`growth_cloudflare_traffic`: true readers vs disguised browser-UA loads and verified bots).
   - Flag any referrer/OS/country cohort whose session volume diverges sharply from GSC clicks or exhibits near-100% single-page bounce with sub-5s engagement and 0% W1 retention.
3. **Strictly read-only & PII-free**: Never query or print subscriber email addresses, feedback contacts, session cookies, or environment secrets.
