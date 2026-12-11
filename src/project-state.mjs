// Selection generations prevent slow reads from committing after a switch away and back.
export function createSelectionScope() {
  let projectId = null, shotId = null, projectVersion = 0, shotVersion = 0;
  const reads = new Map();
  return {
    selectProject(id) { projectId = id; shotId = null; projectVersion++; shotVersion++; reads.clear(); },
    selectShot(id) { shotId = id; shotVersion++; },
    invalidateReads() { for (const [channel, read] of reads) reads.set(channel, read + 1); },
    capture(channel, includeShot = false) {
      const read = (reads.get(channel) || 0) + 1;
      reads.set(channel, read);
      return { channel, read, projectId, projectVersion, ...(includeShot ? { shotId, shotVersion } : {}) };
    },
    isCurrent(token) {
      return token.projectId === projectId && token.projectVersion === projectVersion
        && reads.get(token.channel) === token.read
        && (token.shotVersion === undefined || token.shotVersion === shotVersion && token.shotId === shotId);
    },
  };
}

export function mergeCanvasSnapshot(previous, incoming) {
  if (previous?.project?.id !== incoming.project.id) return incoming;
  const known = new Map(previous.shots.map(shot => [shot.id, shot]));
  return { ...incoming, shots: incoming.shots.map(shot => {
    const old = known.get(shot.id);
    if (!old) return shot;
    const next = { ...shot };
    for (const key of ['box', 'sequence', 'jobs', 'wan3Jobs']) {
      if (shot.errors?.[key]) next[key] = old[key];
    }
    return next;
  }) };
}
