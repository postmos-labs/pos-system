"use client";

import { useState } from "react";
import { SURVEY_ITEMS, SURVEY_ITEM_KEYS, type SurveyItemKey } from "@/lib/survey";
import { formatPhone } from "@/lib/format";

export default function PublicSurveyClient({ initialItem }: { initialItem: SurveyItemKey | null }) {
  const [selected, setSelected] = useState<SurveyItemKey[]>(initialItem ? [initialItem] : []);
  const [phone, setPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  const digits = phone.replace(/\D/g, "");
  const phoneOk = /^01\d{8,9}$/.test(digits);

  if (done) {
    return (
      <div className="mx-auto min-h-screen max-w-md bg-white px-5 py-8">
        <p className="text-xs font-semibold text-slate-400">포스모스</p>
        <h1 className="mt-6 text-xl font-bold text-slate-900">응답이 접수되었습니다</h1>
        <ul className="mt-5 space-y-2">
          {selected.map((k) => (
            <li
              key={k}
              className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-800"
            >
              {SURVEY_ITEMS[k].title}
            </li>
          ))}
        </ul>
        <p className="mt-5 text-sm text-slate-600">감사합니다.</p>
      </div>
    );
  }

  function toggle(key: SurveyItemKey) {
    setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  async function submit() {
    if (!selected.length || !phoneOk || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch("/api/survey/public", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: digits, picks: selected }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) {
        setDone(true);
      } else {
        setError(json.error || "전송에 실패했습니다. 잠시 후 다시 시도해 주세요.");
      }
    } catch {
      setError("전송에 실패했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto min-h-screen max-w-md bg-white px-5 pt-8 pb-64">
      <p className="text-xs font-semibold text-slate-400">포스모스</p>
      <h1 className="mt-3 text-xl font-bold text-slate-900">
        오픈 전, 고정비 줄일 방법 확인하세요
      </h1>
      <p className="mt-3 text-sm text-slate-600">필요한 항목을 모두 골라 주세요.</p>

      <div className="mt-6 space-y-3">
        {SURVEY_ITEM_KEYS.map((key) => {
          const on = selected.includes(key);
          const item = SURVEY_ITEMS[key];
          return (
            <button
              key={key}
              type="button"
              onClick={() => toggle(key)}
              className={`flex w-full items-center gap-3 rounded-2xl border-2 px-4 py-4 text-left transition ${
                on ? "border-blue-500 bg-blue-50" : "border-slate-200 bg-white"
              }`}
            >
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 text-sm font-bold ${
                  on
                    ? "border-blue-500 bg-blue-500 text-white"
                    : "border-slate-300 text-transparent"
                }`}
              >
                ✓
              </span>
              <span className="min-w-0">
                <span className="mb-1 inline-block rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                  [{item.tag}]
                </span>
                <span className="block text-base font-bold text-slate-900">{item.title}</span>
              </span>
            </button>
          );
        })}
      </div>

      <label className="mt-6 block">
        <span className="text-sm font-bold text-slate-900">연락받으실 휴대폰 번호</span>
        <input
          type="tel"
          inputMode="numeric"
          autoComplete="tel"
          placeholder="010-0000-0000"
          value={phone}
          onChange={(e) => setPhone(formatPhone(e.target.value))}
          className="mt-2 w-full rounded-xl border-2 border-slate-200 px-4 py-3 text-base text-slate-900 outline-none focus:border-blue-500"
        />
      </label>

      <div className="fixed inset-x-0 bottom-0 border-t border-slate-200 bg-white px-5 py-4">
        <div className="mx-auto max-w-md">
          {error && <p className="mb-2 text-sm font-semibold text-red-600">{error}</p>}
          <button
            type="button"
            onClick={submit}
            disabled={selected.length === 0 || !phoneOk || submitting}
            className="w-full rounded-xl bg-blue-600 py-3.5 text-base font-bold text-white disabled:bg-slate-300"
          >
            {submitting ? "보내는 중..." : `선택한 항목 보내기 (${selected.length})`}
          </button>
          <p className="mt-3 text-xs text-slate-500">
            ※ 선택은 자유이며, 가입·결제로 이어지지 않고 가맹 진행에도 영향이 없습니다.
          </p>
        </div>
      </div>
    </div>
  );
}
