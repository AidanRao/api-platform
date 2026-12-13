import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderAdmin, ok, fail } from "../../test-utils";
import { summarizeChange } from "../../../../src/features/segments/changes";
import { emptyMembers, type Segment } from "../../../../src/features/segments/schema";

const path = "/admin/segments", base = "/api/admin/segments";
const id = "SEGM-20261024-AAAAAAAAAA";
let current: Segment, conflict: boolean, referenced: boolean;
beforeEach(() => {
  current = { id, name: "测试人群", members: emptyMembers(), revision: 1, counts: { student_name: 0, student_id: 0, sso_id: 0 }, createdAt: "2026-10-24T00:00:00Z", updatedAt: "2026-10-24T00:00:00Z" }; conflict = false; referenced = false;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "https://test.invalid"), data = init?.body ? JSON.parse(init.body as string) : {};
    const original = { ...current, revision: 1, name: "初版", members: { ...emptyMembers(), student_id: ["01"] } };
    const history = [current, { ...current, revision: 2, name: "第二版", members: emptyMembers() }, original];
    if (url.pathname === `${base}/${id}/versions`) return ok(history.map((entry, index) => ({ ...entry, change: summarizeChange(history[index + 1] ?? { name: entry.name, members: emptyMembers() }, entry) })));
    const versionPath = `${base}/${id}/versions/`;
    if (url.pathname.startsWith(versionPath)) {
      if (init?.method === "POST") {
        if (conflict) { current = { ...current, revision: current.revision + 1 }; return fail(409, "人群已被修改，请刷新核对后重试"); }
        if (data.revision !== current.revision) throw new Error("Unexpected restore revision");
        current = { ...original, revision: current.revision + 1 };
        return ok(current);
      }
      return ok(history.find((v) => v.revision === Number(url.pathname.slice(versionPath.length))));
    }
    if (url.pathname === base && init?.method === "POST") { current = { ...current, ...data }; return ok(current); }
    if (url.pathname === `${base}/${id}`) {
      if (init?.method === "PUT") {
        if (conflict) { current.revision = 2; current.name = "服务器名称"; return fail(409, "人群已被修改"); }
        current = { ...current, ...data, revision: current.revision + 1 };
      }
      if (init?.method === "DELETE") return referenced ? fail(409, "无法删除：人群被引用或记录已变化") : ok(null);
      return ok(current);
    }
    if (url.pathname === base) return ok({ items: [current], page: 1, pageSize: 20, total: 1 });
    throw new Error(`Unexpected ${input}`);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const writes = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method);
describe("segment management", () => {
  it("creates normalized lists without a description field", async () => {
    const user = userEvent.setup(), { router } = renderAdmin(`${path}/new`);
    await screen.findByRole("heading", { name: "新建人群" });
    fireEvent.change(await screen.findByLabelText("人群名称"), { target: { value: " 内测组 " } });
    for (const label of ["姓名", "学号", "SSO ID"]) await user.click(screen.getByRole("button", { name: `新增${label}` }));
    expect(screen.getByRole("heading", { name: "新建人群" })).toBeTruthy();
    expect(screen.getAllByRole("textbox", { name: "人群名称" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "编辑人群名称" })).toBeNull();
    fireEvent.change(screen.getByLabelText("待新增姓名"), { target: { value: " 张三\n张三,李四" } });
    fireEvent.change(screen.getByLabelText("待新增学号"), { target: { value: "01" } });
    fireEvent.change(screen.getByLabelText("待新增SSO ID"), { target: { value: "user-1,user-1" } });
    await user.click(screen.getByRole("button", { name: "添加姓名" }));
    await user.click(screen.getByRole("button", { name: "添加学号" }));
    expect((screen.getByLabelText("待新增SSO ID") as HTMLTextAreaElement).value).toBe("user-1,user-1");
    expect(screen.queryByLabelText(/说明/)).toBeNull();
    for (const label of ["姓名", "学号", "SSO ID"]) expect(screen.getByRole("region", { name: label })).toBeTruthy();
    expect(screen.queryByLabelText("新增名单类型")).toBeNull();
    await user.click(screen.getByRole("button", { name: "保存人群" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`${path}/${id}`));
    await screen.findByRole("heading", { name: "内测组" });
    expect(screen.queryByRole("textbox", { name: "人群名称" })).toBeNull();
    expect(JSON.parse(writes()[0]![1]!.body as string)).toEqual({ name: "内测组", members: { student_name: ["张三", "李四"], student_id: ["01"], sso_id: ["user-1"] } });
  });
  it("edits and deletes rows in the same list before saving", async () => {
    current.members.student_id = ["01", "02"];
    const user = userEvent.setup(); renderAdmin(`${path}/${id}`);
    fireEvent.change(await screen.findByLabelText("编辑学号第 1 项"), { target: { value: "03" } });
    await user.click(screen.getByRole("button", { name: "搜索学号" }));
    fireEvent.change(screen.getByLabelText("查询学号"), { target: { value: "02" } });
    await user.click(screen.getByRole("button", { name: "删除学号 02" }));
    expect(writes()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "保存人群" }));
    await waitFor(() => expect(current.members.student_id).toEqual(["03"]));
  });
  it("retains the draft on conflict and adopts revisions explicitly", async () => {
    current.members.student_id = ["01"];
    conflict = true; const user = userEvent.setup(); renderAdmin(`${path}/${id}`);
    await user.click(await screen.findByRole("button", { name: "编辑人群名称" }));
    fireEvent.change(screen.getByLabelText("人群名称"), { target: { value: "我的名称" } });
    fireEvent.change(screen.getByLabelText("编辑学号第 1 项"), { target: { value: "02" } });
    await user.click(screen.getByRole("button", { name: "新增SSO ID" }));
    fireEvent.change(screen.getByLabelText("待新增SSO ID"), { target: { value: "pending-user" } });
    await user.click(screen.getByRole("button", { name: "保存人群" }));
    await screen.findByRole("button", { name: "保留编辑，采用最新修订号" });
    expect(screen.getByRole("heading", { name: "我的名称" })).toBeTruthy(); expect((screen.getByRole("button", { name: "保存人群" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("编辑学号第 1 项") as HTMLInputElement).value).toBe("02");
    expect((screen.getByLabelText("待新增SSO ID") as HTMLTextAreaElement).value).toBe("pending-user");
    conflict = false; await user.click(screen.getByRole("button", { name: "保留编辑，采用最新修订号" })); await user.click(screen.getByRole("button", { name: "保存人群" }));
    await waitFor(() => expect(writes()).toHaveLength(2)); expect(JSON.parse(writes()[1]![1]!.body as string)).toMatchObject({ revision: 2, name: "我的名称", members: { student_id: ["02"], sso_id: ["pending-user"] } });
  });
  it("paginates each column and keeps a searched row editable until focus leaves", async () => {
    current.members.student_id = Array.from({ length: 21 }, (_, i) => String(i + 1).padStart(2, "0"));
    const user = userEvent.setup(); renderAdmin(`${path}/${id}`);
    await screen.findByLabelText("编辑学号第 1 项");
    expect(screen.queryByLabelText("编辑学号第 21 项")).toBeNull();
    await user.click(screen.getByRole("button", { name: "下一页" }));
    expect((screen.getByLabelText("编辑学号第 21 项") as HTMLInputElement).value).toBe("21");
    await user.click(screen.getByRole("button", { name: "搜索学号" }));
    await user.type(screen.getByLabelText("查询学号"), "21");
    const row = screen.getByLabelText("编辑学号第 1 项");
    await user.clear(row); await user.type(row, "22");
    expect((row as HTMLInputElement).value).toBe("22"); expect(document.activeElement).toBe(row);
    await user.click(screen.getByRole("button", { name: "保存人群" }));
    await waitFor(() => expect(current.members.student_id).toContain("22")); expect(current.members.student_id).not.toContain("21");
  });
  it("protects pending additions on refresh and keeps values independent across member types", async () => {
    current.members.student_id = ["01"];
    const user = userEvent.setup(); renderAdmin(`${path}/${id}`);
    await user.click(await screen.findByRole("button", { name: "新增SSO ID" }));
    await user.type(screen.getByLabelText("待新增SSO ID"), "01");
    const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await user.click(screen.getByRole("button", { name: "添加SSO ID" }));
    await user.click(screen.getByRole("button", { name: "保存人群" }));
    await waitFor(() => expect(current.members).toEqual({ student_name: [], student_id: ["01"], sso_id: ["01"] }));
  });
  it("opens search from each column header and clears filters when collapsed", async () => {
    current.members.student_name = ["张三", "李四"];
    const user = userEvent.setup(); renderAdmin(`${path}/${id}`);
    await screen.findByRole("button", { name: "搜索姓名" });
    for (const label of ["姓名", "学号", "SSO ID"]) expect(screen.queryByLabelText(`查询${label}`)).toBeNull();
    await user.click(screen.getByRole("button", { name: "搜索姓名" }));
    const input = screen.getByLabelText("查询姓名"); expect(document.activeElement).toBe(input);
    await user.type(input, "张"); expect(screen.queryByRole("button", { name: "删除姓名 李四" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "收起姓名搜索" }));
    expect(screen.queryByLabelText("查询姓名")).toBeNull(); expect(screen.getByRole("button", { name: "删除姓名 李四" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "搜索学号" }));
    expect(document.activeElement).toBe(screen.getByLabelText("查询学号"));
    await user.keyboard("{Escape}"); expect(document.activeElement).toBe(screen.getByRole("button", { name: "搜索学号" }));
    await user.click(screen.getByRole("button", { name: "搜索SSO ID" }));
    expect(document.activeElement).toBe(screen.getByLabelText("查询SSO ID"));
  });
  it("opens additions from column headers and preserves pending input when collapsed", async () => {
    const user = userEvent.setup(); renderAdmin(`${path}/${id}`);
    await screen.findByRole("button", { name: "新增姓名" });
    for (const label of ["姓名", "学号", "SSO ID"]) expect(screen.queryByLabelText(`待新增${label}`)).toBeNull();
    await user.click(screen.getByRole("button", { name: "新增姓名" }));
    const input = screen.getByLabelText("待新增姓名"); expect(document.activeElement).toBe(input);
    await user.type(input, "张三"); await user.keyboard("{Escape}");
    expect(screen.queryByLabelText("待新增姓名")).toBeNull(); expect(document.activeElement).toBe(screen.getByRole("button", { name: "新增姓名" }));
    await user.click(screen.getByRole("button", { name: "新增姓名" }));
    expect((screen.getByLabelText("待新增姓名") as HTMLTextAreaElement).value).toBe("张三");
    await user.click(screen.getByRole("button", { name: "收起姓名新增" }));
    await user.click(screen.getByRole("button", { name: "新增学号" }));
    expect(document.activeElement).toBe(screen.getByLabelText("待新增学号"));
    await user.type(screen.getByLabelText("待新增学号"), "01");
    await user.click(screen.getByRole("button", { name: "添加学号" }));
    expect(document.activeElement).toBe(screen.getByLabelText("待新增学号"));
    await user.click(screen.getByRole("button", { name: "保存人群" }));
    await waitFor(() => expect(current.members).toEqual({ student_name: ["张三"], student_id: ["01"], sso_id: [] }));
  });
  it("edits the name from the title or edit button without a duplicate name field", async () => {
    const user = userEvent.setup(); renderAdmin(`${path}/${id}`);
    await screen.findByRole("heading", { name: "测试人群" });
    expect(screen.queryByRole("textbox", { name: "人群名称" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "测试人群" }));
    const input = screen.getByRole("textbox", { name: "人群名称" }); expect(document.activeElement).toBe(input);
    await user.clear(input); await user.type(input, "新的名称{Enter}");
    expect(screen.queryByRole("textbox", { name: "人群名称" })).toBeNull();
    expect(screen.getByRole("heading", { name: "新的名称" })).toBeTruthy(); expect(writes()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "编辑人群名称" }));
    await user.clear(screen.getByRole("textbox", { name: "人群名称" }));
    await user.type(screen.getByRole("textbox", { name: "人群名称" }), "取消修改{Escape}");
    expect(screen.getByRole("heading", { name: "新的名称" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "保存人群" }));
    await waitFor(() => expect(current.name).toBe("新的名称"));
  });
  it("keeps an empty name editable and closes the title editor on blur", async () => {
    const user = userEvent.setup(); renderAdmin(`${path}/${id}`);
    await user.click(await screen.findByRole("button", { name: "编辑人群名称" }));
    const input = screen.getByRole("textbox", { name: "人群名称" });
    await user.clear(input); await user.keyboard("{Enter}");
    expect(screen.getByRole("textbox", { name: "人群名称" })).toBe(input); expect(writes()).toHaveLength(0);
    await user.type(input, "失焦后保留");
    await user.click(screen.getByRole("button", { name: "新增姓名" }));
    expect(screen.queryByRole("textbox", { name: "人群名称" })).toBeNull(); expect(screen.getByRole("heading", { name: "失焦后保留" })).toBeTruthy();
  });
  it("shows per-save changes, highlights adjacent revisions and confirms a restore without losing drafts on cancel or conflict", async () => {
    current = { ...current, revision: 3, members: { ...emptyMembers(), student_id: ["03"] } };
    const user = userEvent.setup(); renderAdmin(`${path}/${id}`);
    fireEvent.change(await screen.findByLabelText("编辑学号第 1 项"), { target: { value: "draft" } });
    const open = () => user.click(screen.getByRole("button", { name: "历史版本" }));
    const select = async (revision: number) => user.click(await screen.findByRole("button", { name: new RegExp(`^v${revision}(?![0-9])`) }));
    const confirm = async () => {
      await user.click(await screen.findByRole("button", { name: "还原此历史版本" }));
      return within(await screen.findByRole("alertdialog", { name: "还原至 v1？" }));
    };
    await open();
    expect(await screen.findByRole("button", { name: /v3.*新增 1 个学号/ })).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/versions/"))).toHaveLength(0);
    expect(screen.getByText("创建了 Segment 「初版」")).toBeTruthy();
    const panel = screen.getByRole("complementary", { name: "版本列表" });
    expect(panel.closest("[data-page-content]")).toBeNull();
    expect(screen.queryByRole("heading", { name: "历史版本" })).toBeNull();
    await select(3);
    const diff = within(await screen.findByRole("region", { name: "v2 到 v3 的更改" }));
    expect((await diff.findByText("03")).tagName).toBe("INS");
    expect(screen.queryByText("v2 → v3")).toBeNull();
    const title = diff.getByRole("heading", { level: 1 });
    expect(title.querySelector("del")?.textContent).toBe("第二版");
    expect(title.querySelector("ins")?.textContent).toBe(current.name);
    expect(screen.queryByRole("button", { name: "还原此历史版本" })).toBeNull();
    expect(screen.queryByLabelText("对比基准")).toBeNull();
    await select(2);
    const previous = within(await screen.findByRole("region", { name: "v1 到 v2 的更改" }));
    expect((await previous.findByText("01")).tagName).toBe("DEL");
    expect(previous.queryByRole("textbox")).toBeNull();
    await select(1);
    await screen.findByRole("list", { name: "学号名单" });
    const dialog = await confirm();
    expect(dialog.getByText(/当前未保存的更改将被替换/)).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "取消" }));
    expect(screen.getByRole("button", { name: "还原此历史版本" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "返回编辑" }));
    expect((screen.getByLabelText("编辑学号第 1 项") as HTMLInputElement).value).toBe("draft");
    await open(); await select(1);
    conflict = true; await user.click((await confirm()).getByRole("button", { name: "还原" }));
    await screen.findByText("人群已被修改，请刷新核对后重试");
    expect(screen.queryByRole("button", { name: "还原此历史版本" })).toBeNull();
    conflict = false; await select(1);
    const retry = await confirm();
    expect(retry.getByText(/当前未保存的更改将被替换/)).toBeTruthy();
    await user.click(retry.getByRole("button", { name: "还原" }));
    await screen.findByRole("heading", { name: "初版" });
    expect((screen.getByLabelText("编辑学号第 1 项") as HTMLInputElement).value).toBe("01");
    expect(current.revision).toBe(5);
  });
  it("shows a retained snapshot without highlighting every member when its predecessor has expired", async () => {
    current = { ...current, revision: 14, members: { ...emptyMembers(), student_id: ["01", "02"] } };
    const normalFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith("/versions")) return ok([14, 13].map((revision) => ({ ...current, revision, change: null })));
      if (input.endsWith("/versions/13")) return ok({ ...current, revision: 13, members: { ...emptyMembers(), student_id: ["01"] } });
      return normalFetch(input, init);
    }));
    const user = userEvent.setup(); renderAdmin(`${path}/${id}`);
    await user.click(await screen.findByRole("button", { name: "历史版本" }));
    await user.click(await screen.findByRole("button", { name: /v13.*版本快照/ }));
    const snapshot = within(await screen.findByRole("region", { name: "v13 名单" }));
    expect(snapshot.getByText("上一版本已不在保留范围内", { exact: false })).toBeTruthy();
    expect((await snapshot.findByText("01")).tagName).toBe("LI");
    await user.click(screen.getByRole("button", { name: /v14.*版本快照/ }));
    const next = within(await screen.findByRole("region", { name: "v13 到 v14 的更改" }));
    expect((await next.findByText("01")).tagName).toBe("LI");
    expect(next.getByText("02").tagName).toBe("INS");
  });
  it("shows generic delete protection without fetching consumer references", async () => {
    referenced = true; const user = userEvent.setup(); renderAdmin(path);
    await user.click(await screen.findByRole("button", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    await screen.findByText("无法删除：人群被引用或记录已变化");
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/references"))).toBe(false);
  });
});
