import nextEnv from "@next/env";
import { QdrantClient } from "@qdrant/js-client-rest";

const { loadEnvConfig } = nextEnv;

const COLLECTION = "code_chunks";
const silentLogger = { error() {}, warn() {}, info() {}, log() {} };

// Load the same local Next.js environment files used by the application.
// Nothing from the environment is printed by this script.
loadEnvConfig(process.cwd(), true, silentLogger);

const missingVariables = ["QDRANT_URL", "QDRANT_API_KEY"].filter(
  (name) => !process.env[name]
);

if (missingVariables.length > 0) {
  console.error(JSON.stringify({
    collection: COLLECTION,
    error: "Missing required environment variable names",
    missingVariables,
  }, null, 2));
  process.exitCode = 1;
} else {
  const client = new QdrantClient({
    url: process.env.QDRANT_URL,
    apiKey: process.env.QDRANT_API_KEY,
  });

  const report = {
    collection: COLLECTION,
    observedAt: new Date().toISOString(),
    collectionInfo: { availability: "not queried" },
    collectionClusterInfo: { availability: "not queried" },
    clusterTelemetry: { availability: "not queried" },
  };

  function safeFailure(error) {
    return {
      availability: "unavailable",
      errorName: error instanceof Error ? error.name : "UnknownError",
      // Do not print error messages: SDK/network errors can contain request URLs.
      status: Number.isInteger(error?.status) ? error.status : undefined,
      code: typeof error?.code === "string" ? error.code : undefined,
    };
  }

  const [infoResult, clusterResult, telemetryResult] = await Promise.allSettled([
    client.getCollection(COLLECTION),
    client.collectionClusterInfo(COLLECTION),
    client.clusterTelemetry({ details_level: 2, per_collection: true }),
  ]);

  if (infoResult.status === "fulfilled") {
    const info = infoResult.value;
    const params = info.config?.params;
    report.collectionInfo = {
      availability: "available",
      status: info.status,
      optimizerStatus: info.optimizer_status,
      pointsCount: info.points_count ?? null,
      indexedVectorsCount: info.indexed_vectors_count ?? null,
      shardCount: params?.shard_number ?? null,
      replicationFactor: params?.replication_factor ?? null,
      writeConsistencyFactor: params?.write_consistency_factor ?? null,
      configuredReplicationSettings: {
        shardingMethod: params?.sharding_method ?? "not exposed by server",
        replicationFactor: params?.replication_factor ?? null,
        writeConsistencyFactor: params?.write_consistency_factor ?? null,
      },
    };
  } else {
    report.collectionInfo = safeFailure(infoResult.reason);
  }

  if (clusterResult.status === "fulfilled") {
    const cluster = clusterResult.value;
    report.collectionClusterInfo = {
      availability: "available",
      respondingPeerId: cluster.peer_id,
      shardCount: cluster.shard_count,
      localShards: cluster.local_shards.map((shard) => ({
        shardId: shard.shard_id,
        shardKey: shard.shard_key ?? null,
        pointCount: shard.points_count,
        state: shard.state,
      })),
      remoteShards: cluster.remote_shards.map((shard) => ({
        shardId: shard.shard_id,
        shardKey: shard.shard_key ?? null,
        peerId: shard.peer_id,
        state: shard.state,
      })),
      transfers: cluster.shard_transfers,
      reshardingOperations: cluster.resharding_operations ?? null,
    };
  } else {
    report.collectionClusterInfo = safeFailure(clusterResult.reason);
  }

  if (telemetryResult.status === "fulfilled") {
    const telemetry = telemetryResult.value;
    const collection = telemetry.collections?.[COLLECTION];
    const peers = telemetry.cluster?.peers;
    report.clusterTelemetry = {
      availability: "available",
      peerHealth: peers
        ? Object.entries(peers).map(([peerId, peer]) => ({
            peerId,
            responsive: peer.responsive,
            version: peer.details?.version ?? null,
            consensusRole: peer.details?.role ?? null,
            consensusThreadStatus: peer.details?.consensus_thread_status ?? null,
          }))
        : null,
      peerHealthAvailability: peers ? "available" : "not exposed in response",
      collectionTopology: collection
        ? {
            availability: "available",
            shards: Array.isArray(collection.shards)
              ? collection.shards.map((shard) => ({
                  shardId: shard.id,
                  shardKey: shard.key ?? null,
                  replicas: shard.replicas.map((replica) => ({
                    peerId: replica.peer_id,
                    state: replica.state,
                    status: replica.status ?? null,
                  })),
                }))
              : "not exposed by server",
            transfers: Array.isArray(collection.shard_transfers)
              ? collection.shard_transfers
              : "not exposed by server",
            reshardings: Array.isArray(collection.reshardings)
              ? collection.reshardings
              : "not exposed by server",
          }
        : {
            availability: "not exposed for collection in telemetry response",
            transfers: null,
            reshardings: null,
          },
    };
  } else {
    report.clusterTelemetry = safeFailure(telemetryResult.reason);
  }

  console.log(JSON.stringify(report, null, 2));
}
