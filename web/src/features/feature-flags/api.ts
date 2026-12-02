import { z } from "zod";

import { featureFlagPageSchema, featureFlagSchema, type CreateFlag, type FeatureFlagFields } from "../../../../src/features/feature-flags/schema";
import { createAdminClient, jsonRequest } from "../../platform/api";

const base = "/feature-flags";
const detail = (key: string) => `${base}/${encodeURIComponent(key)}`;

export const featureFlagsPath = (appId: string) => `/admin/${encodeURIComponent(appId)}${base}`;
export const editFeatureFlagPath = (appId: string, key: string) => `${featureFlagsPath(appId)}/${encodeURIComponent(key)}/edit`;

export function createFeatureFlagClient(appId: string) {
  const request = createAdminClient(appId);
  return {
    list: (page: number, signal: AbortSignal) => request(`${base}?page=${page}`, featureFlagPageSchema, { signal }),
    get: (key: string, signal?: AbortSignal) => request(detail(key), featureFlagSchema, { signal }),
    create: (input: CreateFlag) => request(base, featureFlagSchema, jsonRequest("POST", input)),
    update: (key: string, revision: string, fields: FeatureFlagFields) => request(detail(key), featureFlagSchema, jsonRequest("PUT", { ...fields, revision })),
    delete: (key: string, revision: string) => request(detail(key), z.null(), jsonRequest("DELETE", { revision })),
  };
}
