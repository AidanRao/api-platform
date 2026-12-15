import { ApiError } from "../../http/errors";
import { validatePlatformImage } from "../../infrastructure/image-url";
import { AdsRepository } from "./repository";
import type { SsoVerifier } from "../../http/sso-auth";
import { segmentMatcher } from "./match-rules";
import { patchMatchRules, segmentRuleSchema, type SegmentRule } from "./match-rules-schema";
import {
  campaignPatchSchema,
  creativePatchSchema,
  slotPatchSchema,
  placementPatchSchema,
  creativeMaterial,
  slotMaterials,
  type CampaignInput,
  type CreativeInput,
  type SlotInput,
  type PlacementInput,
  type Placement,
} from "./schema";
import type { z } from "zod";

export function requireRecord<T>(value: T | null, label = "广告记录"): T {
  if (value === null) throw new ApiError(`${label}不存在`, 404);
  return value;
}
function checkRevision(value: { revision: number }, revision: number) {
  if (value.revision !== revision)
    throw new ApiError("记录已被修改，请核对最新内容后重试", 409, {
      currentRevision: value.revision,
    });
}
function schedule(value: { startsAt: string | null; endsAt: string | null }) {
  if (value.startsAt && value.endsAt && value.startsAt >= value.endsAt)
    throw new ApiError("结束时间必须晚于开始时间", 400);
}
function validateSlot(slot: Pick<SlotInput, "format" | "maxItems">) {
  if (slot.format !== "carousel" && slot.maxItems !== 1)
    throw new ApiError("非轮播广告位只能返回一条广告", 400);
}
export class AdsService {
  constructor(
    readonly repo: AdsRepository,
    private readonly env: Env,
    private readonly now: () => Date,
  ) {}
  async delivery(appId: string, slotKey: string, request: Request, verify: SsoVerifier) {
    const { slot, candidates } = requireRecord(
      await this.repo.deliveryCandidates(appId, slotKey, this.now().toISOString(), request.headers), "广告位",
    );
    const ordered: { item: Record<string, unknown>; rule?: SegmentRule }[] = [];
    const rules: SegmentRule[] = [];
    let guaranteed = 0;
    for (const { segment, ...item } of candidates) {
      if (segment === null) {
        ordered.push({ item });
        if (++guaranteed === slot.maxItems) break;
      } else {
        const rule = segmentRuleSchema.safeParse(JSON.parse(String(segment)));
        if (!rule.success) continue;
        ordered.push({ item, rule: rule.data });
        rules.push(rule.data);
      }
    }
    const matches = await segmentMatcher(rules, request, appId, this.env, verify);
    const items = ordered.filter(({ rule }) => !rule || matches(rule)).slice(0, slot.maxItems)
      .map(({ item }) => ({
        ...item, showAdLabel: !!item.showAdLabel, content: JSON.parse(String(item.content)),
      }));
    return { appId, slotKey, format: slot.format, items };
  }

  private async changed<T extends { revision: number }>(
    result: T | null,
    read: () => Promise<T | null>,
  ): Promise<T> {
    if (result) return result;
    const latest = requireRecord(await read());
    throw new ApiError("记录已被修改，请核对最新内容后重试", 409, {
      currentRevision: latest.revision,
    });
  }
  async createCampaign(input: CampaignInput) {
    schedule(input);
    return this.repo.createCampaign(input, this.now().toISOString());
  }
  async updateCampaign(id: string, input: z.infer<typeof campaignPatchSchema>) {
    const current = requireRecord(await this.repo.campaign(id));
    checkRevision(current, input.revision);
    const next = { ...current, ...input };
    schedule(next);
    return this.changed(
      await this.repo.updateCampaign(next, this.now().toISOString()),
      () => this.repo.campaign(id),
    );
  }
  private validateCreative(input: CreativeInput) {
    if (input.draft.presentation === "text") {
      if (input.type !== "image")
        throw new ApiError("文字横幅素材必须使用 image 类型", 400);
      if (input.draft.imageUrl)
        throw new ApiError("文字横幅素材不使用图片", 400);
      if (!input.draft.title)
        throw new ApiError("请填写文字横幅文案", 400);
      return;
    }
    if (input.draft.backgroundColor || input.draft.textColor)
      throw new ApiError("只有文字横幅可以配置背景色和文字色", 400);
    if (!input.draft.imageUrl || (input.type === "card" && !input.draft.title))
      throw new ApiError("保存素材需要图片，图文卡片还需要标题", 400);
    validatePlatformImage(this.env, input.draft.imageUrl);
  }
  async createCreative(input: CreativeInput) {
    this.validateCreative(input);
    return this.repo.createCreative(input, this.now().toISOString());
  }
  async updateCreative(id: string, input: z.infer<typeof creativePatchSchema>) {
    const current = requireRecord(await this.repo.creative(id));
    checkRevision(current, input.revision);
    const presentation = current.draft.presentation;
    if (input.draft?.presentation && input.draft.presentation !== presentation)
      throw new ApiError("素材创建后不能更改展示样式", 400);
    const draft = input.draft ?? current.draft;
    const next = { ...current, ...input, draft: presentation ? { ...draft, presentation } : draft };
    this.validateCreative(next);
    return this.changed(
      await this.repo.updateCreative(next, this.now().toISOString()),
      () => this.repo.creative(id),
    );
  }
  async createSlot(appId: string, input: SlotInput) {
    const next = {
      ...input,
      maxItems: input.maxItems ?? (input.format === "carousel" ? 5 : 1),
    };
    validateSlot(next);
    const value = await this.repo.createSlot(
      appId,
      next,
      this.now().toISOString(),
    );
    if (!value) throw new ApiError("广告位标识已存在", 409);
    return value;
  }
  async updateSlot(
    appId: string,
    key: string,
    input: z.infer<typeof slotPatchSchema>,
  ) {
    const current = requireRecord(await this.repo.slot(appId, key));
    checkRevision(current, input.revision);
    const next = {
      ...current,
      ...input,
      maxItems: input.maxItems ?? (
        input.format && input.format !== current.format
          ? (input.format === "carousel" ? 5 : 1)
          : current.maxItems
      ),
    };
    validateSlot(next);
    const updated = await this.repo.updateSlot(next, this.now().toISOString());
    if (updated) return updated;
    const latest = requireRecord(await this.repo.slot(appId, key));
    checkRevision(latest, input.revision);
    throw new ApiError("广告位已有投放，不能修改展示形式", 409);
  }
  private async validatePlacement(appId: string, input: PlacementInput) {
    schedule(input);
    const [activity, adSlot, adCreative] = await Promise.all([
      this.repo.campaign(input.campaignId),
      this.repo.slot(appId, input.slotKey),
      this.repo.creative(input.creativeId),
    ]);
    requireRecord(activity, "活动");
    const slot = requireRecord(adSlot, "广告位");
    const creative = requireRecord(adCreative, "素材");
    const material = creativeMaterial(creative);
    if (!slotMaterials[slot.format].includes(material))
      throw new ApiError("素材类型与广告位不匹配", 400);
    if (input.enabled && creative.publishedVersion === null)
      throw new ApiError("启用投放前请先保存素材", 400);
  }
  async createPlacement(appId: string, input: PlacementInput) {
    await this.validatePlacement(appId, input);
    const value = await this.repo.createPlacement(
      appId,
      input,
      this.now().toISOString(),
    );
    if (!value) {
      await this.requireSegments(input);
      await this.requireAppVersion(appId, input.matchRules.appVersion?.version);
      throw new ApiError("关联记录已变化，请重新检查活动、广告位和素材", 409);
    }
    return value;
  }
  async updatePlacement(
    appId: string,
    id: string,
    input: z.infer<typeof placementPatchSchema>,
  ) {
    const current = requireRecord(await this.repo.placement(appId, id));
    checkRevision(current, input.revision);
    const { matchRules, ...fields } = input;
    const next: Placement = {
      ...current,
      ...fields,
      matchRules: matchRules ? patchMatchRules(current.matchRules, matchRules) : current.matchRules,
    };
    await this.validatePlacement(appId, next);
    const updated = await this.repo.updatePlacement(next, this.now().toISOString());
    const version = next.matchRules.appVersion?.version;
    return this.changed(
      updated,
      async () => {
        const latest = await this.repo.placement(appId, id);
        if (latest?.revision === current.revision) {
          await this.requireSegments(next);
          if (version !== current.matchRules.appVersion?.version) await this.requireAppVersion(appId, version);
        }
        return latest;
      },
    );
  }
  private async requireSegments(input: PlacementInput) {
    const rule = input.matchRules.segment;
    if (rule && !await this.repo.hasSegments(rule.segmentIds))
      throw new ApiError("所选人群不存在，请重新选择", 409);
  }
  private async requireAppVersion(appId: string, version: string | undefined) {
    if (version !== undefined && !(await this.repo.hasAppVersion(appId, version)))
      throw new ApiError("请选择当前 App 版本列表中的版本", 400);
  }
  async deleteCampaign(id: string, revision: number) {
    checkRevision(requireRecord(await this.repo.campaign(id)), revision);
    if (!(await this.repo.deleteCampaign(id, revision)))
      throw new ApiError("无法删除：记录已变化或活动仍有投放", 409);
  }
  async deleteCreative(id: string, revision: number) {
    checkRevision(requireRecord(await this.repo.creative(id)), revision);
    if (!(await this.repo.deleteCreative(id, revision)))
      throw new ApiError("无法删除：素材被引用或记录已变化", 409);
  }
  async deleteSlot(appId: string, key: string, revision: number) {
    checkRevision(requireRecord(await this.repo.slot(appId, key)), revision);
    if (!(await this.repo.deleteSlot(appId, key, revision)))
      throw new ApiError("无法删除：广告位仍有投放或记录已变化", 409);
  }
  async deletePlacement(appId: string, id: string, revision: number) {
    checkRevision(
      requireRecord(await this.repo.placement(appId, id)),
      revision,
    );
    if (!(await this.repo.deletePlacement(appId, id, revision)))
      throw new ApiError("记录已变化，请刷新后重试", 409);
  }
}
