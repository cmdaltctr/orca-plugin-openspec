// No build step: Orca strips the types and compiles the JSX when it loads.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  EmptyState,
  Heading,
  host,
  IconButton,
  Input,
  Markdown,
  on,
  plugin,
  Progress,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  Textarea,
  type PanelContext
} from 'orca'
import { openTasks, splitSections } from './change-progress'
import type { ChangeArea, ChangeRef, ChangeRow, ChangesSnapshot, ChangeStage, WorkspaceView } from './protocol'

const POLL_MS = 30_000
const REQUEST = { timeoutMs: 30_000 }

const snapshot = atom<ChangesSnapshot | null>(null)
const problem = atom<string | null>(null)
const notice = atom<string | null>(null)
/** How long a message stays; tests shorten it. */
export const noticeTiming = { ms: 5_000 }
let noticeTimer: ReturnType<typeof setTimeout> | undefined

/** Shows a short message that goes away by itself after a few seconds. */
function showNotice(text: string | null): void {
  clearTimeout(noticeTimer)
  set(notice, text)
  if (text) {
    noticeTimer = setTimeout(() => set(notice, null), noticeTiming.ms)
  }
}

/** The message line with an x to close it now. */
function Notice() {
  const text = read(notice)
  if (!text) {
    return null
  }
  return (
    <Row gap="xs" align="start" justify="between">
      <Text muted>{text}</Text>
      <IconButton icon="x" label="Dismiss message" tooltip="Dismiss" variant="ghost" size="xs" onPress={() => showNotice(null)} />
    </Row>
  )
}
const agentOptions = atom<{ value: string; label: string }[]>([])
const agentChoice = atom('')
/** Workspace id of the view on show; '' follows the focused workspace. */
const viewChoice = atom('')
/** 'here' shows one worktree; 'all' shows every worktree together; 'archive' and 'specs' list that worktree's archived changes and main specs. */
const scope = atom('here')

const SECTIONS: { stage: ChangeStage; title: string }[] = [
  { stage: 'planning', title: 'Planning' },
  { stage: 'ready', title: 'Ready' },
  { stage: 'in-progress', title: 'In progress' },
  { stage: 'complete', title: 'Complete' }
]

async function load(): Promise<void> {
  try {
    set(snapshot, await plugin.request('changes.get', undefined, REQUEST))
    set(problem, null)
  } catch (error) {
    set(problem, error instanceof Error ? error.message : String(error))
  }
}

async function loadAgents(): Promise<void> {
  try {
    const { agents } = await host.call('agents.list')
    const options = agents.flatMap((agent) =>
      agent.terminalId ? [{ value: agent.terminalId, label: `${agent.title ?? agent.terminalId} (${agent.state})` }] : []
    )
    set(agentOptions, options)
    if (!options.some((option) => option.value === read(agentChoice))) {
      set(agentChoice, options.length === 1 ? options[0].value : '')
    }
  } catch {
    set(agentOptions, [])
  }
}

async function apply(view: WorkspaceView, change: ChangeRow, task?: string): Promise<void> {
  try {
    const result = await plugin.request(
      'change.apply',
      { workspaceId: view.workspaceId, changeName: change.name, terminalId: read(agentChoice), ...(task ? { task } : {}) },
      REQUEST
    )
    showNotice(result.message)
  } catch (error) {
    showNotice(error instanceof Error ? error.message : String(error))
  }
}

/** Key (`workspaceId/change`) of the one change whose Start agent box is open; '' for none. */
const launchOpen = atom('')
/** Agent kinds in Orca's session history; null while they load. */
const knownAgents = atom<string[] | null>(null)
const knownProblem = atom<string | null>(null)
/** The agent last picked to start, kept across panel runs. */
const launchAgent = atom('launchAgent', '', { persist: 'plugin' })

async function toggleLaunch(key: string): Promise<void> {
  if (read(launchOpen) === key) {
    set(launchOpen, '')
    return
  }
  set(launchOpen, key)
  set(knownAgents, null)
  set(knownProblem, null)
  try {
    const result = await plugin.request('agents.known', undefined, REQUEST)
    set(knownAgents, result.agents)
    set(knownProblem, result.problem ?? null)
  } catch (error) {
    set(knownAgents, [])
    set(knownProblem, error instanceof Error ? error.message : String(error))
  }
}

async function launch(view: WorkspaceView, change: ChangeRow, agent: string): Promise<void> {
  try {
    const result = await plugin.request('change.launch', { workspaceId: view.workspaceId, changeName: change.name, agent }, REQUEST)
    showNotice(result.message)
    if (result.sent) {
      set(launchOpen, '')
      // A new agent here makes Apply usable; agent.status.changed may come later.
      void loadAgents()
    }
  } catch (error) {
    showNotice(error instanceof Error ? error.message : String(error))
  }
}

/** The change whose files are on show; null shows the board. */
const openChange = atom<ChangeRef | null>(null)
const files = atom<string[]>([])
const fileChoice = atom('')
/** Text on disk for the chosen file; null while it loads or when it cannot be read. */
const fileText = atom<string | null>(null)
const editing = atom(false)
const draft = atom('')

/** A tab of its own that shows the unticked tasks of tasks.md. */
const TODO = 'todo'

async function chooseFile(ref: ChangeRef, path: string): Promise<void> {
  set(fileChoice, path)
  set(fileText, null)
  set(editing, false)
  try {
    const { text } = await plugin.request('file.read', { ...ref, path: path === TODO ? 'tasks.md' : path }, REQUEST)
    // Ignore an answer for a file the person has already left.
    if (read(fileChoice) === path) {
      set(fileText, text ?? '')
    }
  } catch (error) {
    showNotice(error instanceof Error ? error.message : String(error))
  }
}

async function openFiles(ref: ChangeRef): Promise<void> {
  set(openChange, ref)
  set(files, [])
  set(fileChoice, '')
  set(fileText, null)
  set(editing, false)
  try {
    const listed = (await plugin.request('file.list', ref, REQUEST)).files
    set(files, listed)
    if (listed[0]) {
      await chooseFile(ref, listed[0])
    }
  } catch (error) {
    showNotice(error instanceof Error ? error.message : String(error))
  }
}

function closeFiles(): void {
  set(openChange, null)
  set(editing, false)
}

async function save(ref: ChangeRef): Promise<void> {
  const path = read(fileChoice)
  const text = read(draft)
  try {
    const result = await plugin.request('file.write', { ...ref, path, text }, REQUEST)
    showNotice(result.message)
    if (result.ok) {
      set(fileText, text)
      set(editing, false)
      void load()
    }
  } catch (error) {
    showNotice(error instanceof Error ? error.message : String(error))
  }
}

const fileLabel = (path: string): string => (path.startsWith('specs/') ? path.split('/')[1] : path.replace(/\.md$/, ''))

/** The archive and the main specs are read only and have no tasks to apply. */
const isLive = (ref: ChangeRef): boolean => (ref.area ?? 'changes') === 'changes'

/** Only a Ready or In progress change has tasks an agent can run. */
const isActive = (change: ChangeRow): boolean => change.stage === 'ready' || change.stage === 'in-progress'


const agentHelpOpen = atom(false)

function AgentSelect() {
  const options = read(agentOptions)
  if (options.length === 0) {
    return null
  }
  return (
    <Stack gap="xs">
      <Row gap="xs" align="end">
        <Select
          label="Send to agent"
          placeholder="Pick an agent terminal"
          value={read(agentChoice)}
          options={options}
          onChange={(value) => set(agentChoice, value)}
        />
        <IconButton
          icon="info"
          label="About Send to agent"
          tooltip="Which running agent gets the Apply command. Click for details."
          variant="ghost"
          onPress={() => set(agentHelpOpen, !read(agentHelpOpen))}
        />
      </Row>
      {read(agentHelpOpen) ? (
        <Callout icon="info">
          <Stack gap="xs">
            <Text size="xs">Apply types its command into the agent you pick here and presses Enter.</Text>
            <Text size="xs">Only agents in the focused worktree are listed.</Text>
            <Text size="xs">Focus another worktree in Orca to see its agents.</Text>
            <Text size="xs">The word in brackets is the agent's state. An agent that is working receives the text mid-task, so pick one that is idle or waiting.</Text>
          </Stack>
        </Callout>
      ) : null}
    </Stack>
  )
}

/** Why Apply is off, in words shown under it (Orca shows no tooltip on a disabled button); null when it can run. */
function applyBlocker(change: ChangeRow): string | null {
  return isActive(change) ? agentBlocker() : 'Only a Ready or In progress change can be applied.'
}

/** Why no Apply can run, whatever the change: the same for every card, so the board says it once. */
function agentBlocker(): string | null {
  if (read(agentOptions).length === 0) {
    return 'No agent running in this worktree. Start one, or use Start agent & apply.'
  }
  return read(agentChoice) ? null : 'Pick an agent in Send to agent first.'
}

function AgentNote() {
  const blocker = agentBlocker()
  return blocker ? (
    <Text muted size="xs">
      {blocker}
    </Text>
  ) : null
}

function ApplyNote({ change }: { change: ChangeRow }) {
  const blocker = applyBlocker(change)
  return blocker ? (
    <Text muted size="xs">
      {blocker}
    </Text>
  ) : null
}

/** Opens the box that starts a new agent in the change's own worktree, focused or sibling. */
function StartAgentButton({ view, change }: { view: WorkspaceView; change: ChangeRow }) {
  return (
    <Button variant="outline" icon="bot" onPress={() => void toggleLaunch(`${view.workspaceId}/${change.name}`)}>
      Start agent & apply
    </Button>
  )
}

/** Picks an agent this person has run in Orca before; Claude first unless another was picked last time. */
function LaunchBox({ view, change }: { view: WorkspaceView; change: ChangeRow }) {
  if (read(launchOpen) !== `${view.workspaceId}/${change.name}`) {
    return null
  }
  const agents = read(knownAgents)
  const last = read(launchAgent)
  const choice = agents?.includes(last) ? last : agents?.includes('claude') ? 'claude' : (agents?.[0] ?? '')
  const body =
    agents === null ? (
      <Spinner label="Reading agents" />
    ) : agents.length === 0 ? (
      <Text muted size="xs">
        {read(knownProblem) ?? "No agents in Orca's session history yet. Run one in Orca once, then try again."}
      </Text>
    ) : (
      <Stack gap="xs">
        <Select
          label={`Agent for ${change.name}`}
          value={choice}
          options={agents.map((agent) => ({ value: agent, label: agent }))}
          onChange={(value) => set(launchAgent, value)}
        />
        <Text muted size="xs">{`Runs in ${view.folder}${view.branch ? ` (${view.branch})` : ''}`}</Text>
        <Row gap="xs">
          <Button variant="solid" tone="success" icon="play" onPress={() => void launch(view, change, choice)}>
            Start
          </Button>
          <Button variant="ghost" onPress={() => set(launchOpen, '')}>
            Cancel
          </Button>
        </Row>
      </Stack>
    )
  return (
    <Box border radius="md" padding="sm" direction="column" gap="xs">
      {body}
    </Box>
  )
}

/** Sends to the agent picked in this worktree; for a sibling's change, that agent works in the sibling's folder. */
function ApplyButton({ view, change, task, label = 'Apply' }: { view: WorkspaceView; change: ChangeRow; task?: string; label?: string }) {
  const blocker = applyBlocker(change)
  return (
    <Button
      variant="solid"
      tone="success"
      icon="play"
      disabled={blocker !== null}
      onPress={() => void apply(view, change, task)}
    >
      {label}
    </Button>
  )
}

/** A markdown file with each `##` section in its own card. */
function SectionCards({ text }: { text: string }) {
  const { preface, sections } = splitSections(text)
  return (
    <Stack gap="sm">
      {preface ? <Markdown content={preface} /> : null}
      {sections.map((section, index) => (
        <Card key={`${index}-${section.slice(0, 40)}`}>
          <Markdown content={section} />
        </Card>
      ))}
    </Stack>
  )
}

/** `view` and `change` are set for a live change; an archived change or a main spec has neither. */
function FileView({ target, view, change }: { target: ChangeRef; view?: WorkspaceView; change?: ChangeRow }) {
  const ref = target
  const choice = read(fileChoice)
  const text = read(fileText)
  const isEditing = read(editing)
  const left = text === null ? [] : openTasks(text)
  const body =
    text === null ? (
      <Spinner label="Reading file" />
    ) : choice === TODO && view && change ? (
      <Stack gap="xs">
        <Row justify="between" align="center">
          <Text muted size="xs">{`${change.tasks.total - change.tasks.done} of ${change.tasks.total} tasks left`}</Text>
          <ApplyButton view={view} change={change} label="Apply all" />
        </Row>
        <AgentSelect />
        <ApplyNote change={change} />
        {isActive(change) ? (
          <Row>
            <StartAgentButton view={view} change={change} />
          </Row>
        ) : null}
        {isActive(change) ? <LaunchBox view={view} change={change} /> : null}
        {left.length === 0 ? <Text muted size="xs">No tasks left.</Text> : null}
        {left.map((task, index) => (
          <Stack key={`${index}-${task.text.slice(0, 40)}`} gap="xs">
            {task.section !== null && task.section !== left[index - 1]?.section ? <Text weight="semibold">{task.section}</Text> : null}
            <Card>
              <Stack gap="xs">
                <Markdown content={task.text} />
                <Row>
                  <ApplyButton view={view} change={change} task={task.text} />
                </Row>
              </Stack>
            </Card>
          </Stack>
        ))}
      </Stack>
    ) : isEditing ? (
      <Stack gap="xs">
        <Textarea label={`Edit ${choice}`} labelHidden rows={20} value={read(draft)} onChange={(value) => set(draft, value)} />
        <Row gap="xs">
          <Button variant="outline" icon="check" onPress={() => void save(ref)}>
            Save
          </Button>
          <Button variant="ghost" onPress={() => set(editing, false)}>
            Cancel
          </Button>
        </Row>
      </Stack>
    ) : (
      <Stack gap="xs">
        {view?.focused ? (
          <Row justify="end">
            <Button
              variant="ghost"
              icon="edit"
              onPress={() => {
                set(draft, text)
                set(editing, true)
              }}
            >
              Edit
            </Button>
          </Row>
        ) : null}
        <SectionCards text={text} />
      </Stack>
    )
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading>{ref.changeName}</Heading>
        <Button variant="outline" onPress={closeFiles}>
          {view ? 'Back to changes' : 'Back'}
        </Button>
      </Row>
      {read(files).length === 0 ? (
        <Text muted size="xs">This change has no markdown files yet.</Text>
      ) : (
        <>
          {/* The tabs hold labels only, so the strip scrolls sideways on its own and the body stays put. */}
          <Box scroll="x">
            <Tabs label={`${ref.changeName} files`} value={choice} onChange={(path) => void chooseFile(ref, path)}>
              {read(files).flatMap((path) => (path === 'tasks.md' && isLive(ref) ? [path, TODO] : [path])).map((path) => (
                <Tab key={path} value={path} label={fileLabel(path)} disabled={isEditing && path !== choice} />
              ))}
            </Tabs>
          </Box>
          {body}
        </>
      )}
    </Stack>
  )
}

/** Runs once before the first render. The panel looks again when the focused workspace or an agent changes. */
export function setup(ctx: PanelContext): void {
  void load()
  void loadAgents()
  const timer = setInterval(() => void load(), POLL_MS)
  ctx.subscriptions.push(
    on('workspace.changed', () => {
      set(viewChoice, '')
      closeFiles()
      void load()
      // Orca lists only the focused workspace's agents, so a new focus means a new list.
      void loadAgents()
    }),
    on('agent.status.changed', () => void loadAgents()),
    { dispose: () => clearInterval(timer) }
  )
}

const percent = (done: number, total: number): number => (total === 0 ? 0 : Math.round((done / total) * 100))

/** Key (`workspaceId/change`) of the one card whose branch is shown; '' for none. */
const branchShown = atom('')

/** Worktree icon, folder name, and an info button that shows the branch on hover and on press. Wraps when narrow. */
function WorktreeLine({ view, cardKey }: { view: WorkspaceView; cardKey: string }) {
  const branch = view.branch ?? 'no branch'
  const toggle = () => set(branchShown, read(branchShown) === cardKey ? '' : cardKey)
  return (
    <Stack gap="xs">
      <Row gap="xs" align="center" wrap>
        <IconButton icon="branch" label={`Worktree ${view.folder}`} tooltip="Worktree" variant="ghost" size="xs" onPress={toggle} />
        <Text muted size="xs">{view.focused ? `${view.folder} (this worktree)` : view.folder}</Text>
        <IconButton icon="info" label={`Branch of ${view.folder}`} tooltip={`Branch: ${branch}`} variant="ghost" size="xs" onPress={toggle} />
      </Row>
      {read(branchShown) === cardKey ? <Text muted size="xs">{`Branch: ${branch}`}</Text> : null}
    </Stack>
  )
}

/** Key (`workspaceId/change`) of the one card whose run-order menu is open; '' for none. */
const orderOpen = atom('')

async function setOrder(view: WorkspaceView, change: ChangeRow, value: string): Promise<void> {
  set(orderOpen, '')
  try {
    const order = value === 'auto' ? null : Number(value)
    const result = await plugin.request('change.order', { workspaceId: view.workspaceId, changeName: change.name, order }, REQUEST)
    showNotice(result.message)
    await load()
  } catch (error) {
    showNotice(error instanceof Error ? error.message : String(error))
  }
}

async function setPin(view: WorkspaceView, change: ChangeRow): Promise<void> {
  const pin = !change.pin
  // Move the card now; the reload below shows what is on disk, so a failed write puts it back.
  const current = read(snapshot)
  if (current) {
    set(snapshot, {
      ...current,
      views: current.views.map((v) =>
        v.workspaceId !== view.workspaceId
          ? v
          : { ...v, changes: v.changes?.map((c) => (c.name === change.name ? { ...c, pin } : c)) }
      )
    })
  }
  try {
    const result = await plugin.request('change.pin', { workspaceId: view.workspaceId, changeName: change.name, pin }, REQUEST)
    showNotice(result.message)
  } catch (error) {
    showNotice(error instanceof Error ? error.message : String(error))
  }
  await load()
}

/** The run number on the top right. In the focused worktree, pressing it opens a menu to set the number by hand. */
function OrderControl({ view, change, cardKey }: { view: WorkspaceView; change: ChangeRow; cardKey: string }) {
  const how = change.manual ? 'Set by hand' : 'From Depends on in proposal.md, then by creation date'
  const count = view.changes?.length ?? 1
  return (
    <Stack gap="xs" align="end">
      <Row gap="xs" align="center">
        <IconButton
          icon="star"
          label={`${change.pin ? 'Unpin' : 'Pin'} ${change.name}`}
          tooltip={change.pin ? 'Pinned to the top of its stage. Press to unpin.' : 'Pin to the top of its stage'}
          variant={change.pin ? 'outline' : 'ghost'}
          size="xs"
          onPress={() => void setPin(view, change)}
        />
        <Button
          variant={change.manual ? 'outline' : 'ghost'}
          size="xs"
          tooltip={view.focused ? `Run order. ${how}. Press to change.` : `Run order. ${how}. Focus this worktree to change it.`}
          disabled={!view.focused}
          onPress={() => set(orderOpen, read(orderOpen) === cardKey ? '' : cardKey)}
        >
          {`#${change.order}`}
        </Button>
      </Row>
      {read(orderOpen) === cardKey ? (
        <Select
          label={`Run order for ${change.name}`}
          labelHidden
          value={change.manual ? String(change.order) : 'auto'}
          options={[
            { value: 'auto', label: 'Auto (Depends on)' },
            ...Array.from({ length: Math.max(count, change.order) }, (_, i) => ({ value: String(i + 1), label: `#${i + 1}` }))
          ]}
          onChange={(value) => void setOrder(view, change, value)}
        />
      ) : null}
    </Stack>
  )
}

function ChangeCard({ view, change, showWorktree }: { view: WorkspaceView; change: ChangeRow; showWorktree?: boolean }) {
  const { artefacts, tasks } = change
  const cardKey = `${view.workspaceId}/${change.name}`
  // The card draws its own header so the name, worktree line and run number sit close together.
  const body = (
      <Stack gap="md">
        <Row justify="between" align="start">
          <Stack gap="none">
            <Text weight="semibold">{change.name}</Text>
            {showWorktree ? <WorktreeLine view={view} cardKey={cardKey} /> : null}
          </Stack>
          <OrderControl view={view} change={change} cardKey={cardKey} />
        </Row>
        <Box border radius="md" padding="sm" direction="column" gap="xs">
          <Text muted size="xs">{`${artefacts.done} of ${artefacts.total} artefacts`}</Text>
          <Progress
            label={`${change.name}: ${tasks.done} of ${tasks.total} tasks complete`}
            labelHidden
            value={percent(tasks.done, tasks.total)}
          />
          <Row justify="between" align="center">
            <Text muted size="xs">{`${tasks.done} of ${tasks.total} tasks complete`}</Text>
            <Text muted size="xs">{`${percent(tasks.done, tasks.total)}%`}</Text>
          </Row>
        </Box>
        <Row gap="xs" wrap>
          <Button variant="outline" icon="file-text" onPress={() => void openFiles({ workspaceId: view.workspaceId, changeName: change.name })}>
            Open
          </Button>
          {isActive(change) ? <ApplyButton view={view} change={change} label={view.focused ? 'Apply' : 'Apply from here'} /> : null}
          {isActive(change) ? <StartAgentButton view={view} change={change} /> : null}
        </Row>
        {isActive(change) ? <LaunchBox view={view} change={change} /> : null}
      </Stack>
  )
  // Card takes no colour, so a pinned card is a Box with a green border instead.
  // Box has no border width, so two nested borders with no gap draw a thicker line.
  return change.pin ? (
    <Box border="success" radius="lg" padding="none">
      <Box border="success" radius="lg" padding="md" background="card">
        {body}
      </Box>
    </Box>
  ) : (
    <Card>{body}</Card>
  )
}

interface Entry {
  view: WorkspaceView
  change: ChangeRow
}

const entriesOf = (views: WorkspaceView[]): Entry[] =>
  views.flatMap((view) => (view.changes ?? []).map((change) => ({ view, change })))

/** Search text; a card shows when its change name holds it, in any case. Show worktree picks the worktree. */
const query = atom('')
/** Workspace id the All worktrees tab shows; EVERY shows them all. */
const EVERY = 'every'
const worktreeShown = atom(EVERY)

function matches({ change }: Entry, text: string): boolean {
  return change.name.toLowerCase().includes(text.trim().toLowerCase())
}

/** Stage both tabs show; EVERY shows them all. */
const stageShown = atom(EVERY)

const stageMatches = (entry: Entry): boolean => read(stageShown) === EVERY || entry.change.stage === read(stageShown)

function SearchBox() {
  return (
    <Stack gap="sm">
      <Select
        label="Show stage"
        value={read(stageShown)}
        options={[{ value: EVERY, label: 'All stages' }, ...SECTIONS.map(({ stage, title }) => ({ value: stage, label: title }))]}
        onChange={(value) => set(stageShown, value)}
      />
      <SearchInput />
    </Stack>
  )
}

function SearchInput() {
  return (
    <Input label="Search changes" labelHidden placeholder="Search changes" value={read(query)} onChange={(value) => set(query, value)} />
  )
}

/** "Showing 2 of 9 changes" while a search or worktree filter hides some; null when every card shows. */
function FilterNote({ shown, total }: { shown: number; total: number }) {
  return shown === total ? null : <Text muted size="xs">{`Showing ${shown} of ${total} changes`}</Text>
}

/** Stages sorted from the highest run number down; any stage not listed sorts from #1 up. */
const descending = atom<string[]>([])

/** By run number; equal numbers put the focused worktree first, then go by name. */
const byOrder = (a: Entry, b: Entry): number =>
  a.change.order - b.change.order || Number(b.view.focused) - Number(a.view.focused) || a.change.name.localeCompare(b.change.name)

function StageSections({ entries, showWorktree }: { entries: Entry[]; showWorktree?: boolean }) {
  // Pinned cards leave their stage and sit above every stage, in run order, each with its stage named.
  const pinned = entries.filter((e) => e.change.pin).sort(byOrder)
  return (
    <Stack gap="md">
      {pinned.length > 0 ? (
        <Stack gap="xs">
          <Row gap="xs" align="center">
            <Text>Pinned</Text>
            <Badge tone="neutral">{String(pinned.length)}</Badge>
          </Row>
          {pinned.map(({ view, change }) => (
            <Stack key={`${view.workspaceId}/${change.name}`} gap="xs">
              <Text muted size="xs">{`Stage: ${SECTIONS.find((s) => s.stage === change.stage)?.title ?? change.stage}`}</Text>
              <ChangeCard view={view} change={change} showWorktree={showWorktree} />
            </Stack>
          ))}
        </Stack>
      ) : null}
      {SECTIONS.filter(({ stage }) => read(stageShown) === EVERY || stage === read(stageShown)).map(({ stage, title }) => {
        const down = read(descending).includes(stage)
        const sorted = entries.filter(({ change }) => change.stage === stage && !change.pin).sort(byOrder)
        const inStage = down ? [...sorted].reverse() : sorted
        const flip = () => set(descending, down ? read(descending).filter((s) => s !== stage) : [...read(descending), stage])
        return (
          <Stack key={stage} gap="xs">
            <Row gap="xs" align="center">
              <Text>{title}</Text>
              <Badge tone="neutral">{String(inStage.length)}</Badge>
              {inStage.length > 1 ? (
                <Button variant="ghost" size="xs" tooltip={down ? 'Highest run number first. Press for #1 first.' : '#1 first. Press for highest first.'} onPress={flip}>
                  {down ? 'Run order ↓' : 'Run order ↑'}
                </Button>
              ) : null}
            </Row>
            {inStage.length === 0 ? <Text muted size="xs">No changes here</Text> : null}
            {inStage.map(({ view, change }) => (
              <ChangeCard key={`${view.workspaceId}/${change.name}`} view={view} change={change} showWorktree={showWorktree} />
            ))}
          </Stack>
        )
      })}
    </Stack>
  )
}

/** True when the workspace holds any OpenSpec: a changes folder, an archived change or a main spec. */
const hasOpenSpec = (view: WorkspaceView): boolean =>
  view.changes !== null || (view.library?.archive.length ?? 0) + (view.library?.specs.length ?? 0) > 0

function Board({ view }: { view: WorkspaceView }) {
  if (!hasOpenSpec(view)) {
    return (
      <EmptyState icon="info" title="No OpenSpec here" description="This workspace has no openspec/changes folder." />
    )
  }
  const all = entriesOf([view])
  const entries = all.filter((entry) => stageMatches(entry) && matches(entry, read(query)))
  return (
    <Stack gap="sm">
      <SearchBox />
      <FilterNote shown={entries.length} total={all.length} />
      <StageSections entries={entries} />
    </Stack>
  )
}

function summary(entries: Entry[], where = ''): string {
  const done = entries.reduce((sum, { change }) => sum + change.tasks.done, 0)
  const total = entries.reduce((sum, { change }) => sum + change.tasks.total, 0)
  return `${entries.length} changes${where} · ${done} of ${total} tasks complete`
}

/** Every change of the focused worktree and its siblings on one board. Apply, Apply from here and Start agent & apply work on any. */
function AllBoard({ views }: { views: WorkspaceView[] }) {
  const all = entriesOf(views)
  // A worktree that has gone since it was picked falls back to every worktree.
  const only = views.some((v) => v.workspaceId === read(worktreeShown)) ? read(worktreeShown) : EVERY
  const entries = all.filter((entry) => (only === EVERY || entry.view.workspaceId === only) && stageMatches(entry) && matches(entry, read(query)))
  return (
    <Stack gap="sm">
      <Text muted size="xs">{summary(all, ` in ${views.length} worktrees`)}</Text>
      <Text muted size="xs">On a sibling's card, Apply from here sends it to the agent picked here, which works in the sibling's folder. Start agent & apply runs a new agent in the sibling.</Text>
      <Select
        label="Show worktree"
        value={only}
        options={[
          { value: EVERY, label: 'All worktrees' },
          ...views.map((v) => ({ value: v.workspaceId, label: v.focused ? `${v.folder} (this worktree)` : v.folder }))
        ]}
        onChange={(value) => set(worktreeShown, value)}
      />
      <SearchBox />
      <FilterNote shown={entries.length} total={all.length} />
      <StageSections entries={entries} showWorktree />
    </Stack>
  )
}

/** How many archived changes or specs show before "Show all". */
const LIBRARY_PREVIEW = 5
/** Keys (`workspaceId/area`) of the lists that show every name. */
const listsExpanded = atom<string[]>([])

/** Search text of the Archive and Specs tabs, one per tab. */
const libraryQuery = atom<Record<string, string>>({})

function LibrarySection({ title, area, view, names }: { title: string; area: ChangeArea; view: WorkspaceView; names: string[] }) {
  const key = `${view.workspaceId}/${area}`
  const typed = read(libraryQuery)[area] ?? ''
  const text = typed.trim().toLowerCase()
  const found = text ? names.filter((name) => name.toLowerCase().includes(text)) : names
  // A search shows every match; otherwise five names, then "Show all".
  const expanded = text !== '' || read(listsExpanded).includes(key)
  const toggle = () => set(listsExpanded, expanded ? read(listsExpanded).filter((k) => k !== key) : [...read(listsExpanded), key])
  return (
    <Stack gap="xs">
      <Input
        label={`Search ${title.toLowerCase()}`}
        labelHidden
        placeholder={`Search ${title.toLowerCase()}`}
        value={typed}
        onChange={(value) => set(libraryQuery, { ...read(libraryQuery), [area]: value })}
      />
      {text ? <Text muted size="xs">{`Showing ${found.length} of ${names.length}`}</Text> : null}
      <Row gap="xs" align="center">
        <Text>{title}</Text>
        <Badge tone="neutral">{String(names.length)}</Badge>
        {!text && names.length > LIBRARY_PREVIEW ? (
          <Button variant="ghost" size="xs" onPress={toggle}>
            {expanded ? 'Show fewer' : `Show all ${names.length}`}
          </Button>
        ) : null}
      </Row>
      {names.length === 0 ? <Text muted size="xs">{`No ${title.toLowerCase()} here`}</Text> : null}
      {(expanded ? found : found.slice(0, LIBRARY_PREVIEW)).map((name) => (
        <Card key={name}>
          <Row justify="between" align="center">
            <Text weight="semibold">{name}</Text>
            <Button variant="outline" icon="file-text" onPress={() => void openFiles({ workspaceId: view.workspaceId, changeName: name, area })}>
              Open
            </Button>
          </Row>
        </Card>
      ))}
    </Stack>
  )
}

/** The board of one workspace. */
function ViewBody({ view }: { view: WorkspaceView }) {
  return (
    <Stack gap="sm">
      <Text muted size="xs">{summary(entriesOf([view]))}</Text>
      <Board view={view} />
    </Stack>
  )
}

export default function Panel() {
  const current = read(snapshot)
  const views = current?.views ?? []
  const chosen = read(viewChoice)
  const view = views.find((v) => v.workspaceId === chosen) ?? views.find((v) => v.focused) ?? views[0]
  const open = read(openChange)
  if (open && !isLive(open)) {
    return (
      <Stack gap="md">
        <Notice />
        <FileView target={open} />
      </Stack>
    )
  }
  // A tab that is gone (no siblings, or no OpenSpec in this worktree) falls back to the board.
  const tabs = [
    { value: 'here', label: 'This worktree' },
    ...(views.length > 1 ? [{ value: 'all', label: 'All worktrees' }] : []),
    ...(view && hasOpenSpec(view) ? [{ value: 'archive', label: 'Archive' }, { value: 'specs', label: 'Specs' }] : [])
  ]
  const shown = tabs.some((tab) => tab.value === read(scope)) ? read(scope) : 'here'
  const openView = open ? views.find((v) => v.workspaceId === open.workspaceId) : undefined
  const openRow = openView?.changes?.find((c) => c.name === open?.changeName)
  if (open && openView && openRow) {
    return (
      <Stack gap="md">
        <Notice />
        <FileView target={open} view={openView} change={openRow} />
      </Stack>
    )
  }
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>OpenSpec</Heading>
        <Button
          variant="ghost"
          icon="refresh"
          onPress={() => {
            showNotice(null)
            void load()
          }}
        >
          Refresh
        </Button>
      </Row>
      {read(problem) ? <Text tone="danger">{read(problem)}</Text> : null}
      {current?.problem ? <EmptyState icon="info" title="No project to show" description={current.problem} /> : null}
      <Notice />
      {tabs.length > 1 ? (
        <Tabs label="Board scope" value={shown} onChange={(value) => set(scope, value)}>
          {tabs.map((tab) => (
            <Tab key={tab.value} value={tab.value} label={tab.label} />
          ))}
        </Tabs>
      ) : null}
      {shown === 'all' ? (
        <>
          <AgentSelect />
          <AgentNote />
          <AllBoard views={views} />
        </>
      ) : shown === 'archive' || shown === 'specs' ? (
        <LibraryTab area={shown} views={views} view={view} />
      ) : (
        <ScopedBoard current={current} views={views} view={view} />
      )}
    </Stack>
  )
}

/** Picks the worktree the board, Archive and Specs tabs show; only when siblings exist. */
function WorktreeSelect({ views, view }: { views: WorkspaceView[]; view?: WorkspaceView }) {
  return views.length > 1 ? (
    <Select
      label="Worktree"
      value={view?.workspaceId ?? ''}
      options={views.map((v) => ({
        value: v.workspaceId,
        label: `${v.focused ? 'This worktree' : 'Sibling'}: ${v.name}${v.branch ? ` (${v.branch})` : ''}`
      }))}
      onChange={(value) => set(viewChoice, value)}
    />
  ) : null
}

/** The Archive or Specs tab of one worktree. Read only. */
function LibraryTab({ area, views, view }: { area: 'archive' | 'specs'; views: WorkspaceView[]; view?: WorkspaceView }) {
  return (
    <>
      <WorktreeSelect views={views} view={view} />
      {view ? (
        <LibrarySection
          title={area === 'archive' ? 'Archive' : 'Specs'}
          area={area}
          view={view}
          names={view.library?.[area] ?? []}
        />
      ) : null}
    </>
  )
}

function ScopedBoard({ current, views, view }: { current: ChangesSnapshot | null; views: WorkspaceView[]; view?: WorkspaceView }) {
  return (
    <>
      <WorktreeSelect views={views} view={view} />
      <AgentSelect />
      <AgentNote />
      {view && !view.focused ? (
        <Text muted size="xs">Sibling worktree: Apply from here sends a change to the agent picked here, which works in this sibling's folder. Start agent & apply runs a new agent in the sibling.</Text>
      ) : null}
      {view ? (
        <ViewBody view={view} />
      ) : !current && !read(problem) ? (
        <Spinner label="Reading OpenSpec changes" />
      ) : null}
    </>
  )
}
