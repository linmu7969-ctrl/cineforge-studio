export interface CineForgePoint {
  x: number;
  y: number;
}

export interface CineForgeDimensions {
  width: number;
  height: number;
}

export interface CineForgeHostRect extends CineForgeDimensions {
  left: number;
  top: number;
}

export interface CineForgeViewport extends CineForgePoint {
  zoom: number;
}

export interface CineForgeHostCenterPlacement {
  clientCenter: CineForgePoint;
  flowCenter: CineForgePoint;
  nodePosition: CineForgePoint;
}

export interface CineForgeHostResizeCenterPlan {
  oldClientCenter: CineForgePoint;
  newClientCenter: CineForgePoint;
  flowAnchor: CineForgePoint;
  targetViewport: CineForgeViewport;
}

export type CineForgeViewportOwnership = "bootstrap" | "stable";

export interface CineForgeResponsiveViewportPlan {
  viewport: CineForgeViewport;
  ownership: CineForgeViewportOwnership;
  shouldWriteStore: boolean;
}

function isFinitePoint(point: CineForgePoint): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

export function isValidCineForgeViewport(viewport: CineForgeViewport): boolean {
  return (
    isFinitePoint(viewport) &&
    Number.isFinite(viewport.zoom) &&
    viewport.zoom >= 0.1 &&
    viewport.zoom <= 8
  );
}

function isValidDimensions(dimensions: CineForgeDimensions): boolean {
  return (
    Number.isFinite(dimensions.width) &&
    Number.isFinite(dimensions.height) &&
    dimensions.width > 0 &&
    dimensions.height > 0
  );
}

export function getCineForgeHostCenterClientPoint(
  hostRect: CineForgeHostRect,
): CineForgePoint | null {
  if (
    !Number.isFinite(hostRect.left) ||
    !Number.isFinite(hostRect.top) ||
    !isValidDimensions(hostRect)
  ) {
    return null;
  }

  return {
    x: hostRect.left + hostRect.width / 2,
    y: hostRect.top + hostRect.height / 2,
  };
}

export function getCineForgeNodePositionForFlowCenter(
  flowCenter: CineForgePoint,
  dimensions: CineForgeDimensions,
): CineForgePoint | null {
  if (!isFinitePoint(flowCenter) || !isValidDimensions(dimensions)) return null;

  return {
    x: flowCenter.x - dimensions.width / 2,
    y: flowCenter.y - dimensions.height / 2,
  };
}

export function getCineForgeViewportForFlowAtHostCenter(
  flowAnchor: CineForgePoint,
  hostRect: CineForgeHostRect,
  zoom: number,
): CineForgeViewport | null {
  const clientCenter = getCineForgeHostCenterClientPoint(hostRect);
  if (!clientCenter || !isFinitePoint(flowAnchor) || !Number.isFinite(zoom) || zoom <= 0) {
    return null;
  }

  return {
    x: hostRect.width / 2 - flowAnchor.x * zoom,
    y: hostRect.height / 2 - flowAnchor.y * zoom,
    zoom,
  };
}

export function planCineForgeHostResizeCenterPreservation(
  oldHostRect: CineForgeHostRect,
  oldViewport: CineForgeViewport,
  newHostRect: CineForgeHostRect,
): CineForgeHostResizeCenterPlan | null {
  const oldClientCenter = getCineForgeHostCenterClientPoint(oldHostRect);
  const newClientCenter = getCineForgeHostCenterClientPoint(newHostRect);
  if (
    !oldClientCenter ||
    !newClientCenter ||
    !isFinitePoint(oldViewport) ||
    !Number.isFinite(oldViewport.zoom) ||
    oldViewport.zoom <= 0
  ) {
    return null;
  }

  const flowAnchor = {
    x: (oldHostRect.width / 2 - oldViewport.x) / oldViewport.zoom,
    y: (oldHostRect.height / 2 - oldViewport.y) / oldViewport.zoom,
  };
  const targetViewport = getCineForgeViewportForFlowAtHostCenter(
    flowAnchor,
    newHostRect,
    oldViewport.zoom,
  );
  if (!targetViewport) return null;

  return {
    oldClientCenter,
    newClientCenter,
    flowAnchor,
    targetViewport,
  };
}

export function planCineForgeHostCenterPlacement(
  hostRect: CineForgeHostRect,
  flowCenter: CineForgePoint,
  dimensions: CineForgeDimensions,
): CineForgeHostCenterPlacement | null {
  const clientCenter = getCineForgeHostCenterClientPoint(hostRect);
  const nodePosition = getCineForgeNodePositionForFlowCenter(
    flowCenter,
    dimensions,
  );
  if (!clientCenter || !nodePosition) return null;

  return {
    clientCenter,
    flowCenter: { ...flowCenter },
    nodePosition,
  };
}

export function planCineForgeResponsiveViewportProjection(
  storedViewport: CineForgeViewport,
  bootstrapViewport: CineForgeViewport,
  ownership: CineForgeViewportOwnership,
): CineForgeResponsiveViewportPlan | null {
  if (!isValidCineForgeViewport(storedViewport)) return null;

  if (ownership === "stable") {
    return {
      viewport: { ...storedViewport },
      ownership,
      shouldWriteStore: false,
    };
  }

  if (!isValidCineForgeViewport(bootstrapViewport)) return null;

  return {
    viewport: { ...bootstrapViewport },
    ownership,
    shouldWriteStore: true,
  };
}

declare global {
  interface Window {
    __cineforge_plan_host_center_placement: typeof planCineForgeHostCenterPlacement;
    __cineforge_plan_host_resize_center_preservation: typeof planCineForgeHostResizeCenterPreservation;
    __cineforge_plan_responsive_viewport_projection: typeof planCineForgeResponsiveViewportProjection;
  }
}

if (typeof window !== "undefined") {
  window.__cineforge_plan_host_center_placement = planCineForgeHostCenterPlacement;
  window.__cineforge_plan_host_resize_center_preservation =
    planCineForgeHostResizeCenterPreservation;
  window.__cineforge_plan_responsive_viewport_projection =
    planCineForgeResponsiveViewportProjection;
}
