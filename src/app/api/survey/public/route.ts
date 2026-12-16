import { NextRequest, NextResponse } from "next/server";
import { SURVEY_ITEMS, SURVEY_ITEM_KEYS, isSurveyItemKey, type SurveyItemKey } from "@/lib/survey";
import { sendTelegramMessage } from "@/lib/telegram";
import { formatPhone } from "@/lib/format";

// 공용 리서치 링크(/survey) 제출. 가맹점별 토큰 없이 직원이 카톡으로 직접 보내는 용도라
// 번호·관심상품만 받아 텔레그램 단체방으로 보낸다. DB에는 저장하지 않는다.
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const phone = typeof body?.phone === "string" ? body.phone.replace(/\D/g, "") : "";
    if (!/^01\d{8,9}$/.test(phone)) {
      return NextResponse.json(
        { ok: false, error: "휴대폰 번호를 정확히 입력해 주세요." },
        { status: 400 },
      );
    }
    const picks: SurveyItemKey[] = Array.isArray(body?.picks)
      ? Array.from(new Set((body.picks as unknown[]).filter(isSurveyItemKey)))
      : [];
    if (!picks.length) {
      return NextResponse.json(
        { ok: false, error: "항목을 하나 이상 골라 주세요." },
        { status: 400 },
      );
    }

    const interests = SURVEY_ITEM_KEYS.filter((k) => picks.includes(k)).map(
      (k) => SURVEY_ITEMS[k].short,
    );
    const text = [
      "📋 리서치 응답 (공용 링크)",
      `번호: ${formatPhone(phone)}`,
      `관심상품: ${interests.join(" ")}`,
    ].join("\n");

    // Vercel은 응답 후 작업을 끊으므로 await 한다. 실패해도 던지지 않는다.
    await sendTelegramMessage(text);

    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
