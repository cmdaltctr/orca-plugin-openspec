// The worker's logic. `register` takes the Io so tests can replace the disk and git.
import type { OrcaWorkerApi } from 'orca/worker'
import { AREA_ROOT, isFolder, listChangeFiles, openTasks, readChanges, readLibrary, type Files } from './change-progress'
import { writeOrder, writePin } from './change-order'
import type { ChangeRef, ChangesSnapshot, WorkspaceView } from './protocol'

export interface Io extends Files {
  /** Replaces a file's text. */
  write(path: string, text: string): Promise<void>
  /** Absolute git common directory of a checkout: the same for a repo and all its worktrees. Null outside git. */
  gitCommonDir(cwd: string): Promise<string | null>
}

/** One row of the host's `workspace.list`. */
interface Workspace {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  path: string
  branch: string | null
  hostId: string | null
}

const MEMORY_NOTE =
  'If you have a memory tool or skill, search project memory before you start, and save each decision and bug fix as you go.'

/** Where a change lives when the agent that gets it runs in another worktree. */
export interface Elsewhere {
  path: string
  branch: string | null
}

/**
 * The text that starts apply: the `openspec-apply-change` skill. Codex calls skills with `$`; other agents with `/`.
 * With `elsewhere`, the agent runs in the focused worktree and must do the work in that sibling's folder.
 */
export function applyCommand(
  agentKind: string | null,
  changeName: string,
  task?: string,
  elsewhere?: Elsewhere,
  legacy?: string | null
): string {
  const command = legacy ?? (agentKind?.toLowerCase().includes('codex') ? '$openspec-apply-change' : '/openspec-apply-change')
  const scope = task ? ` Do only this task, then tick it in tasks.md: "${task}".` : ''
  // The skill looks for the change in this checkout, which often has a same-named copy, so the full path comes first.
  const where = elsewhere
    ? ` The change is ${elsewhere.path}/openspec/changes/${changeName}, not this checkout's openspec/changes/${changeName}. This change lives in another worktree: ${elsewhere.path} (branch ${elsewhere.branch ?? 'none'}). Do all reading, edits, openspec commands, tests and commits in that folder, never in this checkout.`
    : ''
  return `${command} ${changeName}${where}${scope} ${MEMORY_NOTE}`
}

/** The command and change name that start `text`, without the instructions after them, for the panel notice. */
export function shortCommand(text: string, changeName: string): string {
  // The command is one word, so the change name starts after the first space, even when the command contains it.
  return text.slice(0, text.indexOf(' ') + 1 + changeName.length)
}

/**
 * OpenSpec 1.x apply command of each agent (by Orca agent kind) and the project file that installs it.
 * OpenSpec 2.x deletes these files when it installs its skills, so a file that is still there means the command works.
 */
const LEGACY = [
  { agent: 'claude', file: '.claude/commands/opsx/apply.md', command: '/opsx:apply' },
  { agent: 'opencode', file: '.opencode/commands/opsx-apply.md', command: '/opsx-apply' },
  { agent: 'gemini', file: '.gemini/commands/opsx/apply.toml', command: '/opsx:apply' },
  { agent: 'cursor', file: '.cursor/commands/opsx-apply.md', command: '/opsx-apply' },
  { agent: 'qwen', file: '.qwen/commands/opsx-apply.md', command: '/opsx-apply' },
  { agent: 'copilot', file: '.github/prompts/opsx-apply.prompt.md', command: '/opsx-apply' }
]

/** The OpenSpec 1.x command to send instead of the skill when `worktree` (where the agent runs) has it; else null. */
export async function legacyStart(io: Files, worktree: string, agentKind: string | null): Promise<string | null> {
  const kind = agentKind?.toLowerCase() ?? ''
  const legacy = LEGACY.find((l) => kind.includes(l.agent))
  return legacy && (await io.text(`${worktree}/${legacy.file}`)) !== null ? legacy.command : null
}

/** Orca names the machine it runs on `local`; SSH and paired hosts have other ids. */
const isLocal = (workspace: Workspace): boolean => workspace.hostId === null || workspace.hostId === 'local'

export function register(orca: OrcaWorkerApi, io: Io): void {
  let last: ChangesSnapshot | null = null
  /** Folder of each workspace the last look listed. The panel never sends a path. */
  const paths = new Map<string, string>()

  /** Every view carries its archive and main specs, so their tabs work with or without active changes. */
  const toView = async (workspace: Workspace, focused: boolean): Promise<WorkspaceView> => {
    paths.set(workspace.id, workspace.path)
    const changes = await readChanges(io, workspace.path)
    return {
      workspaceId: workspace.id,
      name: workspace.name,
      folder: workspace.path.split(/[\\/]/).filter(Boolean).pop() ?? workspace.name,
      branch: workspace.branch,
      focused,
      changes,
      library: await readLibrary(io, workspace.path)
    }
  }

  /** A view the last look listed: the focused workspace or a sibling. */
  const shownView = (workspaceId: string): WorkspaceView | undefined => last?.views.find((v) => v.workspaceId === workspaceId)

  /** Absolute folder of a change, archived change or main spec the last look listed; null for anything else. */
  async function changeDir(ref: ChangeRef): Promise<string | null> {
    const workspacePath = paths.get(ref.workspaceId)
    const view = shownView(ref.workspaceId)
    if (!workspacePath || !view) {
      return null
    }
    const root = `${workspacePath}/${AREA_ROOT[ref.area ?? 'changes']}`
    // Live changes are the ones the look listed; the archive and specs are read from disk, and only a real folder of the area passes.
    const listed =
      ref.area === undefined || ref.area === 'changes'
        ? view.changes?.some((c) => c.name === ref.changeName)
        : ((await io.list(root)) ?? []).includes(ref.changeName) && (await isFolder(io, root, ref.changeName))
    return listed ? `${root}/${ref.changeName}` : null
  }

  /** Absolute path of a file of that folder; only a path the folder really lists, so `..` or any other file never gets through. */
  async function resolveFile(ref: ChangeRef, path: string): Promise<string | null> {
    const dir = await changeDir(ref)
    if (!dir) {
      return null
    }
    return (await listChangeFiles(io, dir, ref.area)).includes(path) ? `${dir}/${path}` : null
  }

  /** The one workspace Orca shows. `workspaceId` wins when Orca names it; otherwise branch and name must pick exactly one, or no project is shown. */
  function pickFocused(
    workspaces: Workspace[],
    context: { workspaceId?: string; branch: string; displayName: string }
  ): Workspace | string {
    if (context.workspaceId) {
      const byId = workspaces.find((w) => w.id === context.workspaceId)
      if (byId) {
        return byId
      }
    }
    const byBranch = workspaces.filter((w) => (w.branch ?? '') === context.branch)
    const matches = byBranch.length > 1 ? byBranch.filter((w) => w.name === context.displayName) : byBranch
    if (matches.length === 1) {
      return matches[0]
    }
    return byBranch.length === 0
      ? 'Orca did not list the focused workspace'
      : `Several workspaces share the branch "${context.branch}", so Orca cannot tell which one is focused`
  }

  async function look(): Promise<ChangesSnapshot> {
    const context = await orca.host.call('workspace.readContext')
    if (!context) {
      return { views: [], problem: 'No workspace is focused', checkedAt: Date.now() }
    }
    const { workspaces } = await orca.host.call('workspace.list')
    const focused = pickFocused(workspaces, context)
    if (typeof focused === 'string') {
      return { views: [], problem: focused, checkedAt: Date.now() }
    }
    if (!isLocal(focused)) {
      return { views: [], problem: 'Remote workspaces are not supported yet', checkedAt: Date.now() }
    }
    // Only worktrees of the same repository, so another project is never shown.
    const common = focused.kind === 'worktree' ? await io.gitCommonDir(focused.path) : null
    const siblings: Workspace[] = []
    if (common) {
      for (const other of workspaces) {
        if (other.id !== focused.id && other.kind === 'worktree' && isLocal(other)) {
          if ((await io.gitCommonDir(other.path)) === common) {
            siblings.push(other)
          }
        }
      }
    }
    const views = await Promise.all([toView(focused, true), ...siblings.map((sibling) => toView(sibling, false))])
    return { views, checkedAt: Date.now() }
  }

  orca.panels.handle('changes.get', async () => {
    last = await look()
    return last
  })

  orca.panels.handle('file.list', async (ref) => {
    const dir = await changeDir(ref)
    return { files: dir ? await listChangeFiles(io, dir, ref.area) : [] }
  })

  orca.panels.handle('file.read', async (ref) => {
    const file = await resolveFile(ref, ref.path)
    return { text: file ? await io.text(file) : null }
  })

  orca.panels.handle('file.write', async (ref) => {
    // Only a live change of the focused workspace can be saved; the archive and specs are read only.
    const focused = last?.views.find((v) => v.workspaceId === ref.workspaceId)?.focused
    const file = focused && (ref.area ?? 'changes') === 'changes' ? await resolveFile(ref, ref.path) : null
    if (!file) {
      return { ok: false, message: 'That file cannot be saved from here' }
    }
    try {
      await io.write(file, ref.text)
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    // Ticked tasks change the progress, so look again; the panel reloads the snapshot after a save.
    last = await look()
    return { ok: true, message: `Saved ${ref.path}` }
  })

  orca.panels.handle('change.order', async ({ workspaceId, changeName, order }) => {
    const view = last?.views.find((v) => v.workspaceId === workspaceId)
    const listed = view?.changes?.some((c) => c.name === changeName)
    if (!view?.focused || !listed) {
      return { ok: false, message: 'Run order can be set only in the focused worktree' }
    }
    if (order !== null && (!Number.isInteger(order) || order < 1 || order > 999)) {
      return { ok: false, message: 'Run order must be a whole number from 1' }
    }
    const file = `${paths.get(workspaceId)}/openspec/changes/${changeName}/.openspec.yaml`
    try {
      await io.write(file, writeOrder(await io.text(file), order))
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    // No rescan here: the panel reloads the snapshot next, and that reload rescans once.
    return { ok: true, message: order === null ? `${changeName} follows Depends on again` : `${changeName} runs #${order}` }
  })

  orca.panels.handle('change.pin', async ({ workspaceId, changeName, pin }) => {
    // Any worktree the last look listed: pins only sort the board, so siblings can be pinned from All worktrees.
    const view = shownView(workspaceId)
    if (!view?.changes?.some((c) => c.name === changeName)) {
      return { ok: false, message: 'That change cannot be pinned from here' }
    }
    const file = `${paths.get(workspaceId)}/openspec/changes/${changeName}/.openspec.yaml`
    try {
      await io.write(file, writePin(await io.text(file), pin === true))
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    // No rescan here: the panel reloads the snapshot next, and that reload rescans once.
    return { ok: true, message: pin ? `Pinned ${changeName}` : `Unpinned ${changeName}` }
  })

  orca.panels.handle('change.apply', async ({ workspaceId, changeName, terminalId, task }) => {
    // Only a ready or in-progress change the last look listed: the focused workspace or a git sibling.
    const view = shownView(workspaceId)
    const change = view?.changes?.find((c) => c.name === changeName)
    if (!view || !change || (change.stage !== 'ready' && change.stage !== 'in-progress')) {
      return { sent: false, message: 'That change cannot be applied from here' }
    }
    // A single task must be an unticked line of the change's tasks.md, so nothing else is typed.
    if (task !== undefined) {
      const tasksText = await io.text(`${paths.get(workspaceId)}/openspec/changes/${changeName}/tasks.md`)
      if (!openTasks(tasksText ?? '').some((open) => open.text === task)) {
        return { sent: false, message: 'That task is not open any more' }
      }
    }
    // Type only into a terminal Orca still lists as an agent of the focused workspace, never into a stale id.
    const { agents } = await orca.host.call('agents.list')
    const agent = agents.find((a) => a.terminalId === terminalId)
    if (!agent) {
      return { sent: false, message: 'That agent terminal is gone' }
    }
    // A sibling's change goes to an agent here, told to work in the sibling's folder.
    const siblingPath = paths.get(workspaceId)
    if (!view.focused && !siblingPath) {
      return { sent: false, message: 'The folder of that worktree is not known' }
    }
    const elsewhere = view.focused || !siblingPath ? undefined : { path: siblingPath, branch: view.branch }
    // The agent runs in the focused worktree, so its skills and commands decide what to type.
    const here = last?.views.find((v) => v.focused)
    const herePath = here ? paths.get(here.workspaceId) : undefined
    const legacy = herePath ? await legacyStart(io, herePath, agent.agent) : null
    const text = applyCommand(agent.agent, changeName, task, elsewhere, legacy)
    const { accepted } = await orca.host.call('terminal.sendText', { terminalId, text, enter: true })
    return { sent: accepted, message: accepted ? `Sent ${shortCommand(text, changeName)}` : 'Orca did not accept the text' }
  })

  /** Each agent kind of Orca's session history once, newest first. Orca lists no installed agents, so history stands in for them. */
  async function knownAgents(): Promise<string[]> {
    const { sessions } = await orca.host.call('agent.listSessions')
    return [...new Set(sessions.map((s) => s.agent).filter(Boolean))]
  }

  orca.panels.handle('agents.known', async () => {
    try {
      return { agents: await knownAgents() }
    } catch (error) {
      return { agents: [], problem: error instanceof Error ? error.message : String(error) }
    }
  })

  orca.panels.handle('change.launch', async ({ workspaceId, changeName, agent }) => {
    // Any worktree the last look listed, so a sibling's change can be started from main.
    const view = shownView(workspaceId)
    const change = view?.changes?.find((c) => c.name === changeName)
    if (!view || !change || (change.stage !== 'ready' && change.stage !== 'in-progress')) {
      return { sent: false, message: 'That change cannot be applied from here' }
    }
    try {
      if (!(await knownAgents()).includes(agent)) {
        return { sent: false, message: `${agent} is not in Orca's session history` }
      }
      // The new agent runs in the change's own worktree.
      const worktree = paths.get(workspaceId)
      const prompt = applyCommand(agent, changeName, undefined, undefined, worktree ? await legacyStart(io, worktree, agent) : null)
      await orca.host.call('agent.launch', { workspaceId, agent, prompt })
      return { sent: true, message: `Started ${agent} in ${view.folder}` }
    } catch (error) {
      return { sent: false, message: error instanceof Error ? error.message : String(error) }
    }
  })
}
