"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { formatKst } from "@/lib/date";
import {
  LEAVE_STATUSES,
  LEAVE_STATUS_STYLE,
  LEAVE_TYPES,
  canDecideLeave,
  formatLeaveDays,
  formatLeavePeriod,
  isHalfDay,
  leaveDays,
  type LeaveRequest,
  type LeaveStatus,
  type LeaveType,
} from "./leaveRequest";
import { cancelLeaveRequest, createLeaveRequest, decideLeaveRequest } from "./actions";

interface Props {
  rows: LeaveRequest[];
  profile: { id: string; name: string; role: string };
  schemaMissing?: boolean;
}

function formatDate(value: string) {
  return formatKst(value, { year: "numeric", month: "numeric", day: "numeric" });
}

export default function LeaveClient({ rows, profile, schemaMissing }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const isMaster = canDecideLeave(profile.role);

  const [leaveType, setLeaveType] = useState<LeaveType>("연차");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  const [statusFilter, setStatusFilter] = useState<"all" | LeaveStatus>("all");
  const [search, setSearch] = useState("");

  const half = isHalfDay(leaveType);
  const effectiveEnd = half ? startDate : endDate || startDate;
  const days =
    startDate && effectiveEnd >= startDate ? leaveDays(leaveType, startDate, effectiveEnd) : null;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!startDate || pending || schemaMissing) return;
    setError("");
    startTransition(async () => {
      const res = await createLeaveRequest({
        leave_type: leaveType,
        start_date: startDate,
        end_date: effectiveEnd,
        reason: reason.trim(),
      });
      if (res.error) {
        setError(res.error);
        return;
      }
      setLeaveType("연차");
      setStartDate("");
      setEndDate("");
      setReason("");
      router.refresh();
    });
  }

  function run(action: () => Promise<{ error?: string | null }>) {
    startTransition(async () => {
      const res = await action();
      if (res.error) {
        alert(res.error);
        return;
      }
      router.refresh();
    });
  }

  function handleCancel(row: LeaveRequest) {
    const message =
      row.status === "승인"
        ? "승인된 연차를 취소하면 일정 캘린더의 휴가도 지워집니다. 취소하시겠습니까?"
        : "이 연차 신청을 취소하시겠습니까?";
    if (!confirm(message)) return;
    run(() => cancelLeaveRequest(row.id));
  }

  function handleApprove(row: LeaveRequest) {
    if (!confirm("이 연차 신청을 승인하시겠습니까?")) return;
    run(() => decideLeaveRequest(row.id, "승인", ""));
  }

  function handleReject(row: LeaveRequest) {
    const note = prompt("반려 사유를 입력하세요.");
    if (note === null) return;
    if (!note.trim()) {
      alert("반려 사유를 입력해 주세요.");
      return;
    }
    run(() => decideLeaveRequest(row.id, "반려", note.trim()));
  }

  const filteredRows = useMemo(() => {
    if (!isMaster) return rows;
    const term = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (statusFilter !== "all" && row.status !== statusFilter) return false;
      if (term && !(row.requester_name ?? "").toLowerCase().includes(term)) return false;
      return true;
    });
  }, [rows, isMaster, statusFilter, search]);

  function renderActions(row: LeaveRequest) {
    const isOwner = row.requester_id === profile.id;
    const btn =
      "text-xs font-semibold px-2.5 py-1 rounded-lg border transition-colors disabled:opacity-50";
    const buttons: React.ReactNode[] = [];
    if (isMaster && row.status === "요청") {
      buttons.push(
        <button
          key="approve"
          type="button"
          disabled={pending}
          onClick={() => handleApprove(row)}
          className={`${btn} bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700`}
        >
          승인
        </button>,
        <button
          key="reject"
          type="button"
          disabled={pending}
          onClick={() => handleReject(row)}
          className={`${btn} bg-white border-red-200 text-red-600 hover:bg-red-50`}
        >
          반려
        </button>,
      );
    }
    const canCancel = (isOwner && row.status === "요청") || (isMaster && row.status === "승인");
    if (canCancel) {
      buttons.push(
        <button
          key="cancel"
          type="button"
          disabled={pending}
          onClick={() => handleCancel(row)}
          className={`${btn} bg-white border-slate-200 text-slate-600 hover:bg-slate-50`}
        >
          취소
        </button>,
      );
    }
    return buttons.length > 0 ? <div className="flex items-center gap-1.5">{buttons}</div> : null;
  }

  function renderProcessed(row: LeaveRequest) {
    if (!row.approver_name && !row.approver_note) return "-";
    return (
      <div>
        {row.approver_name && <div className="text-slate-700">{row.approver_name}</div>}
        {row.approver_note && (
          <div className="text-xs text-slate-500 whitespace-pre-wrap">{row.approver_note}</div>
        )}
      </div>
    );
  }

  const thClass =
    "text-left px-3 py-3 font-semibold text-slate-700 border-b border-slate-200 whitespace-nowrap";

  return (
    <div className="flex flex-col flex-1 min-h-0 gap-4">
      {schemaMissing && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
          연차 신청 마이그레이션(supabase/165)이 아직 적용되지 않았습니다.
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col gap-3"
      >
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-slate-500">종류</label>
          <div className="inline-flex self-start rounded-lg border border-slate-200 overflow-hidden">
            {LEAVE_TYPES.map((type) => (
              <button
                key={type}
                type="button"
                disabled={schemaMissing}
                onClick={() => setLeaveType(type)}
                className={`text-sm font-medium px-4 py-2 transition-colors disabled:opacity-50 ${
                  leaveType === type
                    ? "bg-blue-600 text-white"
                    : "bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                {type}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-slate-500">{half ? "날짜" : "시작일"}</label>
            <input
              type="date"
              value={startDate}
              disabled={schemaMissing}
              onChange={(e) => setStartDate(e.target.value)}
              className="text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
            />
          </div>
          {!half && (
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-slate-500">종료일</label>
              <input
                type="date"
                value={endDate}
                min={startDate || undefined}
                disabled={schemaMissing}
                onChange={(e) => setEndDate(e.target.value)}
                className="text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
              />
            </div>
          )}
          <div className="flex flex-col gap-1 justify-end">
            <div className="text-sm text-slate-700 py-2">
              사용일수{" "}
              <span className="font-semibold text-slate-900">
                {days === null ? "-" : formatLeaveDays(days)}
              </span>
              {!half && (
                <span className="ml-2 text-xs text-slate-400">
                  평일 기준, 공휴일은 빼지 않습니다
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-slate-500">사유 (선택)</label>
          <textarea
            value={reason}
            maxLength={500}
            rows={2}
            disabled={schemaMissing}
            onChange={(e) => setReason(e.target.value)}
            className="text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none disabled:opacity-50"
          />
        </div>
        {error && <div className="text-sm text-red-500">{error}</div>}
        <button
          type="submit"
          disabled={pending || !startDate || schemaMissing}
          className="self-end text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 rounded-lg transition-colors"
        >
          {pending ? "처리 중..." : "신청"}
        </button>
      </form>

      {isMaster && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            {(["all", ...LEAVE_STATUSES] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setStatusFilter(status)}
                className={`text-sm font-medium px-3 py-1.5 rounded-full border transition-colors ${
                  statusFilter === status
                    ? "bg-blue-600 border-blue-600 text-white"
                    : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                }`}
              >
                {status === "all" ? "전체" : status}
              </button>
            ))}
          </div>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-2.5 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="신청자..."
              className="pl-8 pr-3 py-2 text-sm border border-slate-200 rounded-lg w-44 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>
      )}

      {/* 데스크톱 표 */}
      <div className="hidden md:block flex-1 overflow-auto border border-slate-200 rounded-xl">
        <table className="w-full text-sm border-collapse">
          <thead className="bg-slate-50 sticky top-0 z-10">
            <tr>
              {isMaster && <th className={thClass}>신청자</th>}
              <th className={thClass}>종류</th>
              <th className={thClass}>기간</th>
              <th className={thClass}>일수</th>
              <th className={thClass}>사유</th>
              <th className={thClass}>상태</th>
              <th className={thClass}>처리</th>
              <th className={thClass}>신청일</th>
              <th className={thClass}>관리</th>
            </tr>
          </thead>
          <tbody>
            {filteredRows.map((row) => (
              <tr
                key={row.id}
                className="border-b border-slate-100 hover:bg-blue-50 transition-colors"
              >
                {isMaster && (
                  <td className="px-3 py-3 text-slate-700 whitespace-nowrap">
                    {row.requester_name ?? "-"}
                    {row.requester_team ? ` · ${row.requester_team}` : ""}
                  </td>
                )}
                <td className="px-3 py-3 font-medium text-slate-900 whitespace-nowrap">
                  {row.leave_type}
                </td>
                <td className="px-3 py-3 text-slate-700 whitespace-nowrap">
                  {formatLeavePeriod(row.start_date, row.end_date)}
                </td>
                <td className="px-3 py-3 text-slate-700 whitespace-nowrap">
                  {formatLeaveDays(row.days)}
                </td>
                <td className="px-3 py-3 text-slate-700 min-w-[160px]">
                  <div className="line-clamp-2 whitespace-pre-wrap">{row.reason || "-"}</div>
                </td>
                <td className="px-3 py-3 whitespace-nowrap">
                  <span
                    className={`rounded-full px-2 py-1 text-xs font-semibold ${LEAVE_STATUS_STYLE[row.status]}`}
                  >
                    {row.status}
                  </span>
                </td>
                <td className="px-3 py-3 min-w-[120px]">{renderProcessed(row)}</td>
                <td className="px-3 py-3 text-slate-500 whitespace-nowrap">
                  {formatDate(row.created_at)}
                </td>
                <td className="px-3 py-3 whitespace-nowrap">{renderActions(row)}</td>
              </tr>
            ))}
            {filteredRows.length === 0 && (
              <tr>
                <td colSpan={isMaster ? 9 : 8} className="text-center text-slate-400 py-10">
                  데이터가 없습니다.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* 모바일 카드 */}
      <div className="md:hidden flex flex-col gap-2 overflow-auto">
        {filteredRows.map((row) => (
          <div key={row.id} className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <div className="font-semibold text-slate-900">
                {isMaster && (
                  <span className="mr-1.5">
                    {row.requester_name ?? "-"}
                    {row.requester_team ? ` · ${row.requester_team}` : ""}
                  </span>
                )}
                {row.leave_type}
              </div>
              <span
                className={`rounded-full px-2 py-1 text-xs font-semibold ${LEAVE_STATUS_STYLE[row.status]}`}
              >
                {row.status}
              </span>
            </div>
            <div className="mt-1 text-slate-700">
              {formatLeavePeriod(row.start_date, row.end_date)} · {formatLeaveDays(row.days)}
            </div>
            {row.reason && (
              <div className="mt-1 text-slate-600 whitespace-pre-wrap">{row.reason}</div>
            )}
            {(row.approver_name || row.approver_note) && (
              <div className="mt-1 text-xs">{renderProcessed(row)}</div>
            )}
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-xs text-slate-400">{formatDate(row.created_at)}</span>
              {renderActions(row)}
            </div>
          </div>
        ))}
        {filteredRows.length === 0 && (
          <div className="text-center text-slate-400 py-10">데이터가 없습니다.</div>
        )}
      </div>
    </div>
  );
}
