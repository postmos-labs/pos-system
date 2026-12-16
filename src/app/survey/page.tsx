import type { Metadata } from "next";
import { isSurveyItemKey } from "@/lib/survey";
import PublicSurveyClient from "./PublicSurveyClient";

export const metadata: Metadata = { title: "포스모스 오픈 준비 혜택" };

interface Props {
  searchParams: Promise<{ item?: string }>;
}

// 공용 리서치 링크. 직원이 카톡으로 직접 보내는 용도로, 가맹점별 토큰 없이 번호·관심상품만 받는다.
export default async function PublicSurveyPage({ searchParams }: Props) {
  const { item } = await searchParams;
  return <PublicSurveyClient initialItem={isSurveyItemKey(item) ? item : null} />;
}
