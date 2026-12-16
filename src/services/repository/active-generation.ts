import { getSupabaseAdmin } from "@/lib/supabase/admin";

export async function getActiveRepositoryGeneration(
  repositoryId: string
): Promise<string | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("repository_active_generations")
    .select("generation_id")
    .eq("repository_id", repositoryId)
    .maybeSingle();
  if (error) throw new Error("Failed to read active repository generation", { cause: error });
  return (data as unknown as { generation_id: string } | null)?.generation_id ?? null;
}
