"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  createMailAccountAction,
  deleteMailAccountAction,
  updateMailAccountAction,
} from "./actions";
import { LOCAL_PART_RE, MAIL_DOMAIN, type MailAccount } from "./mail";

export interface MailProfile {
  id: string;
  name: string;
  team: string | null;
}

const LOCAL_ERROR = "아이디는 영문 소문자·숫자로 시작하고 영문 소문자·숫자·.·_·- 2~31자입니다.";

export default function MailAccountsAdmin({
  accounts,
  profiles,
}: {
  accounts: MailAccount[];
  profiles: MailProfile[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);

  const [profileId, setProfileId] = useState("");
  const [localPart, setLocalPart] = useState("");
  const [displayName, setDisplayName] = useState("");

  const profileName = (id: string | null) =>
    id ? (profiles.find((p) => p.id === id)?.name ?? "알 수 없음") : "없음";

  function run(fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) {
    setError(null);
    startTransition(async () => {
      const res = await fn();
      if (!res.ok) {
        setError(res.error ?? "처리하지 못했습니다.");
        return;
      }
      after?.();
      router.refresh();
    });
  }

  function onCreate(e: React.FormEvent) {
    e.preventDefault();
    const local = localPart.trim().toLowerCase();
    if (!LOCAL_PART_RE.test(local)) {
      setError(LOCAL_ERROR);
      return;
    }
    if (!displayName.trim()) {
      setError("보내는 사람 이름을 입력해 주세요.");
      return;
    }
    run(
      () =>
        createMailAccountAction({
          profileId: profileId || null,
          localPart: local,
          displayName: displayName.trim(),
        }),
      () => {
        setProfileId("");
        setLocalPart("");
        setDisplayName("");
      },
    );
  }

  // 다른 주소에 이미 연결된 직원은 고를 수 없게 한다(본인 행의 직원은 허용)
  function linkedElsewhere(pid: string, accountId?: string) {
    return accounts.some((a) => a.profile_id === pid && a.id !== accountId);
  }

  const inputCls =
    "rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm text-slate-800 focus:outline-none focus:border-slate-400";

  return (
    <div className="flex flex-col gap-4 min-h-0 overflow-auto">
      <form
        onSubmit={onCreate}
        className="rounded-lg border border-slate-200 bg-white p-4 flex flex-wrap items-end gap-3"
      >
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          직원
          <select
            className={inputCls}
            value={profileId}
            onChange={(e) => {
              setProfileId(e.target.value);
              const p = profiles.find((x) => x.id === e.target.value);
              if (p) setDisplayName(p.name);
            }}
          >
            <option value="">연결 안 함</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id} disabled={linkedElsewhere(p.id)}>
                {p.name}
                {p.team ? ` (${p.team})` : ""}
                {linkedElsewhere(p.id) ? " - 주소 있음" : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          아이디
          <span className="flex items-center gap-1">
            <input
              className={`${inputCls} w-36`}
              value={localPart}
              onChange={(e) => setLocalPart(e.target.value.toLowerCase())}
              placeholder="hong"
            />
            <span className="text-sm text-slate-500">@{MAIL_DOMAIN}</span>
          </span>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          보내는 사람 이름
          <input
            className={`${inputCls} w-40`}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </label>
        <button
          type="submit"
          disabled={pending}
          className="rounded-lg bg-slate-900 px-4 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50"
        >
          주소 만들기
        </button>
      </form>

      {error && <div className="text-sm text-red-500">{error}</div>}

      <div className="rounded-lg border border-slate-200 bg-white overflow-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="px-3 py-2 font-medium">주소</th>
              <th className="px-3 py-2 font-medium">이름</th>
              <th className="px-3 py-2 font-medium">연결된 직원</th>
              <th className="px-3 py-2 font-medium">상태</th>
              <th className="px-3 py-2 font-medium" />
            </tr>
          </thead>
          <tbody>
            {accounts.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center text-slate-400">
                  만든 메일 주소가 없습니다.
                </td>
              </tr>
            )}
            {accounts.map((a) => (
              <tr key={a.id} className="border-t border-slate-100">
                <td className="px-3 py-2 text-slate-800">{a.address}</td>
                <td className="px-3 py-2">
                  {editing?.id === a.id ? (
                    <span className="flex items-center gap-1">
                      <input
                        className={`${inputCls} w-36`}
                        value={editing.name}
                        onChange={(e) => setEditing({ id: a.id, name: e.target.value })}
                      />
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() =>
                          run(
                            () => updateMailAccountAction(a.id, { displayName: editing.name }),
                            () => setEditing(null),
                          )
                        }
                        className="rounded-lg border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
                      >
                        저장
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditing(null)}
                        className="rounded-lg border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50"
                      >
                        취소
                      </button>
                    </span>
                  ) : (
                    <span className="flex items-center gap-2">
                      <span className="text-slate-700">{a.display_name}</span>
                      <button
                        type="button"
                        onClick={() => setEditing({ id: a.id, name: a.display_name })}
                        className="text-xs text-slate-400 hover:text-slate-700"
                      >
                        수정
                      </button>
                    </span>
                  )}
                </td>
                <td className="px-3 py-2">
                  <select
                    className={inputCls}
                    value={a.profile_id ?? ""}
                    disabled={pending}
                    onChange={(e) =>
                      run(() =>
                        updateMailAccountAction(a.id, { profileId: e.target.value || null }),
                      )
                    }
                    title={profileName(a.profile_id)}
                  >
                    <option value="">없음</option>
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id} disabled={linkedElsewhere(p.id, a.id)}>
                        {p.name}
                        {linkedElsewhere(p.id, a.id) ? " - 주소 있음" : ""}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-3 py-2">
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => run(() => updateMailAccountAction(a.id, { active: !a.active }))}
                    className={`rounded-full px-2.5 py-0.5 text-xs border disabled:opacity-50 ${
                      a.active
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : "bg-slate-100 text-slate-500 border-slate-200"
                    }`}
                    title="누르면 사용/중지가 바뀝니다"
                  >
                    {a.active ? "사용" : "중지"}
                  </button>
                </td>
                <td className="px-3 py-2 text-right">
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => {
                      if (
                        !window.confirm(
                          `${a.address} 주소를 삭제할까요?\n\n이 주소의 받은·보낸 메일과 첨부파일도 모두 영구 삭제되며 되돌릴 수 없습니다.\n메일만 잠시 막으려면 삭제 대신 '중지'를 누르세요.`,
                        )
                      )
                        return;
                      run(() => deleteMailAccountAction(a.id));
                    }}
                    className="rounded-md border border-red-200 px-2 py-0.5 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
                  >
                    삭제
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
