-- 가맹접수 인터넷 접수 여부 (O / X)
--
-- 인터넷 칸은 업체(3S·백메가·엑티브)만 고를 수 있어서, 업체만 정해 두고 실제로 인터넷 접수를
-- 넣었는지는 알 수 없었다. 업체 옆에 접수 여부를 따로 찍는다.
--   'O' : 접수함 / 'X' 또는 NULL : 아직 안 함
-- 기존 건은 채우지 않는다(NULL → 화면에는 X로 보인다).
--
-- 실행 전에도 화면은 열린다. O/X 표시만 나오지 않는다.

ALTER TABLE franchise_applications
  ADD COLUMN IF NOT EXISTS internet_applied TEXT;

ALTER TABLE franchise_applications DROP CONSTRAINT IF EXISTS franchise_applications_internet_applied_check;
ALTER TABLE franchise_applications ADD CONSTRAINT franchise_applications_internet_applied_check
  CHECK (internet_applied IS NULL OR internet_applied IN ('O', 'X'));

NOTIFY pgrst, 'reload schema';

-- 확인: 1행이 나오면 성공
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_name = 'franchise_applications' AND column_name = 'internet_applied';
