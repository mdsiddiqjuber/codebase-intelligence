import { redirect } from "next/navigation";
import { resolveProtectedPageAuth } from "@/lib/auth/routing";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function ProtectedDashboardLayout({
  children,
}: LayoutProps<"/dashboard">) {
  const supabase = await createSupabaseServerClient();
  const auth = await resolveProtectedPageAuth("/dashboard", async () => {
    const { data, error } = await supabase.auth.getUser();
    return { user: data.user, error };
  });
  if (auth.redirectTo) redirect(auth.redirectTo);
  return children;
}
