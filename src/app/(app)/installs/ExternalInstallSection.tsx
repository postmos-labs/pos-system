"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { kstToday } from "@/lib/date";
import { installMethodOf } from "@/lib/installMethod";
import { useToast } from "@/components/ui/Toast";
import { AppSelect } from "@/components/ui/AppSelect";
import { saveExternalInstall } from "./actions";
import type { Installation } from "./InstallsClient";

interface Props {
  installation: Installation;
  canEdit: boolean;
  onPatched: (patch: Partial<Installation>) => void;
}

interface TechOption {
  id: string;
  name: string;
  phone: string | null;
  available: boolean;
}

// 설치건 상세 — 외부기사 설치 건에 설치한 기사·설치일·금액·설치내용을 수기로 남긴다 (supabase/164).
export default function ExternalInstallSection({ installation, canEdit, onPatched }: Props) {
  const toast = useToast();
  const isExternal = installMethodOf(installation) === "external";
  const [techs, setTechs] = useState<TechOption[] | null>(null);
  const [techId, setTechId] = useState(installation.external_tech_id ?? "");
  const [date, setDate] = useState(installation.external_install_date ?? kstToday());
  const [fee, setFee] = useState(
    installation.external_fee != null ? String(installation.external_fee) : "",
  );
  const [note, setNote] = useState(installation.external_work_note ?? "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isExternal) return;
    let alive = true;
    createClient()
      .from("external_techs")
      .select("id,name,phone,available")
      .then(({ data }) => {
        if (!alive) return;
        const list = ((data ?? []) as TechOption[]).slice();
        list.sort((a, b) =>
          a.available === b.available ? a.name.localeCompare(b.name, "ko") : a.available ? -1 : 1,
        );
        setTechs(list);
      });
    return () => {
      alive = false;
    };
  }, [isExternal]);

  if (!isExternal) return null;

  const feeDisplay = fee ? Number(fee).toLocaleString() : "";

  async function handleSave() {
    setSaving(true);
    const result = await saveExternalInstall({
      installationId: installation.id,
      externalTechId: techId,
      installDate: date,
      fee: fee === "" ? null : Number(fee),
      workNote: note,
    });
    setSaving(false);
    if (result.error || !result.patch) {
      toast.error(result.error ?? "저장하지 못했습니다.");
      return;
    }
    onPatched(result.patch);
    toast.success("외부기사 설치 정보를 저장했습니다.");
  }

  const inputClass =
    "w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500";

  return (
    <div className="border-border space-y-2 border-t pt-4">
      <p className="text-sm font-semibold text-slate-700">외부기사 설치</p>
      {!canEdit ? (
        <div className="space-y-1 text-sm text-slate-700">
          <div>기사: {installation.external_tech_name || "-"}</div>
          <div>설치일: {installation.external_install_date || "-"}</div>
          <div>
            금액:{" "}
            {installation.external_fee != null
              ? `${installation.external_fee.toLocaleString()}원`
              : "-"}
          </div>
          <div className="whitespace-pre-wrap">
            설치내용: {installation.external_work_note || "-"}
          </div>
        </div>
      ) : techs && techs.length === 0 ? (
        <p className="text-sm text-slate-500">
          외부 기사 관리에서 기사를 먼저 등록하세요.{" "}
          <Link href="/external-techs" className="text-blue-600 hover:underline">
            외부 기사 관리
          </Link>
        </p>
      ) : (
        <div className="space-y-2">
          <AppSelect
            value={techId}
            onValueChange={setTechId}
            aria-label="외부기사"
            placeholder="기사 선택"
            options={[
              { value: "", label: "기사 선택" },
              ...(techs ?? []).map((t) => ({
                value: t.id,
                label: `${t.name}${t.phone ? ` (${t.phone})` : ""}${t.available ? "" : " (비활동)"}`,
              })),
            ]}
          />
          <div className="flex gap-2">
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              aria-label="설치일"
              className={inputClass}
            />
            <input
              inputMode="numeric"
              value={feeDisplay}
              onChange={(e) => setFee(e.target.value.replace(/\D/g, ""))}
              placeholder="금액(원)"
              aria-label="금액"
              className={inputClass}
            />
          </div>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            maxLength={1000}
            placeholder="설치내용"
            aria-label="설치내용"
            className={inputClass}
          />
          <button
            type="button"
            disabled={saving || !techId || !date}
            onClick={handleSave}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {saving ? "저장 중..." : "저장"}
          </button>
        </div>
      )}
    </div>
  );
}
