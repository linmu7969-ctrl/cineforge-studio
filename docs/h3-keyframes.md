# H3 多关键帧

镜头「首尾帧」页新增 `videoMode: "keyframes"`，选择「多关键帧」，再点击「Blender → 多关键帧 → 视频」。
沿用现有空景、人物逐帧制作与人工确认流程，全部确认前不会提交 H3。`first` 和 `endpoints` 保持原有行为。

- `keyframeCount`：创建 sequence 请求中的可选整数，默认 `3`，允许 `3–9`；面板可设置。采样方式为在已保存的相机运动起止时间内均匀取样，包含首尾。
- `frameAssetIds`：多关键帧确认请求中 `{slot: assetId}` 的完整列表；中间帧也必须检查通过。
- `VideoBridge.submitKeyframes(..., {dryRun: true})`：只返回 `{dryRun, prompt, keyframes}`，不上传、不入队、不创建视频任务。返回图片名是待上传名称。

采样数量及原始 Blender 帧号保存在 `sequence.bundle`。提交记录另存每张图的哈希、原始帧号及 H3 `frameIdx`。
映射公式：`round((frame - start) / (end - start) * (length - 1))`，按整个镜头归一化时间；原动画比 H3 时长更长或更短时会相应压缩或拉伸。
当前模板为 `124` 帧、`24fps`、`608×352`，所以 `[1, 63, 124]` 映射为 `[0, 62, 123]`。

运行时从工作流唯一的 `MiniMaxH3ImageToVideo` 派生副本，首帧继续接 `first_frame`，其他每张图使用独立的 `LoadImage → MiniMaxH3AddGuide`。
AddGuide 只串联 `positive`（输出 0），每个节点共用 H3 latent（输出 1）和 VAE，最后的条件输出接回采样条件消费者。
这是离散图片引导，不会把相机矩阵直接注入模型，也不把三张图片当作视频片段批次。全局工作流及磁盘上的首尾帧模板不改写。

## 离线 dry-run

创建本地 `frames.json`，`image` 为计划使用的 ComfyUI input 相对文件名：

```json
{
  "frames": [
    {"frame": 1, "image": "first.png"},
    {"frame": 63, "image": "middle.png"},
    {"frame": 124, "image": "last.png"}
  ],
  "prompt": "Slow camera movement following the supplied keyframes."
}
```

```powershell
node scripts/h3-keyframes-dry-run.mjs data/keyframes-dry-run/frames.json data/keyframes-dry-run/prompt.json
npm test
npm run build
# 可选：独立 Blender 后台渲染检查，不连接或替换当前 Blender 场景
$env:TUNSENG_TEST_KEYFRAMES = '1'
node --test tests/blender.integration.test.mjs
Remove-Item Env:TUNSENG_TEST_KEYFRAMES
```

脚本只写本地 prompt 和 `.frames.json` 映射清单，不访问网络，也不写 ComfyUI input/output 或共享目录。
`D:\ComfyUI (2)\ComfyUI\input` / `output` 为本机实际目录；本次验证只读节点接口和本地实现，未向 `/prompt` 提交。
