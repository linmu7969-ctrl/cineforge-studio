import test from 'node:test';
import assert from 'node:assert/strict';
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
const project = { id: 'project', name: '测试项目', layout: {} };
const byId = (graph, id) => graph.nodes.find(node => node.id === id);

test('renders unique Col-0 shared master assets wired across shots without cloning them inside shots', () => {
  const assets = ['shared', 'unused', 'a-scene', 'a-actor', 'b-scene', 'b-actor'].map(id => image(id));
  const graph = buildProjectGraph({
    project,
    assets,
    shots: [
      shot('a', { references: [{ ...image('shared'), usageRole: 'identity' }] }),
      shot('b', { references: [{ ...image('shared'), usageRole: 'identity' }] }),
    ],
  });
  assert.equal(graph.shotCount, 2);
  assert.equal(graph.linkedAssets, 5);
  assert.deepEqual(
    graph.nodes.filter(node => node.data.shared).map(node => node.id),
    ['shared:asset:shared', 'shared:asset:unused'],
  );
  assert.equal(byId(graph, 'shared:asset:shared').data.usageCount, 2);
  assert.equal(byId(graph, 'shared:asset:shared').data.image, '/api/assets/shared/content');
  assert.ok(!byId(graph, 'shot:a:asset:shared'), 'shared asset must not be cloned inside shot a');
  assert.ok(!byId(graph, 'shot:b:asset:shared'), 'shared asset must not be cloned inside shot b');
  assert.ok(graph.edges.some(e => e.source === 'shared:asset:shared' && e.target === 'shot:a:prompt' && e.data.edgeKind === 'ref'));
  assert.ok(graph.edges.some(e => e.source === 'shared:asset:shared' && e.target === 'shot:b:prompt' && e.data.edgeKind === 'ref'));
});

test('uses flat 5-column stable IDs, cross-shot Bezier edges, and no shotGroup wrappers', () => {
  const assets = ['identity', 'scene-ref', 'a-scene', 'a-actor', 'b-scene', 'b-actor'].map(id => image(id));
  const references = [{ ...image('identity'), usageRole: 'identity' }, { ...image('scene-ref'), usageRole: 'scene' }];
  const graph = buildProjectGraph({
    project,
    assets,
    shots: ['a', 'b'].map(id => shot(id, {
      references,
      runs: [{ id: `${id}-run`, kind: 'scene', status: 'completed', resultAssetId: `${id}-scene`, inputs: { references } }],
    })),
  });
  const ids = graph.nodes.map(node => node.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(graph.nodes.filter(n => n.type === 'shotGroup').length, 0);
  assert.equal(graph.nodes.filter(n => n.parentId).length, 0);

  for (const edge of graph.edges) {
    assert.ok(ids.includes(edge.source) && ids.includes(edge.target));
    assert.equal(edge.type, 'default');
  }
  assert.ok(graph.edges.some(edge => edge.source === 'shared:asset:scene-ref' && edge.target === 'shot:a:asset:a-scene' && edge.data.edgeKind === 'ref'));
  assert.ok(!graph.edges.some(edge => edge.source === 'shared:asset:identity' && edge.target === 'shot:a:asset:a-scene'));
  assert.equal(byId(graph, 'shot:a:prompt').data.title, '镜头 a');
  assert.equal(byId(graph, 'shot:a:prompt').data.shotCode, 'S01');
  assert.equal(byId(graph, 'shot:a:asset:a-scene').data.stage, 'scene');
});

test('preserves Blender and both providers actual media URLs and glowing video edges', () => {
  const assets = ['a-scene', 'a-actor', 'camera', 'top'].map(id => image(id));
  const box = { revision: 4, snapshot: { camera: 'Camera', objects: [{ name: 'Camera', lens: 35 }], tracks: { Camera: [{ frame: 1 }] } } };
  const sequence = {
    id: 'seq',
    sceneVersion: 2,
    whiteboxRevision: 4,
    videoMode: 'first',
    sceneApproved: true,
    actorApproved: true,
    scene: { first: 'a-scene' },
    actor: { first: 'a-actor' },
    bundle: { frames: [{ frame: 1, slot: 'first', cameraAssetId: 'camera', topAssetId: 'top' }] },
  };
  const graph = buildProjectGraph({
    project,
    assets,
    shots: [shot('a', {
      box,
      sequence,
      jobs: [{
        id: 'same',
        status: 'completed',
        sequenceId: 'seq',
        inputs: { sceneVersion: 2, whiteboxRevision: 4, firstAssetId: 'a-actor' },
        outputs: [{ mime: 'image/png' }, { mime: 'video/mp4' }],
        cameraControl: { frames: 1 },
      }],
      wan3Jobs: [{
        id: 'same',
        status: 'completed',
        mode: 'reference',
        sceneVersion: 2,
        whiteboxRevision: 4,
        assets: [{ id: 'a-actor' }],
        videoUrl: '/api/wan3/jobs/same/video',
        referenceUrl: '/api/wan3/jobs/same/reference',
        reference: { frameCount: 121 },
      }],
    })],
  });
  assert.equal(byId(graph, 'shot:a:asset:camera').data.image, '/api/assets/camera/content');
  assert.equal(byId(graph, 'shot:a:asset:camera').data.view, 'sequence');
  assert.equal(byId(graph, 'shot:a:video:same').data.video, '/api/video/jobs/same/outputs/1');
  assert.equal(byId(graph, 'shot:a:control:same').data.video, '/api/video/jobs/same/control');
  assert.equal(byId(graph, 'shot:a:wan3:same').data.video, '/api/wan3/jobs/same/video');
  assert.equal(byId(graph, 'shot:a:wan3-reference:same').data.video, '/api/wan3/jobs/same/reference');
  assert.equal(byId(graph, 'shot:a:wan3:same').data.view, 'wan3');
  assert.equal(byId(graph, 'shot:a:wan3:same').data.state, 'ready');
  assert.ok(graph.edges.some(edge => edge.source === 'shot:a:asset:a-actor' && edge.target === 'shot:a:wan3:same' && edge.data.edgeKind === 'video' && edge.className.includes('edge-video-glow')));
  assert.ok(graph.edges.some(edge => edge.source === 'shot:a:wan3-reference:same' && edge.target === 'shot:a:wan3:same' && edge.data.edgeKind === 'video'));
  assert.ok(!byId(graph, 'shot:a:video-missing'));
});

test('a current Wan video satisfies video output without a ComfyUI job', () => {
  const graph = buildProjectGraph({
    project,
    assets: ['a-scene', 'a-actor'].map(id => image(id)),
    shots: [shot('a', {
      wan3Jobs: [{
        id: 'wan',
        status: 'completed',
        mode: 'frames',
        sceneVersion: 2,
        whiteboxRevision: null,
        assetIds: ['a-actor'],
        videoUrl: '/api/wan3/jobs/wan/video',
      }],
    })],
  });
  assert.ok(!byId(graph, 'shot:a:video-missing'));
  assert.equal(byId(graph, 'shot:a:prompt').data.state, 'ready');
});

test('historical Wan inputs stay visible and become stale after scene, source or whitebox changes', () => {
  const job = {
    id: 'wan',
    status: 'completed',
    mode: 'reference',
    sceneVersion: 2,
    whiteboxRevision: 4,
    assets: [{ id: 'a-actor', sha256: 'original' }],
    videoUrl: '/api/wan3/jobs/wan/video',
  };
  const assets = [image('a-scene'), image('a-actor', { sha256: 'original' }), image('new-actor')];
  for (const changed of [
    { sceneVersion: 3, box: { revision: 4 } },
    { actorAssetId: 'new-actor', box: { revision: 4 } },
    { box: { revision: 5 } },
  ]) {
    const graph = buildProjectGraph({ project, assets, shots: [shot('a', { wan3Jobs: [job], ...changed })] });
    assert.equal(byId(graph, 'shot:a:wan3:wan').data.state, 'stale');
    assert.equal(byId(graph, 'shot:a:wan3:wan').data.video, '/api/wan3/jobs/wan/video');
    assert.ok(byId(graph, 'shot:a:video-missing'));
  }
  const graph = buildProjectGraph({
    project,
    assets: assets.map(asset => (asset.id === 'a-actor' ? { ...asset, sha256: 'changed' } : asset)),
    shots: [shot('a', { wan3Jobs: [job], box: { revision: 4 } })],
  });
  assert.equal(byId(graph, 'shot:a:wan3:wan').data.state, 'stale');
});

test('archived references stay readable with archived flag when used by a shot, while unused archived assets and archived shots stay hidden', () => {
  const archived = image('archived', { deletedAt: '2026-11-15T00:00:00Z' });
  const graph = buildProjectGraph({
    project,
    assets: [archived, image('unused-archived', { deletedAt: '2026-11-15' })],
    shots: [
      shot('a', { references: [{ ...archived, usageRole: 'identity' }] }),
      shot('gone', { deletedAt: '2026-11-15' }),
    ],
  });
  assert.equal(graph.shotCount, 1);
  assert.ok(!byId(graph, 'shared:asset:unused-archived'));
  const used = byId(graph, 'shared:asset:archived').data;
  assert.equal(used.image, '/api/assets/archived/content');
  assert.equal(used.archived, true);
  assert.match(`${used.status} ${used.note}`, /已移入回收站/);
});

test('keeps old GPT and stale sequence images in their own shot rather than the shared area', () => {
  const assets = ['a-scene', 'a-actor', 'old-scene', 'old-sequence', 'whitebox-export'].map(id => image(
    id,
    id === 'whitebox-export' ? { role: 'composition', provenance: { source: 'blender-whitebox', shotId: 'a', whiteboxRevision: 2 } } : {},
  ));
  const graph = buildProjectGraph({
    project,
    assets,
    shots: [shot('a', {
      box: { revision: 4 },
      runs: [{ id: 'old-run', kind: 'scene', status: 'completed', resultAssetId: 'old-scene', inputs: { shot: { sceneVersion: 1 }, references: [] } }],
      sequence: { id: 'old-seq', sceneVersion: 1, whiteboxRevision: 2, videoMode: 'first', actor: { first: 'old-sequence' }, scene: {}, bundle: { frames: [] } },
    })],
  });
  assert.equal(byId(graph, 'shot:a:asset:old-scene').data.state, 'stale');
  assert.equal(byId(graph, 'shot:a:asset:old-sequence').data.state, 'stale');
  assert.equal(byId(graph, 'shot:a:asset:whitebox-export').data.view, 'whitebox');
  assert.ok(!graph.nodes.some(node => node.id.startsWith('shared:asset:')));
});

test('source read failures are unknown and cannot claim missing assets or a complete shot', () => {
  const graph = buildProjectGraph({
    project,
    assets: [],
    shots: [shot('a', {
      sceneAssetId: null,
      actorAssetId: null,
      errors: { references: 'offline', runs: 'offline', box: 'offline', sequence: 'offline', jobs: 'offline', wan3Jobs: 'offline' },
    })],
  });
  assert.equal(byId(graph, 'shot:a:prompt').data.state, 'unknown');
  for (const id of ['whitebox-summary', 'video-missing', 'scene-missing:current', 'actor-missing:current']) {
    const data = byId(graph, `shot:a:${id}`).data;
    assert.equal(data.state, 'unknown');
    assert.match(data.status, /读取失败|未知/);
  }
  for (const source of ['references', 'runs', 'box', 'sequence', 'jobs', 'wan3Jobs']) {
    assert.ok(graph.nodes.some(node => node.data.source === source && node.data.state === 'unknown'));
  }
});

test('a failed whitebox read cannot call a retained Wan camera snapshot stale', () => {
  const graph = buildProjectGraph({
    project,
    assets: [image('a-actor')],
    shots: [shot('a', {
      errors: { box: 'offline' },
      wan3Jobs: [{
        id: 'wan',
        status: 'completed',
        mode: 'reference',
        sceneVersion: 2,
        whiteboxRevision: 4,
        assetIds: ['a-actor'],
        videoUrl: '/api/wan3/jobs/wan/video',
      }],
    })],
  });
  assert.equal(byId(graph, 'shot:a:wan3:wan').data.state, 'unknown');
  assert.equal(byId(graph, 'shot:a:wan3:wan').data.video, '/api/wan3/jobs/wan/video');
});

test('retained Comfy camera snapshots are unknown when the current whitebox cannot be read', () => {
  const graph = buildProjectGraph({
    project,
    assets: [image('a-actor')],
    shots: [shot('a', {
      errors: { box: 'offline' },
      jobs: [{
        id: 'comfy',
        status: 'completed',
        inputs: { sceneVersion: 2, assetId: 'a-actor', motionJson: { camera: 'Camera' } },
        cameraControl: { frames: 121 },
        outputs: [{ mime: 'video/mp4' }],
      }],
    })],
  });
  assert.equal(byId(graph, 'shot:a:video:comfy').data.state, 'unknown');
  assert.equal(byId(graph, 'shot:a:control:comfy').data.state, 'unknown');
});

test('Wan identity input stays in the shared reference area and recovery statuses stay visible', () => {
  const graph = buildProjectGraph({
    project,
    assets: [image('identity'), image('a-actor')],
    shots: [shot('a', {
      references: [{ ...image('identity'), usageRole: 'identity' }],
      wan3Jobs: [
        { id: 'preparing', status: 'preparing', mode: 'frames', sceneVersion: 2, assetIds: ['a-actor'] },
        { id: 'recover', status: 'archive_failed', mode: 'frames', sceneVersion: 2, assetIds: ['identity'] },
      ],
    })],
  });
  assert.ok(byId(graph, 'shared:asset:identity'));
  assert.equal(byId(graph, 'shot:a:wan3:preparing').data.state, 'running');
  assert.equal(byId(graph, 'shot:a:wan3:recover').data.state, 'waiting');
  assert.match(byId(graph, 'shot:a:wan3:recover').data.status, /归档失败/);
});

test('missing historical source records cannot be marked ready by their task metadata', () => {
  const graph = buildProjectGraph({
    project,
    assets: [],
    shots: [shot('a', {
      runs: [{ id: 'old', kind: 'scene', status: 'completed', resultAssetId: 'lost-image', inputs: { references: [] } }],
    })],
  });
  assert.equal(byId(graph, 'shot:a:asset:lost-image').data.state, 'missing');
  assert.equal(byId(graph, 'shot:a:asset:lost-image').data.image, null);
});

test('changed sequence source images make a Comfy result historical even while the sequence ID is unchanged', () => {
  const graph = buildProjectGraph({
    project,
    assets: ['a-scene', 'a-actor', 'new-actor'].map(id => image(id)),
    shots: [shot('a', {
      box: { revision: 4, snapshot: {} },
      sequence: {
        id: 'seq',
        sceneVersion: 2,
        whiteboxRevision: 4,
        videoMode: 'first',
        actorApproved: true,
        sceneApproved: true,
        actor: { first: 'new-actor' },
        scene: { first: 'a-scene' },
        bundle: { frames: [] },
      },
      jobs: [{
        id: 'old',
        sequenceId: 'seq',
        status: 'completed',
        inputs: { sceneVersion: 2, whiteboxRevision: 4, assetId: 'a-actor' },
        outputs: [{ mime: 'video/mp4' }],
      }],
    })],
  });
  assert.equal(byId(graph, 'shot:a:video:old').data.state, 'stale');
  assert.ok(byId(graph, 'shot:a:video-missing'));
  assert.equal(byId(graph, 'shot:a:prompt').data.state, 'waiting');
});

test('whitebox exports have unknown freshness when the whitebox source read fails', () => {
  const graph = buildProjectGraph({
    project,
    assets: [image('export', { provenance: { source: 'blender-whitebox', shotId: 'a', whiteboxRevision: 4 } })],
    shots: [shot('a', { errors: { box: 'offline' } })],
  });
  assert.equal(byId(graph, 'shot:a:asset:export').data.state, 'unknown');
});

test('an empty project remains empty and source inputs are not mutated', () => {
  const input = { project, assets: [], shots: [] };
  const before = structuredClone(input);
  assert.deepEqual(buildProjectGraph(input), { nodes: [], edges: [], linkedAssets: 0, shotCount: 0, sharedCount: 0 });
  assert.deepEqual(input, before);
  const full = { project, assets: [image('a-scene'), image('a-actor')], shots: [shot('a')] };
  const snapshot = structuredClone(full);
  buildProjectGraph(full);
  assert.deepEqual(full, snapshot);
});
