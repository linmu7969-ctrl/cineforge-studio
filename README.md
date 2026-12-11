<div align="center">

<img src="./docs/assets/hero.png" alt="CineForge Studio Banner" width="100%" />

# CineForge Studio

**本地优先（Local-First）的 AI 影视与短剧导演无限画布工作台**  
*Infinite Node Canvas · 6 Director-Grade Agent Skills · Zero-API-Cost Web Automation & BYO Model Gateways*

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.16-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![React 19](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![SQLite](https://img.shields.io/badge/SQLite-Local_First-0f172a?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![FFmpeg](https://img.shields.io/badge/FFmpeg-Media_Toolbox-007808?logo=ffmpeg&logoColor=white)](https://ffmpeg.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-6ee7b7.svg)](./LICENSE)

</div>

---

## 项目简介

**CineForge Studio** 是一套面向 AI 短剧、广告短片与电影感视觉创作的**本地一体化导演工作台**。它将**曜石暗黑风格无限节点画布（Infinite Node Canvas）**、**内置 6 大专业导演 Skill 的创作 Agent** 以及 **本地 FFmpeg 剪辑/抽帧工具箱** 整合在同一个浏览器界面中：

- **无需付费 API 也能跑通全链路**：通过可选的本机 Aside 浏览器会话桥接，可直接调用已登录的 **Gemini 网页版**、**ChatGPT 网页版**（实时流式 Agent 建图）以及 **Google Flow（Nano Banana 写实生图 + Veo 首尾帧视频）**，自动完成提交与无损原片回填。
- **自有商业 API 即插即用**：原生适配 **阿里云百炼（Wan 3.0 / Wan 2.7 / Qwen-Image 3.0）**、**火山方舟（Seedance）** 与任意 **OpenAI 兼容接口**。所有密钥在本机使用 `AES-256-GCM` 加密落盘，前端绝不明文回传。
- **两条命令即刻部署**：无需手工拼装多个前后端仓库，无需强制安装 Blender 或复杂代理；克隆后执行 `npm run setup && npm start`（或 Windows 直接双击 `start-workbench.cmd`）即可获得完整同款体验。

---

## 功能演示 / Demo

> **42 秒完整流程演示（1080p · 中英双语字幕 · 氛围配乐）**：从曜石暗黑无限画布出发，展示 6 大导演 Skill、自绘模型菜单、Agent 流式分镜自动建图连线、单节点生图回填、视频全模式控镜、本地 FFmpeg 时间线裁切导出 MP4，以及本地 AES-256-GCM 加密模型 API 配置。

<div align="center">

<a href="./docs/assets/demo-1080p.mp4">
  <img src="./docs/assets/demo-preview.webp" alt="CineForge Studio 1080p 功能演示预览" width="100%" />
</a>

**[▶ 观看 / 下载完整 1080p 有声演示视频（MP4 · 3.1 MB）](./docs/assets/demo-1080p.mp4)**

</div>

---

## 核心特性

### 1. 曜石暗黑电影级无限画布（`CineForge Canvas`）
- **全模态节点自由连线**：支持 `文本 / 剧本节点`、`图像生成节点（首帧 / 尾帧 / 角色资产）`、`视频生成节点`、`音频节点` 与 `智能时间线剪辑节点`。
- **首尾帧并联锁定拓扑**：支持将**首帧图片**与**尾帧图片**并联接入同一视频节点（`首帧 → 视频` + `尾帧 → 视频`），精准控制镜头起止构图与机位运动。
- **自动泳道排版与防丢持久化**：支持一键 Dagre 自动整理画布、撤销/重做、跨标签页乐观锁冲突保护；所有节点状态、提示词和生成历史实时持久化至本地 SQLite，媒体原文件直接落盘保存。

### 2. 双引擎驱动：零 API 成本网页模式 + 自有 API 直连

| 模式 | 适用场景 | 支持能力 |
| :--- | :--- | :--- |
| **模式 A：免费网页自动化**<br>*(基于本机 Aside 会话桥接)* | 零 API 预算起步、追求写实画质与首尾帧控镜 | • **Agent 对话建图**：`Gemini 网页版 (免费)` / `GPT 网页版 (免费)` 实时 DOM 增量流式输出，自动在画布铺设节点与连线<br>• **生图 / 图生图**：`Google Flow (Nano Banana)`、`Gemini 网页版`、`GPT 网页版` 参考图锁定生成并回填原图<br>• **首尾帧视频**：`Google Flow (Veo)` 自动上传首尾关键帧、轮询进度并回填无损 MP4 |
| **模式 B：自有 API 直连**<br>*(本地 AES-256-GCM 加密存储)* | 批量自动化生产、团队私有化部署 | • **文本 / Agent**：任意 OpenAI `/v1/chat/completions` 兼容接口（支持 Tool Calling）<br>• **图片生成**：阿里云百炼 `qwen-image-3.0`（支持 1–3 张参考图）、OpenAI `/v1/images` 兼容接口<br>• **视频生成**：阿里云百炼 `wan2.7-t2v` / `wan2.7-i2v`、`Wan 3.0` 独立通道、火山方舟 `Seedance` |

### 3. 内置 6 大导演级创作 Skill（反抽卡提示词体系）
Agent 工作台内置 6 套针对 AI 视频物理弱点深度调优的导演级系统提示词，切换 Skill 时自动保留已输入草稿并联动画布自动建图：

1. **分镜导演（`storyboard`）**：按“主剧本概览节点（独立顶栏泳道，不串词污染下游）+ 逐镜 `首帧 → 尾帧 → 视频` 平行泳道”拆解多镜头短片，强制输出**七段式视频提示词**（画幅时长 / 景别机位 / 主体锚点 / 场景光线 / 起始→过程→落幅物理动作 / 运镜轨迹 / 负向物理稳定约束）。
2. **商品广告（`product-ad`）**：微距材质高光、流体物理与商业棚拍布光（轮廓光 / 柔光箱漫反射 / 焦点转移），杜绝包装文字畸变。
3. **画面灵感（`image-prompt`）**：真实光学镜头焦段（`24mm` / `35mm` / `50mm` / `85mm`）、胶片颗粒与自然皮肤毛孔质感，告别 AI 塑料磨皮感。
4. **脚本编剧（`script`）**：专为 AI 视频防抽卡设计的微短剧叙事结构（钩子开场 + `问题 → 动作 → 错落旁观反应`，自动规避多人交叉穿模、镜面反射文字与单镜多重连续动作）。
5. **镜头修改（`shot-edit`）**：读取当前画布已有节点拓扑，精准定位目标镜头微调景别、光线或运镜，绝不误伤相邻满意镜头。
6. **提示词优化（`prompt-polish`）**：将口语化想法一键升维为中英双语摄影级生图提示词 + 七段式物理控镜视频提示词（原生兼容 Google Flow Veo 与百炼 Wan 系列）。

### 4. 本地 FFmpeg 影视工具箱 & 可选 3D 机位白膜
- **本地无损媒体处理**：画布内置视频任意帧提取（用于下一镜首帧无缝接戏）、音轨剥离、多片段时间线裁剪与 MP4 拼接导出。
- **可选 Blender 3D 白膜与 ComfyUI 扩展**：经典视图（`?workspace=classic`）支持连接本机 Blender 录制 3D 相机轨道、手绘俯视拍摄路线、导出深度控制视频或接入本地 ComfyUI 工作流。**未安装 Blender 时自动优雅跳过，不影响主画布与 Agent 的任何功能。**

---

## 系统架构

```mermaid
flowchart LR
    Browser["浏览器工作台 UI<br/>127.0.0.1:7869"] --> Host["主网关 & 项目存储<br/>server/http.mjs (SQLite)"]
    Host --> Canvas["CineForge 无限画布前端<br/>cineforge-canvas (:7872)"]
    Host --> Studio["CineForge Studio 引擎 & Agent<br/>cineforge-studio (:7871)"]

    Studio --> Skills["6 大导演级创作 Skill<br/>七段式防抽卡提示词"]
    Studio --> Aside["免费网页桥接 (Aside)<br/>Gemini / GPT / Google Flow"]
    Studio --> API["自有 API 适配器<br/>百炼 Wan & Qwen / 方舟 / OpenAI"]
    Studio --> FFmpeg["本地 FFmpeg 工具箱<br/>抽帧 / 裁剪 / 拼接 / 音轨分离"]
    Host -. "可选扩展 (自动探测)" .-> Blender["Blender 3D 白膜 & ComfyUI"]
```

---

## 极速部署指南（2 步跑出同款效果）

### 环境要求
- **Node.js**：`>= 22.16.0`（推荐使用 Node.js 22 LTS 或 Node.js 24，依赖内置 `node:sqlite` 与 `--env-file-if-exists`）
- **FFmpeg**：已加入系统 `PATH`（用于画布视频抽帧、缩略图与剪辑拼接；Windows 可通过 `winget install Gyan.FFmpeg` 安装，macOS 可通过 `brew install ffmpeg` 安装）
- *(可选)* **Aside 桌面端与 CLI**：仅在使用“0 API 成本网页自动化模式”时需要
- *(可选)* **Blender 4.2+ / 5.x**：仅在使用经典 3D 白膜相机轨道时需要，未安装会自动跳过

### 方式一：跨平台命令行启动（macOS / Linux / Windows 通用）

```bash
# 1. 克隆仓库
git clone https://github.com/linmu7969-ctrl/cineforge-studio.git
cd cineforge-studio

# 2. 一键安装全部子模块依赖并完成前端构建（首次运行执行一次即可）
npm run setup

# 3. 启动工作台
npm start
```

终端输出 `工作台：http://127.0.0.1:7869/` 后，浏览器打开 **<http://127.0.0.1:7869/>** 即可直接进入曜石暗黑 **CineForge 创作画布与 Agent 工作台**！

### 方式二：Windows 懒人双击启动

克隆或下载解压仓库后，直接双击根目录的 **`start-workbench.cmd`**：
1. 首次运行会自动检测并安装依赖、构建三端静态资源；
2. 自动后台守护主服务与子工作区进程（不会改动或强杀其他非本工作台进程）；
3. 自动弹出浏览器并打开 `http://127.0.0.1:7869/`。

### 方式三：Docker Compose 部署（独立运行 `cineforge-studio` 核心引擎）

若只需在服务器或容器中独立运行 `cineforge-studio` 服务：

```bash
cd cineforge-studio
cp .env.example .env   # 按需填写 ACCESS_PASSWORD 与 API 配置
docker compose up -d --build
```

默认仅绑定宿主机回环地址 `127.0.0.1:3100`；如需公网反代暴露，请务必在 `.env` 中设置强 `ACCESS_PASSWORD`、`APP_ORIGIN` 与 `COOKIE_SECURE=true`。

---

## 模型接入配置（按需二选一或同时启用）

打开 `http://127.0.0.1:7869/` 后，可按你的习惯选择**免费网页模式**或**自有 API 模式**：

### 路线 A：零 API 成本网页模式（开箱同款体验）
1. 在本机打开 Aside 浏览器并登录你的 **Google（Gemini / Google Flow）** 或 **ChatGPT** 账号。
2. 进入工作台的 **CineForge Agent** 标签页：
   - 点击输入框左下角的模型胶囊，切换为 **`Gemini 网页版 (免费)`** 或 **`GPT 网页版 (免费)`**。
   - 选择任意导演 Skill（如 `分镜导演`），输入一句话故事创意并发送 —— Agent 会实时流式回复分镜方案，并在画布自动生成排版整齐的分镜节点与首尾帧连线！
3. 切换到 **CineForge 创作画布**：
   - 在图片节点选择 `Google Flow / Gemini / GPT 网页版` 生成首尾关键帧原图；
   - 在视频节点连入首帧与尾帧，选择 `Google Flow` 提交生成，完成后自动无损回填 MP4 视频到节点播放器。

### 路线 B：配置自有商业 API（百炼 / 火山方舟 / OpenAI 兼容）
1. 点击工作台左侧栏齿轮图标 **「引擎与提示词」**（或顶部设置入口），打开嵌入式模型配置面板：
   - **创作与对话（Text / Agent）**：填写支持 Tool Calling 的 OpenAI 兼容 Base URL（如百炼 `https://<workspace>.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`、OpenAI 或 DeepSeek）与 API Key，点击 **「验证并获取模型」** 选择模型并保存。
   - **图像生成（Image）**：选择 `百炼 (Qwen-Image 3.0)` 或 `OpenAI 兼容`，填写服务地址与 API Key。
   - **视频生成（Video）**：选择 `百炼 (Wan 2.7)`、`火山方舟 (Seedance)` 或 `OpenAI 兼容`，填写服务地址与 API Key。
2. 也可以在项目根目录将 [`.env.example`](./.env.example) 复制为 `.env` 预填默认环境变量（界面中保存的加密设置优先级高于环境变量）。

---

## 目录结构与常用命令

```text
cineforge-studio/
├── server/                 # 主工作台网关、项目 SQLite 存储、CineForge 进程编排与可选 Blender/Wan3 桥接
├── src/                    # 曜石暗黑外层工作台壳层、左侧工具导轨与经典分镜抽屉视图
├── cineforge-studio/       # 核心 AI 引擎：6 大导演 Skill、Agent SSE 流、API 加密配置与 Aside 网页自动化
├── cineforge-canvas/       # 无限节点画布前端：React Flow 节点拓扑、图片标注编辑、视频时间线剪辑
├── blender/                # 可选 Blender 3D 白膜与运镜参考导出 Python 脚本
├── workflows/              # 可选本地 ComfyUI 视频生成参考工作流模板
├── docs/                   # 架构资源、Wan 3.0 独立接入与画布使用文档
├── .env.example            # 无密钥环境变量配置模板
├── start-workbench.cmd     # Windows 一键安装/构建/启动入口
└── start-workbench.ps1     # PowerShell 守护进程与自动探测启动脚本
```

常用开发与自检命令：

```bash
npm run setup        # 安装根目录 + cineforge-studio + cineforge-canvas 依赖并构建全部前端资源
npm run build:all    # 重新构建全部三个前端包
npm start            # 启动完整工作台 (http://127.0.0.1:7869/)
npm run test:all     # 运行主工作台与 cineforge-studio 完整自动化测试套件
```

---

## 隐私与安全说明

- **零凭据源码包**：本仓库不含任何 API Key、业务空间 ID、Cookie、数据库快照或个人媒体资产。
- **本地加密存储**：首次启动时在本地 `data/` 目录（已被 `.gitignore` 严格排除）自动创建空白 SQLite 数据库与随机 256 位 `.master-key`，所有 API 密钥均经 `AES-256-GCM` 加密落盘，接口只返回脱敏状态，绝不向浏览器回传已存密钥。
- **回环保护与访问口令**：默认仅监听本机 `127.0.0.1` 并校验请求 Origin；如需局域网或公网反向代理访问，支持通过 `ACCESS_PASSWORD` 启用 `scrypt` 哈希登录鉴权与 `HttpOnly` 会话保护。

---

## 许可证与致谢

本项目基于 [MIT License](./LICENSE) 开源。画布与工作台子模块第三方开源组件声明详见 [`cineforge-studio/THIRD_PARTY_NOTICES.md`](./cineforge-studio/THIRD_PARTY_NOTICES.md) 与 [`cineforge-canvas/LICENSE`](./cineforge-canvas/LICENSE)。
