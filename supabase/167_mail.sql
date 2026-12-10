-- 사내 메일 (이름@posmos.net) — 테스트
--
-- 전산 안에서 실제 메일을 주고받는다. 발송·수신은 Resend가 하고, 전산은 화면과 보관만 맡는다.
--   발송: 전산 → Resend API → 상대방
--   수신: 상대방 → posmos.net MX(Resend) → 웹훅 /api/mail/inbound → 전산 DB
--
-- 기존 표는 건드리지 않는다. 새 표 3개와 첨부 저장소 1개만 만든다.
--   mail_accounts    : 직원별 메일 주소. 로그인 이메일과 별개로 마스터가 새로 정해 준다
--   mail_messages    : 메일 한 통 = 한 행. 계정(사서함)별로 따로 저장한다(받는 사람마다 한 행)
--   mail_attachments : 받은 메일의 첨부. 파일은 mail-attachments 저장소에 둔다
--
-- 조회: 본인 사서함만. 계정 목록은 마스터도 본다. 쓰기는 모두 서버(service_role)에서 권한을 검사하고 한다.
-- 실행 전에도 전산의 다른 화면은 그대로 열린다. 메일 화면만 안내가 뜬다.

CREATE TABLE IF NOT EXISTS mail_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID UNIQUE REFERENCES profiles(id) ON DELETE SET NULL,
  address TEXT NOT NULL UNIQUE CHECK (address = lower(address) AND address LIKE '%@posmos.net'),
  display_name TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mail_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
  folder TEXT NOT NULL CHECK (folder IN ('inbox', 'sent', 'draft', 'trash')),
  prev_folder TEXT CHECK (prev_folder IS NULL OR prev_folder IN ('inbox', 'sent', 'draft')),
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  from_address TEXT NOT NULL,
  from_name TEXT,
  to_addresses TEXT[] NOT NULL DEFAULT '{}',
  cc_addresses TEXT[] NOT NULL DEFAULT '{}',
  subject TEXT NOT NULL DEFAULT '',
  text_body TEXT,
  html_body TEXT,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  is_starred BOOLEAN NOT NULL DEFAULT FALSE,
  has_attachments BOOLEAN NOT NULL DEFAULT FALSE,
  -- Resend 쪽 메일 id. 같은 수신 웹훅이 다시 와도 두 번 넣지 않도록 사서함별로 하나만 둔다
  resend_email_id TEXT,
  message_id TEXT,
  in_reply_to TEXT,
  -- 받은 시각 또는 보낸 시각. 임시보관은 마지막 저장 시각
  mail_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT mail_messages_resend_unique UNIQUE (account_id, resend_email_id)
);

CREATE INDEX IF NOT EXISTS mail_messages_box_idx
  ON mail_messages (account_id, folder, mail_at DESC);

CREATE TABLE IF NOT EXISTS mail_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES mail_messages(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  content_type TEXT,
  size INTEGER,
  content_id TEXT,
  -- 저장소 경로. 너무 커서 저장하지 않은 첨부는 NULL(목록에는 이름만 보인다)
  storage_path TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mail_attachments_message_idx ON mail_attachments (message_id);

ALTER TABLE mail_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE mail_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE mail_attachments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "mail_accounts_select" ON mail_accounts;
CREATE POLICY "mail_accounts_select" ON mail_accounts
  FOR SELECT TO authenticated USING (
    profile_id = auth.uid()
    OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role = 'master')
  );

DROP POLICY IF EXISTS "mail_messages_select" ON mail_messages;
CREATE POLICY "mail_messages_select" ON mail_messages
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM mail_accounts a WHERE a.id = mail_messages.account_id AND a.profile_id = auth.uid())
  );

DROP POLICY IF EXISTS "mail_attachments_select" ON mail_attachments;
CREATE POLICY "mail_attachments_select" ON mail_attachments
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM mail_messages m JOIN mail_accounts a ON a.id = m.account_id
      WHERE m.id = mail_attachments.message_id AND a.profile_id = auth.uid()
    )
  );

-- 첨부 저장소. 비공개이며 서버가 서명된 주소를 만들어 내려준다(저장소 정책은 따로 두지 않는다)
INSERT INTO storage.buckets (id, name, public)
VALUES ('mail-attachments', 'mail-attachments', FALSE)
ON CONFLICT (id) DO NOTHING;

NOTIFY pgrst, 'reload schema';

-- 확인: 표 3개와 저장소 1개가 나오면 성공
SELECT 'table' AS kind, table_name AS name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name IN ('mail_accounts', 'mail_messages', 'mail_attachments')
UNION ALL
SELECT 'bucket', id FROM storage.buckets WHERE id = 'mail-attachments';
