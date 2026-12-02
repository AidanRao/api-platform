import type { AppDefinition } from "../../../src/apps/schema";
export interface AdminSection { readonly id: string; readonly label: string; readonly sidebarParent?: string }
const commonSections: readonly AdminSection[] = [
  { id: "announcements", label: "公告管理" },
  { id: "versions", label: "版本管理" },
  { id: "ads/placements", label: "广告投放" },
  { id: "ads/slots", label: "广告位管理", sidebarParent: "ads/placements" },
  { id: "feature-flags", label: "灰度开关" },
  { id: "api-tokens", label: "API Token 管理" },
];
const appSections: Readonly<Record<string, readonly AdminSection[]>> = {
  "buaa-classhopper": [
    { id: "reservations", label: "签到预约" },
  ],
};
export function sectionsForApp(app: AppDefinition): readonly AdminSection[] {
  return [...(appSections[app.id] ?? []), ...commonSections];
}
export function appLandingPath(app: AppDefinition, section?: string): string {
  const sections = sectionsForApp(app);
  return `/admin/${encodeURIComponent(app.id)}/${sections.find((item) => item.id === section)?.id ?? (app.id === "buaa-classhopper" ? "versions" : sections[0]!.id)}`;
}
