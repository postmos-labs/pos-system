-- 외부기사 설치 기록 (설치 방식 = 외부기사)
--
-- 외부기사 건에 어느 기사가, 언제, 얼마에, 무엇을 설치했는지 수기로 남긴다.
-- 외부 기사 관리 탭에서 기사별 설치 이력·합계를 보고 기간별 거래명세서를 뽑는 데 쓴다.
--   external_tech_id      : 외부 기사 관리(external_techs) 명단의 기사. 명단에서 지우면 NULL
--   external_tech_name    : 고를 당시 기사 이름(명단에서 지워도 이력·명세서에 이름이 남게)
--   external_install_date : 설치일
--   external_fee          : 금액(원)
--   external_work_note    : 설치내용
-- 기존 건은 채우지 않는다(NULL).
--
-- 실행 전에도 화면은 열린다. 외부기사 설치 정보 저장과 외부 기사 관리의 설치 이력만 안내와 함께 비어 있다.

ALTER TABLE installations
  ADD COLUMN IF NOT EXISTS external_tech_id UUID REFERENCES external_techs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS external_tech_name TEXT,
  ADD COLUMN IF NOT EXISTS external_install_date DATE,
  ADD COLUMN IF NOT EXISTS external_fee INTEGER,
  ADD COLUMN IF NOT EXISTS external_work_note TEXT;

ALTER TABLE installations DROP CONSTRAINT IF EXISTS installations_external_fee_check;
ALTER TABLE installations ADD CONSTRAINT installations_external_fee_check
  CHECK (external_fee IS NULL OR external_fee >= 0);

CREATE INDEX IF NOT EXISTS idx_installations_external_tech
  ON installations (external_tech_id, external_install_date);

NOTIFY pgrst, 'reload schema';

-- 확인
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_name = 'installations' AND column_name LIKE 'external_%'
ORDER BY column_name;
