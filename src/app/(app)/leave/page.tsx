import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import LeaveClient from "./LeaveClient";
import type { LeaveRequest } from "./leaveRequest";

// 42P01: relation does not exist / PGRST205: PostgREST 스키마 캐시에 표가 없음.
// 165번 마이그레이션(leave_requests)이 아직 적용되지 않은 환경에서 쓴다.
function isMissingLeaveTable(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /leave_requests|schema cache|relation .* does not exist/i.test(error.message ?? "")
  );
}

export default async function LeavePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, name, role")
    .eq("id", user.id)
    .single();
  if (!profile) redirect("/login");

  // RLS가 본인 건(마스터는 전체)만 돌려준다.
  const { data: rows, error } = await supabase
    .from("leave_requests")
    .select("*")
    .order("start_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(300);

  const schemaMissing = isMissingLeaveTable(error);

  return (
    <div className="flex flex-col h-screen p-6 gap-4">
      <div>
        <h1 className="text-xl font-bold text-slate-900">연차 신청</h1>
        <p className="text-sm text-slate-500 mt-0.5">
          연차·반차를 신청하면 마스터가 승인합니다. 승인되면 일정 캘린더에 휴가로 등록됩니다.
        </p>
      </div>
      {error && !schemaMissing ? (
        <div className="text-red-500 text-sm">데이터를 불러오지 못했습니다: {error.message}</div>
      ) : (
        <LeaveClient
          rows={(rows ?? []) as LeaveRequest[]}
          profile={{ id: profile.id, name: profile.name, role: profile.role }}
          schemaMissing={schemaMissing}
        />
      )}
    </div>
  );
}
