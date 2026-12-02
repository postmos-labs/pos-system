import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import ExternalTechsClient, { type TechInstall } from "./ExternalTechsClient";

export default async function ExternalTechsPage() {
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
  if (!profile || !["master", "admin", "cs", "tech"].includes(profile.role)) redirect("/dashboard");

  const { data: techs } = await supabase
    .from("external_techs")
    .select("*")
    .order("created_at", { ascending: false });

  // 설치 이력 — supabase/164 적용 전에는 칼럼이 없어 오류가 나므로 빈 값으로 연다.
  const { data: installs, error: installsError } = await supabase
    .from("installations")
    .select(
      "id,customer_name,external_tech_id,external_tech_name,external_install_date,external_fee,external_work_note",
    )
    .not("external_tech_id", "is", null)
    .order("external_install_date", { ascending: false })
    .limit(5000);

  return (
    <ExternalTechsClient
      initialTechs={techs ?? []}
      currentUserRole={profile.role}
      installs={installsError ? [] : ((installs ?? []) as TechInstall[])}
      historyReady={!installsError}
    />
  );
}
