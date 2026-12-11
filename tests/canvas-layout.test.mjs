import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAutoLayout } from '../src/canvas-layout.mjs';
import { buildProjectGraph } from '../src/project-graph.mjs';

const image = (id, extra = {}) => ({ id, name: `${id}.png`, width: 1600, height: 900, role: 'reference', ...extra });
const shot = (id, extra = {}) => ({
  id,
  title: `镜头 ${id}`,
  sceneVersion: 2,
  approvedSceneVersion: 2,
  sceneAssetId: `${id}-scene`,
  actorAssetId: `${id}-actor`,
  status: 'completed',
  videoMode: 'first',
  references: [],
  runs: [],
  jobs: [],
  wan3Jobs: [],
  errors: {},
  ...extra,
});
const project = { id: 'p1', name: '排版测试项目', layout: {} };

test('computeAutoLayout produces non-overlapping 5-column positions with barycenter shared asset ordering', () => {
  const assets = ['shared-bottom', 'shared-top', 'a-scene', 'a-actor', 'b-scene', 'b-actor'].map(id => image(id));
  const graph = buildProjectGraph({
    project,
    assets,
    shots: [
      shot('a', { references: [{ ...image('shared-top'), usageRole: 'identity' }] }),
      shot('b', { references: [{ ...image('shared-bottom'), usageRole: 'scene' }] }),
    ],
  });

  const { positions, rowBounds, colX } = computeAutoLayout(graph.nodes, graph.edges);
  assert.ok(positions['shared:asset:shared-top']);
  assert.ok(positions['shared:asset:shared-bottom']);
  assert.ok(positions['shot:a:prompt']);
  assert.ok(positions['shot:b:prompt']);

  // Barycenter ordering puts shared-top (used by shot a) above shared-bottom (used by shot b)
  assert.ok(positions['shared:asset:shared-top'].y < positions['shared:asset:shared-bottom'].y);

  // Strict left-to-right column progression: Col 0 < Col 1 < Col 2 < Col 3 < Col 4
  assert.ok(positions['shared:asset:shared-top'].x < colX[1]);
  assert.ok(positions['shot:a:prompt'].x < positions['shot:a:asset:a-scene'].x);
  assert.ok(positions['shot:a:asset:a-scene'].x < positions['shot:a:asset:a-actor'].x);
  assert.ok(positions['shot:a:asset:a-actor'].x < positions['shot:a:video-missing'].x);

  // Shot b row sits strictly below shot a row
  assert.ok(rowBounds.b.y >= rowBounds.a.y + rowBounds.a.height);

  // No two nodes overlap
  for (let i = 0; i < graph.nodes.length; i++) {
    const a = graph.nodes[i];
    const pa = positions[a.id];
    assert.ok(Number.isFinite(pa.x) && Number.isFinite(pa.y));
    for (let j = i + 1; j < graph.nodes.length; j++) {
      const b = graph.nodes[j];
      const pb = positions[b.id];
      const overlapsX = pa.x < pb.x + b.width && pa.x + a.width > pb.x;
      const overlapsY = pa.y < pb.y + b.height && pa.y + a.height > pb.y;
      assert.ok(!(overlapsX && overlapsY), `nodes ${a.id} and ${b.id} overlap`);
    }
  }
});

test('computeAutoLayout collapses shot rows cleanly to compact height', () => {
  const assets = ['a-scene', 'a-actor', 'b-scene', 'b-actor'].map(id => image(id));
  const graph = buildProjectGraph({ project, assets, shots: [shot('a'), shot('b')] });
  const { rowBounds } = computeAutoLayout(graph.nodes, graph.edges, {
    collapsedShots: new Set(['a']),
  });
  assert.equal(rowBounds.a.height, 68);
  assert.ok(rowBounds.b.height >= 184);
  assert.ok(rowBounds.b.y >= rowBounds.a.y + 68);
});

for (const count of [9, 19, 50]) {
  test(`computeAutoLayout balances ${count} shots across non-overlapping banks`, () => {
    const shots = Array.from({ length: count }, (_, i) => shot(`s${i}`, {
      references: [{ ...image('shared'), usageRole: 'identity' }],
    }));
    const assets = [image('shared'), ...shots.flatMap(s => [image(s.sceneAssetId), image(s.actorAssetId)])];
    const graph = buildProjectGraph({ project, assets, shots });
    const { positions, rowBounds } = computeAutoLayout(graph.nodes, graph.edges);

    const bankSizes = new Map();
    for (const { x } of Object.values(rowBounds)) {
      bankSizes.set(x, (bankSizes.get(x) || 0) + 1);
    }
    assert.ok(bankSizes.size > 1);
    assert.ok(Math.max(...bankSizes.values()) - Math.min(...bankSizes.values()) <= 1);

    const bounds = graph.nodes.map(({ id, width, height }) => ({ id, ...positions[id], width, height }));
    for (const [index, a] of bounds.entries()) {
      assert.ok([a.x, a.y, a.width, a.height].every(Number.isFinite), a.id);
      for (const b of bounds.slice(index + 1)) {
        assert.ok(
          a.x + a.width <= b.x || b.x + b.width <= a.x ||
          a.y + a.height <= b.y || b.y + b.height <= a.y,
          `${a.id} overlaps ${b.id}`,
        );
      }
    }

    const width = Math.max(...bounds.map(b => b.x + b.width)) - Math.min(...bounds.map(b => b.x));
    const height = Math.max(...bounds.map(b => b.y + b.height)) - Math.min(...bounds.map(b => b.y));
    assert.ok(width / height >= 0.9 && width / height <= 2.8, `board aspect ratio is ${width / height}`);
  });
}

test('buildProjectGraph with collapseHistory folds stale candidates into primary nodes and preserves input immutability', () => {
  const assets = ['ref', 'scene-old', 'scene-cur', 'actor-old', 'actor-cur'].map(id => image(id));
  const input = {
    project,
    assets,
    shots: [
      shot('a', {
        sceneAssetId: 'scene-cur',
        actorAssetId: 'actor-cur',
        references: [{ ...image('ref'), usageRole: 'scene' }],
        runs: [
          { id: 'r-old', kind: 'scene', status: 'completed', resultAssetId: 'scene-old', createdAt: '2026-11-01', inputs: { shot: { sceneVersion: 1 }, references: [{ id: 'ref', usageRole: 'scene' }] } },
          { id: 'r-cur', kind: 'scene', status: 'completed', resultAssetId: 'scene-cur', createdAt: '2026-11-02', inputs: { shot: { sceneVersion: 2 }, references: [{ id: 'ref', usageRole: 'scene' }] } },
          { id: 'a-old', kind: 'actor', status: 'completed', resultAssetId: 'actor-old', createdAt: '2026-11-01', inputs: { shot: { sceneVersion: 1, sceneAssetId: 'scene-old' }, references: [] } },
          { id: 'a-cur', kind: 'actor', status: 'completed', resultAssetId: 'actor-cur', createdAt: '2026-11-02', inputs: { shot: { sceneVersion: 2, sceneAssetId: 'scene-cur' }, references: [] } },
        ],
      }),
    ],
  };
  const snapshot = structuredClone(input);
  const collapsed = buildProjectGraph(input, { collapseHistory: true });
  assert.deepEqual(input, snapshot);

  const byId = id => collapsed.nodes.find(n => n.id === id);
  assert.ok(!byId('shot:a:asset:scene-old'), 'old scene card should be folded');
  assert.ok(!byId('shot:a:asset:actor-old'), 'old actor card should be folded');
  const sceneNode = byId('shot:a:asset:scene-cur');
  const actorNode = byId('shot:a:asset:actor-cur');
  assert.equal(sceneNode.data.candidates.length, 2);
  assert.equal(actorNode.data.candidates.length, 2);
  assert.ok(collapsed.edges.some(e => e.source === 'shared:asset:ref' && e.target === 'shot:a:asset:scene-cur'));
});
