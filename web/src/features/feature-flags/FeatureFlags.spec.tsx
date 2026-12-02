import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FeatureFlag } from "../../../../src/features/feature-flags/schema";
import { fail, ok, renderAdmin } from "../../test-utils";

const path = "/admin/buaa-classhopper/feature-flags";
const api = `/api${path}`;
const edit = (key: string) => `${path}/${key}/edit`;
const revision = "00000000-0000-4000-8000-000000000001";
const nextRevision = "00000000-0000-4000-8000-000000000002";
const a = "SEGM-20261202-AAAAAAAAAA";
const b = "SEGM-20261202-BBBBBBBBBB";
const initial: FeatureFlag = { key: "early-access", mode: "gray", segmentIds: [a], revision };
const segments = [{ id: a, name: "学生内测" }, { id: b, name: "教师内测" }].map((item) => ({
  ...item, revision: 1, counts: { student_name: 0, student_id: 0, sso_id: 1 }, createdAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z",
}));
let flags: FeatureFlag[];
let writes: { method: string; url: string; body: unknown }[];

beforeEach(() => {
  flags = [{ ...initial }];
  writes = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(input, "https://test.invalid");
    const method = init?.method ?? "GET";
    if (pathname === "/api/admin/segments") {
      const search = searchParams.get("search");
      const items = search ? segments.filter((segment) => segment.id === search) : segments;
      return ok({ items, page: 1, pageSize: 100, total: items.length });
    }
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (method !== "GET") writes.push({ method, url: pathname, body });
    if (pathname === api) {
      if (method === "POST") {
        const entry = { ...body, revision } as FeatureFlag;
        flags.push(entry);
        return ok(entry);
      }
      return ok({ items: flags, page: 1, pageSize: 20, total: flags.length });
    }
    const flag = flags.find((item) => `${api}/${item.key}` === pathname);
    if (!flag) return fail(404, "功能不存在");
    if (method === "GET") return ok(flag);
    if (flag.revision !== body.revision) return fail(409, "功能已被修改，请核对最新配置后重试");
    if (method === "DELETE") {
      flags = flags.filter((item) => item !== flag);
      return ok(null);
    }
    const entry = { ...flag, ...body, revision: nextRevision } as FeatureFlag;
    flags = flags.map((item) => item === flag ? entry : item);
    return ok(entry);
  }));
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function chooseSegments(user: ReturnType<typeof userEvent.setup>, names: RegExp[]) {
  await user.click(await screen.findByRole("button", { name: "添加人群" }));
  const sheet = within(await screen.findByRole("dialog", { name: "选择人群" }));
  for (const name of names) await user.click(await sheet.findByRole("checkbox", { name }));
  await user.click(sheet.getByRole("button", { name: "完成" }));
}

describe("feature flag management", () => {
  it("requires at least one segment, creates with multiple segments and keeps new as a valid key", async () => {
    const user = userEvent.setup();
    const { router } = renderAdmin(path);
    await user.click(await screen.findByRole("link", { name: "新建功能" }));
    await user.type(await screen.findByLabelText("功能 key"), "new");
    expect((screen.getByRole("radio", { name: "灰度" }) as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole("button", { name: "保存功能" }));
    expect((await screen.findByRole("alert")).textContent).toContain("请至少选择一个灰度人群");
    expect(writes).toHaveLength(0);
    await chooseSegments(user, [/学生内测/, /教师内测/]);
    await user.click(screen.getByRole("button", { name: "保存功能" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(edit("new")));
    expect(writes).toEqual([{ method: "POST", url: api, body: { key: "new", mode: "gray", segmentIds: [a, b] } }]);
    await screen.findByRole("heading", { name: "编辑功能" });
    expect((screen.getByLabelText("功能 key") as HTMLInputElement).readOnly).toBe(true);
  });

  it("clears saved segments when switching to full and confirms deletion", async () => {
    const user = userEvent.setup();
    renderAdmin(edit(initial.key));
    await user.click(await screen.findByRole("radio", { name: "全量" }));
    expect(screen.queryByRole("button", { name: "添加人群" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "保存功能" }));
    await screen.findByText("功能已保存");
    expect(writes[0]).toEqual({ method: "PUT", url: `${api}/${initial.key}`, body: { mode: "full", segmentIds: [], revision } });
    await user.click(screen.getByRole("link", { name: "返回列表" }));
    const row = within(await screen.findByRole("row", { name: /early-access/ }));
    expect(row.getByText("全量")).toBeTruthy();
    await user.click(row.getByRole("button", { name: "删除" }));
    const dialog = within(await screen.findByRole("alertdialog", { name: "删除功能 early-access？" }));
    expect(writes).toHaveLength(1);
    await user.click(dialog.getByRole("button", { name: "确认删除" }));
    await screen.findByText("暂无功能");
    expect(writes[1]).toEqual({ method: "DELETE", url: `${api}/${initial.key}`, body: { revision: nextRevision } });
  });

  it("keeps the draft and requires explicit revision adoption on conflict", async () => {
    const user = userEvent.setup();
    renderAdmin(edit(initial.key));
    await chooseSegments(user, [/教师内测/]);
    flags = [{ ...initial, revision: nextRevision, mode: "full", segmentIds: [] }];
    await user.click(screen.getByRole("button", { name: "保存功能" }));
    const adopt = await screen.findByRole("button", { name: "保留编辑并采用最新修订" });
    expect(screen.getByText("最新配置为全量")).toBeTruthy();
    expect(screen.getByRole("button", { name: "移除人群 教师内测" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "保存功能" }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(adopt);
    await user.click(screen.getByRole("button", { name: "保存功能" }));
    await screen.findByText("功能已保存");
    expect(writes[1]).toMatchObject({ body: { mode: "gray", segmentIds: [a, b], revision: nextRevision } });
  });
});
