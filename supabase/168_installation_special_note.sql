-- 168: 택배발송 목록 특이사항 칸
-- 택배발송 목록에서 오픈일 옆에 바로 적는 한 줄 메모. 비고(notes, 작성자·시각이 붙는 히스토리)와 별개다.
-- 칸 추가만 한다 — 기존 데이터는 건드리지 않는다.

ALTER TABLE public.installations
  ADD COLUMN IF NOT EXISTS special_note text;

COMMENT ON COLUMN public.installations.special_note IS '택배발송 목록 특이사항(한 줄 메모)';

NOTIFY pgrst, 'reload schema';
