"use client";

import { useState } from "react";
import { History, Pin, X } from "lucide-react";
import { formatKst } from "@/lib/date";
import { memoDedupeKey, parseMemoEntries } from "@/components/ui/MemoHistoryPanel";
import {
  INSTALLATION_DELIVERY_TYPE_LABEL,
  isInstallationDeliveryType,
} from "@/lib/installationDeliveryType";
import { getMerchantLinkedHistory, type LinkedHistorySource } from "./actions";

type Source = "franchise" | "install";
type Tab = "all" | Source;

interface Entry {
  key: string;
  source: Source;
  sourceLabel: string;
  at: string;
  user: string;
  text: string;
  pinned: boolean;
}

const TABS: { key: Tab; label: string }[] = [
  { key: "all", label: "전체" },
  { key: "franchise", label: "가맹접수" },
  { key: "install", label: "기술지원" },
];

function installLabel(row: LinkedHistorySource["installs"][number]) {
  const type =
    row.delivery_type && isInstallationDeliveryType(row.delivery_type)
      ? INSTALLATION_DELIVERY_TYPE_LABEL[row.delivery_type]
      : "설치";
  return `기술지원 · ${type} ${formatKst(row.created_at, { year: "2-digit", month: "2-digit", day: "2-digit" })}`;
}

function buildEntries(src: LinkedHistorySource): Entry[] {
  const out: Entry[] = [];
  if (src.franchise) {
    parseMemoEntries(src.franchise.memo, src.franchise.created_at).forEach((e, i) =>
      out.push({
        key: `f-${i}`,
        source: "franchise",
        sourceLabel: "가맹접수",
        at: e.at,
        user: e.user,
        text: e.text,
        pinned: e.pinned,
      }),
    );
  }
  src.installs.forEach((row) => {
    const label = installLabel(row);
    parseMemoEntries(row.notes, row.created_at).forEach((e, i) =>
      out.push({
        key: `i-${row.id}-${i}`,
        source: "install",
        sourceLabel: label,
        at: e.at,
        user: e.user,
        text: e.text,
        pinned: e.pinned,
      }),
    );
  });
  return out.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

// 전체 탭에서는 이관·연결 때 양쪽에 복사된 같은 메모를 한 번만 보여준다(가맹접수 쪽을 남김).
function dedupe(entries: Entry[]) {
  const seen = new Set<string>();
  const ordered = [...entries].sort((a, b) =>
    a.source === b.source ? 0 : a.source === "franchise" ? -1 : 1,
  );
  const keep = new Set<string>();
  for (const e of ordered) {
    const k = memoDedupeKey(e.text);
    if (seen.has(k)) continue;
    seen.add(k);
    keep.add(e.key);
  }
  return entries.filter((e) => keep.has(e.key));
}

export default function LinkedHistoryButton({
  franchiseApplicationId,
}: {
  franchiseApplicationId?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [tab, setTab] = useState<Tab>("all");

  async function openPanel() {
    if (!franchiseApplicationId) return;
    setOpen(true);
    setTab("all");
    setLoading(true);
    setError(null);
    const res = await getMerchantLinkedHistory(franchiseApplicationId);
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      setEntries([]);
      return;
    }
    setEntries(buildEntries(res.data));
  }

  const visible = tab === "all" ? dedupe(entries) : entries.filter((entry) => entry.source === tab);
  const count = (key: Tab) =>
    key === "all" ? dedupe(entries).length : entries.filter((e) => e.source === key).length;

  return (
    <>
      <button
        type="button"
        onClick={openPanel}
        disabled={!franchiseApplicationId}
        title={franchiseApplicationId ? undefined : "연결된 가맹접수 건이 없습니다"}
        className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:border-slate-100 disabled:bg-slate-50 disabled:text-slate-300"
      >
        <History size={15} />
        가맹접수·기술지원 히스토리
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          onClick={() => setOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="가맹접수·기술지원 히스토리"
            className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <h3 className="text-base font-bold text-slate-900">가맹접수·기술지원 히스토리</h3>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="닫기"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X size={18} />
              </button>
            </div>
            <div className="flex gap-1 border-b border-slate-100 px-5">
              {TABS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setTab(t.key)}
                  className={`border-b-2 px-2.5 py-2 text-xs font-semibold ${
                    tab === t.key
                      ? "border-blue-600 text-blue-600"
                      : "border-transparent text-slate-400 hover:text-slate-700"
                  }`}
                >
                  {t.label} {!loading && <span className="font-normal">{count(t.key)}</span>}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {loading ? (
                <p className="py-10 text-center text-sm text-slate-400">불러오는 중...</p>
              ) : error ? (
                <p className="py-10 text-center text-sm text-red-500">{error}</p>
              ) : visible.length === 0 ? (
                <p className="py-10 text-center text-sm text-slate-400">
                  등록된 히스토리가 없습니다.
                </p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {visible.map((e) => (
                    <li key={e.key} className="py-3">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
                        <time dateTime={e.at}>{formatKst(e.at)}</time>
                        <span className="font-semibold text-blue-600">{e.user || "-"}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 font-semibold ${
                            e.source === "franchise"
                              ? "bg-violet-50 text-violet-600"
                              : "bg-teal-50 text-teal-700"
                          }`}
                        >
                          {e.sourceLabel}
                        </span>
                        {e.pinned && <Pin size={12} className="text-amber-500" aria-label="고정" />}
                      </div>
                      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-800">
                        {e.text}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <p className="border-t border-slate-100 px-5 py-2.5 text-xs text-slate-400">
              보기 전용입니다. 수정·추가는 가맹접수 또는 설치관리 화면에서 합니다.
            </p>
          </div>
        </div>
      )}
    </>
  );
}
