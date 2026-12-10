"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Inbox,
  Paperclip,
  Pencil,
  RefreshCw,
  Search,
  Send,
  Star,
  Trash2,
  FileEdit,
  X,
} from "lucide-react";
import {
  deleteForeverAction,
  getAttachmentUrlAction,
  getMailDetailAction,
  moveToTrashAction,
  restoreAction,
  saveDraftAction,
  sendMailAction,
  setReadAction,
  setStarAction,
} from "./actions";
import {
  MAIL_FOLDERS,
  MAX_SEND_ATTACHMENT_BYTES,
  type MailAccount,
  type MailDetail,
  type MailFolder,
  type MailListItem,
} from "./mail";

type FolderKey = MailFolder | "star";

interface ComposeState {
  draftId: string | null;
  replyToId: string | null;
  to: string;
  cc: string;
  subject: string;
  body: string;
}

const TZ = "Asia/Seoul";

function dayKey(d: Date) {
  return d.toLocaleDateString("ko-KR", { timeZone: TZ });
}

function formatListTime(iso: string) {
  const d = new Date(iso);
  if (dayKey(d) === dayKey(new Date())) {
    return d.toLocaleTimeString("ko-KR", {
      timeZone: TZ,
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
  }
  return d.toLocaleDateString("ko-KR", { timeZone: TZ, month: "long", day: "numeric" });
}

function formatFull(iso: string) {
  return new Date(iso).toLocaleString("ko-KR", {
    timeZone: TZ,
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function formatSize(n: number | null) {
  if (n == null) return "";
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(n / 1024))}KB`;
}

function senderLabel(m: MailListItem) {
  if (m.direction === "out") {
    const to = m.to_addresses.join(", ");
    return `받는 사람: ${to || "(없음)"}`;
  }
  return m.from_name || m.from_address;
}

function preview(m: MailListItem) {
  return (m.text_body ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
}

export default function MailClient({
  account,
  messages,
  myName,
}: {
  account: MailAccount;
  messages: MailListItem[];
  myName: string;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();

  const [folder, setFolder] = useState<FolderKey>("inbox");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MailDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [compose, setCompose] = useState<ComposeState | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // 낙관적 변경(읽음·별표). 서버에서 새 목록이 오면 비운다.
  const [overrides, setOverrides] = useState<
    Record<string, Partial<Pick<MailListItem, "is_read" | "is_starred">>>
  >({});
  const [prevMessages, setPrevMessages] = useState(messages);
  if (prevMessages !== messages) {
    setPrevMessages(messages);
    setOverrides({});
  }

  const items = useMemo(
    () => messages.map((m) => (overrides[m.id] ? { ...m, ...overrides[m.id] } : m)),
    [messages, overrides],
  );

  // 60초마다, 탭이 보일 때만 새로고침
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 60_000);
    return () => clearInterval(t);
  }, [router]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  const counts = useMemo(() => {
    const unreadInbox = items.filter((m) => m.folder === "inbox" && !m.is_read).length;
    const drafts = items.filter((m) => m.folder === "draft").length;
    return { unreadInbox, drafts };
  }, [items]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((m) => {
      if (folder === "star") {
        if (!(m.is_starred && m.folder !== "trash")) return false;
      } else if (m.folder !== folder) return false;
      if (!q) return true;
      return (
        m.from_address.toLowerCase().includes(q) ||
        (m.from_name ?? "").toLowerCase().includes(q) ||
        m.to_addresses.some((a) => a.toLowerCase().includes(q)) ||
        m.subject.toLowerCase().includes(q) ||
        (m.text_body ?? "").toLowerCase().includes(q)
      );
    });
  }, [items, folder, query]);

  const selected = selectedId ? (items.find((m) => m.id === selectedId) ?? null) : null;

  function patchLocal(id: string, patch: Partial<Pick<MailListItem, "is_read" | "is_starred">>) {
    setOverrides((o) => ({ ...o, [id]: { ...o[id], ...patch } }));
  }

  function refresh() {
    startTransition(() => router.refresh());
  }

  async function runAction(fn: () => Promise<{ ok: boolean; error?: string }>) {
    setActionError(null);
    const res = await fn();
    if (!res.ok) {
      setActionError(res.error ?? "처리하지 못했습니다.");
      return false;
    }
    refresh();
    return true;
  }

  function openMessage(m: MailListItem) {
    if (m.folder === "draft") {
      openDraft(m);
      return;
    }
    setSelectedId(m.id);
    setDetail(null);
    setDetailError(null);
    setActionError(null);
    if (!m.is_read) {
      patchLocal(m.id, { is_read: true });
      void runAction(() => setReadAction([m.id], true));
    }
    void getMailDetailAction(m.id).then((res) => {
      if (res.ok && res.data) setDetail(res.data);
      else if (!res.ok) setDetailError(res.error);
    });
  }

  function openDraft(m: MailListItem) {
    setCompose({
      draftId: m.id,
      replyToId: null,
      to: m.to_addresses.join(", "),
      cc: m.cc_addresses.join(", "),
      subject: m.subject,
      body: m.text_body ?? "",
    });
  }

  function toggleStar(m: MailListItem) {
    const next = !m.is_starred;
    patchLocal(m.id, { is_starred: next });
    void runAction(() => setStarAction(m.id, next));
  }

  function changeFolder(key: FolderKey) {
    setFolder(key);
    setSelectedId(null);
    setDetail(null);
  }

  function quoteOf(m: MailListItem) {
    return `\n\n----- ${formatFull(m.mail_at)}, ${m.from_name || m.from_address} 님이 쓴 메일 -----\n${m.text_body ?? ""}`;
  }

  function startReply(m: MailListItem, all: boolean) {
    const own = account.address.toLowerCase();
    const to = m.direction === "in" ? [m.from_address] : m.to_addresses;
    let cc: string[] = [];
    if (all) {
      cc = [...(m.direction === "in" ? m.to_addresses : []), ...m.cc_addresses]
        .map((a) => a.toLowerCase())
        .filter((a) => a !== own && !to.map((t) => t.toLowerCase()).includes(a));
      cc = [...new Set(cc)];
    }
    setCompose({
      draftId: null,
      replyToId: m.id,
      to: to.join(", "),
      cc: cc.join(", "),
      subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`,
      body: quoteOf(m),
    });
  }

  function startForward(m: MailListItem) {
    setCompose({
      draftId: null,
      replyToId: null,
      to: "",
      cc: "",
      subject: /^fwd:/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`,
      body: quoteOf(m),
    });
  }

  async function downloadAttachment(id: string) {
    setActionError(null);
    const res = await getAttachmentUrlAction(id);
    if (!res.ok || !res.data) {
      setActionError(res.ok ? "내려받을 수 없는 첨부입니다." : res.error);
      return;
    }
    window.location.assign(res.data.url);
  }

  const folderCount = (key: FolderKey) => {
    if (key === "inbox" && counts.unreadInbox > 0) return counts.unreadInbox;
    if (key === "draft" && counts.drafts > 0) return counts.drafts;
    return 0;
  };

  return (
    <div className="relative flex flex-1 min-h-0 rounded-lg border border-slate-200 bg-white overflow-hidden">
      {/* 폴더 */}
      <aside className="hidden md:flex w-48 shrink-0 flex-col gap-1 border-r border-slate-200 p-3">
        <button
          type="button"
          onClick={() =>
            setCompose({ draftId: null, replyToId: null, to: "", cc: "", subject: "", body: "" })
          }
          className="mb-2 flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-sm text-white hover:bg-slate-700"
        >
          <Pencil size={14} /> 메일 쓰기
        </button>
        {MAIL_FOLDERS.map((f) => {
          const n = folderCount(f.key);
          return (
            <button
              key={f.key}
              type="button"
              onClick={() => changeFolder(f.key)}
              className={`flex items-center justify-between rounded-lg px-3 py-1.5 text-sm ${
                folder === f.key
                  ? "bg-slate-100 font-semibold text-slate-900"
                  : "text-slate-600 hover:bg-slate-50"
              }`}
            >
              <span>{f.label}</span>
              {n > 0 && (
                <span className="rounded-full bg-emerald-600 px-1.5 text-xs text-white">{n}</span>
              )}
            </button>
          );
        })}
      </aside>

      {/* 목록 */}
      <section
        className={`${selectedId ? "hidden md:flex" : "flex"} w-full md:w-96 shrink-0 flex-col border-r border-slate-200 min-h-0`}
      >
        <div className="flex flex-col gap-2 border-b border-slate-200 p-3">
          <div className="flex items-center gap-2 md:hidden">
            <button
              type="button"
              onClick={() =>
                setCompose({
                  draftId: null,
                  replyToId: null,
                  to: "",
                  cc: "",
                  subject: "",
                  body: "",
                })
              }
              className="flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-sm text-white"
            >
              <Pencil size={14} /> 쓰기
            </button>
            <select
              value={folder}
              onChange={(e) => changeFolder(e.target.value as FolderKey)}
              className="flex-1 rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
            >
              {MAIL_FOLDERS.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search size={14} className="absolute left-2.5 top-2.5 text-slate-400" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="보낸 사람·제목·내용 검색"
                className="w-full rounded-lg border border-slate-200 py-1.5 pl-8 pr-2 text-sm focus:border-slate-400 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={refresh}
              title="새로고침"
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50"
            >
              <RefreshCw size={14} />
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-auto">
          {visible.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-16 text-sm text-slate-400">
              <Inbox size={24} />
              {query.trim() ? "검색 결과가 없습니다." : "메일이 없습니다."}
            </div>
          ) : (
            visible.map((m) => (
              <div
                key={m.id}
                role="button"
                tabIndex={0}
                onClick={() => openMessage(m)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") openMessage(m);
                }}
                className={`flex cursor-pointer gap-2 border-b border-slate-100 px-3 py-2.5 hover:bg-slate-50 ${
                  selectedId === m.id ? "bg-slate-100" : ""
                }`}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleStar(m);
                  }}
                  title="별표"
                  className="mt-0.5 shrink-0"
                >
                  <Star
                    size={15}
                    className={m.is_starred ? "fill-amber-400 text-amber-400" : "text-slate-300"}
                  />
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`flex min-w-0 items-center gap-1.5 text-sm ${
                        m.is_read ? "text-slate-600" : "font-bold text-slate-900"
                      }`}
                    >
                      {!m.is_read && (
                        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                      )}
                      <span className="truncate">{senderLabel(m)}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1 text-xs text-slate-400">
                      {m.has_attachments && <Paperclip size={12} />}
                      {formatListTime(m.mail_at)}
                    </span>
                  </div>
                  <div
                    className={`truncate text-sm ${
                      m.is_read ? "text-slate-600" : "font-semibold text-slate-900"
                    }`}
                  >
                    {m.subject || "(제목 없음)"}
                  </div>
                  <div className="truncate text-xs text-slate-400">{preview(m)}</div>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* 읽기 */}
      <section
        className={`${selectedId ? "flex" : "hidden md:flex"} min-w-0 flex-1 flex-col min-h-0`}
      >
        {!selected ? (
          <div className="flex flex-1 items-center justify-center text-sm text-slate-400">
            메일을 고르세요.
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3">
              <button
                type="button"
                onClick={() => {
                  setSelectedId(null);
                  setDetail(null);
                }}
                className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-sm text-slate-600 hover:bg-slate-50 md:hidden"
              >
                <ArrowLeft size={14} /> 목록
              </button>
              {selected.folder !== "trash" && (
                <>
                  <ToolButton onClick={() => startReply(selected, false)}>답장</ToolButton>
                  <ToolButton onClick={() => startReply(selected, true)}>전체답장</ToolButton>
                  <ToolButton onClick={() => startForward(selected)}>전달</ToolButton>
                  <ToolButton
                    onClick={() => {
                      patchLocal(selected.id, { is_read: false });
                      void runAction(() => setReadAction([selected.id], false));
                      setSelectedId(null);
                      setDetail(null);
                    }}
                  >
                    안 읽음 표시
                  </ToolButton>
                  <ToolButton
                    danger
                    onClick={async () => {
                      const ok = await runAction(() => moveToTrashAction(selected.id));
                      if (ok) {
                        setSelectedId(null);
                        setDetail(null);
                      }
                    }}
                  >
                    <Trash2 size={13} /> 삭제
                  </ToolButton>
                </>
              )}
              {selected.folder === "trash" && (
                <>
                  <ToolButton
                    onClick={async () => {
                      const ok = await runAction(() => restoreAction(selected.id));
                      if (ok) {
                        setSelectedId(null);
                        setDetail(null);
                      }
                    }}
                  >
                    복원
                  </ToolButton>
                  <ToolButton
                    danger
                    onClick={async () => {
                      if (!window.confirm("영구 삭제하면 되돌릴 수 없습니다. 삭제할까요?")) return;
                      const ok = await runAction(() => deleteForeverAction(selected.id));
                      if (ok) {
                        setSelectedId(null);
                        setDetail(null);
                      }
                    }}
                  >
                    영구 삭제
                  </ToolButton>
                </>
              )}
            </div>
            {actionError && <div className="px-4 pt-2 text-sm text-red-500">{actionError}</div>}
            <div className="flex-1 overflow-auto p-4">
              <h2 className="text-lg font-bold text-slate-900">
                {selected.subject || "(제목 없음)"}
              </h2>
              <div className="mt-2 space-y-0.5 text-sm text-slate-600">
                <div>
                  <span className="text-slate-400">보낸 사람 </span>
                  {selected.from_name
                    ? `${selected.from_name} <${selected.from_address}>`
                    : selected.from_address}
                </div>
                <div>
                  <span className="text-slate-400">받는 사람 </span>
                  {selected.to_addresses.join(", ") || "(없음)"}
                </div>
                {selected.cc_addresses.length > 0 && (
                  <div>
                    <span className="text-slate-400">참조 </span>
                    {selected.cc_addresses.join(", ")}
                  </div>
                )}
                <div className="text-xs text-slate-400">{formatFull(selected.mail_at)}</div>
              </div>

              {detail?.id === selected.id && detail.attachments.length > 0 && (
                <ul className="mt-3 flex flex-wrap gap-2">
                  {detail.attachments.map((a) => (
                    <li key={a.id}>
                      {a.downloadable ? (
                        <button
                          type="button"
                          onClick={() => downloadAttachment(a.id)}
                          className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
                        >
                          <Paperclip size={12} /> {a.filename}
                          {a.size != null && (
                            <span className="text-slate-400">{formatSize(a.size)}</span>
                          )}
                        </button>
                      ) : (
                        <span className="flex items-center gap-1.5 rounded-lg border border-dashed border-slate-200 px-2.5 py-1 text-xs text-slate-400">
                          <Paperclip size={12} /> {a.filename}
                          {a.size != null && <span>{formatSize(a.size)}</span>}
                          <span>(용량이 커서 보관하지 않음)</span>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              <div className="mt-4 border-t border-slate-100 pt-4">
                {detailError ? (
                  <div className="text-sm text-red-500">{detailError}</div>
                ) : detail?.id !== selected.id ? (
                  <div className="text-sm text-slate-400">불러오는 중...</div>
                ) : detail.html_body ? (
                  <iframe
                    sandbox=""
                    srcDoc={detail.html_body}
                    title="메일 본문"
                    className="h-[60vh] w-full rounded-lg border border-slate-200 bg-white"
                  />
                ) : (
                  <div className="whitespace-pre-wrap text-sm text-slate-800">
                    {selected.text_body ?? ""}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </section>

      {toast && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-lg bg-slate-900 px-4 py-2 text-sm text-white shadow-lg">
          {toast}
        </div>
      )}

      {compose && (
        <ComposeModal
          key={compose.draftId ?? compose.replyToId ?? "new"}
          account={account}
          myName={myName}
          initial={compose}
          onClose={() => setCompose(null)}
          onDone={(msg) => {
            setCompose(null);
            setToast(msg);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function ToolButton({
  children,
  onClick,
  danger,
}: {
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-sm ${
        danger
          ? "border-red-200 text-red-600 hover:bg-red-50"
          : "border-slate-200 text-slate-600 hover:bg-slate-50"
      }`}
    >
      {children}
    </button>
  );
}

function ComposeModal({
  account,
  initial,
  onClose,
  onDone,
}: {
  account: MailAccount;
  myName: string;
  initial: ComposeState;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [to, setTo] = useState(initial.to);
  const [cc, setCc] = useState(initial.cc);
  const [subject, setSubject] = useState(initial.subject);
  const [body, setBody] = useState(initial.body);
  const [files, setFiles] = useState<File[]>([]);
  const [draftId, setDraftId] = useState(initial.draftId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const total = files.reduce((s, f) => s + f.size, 0);
  const tooBig = total > MAX_SEND_ATTACHMENT_BYTES;

  async function saveDraft() {
    setPending(true);
    setError(null);
    const res = await saveDraftAction({ id: draftId, to, cc, subject, body });
    setPending(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (res.data) setDraftId(res.data.id);
    onDone("임시저장했습니다");
  }

  async function send() {
    if (tooBig) {
      setError("첨부파일은 합계 3.5MB까지 보낼 수 있습니다.");
      return;
    }
    setPending(true);
    setError(null);
    const form = new FormData();
    form.set("to", to);
    form.set("cc", cc);
    form.set("subject", subject);
    form.set("body", body);
    if (draftId) form.set("draftId", draftId);
    if (initial.replyToId) form.set("replyToId", initial.replyToId);
    for (const f of files) form.append("files", f);
    const res = await sendMailAction(form);
    setPending(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onDone("보냈습니다");
  }

  const inputCls =
    "w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm focus:border-slate-400 focus:outline-none";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 p-4 md:items-center">
      <div className="flex max-h-full w-full max-w-2xl flex-col rounded-lg bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <h3 className="text-sm font-bold text-slate-900">메일 쓰기</h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700">
            <X size={16} />
          </button>
        </div>
        <div className="flex flex-col gap-2 overflow-auto p-4">
          <div className="text-sm text-slate-500">
            보내는 사람{" "}
            <span className="text-slate-800">
              {account.display_name} &lt;{account.address}&gt;
            </span>
          </div>
          <input
            className={inputCls}
            placeholder="받는 사람 (쉼표로 구분)"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
          <input
            className={inputCls}
            placeholder="참조"
            value={cc}
            onChange={(e) => setCc(e.target.value)}
          />
          <input
            className={inputCls}
            placeholder="제목"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          />
          <textarea
            className={`${inputCls} h-64 resize-y`}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <div>
            <input
              ref={fileRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                setFiles((prev) => [...prev, ...picked]);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-sm text-slate-600 hover:bg-slate-50"
            >
              <Paperclip size={13} /> 파일 첨부
            </button>
            {files.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs text-slate-600">
                {files.map((f, i) => (
                  <li key={`${f.name}-${i}`} className="flex items-center gap-2">
                    <span className="truncate">{f.name}</span>
                    <span className="text-slate-400">{formatSize(f.size)}</span>
                    <button
                      type="button"
                      onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
                      className="text-slate-400 hover:text-red-500"
                    >
                      <X size={12} />
                    </button>
                  </li>
                ))}
                <li className={tooBig ? "text-red-500" : "text-slate-400"}>
                  합계 {formatSize(total)} / 최대 3.5MB
                  {tooBig && " - 첨부 용량이 너무 큽니다"}
                </li>
              </ul>
            )}
          </div>
          {error && <div className="text-sm text-red-500">{error}</div>}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3">
          <button
            type="button"
            disabled={pending}
            onClick={saveDraft}
            className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            <FileEdit size={14} /> 임시저장
          </button>
          <button
            type="button"
            disabled={pending || tooBig}
            onClick={send}
            className="flex items-center gap-1 rounded-lg bg-slate-900 px-4 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50"
          >
            <Send size={14} /> {pending ? "처리 중..." : "보내기"}
          </button>
        </div>
      </div>
    </div>
  );
}
