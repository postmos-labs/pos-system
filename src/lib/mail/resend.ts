import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

// Resend 연동 (사내 메일 이름@posmos.net)
// 패키지 없이 REST API를 직접 부른다. 키가 없으면 configured=false로 두고 화면에 안내만 띄운다.
//   RESEND_API_KEY         re_... (발송·수신 메일 조회)
//   RESEND_WEBHOOK_SECRET  whsec_... (수신 웹훅 서명 검증)

const API = "https://api.resend.com";

export const MAIL_DOMAIN = "posmos.net";

export function isMailConfigured() {
  return Boolean(process.env.RESEND_API_KEY);
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY가 설정되지 않았습니다.");
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const json = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
  if (!res.ok) {
    throw new Error(`Resend ${res.status}: ${json?.message ?? res.statusText}`);
  }
  return json as T;
}

export interface SendMailInput {
  from: string; // "이름 <id@posmos.net>"
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  inReplyTo?: string | null;
  attachments?: { filename: string; content: string }[]; // content: base64
}

export async function sendMail(input: SendMailInput) {
  const headers: Record<string, string> = {};
  if (input.inReplyTo) {
    headers["In-Reply-To"] = input.inReplyTo;
    headers["References"] = input.inReplyTo;
  }
  return call<{ id: string }>("POST", "/emails", {
    from: input.from,
    to: input.to,
    cc: input.cc?.length ? input.cc : undefined,
    subject: input.subject,
    text: input.text,
    html: input.html,
    reply_to: input.replyTo,
    headers: Object.keys(headers).length ? headers : undefined,
    attachments: input.attachments?.length ? input.attachments : undefined,
  });
}

export interface ReceivedEmail {
  id: string;
  from: string;
  to: string[] | null;
  cc: string[] | null;
  subject: string | null;
  html: string | null;
  text: string | null;
  headers: Record<string, string> | null;
  message_id: string | null;
  created_at: string;
}

export function getReceivedEmail(emailId: string) {
  return call<ReceivedEmail>("GET", `/emails/receiving/${encodeURIComponent(emailId)}`);
}

export interface ReceivedAttachment {
  id: string;
  filename: string | null;
  size: number | null;
  content_type: string | null;
  content_id: string | null;
  download_url: string;
}

export async function listReceivedAttachments(emailId: string) {
  const res = await call<{ data: ReceivedAttachment[] }>(
    "GET",
    `/emails/receiving/${encodeURIComponent(emailId)}/attachments?limit=100`,
  );
  return res.data ?? [];
}

// Svix 방식 서명 검증: HMAC-SHA256(secret, `${id}.${timestamp}.${rawBody}`) → base64
// svix-signature는 "v1,<sig> v1,<sig>" 형태. 5분 넘은 요청은 거절한다(재전송 공격 방지).
export function verifyWebhook(rawBody: string, headers: Headers): boolean {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return false;
  const id = headers.get("svix-id");
  const timestamp = headers.get("svix-timestamp");
  const signature = headers.get("svix-signature");
  if (!id || !timestamp || !signature) return false;

  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;

  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest();

  return signature.split(" ").some((part) => {
    const [version, sig] = part.split(",");
    if (version !== "v1" || !sig) return false;
    const given = Buffer.from(sig, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

// "홍길동 <a@b.com>" → { name: "홍길동", address: "a@b.com" }
export function parseAddress(raw: string): { name: string | null; address: string } {
  const m = raw.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim() || null, address: m[2].trim().toLowerCase() };
  return { name: null, address: raw.trim().toLowerCase() };
}
