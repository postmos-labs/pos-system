"use client";

import { useState, useMemo, useEffect, useCallback, useRef, memo, Fragment } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { formatPhone, thumbUrl } from "@/lib/format";
import { useColumnWidths } from "@/hooks/useColumnWidths";
import { format } from "date-fns";
import { ko } from "date-fns/locale";
import { kstWallClock } from "@/lib/date";
import {
  Plus,
  Search,
  RefreshCw,
  Download,
  GripVertical,
  Trash2,
  ChevronDown,
  Percent,
  Star,
} from "lucide-react";
import type { Profile, FranchiseApplication, VanGroup } from "@/types";
import { FRANCHISE_STATUS_LABEL, VAN_GROUP_LABEL } from "@/types";
import { TOSS_ONLY_OTHER_PATTERN } from "@/lib/vanGroup";
import { CHANNEL_KEYS, resolveChannel } from "@/lib/franchiseChannel";
import { useToast } from "@/components/ui/Toast";
import BulkConfirmDialog from "@/components/ui/BulkConfirmDialog";
import { NotificationHistory } from "@/components/ui/NotificationHistory";
import FormModal from "@/components/ui/FormModal";
import MemoHistoryPanel from "@/components/ui/MemoHistoryPanel";
import InstallationPostHistoryPanel from "@/components/ui/InstallationPostHistoryPanel";
import RateBadge from "@/components/ui/RateBadge";
import InstallationActivityHistory from "@/components/ui/InstallationActivityHistory";
import ApprovalNoteTimeline from "@/components/ui/ApprovalNoteTimeline";
import { appendApprovalNote, type ApprovalNote } from "@/lib/approvalNotes";
import {
  canApproveFirstBy,
  canApproveFinalBy,
  skipsFirstApproval,
  canForceCompleteBy,
  blocksApprovalRequest,
} from "@/lib/auth/installApproval";
import { AppSelect } from "@/components/ui/AppSelect";
import {
  installBadge,
  isInstallSoon,
  effectiveOpenDate,
  isConfirmedOpenDate,
} from "@/lib/openSchedule";
import { DatePickerField, CalendarPopoverButton } from "@/components/ui/DatePickerField";
import { VanBadge } from "@/components/ui/VanBadge";
import { PRODUCT_CATALOG, QtyStepper, InstallItemsEditor } from "./InstallItemsEditor";
import {
  approveInstallationCompletion,
  approveInstallationStatusByTeamLead,
  changeInstallationAssignment,
  changeInstallationStatus,
  createInstallation,
  deleteInstallations,
  rejectInstallationStatusApproval,
  requestInstallationCompletion,
  completeInstallationByTeamLead,
  requestInstallationStatusApproval,
  rescheduleInstallationByTeamLead,
  sendInstallTransitNotice,
  setInstallMethod,
} from "./actions";
import type { MerchantEquipmentItem } from "../merchants/merchant360";
import InstallDetailDrawer, { type InstallFranchiseDetail } from "./InstallDetailDrawer";
import type { DeliveryChecklist } from "./deliveryChecklist";
import DeliveryChecklistModal from "./DeliveryChecklistModal";
import ShipmentModal from "./ShipmentModal";
import { fetchDeliverySentAt } from "./deliverySentAt";
import {
  INSTALL_METHODS,
  INSTALL_METHOD_BADGE,
  INSTALL_METHOD_LABEL,
  flowDeliveryType,
  installMethodOf,
  isInstallMethod,
  isMissingInstallMethodColumn,
  isShippingFlow,
  type InstallMethod,
} from "@/lib/installMethod";
import {
  STATUS_LABELS,
  STATUS_COLORS,
  statusLabel,
  statusOrderFor,
  APPROVAL_TARGETS,
  type DeliveryType,
  DELIVERY_TYPE_LABELS,
  DELIVERY_TYPE_BADGE_COLORS,
  DELIVERY_TYPE_SOLID_COLORS,
  deliveryTypeOf,
} from "./installStatus";
import { kstToday, kstDate, formatKst } from "@/lib/date";

// merchants/loadMerchant360.ts의 fetchEquipmentRows와 같은 컬럼 세트. 114번 마이그레이션 미적용
// 환경(카테고리/수량 등 컬럼 없음)에서도 가맹접수 원본 정보 드로어가 깨지지 않도록 기본 컬럼으로
// 재조회한다.
const EQUIPMENT_COLUMNS_EXTENDED =
  "id,name,serial_number,status,installed_date,notes,created_at,category,quantity,components,manufacturer,supplier,location,source";
const EQUIPMENT_COLUMNS_BASE = "id,name,serial_number,status,installed_date,notes,created_at";
function isMissingEquipmentColumnError(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    /column .* does not exist/i.test(error.message ?? "")
  );
}

const VAN_TONE = {
  all: {
    activeBox: "border-slate-900 bg-white",
    idleBox: "border-slate-200 bg-white hover:border-slate-300",
    activeLabel: "text-slate-900",
    idleLabel: "text-slate-500",
    activeValue: "text-slate-900",
    idleValue: "text-slate-500",
    dot: "",
  },
  toss: {
    activeBox: "border-blue-600 bg-blue-50",
    idleBox: "border-slate-200 bg-white hover:border-blue-300",
    activeLabel: "text-blue-700",
    idleLabel: "text-blue-600",
    activeValue: "text-blue-700",
    idleValue: "text-slate-500",
    dot: "bg-blue-600",
  },
  kicc: {
    activeBox: "border-emerald-600 bg-emerald-50",
    idleBox: "border-slate-200 bg-white hover:border-emerald-300",
    activeLabel: "text-emerald-700",
    idleLabel: "text-emerald-600",
    activeValue: "text-emerald-700",
    idleValue: "text-slate-500",
    dot: "bg-emerald-600",
  },
  nice: {
    activeBox: "border-orange-600 bg-orange-50",
    idleBox: "border-slate-200 bg-white hover:border-orange-300",
    activeLabel: "text-orange-700",
    idleLabel: "text-orange-600",
    activeValue: "text-orange-700",
    idleValue: "text-slate-500",
    dot: "bg-orange-600",
  },
} as const;

export interface Installation {
  id: string;
  customer_name: string;
  contact_name?: string;
  customer_phone?: string;
  items: { name: string; quantity: number }[];
  status: string;
  assigned_to?: string;
  notes?: string;
  completion_photo_urls?: string[];
  status_token: string;
  created_by?: string;
  created_at: string;
  assignee?: { name: string } | null;
  creator?: { name: string } | null;
  // page.tsx / fetchInstalls에서 franchise_applications를 조인해 가져온다.
  franchise?: {
    van_company: string | null;
    open_date?: string | null;
    channel?: string | null;
    reception_channel?: string | null;
  } | null;
  franchise_application_id?: string;
  /** 설치 방식 — 방문설치 / 자가설치 / 외부기사 (supabase/160). 비어 있으면 delivery_type으로 판단 */
  install_method?: string | null;
  external_tech_id?: string | null;
  external_tech_name?: string | null;
  external_install_date?: string | null;
  external_fee?: number | null;
  external_work_note?: string | null;
  /** 발송완료 표시 시각 (supabase/163). 상태는 그대로 두고 방식 옆에 표시만 붙인다 */
  shipment_completed_at?: string | null;
  /** 설치건 고유 번호 — 목록 No 칸. 필터·정렬과 무관하게 바뀌지 않는다 (supabase/159) */
  install_no?: number | null;
  /** 가맹접수와 연결되지 않은 설치건의 인입경로 (supabase/156) */
  channel?: string | null;
  woo_customer_id?: string;
  address?: string;
  delivery_type?: string;
  scheduled_date?: string;
  scheduled_time?: string;
  open_date?: string | null;
  /** 택배발송 목록 특이사항 — 표에서 바로 적는 한 줄 메모 (supabase/168). 비고(히스토리)와 별개 */
  special_note?: string | null;
  tracking_number?: string;
  sort_order?: number | null;
  last_notify_status?: string;
  last_notify_at?: string;
  delivery_checklist?: DeliveryChecklist | null;
}

interface Props {
  profile: Profile;
  techUsers: { id: string; name: string }[];
  initialInstalls: Installation[];
  mineOnly?: boolean;
  deliveryOnly?: boolean;
  initialHighlightId?: string;
  initialCompletionApprovals: Record<string, CompletionApproval>;
  initialApprovalNoteHistory?: Record<string, ApprovalNote[]>;
  initialDeliveryStats?: { total: number; completed: number };
  van?: VanGroup | "";
  vanCounts?: {
    all: number | null;
    toss: number | null;
    kicc: number | null;
    nice: number | null;
  };
  methodCounts?: Record<InstallMethod, number>;
  /** 택배발송 탭: 설치건별 택배발송 처리 시각 (deliverySentAt.ts) */
  initialDeliverySentAt?: Record<string, string>;
}

export type CompletionApproval = {
  installation_id: string;
  status: "requested" | "responsible_approved" | "approved";
  target_status: string;
  request_payload?: {
    scheduled_date?: string;
    scheduled_time?: string;
    eta?: string;
    skip_notify?: boolean;
    checklist?: { label: string; checked: boolean }[];
  };
  requested_by: string | null;
  requested_by_name: string;
  responsible_approved_by_name?: string | null;
  approved_by: string | null;
  approved_by_name: string | null;
  approval_notes: ApprovalNote[];
};

// 발송완료 배지용 짧은 시각 — "12. 02. 14:30" (한국 시간)
function formatSentAt(value: string) {
  return formatKst(value, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

const PAGE_SIZE = 50;
const FETCH_LIMIT = 300;

// 설치건의 인입경로 — 가맹접수에서 넘어온 건은 가맹접수의 channel, 직접 만든 건은 설치건의 channel(156).
// stored는 실제로 저장된 값이 있을 때만 채워진다(접수채널 문구로 추정한 값은 저장값이 아니다).
function installChannelSource(inst: Installation) {
  const linked = !!inst.franchise_application_id;
  const tone = linked
    ? resolveChannel(inst.franchise?.channel, inst.franchise?.reception_channel)
    : resolveChannel(inst.channel);
  const stored = !tone.inferred && tone.key !== "none" ? tone.key : null;
  // 값이 없을 때 어디서 온 건인지로 문구를 나눈다 — 가맹접수 쪽을 고칠지, 여기서 지정할지 바로 알 수 있게.
  const missingLabel = linked ? "가맹접수 미지정" : "설치관리 등록건 · 지정필요";
  const inferredHint = tone.inferred
    ? `접수채널 "${inst.franchise?.reception_channel}"로 보아 ${tone.label}로 추정`
    : undefined;
  return { linked, stored, tone, missingLabel, inferredHint };
}

const MAIN_COLUMNS = [
  { key: "name", label: "상호명" },
  { key: "channel", label: "인입경로" },
  { key: "delivery_type", label: "구분" },
  { key: "scheduled_date", label: "설치예정일" },
  { key: "open_date", label: "오픈일" },
  { key: "phone", label: "전화번호" },
  { key: "items", label: "제품" },
  { key: "status", label: "상태" },
  { key: "tech", label: "담당기사" },
  { key: "notes", label: "비고" },
  { key: "date", label: "등록일" },
] as const;
const DEFAULT_WIDTHS: Record<string, number> = {
  name: 140,
  channel: 160,
  delivery_type: 240,
  scheduled_date: 126,
  open_date: 116,
  special_note: 200,
  phone: 120,
  tracking_number: 140,
  items: 160,
  status: 110,
  tech: 90,
  notes: 150,
  date: 100,
};
const COL_WIDTHS_STORAGE_KEY = "installs_col_widths";

interface CreateFormProps {
  techUsers: { id: string; name: string }[];
  onSubmit: (v: {
    customerName: string;
    contactName: string;
    customerPhone: string;
    address: string;
    assignedTo: string;
    notes: string;
    items: { name: string; quantity: number }[];
    deliveryType: DeliveryType;
    installMethod: InstallMethod | null;
    scheduledDate: string;
    scheduledTime: string;
  }) => Promise<void>;
  submitting: boolean;
  onCancel: () => void;
  onClose: () => void;
  deliveryOnly?: boolean;
  initial?: {
    customerName: string;
    contactName: string;
    customerPhone: string;
    address: string;
    deliveryType: DeliveryType;
  };
}
const CreateForm = memo(function CreateForm({
  techUsers,
  onSubmit,
  submitting,
  onCancel,
  onClose,
  deliveryOnly,
  initial,
}: CreateFormProps) {
  const [form, setForm] = useState({
    customerName: initial?.customerName ?? "",
    contactName: initial?.contactName ?? "",
    customerPhone: initial?.customerPhone ?? "",
    address: initial?.address ?? "",
    assignedTo: "",
    notes: "",
    scheduledDate: "",
    scheduledTime: "",
  });
  // 구분 "택배발송"은 없어졌다. 들어온 값이 delivery면 구분 설치 + 방식 자가설치로 해석한다.
  const [deliveryType, setDeliveryType] = useState<DeliveryType>(
    initial?.deliveryType === "delivery" ? "install" : (initial?.deliveryType ?? "install"),
  );
  const [method, setMethod] = useState<InstallMethod>(
    initial?.deliveryType === "delivery" || deliveryOnly ? "self" : "visit",
  );
  const [cartProduct, setCartProduct] = useState(PRODUCT_CATALOG[0]);
  const [cartCustomName, setCartCustomName] = useState("");
  const [cartQty, setCartQty] = useState(1);
  const [cartItems, setCartItems] = useState<{ name: string; quantity: number }[]>([]);

  function addToCart() {
    const name = cartCustomName.trim() || cartProduct;
    if (!name) return;
    setCartItems((prev) => {
      const existing = prev.find((i) => i.name === name);
      if (existing)
        return prev.map((i) => (i.name === name ? { ...i, quantity: i.quantity + cartQty } : i));
      return [...prev, { name, quantity: cartQty }];
    });
    setCartQty(1);
    setCartCustomName("");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await onSubmit({
      customerName: form.customerName,
      contactName: form.contactName,
      customerPhone: form.customerPhone,
      address: form.address,
      assignedTo: form.assignedTo,
      notes: form.notes,
      items: cartItems,
      deliveryType,
      installMethod: ["install", "transfer"].includes(deliveryType) ? method : null,
      scheduledDate: form.scheduledDate,
      scheduledTime: form.scheduledTime,
    });
    setForm({
      customerName: "",
      contactName: "",
      customerPhone: "",
      address: "",
      assignedTo: "",
      notes: "",
      scheduledDate: "",
      scheduledTime: "",
    });
    setDeliveryType("install");
    setMethod(deliveryOnly ? "self" : "visit");
    setCartItems([]);
  }

  return (
    <FormModal
      title={deliveryOnly ? "새 택배발송건 등록" : "새 설치건 등록"}
      onClose={onClose}
      maxWidthClassName="max-w-3xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {!deliveryOnly && (
          <div className="flex gap-2">
            {(["install", "name_change", "transfer", "as"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setDeliveryType(t)}
                className={`text-xs font-semibold px-4 py-2 rounded-lg border transition-colors ${deliveryType === t ? DELIVERY_TYPE_SOLID_COLORS[t] : "bg-white text-slate-500 border-slate-200"}`}
              >
                {DELIVERY_TYPE_LABELS[t]}
              </button>
            ))}
          </div>
        )}
        {["install", "transfer"].includes(deliveryType) && (
          <div>
            <label className="block text-xs text-slate-500 mb-1">설치 방식</label>
            <div className="flex gap-2">
              {INSTALL_METHODS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMethod(m)}
                  className={`text-xs font-semibold px-4 py-2 rounded-lg border transition-colors ${method === m ? INSTALL_METHOD_BADGE[m] : "bg-white text-slate-500 border-slate-200"}`}
                >
                  {INSTALL_METHOD_LABEL[m]}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-slate-500 mb-1">상호명 *</label>
            <input
              required
              value={form.customerName}
              onChange={(e) => setForm((f) => ({ ...f, customerName: e.target.value }))}
              className={INPUT}
              placeholder="가맹점 상호명"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">고객명</label>
            <input
              value={form.contactName}
              onChange={(e) => setForm((f) => ({ ...f, contactName: e.target.value }))}
              className={INPUT}
              placeholder="홍길동"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">전화번호</label>
            <input
              value={form.customerPhone}
              onChange={(e) =>
                setForm((f) => ({ ...f, customerPhone: formatPhone(e.target.value) }))
              }
              className={INPUT}
              placeholder="01012345678"
            />
          </div>
          {techUsers.length > 0 && (
            <div>
              <label className="block text-xs text-slate-500 mb-1">담당 기사</label>
              <AppSelect
                value={form.assignedTo}
                onValueChange={(value) => setForm((f) => ({ ...f, assignedTo: value }))}
                aria-label="담당 기사"
                className="w-full"
                options={[
                  { value: "", label: "미배정" },
                  ...techUsers.map((t) => ({ value: t.id, label: t.name })),
                ]}
              />
            </div>
          )}
          <div className="col-span-2">
            <label className="block text-xs text-slate-500 mb-1">주소</label>
            <input
              value={form.address}
              onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
              className={INPUT}
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">설치 예정일</label>
            <DatePickerField
              value={form.scheduledDate}
              onChange={(value) => setForm((f) => ({ ...f, scheduledDate: value }))}
              ariaLabel="설치 예정일"
              className="w-full"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">희망 시간대</label>
            <input
              type="time"
              value={form.scheduledTime}
              onChange={(e) => setForm((f) => ({ ...f, scheduledTime: e.target.value }))}
              className={INPUT}
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">비고</label>
            <input
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              className={INPUT}
            />
          </div>
          <div className="col-span-2">
            <label className="block text-xs text-slate-500 mb-1">제품 추가</label>
            <div className="flex gap-2">
              <AppSelect
                value={cartProduct}
                onValueChange={(value) => {
                  setCartProduct(value);
                  setCartCustomName("");
                }}
                aria-label="제품 선택"
                className="w-full"
                options={PRODUCT_CATALOG.map((p) => ({ value: p, label: p }))}
              />
              <QtyStepper value={cartQty} onChange={setCartQty} />
              <button
                type="button"
                onClick={addToCart}
                className="px-4 py-2 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200"
              >
                추가
              </button>
            </div>
            <input
              value={cartCustomName}
              onChange={(e) => setCartCustomName(e.target.value)}
              placeholder="목록에 없는 제품은 직접 입력"
              className="mt-1.5 border border-slate-200 rounded-lg px-3 py-2 text-sm w-full"
            />
            {cartItems.length > 0 && (
              <ul className="mt-2 space-y-1">
                {cartItems.map((it) => (
                  <li
                    key={it.name}
                    className="flex justify-between items-center bg-slate-50 rounded-lg px-3 py-2 text-sm gap-2"
                  >
                    <span className="flex-1">{it.name}</span>
                    <QtyStepper
                      size="sm"
                      value={it.quantity}
                      onChange={(q) =>
                        setCartItems((prev) =>
                          prev.map((i) => (i.name === it.name ? { ...i, quantity: q } : i)),
                        )
                      }
                    />
                    <button
                      type="button"
                      onClick={() => setCartItems((prev) => prev.filter((i) => i.name !== it.name))}
                      className="text-red-400 text-xs"
                    >
                      삭제
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <div className="flex gap-2 justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 border border-slate-200 rounded-xl text-sm text-slate-600"
          >
            취소
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="px-5 py-2 bg-blue-600 text-white rounded-xl text-sm font-semibold disabled:opacity-50"
          >
            {submitting ? "등록 중..." : "등록"}
          </button>
        </div>
      </form>
    </FormModal>
  );
});

const EditableInstallText = memo(function EditableInstallText({
  value,
  onSave,
  inputRef,
}: {
  value: string;
  onSave: (v: string) => void;
  inputRef?: (el: HTMLInputElement | null) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      ref={inputRef}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text !== value) onSave(text);
      }}
      onClick={(e) => e.stopPropagation()}
      className="w-full bg-white border border-slate-200 rounded px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400"
    />
  );
});

export default function InstallsClient({
  profile,
  techUsers,
  initialInstalls,
  mineOnly,
  deliveryOnly,
  initialHighlightId,
  initialCompletionApprovals,
  initialApprovalNoteHistory = {},
  initialDeliveryStats = { total: 0, completed: 0 },
  van = "",
  vanCounts = { all: null, toss: null, kicc: null, nice: null },
  methodCounts,
  initialDeliverySentAt = {},
}: Props) {
  const canEdit = ["tech", "cs", "admin", "master"].includes(profile.role);
  // 일정변경은 서버(requestInstallationStatusApproval)가 tech/admin/master만 받는다. cs는 버튼을 숨긴다.
  const canReschedule = ["tech", "admin", "master"].includes(profile.role);
  const canDelete = profile.role === "admin" || profile.role === "master" || !!profile.can_delete;
  const toast = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();

  function selectVan(next: VanGroup | "") {
    const params = new URLSearchParams(searchParams.toString());
    if (next) params.set("van", next);
    else params.delete("van");
    router.push(`?${params.toString()}`);
  }
  const [installs, setInstalls] = useState<Installation[]>(initialInstalls);
  const [deliveryStats, setDeliveryStats] = useState(initialDeliveryStats);
  const [loading, setLoading] = useState(false);
  const [hitFetchLimit, setHitFetchLimit] = useState(initialInstalls.length >= FETCH_LIMIT);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deletingSelected, setDeletingSelected] = useState(false);
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [showForm, setShowForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [detailInst, setDetailInst] = useState<Installation | null>(null);
  const [detailDraft, setDetailDraft] = useState<{
    customer_name: string;
    contact_name: string;
    customer_phone: string;
    address: string;
    scheduled_date: string;
    scheduled_time: string;
    open_date: string;
    tracking_number: string;
    items: { name: string; quantity: number }[];
    notes: string;
  } | null>(null);
  const [shipmentInst, setShipmentInst] = useState<Installation | null>(null);
  const [deliverySentAt, setDeliverySentAt] =
    useState<Record<string, string>>(initialDeliverySentAt);
  const [methodFilter, setMethodFilter] = useState<InstallMethod | null>(() => {
    const value = searchParams.get("method");
    return isInstallMethod(value) ? value : null;
  });
  const [completeModal, setCompleteModal] = useState<{ id: string; notes: string } | null>(null);
  const completeNotesRef = useRef<HTMLTextAreaElement>(null);
  const [completePhotos, setCompletePhotos] = useState<File[]>([]);
  const [completing, setCompleting] = useState(false);
  const [completionApprovals, setCompletionApprovals] = useState(initialCompletionApprovals);
  const [approvalNoteHistory, setApprovalNoteHistory] = useState(initialApprovalNoteHistory);

  // 삭제된 설치건의 승인 상태를 화면에서도 걷어낸다. DB에서는 FK ON DELETE CASCADE로 함께
  // 사라지지만, 화면 상태에 남으면 승인 대기 건수가 지운 건을 계속 세고 붉은 강조도 남는다.
  const removeApprovalState = useCallback((ids: string[]) => {
    if (!ids.length) return;
    const drop = new Set(ids);
    setCompletionApprovals((prev) =>
      ids.some((id) => id in prev)
        ? Object.fromEntries(Object.entries(prev).filter(([id]) => !drop.has(id)))
        : prev,
    );
    setApprovalNoteHistory((prev) =>
      ids.some((id) => id in prev)
        ? Object.fromEntries(Object.entries(prev).filter(([id]) => !drop.has(id)))
        : prev,
    );
  }, []);
  const completingRef = useRef(false);
  const [rejectModal, setRejectModal] = useState<{ id: string; reason: string } | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [cancelModal, setCancelModal] = useState<{ id: string; reason: string } | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [transitModal, setTransitModal] = useState<{ id: string; eta: string } | null>(null);
  const [checklistModal, setChecklistModal] = useState<{
    id: string;
    thenStatus: string | null;
  } | null>(null);
  const [transitNoticeModal, setTransitNoticeModal] = useState<{ id: string; eta: string } | null>(
    null,
  );
  const [sendingTransitNotice, setSendingTransitNotice] = useState(false);
  const [mobileExpandedId, setMobileExpandedId] = useState<string | null>(null);
  const highlightId =
    initialHighlightId ??
    (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("id") : null);
  const highlightAppliedRef = useRef(false);
  const fetchedHighlightRef = useRef<string | null>(null);
  useEffect(() => {
    if (!highlightId || highlightAppliedRef.current) return;
    const target = installs.find((i) => i.id === highlightId);
    if (!target) {
      // 목록은 300건 상한이라 오래된 건이나 다른 배송유형 건은 실려 있지 않다.
      // 캘린더에서 넘어온 경우가 이에 해당하므로 그 건만 따로 불러와 상세를 연다.
      if (fetchedHighlightRef.current === highlightId) return;
      fetchedHighlightRef.current = highlightId;
      void (async () => {
        const { data } = await supabase
          .from("installations")
          .select(
            "*, assignee:profiles!installations_assigned_to_fkey(name), creator:profiles!installations_created_by_fkey(name), franchise:franchise_applications(van_company, open_date, channel, reception_channel)",
          )
          .eq("id", highlightId)
          .maybeSingle();
        if (data)
          setInstalls((prev) =>
            prev.some((i) => i.id === data.id) ? prev : [data as unknown as Installation, ...prev],
          );
      })();
      return;
    }
    highlightAppliedRef.current = true;
    setMobileExpandedId(highlightId);
    openInstallDetail(target);
    setSearch("");
    setStatusFilter("");
    setTechFilter("");
    setDateFrom("");
    setDateTo("");
    setDeliveryTab("all");
    if (target.status === "rejected") setShowRejected(true);
    if (target.status === "completed") setShowCompleted(true);
    document.getElementById(`install-card-${highlightId}`)?.scrollIntoView({ block: "center" });
  }, [highlightId, installs]);
  const [createPrefill, setCreatePrefill] = useState<{
    customerName: string;
    contactName: string;
    customerPhone: string;
    address: string;
    deliveryType: DeliveryType;
  } | null>(null);
  const prefillAppliedRef = useRef(false);
  useEffect(() => {
    if (prefillAppliedRef.current || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const newParam = params.get("new");
    if (newParam !== "as" && newParam !== "delivery") return;
    prefillAppliedRef.current = true;
    const merchantId = params.get("merchantId");

    async function loadPrefill() {
      let seed = {
        customerName: "",
        contactName: "",
        customerPhone: "",
        address: "",
        deliveryType: newParam as DeliveryType,
      };
      if (merchantId) {
        const supabase = createClient();
        const { data } = await supabase
          .from("merchants")
          .select("business_name, contact_name, contact_phone, phone, address, address_detail")
          .eq("id", merchantId)
          .maybeSingle();
        if (data) {
          seed = {
            customerName: data.business_name ?? "",
            contactName: data.contact_name ?? "",
            customerPhone: data.contact_phone ?? data.phone ?? "",
            address: [data.address, data.address_detail].filter(Boolean).join(" "),
            deliveryType: newParam as DeliveryType,
          };
        }
      }
      setCreatePrefill(seed);
      setShowForm(true);
      router.replace(window.location.pathname);
    }
    loadPrefill();
  }, [router]);
  const [sendingTransit, setSendingTransit] = useState(false);
  const [scheduleModal, setScheduleModal] = useState<{
    id: string;
    date: string;
    time: string;
    isReschedule?: boolean;
  } | null>(null);
  const [sendingSchedule, setSendingSchedule] = useState(false);
  const [editingNotes, setEditingNotes] = useState<{ id: string; value: string } | null>(null);
  const [todayScheduled, setTodayScheduled] = useState<
    { id: string; business_name?: string; owner_name?: string }[]
  >([]);
  const [statusFilter, setStatusFilter] = useState("");
  // 승인 요청이 올라간 건만 추려 보는 필터. 승인이 밀리면 현장이 멈추므로 눈에 띄게 둔다.
  const [pendingOnly, setPendingOnly] = useState(false);
  const [installSoonOnly, setInstallSoonOnly] = useState(false);
  const [techFilter, setTechFilter] = useState("");
  const [showRejected, setShowRejected] = useState(false);
  const [showCanceled, setShowCanceled] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const [franchiseDetail, setFranchiseDetail] = useState<InstallFranchiseDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  // 가맹접수 원본 정보 섹션에서 함께 보여주는 실제 설치 구성(merchant_equipment) 상태.
  // franchise_application_id -> merchants 역조회로 구한 merchantId가 null이면 연결된 가맹점이
  // 없다는 뜻 — InstallCompositionSection이 이 경우 저장을 막고 이유를 보여준다.
  const [compositionMerchantId, setCompositionMerchantId] = useState<string | null>(null);
  const [compositionEquipment, setCompositionEquipment] = useState<MerchantEquipmentItem[]>([]);
  const [deliveryTab, setDeliveryTab] = useState<"all" | DeliveryType>("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [checklistItems, setChecklistItems] = useState<{ label: string; checked: boolean }[]>([]);
  const [showMonthlyStats, setShowMonthlyStats] = useState(false);
  const [skipNotify, setSkipNotify] = useState(false);
  const [rowDragId, setRowDragId] = useState<string | null>(null);
  const [historyOpenId, setHistoryOpenId] = useState<string | null>(null);
  const [postHistoryOpenId, setPostHistoryOpenId] = useState<string | null>(null);
  const [savingRowId, setSavingRowId] = useState<string | null>(null);
  const [notePrompt, setNotePrompt] = useState<{
    title: string;
    placeholder?: string;
    value: string;
  } | null>(null);
  const notePromptResolveRef = useRef<((value: string | null) => void) | null>(null);
  const { colWidths, startResize } = useColumnWidths(COL_WIDTHS_STORAGE_KEY, DEFAULT_WIDTHS);

  function promptNote(title: string, options?: { placeholder?: string }): Promise<string | null> {
    return new Promise((resolve) => {
      notePromptResolveRef.current = resolve;
      setNotePrompt({ title, placeholder: options?.placeholder, value: "" });
    });
  }

  function resolveNotePrompt(value: string | null) {
    const resolve = notePromptResolveRef.current;
    notePromptResolveRef.current = null;
    setNotePrompt(null);
    resolve?.(value);
  }

  const supabase = createClient();

  function buildDetailDraft(inst: Installation) {
    return {
      customer_name: inst.customer_name,
      contact_name: inst.contact_name ?? "",
      customer_phone: inst.customer_phone ?? "",
      address: inst.address ?? "",
      scheduled_date: inst.scheduled_date ?? "",
      scheduled_time: inst.scheduled_time ?? "",
      open_date: inst.open_date ?? "",
      tracking_number: inst.tracking_number ?? "",
      items: inst.items ?? [],
      notes: inst.notes ?? "",
    };
  }

  async function fetchInstalls() {
    setLoading(true);
    const installsSelect = van
      ? "*, assignee:profiles!installations_assigned_to_fkey(name), creator:profiles!installations_created_by_fkey(name), franchise:franchise_applications!inner(van_company, open_date, channel, reception_channel)"
      : "*, assignee:profiles!installations_assigned_to_fkey(name), creator:profiles!installations_created_by_fkey(name), franchise:franchise_applications(van_company, open_date, channel, reception_channel)";
    let query = supabase.from("installations").select(installsSelect);
    if (deliveryOnly) query = query.in("delivery_type", ["delivery", "transfer"]);
    else query = query.neq("delivery_type", "delivery");
    if (van === "kicc") {
      query = query.ilike("franchise.van_company", "%KICC%");
    } else if (van === "nice") {
      query = query.ilike("franchise.van_company", "%NICE%");
    } else if (van === "toss") {
      query = query
        .not("franchise.van_company", "is", null)
        .not("franchise.van_company", "eq", "")
        .not("franchise.van_company", "imatch", TOSS_ONLY_OTHER_PATTERN);
    }
    const { data } = await query
      .order("sort_order", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(FETCH_LIMIT);
    setInstalls((data as any) ?? []);
    if (deliveryOnly) {
      const sentIds = ((data ?? []) as unknown as { id: string; status: string }[])
        .filter((row) => row.status === "delivery_sent")
        .map((row) => row.id);
      fetchDeliverySentAt(supabase, sentIds).then(setDeliverySentAt);
    }
    setHitFetchLimit((data?.length ?? 0) >= FETCH_LIMIT);
    // 승인요청 상태도 함께 다시 읽는다. 목록만 갱신하면 다른 사람이 승인·반려한 뒤에도
    // 이 탭은 "승인 대기"로 알고 있어 강제완료 버튼과 상태 변경이 계속 잠긴다.
    const { data: approvalRows } = await supabase
      .from("installation_completion_approvals")
      .select(
        "installation_id,status,target_status,request_payload,requested_by,requested_by_name,responsible_approved_by_name,approved_by,approved_by_name,approval_notes,requested_at",
      )
      .in("status", ["requested", "responsible_approved"])
      .order("requested_at", { ascending: true });
    setCompletionApprovals(
      Object.fromEntries(
        (approvalRows ?? []).map((row) => [row.installation_id, row]),
      ) as unknown as typeof completionApprovals,
    );
    setLoading(false);
    if (!deliveryOnly && !mineOnly) {
      const { data: deliveryRows } = await supabase
        .from("installations")
        .select("status")
        .eq("delivery_type", "delivery");
      setDeliveryStats({
        total: deliveryRows?.length ?? 0,
        completed: (deliveryRows ?? []).filter((row) => row.status === "completed").length,
      });
    }
  }

  async function openFranchiseDetail(franchiseId: string) {
    setLoadingDetail(true);
    setFranchiseDetail({});
    setCompositionMerchantId(null);
    setCompositionEquipment([]);
    const [{ data }, { data: merchantRow }] = await Promise.all([
      supabase
        .from("franchise_applications")
        .select(
          "*, sales:profiles!franchise_applications_sales_id_fkey(name), cs:profiles!franchise_applications_cs_id_fkey(name)",
        )
        .eq("id", franchiseId)
        .single(),
      // 실제 설치 구성(merchant_equipment)의 정본은 merchant_id 기준이라, 이 설치건이 연결된
      // franchise_application_id로 merchants를 역조회해야 한다(merchants-360/decisions.md).
      supabase
        .from("merchants")
        .select("id")
        .eq("franchise_application_id", franchiseId)
        .maybeSingle(),
    ]);
    setFranchiseDetail((data as InstallFranchiseDetail | null) ?? null);
    setLoadingDetail(false);

    const merchantId = merchantRow?.id ?? null;
    setCompositionMerchantId(merchantId);
    if (!merchantId) return;

    const extended = await supabase
      .from("merchant_equipment")
      .select(EQUIPMENT_COLUMNS_EXTENDED)
      .eq("merchant_id", merchantId)
      .order("created_at", { ascending: false });
    const rows = isMissingEquipmentColumnError(extended.error)
      ? await supabase
          .from("merchant_equipment")
          .select(EQUIPMENT_COLUMNS_BASE)
          .eq("merchant_id", merchantId)
          .order("created_at", { ascending: false })
      : extended;
    setCompositionEquipment((rows.data ?? []) as unknown as MerchantEquipmentItem[]);
  }

  // 설치건 상세 드로어를 연다. 가맹접수 원본 조회(openFranchiseDetail)는 원래 "가맹접수" 버튼을
  // 눌렀을 때만 수행했지만, 이제 드로어 하나에서 두 정보를 같이 보여주므로 드로어가 열리는
  // 시점에 함께 수행한다. 조회 자체(쿼리)는 그대로다.
  function openInstallDetail(inst: Installation) {
    setDetailDraft(buildDetailDraft(inst));
    setDetailInst(inst);
    if (inst.franchise_application_id) {
      openFranchiseDetail(inst.franchise_application_id);
    } else {
      setFranchiseDetail(null);
      setLoadingDetail(false);
      setCompositionMerchantId(null);
      setCompositionEquipment([]);
    }
  }

  function handleFranchiseLinked(
    installationId: string,
    franchiseId: string,
    franchise: NonNullable<Installation["franchise"]>,
    patch: { customer_name: string; notes: string | null },
  ) {
    const notes = patch.notes ?? undefined;
    setInstalls((prev) =>
      prev.map((row) =>
        row.id === installationId
          ? {
              ...row,
              franchise_application_id: franchiseId,
              franchise,
              customer_name: patch.customer_name,
              notes,
            }
          : row,
      ),
    );
    // 열려 있는 드로어의 입력값도 맞춰 둔다 — 안 그러면 저장 시 옛 이름·비고로 되돌아간다.
    setDetailDraft((d) =>
      d ? { ...d, customer_name: patch.customer_name, notes: notes ?? "" } : d,
    );
    openFranchiseDetail(franchiseId);
    toast.success("가맹접수와 연결했습니다.");
  }

  function handleFranchiseUnlinked(
    installationId: string,
    patch: { customer_name: string; notes: string | null },
  ) {
    const notes = patch.notes ?? undefined;
    setInstalls((prev) =>
      prev.map((row) =>
        row.id === installationId
          ? {
              ...row,
              franchise_application_id: undefined,
              franchise: null,
              customer_name: patch.customer_name,
              notes,
            }
          : row,
      ),
    );
    setDetailDraft((d) =>
      d ? { ...d, customer_name: patch.customer_name, notes: notes ?? "" } : d,
    );
    setFranchiseDetail(null);
    setLoadingDetail(false);
    setCompositionMerchantId(null);
    setCompositionEquipment([]);
    toast.success("가맹접수 연결을 해제했습니다.");
  }

  function closeInstallDetail() {
    setDetailInst(null);
    setDetailDraft(null);
    setFranchiseDetail(null);
    setLoadingDetail(false);
    setCompositionMerchantId(null);
    setCompositionEquipment([]);
  }

  function handleInstallPatched(id: string, patch: Partial<Installation>) {
    setInstalls((prev) => prev.map((i) => (i.id === id ? { ...i, ...patch } : i)));
    if ("tracking_number" in patch) {
      setDetailDraft((d) =>
        detailInst?.id === id && d ? { ...d, tracking_number: patch.tracking_number ?? "" } : d,
      );
    }
  }

  // 목록 구분 칸의 설치 방식 드롭다운. 서버(setInstallMethod)가 단계·승인 대기를 다시 확인한다.
  // 방식만 바뀌고 delivery_type은 그대로라 보던 탭·보던 자리에서 움직이지 않는다.
  async function changeInstallMethod(inst: Installation, value: string) {
    if (!isInstallMethod(value) || value === installMethodOf(inst)) return;
    const result = await setInstallMethod({ installationId: inst.id, method: value });
    if (result.error) {
      toast.error(result.error);
      return;
    }
    handleInstallPatched(inst.id, { install_method: value });
    toast.success(`${INSTALL_METHOD_LABEL[value]}(으)로 바꿨습니다.`);
  }

  // 방식별 건수 카드 — 탭과 무관하게 그 방식만 걸러 본다.
  function selectMethod(method: InstallMethod) {
    setMethodFilter((prev) => (prev === method ? null : method));
    setPage(1);
  }

  async function handleCreate(newInstall: {
    customerName: string;
    contactName: string;
    customerPhone: string;
    address: string;
    assignedTo: string;
    notes: string;
    items: { name: string; quantity: number }[];
    deliveryType: DeliveryType;
    installMethod: InstallMethod | null;
    scheduledDate: string;
    scheduledTime: string;
  }) {
    if (!newInstall.customerName) return;
    setSubmitting(true);
    const result = await createInstallation({
      customerName: newInstall.customerName,
      contactName: newInstall.contactName || null,
      customerPhone: newInstall.customerPhone ? formatPhone(newInstall.customerPhone) : null,
      address: newInstall.address || null,
      items: newInstall.items,
      assignedTo: newInstall.assignedTo || null,
      notes: newInstall.notes || null,
      deliveryType: newInstall.deliveryType,
      installMethod: newInstall.installMethod,
      scheduledDate: newInstall.scheduledDate || null,
      scheduledTime: newInstall.scheduledTime || null,
    });
    setSubmitting(false);
    if (result.error || !result.installation) {
      toast.error("등록 실패: " + (result.error ?? "알 수 없는 오류"));
      return;
    }
    setShowForm(false);
    setPage(1);
    const assignee = newInstall.assignedTo
      ? (techUsers.find((t) => t.id === newInstall.assignedTo) ?? null)
      : null;
    setInstalls((prev) => [
      { ...result.installation, assignee, creator: { name: profile.name } } as Installation,
      ...prev,
    ]);
  }

  async function handleStatusChange(id: string, status: string) {
    if (status === "canceled") {
      setCancelModal({ id, reason: "" });
      return;
    }
    if (status === "completed") {
      const inst = installs.find((i) => i.id === id);
      setChecklistItems(
        inst?.delivery_type === "as"
          ? []
          : [
              { label: "전원 정상 확인", checked: false },
              { label: "영수증 프린터 테스트", checked: false },
              { label: "카드단말기 연결", checked: false },
              { label: "설치사진 촬영", checked: false },
              { label: "고객 서명/동의", checked: false },
            ],
      );
      setCompleteModal({ id, notes: inst?.notes ?? "" });
      setCompletePhotos([]);
      return;
    }
    if (status === "in_transit") {
      setTransitModal({ id, eta: "" });
      return;
    }
    if (status === "scheduled") {
      const inst = installs.find((i) => i.id === id);
      setScheduleModal({ id, date: inst?.scheduled_date ?? "", time: inst?.scheduled_time ?? "" });
      return;
    }
    if (status === "reschedule") {
      const inst = installs.find((i) => i.id === id);
      setScheduleModal({
        id,
        date: inst?.scheduled_date ?? "",
        time: inst?.scheduled_time ?? "",
        isReschedule: true,
      });
      return;
    }
    if (status === "preparing") {
      const inst = installs.find((i) => i.id === id);
      if (inst && isShippingFlow(inst)) {
        // 택배 건은 제품준비 전에 실제 발송 장비를 확정한다. 저장되면 이어서 승인요청으로 간다.
        if (completionApprovals[id]) {
          toast.warning("이미 승인 대기 중인 요청이 있습니다. 승인 처리 후 다시 시도해주세요.");
          return;
        }
        setChecklistModal({ id, thenStatus: "preparing" });
        return;
      }
    }
    if (APPROVAL_TARGETS.has(status)) {
      // 대기 중 요청이 있으면 서버가 중복 요청을 거절한다(requestInstallationStatusApproval).
      // 실장급 이상은 select가 열려 있으므로, 눌러서 에러를 보기 전에 여기서 막는다.
      if (completionApprovals[id]) {
        toast.warning("이미 승인 대기 중인 요청이 있습니다. 승인 처리 후 다시 시도해주세요.");
        return;
      }
      await requestStepApproval(id, status);
      return;
    }
    const result = await changeInstallationStatus({ installationId: id, status, skipNotify });
    if (result.error) {
      toast.error("상태 변경 실패: " + result.error);
      return;
    }
    setInstalls((prev) => prev.map((i) => (i.id === id ? { ...i, status } : i)));
  }

  function pendingApproval(
    installationId: string,
    targetStatus: string,
    note: string,
    status: "requested" | "responsible_approved",
    requestPayload: CompletionApproval["request_payload"] = {},
  ): CompletionApproval {
    return {
      installation_id: installationId,
      status,
      target_status: targetStatus,
      request_payload: requestPayload,
      requested_by: profile.id,
      requested_by_name: profile.name,
      responsible_approved_by_name: status === "responsible_approved" ? profile.name : null,
      approved_by: null,
      approved_by_name: null,
      approval_notes: appendApprovalNote(
        [],
        { id: profile.id, name: profile.name, role: profile.approval_role ?? "tech_manager" },
        note,
        "request",
      ),
    };
  }

  const approvalRequestPrompt = skipsFirstApproval(profile.position)
    ? "실장에게 전달할 비고를 입력해주세요."
    : "팀장에게 전달할 비고를 입력해주세요.";

  // 승인요청(requestInstallationStatusApproval/requestInstallationCompletion)으로 이어지는 상태는
  // 서버가 tech/admin/master만 허용하므로, CS에게는 드롭다운에서부터 노출하지 않는다.
  const canRequestApproval = ["tech", "admin", "master"].includes(profile.role);
  // 강제완료는 role이 아니라 직급으로 갈린다(서버 completeInstallationByTeamLead와 같은 기준).
  // 승인요청은 못 해도 강제완료는 되는 계정이 있어, 그 계정에게도 "완료"를 열어준다.
  const canForceComplete = canForceCompleteBy(profile);
  const approvalOnlyStatuses = new Set([...APPROVAL_TARGETS, "completed"]);
  // currentStatus는 항상 옵션에 남긴다 — 현재 값이 목록에 없으면 select가 빈 칸으로 표시된다.
  function statusOptionsFor(deliveryType?: string, currentStatus?: string) {
    const options = statusOrderFor(deliveryType)
      .filter((s) => {
        if (s === currentStatus) return true;
        if (!approvalOnlyStatuses.has(s)) return true;
        if (s === "completed") return canRequestApproval || canForceComplete;
        return canRequestApproval;
      })
      .map((s) => ({ value: s, label: statusLabel(s, deliveryType) }));
    // 취소는 진행 단계가 아니라 별도 선택지다. 이미 취소된 건도 드롭다운에 그대로 보이게 둔다.
    if (currentStatus !== "completed") options.push({ value: "canceled", label: "취소" });
    return options;
  }

  async function requestStepApproval(id: string, targetStatus: string) {
    const note = await promptNote(approvalRequestPrompt);
    if (note === null) return false;
    const result = await requestInstallationStatusApproval({
      installationId: id,
      targetStatus,
      note,
      skipNotify,
    });
    if (result.error) {
      toast.error("승인요청 실패: " + result.error);
      return false;
    }
    const nextApproval = pendingApproval(
      id,
      targetStatus,
      note,
      result.approvalStatus ?? "requested",
    );
    setCompletionApprovals((prev) => ({ ...prev, [id]: nextApproval }));
    setApprovalNoteHistory((prev) => ({
      ...prev,
      [id]: [...(prev[id] ?? []), ...nextApproval.approval_notes],
    }));
    if (result.notificationError)
      toast.warning("승인요청은 등록됐지만 팝업 알림에 실패했습니다: " + result.notificationError);
    toast.success(
      `${statusLabel(targetStatus)} ${result.approvalStatus === "responsible_approved" ? "최종" : "1차"} 승인을 요청했습니다.`,
    );
    return true;
  }

  async function submitTransit(skipEta?: boolean, skipSend?: boolean) {
    if (!transitModal) return;
    setSendingTransit(true);
    try {
      const { id, eta } = transitModal;
      const sendEta = skipEta ? undefined : eta.trim() || undefined;
      const result = await changeInstallationStatus({
        installationId: id,
        status: "in_transit",
        eta: sendEta,
        skipNotify: skipNotify || !!skipSend,
      });
      if (result.error) {
        toast.error("이동중 처리 실패: " + result.error);
        return;
      }
      setInstalls((prev) =>
        prev.map((item) => (item.id === id ? { ...item, status: "in_transit" } : item)),
      );
      setTransitModal(null);
      if (result.notificationError)
        toast.warning("상태는 변경됐지만 알림톡 발송에 실패했습니다: " + result.notificationError);
      toast.success("이동중 상태로 변경했습니다.");
    } catch (e) {
      toast.error(
        "이동중 처리 중 오류가 발생했습니다: " + (e instanceof Error ? e.message : String(e)),
      );
    } finally {
      setSendingTransit(false);
    }
  }

  async function submitTransitNotice() {
    if (!transitNoticeModal) return;
    setSendingTransitNotice(true);
    try {
      const { id, eta } = transitNoticeModal;
      const result = await sendInstallTransitNotice(id, eta.trim() || undefined);
      if (result.error) {
        toast.error("이동중 알림톡 발송 실패: " + result.error);
        return;
      }
      setTransitNoticeModal(null);
      toast.success("이동중 알림톡을 발송했습니다.");
    } catch (e) {
      toast.error(
        "이동중 알림톡 발송 중 오류가 발생했습니다: " +
          (e instanceof Error ? e.message : String(e)),
      );
    } finally {
      setSendingTransitNotice(false);
    }
  }

  async function submitSchedule() {
    if (!scheduleModal) return;
    const { id, date, time, isReschedule } = scheduleModal;
    if (!date.trim()) return;
    setSendingSchedule(true);
    const effectiveSkipNotify = isReschedule ? true : skipNotify;

    if (canApproveFinalBy(profile)) {
      const note = await promptNote("변경 사유를 입력해주세요.");
      if (note === null) {
        setSendingSchedule(false);
        return;
      }
      const result = await rescheduleInstallationByTeamLead({
        installationId: id,
        scheduledDate: date,
        scheduledTime: time,
        note,
        skipNotify: effectiveSkipNotify,
      });
      if (result.error) {
        setSendingSchedule(false);
        toast.error("일정 변경 실패: " + result.error);
        return;
      }
      setInstalls((prev) =>
        prev.map((item) =>
          item.id === id
            ? { ...item, status: "scheduled", scheduled_date: date, scheduled_time: time }
            : item,
        ),
      );
      setCompletionApprovals((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setScheduleModal(null);
      setSendingSchedule(false);
      if (result.notificationError)
        toast.warning("일정은 변경됐지만 알림톡 발송에 실패했습니다: " + result.notificationError);
      toast.success("일정이 변경되었습니다.");
      return;
    }

    const note = await promptNote(approvalRequestPrompt);
    if (note === null) {
      setSendingSchedule(false);
      return;
    }
    const result = await requestInstallationStatusApproval({
      installationId: id,
      targetStatus: "scheduled",
      scheduledDate: date,
      scheduledTime: time,
      skipNotify: effectiveSkipNotify,
      note,
    });
    if (result.error) {
      setSendingSchedule(false);
      toast.error("일정 승인요청 실패: " + result.error);
      return;
    }
    const nextApproval = pendingApproval(
      id,
      "scheduled",
      note,
      result.approvalStatus ?? "requested",
      { scheduled_date: date, scheduled_time: time, skip_notify: effectiveSkipNotify },
    );
    setCompletionApprovals((prev) => ({ ...prev, [id]: nextApproval }));
    setApprovalNoteHistory((prev) => ({
      ...prev,
      [id]: [...(prev[id] ?? []), ...nextApproval.approval_notes],
    }));
    setScheduleModal(null);
    setSendingSchedule(false);
    if (result.notificationError)
      toast.warning("승인요청은 등록됐지만 팝업 알림에 실패했습니다: " + result.notificationError);
    toast.success(
      `일정확정 ${result.approvalStatus === "responsible_approved" ? "최종" : "1차"} 승인을 요청했습니다.`,
    );
  }

  async function submitReject() {
    if (!rejectModal) return;
    setRejecting(true);
    const { id, reason } = rejectModal;
    const result = await changeInstallationStatus({
      installationId: id,
      status: "rejected",
      notes: reason,
      skipNotify: true,
    });
    if (result.error) {
      setRejecting(false);
      toast.error("반려 처리 실패: " + result.error);
      return;
    }
    setInstalls((prev) =>
      prev.map((i) => (i.id === id ? { ...i, status: "rejected", notes: reason || i.notes } : i)),
    );
    setRejectModal(null);
    setRejecting(false);

    const inst = installs.find((i) => i.id === id);
    if (inst?.franchise_application_id) {
      const { data: fa } = await supabase
        .from("franchise_applications")
        .select("cs_id, business_name, owner_name, status")
        .eq("id", inst.franchise_application_id)
        .single();

      const name = fa?.business_name || fa?.owner_name || "미입력";

      if (fa) {
        await supabase.from("franchise_application_logs").insert({
          franchise_application_id: inst.franchise_application_id,
          user_id: profile.id,
          from_status: fa.status,
          to_status: "install_rejected",
        });
      }

      const notifyTargets: string[] = [];
      if (fa?.cs_id) {
        notifyTargets.push(fa.cs_id);
      } else {
        const { data: csProfiles } = await supabase.from("profiles").select("id").eq("role", "cs");
        csProfiles?.forEach((u) => notifyTargets.push(u.id));
      }
      if (notifyTargets.length) {
        const { error: notifyError } = await supabase.from("notifications").insert(
          notifyTargets.map((uid) => ({
            user_id: uid,
            franchise_application_id: inst.franchise_application_id,
            type: "install_rejected",
            title: `[${name}] 기술지원 반려`,
            body: reason
              ? `반려 사유: ${reason}`
              : "기술지원팀에서 설치건을 반려했습니다. 가맹접수를 확인해주세요.",
          })),
        );
        if (notifyError) console.error("반려 알림 발송 실패:", notifyError.message);
      }
    }
  }

  async function submitCancel() {
    if (!cancelModal) return;
    setCanceling(true);
    const { id, reason } = cancelModal;
    const result = await changeInstallationStatus({
      installationId: id,
      status: "canceled",
      notes: reason,
      skipNotify: true,
    });
    if (result.error) {
      setCanceling(false);
      toast.error("취소 처리 실패: " + result.error);
      return;
    }
    setInstalls((prev) =>
      prev.map((i) =>
        i.id === id ? { ...i, status: "canceled", notes: result.notes ?? i.notes } : i,
      ),
    );
    setCancelModal(null);
    setCanceling(false);
    toast.success("취소 처리했습니다.");
  }

  async function submitCompletion(skipCompleteSend?: boolean, skipApproval?: boolean) {
    if (!completeModal) return;
    // 팀장이 승인 없이 바로 끝내는 경우는 기술지원 역할 제한을 받지 않는다.
    if (!skipApproval && !["tech", "admin", "master"].includes(profile.role)) {
      toast.warning("설치완료 승인요청은 기술지원팀만 등록할 수 있습니다.");
      return;
    }
    if (completingRef.current) return;
    completingRef.current = true;
    setCompleting(true);
    const { id } = completeModal;
    const notes = completeNotesRef.current?.value ?? completeModal.notes;
    const approvalNote = notes.trim();
    const prevInst = installs.find((i) => i.id === id);
    const prevNotes = (prevInst?.notes ?? "").trim();
    const saveValue = computeStampedNotes(prevNotes, notes);

    const photoUrls: string[] = [];
    for (const [i, file] of completePhotos.entries()) {
      const ext = file.name.split(".").pop() ?? "jpg";

      const path = `${id}/${Date.now()}-${i}.${ext}`;
      const { error: uploadError } = await supabase.storage
        .from("install-photos")
        .upload(path, file);
      if (uploadError) {
        toast.error("사진 업로드 실패: " + uploadError.message);
        setCompleting(false);
        completingRef.current = false;
        return;
      }
      const {
        data: { publicUrl },
      } = supabase.storage.from("install-photos").getPublicUrl(path);
      photoUrls.push(publicUrl);
    }

    // 반려 후 사진 없이 재제출해도 기존 완료사진이 사라지지 않도록 기존 값 뒤에 새 사진을 이어붙인다.
    const mergedPhotoUrls = Array.from(
      new Set([...(prevInst?.completion_photo_urls ?? []), ...photoUrls]),
    );

    const { error } = await supabase
      .from("installations")
      .update({
        notes: saveValue,
        completion_photo_urls: mergedPhotoUrls,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id);
    if (error) {
      toast.error("완료정보 저장 실패: " + error.message);
      setCompleting(false);
      completingRef.current = false;
      return;
    }

    if (skipApproval) {
      const directResult = await completeInstallationByTeamLead(id, approvalNote);
      if (directResult.error) {
        toast.error("완료 처리 실패: " + directResult.error);
        setCompleting(false);
        completingRef.current = false;
        return;
      }
      if (directResult.inventoryWarning) toast.warning(directResult.inventoryWarning);
      if (directResult.notificationError)
        toast.warning("알림톡 처리에 실패했습니다: " + directResult.notificationError);
      setInstalls((prev) =>
        prev.map((i) =>
          i.id === id
            ? {
                ...i,
                status: "completed",
                notes: saveValue ?? undefined,
                completion_photo_urls: mergedPhotoUrls,
              }
            : i,
        ),
      );
      setCompletionApprovals((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setCompleteModal(null);
      setCompletePhotos([]);
      setCompleting(false);
      completingRef.current = false;
      toast.success("승인 없이 완료 처리했습니다.");
      return;
    }

    const approvalResult = await requestInstallationCompletion(
      id,
      approvalNote,
      skipNotify || !!skipCompleteSend,
      checklistItems,
    );
    if (approvalResult.error) {
      toast.error("설치완료 승인요청 실패: " + approvalResult.error);
      setCompleting(false);
      completingRef.current = false;
      return;
    }
    if ("notificationError" in approvalResult && approvalResult.notificationError) {
      toast.warning(
        "승인요청은 등록됐지만 승인자 팝업 알림에 실패했습니다: " +
          approvalResult.notificationError,
      );
    }
    const approval = pendingApproval(
      id,
      "completed",
      approvalNote,
      approvalResult.approvalStatus ?? "requested",
      {
        skip_notify: skipNotify || !!skipCompleteSend,
      },
    );
    setInstalls((prev) =>
      prev.map((i) =>
        i.id === id
          ? { ...i, notes: saveValue ?? undefined, completion_photo_urls: mergedPhotoUrls }
          : i,
      ),
    );
    setCompletionApprovals((prev) => ({ ...prev, [id]: approval }));
    setApprovalNoteHistory((prev) => ({
      ...prev,
      [id]: [...(prev[id] ?? []), ...approval.approval_notes],
    }));
    setCompleteModal(null);
    setCompletePhotos([]);
    setCompleting(false);
    completingRef.current = false;
    toast.success(
      approvalResult.approvalStatus === "responsible_approved"
        ? "설치완료 최종 승인을 요청했습니다. 실장 승인이 필요합니다."
        : "설치완료 승인을 요청했습니다. 팀장 1차 승인과 실장 최종 승인이 필요합니다.",
    );
    return;
    /* Legacy direct-completion side effects are intentionally deferred until approval. */
    /*
    const inst = installs.find(i => i.id === id)

    if (inst && inst.status !== 'completed' && inst.items?.length) {
      const { data: unmatched, error: deductError } = await supabase.rpc('deduct_inventory_on_install', {
        p_items: inst.items,
        p_install_id: id,
        p_note: `설치완료 자동차감 (${inst.customer_name})`,
      })
      if (deductError) {
        toast.error('재고 자동차감 실패: ' + deductError.message)
      } else if (unmatched && unmatched.length > 0) {
        toast.warning('재고에서 찾지 못해 차감되지 않은 품목: ' + unmatched.map((u: { unmatched_name: string }) => u.unmatched_name).join(', '))
      }
    }
    if (inst?.franchise_application_id) {
      const { data: fa } = await supabase
        .from('franchise_applications')
        .select('cs_id, sales_id, business_name, owner_name, status, phone, business_number, address, address_detail, equipment_items, memo')
        .eq('id', inst.franchise_application_id)
        .single()
      const name = fa?.business_name || fa?.owner_name || '미입력'

      if (fa) {
        await autoRegisterMerchant({ ...fa, id: inst.franchise_application_id } as FranchiseApplication, toast)
      }

      const notifyTargets = [...new Set([fa?.cs_id, fa?.sales_id].filter(Boolean) as string[])]
      if (notifyTargets.length) {
        const { error: notifyError } = await supabase.from('notifications').insert(notifyTargets.map(uid => ({
          user_id: uid,
          franchise_application_id: inst.franchise_application_id,
          type: 'install_completed',
          title: `[${name}] 설치완료`,
          body: '기술지원팀에서 설치를 완료했습니다.',
        })))
        if (notifyError) console.error('완료 알림 발송 실패:', notifyError.message)
      }
    }
    */
  }

  async function approveCompletion(id: string) {
    const approval = completionApprovals[id];
    if (!approval || !["requested", "responsible_approved"].includes(approval.status)) return;
    const isResponsible = approval.status === "requested" && canApproveFirstBy(profile);
    const isTeamLead = canApproveFinalBy(profile) && approval.status === "responsible_approved";
    if (!isResponsible && !isTeamLead) {
      toast.warning("현재 승인 단계의 권한이 없습니다.");
      return;
    }
    if (approval.requested_by === profile.id) {
      toast.warning("요청자는 직접 승인할 수 없습니다.");
      return;
    }
    const note = await promptNote(
      isResponsible ? "실장에게 전달할 비고를 입력해주세요." : "최종 전달 비고를 입력해주세요.",
    );
    if (note === null) return;
    setCompleting(true);
    const result = isResponsible
      ? await approveInstallationCompletion(id, note)
      : await approveInstallationStatusByTeamLead(id, note);
    if (result.error) {
      setCompleting(false);
      toast.error("승인 실패: " + result.error);
      return;
    }
    // 재고 자동차감은 승인을 막지 않는다. 품목명이 재고와 다르거나 차감이 실패하면 알려만 준다.
    const inventoryWarning =
      "inventoryWarning" in result ? (result.inventoryWarning as string | null) : null;
    if (inventoryWarning) toast.warning(inventoryWarning);
    if (isResponsible) {
      const approvalNotes = appendApprovalNote(
        approval.approval_notes,
        { id: profile.id, name: profile.name, role: "팀장" },
        note,
        "first_approval",
      );
      setCompletionApprovals((prev) => ({
        ...prev,
        [id]: {
          ...approval,
          status: "responsible_approved",
          responsible_approved_by_name: profile.name,
          approval_notes: approvalNotes,
        },
      }));
      setApprovalNoteHistory((prev) => ({
        ...prev,
        [id]: [
          ...(prev[id] ?? []).filter(
            (item) => !approval.approval_notes.some((current) => current.id === item.id),
          ),
          ...approvalNotes,
        ],
      }));
    } else {
      const approvalNotes = appendApprovalNote(
        approval.approval_notes,
        { id: profile.id, name: profile.name, role: "실장" },
        note,
        "final_approval",
      );
      setApprovalNoteHistory((prev) => ({
        ...prev,
        [id]: [
          ...(prev[id] ?? []).filter(
            (item) => !approval.approval_notes.some((current) => current.id === item.id),
          ),
          ...approvalNotes,
        ],
      }));
      setCompletionApprovals((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setInstalls((prev) =>
        prev.map((item) =>
          item.id === id
            ? {
                ...item,
                status: approval.target_status,
                ...(approval.target_status === "scheduled"
                  ? {
                      scheduled_date: approval.request_payload?.scheduled_date,
                      scheduled_time: approval.request_payload?.scheduled_time,
                    }
                  : {}),
              }
            : item,
        ),
      );
    }
    setCompleting(false);
    if (result.notificationError)
      toast.warning(
        `${isResponsible ? "실장 팝업 알림" : "알림톡"} 처리에 실패했습니다: ` +
          result.notificationError,
      );
    toast.success(
      isResponsible
        ? "1차 승인 완료. 실장 최종 승인을 기다립니다."
        : `${statusLabel(approval.target_status)} 최종 승인 및 상태 반영이 완료됐습니다.`,
    );
  }

  async function rejectCompletion(id: string) {
    const approval = completionApprovals[id];
    if (!approval || !["requested", "responsible_approved"].includes(approval.status)) return;
    const canReject =
      (approval.status === "requested" && canApproveFirstBy(profile)) ||
      (canApproveFinalBy(profile) && approval.status === "responsible_approved");
    if (!canReject) {
      toast.warning("현재 승인 단계의 권한이 없습니다.");
      return;
    }
    if (approval.requested_by === profile.id) {
      toast.warning("요청자는 직접 반려할 수 없습니다.");
      return;
    }
    const reason = await promptNote("반려 사유를 입력해주세요.", {
      placeholder: "반려 사유 (선택 사항, 비워두어도 반려할 수 있습니다)",
    });
    if (reason === null) return;
    setCompleting(true);
    const result = await rejectInstallationStatusApproval(id, reason);
    setCompleting(false);
    if (result.error) {
      toast.error("반려 실패: " + result.error);
      return;
    }
    if (result.notificationError)
      toast.warning(
        "반려 처리되었지만 요청자 알림 전송에 실패했습니다: " + result.notificationError,
      );
    setCompletionApprovals((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    toast.success("승인 요청을 반려했습니다.");
  }

  function computeStampedNotes(prevNotes: string, notes: string): string | null {
    let saveValue: string | null = notes || null;
    if (notes && prevNotes) {
      if (notes.startsWith(prevNotes)) {
        const added = notes.slice(prevNotes.length).replace(/^\n+/, "");
        if (!added.trim()) {
          saveValue = prevNotes;
        } else {
          const stamp = `[${profile.name} ${new Date().toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })}]`;
          saveValue = `${prevNotes}\n${stamp} ${added}`;
        }
      }
    } else if (notes && !prevNotes) {
      const stamp = `[${profile.name} ${new Date().toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })}]`;
      saveValue = `${stamp} ${notes}`;
    }
    return saveValue;
  }

  async function saveNotes(id: string, notes: string, raw?: boolean) {
    const prev = installs.find((i) => i.id === id);
    const prevNotes = (prev?.notes ?? "").trim();
    // 메모 삭제 등 이미 완성된 원본 텍스트를 그대로 저장할 때는 스탬프 로직을 건너뛴다
    const saveValue = raw ? notes || null : computeStampedNotes(prevNotes, notes);
    const { error } = await supabase
      .from("installations")
      .update({ notes: saveValue })
      .eq("id", id);
    if (error) {
      toast.error("수정 실패: " + error.message);
      return false;
    }
    setInstalls((prev) =>
      prev.map((i) => (i.id === id ? { ...i, notes: saveValue ?? undefined } : i)),
    );
    setEditingNotes(null);
    return true;
  }

  // 인입경로 지정 — 가맹접수에서 넘어온 건은 가맹접수에 저장해 승인함·대시보드·가맹접수 목록까지 같이 맞춘다.
  async function saveInstallChannel(inst: Installation, channel: string) {
    if (!channel) return;
    const linked = !!inst.franchise_application_id;
    const { error } = linked
      ? await supabase
          .from("franchise_applications")
          .update({ channel })
          .eq("id", inst.franchise_application_id!)
      : await supabase.from("installations").update({ channel }).eq("id", inst.id);
    if (error) {
      toast.error(
        linked
          ? "인입경로 저장 실패: " + error.message
          : "인입경로 저장 실패: " + error.message + " (supabase/156 실행이 필요할 수 있습니다)",
      );
      return;
    }
    setInstalls((prev) =>
      prev.map((i) => {
        if (linked && i.franchise_application_id === inst.franchise_application_id) {
          return { ...i, franchise: { ...(i.franchise ?? { van_company: null }), channel } };
        }
        if (!linked && i.id === inst.id) return { ...i, channel };
        return i;
      }),
    );
    toast.success("인입경로를 지정했습니다.");
  }

  async function saveInstallField(
    id: string,
    field:
      | "customer_name"
      | "contact_name"
      | "customer_phone"
      | "address"
      | "delivery_type"
      | "scheduled_date"
      | "scheduled_time"
      | "open_date"
      | "tracking_number"
      | "notes"
      | "special_note",
    value: string,
  ) {
    if (field === "notes") return saveNotes(id, value);
    const saveValue =
      field === "customer_phone" ? (value ? formatPhone(value) : null) : value || null;
    // 구분을 바꾸면 방식도 같이 맞춘다. 구분(탭 소속)과 방식(설치 방법)이 어긋나면
    // 행이 어느 탭에도 걸리지 않아 사라진 것처럼 보인다.
    const patch: Record<string, string | null> = { [field]: saveValue };
    if (field === "delivery_type") {
      if (saveValue === "delivery") patch.install_method = "self";
      else if (saveValue === "install") patch.install_method = "visit";
      else if (saveValue === "as" || saveValue === "name_change") patch.install_method = null;
    }
    let { error } = await supabase.from("installations").update(patch).eq("id", id);
    // 160 마이그레이션 전에는 install_method 칸이 없어 구분만 저장한다(예전과 같은 동작).
    if (error && "install_method" in patch && isMissingInstallMethodColumn(error)) {
      ({ error } = await supabase
        .from("installations")
        .update({ [field]: saveValue })
        .eq("id", id));
      delete patch.install_method;
    }
    if (error) {
      // 168 마이그레이션 전에는 special_note 칸이 없다 — 원인 그대로 안내한다.
      if (field === "special_note" && isMissingEquipmentColumnError(error)) {
        toast.error("특이사항 칸이 아직 DB에 없습니다. 168번 SQL 실행 후 사용할 수 있습니다.");
        return false;
      }
      toast.error("수정 실패: " + error.message);
      return false;
    }
    setInstalls((prev) =>
      prev.map((i) => (i.id === id ? ({ ...i, ...patch } as Installation) : i)),
    );
    return true;
  }

  async function saveInstallItems(id: string, items: { name: string; quantity: number }[]) {
    const { error } = await supabase.from("installations").update({ items }).eq("id", id);
    if (error) {
      toast.error("수정 실패: " + error.message);
      return;
    }
    setInstalls((prev) => prev.map((i) => (i.id === id ? { ...i, items } : i)));
  }

  async function saveRowNow(id: string) {
    if (savingRowId) return;
    const inst = installs.find((i) => i.id === id);
    if (!inst || !detailDraft) return;
    const tasks: Promise<boolean>[] = [];
    if (detailDraft.customer_name !== inst.customer_name)
      tasks.push(saveInstallField(id, "customer_name", detailDraft.customer_name));
    if (detailDraft.contact_name !== (inst.contact_name ?? ""))
      tasks.push(saveInstallField(id, "contact_name", detailDraft.contact_name));
    if (detailDraft.customer_phone !== (inst.customer_phone ?? ""))
      tasks.push(saveInstallField(id, "customer_phone", detailDraft.customer_phone));
    if (detailDraft.address !== (inst.address ?? ""))
      tasks.push(saveInstallField(id, "address", detailDraft.address));
    if (detailDraft.scheduled_date !== (inst.scheduled_date ?? ""))
      tasks.push(saveInstallField(id, "scheduled_date", detailDraft.scheduled_date));
    if (detailDraft.scheduled_time !== (inst.scheduled_time ?? ""))
      tasks.push(saveInstallField(id, "scheduled_time", detailDraft.scheduled_time));
    if (detailDraft.open_date !== (inst.open_date ?? ""))
      tasks.push(saveInstallField(id, "open_date", detailDraft.open_date));
    if (detailDraft.tracking_number !== (inst.tracking_number ?? ""))
      tasks.push(saveInstallField(id, "tracking_number", detailDraft.tracking_number));
    if (detailDraft.notes !== (inst.notes ?? ""))
      tasks.push(saveInstallField(id, "notes", detailDraft.notes));
    if (JSON.stringify(detailDraft.items) !== JSON.stringify(inst.items ?? [])) {
      tasks.push(saveInstallItems(id, detailDraft.items).then(() => true));
    }
    if (tasks.length === 0) {
      toast.success("변경사항이 없습니다");
      return;
    }
    // 일정이 바뀌면 이미 배정된 기사에게 알린다. 배정 알림은 처음 한 번만 가므로
    // 알려주지 않으면 기사가 예전 일정으로 갈 수 있다.
    const scheduleChanged =
      detailDraft.scheduled_date !== (inst.scheduled_date ?? "") ||
      detailDraft.scheduled_time !== (inst.scheduled_time ?? "");

    setSavingRowId(id);
    const results = await Promise.all(tasks);
    setSavingRowId(null);
    if (results.every(Boolean)) toast.success("저장되었습니다");

    if (scheduleChanged && inst.assigned_to && results.every(Boolean)) {
      const when = detailDraft.scheduled_date
        ? `${detailDraft.scheduled_date}${detailDraft.scheduled_time ? ` ${detailDraft.scheduled_time}` : ""}`
        : "미정";
      const { error: notifyError } = await supabase.from("notifications").insert({
        user_id: inst.assigned_to,
        installation_id: id,
        type: "install_assigned",
        title: "설치 일정 변경",
        body: `${inst.customer_name ?? "고객"} 설치 일정이 ${when}(으)로 변경되었습니다.`,
      });
      if (notifyError) console.error("일정 변경 알림 발송 실패:", notifyError.message);
    }
  }

  async function handleAssign(id: string, assignedTo: string) {
    const prev = installs.find((i) => i.id === id);
    const result = await changeInstallationAssignment(id, assignedTo || null);
    if (result.error) {
      toast.error("배정 실패: " + result.error);
      return;
    }
    const assignee = assignedTo ? (techUsers.find((t) => t.id === assignedTo) ?? null) : null;
    setInstalls((prevList) =>
      prevList.map((i) =>
        i.id === id ? { ...i, assigned_to: assignedTo || undefined, assignee } : i,
      ),
    );
    if (assignedTo && assignedTo !== prev?.assigned_to) {
      // 일정이 잡혀 있으면 함께 알려 기사가 알림만 보고도 언제 가는지 알 수 있게 한다.
      const when = prev?.scheduled_date
        ? ` (${prev.scheduled_date}${prev.scheduled_time ? ` ${prev.scheduled_time}` : ""})`
        : "";
      const { error: notifyError } = await supabase.from("notifications").insert({
        user_id: assignedTo,
        // 설치건 id를 넣어야 알림 팝업이 그 설치건으로 이동한다. 없으면 알림 목록으로만 가서
        // 기사가 어느 건인지 직접 찾아 들어가야 한다.
        installation_id: id,
        type: "install_assigned",
        title: "설치 배정",
        body: `${prev?.customer_name ?? "고객"} 설치건이 배정되었습니다.${when}`,
      });
      if (notifyError) console.error("배정 알림 발송 실패:", notifyError.message);
    }
  }

  async function handleDelete(id: string) {
    if (!confirm("삭제하시겠습니까?")) return;
    const { error } = await deleteInstallations([id]);
    if (error) {
      toast.error("삭제 실패: " + error);
      return;
    }
    setInstalls((prev) => prev.filter((i) => i.id !== id));
    // 설치건이 사라지면 승인 요청도 DB에서 함께 지워진다(FK ON DELETE CASCADE).
    // 화면 상태에 남겨두면 승인 대기 건수와 강조 표시가 지운 건을 계속 세게 된다.
    removeApprovalState([id]);
    setSelected((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  function toggleAll() {
    const deletableInstalls = pagedInstalls.filter((i) => !i.franchise_application_id);
    setSelected((prev) => {
      if (deletableInstalls.length > 0 && deletableInstalls.every((i) => prev.has(i.id))) {
        const next = new Set(prev);
        deletableInstalls.forEach((i) => next.delete(i.id));
        return next;
      }
      return new Set([...prev, ...deletableInstalls.map((i) => i.id)]);
    });
  }

  function handleBulkDelete() {
    if (selected.size === 0) return;
    setBulkDeleteConfirmOpen(true);
  }

  async function confirmBulkDelete() {
    setDeletingSelected(true);
    const ids = [...selected];
    const { error } = await deleteInstallations(ids);
    setDeletingSelected(false);
    setBulkDeleteConfirmOpen(false);
    if (error) {
      toast.error("삭제 실패: " + error);
      return;
    }
    setInstalls((prev) => prev.filter((i) => !selected.has(i.id)));
    removeApprovalState([...selected]);
    setSelected(new Set());
  }

  function copyLink(token: string) {
    const url = `${window.location.origin}/install-status/${token}`;
    navigator.clipboard.writeText(url);
    toast.success("고객 조회 링크가 복사됐습니다.");
  }

  function handleExcel() {
    import("xlsx").then((XLSX) => {
      const rows = filteredInstalls.map((i) => ({
        상호명: i.customer_name,
        고객명: i.contact_name ?? "",
        전화번호: i.customer_phone ?? "",
        주소: i.address ?? "",
        제품: i.items.map((it) => `${it.name} x${it.quantity}`).join(", "),
        상태: statusLabel(i.status, flowDeliveryType(i)),
        담당자: (i.assignee as any)?.name ?? "",
        비고: i.notes ?? "",
        등록일: format(kstWallClock(i.created_at), "yyyy-MM-dd HH:mm", { locale: ko }),
      }));
      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "설치관리");
      XLSX.writeFile(wb, `설치관리_${format(new Date(), "yyyyMMdd")}.xlsx`);
    });
  }

  useEffect(() => {
    const today = kstToday();
    const lastCheck = localStorage.getItem("install_schedule_check");
    if (lastCheck === today) return;
    async function checkToday() {
      const { data } = await supabase
        .from("franchise_applications")
        .select("id, business_name, owner_name")
        .eq("install_date", today);
      if (data && data.length > 0) {
        setTodayScheduled(data);
        localStorage.setItem("install_schedule_check", today);
      }
    }
    checkToday();
  }, []);

  const assignCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const inst of installs) {
      if (
        inst.assigned_to &&
        inst.status !== "completed" &&
        inst.status !== "rejected" &&
        inst.status !== "canceled"
      ) {
        counts[inst.assigned_to] = (counts[inst.assigned_to] ?? 0) + 1;
      }
    }
    return counts;
  }, [installs]);

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const i of installs) counts[i.status] = (counts[i.status] ?? 0) + 1;
    return counts;
  }, [installs]);

  const techProfiles = useMemo(() => {
    const seen = new Set<string>();
    const list: { id: string; name: string }[] = [];
    for (const i of installs) {
      const assignee = (i as unknown as { assignee?: { name?: string } }).assignee;
      if (i.assigned_to && !seen.has(i.assigned_to)) {
        seen.add(i.assigned_to);
        list.push({ id: i.assigned_to, name: assignee?.name ?? i.assigned_to });
      }
    }
    return list;
  }, [installs]);

  const monthlyStats = useMemo(() => {
    const stats: Record<string, { total: number; completed: number }> = {};
    for (const i of installs) {
      const m = i.created_at.slice(0, 7);
      if (!stats[m]) stats[m] = { total: 0, completed: 0 };
      stats[m].total++;
      if (i.status === "completed") stats[m].completed++;
    }
    return Object.entries(stats)
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 6);
  }, [installs]);

  const techStats = useMemo(() => {
    const stats: Record<string, { name: string; total: number; completed: number }> = {};
    for (const i of installs) {
      if (!i.assigned_to) continue;
      if (!stats[i.assigned_to]) {
        const name = (i as any).assignee?.name ?? i.assigned_to;
        stats[i.assigned_to] = { name, total: 0, completed: 0 };
      }
      stats[i.assigned_to].total++;
      if (i.status === "completed") stats[i.assigned_to].completed++;
    }
    return Object.values(stats).sort((a, b) => b.completed - a.completed);
  }, [installs]);

  // 승인 대기 건수 — 버튼과 강조 표시에 함께 쓴다.
  const pendingCount = useMemo(
    () => installs.filter((i) => !!completionApprovals[i.id]).length,
    [installs, completionApprovals],
  );

  // 설치 임박(D-5 이내) 건수 — 필터 버튼에 함께 띄운다.
  const installSoonCount = useMemo(
    () => installs.filter((i) => isInstallSoon(i)).length,
    [installs],
  );

  const filteredInstalls = useMemo(() => {
    const q = search.trim().toLowerCase();
    return installs.filter((i) => {
      // 탭 소속은 delivery_type이 정한다. 방식(자가·외부기사)을 바꿔도 행은 보던 탭에 그대로 남는다.
      if (methodFilter && installMethodOf(i) !== methodFilter) return false;
      if (
        !deliveryOnly &&
        deliveryTab !== "all" &&
        deliveryTypeOf((i as any).delivery_type) !== deliveryTab
      )
        return false;
      if (!showRejected && i.status === "rejected" && statusFilter !== "rejected") return false;
      if (!showCanceled && i.status === "canceled" && statusFilter !== "canceled") return false;
      if (!showCompleted && i.status === "completed" && statusFilter !== "completed") return false;
      if (statusFilter && i.status !== statusFilter) return false;
      if (pendingOnly && !completionApprovals[i.id]) return false;
      if (installSoonOnly && !isInstallSoon(i)) return false;
      if (techFilter && i.assigned_to !== techFilter) return false;
      if (dateFrom && i.created_at < dateFrom) return false;
      if (dateTo && i.created_at > dateTo + "T23:59:59") return false;
      if (
        q &&
        !(
          String(i.install_no ?? "") === q ||
          i.customer_name?.toLowerCase().includes(q) ||
          i.contact_name?.toLowerCase().includes(q) ||
          i.customer_phone?.toLowerCase().includes(q) ||
          i.items?.some((it) => it.name.toLowerCase().includes(q))
        )
      )
        return false;
      return true;
    });
  }, [
    installs,
    methodFilter,
    search,
    statusFilter,
    pendingOnly,
    installSoonOnly,
    completionApprovals,
    techFilter,
    showRejected,
    showCanceled,
    showCompleted,
    deliveryTab,
    dateFrom,
    dateTo,
    mineOnly,
    deliveryOnly,
  ]);

  const canReorder =
    !search.trim() &&
    !statusFilter &&
    !techFilter &&
    !dateFrom &&
    !dateTo &&
    deliveryTab === "all" &&
    !showRejected &&
    !showCanceled &&
    !showCompleted;

  const phoneColIndex = MAIN_COLUMNS.findIndex((c) => c.key === "phone");
  const columns: { key: string; label: string }[] = mineOnly
    ? [
        ...MAIN_COLUMNS.slice(0, phoneColIndex + 1),
        { key: "tracking_number", label: "송장번호" },
        ...MAIN_COLUMNS.slice(phoneColIndex + 1),
      ]
    : deliveryOnly
      ? // 택배발송 화면만 오픈일 옆에 특이사항 칸을 둔다(CS 요청)
        MAIN_COLUMNS.flatMap((c) =>
          c.key === "open_date" ? [c, { key: "special_note", label: "특이사항" }] : [c],
        )
      : [...MAIN_COLUMNS];

  const reorderInstalls = useCallback(
    (dragId: string, dropId: string) => {
      if (dragId === dropId) return;
      const from = installs.findIndex((i) => i.id === dragId);
      const to = installs.findIndex((i) => i.id === dropId);
      if (from === -1 || to === -1) return;
      const next = [...installs];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      const prevOrder = installs;
      setInstalls(next);
      const n = next.length;
      const revert = () => {
        // 저장되지 않은 순서가 화면에 남으면 새로고침 때 어긋난다 — 원래 순서로 되돌린다.
        setInstalls(prevOrder);
        toast.error("순서 저장에 실패했습니다.");
      };
      Promise.all(
        next.map((r, i) =>
          supabase
            .from("installations")
            .update({ sort_order: (n - i) * 1000 })
            .eq("id", r.id),
        ),
      )
        // supabase-js는 DB 오류 시 reject하지 않고 {error}로 resolve하므로 결과를 직접 확인한다.
        .then((results) => {
          if (results.some((res) => res.error)) revert();
        })
        .catch(revert);
    },
    [installs, supabase, toast],
  );

  const pagedInstalls = filteredInstalls.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  // installs 배열이 최신 상태(예: 상태 변경, 필드 저장)를 갖고 있으므로 detailInst 스냅샷이
  // 아니라 여기서 다시 찾은 값을 드로어에 넘긴다. 인라인 확장 행이던 시절엔 installs.map의
  // 루프 변수를 그대로 썼던 것과 동일한 효과.
  const activeDetailInst = detailInst
    ? (installs.find((item) => item.id === detailInst.id) ?? null)
    : null;

  useEffect(() => {
    if (!highlightId) return;
    const idx = filteredInstalls.findIndex((i) => i.id === highlightId);
    if (idx === -1) return;
    setPage(Math.floor(idx / PAGE_SIZE) + 1);
    setTimeout(() => {
      document.getElementById(`install-row-${highlightId}`)?.scrollIntoView({ block: "center" });
    }, 50);
  }, [highlightId, filteredInstalls]);
  const totalPages = Math.ceil(filteredInstalls.length / PAGE_SIZE);

  const thisMonth = installs.filter((i) => {
    const d = new Date(i.created_at);
    const now = new Date();
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
  }).length;

  const installCompletionStats = useMemo(() => {
    const installOnly = installs.filter((i) => deliveryTypeOf(i.delivery_type) === "install");
    const total = installOnly.length;
    const completed = installOnly.filter((i) => i.status === "completed").length;
    return { total, completed, rate: total > 0 ? Math.round((completed / total) * 100) : null };
  }, [installs]);

  const deliveryCompletionRate =
    deliveryStats.total > 0
      ? Math.round((deliveryStats.completed / deliveryStats.total) * 100)
      : null;

  return (
    <div className="p-6 max-w-[1600px] mx-auto space-y-5">
      {}
      {skipNotify && (
        <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-2.5 flex items-center gap-2 text-sm text-red-700 font-semibold">
          ⚠ 알림 건너뛰기가 켜져 있습니다 — 상태를 변경해도 고객에게 알림톡이 발송되지 않습니다.
          <button
            onClick={() => setSkipNotify(false)}
            className="ml-auto text-xs font-semibold underline underline-offset-2 hover:text-red-900"
          >
            지금 끄기
          </button>
        </div>
      )}
      {}
      {hitFetchLimit && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5 text-xs text-amber-700">
          최근 {FETCH_LIMIT}건만 불러왔습니다. 그보다 오래된 건은 검색/필터에 나타나지 않을 수
          있습니다.
        </div>
      )}
      {}
      {todayScheduled.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex items-center gap-3">
          <span className="text-amber-600 font-bold text-sm">
            오늘 설치 예정 {todayScheduled.length}건
          </span>
          <span className="text-amber-500 text-xs">
            {todayScheduled.map((f) => f.business_name || f.owner_name || "미입력").join(" · ")}
          </span>
          <button
            onClick={() => setTodayScheduled([])}
            className="ml-auto text-amber-400 hover:text-amber-600 text-xs"
          >
            닫기
          </button>
        </div>
      )}

      {}
      {!mineOnly && techUsers.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {techUsers.map((t) => (
            <button
              key={t.id}
              onClick={() => setTechFilter((prev) => (prev === t.id ? "" : t.id))}
              className={`text-xs rounded-lg px-3 py-1.5 flex items-center gap-1.5 border transition-colors ${techFilter === t.id ? "bg-blue-600 text-white border-blue-600" : "bg-white text-slate-600 border-slate-200 hover:border-blue-300 hover:text-blue-600"}`}
            >
              <span>{t.name}</span>
              <span
                className={`font-bold ${techFilter === t.id ? "text-blue-100" : "text-blue-600"}`}
              >
                {assignCounts[t.id] ?? 0}건
              </span>
            </button>
          ))}
          {techFilter && (
            <button
              onClick={() => setTechFilter("")}
              className="text-xs text-slate-400 hover:text-red-500 px-2 py-1.5 transition-colors"
            >
              ✕ 필터 해제
            </button>
          )}
        </div>
      )}

      {activeDetailInst && (
        <InstallDetailDrawer
          key={activeDetailInst.id}
          installation={activeDetailInst}
          canEdit={canEdit}
          canReschedule={canReschedule}
          canDelete={canDelete}
          deliveryOnly={deliveryOnly}
          profile={profile}
          draft={detailDraft}
          onDraftChange={(patch) => setDetailDraft((d) => (d ? { ...d, ...patch } : d))}
          saving={savingRowId === activeDetailInst.id}
          onSave={() => saveRowNow(activeDetailInst.id)}
          techUsers={techUsers}
          onAssign={(value) => handleAssign(activeDetailInst.id, value)}
          onStatusChange={(value) => handleStatusChange(activeDetailInst.id, value)}
          onTransit={() => setTransitModal({ id: activeDetailInst.id, eta: "" })}
          onOpenChecklist={() => setChecklistModal({ id: activeDetailInst.id, thenStatus: null })}
          franchiseLoading={loadingDetail}
          franchiseDetail={franchiseDetail}
          merchantId={compositionMerchantId}
          equipment={compositionEquipment}
          approval={completionApprovals[activeDetailInst.id]}
          approvalNotes={approvalNoteHistory[activeDetailInst.id]}
          completing={completing}
          onApproveCompletion={() => approveCompletion(activeDetailInst.id)}
          onRejectCompletion={() => rejectCompletion(activeDetailInst.id)}
          onCopyLink={() => copyLink(activeDetailInst.status_token)}
          onReschedule={() => handleStatusChange(activeDetailInst.id, "reschedule")}
          onTechReject={() => setRejectModal({ id: activeDetailInst.id, reason: "" })}
          onDelete={() => handleDelete(activeDetailInst.id)}
          onOpenPostHistory={() => setPostHistoryOpenId(activeDetailInst.id)}
          onOpenHistory={() => setHistoryOpenId(activeDetailInst.id)}
          onOpenWoo={() => router.push("/woo")}
          onFranchiseLinked={(franchiseId, franchise, patch) =>
            handleFranchiseLinked(activeDetailInst.id, franchiseId, franchise, patch)
          }
          onFranchiseUnlinked={(patch) => handleFranchiseUnlinked(activeDetailInst.id, patch)}
          onInstallPatched={(patch) => handleInstallPatched(activeDetailInst.id, patch)}
          onClose={closeInstallDetail}
        />
      )}

      {notePrompt && (
        <FormModal
          title={notePrompt.title}
          onClose={() => resolveNotePrompt(null)}
          zIndexClassName="z-[60]"
        >
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-sm font-semibold text-slate-700">비고</label>
              <textarea
                autoFocus
                value={notePrompt.value}
                onChange={(e) =>
                  setNotePrompt((prev) => (prev ? { ...prev, value: e.target.value } : prev))
                }
                maxLength={2000}
                rows={4}
                placeholder={notePrompt.placeholder ?? "내용을 입력해주세요. (선택 사항)"}
                className="w-full resize-y rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              />
              <p className="mt-1 text-right text-xs text-slate-400">
                {notePrompt.value.length}/2,000
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => resolveNotePrompt(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 disabled:opacity-50"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => resolveNotePrompt(notePrompt.value.trim())}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                확인
              </button>
            </div>
          </div>
        </FormModal>
      )}
      {rejectModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 p-6 w-80 flex flex-col gap-4">
            <p className="text-sm font-bold text-slate-800">반려 사유 입력</p>
            <textarea
              value={rejectModal.reason}
              onChange={(e) =>
                setRejectModal((prev) => (prev ? { ...prev, reason: e.target.value } : prev))
              }
              placeholder="반려 사유를 입력하세요 (선택)"
              rows={3}
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-red-400"
            />
            <div className="flex flex-col gap-2">
              <button
                onClick={submitReject}
                disabled={rejecting}
                className="w-full py-2 rounded-lg bg-red-500 text-white text-sm font-medium hover:bg-red-600 disabled:opacity-50"
              >
                {rejecting ? "처리 중..." : "반려 확정"}
              </button>
              <button
                onClick={() => setRejectModal(null)}
                className="w-full py-2 rounded-lg text-slate-400 text-sm hover:text-slate-600"
              >
                취소
              </button>
            </div>
          </div>
        </div>
      )}
      {cancelModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 p-6 w-80 flex flex-col gap-4">
            <p className="text-sm font-bold text-slate-800">설치건 취소</p>
            <textarea
              value={cancelModal.reason}
              onChange={(e) =>
                setCancelModal((prev) => (prev ? { ...prev, reason: e.target.value } : prev))
              }
              placeholder="취소 사유를 입력해주세요. 히스토리에 남습니다."
              rows={3}
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-slate-400"
            />
            <div className="flex flex-col gap-2">
              <button
                onClick={submitCancel}
                disabled={canceling || !cancelModal.reason.trim()}
                className="w-full py-2 rounded-lg bg-slate-600 text-white text-sm font-medium hover:bg-slate-700 disabled:opacity-50"
              >
                {canceling ? "처리 중..." : "취소 처리"}
              </button>
              <button
                onClick={() => setCancelModal(null)}
                className="w-full py-2 rounded-lg text-slate-400 text-sm hover:text-slate-600"
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
      {shipmentInst && (
        <ShipmentModal
          installation={shipmentInst}
          onClose={() => setShipmentInst(null)}
          onDone={(patch) => {
            handleInstallPatched(shipmentInst.id, {
              tracking_number: patch.tracking_number ?? undefined,
              shipment_completed_at: patch.shipment_completed_at ?? undefined,
            });
            setShipmentInst(null);
          }}
        />
      )}
      {checklistModal &&
        (() => {
          const inst = installs.find((i) => i.id === checklistModal.id);
          if (!inst) return null;
          return (
            <DeliveryChecklistModal
              installation={inst}
              onClose={() => setChecklistModal(null)}
              onSaved={async (checklist) => {
                const confirmedItems = checklist.items
                  .filter((i) => i.quantity > 0)
                  .map(({ name, quantity }) => ({ name, quantity }));
                setInstalls((prev) =>
                  prev.map((i) =>
                    i.id === inst.id
                      ? { ...i, delivery_checklist: checklist, items: confirmedItems }
                      : i,
                  ),
                );
                setDetailDraft((d) =>
                  activeDetailInst?.id === inst.id && d ? { ...d, items: confirmedItems } : d,
                );
                const thenStatus = checklistModal.thenStatus;
                setChecklistModal(null);
                if (thenStatus) await requestStepApproval(inst.id, thenStatus);
              }}
            />
          );
        })()}
      {}
      {transitModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 p-6 w-80 flex flex-col gap-4">
            <p className="text-sm font-bold text-slate-800">
              몇 시 방문 예정인가요? (설치 상태도 이동중으로 변경됩니다)
            </p>
            <input
              type="time"
              value={transitModal.eta}
              onChange={(e) =>
                setTransitModal((prev) => (prev ? { ...prev, eta: e.target.value } : prev))
              }
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
            <p className="text-xs text-slate-400 -mt-2">
              ※ 예정시각을 입력해야 알림톡이 발송됩니다.
            </p>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => submitTransit(false)}
                disabled={sendingTransit}
                className="w-full py-2 rounded-lg bg-blue-500 text-white text-sm font-medium hover:bg-blue-600 disabled:opacity-50"
              >
                {sendingTransit ? "처리 중..." : "시각 기록하고 발송"}
              </button>
              <button
                onClick={() => submitTransit(true, true)}
                disabled={sendingTransit}
                className="w-full py-2 rounded-lg border border-slate-200 text-slate-400 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
              >
                {sendingTransit ? "처리 중..." : "템플릿 안보내고 변경"}
              </button>
              <button
                onClick={() => setTransitModal(null)}
                className="w-full py-2 rounded-lg text-slate-400 text-sm hover:text-slate-600"
              >
                취소
              </button>
            </div>
          </div>
        </div>
      )}
      {}
      {transitNoticeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 p-6 w-80 flex flex-col gap-4">
            <p className="text-sm font-bold text-slate-800">몇 시 방문 예정인가요?</p>
            <input
              type="time"
              value={transitNoticeModal.eta}
              onChange={(e) =>
                setTransitNoticeModal((prev) => (prev ? { ...prev, eta: e.target.value } : prev))
              }
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
            <p className="text-xs text-slate-400 -mt-2">
              ※ 설치 상태는 바뀌지 않고, 고객에게 이동중 알림톡만 발송됩니다.
            </p>
            <div className="flex flex-col gap-2">
              <button
                onClick={submitTransitNotice}
                disabled={sendingTransitNotice}
                className="w-full py-2 rounded-lg bg-amber-500 text-white text-sm font-medium hover:bg-amber-600 disabled:opacity-50"
              >
                {sendingTransitNotice ? "처리 중..." : "이동중 알림톡 발송"}
              </button>
              <button
                onClick={() => setTransitNoticeModal(null)}
                className="w-full py-2 rounded-lg text-slate-400 text-sm hover:text-slate-600"
              >
                취소
              </button>
            </div>
          </div>
        </div>
      )}
      {}
      {scheduleModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 p-6 w-80 flex flex-col gap-4">
            <p className="text-sm font-bold text-slate-800">
              {scheduleModal.isReschedule
                ? "설치 일정을 변경하시나요?"
                : "설치 일정을 확정하시나요?"}
            </p>
            <div>
              <label className="block text-xs text-slate-500 mb-1">설치 예정일</label>
              <DatePickerField
                value={scheduleModal.date}
                onChange={(next) =>
                  setScheduleModal((prev) => (prev ? { ...prev, date: next } : prev))
                }
                ariaLabel="설치 예정일"
                className="w-full"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">희망 시간대 (선택)</label>
              <input
                type="time"
                value={scheduleModal.time}
                onChange={(e) =>
                  setScheduleModal((prev) => (prev ? { ...prev, time: e.target.value } : prev))
                }
                className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-400"
              />
            </div>
            <p className="text-xs text-slate-400 -mt-2">
              {scheduleModal.isReschedule
                ? "※ 예정일만 입력해도 변경할 수 있습니다. 시간대는 선택 입력이며, 고객에게 알림톡은 발송되지 않습니다."
                : "※ 설치 예정일만 입력해도 확정/발송할 수 있습니다. 시간대는 선택 입력입니다."}
            </p>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => submitSchedule()}
                disabled={sendingSchedule || !scheduleModal.date.trim()}
                className="w-full py-2 rounded-lg bg-purple-500 text-white text-sm font-medium hover:bg-purple-600 disabled:opacity-50"
              >
                {sendingSchedule
                  ? "처리 중..."
                  : scheduleModal.isReschedule
                    ? "일정 변경하기"
                    : "일정 확정하고 발송"}
              </button>
              <button
                onClick={() => setScheduleModal(null)}
                className="w-full py-2 rounded-lg text-slate-400 text-sm hover:text-slate-600"
              >
                취소
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            {mineOnly ? "기사 페이지" : deliveryOnly ? "택배 발송" : "설치 관리"}
          </h1>
          <p className="text-slate-500 text-sm mt-1">
            {mineOnly
              ? `내 담당 건 ${installs.length}건`
              : `이번달 ${thisMonth}건 / 전체 ${installs.length}건`}
          </p>
        </div>
        <div className="flex gap-2">
          {!mineOnly && (
            <button
              onClick={handleExcel}
              className="flex items-center gap-1.5 text-sm px-3 py-2 border border-slate-200 rounded-xl text-slate-600 hover:bg-slate-50"
            >
              <Download size={15} />
              엑셀
            </button>
          )}
          <button
            onClick={fetchInstalls}
            aria-label="새로고침"
            className="flex items-center gap-1.5 text-sm px-3 py-2 border border-slate-200 rounded-xl text-slate-600 hover:bg-slate-50"
          >
            <RefreshCw size={15} />
          </button>
          {canEdit && !mineOnly && (
            <button
              onClick={() => {
                setShowForm((v) => !v);
                setCreatePrefill(null);
              }}
              className="flex items-center gap-2 bg-blue-600 text-white text-sm px-4 py-2 rounded-xl hover:bg-blue-700 font-semibold"
            >
              <Plus size={16} />새 설치건
            </button>
          )}
        </div>
      </div>

      {!mineOnly && !deliveryOnly && (
        <div className="mx-auto grid w-full max-w-2xl grid-cols-1 gap-3.5 sm:grid-cols-2">
          <RateBadge
            title="설치완료율"
            description="전체 설치건 중 설치완료 상태인 비율"
            icon={Percent}
            tone="blue"
            stats={[
              {
                rate: installCompletionStats.rate,
                label: "전체 설치건",
                detail: `${installCompletionStats.completed}/${installCompletionStats.total}건`,
              },
            ]}
          />
          <RateBadge
            title="택배발송완료율"
            description="택배발송건 중 완료 상태인 비율"
            icon={Percent}
            tone="orange"
            stats={[
              {
                rate: deliveryCompletionRate,
                label: "택배발송건",
                detail: `${deliveryStats.completed}/${deliveryStats.total}건`,
              },
            ]}
          />
        </div>
      )}

      {canDelete && selected.size > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 bg-white border border-slate-200 shadow-lg rounded-xl px-5 py-3">
          <span className="text-sm font-semibold text-blue-700">{selected.size}건 선택됨</span>
          <button
            onClick={handleBulkDelete}
            disabled={deletingSelected}
            className="flex items-center gap-1.5 text-sm font-semibold text-white bg-red-500 hover:bg-red-600 disabled:opacity-50 px-3 py-1.5 rounded-lg transition-colors"
          >
            <Trash2 size={14} />
            {deletingSelected ? "삭제 중..." : "선택 삭제"}
          </button>
        </div>
      )}

      {}
      {canEdit && !mineOnly && showForm && (
        <CreateForm
          techUsers={techUsers}
          onSubmit={handleCreate}
          submitting={submitting}
          onCancel={() => {
            setShowForm(false);
            setCreatePrefill(null);
          }}
          onClose={() => {
            setShowForm(false);
            setCreatePrefill(null);
          }}
          deliveryOnly={deliveryOnly}
          initial={createPrefill ?? undefined}
        />
      )}

      {}
      <div className="flex items-center justify-end gap-2">
        {!deliveryOnly && (
          <div className="flex gap-1 bg-slate-100 p-1 rounded-xl w-fit mr-auto">
            {(
              [
                ["all", "전체"],
                ["install", "설치"],
                ["name_change", "명변"],
                ["transfer", "전환"],
                ["as", "AS"],
              ] as const
            ).map(([tab, label]) => (
              <button
                key={tab}
                onClick={() => {
                  setDeliveryTab(tab);
                  setPage(1);
                }}
                className={`text-xs font-semibold px-3 py-1.5 rounded-lg transition-all ${deliveryTab === tab ? "bg-white text-slate-900 shadow-sm ring-1 ring-black/5" : "text-slate-500 hover:text-slate-700"}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        <button
          onClick={() => setShowMonthlyStats((v) => !v)}
          className="text-xs text-slate-500 border border-slate-200 px-3 py-1.5 rounded-lg hover:bg-slate-50"
        >
          {showMonthlyStats ? "실적 숨기기" : "기사별 월간 실적"}
        </button>
      </div>

      {}
      {showMonthlyStats && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-semibold text-slate-500 mb-3">기사별 완료 실적 (누적)</p>
            <div className="space-y-2">
              {techStats.slice(0, 8).map((t, idx) => (
                <div key={t.name} className="flex items-center gap-2">
                  <span className="text-xs text-slate-400 w-4">{idx + 1}</span>
                  <span className="text-sm text-slate-700 flex-1">{t.name}</span>
                  <div className="w-24 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-green-400 rounded-full"
                      style={{ width: `${t.total > 0 ? (t.completed / t.total) * 100 : 0}%` }}
                    />
                  </div>
                  <span className="text-xs text-slate-500 w-16 text-right">
                    {t.completed}/{t.total}건
                  </span>
                </div>
              ))}
              {techStats.length === 0 && <p className="text-xs text-slate-400">데이터 없음</p>}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-semibold text-slate-500 mb-3">월별 실적 (최근 6개월)</p>
            <table className="text-xs w-full">
              <thead>
                <tr className="border-b border-slate-100">
                  <th className="text-left py-1.5 pr-4 text-slate-400">월</th>
                  <th className="text-right py-1.5 pr-4 text-slate-400">총 건수</th>
                  <th className="text-right py-1.5 text-slate-400">완료</th>
                </tr>
              </thead>
              <tbody>
                {monthlyStats.map(([month, s]) => (
                  <tr key={month} className="border-b border-slate-50">
                    <td className="py-1.5 pr-4 font-medium text-slate-700">{month}</td>
                    <td className="py-1.5 pr-4 text-right text-slate-600">{s.total}건</td>
                    <td className="py-1.5 text-right text-green-600 font-medium">
                      {s.completed}건
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {}
      <div className="flex flex-wrap gap-2">
        {(Object.entries(STATUS_LABELS) as [string, string][]).map(([s, label]) =>
          statusCounts[s] ? (
            <button
              key={s}
              onClick={() => setStatusFilter(statusFilter === s ? "" : s)}
              className={`text-xs font-medium px-3 py-1 rounded-full border transition-all ${statusFilter === s ? STATUS_COLORS[s as keyof typeof STATUS_COLORS] + " ring-2 ring-offset-1 ring-blue-400" : "bg-white border-slate-200 text-slate-600"}`}
            >
              {label} {statusCounts[s]}
            </button>
          ) : null,
        )}
        {/* 승인 대기 건만 추려 보는 버튼. 건수를 함께 띄워 밀린 승인이 있는지 바로 알 수 있게 한다. */}
        <button
          onClick={() => setPendingOnly((v) => !v)}
          className={`text-xs font-medium px-3 py-1 rounded-full border transition-all ${
            pendingOnly
              ? "border-red-300 bg-red-100 text-red-700"
              : pendingCount > 0
                ? "animate-pulse border-red-200 bg-red-50 text-red-600"
                : "border-slate-200 bg-white text-slate-400"
          }`}
        >
          승인 대기{pendingCount > 0 ? ` ${pendingCount}` : ""}
        </button>
        {/* 설치예정일이 5일 안으로 남은 건만 추린다. */}
        <button
          onClick={() => setInstallSoonOnly((v) => !v)}
          className={`text-xs font-medium px-3 py-1 rounded-full border transition-all ${
            installSoonOnly
              ? "border-amber-300 bg-amber-100 text-amber-800"
              : installSoonCount > 0
                ? "border-amber-200 bg-amber-50 text-amber-700"
                : "border-slate-200 bg-white text-slate-400"
          }`}
        >
          설치 임박{installSoonCount > 0 ? ` ${installSoonCount}` : ""}
        </button>
        <button
          onClick={() => setShowRejected((v) => !v)}
          className={`text-xs font-medium px-3 py-1 rounded-full border transition-all ${showRejected ? "bg-red-100 text-red-700 border-red-200" : "bg-white border-slate-200 text-slate-400"}`}
        >
          {showRejected ? "반려건 포함" : "반려건 숨김"}
        </button>
        <button
          onClick={() => setShowCanceled((v) => !v)}
          className={`text-xs font-medium px-3 py-1 rounded-full border transition-all ${showCanceled ? "bg-slate-200 text-slate-700 border-slate-300" : "bg-white border-slate-200 text-slate-400"}`}
        >
          {showCanceled ? "취소건 포함" : "취소건 숨김"}
        </button>
        <button
          onClick={() => setShowCompleted((v) => !v)}
          className={`text-xs font-medium px-3 py-1 rounded-full border transition-all ${showCompleted ? "bg-green-100 text-green-700 border-green-200" : "bg-white border-slate-200 text-slate-400"}`}
        >
          {showCompleted ? "완료건 포함" : "완료건 숨김"}
        </button>
      </div>

      {methodCounts && !mineOnly && (
        <div className="grid grid-cols-3 gap-2.5">
          {INSTALL_METHODS.map((method) => {
            const active = methodFilter === method;
            return (
              <button
                key={method}
                type="button"
                onClick={() => selectMethod(method)}
                className={`flex flex-col gap-1 rounded-xl border-2 px-4 py-3 text-left transition-colors ${INSTALL_METHOD_BADGE[method]} ${active ? "ring-2 ring-current" : "opacity-70 hover:opacity-100"}`}
              >
                <span className="text-[13px] font-semibold">{INSTALL_METHOD_LABEL[method]}</span>
                <span className="text-[26px] leading-none font-bold tabular-nums">
                  {(methodCounts[method] ?? 0).toLocaleString()}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* 택배 발송·기사 페이지는 서버에서 van을 처리하지 않아 눌러도 아무 일이 없다.
          건수를 넘겨준 화면(설치관리 본 목록)에서만 보여준다. */}
      {vanCounts.all !== null && (
        <div className="grid grid-cols-4 gap-2.5">
          {(
            [
              { value: "" as const, label: "전체", count: vanCounts.all, tone: "all" as const },
              {
                value: "toss" as const,
                label: VAN_GROUP_LABEL.toss,
                count: vanCounts.toss,
                tone: "toss" as const,
              },
              {
                value: "kicc" as const,
                label: VAN_GROUP_LABEL.kicc,
                count: vanCounts.kicc,
                tone: "kicc" as const,
              },
              {
                value: "nice" as const,
                label: VAN_GROUP_LABEL.nice,
                count: vanCounts.nice,
                tone: "nice" as const,
              },
            ] satisfies {
              value: VanGroup | "";
              label: string;
              count: number | null;
              tone: keyof typeof VAN_TONE;
            }[]
          ).map(({ value, label, count, tone }) => {
            const active = van === value;
            return (
              <button
                key={value || "all"}
                type="button"
                onClick={() => selectVan(value)}
                className={`flex flex-col gap-1 rounded-xl border-2 px-4 py-3 text-left transition-colors ${VAN_TONE[tone][active ? "activeBox" : "idleBox"]}`}
              >
                <span
                  className={`inline-flex items-center gap-1.5 text-[13px] font-semibold ${VAN_TONE[tone][active ? "activeLabel" : "idleLabel"]}`}
                >
                  {tone !== "all" && (
                    <span className={`size-2 shrink-0 rounded-full ${VAN_TONE[tone].dot}`} />
                  )}
                  {label}
                </span>
                {count !== null && (
                  <span
                    className={`text-[26px] leading-none font-bold tabular-nums ${VAN_TONE[tone][active ? "activeValue" : "idleValue"]}`}
                  >
                    {count.toLocaleString()}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {}
      <div className="flex flex-wrap gap-2">
        <div className="relative flex-1 min-w-48">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="상호명, 고객명, 전화번호, 제품명 검색"
            className="w-full pl-9 pr-4 py-2.5 border border-slate-200 rounded-xl text-sm bg-white text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <AppSelect
          value={statusFilter}
          onValueChange={(value) => {
            setStatusFilter(value);
            setPage(1);
          }}
          aria-label="상태 필터"
          options={[
            { value: "", label: "상태 전체" },
            ...(Object.entries(STATUS_LABELS) as [string, string][]).map(([s, l]) => ({
              value: s,
              label: l,
            })),
          ]}
        />
        <DatePickerField
          value={dateFrom}
          onChange={(next) => {
            setDateFrom(next);
            setPage(1);
          }}
          ariaLabel="시작일"
          placeholder="시작일"
        />
        <DatePickerField
          value={dateTo}
          onChange={(next) => {
            setDateTo(next);
            setPage(1);
          }}
          ariaLabel="종료일"
          placeholder="종료일"
        />
        {[
          {
            label: "오늘",
            fn: () => {
              const d = kstToday();
              setDateFrom(d);
              setDateTo(d);
              setPage(1);
            },
          },
          {
            label: "이번주",
            fn: () => {
              const now = new Date();
              const mon = new Date(now);
              // getDay()는 일요일이 0이라 그대로 +1 하면 다음 주 월요일이 잡힌다.
              // 일요일도 "이번주"(지나간 월~일)로 취급한다.
              mon.setDate(now.getDate() - (now.getDay() === 0 ? 7 : now.getDay()) + 1);
              const sun = new Date(mon);
              sun.setDate(mon.getDate() + 6);
              setDateFrom(kstDate(mon));
              setDateTo(kstDate(sun));
              setPage(1);
            },
          },
          {
            label: "이번달",
            fn: () => {
              const now = new Date();
              const first = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
              const last = new Date(now.getFullYear(), now.getMonth() + 1, 0)
                .toISOString()
                .slice(0, 10);
              setDateFrom(first);
              setDateTo(last);
              setPage(1);
            },
          },
        ].map(({ label, fn }) => (
          <button
            key={label}
            onClick={fn}
            className="text-xs text-slate-500 border border-slate-200 rounded-xl px-2.5 py-2.5 hover:bg-slate-50 whitespace-nowrap"
          >
            {label}
          </button>
        ))}
        {!mineOnly && (
          <AppSelect
            value={techFilter}
            onValueChange={(value) => {
              setTechFilter(value);
              setPage(1);
            }}
            aria-label="기사 필터"
            options={[
              { value: "", label: "기사 전체" },
              ...techProfiles.map((t) => ({ value: t.id, label: t.name })),
            ]}
          />
        )}
        {(statusFilter || (!mineOnly && techFilter) || search || dateFrom || dateTo) && (
          <button
            onClick={() => {
              setStatusFilter("");
              if (!mineOnly) setTechFilter("");
              setSearch("");
              setDateFrom("");
              setDateTo("");
              setPage(1);
            }}
            className="text-sm text-slate-400 hover:text-red-500 px-2 transition-colors"
          >
            초기화
          </button>
        )}
        <label className="flex items-center gap-1.5 text-xs text-slate-500 cursor-pointer ml-auto whitespace-nowrap border border-slate-200 rounded-xl px-3 py-2.5 bg-white hover:bg-slate-50">
          <input
            type="checkbox"
            checked={skipNotify}
            onChange={(e) => setSkipNotify(e.target.checked)}
            className="w-3.5 h-3.5 accent-slate-600"
          />
          알림톡 건너뛰기
        </label>
      </div>

      {}
      {mineOnly && (
        <div className="md:hidden space-y-3">
          {loading ? (
            <div className="py-16 text-center text-slate-400 text-sm">불러오는 중...</div>
          ) : filteredInstalls.length === 0 ? (
            <div className="py-16 text-center text-slate-400 text-sm">설치건이 없습니다</div>
          ) : (
            filteredInstalls.map((inst) => {
              const expanded = mobileExpandedId === inst.id;
              return (
                <div
                  key={inst.id}
                  id={`install-card-${inst.id}`}
                  className={`overflow-hidden rounded-2xl border bg-white ${
                    completionApprovals[inst.id]
                      ? "animate-pulse border-red-300 bg-red-50"
                      : "border-slate-200"
                  }`}
                >
                  <button
                    onClick={() => setMobileExpandedId(expanded ? null : inst.id)}
                    className="w-full flex items-center justify-between gap-2 p-4 text-left"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-slate-900 break-words">
                          {inst.customer_name}
                        </span>
                        {inst.franchise_application_id && (
                          <span className="text-[10px] font-semibold bg-purple-100 text-purple-600 border border-purple-200 px-1.5 py-0.5 rounded-md shrink-0">
                            가맹이관
                          </span>
                        )}
                        {(() => {
                          const m = installMethodOf(inst);
                          return m ? (
                            <span
                              className={`text-[10px] font-semibold border px-1.5 py-0.5 rounded-md shrink-0 ${INSTALL_METHOD_BADGE[m]}`}
                            >
                              {INSTALL_METHOD_LABEL[m]}
                            </span>
                          ) : null;
                        })()}
                        {!deliveryOnly && isShippingFlow(inst) && inst.shipment_completed_at && (
                          <span
                            title={`발송완료: ${formatKst(inst.shipment_completed_at)}`}
                            className="text-[10px] font-semibold border border-emerald-200 bg-emerald-50 text-emerald-700 px-1.5 py-0.5 rounded-md shrink-0"
                          >
                            발송완료 {formatSentAt(inst.shipment_completed_at)}
                          </span>
                        )}
                        {(() => {
                          const { stored, tone, missingLabel } = installChannelSource(inst);
                          if (!stored && !tone.inferred) {
                            return (
                              <span className="shrink-0 text-[10px] font-medium text-amber-700">
                                {missingLabel}
                              </span>
                            );
                          }
                          return (
                            <span
                              className={`shrink-0 inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${tone.soft}`}
                            >
                              {tone.star && <Star size={10} className="fill-current" />}
                              {tone.short}
                            </span>
                          );
                        })()}
                        <VanBadge
                          value={
                            Array.isArray(inst.franchise)
                              ? (inst.franchise as { van_company: string | null }[])[0]?.van_company
                              : inst.franchise?.van_company
                          }
                        />
                        {(() => {
                          const badge = installBadge(inst);
                          return badge ? (
                            <span
                              className={`text-[10px] font-semibold rounded-md border px-1.5 py-0.5 shrink-0 ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          ) : null;
                        })()}
                        {inst.woo_customer_id && (
                          <span className="text-[10px] font-semibold bg-teal-100 text-teal-600 border border-teal-200 px-1.5 py-0.5 rounded-md shrink-0">
                            우국상이관
                          </span>
                        )}
                      </div>
                      <p className="text-slate-500 text-sm mt-0.5">{inst.customer_phone || "-"}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`text-xs font-medium rounded-lg border px-2 py-1 whitespace-nowrap ${STATUS_COLORS[inst.status]}`}
                      >
                        {statusLabel(inst.status, flowDeliveryType(inst))}
                      </span>
                      {!deliveryOnly &&
                        canEdit &&
                        !inst.shipment_completed_at &&
                        inst.status !== "in_transit" &&
                        inst.status !== "completed" && (
                          <span
                            role="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleStatusChange(inst.id, "in_transit");
                            }}
                            className="text-sm font-semibold text-white bg-amber-500 hover:bg-amber-600 px-3 py-2 rounded-lg whitespace-nowrap"
                          >
                            이동중
                          </span>
                        )}
                      <ChevronDown
                        size={16}
                        className={`text-slate-400 transition-transform ${expanded ? "rotate-180" : ""}`}
                      />
                    </div>
                  </button>
                  {expanded && (
                    <div
                      className="px-4 pb-4 border-t border-slate-100 pt-3"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {canEdit ? (
                        <InstallItemsEditor
                          items={inst.items ?? []}
                          onChange={(items) => saveInstallItems(inst.id, items)}
                        />
                      ) : (
                        <div className="text-sm text-slate-700">
                          {inst.items?.length > 0
                            ? inst.items.map((i) => `${i.name} x${i.quantity}`).join(", ")
                            : "-"}
                        </div>
                      )}
                      <p className="mt-2 text-xs text-slate-400">
                        등록 {format(kstWallClock(inst.created_at), "M/d HH:mm", { locale: ko })}
                      </p>
                      <div className="mt-2">
                        <InstallationActivityHistory
                          installationId={inst.id}
                          statusLabels={STATUS_LABELS}
                        />
                      </div>
                      <div className="mt-2">
                        <NotificationHistory
                          entityType="install"
                          entityId={inst.id}
                          labelMap={STATUS_LABELS}
                        />
                      </div>
                      {inst.completion_photo_urls && inst.completion_photo_urls.length > 0 && (
                        <div className="flex gap-1 mt-2">
                          {inst.completion_photo_urls.map((url, idx) => (
                            <a
                              key={url}
                              href={url}
                              target="_blank"
                              rel="noopener noreferrer"
                              download={`${inst.customer_name} ${idx + 1}.jpg`}
                            >
                              <img
                                src={thumbUrl(url, 40)}
                                alt="설치완료사진"
                                loading="lazy"
                                decoding="async"
                                className="w-10 h-10 object-cover rounded border border-slate-200"
                              />
                            </a>
                          ))}
                        </div>
                      )}
                      {canEdit && (
                        <div className="mt-3 space-y-2">
                          <label className="text-xs text-slate-500">담당기사</label>
                          <AppSelect
                            value={inst.assigned_to || ""}
                            onValueChange={(value) => handleAssign(inst.id, value)}
                            aria-label="담당기사"
                            className="w-full"
                            options={[
                              { value: "", label: "미배정" },
                              ...techUsers.map((t) => ({ value: t.id, label: t.name })),
                            ]}
                          />
                          {/* 승인 대기 중이어도 잠그지 않는다 — 팀장급은 여기서 완료 모달로 들어가
                              강제완료를 해야 한다. 승인요청이 필요한 단계를 고르면
                              handleStatusChange가 중복 요청 전에 막아준다(데스크톱 표와 동일). */}
                          <AppSelect
                            value={inst.status}
                            onValueChange={(value) => handleStatusChange(inst.id, value)}
                            aria-label="상태 변경"
                            className={`w-full font-medium ${STATUS_COLORS[inst.status]
                              .split(" ")
                              .map((c) => `!${c}`)
                              .join(" ")}`}
                            options={statusOptionsFor(flowDeliveryType(inst), inst.status)}
                          />
                          {!!approvalNoteHistory[inst.id]?.length && (
                            <div className="rounded-lg border border-blue-100 bg-blue-50/60 p-3">
                              <p className="mb-2 text-xs font-semibold text-blue-700">
                                승인 비고 이력
                              </p>
                              <ApprovalNoteTimeline notes={approvalNoteHistory[inst.id]!} />
                            </div>
                          )}
                          {canReschedule &&
                            inst.status !== "completed" &&
                            inst.status !== "rejected" &&
                            inst.status !== "canceled" && (
                              <button
                                onClick={() => handleStatusChange(inst.id, "reschedule")}
                                disabled={blocksApprovalRequest(
                                  profile,
                                  completionApprovals[inst.id]?.status,
                                )}
                                className="w-full text-sm font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 disabled:opacity-50 px-3 py-2 rounded-lg"
                              >
                                일정변경
                              </button>
                            )}
                          {inst.status !== "completed" && (
                            <button
                              onClick={() => setTransitModal({ id: inst.id, eta: "" })}
                              className="w-full text-sm font-semibold text-amber-700 bg-amber-50 border border-amber-200 hover:bg-amber-100 px-3 py-2 rounded-lg"
                            >
                              도착시간 알림 발송
                            </button>
                          )}
                          <label className="text-xs text-slate-500">비고</label>
                          <textarea
                            defaultValue={inst.notes ?? ""}
                            onBlur={(e) => saveNotes(inst.id, e.target.value)}
                            placeholder="비고 추가..."
                            rows={4}
                            className="w-full text-sm border border-slate-200 rounded-lg px-2 py-2 focus:outline-none resize-none"
                          />
                        </div>
                      )}
                      {profile.role === "tech" &&
                        inst.franchise_application_id &&
                        inst.status !== "rejected" &&
                        inst.status !== "completed" && (
                          <button
                            onClick={() => setRejectModal({ id: inst.id, reason: "" })}
                            className="mt-2 text-xs text-red-500 border border-red-200 px-2 py-1 rounded-lg hover:bg-red-50"
                          >
                            반려
                          </button>
                        )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {}
      <div
        className={`bg-white rounded-2xl border border-slate-200 overflow-hidden ${mineOnly ? "hidden md:block" : ""}`}
      >
        {loading ? (
          <div className="py-16 text-center text-slate-400 text-sm">불러오는 중...</div>
        ) : filteredInstalls.length === 0 ? (
          <div className="py-16 text-center text-slate-400 text-sm">설치건이 없습니다</div>
        ) : (
          <div className="overflow-x-auto">
            <table
              className="w-full text-sm border-collapse [&_th]:border [&_th]:border-slate-200 [&_td]:border [&_td]:border-slate-200 [&_tbody_tr:nth-child(even)]:bg-slate-50/60"
              style={{ tableLayout: "fixed" }}
            >
              <colgroup>
                {canDelete && <col style={{ width: 32 }} />}
                <col style={{ width: 40 }} />
                <col style={{ width: 24 }} />
                {columns.map((col) => (
                  <col
                    key={col.key}
                    style={{ width: colWidths[col.key] ?? DEFAULT_WIDTHS[col.key] ?? 140 }}
                  />
                ))}
              </colgroup>
              <thead>
                <tr className="bg-slate-50">
                  {canDelete && (
                    <th className="px-3 py-3">
                      <input
                        type="checkbox"
                        checked={
                          pagedInstalls.some((i) => !i.franchise_application_id) &&
                          pagedInstalls
                            .filter((i) => !i.franchise_application_id)
                            .every((i) => selected.has(i.id))
                        }
                        onChange={toggleAll}
                        className="w-4 h-4 accent-blue-600 cursor-pointer"
                      />
                    </th>
                  )}
                  {/* 설치건 고유 번호 — 현장에서 "몇 번 건" 으로 부를 수 있게. 필터를 바꿔도 번호는 그대로 */}
                  <th className="px-1 py-3 text-center text-xs font-semibold text-slate-600">No</th>
                  <th className="px-1 py-3" />
                  {columns.map((col) => {
                    const label =
                      mineOnly && col.key === "tracking_number" ? "이동중 알림" : col.label;
                    return (
                      <th
                        key={col.key}
                        title={label}
                        className="relative px-4 py-3 text-left text-xs font-semibold text-slate-600 whitespace-nowrap overflow-hidden text-ellipsis select-none"
                      >
                        {label}
                        <div
                          onMouseDown={(e) => startResize(e, col.key)}
                          className="absolute top-0 right-0 h-full w-2 cursor-col-resize hover:bg-blue-400/50 active:bg-blue-500/60"
                        />
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {pagedInstalls.map((inst) => (
                  <Fragment key={inst.id}>
                    <tr
                      id={`install-row-${inst.id}`}
                      // 승인 대기 건은 붉게 깜빡여 눈에 띄게 한다. 승인이 밀리면 현장이 멈춘다.
                      className={`hover:bg-blue-50/40 transition cursor-pointer ${rowDragId === inst.id ? "opacity-40" : ""} ${
                        completionApprovals[inst.id]
                          ? "animate-pulse bg-red-50 ring-1 ring-inset ring-red-200"
                          : ""
                      }`}
                      onClick={() => {
                        if (detailInst?.id === inst.id) closeInstallDetail();
                        else openInstallDetail(inst);
                      }}
                      onDragOver={(e) => {
                        if (canReorder && rowDragId) e.preventDefault();
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (rowDragId) reorderInstalls(rowDragId, inst.id);
                      }}
                    >
                      {canDelete && (
                        <td className="px-3 py-3" onClick={(e) => e.stopPropagation()}>
                          {!inst.franchise_application_id && (
                            <input
                              type="checkbox"
                              checked={selected.has(inst.id)}
                              onChange={() => toggleOne(inst.id)}
                              className="w-4 h-4 accent-blue-600 cursor-pointer"
                            />
                          )}
                        </td>
                      )}
                      <td className="px-1 py-3 text-center text-xs tabular-nums text-slate-500">
                        {inst.install_no ?? "-"}
                      </td>
                      <td
                        className={`px-1 py-3 text-slate-700 ${canReorder ? "cursor-grab active:cursor-grabbing" : "cursor-not-allowed opacity-30"}`}
                        draggable={canReorder}
                        onClick={(e) => e.stopPropagation()}
                        onDragStart={(e) => {
                          if (!canReorder) {
                            e.preventDefault();
                            return;
                          }
                          setRowDragId(inst.id);
                        }}
                        onDragEnd={() => setRowDragId(null)}
                        title={
                          canReorder
                            ? "드래그해서 순서 변경"
                            : "검색/필터 중에는 순서를 변경할 수 없습니다"
                        }
                      >
                        <GripVertical size={14} />
                      </td>
                      <td
                        className="px-4 py-3 font-medium text-slate-900 whitespace-nowrap overflow-hidden text-ellipsis"
                        title={inst.customer_name}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="min-w-0 truncate">{inst.customer_name}</span>
                          {inst.franchise_application_id && (
                            <span className="text-[10px] font-semibold bg-purple-100 text-purple-600 border border-purple-200 px-1.5 py-0.5 rounded-md shrink-0">
                              가맹이관
                            </span>
                          )}
                          {inst.woo_customer_id && (
                            <span className="text-[10px] font-semibold bg-teal-100 text-teal-600 border border-teal-200 px-1.5 py-0.5 rounded-md shrink-0">
                              우국상이관
                            </span>
                          )}
                        </div>
                      </td>
                      {/* 인입경로 — 저장된 값이 없으면 여기서 지정한다(기사 페이지 제외). 직접 만든 설치건은 설치건 칸(156)에 저장 */}
                      <td
                        className="px-3 py-3 whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {(() => {
                          const { stored, tone, missingLabel, inferredHint } =
                            installChannelSource(inst);
                          if (!stored && canEdit && !mineOnly) {
                            return (
                              <span title={inferredHint} className="block">
                                <AppSelect
                                  value=""
                                  onValueChange={(value) => saveInstallChannel(inst, value)}
                                  aria-label="인입경로 지정"
                                  className="h-auto border-dashed border-amber-300 bg-amber-50 py-1 text-xs font-medium text-amber-700"
                                  options={[
                                    { value: "", label: missingLabel },
                                    ...CHANNEL_KEYS.filter((key) => key !== "none").map((key) => ({
                                      value: key,
                                      label: resolveChannel(key).label,
                                    })),
                                  ]}
                                />
                              </span>
                            );
                          }
                          if (!stored && !tone.inferred) {
                            return (
                              <span className="text-xs font-medium text-amber-700">
                                {missingLabel}
                              </span>
                            );
                          }
                          return (
                            <span
                              className={`inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[11px] font-bold ${tone.soft}`}
                              title={inferredHint}
                            >
                              {tone.star && <Star size={11} className="fill-current" />}
                              {tone.short}
                            </span>
                          );
                        })()}
                      </td>
                      <td
                        className="px-2 py-3 whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center">
                          {canEdit ? (
                            <AppSelect
                              value={deliveryTypeOf(inst.delivery_type)}
                              onValueChange={(value) =>
                                saveInstallField(inst.id, "delivery_type", value)
                              }
                              aria-label="구분"
                              className={`h-auto text-xs font-medium py-1 ${DELIVERY_TYPE_BADGE_COLORS[
                                deliveryTypeOf(inst.delivery_type)
                              ]
                                .split(" ")
                                .map((c) => `!${c}`)
                                .join(" ")}`}
                              options={(
                                ["install", "delivery", "name_change", "transfer", "as"] as const
                              ).map((t) => ({ value: t, label: DELIVERY_TYPE_LABELS[t] }))}
                            />
                          ) : (
                            <span
                              className={`text-xs font-medium rounded-lg border px-2 py-1 ${DELIVERY_TYPE_BADGE_COLORS[deliveryTypeOf(inst.delivery_type)]}`}
                            >
                              {DELIVERY_TYPE_LABELS[deliveryTypeOf(inst.delivery_type)]}
                            </span>
                          )}
                          {/* 설치 방식 — 택배발송 탭은 상태 승인으로만 처리하므로 배지로만 보여 준다.
                              설치관리 탭은 바꿀 수 있는 단계(접수·제품준비, 승인 대기 없음)면 드롭다운. */}
                          {(() => {
                            const m = installMethodOf(inst);
                            if (!m) return null;
                            if (deliveryOnly) {
                              // 택배발송 탭은 상태가 "택배발송"이면 그 아래에 발송완료 표시를 붙인다.
                              if (inst.status !== "delivery_sent") return null;
                              const sentAt = deliverySentAt[inst.id];
                              return (
                                <span
                                  title={sentAt ? `택배발송 처리: ${formatKst(sentAt)}` : undefined}
                                  className="ml-1.5 text-xs font-medium rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 font-semibold text-emerald-700"
                                >
                                  발송완료{sentAt ? ` ${formatSentAt(sentAt)}` : ""}
                                </span>
                              );
                            }
                            const blockedReason = !canEdit
                              ? "수정 권한이 없습니다."
                              : inst.shipment_completed_at
                                ? "이미 발송완료된 건입니다."
                                : !["received", "preparing"].includes(inst.status)
                                  ? "접수·제품준비 단계에서만 바꿀 수 있습니다."
                                  : completionApprovals[inst.id]
                                    ? "승인 대기 중에는 바꿀 수 없습니다."
                                    : null;
                            if (blockedReason) {
                              return (
                                <span
                                  title={blockedReason}
                                  className={`ml-1.5 text-xs font-medium rounded-lg border px-2 py-1 ${INSTALL_METHOD_BADGE[m]}`}
                                >
                                  {INSTALL_METHOD_LABEL[m]}
                                </span>
                              );
                            }
                            return (
                              <AppSelect
                                value={m}
                                onValueChange={(value) => changeInstallMethod(inst, value)}
                                aria-label="설치 방식"
                                className={`ml-1.5 h-auto text-xs font-medium py-1 ${INSTALL_METHOD_BADGE[
                                  m
                                ]
                                  .split(" ")
                                  .map((c) => `!${c}`)
                                  .join(" ")}`}
                                options={INSTALL_METHODS.map((value) => ({
                                  value,
                                  label: INSTALL_METHOD_LABEL[value],
                                }))}
                              />
                            );
                          })()}
                          {installMethodOf(inst) === "external" && inst.external_tech_name && (
                            <span className="ml-1.5 text-xs text-slate-400">
                              · {inst.external_tech_name}
                            </span>
                          )}
                          {!deliveryOnly && isShippingFlow(inst) && inst.shipment_completed_at && (
                            <span
                              title={`발송완료: ${formatKst(inst.shipment_completed_at)}`}
                              className="ml-1.5 shrink-0 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-700"
                            >
                              발송완료 {formatSentAt(inst.shipment_completed_at)}
                            </span>
                          )}
                        </div>
                      </td>
                      {/* 설치예정일 — 기사가 현장에 나가는 날. D-day 칩은 이 축에만 붙인다. */}
                      <td className="px-4 py-3 whitespace-nowrap">
                        {(() => {
                          if (!inst.scheduled_date)
                            return <span className="text-slate-300">-</span>;
                          const badge = installBadge(inst);
                          return (
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs text-slate-600 tabular-nums">
                                {inst.scheduled_date.slice(5).replace("-", "/")}
                              </span>
                              {badge && (
                                <span
                                  title={badge.hint}
                                  className={`text-[10px] font-semibold rounded-md border px-1.5 py-0.5 ${badge.className}`}
                                >
                                  {badge.label}
                                </span>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                      {/* 오픈일 — 가맹점이 문을 여는 날. 날짜만 두고 칩은 설치예정일 쪽에 넘겼다. */}
                      <td className="px-4 py-3 whitespace-nowrap">
                        {(() => {
                          const openDate = effectiveOpenDate(inst);
                          if (!openDate) return <span className="text-slate-300">-</span>;
                          return (
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs text-slate-600 tabular-nums">
                                {openDate.slice(5).replace("-", "/")}
                              </span>
                              {/* 설치관리에서 확정한 값이 아니라 가맹접수 예정일을 따르고 있다는 표시. */}
                              {!isConfirmedOpenDate(inst) && (
                                <span className="text-[10px] text-slate-400">예정</span>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                      {deliveryOnly && (
                        <td
                          className="px-2 py-2"
                          title={inst.special_note || undefined}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {canEdit ? (
                            <EditableInstallText
                              value={inst.special_note ?? ""}
                              onSave={(v) =>
                                void saveInstallField(inst.id, "special_note", v.trim())
                              }
                            />
                          ) : (
                            <span className="block truncate text-xs text-slate-700">
                              {inst.special_note || "-"}
                            </span>
                          )}
                        </td>
                      )}
                      <td
                        className="px-4 py-3 text-slate-700 whitespace-nowrap overflow-hidden text-ellipsis"
                        title={inst.customer_phone || undefined}
                      >
                        {inst.customer_phone || "-"}
                      </td>
                      {mineOnly && (
                        <td
                          className="px-4 py-3 text-slate-700 whitespace-nowrap overflow-hidden text-ellipsis"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {canEdit && inst.status !== "completed" ? (
                            <button
                              onClick={() => setTransitNoticeModal({ id: inst.id, eta: "" })}
                              className="text-xs font-semibold px-2 py-1 rounded-lg bg-amber-500 text-white hover:bg-amber-600 transition-colors whitespace-nowrap"
                            >
                              이동중 톡
                            </button>
                          ) : (
                            "-"
                          )}
                        </td>
                      )}
                      <td
                        className="px-4 py-3 text-slate-700 whitespace-nowrap overflow-hidden text-ellipsis"
                        title={
                          inst.items?.length > 0
                            ? inst.items.map((i) => `${i.name} x${i.quantity}`).join(", ")
                            : undefined
                        }
                      >
                        {inst.items?.length > 0
                          ? inst.items.map((i) => `${i.name} x${i.quantity}`).join(", ")
                          : "-"}
                      </td>
                      <td
                        className="px-4 py-3 whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {canEdit ? (
                          <div className="flex items-center gap-1.5">
                            <AppSelect
                              value={inst.status}
                              onValueChange={(value) => handleStatusChange(inst.id, value)}
                              aria-label="상태"
                              className={`h-auto text-xs font-medium py-1 ${STATUS_COLORS[
                                inst.status
                              ]
                                .split(" ")
                                .map((c) => `!${c}`)
                                .join(" ")}`}
                              options={statusOptionsFor(flowDeliveryType(inst), inst.status)}
                            />
                            {!deliveryOnly &&
                              isShippingFlow(inst) &&
                              !inst.shipment_completed_at &&
                              !["completed", "canceled", "rejected"].includes(inst.status) && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setShipmentInst(inst);
                                  }}
                                  className="shrink-0 rounded-lg bg-blue-600 px-2 py-1 text-xs font-semibold text-white hover:bg-blue-700"
                                >
                                  택배발송
                                </button>
                              )}
                          </div>
                        ) : (
                          <span
                            className={`text-xs font-medium rounded-lg border px-2 py-1 ${STATUS_COLORS[inst.status]}`}
                          >
                            {statusLabel(inst.status, flowDeliveryType(inst))}
                          </span>
                        )}
                      </td>
                      <td
                        className={`px-4 py-3 whitespace-nowrap ${inst.assigned_to === profile.id ? "animate-pulse bg-yellow-100" : ""}`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {canEdit ? (
                          <AppSelect
                            value={inst.assigned_to || ""}
                            onValueChange={(value) => handleAssign(inst.id, value)}
                            aria-label="담당기사"
                            className="h-auto text-xs py-1"
                            options={[
                              { value: "", label: "미배정" },
                              ...techUsers.map((t) => ({ value: t.id, label: t.name })),
                            ]}
                          />
                        ) : (
                          <span className="text-xs text-slate-700">
                            {inst.assignee?.name ?? "미배정"}
                          </span>
                        )}
                      </td>
                      <td
                        className="px-4 py-3 text-slate-700 max-w-[160px]"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {canEdit && editingNotes?.id === inst.id ? (
                          <input
                            autoFocus
                            value={editingNotes.value}
                            onChange={(e) =>
                              setEditingNotes({ ...editingNotes, value: e.target.value })
                            }
                            onBlur={() => saveNotes(inst.id, editingNotes.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") saveNotes(inst.id, editingNotes.value);
                              if (e.key === "Escape") setEditingNotes(null);
                            }}
                            className="w-full text-xs border border-blue-300 rounded px-1 py-0.5 focus:outline-none"
                          />
                        ) : (
                          <span
                            className={`text-xs line-clamp-1 ${canEdit ? "cursor-pointer hover:text-blue-500" : ""}`}
                            onClick={() =>
                              canEdit && setEditingNotes({ id: inst.id, value: inst.notes ?? "" })
                            }
                            title={inst.notes || (canEdit ? "클릭하여 수정" : undefined)}
                          >
                            {inst.notes ||
                              (canEdit ? (
                                <span className="text-slate-500">비고 추가...</span>
                              ) : (
                                "-"
                              ))}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-500 text-xs whitespace-nowrap font-mono">
                        {format(kstWallClock(inst.created_at), "M/d HH:mm", { locale: ko })}
                      </td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
            {totalPages > 1 && (
              <div className="flex justify-center gap-3 py-4 border-t border-slate-100">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page === 1}
                  className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg disabled:opacity-40"
                >
                  이전
                </button>
                <span className="text-xs text-slate-400 flex items-center">
                  {page} / {totalPages}
                </span>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                  className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg disabled:opacity-40"
                >
                  다음
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {completeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 p-6 w-80 max-w-full max-h-[85vh] overflow-y-auto flex flex-col gap-4">
            <h3 className="text-sm font-semibold text-slate-800">
              {installs.find((i) => i.id === completeModal.id)?.delivery_type === "as"
                ? "AS 완료 처리"
                : "설치 완료 처리"}
            </h3>
            {checklistItems.length > 0 && (
              <div className="flex flex-col gap-1">
                <p className="text-xs text-slate-500 font-medium">완료 전 체크리스트 (필수)</p>
                {checklistItems.map((item, i) => (
                  <label
                    key={i}
                    className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={item.checked}
                      onChange={() =>
                        setChecklistItems((prev) =>
                          prev.map((c, j) => (j === i ? { ...c, checked: !c.checked } : c)),
                        )
                      }
                      className="w-3.5 h-3.5 accent-green-600"
                    />
                    <span className={item.checked ? "line-through text-slate-400" : ""}>
                      {item.label}
                    </span>
                  </label>
                ))}
              </div>
            )}
            <div className="flex flex-col gap-1">
              <label className="text-xs text-slate-500">설치완료사진 (선택, 여러 장 가능)</label>
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={(e) => setCompletePhotos(Array.from(e.target.files ?? []))}
                className="w-full text-sm text-slate-600 rounded-lg border border-blue-200 bg-blue-50 file:mr-3 file:py-2.5 file:px-4 file:rounded-lg file:border-0 file:bg-blue-600 file:text-white file:text-sm file:font-medium file:cursor-pointer"
              />
              {completePhotos.length > 0 && (
                <div className="flex flex-wrap gap-2 mt-1">
                  {completePhotos.map((file, i) => (
                    <div key={i} className="relative">
                      <img
                        src={URL.createObjectURL(file)}
                        alt={file.name}
                        className="w-14 h-14 object-cover rounded-lg border border-slate-200"
                      />
                      <button
                        type="button"
                        onClick={() => setCompletePhotos((prev) => prev.filter((_, j) => j !== i))}
                        className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-red-500 text-white text-xs leading-none flex items-center justify-center"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs text-slate-500">비고</label>
              <textarea
                key={completeModal.id}
                ref={completeNotesRef}
                defaultValue={completeModal.notes}
                placeholder="현장 비고를 남겨주세요"
                rows={6}
                className={INPUT + " resize-none"}
              />
            </div>
            <div className="flex flex-col gap-2">
              {checklistItems.some((c) => !c.checked) && (
                <p className="text-center text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5">
                  위 체크리스트를 모두 확인해야 완료 버튼이 활성화됩니다.
                </p>
              )}
              {canRequestApproval && (
                <button
                  onClick={() => submitCompletion(false)}
                  disabled={completing || checklistItems.some((c) => !c.checked)}
                  className="w-full py-2 rounded-lg bg-green-600 text-white text-sm font-medium hover:bg-green-700 disabled:opacity-50"
                >
                  {completing ? "처리 중..." : "완료 처리"}
                </button>
              )}
              {/* 팀장급 이상은 승인 절차 없이 바로 끝낼 수 있다(서버도 같은 조건으로 막는다).
                  승인 요청이 올라와 있어도 막지 않는다 — 대기 중이던 요청은 서버가 함께 닫는다.
                  조건이 안 맞을 때 버튼을 지워버리면 왜 못 쓰는지 알 수가 없어, 버튼은 그대로 두고
                  사유를 적어 비활성화한다. 직급 자체가 모자라면 애초에 대상이 아니므로 그때만 숨긴다. */}
              {canForceCompleteBy(profile) &&
                (() => {
                  const target = installs.find((i) => i.id === completeModal.id);
                  const blockedReason = !target?.assigned_to
                    ? "담당기사가 배정되지 않아 완료할 수 없습니다. 목록에서 담당기사를 지정한 뒤 다시 시도해주세요."
                    : null;
                  return (
                    <div className="flex flex-col gap-1">
                      <button
                        onClick={() => submitCompletion(false, true)}
                        disabled={
                          completing ||
                          checklistItems.some((c) => !c.checked) ||
                          blockedReason !== null
                        }
                        title={blockedReason ?? undefined}
                        className="w-full py-2 rounded-lg border border-emerald-600 bg-emerald-50 text-emerald-700 text-sm font-semibold hover:bg-emerald-100 disabled:opacity-50"
                      >
                        {completing ? "처리 중..." : "승인 없이 바로 완료"}
                      </button>
                      {blockedReason && (
                        <p className="text-center text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5">
                          {blockedReason}
                        </p>
                      )}
                    </div>
                  );
                })()}
              {!canForceCompleteBy(profile) && (
                <p className="text-center text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5">
                  승인 없이 바로 완료: 팀장급 이상만 가능 (현재 직급{" "}
                  {profile.position ? `'${profile.position}'` : "미지정"})
                </p>
              )}
              {canRequestApproval && (
                <button
                  onClick={() => submitCompletion(true)}
                  disabled={completing || checklistItems.some((c) => !c.checked)}
                  className="w-full py-2 rounded-lg border border-slate-200 text-slate-400 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
                >
                  {completing ? "처리 중..." : "템플릿 안보내고 완료 처리"}
                </button>
              )}
              <button
                onClick={() => {
                  setCompleteModal(null);
                  setCompletePhotos([]);
                }}
                disabled={completing}
                className="w-full py-2 rounded-lg text-slate-400 text-sm hover:text-slate-600"
              >
                취소
              </button>
            </div>
          </div>
        </div>
      )}

      <BulkConfirmDialog
        open={bulkDeleteConfirmOpen}
        title="선택 항목 삭제"
        busy={deletingSelected}
        confirmText="삭제"
        confirmColor="red"
        items={installs
          .filter((i) => selected.has(i.id))
          .map((i) => ({ id: i.id, label: i.customer_name || i.id }))}
        onCancel={() => setBulkDeleteConfirmOpen(false)}
        onConfirm={confirmBulkDelete}
      />

      {historyOpenId &&
        (() => {
          const row = installs.find((i) => i.id === historyOpenId);
          if (!row) return null;
          return (
            <MemoHistoryPanel
              title={row.customer_name}
              memo={row.notes}
              createdAt={row.created_at}
              onAddMemo={(value) =>
                saveNotes(
                  row.id,
                  `${(row.notes ?? "").trim()}${(row.notes ?? "").trim() ? "\n" : ""}${value}`,
                )
              }
              onDeleteMemo={(newMemo) => saveNotes(row.id, newMemo, true)}
              onClose={() => setHistoryOpenId(null)}
              entityType="install"
              entityId={row.id}
              labelMap={STATUS_LABELS}
              franchiseApplicationId={row.franchise_application_id}
              franchiseStatusLabelMap={FRANCHISE_STATUS_LABEL as Record<string, string>}
            />
          );
        })()}

      {postHistoryOpenId &&
        (() => {
          const row = installs.find((install) => install.id === postHistoryOpenId);
          if (!row || !["completed", "delivery_sent"].includes(row.status)) return null;
          return (
            <InstallationPostHistoryPanel
              installationId={row.id}
              title={row.customer_name}
              onClose={() => setPostHistoryOpenId(null)}
            />
          );
        })()}
    </div>
  );
}

const INPUT =
  "w-full border border-slate-200 rounded-lg px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white";
