import sharp from 'sharp';

function svg(width, height, content) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="sans-serif">${content}</svg>`);
}

export async function annotateTopView(image, { frame, camera, actors = [], windows = [], props = [], path = [], overview = false }, { center, span }) {
  const { width, height } = await sharp(image).metadata();
  const pixel = ([x, y]) => [width * (0.5 + (x - center[0]) / span), height * (0.5 - (y - center[1]) / span)];
  const marker = (position, label, color, offset) => {
    const [x, y] = pixel(position);
    return `<circle cx="${x}" cy="${y}" r="7" fill="${color}" stroke="#15202e" stroke-width="2"/>
      <rect x="${x + 11}" y="${y + offset - 15}" width="${label.length * 10 + 10}" height="22" rx="4" fill="#15202e"/>
      <text x="${x + 16}" y="${y + offset + 1}" font-size="15" font-weight="700" fill="${color}">${label}</text>`;
  };
  const trail = path.map((position) => pixel(position));
  const route = trail.length > 1
    ? `<polyline points="${trail.map(([x, y]) => `${x},${y}`).join(' ')}" fill="none" stroke="#ffd166" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>`
    : '';
  const [x, y] = pixel(camera.position);
  const [dx, dy] = camera.forward;
  const horizontal = Math.hypot(dx, dy);
  const arrow = horizontal < 1e-6 ? '' : `<line x1="${x}" y1="${y}" x2="${x + 47 * dx / horizontal}" y2="${y - 47 * dy / horizontal}" stroke="#79bdff" stroke-width="4" marker-end="url(#arrow)"/>`;
  const title = overview ? '整段轨道顶视' : `顶视方位  /  F${frame}`;
  const overlay = svg(width, height, `
    <defs><marker id="arrow" markerUnits="userSpaceOnUse" markerWidth="14" markerHeight="14" viewBox="0 0 8 8" refX="7" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#79bdff"/></marker></defs>
    <rect width="${width}" height="42" fill="#15202e" fill-opacity=".93"/>
    <text x="15" y="27" fill="#f2f6ff" font-size="17" font-weight="700">${title}</text>
    <text x="${width - 15}" y="27" text-anchor="end" fill="#f2f6ff" font-size="15">+Y up   ·   +X right</text>
    ${route}
    ${windows.map(({ position }, i) => marker(position, `W${i + 1}`, '#71e6ae', -10)).join('')}
    ${actors.map(({ position }, i) => marker(position, `A${i + 1}`, '#ffbf66', 0)).join('')}
    ${props.map(({ position }, i) => marker(position, `P${i + 1}`, '#d7c4ff', 12)).join('')}
    ${arrow}${marker(camera.position, 'CAM', '#79bdff', 10)}
    <rect y="${height - 30}" width="${width}" height="30" fill="#15202e" fill-opacity=".93"/>
    <text x="15" y="${height - 10}" fill="#f2f6ff" font-size="14">CAM 相机 · A 人物 · P 物体 · W 窗 · 黄线轨道</text>`);
  return sharp(image).composite([{ input: overlay }]).png().toBuffer();
}

export async function composeStoryboard(panels) {
  const width = 440, gap = 12, heading = 38, cameraHeight = 268, topHeight = 336;
  const background = '#15202e';
  const columns = await Promise.all(panels.map(async ({ slot, frame, still, top }, index) => {
    const left = gap + index * (width + gap);
    const [cameraTile, topTile] = await Promise.all([
      sharp(still).resize(width, cameraHeight, { fit: 'contain', background }).png().toBuffer(),
      sharp(top).resize(width, topHeight, { fit: 'contain', background }).png().toBuffer(),
    ]);
    const label = svg(width, heading, `<text x="14" y="25" fill="#f2f6ff" font-size="18" font-weight="700">${slot.toUpperCase()}   /   F${frame}</text>`);
    return [
      { input: label, left, top: gap },
      { input: cameraTile, left, top: gap + heading },
      { input: topTile, left, top: gap + heading + cameraHeight + gap },
    ];
  }));
  return sharp({ create: { width: panels.length * width + (panels.length + 1) * gap,
    height: heading + cameraHeight + topHeight + 3 * gap, channels: 3, background } })
    .composite(columns.flat()).png().toBuffer();
}
