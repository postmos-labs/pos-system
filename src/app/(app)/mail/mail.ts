// 사내 메일 공용 타입·상수 (서버 액션 파일은 async 함수만 내보낼 수 있어 따로 둔다)

export const MAIL_DOMAIN = "posmos.net";

export type MailFolder = "inbox" | "sent" | "draft" | "trash";

export const MAIL_FOLDERS: { key: MailFolder | "star"; label: string }[] = [
  { key: "inbox", label: "받은편지함" },
  { key: "star", label: "별표편지함" },
  { key: "sent", label: "보낸편지함" },
  { key: "draft", label: "임시보관함" },
  { key: "trash", label: "휴지통" },
];

export interface MailAccount {
  id: string;
  profile_id: string | null;
  address: string;
  display_name: string;
  active: boolean;
  created_at: string;
}

// 목록용 (html_body 제외)
export interface MailListItem {
  id: string;
  folder: MailFolder;
  prev_folder: MailFolder | null;
  direction: "in" | "out";
  from_address: string;
  from_name: string | null;
  to_addresses: string[];
  cc_addresses: string[];
  subject: string;
  text_body: string | null;
  is_read: boolean;
  is_starred: boolean;
  has_attachments: boolean;
  in_reply_to: string | null;
  message_id: string | null;
  mail_at: string;
}

export const MAIL_LIST_COLUMNS =
  "id, folder, prev_folder, direction, from_address, from_name, to_addresses, cc_addresses, subject, text_body, is_read, is_starred, has_attachments, in_reply_to, message_id, mail_at";

export interface MailAttachmentInfo {
  id: string;
  filename: string;
  content_type: string | null;
  size: number | null;
  downloadable: boolean;
}

export interface MailDetail {
  id: string;
  html_body: string | null;
  attachments: MailAttachmentInfo[];
}

// 아이디(@ 앞) 규칙: 영문 소문자·숫자로 시작, 영문 소문자·숫자·. _ - 2~31자
export const LOCAL_PART_RE = /^[a-z0-9][a-z0-9._-]{1,30}$/;
export const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

export const MAX_RECIPIENTS = 20;
// 보내는 첨부 합계. 서버 액션 요청 한도(next.config 4mb) 안쪽
export const MAX_SEND_ATTACHMENT_BYTES = 3.5 * 1024 * 1024;

// "a@b.com, c@d.com; e@f.com" → 소문자 주소 배열(중복 제거)
export function splitAddresses(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[,;\s]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export function isMailSchemaMissing(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    error.code === "42703" ||
    error.code === "PGRST204" ||
    /mail_(accounts|messages|attachments)|schema cache|relation .* does not exist/i.test(
      error.message ?? "",
    )
  );
}
