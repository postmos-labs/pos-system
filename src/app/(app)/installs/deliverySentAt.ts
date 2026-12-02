import type { SupabaseClient } from "@supabase/supabase-js";

// 택배발송 탭 "발송완료" 배지에 붙일 시각 — 설치건별로 언제 택배발송 처리됐는지.
// 현장에서 택배발송 승인요청을 올린 시각(step_approval_requested)을 쓴다. 송장을 넣고 실제로 보낸
// 시각이라서다. 승인이 늦으면 승인 시각은 실제 발송일보다 밀린다(가맹점 360 설치완료와 같은 기준).
// 승인 없이 바로 상태를 바꾼 건은 상태가 바뀐 시각을 쓴다. 기록을 못 읽으면 빈 객체 — 배지만 시각 없이 뜬다.
export async function fetchDeliverySentAt(
  supabase: SupabaseClient,
  installationIds: string[],
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  if (installationIds.length === 0) return result;
  try {
    const { data, error } = await supabase
      .from("installation_activity_logs")
      .select("installation_id, action, created_at")
      .in("installation_id", installationIds)
      .eq("to_status", "delivery_sent")
      .in("action", ["step_approval_requested", "status_changed", "step_final_approved"])
      .order("created_at", { ascending: true });
    if (error || !data) return result;

    const requested: Record<string, string> = {};
    const changed: Record<string, string> = {};
    for (const log of data as { installation_id: string; action: string; created_at: string }[]) {
      if (log.action === "step_approval_requested") requested[log.installation_id] = log.created_at;
      else changed[log.installation_id] = log.created_at;
    }
    for (const id of installationIds) {
      const at = requested[id] ?? changed[id];
      if (at) result[id] = at;
    }
  } catch {
    return {};
  }
  return result;
}
