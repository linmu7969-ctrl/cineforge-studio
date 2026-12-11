import React, { useEffect, useState } from 'react';
import Icon from './Icon.jsx';
import { roleLabels } from './AssetLibrary.jsx';

const names = {
  brief: ['镜头任务', 'SHOT BRIEF'],
  references: ['参考素材', 'REFERENCES'],
  whitebox: ['白膜与机位', 'VIRTUAL SET'],
  scene: ['生成空景', 'SCENE'],
  approval: ['确认空景', 'APPROVAL'],
  actor: ['人物入景', 'CHARACTER'],
  review: ['审核成图', 'REVIEW'],
  output: ['输出素材', 'EXPORT'],
};
const usageRoles = [
  ['identity', '人物身份'],
  ['costume', '服装'],
  ['scene', '场景空间'],
  ['composition', '构图站位'],
  ['lighting', '光线'],
];

function ImagePreview({ asset, empty }) {
  return asset ? (
    <>
      <div className="preview-image">
        <img src={`/api/assets/${asset.id}/content`} alt={asset.name} />
        <span>{asset.name}</span>
      </div>
      {asset.provenance?.originalVerified === false && (
        <p className="control-help">
          网页显示图 · {asset.width} × {asset.height} · 原图清晰度待确认
        </p>
      )}
    </>
  ) : (
    <div className="preview-empty">
      <Icon name="image" size={24} />
      <span>{empty}</span>
    </div>
  );
}

function CandidateGallery({ items, currentId, onPick, disabled, title }) {
  if (items.length < 2) return null;
  return (
    <div className="candidate-section">
      <div className="section-title">
        <span>{title}</span>
        <span>{items.length} 份</span>
      </div>
      <div className="candidate-grid">
        {items.map((item, index) => {
          const active = item.assetId === currentId;
          const badge = item.batch
            ? `第 ${item.batch.index}/${item.batch.total} 份`
            : `候选 #${items.length - index}`;
          return (
            <div className={`candidate-card ${active ? 'active' : ''}`} key={item.assetId}>
              <a
                className="candidate-thumb"
                href={`/api/assets/${item.assetId}/content`}
                target="_blank"
                rel="noreferrer"
                title="新标签页查看大图"
              >
                <img src={`/api/assets/${item.assetId}/content`} alt={badge} />
                <span className="candidate-badge">{badge}</span>
              </a>
              <button
                type="button"
                className={`button ${active ? 'primary' : 'secondary'} candidate-pick`}
                disabled={disabled || active}
                onClick={() => onPick(item.assetId)}
              >
                {active ? '当前选中' : '选用这张'}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function BatchCountPicker({ count, freeSlots, maxConcurrent, onChange, disabled }) {
  return (
    <div className="batch-picker">
      <div className="batch-picker-head">
        <span>本次同时生图</span>
        <span className="batch-slots">剩余并发名额 {freeSlots}/{maxConcurrent}</span>
      </div>
      <div className="batch-options" role="group" aria-label="本次同时生图份数">
        {[1, 2, 3, 4, 6, 8].map((value) => (
          <button
            key={value}
            type="button"
            className={count === value ? 'button primary' : 'button secondary'}
            aria-pressed={count === value}
            disabled={disabled}
            onClick={() => onChange(value)}
          >
            {value} 份
          </button>
        ))}
      </div>
    </div>
  );
}

export default function Inspector({
  stage,
  shot,
  box,
  assets,
  selectedAsset,
  busy,
  capabilities,
  onSave,
  onLink,
  onUnlink,
  onSetScene,
  onSetActor,
  onApproveScene,
  onApproveActor,
  onOpenWhitebox,
  onRun,
  onCopyTask,
  onResolveRun,
  onConnectBrowser,
  onDisconnectBrowser,
  onSaveConcurrency,
  onSelectShot,
  onRecoverRun,
}) {
  const [draft, setDraft] = useState({});
  const [dirty, setDirty] = useState(false);
  const [usage, setUsage] = useState('identity');
  const [runCount, setRunCount] = useState(1);
  useEffect(() => {
    setDirty(false);
  }, [shot.id]);
  useEffect(() => {
    if (!dirty)
      setDraft({
        title: shot.title,
        aspect: shot.aspect,
        scenePrompt: shot.scenePrompt,
        actorPrompt: shot.actorPrompt,
        sceneFrame: shot.sceneFrame,
      });
  }, [shot.id, shot.updatedAt, dirty]);
  const title = names[stage] || names.brief;
  const scene = assets.find((item) => item.id === shot.sceneAssetId);
  const actor = assets.find((item) => item.id === shot.actorAssetId);
  const approved = Boolean(
    scene && shot.approvedSceneVersion === shot.sceneVersion,
  );
  const whiteBackground = !(draft.scenePrompt ?? shot.scenePrompt ?? '').trim() && !shot.sceneAssetId;
  const browserReady = Boolean(capabilities.browser?.ready);
  const maxConcurrent = capabilities.browser?.maxConcurrent ?? 3;
  const activeCount = capabilities.browser?.activeCount ?? (capabilities.browser?.activeRunId ? 1 : 0);
  const unresolvedCount = capabilities.browser?.unresolvedCount ?? activeCount;
  const freeSlots = Math.max(0, maxConcurrent - unresolvedCount);
  const globalActiveRuns = capabilities.browser?.activeRuns || [];
  const update = (key, value) => {
    setDirty(true);
    setDraft((current) => ({ ...current, [key]: value }));
  };
  const save = async () => {
    try {
      await onSave(draft);
      setDirty(false);
    } catch {
      /* Keep unsaved edits available for correction. */
    }
  };
  const latestCompletedAt = (shot.runs || []).filter(run => run.status === 'completed').reduce((latest, run) => run.updatedAt > latest ? run.updatedAt : latest, '');
  const unresolved = (shot.runs || []).filter((run) =>
    ['running', 'needs_review'].includes(run.status) || (run.status === 'failed' && run.inputs?.requestMarker && !run.resultAssetId && run.createdAt > latestCompletedAt),
  );
  const shotHasActive = (shot.runs || []).some((run) => ['running', 'needs_review'].includes(run.status));
  const collectCandidates = (kind) => {
    const seen = new Set();
    const list = [];
    for (const run of shot.runs || []) {
      if (run.kind !== kind || run.status !== 'completed' || !run.resultAssetId || run.inputs?.sequence) continue;
      if (seen.has(run.resultAssetId)) continue;
      seen.add(run.resultAssetId);
      list.push({ assetId: run.resultAssetId, batch: run.inputs?.batch || null, runId: run.id });
    }
    return list;
  };
  const sceneCandidates = collectCandidates('scene');
  const actorCandidates = collectCandidates('actor');
  const execute = async (kind, count = runCount) => {
    try {
      if (dirty) {
        await onSave(draft);
        setDirty(false);
      }
      await onRun(kind, count);
    } catch {
      /* Keep edits and the server's error visible. */
    }
  };
  return (
    <aside className="inspector-panel panel-shell">
      <div className="panel-heading inspector-heading">
        <div>
          <div className="eyebrow">{title[1]}</div>
          <h2>{title[0]}</h2>
        </div>
        <span className="inspector-index">
          {String(Object.keys(names).indexOf(stage) + 1).padStart(2, '0')}
        </span>
      </div>
      <div className="inspector-scroll">
        {['scene', 'actor'].includes(stage) && (
          <div className="inline-notice web-connection">
            <strong>
              {browserReady ? 'GPT 网页已连接' : '连接 GPT 网页版'}
            </strong>
            <span>
              {capabilities.browser?.detail ||
                '通过官方扩展，连接你平时已登录的 GPT 标签页。'}
            </span>
            {!browserReady && (
              <a
                href="https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm"
                target="_blank"
                rel="noreferrer"
              >
                安装微软官方 Playwright Extension
              </a>
            )}
            <div className="concurrency-bar">
              <label className="concurrency-label">
                <span>同时生图上限</span>
                <select
                  aria-label="同时生图上限"
                  value={maxConcurrent}
                  disabled={busy || !onSaveConcurrency}
                  onChange={(event) => onSaveConcurrency?.(Number(event.target.value))}
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((value) => (
                    <option key={value} value={value}>
                      {value} 份
                    </option>
                  ))}
                </select>
              </label>
              <span className="concurrency-stat">
                并发 {unresolvedCount}/{maxConcurrent}
              </span>
            </div>
            {globalActiveRuns.length > 0 && (
              <div className="active-queue">
                {globalActiveRuns.map((item) => (
                  <div className="active-queue-row" key={item.id}>
                    <button
                      type="button"
                      className="queue-shot-link"
                      disabled={busy || item.shotId === shot.id || !onSelectShot}
                      onClick={() => onSelectShot?.(item.shotId)}
                    >
                      {item.shotTitle}
                    </button>
                    <span>
                      {item.kind === 'scene' ? '空景' : '人物'}
                      {item.batch ? ` ${item.batch.index}/${item.batch.total}` : ''}
                      {' · '}
                      {item.status === 'needs_review' ? '待核对' : item.detail || '运行中'}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <button
              className="button secondary"
              onClick={onConnectBrowser}
              disabled={busy}
            >
              {browserReady ? '检查 GPT 连接' : '连接已登录 GPT'}
            </button>
            {capabilities.browser?.state &&
              capabilities.browser.state !== 'disconnected' && (
                <button
                  onClick={onDisconnectBrowser}
                  disabled={busy || activeCount > 0}
                >
                  断开 GPT 连接
                </button>
              )}
          </div>
        )}
        {unresolved.map((run) => (
          <div className="inline-notice" key={run.id}>
            <strong>
              {run.status === 'running' ? '正在执行' : run.status === 'failed' ? '上传或发送中断' : '先核对中断任务'}
              {run.inputs?.batch ? ` · 第 ${run.inputs.batch.index}/${run.inputs.batch.total} 份` : ''}
            </strong>
            <span>
              {run.kind === 'scene' ? '空景任务' : '人物任务'} ·{' '}
              {run.detail || '由 Codex 对话执行，结果将自动显示。'}
            </span>
            {run.chatUrl && (
              <a href={run.chatUrl} target="_blank" rel="noreferrer">
                打开原对话
              </a>
            )}
            {['needs_review', 'failed'].includes(run.status) && (
              <>
                <span>若已生成图片，让 Codex 补登记原结果；不要重复发送。</span>
                {(
                  <button
                    onClick={() => onRecoverRun(run.id)}
                    disabled={
                      busy ||
                      !browserReady ||
                      activeCount >= maxConcurrent
                    }
                  >
                    检查原对话并取回图片
                  </button>
                )}
                {run.status === 'needs_review' && <button
                  onClick={() => onResolveRun(run.id, 'not_submitted')}
                  disabled={busy}
                >
                  已核对：从未提交
                </button>}
                {run.status === 'needs_review' && <button
                  onClick={() => onResolveRun(run.id, 'failed_confirmed')}
                  disabled={busy}
                >
                  已核对：网页明确失败
                </button>}
              </>
            )}
          </div>
        ))}
        {stage === 'brief' && (
          <>
            <p className="section-copy">
              描述画面、人物与光线；未填场景时可直接生成白底人物。
            </p>
            <label className="input-label">
              镜头名称
              <input
                value={draft.title || ''}
                onChange={(event) => update('title', event.target.value)}
                placeholder="例如：天台 · 林晓"
              />
            </label>
            <label className="input-label">
              画面比例
              <select
                value={draft.aspect || '9:16'}
                onChange={(event) => update('aspect', event.target.value)}
              >
                <option value="9:16">9:16 · 竖屏</option>
                <option value="16:9">16:9 · 横屏</option>
                <option value="1:1">1:1 · 方形</option>
                <option value="4:3">4:3 · 横幅</option>
              </select>
            </label>
            <label className="input-label">
              生图参考帧
              <input
                type="number"
                min="0"
                max="100000"
                step="1"
                value={draft.sceneFrame ?? 0}
                onChange={(event) =>
                  update('sceneFrame', Number(event.target.value))
                }
              />
            </label>
            <p className="helper-note">
              0
              表示未指定。使用运镜参考时，填写对应时间帧；更换帧后需重新确认空景。
            </p>
            <label className="input-label">
              空景描述（可选，留空生成白底）
              <textarea
                rows="5"
                value={draft.scenePrompt || ''}
                onChange={(event) => update('scenePrompt', event.target.value)}
                placeholder="场景、时间、机位、光线与需要保留的空间关系…"
              />
            </label>
            <label className="input-label">
              人物入景描述
              <textarea
                rows="4"
                value={draft.actorPrompt || ''}
                onChange={(event) => update('actorPrompt', event.target.value)}
                placeholder="人物动作、表情、视线与画面关系…"
              />
            </label>
            <button
              className="button primary full"
              onClick={save}
              disabled={busy}
            >
              保存镜头设置
            </button>
          </>
        )}
        {stage === 'references' && (
          <>
            <p className="section-copy">
              选择左侧素材，指定它在这个镜头中的用途。
            </p>
            <ImagePreview asset={selectedAsset} empty="选择左侧的一张参考图" />
            {selectedAsset && (
              <>
                <label className="input-label">
                  参考用途
                  <select
                    value={usage}
                    onChange={(event) => setUsage(event.target.value)}
                  >
                    {usageRoles.map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="button primary full"
                  onClick={() => onLink(selectedAsset.id, usage)}
                  disabled={busy}
                >
                  <Icon name="link" size={15} />
                  绑定到当前镜头
                </button>
              </>
            )}
            <div className="section-title">
              <span>已绑定</span>
              <span>{shot.references?.length || 0}</span>
            </div>
            {(shot.references || []).length ? (
              <div className="reference-list">
                {shot.references.map((item) => (
                  <div
                    className="reference-row"
                    key={`${item.id}-${item.usageRole}`}
                  >
                    <img src={`/api/assets/${item.id}/content`} alt="" />
                    <div>
                      <strong>{item.name}</strong>
                      <span>
                        {usageRoles.find(([id]) => id === item.usageRole)?.[1]}
                      </span>
                    </div>
                    <button
                      className="icon-button small"
                      title="移除此用途"
                      aria-label={`移除 ${item.name} 的用途`}
                      onClick={() => onUnlink(item.id, item.usageRole)}
                      disabled={busy}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="quiet">还没有绑定参考图。</p>
            )}
          </>
        )}
        {stage === 'whitebox' && (
          <>
            <p className="section-copy">
              在白膜中摆好机位与人物，再导出构图参考。
            </p>
            <div className="info-card">
              <span className="info-icon">
                <Icon name="cube" />
              </span>
              <div>
                <strong>
                  {box ? `白膜版本 ${box.revision}` : '可调整的虚拟片场'}
                </strong>
                <p>
                  {box
                    ? '相机、人物和道具可在白膜视图中调整。'
                    : '新建一个基础白膜场景，默认控制拍摄相机。'}
                </p>
              </div>
            </div>
            <button
              className="button primary full"
              onClick={onOpenWhitebox}
              disabled={busy}
            >
              <Icon name="camera" size={16} />
              {box ? '打开白膜视图' : '创建并打开白膜'}
            </button>
            <p className="helper-note">
              {capabilities.blender?.ready
                ? capabilities.blender.detail
                : capabilities.blender?.detail || '正在检查 Blender 连接…'}
            </p>
          </>
        )}
        {stage === 'scene' && (
          <>
            <p className="section-copy">场景可选。不填写且未选用空景图片时，可直接到人物步骤生成白底人物。</p>
            <ImagePreview asset={scene} empty="空景候选将在这里显示" />
            <label className="input-label">
              空景提示词（可选）
              <textarea
                rows="5"
                value={draft.scenePrompt || ''}
                onChange={(event) => update('scenePrompt', event.target.value)}
                placeholder="描述空间、天气、时间和光线；留空且未选空景时使用白底…"
              />
            </label>
            <button
              className="button secondary full"
              onClick={save}
              disabled={busy}
            >
              保存提示词
            </button>
            <BatchCountPicker
              count={runCount}
              freeSlots={freeSlots}
              maxConcurrent={maxConcurrent}
              onChange={setRunCount}
              disabled={busy}
            />
            <button
              className="button primary full"
              onClick={() => execute('scene', runCount)}
              disabled={
                busy ||
                !browserReady ||
                freeSlots < runCount
              }
            >
              <Icon name="sparkle" size={15} />
              {runCount > 1 ? `执行空景任务（同时 ${runCount} 份）` : '执行空景任务'}
            </button>
            {browserReady && freeSlots < runCount && (
              <p className="helper-note">
                当前剩余 {freeSlots} 个并发名额，可减少本次份数或调高上方并发上限。
              </p>
            )}
            <CandidateGallery
              title="本镜头空景候选对比"
              items={sceneCandidates}
              currentId={shot.sceneAssetId}
              disabled={busy || shotHasActive}
              onPick={onSetScene}
            />
            {!browserReady && (
              <div className="inline-notice">
                <strong>连接后执行网页生图</strong>
                <span>
                  点击上方连接按钮，在扩展页面允许连接。如果选到欢迎页，工作台会在该标签页打开
                  GPT。也可复制任务让 Codex 接管。
                </span>
                <button onClick={() => onCopyTask('scene')}>
                  复制空景任务指令
                </button>
              </div>
            )}
            <div className="section-title">
              <span>已有图片？</span>
            </div>
            <p className="control-help">
              从左侧选择一张图片，设为空景候选后再审核。
            </p>
            <button
              className="button ghost full"
              onClick={() => onSetScene(selectedAsset?.id)}
              disabled={busy || !selectedAsset}
            >
              {selectedAsset
                ? `设为候选：${selectedAsset.name}`
                : '先从左侧选择图片'}
            </button>
          </>
        )}
        {stage === 'approval' && (
          <>
            <p className="section-copy">
              使用场景时确认空间、机位和光线；无场景时可跳过，直接生成白底人物。
            </p>
            <ImagePreview asset={scene} empty="请先生成或导入空景候选" />
            <CandidateGallery
              title="切换本镜头空景候选"
              items={sceneCandidates}
              currentId={shot.sceneAssetId}
              disabled={busy || shotHasActive}
              onPick={onSetScene}
            />
            {scene && (
              <div className="detail-list">
                <div>
                  <span>空景版本</span>
                  <strong>v{shot.sceneVersion}</strong>
                </div>
                <div>
                  <span>时间帧</span>
                  <strong>{shot.sceneFrame}</strong>
                </div>
                <div>
                  <span>当前状态</span>
                  <strong>{approved ? '已确认' : '待你确认'}</strong>
                </div>
              </div>
            )}
            <button
              className="button primary full"
              onClick={onApproveScene}
              disabled={busy || !scene || approved}
            >
              <Icon name="check" size={16} />
              {approved ? '空景已确认' : '确认这个空景'}
            </button>
          </>
        )}
        {stage === 'actor' && (
          <>
            <p className="section-copy">
              {whiteBackground ? '使用纯白背景与人物参考，无需生成或确认空景。' : '沿用已确认的空景与人物参考，检查比例与光线。'}
            </p>
            <div className={`approval-strip ${approved || whiteBackground ? 'approved' : ''}`}>
              <Icon name={approved || whiteBackground ? 'check' : 'lock'} size={16} />
              <span>
                {whiteBackground ? '白底模式 · 场景步骤可跳过' : approved ? `已使用空景 v${shot.sceneVersion}` : '请先确认空景'}
              </span>
            </div>
            <ImagePreview asset={actor} empty="人物入景候选将在这里显示" />
            <label className="input-label">
              人物提示词
              <textarea
                rows="5"
                value={draft.actorPrompt || ''}
                onChange={(event) => update('actorPrompt', event.target.value)}
                placeholder="动作、表情、视线、站位与真实感要求…"
              />
            </label>
            <button
              className="button secondary full"
              onClick={save}
              disabled={busy}
            >
              保存提示词
            </button>
            <BatchCountPicker
              count={runCount}
              freeSlots={freeSlots}
              maxConcurrent={maxConcurrent}
              onChange={setRunCount}
              disabled={busy}
            />
            <button
              className="button primary full"
              onClick={() => execute('actor', runCount)}
              disabled={
                busy ||
                (!approved && !whiteBackground) ||
                !browserReady ||
                freeSlots < runCount
              }
            >
              <Icon name="sparkle" size={15} />
              {whiteBackground
                ? (runCount > 1 ? `生成白底人物（同时 ${runCount} 份）` : '生成白底人物')
                : (runCount > 1 ? `执行人物入景（同时 ${runCount} 份）` : '执行人物入景')}
            </button>
            {browserReady && freeSlots < runCount && (
              <p className="helper-note">
                当前剩余 {freeSlots} 个并发名额，可减少本次份数或调高上方并发上限。
              </p>
            )}
            <CandidateGallery
              title="本镜头人物候选对比"
              items={actorCandidates}
              currentId={shot.actorAssetId}
              disabled={busy || shotHasActive}
              onPick={onSetActor}
            />
            {!browserReady && (
              <div className="inline-notice">
                <strong>连接后执行网页生图</strong>
                <span>连接 GPT 后即可生成白底人物；使用场景时需先确认空景。</span>
                <button
                  onClick={() => onCopyTask('actor')}
                  disabled={!approved && !whiteBackground}
                >
                  复制人物任务指令
                </button>
              </div>
            )}
          </>
        )}
        {stage === 'review' && (
          <>
            <p className="section-copy">
              检查人物身份、肤质、服装、光线与空间关系。
            </p>
            <ImagePreview asset={actor} empty="人物入景完成后，在这里审核" />
            <CandidateGallery
              title="切换本镜头人物候选"
              items={actorCandidates}
              currentId={shot.actorAssetId}
              disabled={busy || shotHasActive}
              onPick={onSetActor}
            />
            <div className="review-points">
              <span>人物相似度</span>
              <span>自然肤质</span>
              <span>接地阴影</span>
              <span>场景一致性</span>
            </div>
            <button
              className="button primary full"
              onClick={onApproveActor}
              disabled={busy || !actor || shot.status !== 'actor_candidate'}
            >
              <Icon name="check" size={16} />
              {shot.status === 'completed' ? '成图已确认' : '确认这张成图'}
            </button>
          </>
        )}
        {stage === 'output' && (
          <>
            <p className="section-copy">
              打包本镜头所用的原图、提示词与版本记录。
            </p>
            <ImagePreview
              asset={actor || scene}
              empty="生成或导入图片后可导出"
            />
            <div className="export-list">
              <div>
                <Icon name="image" size={15} />
                <span>原始参考图与候选图</span>
              </div>
              <div>
                <Icon name="target" size={15} />
                <span>提示词与版本信息</span>
              </div>
              <div>
                <Icon name="cube" size={15} />
                <span>白膜工程、预览与运镜数据</span>
              </div>
            </div>
            <a
              className={`button primary full ${!scene && !actor && !box ? 'disabled-link' : ''}`}
              href={
                scene || actor || box
                  ? `/api/shots/${shot.id}/export`
                  : undefined
              }
            >
              <Icon name="download" size={16} />
              导出素材包
            </a>
            <p className="helper-note">素材包中的状态会标明候选或已确认。</p>
          </>
        )}
      </div>
      <div className="inspector-footer">
        <span className="footer-mark">T</span>
        <span>让每一个镜头更接近真实。</span>
      </div>
    </aside>
  );
}
