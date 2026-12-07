-- 연차 신청
--
-- 직원이 연차·반차를 올리고 마스터가 승인·반려한다.
--   leave_type : 연차(하루 단위, 기간 가능) / 오전반차 / 오후반차(0.5일, 하루만)
--   days       : 사용일수. 연차는 시작~종료 사이 평일 수(토·일 제외, 공휴일은 계산하지 않음), 반차는 0.5
--   status     : 요청 → 승인 / 반려. 신청자가 승인 전에 거두면 취소. 마스터는 승인 건도 취소할 수 있다
-- 잔여일수는 관리하지 않는다(사용 내역만).
--
-- 승인되면 일정 캘린더(staff_schedules)에 '휴가'로 하루씩 등록한다. 어느 연차에서 나온 일정인지
-- staff_schedules.leave_request_id로 잇는다. 연차를 취소하면 그 일정도 함께 지운다.
--
-- 조회: 본인 신청만, 마스터는 전체. 쓰기는 서버 액션(service_role)에서 권한을 직접 검사하고 한다.

CREATE TABLE IF NOT EXISTS leave_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  requester_name TEXT,
  requester_team TEXT,
  leave_type TEXT NOT NULL CHECK (leave_type IN ('연차', '오전반차', '오후반차')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  days NUMERIC(4, 1) NOT NULL CHECK (days > 0),
  reason TEXT,
  status TEXT NOT NULL DEFAULT '요청' CHECK (status IN ('요청', '승인', '반려', '취소')),
  approver_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  approver_name TEXT,
  decided_at TIMESTAMPTZ,
  approver_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT leave_requests_date_order CHECK (end_date >= start_date),
  CONSTRAINT leave_requests_half_day_single CHECK (leave_type = '연차' OR start_date = end_date)
);

CREATE INDEX IF NOT EXISTS leave_requests_requester_idx
  ON leave_requests (requester_id, start_date DESC);
CREATE INDEX IF NOT EXISTS leave_requests_status_idx
  ON leave_requests (status, start_date);

ALTER TABLE leave_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "leave_requests_select" ON leave_requests;
CREATE POLICY "leave_requests_select" ON leave_requests
  FOR SELECT TO authenticated USING (
    requester_id = auth.uid()
    OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role = 'master')
  );

-- 승인된 연차가 만든 일정. 연차 행이 지워지면 일정도 같이 지운다.
ALTER TABLE staff_schedules
  ADD COLUMN IF NOT EXISTS leave_request_id UUID REFERENCES leave_requests(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS staff_schedules_leave_request_idx
  ON staff_schedules (leave_request_id);

NOTIFY pgrst, 'reload schema';

-- 확인: leave_requests 1행, staff_schedules.leave_request_id 1행이 나오면 성공
SELECT table_name, column_name
FROM information_schema.columns
WHERE (table_name = 'leave_requests' AND column_name = 'id')
   OR (table_name = 'staff_schedules' AND column_name = 'leave_request_id');
