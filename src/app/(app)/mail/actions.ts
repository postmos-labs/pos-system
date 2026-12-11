"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { isMailConfigured, sendMail as resendSend } from "@/lib/mail/resend";
import {
  EMAIL_RE,
  isMailSchemaMissing,
  LOCAL_PART_RE,
  MAIL_DOMAIN,
  MAX_RECIPIENTS,
  MAX_SEND_ATTACHMENT_BYTES,
  splitAddresses,
  type MailAccount,
  type MailDetail,
} from "./mail";

type Result<T = undefined> = { ok: true; data?: T } | { ok: false; error: string };

const MISSING = "사내 메일 마이그레이션(supabase/167)이 아직 적용되지 않았습니다.";

async function getCaller() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase
    .from("profiles")
    .select("id, name, role")
    .eq("id", user.id)
    .single();
  return profile as { id: string; name: string; role: string } | null;
}

// 로그인한 직원의 사서함. 쓰기는 모두 admin 클라이언트로 하되, 항상 이 계정 id로 범위를 묶는다.
async function requireMailbox(): Promise<
  { ok: true; account: MailAccount } | { ok: false; error: string }
> {
  const caller = await getCaller();
  if (!caller) return { ok: false, error: "로그인이 필요합니다." };
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("mail_accounts")
    .select("*")
    .eq("profile_id", caller.id)
    .maybeSingle();
  if (error) return { ok: false, error: isMailSchemaMissing(error) ? MISSING : error.message };
  if (!data) return { ok: false, error: "메일 주소가 없습니다. 마스터에게 요청하세요." };
  if (!data.active) return { ok: false, error: "사용이 중지된 메일 주소입니다." };
  return { ok: true, account: data as MailAccount };
}

async function requireMaster() {
  const caller = await getCaller();
  if (!caller) return { ok: false as const, error: "로그인이 필요합니다." };
  if (caller.role !== "master") return { ok: false as const, error: "마스터만 할 수 있습니다." };
  return { ok: true as const, caller };
}

function revalidateMail() {
  revalidatePath("/mail");
}

function parseRecipients(raw: string): { ok: true; list: string[] } | { ok: false; error: string } {
  const list = splitAddresses(raw);
  const bad = list.find((a) => !EMAIL_RE.test(a));
  if (bad) return { ok: false, error: `메일 주소를 확인해 주세요: ${bad}` };
  return { ok: true, list };
}

// ── 보내기 ─────────────────────────────────────────────
// FormData: to, cc, subject, body, draftId?, replyToId?, files(여러 개)
export async function sendMailAction(form: FormData): Promise<Result<{ id: string }>> {
  const box = await requireMailbox();
  if (!box.ok) return box;
  if (!isMailConfigured())
    return { ok: false, error: "메일 발송 설정(RESEND_API_KEY)이 아직 없습니다." };
  const { account } = box;

  const to = parseRecipients(String(form.get("to") ?? ""));
  if (!to.ok) return to;
  const cc = parseRecipients(String(form.get("cc") ?? ""));
  if (!cc.ok) return cc;
  if (to.list.length === 0) return { ok: false, error: "받는 사람을 입력해 주세요." };
  if (to.list.length + cc.list.length > MAX_RECIPIENTS)
    return { ok: false, error: `받는 사람은 ${MAX_RECIPIENTS}명까지입니다.` };

  const subject = String(form.get("subject") ?? "").trim() || "(제목 없음)";
  const body = String(form.get("body") ?? "");
  const draftId = String(form.get("draftId") ?? "") || null;
  const replyToId = String(form.get("replyToId") ?? "") || null;

  const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  const total = files.reduce((s, f) => s + f.size, 0);
  if (total > MAX_SEND_ATTACHMENT_BYTES)
    return { ok: false, error: "첨부파일은 합계 3.5MB까지 보낼 수 있습니다." };

  const admin = createAdminClient();

  // 답장이면 원본의 Message-ID를 이어 붙인다(상대 메일함에서 대화로 묶이도록)
  let inReplyTo: string | null = null;
  if (replyToId) {
    const { data: orig } = await admin
      .from("mail_messages")
      .select("message_id")
      .eq("id", replyToId)
      .eq("account_id", account.id)
      .maybeSingle();
    inReplyTo = (orig?.message_id as string | null) ?? null;
  }

  const buffers = await Promise.all(
    files.map(async (f) => ({ file: f, buf: Buffer.from(await f.arrayBuffer()) })),
  );

  let resendId: string;
  try {
    const res = await resendSend({
      from: `${account.display_name} <${account.address}>`,
      to: to.list,
      cc: cc.list,
      subject,
      text: body,
      inReplyTo,
      attachments: buffers.map(({ file, buf }) => ({
        filename: file.name,
        content: buf.toString("base64"),
      })),
    });
    resendId = res.id;
  } catch (e) {
    console.error("[mail] send", e);
    return { ok: false, error: `발송에 실패했습니다. ${e instanceof Error ? e.message : ""}` };
  }

  const { data: msg, error } = await admin
    .from("mail_messages")
    .insert({
      account_id: account.id,
      folder: "sent",
      direction: "out",
      from_address: account.address,
      from_name: account.display_name,
      to_addresses: to.list,
      cc_addresses: cc.list,
      subject,
      text_body: body,
      is_read: true,
      has_attachments: files.length > 0,
      resend_email_id: resendId,
      in_reply_to: inReplyTo,
      mail_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (error) {
    // 메일은 이미 나갔다. 보낸편지함 기록만 실패한 것
    console.error("[mail] save sent", error);
    return { ok: false, error: "메일은 발송됐지만 보낸편지함 저장에 실패했습니다." };
  }

  if (buffers.length) {
    const rows = [];
    for (const { file, buf } of buffers) {
      const safe = file.name.replace(/[^\w.\-]+/g, "_").slice(-80) || "file";
      const path = `out/${msg.id}/${crypto.randomUUID()}-${safe}`;
      const { error: upErr } = await admin.storage
        .from("mail-attachments")
        .upload(path, buf, { contentType: file.type || undefined });
      rows.push({
        message_id: msg.id,
        filename: file.name,
        content_type: file.type || null,
        size: file.size,
        storage_path: upErr ? null : path,
      });
    }
    await admin.from("mail_attachments").insert(rows);
  }

  if (draftId) {
    await admin
      .from("mail_messages")
      .delete()
      .eq("id", draftId)
      .eq("account_id", account.id)
      .eq("folder", "draft");
  }

  revalidateMail();
  return { ok: true, data: { id: msg.id as string } };
}

// ── 임시저장 ───────────────────────────────────────────
export async function saveDraftAction(input: {
  id?: string | null;
  to: string;
  cc: string;
  subject: string;
  body: string;
}): Promise<Result<{ id: string }>> {
  const box = await requireMailbox();
  if (!box.ok) return box;
  const { account } = box;
  const admin = createAdminClient();
  const row = {
    to_addresses: splitAddresses(input.to),
    cc_addresses: splitAddresses(input.cc),
    subject: input.subject.trim(),
    text_body: input.body,
    mail_at: new Date().toISOString(),
  };
  if (input.id) {
    const { data, error } = await admin
      .from("mail_messages")
      .update(row)
      .eq("id", input.id)
      .eq("account_id", account.id)
      .eq("folder", "draft")
      .select("id")
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    if (data) {
      revalidateMail();
      return { ok: true, data: { id: data.id as string } };
    }
  }
  const { data, error } = await admin
    .from("mail_messages")
    .insert({
      ...row,
      account_id: account.id,
      folder: "draft",
      direction: "out",
      from_address: account.address,
      from_name: account.display_name,
      is_read: true,
    })
    .select("id")
    .single();
  if (error) return { ok: false, error: error.message };
  revalidateMail();
  return { ok: true, data: { id: data.id as string } };
}

// ── 읽음·별표·휴지통 ──────────────────────────────────
export async function setReadAction(ids: string[], isRead: boolean): Promise<Result> {
  const box = await requireMailbox();
  if (!box.ok) return box;
  if (!ids.length) return { ok: true };
  const { error } = await createAdminClient()
    .from("mail_messages")
    .update({ is_read: isRead })
    .in("id", ids.slice(0, 200))
    .eq("account_id", box.account.id);
  if (error) return { ok: false, error: error.message };
  revalidateMail();
  return { ok: true };
}

export async function setStarAction(id: string, starred: boolean): Promise<Result> {
  const box = await requireMailbox();
  if (!box.ok) return box;
  const { error } = await createAdminClient()
    .from("mail_messages")
    .update({ is_starred: starred })
    .eq("id", id)
    .eq("account_id", box.account.id);
  if (error) return { ok: false, error: error.message };
  revalidateMail();
  return { ok: true };
}

export async function moveToTrashAction(id: string): Promise<Result> {
  const box = await requireMailbox();
  if (!box.ok) return box;
  const admin = createAdminClient();
  const { data: row } = await admin
    .from("mail_messages")
    .select("folder")
    .eq("id", id)
    .eq("account_id", box.account.id)
    .maybeSingle();
  if (!row) return { ok: false, error: "메일을 찾을 수 없습니다." };
  if (row.folder === "trash") return { ok: true };
  const { error } = await admin
    .from("mail_messages")
    .update({ folder: "trash", prev_folder: row.folder })
    .eq("id", id)
    .eq("account_id", box.account.id);
  if (error) return { ok: false, error: error.message };
  revalidateMail();
  return { ok: true };
}

export async function restoreAction(id: string): Promise<Result> {
  const box = await requireMailbox();
  if (!box.ok) return box;
  const admin = createAdminClient();
  const { data: row } = await admin
    .from("mail_messages")
    .select("folder, prev_folder, direction")
    .eq("id", id)
    .eq("account_id", box.account.id)
    .maybeSingle();
  if (!row || row.folder !== "trash") return { ok: false, error: "휴지통에 있는 메일이 아닙니다." };
  const back = row.prev_folder ?? (row.direction === "in" ? "inbox" : "sent");
  const { error } = await admin
    .from("mail_messages")
    .update({ folder: back, prev_folder: null })
    .eq("id", id)
    .eq("account_id", box.account.id);
  if (error) return { ok: false, error: error.message };
  revalidateMail();
  return { ok: true };
}

// 휴지통에 있는 메일만 영구 삭제. 첨부 파일은 다른 직원 사서함과 공유될 수 있어 남겨 둔다.
export async function deleteForeverAction(id: string): Promise<Result> {
  const box = await requireMailbox();
  if (!box.ok) return box;
  const { error } = await createAdminClient()
    .from("mail_messages")
    .delete()
    .eq("id", id)
    .eq("account_id", box.account.id)
    .eq("folder", "trash");
  if (error) return { ok: false, error: error.message };
  revalidateMail();
  return { ok: true };
}

// ── 본문·첨부 ──────────────────────────────────────────
export async function getMailDetailAction(id: string): Promise<Result<MailDetail>> {
  const box = await requireMailbox();
  if (!box.ok) return box;
  const admin = createAdminClient();
  const { data: msg } = await admin
    .from("mail_messages")
    .select("id, html_body")
    .eq("id", id)
    .eq("account_id", box.account.id)
    .maybeSingle();
  if (!msg) return { ok: false, error: "메일을 찾을 수 없습니다." };
  const { data: atts } = await admin
    .from("mail_attachments")
    .select("id, filename, content_type, size, storage_path")
    .eq("message_id", id)
    .order("created_at");
  return {
    ok: true,
    data: {
      id: msg.id as string,
      html_body: (msg.html_body as string | null) ?? null,
      attachments: (atts ?? []).map((a) => ({
        id: a.id as string,
        filename: a.filename as string,
        content_type: (a.content_type as string | null) ?? null,
        size: (a.size as number | null) ?? null,
        downloadable: Boolean(a.storage_path),
      })),
    },
  };
}

export async function getAttachmentUrlAction(
  attachmentId: string,
): Promise<Result<{ url: string }>> {
  const box = await requireMailbox();
  if (!box.ok) return box;
  const admin = createAdminClient();
  const { data: att } = await admin
    .from("mail_attachments")
    .select("filename, storage_path, message_id")
    .eq("id", attachmentId)
    .maybeSingle();
  if (!att?.storage_path) return { ok: false, error: "내려받을 수 없는 첨부입니다." };
  const { data: owner } = await admin
    .from("mail_messages")
    .select("id")
    .eq("id", att.message_id)
    .eq("account_id", box.account.id)
    .maybeSingle();
  if (!owner) return { ok: false, error: "권한이 없습니다." };
  const { data, error } = await admin.storage
    .from("mail-attachments")
    .createSignedUrl(att.storage_path as string, 60, { download: att.filename as string });
  if (error || !data) return { ok: false, error: error?.message ?? "주소를 만들지 못했습니다." };
  return { ok: true, data: { url: data.signedUrl } };
}

// ── 계정 관리 (마스터) ─────────────────────────────────
export async function createMailAccountAction(input: {
  profileId: string | null;
  localPart: string;
  displayName: string;
}): Promise<Result> {
  const m = await requireMaster();
  if (!m.ok) return m;
  const local = input.localPart.trim().toLowerCase();
  if (!LOCAL_PART_RE.test(local))
    return {
      ok: false,
      error: "아이디는 영문 소문자·숫자로 시작하고 영문 소문자·숫자·.·_·- 2~31자입니다.",
    };
  const displayName = input.displayName.trim();
  if (!displayName) return { ok: false, error: "보내는 사람 이름을 입력해 주세요." };
  const { error } = await createAdminClient()
    .from("mail_accounts")
    .insert({
      profile_id: input.profileId || null,
      address: `${local}@${MAIL_DOMAIN}`,
      display_name: displayName,
    });
  if (error) {
    if (error.code === "23505")
      return { ok: false, error: "이미 쓰는 주소이거나 이미 메일 주소가 있는 직원입니다." };
    return { ok: false, error: isMailSchemaMissing(error) ? MISSING : error.message };
  }
  revalidateMail();
  return { ok: true };
}

export async function updateMailAccountAction(
  id: string,
  patch: { active?: boolean; displayName?: string; profileId?: string | null },
): Promise<Result> {
  const m = await requireMaster();
  if (!m.ok) return m;
  const update: Record<string, unknown> = {};
  if (patch.active !== undefined) update.active = patch.active;
  if (patch.displayName !== undefined) {
    if (!patch.displayName.trim()) return { ok: false, error: "이름을 입력해 주세요." };
    update.display_name = patch.displayName.trim();
  }
  if (patch.profileId !== undefined) update.profile_id = patch.profileId || null;
  const { error } = await createAdminClient().from("mail_accounts").update(update).eq("id", id);
  if (error) {
    if (error.code === "23505")
      return { ok: false, error: "그 직원은 이미 다른 메일 주소가 있습니다." };
    return { ok: false, error: error.message };
  }
  revalidateMail();
  return { ok: true };
}

// 주소 삭제. 그 사서함의 메일·첨부 행은 FK CASCADE로 함께 지워진다.
// 첨부 파일은 다른 사서함과 같은 파일을 쓸 수 있어(사내 여러 명에게 온 메일), 남은 참조가 없을 때만 지운다.
export async function deleteMailAccountAction(id: string): Promise<Result> {
  const m = await requireMaster();
  if (!m.ok) return m;
  const admin = createAdminClient();

  const { data: msgs, error: msgErr } = await admin
    .from("mail_messages")
    .select("id")
    .eq("account_id", id);
  if (msgErr) return { ok: false, error: msgErr.message };
  const msgIds = (msgs ?? []).map((r) => r.id as string);

  let paths: string[] = [];
  for (let i = 0; i < msgIds.length; i += 200) {
    const { data } = await admin
      .from("mail_attachments")
      .select("storage_path")
      .in("message_id", msgIds.slice(i, i + 200))
      .not("storage_path", "is", null);
    paths.push(...(data ?? []).map((r) => r.storage_path as string));
  }
  paths = [...new Set(paths)];

  const { error } = await admin.from("mail_accounts").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };

  if (paths.length) {
    const { data: still } = await admin
      .from("mail_attachments")
      .select("storage_path")
      .in("storage_path", paths);
    const used = new Set((still ?? []).map((r) => r.storage_path as string));
    const orphan = paths.filter((p) => !used.has(p));
    if (orphan.length) {
      const { error: rmErr } = await admin.storage.from("mail-attachments").remove(orphan);
      if (rmErr) console.error("[mail] remove attachments", rmErr);
    }
  }

  revalidateMail();
  return { ok: true };
}
