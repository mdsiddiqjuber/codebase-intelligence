import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { RepositoryChat } from "@/components/chat/repository-chat";
import {
  getRepositoryById,
  listRepositories,
} from "@/lib/repositories/queries";

export const dynamic = "force-dynamic";

export default async function RepositoryPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const [repository, repositories] = await Promise.all([
    getRepositoryById(id),
    listRepositories(),
  ]);

  if (!repository) {
    notFound();
  }

  return (
    <AppShell repositories={repositories}>
      <RepositoryChat repository={repository} />
    </AppShell>
  );
}
