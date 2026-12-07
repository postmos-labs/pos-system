// 연차 신청 — 직원이 연차·반차를 올리고 마스터가 승인한다.
// 종류·상태 값은 DB CHECK(supabase/165)와 같이 간다. 한쪽만 바꾸면 저장이 실패한다.

export const LEAVE_TYPES = ["연차", "오전반차", "오후반차"] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];

export const LEAVE_STATUSES = ["요청", "승인", "반려", "취소"] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];

export const LEAVE_STATUS_STYLE: Record<LeaveStatus, string> = {
  요청: "bg-amber-100 text-amber-700",
  승인: "bg-emerald-100 text-emerald-700",
  반려: "bg-red-100 text-red-700",
  취소: "bg-slate-100 text-slate-500",
};

export interface LeaveRequest {
  id: string;
  requester_id: string | null;
  requester_name: string | null;
  requester_team: string | null;
  leave_type: LeaveType;
  /** YYYY-MM-DD */
  start_date: string;
  /** YYYY-MM-DD */
  end_date: string;
  days: number;
  reason: string | null;
  status: LeaveStatus;
  approver_id: string | null;
  approver_name: string | null;
  decided_at: string | null;
  approver_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface LeaveRequestInput {
  leave_type: LeaveType;
  /** YYYY-MM-DD */
  start_date: string;
  /** YYYY-MM-DD — 반차는 start_date와 같게 보낸다 */
  end_date: string;
  reason: string;
}

/** 승인·반려, 승인 건 취소, 전체 내역 보기 — 마스터만 */
export function canDecideLeave(role?: string | null): boolean {
  return role === "master";
}

export function isHalfDay(type: LeaveType): boolean {
  return type !== "연차";
}

/** 한 번에 신청할 수 있는 최대 기간(달력 일수) */
export const MAX_LEAVE_SPAN_DAYS = 31;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** start~end 사이 평일(월~금) 날짜 목록. 공휴일은 따로 빼지 않는다. */
export function weekdaysBetween(start: string, end: string): string[] {
  const result: string[] = [];
  const cur = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (cur.getTime() <= last.getTime()) {
    const dow = cur.getUTCDay();
    if (dow !== 0 && dow !== 6) result.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return result;
}

/** 사용일수 — 연차는 평일 수, 반차는 0.5 */
export function leaveDays(type: LeaveType, start: string, end: string): number {
  if (isHalfDay(type)) return 0.5;
  return weekdaysBetween(start, end).length;
}

/** "12.08(월)" 또는 "12.08(월) ~ 12.10(수)" */
export function formatLeavePeriod(start: string, end: string): string {
  const fmt = (v: string) => {
    const d = new Date(`${v}T00:00:00Z`);
    const dow = ["일", "월", "화", "수", "목", "금", "토"][d.getUTCDay()];
    return `${v.slice(5, 7)}.${v.slice(8, 10)}(${dow})`;
  };
  return start === end ? fmt(start) : `${fmt(start)} ~ ${fmt(end)}`;
}

/** 일수 표시 — 1 → "1일", 0.5 → "0.5일" */
export function formatLeaveDays(days: number): string {
  return `${Number(days)}일`;
}
