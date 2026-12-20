import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  test: {
    include: ["test/**/*.spec.ts"],
    provide: {
      adsMigration: migrations.filter((m) => ["0005_ads.sql", "0006_ads_slots_always_enabled.sql", "0009_ads_show_ad_label.sql", "0010_ads_match_rules.sql"].includes(m.name)).flatMap((m) => m.queries),
      segmentMigration: migrations.filter((m) => ["0007_app_versions.sql", "0008_version_package_info.sql", "0011_feature_flags.sql", "0012_segment_history.sql", "0013_app_patches.sql"].includes(m.name)).flatMap((m) => m.queries),
    },
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { workers: [{
        name: "event-analytics-local", compatibilityDate: "2026-09-10", modules: true,
        script: `import { WorkerEntrypoint } from "cloudflare:workers";
          export class AdMetricsEntrypoint extends WorkerEntrypoint {
            async queryPlacementMetrics() { throw new Error("Provide an explicit RPC mock in metrics tests"); }
          }
          export default {};`,
      }] },
    }),
  ],
});
