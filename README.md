# OpenSpec for Orca

An Orca panel for projects that use [OpenSpec](https://github.com/Fission-AI/OpenSpec). It reads the
`openspec/changes/*` folders in your workspace and shows each change on a board. Each change shows its
stage (Planning, Ready, In progress, Complete), its artefacts (of 4) and its task progress.

Use it to see what is planned, what is ready to build and what is done, without leaving Orca.
When a change is ready, press Apply to send it to a running agent terminal, or press Start agent & apply
to start a new agent in the change's own worktree.

## Install

1. In Orca, install the plugin from the plugin directory, or from this repository's Git URL.
2. Open the **OpenSpec** panel.
3. Approve the access it asks for: read the workspace, read the agent list, send text to a terminal,
   start an agent, and read the agent session history.

Needs Orca 1.4.259 or newer.

Apply needs OpenSpec set up for your agent in the project or in your home folder. Run
`openspec init` and pick your agent's tool. OpenSpec 2.x installs the `openspec-apply-change` skill,
which Apply uses. Projects still on OpenSpec 1.x keep working with its commands; see Apply below.

## What it shows

- **This worktree.** Reads `openspec/changes/*` in the focused workspace. It never reads another project.
- **Sibling worktrees.** Other worktrees of the same Git repository (for example `v3` and its
  `feat/*` worktrees) appear in the Worktree menu. Their files are read only. The check is the shared
  Git common directory, so a worktree of a different repository is never listed.
- **All worktrees tab.** When siblings exist, the "All worktrees" tab shows the changes of the focused
  worktree and every sibling on one board. Under each change name is its worktree folder. Hover
  the info button to see the branch, or press it to show the branch under the line.
- **Run order.** Each card shows its run number on the top right, counted within its worktree.
  A number you set by hand wins. To set it, press the number in the focused worktree and pick
  one. The plugin saves it as `order: N` in the change's `.openspec.yaml`. Pick "Auto" to remove
  it. Every other change comes after the changes named in backticks on its `Depends on:` line or
  in its `## Dependency` section of `proposal.md`. Ties go by the `created:` date. Hand-set
  numbers are used as they are, and the other changes take the numbers that are free. A
  hand-set number has an outlined button.
- **Sort.** Each stage with two or more cards has a "Run order ↑" button next to its count.
  Press it to show the highest number first ("Run order ↓"). Press again for #1 first.
- **Pin.** Press the star next to the run number to pin a change. A pinned change moves to the
  Pinned section above every stage. Pinned cards keep their run number, sort #1 first, and show
  their stage. The plugin saves it as `pin: true`
  in `.openspec.yaml` of the worktree that holds the change. You can pin a change in any listed
  worktree, also from the All worktrees tab.
- **Search and filter.** Type in "Search changes" to show only the cards whose change name contains the text. On the All worktrees tab, use "Show worktree" to show one
  worktree only. On both tabs, use "Show stage" to show only Planning, Ready, In progress or
  Complete. Pinned cards stay at the top of the filtered list.
  You can open any change. Apply, Apply from here and Start agent & apply work on any listed worktree.
- **Apply.** Pick an agent terminal and press Apply on a Ready or In progress change. The plugin types
  `/openspec-apply-change <change>` (`$openspec-apply-change <change>` for Codex) into that terminal.
  If the agent's worktree still has its OpenSpec 1.x apply command, the plugin types that instead:
  `/opsx:apply <change>` for Claude Code and Gemini, `/opsx-apply <change>` for OpenCode, Cursor,
  Qwen Code and Copilot. Upgrading to OpenSpec 2.x deletes those command files, so then the skill is
  typed. Start agent & apply checks the same way, in the change's own worktree. The command is
  followed by one line that asks the agent to search project memory first and save decisions, if it has a memory tool or skill. The agent list covers
  the focused worktree only, so the agent always runs here; see Apply from here for a sibling's change.
  A short "Sent ..." line confirms it and goes away after 5 seconds; press its x or Refresh to close it sooner.
- **Agent names.** Each agent shows as its terminal title and state, e.g. "Claude Code (done)". The agent
  CLI sets that title, so renaming the tab in Orca does not stick while the agent runs. working = busy,
  done = idle and ready, waiting or blocked = it needs you. A new agent shows up as soon as it starts.
- **Start agent & apply.** Each Ready or In progress card has this button, in the focused worktree and
  in siblings. Press it to open a box with an agent menu. The menu lists the agents in Orca's session
  history, newest first: the agents you have run in Orca before. Claude is picked first; the plugin
  remembers your last choice. Press Start. Orca starts that agent in a new terminal of the change's
  own worktree and gives it the apply command as its first prompt. Use it from `main` to start work
  in a `feat/*` worktree without switching to it.
- **Apply from here.** A sibling's Ready or In progress card has this button. It sends the change to
  the agent you picked in "Send to agent", which runs in the worktree you have open. The prompt names
  the sibling's folder and branch and tells the agent to do all reading, edits, openspec commands,
  tests and commits in that folder, never in its own checkout. It names the change folder in full,
  because the checkout you have open often has a copy of the same change. Use it to keep one orchestrating
  agent in `main` while nothing runs in the `feat/*` worktree. The agent may ask for permission to
  work in a folder outside its own.
- **Cards.** Every file of a change (proposal, design, tasks, specs) shows each `##` section in its own card.
- **Agent menu help.** The "i" button beside "Send to agent" shows a tooltip on hover. Click it to open
  a short explanation of which agents are listed and what Apply types.
- **Todo tab.** Open a change and choose the `todo` tab to see the unticked tasks from `tasks.md`,
  one card per task under its section heading. The tab has an agent menu and an "Apply all" button for
  the whole change. Each card has its own Apply, which asks the agent to do only that task and tick it.
  The tab also has Start agent & apply for the whole change.
  The buttons always show. In a sibling, they send to the agent picked here, as Apply from here does.
  When Apply cannot run (change not Ready or In progress, no agent running, no agent picked) the button is greyed out and the reason shows under it. On the
  board the agent reason shows once, under Send to agent. Orca shows no tooltip on a disabled
  button, so the reason is plain text.
  The plugin checks that the task is still an unticked line of `tasks.md` before it types anything.
- **Archive and Specs tabs.** Next to "This worktree" sit two more tabs. "Archive" lists the folders of
  `openspec/changes/archive`, newest first. "Specs" lists the folders of `openspec/specs`. They show whether
  or not the worktree has active changes. Each tab has its own search, and shows five names with
  "Show all" for the rest. Press Open to read the files in the same viewer as a change. These files are
  read only: no Edit, no Todo tab, no Apply. A project with no OpenSpec at all shows neither tab.

## Stages

| Stage       | Rule                                                              |
| ----------- | ----------------------------------------------------------------- |
| Planning    | Fewer than 4 artefacts (proposal, design, specs, tasks).          |
| Ready       | All 4 artefacts, no task ticked.                                  |
| In progress | Some tasks ticked.                                                |
| Complete    | Every task ticked.                                                |

The plugin reads the files directly and assumes the default `spec-driven` schema. It does not
run the `openspec` CLI.

## Limits

- Local workspaces only. Remote (SSH or WSL) workspaces show a message.
- The plugin reads only the `openspec/` folder of each worktree. Changes kept in an OpenSpec 2.x
  store (a separate OpenSpec repository, used with `--store`) do not show.
- The OpenSpec 1.x commands are checked in the worktree only. Codex and agents not listed under
  Apply always get the skill.
- Orca's plugin API does not expose parent and child worktree links, so a child worktree appears as a
  sibling. A future host API field (`parentWorkspaceId` on `workspace.list`) would allow a child view.
- Orca names the focused workspace by id, and the panel uses it. Older Orca versions send no id, so the panel
  falls back to the branch. When only one workspace is on that branch, the panel shows it. When several
  are, the name must also match, or the panel says it cannot tell which is focused.

## Develop

```sh
orca plugin test .
orca plugin check .
orca plugin dev watch .
```

## Licence

MIT. See [LICENSE](./LICENSE).
