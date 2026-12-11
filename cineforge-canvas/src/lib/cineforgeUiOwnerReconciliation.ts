export type CineForgeUiOwnerKind =
  | "imagePreview"
  | "imageAnnotate"
  | "imageElementEdit"
  | "director";

export interface CineForgeUiOwnerIdentity {
  canvasId: string;
  nodeId: string;
}

export type CineForgeUiOwnerSnapshot = Partial<
  Record<CineForgeUiOwnerKind, CineForgeUiOwnerIdentity | null>
>;

export interface CineForgeUiOwnerReconciliationInput {
  activeCanvasId: string;
  activeNodeIds: readonly string[];
  owners: CineForgeUiOwnerSnapshot;
}

export interface CineForgeUiOwnerReconciliationResult {
  validOwners: CineForgeUiOwnerKind[];
  invalidOwners: CineForgeUiOwnerKind[];
}

const ownerKinds: CineForgeUiOwnerKind[] = [
  "imagePreview",
  "imageAnnotate",
  "imageElementEdit",
  "director",
];

export function reconcileCineForgeUiOwners(
  input: CineForgeUiOwnerReconciliationInput,
): CineForgeUiOwnerReconciliationResult {
  const activeNodeIds = new Set(input.activeNodeIds);
  const validOwners: CineForgeUiOwnerKind[] = [];
  const invalidOwners: CineForgeUiOwnerKind[] = [];

  for (const kind of ownerKinds) {
    const owner = input.owners[kind];
    if (!owner) continue;

    const isValid =
      owner.canvasId === input.activeCanvasId && activeNodeIds.has(owner.nodeId);
    if (isValid) validOwners.push(kind);
    else invalidOwners.push(kind);
  }

  return { validOwners, invalidOwners };
}

declare global {
  interface Window {
    __cineforge_reconcile_ui_owners: (
      input: CineForgeUiOwnerReconciliationInput,
    ) => CineForgeUiOwnerReconciliationResult;
  }
}

if (typeof window !== "undefined") {
  window.__cineforge_reconcile_ui_owners = reconcileCineForgeUiOwners;
}
