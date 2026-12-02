import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { kstToday } from "@/lib/date";
import PrintButton from "./PrintButton";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export default async function ExternalTechStatementPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const { id } = await params;
  const { from: fromParam, to: toParam } = await searchParams;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  if (!profile || !["master", "admin", "cs", "tech"].includes(profile.role)) notFound();

  const today = kstToday();
  const from = fromParam && DATE_RE.test(fromParam) ? fromParam : today.slice(0, 8) + "01";
  const to = toParam && DATE_RE.test(toParam) ? toParam : today;

  const { data: tech } = await supabase
    .from("external_techs")
    .select("id,name,phone")
    .eq("id", id)
    .maybeSingle();
  if (!tech) notFound();

  const { data: rows, error } = await supabase
    .from("installations")
    .select("id,customer_name,external_install_date,external_fee,external_work_note")
    .eq("external_tech_id", id)
    .gte("external_install_date", from)
    .lte("external_install_date", to)
    .order("external_install_date", { ascending: true });

  if (error || !rows || rows.length === 0) {
    return (
      <div className="mx-auto max-w-3xl bg-white p-10 text-center text-sm text-slate-600">
        {error
          ? "supabase/164 마이그레이션 후 거래명세서를 만들 수 있습니다."
          : `${from} ~ ${to} 기간에 ${tech.name} 기사의 설치 내역이 없습니다.`}
      </div>
    );
  }

  const total = rows.reduce((sum, r) => sum + (r.external_fee ?? 0), 0);

  return (
    <div className="min-h-screen bg-white text-black">
      <div className="mx-auto max-w-[210mm] p-8 print:p-0">
        <div className="mb-4 flex justify-end print:hidden">
          <PrintButton />
        </div>

        <h1 className="mb-6 text-center text-3xl font-bold tracking-[0.5em]">거래명세서</h1>

        <div className="mb-4 flex justify-between text-sm">
          <div>
            기간: {from} ~ {to}
          </div>
          <div>발행일: {today}</div>
        </div>

        <div className="mb-6 grid grid-cols-2 border border-black text-sm">
          <div className="border-r border-black p-3">
            <div className="mb-1 font-bold">공급자</div>
            <div>{tech.name}</div>
            <div>{tech.phone || "-"}</div>
          </div>
          <div className="p-3">
            <div className="mb-1 font-bold">공급받는자</div>
            <div>포스모스</div>
          </div>
        </div>

        <table className="w-full border-collapse border border-black text-sm">
          <thead>
            <tr className="bg-gray-100">
              <th className="w-10 border border-black px-2 py-1.5">No</th>
              <th className="w-28 border border-black px-2 py-1.5">일자</th>
              <th className="w-40 border border-black px-2 py-1.5">가맹점</th>
              <th className="border border-black px-2 py-1.5">내역</th>
              <th className="w-28 border border-black px-2 py-1.5">금액</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.id}>
                <td className="border border-black px-2 py-1.5 text-center">{i + 1}</td>
                <td className="border border-black px-2 py-1.5 text-center">
                  {r.external_install_date}
                </td>
                <td className="border border-black px-2 py-1.5">{r.customer_name || "-"}</td>
                <td className="border border-black px-2 py-1.5 whitespace-pre-wrap">
                  {r.external_work_note || "-"}
                </td>
                <td className="border border-black px-2 py-1.5 text-right">
                  {r.external_fee != null ? r.external_fee.toLocaleString() : "-"}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-gray-100 font-bold">
              <td colSpan={4} className="border border-black px-2 py-2 text-center">
                합계 금액
              </td>
              <td className="border border-black px-2 py-2 text-right">
                {total.toLocaleString()}원
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
