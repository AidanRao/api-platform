import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderAdmin, ok, fail, apps } from "../../test-utils";
import { creativeMaterial, formatSchema, slotMaterials } from "../../../../src/features/ads/schema";
import { patchMatchRules, type MatchRulesPatch } from "../../../../src/features/ads/match-rules-schema";
import type {
  Campaign,
  Creative,
  Placement,
  AdSlot,
} from "../../../../src/features/ads/schema";
const meta = {
  revision: 1,
  createdAt: "2026-10-22T00:00:00.000Z",
  updatedAt: "2026-10-22T00:00:00.000Z",
};
const image =
  "https://example.oss-cn-hangzhou.aliyuncs.com/api-platform/images/00000000-0000-4000-8000-000000000001.png";
let creative: Creative;
let campaign: Campaign;
let placement: Placement;
let slot: AdSlot;
let secondCreative: Creative | null = null;
let creativeListFails = false;
const extraCreative = (): Creative | null => secondCreative;
let conflict = false,
  uploadFails = false,
  placementDeleted = false;
  secondCreative = null;
  creativeListFails = false;
let writes: { url: string; body: Record<string, unknown> }[];
const page = <T,>(items: T[]) => ({
  items,
  page: 1,
  pageSize: 20,
  total: items.length,
});
beforeEach(() => {
  creative = {
    ...meta,
    id: "ADCR-1",
    name: "共享图片",
    type: "image",
    draft: { imageUrl: image, title: "原稿", description: "", buttonText: "" },
    publishedVersion: 1,
    published: {
      creativeId: "ADCR-1",
      version: 1,
      content: {
        imageUrl: image,
        title: "原稿",
        description: "",
        buttonText: "",
      },
      publishedAt: meta.createdAt,
    },
  };
  campaign = {
    ...meta,
    id: "ADCA-1",
    name: "推广活动",
    notes: "",
    enabled: false,
    startsAt: null,
    endsAt: null,
  };
  slot = {
    ...meta,
    appId: "buaa-classhopper",
    slotKey: "home",
    name: "首页",
    format: "banner",
    maxItems: 1,
  };
  placement = {
    ...meta,
    id: "ADPL-1",
    appId: "buaa-classhopper",
    campaignId: campaign.id,
    creativeId: creative.id,
    slotKey: "home",
    targetUrl: null,
    showAdLabel: true,
    priority: 0,
    matchRules: {},
    enabled: false,
    startsAt: null,
    endsAt: null,
  };
  writes = [];
  conflict = false;
  uploadFails = false;
  placementDeleted = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const otherCreative = extraCreative();
      const url = new URL(String(input), "https://local.test"),
        path = url.pathname;
      if (path === "/api/admin/apps") return ok({ items: apps });
      if (path === "/api/admin/media/images")
        return uploadFails ? fail(502, "图片上传失败") : ok({ url: image });
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {};
      if (init?.method && init.method !== "GET")
        writes.push({ url: path, body });
      if (path === "/api/admin/ads/creatives/ADCR-1/versions")
        return ok(page(creative.published ? [creative.published] : []));
      if (
        path.endsWith("/ADCR-1/placements") ||
        path.endsWith("/ADCA-1/placements")
      )
        return ok(page([placement]));
      if (path === "/api/admin/ads/creatives/ADCR-1") {
        if (init?.method === "PATCH") {
          creative = { ...creative, ...body, revision: creative.revision + 1 };
          creative.publishedVersion = (creative.publishedVersion ?? 0) + 1;
          creative.published = { creativeId: creative.id, version: creative.publishedVersion, content: { ...creative.draft }, publishedAt: meta.createdAt };
        }
        return ok(creative);
      }
      if (otherCreative && path === `/api/admin/ads/creatives/${otherCreative.id}`)
        return ok(otherCreative);
      if (path === "/api/admin/ads/campaigns/ADCA-2")
        return ok({ ...campaign, id: "ADCA-2", name: "第二活动" });
      if (path === "/api/admin/ads/campaigns/ADCA-1") {
        if (init?.method === "PATCH") {
          if (conflict) {
            campaign = { ...campaign, revision: 2, name: "服务器名称" };
            conflict = false;
            return fail(409, "记录已被修改");
          }
          campaign = { ...campaign, ...body, revision: campaign.revision + 1 };
        }
        return ok(campaign);
      }
      if (path.endsWith("/slots/home")) {
        if (init?.method === "PATCH") slot = { ...slot, ...body, revision: slot.revision + 1 };
        return ok(slot);
      }
      if (path.endsWith("/placements/ADPL-1")) {
        if (init?.method === "DELETE") {
          placementDeleted = true;
          return ok(null);
        }
        if (init?.method === "PATCH") {
          if (conflict) {
            placement = { ...placement, revision: 2 };
            conflict = false;
            return fail(409, "记录已被修改，请刷新后重试");
          }
          placement = {
            ...placement,
            ...body,
            matchRules: patchMatchRules(placement.matchRules, (body.matchRules ?? {}) as MatchRulesPatch),
            revision: placement.revision + 1,
          };
        }
        return ok(placement);
      }
      if (path.endsWith("/placements") && init?.method === "POST") {
        placement = { ...placement, ...body };
        return ok(placement);
      }
      if (path === "/api/admin/ads/creatives") {
        if (init?.method === "POST") {
          creative = { ...creative, ...body };
          creative.published = { ...creative.published!, content: creative.draft };
          return ok(creative);
        }
        if (creativeListFails) return fail(502, "素材列表加载失败");
        const format = formatSchema.safeParse(url.searchParams.get("slotFormat")).data;
        if (format && otherCreative && creativeMaterial(otherCreative) !== creativeMaterial(creative))
          return ok(page([creative, otherCreative].filter((record) => slotMaterials[format].includes(creativeMaterial(record)))));
        if (otherCreative) return ok({
          items: url.searchParams.get("page") === "2" ? [otherCreative] : [creative],
          page: Number(url.searchParams.get("page") ?? 1), pageSize: 20, total: 21,
        });
        return ok(page([creative]));
      }
      if (path === "/api/admin/ads/campaigns") return ok(page([campaign]));
      if (path.endsWith("/ads/placements/filters")) return ok(placementDeleted ? {
        campaigns: [], creatives: [], slots: [],
      } : {
        campaigns: [{ id: campaign.id, name: campaign.name }],
        creatives: [{ id: creative.id, name: creative.name }],
        slots: [{ slotKey: slot.slotKey, name: slot.name }],
      });
      if (path.endsWith("/ads/slots")) return ok(page([slot]));
      if (path.endsWith("/ads/placements"))
        return ok(page(placementDeleted ? [] : [placement]));
      return fail(404, `Unexpected request ${path}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("advertising administration", () => {
  it("creates and previews a text banner without showing image controls", async () => {
    const user = userEvent.setup();
    renderAdmin("/admin/ads/creatives/new");
    await user.click(await screen.findByRole("radio", { name: "文字横幅" }));
    expect(screen.queryByLabelText("素材图片")).toBeNull();
    expect(screen.queryByLabelText("描述")).toBeNull();
    await user.type(screen.getByLabelText("素材名称"), "满意度调查");
    await user.type(screen.getByLabelText("横幅文案"), "课表体验问卷开放填写");
    await user.type(screen.getByLabelText("按钮文案（可选）"), "参与调查");
    await user.click(screen.getByRole("combobox", { name: "背景颜色" }));
    const amber = await screen.findByRole("option", { name: "琥珀色" });
    expect(amber.querySelector<HTMLElement>('[aria-hidden="true"][style]')?.style.backgroundColor).toBe("rgb(254, 251, 233)");
    await user.click(amber);
    await user.click(screen.getByRole("combobox", { name: "文字颜色" }));
    await user.click(await screen.findByRole("option", { name: "紫色" }));
    expect(screen.getByText("课表体验问卷开放填写")).toBeTruthy();
    expect(screen.getByText("参与调查")).toBeTruthy();
    const preview = screen.getByText("课表体验问卷开放填写").parentElement!;
    expect(preview.style.backgroundColor).toBe("rgb(254, 251, 233)");
    expect(preview.style.color).toBe("rgb(47, 38, 95)");
    await user.click(screen.getByRole("button", { name: "保存素材" }));
    await waitFor(() => expect(writes.at(-1)?.body).toMatchObject({
      name: "满意度调查", type: "image",
      draft: { presentation: "text", imageUrl: null, title: "课表体验问卷开放填写", buttonText: "参与调查", backgroundColor: "0xFFFEFBE9", textColor: "0xFF2F265F" },
    }));
    expect(await screen.findByText("当前发布内容 v1")).toBeTruthy();
    expect(screen.queryByText("尚未上传图片")).toBeNull();
  });

  it("previews text creatives and allows only compatible choices for the selected slot", async () => {
    const user = userEvent.setup();
    slot = { ...slot, slotKey: "web-app-text-banner", name: "Web 顶部文字横幅" };
    const content = { imageUrl: null, presentation: "text" as const, title: "参与问卷", buttonText: "填写", description: "" };
    secondCreative = { ...creative, id: "ADCR-2", name: "文字素材", draft: content,
      published: { ...creative.published!, creativeId: "ADCR-2", content } };
    renderAdmin("/admin/buaa-classhopper/ads/placements/new");
    await user.click(await screen.findByRole("button", { name: "选择广告位" }));
    await user.click(await screen.findByRole("button", { name: /选择广告位：Web 顶部文字横幅/ }));
    await user.click(screen.getByRole("button", { name: "选择素材" }));
    const drawer = await screen.findByRole("dialog", { name: "选择素材" });
    const text = await within(drawer).findByRole("button", { name: /选择素材：文字素材/ });
    expect(within(drawer).getByRole("button", { name: /选择素材：共享图片/ })).toBeTruthy();
    expect(within(drawer).getByText("共 2 条，第 1 页")).toBeTruthy();
    await user.click(text);
    const selected = screen.getByRole("group", { name: "已选素材" });
    expect(within(selected).getByText("参与问卷")).toBeTruthy();
    expect(within(selected).getByText("填写")).toBeTruthy();
    expect(within(selected).queryByText("暂无图片")).toBeNull();
  });

  it("saves and restores the ad label switch for a placement", async () => {
    const user = userEvent.setup();
    const { router } = renderAdmin("/admin/buaa-classhopper/ads/placements/ADPL-1");
    await user.click(await screen.findByRole("tab", { name: "高级设置" }));
    const checkbox = await screen.findByRole("checkbox", { name: "显示「广告」标识" });
    expect(checkbox.getAttribute("data-state")).toBe("checked");
    await user.click(checkbox);
    await user.click(screen.getByRole("button", { name: "保存投放" }));
    await waitFor(() => expect(writes.at(-1)?.body.showAdLabel).toBe(false));
    await waitFor(() => expect((screen.getByRole("button", { name: "保存投放" }) as HTMLButtonElement).disabled).toBe(true));
    await act(() => router.navigate("/admin/buaa-classhopper/ads/placements"));
    await screen.findByRole("heading", { name: "广告投放" });
    await act(() => router.navigate("/admin/buaa-classhopper/ads/placements/ADPL-1"));
    await user.click(await screen.findByRole("tab", { name: "高级设置" }));
    expect((await screen.findByRole("checkbox", { name: "显示「广告」标识" })).getAttribute("data-state")).toBe("unchecked");
    await user.click(screen.getByRole("checkbox", { name: "显示「广告」标识" }));
    await user.click(screen.getByRole("button", { name: "保存投放" }));
    await waitFor(() => expect(writes.at(-1)?.body.showAdLabel).toBe(true));
  });

  it("automatically filters by exact placement ID, resets pagination and keeps filters and URL in sync", async () => {
    const user = userEvent.setup();
    const id = "ADPL-20261024-FE07YD4MC5";
    const { router } = renderAdmin("/admin/buaa-classhopper/ads/placements?page=3&enabled=false&campaignId=ADCA-1&creativeId=ADCR-1&slotKey=home");
    await waitFor(() => expect((screen.getByRole("combobox", { name: "活动" }) as HTMLButtonElement).disabled).toBe(false));
    const requests = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(screen.queryByRole("button", { name: "查询" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "投放 ID" }), { target: { value: `  ${id}  ` } });
    expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toEqual({
      id, enabled: "false", campaignId: "ADCA-1", creativeId: "ADCR-1", slotKey: "home",
    });
    await waitFor(() => expect(requests().some((url) => {
      const query = new URL(url, "https://local.test").searchParams;
      return url.includes("/ads/placements?") && query.get("id") === id && query.get("page") === "1";
    })).toBe(true));
    expect((screen.getByRole("textbox", { name: "投放 ID" }) as HTMLInputElement).value).toBe(id);
    await user.clear(screen.getByRole("textbox", { name: "投放 ID" }));
    expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toEqual({
      enabled: "false", campaignId: "ADCA-1", creativeId: "ADCR-1", slotKey: "home",
    });
    await act(() => router.navigate(`${router.state.location.pathname}?id=${id}`));
    expect((screen.getByRole("textbox", { name: "投放 ID" }) as HTMLInputElement).value).toBe(id);
    expect(requests().filter((url) => url.endsWith("/placements/filters"))).toHaveLength(1);
  });
  it("preloads named placement filters once per App and preserves other filters while resetting pages", async () => {
    const user = userEvent.setup();
    const { router } = renderAdmin("/admin/buaa-classhopper/ads/placements?page=3&enabled=false");
    const filterUrl = "/api/admin/buaa-classhopper/ads/placements/filters";
    await waitFor(() => expect((screen.getByRole("combobox", { name: "活动" }) as HTMLButtonElement).disabled).toBe(false));
    const requests = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(requests().filter((url) => url === filterUrl)).toHaveLength(1);
    expect(requests().some((url) => /^\/api\/admin\/ads\/(campaigns|creatives)\?/.test(url))).toBe(false);
    expect(requests().some((url) => url.startsWith("/api/admin/buaa-classhopper/ads/slots?"))).toBe(false);
    for (const [label, name, key, value] of [
      ["活动", campaign.name, "campaignId", campaign.id],
      ["素材", creative.name, "creativeId", creative.id],
      ["广告位", slot.name, "slotKey", slot.slotKey],
    ]) {
      await user.click(screen.getByRole("combobox", { name: label }));
      await user.click(await screen.findByRole("option", { name }));
      const params = new URLSearchParams(router.state.location.search);
      expect(params.get(key!)).toBe(value);
      expect(params.get("enabled")).toBe("false");
      expect(params.has("page")).toBe(false);
    }
    const combined = new URLSearchParams(router.state.location.search);
    expect(Object.fromEntries(combined)).toEqual({ enabled: "false", campaignId: campaign.id, creativeId: creative.id, slotKey: slot.slotKey });
    await waitFor(() => expect(requests().some((url) => {
      const query = new URL(url, "https://local.test").searchParams;
      return query.get("campaignId") === campaign.id && query.get("creativeId") === creative.id && query.get("slotKey") === slot.slotKey;
    })).toBe(true));
    await user.click(screen.getByRole("combobox", { name: "素材" }));
    await user.click(await screen.findByRole("option", { name: "全部素材" }));
    expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toEqual({ enabled: "false", campaignId: campaign.id, slotKey: slot.slotKey });
    await act(() => router.navigate(`${router.state.location.pathname}${router.state.location.search}&page=2`));
    expect(requests().filter((url) => url === filterUrl)).toHaveLength(1);

    await act(() => router.navigate("/admin/second-app/ads/placements"));
    await waitFor(() => expect(requests()).toContain("/api/admin/second-app/ads/placements/filters"));
    await act(() => router.navigate("/admin/buaa-classhopper/ads/placements?campaignId=ADCA-1"));
    await waitFor(() => expect(requests().filter((url) => url === filterUrl)).toHaveLength(2));
    expect(screen.getByRole("combobox", { name: "活动" }).textContent).toBe(campaign.name);
  });
  it("retries failed filter loading without blocking the placement list", async () => {
    const fetchImpl = vi.mocked(fetch).getMockImplementation()!;
    let unavailable = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith("/placements/filters") && unavailable) return fail(502, "筛选选项加载失败");
      return fetchImpl(input, init);
    });
    const user = userEvent.setup();
    renderAdmin("/admin/buaa-classhopper/ads/placements");
    expect(await screen.findByText("筛选选项加载失败")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "投放操作：ADPL-1" })).toBeTruthy();
    unavailable = false;
    await user.click(screen.getByRole("button", { name: "重新加载筛选" }));
    await waitFor(() => expect((screen.getByRole("combobox", { name: "活动" }) as HTMLButtonElement).disabled).toBe(false));
    await user.click(screen.getByRole("combobox", { name: "活动" }));
    expect(await screen.findByRole("option", { name: campaign.name })).toBeTruthy();
  });
  it("keeps empty App filters clearable and supports a slot named all", async () => {
    slot.slotKey = "all";
    placement.slotKey = "all";
    const user = userEvent.setup();
    const { router, client } = renderAdmin("/admin/buaa-classhopper/ads/placements?slotKey=all");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "广告位" }).textContent).toBe(slot.name));
    await user.click(screen.getByRole("combobox", { name: "广告位" }));
    await user.click(await screen.findByRole("option", { name: "全部广告位" }));
    expect(new URLSearchParams(router.state.location.search).has("slotKey")).toBe(false);
    placementDeleted = true;
    await act(() => client.invalidateQueries({ queryKey: ["ads"] }));
    await user.click(screen.getByRole("combobox", { name: "活动" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["全部活动"]);
  });
  it("keeps editor hierarchy and return links in the top bar across App and platform pages", async () => {
    const user = userEvent.setup();
    const { router } = renderAdmin("/admin/buaa-classhopper/ads/placements/ADPL-1");
    await screen.findByRole("heading", { name: "编辑投放" });
    let navigation = screen.getByRole("navigation", { name: "当前位置" });
    expect(within(navigation).getByText("BUAA ClassHopper")).toBeTruthy();
    expect(within(navigation).getByText("广告投放")).toBeTruthy();
    expect(within(navigation).getByText("编辑投放").getAttribute("aria-current")).toBe("page");
    const back = screen.getByRole("link", { name: "返回列表" });
    expect(back.closest("header")).toBeTruthy();
    await user.click(back);
    expect(await screen.findByRole("heading", { name: "广告投放" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "返回列表" })).toBeNull();
    expect(screen.queryByRole("group", { name: "页面操作" })).toBeNull();
    await act(() => router.navigate("/admin/ads/creatives/new"));
    await screen.findByRole("heading", { name: "新建素材" });
    navigation = screen.getByRole("navigation", { name: "当前位置" });
    expect(within(navigation).getByText("平台广告")).toBeTruthy();
    expect(within(navigation).getByText("共享素材")).toBeTruthy();
    expect(within(navigation).getByText("新建素材")).toBeTruthy();
    expect(screen.getByRole("link", { name: "返回列表" }).getAttribute("href")).toBe("/admin/ads/creatives");
  });
  it("opens shared libraries without an App and keeps shared drafts across pages", async () => {
    const user = userEvent.setup();
    const { router } = renderAdmin("/admin/ads/creatives/ADCR-1");
    const title = await screen.findByLabelText("标题");
    const deleteButton = screen.getByRole("button", { name: "删除" }) as HTMLButtonElement;
    expect(deleteButton.disabled).toBe(false);
    expect(deleteButton.dataset.variant).toBe("destructive");
    await user.clear(title);
    await user.type(title, "未保存的素材");
    await user.click(screen.getByRole("link", { name: "广告活动" }));
    expect(
      await screen.findByRole("heading", { name: "广告活动" }),
    ).toBeTruthy();
    await act(() => router.navigate("/admin/ads/creatives/ADCR-1"));
    expect(
      ((await screen.findByLabelText("标题")) as HTMLInputElement).value,
    ).toBe("未保存的素材");
    expect(writes).toHaveLength(0);
  });
  it("protects unsaved input across platform/App scopes and from background refresh", async () => {
    const user = userEvent.setup();
    const { client, router } = renderAdmin("/admin/ads/campaigns/ADCA-1");
    const input = await screen.findByLabelText("活动名称");
    await user.clear(input);
    await user.type(input, "我的编辑");
    await act(async () => {
      client.setQueryData(
        ["ads", "platform", "campaigns", "detail", "ADCA-1"],
        { ...campaign, name: "后台更新" },
      );
    });
    expect((screen.getByLabelText("活动名称") as HTMLInputElement).value).toBe(
      "我的编辑",
    );
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await act(() => router.navigate("/admin/buaa-classhopper/ads/placements"));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(router.state.location.pathname).toBe("/admin/ads/campaigns/ADCA-1");
    await act(() => router.navigate("/admin/buaa-classhopper/ads/placements"));
    await user.click(screen.getByRole("button", { name: "放弃更改并离开" }));
    expect(
      await screen.findByRole("heading", { name: "广告投放" }),
    ).toBeTruthy();
  });
  it("publishes with a single save and exposes read-only version content", async () => {
    const user = userEvent.setup();
    renderAdmin("/admin/ads/creatives/ADCR-1");
    const title = await screen.findByLabelText("标题");
    await user.clear(title);
    await user.type(title, "新标题");
    expect(screen.queryByRole("button", { name: "发布素材" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "保存素材" }));
    await screen.findByText("素材已保存并发布");
    expect(creative.published!.content.title).toBe("新标题");
    expect(creative.draft.title).toBe("新标题");
    expect(await screen.findByText(/^v2，/)).toBeTruthy();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.url).toBe("/api/admin/ads/creatives/ADCR-1");
    expect(writes[0]!.body).not.toHaveProperty("type");
  });
  it("lets an unchanged legacy creative publish through save", async () => {
    const user = userEvent.setup();
    creative.publishedVersion = null;
    creative.published = null;
    renderAdmin("/admin/ads/creatives/ADCR-1");
    const save = await screen.findByRole("button", { name: "保存素材" });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    await user.click(save);
    await screen.findByText("素材已保存并发布");
    expect(creative.publishedVersion).toBe(1);
    expect(creative.published!.content).toEqual(creative.draft);
  });
  it("retains upload failures and retries without losing existing content", async () => {
    const user = userEvent.setup();
    renderAdmin("/admin/ads/creatives/ADCR-1");
    const upload = await screen.findByLabelText("素材图片");
    uploadFails = true;
    await user.upload(
      upload,
      new File(["png"], "ad.png", { type: "image/png" }),
    );
    expect(await screen.findByText("图片上传失败")).toBeTruthy();
    expect((screen.getByLabelText("标题") as HTMLInputElement).value).toBe(
      "原稿",
    );
    uploadFails = false;
    await user.upload(
      upload,
      new File(["png"], "ad.png", { type: "image/png" }),
    );
    expect(await screen.findByText("图片已上传，请保存素材")).toBeTruthy();
  });
  it("keeps input on 409 and only adopts a new revision after explicit review", async () => {
    const user = userEvent.setup();
    renderAdmin("/admin/ads/campaigns/ADCA-1");
    const input = await screen.findByLabelText("活动名称");
    await user.clear(input);
    await user.type(input, "我的名称");
    conflict = true;
    await user.click(screen.getByRole("button", { name: "保存活动" }));
    expect(await screen.findByText("版本冲突，编辑内容已保留")).toBeTruthy();
    expect((screen.getByLabelText("活动名称") as HTMLInputElement).value).toBe(
      "我的名称",
    );
    await user.click(
      await screen.findByRole("button", { name: "保留编辑，采用最新版本号" }),
    );
    await user.click(screen.getByRole("button", { name: "保存活动" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toMatchObject({ revision: 2, name: "我的名称" });
  });
  it("prefills campaign, saves a single deep-link URL and clears it to null", async () => {
    const user = userEvent.setup();
    renderAdmin("/admin/buaa-classhopper/ads/placements/new?campaignId=ADCA-1");
    expect(await within(await screen.findByRole("group", { name: "已选活动" })).findByText("推广活动")).toBeTruthy();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["基本信息", "高级设置", "投放数据"]);
    expect(screen.queryByLabelText("优先级")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "显示「广告」标识" })).toBeNull();
    await user.click(screen.getByRole("tab", { name: "高级设置" }));
    const strategy = screen.getByRole("region", { name: "策略" });
    expect((within(strategy).getByLabelText("优先级") as HTMLInputElement).value).toBe("0");
    const operator = within(strategy).getByLabelText("版本匹配") as HTMLSelectElement;
    expect(operator.selectedOptions[0]?.text).toBe("不限版本");
    expect(screen.getByLabelText("开始时间（上海时间，可选）")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "基本信息" }));
    await user.click(screen.getByRole("button", { name: "选择广告位" }));
    let picker = await screen.findByRole("dialog", { name: "选择广告位" });
    await user.click(await within(picker).findByRole("button", { name: /选择广告位：首页/ }));
    await user.click(screen.getByRole("button", { name: "选择素材" }));
    picker = await screen.findByRole("dialog", { name: "选择素材" });
    await user.click(await within(picker).findByRole("button", { name: /选择素材：共享图片/ }));
    expect(within(screen.getByRole("group", { name: "已选素材" })).getByRole("img", { name: "共享图片预览" }).getAttribute("src")).toBe(image);
    await user.type(
      screen.getByLabelText("点击地址（可选）"),
      "buaa-classhopper://annoucement/ANNC-1",
    );
    await user.click(screen.getByRole("button", { name: "保存投放" }));
    await screen.findByRole("heading", { name: "编辑投放" });
    expect(writes[0]!.body).toMatchObject({
      targetUrl: "buaa-classhopper://annoucement/ANNC-1",
      campaignId: "ADCA-1",
      startsAt: null,
      endsAt: null,
    });
    expect(writes[0]!.body).not.toHaveProperty("action");
    expect(
      screen.queryByRole("link", { name: /buaa-classhopper:\/\// }),
    ).toBeNull();
    fireEvent.change(screen.getByLabelText("点击地址（可选）"), {
      target: { value: "" },
    });
    await user.click(screen.getByRole("button", { name: "保存投放" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body.targetUrl).toBeNull();
  });
  it("hides campaign and slot status in placement summaries and pickers", async () => {
    const user = userEvent.setup();
    renderAdmin("/admin/buaa-classhopper/ads/placements/ADPL-1");
    for (const label of ["活动", "广告位"]) {
      const summary = await screen.findByRole("group", { name: `已选${label}` });
      await within(summary).findByText(label === "活动" ? "推广活动" : "首页");
      expect(within(summary).queryByText(/^(启用|停用)$/)).toBeNull();
      await user.click(screen.getByRole("button", { name: `更换${label}` }));
      const drawer = await screen.findByRole("dialog", { name: `选择${label}` });
      await within(drawer).findByRole("button", { name: new RegExp(`选择${label}：`) });
      expect(within(drawer).queryByText(/^(启用|停用)$/)).toBeNull();
      await user.click(within(drawer).getByRole("button", { name: `关闭${label}选择` }));
    }
  });
  it("removes slot status from list and edit form and omits it on save", async () => {
    const user = userEvent.setup();
    const { router } = renderAdmin("/admin/buaa-classhopper/ads/slots?enabled=false");
    await screen.findByRole("link", { name: "首页" });
    expect(screen.queryByRole("columnheader", { name: "状态" })).toBeNull();
    expect(screen.queryByText("全部状态")).toBeNull();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("enabled="))).toBe(false);
    await act(() => router.navigate("/admin/buaa-classhopper/ads/slots/home"));
    const name = await screen.findByLabelText("广告位名称");
    expect(screen.queryByRole("switch", { name: "启用" })).toBeNull();
    await user.clear(name);
    await user.type(name, "新名称");
    await user.click(screen.getByRole("button", { name: "保存广告位" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body).not.toHaveProperty("enabled");
  });
  it("allows unused slot format changes and saves the selected format and limit", async () => {
    placementDeleted = true;
    const user = userEvent.setup();
    renderAdmin("/admin/buaa-classhopper/ads/slots/home");
    const carousel = await screen.findByRole("radio", { name: "轮播" });
    await waitFor(() => expect(carousel.closest("fieldset")?.disabled).toBe(false));
    await user.click(carousel);
    const limit = screen.getByRole("spinbutton", { name: "最多返回条数" });
    expect((limit as HTMLInputElement).value).toBe("5");
    fireEvent.change(limit, { target: { value: "3" } });
    await user.click(screen.getByRole("button", { name: "保存广告位" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body).toMatchObject({ format: "carousel", maxItems: 3, revision: 1 });
    expect(writes[0]!.body).not.toHaveProperty("slotKey");
    await waitFor(() => expect((screen.getByRole("button", { name: "保存广告位" }) as HTMLButtonElement).disabled).toBe(true));
    await user.click(screen.getByRole("radio", { name: "横幅" }));
    expect(screen.queryByRole("spinbutton", { name: "最多返回条数" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "保存广告位" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toMatchObject({ format: "banner", maxItems: 1, revision: 2 });
  });
  it("keeps the format locked when even a paused placement is linked", async () => {
    renderAdmin("/admin/buaa-classhopper/ads/slots/home");
    await screen.findByRole("radio", { name: "轮播" });
    expect((screen.getByRole("group", { name: "展示形式" }) as HTMLFieldSetElement).disabled).toBe(true);
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("slotKey=home&pageSize=1"))).toBe(true));
    expect((screen.getByRole("group", { name: "展示形式" }) as HTMLFieldSetElement).disabled).toBe(true);
  });
  it("keeps the format locked when reference checks fail and allows retry", async () => {
    placementDeleted = true;
    const originalFetch = fetch;
    let failCheck = true;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      failCheck && String(input).includes("slotKey=home&pageSize=1")
        ? Promise.resolve(fail(502, "关联投放查询失败")) : originalFetch(input, init)));
    const user = userEvent.setup();
    renderAdmin("/admin/buaa-classhopper/ads/slots/home");
    await screen.findByText("关联投放查询失败");
    expect((screen.getByRole("group", { name: "展示形式" }) as HTMLFieldSetElement).disabled).toBe(true);
    failCheck = false;
    await user.click(screen.getByRole("button", { name: "重新检查关联投放" }));
    await waitFor(() => expect((screen.getByRole("group", { name: "展示形式" }) as HTMLFieldSetElement).disabled).toBe(false));
  });
  it("loads selected details without opening a library and previews the published creative", async () => {
    creative.draft = { ...creative.draft, title: "未发布的新标题", imageUrl: `${image}?draft` };
    renderAdmin("/admin/buaa-classhopper/ads/placements/ADPL-1");
    const summary = await screen.findByRole("group", { name: "已选素材" });
    expect(await within(summary).findByText("原稿")).toBeTruthy();
    expect(within(summary).getByText("有未发布更改")).toBeTruthy();
    expect(within(summary).queryByText("未发布的新标题")).toBeNull();
    expect(within(summary).getByRole("img").getAttribute("src")).toBe(image);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/ads/creatives?"))).toBe(false);
    expect(writes).toHaveLength(0);
  });
  it("selects a creative from a later page and retains its full summary after the drawer closes", async () => {
    const user = userEvent.setup();
    secondCreative = { ...creative, id: "ADCR-2", name: "第二页素材", publishedVersion: null, published: null };
    renderAdmin("/admin/buaa-classhopper/ads/placements/new");
    await user.click(await screen.findByRole("button", { name: "选择素材" }));
    const drawer = await screen.findByRole("dialog", { name: "选择素材" });
    await within(drawer).findByText("共享图片");
    await user.click(within(drawer).getByRole("button", { name: "下一页" }));
    await user.click(await within(drawer).findByRole("button", { name: /选择素材：第二页素材/ }));
    const summary = screen.getByRole("group", { name: "已选素材" });
    expect(within(summary).getByText("第二页素材")).toBeTruthy();
    expect(within(summary).getByText("未发布")).toBeTruthy();
    expect(within(summary).getByRole("img").getAttribute("src")).toBe(image);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(writes).toHaveLength(0);
  });
  it("keeps the selected creative when the drawer fails, retries, or is dismissed", async () => {
    const user = userEvent.setup();
    renderAdmin("/admin/buaa-classhopper/ads/placements/ADPL-1");
    await screen.findByText("共享图片");
    creativeListFails = true;
    await user.click(screen.getByRole("button", { name: "更换素材" }));
    const drawer = await screen.findByRole("dialog", { name: "选择素材" });
    expect(await within(drawer).findByText("素材列表加载失败")).toBeTruthy();
    creativeListFails = false;
    await user.click(within(drawer).getByRole("button", { name: "重试加载素材" }));
    const selected = await within(drawer).findByRole("button", { name: /选择素材：共享图片/ });
    expect(selected.getAttribute("aria-pressed")).toBe("true");
    await user.click(within(drawer).getByRole("button", { name: "关闭素材选择" }));
    expect(within(screen.getByRole("group", { name: "已选素材" })).getByText("共享图片")).toBeTruthy();
    expect(writes).toHaveLength(0);
  });
  it("validates required relations before saving an empty placement", async () => {
    const user = userEvent.setup();
    renderAdmin("/admin/buaa-classhopper/ads/placements/new");
    await user.click(await screen.findByRole("button", { name: "保存投放" }));
    expect(await screen.findByText("请选择活动、广告位和素材")).toBeTruthy();
    expect(writes).toHaveLength(0);
  });
  it("keeps existing dates and saves advanced edits from either tab", async () => {
    const user = userEvent.setup();
    placement.startsAt = "2026-10-23T00:00:00.000Z";
    placement.endsAt = "2026-10-24T00:00:00.000Z";
    renderAdmin("/admin/buaa-classhopper/ads/placements/ADPL-1");
    const advanced = await screen.findByRole("tab", { name: "高级设置" });
    expect(screen.queryByLabelText("开始时间（上海时间，可选）")).toBeNull();
    await user.click(advanced);
    fireEvent.change(screen.getByLabelText("优先级"), { target: { value: "5" } });
    await user.click(screen.getByRole("button", { name: "保存投放" }));
    await screen.findByText("已保存");
    expect(writes[0]!.body).toMatchObject({
      startsAt: "2026-10-23T00:00:00.000Z",
      endsAt: "2026-10-24T00:00:00.000Z",
      priority: 5,
    });
    fireEvent.change(screen.getByLabelText("开始时间（上海时间，可选）"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("结束时间（上海时间，可选）"), { target: { value: "" } });
    await user.click(screen.getByRole("tab", { name: "基本信息" }));
    await user.click(screen.getByRole("button", { name: "保存投放" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toMatchObject({ startsAt: null, endsAt: null });
  });
  function mockSegmentOptions() {
    const options = ["内测用户", "测试组"].map((name, i) => ({
      ...meta, name, id: `SEGM-20261215-ABCDEFGHI${i}`, counts: { student_id: 0, student_name: 0, sso_id: 1 },
    }));
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      String(input).includes("/api/admin/segments?") ? ok(page(options)) : original(input, init));
    return options;
  }
  it("creates a targeted placement and shows the stored selection after navigation", async () => {
    const user = userEvent.setup();
    const options = mockSegmentOptions();
    renderAdmin("/admin/buaa-classhopper/ads/placements/new?campaignId=ADCA-1");
    await user.click(await screen.findByRole("button", { name: "选择广告位" }));
    await user.click(await screen.findByRole("button", { name: /选择广告位：首页/ }));
    await user.click(screen.getByRole("button", { name: "选择素材" }));
    await user.click(await screen.findByRole("button", { name: /选择素材：共享图片/ }));
    await user.click(screen.getByRole("tab", { name: "高级设置" }));
    expect((screen.getByLabelText("人群匹配") as HTMLSelectElement).value).toBe("");
    await user.selectOptions(screen.getByLabelText("人群匹配"), "in");
    await user.click(screen.getByRole("button", { name: "添加人群" }));
    const picker = within(await screen.findByRole("dialog", { name: "选择人群" }));
    await user.click(await picker.findByText("内测用户"));
    await user.click(picker.getByRole("button", { name: "完成" }));
    await user.click(screen.getByRole("button", { name: "保存投放" }));
    await screen.findByRole("heading", { name: "编辑投放" });
    expect(writes[0]?.body.matchRules).toEqual({ segment: { operator: "in", segmentIds: [options[0]!.id] } });
    await user.click(screen.getByRole("tab", { name: "高级设置" }));
    expect((screen.getByLabelText("人群匹配") as HTMLSelectElement).value).toBe("in");
    expect(await screen.findByText("内测用户")).toBeTruthy();
  });
  it("validates, combines and clears segment rules without patching the saved version", async () => {
    const user = userEvent.setup();
    const appVersion = { operator: ">=" as const, version: "2.10.0" };
    placement.matchRules = { appVersion };
    const options = mockSegmentOptions();
    renderAdmin("/admin/buaa-classhopper/ads/placements/ADPL-1");
    await user.click(await screen.findByRole("tab", { name: "高级设置" }));
    await user.selectOptions(screen.getByLabelText("人群匹配"), "in");
    const save = () => user.click(screen.getByRole("button", { name: "保存投放" }));
    await save();
    expect(await screen.findByText("请至少选择一个人群")).toBeTruthy();
    expect(writes).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "添加人群" }));
    const picker = within(await screen.findByRole("dialog", { name: "选择人群" }));
    for (const option of options) await user.click(await picker.findByText(option.name));
    await user.click(picker.getByRole("button", { name: "完成" }));
    await user.selectOptions(screen.getByLabelText("人群匹配"), "notIn");
    await save();
    const segment = { operator: "notIn", segmentIds: options.map(s => s.id) };
    await waitFor(() => expect(placement.matchRules).toEqual({ appVersion, segment }));
    expect(writes[0]?.body.matchRules).toEqual({ segment });
    expect(await screen.findByText("内测用户")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("人群匹配"), "");
    await save();
    await waitFor(() => expect(placement.matchRules).toEqual({ appVersion }));
    expect(writes[1]?.body.matchRules).toEqual({ segment: null });
  });
  it("selects a version from a paginated list and only patches the edited rule", async () => {
    const user = userEvent.setup();
    placement.matchRules = { futureRule: { region: "CN" } };
    const fetchImpl = vi.mocked(fetch).getMockImplementation()!;
    const versionPages: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), "https://local.test");
      if (url.pathname === "/api/admin/buaa-classhopper/versions") {
        const pageNumber = url.searchParams.get("page")!;
        versionPages.push(pageNumber);
        const first = pageNumber === "1";
        return ok({
          items: [{ ...meta, version: first ? "3.0.0" : "2.10.0", versionCode: first ? 30000 : 21000,
            releaseType: first ? "full" : "gray", releaseNotes: "", packageInfo: null, segmentIds: [] }],
          page: Number(pageNumber), pageSize: 20, total: 21,
        });
      }
      return fetchImpl(input, init);
    });
    renderAdmin("/admin/buaa-classhopper/ads/placements/ADPL-1");
    await user.click(await screen.findByRole("tab", { name: "高级设置" }));
    await user.selectOptions(screen.getByLabelText("版本匹配"), ">=");
    await user.click(screen.getByRole("button", { name: "保存投放" }));
    expect(await screen.findByText("请选择版本匹配的目标版本")).toBeTruthy();
    expect(writes).toHaveLength(0);
    expect(versionPages).toEqual([]);
    await user.click(screen.getByRole("button", { name: "选择版本" }));
    const picker = within(await screen.findByRole("dialog", { name: "选择版本" }));
    await picker.findByRole("button", { name: "3.0.0 全量" });
    await user.click(picker.getByRole("button", { name: "下一页" }));
    await user.click(await picker.findByRole("button", { name: "2.10.0 灰度" }));
    expect(versionPages).toEqual(["1", "2"]);
    await user.click(screen.getByRole("tab", { name: "基本信息" }));
    await user.click(screen.getByRole("button", { name: "保存投放" }));
    await waitFor(() => expect(placement.matchRules.appVersion?.version).toBe("2.10.0"));
    expect(writes[0]?.body.matchRules).toEqual({ appVersion: { operator: ">=", version: "2.10.0" } });
    await user.click(await screen.findByRole("tab", { name: "高级设置" }));
    expect(screen.getByRole("button", { name: "版本 2.10.0" })).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("版本匹配"), "");
    await user.click(screen.getByRole("button", { name: "保存投放" }));
    await waitFor(() => expect(placement.matchRules).toEqual({ futureRule: { region: "CN" } }));
    expect(writes[1]?.body.matchRules).toEqual({ appVersion: null });
  });
  it("shows slot names and published covers and deduplicates shared lookups", async () => {
    campaign.enabled = true;
    campaign.startsAt = "2020-01-01T00:00:00.000Z";
    campaign.endsAt = "2090-01-01T00:00:00.000Z";
    placement.enabled = true;
    placement.startsAt = "2021-01-01T00:00:00.000Z";
    placement.endsAt = "2091-01-01T00:00:00.000Z";
    creative.draft = { ...creative.draft, imageUrl: `${image}?unsaved` };
    const fetchImpl = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).startsWith("/api/admin/buaa-classhopper/ads/placements?"))
        return ok(page([placement, { ...placement, id: "ADPL-2" }]));
      return fetchImpl(input, init);
    });
    renderAdmin("/admin/buaa-classhopper/ads/placements");
    await waitFor(() => expect(screen.getAllByRole("img", { name: "共享图片封面" })).toHaveLength(2));
    expect(screen.getAllByText("进行中")).toHaveLength(2);
    for (const cover of screen.getAllByRole("img", { name: "共享图片封面" })) {
      expect(cover.getAttribute("src")).toBe(image);
      const row = cover.closest("tr")!;
      expect(within(row).getByText("首页")).toBeTruthy();
      expect(within(row).getByText("共享图片")).toBeTruthy();
      expect(within(row).queryByText("home")).toBeNull();
      expect(row.textContent).not.toMatch(/ADPL-/);
    }
    for (const path of ["/api/admin/ads/creatives/ADCR-1", "/api/admin/ads/campaigns/ADCA-1", "/api/admin/buaa-classhopper/ads/slots/home"]) {
      expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === path)).toHaveLength(1);
    }
    const user = userEvent.setup();
    await user.hover(screen.getAllByText("进行中")[0]!);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toContain("进行时间（上海时间）");
    expect(tooltip.textContent).toContain("2021/1/1 08:00:00");
    expect(tooltip.textContent).toContain("2090/1/1 08:00:00");
    await user.unhover(screen.getAllByText("进行中")[0]!);
    fireEvent.error(screen.getAllByRole("img", { name: "共享图片封面" })[0]!);
    expect(screen.getByText("暂无封面")).toBeTruthy();
  });
  it("keeps placement actions available when related information fails to load", async () => {
    campaign.enabled = true;
    placement.enabled = true;
    const fetchImpl = vi.mocked(fetch).getMockImplementation()!;
    let unavailable = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input) === "/api/admin/ads/campaigns/ADCA-1" && unavailable) return fail(502, "活动加载失败");
      return fetchImpl(input, init);
    });
    const user = userEvent.setup();
    renderAdmin("/admin/buaa-classhopper/ads/placements");
    expect(await screen.findByText("状态暂不可用")).toBeTruthy();
    expect(screen.queryByText("进行中")).toBeNull();
    expect((screen.getByRole("button", { name: "投放操作：ADPL-1" }) as HTMLButtonElement).disabled).toBe(false);
    unavailable = false;
    await user.click(screen.getByRole("button", { name: "关联信息加载失败，重试" }));
    expect(await screen.findByText("进行中")).toBeTruthy();
  });
  it("toggles placements from the rightmost action menu using the latest revision", async () => {
    const user = userEvent.setup();
    const { router } = renderAdmin("/admin/buaa-classhopper/ads/placements");
    const trigger = await screen.findByRole("button", { name: "投放操作：ADPL-1" });
    expect(screen.getAllByRole("columnheader").at(-1)!.textContent).toBe("操作");
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "启用" }));
    await screen.findByText("投放已启用");
    await waitFor(() => expect((trigger as HTMLButtonElement).disabled).toBe(false));
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "停用" }));
    await screen.findByText("投放已停用");
    expect(writes.map((w) => w.body)).toEqual([
      { revision: 1, enabled: true },
      { revision: 2, enabled: false },
    ]);
    expect(router.state.location.pathname).toBe("/admin/buaa-classhopper/ads/placements");
  });
  it("refreshes a conflicting placement without automatically retrying the action", async () => {
    const user = userEvent.setup();
    renderAdmin("/admin/buaa-classhopper/ads/placements");
    const trigger = await screen.findByRole("button", { name: "投放操作：ADPL-1" });
    conflict = true;
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "启用" }));
    await screen.findByText("记录已被修改，请刷新后重试");
    await waitFor(() => expect((trigger as HTMLButtonElement).disabled).toBe(false));
    expect(writes).toHaveLength(1);
    expect(placement.enabled).toBe(false);
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "启用" }));
    await screen.findByText("投放已启用");
    expect(writes[1]!.body).toEqual({ revision: 2, enabled: true });
  });
  it("requires confirmation to delete even an enabled placement and refreshes the empty list", async () => {
    const user = userEvent.setup();
    placement.enabled = true;
    renderAdmin("/admin/buaa-classhopper/ads/placements");
    const trigger = await screen.findByRole("button", { name: "投放操作：ADPL-1" });
    await user.click(trigger);
    expect(screen.getByRole("menuitem", { name: "删除" }).className).toContain("text-destructive");
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(writes).toHaveLength(0);
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    await screen.findByText("投放已删除");
    const empty = await screen.findByText("暂无记录");
    expect(empty.getAttribute("colspan")).toBe("5");
    expect(writes[0]).toMatchObject({
      url: "/api/admin/buaa-classhopper/ads/placements/ADPL-1",
      body: { revision: 1 },
    });
  });
  it("isolates new placement drafts by the campaign entry link", async () => {
    const { router } = renderAdmin(
      "/admin/buaa-classhopper/ads/placements/new?campaignId=ADCA-1",
    );
    await screen.findByRole("group", { name: "已选活动" });
    fireEvent.change(screen.getByLabelText("点击地址（可选）"), {
      target: { value: "myapp://first" },
    });
    await act(() =>
      router.navigate(
        "/admin/buaa-classhopper/ads/placements/new?campaignId=ADCA-2",
      ),
    );
    expect(await within(await screen.findByRole("group", { name: "已选活动" })).findByText("第二活动")).toBeTruthy();
    expect(
      (screen.getByLabelText("点击地址（可选）") as HTMLInputElement).value,
    ).toBe("");
    await act(() =>
      router.navigate(
        "/admin/buaa-classhopper/ads/placements/new?campaignId=ADCA-1",
      ),
    );
    expect(
      (screen.getByLabelText("点击地址（可选）") as HTMLInputElement).value,
    ).toBe("myapp://first");
  });
  it("opens slot management from the placement page and highlights placements on the slot page", async () => {
    const user = userEvent.setup();
    const { router } = renderAdmin("/admin/buaa-classhopper/ads/placements");
    const entry = await screen.findByRole("link", { name: "广告位管理" });
    const create = screen.getByRole("link", { name: "新建投放" });
    expect(entry.closest("[data-sidebar]")).toBeNull();
    expect(entry.nextElementSibling).toBe(create);
    await user.click(entry);
    expect(await screen.findByRole("heading", { name: "广告位管理" })).toBeTruthy();
    expect(router.state.location.pathname).toBe("/admin/buaa-classhopper/ads/slots");
    expect(screen.queryByRole("link", { name: "广告位管理" })).toBeNull();
    expect(screen.getByRole("link", { name: "广告投放" }).getAttribute("data-active")).toBe("true");
    await user.click(screen.getByRole("link", { name: "返回广告投放" }));
    expect(await screen.findByRole("heading", { name: "广告投放" })).toBeTruthy();
  });
  it("retains the ads section while switching Apps and supports slot deep links", async () => {
    const user = userEvent.setup();
    const { router } = renderAdmin("/admin/buaa-classhopper/ads/slots/home");
    expect(
      await screen.findByRole("heading", { name: "编辑广告位" }),
    ).toBeTruthy();
    expect(
      (screen.getByLabelText("广告位标识") as HTMLInputElement).disabled,
    ).toBe(true);
    await user.click(screen.getByRole("combobox", { name: "选择应用" }));
    await user.click(screen.getByRole("option", { name: "Second App" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/admin/second-app/ads/slots",
      ),
    );
  });
});
