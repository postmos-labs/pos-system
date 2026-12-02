"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireDeletePermission } from "@/lib/auth/require-admin";
import { createClient } from "@/lib/supabase/server";
import { sendApprovedInstallNotification } from "@/lib/installNotifications";
import { appendApprovalNote, parseApprovalNotes, validateApprovalNote } from "@/lib/approvalNotes";
import { recordDeletions } from "@/lib/deletionLog";
import {
  INSTALL_METHOD_LABEL,
  deliveryTypeForMethod,
  flowDeliveryType,
  installMethodOf,
  isInstallMethod,
  isMissingInstallMethodColumn,
  isMissingShipmentColumn,
  isShippingFlow,
  type InstallMethod,
} from "@/lib/installMethod";
import {
  canApproveFirstBy,
  canApproveFinalBy,
  skipsFirstApproval,
  canForceCompleteBy,
  INSTALL_APPROVER_ROLES,
} from "@/lib/auth/installApproval";
import {
  formatDeliveryNoteLine,
  type DeliveryChecklist,
  type DeliveryChecklistItem,
} from "./deliveryChecklist";

const INSTALL_STATUSES = new Set([
  "received",
  "preparing",
  "scheduled",
  "in_transit",
  "delivery_sent",
  "completed",
  "rejected",
  "canceled",
]);
const APPROVAL_STATUSES = new Set(["preparing", "scheduled", "delivery_sent", "completed"]);
const APPROVAL_STATUS_LABEL: Record<string, string> = {
  preparing: "제품준비",
  scheduled: "일정확정",
  in_transit: "출발",
  delivery_sent: "택배발송",
  completed: "완료",
};

async function getInstallationEditor() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "로그인이 필요합니다." as const };

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, name, role, approval_role, position")
    .eq("id", user.id)
    .single();
  if (!profile || !["tech", "cs", "admin", "master"].includes(profile.role)) {
    return { error: "설치건 변경 권한이 없습니다." as const };
  }
  return { user, profile };
}

const POST_HISTORY_STATUSES = new Set(["completed", "delivery_sent"]);

function isMissingInstallationPostHistoryTable(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /installation_post_history|schema cache|relation .* does not exist/i.test(error.message ?? "")
  );
}

// 완료 시 재고 차감. 147번 이후엔 이력 유형(p_log_type)을 넘기고, 그 전(함수 인자 불일치 42883)이면 예전 인자로 다시 부른다.
// 택배 건은 확정 장비를 비고에 한 줄로 남겨 나중에 A/S·재출고 때 무엇이 나갔는지 바로 본다.
async function deductInventoryForCompletion(
  admin: ReturnType<typeof createAdminClient>,
  installation: {
    id: string;
    customer_name: string | null;
    delivery_type?: string | null;
    franchise_application_id?: string | null;
    items: unknown;
    notes?: string | null;
  },
  // 발송완료 시점에 이미 깎은 건은 상태만 완료로 넘길 때 또 깎지 않는다.
  options?: { skipIfAlreadyShipped?: boolean },
): Promise<string | null> {
  let inventoryWarning: string | null = null;

  if (options?.skipIfAlreadyShipped) {
    const { data: shipped, error: shippedError } = await admin
      .from("installations")
      .select("shipment_completed_at")
      .eq("id", installation.id)
      .maybeSingle();
    // 163 적용 전에는 칸이 없어 오류가 난다. 그때는 그냥 차감한다.
    if (!shippedError && shipped?.shipment_completed_at) return null;
  }

  const { data: merchantRow } = installation.franchise_application_id
    ? await admin
        .from("merchants")
        .select("id, business_name")
        .eq("franchise_application_id", installation.franchise_application_id)
        .limit(1)
        .maybeSingle()
    : { data: null };

  const isDelivery = installation.delivery_type === "delivery";
  const note = isDelivery
    ? `택배출고 자동차감 (${installation.customer_name ?? "미입력"})`
    : `설치완료 자동차감 (${installation.customer_name ?? "미입력"})`;
  const rpcArgs = {
    p_items: installation.items,
    p_install_id: installation.id,
    p_note: note,
    p_merchant_id: merchantRow?.id ?? null,
    p_merchant_name: merchantRow?.business_name ?? installation.customer_name ?? null,
  };

  const isSignatureMismatch = (e: { code?: string; message?: string } | null) =>
    !!e &&
    (e.code === "42883" ||
      e.code === "PGRST202" ||
      /function .* does not exist|schema cache/i.test(e.message ?? ""));

  let { data: unmatched, error: deductError } = await admin.rpc("deduct_inventory_on_install", {
    ...rpcArgs,
    p_log_type: isDelivery ? "delivery_out" : "install_out",
  });
  if (deductError && isSignatureMismatch(deductError)) {
    ({ data: unmatched, error: deductError } = await admin.rpc(
      "deduct_inventory_on_install",
      rpcArgs,
    ));
  }

  if (deductError) {
    inventoryWarning = "재고 자동차감에 실패했습니다: " + deductError.message;
  } else {
    if (Array.isArray(unmatched) && unmatched.length > 0) {
      const names = unmatched
        .map((row: { unmatched_name: string }) => row.unmatched_name)
        .filter(Boolean);
      if (names.length > 0) {
        inventoryWarning = "재고에서 찾지 못해 차감되지 않은 품목: " + names.join(", ");
      }
    }
    if (isDelivery && Array.isArray(installation.items)) {
      const noteLine = formatDeliveryNoteLine(
        installation.items as { name: string; quantity: number }[],
      );
      if (noteLine && !(installation.notes ?? "").includes(noteLine)) {
        const nextNotes = installation.notes ? `${installation.notes}\n${noteLine}` : noteLine;
        const { error: notesError } = await admin
          .from("installations")
          .update({ notes: nextNotes })
          .eq("id", installation.id);
        if (notesError) {
          inventoryWarning = inventoryWarning
            ? `${inventoryWarning} / 비고 기록 실패: ${notesError.message}`
            : `비고 기록 실패: ${notesError.message}`;
        }
      }
    }
  }

  return inventoryWarning;
}

export type InstallationPostHistoryRecord = {
  id: string;
  installation_id: string;
  merchant_id: string | null;
  content: string;
  created_by: string | null;
  created_at: string;
  creator?: { name: string } | { name: string }[] | null;
};

export async function getInstallationPostHistory(installationId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !installationId)
    return { data: [] as InstallationPostHistoryRecord[], available: true };

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("installation_post_history")
    .select(
      "id,installation_id,merchant_id,content,created_by,created_at,creator:profiles!installation_post_history_created_by_fkey(name)",
    )
    .eq("installation_id", installationId)
    .order("created_at", { ascending: false });

  if (error) {
    if (isMissingInstallationPostHistoryTable(error)) {
      return { data: [] as InstallationPostHistoryRecord[], available: false };
    }
    console.error("설치 후 히스토리 조회 실패:", error.message);
    return { data: [] as InstallationPostHistoryRecord[], available: true };
  }

  return {
    data: (data ?? []) as InstallationPostHistoryRecord[],
    available: true,
  };
}

export async function addInstallationPostHistory(input: {
  installationId: string;
  content: string;
}) {
  const editor = await getInstallationEditor();
  if ("error" in editor) return { error: editor.error, skipped: false, history: null };

  const content = input.content.trim();
  if (!input.installationId || !content) {
    return { error: "메모 내용을 입력해주세요.", skipped: false, history: null };
  }
  if (content.length > 2000) {
    return { error: "메모는 2,000자 이하로 입력해주세요.", skipped: false, history: null };
  }

  const admin = createAdminClient();
  const { data: installation, error: installationError } = await admin
    .from("installations")
    .select("status,franchise_application_id")
    .eq("id", input.installationId)
    .single();
  if (installationError || !installation) {
    return {
      error: installationError?.message ?? "설치건을 찾을 수 없습니다.",
      skipped: false,
      history: null,
    };
  }
  if (!POST_HISTORY_STATUSES.has(installation.status)) {
    return {
      error: "설치완료 또는 택배발송 이후에만 메모를 추가할 수 있습니다.",
      skipped: false,
      history: null,
    };
  }

  let merchantId: string | null = null;
  if (installation.franchise_application_id) {
    const { data: merchant } = await admin
      .from("merchants")
      .select("id")
      .eq("franchise_application_id", installation.franchise_application_id)
      .maybeSingle();
    merchantId = merchant?.id ?? null;
  }

  const { data: history, error: insertError } = await admin
    .from("installation_post_history")
    .insert({
      installation_id: input.installationId,
      merchant_id: merchantId,
      content,
      created_by: editor.user.id,
    })
    .select(
      "id,installation_id,merchant_id,content,created_by,created_at,creator:profiles!installation_post_history_created_by_fkey(name)",
    )
    .single();

  if (insertError) {
    if (isMissingInstallationPostHistoryTable(insertError)) {
      return { error: null, skipped: true, history: null };
    }
    return { error: insertError.message, skipped: false, history: null };
  }

  revalidatePath("/installs");
  revalidatePath("/merchants");
  return {
    error: null,
    skipped: false,
    history: history as InstallationPostHistoryRecord,
  };
}

export async function createInstallation(input: {
  customerName: string;
  contactName?: string | null;
  customerPhone: string | null;
  address?: string | null;
  assignedTo: string | null;
  notes: string | null;
  items: { name: string; quantity: number }[];
  deliveryType: string;
  scheduledDate?: string | null;
  scheduledTime?: string | null;
  installMethod?: InstallMethod | null;
}) {
  const editor = await getInstallationEditor();
  if ("error" in editor) return { error: editor.error, installation: null };
  if (!input.customerName.trim()) return { error: "상호명을 입력해주세요.", installation: null };
  if (!["install", "delivery", "as", "name_change", "transfer"].includes(input.deliveryType)) {
    return { error: "잘못된 작업 유형입니다.", installation: null };
  }

  const installMethod = isInstallMethod(input.installMethod) ? input.installMethod : null;
  const deliveryType =
    installMethod && ["install", "delivery", "transfer"].includes(input.deliveryType)
      ? deliveryTypeForMethod(input.deliveryType, installMethod)
      : input.deliveryType;

  const admin = createAdminClient();
  const insertValues: Record<string, unknown> = {
    customer_name: input.customerName.trim(),
    contact_name: input.contactName?.trim() || null,
    customer_phone: input.customerPhone,
    address: input.address?.trim() || null,
    assigned_to: input.assignedTo,
    notes: input.notes,
    items: input.items,
    delivery_type: deliveryType,
    scheduled_date: input.scheduledDate || null,
    scheduled_time: input.scheduledTime || null,
    created_by: editor.user.id,
    status: "received",
    sort_order: Date.now(),
  };
  let { data: installation, error: insertError } = await admin
    .from("installations")
    .insert(installMethod ? { ...insertValues, install_method: installMethod } : insertValues)
    .select("*")
    .single();
  // 160 마이그레이션 전: 외부기사는 저장할 곳이 없어 막고, 나머지는 방식 칸 없이 다시 등록한다.
  if (installMethod && isMissingInstallMethodColumn(insertError)) {
    if (installMethod === "external") {
      return {
        error: "외부기사 방식은 supabase/160 마이그레이션 후 등록할 수 있습니다.",
        installation: null,
      };
    }
    ({ data: installation, error: insertError } = await admin
      .from("installations")
      .insert(insertValues)
      .select("*")
      .single());
  }
  if (insertError || !installation)
    return { error: insertError?.message ?? "설치건 등록에 실패했습니다.", installation: null };

  const { error: logError } = await admin.from("installation_activity_logs").insert({
    installation_id: installation.id,
    user_id: editor.user.id,
    action: "created",
    to_status: "received",
    to_assigned_to: input.assignedTo,
    details: { delivery_type: deliveryType },
  });
  if (logError) {
    await admin.from("installations").delete().eq("id", installation.id);
    return {
      error: "감사 로그 저장에 실패해 등록을 취소했습니다: " + logError.message,
      installation: null,
    };
  }
  revalidatePath("/installs");
  revalidatePath("/calendar");
  return { error: null, installation };
}

// 취소 사유를 히스토리 창이 읽는 메모 스탬프 형식([이름 YYYY. MM. DD. HH:mm])으로 비고 끝에 덧붙인다.
// 덮어쓰지 않는 이유: 이관 때 넘어온 가맹접수 비고가 지워지면 왜 설치를 잡았는지 근거가 사라진다.
function appendCancelReason(current: string | null, userName: string | null, reason: string) {
  const stamp = new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date());
  const line = `[${userName?.trim() || "사용자"} ${stamp}] 취소 사유: ${reason.trim()}`;
  const base = (current ?? "").trim();
  return base
    ? `${base}
${line}`
    : line;
}

export async function changeInstallationStatus(input: {
  installationId: string;
  status: string;
  scheduledDate?: string;
  scheduledTime?: string;
  eta?: string;
  skipNotify?: boolean;
  notes?: string;
}) {
  const editor = await getInstallationEditor();
  if ("error" in editor) return { error: editor.error, notificationError: null };
  if (!INSTALL_STATUSES.has(input.status) || input.status === "completed") {
    return { error: "잘못된 상태 변경 요청입니다.", notificationError: null };
  }
  if (APPROVAL_STATUSES.has(input.status)) {
    return { error: "이 단계는 승인요청 후 실장 최종 승인이 필요합니다.", notificationError: null };
  }
  if (input.status === "canceled" && !(input.notes ?? "").trim()) {
    return { error: "취소 사유를 입력해주세요.", notificationError: null };
  }
  if (input.status === "scheduled" && !input.scheduledDate) {
    return { error: "일정 날짜가 필요합니다.", notificationError: null };
  }

  const admin = createAdminClient();
  const { data: installation, error: lookupError } = await admin
    .from("installations")
    .select("status, scheduled_date, scheduled_time, notes")
    .eq("id", input.installationId)
    .single();
  if (lookupError || !installation)
    return { error: lookupError?.message ?? "설치건을 찾을 수 없습니다.", notificationError: null };

  const values: Record<string, string | null> = {
    status: input.status,
    updated_at: new Date().toISOString(),
  };
  if (input.status === "scheduled") {
    values.scheduled_date = input.scheduledDate!;
    values.scheduled_time = input.scheduledTime || null;
  }
  if (input.status === "rejected") values.notes = input.notes ?? "";
  if (input.status === "canceled") {
    values.notes = appendCancelReason(installation.notes, editor.profile.name, input.notes ?? "");
  }

  const { data: updated, error: updateError } = await admin
    .from("installations")
    .update(values)
    .eq("id", input.installationId)
    .eq("status", installation.status)
    .select("id")
    .maybeSingle();
  if (updateError || !updated)
    return {
      error: updateError?.message ?? "다른 사용자가 먼저 상태를 변경했습니다.",
      notificationError: null,
    };

  const { error: logError } = await admin.from("installation_activity_logs").insert({
    installation_id: input.installationId,
    user_id: editor.user.id,
    action: "status_changed",
    from_status: installation.status,
    to_status: input.status,
    details: {
      ...(input.eta ? { eta: input.eta } : {}),
      ...(input.status === "scheduled"
        ? { scheduled_date: input.scheduledDate, scheduled_time: input.scheduledTime }
        : {}),
      ...(input.status === "rejected" || input.status === "canceled"
        ? { reason: input.notes ?? "" }
        : {}),
    },
  });
  if (logError) {
    await admin
      .from("installations")
      .update({
        status: installation.status,
        scheduled_date: installation.scheduled_date,
        scheduled_time: installation.scheduled_time,
        notes: installation.notes,
        updated_at: new Date().toISOString(),
      })
      .eq("id", input.installationId)
      .eq("status", input.status);
    return {
      error: "감사 로그 저장에 실패해 상태 변경을 취소했습니다: " + logError.message,
      notificationError: null,
    };
  }

  const notification = input.skipNotify
    ? { error: null }
    : await sendApprovedInstallNotification({
        installationId: input.installationId,
        status: input.status,
        userId: editor.user.id,
        eta: input.eta,
      });
  revalidatePath("/installs");
  revalidatePath("/installs/mine");
  revalidatePath("/calendar");
  // 취소는 비고에 사유 줄을 덧붙이므로, 화면이 저장된 값을 그대로 반영하도록 돌려준다.
  return { error: null, notificationError: notification.error, notes: values.notes ?? null };
}

const SHIPMENT_REVALIDATE_PATHS = [
  "/installs",
  "/installs/delivery",
  "/installs/mine",
  "/calendar",
];

// 택배 흐름(자가설치·외부기사) 건의 [택배발송] — 발송완료 표시만 남기고 재고를 차감한다.
// 상태는 그대로 두고 shipment_completed_at만 찍어, 목록의 방식 옆에 "발송완료" 표시가 붙게 한다.
// 자가설치만 고객에게 택배발송 알림톡을 보내고, 외부기사는 보내지 않는다.
export async function completeShipment(input: {
  installationId: string;
  trackingNumber?: string | null;
}): Promise<{
  error: string | null;
  inventoryWarning?: string | null;
  notificationError?: string | null;
  trackingNumber?: string | null;
  shipmentCompletedAt?: string | null;
}> {
  const editor = await getInstallationEditor();
  if ("error" in editor) return { error: editor.error ?? "권한이 없습니다." };

  const admin = createAdminClient();
  // 칼럼을 나열하면 160 적용 전에 오류가 나므로 전체를 조회한다.
  const { data: row, error: lookupError } = await admin
    .from("installations")
    .select("*")
    .eq("id", input.installationId)
    .single();
  if (lookupError || !row) return { error: lookupError?.message ?? "설치건을 찾을 수 없습니다." };

  if (!isShippingFlow(row)) {
    return { error: "택배로 보내는 건(자가설치·외부기사)만 택배발송 처리할 수 있습니다." };
  }
  if (row.shipment_completed_at) return { error: "이미 발송완료 처리된 건입니다." };
  if (row.status === "completed") return { error: "이미 완료된 건입니다." };
  if (row.status === "canceled") return { error: "취소된 건은 택배발송 처리할 수 없습니다." };
  if (row.status === "rejected") return { error: "반려된 건은 택배발송 처리할 수 없습니다." };

  const { data: pending, error: pendingError } = await admin
    .from("installation_completion_approvals")
    .select("id")
    .eq("installation_id", input.installationId)
    .in("status", ["requested", "responsible_approved"])
    .limit(1);
  if (pendingError) return { error: pendingError.message };
  if (pending && pending.length > 0) {
    return { error: "승인 대기 중인 요청이 있습니다. 승인 처리 후 다시 시도해주세요." };
  }

  const trackingNumber = input.trackingNumber?.trim() || row.tracking_number || null;
  const shippedAt = new Date().toISOString();
  const { data: updated, error: updateError } = await admin
    .from("installations")
    .update({
      tracking_number: trackingNumber,
      shipment_completed_at: shippedAt,
      updated_at: shippedAt,
    })
    .eq("id", input.installationId)
    .eq("status", row.status)
    .is("shipment_completed_at", null)
    .select("id");
  if (updateError) {
    if (isMissingShipmentColumn(updateError)) {
      return {
        error: "발송완료 표시 칸이 아직 없습니다. supabase/163 마이그레이션을 실행해 주세요.",
      };
    }
    return { error: updateError.message };
  }
  if (!updated || updated.length === 0) {
    return { error: "다른 사람이 먼저 처리했습니다. 새로고침해 주세요." };
  }

  const { error: logError } = await admin.from("installation_activity_logs").insert({
    installation_id: input.installationId,
    user_id: editor.user.id,
    action: "status_changed",
    from_status: row.status,
    to_status: row.status,
    details: {
      source: "shipment",
      tracking_number: trackingNumber,
      shipment_completed_at: shippedAt,
    },
  });
  if (logError) {
    await admin
      .from("installations")
      .update({
        tracking_number: row.tracking_number ?? null,
        shipment_completed_at: row.shipment_completed_at ?? null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", input.installationId);
    return { error: "감사 로그 저장에 실패해 택배발송 처리를 취소했습니다: " + logError.message };
  }

  // 전환 건도 택배 흐름이면 택배출고로 차감·기록되도록 구분값을 맞춰 넘긴다.
  const inventoryWarning = await deductInventoryForCompletion(admin, {
    ...row,
    delivery_type: flowDeliveryType(row),
  });

  let notificationError: string | null = null;
  if (installMethodOf(row) === "self" && trackingNumber) {
    const notification = await sendApprovedInstallNotification({
      installationId: input.installationId,
      status: "delivery_sent",
      userId: editor.user.id,
      requireStatusMatch: false,
    });
    notificationError = notification.error;
  }

  for (const path of SHIPMENT_REVALIDATE_PATHS) revalidatePath(path);
  return {
    error: null,
    inventoryWarning,
    notificationError,
    trackingNumber,
    shipmentCompletedAt: shippedAt,
  };
}

// 접수·제품준비 단계의 설치·전환 건에서 설치 방식(방문/자가/외부기사)을 바꾼다.
// 방식은 install_method에만 적는다. delivery_type은 그대로 두어 설치관리에서 바꾼 건이
// 택배발송 탭으로 넘어가지 않고 보던 자리에 남게 한다(탭 소속은 delivery_type이 정한다).
export async function setInstallMethod(input: {
  installationId: string;
  method: InstallMethod;
}): Promise<{ error: string | null; installMethod?: InstallMethod }> {
  const editor = await getInstallationEditor();
  if ("error" in editor) return { error: editor.error ?? "권한이 없습니다." };
  if (!isInstallMethod(input.method)) return { error: "잘못된 설치 방식입니다." };

  const admin = createAdminClient();
  const { data: row, error: lookupError } = await admin
    .from("installations")
    .select("*")
    .eq("id", input.installationId)
    .single();
  if (lookupError || !row) return { error: lookupError?.message ?? "설치건을 찾을 수 없습니다." };

  if (!["install", "delivery", "transfer"].includes(row.delivery_type ?? "install")) {
    return { error: "설치·전환 건만 설치 방식을 바꿀 수 있습니다." };
  }
  if (!["received", "preparing"].includes(row.status)) {
    return { error: "접수·제품준비 단계에서만 설치 방식을 바꿀 수 있습니다." };
  }

  const { data: pending, error: pendingError } = await admin
    .from("installation_completion_approvals")
    .select("id")
    .eq("installation_id", input.installationId)
    .in("status", ["requested", "responsible_approved"])
    .limit(1);
  if (pendingError) return { error: pendingError.message };
  if (pending && pending.length > 0) {
    return { error: "승인 대기 중인 요청이 있습니다. 승인 처리 후 다시 시도해주세요." };
  }

  const previousMethod = installMethodOf(row);
  const { error: updateError } = await admin
    .from("installations")
    .update({ install_method: input.method })
    .eq("id", input.installationId);
  if (updateError) {
    if (isMissingInstallMethodColumn(updateError)) {
      return { error: "설치 방식 칸이 아직 없습니다. supabase/160 마이그레이션을 실행해 주세요." };
    }
    return { error: updateError.message };
  }

  const { error: logError } = await admin.from("installation_activity_logs").insert({
    installation_id: input.installationId,
    user_id: editor.user.id,
    action: "status_changed",
    from_status: null,
    to_status: null,
    details: {
      source: "install_method",
      from: previousMethod,
      to: input.method,
      reason: `설치 방식 변경: ${previousMethod ? INSTALL_METHOD_LABEL[previousMethod] : "없음"} → ${INSTALL_METHOD_LABEL[input.method]}`,
    },
  });
  if (logError) {
    await admin
      .from("installations")
      .update({ install_method: row.install_method ?? null })
      .eq("id", input.installationId);
    return { error: "감사 로그 저장에 실패해 설치 방식 변경을 취소했습니다: " + logError.message };
  }

  for (const path of SHIPMENT_REVALIDATE_PATHS) revalidatePath(path);
  return { error: null, installMethod: input.method };
}

export async function sendInstallTransitNotice(installationId: string, eta?: string) {
  const editor = await getInstallationEditor();
  if ("error" in editor) return { error: editor.error };

  const result = await sendApprovedInstallNotification({
    installationId,
    status: "in_transit",
    userId: editor.user.id,
    eta,
    requireStatusMatch: false,
  });
  return { error: result.error };
}

export async function changeInstallationAssignment(
  installationId: string,
  assignedTo: string | null,
) {
  const editor = await getInstallationEditor();
  if ("error" in editor) return { error: editor.error };

  const admin = createAdminClient();
  const { data: installation, error: lookupError } = await admin
    .from("installations")
    .select("assigned_to")
    .eq("id", installationId)
    .single();
  if (lookupError || !installation)
    return { error: lookupError?.message ?? "설치건을 찾을 수 없습니다." };

  let updateQuery = admin
    .from("installations")
    .update({ assigned_to: assignedTo, updated_at: new Date().toISOString() })
    .eq("id", installationId);
  updateQuery = installation.assigned_to
    ? updateQuery.eq("assigned_to", installation.assigned_to)
    : updateQuery.is("assigned_to", null);
  const { data: updated, error: updateError } = await updateQuery.select("id").maybeSingle();
  if (updateError || !updated)
    return { error: updateError?.message ?? "담당자가 이미 변경됐습니다." };

  const { error: logError } = await admin.from("installation_activity_logs").insert({
    installation_id: installationId,
    user_id: editor.user.id,
    action: "assignment_changed",
    from_assigned_to: installation.assigned_to,
    to_assigned_to: assignedTo,
  });
  if (logError) {
    let rollbackQuery = admin
      .from("installations")
      .update({ assigned_to: installation.assigned_to })
      .eq("id", installationId);
    rollbackQuery = assignedTo
      ? rollbackQuery.eq("assigned_to", assignedTo)
      : rollbackQuery.is("assigned_to", null);
    await rollbackQuery;
    return { error: "감사 로그 저장에 실패해 배정 변경을 취소했습니다: " + logError.message };
  }
  revalidatePath("/installs");
  revalidatePath("/installs/mine");
  revalidatePath("/calendar");
  return { error: null };
}

export async function requestInstallationStatusApproval(input: {
  installationId: string;
  targetStatus: string;
  scheduledDate?: string;
  scheduledTime?: string;
  eta?: string;
  skipNotify?: boolean;
  note: string;
  // 기사가 완료 전 확인한 체크리스트. 승인자가 무엇을 확인하고 올렸는지 볼 수 있도록 함께 남긴다.
  checklist?: { label: string; checked: boolean }[];
}) {
  if (validateApprovalNote(input.note) === null) {
    return { error: "비고는 2,000자 이하로 입력해주세요.", approvalId: null, approvalStatus: null };
  }
  const editor = await getInstallationEditor();
  if ("error" in editor) return { error: editor.error, approvalId: null, approvalStatus: null };
  if (!["tech", "admin", "master"].includes(editor.profile.role)) {
    return {
      error: "기술지원팀만 단계 승인을 요청할 수 있습니다.",
      approvalId: null,
      approvalStatus: null,
    };
  }
  if (!APPROVAL_STATUSES.has(input.targetStatus)) {
    return { error: "승인을 요청할 수 없는 상태입니다.", approvalId: null, approvalStatus: null };
  }
  if (input.targetStatus === "scheduled" && !input.scheduledDate) {
    return { error: "일정 날짜가 필요합니다.", approvalId: null, approvalStatus: null };
  }

  const admin = createAdminClient();
  const { data: installation } = await admin
    .from("installations")
    .select("status,franchise_application_id")
    .eq("id", input.installationId)
    .single();
  if (!installation || ["completed", "rejected"].includes(installation.status)) {
    return {
      error: "단계 승인을 요청할 수 없는 설치건입니다.",
      approvalId: null,
      approvalStatus: null,
    };
  }
  const requestedAt = new Date().toISOString();
  const requestedByResponsible = skipsFirstApproval(editor.profile.position);
  const approvalStatus: "requested" | "responsible_approved" = requestedByResponsible
    ? "responsible_approved"
    : "requested";
  const [{ data: previousApproval }, { data: transferApproval }] = await Promise.all([
    admin
      .from("installation_completion_approvals")
      .select("approval_notes")
      .eq("installation_id", input.installationId)
      .order("requested_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    installation.franchise_application_id
      ? admin
          .from("franchise_transfer_approvals")
          .select("approval_notes")
          .eq("franchise_application_id", installation.franchise_application_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const inheritedNotes = [
    ...parseApprovalNotes(transferApproval?.approval_notes),
    ...parseApprovalNotes(previousApproval?.approval_notes),
  ].filter((note, index, notes) => notes.findIndex((item) => item.id === note.id) === index);
  // 같은 설치건에 대기 중 요청이 이미 있으면 새로 만들지 않는다.
  // 중복 행이 생기면 승인 조회(.single())가 에러를 내 승인 자체가 막힌다.
  const { data: pendingApproval } = await admin
    .from("installation_completion_approvals")
    .select("id")
    .eq("installation_id", input.installationId)
    .in("status", ["requested", "responsible_approved"])
    .limit(1)
    .maybeSingle();
  if (pendingApproval) {
    return {
      error: "이미 승인 대기 중인 요청이 있습니다.",
      approvalId: null,
      approvalStatus: null,
    };
  }
  const { data: approval, error: approvalError } = await admin
    .from("installation_completion_approvals")
    .insert({
      installation_id: input.installationId,
      target_status: input.targetStatus,
      request_payload: {
        ...(input.scheduledDate ? { scheduled_date: input.scheduledDate } : {}),
        ...(input.scheduledTime ? { scheduled_time: input.scheduledTime } : {}),
        ...(input.eta ? { eta: input.eta } : {}),
        ...(input.skipNotify ? { skip_notify: true } : {}),
        ...(input.checklist?.length
          ? {
              checklist: input.checklist
                .filter((item) => typeof item?.label === "string")
                .slice(0, 20)
                .map((item) => ({
                  label: String(item.label).slice(0, 100),
                  checked: !!item.checked,
                })),
            }
          : {}),
      },
      status: approvalStatus,
      requested_by: editor.user.id,
      requested_by_name: editor.profile.name,
      ...(requestedByResponsible
        ? {
            responsible_approved_by: editor.user.id,
            responsible_approved_by_name: editor.profile.name,
            responsible_approved_at: requestedAt,
          }
        : {}),
      approved_by: null,
      approved_by_name: null,
      approval_notes: appendApprovalNote(
        inheritedNotes,
        {
          id: editor.user.id,
          name: editor.profile.name,
          role: editor.profile.approval_role ?? "tech_manager",
        },
        input.note,
        "request",
      ),
    })
    .select("id")
    .single();
  if (approvalError || !approval)
    return {
      error: approvalError?.message ?? "승인요청 저장에 실패했습니다.",
      approvalId: null,
      approvalStatus: null,
    };

  const activityLogs = [
    {
      installation_id: input.installationId,
      user_id: editor.user.id,
      action: "step_approval_requested",
      from_status: installation.status,
      to_status: input.targetStatus,
      approval_id: approval.id,
      details: { target_status: input.targetStatus },
    },
    ...(requestedByResponsible
      ? [
          {
            installation_id: input.installationId,
            user_id: editor.user.id,
            action: "step_responsible_approved",
            from_status: installation.status,
            to_status: input.targetStatus,
            approval_id: approval.id,
            details: { target_status: input.targetStatus, requested_by_responsible: true },
          },
        ]
      : []),
  ];
  const { error: logError } = await admin.from("installation_activity_logs").insert(activityLogs);
  if (logError) {
    await admin.from("installation_completion_approvals").delete().eq("id", approval.id);
    return {
      error: "감사 로그 저장에 실패해 승인요청을 취소했습니다: " + logError.message,
      approvalId: null,
      approvalStatus: null,
    };
  }
  const approverPositions = requestedByResponsible
    ? ["실장", "상무", "대표"]
    : ["팀장", "실장", "상무", "대표"];
  // 1차(팀장) 대상은 기술지원 소속만, 최종(실장급 이상)은 소속 무관 — canApproveFirstBy/FinalBy와 같은 기준
  const { data: approvers } = await admin
    .from("profiles")
    .select("id")
    .in("position", approverPositions)
    .or(`role.in.(${INSTALL_APPROVER_ROLES.join(",")}),position.in.(실장,상무,대표)`)
    .neq("id", editor.user.id);
  const { error: notificationError } = approvers?.length
    ? await admin.from("notifications").insert(
        approvers.map((approver) => ({
          user_id: approver.id,
          installation_id: input.installationId,
          type: requestedByResponsible ? "approval_install_step_final" : "approval_install_step",
          title: requestedByResponsible
            ? "[최종 승인요청] 기술지원 단계"
            : "[1차 승인요청] 기술지원 단계",
          body: `${editor.profile.name}님이 ${APPROVAL_STATUS_LABEL[input.targetStatus]} 단계 승인을 요청했습니다.`,
        })),
      )
    : { error: null };
  revalidatePath("/dashboard");
  return {
    error: null,
    approvalId: approval.id,
    approvalStatus,
    notificationError: notificationError?.message ?? null,
  };
}

export async function requestInstallationCompletion(
  installationId: string,
  note: string,
  skipNotify = false,
  checklist?: { label: string; checked: boolean }[],
) {
  return requestInstallationStatusApproval({
    installationId,
    targetStatus: "completed",
    note,
    skipNotify,
    checklist,
  });
}

export async function approveInstallationCompletion(installationId: string, note: string) {
  if (validateApprovalNote(note) === null)
    return { error: "비고는 2,000자 이하로 입력해주세요.", notificationError: null };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "로그인이 필요합니다.", notificationError: null };

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, name, role, approval_role, position")
    .eq("id", user.id)
    .single();
  if (!profile || !canApproveFirstBy(profile)) {
    return { error: "승인 권한이 없습니다.", notificationError: null };
  }

  const admin = createAdminClient();
  const { data: approval } = await admin
    .from("installation_completion_approvals")
    .select("id, requested_by, target_status, approval_notes")
    .eq("installation_id", installationId)
    .eq("status", "requested")
    .order("requested_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!approval) return { error: "처리할 승인 요청이 없습니다.", notificationError: null };
  if (approval.requested_by === user.id) {
    return { error: "요청자는 직접 승인할 수 없습니다.", notificationError: null };
  }

  const approvedAt = new Date().toISOString();
  const { data: updatedApproval, error: approvalError } = await admin
    .from("installation_completion_approvals")
    .update({
      status: "responsible_approved",
      responsible_approved_by: user.id,
      responsible_approved_by_name: profile.name,
      responsible_approved_at: approvedAt,
      approval_notes: appendApprovalNote(
        approval.approval_notes,
        {
          id: user.id,
          name: profile.name,
          role: "팀장",
        },
        note,
        "first_approval",
      ),
    })
    .eq("id", approval.id)
    .eq("status", "requested")
    .select("id")
    .maybeSingle();
  if (approvalError || !updatedApproval)
    return {
      error: approvalError?.message ?? "다른 사용자가 먼저 승인했습니다.",
      notificationError: null,
    };

  const { error: logError } = await admin.from("installation_activity_logs").insert({
    installation_id: installationId,
    user_id: user.id,
    action: "step_responsible_approved",
    to_status: approval.target_status,
    approval_id: approval.id,
  });
  if (logError) {
    await admin
      .from("installation_completion_approvals")
      .update({
        status: "requested",
        responsible_approved_by: null,
        responsible_approved_by_name: null,
        responsible_approved_at: null,
        approval_notes: approval.approval_notes,
      })
      .eq("id", approval.id)
      .eq("status", "responsible_approved");
    return {
      error: "감사 로그 저장에 실패해 승인을 취소했습니다: " + logError.message,
      notificationError: null,
    };
  }

  let teamLeadQuery = admin
    .from("profiles")
    .select("id")
    .in("position", ["실장", "상무", "대표"])
    .neq("id", user.id);
  // 요청자 계정이 삭제되면 requested_by가 NULL이다. neq에 NULL을 넘기면 조건이 NULL로
  // 평가돼 대상이 0명이 되고 알림이 통째로 빠지므로, 값이 있을 때만 제외한다.
  if (approval.requested_by) teamLeadQuery = teamLeadQuery.neq("id", approval.requested_by);
  const { data: teamLeads } = await teamLeadQuery;
  const { error: notificationError } = teamLeads?.length
    ? await admin.from("notifications").insert(
        teamLeads.map((teamLead) => ({
          user_id: teamLead.id,
          installation_id: installationId,
          type: "approval_install_step_final",
          title: "[최종 승인요청] 기술지원 단계",
          body: `${profile.name}님이 1차 승인했습니다. 실장 최종 승인이 필요합니다.`,
        })),
      )
    : { error: null };

  revalidatePath("/dashboard");
  revalidatePath("/installs");
  revalidatePath("/installs/mine");
  return { error: null, notificationError: notificationError?.message ?? null };
}

export async function approveInstallationStatusByTeamLead(installationId: string, note: string) {
  if (validateApprovalNote(note) === null)
    return { error: "비고는 2,000자 이하로 입력해주세요.", notificationError: null };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "로그인이 필요합니다.", notificationError: null };
  const { data: profile } = await supabase
    .from("profiles")
    .select("name, role, approval_role, position")
    .eq("id", user.id)
    .single();
  if (!profile || !canApproveFinalBy(profile))
    return { error: "실장 최종 승인 권한이 없습니다.", notificationError: null };

  const admin = createAdminClient();
  const { data: approval } = await admin
    .from("installation_completion_approvals")
    .select("id, requested_by, target_status, request_payload, approval_notes")
    .eq("installation_id", installationId)
    .eq("status", "responsible_approved")
    .order("requested_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!approval) return { error: "처리할 최종 승인 요청이 없습니다.", notificationError: null };
  if (approval.requested_by === user.id)
    return { error: "요청자는 직접 승인할 수 없습니다.", notificationError: null };

  const { data: installation } = await admin
    .from("installations")
    .select(
      "status, scheduled_date, scheduled_time, items, customer_name, franchise_application_id, delivery_type, notes",
    )
    .eq("id", installationId)
    .single();
  if (!installation) return { error: "설치건을 찾을 수 없습니다.", notificationError: null };
  const payload = (approval.request_payload ?? {}) as {
    scheduled_date?: string;
    scheduled_time?: string;
    eta?: string;
    skip_notify?: boolean;
  };
  const approvedAt = new Date().toISOString();
  const { data: finalApproval, error: approvalError } = await admin
    .from("installation_completion_approvals")
    .update({
      status: "approved",
      approved_by: user.id,
      approved_by_name: profile.name,
      approved_at: approvedAt,
      approval_notes: appendApprovalNote(
        approval.approval_notes,
        {
          id: user.id,
          name: profile.name,
          role: "실장",
        },
        note,
        "final_approval",
      ),
    })
    .eq("id", approval.id)
    .eq("status", "responsible_approved")
    .select("id")
    .maybeSingle();
  if (approvalError || !finalApproval)
    return {
      error: approvalError?.message ?? "다른 사용자가 먼저 승인했습니다.",
      notificationError: null,
    };

  const values: Record<string, string | null> = {
    status: approval.target_status,
    updated_at: approvedAt,
  };
  if (approval.target_status === "scheduled") {
    if (!payload.scheduled_date) {
      await admin
        .from("installation_completion_approvals")
        .update({
          status: "responsible_approved",
          approved_by: null,
          approved_by_name: null,
          approved_at: null,
          approval_notes: approval.approval_notes,
        })
        .eq("id", approval.id);
      return { error: "승인요청에 일정 정보가 없습니다.", notificationError: null };
    }
    values.scheduled_date = payload.scheduled_date;
    values.scheduled_time = payload.scheduled_time || null;
  }
  const { data: updated, error: updateError } = await admin
    .from("installations")
    .update(values)
    .eq("id", installationId)
    .eq("status", installation.status)
    .select("id")
    .maybeSingle();
  if (updateError || !updated) {
    await admin
      .from("installation_completion_approvals")
      .update({
        status: "responsible_approved",
        approved_by: null,
        approved_by_name: null,
        approved_at: null,
        approval_notes: approval.approval_notes,
      })
      .eq("id", approval.id);
    return {
      error: updateError?.message ?? "설치 상태가 변경되어 승인할 수 없습니다.",
      notificationError: null,
    };
  }

  const { error: logError } = await admin.from("installation_activity_logs").insert({
    installation_id: installationId,
    user_id: user.id,
    action: "step_final_approved",
    from_status: installation.status,
    to_status: approval.target_status,
    approval_id: approval.id,
    details: payload,
  });
  if (logError) {
    await Promise.all([
      admin
        .from("installations")
        .update({
          status: installation.status,
          scheduled_date: installation.scheduled_date,
          scheduled_time: installation.scheduled_time,
        })
        .eq("id", installationId)
        .eq("status", approval.target_status),
      admin
        .from("installation_completion_approvals")
        .update({
          status: "responsible_approved",
          approved_by: null,
          approved_by_name: null,
          approved_at: null,
          approval_notes: approval.approval_notes,
        })
        .eq("id", approval.id),
    ]);
    return {
      error: "감사 로그 저장에 실패해 최종 승인을 취소했습니다: " + logError.message,
      notificationError: null,
    };
  }

  // 설치완료가 확정된 시점에만 재고를 깎는다. AS 건도 장비가 나가므로 배송유형은 가리지 않는다.
  // 실패해도 승인 자체는 되돌리지 않는다(재고는 재고 실사에서 손으로 맞출 수 있다).
  let inventoryWarning: string | null = null;
  if (approval.target_status === "completed") {
    const items = installation.items;
    if (Array.isArray(items) && items.length > 0) {
      inventoryWarning = await deductInventoryForCompletion(
        admin,
        {
          id: installationId,
          customer_name: installation.customer_name,
          delivery_type: installation.delivery_type,
          franchise_application_id: installation.franchise_application_id,
          items,
          notes: installation.notes,
        },
        { skipIfAlreadyShipped: true },
      );
    }
  }

  const notification = payload.skip_notify
    ? { error: null }
    : await sendApprovedInstallNotification({
        installationId,
        status: approval.target_status,
        userId: user.id,
        eta: payload.eta,
      });
  revalidatePath("/dashboard");
  revalidatePath("/installs");
  revalidatePath("/installs/mine");
  revalidatePath("/calendar");
  revalidatePath("/inventory");
  return { error: null, notificationError: notification.error, inventoryWarning };
}

// 팀장이 승인 절차 없이 바로 완료 처리한다. 현장에서 이미 끝났는데 승인 단계 때문에
// 며칠씩 걸리는 경우를 위한 우회로다. 승인을 거친 완료와 같은 부수효과(재고 차감·알림톡·
// 활동 로그)를 그대로 수행하되, 누가 승인 없이 처리했는지 로그에 남긴다.
export async function completeInstallationByTeamLead(installationId: string, note: string) {
  if (validateApprovalNote(note) === null)
    return { error: "비고는 2,000자 이하로 입력해주세요.", notificationError: null };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "로그인이 필요합니다.", notificationError: null };
  const { data: profile } = await supabase
    .from("profiles")
    .select("name, role, approval_role, position")
    .eq("id", user.id)
    .single();
  if (!profile || !canForceCompleteBy(profile))
    return { error: "팀장급 이상만 승인 없이 완료 처리할 수 있습니다.", notificationError: null };

  // 승인 요청이 올라와 있어도 막지 않는다. 현장이 끝났는데 결재만 남아 지연되는 걸 푸는 게
  // 이 경로의 목적이라, 요청이 있을 때만 잠기면 정작 필요한 상황에서 못 쓴다.
  // 대기 중이던 요청은 아래에서 승인 처리로 함께 닫는다.
  const admin = createAdminClient();

  const { data: installation } = await admin
    .from("installations")
    .select(
      "status, items, customer_name, franchise_application_id, assigned_to, delivery_type, notes",
    )
    .eq("id", installationId)
    .single();
  if (!installation) return { error: "설치건을 찾을 수 없습니다.", notificationError: null };
  if (installation.status === "completed")
    return { error: "이미 완료된 설치건입니다.", notificationError: null };
  // 승인을 건너뛰더라도 누가 처리한 건인지는 남아야 한다. 담당기사 없이 완료되면
  // 나중에 실적·이력을 추적할 수 없다.
  if (!installation.assigned_to)
    return { error: "담당기사를 먼저 배정해주세요.", notificationError: null };

  const completedAt = new Date().toISOString();
  const { data: updated, error: updateError } = await admin
    .from("installations")
    .update({ status: "completed", updated_at: completedAt })
    .eq("id", installationId)
    .eq("status", installation.status)
    .select("id")
    .maybeSingle();
  if (updateError || !updated)
    return {
      error: updateError?.message ?? "설치 상태가 변경되어 처리할 수 없습니다.",
      notificationError: null,
    };

  const { error: logError } = await admin.from("installation_activity_logs").insert({
    installation_id: installationId,
    user_id: user.id,
    action: "step_final_approved",
    from_status: installation.status,
    to_status: "completed",
    details: { skipped_approval: true, note },
  });
  if (logError) {
    // 기록이 남지 않는 완료 처리는 두지 않는다. 상태를 되돌리고 알린다.
    await admin
      .from("installations")
      .update({ status: installation.status })
      .eq("id", installationId)
      .eq("status", "completed");
    return {
      error: "감사 로그 저장에 실패해 완료 처리를 취소했습니다: " + logError.message,
      notificationError: null,
    };
  }

  // 승인을 거친 완료와 같은 부수효과 — 대기 중인 승인요청이 있으면 함께 정리한다.
  await admin
    .from("installation_completion_approvals")
    .update({ status: "approved", approved_by: user.id, approved_by_name: profile.name })
    .eq("installation_id", installationId)
    .in("status", ["requested", "responsible_approved"]);

  let inventoryWarning: string | null = null;
  const items = installation.items;
  if (Array.isArray(items) && items.length > 0) {
    inventoryWarning = await deductInventoryForCompletion(
      admin,
      {
        id: installationId,
        customer_name: installation.customer_name,
        delivery_type: installation.delivery_type,
        franchise_application_id: installation.franchise_application_id,
        items,
        notes: installation.notes,
      },
      { skipIfAlreadyShipped: true },
    );
  }

  // 승인 절차를 건너뛰고 마무리하는 경로라 고객 알림톡은 보내지 않는다.
  // 정상 완료(requestInstallationCompletion → 최종 승인)는 지금처럼 발송하며,
  // 여기서 안내가 필요하면 완료 후 알림톡 이력 화면에서 따로 보낸다.
  revalidatePath("/dashboard");
  revalidatePath("/installs");
  revalidatePath("/installs/mine");
  revalidatePath("/calendar");
  revalidatePath("/inventory");
  return { error: null, notificationError: null, inventoryWarning };
}

export async function rescheduleInstallationByTeamLead(input: {
  installationId: string;
  scheduledDate: string;
  scheduledTime?: string;
  note: string;
  skipNotify?: boolean;
}) {
  if (validateApprovalNote(input.note) === null)
    return { error: "비고는 2,000자 이하로 입력해주세요.", notificationError: null };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "로그인이 필요합니다.", notificationError: null };
  const { data: profile } = await supabase
    .from("profiles")
    .select("name, role, approval_role, position")
    .eq("id", user.id)
    .single();
  if (!profile || !canApproveFinalBy(profile))
    return {
      error: "실장급 이상만 승인 없이 바로 일정을 변경할 수 있습니다.",
      notificationError: null,
    };
  if (!input.scheduledDate) return { error: "일정 날짜가 필요합니다.", notificationError: null };

  const admin = createAdminClient();
  const { data: installation } = await admin
    .from("installations")
    .select("status, scheduled_date, scheduled_time")
    .eq("id", input.installationId)
    .single();
  if (!installation) return { error: "설치건을 찾을 수 없습니다.", notificationError: null };
  if (["completed", "rejected"].includes(installation.status))
    return { error: "완료/반려된 설치건은 일정을 변경할 수 없습니다.", notificationError: null };

  const updatedAt = new Date().toISOString();
  const { data: updated, error: updateError } = await admin
    .from("installations")
    .update({
      status: "scheduled",
      scheduled_date: input.scheduledDate,
      scheduled_time: input.scheduledTime || null,
      updated_at: updatedAt,
    })
    .eq("id", input.installationId)
    .eq("status", installation.status)
    .select("id")
    .maybeSingle();
  if (updateError || !updated)
    return {
      error: updateError?.message ?? "다른 사용자가 먼저 상태를 변경했습니다.",
      notificationError: null,
    };

  const { error: logError } = await admin.from("installation_activity_logs").insert({
    installation_id: input.installationId,
    user_id: user.id,
    action: "step_final_approved",
    from_status: installation.status,
    to_status: "scheduled",
    details: {
      scheduled_date: input.scheduledDate,
      scheduled_time: input.scheduledTime || null,
      reason: input.note.trim(),
      by: "team_lead_direct",
    },
  });
  if (logError) {
    await admin
      .from("installations")
      .update({
        status: installation.status,
        scheduled_date: installation.scheduled_date,
        scheduled_time: installation.scheduled_time,
        updated_at: new Date().toISOString(),
      })
      .eq("id", input.installationId)
      .eq("status", "scheduled");
    return {
      error: "감사 로그 저장에 실패해 일정 변경을 취소했습니다: " + logError.message,
      notificationError: null,
    };
  }

  // 승인 절차를 건너뛰고 일정을 확정했으므로, 이 건에 걸려 있던 대기 승인요청은 무효가 된다.
  // 닫아주지 않으면 그 설치건은 "승인 대기"로 남아 재요청도(중복 방지) 강제완료도 막힌다.
  const { data: staleApprovals } = await admin
    .from("installation_completion_approvals")
    .select("id, requested_by, target_status, approval_notes")
    .eq("installation_id", input.installationId)
    .in("status", ["requested", "responsible_approved"]);
  let staleNotificationError: string | null = null;
  for (const stale of staleApprovals ?? []) {
    await admin
      .from("installation_completion_approvals")
      .update({
        status: "rejected",
        approval_notes: appendApprovalNote(
          stale.approval_notes,
          { id: user.id, name: profile.name, role: "실장" },
          `실장이 승인 없이 일정을 ${input.scheduledDate}${input.scheduledTime ? ` ${input.scheduledTime}` : ""}(으)로 변경해 이 승인요청은 무효 처리됐습니다.${input.note.trim() ? ` 사유: ${input.note.trim()}` : ""}`,
          "rejection",
        ),
      })
      .eq("id", stale.id)
      .in("status", ["requested", "responsible_approved"]);
    await admin.from("installation_activity_logs").insert({
      installation_id: input.installationId,
      user_id: user.id,
      action: "step_approval_rejected",
      to_status: stale.target_status,
      approval_id: stale.id,
      details: { reason: "실장 직접 일정변경으로 승인요청 무효", by: "team_lead_direct" },
    });
    if (stale.requested_by && stale.requested_by !== user.id) {
      const { error: staleNotifyError } = await admin.from("notifications").insert({
        user_id: stale.requested_by,
        installation_id: input.installationId,
        type: "approval_install_step_rejected",
        title: "[무효] 기술지원 단계 승인요청",
        body: `${profile.name}님이 승인 없이 일정을 직접 변경해 승인요청이 무효 처리됐습니다.`,
      });
      if (staleNotifyError) staleNotificationError = staleNotifyError.message;
    }
  }

  const notification = input.skipNotify
    ? { error: null }
    : await sendApprovedInstallNotification({
        installationId: input.installationId,
        status: "scheduled",
        userId: user.id,
      });
  revalidatePath("/dashboard");
  revalidatePath("/installs");
  revalidatePath("/installs/mine");
  revalidatePath("/calendar");
  return { error: null, notificationError: notification.error ?? staleNotificationError };
}

export async function rejectInstallationStatusApproval(installationId: string, reason: string) {
  const trimmedReason = reason.trim();
  if (trimmedReason.length > 2000)
    return { error: "반려 사유는 2,000자 이하로 입력해주세요.", notificationError: null };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "로그인이 필요합니다.", notificationError: null };

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, name, role, approval_role, position")
    .eq("id", user.id)
    .single();

  const admin = createAdminClient();
  const { data: approval } = await admin
    .from("installation_completion_approvals")
    .select("id, requested_by, target_status, approval_notes, status")
    .eq("installation_id", installationId)
    .in("status", ["requested", "responsible_approved"])
    .order("requested_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!approval) return { error: "처리할 승인 요청이 없습니다.", notificationError: null };
  const expectedStatus = approval.status;
  const canReject =
    (expectedStatus === "requested" && canApproveFirstBy(profile ?? {})) ||
    (expectedStatus === "responsible_approved" && canApproveFinalBy(profile ?? {}));
  if (!canReject) return { error: "반려 권한이 없습니다.", notificationError: null };
  if (approval.requested_by === user.id)
    return { error: "요청자는 직접 반려할 수 없습니다.", notificationError: null };

  const { error: approvalError } = await admin
    .from("installation_completion_approvals")
    .update({
      status: "rejected",
      approval_notes: trimmedReason
        ? appendApprovalNote(
            approval.approval_notes,
            {
              id: user.id,
              name: profile!.name,
              role: expectedStatus === "requested" ? "팀장" : "실장",
            },
            reason,
            "rejection",
          )
        : parseApprovalNotes(approval.approval_notes),
    })
    .eq("id", approval.id)
    .eq("status", expectedStatus);
  if (approvalError) return { error: approvalError.message, notificationError: null };

  const { error: logError } = await admin.from("installation_activity_logs").insert({
    installation_id: installationId,
    user_id: user.id,
    action: "step_approval_rejected",
    to_status: approval.target_status,
    approval_id: approval.id,
    details: { reason: trimmedReason },
  });
  if (logError) {
    await admin
      .from("installation_completion_approvals")
      .update({
        status: expectedStatus,
        approval_notes: approval.approval_notes,
      })
      .eq("id", approval.id)
      .eq("status", "rejected");
    return {
      error: "감사 로그 저장에 실패해 반려를 취소했습니다: " + logError.message,
      notificationError: null,
    };
  }

  // 요청자 계정이 삭제됐으면 보낼 곳이 없다. notifications.user_id는 NOT NULL이라
  // NULL을 그대로 넣으면 insert가 실패하므로 알림만 건너뛴다(반려 자체는 이미 처리됨).
  const { error: notificationError } = approval.requested_by
    ? await admin.from("notifications").insert({
        user_id: approval.requested_by,
        installation_id: installationId,
        type: "approval_install_step_rejected",
        title: "[반려] 기술지원 단계 승인요청",
        body: trimmedReason
          ? `${profile!.name}님이 ${APPROVAL_STATUS_LABEL[approval.target_status] ?? approval.target_status} 승인요청을 반려했습니다. 사유: ${trimmedReason}`
          : `${profile!.name}님이 ${APPROVAL_STATUS_LABEL[approval.target_status] ?? approval.target_status} 승인요청을 반려했습니다.`,
      })
    : { error: null };

  revalidatePath("/dashboard");
  revalidatePath("/installs");
  revalidatePath("/installs/mine");
  return { error: null, notificationError: notificationError?.message ?? null };
}

export async function deleteInstallations(ids: string[]) {
  const authError = await requireDeletePermission();
  if (authError) return { error: authError };

  if (!Array.isArray(ids)) return { error: "잘못된 삭제 요청입니다." };

  const uniqueIds = [
    ...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0)),
  ];
  if (!uniqueIds.length) return { error: null };
  if (uniqueIds.length > 300) {
    return { error: "한 번에 삭제할 수 있는 설치건은 최대 300건입니다." };
  }

  const admin = createAdminClient();
  const { data: targets, error: lookupError } = await admin
    .from("installations")
    .select("id, franchise_application_id")
    .in("id", uniqueIds);

  if (lookupError) return { error: lookupError.message };
  if ((targets?.length ?? 0) !== uniqueIds.length) {
    return { error: "삭제할 설치건을 찾을 수 없습니다. 목록을 새로고침해 주세요." };
  }

  const linkedTargets = targets?.filter((target) => target.franchise_application_id) ?? [];
  if (linkedTargets.length > 0) {
    return { error: "가맹접수에서 이관된 설치건은 삭제할 수 없습니다." };
  }

  // 설치건을 지우면 installation_activity_logs도 CASCADE로 함께 사라지므로 삭제된 행을 그대로 스냅샷으로 남긴다
  const { data: deleted, error: deleteError } = await admin
    .from("installations")
    .delete()
    .in("id", uniqueIds)
    .is("franchise_application_id", null)
    .select("*");

  if (deleteError) return { error: deleteError.message };
  if ((deleted?.length ?? 0) !== uniqueIds.length) {
    return {
      error: "일부 설치건이 가맹접수와 연결되어 삭제되지 않았습니다. 목록을 새로고침해 주세요.",
    };
  }

  await recordDeletions("installation", (deleted ?? []) as Record<string, unknown>[]);

  revalidatePath("/installs");
  revalidatePath("/installs/mine");
  revalidatePath("/calendar");
  return { error: null };
}

// 147번이 아직 적용되지 않은 환경에서는 delivery_checklist 컬럼이 없어
// "column does not exist"(42703) 에러가 난다.
function isMissingDeliveryChecklistColumn(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    /column .* does not exist/i.test(error.message ?? "")
  );
}

export async function saveDeliveryChecklist(input: {
  installationId: string;
  items: DeliveryChecklistItem[];
  note: string;
}): Promise<{
  error: string | null;
  shortages: { name: string; stock: number; requested: number }[];
  unmatched: string[];
  checklist: DeliveryChecklist | null;
}> {
  const editor = await getInstallationEditor();
  if ("error" in editor) {
    return {
      error: editor.error ?? "설치건 변경 권한이 없습니다.",
      shortages: [],
      unmatched: [],
      checklist: null,
    };
  }
  if (!["tech", "admin", "master"].includes(editor.profile.role)) {
    return {
      error: "기술지원팀만 발송 체크리스트를 저장할 수 있습니다.",
      shortages: [],
      unmatched: [],
      checklist: null,
    };
  }

  const admin = createAdminClient();
  const { data: installation } = await admin
    .from("installations")
    .select("id, status, delivery_type, customer_name")
    .eq("id", input.installationId)
    .single();
  if (!installation) {
    return { error: "설치건을 찾을 수 없습니다.", shortages: [], unmatched: [], checklist: null };
  }
  if (installation.delivery_type !== "delivery") {
    return {
      error: "택배 발송 건에만 체크리스트를 저장할 수 있습니다.",
      shortages: [],
      unmatched: [],
      checklist: null,
    };
  }
  if (installation.status === "completed" || installation.status === "rejected") {
    return {
      error: "완료된 건은 수정할 수 없습니다.",
      shortages: [],
      unmatched: [],
      checklist: null,
    };
  }

  if (input.items.length > 200) {
    return {
      error: "장비 목록은 최대 200개까지 입력할 수 있습니다.",
      shortages: [],
      unmatched: [],
      checklist: null,
    };
  }
  const items = input.items
    .map((item) => ({
      name: (item.name ?? "").trim(),
      quantity: Math.max(0, Math.floor(item.quantity)),
      checked: item.checked,
    }))
    .filter((item) => item.name.length > 0);

  const activeItems = items.filter((item) => item.quantity > 0);
  if (activeItems.length === 0) {
    return {
      error: "발송할 장비를 하나 이상 입력해주세요.",
      shortages: [],
      unmatched: [],
      checklist: null,
    };
  }
  const uncheckedNames = activeItems.filter((item) => !item.checked).map((item) => item.name);
  if (uncheckedNames.length > 0) {
    return {
      error: "체크되지 않은 장비가 있습니다: " + uncheckedNames.join(", "),
      shortages: [],
      unmatched: [],
      checklist: null,
    };
  }

  const note = (input.note ?? "").trim();
  if (note.length > 1000) {
    return {
      error: "비고는 1,000자 이하로 입력해주세요.",
      shortages: [],
      unmatched: [],
      checklist: null,
    };
  }

  const names = [...new Set(activeItems.map((item) => item.name))];
  const { data: stockRows } = await admin
    .from("inventory_items")
    .select("name, quantity")
    .in("name", names);
  const stockByName = new Map<string, number>();
  for (const row of stockRows ?? []) {
    if (!stockByName.has(row.name)) stockByName.set(row.name, row.quantity);
  }

  const unmatched: string[] = [];
  const shortages: { name: string; stock: number; requested: number }[] = [];
  for (const item of activeItems) {
    const stock = stockByName.get(item.name);
    if (stock === undefined) {
      unmatched.push(item.name);
      continue;
    }
    if (stock < item.quantity) {
      shortages.push({ name: item.name, stock, requested: item.quantity });
    }
  }
  if (shortages.length > 0) {
    return {
      error:
        "재고 부족: " +
        shortages.map((s) => `${s.name} (재고 ${s.stock} / 발송 ${s.requested})`).join(", "),
      shortages,
      unmatched,
      checklist: null,
    };
  }

  const now = new Date().toISOString();
  const checklist: DeliveryChecklist = {
    items,
    note: note || null,
    saved_by: editor.user.id,
    saved_by_name: editor.profile.name,
    saved_at: now,
  };

  const { error: updateError } = await admin
    .from("installations")
    .update({
      delivery_checklist: checklist,
      items: activeItems.map(({ name, quantity }) => ({ name, quantity })),
    })
    .eq("id", input.installationId);
  if (updateError) {
    if (isMissingDeliveryChecklistColumn(updateError)) {
      return {
        error: "택배 체크리스트 마이그레이션(supabase/147)이 아직 적용되지 않았습니다.",
        shortages: [],
        unmatched: [],
        checklist: null,
      };
    }
    return { error: updateError.message, shortages: [], unmatched: [], checklist: null };
  }

  revalidatePath("/installs");
  revalidatePath("/installs/delivery");
  revalidatePath("/installs/mine");
  return { error: null, shortages: [], unmatched, checklist };
}

// 가맹접수를 거치지 않고 직접 등록한 설치건에 연결할 가맹접수를 찾는다.
// 설치건이 이미 붙었거나 이관 승인이 진행 중인 접수는 linkable=false로 사유와 함께 돌려준다
// ("가맹접수 1건 = 설치건 최대 1건" 전제 때문).
export async function searchLinkableFranchises(query: string) {
  const editor = await getInstallationEditor();
  if ("error" in editor) return { error: editor.error, rows: [] };

  const q = query
    .trim()
    .replace(/[,()%*\\]/g, "")
    .trim();
  if (q.length < 2) return { error: "검색어를 2자 이상 입력해주세요.", rows: [] };
  const digits = q.replace(/\D/g, "");

  const conditions = [
    `business_name.ilike.%${q}%`,
    `owner_name.ilike.%${q}%`,
    `phone.ilike.%${q}%`,
  ];
  // 전화번호는 하이픈을 넣어 저장된다(010-1234-5678). 숫자만 입력해도 찾도록 숫자 사이 하이픈을 허용하는 정규식으로 찾는다.
  if (digits.length >= 4) conditions.push(`phone.match.${digits.split("").join("-?")}`);

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("franchise_applications")
    .select("id,business_name,owner_name,phone,address,status,created_at")
    .or(conditions.join(","))
    .order("created_at", { ascending: false })
    .limit(30);
  if (error) return { error: error.message, rows: [] };

  const found = data ?? [];
  const ids = found.map((row) => row.id as string);
  const linkedIds = new Set<string>();
  const pendingIds = new Set<string>();
  if (ids.length > 0) {
    const [installsRes, transfersRes] = await Promise.all([
      admin
        .from("installations")
        .select("franchise_application_id")
        .in("franchise_application_id", ids),
      admin
        .from("franchise_transfer_approvals")
        .select("franchise_application_id,status")
        .in("franchise_application_id", ids),
    ]);
    if (installsRes.error) return { error: installsRes.error.message, rows: [] };
    if (transfersRes.error) return { error: transfersRes.error.message, rows: [] };
    for (const row of installsRes.data ?? []) {
      if (row.franchise_application_id) linkedIds.add(row.franchise_application_id as string);
    }
    for (const row of transfersRes.data ?? []) {
      if (row.status !== "rejected" && row.franchise_application_id) {
        pendingIds.add(row.franchise_application_id as string);
      }
    }
  }

  const rows = found.map((row) => {
    const blockedReason = linkedIds.has(row.id as string)
      ? "이미 설치건 연결됨"
      : pendingIds.has(row.id as string)
        ? "이관 승인 진행 중"
        : null;
    return { ...row, linkable: blockedReason === null, blockedReason };
  });
  return { error: null, rows };
}

// 직접 등록한 설치건을 가맹접수에 연결한다. 101 트리거는 INSERT 때만 merchants를 만들기 때문에
// UPDATE로 연결하는 여기서는 코드로 merchants를 확보한다.
export async function linkInstallationToFranchise(input: {
  installationId: string;
  franchiseApplicationId: string;
}) {
  const editor = await getInstallationEditor();
  if ("error" in editor) return { error: editor.error };

  const admin = createAdminClient();
  const { installationId, franchiseApplicationId } = input;

  const { data: installation } = await admin
    .from("installations")
    .select(
      "id,franchise_application_id,delivery_type,channel,customer_name,notes,items,status,woo_customer_id",
    )
    .eq("id", installationId)
    .maybeSingle();
  if (!installation) return { error: "설치건을 찾을 수 없습니다." };
  if (installation.franchise_application_id) {
    return { error: "이미 가맹접수와 연결된 설치건입니다." };
  }
  if (
    !["install", "delivery", "transfer"].includes(installation.delivery_type ?? "") ||
    installation.woo_customer_id
  ) {
    return { error: "설치·배송·전환 건만 가맹접수와 연결할 수 있습니다." };
  }
  // 취소된 건을 붙이면 그 접수는 다시 이관할 수 없게 된다(이관은 반려 상태 설치건만 재사용).
  if (installation.status === "canceled") {
    return { error: "취소된 설치건은 가맹접수와 연결할 수 없습니다." };
  }

  const { data: franchise } = await admin
    .from("franchise_applications")
    .select(
      "id,business_name,owner_name,business_number,phone,address,address_detail,memo,sales_id,open_date,equipment_items,merchant_id,status,channel,van_company,reception_channel",
    )
    .eq("id", franchiseApplicationId)
    .maybeSingle();
  if (!franchise) return { error: "가맹접수를 찾을 수 없습니다." };

  const { data: existingInstalls, error: existingError } = await admin
    .from("installations")
    .select("id")
    .eq("franchise_application_id", franchiseApplicationId)
    .limit(1);
  if (existingError) return { error: existingError.message };
  if ((existingInstalls ?? []).length > 0) return { error: "이미 설치건 연결됨" };

  const { data: transfers, error: transferError } = await admin
    .from("franchise_transfer_approvals")
    .select("id")
    .eq("franchise_application_id", franchiseApplicationId)
    .neq("status", "rejected")
    .limit(1);
  if (transferError) return { error: transferError.message };
  if ((transfers ?? []).length > 0) return { error: "이관 승인 진행 중" };

  // 연결하면 상호명은 가맹접수 상호명으로, 비고는 "가맹접수 비고 / 설치건 비고" 순서로 합친다(설치건 비고는 지우지 않는다).
  const linkedName: string = franchise.business_name?.trim() || installation.customer_name;
  const linkedNotes: string | null =
    [franchise.memo?.trim(), installation.notes?.trim()].filter(Boolean).join(" / ") || null;
  const { data: linked, error: linkError } = await admin
    .from("installations")
    .update({
      franchise_application_id: franchiseApplicationId,
      customer_name: linkedName,
      notes: linkedNotes,
    })
    .eq("id", installationId)
    .is("franchise_application_id", null)
    .select("id");
  if (linkError) return { error: linkError.message };
  if (!linked || linked.length === 0) {
    return { error: "다른 사람이 먼저 연결했습니다. 새로고침해 주세요." };
  }

  const rollbackLink = async () => {
    await admin
      .from("installations")
      .update({
        franchise_application_id: null,
        customer_name: installation.customer_name,
        notes: installation.notes,
      })
      .eq("id", installationId);
  };

  // merchants 확보 — 101 트리거와 같은 규칙: 접수 연결 → franchise.merchant_id → 신규 생성
  let merchantId: string | null = null;
  let merchantCreated = false;
  const { data: byFranchise } = await admin
    .from("merchants")
    .select("id")
    .eq("franchise_application_id", franchiseApplicationId)
    .limit(1);
  merchantId = byFranchise?.[0]?.id ?? null;

  if (!merchantId && franchise.merchant_id) {
    const { data: byId } = await admin
      .from("merchants")
      .select("id,franchise_application_id")
      .eq("id", franchise.merchant_id)
      .maybeSingle();
    if (byId) {
      merchantId = byId.id;
      if (!byId.franchise_application_id) {
        await admin
          .from("merchants")
          .update({ franchise_application_id: franchiseApplicationId })
          .eq("id", byId.id);
      }
    }
  }

  if (!merchantId) {
    const items = Array.isArray(franchise.equipment_items)
      ? (franchise.equipment_items as { name?: string; quantity?: number }[])
      : [];
    const posModel =
      items
        .filter((item) => item?.name)
        .map((item) => `${item.name} x${item.quantity ?? 1}`)
        .join(", ") || null;
    const { data: created, error: createError } = await admin
      .from("merchants")
      .insert({
        business_name: franchise.business_name || "미입력",
        owner_name: franchise.owner_name || "미입력",
        business_number: franchise.business_number,
        phone: franchise.phone || "미입력",
        address: franchise.address || "미입력",
        address_detail: franchise.address_detail,
        pos_model: posModel,
        open_date: franchise.open_date,
        memo: franchise.memo,
        sales_id: franchise.sales_id,
        franchise_application_id: franchiseApplicationId,
      })
      .select("id")
      .single();
    if (createError || !created) {
      await rollbackLink();
      return { error: createError?.message ?? "가맹점을 만들지 못했습니다." };
    }
    merchantId = created.id;
    merchantCreated = true;
  }

  const { error: merchantLinkError } = await admin
    .from("franchise_applications")
    .update({ merchant_id: merchantId })
    .eq("id", franchiseApplicationId);
  if (merchantLinkError) {
    await rollbackLink();
    return { error: merchantLinkError.message };
  }

  // 이관 트리거(115)처럼 "실제 설치 구성" 초안을 채운다. 이미 구성이 있으면 함수가 건너뛴다.
  // 직접 등록건은 설치건에 적은 제품이 실제 나간 것이라 그걸 우선 쓰고, 없으면 접수 품목을 쓴다.
  const seedItems =
    Array.isArray(installation.items) && installation.items.length > 0
      ? installation.items
      : (franchise.equipment_items ?? []);
  // 연결 해제 때 이 연결이 만든 초안만 지우려고, 시딩 전에 초안(source='application')이 있었는지 본다.
  const { count: seedBefore } = await admin
    .from("merchant_equipment")
    .select("id", { count: "exact", head: true })
    .eq("merchant_id", merchantId)
    .eq("source", "application");
  const { error: seedError } = await admin.rpc("seed_merchant_equipment_from_application", {
    p_merchant_id: merchantId,
    p_equipment_items: seedItems,
  });
  if (seedError) console.error("설치 구성 초안 생성 실패", seedError);
  const equipmentSeeded = !seedError && seedBefore === 0;

  // action CHECK 제약 때문에 새 action 값은 못 쓴다. to_status는 null이어야 가맹점 360이 완료 시각으로 오인하지 않는다.
  const { error: activityError } = await admin.from("installation_activity_logs").insert({
    installation_id: installationId,
    user_id: editor.user.id,
    action: "status_changed",
    from_status: null,
    to_status: null,
    details: {
      source: "franchise_link",
      franchise_application_id: franchiseApplicationId,
      reason: `가맹접수 연결 · ${franchise.business_name || franchise.owner_name || "미입력"}`,
      // 연결 해제 때 되돌리기 위한 값
      prev_customer_name: installation.customer_name,
      prev_notes: installation.notes ?? null,
      linked_customer_name: linkedName,
      linked_notes: linkedNotes,
      merchant_id: merchantId,
      merchant_created: merchantCreated,
      equipment_seeded: equipmentSeeded,
    },
  });
  if (activityError) {
    await rollbackLink();
    return { error: activityError.message };
  }

  const { error: franchiseLogError } = await admin.from("franchise_application_logs").insert({
    franchise_application_id: franchiseApplicationId,
    user_id: editor.user.id,
    from_status: franchise.status,
    to_status: "install_transfer",
    details: { source: "manual_link", installation_id: installationId },
  });
  if (franchiseLogError) console.error("가맹접수 연결 로그 저장 실패", franchiseLogError);

  // 이미 완료된 건을 연결하면 완료 때 남은 재고 차감 기록·설치 이후 메모가 가맹점 없이 저장돼 있다.
  // 가맹점 화면에 함께 보이도록 비어 있는 merchant_id만 채운다(실패해도 연결은 유지).
  const [{ error: inventoryLinkError }, { error: postHistoryLinkError }] = await Promise.all([
    admin
      .from("inventory_logs")
      .update({ merchant_id: merchantId })
      .eq("installation_id", installationId)
      .is("merchant_id", null),
    admin
      .from("installation_post_history")
      .update({ merchant_id: merchantId })
      .eq("installation_id", installationId)
      .is("merchant_id", null),
  ]);
  if (inventoryLinkError) console.error("재고 기록 가맹점 연결 실패", inventoryLinkError);
  if (postHistoryLinkError && !isMissingInstallationPostHistoryTable(postHistoryLinkError)) {
    console.error("설치 이후 메모 가맹점 연결 실패", postHistoryLinkError);
  }

  revalidatePath("/installs");
  revalidatePath("/installs/mine");
  revalidatePath("/merchants");
  revalidatePath("/calendar");
  return {
    error: null,
    customerName: linkedName,
    notes: linkedNotes,
    franchise: {
      van_company: franchise.van_company ?? null,
      open_date: franchise.open_date ?? null,
      channel: franchise.channel ?? null,
      reception_channel: franchise.reception_channel ?? null,
    },
  };
}

// 설치관리에서 수동으로 연결한 건인지 확인한다. 기술지원 이관(승인 기록이 있는 접수)은 해제 대상이 아니다.
async function findManualFranchiseLink(
  admin: ReturnType<typeof createAdminClient>,
  installationId: string,
) {
  const { data: installation } = await admin
    .from("installations")
    .select("id,franchise_application_id,customer_name,notes")
    .eq("id", installationId)
    .maybeSingle();
  const franchiseApplicationId = installation?.franchise_application_id as string | null;
  if (!installation || !franchiseApplicationId) return null;

  const [{ data: transfers }, { data: linkLog }] = await Promise.all([
    admin
      .from("franchise_transfer_approvals")
      .select("id")
      .eq("franchise_application_id", franchiseApplicationId)
      .neq("status", "rejected")
      .limit(1),
    admin
      .from("installation_activity_logs")
      .select("details")
      .eq("installation_id", installationId)
      .eq("details->>source", "franchise_link")
      .eq("details->>franchise_application_id", franchiseApplicationId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if ((transfers ?? []).length > 0 || !linkLog) return null;
  return {
    installation,
    franchiseApplicationId,
    details: (linkLog.details ?? {}) as Record<string, unknown>,
  };
}

export async function getFranchiseUnlinkable(installationId: string) {
  const editor = await getInstallationEditor();
  if ("error" in editor) return { unlinkable: false };
  const link = await findManualFranchiseLink(createAdminClient(), installationId);
  return { unlinkable: !!link };
}

// 가맹접수 연결 해제. 연결 때 바꾼 상호명·비고는 그 뒤 손대지 않았을 때만 원래 값으로 되돌린다.
// 가맹점(merchants)은 그 접수의 가맹점이라 남겨 둔다 — 나중에 정상 이관되면 트리거가 그대로 다시 쓴다.
// 연결이 만든 설치 구성 초안만 지워, 다음 이관 때 올바른 품목으로 다시 채워지게 한다.
export async function unlinkInstallationFromFranchise(installationId: string) {
  const editor = await getInstallationEditor();
  if ("error" in editor) return { error: editor.error };

  const admin = createAdminClient();
  const link = await findManualFranchiseLink(admin, installationId);
  if (!link) {
    return {
      error:
        "설치관리에서 직접 연결한 건만 해제할 수 있습니다. 기술지원 이관건은 해제할 수 없습니다.",
    };
  }
  const { installation, franchiseApplicationId, details } = link;

  const currentNotes = (installation.notes as string | null) ?? null;
  const customerName =
    typeof details.prev_customer_name === "string" &&
    installation.customer_name === details.linked_customer_name
      ? details.prev_customer_name
      : (installation.customer_name as string);
  const notes =
    "prev_notes" in details && currentNotes === ((details.linked_notes as string | null) ?? null)
      ? ((details.prev_notes as string | null) ?? null)
      : currentNotes;

  const { data: unlinked, error: unlinkError } = await admin
    .from("installations")
    .update({ franchise_application_id: null, customer_name: customerName, notes })
    .eq("id", installationId)
    .eq("franchise_application_id", franchiseApplicationId)
    .select("id");
  if (unlinkError) return { error: unlinkError.message };
  if (!unlinked || unlinked.length === 0) {
    return { error: "연결 상태가 바뀌었습니다. 새로고침해 주세요." };
  }

  const merchantId = typeof details.merchant_id === "string" ? details.merchant_id : null;
  if (merchantId) {
    const [{ error: inventoryError }, { error: postHistoryError }] = await Promise.all([
      admin
        .from("inventory_logs")
        .update({ merchant_id: null })
        .eq("installation_id", installationId)
        .eq("merchant_id", merchantId),
      admin
        .from("installation_post_history")
        .update({ merchant_id: null })
        .eq("installation_id", installationId)
        .eq("merchant_id", merchantId),
    ]);
    if (inventoryError) console.error("재고 기록 가맹점 해제 실패", inventoryError);
    if (postHistoryError && !isMissingInstallationPostHistoryTable(postHistoryError)) {
      console.error("설치 이후 메모 가맹점 해제 실패", postHistoryError);
    }
    if (details.equipment_seeded === true) {
      const { error: equipmentError } = await admin
        .from("merchant_equipment")
        .delete()
        .eq("merchant_id", merchantId)
        .eq("source", "application");
      if (equipmentError) console.error("설치 구성 초안 삭제 실패", equipmentError);
    }
  }

  const { data: franchise } = await admin
    .from("franchise_applications")
    .select("status,business_name,owner_name")
    .eq("id", franchiseApplicationId)
    .maybeSingle();
  const { error: activityError } = await admin.from("installation_activity_logs").insert({
    installation_id: installationId,
    user_id: editor.user.id,
    action: "status_changed",
    from_status: null,
    to_status: null,
    details: {
      source: "franchise_unlink",
      franchise_application_id: franchiseApplicationId,
      reason: `가맹접수 연결 해제 · ${franchise?.business_name || franchise?.owner_name || "미입력"}`,
    },
  });
  if (activityError) console.error("가맹접수 연결 해제 로그 저장 실패", activityError);
  const { error: franchiseLogError } = await admin.from("franchise_application_logs").insert({
    franchise_application_id: franchiseApplicationId,
    user_id: editor.user.id,
    from_status: franchise?.status ?? null,
    to_status: "install_unlinked",
    details: { source: "manual_unlink", installation_id: installationId },
  });
  if (franchiseLogError) console.error("가맹접수 연결 해제 로그 저장 실패", franchiseLogError);

  revalidatePath("/installs");
  revalidatePath("/installs/mine");
  revalidatePath("/merchants");
  revalidatePath("/calendar");
  return { error: null, customerName, notes };
}

// 외부기사 설치 건에 어느 기사가·언제·얼마에·무엇을 설치했는지 수기로 남긴다 (supabase/164).
export async function saveExternalInstall(input: {
  installationId: string;
  externalTechId: string;
  installDate: string;
  fee: number | null;
  workNote: string;
}): Promise<{
  error: string | null;
  patch?: {
    external_tech_id: string;
    external_tech_name: string;
    external_install_date: string;
    external_fee: number | null;
    external_work_note: string;
  };
}> {
  const editor = await getInstallationEditor();
  if ("error" in editor) return { error: editor.error ?? "권한이 없습니다." };

  const admin = createAdminClient();
  const { data: row, error: lookupError } = await admin
    .from("installations")
    .select("*")
    .eq("id", input.installationId)
    .single();
  if (lookupError || !row) return { error: lookupError?.message ?? "설치건을 찾을 수 없습니다." };
  if (installMethodOf(row) !== "external") {
    return { error: "외부기사 설치 건에만 입력할 수 있습니다." };
  }

  if (!input.externalTechId) return { error: "외부기사를 선택해 주세요." };
  const { data: tech, error: techError } = await admin
    .from("external_techs")
    .select("id,name")
    .eq("id", input.externalTechId)
    .maybeSingle();
  if (techError) return { error: techError.message };
  if (!tech) return { error: "외부기사를 찾을 수 없습니다." };

  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.installDate ?? "")) {
    return { error: "설치일을 YYYY-MM-DD 형식으로 입력해 주세요." };
  }
  let fee: number | null = null;
  if (input.fee !== null && input.fee !== undefined) {
    if (typeof input.fee !== "number" || !Number.isFinite(input.fee) || input.fee < 0) {
      return { error: "금액은 0 이상의 숫자로 입력해 주세요." };
    }
    fee = Math.floor(input.fee);
  }
  const workNote = (input.workNote ?? "").trim();
  if (workNote.length > 1000) return { error: "설치내용은 1000자 이내로 입력해 주세요." };

  const patch = {
    external_tech_id: tech.id as string,
    external_tech_name: tech.name as string,
    external_install_date: input.installDate,
    external_fee: fee,
    external_work_note: workNote,
  };
  const { error: updateError } = await admin
    .from("installations")
    .update(patch)
    .eq("id", input.installationId);
  if (updateError) {
    if (
      updateError.code === "42703" ||
      updateError.code === "PGRST204" ||
      /external_/i.test(updateError.message ?? "")
    ) {
      return { error: "supabase/164 마이그레이션을 실행해 주세요." };
    }
    return { error: updateError.message };
  }

  const { error: logError } = await admin.from("installation_activity_logs").insert({
    installation_id: input.installationId,
    user_id: editor.user.id,
    action: "status_changed",
    from_status: null,
    to_status: null,
    details: {
      source: "external_install",
      reason: `외부기사 설치 정보: ${patch.external_tech_name} · ${patch.external_install_date} · ${fee?.toLocaleString() ?? "-"}원`,
    },
  });
  if (logError) console.error("외부기사 설치 정보 로그 저장 실패", logError);

  revalidatePath("/installs");
  revalidatePath("/installs/delivery");
  revalidatePath("/external-techs");
  return { error: null, patch };
}
