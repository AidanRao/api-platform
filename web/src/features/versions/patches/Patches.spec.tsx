import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { renderAdmin, ok } from "../../../test-utils";

const version = { version: "1.6.0", baselineId: "a".repeat(32), versionCode: 1000, patchCount: 1,
  packageInfo: null, releaseType: "full", releaseNotes: "", segmentIds: [], revision: 1, createdAt: "", updatedAt: "" };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("requires explicit confirmation and submits only the selected rollout policy", async () => {
  const patch = { baselineId: version.baselineId, sequence: 3, size: 1048576,
    sha256: "b".repeat(64), status: "inactive", releaseType: "gray", revision: 1, segmentIds: [], mode: "silent", createdAt: "", updatedAt: "" };
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (_url.endsWith("/versions/1.6.0")) return ok(version);
    if (_url.endsWith("/versions/latest")) return ok({ latestVersion: null, revision: 1 });
    if (init?.method === "PUT") {
      expect(_url).toBe("/api/admin/buaa-classhopper/versions/1.6.0/patches/3");
      const data = JSON.parse(String(init.body));
      writes.push(data);
      return ok({ ...patch, ...data, revision: 2 });
    }
    return ok({ items: [patch], total: 1 });
  }));
  const user = userEvent.setup();
  renderAdmin("/admin/buaa-classhopper/versions/1.6.0/patches");
  await user.click(await screen.findByRole("button", { name: "管理" }));
  const publish = screen.getByRole("button", { name: "启用" }) as HTMLButtonElement;
  expect(publish.disabled).toBe(true);
  await user.click(screen.getByRole("radio", { name: "全量" }));
  await user.click(screen.getByRole("radio", { name: "提示重启" }));
  await user.click(publish);
  expect(writes).toEqual([]);
  await user.click(await screen.findByRole("button", { name: "确认" }));
  await waitFor(() => expect(writes).toEqual([{ status: "active", releaseType: "full", mode: "prompt", revision: 1 }]));
});

it("disables without overwriting the policy and restores it when re-enabled", async () => {
  const patch = { baselineId: version.baselineId, sequence: 3, size: 1048576,
    sha256: "b".repeat(64), status: "active", releaseType: "full", revision: 2, segmentIds: [], mode: "prompt", createdAt: "", updatedAt: "" };
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (_url.endsWith("/versions/1.6.0")) return ok(version);
    if (_url.endsWith("/versions/latest")) return ok({ latestVersion: null, revision: 1 });
    if (init?.method === "PUT") {
      expect(_url).toBe("/api/admin/buaa-classhopper/versions/1.6.0/patches/3");
      const data = JSON.parse(String(init.body));
      writes.push(data);
      Object.assign(patch, data, { revision: patch.revision + 1 });
      return ok(patch);
    }
    return ok({ items: [patch], total: 1 });
  }));
  const user = userEvent.setup();
  renderAdmin("/admin/buaa-classhopper/versions/1.6.0/patches");
  const click = async (name: string) => user.click(await screen.findByRole("button", { name }));
  await click("管理");
  await click("停用");
  await click("确认");
  await screen.findByText("未启用");
  await click("管理");
  await click("启用");
  await click("确认");
  await waitFor(() => expect(writes).toEqual([
    { revision: 2, status: "inactive" },
    { revision: 3, status: "active", releaseType: "full", mode: "prompt" },
  ]));
});

it("opens the patch tab from the version list and retains the version draft", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/versions/1.6.0")) return ok(version);
    if (url.endsWith("/versions/latest")) return ok({ latestVersion: null, revision: 1 });
    if (url.includes("/patches?")) return ok({ items: [], total: 0 });
    return ok({ items: [version], total: 1, page: 1, pageSize: 20 });
  }));
  const user = userEvent.setup();
  const { router } = renderAdmin("/admin/buaa-classhopper/versions");
  await user.click(await screen.findByRole("link", { name: "1.6.0 补丁管理" }));
  await screen.findByText("暂无补丁");
  expect(screen.getByRole("tab", { name: "补丁管理", selected: true })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "保存版本" })).toBeNull();
  await user.click(screen.getByRole("tab", { name: "基本信息" }));
  expect(router.state.location.pathname).toBe("/admin/buaa-classhopper/versions/1.6.0");
  await user.type(screen.getByPlaceholderText("输入更新说明，支持 Markdown…"), "draft");
  await user.click(screen.getByRole("tab", { name: "补丁管理" }));
  expect(router.state.location.pathname).toBe("/admin/buaa-classhopper/versions/1.6.0/patches");
  await user.click(screen.getByRole("tab", { name: "基本信息" }));
  expect(screen.getByDisplayValue("draft")).toBeTruthy();
});

it.each([["second-app", version.baselineId], ["buaa-classhopper", null]])("hides patches when unavailable for %s", async (app, baselineId) => {
  const fetch = vi.fn(async (url: string) => url.endsWith("/latest")
    ? ok({ latestVersion: null, revision: 1 }) : ok({ ...version, baselineId }));
  vi.stubGlobal("fetch", fetch);
  renderAdmin(`/admin/${app}/versions/1.6.0`);
  await screen.findByRole("tab", { name: "基本信息" });
  expect(screen.queryByRole("tab", { name: "补丁管理" })).toBeNull();
  expect(fetch.mock.calls.some(([url]) => url.includes("/patches"))).toBe(false);
});
