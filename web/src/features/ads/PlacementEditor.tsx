import { EditorActions } from "@/components/ui/editor-actions";
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Tabs } from "radix-ui";
import { useParams, useSearchParams } from "react-router";
import {
  placementSchema,
  slotSchema,
  creativeMaterial,
  slotMaterials,
  type Creative,
  type Placement,
  type PlacementInput,
} from "../../../../src/features/ads/schema";
import type { AppVersionRule, MatchRulesPatch, SegmentRule } from "../../../../src/features/ads/match-rules-schema";
import { platformClient } from "../../platform/api";
import { useApplication } from "../../platform/AppContext";
import { ErrorNotice, Loading } from "../../platform/feedback";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { CampaignPicker, SlotPicker, CreativePicker } from "./PlacementRecordPicker";
import { PlacementField } from "./PlacementField";
import { PlacementMetricsPanel } from "./PlacementMetricsPanel";
import { PlacementSegmentRule } from "./PlacementSegmentRule";
import { PlacementVersionRule } from "./PlacementVersionRule";
import { usePlacementMetrics } from "./usePlacementMetrics";
import "../../platform/resource-theme.css";
import {
  adBase,
  adKey,
  useAdForm,
  Enabled,
  Schedule,
  EditorHeader,
  DeleteButton,
} from "./shared";
type PlacementDraft = Omit<PlacementInput, "matchRules"> & {
  matchRules?: MatchRulesPatch;
};

const empty: PlacementDraft = {
  campaignId: "",
  creativeId: "",
  slotKey: "",
  targetUrl: null,
  showAdLabel: true,
  priority: 0,
  enabled: false,
  startsAt: null,
  endsAt: null,
};
const fields = (v: Placement): PlacementDraft => ({
  campaignId: v.campaignId,
  creativeId: v.creativeId,
  slotKey: v.slotKey,
  targetUrl: v.targetUrl,
  showAdLabel: v.showAdLabel,
  priority: v.priority,
  enabled: v.enabled,
  startsAt: v.startsAt,
  endsAt: v.endsAt,
});
export default function PlacementEditor() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const campaignId = params.get("campaignId") ?? "";
  const app = useApplication();
  const query = useQuery({
    queryKey: adKey(app.id, "placements", "detail", id),
    queryFn: () =>
      platformClient(
        `${adBase(app.id, "placements")}/${encodeURIComponent(id!)}`,
        placementSchema,
      ),
    enabled: !!id,
  });
  if (id && query.isPending) return <Loading />;
  if (id && query.isError)
    return (
      <>
        <ErrorNotice error={query.error} />
        <Button onClick={() => void query.refetch()}>重新加载</Button>
      </>
    );
  return (
    <Editor
      key={`${app.id}/${id ?? `new:${campaignId}`}`}
      id={id ?? "new"}
      initial={query.data ?? null}
    />
  );
}
function Editor({ id, initial }: { id: string; initial: Placement | null }) {
  const [tab, setTab] = useState("basic");
  const [validationError, setValidationError] = useState<Error | null>(null);
  const app = useApplication();
  const [params] = useSearchParams();
  const form = useAdForm({
    scope: app.id,
    resource: "placements",
    id,
    draftKey: id === "new" ? `new:${params.get("campaignId") ?? ""}` : id,
    initial,
    empty: { ...empty, campaignId: params.get("campaignId") ?? "" },
    fields,
    schema: placementSchema,
    identifier: (v) => v.id,
  });
  const metrics = usePlacementMetrics(app.id, form.saved?.id ?? null);
  const client = useQueryClient();
  const slotKey = form.draft.slotKey;
  const slot = useQuery({
    queryKey: adKey(app.id, "slots", "detail", slotKey),
    queryFn: ({ signal }) => platformClient(`${adBase(app.id, "slots")}/${encodeURIComponent(slotKey)}`, slotSchema, { signal }),
    enabled: !!slotKey,
  });
  const savedVersion = form.saved?.matchRules.appVersion ?? null;
  const versionChange = form.draft.matchRules?.appVersion;
  const appVersion = versionChange === undefined ? savedVersion : versionChange;
  function editVersion(value: AppVersionRule | null) {
    setValidationError(null);
    const unchanged = value?.version === savedVersion?.version && value?.operator === savedVersion?.operator;
    const matchRules = { ...form.draft.matchRules };
    if (unchanged) delete matchRules.appVersion;
    else matchRules.appVersion = value;
    form.edit({ matchRules: Object.keys(matchRules).length ? matchRules : undefined });
  }
  const savedSegment = form.saved?.matchRules.segment ?? null;
  const segmentChange = form.draft.matchRules?.segment;
  const segment = segmentChange === undefined ? savedSegment : segmentChange;
  function editSegment(value: SegmentRule | null) {
    setValidationError(null);
    const matchRules = { ...form.draft.matchRules };
    if (value?.operator === savedSegment?.operator && value?.segmentIds.join() === savedSegment?.segmentIds.join())
      delete matchRules.segment;
    else matchRules.segment = value;
    form.edit({ matchRules: Object.keys(matchRules).length ? matchRules : undefined });
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { matchRules, ...draft } = form.draft;
    if (!draft.campaignId || !draft.slotKey || !draft.creativeId) {
      setTab("basic");
      setValidationError(new Error("请选择活动、广告位和素材"));
      return;
    }
    if (appVersion?.version === "") {
      setTab("advanced");
      setValidationError(new Error("请选择版本匹配的目标版本"));
      return;
    }
    if (segment && !segment.segmentIds.length) {
      setTab("advanced");
      setValidationError(new Error("请至少选择一个人群"));
      return;
    }
    if (!placementSchema.shape.priority.safeParse(draft.priority).success) {
      setTab("advanced");
      setValidationError(new Error("优先级须为 -1000000 到 1000000 之间的整数"));
      return;
    }
    setValidationError(null);
    form.save({
      ...draft,
      ...(form.saved ? { revision: form.saved.revision } : {}),
      ...(matchRules ? { matchRules } : {}),
    });
  }
  const actions = (
    <EditorActions className="pl-28 sm:pl-36 md:pl-40">
      <Button disabled={form.busy || form.conflict || (!!form.saved && !form.changed)}>
        保存投放
      </Button>
      {tab === "basic" && form.saved && (
        <DeleteButton disabled={form.busy || form.conflict} onDelete={form.deleteRecord} />
      )}
    </EditorActions>
  );
  const tabClass = "-mb-px border-b border-transparent px-1 pb-3 text-sm font-medium text-muted-foreground data-[state=active]:border-primary data-[state=active]:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50";
  return (
    <div className="resource-theme space-y-6">
      <EditorHeader
        title={form.saved ? "编辑投放" : "新建投放"}
      />
      {form.notices}
      <ErrorNotice error={validationError} />
      <Tabs.Root value={tab} onValueChange={(value) => { setTab(value); if (value === "metrics") metrics.open(); }}>
        <Tabs.List aria-label="投放设置" className="mb-6 flex gap-6 border-b">
          <Tabs.Trigger value="basic" disabled={form.busy} className={tabClass}>基本信息</Tabs.Trigger>
          <Tabs.Trigger value="advanced" disabled={form.busy} className={tabClass}>高级设置</Tabs.Trigger>
          <Tabs.Trigger value="metrics" disabled={form.busy || !form.saved} title={!form.saved ? "请先保存投放" : undefined} className={tabClass}>投放数据</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="basic">
          <form className="max-w-4xl space-y-6" onSubmit={save}>
            <fieldset disabled={form.busy} className="space-y-6">
              <CampaignPicker
                value={form.draft.campaignId}
                onChange={(campaignId) => { setValidationError(null); form.edit({ campaignId }); }}
                disabled={form.busy}
              />
              <SlotPicker
                appId={app.id}
                value={form.draft.slotKey}
                onChange={(slotKey, selectedSlot) => {
                  setValidationError(null);
                  const selectedCreative = client.getQueryData<Creative>(adKey(null, "creatives", "detail", form.draft.creativeId));
                  const compatible = slotKey === form.draft.slotKey ||
                    (selectedCreative && slotMaterials[selectedSlot.format].includes(creativeMaterial(selectedCreative)));
                  form.edit(compatible ? { slotKey } : { slotKey, creativeId: "" });
                }}
                disabled={form.busy}
              />
              <CreativePicker
                value={form.draft.creativeId}
                slotFormat={slot.data?.format}
                onChange={(creativeId) => { setValidationError(null); form.edit({ creativeId }); }}
                disabled={form.busy || (!!slotKey && !slot.data)}
              />
              <PlacementField label="点击地址（可选）" htmlFor="placement-target-url">
                <Input
                  id="placement-target-url"
                  maxLength={2048}
                  placeholder="https://… 或 buaa-classhopper://…"
                  value={form.draft.targetUrl ?? ""}
                  onChange={(e) => form.edit({ targetUrl: e.target.value || null })}
                />
              </PlacementField>
              <PlacementField label="状态" align="center">
                <Enabled
                  value={form.draft.enabled}
                  onChange={(enabled) => form.edit({ enabled })}
                />
              </PlacementField>
            </fieldset>
            {tab === "basic" && actions}
          </form>
        </Tabs.Content>
        <Tabs.Content value="advanced">
          <form className="max-w-4xl space-y-6" onSubmit={save}>
            <fieldset disabled={form.busy} className="space-y-6">
              <section aria-labelledby="placement-strategy" className="space-y-4 border-b pb-6">
                <h2 id="placement-strategy" className="text-base font-semibold leading-6">策略</h2>
                <PlacementField label="优先级" htmlFor="placement-priority">
                  <Input
                    id="placement-priority"
                    className="w-36 max-w-full"
                    type="number"
                    min={-1000000}
                    max={1000000}
                    value={form.draft.priority}
                    onChange={(event) => {
                      setValidationError(null);
                      form.edit({ priority: Number(event.target.value) });
                    }}
                  />
                </PlacementField>
                <PlacementVersionRule appId={app.id} value={appVersion} onChange={editVersion} disabled={form.busy} />
                <PlacementSegmentRule value={segment} onChange={editSegment} disabled={form.busy} />
              </section>
              <PlacementField label="广告标识" align="center">
                <Label className="flex items-center gap-2">
                  <Checkbox
                    checked={form.draft.showAdLabel}
                    onCheckedChange={(value) => form.edit({ showAdLabel: value === true })}
                  />
                  显示「广告」标识
                </Label>
              </PlacementField>
              <PlacementField label="投放时间">
                <Schedule {...form.draft} onChange={form.edit} />
              </PlacementField>
            </fieldset>
            {tab === "advanced" && actions}
          </form>
        </Tabs.Content>
        <Tabs.Content value="metrics"><PlacementMetricsPanel metrics={metrics} /></Tabs.Content>
      </Tabs.Root>
    </div>
  );
}
