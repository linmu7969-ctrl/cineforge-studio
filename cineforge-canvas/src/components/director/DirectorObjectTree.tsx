"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Camera,
  Copy,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Lock,
  Search,
  Trash2,
  Unlock,
  User,
  Users,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  DIRECTOR_GROUPABLE_KINDS,
  resolveGroupMemberRefs,
  useDirectorStore,
  type DirectorCharacterGroup,
  type DirectorObject,
  type DirectorObjectKind,
} from "@/store/directorStore";

const groupDefinitions: Array<{
  kind: DirectorObjectKind;
  label: string;
}> = [
  { kind: "character", label: "角色" },
  { kind: "prop", label: "场景物体" },
  { kind: "camera", label: "摄像机" },
];

function ObjectIcon({ object }: { object: DirectorObject }) {
  if (object.kind === "camera") return <Camera size={14} />;
  if (object.kind === "character") return <User size={14} />;
  return <Box size={14} />;
}

function GroupIcon() {
  return <Users size={14} aria-hidden="true" />;
}

function GroupRow({
  group,
  objects,
  query,
}: {
  group: DirectorCharacterGroup;
  objects: DirectorObject[];
  query: string;
}) {
  const selectedGroupId = useDirectorStore((state) => state.selectedGroupId);
  const selectGroup = useDirectorStore((state) => state.selectGroup);
  const deleteDirectorEntity = useDirectorStore(
    (state) => state.deleteDirectorEntity,
  );
  
  
  
  // ⟹ ⟹ 默认折叠 ⟹ ⟹ 组一建出来，成员就从树上消失了（D4）。
  const [expanded, setExpanded] = useState(true);
  const normalized = query.trim().toLocaleLowerCase("zh-CN");
  
  const members = resolveGroupMemberRefs(group)
    .map((member) => objects.find((object) => object.id === member.id))
    .filter((object): object is DirectorObject => Boolean(object));
  const matchingMembers = normalized
    ? members.filter((member) =>
        member.name.toLocaleLowerCase("zh-CN").includes(normalized),
      )
    : members;
  if (
    normalized &&
    !group.label.toLocaleLowerCase("zh-CN").includes(normalized) &&
    matchingMembers.length === 0
  ) {
    return null;
  }
  const selected = selectedGroupId === group.id;

  return (
    <div data-director-group-id={group.id} data-director-group-selected={selected}>
      <div
        role="treeitem"
        aria-selected={selected}
        onClick={() => selectGroup(group.id)}
        className={cn(
          "group flex h-8 cursor-default items-center gap-2 border-l-2 px-2 text-xs",
          selected
            ? "border-[#09caf5] bg-[#09caf5]/10 text-white"
            : "border-transparent text-[#b8b8b8] hover:bg-white/[0.04]",
        )}
      >
        <button
          type="button"
          data-director-group-action="toggle"
          aria-label={expanded ? `收起${group.label}` : `展开${group.label}`}
          onClick={(event) => {
            event.stopPropagation();
            setExpanded((value) => !value);
          }}
          className="flex h-6 w-6 shrink-0 items-center justify-center text-[#777] hover:text-white"
        >
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
        <span className={selected ? "text-[#5ddcff]" : "text-[#777]"}>
          <GroupIcon />
        </span>
        <span className="min-w-0 flex-1 truncate">{group.label}</span>
        <span className="text-[10px] tabular-nums text-[#686868]">
          {members.length}
        </span>
        <button
          type="button"
          data-director-delete-group={group.id}
          aria-label={`删除分组${group.label}`}
          title="删除分组并保留成员"
          onClick={(event) => {
            event.stopPropagation();
            deleteDirectorEntity({
              kind: "DELETE_GROUP",
              groupId: group.id,
              memberPolicy: "UNGROUP",
            });
          }}
          className="flex h-6 w-6 shrink-0 items-center justify-center text-[#686868] hover:text-[#f08d8d]"
        >
          <Trash2 size={12} />
        </button>
      </div>
      {expanded ? (
        <div
          data-director-group-expanded="true"
          
          
          // ★   都是 56；差别只在前导元素宽度 16 → 32）。
          
          role="group"
          aria-label={`${group.label}成员`}
        >
          {(normalized ? matchingMembers : members).map((member) => (
            <button
              key={member.id}
              type="button"
              data-director-group-member-id={member.id}
              
              // ★ 直接验「这个组同时含 camera 与 character」，而不必去翻 store。
              data-director-group-member-kind={member.kind}
              onClick={() => selectGroup(group.id)}
              className={cn(
                
                // ★   `border-l-2 border-transparent` ＝ 与组行同一条左边框盒（透明，不画）
                // ★   `w-6` ＝ 对齐组行那个 24px 的折叠按钮位
                
                // ★   加上两处 `gap-2` ⟹ ⟹ 成员文本正好落在「组文本 + 16px」。
                // ★ ★ 之前这里用容器的 `pl-4` 做缩进 ⟹ ⟹ 成员文本反而比组文本**左 17px**
                // ★   （组行有 24px 折叠按钮、成员行没有）⟹ ⟹ 视觉上「成员没缩进」。
                "flex h-7 w-full items-center gap-2 border-l-2 border-transparent pr-2 text-left text-[11px]",
                selected
                  ? "text-[#d9f8ff]"
                  : "text-[#777] hover:bg-white/[0.04] hover:text-white",
              )}
            >
              <span className="w-6 shrink-0" aria-hidden="true" />
              <span className="w-4 shrink-0" aria-hidden="true" />
              <span className="text-[#626262]">
                <ObjectIcon object={member} />
              </span>
              <span className="min-w-0 flex-1 truncate">{member.name}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function DirectorObjectTree() {
  const objects = useDirectorStore((state) => state.objects);
  const groups = useDirectorStore((state) => state.groups);
  const selectedObjectId = useDirectorStore((state) => state.selectedObjectId);
  const selectedObjectIds = useDirectorStore((state) => state.selectedObjectIds);
  const selectedGroupId = useDirectorStore((state) => state.selectedGroupId);
  const selectObject = useDirectorStore((state) => state.selectObject);
  const toggleObjectSelection = useDirectorStore(
    (state) => state.toggleObjectSelection,
  );
  const updateObject = useDirectorStore((state) => state.updateObject);
  const copyDirectorSelection = useDirectorStore(
    (state) => state.copyDirectorSelection,
  );
  const toggleObjectLocked = useDirectorStore(
    (state) => state.toggleObjectLocked,
  );
  const addDirectorCamera = useDirectorStore(
    (state) => state.addDirectorCamera,
  );
  const deleteDirectorEntity = useDirectorStore(
    (state) => state.deleteDirectorEntity,
  );
  const clearSelection = useDirectorStore((state) => state.selectObject);
  const groupSelectedCharacters = useDirectorStore(
    (state) => state.groupSelectedCharacters,
  );
  const ungroupSelectedCharacters = useDirectorStore(
    (state) => state.ungroupSelectedCharacters,
  );
  const pasteDirectorClipboard = useDirectorStore(
    (state) => state.pasteDirectorClipboard,
  );
  const [query, setQuery] = useState("");
  
  // 创建副本/删除；动作全部接既有 store 同源实现。
  const [contextMenu, setContextMenu] = useState<{
    objectId: string;
    x: number;
    y: number;
  } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!contextMenu) return;
    const close = (event: MouseEvent) => {
      if (contextMenuRef.current?.contains(event.target as Node)) return;
      setContextMenu(null);
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [contextMenu]);

  const contextMenuObject = contextMenu
    ? objects.find((object) => object.id === contextMenu.objectId)
    : null;

  
  
  // ★ 只在自己的组下面出现一次。★ 之前这里只算 `characterIds` ⟹ ⟹ 机位入组后
  // ★ 仍会平铺在「摄像机」分区里（D4 的一半）。
  const groupedMemberIds = useMemo(
    () =>
      new Set(
        groups.flatMap((group) =>
          resolveGroupMemberRefs(group).map((member) => member.id),
        ),
      ),
    [groups],
  );
  const visibleGroups = useMemo(
    () =>
      groups.filter((group) => {
        const normalized = query.trim().toLocaleLowerCase("zh-CN");
        return (
          !normalized ||
          group.label.toLocaleLowerCase("zh-CN").includes(normalized) ||
          
          // ★ `characterIds` ⟹ ⟹ 机位入组后按机位名搜不到这个组。
          resolveGroupMemberRefs(group).some((member) =>
            objects
              .find((object) => object.id === member.id)
              ?.name.toLocaleLowerCase("zh-CN")
              .includes(normalized),
          )
        );
      }),
    [groups, objects, query],
  );
  const normalized = query.trim().toLocaleLowerCase("zh-CN");
  const objectGroups = useMemo(
    () =>
      groupDefinitions
        .map((group) => ({
          ...group,
          objects: objects.filter(
            (object) =>
              object.kind === group.kind &&
              !groupedMemberIds.has(object.id) &&
              (!normalized ||
                object.name.toLocaleLowerCase("zh-CN").includes(normalized)),
          ),
        }))
        .filter((group) => group.objects.length > 0),
    [groupedMemberIds, normalized, objects],
  );
  
  const selectedGroupableMembers = selectedObjectIds.filter((id) =>
    objects.some(
      (object) => object.id === id && DIRECTOR_GROUPABLE_KINDS.includes(object.kind),
    ),
  );
  const canGroup = selectedGroupableMembers.length >= 2 && selectedGroupId === null;
  const hasSelection =
    selectedGroupId !== null ||
    selectedObjectIds.length > 0 ||
    selectedObjectId !== null;
  const selectionCount = selectedGroupId
    ? selectedGroupableMembers.length
    : selectedObjectIds.length > 0
      ? selectedObjectIds.length
      : selectedObjectId
        ? 1
        : 0;
  const deleteSelection = () => {
    if (selectedGroupId) {
      deleteDirectorEntity({
        kind: "DELETE_GROUP",
        groupId: selectedGroupId,
        memberPolicy: "UNGROUP",
      });
      return;
    }
    const objectIds =
      selectedObjectIds.length > 0
        ? selectedObjectIds
        : selectedObjectId
          ? [selectedObjectId]
          : [];
    if (objectIds.length > 0) {
      deleteDirectorEntity({
        kind: "DELETE_OBJECTS",
        objectIds,
      });
    }
  };

  return (
    
    
    
    // `border-white/10` 来自包住整列的 aside，本批已由 DirectorDesk 承担。
    <section data-director-tree className="flex h-full min-h-0 flex-col bg-[#171717]">
      
      <div className="flex h-12 shrink-0 items-center gap-1 px-3">
        <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded border border-white/[0.08] bg-[#222] px-2 text-[#777] focus-within:border-[#09caf5]/60">
          <Search size={14} />
          <input
            aria-label="搜索场景内容"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            
            // placeholder 逐字是「请输入搜索内容」（216×32，无 aria-label）；
            // 「搜索场景对象」是另一个 1×1 span 的无障碍标签，不是同一串。
            placeholder="请输入搜索内容"
            className="min-w-0 flex-1 bg-transparent text-xs text-[#dedede] outline-none placeholder:text-[#666]"
          />
        </label>
        <button
          type="button"
          data-director-add-camera
          aria-label="新增机位"
          title="新增机位"
          onClick={addDirectorCamera}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-white/[0.08] bg-[#222] text-[#9b9b9b] hover:border-[#09caf5]/40 hover:text-[#dffaff]"
        >
          <Camera size={14} />
        </button>
      </div>
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-white/[0.06] px-2">
        <button
          type="button"
          data-director-group-action="group"
          disabled={!canGroup}
          onClick={groupSelectedCharacters}
          className="flex h-7 flex-1 items-center justify-center gap-1 rounded text-[10px] text-[#999] hover:bg-white/[0.06] hover:text-white disabled:text-[#4d4d4d]"
        >
          <Users size={12} /> 打组
        </button>
        <button
          type="button"
          data-director-group-action="ungroup"
          disabled={!selectedGroupId}
          onClick={ungroupSelectedCharacters}
          className="flex h-7 flex-1 items-center justify-center gap-1 rounded text-[10px] text-[#999] hover:bg-white/[0.06] hover:text-white disabled:text-[#4d4d4d]"
        >
          <ChevronRight size={12} /> 解组
        </button>
      </div>
      {hasSelection ? (
        <div
          data-director-selection-toolbar
          data-director-selection-kind={selectedGroupId ? "group" : "objects"}
          className="flex h-9 shrink-0 items-center gap-1 border-b border-white/[0.06] px-2"
        >
          <span
            data-director-selection-count
            className="min-w-0 flex-1 truncate px-1 text-[10px] tabular-nums text-[#8f8f8f]"
          >
            {selectedGroupId
              ? `分组 · ${selectionCount} 个成员`
              : `${selectionCount} 个对象已选`}
          </span>
          <button
            type="button"
            data-director-selection-action="copy"
            aria-label="复制当前选择"
            title="复制当前选择"
            onClick={copyDirectorSelection}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[#999] hover:bg-white/[0.06] hover:text-white"
          >
            <Copy size={13} />
          </button>
          <button
            type="button"
            data-director-selection-action="delete"
            aria-label={selectedGroupId ? "解组并删除当前分组" : "删除当前选择"}
            title={selectedGroupId ? "解组并删除当前分组" : "删除当前选择"}
            onClick={deleteSelection}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[#999] hover:bg-white/[0.06] hover:text-[#f08d8d]"
          >
            <Trash2 size={13} />
          </button>
          <button
            type="button"
            data-director-selection-action="clear"
            aria-label="清除当前选择"
            title="清除当前选择"
            onClick={() => clearSelection(null)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[#999] hover:bg-white/[0.06] hover:text-white"
          >
            <X size={13} />
          </button>
        </div>
      ) : null}

      
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 [scrollbar-color:rgba(255,255,255,0.2)_transparent] [scrollbar-width:thin]">
        {visibleGroups.length > 0 ? (
          <section className="mb-3" aria-label="群众分组">
            <h2 className="flex h-7 items-center gap-1 px-3 text-[11px] text-[#777]">
              <ChevronDown size={12} />
              <span>分组</span>
              <span className="ml-auto tabular-nums">{visibleGroups.length}</span>
            </h2>
            {visibleGroups.map((group) => (
              <GroupRow
                key={group.id}
                group={group}
                objects={objects}
                query={query}
              />
            ))}
          </section>
        ) : null}

        {objectGroups.length === 0 && visibleGroups.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-[#686868]">
            未搜索到内容
          </div>
        ) : (
          objectGroups.map((group) => (
            <section key={group.kind} aria-label={`${group.label}分组`} className="mb-3">
              <h2 className="flex h-7 items-center gap-1 px-3 text-[11px] text-[#777]">
                <ChevronDown size={12} />
                <span>{group.label}</span>
                <span className="ml-auto tabular-nums">{group.objects.length}</span>
              </h2>
              <div role="tree" aria-label={`${group.label}对象`}>
                {group.objects.map((object) => {
                  const selected =
                    selectedGroupId === null &&
                    (selectedObjectIds.length > 0
                      ? selectedObjectIds.includes(object.id)
                      : selectedObjectId === object.id);
                  return (
                    <div
                      key={object.id}
                      role="treeitem"
                      aria-selected={selected}
                      data-director-object-id={object.id}
                      data-director-object-kind={object.kind}
                      data-director-object-selected={selected}
                      data-director-object-visible={object.visible}
                      onClick={(event) => {
                        
                        
                        //   ＋ 参与者 ＝ **任意可分组成员**
                        
                        // ★ 之前这里是 `event.shiftKey && object.kind === "character"`
                        // ⟹ ⟹ 裸 ⇧ 之外的修饰键失效、机位／道具进不了选择集（D3）。
                        if (
                          (event.shiftKey || event.metaKey || event.ctrlKey) &&
                          DIRECTOR_GROUPABLE_KINDS.includes(object.kind)
                        ) {
                          toggleObjectSelection(object.id);
                        } else {
                          selectObject(object.id);
                        }
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        selectObject(object.id);
                        setContextMenu({
                          objectId: object.id,
                          x: event.clientX,
                          y: event.clientY,
                        });
                      }}
                      className={cn(
                        "group flex h-8 cursor-default items-center gap-2 border-l-2 px-2 text-xs",
                        selected
                          ? "border-[#09caf5] bg-[#09caf5]/10 text-white"
                          : "border-transparent text-[#b8b8b8] hover:bg-white/[0.04]",
                      )}
                    >
                      <span className={selected ? "text-[#5ddcff]" : "text-[#777]"}>
                        <ObjectIcon object={object} />
                      </span>
                      <span className="min-w-0 flex-1 truncate">{object.name}</span>
                      <button
                        type="button"
                        aria-label={object.visible ? `隐藏${object.name}` : `显示${object.name}`}
                        title={object.visible ? "隐藏" : "显示"}
                        onClick={(event) => {
                          event.stopPropagation();
                          updateObject(object.id, { visible: !object.visible });
                        }}
                        className={cn(
                          "flex h-6 w-6 shrink-0 items-center justify-center text-[#686868] hover:text-white",
                          !object.visible && "text-[#4f4f4f]",
                        )}
                      >
                        {object.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                      </button>
                      <button
                        type="button"
                        data-director-object-lock={object.id}
                        data-director-object-locked={object.locked}
                        aria-label={object.locked ? `解锁${object.name}` : `锁定${object.name}`}
                        
                        
                        // 「锁定对象」/「解锁对象」。aria 保留带对象名的
                        
                        title={object.locked ? "解锁" : "锁定"}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleObjectLocked(object.id);
                        }}
                        className={cn(
                          "flex h-6 w-6 shrink-0 items-center justify-center text-[#686868] hover:text-white",
                          object.locked && "text-[#f0c776]",
                        )}
                      >
                        {object.locked ? <Lock size={13} /> : <Unlock size={13} />}
                      </button>
                      <button
                        type="button"
                        data-director-delete-object={object.id}
                        aria-label={`删除${object.name}`}
                        title="删除"
                        onClick={(event) => {
                          event.stopPropagation();
                          deleteDirectorEntity({
                            kind: "DELETE_OBJECT",
                            objectId: object.id,
                          });
                        }}
                        className="flex h-6 w-6 shrink-0 items-center justify-center text-[#686868] hover:text-[#f08d8d]"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>

      {contextMenu && contextMenuObject && (
        <div
          ref={contextMenuRef}
          data-director-tree-context-menu
          style={{ left: contextMenu.x, top: contextMenu.y }}
          className="fixed z-[120] w-[128px] rounded-lg border border-white/10 bg-[#242424] py-1 shadow-[0_16px_40px_rgba(0,0,0,0.5)]"
        >
          {(
            [
              {
                id: "group",
                label: "打组",
                icon: Users,
                run: () => groupSelectedCharacters(),
              },
              {
                id: "visibility",
                label: contextMenuObject.visible ? "显示/隐藏" : "显示/隐藏",
                icon: contextMenuObject.visible ? Eye : EyeOff,
                run: () =>
                  updateObject(contextMenuObject.id, {
                    visible: !contextMenuObject.visible,
                  }),
              },
              {
                id: "lock",
                label: contextMenuObject.locked ? "锁定/解锁" : "锁定/解锁",
                icon: contextMenuObject.locked ? Lock : Unlock,
                run: () => toggleObjectLocked(contextMenuObject.id),
              },
              {
                id: "duplicate",
                label: "创建副本",
                icon: Copy,
                run: () => {
                  copyDirectorSelection();
                  pasteDirectorClipboard();
                },
              },
              {
                id: "delete",
                label: "删除",
                icon: Trash2,
                run: () =>
                  deleteDirectorEntity({
                    kind: "DELETE_OBJECT",
                    objectId: contextMenuObject.id,
                  }),
              },
            ] as Array<{
              id: string;
              label: string;
              icon: typeof Users;
              run: () => unknown;
            }>
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              data-director-tree-context-action={item.id}
              onClick={() => {
                item.run();
                setContextMenu(null);
              }}
              className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-xs text-[#d8d8d8] hover:bg-white/[0.07]"
            >
              <item.icon size={13} className="shrink-0 text-[#9a9a9a]" />
              {item.label}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
