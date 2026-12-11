export async function request(
  path,
  { method = 'GET', body, raw = false } = {},
) {
  const headers = {};
  if (body !== undefined && !raw) headers['Content-Type'] = 'application/json';
  if (raw && body?.type) headers['Content-Type'] = body.type;
  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  if (!response.ok) {
    let message = `请求失败（${response.status}）`;
    try {
      message = (await response.json()).error || message;
    } catch {
      /* The server may be unavailable. */
    }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

export const api = {
  internalPrompts: () => request('/api/internal-prompts'),
  saveInternalPrompts: body => request('/api/internal-prompts', { method: 'PUT', body }),
  projects: () => request('/api/projects'),
  createProject: (body) => request('/api/projects', { method: 'POST', body }),
  projectCanvas: (id) => request(`/api/projects/${id}/canvas`),
  openCineForge: (id) => request(`/api/projects/${id}/cineforge/open`, { method: 'POST' }),
  saveProjectLayout: (id, positions) => request(`/api/projects/${id}/layout`, { method: 'PUT', body: { positions } }),
  saveProjectCanvasPrefs: (id, prefs) => request(`/api/projects/${id}/canvas-prefs`, { method: 'PUT', body: { prefs } }),
  setProjectCanvasLink: (id, body) => request(`/api/projects/${id}/canvas-links`, { method: 'PUT', body }),
  batchLinkAsset: (id, body) => request(`/api/projects/${id}/batch-link`, { method: 'POST', body }),
  duplicateShot: (id, body = {}) => request(`/api/shots/${id}/duplicate`, { method: 'POST', body }),
  projectTrash: (id) => request(`/api/projects/${id}/trash`),
  deleteShot: (id) => request(`/api/shots/${id}`, { method: 'DELETE' }),
  restoreShot: (id) => request(`/api/shots/${id}/restore`, { method: 'POST' }),
  deleteAsset: (id) => request(`/api/assets/${id}`, { method: 'DELETE' }),
  restoreAsset: (id) => request(`/api/assets/${id}/restore`, { method: 'POST' }),
  wan3Config: () => request('/api/wan3/config'),
  saveWan3Config: body => request('/api/wan3/config', { method: 'PUT', body }),
  wan3Status: () => request('/api/wan3/status'),
  wan3Sources: id => request(`/api/wan3/shots/${id}/sources`),
  wan3Jobs: id => request(`/api/wan3/shots/${id}/jobs`),
  submitWan3: (id, body) => request(`/api/wan3/shots/${id}/jobs`, { method: 'POST', body }),
  pollWan3: id => request(`/api/wan3/jobs/${id}/poll`, { method: 'POST' }),
  resolveWan3: (id, resolution) => request(`/api/wan3/jobs/${id}/resolve`, { method: 'POST', body: { resolution } }),
  status: () => request('/api/status'),
  connectBlender: () => request('/api/blender/connect', { method: 'POST' }),
  connectBrowser: () => request('/api/browser/connect', { method: 'POST' }),
  browserStatus: () => request('/api/browser/status'),
  browserConfig: () => request('/api/browser/config'),
  saveBrowserConfig: (body) => request('/api/browser/config', { method: 'PUT', body }),
  disconnectBrowser: () =>
    request('/api/browser/disconnect', { method: 'POST' }),
  sequence: (id) => request(`/api/shots/${id}/sequence`),
  startSequence: (id, description, options = {}) => request(`/api/shots/${id}/sequence`, { method: 'POST', body: { description, ...options } }),
  approveSequence: (id, body) => request(`/api/shots/${id}/sequence/approve`, { method: 'POST', body }),
  resumeSequence: (id, sequenceId) => request(`/api/shots/${id}/sequence/resume`, { method: 'POST', body: { sequenceId } }),
  videoConfig: () => request('/api/video/config'),
  blenderDepthPreset: () => request('/api/video/presets/blender-depth'),
  saveVideoConfig: (body) => request('/api/video/config', { method: 'PUT', body }),
  videoStatus: () => request('/api/video/status'),
  videoJobs: (id) => request(`/api/shots/${id}/video`),
  submitVideo: (id, body) => request(`/api/shots/${id}/video`, { method: 'POST', body }),
  pollVideo: (id) => request(`/api/video/jobs/${id}`, { method: 'POST' }),
  resolveVideo: (id, resolution) => request(`/api/video/jobs/${id}/resolve`, { method: 'POST', body: { resolution } }),
  recoverRun: (id) => request(`/api/runs/${id}/recover`, { method: 'POST' }),
  shots: (projectId) => request(`/api/shots${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`),
  shot: (id) => request(`/api/shots/${id}`),
  createShot: (body) => request('/api/shots', { method: 'POST', body }),
  updateShot: (id, body) =>
    request(`/api/shots/${id}`, { method: 'PATCH', body }),
  saveLayout: (id, positions) =>
    request(`/api/shots/${id}/layout`, { method: 'PUT', body: { positions } }),
  assets: (projectId) => request(`/api/assets${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`),
  upload: (file, role, projectId) =>
    request(
      `/api/assets?name=${encodeURIComponent(file.name)}&role=${encodeURIComponent(role)}${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ''}`,
      { method: 'POST', body: file, raw: true },
    ),
  linkAsset: (id, assetId, role) =>
    request(`/api/shots/${id}/assets`, {
      method: 'POST',
      body: { assetId, role },
    }),
  unlinkAsset: (id, assetId, role) =>
    request(
      `/api/shots/${id}/assets/${assetId}?role=${encodeURIComponent(role)}`,
      { method: 'DELETE' },
    ),
  setScene: (id, body) =>
    request(`/api/shots/${id}/scene`, { method: 'POST', body }),
  setActor: (id, body) =>
    request(`/api/shots/${id}/actor`, { method: 'POST', body }),
  approveScene: (id, version) =>
    request(`/api/shots/${id}/approve-scene`, {
      method: 'POST',
      body: { version },
    }),
  approveActor: (id, assetId, version) =>
    request(`/api/shots/${id}/approve-actor`, {
      method: 'POST',
      body: { assetId, version },
    }),
  run: (id, kind, count = 1) =>
    request(`/api/shots/${id}/run`, { method: 'POST', body: count > 1 ? { kind, count } : { kind } }),
  cancelShotTasks: (id) => request(`/api/shots/${id}/cancel-tasks`, { method: 'POST', body: {} }),
  resolveRun: (id, resolution) =>
    request(`/api/runs/${id}/resolve`, {
      method: 'POST',
      body: { resolution },
    }),
  whitebox: (id) => request(`/api/shots/${id}/whitebox`),
  createWhitebox: (id) =>
    request(`/api/shots/${id}/whitebox`, { method: 'POST' }),
  transform: (id, body) =>
    request(`/api/shots/${id}/whitebox/transform`, { method: 'POST', body }),
  tracks: (id, body) =>
    request(`/api/shots/${id}/whitebox/tracks`, { method: 'POST', body }),
  capture: (id, body) =>
    request(`/api/shots/${id}/whitebox/capture`, { method: 'POST', body }),
  actual: (id) => request(`/api/shots/${id}/whitebox/actual`),
  adopt: (id, expectedRevision) =>
    request(`/api/shots/${id}/whitebox/adopt`, {
      method: 'POST',
      body: { expectedRevision },
    }),
  addObject: (id, body) =>
    request(`/api/shots/${id}/whitebox/add`, { method: 'POST', body }),
};
