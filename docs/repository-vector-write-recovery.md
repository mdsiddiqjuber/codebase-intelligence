# Future recovery procedure for stranded repository vector-write registrations

> **Not enabled in the initial release.** The recovery API route is hard-disabled, and `20261222000300_repository_vector_write_recovery.sql` is kept outside `supabase/migrations` so a normal migration push cannot apply it. The initial live rollout is intended to include only migrations `20261222000100_safe_repository_deletion.sql` and `20261222000200_repository_vector_write_fence.sql`. Do not move or apply migration 003, or enable the route, without a separate reviewed release decision.

This describes a future manual, fail-closed recovery for a repository whose deletion is waiting on old rows in `repository_vector_write_registrations`. It does not resume ingestion and does not delete the repository record. If enabled in a future release, it must repeat repository-scoped Qdrant cleanup, verify that no points remain, and only then remove registrations for that repository.

## Prerequisites

1. This procedure is unavailable in the initial release. For a future reviewed release only, apply migrations `20261222000100_safe_repository_deletion.sql`, `20261222000200_repository_vector_write_fence.sql`, and then `supabase/future-migrations/20261222000300_repository_vector_write_recovery.sql` to the intended development database. Do not run this procedure against production without separate approval and an operational runbook.
2. A normal DELETE request must already have set the repository deletion marker and returned HTTP 409 because registrations remain.
3. Set a strong `REPOSITORY_DELETION_TOKEN` only in the server environment. The recovery endpoint requires that token; use HTTPS. Do not put the value in a URL, command history, source file, or logs.
4. Stop every application instance, local runtime, and worker that could process ingestion for the repository. Verify their processes and outstanding ingestion requests have ended. Keep them stopped during recovery, except for one controlled API instance used to call the recovery endpoint. Do not submit ingestion or resume requests to that instance.
5. Independently establish that no Qdrant write request for this repository is still being processed. A client timeout, expired database lease, or old registration timestamp is not proof. Use available Qdrant/operator telemetry or support to confirm in-flight writes have settled. If this cannot be established, stop; do not call recovery.

The RPC also refuses recovery when the repository has an unexpired processing lease. That database check is an additional guard; it does not replace the operator's external quiescence checks.

For a read-only development preflight, an administrator can confirm that rows remain and inspect active lease state:

```sql
select repository_id, count(*) as outstanding_registrations,
       min(registered_at) as oldest_registration,
       max(registered_at) as newest_registration
from public.repository_vector_write_registrations
where repository_id = 'REPOSITORY-UUID'::uuid
group by repository_id;

select id, status, lease_expires_at
from public.ingestion_jobs
where repository_id = 'REPOSITORY-UUID'::uuid
  and status = 'processing';
```

Do not infer quiescence from registration age or expired leases. The first query is diagnostic only; the endpoint/RPC rechecks the marker and live lease.

## Future recovery request (currently disabled)

The following route currently returns 404 in every environment. Do not call it during initial live testing. If a later reviewed release enables it, the request is:

`POST /api/repositories/{repositoryId}/deletion/recover-vector-writes`

Body:

```json
{
  "confirmWorkersStopped": true,
  "confirmQdrantRequestsDrained": true
}
```

PowerShell example (prompts without echoing the token; replace the host and repository UUID):

```powershell
$secureToken = Read-Host 'Deletion token' -AsSecureString
$tokenPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
try {
  $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPointer)
  $body = @{ confirmWorkersStopped = $true; confirmQdrantRequestsDrained = $true } | ConvertTo-Json -Compress
  Invoke-RestMethod -Method Post `
    -Uri 'https://YOUR-HOST/api/repositories/REPOSITORY-UUID/deletion/recover-vector-writes' `
    -Headers @{ 'x-repository-deletion-token' = $token } `
    -ContentType 'application/json' -Body $body
} finally {
  if ($tokenPointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPointer) }
  $token = $null
  $secureToken.Dispose()
}
```

On success, keep ingestion workers stopped and retry the ordinary `DELETE /api/repositories/{repositoryId}` request. That request performs its own repository-filtered cleanup and database finalization.

## Failure behavior and retry

- Missing confirmations, missing deletion marker, or an active unexpired ingestion lease: recovery is refused before vector cleanup.
- Qdrant cleanup error: registrations remain.
- Scroll verification error or any remaining repository point: registrations remain.
- Database error while clearing: the RPC transaction leaves registrations unchanged.
- Success: only rows with the requested `repository_id` are removed. Repeating recovery is safe; it cleans and verifies again and may clear zero rows.

Do not delete registration rows manually or clear them based on age. If Qdrant quiescence cannot be established, leave the repository marked for deletion and the registrations intact until an operator can establish it.

## Rollback limitations

Recovery is not reversible. It deletes the repository's Qdrant points and discards the uncertainty records after verification. The subsequent normal deletion permanently cascades the repository's database records. Neither operation restores data; recovery does not restore vectors or reactivate the repository. Preserve any required backup before proceeding.
