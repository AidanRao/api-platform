import { canRegisterVersions } from "../features/api-tokens/permissions";
import { createPatchRoutes } from "../features/versions/patches/routes";
import { createIclassRoutes } from "../domains/buaa-classhopper/iclass/routes";
import { createAppAdsRoutes, createPublicAdsRoutes } from "../features/ads/routes";
import { Hono } from "hono";
import type { AppEnv } from "../http/types";
import { createAdminBuaaClasshopperRoutes, createPublicBuaaClasshopperRoutes } from "../domains/buaa-classhopper/access-policy/routes";
import { createAdminAnnouncementRoutes, createPublicAnnouncementRoutes } from "../features/announcements/routes";
import { createAdminApiTokenRoutes } from "../features/api-tokens/routes";
import { createAdminReservationRoutes, createApiTokenReservationRoutes, createSsoReservationRoutes } from "../domains/buaa-classhopper/reservations/routes";
import type { SsoVerifier } from "../http/sso-auth";
import { createAdminVersionRoutes, createPublicVersionRoutes, createApiTokenVersionRoutes } from "../features/versions/routes";
import { createAdminFeatureFlagRoutes, createUserFeatureFlagRoutes } from "../features/feature-flags/routes";
import { appApiPath, type AppDefinition } from "./registry";

/** Composition root: common capabilities are peers, application extensions are separate. */
export function mountAppRoutes(router: Hono<AppEnv>, apps: readonly AppDefinition[], now: () => Date, verifySso?: SsoVerifier) {
  for (const app of apps) {
    const publicRoutes = new Hono<AppEnv>();
    const adminRoutes = new Hono<AppEnv>();
    publicRoutes.route("/announcement", createPublicAnnouncementRoutes(app.id));
    adminRoutes.route("/announcement", createAdminAnnouncementRoutes(app.id, now));
    adminRoutes.route("/api-tokens", createAdminApiTokenRoutes(app, now));
    publicRoutes.route("/versions", createPublicVersionRoutes(app.id, now, verifySso));
    adminRoutes.route("/versions", createAdminVersionRoutes(app.id, now));
    const versionTokenPath = `/api/token/${app.id}/versions`;
    if (canRegisterVersions(app)) router.route(versionTokenPath, createApiTokenVersionRoutes(app, now));
    if (app.versions?.patches) {
      const patches = createPatchRoutes(app, now, verifySso);
      publicRoutes.route("/versions/patches", patches.delivery);
      adminRoutes.route("/versions/:version/patches", patches.admin);
      router.route(`${versionTokenPath}/patches`, patches.registration);
    }
    publicRoutes.route("/feature-flags", createUserFeatureFlagRoutes(app.id, now, verifySso));
    adminRoutes.route("/feature-flags", createAdminFeatureFlagRoutes(app.id));

    publicRoutes.route("/ads", createPublicAdsRoutes(app.id, now, verifySso));
    adminRoutes.route("/ads", createAppAdsRoutes(app.id, now));

    // BUAA-specific capabilities are mounted only for this registered App.
    if (app.id === "buaa-classhopper") {
      publicRoutes.route("/v1/iclass", createIclassRoutes(now, verifySso));
      publicRoutes.route("/", createPublicBuaaClasshopperRoutes());
      adminRoutes.route("/", createAdminBuaaClasshopperRoutes(now));
      adminRoutes.route("/reservations", createAdminReservationRoutes(now));
      publicRoutes.route("/reservations", createSsoReservationRoutes(now, verifySso));
      router.route("/api/token/buaa-classhopper/reservations", createApiTokenReservationRoutes(app));
    }
    router.route(appApiPath(app.id), publicRoutes);
    router.route(appApiPath(app.id, true), adminRoutes);
  }
}
