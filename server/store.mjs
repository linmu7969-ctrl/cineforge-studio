import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { validateCameraPath } from '../src/scene/camera-path.mjs';

const isoNow = () => new Date().toISOString();
const defaultProjectId = 'tunseng-default';
const referenceRoles = ['identity', 'costume', 'scene', 'composition', 'lighting'];

function withinDirectory(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

export const DEFAULT_MAX_CONCURRENT_RUNS = 3;
export const MIN_CONCURRENT_RUNS = 1;
export const MAX_CONCURRENT_RUNS = 8;
export const MAX_BATCH_COUNT = 8;

export function createStore({ root, maxConcurrentRuns = DEFAULT_MAX_CONCURRENT_RUNS }) {
  if (!root) throw new Error('缺少工作台数据目录');
  if (!Number.isInteger(maxConcurrentRuns) || maxConcurrentRuns < MIN_CONCURRENT_RUNS || maxConcurrentRuns > MAX_CONCURRENT_RUNS) {
    throw new Error(`并发上限须为 ${MIN_CONCURRENT_RUNS}–${MAX_CONCURRENT_RUNS} 的整数`);
  }
  const directory = resolve(root);
  const assetDirectory = join(directory, 'assets');
  mkdirSync(assetDirectory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'workbench.sqlite'));
  const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name);
  const existingShots = columns('shots'), existingAssets = columns('assets');
  if ((existingShots.length || existingAssets.length) &&
    (!existingShots.includes('project_id') || !existingAssets.includes('project_id') ||
      !existingShots.includes('deleted_at') || !existingAssets.includes('deleted_at'))) {
    const backups = join(directory, 'backups');
    mkdirSync(backups, { recursive: true });
    const backup = join(backups, `workbench-pre-projects-${Date.now()}-${randomUUID()}.sqlite`);
    // VACUUM INTO includes committed WAL pages in a consistent, standalone snapshot.
    db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
  }
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, layout TEXT NOT NULL DEFAULT '{}',
      canvas_prefs TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
      mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
      sha256 TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'reference', provenance TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shots (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, aspect TEXT NOT NULL,
      scene_prompt TEXT NOT NULL DEFAULT '', actor_prompt TEXT NOT NULL DEFAULT '',
      scene_version INTEGER NOT NULL DEFAULT 0, scene_asset_id TEXT REFERENCES assets(id),
      scene_frame INTEGER NOT NULL DEFAULT 0, approved_scene_version INTEGER,
      actor_asset_id TEXT REFERENCES assets(id), status TEXT NOT NULL DEFAULT 'draft', node_layout TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shot_assets (
      shot_id TEXT NOT NULL REFERENCES shots(id), asset_id TEXT NOT NULL REFERENCES assets(id),
      role TEXT NOT NULL, PRIMARY KEY (shot_id, asset_id, role)
    );
    CREATE TABLE IF NOT EXISTS whiteboxes (
      shot_id TEXT PRIMARY KEY REFERENCES shots(id), revision INTEGER NOT NULL,
      blend_path TEXT NOT NULL, glb_path TEXT NOT NULL, signature TEXT NOT NULL,
      snapshot TEXT NOT NULL, camera_path TEXT, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, shot_id TEXT NOT NULL REFERENCES shots(id), kind TEXT NOT NULL,
      status TEXT NOT NULL, inputs TEXT NOT NULL, detail TEXT, chat_url TEXT,
      submitted_at TEXT, result_asset_id TEXT REFERENCES assets(id),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shot_sequences (
      shot_id TEXT PRIMARY KEY REFERENCES shots(id), state TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    DROP INDEX IF EXISTS one_unresolved_run;
    CREATE INDEX IF NOT EXISTS runs_status_idx ON runs(status, created_at);
  `);
  if (!columns('projects').includes('canvas_prefs')) {
    db.exec("ALTER TABLE projects ADD COLUMN canvas_prefs TEXT NOT NULL DEFAULT '{}'");
  }
  if (!db.prepare('PRAGMA table_info(assets)').all().some((column) => column.name === 'provenance')) {
    db.exec("ALTER TABLE assets ADD COLUMN provenance TEXT NOT NULL DEFAULT '{}'");
  }
  if (!db.prepare('PRAGMA table_info(shots)').all().some((column) => column.name === 'node_layout')) {
    db.exec("ALTER TABLE shots ADD COLUMN node_layout TEXT NOT NULL DEFAULT '{}'");
  }
  if (!db.prepare('PRAGMA table_info(whiteboxes)').all().some((column) => column.name === 'camera_path')) {
    db.exec('ALTER TABLE whiteboxes ADD COLUMN camera_path TEXT');
  }

  if (!db.prepare('PRAGMA table_info(runs)').all().some((column) => column.name === 'preview_asset_id')) {
    db.exec('ALTER TABLE runs ADD COLUMN preview_asset_id TEXT REFERENCES assets(id)');
  }
  if (!db.prepare('PRAGMA table_info(shots)').all().some((column) => column.name === 'video_mode')) {
    db.exec("ALTER TABLE shots ADD COLUMN video_mode TEXT NOT NULL DEFAULT 'first'");
  }
  for (const table of ['shots', 'assets']) {
    if (!columns(table).includes('project_id')) db.exec(`ALTER TABLE ${table} ADD COLUMN project_id TEXT REFERENCES projects(id)`);
    if (!columns(table).includes('deleted_at')) db.exec(`ALTER TABLE ${table} ADD COLUMN deleted_at TEXT`);
  }
  const migratedAt = isoNow();
  db.prepare('INSERT OR IGNORE INTO projects (id,name,created_at,updated_at) VALUES (?,?,?,?)')
    .run(defaultProjectId, '吞声', migratedAt, migratedAt);
  db.prepare('INSERT OR IGNORE INTO settings (key,value,updated_at) VALUES (?,?,?)')
    .run('max_concurrent_runs', String(maxConcurrentRuns), migratedAt);
  for (const table of ['shots', 'assets']) {
    db.prepare(`UPDATE ${table} SET project_id=? WHERE project_id IS NULL`).run(defaultProjectId);
    db.exec(`CREATE INDEX IF NOT EXISTS ${table}_project_active ON ${table}(project_id,deleted_at)`);
  }
  db.exec('COMMIT');

  let closed = false;
  const transaction = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); db.exec('COMMIT'); return value; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const findShot = (id) => {
    const row = db.prepare('SELECT * FROM shots WHERE id = ?').get(id);
    if (!row) throw new Error('未找到镜头');
    return row;
  };
  const findProject = (id) => {
    const row = db.prepare('SELECT * FROM projects WHERE id=?').get(id);
    if (!row) throw new Error('未找到项目');
    return row;
  };
  const activeShot = (id) => {
    const shot = findShot(id);
    if (shot.deleted_at) throw Object.assign(new Error('镜头已移入回收站，请先恢复'), { status: 409 });
    return shot;
  };
  const findAsset = (id) => {
    const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id);
    if (!row) throw new Error('未找到参考图');
    if (!existsSync(row.path)) throw new Error('参考图文件不存在');
    const hash = createHash('sha256').update(readFileSync(row.path)).digest('hex');
    if (hash !== row.sha256) throw new Error('参考图文件已变化或损坏，请重新导入');
    return row;
  };
  const findRun = (id) => {
    const row = db.prepare('SELECT * FROM runs WHERE id = ?').get(id);
    if (!row) throw new Error('未找到任务');
    return row;
  };
  const noActiveRun = (shotId) => {
    const row = db.prepare("SELECT id FROM runs WHERE shot_id = ? AND status IN ('running', 'needs_review')").get(shotId);
    if (row) throw new Error('该镜头有进行中或待核对的任务');
  };
  const shotAsset = (shotId, assetId, allowArchived = false) => {
    const shot = findShot(shotId), asset = findAsset(assetId);
    if (shot.project_id !== asset.project_id) throw new Error('图片和镜头不属于同一项目');
    if (asset.deleted_at && !allowArchived) throw new Error('图片已移入回收站，请先恢复');
    return asset;
  };
  const projectView = (row) => ({
    id: row.id, name: row.name, layout: JSON.parse(row.layout), canvasPrefs: JSON.parse(row.canvas_prefs || '{}'),
    createdAt: row.created_at, updatedAt: row.updated_at,
  });
  const shotView = (row) => ({
    id: row.id, title: row.title, aspect: row.aspect, projectId: row.project_id, deletedAt: row.deleted_at,
    scenePrompt: row.scene_prompt, actorPrompt: row.actor_prompt,
    sceneVersion: row.scene_version, sceneAssetId: row.scene_asset_id,
    sceneFrame: row.scene_frame, approvedSceneVersion: row.approved_scene_version,
    actorAssetId: row.actor_asset_id, status: row.status,
    videoMode: ['endpoints', 'keyframes'].includes(row.video_mode) ? row.video_mode : 'first',
    nodeLayout: JSON.parse(row.node_layout),
    createdAt: row.created_at, updatedAt: row.updated_at,
  });
  const assetView = (row) => ({
    id: row.id, name: row.name, path: row.path, mime: row.mime, projectId: row.project_id, deletedAt: row.deleted_at,
    width: row.width, height: row.height, sha256: row.sha256,
    role: row.role, provenance: JSON.parse(row.provenance), createdAt: row.created_at,
  });
  const runView = (row) => ({
    id: row.id, shotId: row.shot_id, kind: row.kind, status: row.status,
    inputs: JSON.parse(row.inputs), detail: row.detail, chatUrl: row.chat_url,
    submittedAt: row.submitted_at, resultAssetId: row.result_asset_id, previewAssetId: row.preview_asset_id,
    createdAt: row.created_at, updatedAt: row.updated_at,
  });

  const loadSequence = (shotId) => {
    const row = db.prepare('SELECT state FROM shot_sequences WHERE shot_id=?').get(shotId);
    return row ? JSON.parse(row.state) : null;
  };
  const sequenceIsStale = (sequence) => {
    if (sequence.cancelledAt) return true;
    const shot = findShot(sequence.shotId);
    const box = store.getWhitebox(sequence.shotId);
    return shot.scene_version !== sequence.sceneVersion || (sequence.useWhitebox !== false && box?.revision !== sequence.whiteboxRevision);
  };
  const requireSequence = (shotId, id) => {
    const sequence = loadSequence(shotId);
    if (!sequence || sequence.id !== id || sequenceIsStale(sequence)) throw new Error('首尾帧制作版本已变化，请重新准备');
    return sequence;
  };
  const saveSequence = (sequence) => {
    sequence.updatedAt = isoNow();
    db.prepare('INSERT INTO shot_sequences (shot_id,state) VALUES (?,?) ON CONFLICT(shot_id) DO UPDATE SET state=excluded.state')
      .run(sequence.shotId, JSON.stringify(sequence));
    return { ...sequence, stale: false };
  };
  const requireFrameSlot = (kind, slot) => {
    if (!['scene', 'actor'].includes(kind) || !(typeof slot === 'string' && /^(first|middle|last|key[1-7])$/.test(slot))) throw new Error('首尾帧任务无效');
  };
  const sequenceMode = (sequence) => sequence.videoMode || 'endpoints';
  const sequenceSlots = (sequence) => sequenceMode(sequence) === 'keyframes'
    ? sequence.bundle.frames.map(f => f.slot) : sequenceMode(sequence) === 'first' ? ['first'] : ['first', 'last'];
  const requireSequencePair = (sequence, kind, firstAssetId, lastAssetId, frameAssetIds) => {
    if (sequenceMode(sequence) === 'keyframes') {
      const slots = sequenceSlots(sequence);
      if (!frameAssetIds || Object.keys(frameAssetIds).length !== slots.length) throw new Error('请确认全部关键帧候选图');
      for (const slot of slots) {
        if (!sequence[kind][slot] || frameAssetIds[slot] !== sequence[kind][slot]) throw new Error('关键帧候选图已变化，请重新预览');
        if (!sequence.review[kind + ':' + slot]) throw new Error('请等待全部关键帧检查完成');
        findAsset(frameAssetIds[slot]);
      }
      return;
    }
    const pair = sequence[kind];
    if (sequenceMode(sequence) === 'first') {
      if (!pair.first) throw new Error('请先取得首帧原图');
      if (lastAssetId) throw new Error('单图模式不需要尾帧');
      if (pair.first !== firstAssetId) throw new Error('候选图已变化，请重新预览');
      if (!sequence.review[kind + ':first']) throw new Error('请等待首帧检查完成');
      findAsset(firstAssetId);
      return;
    }
    if (!pair.first || !pair.last) throw new Error('请先取得首尾两张原图');
    if (pair.first !== firstAssetId || pair.last !== lastAssetId) throw new Error('候选图已变化，请重新预览');
    if (!sequence.review[kind + ':first'] || !sequence.review[kind + ':last']) throw new Error('请等待首尾帧检查完成');
    findAsset(firstAssetId); findAsset(lastAssetId);
  };

  const store = {
    root: directory,
    assetDirectory,
    close() { if (!closed) { db.close(); closed = true; } },
    listProjects() { return db.prepare('SELECT * FROM projects ORDER BY created_at,id').all().map(projectView); },
    getProject(id) { return projectView(findProject(id)); },
    createProject({ name }) {
      if (typeof name !== 'string' || !name.trim()) throw new Error('请输入项目名称');
      const id = randomUUID(), now = isoNow();
      db.prepare('INSERT INTO projects (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, name.trim(), now, now);
      return projectView(findProject(id));
    },
    saveProjectLayout(id, positions) {
      findProject(id);
      if (!positions || typeof positions !== 'object' || Array.isArray(positions)) throw new Error('节点位置无效');
      for (const [key, point] of Object.entries(positions)) {
        if (!key || !point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || Math.abs(point.x) > 100000 || Math.abs(point.y) > 100000) throw new Error('节点位置无效');
      }
      db.prepare('UPDATE projects SET layout=?,updated_at=? WHERE id=?').run(JSON.stringify(positions), isoNow(), id);
      return projectView(findProject(id));
    },
    saveProjectCanvasPrefs(projectId, prefs) {
      return transaction(() => {
        const project = findProject(projectId);
        if (!prefs || typeof prefs !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(prefs))) {
          throw new Error('画布偏好设置无效');
        }
        const validators = {
          collapseHistory: value => typeof value === 'boolean',
          showMiniMap: value => typeof value === 'boolean',
          statusFilter: value => ['all', 'waiting', 'running', 'failed'].includes(value),
          collapsedShots: value => Array.isArray(value) && value.length <= 500 &&
            [...value].every(id => typeof id === 'string' && id.length > 0),
        };
        const canvasPrefs = projectView(project).canvasPrefs;
        for (const key of Reflect.ownKeys(prefs)) {
          const value = prefs[key];
          if (!Object.hasOwn(validators, key) || !validators[key](value)) throw new Error('画布偏好设置无效');
          canvasPrefs[key] = value;
        }
        db.prepare('UPDATE projects SET canvas_prefs=?,updated_at=? WHERE id=?').run(JSON.stringify(canvasPrefs), isoNow(), projectId);
        return projectView(findProject(projectId));
      });
    },
    setProjectCanvasLink(projectId, { source, target, linked } = {}) {
      if ([source, target].some(id => typeof id !== 'string' || !id.trim()) ||
          source === target || typeof linked !== 'boolean') throw new Error('自由连线无效');
      return transaction(() => {
        const { canvasPrefs } = projectView(findProject(projectId));
        const links = canvasPrefs.manualLinks || [];
        const matches = link => link.source === source && link.target === target;
        if (links.some(matches) === linked) return links;
        canvasPrefs.manualLinks = linked ? [...links, { source, target }] : links.filter(link => !matches(link));
        db.prepare('UPDATE projects SET canvas_prefs=?,updated_at=? WHERE id=?')
          .run(JSON.stringify(canvasPrefs), isoNow(), projectId);
        return canvasPrefs.manualLinks;
      });
    },
    getProjectTrash(id) {
      findProject(id);
      return {
        shots: db.prepare('SELECT * FROM shots WHERE project_id=? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC').all(id).map(shotView),
        assets: db.prepare('SELECT * FROM assets WHERE project_id=? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC').all(id).map(assetView),
      };
    },
    archiveShot(id) {
      return transaction(() => {
        findShot(id); noActiveRun(id);
        db.prepare('UPDATE shots SET deleted_at=COALESCE(deleted_at,?) WHERE id=?').run(isoNow(), id);
        return shotView(findShot(id));
      });
    },
    restoreShot(id) {
      findShot(id);
      db.prepare('UPDATE shots SET deleted_at=NULL WHERE id=?').run(id);
      return shotView(findShot(id));
    },
    archiveAsset(id) {
      findAsset(id);
      db.prepare('UPDATE assets SET deleted_at=COALESCE(deleted_at,?) WHERE id=?').run(isoNow(), id);
      return assetView(findAsset(id));
    },
    restoreAsset(id) {
      findAsset(id);
      db.prepare('UPDATE assets SET deleted_at=NULL WHERE id=?').run(id);
      return assetView(findAsset(id));
    },
    createShot({ title, aspect = '9:16', scenePrompt = '', actorPrompt = '', projectId = defaultProjectId }) {
      findProject(projectId);
      if (typeof title !== 'string' || !title.trim()) throw new Error('请输入镜头名称');
      if (!/^\d+:\d+$/.test(aspect)) throw new Error('画幅格式应为 9:16 或 16:9');
      const id = randomUUID(), now = isoNow();
      db.prepare('INSERT INTO shots (id,title,aspect,scene_prompt,actor_prompt,created_at,updated_at,project_id) VALUES (?,?,?,?,?,?,?,?)')
        .run(id, title.trim(), aspect, scenePrompt, actorPrompt, now, now, projectId);
      return shotView(findShot(id));
    },
    duplicateShot(shotId, { title } = {}) {
      return transaction(() => {
        const source = activeShot(shotId);
        const id = randomUUID(), now = isoNow();
        const copyTitle = typeof title === 'string' && title.trim() ? title.trim() : `${source.title} (副本)`;
        const videoMode = ['endpoints', 'keyframes'].includes(source.video_mode) ? source.video_mode : 'first';
        db.prepare(`INSERT INTO shots (id,title,aspect,scene_prompt,actor_prompt,video_mode,created_at,updated_at,project_id)
          VALUES (?,?,?,?,?,?,?,?,?)`).run(id, copyTitle, source.aspect, source.scene_prompt, source.actor_prompt, videoMode, now, now, source.project_id);
        db.prepare(`INSERT INTO shot_assets (shot_id,asset_id,role)
          SELECT ?,sa.asset_id,sa.role FROM shot_assets sa JOIN assets a ON a.id=sa.asset_id
          WHERE sa.shot_id=? AND a.deleted_at IS NULL`).run(id, shotId);
        return shotView(findShot(id));
      });
    },
    getShot(id) { return shotView(findShot(id)); },
    listShots(projectId) {
      if (projectId !== undefined) findProject(projectId);
      return (projectId === undefined ? db.prepare('SELECT * FROM shots WHERE deleted_at IS NULL ORDER BY created_at DESC').all()
        : db.prepare('SELECT * FROM shots WHERE project_id=? AND deleted_at IS NULL ORDER BY created_at DESC').all(projectId)).map(shotView);
    },
    saveLayout(id, positions) {
      findShot(id);
      if (!positions || typeof positions !== 'object' || Array.isArray(positions)) throw new Error('节点位置无效');
      const valid = new Set(['brief', 'references', 'whitebox', 'scene', 'approval', 'actor', 'review', 'output']);
      for (const [key, point] of Object.entries(positions)) {
        if (!valid.has(key) || !point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || Math.abs(point.x) > 100000 || Math.abs(point.y) > 100000) throw new Error('节点位置无效');
      }
      db.prepare('UPDATE shots SET node_layout=?,updated_at=? WHERE id=?').run(JSON.stringify(positions), isoNow(), id);
      return shotView(findShot(id));
    },
    updateShot(id, values) {
      return transaction(() => {
        const old = activeShot(id); noActiveRun(id);
        if (values.projectId !== undefined && values.projectId !== old.project_id) throw new Error('不能更改镜头所属项目');
        const title = values.title ?? old.title, aspect = values.aspect ?? old.aspect;
        const sceneFrame = values.sceneFrame ?? old.scene_frame;
        const videoMode = values.videoMode ?? old.video_mode ?? 'first';
        if (typeof title !== 'string' || !title.trim()) throw new Error('请输入镜头名称');
        if (!/^\d+:\d+$/.test(aspect)) throw new Error('画幅格式不正确');
        if (!['first', 'endpoints', 'keyframes'].includes(videoMode)) throw new Error('视频模式无效');
        const currentMode = ['endpoints', 'keyframes'].includes(old.video_mode) ? old.video_mode : 'first';
        if (videoMode !== currentMode) {
          const sequence = loadSequence(id);
          if (sequence && !sequenceIsStale(sequence)) throw new Error('这次制作已经开始，视频模式要等重新准备再改');
        }
        if (!Number.isInteger(sceneFrame) || sceneFrame < 0 || sceneFrame > 100000) throw new Error('时间帧无效');
        const invalidate = aspect !== old.aspect || sceneFrame !== old.scene_frame;
        const box = invalidate ? store.getWhitebox(id) : null;
        if (box) {
          const [w, h] = aspect.split(':').map(Number), [bw, bh] = box.snapshot.aspect || [];
          if (!w || !h || w * bh !== h * bw) throw new Error('请先同步白膜画幅');
        }
        db.prepare(`UPDATE shots SET title=?,aspect=?,scene_prompt=?,actor_prompt=?,scene_frame=?,video_mode=?,
          scene_version=scene_version+?,scene_asset_id=CASE WHEN ? THEN NULL ELSE scene_asset_id END,
          approved_scene_version=CASE WHEN ? THEN NULL ELSE approved_scene_version END,
          actor_asset_id=CASE WHEN ? THEN NULL ELSE actor_asset_id END,
          status=CASE WHEN ? THEN 'draft' ELSE status END,updated_at=? WHERE id=?`)
          .run(title.trim(), aspect, values.scenePrompt ?? old.scene_prompt, values.actorPrompt ?? old.actor_prompt, sceneFrame, videoMode,
            Number(invalidate), Number(invalidate), Number(invalidate), Number(invalidate), Number(invalidate), isoNow(), id);
        return shotView(findShot(id));
      });
    },
    registerAsset({ id = randomUUID(), name, path, mime, width, height, role = 'reference', provenance = {}, projectId }) {
      const sourceRun = provenance.runId ? db.prepare('SELECT shot_id FROM runs WHERE id=?').get(provenance.runId) : null;
      const runShot = sourceRun ? findShot(sourceRun.shot_id) : null;
      const sourceShot = provenance.shotId ? db.prepare('SELECT * FROM shots WHERE id=?').get(provenance.shotId) : null;
      if (runShot && sourceShot && runShot.project_id !== sourceShot.project_id) throw new Error('生成来源项目不一致');
      const sourceProject = runShot?.project_id || sourceShot?.project_id;
      if (projectId !== undefined && sourceProject && projectId !== sourceProject) throw new Error('图片和生成来源不属于同一项目');
      projectId = projectId ?? sourceProject ?? defaultProjectId;
      findProject(projectId);
      if (!withinDirectory(assetDirectory, path) || !existsSync(path) || !statSync(path).isFile()) throw new Error('素材不在工作台素材目录');
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime) || !Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) throw new Error('图片格式或尺寸无效');
      const hash = createHash('sha256').update(readFileSync(path)).digest('hex');
      db.prepare('INSERT INTO assets (id,name,path,mime,width,height,sha256,role,provenance,created_at,project_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, basename(name || 'image'), resolve(path), mime, width, height, hash, role, JSON.stringify(provenance), isoNow(), projectId);
      return assetView(findAsset(id));
    },
    getAsset(id) { return assetView(findAsset(id)); },
    listAssets(projectId, { includeDeleted = false } = {}) {
      if (projectId !== undefined) findProject(projectId);
      const filters = [!includeDeleted && 'deleted_at IS NULL', projectId !== undefined && 'project_id=?'].filter(Boolean);
      return db.prepare(`SELECT * FROM assets${filters.length ? ' WHERE ' + filters.join(' AND ') : ''} ORDER BY created_at DESC`)
        .all(...(projectId === undefined ? [] : [projectId])).map(assetView);
    },
    linkAsset(shotId, assetId, role) {
      if (!referenceRoles.includes(role)) throw new Error('参考图用途无效');
      activeShot(shotId); noActiveRun(shotId);
      const linked = db.prepare('SELECT 1 FROM shot_assets WHERE shot_id=? AND asset_id=? AND role=?').get(shotId, assetId, role);
      shotAsset(shotId, assetId, Boolean(linked));
      db.prepare('INSERT OR IGNORE INTO shot_assets (shot_id,asset_id,role) VALUES (?,?,?)').run(shotId, assetId, role);
      return store.getShotAssets(shotId);
    },
    batchLinkAsset(projectId, { assetId, shotIds, role } = {}) {
      return transaction(() => {
        findProject(projectId);
        if (!referenceRoles.includes(role)) throw new Error('参考图用途无效');
        if (typeof assetId !== 'string') throw new Error('参考图无效');
        const asset = findAsset(assetId);
        if (asset.project_id !== projectId) throw new Error('参考图不属于该项目');
        if (asset.deleted_at !== null) throw new Error('图片已移入回收站，请先恢复');
        if (!Array.isArray(shotIds)) throw new Error('镜头列表无效');
        const linkedShotIds = [...new Set(shotIds)];
        if (!linkedShotIds.length || linkedShotIds.some(id => typeof id !== 'string')) throw new Error('镜头列表无效');
        for (const id of linkedShotIds) {
          const shot = activeShot(id);
          if (shot.project_id !== projectId) throw new Error('镜头不属于该项目');
          noActiveRun(id);
        }
        const insert = db.prepare('INSERT OR IGNORE INTO shot_assets (shot_id,asset_id,role) VALUES (?,?,?)');
        for (const id of linkedShotIds) insert.run(id, assetId, role);
        return { assetId, role, linkedShotIds, count: linkedShotIds.length };
      });
    },
    unlinkAsset(shotId, assetId, role) {
      findShot(shotId); noActiveRun(shotId);
      db.prepare('DELETE FROM shot_assets WHERE shot_id=? AND asset_id=? AND role=?').run(shotId, assetId, role);
      return store.getShotAssets(shotId);
    },
    getShotAssets(shotId) {
      findShot(shotId);
      return db.prepare('SELECT assets.*, shot_assets.role AS usage_role FROM shot_assets JOIN assets ON assets.id=shot_assets.asset_id WHERE shot_assets.shot_id=? ORDER BY assets.created_at').all(shotId)
        .map((row) => ({ ...assetView(findAsset(row.id)), usageRole: row.usage_role }));
    },
    getWhitebox(shotId) {
      findShot(shotId);
      const row = db.prepare('SELECT * FROM whiteboxes WHERE shot_id=?').get(shotId);
      return row ? { shotId: row.shot_id, revision: row.revision, blendPath: row.blend_path,
        glbPath: row.glb_path, signature: row.signature, snapshot: JSON.parse(row.snapshot),
        cameraPath: row.camera_path ? JSON.parse(row.camera_path) : null, updatedAt: row.updated_at } : null;
    },
    saveWhitebox(shotId, { expectedRevision, blendPath, glbPath, signature, snapshot, cameraPath }) {
      return transaction(() => {
        activeShot(shotId); noActiveRun(shotId);
        const old = store.getWhitebox(shotId);
        if ((old?.revision ?? 0) !== expectedRevision) throw new Error('白膜版本已变化，请重新读取');
        const whiteboxDir = join(directory, 'whiteboxes', shotId);
        if (!withinDirectory(whiteboxDir, blendPath) || !withinDirectory(whiteboxDir, glbPath) ||
          !existsSync(blendPath) || !existsSync(glbPath) || !statSync(blendPath).isFile() || !statSync(glbPath).isFile()) {
          throw new Error('白膜文件不在当前镜头目录');
        }
        if (!/^[a-f0-9]{64}$/.test(signature) || !snapshot || typeof snapshot !== 'object') throw new Error('白膜信息无效');
        const path = cameraPath === undefined ? old?.cameraPath ?? null : cameraPath === null ? null : validateCameraPath(cameraPath);
        const revision = expectedRevision + 1, now = isoNow();
        db.prepare(`INSERT INTO whiteboxes (shot_id,revision,blend_path,glb_path,signature,snapshot,camera_path,updated_at)
          VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(shot_id) DO UPDATE SET revision=excluded.revision,
          blend_path=excluded.blend_path,glb_path=excluded.glb_path,signature=excluded.signature,
          snapshot=excluded.snapshot,camera_path=excluded.camera_path,updated_at=excluded.updated_at`)
          .run(shotId, revision, resolve(blendPath), resolve(glbPath), signature, JSON.stringify(snapshot), path ? JSON.stringify(path) : null, now);
        db.prepare("UPDATE shots SET scene_version=scene_version+1,scene_asset_id=NULL,approved_scene_version=NULL,actor_asset_id=NULL,status='draft',updated_at=? WHERE id=?").run(now, shotId);
        return store.getWhitebox(shotId);
      });
    },
    setScene(id, { assetId, frame = 0, expectedVersion } = {}) {
      return transaction(() => {
        const shot = activeShot(id); noActiveRun(id); shotAsset(id, assetId, shot.scene_asset_id === assetId);
        if (expectedVersion !== undefined && expectedVersion !== shot.scene_version) throw new Error('场景版本已变化');
        if (!Number.isInteger(frame) || frame < 0) throw new Error('时间帧无效');
        db.prepare("UPDATE shots SET scene_version=scene_version+1, scene_asset_id=?,scene_frame=?,approved_scene_version=NULL,actor_asset_id=NULL,status='scene_candidate',updated_at=? WHERE id=?")
          .run(assetId, frame, isoNow(), id);
        return shotView(findShot(id));
      });
    },
    setActor(id, { assetId, expectedVersion } = {}) {
      return transaction(() => {
        const shot = activeShot(id); noActiveRun(id); shotAsset(id, assetId, shot.actor_asset_id === assetId);
        if (expectedVersion !== undefined && expectedVersion !== shot.scene_version) throw new Error('场景版本已变化');
        const whiteBackground = !shot.scene_prompt.trim() && !shot.scene_asset_id;
        if (!whiteBackground && (!shot.scene_asset_id || shot.approved_scene_version !== shot.scene_version)) {
          throw new Error('请先确认当前版本的空景');
        }
        db.prepare("UPDATE shots SET actor_asset_id=?,status='actor_candidate',updated_at=? WHERE id=?")
          .run(assetId, isoNow(), id);
        return shotView(findShot(id));
      });
    },
    touchScene(id, expectedVersion) {
      return transaction(() => {
        const shot = findShot(id); noActiveRun(id);
        if (expectedVersion !== undefined && expectedVersion !== shot.scene_version) throw new Error('场景版本已变化');
        db.prepare("UPDATE shots SET scene_version=scene_version+1,scene_asset_id=NULL,approved_scene_version=NULL,actor_asset_id=NULL,status='draft',updated_at=? WHERE id=?")
          .run(isoNow(), id);
        return shotView(findShot(id));
      });
    },
    approveScene(id, version) {
      return transaction(() => {
        const shot = findShot(id); noActiveRun(id);
        if (shot.scene_version !== version) throw new Error('空景版本已变化，请重新预览');
        if (!shot.scene_asset_id) throw new Error('当前版本没有可确认的空景');
        findAsset(shot.scene_asset_id);
        db.prepare("UPDATE shots SET approved_scene_version=?,status='scene_approved',updated_at=? WHERE id=?").run(version, isoNow(), id);
        return shotView(findShot(id));
      });
    },
    approveActor(id, assetId, sceneVersion) {
      return transaction(() => {
        const shot = findShot(id); noActiveRun(id);
        const whiteBackground = !shot.scene_prompt.trim() && !shot.scene_asset_id;
        if (shot.scene_version !== sceneVersion || (!whiteBackground && shot.approved_scene_version !== sceneVersion)) throw new Error('空景版本已变化');
        if (!shot.actor_asset_id || shot.actor_asset_id !== assetId || shot.status !== 'actor_candidate') throw new Error('人物候选图片已变化');
        if (!whiteBackground) findAsset(shot.scene_asset_id);
        findAsset(assetId);
        db.prepare("UPDATE shots SET status='completed',approved_scene_version=?,updated_at=? WHERE id=?").run(sceneVersion, isoNow(), id);
        return shotView(findShot(id));
      });
    },
    getSequence(shotId) {
      findShot(shotId);
      const sequence = loadSequence(shotId);
      return sequence ? { ...sequence, stale: sequenceIsStale(sequence) } : null;
    },
    cancelSequence(shotId) {
      activeShot(shotId);
      const sequence = loadSequence(shotId);
      if (!sequence || sequence.videoApproved || sequenceIsStale(sequence)) return false;
      sequence.cancelledAt = isoNow();
      sequence.error = '已取消待完成任务';
      saveSequence(sequence);
      return true;
    },
    listSequences() {
      return db.prepare('SELECT shot_id FROM shot_sequences').all().map((row) => store.getSequence(row.shot_id));
    },
    createSequence(shotId, { expectedVersion, description, plan, bundle, useWhitebox = false, generateScene = false }) {
      return transaction(() => {
        const shot = activeShot(shotId), box = store.getWhitebox(shotId);
        noActiveRun(shotId);
        if (typeof useWhitebox !== 'boolean' || typeof generateScene !== 'boolean') throw new Error('参考选项无效');
        if ((useWhitebox && (!box || box.revision !== bundle.whiteboxRevision)) || shot.scene_version !== expectedVersion) {
          throw new Error('白膜或镜头版本已变化，请重新准备');
        }
        const old = loadSequence(shotId);
        if (old && !sequenceIsStale(old)) return { ...old, stale: false };
        if (shot.video_mode === 'keyframes') {
          const frames = bundle.frames;
          if (!Array.isArray(frames) || frames.length < 3 || frames.length > 9 ||
            frames[0].slot !== 'first' || frames.at(-1).slot !== 'last' ||
            new Set(frames.map(f => f.slot)).size !== frames.length ||
            frames.some((f, i) => !Number.isInteger(f.frame) || f.frame < 1 || (i && f.frame <= frames[i - 1].frame))) {
            throw new Error('关键帧须按时间排序且包含首尾帧');
          }
          for (const frame of frames) requireFrameSlot('scene', frame.slot);
        } else if (bundle.frames?.map((frame) => frame.slot).join(',') !== 'first,middle,last') throw new Error('缺少起中终参考帧');
        if (useWhitebox) {
          for (const frame of bundle.frames) {
            shotAsset(shotId, frame.cameraAssetId); shotAsset(shotId, frame.topAssetId);
          }
          shotAsset(shotId, bundle.storyboardAssetId);
          if (bundle.orientationAssetId) shotAsset(shotId, bundle.orientationAssetId);
        }
        const videoMode = ['endpoints', 'keyframes'].includes(shot.video_mode) ? shot.video_mode : 'first';
        const references = store.getShotAssets(shotId)
          .filter((asset) => asset.provenance.source !== 'blender-whitebox')
          .map(({ id, usageRole, sha256 }) => ({ id, usageRole, sha256 }));
        return saveSequence({
          id: randomUUID(), shotId, description, plan, bundle, references, videoMode,
          sceneVersion: expectedVersion, whiteboxRevision: useWhitebox ? box.revision : null,
          useWhitebox, generateScene, referencesApproved: false, videoRequested: false,
          scene: Object.fromEntries((videoMode === 'keyframes' ? bundle.frames.map(f => f.slot) : ['first', 'last']).map(slot => [slot, null])),
          actor: Object.fromEntries((videoMode === 'keyframes' ? bundle.frames.map(f => f.slot) : ['first', 'last']).map(slot => [slot, null])),
          sceneApproved: false, actorApproved: false, videoApproved: false,
          review: {}, retries: 0, videoJobId: null, error: null,
        });
      });
    },
    approveSequenceReferences(shotId, id, { useWhitebox, generateScene, whiteboxRevision, referenceIds }) {
      return transaction(() => {
        const sequence = requireSequence(shotId, id);
        noActiveRun(shotId);
        if (sequence.referencesApproved) throw new Error('本次参考已经确认');
        if (typeof useWhitebox !== 'boolean' || typeof generateScene !== 'boolean') throw new Error('参考选项无效');
        if (JSON.stringify(referenceIds) !== JSON.stringify(sequence.references.map(ref => ref.id))) throw new Error('参考图片已变化，请重新预览');
        for (const ref of sequence.references) if (findAsset(ref.id).sha256 !== ref.sha256) throw new Error('参考图片内容已变化，请重新准备');
        if (useWhitebox && (!sequence.bundle.storyboardAssetId || whiteboxRevision !== sequence.bundle.whiteboxRevision || store.getWhitebox(shotId)?.revision !== whiteboxRevision)) {
          throw new Error('请先预览当前白膜与机位，再确认使用');
        }
        Object.assign(sequence, { useWhitebox, generateScene, referencesApproved: true,
          whiteboxRevision: useWhitebox ? whiteboxRevision : null, error: null });
        return saveSequence(sequence);
      });
    },
    reviewSequenceFrame(shotId, id, { kind, slot, assetId, retry, reason }) {
      requireFrameSlot(kind, slot);
      return transaction(() => {
        const sequence = requireSequence(shotId, id);
        noActiveRun(shotId);
        if (sequence[kind][slot] !== assetId || sequence[kind + 'Approved']) throw new Error('候选图已变化');
        const key = kind + ':' + slot;
        if (sequence.review[key]) return { ...sequence, stale: false };
        if (retry && sequence.retries < 2) {
          sequence.retries++;
          sequence[kind][slot] = null;
        } else {
          sequence.review[key] = { assetId, retry, reason };
        }
        return saveSequence(sequence);
      });
    },
    approveSequence(shotId, id, { kind, firstAssetId, lastAssetId, frameAssetIds, videoJobId }) {
      return transaction(() => {
        const sequence = requireSequence(shotId, id);
        noActiveRun(shotId);
        if (kind === 'video') {
          if (!sequence.actorApproved || !videoJobId || sequence.videoJobId !== videoJobId) throw new Error('视频候选已变化');
        } else {
          if (!['scene', 'actor'].includes(kind)) throw new Error('审批步骤无效');
          if (kind === 'actor' && sequence.generateScene !== false && !sequence.sceneApproved) throw new Error('请先确认空景');
          requireSequencePair(sequence, kind, firstAssetId, lastAssetId, frameAssetIds);
        }
        sequence[kind + 'Approved'] = true;
        sequence.error = null;
        return saveSequence(sequence);
      });
    },
    updateSequenceProgress(shotId, id, { error, videoJobId, videoRequested }) {
      return transaction(() => {
        const sequence = requireSequence(shotId, id);
        if (error !== undefined) sequence.error = error;
        if (videoRequested !== undefined) {
          if (videoRequested !== true || !sequence.actorApproved || sequence.useWhitebox !== true) throw new Error('请先确认成图与白膜参考');
          sequence.videoRequested = true;
        }
        if (videoJobId !== undefined) {
          if (!sequence.actorApproved) throw new Error('请先确认首尾成图');
          if (sequence.videoJobId && sequence.videoJobId !== videoJobId) throw new Error('视频任务已存在');
          sequence.videoJobId = videoJobId;
        }
        return saveSequence(sequence);
      });
    },
    getMaxConcurrentRuns() {
      const row = db.prepare("SELECT value FROM settings WHERE key='max_concurrent_runs'").get();
      const parsed = Number(row?.value);
      return Number.isInteger(parsed) && parsed >= MIN_CONCURRENT_RUNS && parsed <= MAX_CONCURRENT_RUNS
        ? parsed : DEFAULT_MAX_CONCURRENT_RUNS;
    },
    setMaxConcurrentRuns(value) {
      if (!Number.isInteger(value) || value < MIN_CONCURRENT_RUNS || value > MAX_CONCURRENT_RUNS) {
        throw new Error(`并发上限须为 ${MIN_CONCURRENT_RUNS}–${MAX_CONCURRENT_RUNS} 的整数`);
      }
      db.prepare("INSERT INTO settings (key,value,updated_at) VALUES ('max_concurrent_runs',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
        .run(String(value), isoNow());
      return value;
    },
    countUnresolvedRuns() {
      return Number(db.prepare("SELECT COUNT(*) AS count FROM runs WHERE status IN ('running','needs_review')").get().count);
    },
    listActiveRuns() {
      return db.prepare(`
        SELECT runs.*, shots.title AS shot_title
        FROM runs JOIN shots ON shots.id = runs.shot_id
        WHERE runs.status IN ('running','needs_review')
        ORDER BY runs.created_at ASC
      `).all().map((row) => ({ ...runView(row), shotTitle: row.shot_title }));
    },
    claimRuns(shotId, kind, { count = 1, sequenceId, slot } = {}) {
      if (!['scene', 'actor'].includes(kind)) throw new Error('任务类型无效');
      if (!Number.isInteger(count) || count < 1 || count > MAX_BATCH_COUNT) {
        throw new Error(`单次生图份数须为 1–${MAX_BATCH_COUNT} 的整数`);
      }
      if (sequenceId && count !== 1) throw new Error('首尾帧步骤单次只能领取 1 个任务');
      return transaction(() => {
        const shot = activeShot(shotId);
        const maxConcurrent = store.getMaxConcurrentRuns();
        const unresolved = store.countUnresolvedRuns();
        if (unresolved + count > maxConcurrent) {
          throw new Error(
            maxConcurrent === 1
              ? '已有任务正在运行或等待核对'
              : `当前并发上限为 ${maxConcurrent} 份（已有 ${unresolved} 个运行中或待核对），无法再提交 ${count} 份`,
          );
        }
        const shotActive = db.prepare("SELECT id, kind, status, inputs FROM runs WHERE shot_id=? AND status IN ('running','needs_review')").all(shotId);
        if (shotActive.some((row) => row.status === 'needs_review')) {
          throw new Error('该镜头有等待核对的任务，请先核对或取消后再重新生成');
        }
        if (sequenceId && shotActive.length) {
          throw new Error('该镜头已有进行中的任务，请等待完成后继续');
        }
        if (shotActive.some((row) => row.kind !== kind || JSON.parse(row.inputs).sequence)) {
          throw new Error('该镜头有进行中的其他阶段任务，请等待完成或取消后再试');
        }
        const baseInputs = { shot: shotView(shot), references: [] };
        if (kind === 'actor') baseInputs.performancePolicy = 'understated-v2';
        if (sequenceId) {
          requireFrameSlot(kind, slot);
          const sequence = requireSequence(shotId, sequenceId);
          if (sequence.referencesApproved !== true) throw new Error('请先预览并确认本次参考，尚未允许上传生成');
          if (kind === 'scene' && sequence.generateScene === false) throw new Error('本次直接生成成图，未启用单独空景');
          if (kind === 'actor' && sequence.generateScene !== false && !sequence.sceneApproved) throw new Error(sequenceMode(sequence) === 'first' ? '请先确认首帧空景' : '请先确认首尾空景');
          if (sequenceMode(sequence) === 'first' && slot === 'last') throw new Error('单图模式不需要尾帧');
          const slots = sequenceSlots(sequence), index = slots.indexOf(slot);
          if (index < 0) throw new Error('当前视频模式不使用这个关键帧');
          if (sequence[kind][slot] || slots.slice(0, index).some(previous => !sequence.review[kind + ':' + previous])) {
            throw new Error('请按首尾帧制作顺序执行');
          }
          const frame = sequence.bundle.frames.find((item) => item.slot === slot);
          const frameReferences = sequence.useWhitebox === true ? [
            [frame.cameraAssetId, '当前帧相机白模，作为构图依据'],
            [frame.topAssetId, '当前帧顶视方位示意，画面中不出现标注'],
            [sequence.bundle.storyboardAssetId, '整段运镜分镜参考，最终只出当前帧'],
          ] : [];
          if (sequence.useWhitebox === true && sequence.bundle.orientationAssetId) {
            frameReferences.push([sequence.bundle.orientationAssetId, '整段顶视方位图，标出相机位置、朝向、轨道、人物和主要物体；标注不要出现在成图中']);
          }
          if (slot !== 'first') frameReferences.push(kind === 'actor'
            ? [sequence.actor.first, '首帧人物脸、服装和道具一致性参考']
            : [sequence.scene.first, '首帧空景的材质和道具一致性参考，机位以当前帧白模为准']);
          baseInputs.references = sequence.references;
          Object.assign(baseInputs.shot, {
            sceneFrame: sequence.useWhitebox === true ? frame.frame : 0, sceneAssetId: sequence.generateScene === false ? null : sequence.scene[slot],
            approvedSceneVersion: sequence.sceneApproved ? sequence.sceneVersion : null,
            scenePrompt: sequence.plan.scenePrompt, actorPrompt: sequence.plan.actorPrompt,
          });
          baseInputs.sequence = {
            id: sequence.id, slot, requireOriginal: true, useWhitebox: sequence.useWhitebox === true,
            directFrame: sequence.generateScene === false,
            motionText: sequence.useWhitebox === true ? sequence.bundle.motionText : '按本轮画面要求呈现构图与动作变化。未使用白膜参考。',
            ...(kind === 'actor' ? { performanceText: sequence.plan.motionPrompt } : {}),
            frameReferences: frameReferences.map(([id, usage]) => ({ id, usage, sha256: findAsset(id).sha256 })),
          };
          if (sequence.generateScene === false && !sequence.plan.scenePrompt.trim() && !sequence.references.some(ref => ref.usageRole === 'scene')) baseInputs.backgroundMode = 'white';
        } else {
          const whiteBackground = !shot.scene_prompt.trim() && !shot.scene_asset_id;
          if (whiteBackground) baseInputs.backgroundMode = 'white';
          if (kind === 'actor' && !whiteBackground && (!shot.scene_asset_id || shot.approved_scene_version !== shot.scene_version)) throw new Error('请先确认当前版本的空景');
          if (kind === 'actor' && !whiteBackground) findAsset(shot.scene_asset_id);
          baseInputs.references = store.getShotAssets(shotId);
          if (whiteBackground) baseInputs.references = baseInputs.references.filter(ref => !['scene', 'composition', 'lighting'].includes(ref.usageRole));
        }
        const batchId = count > 1 ? randomUUID() : null;
        const created = [];
        const insert = db.prepare("INSERT INTO runs (id,shot_id,kind,status,inputs,detail,created_at,updated_at) VALUES (?,?,?,'running',?,?,?,?)");
        for (let index = 0; index < count; index += 1) {
          const id = randomUUID(), now = isoNow();
          const inputs = structuredClone(baseInputs);
          inputs.requestMarker = '本轮制作编号 ' + id;
          if (batchId) inputs.batch = { id: batchId, index: index + 1, total: count };
          const detail = count > 1 ? `已加入并发队列（第 ${index + 1}/${count} 份）` : null;
          insert.run(id, shotId, kind, JSON.stringify(inputs), detail, now, now);
          created.push(runView(findRun(id)));
        }
        return created;
      });
    },
    claimRun(shotId, kind, options = {}) {
      return store.claimRuns(shotId, kind, { ...options, count: 1 })[0];
    },
    getRun(id) { return runView(findRun(id)); },
    cancelShotRuns(shotId) {
      return transaction(() => {
        activeShot(shotId);
        const pending = db.prepare("SELECT id FROM runs WHERE shot_id=? AND status IN ('running','needs_review')").all(shotId);
        db.prepare("UPDATE runs SET status='cancelled',detail=?,updated_at=? WHERE shot_id=? AND status IN ('running','needs_review')")
          .run('用户取消待完成任务；历史与素材保留，已提交的 GPT 生成可能继续', isoNow(), shotId);
        return pending.map(({ id }) => runView(findRun(id)));
      });
    },
    updateRunProgress(id, { detail, chatUrl } = {}) {
      const run = findRun(id);
      if (!['running', 'needs_review'].includes(run.status)) throw new Error('任务已经结束');
      db.prepare('UPDATE runs SET detail=?,chat_url=?,updated_at=? WHERE id=?')
        .run(detail ?? run.detail, chatUrl ?? run.chat_url, isoNow(), id);
      return runView(findRun(id));
    },
    setRunPreview(id, assetId) {
      return transaction(() => {
        const run = findRun(id);
        if (!['running', 'needs_review'].includes(run.status)) throw new Error('任务已经结束');
        const provenance = JSON.parse(shotAsset(run.shot_id, assetId, true).provenance);
        if (provenance.runId !== id || provenance.originalVerified !== false) throw new Error('预览图与任务不匹配');
        db.prepare('UPDATE runs SET preview_asset_id=?,updated_at=? WHERE id=?').run(assetId, isoNow(), id);
        return runView(findRun(id));
      });
    },
    listRuns(shotId) {
      return (shotId ? db.prepare('SELECT * FROM runs WHERE shot_id=? ORDER BY created_at DESC').all(shotId)
        : db.prepare('SELECT * FROM runs ORDER BY created_at DESC').all()).map(runView);
    },
    markSubmitted(id, { chatUrl = null } = {}) {
      return transaction(() => {
        const run = findRun(id);
        if (run.status !== 'running' || run.submitted_at) throw new Error('任务不可重复提交');
        db.prepare('UPDATE runs SET submitted_at=?,chat_url=?,updated_at=? WHERE id=?').run(isoNow(), chatUrl, isoNow(), id);
        return runView(findRun(id));
      });
    },
    recoverFailedRun(id, chatUrl) {
      return transaction(() => {
        const run = findRun(id), shot = activeShot(run.shot_id);
        if (run.status !== 'failed' || run.submitted_at || !JSON.parse(run.inputs).requestMarker) throw new Error('任务不能按未记录提交恢复');
        if (store.countUnresolvedRuns() >= store.getMaxConcurrentRuns()) throw new Error('当前并发队列已满，请等待已有任务完成或核对');
        if (db.prepare("SELECT id FROM runs WHERE shot_id=? AND status='needs_review'").get(run.shot_id)) throw new Error('该镜头已有待核对任务');
        const inputs = JSON.parse(run.inputs);
        const sameBatchScene = run.kind === 'scene' && Boolean(inputs.batch?.id);
        if ((!sameBatchScene && inputs.shot.sceneVersion !== shot.scene_version) || inputs.shot.actorPrompt !== shot.actor_prompt || inputs.shot.scenePrompt !== shot.scene_prompt ||
          (!sameBatchScene && db.prepare("SELECT id FROM runs WHERE shot_id=? AND status='completed' AND created_at>? LIMIT 1").get(run.shot_id, run.created_at))) throw new Error('镜头要求或结果已变化，请核对后再导入');
        const now = isoNow();
        db.prepare("UPDATE runs SET status='needs_review',submitted_at=?,chat_url=?,detail=?,updated_at=? WHERE id=?")
          .run(now, chatUrl, '已按制作编号核对原网页存在请求，仅取回已有图片，不重复发送', now, id);
        return runView(findRun(id));
      });
    },
    finishRun(id, { status, detail = null, resultAssetId = null } = {}) {
      if (!['failed', 'completed'].includes(status)) throw new Error('任务结果状态无效');
      return transaction(() => {
        const run = findRun(id);
        if (run.status !== 'running' && !(run.status === 'needs_review' && status === 'completed')) throw new Error('任务不接受这个结果');
        const endpoint = JSON.parse(run.inputs).sequence;
        if (status === 'completed') {
          const asset = shotAsset(run.shot_id, resultAssetId, true);
          if (endpoint) {
            const provenance = JSON.parse(asset.provenance);
            if (!run.submitted_at || provenance.runId !== id || provenance.originalVerified !== true || provenance.retrieval !== 'download') {
              throw new Error('首尾帧任务需要已验证的原图下载文件');
            }
          }
        }
        if (status === 'failed' && run.submitted_at) status = 'needs_review';
        const now = isoNow();
        db.prepare('UPDATE runs SET status=?,detail=?,result_asset_id=?,updated_at=? WHERE id=?').run(status, detail, resultAssetId, now, id);
        if (status === 'completed' && endpoint) {
          const sequence = requireSequence(run.shot_id, endpoint.id);
          sequence[run.kind][endpoint.slot] = resultAssetId;
          saveSequence(sequence);
        } else if (status === 'completed' && run.kind === 'scene') {
          db.prepare("UPDATE shots SET scene_version=scene_version+1,scene_asset_id=?,approved_scene_version=NULL,actor_asset_id=NULL,status='scene_candidate',updated_at=? WHERE id=?").run(resultAssetId, now, run.shot_id);
        } else if (status === 'completed' && run.kind === 'actor') {
          db.prepare("UPDATE shots SET actor_asset_id=?,status='actor_candidate',updated_at=? WHERE id=?").run(resultAssetId, now, run.shot_id);
        }
        return runView(findRun(id));
      });
    },
    recoverInterruptedRuns() {
      const result = db.prepare("UPDATE runs SET status='needs_review',detail='执行中断，需要先核对对话和结果',updated_at=? WHERE status='running'").run(isoNow());
      return Number(result.changes);
    },
    resolveInterruptedRun(id, resolution) {
      return transaction(() => {
        const run = findRun(id);
        if (run.status !== 'needs_review') throw new Error('任务不需要核对');
        if (!['not_submitted', 'failed_confirmed'].includes(resolution)) throw new Error('请核对原对话，登记已有结果或确认未提交、明确失败');
        db.prepare('UPDATE runs SET status=?,detail=?,updated_at=? WHERE id=?')
          .run(resolution === 'not_submitted' ? 'cancelled' : 'failed', resolution === 'not_submitted' ? '已核对未提交' : '已核对网页明确失败', isoNow(), id);
        return runView(findRun(id));
      });
    },
  };
  return store;
}
