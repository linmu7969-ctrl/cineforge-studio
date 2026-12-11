"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/store/uiStore";
import { useCanvasStore } from "@/store/canvasStore";
import { workbenchProjectId } from "@/lib/workbenchApi";


// 截图 38-script-selfwrite-clicked.png + 抽屉 DOM 采样）——脚本生成器
// 「自己编写分镜脚本」入口打开的全屏分镜脚本编辑器：
// 顶部 3 步 stepper（确认镜头/准备资产/合成提示词）+ 右上 0/3 进度与关闭；
// 10 列分镜表格（镜号/时长/画面描述/景别/光影氛围/对白旁白/音效/运镜/
// 最终提示词/操作），首行 1/5s，空单元格左上角 + 号；最终提示词列显示
// 「待生成提示词」；底部 + 添加镜头 与 → 下一步：准备资产。

// 三组新增虚线卡 + 「资产已生成，如再次生成将会覆盖…」提示；第 3 步为
// 同表格「最终提示词」列高亮 + 一键合成全部提示词；无上一步按钮；
// 下一步推进为本地导航；一键合成不触发真实生成（付费 AI 动作）。

interface StoryboardRow {
  shot: number;
  duration: string;
  description: string;
  shotSize: string;
  lighting: string;
  dialogue: string;
  soundEffect: string;
  cameraMove: string;
}

const initialRows: StoryboardRow[] = [
  { shot: 1, duration: "5s", description: "", shotSize: "", lighting: "", dialogue: "", soundEffect: "", cameraMove: "" },
];

const textColumns = [
  { key: "description", label: "画面描述", width: "w-[26%]" },
  { key: "shotSize", label: "景别", width: "w-[6%]" },
  { key: "lighting", label: "光影氛围", width: "w-[11%]" },
  { key: "dialogue", label: "对白/旁白", width: "w-[15%]" },
  { key: "soundEffect", label: "音效", width: "w-[11%]" },
  { key: "cameraMove", label: "运镜", width: "w-[9%]" },
] as const;

function EditableCell({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (next: string) => void;
  label: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  if (editing) {
    return (
      <input
        data-storyboard-cell-input
        value={draft}
        autoFocus
        aria-label={label}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          onChange(draft);
          setEditing(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            onChange(draft);
            setEditing(false);
          }
        }}
        className="h-full w-full bg-transparent px-2 text-xs text-[#e6e6e6] outline-none"
      />
    );
  }
  return (
    <button
      type="button"
      data-storyboard-cell
      aria-label={label}
      onClick={() => {
        setDraft(value);
        setEditing(true);
      }}
      className="group/cell relative h-full w-full px-2 py-1.5 text-left text-xs text-[#e6e6e6]"
    >
      {value ? (
        <span className="line-clamp-2">{value}</span>
      ) : (
        <span className="absolute left-1.5 top-1 text-[11px] leading-none text-[#5e5e5e] group-hover/cell:text-[#9a9a9a]">+</span>
      )}
    </button>
  );
}

export function StoryboardScriptEditor() {
  const isOpen = useUIStore((state) => state.isStoryboardEditorOpen);
  const close = useUIStore((state) => state.closeStoryboardEditor);
  const ownerId = useUIStore(state => state.storyboardSessionNodeId);
  const canvas = useCanvasStore(state => state.getActiveCanvas());
  const owner = canvas?.nodes.find(node => node.id === ownerId);
  const [localRows, setLocalRows] = useState<StoryboardRow[]>(initialRows);
  const [status, setStatus] = useState('');
  const inWorkbench = Boolean(workbenchProjectId() && owner);
  const rows = inWorkbench ? (owner?.data.storyboardRows as StoryboardRow[] | undefined) ?? initialRows : localRows;
  const images = canvas?.nodes.filter(node => node.type === 'image' && node.data.studioAssetId) ?? [];
  const assets = owner?.data.storyboardAssets as Record<string, string[]> | undefined;
  const setRows = (update: (current: StoryboardRow[]) => StoryboardRow[]) => {
    if (inWorkbench && ownerId) useCanvasStore.getState().updateNodeData(ownerId, { storyboardRows: update(rows) });
    else setLocalRows(update);
  };
  
  // 准备资产（角色/场景/道具 新增卡 + 覆盖提示）与合成提示词
  
  const [step, setStep] = useState(1);

  if (!isOpen) return null;

  const updateRow = (shot: number, key: keyof StoryboardRow, value: string) => {
    setRows((current) =>
      current.map((row) => (row.shot === shot ? { ...row, [key]: value } : row)),
    );
  };
  const promptFor = (row: StoryboardRow) => textColumns.flatMap(column =>
    row[column.key].trim() ? [`${column.label}：${row[column.key]}`] : []).join('\n');
  const createVideoNodes = () => {
    if (!ownerId || !rows.some(row => row.description.trim())) {
      setStatus('请先填写至少一个镜头的画面描述');
      return;
    }
    const state = useCanvasStore.getState();
    const referenceIds = [...new Set(Object.values(assets ?? {}).flat())].slice(0, 8);
    let count = 0;
    for (const row of rows.filter(row => row.description.trim())) {
      state.addDerivedNode(ownerId, 'video', {
        filename: `镜头 ${row.shot}`, prompt: promptFor(row), durationSeconds: Math.max(2, Math.min(30, Number.parseInt(row.duration) || 5)),
      }, { offset: { x: 180, y: count * 390 } });
      const destination = useCanvasStore.getState().selectedNodeId;
      if (!destination) continue;
      for (const source of referenceIds) {
        if (images.some(image => image.id === source)) state.addEdge({
          id: `e-${source}-${destination}`, source, target: destination, sourceHandle: 'source', targetHandle: 'target', type: 'default',
        });
      }
      count++;
    }
    setStatus(`已添加 ${count} 个视频节点，可逐个确认生成`);
  };

  return (
    <div
      data-storyboard-editor
      aria-label="分镜脚本编辑器"
      className="fixed inset-0 z-[280] flex flex-col bg-[#0d0d0d]/[0.97]"
    >
      <div className="flex items-start justify-center gap-16 pt-5">
        {[
          { step: 1, title: "确认镜头", subtitle: `${rows.length}个镜头待核对` },
          { step: 2, title: "准备资产", subtitle: inWorkbench ? `${images.length} 个可引用素材` : "暂无资产" },
          { step: 3, title: "合成提示词", subtitle: `${inWorkbench ? rows.filter(row => promptFor(row)).length : 0}/${rows.length} 已填写` },
        ].map((item, index) => (
          <div key={item.step} className="flex items-center gap-16">
            {index > 0 && <span className="h-px w-28 bg-white/10" />}
            <div
              className={cn(
                "flex items-center gap-2.5 rounded-xl px-3 py-1.5",
                item.step === step && "bg-white/[0.07]",
              )}
            >
              <span
                className={cn(
                  "flex size-7 items-center justify-center rounded-full text-sm",
                  item.step === step ? "bg-[#e8e8e8] text-[#1a1a1a]" : "border border-white/15 text-[#8c8c8c]",
                )}
              >
                {item.step}
              </span>
              <span className="leading-tight">
                <span className={cn("block text-sm", item.step === step ? "text-[#ededed]" : "text-[#8c8c8c]")}>
                  {item.title}
                </span>
                <span className="block text-[11px] text-[#6e6e6e]">{item.subtitle}</span>
              </span>
            </div>
          </div>
        ))}
      </div>
      <div className="absolute right-5 top-5 flex items-center gap-3">
        {inWorkbench && <span className="text-xs text-[#adadad]" role="status">{status}</span>}
        <button
          type="button"
          data-storyboard-close
          aria-label="关闭分镜脚本编辑器"
          onClick={close}
          className="rounded-lg p-1.5 text-[#a5a5a5] hover:bg-white/[0.07] hover:text-white"
        >
          <X size={18} />
        </button>
      </div>

      {step === 2 ? (
        <div className="mt-5 flex-1 overflow-auto px-6 pb-16">
          {["角色", "场景", "道具"].map((group) => (
            <div key={group} data-storyboard-asset-group={group} className="mb-6">
              <h3 className="text-sm text-[#d8d8d8]">{group}</h3>
              
              {inWorkbench ? <div className="mt-2 flex flex-wrap gap-2">
                {images.map(image => <label key={image.id} className="flex cursor-pointer items-center gap-2 rounded bg-white/5 px-2 py-1 text-xs text-[#ccc]">
                  <input type="checkbox" checked={assets?.[group]?.includes(image.id) ?? false} onChange={event => {
                    if (!ownerId) return;
                    const selected = assets?.[group] ?? [];
                    const next = event.target.checked ? [...selected, image.id] : selected.filter(id => id !== image.id);
                    useCanvasStore.getState().updateNodeData(ownerId, { storyboardAssets: { ...assets, [group]: next } });
                  }} />
                  {String(image.data.filename || '图片素材')}
                </label>)}
                {!images.length && <span className="text-xs text-[#929292]">请先把参考图片加入画布</span>}
              </div> : <button
                type="button"
                data-storyboard-asset-add
                data-inert="true"
                title="资产新增暂不可用"
                aria-label={`新增${group}资产`}
                className="mt-2 flex h-[190px] w-[195px] cursor-default flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-white/[0.14] text-[#8c8c8c]"
              >
                <span className="text-2xl leading-none">+</span>
                <span className="text-xs">新增</span>
              </button>}
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-5 flex-1 overflow-auto px-6 pb-16">
          <div className="min-w-[1180px] rounded-md border border-white/[0.06]">
            <div className="flex bg-[#1a1a1a] text-xs text-[#a5a5a5]">
              <span className="w-[4%] px-2 py-2.5 text-center">镜号</span>
              <span className="w-[4%] px-2 py-2.5 text-center">时长</span>
              {textColumns.map((column) => (
                <span key={column.key} className={cn("border-l border-white/[0.06] px-2 py-2.5", column.width)}>{column.label}</span>
              ))}
              <span className={cn("w-[8%] border-l border-white/[0.06] px-2 py-2.5", step === 3 && "bg-white/[0.08] text-[#ededed]")}>
                最终提示词
              </span>
              <span className="w-[5%] border-l border-white/[0.06] px-2 py-2.5 text-center">操作</span>
            </div>
          {rows.map((row) => (
            <div key={row.shot} data-storyboard-row={row.shot} className="flex border-t border-white/[0.06]">
              <span className="w-[4%] py-3 text-center text-xs text-[#d0d0d0]">{row.shot}</span>
              <span className="w-[4%] py-3 text-center text-xs text-[#d0d0d0]">{inWorkbench
                ? <EditableCell label={`镜头 ${row.shot} 时长`} value={row.duration} onChange={value => updateRow(row.shot, 'duration', value)} />
                : row.duration}</span>
              {textColumns.map((column) => (
                <span key={column.key} className={cn("min-h-[52px] border-l border-white/[0.06]", column.width)}>
                  <EditableCell
                    label={column.label}
                    value={row[column.key]}
                    onChange={(next) => updateRow(row.shot, column.key, next)}
                  />
                </span>
              ))}
              <span className="w-[8%] border-l border-white/[0.06] px-2 py-3 text-center text-xs text-[#6e6e6e]">
                {inWorkbench && step === 3 ? promptFor(row) || '待填写' : '待生成提示词'}
              </span>
              <span className="flex w-[5%] items-center justify-center border-l border-white/[0.06]">
                
                {inWorkbench ? <button type="button" className="px-2 text-xs text-[#ccc]" disabled={rows.length <= 1}
                  onClick={() => setRows(current => current.filter(item => item.shot !== row.shot).map((item, index) => ({ ...item, shot: index + 1 })))}>
                  删除
                </button> : <button type="button" data-storyboard-row-menu data-inert="true" aria-label={`镜头${row.shot}操作`} title="行操作菜单暂不可用" className="cursor-default rounded px-1.5 py-0.5 text-[#8c8c8c]">···</button>}
              </span>
            </div>
          ))}
          </div>
        </div>
      )}

      <div className="flex items-center justify-between px-6 py-4">
        {step === 2 ? (
          <span data-storyboard-asset-notice className="flex items-center gap-1.5 text-xs text-[#8c8c8c]">
            {inWorkbench ? '勾选的素材会连到新建的视频节点。' : '请为镜头准备参考素材'}
          </span>
        ) : (
          <button
            type="button"
            data-storyboard-add-shot
            onClick={() =>
              setRows((current) => [
                ...current,
                {
                  shot: current.length + 1,
                  duration: "5s",
                  description: "",
                  shotSize: "",
                  lighting: "",
                  dialogue: "",
                  soundEffect: "",
                  cameraMove: "",
                },
              ])
            }
            className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-[#d8d8d8] hover:bg-white/[0.06]"
          >
            <span className="text-base leading-none">+</span> 添加镜头
          </button>
        )}
        {inWorkbench && step > 1 && <button type="button" className="rounded bg-white/10 px-3 py-2 text-xs" onClick={() => setStep(step - 1)}>上一步</button>}
        {inWorkbench && step === 3 && <button type="button" className="rounded-full bg-white px-4 py-2 text-sm text-[#222]" onClick={createVideoNodes}>创建视频节点</button>}
        {step === 1 && (
          <button
            type="button"
            data-storyboard-next-step
            data-storyboard-next="assets"
            onClick={() => setStep(2)}
            className="flex items-center gap-1.5 rounded-full bg-[#e8e8e8] px-4 py-2 text-sm text-[#1a1a1a] hover:bg-white"
          >
            → 下一步：准备资产
          </button>
        )}
        {step === 2 && (
          <button
            type="button"
            data-storyboard-next-step
            data-storyboard-next="prompts"
            onClick={() => setStep(3)}
            className="flex items-center gap-1.5 rounded-full bg-[#e8e8e8] px-4 py-2 text-sm text-[#1a1a1a] hover:bg-white"
          >
            → 下一步：合成提示词
          </button>
        )}
        {step === 3 && !inWorkbench && (
          /* */
          <button
            type="button"
            data-storyboard-synthesize-all
            data-inert="true"
            title="一键合成全部提示词（真实合成为付费 AI 动作，clone 不触发）"
            className="flex cursor-default items-center gap-1.5 rounded-full bg-[#e8e8e8] px-4 py-2 text-sm text-[#1a1a1a]"
          >
            一键合成全部提示词
          </button>
        )}
      </div>
    </div>
  );
}
