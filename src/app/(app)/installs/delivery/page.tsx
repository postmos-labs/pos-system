import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import InstallsClient from "../InstallsClient";
import type { Profile } from "@/types";
import { fetchInstallMethodCounts } from "../methodCounts";
import { fetchDeliverySentAt } from "../deliverySentAt";

export default async function InstallsDeliveryPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await supabase.from("profiles").select("*").eq("id", user.id).single();
  if (!profile) redirect("/dashboard");

  const [{ data: installs }, { data: techUsers }, { data: completionApprovals }, methodCounts] =
    await Promise.all([
      supabase
        .from("installations")
        .select(
          "*, assignee:profiles!installations_assigned_to_fkey(name), creator:profiles!installations_created_by_fkey(name), franchise:franchise_applications(open_date, channel, reception_channel)",
        )
        .in("delivery_type", ["delivery", "transfer"])
        .order("sort_order", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false })
        .limit(300),
      supabase.from("profiles").select("id, name").eq("role", "tech"),
      supabase
        .from("installation_completion_approvals")
        .select(
          "installation_id,status,target_status,request_payload,requested_by,requested_by_name,responsible_approved_by_name,approved_by,approved_by_name,approval_notes,requested_at",
        )
        .in("status", ["requested", "responsible_approved"])
        .order("requested_at", { ascending: true }),
      fetchInstallMethodCounts(supabase),
    ]);

  const deliverySentAt = await fetchDeliverySentAt(
    supabase,
    (installs ?? []).filter((row) => row.status === "delivery_sent").map((row) => row.id),
  );

  const pendingApprovals = (completionApprovals ?? []).filter((approval) =>
    ["requested", "responsible_approved"].includes(approval.status),
  );

  return (
    <InstallsClient
      profile={profile as Profile}
      techUsers={techUsers ?? []}
      initialInstalls={(installs as any) ?? []}
      deliveryOnly
      methodCounts={methodCounts}
      initialDeliverySentAt={deliverySentAt}
      initialCompletionApprovals={Object.fromEntries(
        pendingApprovals.map((approval) => [approval.installation_id, approval]),
      )}
    />
  );
}
