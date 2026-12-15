import { ChevronDown } from "lucide-react";
import type { SegmentRule } from "../../../../src/features/ads/match-rules-schema";
import { SegmentPicker } from "../segments/SegmentPicker";
import { PlacementField } from "./PlacementField";

export function PlacementSegmentRule({ value, onChange, disabled }: {
  value: SegmentRule | null;
  onChange: (rule: SegmentRule | null) => void;
  disabled: boolean;
}) {
  return (
    <PlacementField label="人群匹配" htmlFor="placement-segment-operator">
      <div className="min-w-0 space-y-3 [&_legend]:sr-only">
        <div className="relative w-fit">
          <select
            id="placement-segment-operator"
            className="h-9 appearance-none rounded-md border bg-background pl-3 pr-8 text-sm font-medium leading-5 text-foreground outline-none hover:bg-accent focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50"
            disabled={disabled}
            value={value?.operator ?? ""}
            onChange={(event) => {
              const operator = event.target.value;
              onChange(operator === "in" || operator === "notIn" ? { operator, segmentIds: value?.segmentIds ?? [] } : null);
            }}
          >
            <option value="">不限</option>
            <option value="in">在人群中</option>
            <option value="notIn">不在人群中</option>
          </select>
          <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2.5 top-2.5 size-4 text-muted-foreground" />
        </div>
        {value && <SegmentPicker value={value.segmentIds} disabled={disabled} onChange={segmentIds => onChange({ ...value, segmentIds })} />}
      </div>
    </PlacementField>
  );
}
