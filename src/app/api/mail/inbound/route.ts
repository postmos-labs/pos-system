import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  getReceivedEmail,
  listReceivedAttachments,
  MAIL_DOMAIN,
  parseAddress,
  verifyWebhook,
} from "@/lib/mail/resend";

// Resend 수신 웹훅 (email.received)
// 1) 서명 검증 2) 받는 주소 중 등록된 사내 계정만 골라 3) 본문·첨부를 Resend에서 가져와 사서함별로 저장.
// 같은 메일이 다시 와도 (account_id, resend_email_id) 유니크라 두 번 들어가지 않는다.
// 등록되지 않은 주소로 온 메일은 버린다.

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

interface ReceivedEvent {
  type: string;
  data?: {
    email_id?: string;
    from?: string;
    to?: string[];
    cc?: string[];
    bcc?: string[];
    received_for?: string[];
    subject?: string;
    message_id?: string;
    created_at?: string;
  };
}

export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyWebhook(raw, req.headers)) {
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }

  let event: ReceivedEvent;
  try {
    event = JSON.parse(raw) as ReceivedEvent;
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }
  if (event.type !== "email.received" || !event.data?.email_id) {
    return NextResponse.json({ ok: true, skipped: event.type });
  }
  const d = event.data;
  const emailId = d.email_id!;

  // 받는 사람 후보: received_for(실제 배달 대상, bcc 포함) + to + cc 중 @posmos.net
  const recipients = new Set(
    [...(d.received_for ?? []), ...(d.to ?? []), ...(d.cc ?? []), ...(d.bcc ?? [])]
      .map((a) => parseAddress(a).address)
      .filter((a) => a.endsWith("@" + MAIL_DOMAIN)),
  );
  if (recipients.size === 0) return NextResponse.json({ ok: true, delivered: 0 });

  const admin = createAdminClient();
  const { data: accounts, error: accErr } = await admin
    .from("mail_accounts")
    .select("id, address")
    .in("address", [...recipients])
    .eq("active", true);
  if (accErr) {
    console.error("[mail/inbound] accounts", accErr);
    // 표가 없으면(마이그레이션 전) 재시도해도 소용없으니 200으로 끝낸다.
    return NextResponse.json({ ok: false, error: accErr.message }, { status: 200 });
  }
  if (!accounts?.length) return NextResponse.json({ ok: true, delivered: 0 });

  // 이미 모든 사서함에 들어간 메일이면(웹훅 재전송) 여기서 끝낸다.
  const { data: existing } = await admin
    .from("mail_messages")
    .select("account_id")
    .eq("resend_email_id", emailId)
    .in(
      "account_id",
      accounts.map((a) => a.id),
    );
  const done = new Set((existing ?? []).map((r) => r.account_id as string));
  const targets = accounts.filter((a) => !done.has(a.id));
  if (!targets.length) return NextResponse.json({ ok: true, delivered: 0 });

  let email;
  try {
    email = await getReceivedEmail(emailId);
  } catch (e) {
    console.error("[mail/inbound] fetch email", e);
    return NextResponse.json({ error: "fetch failed" }, { status: 502 }); // Resend가 다시 보낸다
  }

  const from = parseAddress(email.headers?.from ?? email.from ?? d.from ?? "");
  let attachments: Awaited<ReturnType<typeof listReceivedAttachments>> = [];
  try {
    attachments = await listReceivedAttachments(emailId);
  } catch (e) {
    console.error("[mail/inbound] list attachments", e);
  }

  // 첨부 파일은 한 번만 내려받아 계정마다 같은 파일을 가리키게 한다.
  const stored: {
    filename: string;
    content_type: string | null;
    size: number | null;
    content_id: string | null;
    storage_path: string | null;
  }[] = [];
  for (const att of attachments) {
    const filename = att.filename || "첨부파일";
    let storagePath: string | null = null;
    if ((att.size ?? 0) <= MAX_ATTACHMENT_BYTES) {
      try {
        const res = await fetch(att.download_url, { cache: "no-store" });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          const safe = filename.replace(/[^\w.\-]+/g, "_").slice(-80) || "file";
          const path = `in/${emailId}/${att.id}-${safe}`;
          const { error } = await admin.storage
            .from("mail-attachments")
            .upload(path, buf, { contentType: att.content_type ?? undefined, upsert: true });
          if (!error) storagePath = path;
          else console.error("[mail/inbound] upload", error);
        }
      } catch (e) {
        console.error("[mail/inbound] download attachment", e);
      }
    }
    stored.push({
      filename,
      content_type: att.content_type,
      size: att.size,
      content_id: att.content_id,
      storage_path: storagePath,
    });
  }

  let delivered = 0;
  for (const acc of targets) {
    const { data: msg, error } = await admin
      .from("mail_messages")
      .insert({
        account_id: acc.id,
        folder: "inbox",
        direction: "in",
        from_address: from.address,
        from_name: from.name,
        to_addresses: email.to ?? d.to ?? [],
        cc_addresses: email.cc ?? d.cc ?? [],
        subject: email.subject ?? d.subject ?? "",
        text_body: email.text,
        html_body: email.html,
        has_attachments: stored.length > 0,
        resend_email_id: emailId,
        message_id: email.message_id ?? d.message_id ?? null,
        mail_at: email.created_at ?? d.created_at ?? new Date().toISOString(),
      })
      .select("id")
      .single();
    if (error) {
      if (error.code !== "23505") console.error("[mail/inbound] insert", error);
      continue;
    }
    delivered++;
    if (stored.length) {
      await admin
        .from("mail_attachments")
        .insert(stored.map((s) => ({ ...s, message_id: msg.id })));
    }
  }

  return NextResponse.json({ ok: true, delivered });
}
