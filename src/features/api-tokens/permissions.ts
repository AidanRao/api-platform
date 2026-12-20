import type { AppDefinition } from "../../apps/schema";

export function canRegisterVersions(app: AppDefinition) {
  return app.id === "buaa-classhopper" || app.versions?.patches === true;
}

const reservations = {
  code: "reservations", name: "签到预约",
  permissions: [{ code: "reservations:read", name: "读取签到预约详情" }],
} as const;
const createVersion = { code: "versions:create", name: "新建灰度版本" } as const;
const createPatch = { code: "patches:create", name: "登记补丁" } as const;

export function appPermissionGroups(app: AppDefinition) {
  const groups = [];
  if (app.id === "buaa-classhopper") groups.push(reservations);
  if (canRegisterVersions(app)) {
    groups.push({
      code: "versions", name: "版本管理",
      permissions: app.versions?.patches ? [createVersion, createPatch] : [createVersion],
    });
  }
  return groups;
}

export type Permission = ReturnType<typeof appPermissionGroups>[number]["permissions"][number]["code"];

export function appPermissions(app: AppDefinition): readonly string[] {
  return appPermissionGroups(app).flatMap(group => group.permissions.map(permission => permission.code));
}
