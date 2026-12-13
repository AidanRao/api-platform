import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useIsMobile } from "@/hooks/use-mobile";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Pagination } from "../../components/Pagination";
import { MEMBER_FIELDS, type Segment, type MemberField, type VersionSummary } from "../../../../src/features/segments/schema";
import { AdminApiError } from "../../platform/api";
import { ErrorNotice, Loading } from "../../platform/feedback";
import { segmentClient, segmentKey } from "./api";
import { memberFieldLabels } from "./presentation";

const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const formatTime = (value: string) => dateFormat.format(new Date(value));

function changeLines(version: VersionSummary) {
  const { change, revision, name } = version;
  const lines: string[] = [];
  if (revision === 1) lines.push(name.trim() ? `创建了 Segment 「${name}」` : "创建了 Segment");
  else if (change?.renamed) lines.push(`人群更名为「${name}」`);
  if (!change) return lines.length ? lines : ["版本快照"];
  for (const field of MEMBER_FIELDS) {
    const parts: string[] = [];
    const label = memberFieldLabels[field];
    if (change.added[field]) parts.push(`新增 ${change.added[field]} 个${label}`);
    if (change.removed[field]) parts.push(`删除 ${change.removed[field]} 个${label}`);
    if (parts.length) lines.push(parts.join("，"));
  }
  return lines.length ? lines : ["内容无变化"];
}

function ReadOnlyColumn({ field, values, before }: { field: MemberField; values: string[]; before?: string[] }) {
  const [page, setPage] = useState(1);
  const label = memberFieldLabels[field];
  const rows = useMemo(() => {
    const previous = new Set(before);
    const current = new Set(values);
    const removed = (before ?? []).filter((value) => !current.has(value));
    return [...values, ...removed].sort().map((value) => ({
      value, added: before !== undefined && !previous.has(value), removed: !current.has(value),
    }));
  }, [values, before]);
  return <section aria-label={label} className="min-w-0 space-y-3">
    <div className="flex items-baseline gap-2"><h3 className="font-semibold">{label}</h3>
      <span className="text-xs text-muted-foreground">{values.length} 项</span>
    </div>
    <ul aria-label={`${label}名单`} className="divide-y">
      {rows.slice((page - 1) * 20, page * 20).map(({ value, added, removed }) => <li key={value}
        className={`flex min-h-10 items-baseline gap-1.5 break-all px-2 py-2 ${added ? "history-added" : removed ? "history-removed" : ""}`}>
        {added ? <><Plus aria-hidden="true" className="size-3 shrink-0 self-center" /><span className="sr-only">新增</span><ins className="no-underline">{value}</ins></> :
          removed ? <><Minus aria-hidden="true" className="size-3 shrink-0 self-center" /><span className="sr-only">删除</span><del>{value}</del></> : value}
      </li>)}
      {!rows.length && <li className="py-4 text-center text-muted-foreground">暂无名单项。</li>}
    </ul>
    {rows.length > 20 && <Pagination page={page} total={rows.length} onChange={setPage} />}
  </section>;
}

function useVersion(id: string, revision: number | null) {
  return useQuery({ queryKey: [...segmentKey, id, "version", revision], queryFn: ({ signal }) => segmentClient.version(id, revision!, signal),
    enabled: revision !== null, staleTime: Infinity });
}

function VersionContent({ id, selected, versions, onBack, restoreButton }: {
  id: string; selected: VersionSummary; versions: VersionSummary[]; onBack: () => void; restoreButton: React.ReactNode;
}) {
  const previous = versions.find((v) => v.revision === selected.revision - 1);
  const target = useVersion(id, selected.revision), comparison = useVersion(id, previous?.revision ?? null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (window.matchMedia("(max-width: 767px)").matches) heading.current?.focus(); }, []);
  const renamed = comparison.data && comparison.data.name !== selected.name;
  return <section aria-label={previous ? `v${previous.revision} 到 v${selected.revision} 的更改` : `v${selected.revision} 名单`}
    className="min-h-0 min-w-0 space-y-5 overflow-y-auto pb-4">
    <Button className="md:hidden" variant="ghost" size="sm" onClick={onBack}><ArrowLeft />版本列表</Button>
    <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
      <h1 ref={heading} tabIndex={-1} className="min-w-0 flex-1 basis-48 break-all text-2xl leading-snug font-semibold">
        {renamed ? <>
          <span className="sr-only">原名称：</span><del className="text-muted-foreground decoration-1">{comparison.data.name}</del>
          {" "}<span className="sr-only">新名称：</span><ins className="text-foreground decoration-[#218358] decoration-2 underline-offset-4">{selected.name}</ins>
        </> : selected.name}
      </h1>
      {target.isSuccess && restoreButton}
    </header>
    {!previous && selected.revision > 1 && <p className="text-xs text-muted-foreground">上一版本已不在保留范围内</p>}
    {target.isError || comparison.isError ? <ErrorNotice error={target.error ?? comparison.error} /> :
      !target.data || (previous && !comparison.data) ? <Loading /> :
        <div className="grid items-start gap-6 lg:grid-cols-3">
          {MEMBER_FIELDS.map((field) => <ReadOnlyColumn key={field} field={field} values={target.data.members[field]}
            before={comparison.data?.members[field] ?? (selected.revision === 1 ? [] : undefined)} />)}
        </div>}
  </section>;
}

export function SegmentHistory({ saved, dirty, onClose, onRestored, onBusy }: {
  saved: Segment; dirty: boolean; onClose: () => void; onRestored: (segment: Segment) => void; onBusy: (busy: boolean) => void;
}) {
  const { id } = saved;
  const mobile = useIsMobile();
  const [selected, setSelected] = useState<number | null>(null);
  const [confirmation, setConfirmation] = useState<{ target: number; revision: number } | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const versions = useQuery({ queryKey: [...segmentKey, id, "versions"], queryFn: ({ signal }) => segmentClient.versions(id, signal), refetchOnWindowFocus: false });
  const restore = useMutation({
    mutationFn: ({ target, revision }: { target: number; revision: number }) => segmentClient.restore(id, target, revision),
    onMutate: () => onBusy(true),
    onSuccess: onRestored,
    onError: async (error) => {
      setConfirmation(null);
      if (error instanceof AdminApiError && (error.status === 409 || error.status === 404)) {
        setSelected(null);
        await versions.refetch();
      }
    },
    onSettled: () => onBusy(false),
  });
  const items = versions.data;
  const entry = items?.find((v) => v.revision === selected);
  const current = items?.[0]?.revision;
  const backToList = () => {
    setSelected(null);
    requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>(`button[data-revision="${selected}"]`)?.focus());
  };
  const restoreButton = entry && current !== undefined && entry.revision !== current && <AlertDialog open={confirmation !== null}
    onOpenChange={(open) => { if (!restore.isPending) setConfirmation(open ? { target: entry.revision, revision: current } : null); }}>
    <AlertDialogTrigger asChild><Button size="sm" variant="outline">还原此历史版本</Button></AlertDialogTrigger>
    <AlertDialogContent className="resource-theme shadow-none data-[state=open]:animate-none data-[state=closed]:animate-none">
      <AlertDialogHeader><AlertDialogTitle>还原至 v{entry.revision}？</AlertDialogTitle>
        <AlertDialogDescription>将人群名称和名单还原到 {formatTime(entry.updatedAt)} 的状态，并生成一个新版本。{dirty && "当前未保存的更改将被替换。"}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel disabled={restore.isPending}>取消</AlertDialogCancel>
        <AlertDialogAction disabled={restore.isPending} onClick={(event) => { event.preventDefault(); if (confirmation) restore.mutate(confirmation); }}>
          {restore.isPending ? "还原中…" : "还原"}
        </AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
  const panel = <aside aria-label="版本列表"
    className="resource-theme flex flex-col bg-background text-sm md:sticky md:top-0 md:h-dvh md:w-[clamp(16rem,22vw,22rem)] md:shrink-0 md:self-start md:border-l">
    <div className="flex min-h-16 shrink-0 items-center justify-end border-b px-4">
      <Button size="sm" variant="ghost" onClick={onClose} disabled={restore.isPending}><ArrowLeft />返回编辑</Button>
    </div>
    {restore.error && <ErrorNotice error={restore.error} />}
    {versions.isError ? <div className="space-y-2 p-4"><ErrorNotice error={versions.error} /><Button variant="outline" onClick={() => void versions.refetch()}>重新加载</Button></div> :
      !items ? <Loading /> :
      <ol ref={list} className="min-h-0 overflow-y-auto divide-y">{items.map((v) => <li key={v.revision}>
        <button type="button" data-revision={v.revision} aria-pressed={v.revision === selected} disabled={restore.isPending || versions.isFetching}
          onClick={() => { restore.reset(); setSelected(v.revision); }}
          className="flex w-full items-baseline gap-2 px-4 py-3 text-left hover:bg-accent aria-pressed:bg-accent">
          <span className="shrink-0 font-semibold">v{v.revision}</span>
          <span className="min-w-0 flex-1 space-y-1 break-all">
            {changeLines(v).map((line) => <span key={line} className="block">{line}</span>)}
            <time className="block text-xs text-muted-foreground" dateTime={v.updatedAt}>{formatTime(v.updatedAt)}</time>
          </span>
          {v.revision === current && <span className="shrink-0 text-xs text-muted-foreground">当前</span>}
        </button>
      </li>)}</ol>}
  </aside>;
  const panelHost = document.getElementById("admin-right-panel");
  return <div className="resource-theme min-w-0 text-sm">
    {entry ? <VersionContent key={entry.revision} id={id} versions={items!} selected={entry} restoreButton={restoreButton} onBack={backToList} /> :
      !mobile && <section className="space-y-5">
        <h1 className="break-all text-2xl font-semibold">{saved.name}</h1>
        <div className="grid items-start gap-6 lg:grid-cols-3">
          {MEMBER_FIELDS.map((field) => <ReadOnlyColumn key={field} field={field} values={saved.members[field]} />)}
        </div>
      </section>}
    {mobile || !panelHost ? !entry && panel : createPortal(panel, panelHost)}
    {mobile && entry && restore.error && <ErrorNotice error={restore.error} />}
  </div>;
}
