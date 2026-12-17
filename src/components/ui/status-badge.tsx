import type { StatusBadgeInfo } from "@/lib/repositories/types";

const TONE_CLASSES: Record<StatusBadgeInfo["tone"], string> = {
  emerald: "border-emerald-200 bg-emerald-50 text-emerald-700",
  blue: "border-blue-200 bg-blue-50 text-blue-700",
  amber: "border-amber-200 bg-amber-50 text-amber-700",
  red: "border-red-200 bg-red-50 text-red-700",
  slate: "border-slate-200 bg-slate-100 text-slate-700",
};

const DOT_CLASSES: Record<StatusBadgeInfo["tone"], string> = {
  emerald: "bg-emerald-500",
  blue: "bg-blue-500",
  amber: "bg-amber-500",
  red: "bg-red-500",
  slate: "bg-slate-400",
};

export function StatusBadge({ status }: { status: StatusBadgeInfo }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONE_CLASSES[status.tone]}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${DOT_CLASSES[status.tone]}`}
        aria-hidden="true"
      />
      {status.label}
    </span>
  );
}
