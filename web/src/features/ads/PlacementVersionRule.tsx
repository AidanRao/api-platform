import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ChevronDown, X } from "lucide-react";
import { comparisonOperatorSchema, type AppVersionRule } from "../../../../src/features/ads/match-rules-schema";
import { ErrorNotice } from "../../platform/feedback";
import { createVersionClient } from "../versions/api";
import { PlacementField } from "./PlacementField";

const pageSize = 20;

export function PlacementVersionRule({ appId, value, onChange, disabled }: {
  appId: string;
  value: AppVersionRule | null;
  onChange: (value: AppVersionRule | null) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const versions = useQuery({
    queryKey: ["ads", appId, "version-picker", page],
    queryFn: ({ signal }) => createVersionClient(appId).list(page, pageSize, signal),
    enabled: open,
  });

  return (
    <PlacementField label="版本匹配" htmlFor="placement-version-operator">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <select
            id="placement-version-operator"
            className="h-9 appearance-none rounded-md border bg-background pl-3 pr-8 text-sm font-medium leading-5 text-foreground outline-none hover:bg-accent focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50"
            disabled={disabled}
            value={value?.operator ?? ""}
            onChange={(event) => {
              const operator = comparisonOperatorSchema.safeParse(event.target.value);
              onChange(operator.success ? { operator: operator.data, version: value?.version ?? "" } : null);
            }}
          >
            <option value="">不限版本</option>
            {comparisonOperatorSchema.options.map((operator) => <option key={operator}>{operator}</option>)}
          </select>
          <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2.5 top-2.5 size-4 text-muted-foreground" />
        </div>
        {value && (
          <Sheet open={open} onOpenChange={(nextOpen) => {
            if (nextOpen) setPage(1);
            setOpen(nextOpen);
          }}>
            <SheetTrigger asChild>
              <Button type="button" variant="outline" className="px-3 leading-5" disabled={disabled}>
                {value.version ? `版本 ${value.version}` : "选择版本"}
              </Button>
            </SheetTrigger>
            <SheetContent
              className="resource-theme w-full gap-0 ease-out data-[state=closed]:duration-250 data-[state=open]:duration-250 sm:max-w-lg"
              overlayClassName="resource-theme bg-foreground/50"
              showCloseButton={false}
              aria-describedby={undefined}
            >
              <SheetHeader className="relative shrink-0 border-b p-5 pr-16">
                <SheetTitle>选择版本</SheetTitle>
                <SheetClose asChild>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label="关闭版本选择" className="absolute right-4 top-4">
                    <X aria-hidden="true" />
                  </Button>
                </SheetClose>
              </SheetHeader>
              <div className="min-h-0 flex-1 divide-y overflow-y-auto px-5">
                {versions.isPending && <p role="status" className="py-4 text-sm text-muted-foreground">正在加载版本…</p>}
                {versions.isError && (
                  <div className="space-y-3 py-4">
                    <ErrorNotice error={versions.error} />
                    <Button type="button" variant="outline" onClick={() => void versions.refetch()}>重试</Button>
                  </div>
                )}
                {versions.data?.total === 0 && <p className="py-4 text-sm text-muted-foreground">暂无版本</p>}
                {versions.data?.items.map(({ version, releaseType }) => (
                  <button
                    key={version}
                    type="button"
                    aria-label={`${version} ${releaseType === "full" ? "全量" : "灰度"}`}
                    aria-pressed={value.version === version}
                    className="flex w-full items-center justify-between gap-3 p-3 text-left text-sm hover:bg-muted aria-pressed:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                    onClick={() => {
                      onChange({ operator: value.operator, version });
                      setOpen(false);
                    }}
                  >
                    <span className="break-all font-medium">{version}</span>
                    <span className="shrink-0 text-muted-foreground">{releaseType === "full" ? "全量" : "灰度"}</span>
                  </button>
                ))}
              </div>
              {(page > 1 || (versions.data?.total ?? 0) > pageSize) && (
                <div className="flex gap-2 border-t p-5">
                  <Button type="button" size="sm" variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</Button>
                  <Button type="button" size="sm" variant="outline" disabled={!versions.data || page * pageSize >= versions.data.total} onClick={() => setPage(page + 1)}>下一页</Button>
                </div>
              )}
            </SheetContent>
          </Sheet>
        )}
      </div>
    </PlacementField>
  );
}
