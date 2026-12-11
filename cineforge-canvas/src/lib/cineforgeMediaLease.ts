

// §9 and Slice B ("observable probe/preview/session leases; deterministic
// delay/fail/stale/duplicate outcomes; no provider/storage/network").
// Pure/instance-scoped only — no React, store, timer or network usage.

export type CineForgeMediaLeaseClass =
  | "LOCAL_BYTES"
  | "METADATA_PROBE_URL"
  | "PREVIEW_URL"
  | "SESSION_RESULT_URL"
  | "STABLE_ASSET_REFERENCE";

export type CineForgeMediaLeaseOwnerKind =
  | "INGRESS_OPERATION"
  | "PREVIEW_SURFACE"
  | "GRAPH_REFERENCE_REGISTRY"
  | "DIRECTOR_WORKSPACE"
  | "ASSET_REGISTRY";

export interface CineForgeMediaLease {
  leaseId: string;
  resourceId: string;
  resourceClass: CineForgeMediaLeaseClass;
  ownerKind: CineForgeMediaLeaseOwnerKind;
  ownerId: string;
  acquiredAt: number;
  transferredAt: number | null;
  releasedAt: number | null;
  releaseCount: number;
}

export type CineForgeMediaLeaseReleaseStatus =
  | "released"
  | "already-released"
  | "unknown";

export class CineForgeMediaLeaseLedger {
  private leases = new Map<string, CineForgeMediaLease>();
  private counter = 0;

  acquire(input: {
    resourceId: string;
    resourceClass: CineForgeMediaLeaseClass;
    ownerKind: CineForgeMediaLeaseOwnerKind;
    ownerId: string;
    at?: number;
  }): CineForgeMediaLease {
    this.counter += 1;
    const lease: CineForgeMediaLease = {
      leaseId: `lease-${this.counter}`,
      resourceId: input.resourceId,
      resourceClass: input.resourceClass,
      ownerKind: input.ownerKind,
      ownerId: input.ownerId,
      acquiredAt: input.at ?? 0,
      transferredAt: null,
      releasedAt: null,
      releaseCount: 0,
    };
    this.leases.set(lease.leaseId, lease);
    return lease;
  }

  /** Exactly-once semantics: releasedAt is set on the first release only;
   * repeat calls bump releaseCount but never resurrect or re-stamp. */
  release(leaseId: string, at = 0): CineForgeMediaLeaseReleaseStatus {
    const lease = this.leases.get(leaseId);
    if (!lease) return "unknown";
    lease.releaseCount += 1;
    if (lease.releasedAt !== null) return "already-released";
    lease.releasedAt = at;
    return "released";
  }

  transfer(
    leaseId: string,
    to: { ownerKind: CineForgeMediaLeaseOwnerKind; ownerId: string },
    at = 0,
  ): boolean {
    const lease = this.leases.get(leaseId);
    if (!lease || lease.releasedAt !== null || lease.transferredAt !== null) {
      return false;
    }
    lease.transferredAt = at;
    lease.ownerKind = to.ownerKind;
    lease.ownerId = to.ownerId;
    return true;
  }

  get(leaseId: string): CineForgeMediaLease | null {
    return this.leases.get(leaseId) ?? null;
  }

  /* */
  releaseForOwner(ownerId: string): number {
    let released = 0;
    for (const lease of this.leases.values()) {
      if (lease.ownerId === ownerId && lease.releasedAt === null) {
        this.release(lease.leaseId);
        released += 1;
      }
    }
    return released;
  }

  list(): readonly CineForgeMediaLease[] {
    return Array.from(this.leases.values());
  }
}

export interface CineForgeFakeLocator {
  locatorClass: "SESSION_RESULT_URL";
  renderUrl: string;
  contentFingerprint: string;
}

export type CineForgeFakeMaterializeOutcome =
  | { status: "materialized"; locator: CineForgeFakeLocator; leaseId: string }
  | { status: "duplicate"; locator: CineForgeFakeLocator }
  | { status: "failed"; reason: "MEDIA_MATERIALIZATION_FAILED" }
  | { status: "superseded"; reason: "MEDIA_ATTEMPT_SUPERSEDED" };

export interface CineForgeFakeMaterializerPlan {
  outcome: "ok" | "fail" | "stale";
  isOwnerCurrent?: () => boolean;
}

// Deterministic fake materializer: settle() is invoked manually by the
// caller (fixture/tests) — no timers, no provider, no storage. Duplicate
// content fingerprints resolve to the first locator instead of a second
// materialization.
export class CineForgeFakeMaterializer {
  private byFingerprint = new Map<string, CineForgeFakeLocator>();
  private counter = 0;

  constructor(private ledger: CineForgeMediaLeaseLedger) {}

  materialize(input: {
    canvasId: string;
    nodeId: string;
    contentFingerprint: string;
  }): (plan: CineForgeFakeMaterializerPlan) => CineForgeFakeMaterializeOutcome {
    const existing = this.byFingerprint.get(input.contentFingerprint);
    if (existing) {
      return () => ({ status: "duplicate", locator: existing });
    }
    return (plan: CineForgeFakeMaterializerPlan) => {
      if (plan.outcome === "stale") {
        return { status: "superseded", reason: "MEDIA_ATTEMPT_SUPERSEDED" };
      }
      if (plan.outcome === "fail") {
        return {
          status: "failed",
          reason: "MEDIA_MATERIALIZATION_FAILED",
        };
      }
      if (plan.isOwnerCurrent && !plan.isOwnerCurrent()) {
        return { status: "superseded", reason: "MEDIA_ATTEMPT_SUPERSEDED" };
      }
      this.counter += 1;
      const locator: CineForgeFakeLocator = {
        locatorClass: "SESSION_RESULT_URL",
        renderUrl: `blob:fixture-${this.counter}`,
        contentFingerprint: input.contentFingerprint,
      };
      this.byFingerprint.set(input.contentFingerprint, locator);
      const lease = this.ledger.acquire({
        resourceId: input.contentFingerprint,
        resourceClass: "SESSION_RESULT_URL",
        ownerKind: "INGRESS_OPERATION",
        ownerId: `${input.canvasId}/${input.nodeId}`,
      });
      return { status: "materialized", locator, leaseId: lease.leaseId };
    };
  }
}


// an estimate of the DECODED byte count from the base64 payload.
export function estimateCineForgeDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (!dataUrl.startsWith("data:") || comma === -1) return 0;
  const base64 = dataUrl.slice(comma + 1);
  if (base64.length === 0) return 0;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}


// limit — §8.2).
export const CINEFORGE_DIRECTOR_EXPORT_BUDGET_BYTES = 8 * 1024 * 1024;
