const DEFAULT_W = 210;
const DEFAULT_H = 224;
const SHARED_W = 196;
const SHARED_H = 224;
const SHARED_GAP_X = 18;
const SHARED_GAP_Y = 16;
const SUB_GAP_X = 14;
const SUB_GAP_Y = 14;
const ROW_GAP_Y = 30;
const COLLAPSED_ROW_H = 68;
const STAGE_GAP_X = 88;
const SHARED_TO_BANKS_GAP_X = 160;
const BANK_GAP_X = 180;

const ROLE_ORDER = {
  identity: 0,
  costume: 1,
  scene: 2,
  composition: 3,
  lighting: 4,
  reference: 5,
};

function nodeWidth(node) {
  return Number(node.width || node.style?.width) || (node.data?.shared ? SHARED_W : DEFAULT_W);
}

function nodeHeight(node) {
  return Number(node.height || node.style?.height) || (node.data?.shared ? SHARED_H : DEFAULT_H);
}

/**
 * Lays out nodes within a single column cell of a shot row in a compact horizontal grid
 * so shots with multiple candidates or whitebox captures stay compact vertically.
 */
function measureCell(list, maxCols = 2) {
  if (!list.length) return { width: 0, height: 0, offsets: [] };
  const cols = Math.min(maxCols, list.length);
  const rows = Math.ceil(list.length / cols);
  const colWidths = new Array(cols).fill(0);
  const rowHeights = new Array(rows).fill(0);

  list.forEach((node, idx) => {
    const c = idx % cols;
    const r = Math.floor(idx / cols);
    colWidths[c] = Math.max(colWidths[c], nodeWidth(node));
    rowHeights[r] = Math.max(rowHeights[r], nodeHeight(node));
  });

  const colX = [];
  let cx = 0;
  for (let c = 0; c < cols; c++) {
    colX.push(cx);
    cx += colWidths[c] + (c < cols - 1 ? SUB_GAP_X : 0);
  }
  const rowY = [];
  let cy = 0;
  for (let r = 0; r < rows; r++) {
    rowY.push(cy);
    cy += rowHeights[r] + (r < rows - 1 ? SUB_GAP_Y : 0);
  }

  const offsets = list.map((node, idx) => ({
    node,
    dx: colX[idx % cols],
    dy: rowY[Math.floor(idx / cols)],
  }));

  return { width: cx, height: cy, offsets };
}

/**
 * Computes comfortable, non-overlapping 2D TapNow-style positions:
 * - Column 0 (left): shared master assets in balanced vertical sub-columns, sorted by barycenter.
 * - Columns 1..4 (right): shot pipelines arranged into balanced parallel banks when shotCount > 8
 *   (2 banks for 9..22 shots, 3 banks for 23..42 shots, 4 banks for 43+ shots) so large projects
 *   form a comfortable widescreen 2D board instead of a skinny 1:14 vertical strip!
 */
export function computeAutoLayout(nodes = [], edges = [], { collapsedShots = new Set() } = {}) {
  const collapsedSet = collapsedShots instanceof Set ? collapsedShots : new Set(collapsedShots || []);
  const positions = {};
  const rowBounds = {};
  const groupSizes = {};

  const sharedNodes = [];
  const shotOrder = [];
  const shotBuckets = new Map();

  for (const node of nodes) {
    if (node.data?.shared || node.data?.column === 0) {
      sharedNodes.push(node);
      continue;
    }
    const shotId = node.data?.shotId || '__orphan__';
    if (!shotBuckets.has(shotId)) {
      shotBuckets.set(shotId, [[], [], [], []]);
      shotOrder.push(shotId);
    }
    const col = Math.min(4, Math.max(1, Number(node.data?.column) || 1));
    shotBuckets.get(shotId)[col - 1].push(node);
  }

  // Measure each shot's 4 pipeline cells
  const shotLayouts = [];
  for (const shotId of shotOrder) {
    const cols = shotBuckets.get(shotId);
    const isCollapsed = collapsedSet.has(shotId);
    if (isCollapsed) {
      const promptNode = cols[0].find(n => n.type === 'shotPrompt') || cols[0][0];
      shotLayouts.push({
        shotId,
        isCollapsed: true,
        cols,
        promptNode,
        cells: null,
        colWidths: [224, 0, 0, 0],
        bandHeight: COLLAPSED_ROW_H,
      });
      continue;
    }
    const cells = cols.map(list => measureCell(list, 2));
    const colWidths = cells.map((cell, idx) => Math.max(cell.width, idx === 0 ? 224 : idx === 3 ? 224 : 210));
    const bandHeight = Math.max(184, ...cells.map(c => c.height));
    shotLayouts.push({ shotId, isCollapsed: false, cols, promptNode: null, cells, colWidths, bandHeight });
  }

  // Choose number of parallel shot banks so the board stays roughly widescreen (never a skinny vertical noodle)
  const totalShots = shotLayouts.length;
  const numBanks = totalShots <= 8 ? 1 : totalShots <= 22 ? 2 : totalShots <= 42 ? 3 : 4;
  const shotsPerBank = Math.floor(totalShots / numBanks);
  const extraShots = totalShots % numBanks;

  // Measure width & height of each bank independently so wide multi-candidate shots don't stretch unrelated banks
  const banks = [];
  let maxBankHeight = 0;
  let offset = 0;
  for (let b = 0; b < numBanks; b++) {
    const end = offset + shotsPerBank + (b < extraShots ? 1 : 0);
    const slice = shotLayouts.slice(offset, end);
    offset = end;
    if (!slice.length) continue;
    const bankColWidths = [224, 210, 210, 224];
    let bankHeight = 0;
    for (const row of slice) {
      for (let c = 0; c < 4; c++) {
        bankColWidths[c] = Math.max(bankColWidths[c], row.colWidths[c]);
      }
      bankHeight += row.bandHeight + ROW_GAP_Y;
    }
    if (bankHeight > 0) bankHeight -= ROW_GAP_Y;
    maxBankHeight = Math.max(maxBankHeight, bankHeight);
    const bankWidth = bankColWidths.reduce((a, w) => a + w, 0) + STAGE_GAP_X * 3;
    banks.push({ slice, bankColWidths, bankWidth, bankHeight });
  }

  // Size Col 0 shared asset bank to harmonize with maxBankHeight
  const sharedCount = sharedNodes.length;
  const targetSharedHeight = Math.max(maxBankHeight, 920);
  const sharedSubCols = sharedCount === 0
    ? 0
    : Math.min(4, Math.max(1, Math.ceil((sharedCount * (SHARED_H + SHARED_GAP_Y)) / targetSharedHeight)));
  const sharedBankWidth = sharedSubCols > 0
    ? sharedSubCols * SHARED_W + (sharedSubCols - 1) * SHARED_GAP_X
    : 0;

  const firstBankX = sharedSubCols > 0 ? sharedBankWidth + SHARED_TO_BANKS_GAP_X : 0;

  // Compute reference colX for the first bank (kept in return value for tests/callers)
  const firstWidths = banks[0]?.bankColWidths || [224, 210, 210, 224];
  const colX = [
    0,
    firstBankX,
    firstBankX + firstWidths[0] + STAGE_GAP_X,
    firstBankX + firstWidths[0] + STAGE_GAP_X + firstWidths[1] + STAGE_GAP_X,
    firstBankX + firstWidths[0] + STAGE_GAP_X + firstWidths[1] + STAGE_GAP_X + firstWidths[2] + STAGE_GAP_X,
  ];

  // Lay out each bank left-to-right
  const nodeCenterY = new Map();
  let bankCursorX = firstBankX;

  for (const bank of banks) {
    const bColX = [
      bankCursorX,
      bankCursorX + bank.bankColWidths[0] + STAGE_GAP_X,
      bankCursorX + bank.bankColWidths[0] + STAGE_GAP_X + bank.bankColWidths[1] + STAGE_GAP_X,
      bankCursorX + bank.bankColWidths[0] + STAGE_GAP_X + bank.bankColWidths[1] + STAGE_GAP_X + bank.bankColWidths[2] + STAGE_GAP_X,
    ];

    let currentY = 0;
    for (const row of bank.slice) {
      const { shotId, isCollapsed, cols, promptNode, cells, bandHeight } = row;
      rowBounds[shotId] = { x: Math.round(bankCursorX), y: Math.round(currentY), width: Math.round(bank.bankWidth), height: Math.round(bandHeight) };
      groupSizes[`shot:${shotId}`] = { width: Math.round(bank.bankWidth), height: Math.round(bandHeight) };

      if (isCollapsed) {
        if (promptNode) {
          positions[promptNode.id] = { x: Math.round(bColX[0]), y: Math.round(currentY) };
          nodeCenterY.set(promptNode.id, currentY + bandHeight / 2);
        }
        cols.forEach((list, cIdx) => {
          for (const n of list) {
            if (positions[n.id]) continue;
            positions[n.id] = { x: Math.round(bColX[cIdx]), y: Math.round(currentY) };
            nodeCenterY.set(n.id, currentY + bandHeight / 2);
          }
        });
        currentY += bandHeight + ROW_GAP_Y;
        continue;
      }

      cells.forEach((cell, cIdx) => {
        if (!cell.offsets.length) return;
        const topPad = Math.max(0, Math.floor((bandHeight - cell.height) / 2));
        for (const { node, dx, dy } of cell.offsets) {
          const x = bColX[cIdx] + dx;
          const y = currentY + topPad + dy;
          positions[node.id] = { x: Math.round(x), y: Math.round(y) };
          nodeCenterY.set(node.id, y + nodeHeight(node) / 2);
        }
      });

      currentY += bandHeight + ROW_GAP_Y;
    }

    bankCursorX += bank.bankWidth + BANK_GAP_X;
  }

  // Sort shared master assets by barycenter Y of connected nodes to minimize edge crossings
  const targetsBySource = new Map();
  for (const edge of edges) {
    if (!targetsBySource.has(edge.source)) targetsBySource.set(edge.source, []);
    targetsBySource.get(edge.source).push(edge.target);
  }

  const rankedShared = sharedNodes.map((node, index) => {
    const targets = targetsBySource.get(node.id) || [];
    const ys = targets.map(t => nodeCenterY.get(t)).filter(v => Number.isFinite(v));
    const hasEdges = ys.length > 0;
    const barycenter = hasEdges ? ys.reduce((a, b) => a + b, 0) / ys.length : Infinity;
    const roleRank = ROLE_ORDER[node.data?.role] ?? 9;
    return { node, index, hasEdges, barycenter, roleRank };
  });

  rankedShared.sort((a, b) => {
    if (a.hasEdges !== b.hasEdges) return a.hasEdges ? -1 : 1;
    if (a.hasEdges && b.hasEdges && Math.abs(a.barycenter - b.barycenter) > 1) {
      return a.barycenter - b.barycenter;
    }
    if (a.roleRank !== b.roleRank) return a.roleRank - b.roleRank;
    return a.index - b.index;
  });

  const rowsPerSubCol = sharedSubCols > 0 ? Math.ceil(rankedShared.length / sharedSubCols) : 0;
  rankedShared.forEach((entry, idx) => {
    const subCol = rowsPerSubCol > 0 ? Math.floor(idx / rowsPerSubCol) : 0;
    const subRow = rowsPerSubCol > 0 ? idx % rowsPerSubCol : idx;
    const w = nodeWidth(entry.node);
    const x = subCol * (SHARED_W + SHARED_GAP_X) + Math.round((SHARED_W - w) / 2);
    const y = subRow * (SHARED_H + SHARED_GAP_Y);
    positions[entry.node.id] = { x: Math.round(x), y: Math.round(y) };
  });

  return { positions, rowBounds, groupSizes, colX, numBanks };
}
