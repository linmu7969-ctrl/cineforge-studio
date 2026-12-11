"use client";

import { memo, useRef, useState } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/store/canvasStore";
import { generateWorkbenchNode, openWorkbenchView, useWorkbenchStatus, workbenchProjectId } from "@/lib/workbenchApi";

export interface TextNodeData extends Record<string, unknown> {
  content: string;
}

export type TextNodeType = Node<TextNodeData>;

/* */
function DocGlyph() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 20 20" fill="none">
      <path
        d="M17.4 0A2.6 2.6 0 0 1 20 2.6v14.8a2.6 2.6 0 0 1-2.6 2.6H2.6A2.6 2.6 0 0 1 0 17.4V2.6A2.6 2.6 0 0 1 2.6 0zM4 16.26h8v-1.8H4zm0-3.57h12V7.3H4zm0-3.57h12v-1.8H4z"
        fill="currentColor"
      />
    </svg>
  );
}

/* */
const actionButtons = [
  "自己编写内容",
  "文生视频",
  "图片反推提示词",
  "文字生音乐",
  "GVLM 3.1",
] as const;

/* */
function TextNodeComponent({ id, data }: NodeProps<TextNodeType>) {
  const [activeAction, setActiveAction] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const recordedEdit = useRef(false);
  const workbench = Boolean(workbenchProjectId());
  const statusInfo = useWorkbenchStatus();
  const textConfigured = Boolean(statusInfo?.services.text.configured);
  const updateNode = useCanvasStore(state => state.updateNodeData);
  const pending = data.studioState === 'queued' || data.studioState === 'running';

  const generate = async () => {
    setProblem("");
    setSubmitting(true);
    try { await generateWorkbenchNode(id, { kind: "text", prompt: data.content || "" }); }
    catch (error) { setProblem((error as Error).message); }
    finally { setSubmitting(false); }
  };

  return (
    <div className="relative" style={{ width: 350 }}>
      
      <div className="absolute left-0 top-[-28px] flex w-full items-center gap-1 text-[#8f8f8f]">
        <DocGlyph />
        <span className="truncate text-[13px]">文本节点</span>
      </div>
      {/* 卡壳 */}
      <div className="node-shell relative flex h-[350px] w-full flex-col overflow-hidden rounded-xl border border-[#363636] bg-[#171717] p-3">
        {workbench ? <>
          <textarea className="nodrag nowheel nopan min-h-0 flex-1 resize-none rounded-lg bg-white/[0.03] p-2 text-sm leading-6 outline-none"
            value={data.content || ""} aria-label="文本内容" placeholder="写下你的文本或生成要求"
            onFocus={() => { recordedEdit.current = false; }}
            onChange={event => {
              const content = event.target.value;
              if (content === (data.content || "")) return;
              updateNode(id, { content }, { recordHistory: !recordedEdit.current });
              recordedEdit.current = true;
            }} />
          <footer className="mt-2 flex items-center justify-between gap-2">
            <span role={problem || data.studioError ? "alert" : "status"} className="min-w-0 flex-1 truncate text-xs text-[#aaa]">
              {problem || (typeof data.studioError === "string" ? data.studioError : "") || (pending ? "正在生成" : statusInfo && !textConfigured ? "未配置文本模型" : statusInfo?.services.text.model || "")}
            </span>
            {statusInfo && !textConfigured && (
              <button type="button" onClick={() => openWorkbenchView("settings")} className="nodrag shrink-0 rounded-md bg-white/[0.08] px-2 py-1 text-xs text-[#f2c97d] hover:bg-white/[0.14]">
                去配置文本模型
              </button>
            )}
            <button type="button" disabled={submitting || pending} onClick={() => void generate()} className="nodrag shrink-0 rounded-md bg-[#333] px-2 py-1 text-xs disabled:opacity-50">
              {data.studioState === "reconnect" ? "核对文本任务" : "生成文本"}
            </button>
          </footer>
        </> : <>
        <span className="mb-2 text-[11px] text-[#777]">尝试:</span>
        <div className="flex flex-wrap gap-1.5">
          {actionButtons.map((label) => (
            <button
              key={label}
              type="button"
              data-text-action={label}
              onClick={() => setActiveAction(label)}
              className={cn(
                "flex h-7 items-center rounded-full px-2.5 text-xs transition-colors",
                activeAction === label
                  ? "bg-white/[0.1] text-[#f7f7f7]"
                  : "bg-white/[0.05] text-[#aaa] hover:bg-white/[0.09] hover:text-white",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        
        <div className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-lg bg-white/[0.03] p-2">
          <p className="text-xs leading-5 text-[#a5a5a5]">
            {data.content || "写下你想讲的故事、场景或角色设定。"}
          </p>
        </div>
        </>}
      </div>
      
      <Handle type="target" position={Position.Left} id="target" isConnectable />
      <Handle type="source" position={Position.Right} id="source" isConnectable />
    </div>
  );
}

export const TextNode = memo(TextNodeComponent);
