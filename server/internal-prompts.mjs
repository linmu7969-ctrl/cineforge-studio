import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

export const promptDefinitions = [
  { key: 'image.directFrame', label: '直接生成首尾成图', defaultValue: '请直接生成本镜头的一张最终画面，场景和人物在同一张图里完成。环境、机位和光线参考场景要求，是否出现人物及人物的身份、服装、动作、表情以本轮画面要求为准。只生成当前这一帧，不拼图。' },
  { key: 'image.directFrameReferences', label: '首尾成图参考用途', defaultValue: '人物身份参考控制五官与身份，服装参考控制衣着，场景参考控制空间与材质，构图参考控制站位和透视，布光参考控制照明。尾帧与首帧保持人物、服装、场景和道具一致，只按本帧要求改变动作和机位。' },
  { key: 'image.whiteActor', label: '无场景时的白底人物规则', defaultValue: '请直接生成一张写实电影人物候选。使用纯白色无缝背景，不添加场景、家具、建筑、风景或背景装饰；保留人物身份、服装、动作与表情要求，采用自然摄影布光和轻微接地阴影。' },
  { key: 'image.whiteScene', label: '无场景时的白底规则', defaultValue: '请直接生成一张纯白色无缝背景图片，无人物、无场景布置，不添加建筑、家具、风景、文字或水印。' },
  {
    "key": "image.scene",
    "label": "空景生成规则",
    "defaultValue": "请直接生成一张写实电影实拍空景候选。画面无人，不出现人物、人影、倒影里的人、文字、水印或标识。"
  },
  {
    "key": "image.actor",
    "label": "人物生成规则",
    "defaultValue": "请直接生成一张写实电影剧照候选，将人物加入附件1的空景底图 v{{sceneVersion}}。保持该底图的空间、机位、透视和光线，按人物要求安排表演、站位及接地阴影。人物的明暗方向、色温和阴影要与底图光源一致，脚和地面有真实接触。"
  },
  {
    "key": "image.style",
    "label": "图片整体风格",
    "defaultValue": "整体风格：现代都市写实，像真实电影摄影机拍下的剧照，竖屏短剧质感。超自然元素只在本轮画面要求里写到时出现，要克制、安静、自然地融入现实，不做廉价发光特效，不做卡通化、萌宠化或夸张的怪物造型。"
  },
  {
    "key": "image.sceneReferences",
    "label": "空景参考图用途",
    "defaultValue": "场景空间参考控制空间关系；构图参考控制机位、透视与构图；光线参考控制照明。"
  },
  {
    "key": "image.actorReferences",
    "label": "人物参考图用途",
    "defaultValue": "人物身份参考控制身份与五官；服装参考控制服装；其他场景参考只辅助理解空间，以附件1底图为准；构图参考控制站位与遮挡；光线参考应与底图协调。"
  },
  {
    "key": "image.identity",
    "label": "人物外貌与服装一致性",
    "defaultValue": "人物外貌以人物身份参考为准：脸型五官、发型发色、发饰、妆容保持一致；服装、鞋、配饰和指甲颜色以服装参考为准，不自行添加、替换或改色。画面只出现画面要求里写到的人物，不多出路人。手、手指和肢体结构自然正常。"
  },
  {
    "key": "image.whitebox",
    "label": "白模转换规则",
    "defaultValue": "如果附件是白膜，只将其作为空间几何、机位、比例与站位依据；将灰白方块和白膜材质转换为真实场景材质，不把占位物做成最终人物。"
  },
  {
    "key": "image.sceneQuality",
    "label": "空景摄影质感",
    "defaultValue": "保留真实材质细节、自然曝光和可信的空间光线，避免插画、游戏截图和CG渲染感。本轮只生成无人空景。"
  },
  {
    "key": "image.actorQuality",
    "label": "人物摄影质感",
    "defaultValue": "人物皮肤、头发、衣料和环境应有自然摄影细节，避免塑料肤质、过度磨皮和CG渲染感。"
  },
  {
    "key": "image.output",
    "label": "图片输出要求",
    "defaultValue": "只生成这一张候选图片，供我之后审核。"
  },
  {
    "key": "video.performance",
    "label": "视频默认表演规则",
    "defaultValue": "Use an everyday understated performance by default. Begin with the emotional state, lip posture and jaw tension visible in the reference frame. Preserve that emotion unless the described action motivates a change. Let facial responses arise and settle with the described event, with coordinated gaze, cheek, lip and jaw movement at the specified intensity and timing. Explicitly requested stronger emotions and full physical actions take priority at their specified intensity."
  },
  {
    "key": "codex.plan",
    "label": "镜头拆解规则",
    "defaultValue": "只根据镜头描述拆解镜头。返回 JSON，scenePrompt 和 actorPrompt 使用中文，motionPrompt 使用英文，不调用工具。\nmotionPrompt 只写正文；结构标签由工作台统一添加。用户指定的台词、画面文字保留原文。\nscenePrompt 只写空景、空间、光线。actorPrompt 写人物、服装、站位和动作。\nmotionPrompt 写本镜头运动和表演，使用连续动作描述：先写机位怎么动（推、拉、摇、移、跟、固定）及速度，再写人物从开始到结束的动作和表情变化；完整保留用户指定的动作、幅度、速度和顺序，不把复杂动作简化或替换成眨眼、呼吸；未指定的动作细节才采用自然表演，不自行添加人物、物体或特效。\n已有情绪要求时，motionPrompt 写清开场状态、剧情触发的转折与结束状态，以及眼神、眉眼和嘴唇随之联动的可见过程，保留用户指定强度与节奏；克制、面无表情等要求按原意表达。未指定情绪时沿用原表演意图。\n人物表演默认日常真实；未指定情绪变化时沿用已有的人物状态，不自行添加微笑、释然或情绪转折。明确要求微笑等反应时，写清剧情触发及出现、持续和回落，嘴唇和下颌自然开合，眼神、脸颊和嘴部连贯回应。用户明确指定的情绪强度、表演方式和完整肢体动作优先。\n整体为现代都市写实风格，超自然元素只在描述里有时才写，要克制安静地融入现实，不写廉价特效或夸张怪物造型。\n人物外貌和服装以已确认的定妆参考为准，actorPrompt 不改发型、发色、服装和配饰，只写站位、动作和表情。\ncameraMove 是相机本地右、上、前方向的位移米数，三项都在 -3 到 3。固定镜头填三个 0。\n现有轨道优先。没有轨道时，用约 5 秒的小幅移动，复杂绕拍交给用户画轨道。"
  },
  {
    "key": "codex.review",
    "label": "图片审核规则",
    "defaultValue": "只比较所附图片，不使用工具。图1是 GPT 候选，图2是该帧机位白模。其余是空景或人物一致性参考。\n只在明确有错时建议补跑。检查场景朝向、构图、人物数量、明显不符的服装或道具。\n同时检查：发型发色、发饰、服装颜色是否明显换了；手指或肢体是否明显畸形；画面里是否有多余文字、水印或乱码；风格是否明显变成插画、动漫或CG。\n白模只约束空间和构图，真实材质可以变化。无法确定身份或差异时保留给人审。"
  }
,
  {
    "key": "image.performanceV1",
    "label": "人物默认表演（旧版任务）",
    "defaultValue": "默认采用日常克制的表演，以小幅眼神、眉眼和嘴部回应表达情绪；微笑时默认轻微抬起嘴角，嘴唇自然相合，眼神轻微放松。用户明确指定的情绪强度、表演方式和完整肢体动作优先。"
  },
  {
    "key": "image.performanceV2",
    "label": "人物默认表演",
    "defaultValue": "默认采用日常克制的表演；未指定情绪变化时沿用已有的人物状态。嘴唇和下颌随当前动作自然开合，眼神、脸颊和嘴部连贯回应；表情变化的出现、持续和回落以剧情与本帧时刻为准。用户明确指定的情绪强度、表演方式和完整肢体动作优先。"
  },
  {
    "key": "video.identity",
    "label": "视频人物身份",
    "defaultValue": "Preserve the facial identity, hairstyle, clothing and accessories of the same person throughout the described action."
  },
  {
    "key": "video.expression",
    "label": "视频表情连续性",
    "defaultValue": "Facial identity remains continuous while gaze, brows and lips may change with the described performance, at the specified intensity and timing."
  },
  {
    "key": "video.occlusion",
    "label": "视频转头与遮挡",
    "defaultValue": "Allow head turns with physically correct facial perspective; after occlusion, reveal the same person."
  },
  {
    "key": "video.props",
    "label": "视频手部与道具",
    "defaultValue": "Keep hands and props continuous in shape, position and contact as they follow the described action."
  },
  {
    "key": "video.environment",
    "label": "视频空间与光线",
    "defaultValue": "Keep background geometry, lighting and time continuous while following the described camera motion."
  }

];
const defaults = Object.fromEntries(promptDefinitions.map(item => [item.key, item.defaultValue]));

function overrides(root) {
  if (!root || !existsSync(join(root, 'internal-prompts.json'))) return {};
  return JSON.parse(readFileSync(join(root, 'internal-prompts.json'), 'utf8'));
}

export function internalPrompt(key, root) {
  return overrides(root)[key] ?? defaults[key];
}

export function listInternalPrompts(root) {
  const saved = overrides(root);
  return promptDefinitions.map(item => ({ ...item, value: saved[item.key] ?? item.defaultValue }));
}

export function saveInternalPrompts(root, values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('提示词格式无效');
  const next = { ...overrides(root) };
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(defaults, key)) throw new Error('未知提示词');
    if (typeof value !== 'string' || !value.trim() || value.length > 20000) throw new Error('提示词不能为空，且不能超过 20000 字符');
    if (key === 'image.actor' && !value.includes('{{sceneVersion}}')) throw new Error('人物生成规则必须保留 {{sceneVersion}}');
    if (value === defaults[key]) delete next[key];
    else next[key] = value;
  }
  const file = join(root, 'internal-prompts.json');
  writeFileSync(file + '.tmp', JSON.stringify(next, null, 2), 'utf8');
  renameSync(file + '.tmp', file);
  return listInternalPrompts(root);
}
