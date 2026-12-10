import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isMailConfigured } from "@/lib/mail/resend";
import MailClient from "./MailClient";
import MailAccountsAdmin, { type MailProfile } from "./MailAccountsAdmin";
import {
  isMailSchemaMissing,
  MAIL_LIST_COLUMNS,
  type MailAccount,
  type MailListItem,
} from "./mail";

export default async function MailPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const sp = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, name, role")
    .eq("id", user.id)
    .single();
  if (!profile) redirect("/login");

  const isMaster = profile.role === "master";
  const tab = isMaster && sp.tab === "accounts" ? "accounts" : "mailbox";

  const { data: accountRow, error: accountError } = await supabase
    .from("mail_accounts")
    .select("*")
    .eq("profile_id", user.id)
    .maybeSingle();

  const schemaMissing = isMailSchemaMissing(accountError);
  const account = (accountRow ?? null) as MailAccount | null;

  let messages: MailListItem[] = [];
  let messagesError: string | null = null;
  if (account && account.active && tab === "mailbox") {
    const { data, error } = await supabase
      .from("mail_messages")
      .select(MAIL_LIST_COLUMNS)
      .eq("account_id", account.id)
      .order("mail_at", { ascending: false })
      .limit(500);
    if (error) messagesError = error.message;
    else messages = (data ?? []) as unknown as MailListItem[];
  }

  let accounts: MailAccount[] = [];
  let profiles: MailProfile[] = [];
  let adminError: string | null = null;
  if (isMaster && tab === "accounts" && !schemaMissing) {
    const [accRes, profRes] = await Promise.all([
      supabase.from("mail_accounts").select("*").order("address"),
      supabase.from("profiles").select("id, name, team").order("name"),
    ]);
    if (accRes.error) adminError = accRes.error.message;
    accounts = (accRes.data ?? []) as MailAccount[];
    profiles = (profRes.data ?? []) as MailProfile[];
  }

  const tabClass = (active: boolean) =>
    `px-3 py-1.5 text-sm rounded-lg border ${
      active
        ? "bg-slate-900 text-white border-slate-900"
        : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
    }`;

  let body: React.ReactNode;
  if (schemaMissing) {
    body = (
      <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
        사내 메일 마이그레이션(supabase/167)이 아직 적용되지 않았습니다.
      </div>
    );
  } else if (accountError) {
    body = (
      <div className="text-red-500 text-sm">
        데이터를 불러오지 못했습니다: {accountError.message}
      </div>
    );
  } else if (tab === "accounts") {
    body = adminError ? (
      <div className="text-red-500 text-sm">데이터를 불러오지 못했습니다: {adminError}</div>
    ) : (
      <MailAccountsAdmin accounts={accounts} profiles={profiles} />
    );
  } else if (!account) {
    body = (
      <div className="rounded-lg border border-slate-200 bg-white px-6 py-10 text-center text-sm text-slate-500">
        아직 메일 주소가 없습니다. 마스터에게 요청하세요.
      </div>
    );
  } else if (!account.active) {
    body = (
      <div className="rounded-lg border border-slate-200 bg-white px-6 py-10 text-center text-sm text-slate-500">
        사용이 중지된 메일 주소입니다. 마스터에게 문의하세요.
      </div>
    );
  } else if (messagesError) {
    body = (
      <div className="text-red-500 text-sm">데이터를 불러오지 못했습니다: {messagesError}</div>
    );
  } else {
    body = <MailClient account={account} messages={messages} myName={profile.name} />;
  }

  return (
    <div className="flex flex-col h-screen p-6 gap-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">사내 메일</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {account ? account.address : "회사 메일 주소로 메일을 주고받습니다."}
          </p>
        </div>
        {isMaster && (
          <div className="flex gap-2">
            <Link href="/mail" className={tabClass(tab === "mailbox")}>
              메일함
            </Link>
            <Link href="/mail?tab=accounts" className={tabClass(tab === "accounts")}>
              주소 관리
            </Link>
          </div>
        )}
      </div>
      {!isMailConfigured() && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          메일 발송·수신 설정(Resend)이 아직 연결되지 않았습니다.
        </div>
      )}
      <div className="flex-1 min-h-0 flex flex-col">{body}</div>
    </div>
  );
}
