export type CineForgeSelectionKind = "none" | "node" | "edge" | "mixed";

export type CineForgeSelectionRef =
  | { kind: "node"; id: string }
  | { kind: "edge"; id: string };

export interface CineForgeSelectionSnapshot {
  canvasId: string;
  nodeIds: string[];
  edgeIds: string[];
  kind: CineForgeSelectionKind;
  primary: CineForgeSelectionRef | null;
}

export interface CineForgeSelectionSnapshotInput {
  canvasId: string;
  availableNodeIds: readonly string[];
  availableEdgeIds: readonly string[];
  selectedNodeIds: readonly string[];
  selectedNodeId: string | null;
  selectedEdgeIds: readonly string[];
}

export type CineForgeBlockingForegroundSurface =
  | "follow-banner"
  | "shortcuts"
  | "canvas-dropdown"
  | "add-node"
  | "zoom-menu"
  | "share"
  | "notification"
  | "user-menu"
  | "character-editor"
  | "character-assets"
  | "primary-panel"
  | "storyboard-editor";

export interface CineForgeForegroundSurfaceSnapshot {
  isFollowingSession: boolean;
  isShortcutsPanelOpen: boolean;
  isCanvasDropdownOpen: boolean;
  isAddNodePanelOpen: boolean;
  isZoomMenuOpen: boolean;
  isSharePanelOpen: boolean;
  isNotificationOpen: boolean;
  isUserMenuOpen: boolean;
  activePrimaryPanel: string | null;
  isStoryboardEditorOpen: boolean;
  /* */
  characterAssetsId: string | null;
  /* */
  characterEditorId: string | null;
}

function uniqueAvailableIds(
  selectedIds: readonly string[],
  availableIds: ReadonlySet<string>,
): string[] {
  return Array.from(new Set(selectedIds)).filter((id) => availableIds.has(id));
}

export function captureCineForgeSelectionSnapshot(
  input: CineForgeSelectionSnapshotInput,
): CineForgeSelectionSnapshot {
  const availableNodeIds = new Set(input.availableNodeIds);
  const availableEdgeIds = new Set(input.availableEdgeIds);
  const nodeIds = uniqueAvailableIds(input.selectedNodeIds, availableNodeIds);
  const edgeIds = uniqueAvailableIds(input.selectedEdgeIds, availableEdgeIds);
  const selectedNodeId =
    input.selectedNodeId && nodeIds.includes(input.selectedNodeId)
      ? input.selectedNodeId
      : nodeIds.at(-1) ?? null;

  const kind: CineForgeSelectionKind =
    nodeIds.length > 0 && edgeIds.length > 0
      ? "mixed"
      : nodeIds.length > 0
        ? "node"
        : edgeIds.length > 0
          ? "edge"
          : "none";

  return {
    canvasId: input.canvasId,
    nodeIds,
    edgeIds,
    kind,
    primary: selectedNodeId
      ? { kind: "node", id: selectedNodeId }
      : edgeIds.length > 0
        ? { kind: "edge", id: edgeIds.at(-1) as string }
        : null,
  };
}

export function isCineForgeEditableCommandTarget(
  target: EventTarget | null,
): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      [
        "textarea",
        "select",
        "input:not([type='button']):not([type='submit']):not([type='reset']):not([type='checkbox']):not([type='radio']):not([type='range']):not([type='color']):not([type='file'])",
        "[contenteditable]:not([contenteditable='false'])",
        "[role='textbox']",
        "[role='searchbox']",
        "[role='combobox']",
        "[data-cineforge-editor-root]",
      ].join(", "),
    ),
  );
}

export function resolveCineForgeBlockingForegroundSurface(
  snapshot: CineForgeForegroundSurfaceSnapshot,
): CineForgeBlockingForegroundSurface | null {
  
  if (snapshot.isFollowingSession) return "follow-banner";
  
  if (snapshot.isStoryboardEditorOpen) return "storyboard-editor";
  if (snapshot.isShortcutsPanelOpen) return "shortcuts";
  if (snapshot.isCanvasDropdownOpen) return "canvas-dropdown";
  if (snapshot.isAddNodePanelOpen) return "add-node";
  if (snapshot.isZoomMenuOpen) return "zoom-menu";
  if (snapshot.isSharePanelOpen) return "share";
  if (snapshot.isNotificationOpen) return "notification";
  if (snapshot.isUserMenuOpen) return "user-menu";
  
  //   必须排在 `activePrimaryPanel` **之前** ⟹ Esc 先关资产视图、再关面板。
  
  if (snapshot.characterEditorId) return "character-editor";
  if (snapshot.characterAssetsId) return "character-assets";
  if (snapshot.activePrimaryPanel) return "primary-panel";
  return null;
}

export function isCineForgeCanvasCommandKey(event: KeyboardEvent): boolean {
  const modifier = event.metaKey || event.ctrlKey;
  return (
    event.key === "Delete" ||
    event.key === "Backspace" ||
    (modifier &&
      ["z", "y", "d", "0", "+", "=", "-"].includes(event.key.toLowerCase())) ||
    (!modifier &&
      !event.altKey &&
      ["g", "v", "h"].includes(event.key.toLowerCase())) ||
    (event.altKey && event.shiftKey && event.key.toLowerCase() === "f")
  );
}
