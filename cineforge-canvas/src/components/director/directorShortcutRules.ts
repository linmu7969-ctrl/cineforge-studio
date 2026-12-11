/* */

/** 打组／解组快捷键的动作 */
export type DirectorGroupShortcutAction = "group" | "ungroup";

export interface DirectorGroupShortcutInput {
  /** 按键字母（小写） */
  key: string;
  /** 是否按下了 ⌘（macOS）或 Ctrl（Windows） */
  modifier: boolean;
  /** 是否按下了 Shift */
  shift: boolean;
}

/* */
export function resolveDirectorGroupShortcutAction(
  input: DirectorGroupShortcutInput,
): DirectorGroupShortcutAction | null {
  const { key, modifier, shift } = input;
  if (!modifier) return null;
  if (key === "g") return shift ? "ungroup" : "group";
  if (key === "d") return shift ? "ungroup" : null;
  return null;
}
