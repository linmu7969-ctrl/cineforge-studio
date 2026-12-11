"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import {
  ArrowUp,
  AtSign,
  Box,
  Check,
  ChevronDown,
  Expand,
  Images,
  Languages,
  Link2,
  RectangleHorizontal,
  SlidersHorizontal,
  Undo2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { ImageModelMenu, imageModels } from "@/components/ImageModelMenu";
import { useCanvasStore } from "@/store/canvasStore";
import { cancelBrowserImageTask, generateWorkbenchNode, openWorkbenchView, registerBrowserImage, resumeBrowserImageDownload, updateWorkbenchNode, useWorkbenchStatus, workbenchGenerationInput, workbenchProjectId, type BrowserImageTask } from "@/lib/workbenchApi";

type ImageEditorVariant = "empty" | "prompt" | "referenced" | "tool" | "panorama";
export type ImageEditorHeight = 191 | 211 | 252 | 274;

interface ImageEditPanelProps {
  ownerNodeId: string;
  zoom: number;
  variant: ImageEditorVariant;
  panelHeight?: ImageEditorHeight;
  initialPrompt?: string;
  initialReferences?: string[];
  generationSettings?: string;
  imageImport?: { chooseFile: () => void; uploading: boolean; error: string | null };
  webTask?: BrowserImageTask | null;
}

const webImageProviders = [
  { id: "gpt-web", name: "GPT 网页版", url: "https://chatgpt.com/" },
  { id: "gemini-web", name: "Gemini 网页版", url: "https://gemini.google.com/app" },
  { id: "google-flow", name: "Google Flow", url: "https://flow.google.com/" },
] as const;

const autoLinkCandidates = [
  { id: "character", name: "陈默", image: "/images/scene-coffee-1.png", token: "@陈默（图片 1）" },
  { id: "prop", name: "咖啡", image: "/images/scene-coffee-2.png", token: "@咖啡（图片 2）" },
];

export function ImageEditPanel({
  ownerNodeId,
  zoom,
  variant,
  panelHeight,
  initialPrompt,
  initialReferences,
  generationSettings,
  imageImport,
  webTask,
}: ImageEditPanelProps) {
  if (variant === "panorama") {
    return (
      <PanoramaEditPanel
        ownerNodeId={ownerNodeId}
        zoom={zoom}
        panelHeight={panelHeight}
        initialReferences={initialReferences}
        generationSettings={generationSettings}
      />
    );
  }

  return (
    <StandardImageEditPanel
      ownerNodeId={ownerNodeId}
      zoom={zoom}
      variant={variant}
      panelHeight={panelHeight}
      initialPrompt={initialPrompt}
      initialReferences={initialReferences}
      generationSettings={generationSettings}
      imageImport={imageImport}
      webTask={webTask}
    />
  );
}

function StandardImageEditPanel({
  ownerNodeId,
  zoom,
  variant,
  panelHeight,
  initialPrompt = "",
  initialReferences = [],
  generationSettings = "16:9 · 低画质 · 1K · 1张",
  imageImport,
  webTask,
}: ImageEditPanelProps) {
  const [prompt, setPrompt] = useState(initialPrompt);
  const [references, setReferences] = useState(initialReferences);
  const [showAutoLink, setShowAutoLink] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const project = workbenchProjectId();
  const workbench = Boolean(project);
  const statusInfo = useWorkbenchStatus();
  const canvas = useCanvasStore(state => state.getActiveCanvas());
  const data = canvas?.nodes.find(node => node.id === ownerNodeId)?.data;
  const linkedImages = workbench ? canvas?.edges.filter(edge => edge.target === ownerNodeId)
    .flatMap(edge => {
      const source = canvas.nodes.find(node => node.id === edge.source);
      const image = source?.data.imageUrl;
      return typeof image === "string" && image ? [{ edgeId: edge.id, image, name: String(source?.data.filename ?? "参考图") }] : [];
    }) ?? [] : references.map((image, index) => ({ edgeId: null, image, name: `参考 ${index + 1}` }));
  const hasOwnImage = workbench && typeof data?.imageUrl === "string" && Boolean(data.imageUrl);
  const [useSelfRef, setUseSelfRef] = useState(true);
  const [ratio, setRatio] = useState(typeof data?.studioRatio === "string" ? data.studioRatio : "16:9");
  const [customModel, setCustomModel] = useState(typeof data?.studioModel === "string" ? data.studioModel : "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  useEffect(() => {
    if (!workbench) return;
    setPrompt(typeof data?.prompt === "string" ? data.prompt : initialPrompt);
    setRatio(typeof data?.studioRatio === "string" ? data.studioRatio : "16:9");
    setCustomModel(typeof data?.studioModel === "string" ? data.studioModel : "");
    setError("");
    setCopiedPrompt(false);
  }, [ownerNodeId, workbench]);
  const status = data?.studioState;
  const pending = status === "queued" || status === "running";
  const webProvider = workbench ? webImageProviders.find(provider => provider.id === data?.studioImageSource) : undefined;
  const taskId = typeof data?.studioWebImageTaskId === "string" ? data.studioWebImageTaskId : null;
  const switchingBlocked = submitting || pending || Boolean(data?.studioSubmission) || Boolean(imageImport?.uploading) || Boolean(taskId);
  const webError = webTask?.error || (typeof data?.studioWebImageError === "string" ? data.studioWebImageError : "");
  const webStatus = taskId
    ? webTask?.stage === "submitted" ? "网页已提交，正在等待原图"
      : webTask?.stage === "claimed" ? "Aside 正在准备并提交"
        : webTask && !webTask.auto ? "等待 Aside 领取" : "已排队，等待自动生成"
    : copiedPrompt ? "已复制提示词" : data?.studioWebImageResult ? "原图已回填" : "";
  const imageService = statusInfo?.services.image;
  const imageConfigured = Boolean(imageService?.configured);
  const effectiveImageModel = customModel || imageService?.model || "";
  const bailianImagePresets = statusInfo?.settings?.imageProvider === "bailian"
    ? ["qwen-image-3.0", "qwen-image-3.0-pro"]
    : [];
  const imagePresetList = [...new Set([...(imageService?.model ? [imageService.model] : []), ...bailianImagePresets])];
  const webReferences = !webProvider ? [] : [
    ...(hasOwnImage && useSelfRef ? [{ image: String(data?.imageUrl), name: `当前图 · ${String(data?.filename || "图片")}`, edgeId: null }] : []),
    ...linkedImages,
  ].filter(({ image }) => /^\/(?![\\/])|^data:image\/|^blob:/.test(image));
  const copyWebPrompt = async () => {
    if (!canvas) return;
    setError("");
    const input = workbenchGenerationInput(canvas, ownerNodeId, prompt);
    if (!input.prompt) {
      setError("请输入提示词，或连入一个文本节点");
      return;
    }
    try {
      await navigator.clipboard.writeText(`${input.prompt}\n\n画幅比例：${ratio}`);
      setCopiedPrompt(true);
    } catch {
      setError("浏览器未允许复制，请检查剪贴板权限");
    }
  };
  const submit = async () => {
    if (!workbench) return setSubmitted(true);
    setError("");
    setSubmitting(true);
    try {
      await generateWorkbenchNode(ownerNodeId, {
        kind: "image",
        prompt,
        aspectRatio: ratio,
        model: customModel || undefined,
        useSelfAsReference: hasOwnImage && useSelfRef,
      });
    }
    catch (problem) { setError((problem as Error).message); }
    finally { setSubmitting(false); }
  };
  const register = async () => {
    if (!webProvider || switchingBlocked) return;
    setSubmitting(true);
    setError("");
    try { await registerBrowserImage(ownerNodeId, webProvider.id, prompt, ratio, Boolean(hasOwnImage && useSelfRef)); }
    catch (problem) { setError((problem as Error).message); }
    finally { setSubmitting(false); }
  };
  const cancel = async () => {
    if (!project || !taskId) return;
    setError("");
    try { await cancelBrowserImageTask(project, taskId); }
    catch (problem) { setError((problem as Error).message); }
  };
  
  // 芯片展示当前模型名；选择仅更新本地草稿，不触发生成。
  const [model, setModel] = useState(imageModels[0]);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const selectImageSource = (source: "api" | (typeof webImageProviders)[number]["id"]) => {
    if (!canvas || switchingBlocked) return;
    updateWorkbenchNode(canvas.id, ownerNodeId, { studioImageSource: source });
    setModelMenuOpen(false);
    setCopiedPrompt(false);
    setError("");
    if (source === "api" && !imageConfigured) openWorkbenchView("settings");
  };
  const resolvedPanelHeight =
    panelHeight ?? (variant === "empty" ? 191 : variant === "prompt" ? 211 : 274);
  const canSuggest = !workbench && prompt.trim().length > 0 && references.length === 0;
  const referenceItems = linkedImages;
  const topControls = referenceItems.length > 0
    ? ["参考", "标记", "风格"]
    : ["标记", "风格"];

  const acceptAutoLink = () => {
    const newReferences = autoLinkCandidates.map((candidate) => candidate.image);
    const tokenPrefix = autoLinkCandidates.map((candidate) => candidate.token).join("、");
    setReferences(newReferences);
    setPrompt((value) => `${tokenPrefix}。${value}`);
    setShowAutoLink(false);
  };

  return (
    <div
      data-image-edit-panel
      data-owner-node-id={ownerNodeId}
      className="nodrag nowheel nopan pointer-events-none absolute -bottom-[17px] left-1/2 z-20 w-[660px] -translate-x-1/2 translate-y-full origin-top"
      // The bordered node is the containing block, so 17 flow units produce the source's 16-unit outer gap.
      style={{ transform: `scale(${1 / zoom})` }}
    >
      <section
        className="pointer-events-none relative flex w-full flex-col rounded-2xl border border-[#363636] bg-[#262626] p-3 shadow-[0_22px_60px_rgba(0,0,0,0.5)]"
        // Source-observed height is explicit per known node; variant is compatibility fallback only.
        style={workbench ? { minHeight: 168 } : { height: resolvedPanelHeight }}
      >
        {!workbench && (
          <button type="button" data-inert="true" title="展开编辑器本地离线版暂未启用"
            className="pointer-events-auto absolute right-3 top-3 flex size-7 cursor-default items-center justify-center rounded-lg text-[#6f6f6f]"
            aria-label="展开编辑器">
            <Expand size={15} />
          </button>
        )}

        {workbench ? (
          <div className="pointer-events-auto flex min-h-[26px] shrink-0 flex-wrap items-center gap-2 text-xs">
            {hasOwnImage && (
              <button
                type="button"
                aria-pressed={useSelfRef}
                onClick={() => setUseSelfRef(value => !value)}
                className={cn(
                  "flex h-[26px] items-center gap-1 rounded-full px-2.5 transition-colors",
                  useSelfRef ? "bg-[#09caf5]/20 text-[#8ce8fa]" : "bg-white/[0.06] text-[#9a9a9a] hover:bg-white/[0.1]",
                )}
              >
                <Images size={13} />
                <span>{useSelfRef ? "已选当前图为参考（图生图）" : "仅文生图（不参考当前图）"}</span>
              </button>
            )}
            <span className="text-[#8a8a8a]">
              {referenceItems.length > 0
                ? `已连入 ${referenceItems.length} 张参考图`
                : !hasOwnImage
                  ? "输入提示词直接生图，或从左侧连入参考图"
                  : ""}
            </span>
          </div>
        ) : (
          <div data-image-editor-top-controls className="pointer-events-none flex h-[26px] shrink-0 items-center gap-1 pr-9">
            {topControls.map((label) => (
              <button
                key={label}
                type="button"
                data-image-editor-control={label}
                data-inert="true"
                title={`${label}本地离线版暂未启用`}
                className="pointer-events-auto flex h-[26px] w-[54px] cursor-default items-center justify-center gap-1 rounded-full bg-white/[0.06] text-xs text-[#6f6f6f]"
              >
                {label === "参考" ? <Images size={13} /> : label === "标记" ? <AtSign size={13} /> : <Box size={13} />}
                {label}
              </button>
            ))}
          </div>
        )}

        {showAutoLink && (
          <div data-image-editor-autolink-popover className="pointer-events-auto absolute left-3 right-3 top-12 z-10 flex h-14 items-center rounded-xl border border-[#09caf5]/25 bg-[#202a2c] px-3 shadow-xl">
            <div className="flex -space-x-1.5">
              {autoLinkCandidates.map((candidate) => (
                <div key={candidate.id} className="relative size-8 overflow-hidden rounded-lg border border-[#262626]">
                  <Image src={candidate.image} alt={candidate.name} fill sizes="32px" className="object-cover" unoptimized />
                </div>
              ))}
            </div>
            <span className="ml-2 text-xs text-[#b8c5c7]">匹配到陈默、咖啡 2 个画布素材</span>
            <button type="button" onClick={acceptAutoLink} className="ml-auto flex h-7 items-center gap-1 rounded-lg bg-[#09caf5] px-2.5 text-xs text-[#162125]"><Check size={12} />引用</button>
          </div>
        )}

        {referenceItems.length > 0 && (
          <div className="mt-2 flex h-[47px] shrink-0 items-center gap-[9px]">
            {referenceItems.map((reference, index) => (
              <div
                key={`${reference.image}-${index}`}
                data-image-editor-reference
                className="pointer-events-none group/reference relative size-[47px] overflow-hidden rounded-lg border border-white/10"
              >
                <Image src={reference.image} alt={`${reference.name}参考`} fill sizes="47px" className="object-cover" unoptimized />
                <span className="absolute left-0.5 top-0.5 flex size-4 items-center justify-center rounded-full bg-[#202020]/90 text-[9px] text-white">{index + 1}</span>
                <button type="button" onClick={() => {
                  if (reference.edgeId) useCanvasStore.getState().removeEdge(reference.edgeId);
                  else setReferences(items => items.filter((_, itemIndex) => itemIndex !== index));
                }} aria-label={`移除${reference.name}参考`} className="pointer-events-auto absolute right-0.5 top-0.5 hidden size-4 items-center justify-center rounded-full bg-black/75 text-white group-hover/reference:flex"><X size={9} /></button>
              </div>
            ))}
          </div>
        )}

        <textarea
          value={prompt}
          onChange={(event) => { setPrompt(event.target.value); setSubmitted(false); setCopiedPrompt(false); }}
          onBlur={() => { if (workbench && canvas && data?.prompt !== prompt) updateWorkbenchNode(canvas.id, ownerNodeId, { prompt, studioRatio: ratio }); }}
          placeholder="可直接文字生图，或上传图片输入文字指令对图片进行编辑，如：将背景改为雪夜"
          aria-label="图片生成提示词"
          className={cn(
            "pointer-events-auto min-h-0 flex-1 resize-none bg-transparent text-sm leading-6 text-[#ededed] outline-none selection:bg-[#09caf5]/30 placeholder:text-[#5e5e5e]",
            variant === "empty" ? "mt-3" : "mt-2",
          )}
        />

        {webProvider && (
          <div className="pointer-events-auto mt-2 flex flex-wrap items-center gap-2 text-xs">
            <a href={webTask?.sourceUrl || webProvider.url} target="_blank" rel="noopener noreferrer" className="rounded-md bg-white/[0.07] px-2.5 py-1.5 hover:bg-white/[0.13]">打开 {webProvider.name}</a>
            {webTask?.stage === "submitted" && webTask.auto && webTask.error && project && (
              <button type="button" onClick={async () => {
                try { await resumeBrowserImageDownload(project, webTask.id); setError(""); }
                catch (problem) { setError((problem as Error).message); }
              }} className="rounded-md bg-white/[0.07] px-2.5 py-1.5 hover:bg-white/[0.13]">重试回填</button>
            )}
            {webError && <span role="alert" className="w-full text-[#ffaeae]">{webError}</span>}
            {webTask?.stage === "waiting" && <button type="button" onClick={() => void cancel()} className="rounded-md bg-white/[0.07] px-2.5 py-1.5 hover:bg-white/[0.13]">撤回任务</button>}
            <button type="button" onClick={() => void copyWebPrompt()} className="rounded-md bg-white/[0.07] px-2.5 py-1.5 hover:bg-white/[0.13]">复制提示词</button>
            {webReferences.length > 0 && (
              <details className="relative">
                <summary className="cursor-pointer rounded-md bg-white/[0.07] px-2.5 py-1.5 hover:bg-white/[0.13]">下载参考图（{webReferences.length}）</summary>
                <ul className="absolute bottom-full left-0 z-30 mb-1 max-h-48 w-56 overflow-auto rounded-lg border border-white/10 bg-[#292929] p-1.5 shadow-xl">
                  {webReferences.map(({ image, name, edgeId }) => (
                    <li key={edgeId ?? "current"}>
                      <a href={image} download={name.replace(/^当前图 · /, "")} className="block truncate rounded px-2 py-1.5 hover:bg-white/10">{name}</a>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {imageImport && (!taskId || webTask?.stage === "submitted") && (
              <button type="button" onClick={imageImport.chooseFile} disabled={imageImport.uploading || (!taskId && switchingBlocked)} className="rounded-md bg-white/[0.07] px-2.5 py-1.5 hover:bg-white/[0.13] disabled:opacity-50">
                {imageImport.uploading ? "导入中…" : taskId ? "回填原图" : "导入生成图"}
              </button>
            )}
          </div>
        )}

        <footer className="pointer-events-none mt-2 flex h-[41px] shrink-0 items-end gap-1 border-t border-white/[0.07] pt-2 text-xs text-[#dfdfdf]">
          <div className="pointer-events-auto relative">
            {modelMenuOpen && !workbench && (
              <ImageModelMenu
                selectedId={model.id}
                onSelect={(next) => {
                  setModel(next);
                  setModelMenuOpen(false);
                }}
              />
            )}
            {modelMenuOpen && workbench && (
              <div className="absolute bottom-10 left-0 z-30 flex w-[260px] flex-col gap-2 rounded-xl border border-white/10 bg-[#292929] p-2.5 text-xs shadow-2xl">
                <span className="text-[11px] text-[#aaa]">选择生图方式</span>
                <div className="flex flex-col gap-1">
                  <button type="button" onClick={() => selectImageSource("api")} aria-pressed={!webProvider}
                    className="rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.08] aria-pressed:bg-white/[0.14]">图片 API</button>
                  {webImageProviders.map(provider => (
                    <button key={provider.id} type="button" onClick={() => selectImageSource(provider.id)} aria-pressed={webProvider?.id === provider.id}
                      className="rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.08] aria-pressed:bg-white/[0.14]">{provider.name}</button>
                  ))}
                </div>
                {!webProvider && (
                  <div className="flex flex-col gap-2 border-t border-white/10 pt-1">
                    {imagePresetList.length > 0 && (
                      <div className="flex flex-col gap-1">
                        {imagePresetList.map(preset => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              const next = preset === imageService?.model ? "" : preset;
                              setCustomModel(next);
                              if (canvas) updateWorkbenchNode(canvas.id, ownerNodeId, { studioModel: next });
                              setModelMenuOpen(false);
                            }}
                            className={cn(
                              "flex items-center justify-between rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.08]",
                              effectiveImageModel === preset && "bg-white/[0.14] text-white",
                            )}
                          >
                            <span className="truncate">{preset}</span>
                            {preset === imageService?.model && <span className="text-[10px] text-[#75d7e8]">默认</span>}
                          </button>
                        ))}
                      </div>
                    )}
                    <input
                      type="text"
                      aria-label="自定义图片模型"
                      placeholder="输入自定义模型 ID"
                      value={customModel}
                      onChange={event => {
                        const next = event.target.value;
                        setCustomModel(next);
                        if (canvas) updateWorkbenchNode(canvas.id, ownerNodeId, { studioModel: next });
                      }}
                      className="h-7 rounded-md border border-white/15 bg-[#1b1b1b] px-2 text-xs text-white outline-none focus:border-[#09caf5]"
                    />
                    <div className="flex items-center justify-between pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setCustomModel("");
                          if (canvas) updateWorkbenchNode(canvas.id, ownerNodeId, { studioModel: "" });
                          setModelMenuOpen(false);
                        }}
                        className="text-[11px] text-[#9a9a9a] hover:text-white"
                      >
                        恢复默认
                      </button>
                      <button
                        type="button"
                        onClick={() => { setModelMenuOpen(false); openWorkbenchView("settings"); }}
                        className="text-[11px] text-[#75d7e8] hover:underline"
                      >
                        打开模型 API 设置
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            <button
              data-image-editor-model
              type="button"
              onClick={() => setModelMenuOpen((open) => !open)}
              disabled={workbench && switchingBlocked}
              aria-expanded={modelMenuOpen}
              className={cn(
                "flex h-8 items-center gap-1.5 rounded-md px-1.5 hover:bg-white/[0.06] disabled:opacity-50",
                workbench && !webProvider && !imageConfigured && "text-[#f2c97d]",
              )}
            >
              <Link2 size={14} className="text-[#9a9a9a]" />
              <span className="max-w-[180px] truncate">{webProvider?.name ?? (workbench ? (imageConfigured ? effectiveImageModel : "图片 API · 未配置") : model.name)}</span>
              <ChevronDown size={12} className={cn("text-[#777] transition-transform", modelMenuOpen && "rotate-180")} />
            </button>
          </div>
          <span className="h-4 w-px bg-white/10" />
          {workbench ? <select aria-label="图片比例" value={ratio} onChange={event => {
            setRatio(event.target.value);
            setCopiedPrompt(false);
            if (canvas) updateWorkbenchNode(canvas.id, ownerNodeId, { studioRatio: event.target.value });
          }} className="pointer-events-auto h-8 rounded-md bg-[#2b2b2b] px-2">
            {["16:9", "1:1", "9:16", "4:3", "3:4", "3:2", "2:3"].map(value => <option key={value}>{value}</option>)}
          </select> : <button data-image-editor-settings data-inert="true" type="button" title="生成参数本地离线版暂未启用"
            className="pointer-events-auto flex h-8 cursor-default items-center gap-1 rounded-md px-1.5">
            <RectangleHorizontal size={14} className="text-[#9a9a9a]" />
            <span>{generationSettings}</span><ChevronDown size={12} className="text-[#777]" />
          </button>}
          {!workbench && <button data-image-editor-footer-icon data-inert="true" type="button" title="高级设置本地离线版暂未启用"
            className="pointer-events-auto flex size-8 cursor-default items-center justify-center rounded-md text-[#7a7a7a]" aria-label="高级设置"><SlidersHorizontal size={14} /></button>}
          <span className="ml-auto" />
          {webProvider ? <span role={error || imageImport?.error ? "alert" : "status"} className="max-w-[220px] truncate text-[#ccc]">
            {error || imageImport?.error || webStatus}
          </span> : workbench ? <span role={error || data?.studioError ? "alert" : "status"} className="max-w-[220px] truncate text-[#ccc]">
            {error || (typeof data?.studioError === "string" ? data.studioError : "") || (pending ? "正在生成" : status === "succeeded" ? "已生成" : "")}
          </span> : submitted && <span className="text-[#09caf5]">已创建本地生成任务</span>}
          {canSuggest && (
            <button
              data-image-editor-autolink
              data-image-editor-footer-icon
              type="button"
              onClick={() => setShowAutoLink((value) => !value)}
              className="pointer-events-auto flex size-8 items-center justify-center rounded-md text-[#9a9a9a] hover:bg-white/[0.06] hover:text-[#09caf5]"
              title="智能引用 AutoLink"
              aria-label="智能引用 AutoLink"
            >
              <Link2 size={15} />
            </button>
          )}
          {!workbench && <>
            <button data-image-editor-footer-icon data-inert="true" type="button" title="翻译本地离线版暂未启用"
              className="pointer-events-auto flex size-8 cursor-default items-center justify-center rounded-md text-[#7a7a7a]" aria-label="翻译"><Languages size={15} /></button>
            <button data-image-editor-footer-icon data-inert="true" type="button" title="撤销本地离线版暂未启用"
              className="pointer-events-auto flex size-8 cursor-default items-center justify-center rounded-md text-[#777]" aria-label="撤销"><Undo2 size={14} /></button>
          </>}
          {webProvider ? <button type="button" onClick={() => void register()} disabled={switchingBlocked} className="pointer-events-auto flex h-8 items-center whitespace-nowrap rounded-lg bg-white px-2.5 font-medium text-[#222] hover:bg-[#efefef] disabled:bg-white/[0.08] disabled:text-[#888]">生成图片</button>
            : <button data-image-editor-footer-icon type="button" onClick={() => void submit()} disabled={submitting || pending || imageImport?.uploading || !workbench && !prompt.trim()} className="pointer-events-auto flex size-8 items-center justify-center rounded-full bg-white text-[#222] hover:bg-[#efefef] disabled:bg-white/[0.08] disabled:text-[#555]" aria-label={status === "reconnect" ? "核对图片任务" : "生成图片"}><ArrowUp size={17} /></button>}
        </footer>
      </section>
    </div>
  );
}

interface PanoramaEditPanelProps {
  ownerNodeId: string;
  zoom: number;
  panelHeight?: ImageEditorHeight;
  initialReferences?: string[];
  generationSettings?: string;
}

function PanoramaEditPanel({
  ownerNodeId,
  zoom,
  panelHeight = 252,
  initialReferences = [],
  generationSettings = "2:1 · 标准画质 · 2K · 1张",
}: PanoramaEditPanelProps) {
  const [submitted, setSubmitted] = useState(false);
  const reference = initialReferences[0];

  return (
    <div
      data-image-edit-panel
      data-panorama-edit-panel
      data-owner-node-id={ownerNodeId}
      className="nodrag nowheel nopan pointer-events-none absolute -bottom-[17px] left-1/2 z-20 w-[660px] -translate-x-1/2 translate-y-full origin-top"
      // The panorama editor follows the same source-observed node anchor and inverse zoom model.
      style={{ transform: `scale(${1 / zoom})` }}
    >
      <section
        className="pointer-events-none relative flex w-full flex-col rounded-2xl border border-[#363636] bg-[#262626] p-3 shadow-[0_22px_60px_rgba(0,0,0,0.5)]"
        style={{ height: panelHeight }}
      >
        
        <button type="button" data-inert="true" title="全景编辑器暂不可展开" className="pointer-events-auto absolute right-3 top-3 flex size-7 cursor-default items-center justify-center rounded-lg text-[#8b8b8b]" aria-label="展开全景编辑器">
          <Expand size={15} />
        </button>

        <div className="flex h-[55px] shrink-0 items-start gap-2 pr-9">
          
          <button
            type="button"
            data-panorama-add-reference
            data-inert="true"
            title="全景参考图添加暂不可用"
            className="pointer-events-auto flex h-[26px] cursor-default items-center gap-1 rounded-full bg-white/[0.06] px-2.5 text-xs text-[#a5a5a5]"
          >
            <Images size={13} />
            +参考
          </button>
          {reference && (
            <div
              data-panorama-reference
              className="relative size-[47px] overflow-hidden rounded-lg border border-white/10"
            >
              <Image src={reference} alt="全景参考图" fill sizes="47px" className="object-cover" unoptimized />
              <span className="absolute left-0.5 top-0.5 flex size-4 items-center justify-center rounded-full bg-[#202020]/90 text-[9px] text-white">1</span>
            </div>
          )}
        </div>

        <div className="flex min-h-0 flex-1 items-start gap-3 rounded-lg bg-[#202020]/55 px-3 py-2.5">
          <span className="flex h-6 min-w-9 items-center justify-center rounded-md bg-[#6652d9]/20 px-1.5 text-[11px] font-medium text-[#a999ff]">
            720
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex h-6 items-center gap-2 text-sm text-[#ededed]">
              <span>720全景</span>
              <SlidersHorizontal size={13} className="text-[#777]" />
            </div>
            <p data-panorama-prompt className="mt-1 text-xs leading-5 text-[#858585]">
              点击生成，直接将场景图像转为720全景图，支持文生/参考图
            </p>
          </div>
        </div>

        <footer className="mt-2 flex h-[41px] shrink-0 items-end gap-1 border-t border-white/[0.07] pt-2 text-xs text-[#dfdfdf]">
          <button data-image-editor-model data-inert="true" type="button" title="全景模型选择暂不可用"
            className="pointer-events-auto flex h-8 cursor-default items-center gap-1.5 rounded-md px-1.5">
            <Link2 size={14} className="text-[#9a9a9a]" /><span>Lib Image</span><ChevronDown size={12} className="text-[#777]" />
          </button>
          <span className="h-4 w-px bg-white/10" />
          <button data-image-editor-settings data-inert="true" type="button" title="全景生成参数暂不可用"
            className="pointer-events-auto flex h-8 cursor-default items-center gap-1 rounded-md px-1.5">
            <RectangleHorizontal size={14} className="text-[#9a9a9a]" />
            <span>{generationSettings}</span><ChevronDown size={12} className="text-[#777]" />
          </button>
          <button data-image-editor-footer-icon data-inert="true" type="button" title="高级设置本地离线版暂未启用"
            className="pointer-events-auto flex size-8 cursor-default items-center justify-center rounded-md text-[#7a7a7a]" aria-label="高级设置"><SlidersHorizontal size={14} /></button>
          <span className="ml-auto" />
          {submitted && <span className="text-[#09caf5]">已创建本地全景任务</span>}
          <button
            data-panorama-submit
            data-image-editor-footer-icon
            type="button"
            onClick={() => setSubmitted(true)}
            className="pointer-events-auto flex size-8 items-center justify-center rounded-full bg-white text-[#222] hover:bg-[#efefef]"
            aria-label="生成720全景图"
          >
            <ArrowUp size={17} />
          </button>
        </footer>
      </section>
    </div>
  );
}
