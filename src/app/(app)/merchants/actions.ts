"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireDeletePermission } from "@/lib/auth/require-admin";
import { createClient } from "@/lib/supabase/server";
import { isAsChecklistComplete, type MerchantMemoEntryType } from "@/lib/asChecklist";
import { fetchRowsForDeletion, recordDeletions } from "@/lib/deletionLog";
import {
  MEMO_ISSUE_CATEGORIES,
  MEMO_RESOLUTIONS,
  type MemoIssueCategory,
  type MemoResolution,
  type MerchantEquipmentCategory,
  type MerchantOperationStatus,
} from "./merchant360";

const CHUNK_SIZE = 100;

// 23503 = 다른 표가 이 가맹점을 참조 중이라 Postgres가 삭제를 막은 경우.
// 원문은 영어라 직원이 알아볼 수 없으므로 한글로 바꿔 준다.
function describeMerchantDeleteError(error: { code?: string; message?: string }) {
  if (error.code === "23503") {
    return "다른 기록(변경관리·설치 후 메모 등)이 이 가맹점을 참조하고 있어 삭제할 수 없습니다. 해당 기록을 먼저 정리해주세요.";
  }
  return error.message ?? "삭제에 실패했습니다.";
}

function isMissingMerchantMemoEntriesTable(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /merchant_memo_entries|schema cache|relation .* does not exist/i.test(error.message ?? "")
  );
}

export async function addMerchantMemo(
  merchantId: string,
  content: string,
  entryType: MerchantMemoEntryType = "general",
  checklist: Record<string, boolean> | null = null,
  issueCategory: MemoIssueCategory | null = null,
  resolution: MemoResolution | null = null,
  isRepeat: boolean | null = null,
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "로그인이 필요합니다.", skipped: false };

  const trimmedContent = content.trim();
  if (!merchantId || !trimmedContent) {
    return { error: "메모 내용을 입력해주세요.", skipped: false };
  }
  if (trimmedContent.length > 2000) {
    return { error: "메모는 2,000자 이하로 입력해주세요.", skipped: false };
  }
  if (!["as", "claim", "general", "etc"].includes(entryType)) {
    return { error: "잘못된 메모 유형입니다.", skipped: false };
  }
  if (entryType === "as" && !isAsChecklistComplete(checklist)) {
    return { error: "AS 체크리스트를 모두 확인해야 저장할 수 있습니다.", skipped: false };
  }
  if (issueCategory !== null && !MEMO_ISSUE_CATEGORIES.includes(issueCategory)) {
    return { error: "잘못된 문제 유형입니다.", skipped: false };
  }
  if (resolution !== null && !MEMO_RESOLUTIONS.includes(resolution)) {
    return { error: "잘못된 해결 방식입니다.", skipped: false };
  }

  const admin = createAdminClient();
  const baseValues = {
    merchant_id: merchantId,
    content: trimmedContent,
    entry_type: entryType,
    checklist: entryType === "as" ? checklist : null,
    created_by: user.id,
  };
  const extendedValues = {
    ...baseValues,
    issue_category: issueCategory,
    resolution: resolution,
    is_repeat: isRepeat,
  };

  let { error } = await admin.from("merchant_memo_entries").insert(extendedValues);
  if (error && isMissingColumnError(error)) {
    ({ error } = await admin.from("merchant_memo_entries").insert(baseValues));
  }
  if (error) {
    if (isMissingMerchantMemoEntriesTable(error)) {
      return { error: null, skipped: true };
    }
    return { error: error.message, skipped: false };
  }

  revalidatePath("/merchants");
  revalidatePath(`/merchants/${merchantId}`);
  return { error: null, skipped: false };
}

// 113/114번 마이그레이션이 아직 적용되지 않은 환경에서 신규 컬럼을 update하면
// "column does not exist"(42703) 에러가 난다. 저장 자체를 막지 않고 신규 필드만
// 제외한 채 재시도한다.
function isMissingColumnError(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    /column .* does not exist/i.test(error.message ?? "")
  );
}

const MERCHANT_OPERATION_STATUSES: MerchantOperationStatus[] = ["active", "paused", "terminated"];

export async function updateMerchantInfo(
  merchantId: string,
  input: {
    businessName: string;
    ownerName: string;
    phone: string;
    address: string;
    addressDetail: string;
    businessNumber?: string;
    tossMerchantNo?: string;
    contractExpiresAt?: string;
    contractStartedAt?: string;
    brand?: string;
    contactName?: string;
    contactPhone?: string;
    operationStatus?: MerchantOperationStatus;
    vanCompany?: string;
  },
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "로그인이 필요합니다." };
  if (!merchantId) return { error: "가맹점을 찾을 수 없습니다." };
  if (!input.businessName.trim()) return { error: "상호명을 입력해주세요." };
  if (input.operationStatus && !MERCHANT_OPERATION_STATUSES.includes(input.operationStatus)) {
    return { error: "잘못된 운영 상태입니다." };
  }

  const admin = createAdminClient();
  const baseValues = {
    business_name: input.businessName.trim(),
    owner_name: input.ownerName.trim(),
    phone: input.phone.trim(),
    address: input.address.trim() || null,
    address_detail: input.addressDetail.trim() || null,
    business_number: input.businessNumber?.trim() || null,
    toss_merchant_no: input.tossMerchantNo?.trim() || null,
    contract_expires_at: input.contractExpiresAt?.trim() || null,
    brand: input.brand?.trim() || null,
  };
  const extendedValues = {
    ...baseValues,
    contact_name: input.contactName?.trim() || null,
    contact_phone: input.contactPhone?.trim() || null,
    operation_status: input.operationStatus ?? "active",
    contract_started_at: input.contractStartedAt?.trim() || null,
  };
  const fullValues = {
    ...extendedValues,
    van_company: input.vanCompany?.trim() || null,
  };

  let { error } = await admin.from("merchants").update(fullValues).eq("id", merchantId);
  if (error && isMissingColumnError(error)) {
    ({ error } = await admin.from("merchants").update(extendedValues).eq("id", merchantId));
  }
  if (error && isMissingColumnError(error)) {
    ({ error } = await admin.from("merchants").update(baseValues).eq("id", merchantId));
  }
  if (error) return { error: error.message };

  revalidatePath("/merchants");
  revalidatePath(`/merchants/${merchantId}`);
  return { error: null };
}

export async function updateMerchantInstallNote(merchantId: string, note: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "로그인이 필요합니다." };
  if (!merchantId) return { error: "가맹점을 찾을 수 없습니다." };
  const trimmed = note.trim();
  if (trimmed.length > 2000) return { error: "특이사항은 2,000자 이하로 입력해주세요." };

  const admin = createAdminClient();
  const { error } = await admin
    .from("merchants")
    .update({ install_note: trimmed || null })
    .eq("id", merchantId);
  if (error) {
    if (isMissingColumnError(error)) {
      return { error: null, skipped: true };
    }
    return { error: error.message, skipped: false };
  }

  revalidatePath("/merchants");
  revalidatePath(`/merchants/${merchantId}`);
  return { error: null, skipped: false };
}

export type MerchantEquipmentStatus = "installed" | "as" | "removed";

function isMissingMerchantEquipmentTable(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /merchant_equipment|schema cache|relation .* does not exist/i.test(error.message ?? "")
  );
}

const EQUIPMENT_SELECT_COLUMNS =
  "id,name,serial_number,status,installed_date,notes,created_at,category,quantity,components,manufacturer,supplier,location,source";
const EQUIPMENT_SELECT_COLUMNS_BASE =
  "id,name,serial_number,status,installed_date,notes,created_at";

export interface MerchantEquipmentInput {
  name: string;
  serialNumber: string;
  installedDate: string;
  notes: string;
  category?: MerchantEquipmentCategory;
  quantity?: number;
  components?: string;
  manufacturer?: string;
  supplier?: string;
  location?: string;
  // 설치관리(/installs) 화면에서 등록/수정할 때만 채운다. merchant_equipment.installation_id는
  // 106번부터 이미 있던 컬럼이라 113/114 미적용 환경에서도 항상 select/insert 가능하다.
  installationId?: string;
}

function validateEquipmentInput(input: MerchantEquipmentInput) {
  if (!input.name.trim()) return "장비명을 입력해주세요.";
  if (input.quantity !== undefined && (!Number.isInteger(input.quantity) || input.quantity < 1)) {
    return "수량은 1 이상의 정수로 입력해주세요.";
  }
  return null;
}

export async function addMerchantEquipment(merchantId: string, input: MerchantEquipmentInput) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "로그인이 필요합니다.", skipped: false, data: null };
  if (!merchantId) return { error: "가맹점을 찾을 수 없습니다.", skipped: false, data: null };
  const validationError = validateEquipmentInput(input);
  if (validationError) return { error: validationError, skipped: false, data: null };

  const admin = createAdminClient();
  const baseValues = {
    merchant_id: merchantId,
    installation_id: input.installationId ?? null,
    name: input.name.trim(),
    serial_number: input.serialNumber.trim() || null,
    installed_date: input.installedDate || null,
    notes: input.notes.trim() || null,
    created_by: user.id,
  };
  const extendedValues = {
    ...baseValues,
    category: input.category ?? "etc",
    quantity: input.quantity ?? 1,
    components: input.components?.trim() || null,
    manufacturer: input.manufacturer?.trim() || null,
    supplier: input.supplier?.trim() || null,
    location: input.location?.trim() || null,
    source: "manual",
  };

  let { data, error } = await admin
    .from("merchant_equipment")
    .insert(extendedValues)
    .select(EQUIPMENT_SELECT_COLUMNS)
    .single();
  if (error && isMissingColumnError(error)) {
    ({ data, error } = await admin
      .from("merchant_equipment")
      .insert(baseValues)
      .select(EQUIPMENT_SELECT_COLUMNS_BASE)
      .single());
  }
  if (error) {
    if (isMissingMerchantEquipmentTable(error)) {
      return { error: null, skipped: true, data: null };
    }
    return { error: error.message, skipped: false, data: null };
  }

  revalidatePath("/merchants");
  revalidatePath(`/merchants/${merchantId}`);
  revalidatePath("/installs");
  return { error: null, skipped: false, data };
}

export async function updateMerchantEquipment(
  id: string,
  merchantId: string,
  input: MerchantEquipmentInput,
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "로그인이 필요합니다." };
  const validationError = validateEquipmentInput(input);
  if (validationError) return { error: validationError };

  const admin = createAdminClient();
  const { error } = await admin
    .from("merchant_equipment")
    .update({
      name: input.name.trim(),
      serial_number: input.serialNumber.trim() || null,
      installed_date: input.installedDate || null,
      notes: input.notes.trim() || null,
      category: input.category ?? "etc",
      quantity: input.quantity ?? 1,
      components: input.components?.trim() || null,
      manufacturer: input.manufacturer?.trim() || null,
      supplier: input.supplier?.trim() || null,
      location: input.location?.trim() || null,
      // installationId가 전달되지 않으면(=/merchants에서 편집) 기존 값을 건드리지 않는다.
      ...(input.installationId ? { installation_id: input.installationId } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) {
    if (isMissingColumnError(error)) {
      return { error: "설치 구성 상세 정보를 아직 사용할 수 없습니다. (마이그레이션 미적용)" };
    }
    return { error: error.message };
  }

  revalidatePath("/merchants");
  revalidatePath(`/merchants/${merchantId}`);
  revalidatePath("/installs");
  return { error: null };
}

export async function updateMerchantEquipmentStatus(id: string, status: MerchantEquipmentStatus) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "로그인이 필요합니다." };

  const admin = createAdminClient();
  const { error } = await admin
    .from("merchant_equipment")
    .update({ status, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) return { error: error.message };

  revalidatePath("/merchants");
  revalidatePath("/installs");
  return { error: null };
}

export async function deleteMerchantEquipment(id: string) {
  const authError = await requireDeletePermission();
  if (authError) return { error: authError };
  if (!id) return { error: null };

  const admin = createAdminClient();
  // merchant_id를 스냅샷에서 회수해 삭제 후 해당 가맹점 페이지를 재검증한다.
  const snapshots = await fetchRowsForDeletion("merchant_equipment", [id]);
  const { error } = await admin.from("merchant_equipment").delete().eq("id", id);
  if (error) return { error: error.message };
  await recordDeletions("merchant_equipment", snapshots);

  revalidatePath("/merchants");
  revalidatePath("/installs");
  const merchantId = snapshots[0]?.merchant_id;
  if (typeof merchantId === "string") revalidatePath(`/merchants/${merchantId}`);
  return { error: null };
}

export async function deleteMerchants(ids: string[]) {
  const authError = await requireDeletePermission();
  if (authError) return { error: authError, deletedCount: 0 };
  if (!ids.length) return { error: null, deletedCount: 0 };
  const supabase = createAdminClient();
  // 묶음 중간에 실패하면 앞 묶음은 이미 지워진 상태다. 몇 건이 지워졌는지 함께 돌려줘
  // 호출부가 "일부만 지워졌다"고 알리고 목록도 새로 고칠 수 있게 한다.
  let deletedCount = 0;
  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    const chunk = ids.slice(i, i + CHUNK_SIZE);
    // 가맹점을 지우면 메모·장비 등 연결 데이터도 CASCADE로 사라지므로 삭제 전에 스냅샷을 남긴다
    const snapshots = await fetchRowsForDeletion("merchants", chunk);
    const { error } = await supabase.from("merchants").delete().in("id", chunk);
    if (error) return { error: describeMerchantDeleteError(error), deletedCount };
    deletedCount += chunk.length;
    await recordDeletions("merchant", snapshots);
  }
  return { error: null, deletedCount };
}

export interface LinkedHistorySource {
  franchise: {
    id: string;
    business_name: string | null;
    memo: string | null;
    created_at: string;
  } | null;
  installs: {
    id: string;
    customer_name: string | null;
    delivery_type: string | null;
    created_at: string;
    notes: string | null;
  }[];
}

// 가맹점 360에서 가맹접수(franchise_applications.memo)·기술지원(installations.notes) 히스토리를
// 탭 이동 없이 보기 위한 읽기 전용 조회. 로그인 사용자 권한(RLS) 그대로 읽는다.
export async function getMerchantLinkedHistory(
  franchiseApplicationId: string,
): Promise<{ ok: true; data: LinkedHistorySource } | { ok: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "로그인이 필요합니다." };
  if (!franchiseApplicationId) return { ok: true, data: { franchise: null, installs: [] } };

  const [appRes, instRes] = await Promise.all([
    supabase
      .from("franchise_applications")
      .select("id,business_name,memo,created_at")
      .eq("id", franchiseApplicationId)
      .maybeSingle(),
    supabase
      .from("installations")
      .select("id,customer_name,delivery_type,created_at,notes")
      .eq("franchise_application_id", franchiseApplicationId)
      .order("created_at", { ascending: true }),
  ]);
  if (appRes.error) return { ok: false, error: appRes.error.message };
  if (instRes.error) return { ok: false, error: instRes.error.message };
  return {
    ok: true,
    data: {
      franchise: (appRes.data as LinkedHistorySource["franchise"]) ?? null,
      installs: (instRes.data ?? []) as LinkedHistorySource["installs"],
    },
  };
}
