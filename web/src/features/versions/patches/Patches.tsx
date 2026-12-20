import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Change, Patch } from "../../../../../src/features/versions/patches/schema";
import { createPatchClient } from "./api";
import { useApplication } from "../../../platform/AppContext";
import { ErrorNotice, Loading, useToast } from "../../../platform/feedback";
import { resourceKey } from "../../../platform/query";
import { Pagination } from "../../../components/Pagination";
import { SegmentPicker } from "../../segments/SegmentPicker";
import { SegmentedChoice } from "@/components/ui/segmented-choice";
import { Button } from "@/components/ui/button";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription,
  AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "@/components/ui/alert-dialog";

const labels = { inactive: "未启用", active: "已启用", revoked: "已撤回" };
const audiences = { gray: "灰度", full: "全量" };
const modes = { silent: "静默更新", prompt: "提示重启" };
export default function Patches({ version, baselineId }: { version: string; baselineId: string }) {
  const app = useApplication();
  const api = createPatchClient(app.id, version);
  const queryKey = [...resourceKey(app.id, "versions"), version, "patches", baselineId];
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Patch | null>(null);
  const query = useQuery({ queryKey: [...queryKey, page], queryFn: ({ signal }) => api.list(page, signal) });
  return <div className="space-y-5">
    <p className="break-all text-sm text-muted-foreground">基线 ID <code>{baselineId}</code></p>
    {query.isPending ? <Loading /> : query.isError ? <ErrorNotice error={query.error} /> : <>
      <Table><TableHeader><TableRow>
        {["补丁", "大小", "状态", "投放范围", "生效方式", "操作"].map(title => <TableHead key={title}>{title}</TableHead>)}
      </TableRow></TableHeader><TableBody>
        {query.data.items.map(p => <TableRow key={p.sequence}>
          <TableCell>#{p.sequence}</TableCell><TableCell>{(p.size / 1048576).toFixed(2)} MiB</TableCell>
          <TableCell>{labels[p.status]}</TableCell>
          <TableCell>{audiences[p.releaseType]}{p.segmentIds.length > 0 && ` (${p.segmentIds.length} 个人群)`}</TableCell>
          <TableCell>{modes[p.mode]}</TableCell>
          <TableCell><Button variant="outline" size="sm" onClick={() => setEditing(p)}>{p.status === "revoked" ? "查看" : "管理"}</Button></TableCell>
        </TableRow>)}
        {!query.data.items.length && <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground">暂无补丁</TableCell></TableRow>}
      </TableBody></Table>
      <Pagination page={page} total={query.data.total} onChange={setPage} />
    </>}
    {editing && <Editor key={editing.sequence} version={version} api={api} queryKey={queryKey} patch={editing} close={() => setEditing(null)} />}
  </div>;
}

function Editor({ version, api, queryKey, patch, close }: {
  version: string; api: ReturnType<typeof createPatchClient>; queryKey: string[]; patch: Patch; close: () => void;
}) {
  const client = useQueryClient(), toast = useToast();
  const [releaseType, setReleaseType] = useState(patch.releaseType);
  const gray = releaseType === "gray";
  const [mode, setMode] = useState(patch.mode);
  const [ids, setIds] = useState(patch.segmentIds);
  const [confirm, setConfirm] = useState<Change | null>(null);
  const { revision, status } = patch;
  const save = useMutation({
    mutationFn: (change: Change) => api.change(patch.sequence, change),
    onSettled: () => client.invalidateQueries({ queryKey }),
    onSuccess: () => { toast.success("补丁已更新"); close(); },
  });
  return <section className="space-y-4 rounded-lg border p-4">
    <header className="flex items-center justify-between">
      <h2 className="font-semibold">{version} 补丁 #{patch.sequence}</h2>
      <Button variant="ghost" onClick={close} disabled={save.isPending}>关闭</Button>
    </header>
    <div className="break-all font-mono text-xs text-muted-foreground">SHA-256 {patch.sha256}</div>
    {status !== "revoked" && <fieldset disabled={save.isPending} className="space-y-4 text-sm">
      <SegmentedChoice<Patch["releaseType"]> label="投放范围" value={releaseType} onChange={setReleaseType}
        options={[{ value: "gray", label: audiences.gray }, { value: "full", label: audiences.full }]} />
      {gray && <SegmentPicker value={ids} onChange={setIds} disabled={save.isPending} />}
      <SegmentedChoice<Patch["mode"]> label="生效方式" value={mode} onChange={setMode}
        options={[{ value: "silent", label: modes.silent }, { value: "prompt", label: modes.prompt }]} />
      {save.isError && <ErrorNotice error={save.error} />}
      <div className="flex flex-wrap gap-2">
        <Button disabled={gray && !ids.length} onClick={() => setConfirm(gray
          ? { status: "active", releaseType: "gray", revision, mode, segmentIds: ids }
          : { status: "active", releaseType: "full", mode, revision })}>
          {status === "active" ? "保存" : "启用"}
        </Button>
        {status === "active" && <Button variant="outline" onClick={() => setConfirm({ status: "inactive", revision })}>停用</Button>}
        <Button variant="destructive" onClick={() => setConfirm({ status: "revoked", revision })}>撤回</Button>
      </div>
    </fieldset>}
    {confirm && <AlertDialog open onOpenChange={open => { if (!open) setConfirm(null); }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{version} 补丁 #{patch.sequence}</AlertDialogTitle>
        <AlertDialogDescription>{confirm.status === "active"
          ? `确认${audiences[confirm.releaseType]}投放并采用${modes[confirm.mode]}？`
          : confirm.status === "inactive" ? "停用后将停止新增投放，已应用的补丁继续生效。"
          : "永久撤回该补丁？收到撤回指令的设备将在下次冷启动时恢复原始安装包。"}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel>
        <AlertDialogAction onClick={() => save.mutate(confirm)}>确认</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>}
  </section>;
}
