import { AIAnalysisRunner } from "./_components/ai-analysis-runner";
import { redirect } from "next/navigation";
import { getVerifiedRequestUser } from "@/lib/request-auth";
import { AppShell } from "./_components/app-shell";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getVerifiedRequestUser();
  const error = user ? null : "missing_verified_user";
  if (error || !user) {
    redirect("/login");
  }

  return <AppShell analysis={<AIAnalysisRunner key={user.id} />}>{children}</AppShell>;
}
