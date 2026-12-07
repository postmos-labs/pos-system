"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { decideLeaveRequest } from "../leave/actions";
import { formatLeaveDays, formatLeavePeriod } from "../leave/leaveRequest";

export type LeaveApprovalItem = {
  id: string;
  requester_name: string | null;
  requester_team: string | null;
  leave_type: string;
  start_date: string;
  end_date: string;
  days: number;
  reason: string | null;
  created_at: string;
};

function formatCreatedAt(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
}

function LeaveApprovalRow({ item }: { item: LeaveApprovalItem }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [showReject, setShowReject] = useState(false);
  const [rejectReason, setRejectReason] = useState("");

  function decide(decision: "승인" | "반려", note: string) {
    startTransition(async () => {
      const result = await decideLeaveRequest(item.id, decision, note);
      if (result.error) {
        alert(result.error);
        return;
      }
      setShowReject(false);
      setRejectReason("");
      router.refresh();
    });
  }

  return (
    <div className="px-6 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-900">{item.requester_name ?? "-"}</span>
            {item.requester_team && (
              <span className="text-xs text-slate-400">{item.requester_team}</span>
            )}
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-700">
              {item.leave_type}
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-600">
            {formatLeavePeriod(item.start_date, item.end_date)} · {formatLeaveDays(item.days)}
            <span className="ml-2 text-xs text-slate-400">
              신청 {formatCreatedAt(item.created_at)}
            </span>
          </p>
          {item.reason && <p className="mt-1 text-xs text-slate-500">사유: {item.reason}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setShowReject((v) => !v)}
            disabled={isPending}
            className="flex shrink-0 items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50"
          >
            반려
          </button>
          <button
            type="button"
            onClick={() => decide("승인", "")}
            disabled={isPending}
            className="flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            <Check size={14} /> {isPending ? "처리 중" : "승인"}
          </button>
        </div>
      </div>
      {showReject && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
            maxLength={500}
            placeholder="반려 사유를 입력해주세요. (필수)"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-sm outline-none focus:border-red-400 focus:ring-2 focus:ring-red-100"
          />
          <button
            type="button"
            onClick={() => decide("반려", rejectReason.trim())}
            disabled={isPending || !rejectReason.trim()}
            className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            {isPending ? "처리 중" : "반려 확정"}
          </button>
        </div>
      )}
    </div>
  );
}

export default function LeaveApprovalList({ items }: { items: LeaveApprovalItem[] }) {
  return (
    <div className="divide-y divide-slate-100">
      {items.map((item) => (
        <LeaveApprovalRow key={item.id} item={item} />
      ))}
    </div>
  );
}
