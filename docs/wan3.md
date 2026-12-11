# Wan3.0 独立流程

打开工作台，选择镜头，再进入 **Wan3.0**。原“视频接口”“首尾帧”和 ComfyUI 节点继续按原方式使用。

1. 填写百炼地域、业务空间 ID、API Key，保存 Wan3.0 配置。Key 留空表示保留已保存值。
   业务空间 ID 可在百炼控制台查看；若页面显示 `https://ws-xxx.cn-beijing.maas.aliyuncs.com/...`，其中 `ws-xxx` 就是该空间标识。[官方获取说明](https://help.aliyun.com/zh/model-studio/obtain-the-app-id-and-workspace-id)。
2. 检查百炼连接。此步骤验证临时上传鉴权；实际模型权限、额度仍需生成确认。
3. 选择当前版本的已确认成图及输入模式：
   - **参考 Blender 运镜**：图片提供人物与场景，后台从已保存的 Blender 工程导出普通白模视频，用作运镜参考。图片按选择顺序作为普通参考，不带原多关键帧的帧号约束。参考视频为原速 1–15 秒，与输出时长合计最多 30 秒。
   - **锁首帧 / 首尾帧**：选择一张首帧和可选尾帧，只发送图片。运镜要求可以写进描述。
4. 填写生成描述，提交百炼。任务后台每隔至少 15 秒查询，成功后保存本机 MP4。页面可预览、下载成片和本次参考片、相机清单。

运镜参考属于模型引导，精度须用短片实测，不保证逐帧一致。

提交结果不明时，先在百炼核对原任务，再填写原 `task_id` 继续查询。只有确认原任务后才释放本地待核对记录。下载失败可以继续保存同一个云端任务，不会重新生成。

新配置、任务、参考片和成片位于数据目录的 `wan3/`，不会改写旧 `video/` 配置和制作序列。

官方依据：[视频生成 API](https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference)、[运镜参考指南](https://help.aliyun.com/zh/model-studio/wan3-video-generation-prompt-guide)、[临时文件上传](https://help.aliyun.com/zh/model-studio/get-temporary-file-url)。
