import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createApiTokenRoutes } from "../../../http/api-token";
import { errorResponse, successResponse } from "../../../http/response";
import { ApiError } from "../../../http/errors";
import { verifySsoRequest, type SsoVerifier } from "../../../http/sso-auth";
import type { AppEnv } from "../../../http/types";
import { parseInput, jsonBody } from "../../../http/validation";
import type { AppDefinition } from "../../../apps/schema";
import { baselineIdSchema, pageQuerySchema, versionNumberSchema } from "../schema";
import { resolvePatch } from "./service";
import { createSegmentService } from "../../segments/service";
import { PatchRepository } from "./repository";
import { sequenceSchema, changeSchema, registrationSchema, reservationSchema } from "./schema";

function routes() {
  const router = new Hono<AppEnv>();
  router.use("*", async (c, next) => { await next(); c.header("Cache-Control", "no-store"); });
  router.use("*", bodyLimit({ maxSize: 16384, onError: () => errorResponse("请求体过大", 413) }));
  return router;
}

export function createPatchRoutes(app: AppDefinition, now: () => Date, verify: SsoVerifier = verifySsoRequest) {
  const registration = routes(), admin = routes(), delivery = routes();
  const appId = app.id;
  const token = createApiTokenRoutes(app);
  function repo(c: Context<AppEnv>) {
    if (!c.env.API_PLATFORM_DB) throw new ApiError("平台存储尚未配置", 503);
    return new PatchRepository(c.env.API_PLATFORM_DB, appId);
  }
  token.post("/reserve", "patches:create", async c => {
    const { version, commit } = parseInput(reservationSchema, await jsonBody(c));
    const reserved = await repo(c).reserve(version, commit, now().toISOString());
    console.log(JSON.stringify({ message: "patch reserved", appId, ...reserved, actorTokenId: c.get("apiTokenIdentity").tokenId }));
    return successResponse("已分配补丁序号", reserved);
  });
  token.post("/", "patches:create", async c => {
    const input = parseInput(registrationSchema, await jsonBody(c));
    const created = await repo(c).register(input, now().toISOString());
    const { baselineId, sequence, commit, sha256 } = input;
    console.log(JSON.stringify({ message: "patch registered", appId, baselineId, sequence, commit, sha256, created, actorTokenId: c.get("apiTokenIdentity").tokenId }));
    return successResponse(created ? "补丁已登记" : "补丁已存在", { baselineId, sequence, commit, sha256 }, created ? 201 : 200);
  });
  registration.route("/", token.routes);

  admin.get("/", async c => {
    const patches = repo(c);
    const id = await patches.baselineFor(parseInput(versionNumberSchema, c.req.param("version")));
    return successResponse("获取成功", await patches.list(id, parseInput(pageQuerySchema, c.req.query())));
  });
  admin.put("/:sequence", async c => {
    const patches = repo(c);
    const baselineId = await patches.baselineFor(parseInput(versionNumberSchema, c.req.param("version")));
    const sequence = parseInput(sequenceSchema, Number(c.req.param("sequence")));
    const change = parseInput(changeSchema, await jsonBody(c));
    const saved = await patches.change(baselineId, sequence, change, now().toISOString());
    console.log(JSON.stringify({ message: "patch changed", appId, baselineId, sequence, ...change, actorSubject: c.get("accessIdentity").subject }));
    return successResponse("补丁已更新", saved);
  });

  delivery.get("/:baselineId", async c => {
    const baselineId = parseInput(baselineIdSchema, c.req.param("baselineId"));
    if (Object.keys(c.req.query()).length) throw new ApiError("补丁查询不接受请求参数", 400);
    const user = c.req.raw.headers.has("Authorization") ? await verify(c.req.raw, c.env.SSO_ISSUER, appId) : undefined;
    const rows = await repo(c).delivery(baselineId);
    const segments = user && c.env.API_PLATFORM_KV
      ? createSegmentService(c.env.API_PLATFORM_DB, c.env.API_PLATFORM_KV, now) : undefined;
    return successResponse("获取成功", await resolvePatch(rows, user?.userId, segments));
  });
  return { registration, admin, delivery };
}
