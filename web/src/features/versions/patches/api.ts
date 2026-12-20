import { pageSchema, patchSchema, type Change } from "../../../../../src/features/versions/patches/schema";
import { createAdminClient, jsonRequest } from "../../../platform/api";

export function createPatchClient(appId: string, version: string) {
  const request = createAdminClient(appId);
  const path = `/versions/${encodeURIComponent(version)}/patches`;
  return {
    list: (page: number, signal: AbortSignal) => request(`${path}?page=${page}&pageSize=20`, pageSchema, { signal }),
    change: (sequence: number, change: Change) => request(`${path}/${sequence}`, patchSchema, jsonRequest("PUT", change)),
  };
}
