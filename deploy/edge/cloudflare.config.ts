// e-acc.ai edge Worker (deploy/README.md). Deploy from this directory: cf deploy --secrets-file <file with EDGE_SECRET>.
import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.mjs" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "eacc-edge",
    compatibilityDate: "2026-09-25",
    entrypoint,
    env: {
      // The news site; it serves only requests carrying EDGE_SECRET and redirects the rest to e-acc.ai.
      NEWS_ORIGIN: bindings.text("https://news.e-accs.com"),
      EDGE_SECRET: bindings.secret(),
      // Public scenes/ and daily-editions/ assets use src/r2-assets.mjs. Wallpapers, scene-sources and daily-art-sources stay private.
      MEDIA: bindings.r2({ name: "e-acc" }),
      // Owner notifications (new confirmed subscribers) via Cloudflare Email Routing; destination is fixed at the binding level.
      NOTIFY_EMAIL: bindings.sendEmail({ destinationAddress: "seasonsolt@gmail.com" }),
      NOTIFY_FROM: bindings.text("notify@e-acc.ai"),
      NOTIFY_TO: bindings.text("seasonsolt@gmail.com"),
    },
    triggers: [triggers.fetch({ pattern: "e-acc.ai/*", zone: "e-acc.ai" })],
  },
});
