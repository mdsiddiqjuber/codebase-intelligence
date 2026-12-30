import { redirect } from "next/navigation";
import { resolveProtectedPageAuth } from "@/lib/auth/routing";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function ProtectedRepositoriesLayout({
  children,
}: LayoutProps<"/repositories">) {
  const supabase = await createSupabaseServerClient();
  const auth = await resolveProtectedPageAuth("/repositories", async () => {
    const { data, error } = await supabase.auth.getUser();
    return { user: data.user, error };
  });
  if (auth.redirectTo) redirect(auth.redirectTo);
  return children;
}
