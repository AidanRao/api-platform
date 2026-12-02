import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";

import { createFlagSchema, type CreateFlag, type FeatureFlag } from "../../../../src/features/feature-flags/schema";
import { useApplication } from "../../platform/AppContext";
import { AdminApiError } from "../../platform/api";
import { useDraft } from "../../platform/drafts";
import { ErrorNotice, Loading, useToast } from "../../platform/feedback";
import { resourceKey } from "../../platform/query";
import { Button } from "@/components/ui/button";
import { EditorActions } from "@/components/ui/editor-actions";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedChoice } from "@/components/ui/segmented-choice";
import { SegmentPicker } from "../segments/SegmentPicker";
import { createFeatureFlagClient, editFeatureFlagPath } from "./api";
import "../../platform/resource-theme.css";

type Session = { saved: FeatureFlag | null; draft: CreateFlag; latest: FeatureFlag | null };
const empty: CreateFlag = { key: "", mode: "gray", segmentIds: [] };
const fields = ({ key, mode, segmentIds }: FeatureFlag): CreateFlag => ({ key, mode, segmentIds });
const start = (saved: FeatureFlag | null): Session => ({ saved, draft: saved ? fields(saved) : empty, latest: null });
const payload = (draft: CreateFlag): CreateFlag => ({ ...draft, key: draft.key.trim(), segmentIds: draft.mode === "gray" ? draft.segmentIds : [] });
const dirty = ({ saved, draft }: Session) => JSON.stringify(payload(draft)) !== JSON.stringify(saved ? fields(saved) : empty);

export default function FeatureFlagEditor() {
  const { id: appId } = useApplication();
  const { key } = useParams();
  const api = createFeatureFlagClient(appId);
  const detail = useQuery({
    queryKey: [...resourceKey(appId, "feature-flags"), "detail", key],
    queryFn: ({ signal }) => api.get(key!, signal),
    enabled: key !== undefined,
  });
  if (key !== undefined && !detail.data) {
    if (detail.isError) return <><ErrorNotice error={detail.error} /><Button variant="outline" onClick={() => void detail.refetch()}>重新加载</Button></>;
    return <Loading />;
  }
  const draftId = key === undefined ? "new" : `edit/${key}`;
  return <Editor key={`${appId}/${draftId}`} draftId={draftId} initial={detail.data ?? null} />;
}

function Editor({ draftId, initial }: { draftId: string; initial: FeatureFlag | null }) {
  const { id: appId } = useApplication();
  const client = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const api = createFeatureFlagClient(appId);
  const root = resourceKey(appId, "feature-flags");
  const [session, setSession, remove] = useDraft(appId, "feature-flags", draftId, () => start(initial), dirty);
  const [error, setError] = useState<unknown>(null);
  const { saved, draft, latest } = session;

  const save = useMutation({
    mutationFn: (input: CreateFlag) => {
      const { key, ...values } = input;
      return saved ? api.update(key, saved.revision, values) : api.create(input);
    },
    onMutate: () => { setError(null); setSession((current) => current, true); },
    onSuccess: (value) => {
      client.setQueryData([...root, "detail", value.key], value);
      void client.invalidateQueries({ queryKey: [...root, "list"] });
      toast.success("功能已保存");
      if (saved) setSession(start(value));
      else {
        remove();
        navigate(editFeatureFlagPath(appId, value.key), { replace: true });
      }
    },
    onError: async (failure) => {
      setError(failure);
      if (saved && failure instanceof AdminApiError && failure.status === 409) {
        try {
          const current = await api.get(saved.key);
          if (current.revision !== saved.revision) setSession((previous) => ({ ...previous, latest: current }), true);
        } catch { /* Keep the draft so the administrator can retry. */ }
      }
    },
    onSettled: () => setSession((current) => current),
  });

  useEffect(() => {
    if (initial && initial.revision !== saved?.revision && !save.isPending && !latest && !dirty(session)) {
      setSession(start(initial));
    }
  }, [initial, saved, latest, save.isPending, session, setSession]);

  function change(patch: Partial<CreateFlag>) {
    setError(null);
    setSession((current) => ({ ...current, draft: { ...current.draft, ...patch } }));
  }

  function reconcile(useLatest: boolean) {
    if (!latest) return;
    client.setQueryData([...root, "detail", latest.key], latest);
    setSession({ ...start(latest), ...(useLatest ? {} : { draft }) });
    setError(null);
  }

  return (
    <div className="resource-theme space-y-5">
      <h1 className="text-2xl font-semibold">{saved ? "编辑功能" : "新建功能"}</h1>
      {error !== null && <ErrorNotice error={error} />}
      {latest && (
        <section aria-label="最新配置" className="max-w-xl space-y-3 rounded-md border p-4 text-sm">
          <h2 className="font-medium">最新配置为{latest.mode === "gray" ? "灰度" : "全量"}</h2>
          {latest.segmentIds.length > 0 && (
            <ul aria-label="最新灰度人群" className="flex flex-wrap gap-2">
              {latest.segmentIds.map((id) => <li key={id}><Link className="underline underline-offset-4" to={`/admin/segments/${id}`} target="_blank" rel="noreferrer">{id}</Link></li>)}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => reconcile(false)}>保留编辑并采用最新修订</Button>
            <Button type="button" variant="outline" size="sm" onClick={() => reconcile(true)}>载入最新配置</Button>
          </div>
        </section>
      )}
      <form noValidate className="space-y-6" onSubmit={(event) => {
        event.preventDefault();
        if (save.isPending || latest || (saved && !dirty(session))) return;
        const parsed = createFlagSchema.safeParse(payload(draft));
        if (!parsed.success) { setError(new Error(parsed.error.issues[0]?.message ?? "功能配置无效")); return; }
        save.mutate(parsed.data);
      }}>
        <fieldset disabled={save.isPending} className="max-w-xl min-w-0 space-y-6">
          <div className="max-w-sm space-y-2">
            <Label htmlFor="feature-key">功能 key</Label>
            <Input id="feature-key" value={draft.key} readOnly={Boolean(saved)} required maxLength={64} onChange={(event) => change({ key: event.target.value })} />
          </div>
          <SegmentedChoice label="发布范围" value={draft.mode} options={[{ value: "gray", label: "灰度" }, { value: "full", label: "全量" }]} onChange={(mode) => change({ mode })} />
          {draft.mode === "gray" && <SegmentPicker value={draft.segmentIds} disabled={save.isPending} onChange={(segmentIds) => change({ segmentIds })} />}
        </fieldset>
        <EditorActions><Button type="submit" disabled={save.isPending || Boolean(latest) || (Boolean(saved) && !dirty(session))}>{save.isPending ? "保存中…" : "保存功能"}</Button></EditorActions>
      </form>
    </div>
  );
}
