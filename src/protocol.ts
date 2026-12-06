// The panel <-> worker contract, declared once: src/panel.tsx and src/handlers.ts both read it.
export type ChangeStage = 'planning' | 'ready' | 'in-progress' | 'complete'

export interface Count {
  done: number
  total: number
}

/** One folder under openspec/changes (never the archive). */
export interface ChangeRow {
  name: string
  /** Run order in its worktree, from 1. */
  order: number
  /** True when the order was set by hand (`order:` in .openspec.yaml); false when it comes from "Depends on". */
  manual: boolean
  /** True when `pin: true` is in .openspec.yaml: the card stays at the top of its stage. */
  pin: boolean
  stage: ChangeStage
  artefacts: Count
  tasks: Count
}

/** Where a folder of markdown files sits under openspec: the live changes, the archive, or the main specs. */
export type ChangeArea = 'changes' | 'archive' | 'specs'

/** Folder names under openspec/changes/archive (newest first) and openspec/specs. */
export interface Library {
  archive: string[]
  specs: string[]
}

/** The changes of one workspace. `focused` is the workspace Orca shows now; the rest are git siblings. */
export interface WorkspaceView {
  workspaceId: string
  name: string
  /** Last part of the worktree's path, for example `omrs-feat-x`. Orca often names a worktree after its branch. */
  folder: string
  branch: string | null
  focused: boolean
  /** null when the workspace has no openspec/changes folder. */
  changes: ChangeRow[] | null
  /** Archived changes and main specs, for the Archive and Specs tabs. */
  library?: Library
}

/** One change of one workspace, as the panel names it. `changeName` is the folder name in `area`. */
export interface ChangeRef {
  workspaceId: string
  changeName: string
  /** Defaults to `changes`. `archive` and `specs` are read only. */
  area?: ChangeArea
}

export interface ChangesSnapshot {
  views: WorkspaceView[]
  /** Set when no workspace could be chosen, for example no workspace is focused. */
  problem?: string
  checkedAt: number
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    /** Looks again at the focused workspace and its git siblings. */
    'changes.get': { output: ChangesSnapshot }
    /** The markdown files of one change, archived change or main spec. Paths are relative to its folder. */
    'file.list': { input: ChangeRef; output: { files: string[] } }
    'file.read': { input: ChangeRef & { path: string }; output: { text: string | null } }
    /** Saves a file of a change in the focused workspace. Sibling worktrees are read only. */
    'file.write': {
      input: ChangeRef & { path: string; text: string }
      output: { ok: boolean; message: string }
    }
    /** Sets the run order of a change in the focused workspace by hand; null goes back to "Depends on". */
    'change.order': {
      input: ChangeRef & { order: number | null }
      output: { ok: boolean; message: string }
    }
    /** Pins a listed change, in the focused workspace or a sibling, to the top of its stage, or unpins it. */
    'change.pin': {
      input: ChangeRef & { pin: boolean }
      output: { ok: boolean; message: string }
    }
    /** Types the apply command into an agent terminal of the focused workspace. The change may be in a sibling: the agent is told to work in its folder. With `task`, asks for that one unticked task only. */
    'change.apply': {
      input: { workspaceId: string; changeName: string; terminalId: string; task?: string }
      output: { sent: boolean; message: string }
    }
    /** Agent kinds in Orca's session history, newest first: the agents this person has run before. */
    'agents.known': { output: { agents: string[]; problem?: string } }
    /** Starts an agent from `agents.known` in the change's own worktree, focused or sibling, with the apply command as its prompt. */
    'change.launch': {
      input: { workspaceId: string; changeName: string; agent: string }
      output: { sent: boolean; message: string }
    }
  }
}
