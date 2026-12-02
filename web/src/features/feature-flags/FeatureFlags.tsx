import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";

import type { FeatureFlag } from "../../../../src/features/feature-flags/schema";
import { Pagination } from "../../components/Pagination";
import { useApplication } from "../../platform/AppContext";
import { ErrorNotice, Loading, useToast } from "../../platform/feedback";
import { resourceKey } from "../../platform/query";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { createFeatureFlagClient, editFeatureFlagPath, featureFlagsPath } from "./api";
import "../../platform/resource-theme.css";

export default function FeatureFlags() {
  const { id: appId } = useApplication();
  const api = createFeatureFlagClient(appId);
  const client = useQueryClient();
  const toast = useToast();
  const root = resourceKey(appId, "feature-flags");
  const [params, setParams] = useSearchParams();
  const rawPage = Number(params.get("page") ?? 1);
  const page = Number.isInteger(rawPage) && rawPage >= 1 && rawPage <= 1_000_000 ? rawPage : 1;
  const [selected, setSelected] = useState<FeatureFlag | null>(null);
  const list = useQuery({ queryKey: [...root, "list", page], queryFn: ({ signal }) => api.list(page, signal) });
  const remove = useMutation({
    mutationFn: (flag: FeatureFlag) => api.delete(flag.key, flag.revision),
    onSuccess: (_, flag) => {
      client.removeQueries({ queryKey: [...root, "detail", flag.key] });
      if (page > 1 && list.data?.items.length === 1) setParams({ page: String(page - 1) });
      void client.invalidateQueries({ queryKey: root });
      toast.success("功能已删除");
    },
    onError: () => void client.invalidateQueries({ queryKey: root }),
  });

  return (
    <div className="resource-theme space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">灰度开关</h1>
        <Button asChild><Link to={`${featureFlagsPath(appId)}/new`}>新建功能</Link></Button>
      </header>
      {remove.isError && <ErrorNotice error={remove.error} />}
      {list.isPending ? <Loading /> : list.isError ? (
        <><ErrorNotice error={list.error} /><Button variant="outline" onClick={() => void list.refetch()}>重新加载</Button></>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>功能 key</TableHead>
                <TableHead>发布范围</TableHead>
                <TableHead>灰度人群</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.items.map((flag) => (
                <TableRow key={flag.key}>
                  <TableCell className="max-w-xs whitespace-normal wrap-anywhere font-medium">{flag.key}</TableCell>
                  <TableCell>{flag.mode === "gray" ? "灰度" : "全量"}</TableCell>
                  <TableCell>{flag.mode === "gray" ? `${flag.segmentIds.length} 个` : "—"}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button asChild size="sm" variant="outline"><Link to={editFeatureFlagPath(appId, flag.key)}>编辑</Link></Button>
                      <Button type="button" size="sm" variant="outline" disabled={remove.isPending || list.isFetching} onClick={() => { remove.reset(); setSelected(flag); }}>删除</Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {!list.data.items.length && <TableRow><TableCell colSpan={4} className="py-10 text-center text-muted-foreground">暂无功能</TableCell></TableRow>}
            </TableBody>
          </Table>
          <Pagination page={page} total={list.data.total} pageSize={list.data.pageSize} onChange={(next) => setParams({ page: String(next) })} />
        </>
      )}
      <AlertDialog open={selected !== null} onOpenChange={(open) => { if (!open) setSelected(null); }}>
        <AlertDialogContent className="resource-theme">
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">删除功能 {selected?.key}？</AlertDialogTitle>
            <AlertDialogDescription>删除后，用户的功能列表将移除此功能。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { if (selected) remove.mutate(selected); setSelected(null); }}>确认删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
