"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  canDecideLeave,
  formatLeavePeriod,
  isHalfDay,
  isValidDate,
  leaveDays,
  LEAVE_TYPES,
  MAX_LEAVE_SPAN_DAYS,
  weekdaysBetween,
  type LeaveRequest,
  type LeaveRequestInput,
  type LeaveType,
} from "./leaveRequest";

// 42P01: relation does not exist / PGRST205: PostgREST 스키마 캐시에 표가 없음.
// 165번 마이그레이션(leave_requests)이 아직 적용되지 않은 환경에서 쓴다.
function isMissingLeaveTable(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    error.code === "42703" ||
    error.code === "PGRST204" ||
    /leave_request|schema cache|relation .* does not exist/i.test(error.message ?? "")
  );
}

const MISSING_TABLE_ERROR = "연차 신청 마이그레이션(supabase/165)이 아직 적용되지 않았습니다.";

interface CallerProfile {
  id: string;
  name: string;
  role: string;
  team: string | null;
}

async function requireCaller(): Promise<
  { ok: true; profile: CallerProfile } | { ok: false; error: string }
> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "로그인이 필요합니다." };

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, name, role, team")
    .eq("id", user.id)
    .single();
  if (!profile) return { ok: false, error: "프로필을 찾을 수 없습니다." };
  return { ok: true, profile: profile as CallerProfile };
}

function revalidateLeave() {
  revalidatePath("/leave");
  revalidatePath("/approvals");
  revalidatePath("/staff-schedules");
}

// 두 신청이 같은 날을 차지하는지. 같은 날 오전반차 + 오후반차는 겹치지 않는 것으로 본다.
function overlaps(
  a: { leave_type: LeaveType; start_date: string; end_date: string },
  b: { leave_type: LeaveType; start_date: string; end_date: string },
) {
  if (a.end_date < b.start_date || b.end_date < a.start_date) return false;
  if (isHalfDay(a.leave_type) && isHalfDay(b.leave_type) && a.leave_type !== b.leave_type) {
    return false;
  }
  return true;
}

export async function createLeaveRequest(
  input: LeaveRequestInput,
): Promise<{ error: string | null }> {
  const caller = await requireCaller();
  if (!caller.ok) return { error: caller.error };
  const { profile } = caller;

  const type = input.leave_type;
  if (!LEAVE_TYPES.includes(type)) return { error: "연차 종류를 선택해주세요." };
  const start = input.start_date.trim();
  const end = isHalfDay(type) ? start : input.end_date.trim();
  if (!isValidDate(start) || !isValidDate(end)) return { error: "날짜를 확인해주세요." };
  if (end < start) return { error: "종료일은 시작일보다 빠를 수 없습니다." };
  const span =
    (new Date(`${end}T00:00:00Z`).getTime() - new Date(`${start}T00:00:00Z`).getTime()) /
      86_400_000 +
    1;
  if (span > MAX_LEAVE_SPAN_DAYS) {
    return { error: `한 번에 ${MAX_LEAVE_SPAN_DAYS}일 이내로 신청해주세요.` };
  }
  const days = leaveDays(type, start, end);
  if (days <= 0) return { error: "고른 기간에 평일이 없습니다." };
  if (isHalfDay(type) && weekdaysBetween(start, end).length === 0) {
    return { error: "주말에는 반차를 신청할 수 없습니다." };
  }
  const reason = input.reason.trim();
  if (reason.length > 500) return { error: "사유는 500자 이내로 입력해주세요." };

  const admin = createAdminClient();

  // 이미 요청·승인된 신청과 날짜가 겹치면 막는다.
  const { data: existing, error: existingError } = await admin
    .from("leave_requests")
    .select("leave_type, start_date, end_date")
    .eq("requester_id", profile.id)
    .in("status", ["요청", "승인"])
    .lte("start_date", end)
    .gte("end_date", start);
  if (existingError) {
    if (isMissingLeaveTable(existingError)) return { error: MISSING_TABLE_ERROR };
    return { error: existingError.message };
  }
  const candidate = { leave_type: type, start_date: start, end_date: end };
  if (
    (existing ?? []).some((row) =>
      overlaps(row as { leave_type: LeaveType; start_date: string; end_date: string }, candidate),
    )
  ) {
    return { error: "같은 날짜에 이미 신청한 연차가 있습니다." };
  }

  const { error } = await admin.from("leave_requests").insert({
    requester_id: profile.id,
    requester_name: profile.name,
    requester_team: profile.team ?? null,
    leave_type: type,
    start_date: start,
    end_date: end,
    days,
    reason: reason || null,
    status: "요청",
  });
  if (error) {
    if (isMissingLeaveTable(error)) return { error: MISSING_TABLE_ERROR };
    return { error: error.message };
  }

  // 승인할 마스터에게 알림. 실패해도 신청은 이미 끝났으므로 되돌리지 않는다.
  const { data: masters } = await admin.from("profiles").select("id").eq("role", "master");
  const recipients = (masters ?? []).map((m) => m.id as string).filter((id) => id !== profile.id);
  if (recipients.length) {
    await admin.from("notifications").insert(
      recipients.map((userId) => ({
        user_id: userId,
        type: "leave_request",
        title: `연차 신청: ${profile.name} ${type}`,
        body: `${formatLeavePeriod(start, end)} · ${days}일${reason ? ` · ${reason}` : ""}`,
      })),
    );
  }

  revalidateLeave();
  return { error: null };
}

// 승인된 연차를 일정 캘린더에 '휴가'로 하루씩 넣는다. 캘린더는 시작일 칸에만 일정을 그리므로
// 기간 연차를 한 줄로 넣으면 둘째 날부터 안 보인다.
function scheduleRows(row: LeaveRequest) {
  const dates = isHalfDay(row.leave_type)
    ? [row.start_date]
    : weekdaysBetween(row.start_date, row.end_date);
  const [startTime, endTime, allDay] =
    row.leave_type === "오전반차"
      ? ["09:00", "13:00", false]
      : row.leave_type === "오후반차"
        ? ["14:00", "18:00", false]
        : ["00:00", "23:59", true];
  return dates.map((date) => ({
    // 캘린더가 일정 앞에 등록자 이름을 붙여 보여주므로 제목에는 종류만 둔다.
    title: row.leave_type,
    category: "휴가",
    starts_at: `${date}T${startTime}:00+09:00`,
    ends_at: `${date}T${endTime}:00+09:00`,
    all_day: allDay,
    memo: row.reason,
    created_by: row.requester_id,
    created_by_name: row.requester_name,
    leave_request_id: row.id,
  }));
}

export async function decideLeaveRequest(
  id: string,
  decision: "승인" | "반려",
  note: string,
): Promise<{ error: string | null }> {
  const caller = await requireCaller();
  if (!caller.ok) return { error: caller.error };
  const { profile } = caller;
  if (!canDecideLeave(profile.role)) return { error: "마스터만 승인할 수 있습니다." };
  if (decision !== "승인" && decision !== "반려") return { error: "잘못된 처리입니다." };

  const trimmedNote = note.trim();
  if (decision === "반려" && !trimmedNote) return { error: "반려 사유를 입력해주세요." };
  if (trimmedNote.length > 500) return { error: "메모는 500자 이내로 입력해주세요." };

  const admin = createAdminClient();
  // 요청 상태일 때만 바꾼다 — 두 사람이 동시에 눌러도 한 번만 처리된다.
  const { data, error } = await admin
    .from("leave_requests")
    .update({
      status: decision,
      approver_id: profile.id,
      approver_name: profile.name,
      decided_at: new Date().toISOString(),
      approver_note: trimmedNote || null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("status", "요청")
    .select()
    .maybeSingle();
  if (error) {
    if (isMissingLeaveTable(error)) return { error: MISSING_TABLE_ERROR };
    return { error: error.message };
  }
  if (!data) return { error: "이미 처리된 신청입니다." };
  const row = data as LeaveRequest;

  if (decision === "승인") {
    const rows = scheduleRows(row);
    const { data: inserted, error: scheduleError } = await admin
      .from("staff_schedules")
      .insert(rows)
      .select("id");
    if (scheduleError) {
      // 캘린더에 못 넣었으면 승인도 되돌린다 — 승인됐는데 캘린더에 없는 어중간한 상태를 막는다.
      await admin
        .from("leave_requests")
        .update({
          status: "요청",
          approver_id: null,
          approver_name: null,
          decided_at: null,
          approver_note: null,
        })
        .eq("id", id);
      if (isMissingLeaveTable(scheduleError)) return { error: MISSING_TABLE_ERROR };
      return { error: `일정 캘린더 등록에 실패해 승인하지 않았습니다: ${scheduleError.message}` };
    }
    if (row.requester_id && inserted?.length) {
      await admin
        .from("staff_schedule_participants")
        .insert(inserted.map((s) => ({ schedule_id: s.id, user_id: row.requester_id })));
    }
  }

  if (row.requester_id && row.requester_id !== profile.id) {
    await admin.from("notifications").insert({
      user_id: row.requester_id,
      type: "leave_request",
      title: `연차 ${decision}: ${row.leave_type} ${formatLeavePeriod(row.start_date, row.end_date)}`,
      body: trimmedNote || `${profile.name}님이 ${decision} 처리했습니다.`,
    });
  }

  revalidateLeave();
  return { error: null };
}

// 신청자는 승인 전(요청)까지만 거둘 수 있다. 마스터는 승인된 건도 취소할 수 있고,
// 그때 캘린더에 들어간 휴가 일정도 함께 지운다.
export async function cancelLeaveRequest(id: string): Promise<{ error: string | null }> {
  const caller = await requireCaller();
  if (!caller.ok) return { error: caller.error };
  const { profile } = caller;
  const isMaster = canDecideLeave(profile.role);

  const admin = createAdminClient();
  const { data: existing, error: fetchError } = await admin
    .from("leave_requests")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (fetchError) {
    if (isMissingLeaveTable(fetchError)) return { error: MISSING_TABLE_ERROR };
    return { error: fetchError.message };
  }
  if (!existing) return { error: "연차 신청을 찾을 수 없습니다." };
  const row = existing as LeaveRequest;

  const isOwner = row.requester_id === profile.id;
  const allowed = isMaster
    ? row.status === "요청" || row.status === "승인"
    : isOwner && row.status === "요청";
  if (!allowed) {
    return {
      error:
        row.status === "승인"
          ? "승인된 연차는 마스터에게 취소를 요청해주세요."
          : "취소할 수 없는 신청입니다.",
    };
  }

  const { data: updated, error } = await admin
    .from("leave_requests")
    .update({ status: "취소", updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", row.status)
    .select("id")
    .maybeSingle();
  if (error) return { error: error.message };
  if (!updated) return { error: "이미 처리된 신청입니다." };

  if (row.status === "승인") {
    await admin.from("staff_schedules").delete().eq("leave_request_id", id);
  }

  if (!isOwner && row.requester_id) {
    await admin.from("notifications").insert({
      user_id: row.requester_id,
      type: "leave_request",
      title: `연차 취소: ${row.leave_type} ${formatLeavePeriod(row.start_date, row.end_date)}`,
      body: `${profile.name}님이 취소 처리했습니다.`,
    });
  }

  revalidateLeave();
  return { error: null };
}
