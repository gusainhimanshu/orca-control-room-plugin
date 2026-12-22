// Pure functions from raw CLI JSON to what the panel draws. No I/O, no clock: tests feed invented data.

// ---- Raw shapes (only the fields we read; everything optional because the CLI may change) ----
export type RawRepo = { id: string; displayName?: string; path?: string; gitRemoteIdentity?: { canonicalKey?: string } | null }
export type RawAgent = {
  paneKey: string
  address?: string
  state?: string
  agentType?: string
  stateStartedAt?: number
  updatedAt?: number
  conversationName?: string | null
  taskTitle?: string | null
  displayName?: string | null
  toolName?: string | null
  lastAssistantMessage?: string | null
  /** The chat's own turn, apart from child workers; Orca drops `outcome` when a new turn starts. */
  mainAgent?: { state?: string; outcome?: string; stateStartedAt?: number } | null
}
export type RawWorktree = { worktreeId: string; repoId?: string; repo?: string; displayName?: string; lastActivityAt?: number; agents?: RawAgent[]; bot?: string; botHome?: boolean }
export type RawRun = { id: string; objective?: string; legacy?: boolean }
export type RawTask = { id: string; status?: string; title?: string; dispatchId?: string }
export type RawGate = { id: string; taskId?: string; question?: string; options?: unknown; status?: string; createdAt?: number }
export type RawWorker = { taskId?: string; dispatchId?: string; workspace?: string; terminal?: string }
/** One inbox message in the concise shape (`orca orchestration inbox --json`); the worker reads `--full` rows through `fromFullInbox`. */
export type RawMessage = {
  id: string
  type?: string
  from?: string
  to?: string
  subject?: string
  handled?: boolean
  body?: string
  payload?: { taskId?: string; dispatchId?: string } | null
  createdAt?: string
}
/** One row of `orca orchestration inbox --full --json`: the only view that says when a message was sent. */
export type RawFullMessage = {
  id: string
  type?: string
  from_handle?: string
  to_handle?: string
  subject?: string
  body?: string
  read?: number | boolean
  payload?: string | { taskId?: string; dispatchId?: string } | null
  created_at?: string
}
export type RawDecision = { question?: string; replies?: { label?: string; recommended?: boolean }[] }
export type RawItemLink = {
  kind?: string
  ref?: string
  latest?: string
  /** A Dispatch link's task title and state. */
  title?: string
  state?: string
  pr?: { ref?: string; worktreeId?: string; url?: string; state?: string; checks?: string | null; title?: string } | null
}
/** One row of `orca bot item list --json` (status words as --json prints them: needs_you, in_progress, ...). */
export type RawItem = {
  uid: string
  number?: number
  title?: string
  status?: string
  question?: { text?: string; gist?: string; decisions?: RawDecision[] } | null
  links?: RawItemLink[]
  /** The bot chat the item lives in; its agent's address is `orca_session_id:<id>`. `title` is added from `orca bot chats`. */
  chat?: { id?: string; title?: string } | null
  lastActivityAt?: number
  updatedAt?: number
}
/** One row of `orca bot chats --bot <name> --json`. */
export type RawChat = { id: string; title?: string; home?: boolean }
export type BotItems = { bot: string; items: RawItem[] }
export type RawCheck = { status?: string; conclusion?: string; state?: string; name?: string; workflowName?: string; detailsUrl?: string; completedAt?: string; context?: string; startedAt?: string }
export type RawPr = {
  number: number
  title: string
  url: string
  isDraft?: boolean
  reviewDecision?: string | null
  statusCheckRollup?: RawCheck[] | null
}
export type RawWorkflowRun = { databaseId?: number; attempt?: number; status?: string; conclusion?: string; name?: string; workflowName?: string; url?: string; createdAt?: string }

// ---- View model ----
export type AgentState = 'working' | 'waiting' | 'idle' | 'errored'
export type AgentRow = {
  key: string
  title: string
  agent: string
  workspace: string
  state: AgentState
  since: number
  detail: string
  worktreeId: string
  address: string
  /** Its last run failed at this time (ms), but a newer real run in its workspace cleared that: idle, and always listed. */
  failedAt?: number
  /** The failure it shows, red or grey, as an id "Clear failures" can take. Absent when it cannot be told apart from a later one. */
  failure?: string
  /** Its last run failed and the owner cleared that. */
  cleared?: boolean
}
export type Group<T> = { product: string; items: T[] }
export type Decision = { prompt: string; options: string[] }
export type NeedRow = {
  key: string
  kind: 'item' | 'gate' | 'agent'
  product: string
  title: string
  /** Who asks: the bot's name, or null for an agent or a Run's gate. */
  from: string | null
  question: string
  decisions: Decision[]
  since: number | null
  worktreeId: string | null
  address: string | null
  /** A bot item's chat title, when known; shown as a fact. A plugin can show the bot's workspace but not focus one chat. */
  chat?: string | null
  /** The asking bot's home workspace (`botHomes`): where "Open <bot>" lands, since its chat list is there. */
  home?: string | null
}
/** `via`: the bot that owns the item, or the Run's objective. */
export type TaskRow = { key: string; title: string; status: string; via: string }
/** One inter-agent message. `line` is only the body's first line, cut short; full bodies are never kept. */
export type FlowRow = {
  key: string
  from: string
  to: string
  type: string
  subject: string
  line: string
  /** An unanswered question or escalation. */
  waiting: boolean
  /** When it was sent (ms), 0 when unknown. */
  at: number
  worktreeId: string | null
  address: string | null
}
/** `cleared`: failed, and the owner cleared that failure. */
export type Checks = 'pass' | 'fail' | 'pending' | 'none' | 'cleared'
export type Review = 'approved' | 'changes' | 'required' | 'none'
export type PrRow = { number: number; title: string; url: string; draft: boolean; checks: Checks; review: Review; /** Every failed check's id; absent when one cannot be told apart. */ failures?: string[] }
export type ShipRow = {
  product: string
  repo: string
  prs: PrRow[]
  latestRun: { name: string; result: 'pass' | 'fail' | 'running' | 'cleared'; url: string; at: number; failure?: string } | null
  /** How many recent runs were read when every one was skipped or cancelled. */
  noneRan?: number
  error: string | null
}

const OTHER = 'Other'

/** repoId -> product name. */
export function productNames(repos: RawRepo[]): Map<string, string> {
  return new Map(repos.map((r) => [r.id, r.displayName || r.path || r.id]))
}

/** Each product's latest workspace activity (ms): the newest `lastActivityAt` among its workspaces. */
export function lastActivity(worktrees: RawWorktree[], products: Map<string, string>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const w of worktrees) {
    const product = (w.repoId && products.get(w.repoId)) || w.repo || OTHER
    if (w.lastActivityAt && w.lastActivityAt > (out[product] ?? 0)) out[product] = w.lastActivityAt
  }
  return out
}

/** Each bot's home: the folder workspace (~/.orca/bots/<bot>) `worktree ps` marks `botHome`, by bot name. */
export function botHomes(worktrees: RawWorktree[]): Map<string, string> {
  return new Map(worktrees.filter((w) => w.botHome && w.bot).map((w) => [w.bot!, w.worktreeId]))
}

/** "owner/name" for each GitHub-backed project. */
export function githubRepos(repos: RawRepo[]): { product: string; repo: string }[] {
  const out: { product: string; repo: string }[] = []
  for (const r of repos) {
    const key = r.gitRemoteIdentity?.canonicalKey ?? ''
    const m = /^github\.com\/([^/]+\/[^/]+)$/i.exec(key)
    if (m) out.push({ product: r.displayName || m[1], repo: m[1] })
  }
  return out
}

export function agentState(a: RawAgent): AgentState {
  // What runs now comes first: child workers can still be at it after the main turn failed.
  if (a.state === 'working') return 'working'
  if (a.state === 'blocked' || a.state === 'waiting') return 'waiting'
  if (a.mainAgent?.outcome === 'failure') return 'errored'
  return 'idle'
}

const firstLine = (s: string | null | undefined, max = 140) => {
  const line = (s ?? '').trim().split(/\r?\n/)[0].trim()
  return line.length > max ? line.slice(0, max - 1) + '…' : line
}

// ---- The last real run ----
/** Which failures show as errored: only a workspace's last real run, or every chat whose own last run failed. */
export type StatusRule = 'last' | 'every'
export const asRule = (v: unknown): StatusRule => (v === 'every' ? 'every' : 'last')

/**
 * When runs started. Orca says when a finished run ended but not when it started, so the worker notes
 * starts as it sees chats go from not running to running. `start` is never earlier than proven, and 0 when nobody saw it.
 */
export type RunLog = {
  /** When the last reading was asked for, 0 before the first. */
  readAt: number
  /** By pane key; `at`: since when Orca says it has been running or not. */
  chats: Record<string, { running: boolean; at: number; start: number }>
  /** By workspace: the latest start of a run that ended well. */
  good: Record<string, number>
  /** The workspaces the last reading covered: only there does a chat it did not list count as new. */
  workspaces: string[]
}
export const emptyRunLog = (): RunLog => ({ readAt: 0, chats: {}, good: {}, workspaces: [] })
/** A run log from storage without its damaged entries, which only leaves failures red for longer. */
export const asRunLog = (v: unknown): RunLog => {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof RunLog, unknown>>
  if (typeof o.readAt !== 'number') return emptyRunLog()
  const sound = <T>(x: unknown, ok: (e: T) => boolean) => Object.fromEntries(Object.entries((x && typeof x === 'object' ? x : {}) as Record<string, T>).filter(([, e]) => ok(e)))
  return {
    readAt: o.readAt,
    chats: sound<RunLog['chats'][string]>(o.chats, (c) => typeof c?.running === 'boolean' && typeof c.at === 'number' && typeof c.start === 'number'),
    good: sound<number>(o.good, (s) => typeof s === 'number'),
    workspaces: Array.isArray(o.workspaces) ? o.workspaces.filter((w) => typeof w === 'string') : []
  }
}

const leadRuns = (a: Pick<RawAgent, 'state' | 'mainAgent'>) => (a.mainAgent?.state ?? a.state ?? 'done') !== 'done'
const leadSince = (a: Pick<RawAgent, 'mainAgent' | 'stateStartedAt'>) => a.mainAgent?.stateStartedAt ?? a.stateStartedAt ?? 0
/** Orca's "working since" can be a resume after a wait, so it counts as the start only this soon after the chat was seen not running. */
const SEEN_START_MS = 60_000
const KEEP_RUNNING_MS = 7 * 86_400_000

function note(log: RunLog, workspace: string | null | undefined, a: Pick<RawAgent, 'paneKey' | 'state' | 'mainAgent' | 'stateStartedAt'>): void {
  const was = log.chats[a.paneKey]
  const running = leadRuns(a)
  const at = leadSince(a)
  // Older news than an event already brought, or no change.
  if (was && (at < was.at || (at === was.at && running === was.running))) return
  let start = was?.start ?? 0
  if (!was?.running) {
    // A known chat was not running at `idleAt`, so this run started after that. One the last reading did not list was not seen idle.
    const idleAt = log.readAt && Math.max(was?.at ?? 0, log.readAt)
    const seen = running && at > idleAt && at - idleAt <= SEEN_START_MS && (was || (workspace && log.workspaces.includes(workspace)))
    start = idleAt && seen ? at : was ? idleAt : 0
  }
  log.chats[a.paneKey] = { running, at, start }
  if (workspace && !running && a.mainAgent?.outcome === 'success' && start > (log.good[workspace] ?? 0)) log.good[workspace] = start
}

const copyLog = (l: RunLog): RunLog => ({ ...l, chats: { ...l.chats }, good: { ...l.good } })

/** Drops what a clock that ran fast left behind: a start in the future would hide failures until real time passed it. */
function dropFuture(log: RunLog, now: number): void {
  for (const [key, c] of Object.entries(log.chats)) {
    if (c.at > now) delete log.chats[key]
    else if (c.start > now) log.chats[key] = { ...c, start: 0 }
  }
  for (const [id, start] of Object.entries(log.good)) if (start > now) delete log.good[id]
}

/** The log after a `worktree ps` reading asked for at `readAt` and answered by `now`. */
export function seeReading(prev: RunLog, worktrees: RawWorktree[], readAt: number, now = readAt): RunLog {
  // Asked for before the last one: the clock was put back, so no time noted before can be trusted.
  const log = prev.readAt > readAt ? emptyRunLog() : copyLog(prev)
  dropFuture(log, now)
  const seen = new Set<string>()
  for (const w of worktrees) {
    for (const a of w.agents ?? []) {
      seen.add(a.paneKey)
      note(log, w.worktreeId, a)
    }
  }
  // Closed chats go; one that vanished mid-run stays a while, so coming back does not look like a new start.
  for (const [key, c] of Object.entries(log.chats)) {
    if (!seen.has(key) && c.at < readAt && (!c.running || readAt - c.at > KEEP_RUNNING_MS)) delete log.chats[key]
  }
  log.workspaces = worktrees.map((w) => w.worktreeId)
  for (const id of Object.keys(log.good)) if (!log.workspaces.includes(id)) delete log.good[id]
  // Orca's own times can still be in the future.
  dropFuture(log, now)
  log.readAt = readAt
  return log
}

/** The log after one `agent.status.changed`: catches a turn that ends and the next that starts between two readings. */
export function seeEvent(prev: RunLog, e: { paneKey: string; workspaceId?: string | null; state?: string; receivedAt: number; mainAgent?: { state: string; outcome?: string; stateStartedAt: number } }): RunLog {
  const log = copyLog(prev)
  note(log, e.workspaceId, { paneKey: e.paneKey, state: e.state, mainAgent: e.mainAgent, stateStartedAt: e.receivedAt })
  return log
}

/** Whether a failed chat's workspace has a newer real run: one that started after the failure and ended well or is running now. */
function ranSince(w: RawWorktree, a: RawAgent, log: RunLog): boolean {
  const failedAt = leadSince(a)
  return failedAt > 0 && ((log.good[w.worktreeId] ?? 0) > failedAt || (w.agents ?? []).some((b) => b !== a && leadRuns(b) && (log.chats[b.paneKey]?.start ?? 0) > failedAt))
}

// ---- Clear failures ----
/**
 * The failures the owner cleared, by id, and when. An id names one failure, never a chat or project:
 * 'chat|<pane>|<failed at>|<last update>', 'ci|<repo>|run|<id>|<attempt>' or 'ci|<repo>|pr|...' for one check.
 */
export type Cleared = Record<string, number>
export const asCleared = (v: unknown): Cleared =>
  v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([id, at]) => /^(chat|ci)\|/.test(id) && typeof at === 'number' && at > 0)) : {}

/** Orca can keep the time of the last failure when it missed the start of a turn, so the last update is part of the id. */
const chatFailure = (a: RawAgent) => (a.mainAgent?.outcome === 'failure' && leadSince(a) && a.updatedAt ? `chat|${a.paneKey}|${leadSince(a)}|${a.updatedAt}` : undefined)
const failedRun = (r: RawWorkflowRun) => r.status === 'completed' && !['success', 'skipped', 'cancelled'].includes(r.conclusion ?? '')
/** A re-run keeps its id and counts its attempts up. */
const runFailure = (repo: string, r: RawWorkflowRun) => (failedRun(r) && r.databaseId && r.attempt ? `ci|${repo}|run|${r.databaseId}|${r.attempt}` : undefined)
/** Each failed check of a pull request: a check run by its job and finish, a commit status by its context and time. */
const checkFailures = (repo: string, p: RawPr) =>
  (p.statusCheckRollup ?? []).filter(failedCheck).map((c) => {
    const [what, when] = c.context ? [c.context, c.startedAt] : [c.detailsUrl, c.completedAt]
    return what && Date.parse(when ?? '') > 0 ? `ci|${repo}|pr|${p.number}|${c.workflowName ?? ''}|${c.name ?? ''}|${what}|${when}` : undefined
  })

/** What one reading says about failures: those there now, and whose ('chat|<pane>|', 'ci|<repo>|') it covered. */
export type Failures = { now: string[]; covered: string[] }
const known = (ids: (string | undefined)[]) => ids.filter((id): id is string => !!id)
export const chatFailures = (worktrees: RawWorktree[]): Failures => {
  const agents = worktrees.flatMap((w) => w.agents ?? [])
  return { now: known(agents.map(chatFailure)), covered: agents.map((a) => `chat|${a.paneKey}|`) }
}
export const shipFailures = (repo: string, prs: RawPr[], runs: RawWorkflowRun[]): Failures => ({
  now: known([...runs.map((r) => runFailure(repo, r)), ...prs.flatMap((p) => checkFailures(repo, p))]),
  covered: [`ci|${repo}|`]
})

const KEEP_CLEARED_MS = 7 * 86_400_000
/** Without the entries whose failure is gone; one nobody can look up (a closed chat, a repo no longer read) goes after a week. */
export function dropOld(cleared: Cleared, kind: 'chat' | 'ci', f: Failures, now: number): Cleared {
  const there = new Set(f.now)
  const covered = new Set(f.covered)
  return Object.fromEntries(
    Object.entries(cleared).filter(([id, at]) => !id.startsWith(`${kind}|`) || there.has(id) || (!covered.has(`${id.split('|', 2).join('|')}|`) && now - at < KEEP_CLEARED_MS))
  )
}

/** How long Undo is offered. */
export const UNDO_MS = 10 * 60_000
/** The last clearing's ids while Undo is offered, else none. */
export function undoable(cleared: Cleared, now: number): string[] {
  const last = Math.max(0, ...Object.values(cleared))
  return now - last < UNDO_MS ? Object.keys(cleared).filter((id) => cleared[id] === last) : []
}

/** A Ship row with its cleared failures shown as such. A pull request needs every failed check cleared. */
export function withCleared(r: ShipRow, cleared: Cleared): ShipRow {
  const run = r.latestRun
  return {
    ...r,
    latestRun: run?.failure && run.failure in cleared ? { ...run, result: 'cleared', failure: undefined } : run,
    prs: r.prs.map((p) => (p.failures?.every((id) => id in cleared) ? { ...p, checks: 'cleared', failures: undefined } : p))
  }
}

/** A time as the panel writes it: '22 Dec, 21:45'. */
export const clock = (at: number) => new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** Agents that still have a terminal or chat to go to, grouped by product. With `log`, only a workspace's last real run shows as errored; without, every failed chat does. */
export function buildOffice(worktrees: RawWorktree[], products: Map<string, string>, log?: RunLog, cleared: Cleared = {}): Group<AgentRow>[] {
  const rows: (AgentRow & { product: string })[] = []
  for (const w of worktrees) {
    for (const a of w.agents ?? []) {
      // No address means a finished session Orca only remembers: nothing to focus, nothing to watch.
      if (!a.address) continue
      const own = agentState(a)
      const failure = own === 'errored' ? chatFailure(a) : undefined
      const isCleared = !!failure && failure in cleared
      const failedAt = log && own === 'errored' && !isCleared && ranSince(w, a, log) ? leadSince(a) : undefined
      const state = failedAt || isCleared ? 'idle' : own
      rows.push({
        key: a.paneKey,
        product: (w.repoId && products.get(w.repoId)) || w.repo || OTHER,
        title: a.conversationName || a.taskTitle || a.displayName || a.agentType || 'Agent',
        agent: a.agentType ?? 'agent',
        workspace: w.displayName ?? '',
        state,
        since: a.stateStartedAt ?? 0,
        detail: state === 'waiting' && a.toolName ? `Wants to use ${a.toolName}` : firstLine(a.lastAssistantMessage),
        worktreeId: w.worktreeId,
        address: a.address,
        ...(failedAt ? { failedAt } : {}),
        ...(isCleared ? { cleared: true } : failure ? { failure } : {})
      })
    }
  }
  const order: Record<AgentState, number> = { waiting: 0, errored: 1, working: 2, idle: 3 }
  rows.sort((x, y) => order[x.state] - order[y.state] || y.since - x.since)
  return groupBy(rows, (r) => r.product).map((g) => ({
    product: g.product,
    items: g.items.map(({ product: _p, ...row }) => row)
  }))
}

const CLOSED_GATE = new Set(['resolved', 'answered', 'closed', 'cancelled', 'canceled', 'denied', 'expired'])
const CLOSED = new Set(['completed', 'failed', 'cancelled', 'canceled', 'abandoned', 'done'])
const STATUS_WORD: Record<string, string> = { needs_you: 'needs you', in_progress: 'in progress' }

export type RunData = { run: RawRun; tasks: RawTask[]; gates: RawGate[] }
export type QueueInput = {
  items: BotItems[]
  runs: RunData[]
  workers: RawWorker[]
  products: Map<string, string>
  /** "owner/name" (lowercase) -> product, for items that link a pull request. */
  repoProducts: Map<string, string>
  office: Group<AgentRow>[]
  /** Bot name -> its home workspace (`botHomes`). */
  homes?: Map<string, string>
}

const repoIdOf = (worktreeId?: string | null) => worktreeId?.split('::')[0] ?? ''

/** A bot item's product: the workspace, Dispatch or repo its links point at. */
function itemProduct(item: RawItem, input: QueueInput, byDispatch: Map<string, string>): string | null {
  for (const l of item.links ?? []) {
    const fromWorktree = input.products.get(repoIdOf(l.pr?.worktreeId))
    if (fromWorktree) return fromWorktree
    for (const ref of [l.ref, l.latest]) if (ref && byDispatch.has(ref)) return byDispatch.get(ref)!
    const prRef = l.pr?.ref ?? (l.kind === 'pr' ? l.ref : undefined) ?? ''
    const repo = /^([^/#\s]+\/[^/#\s]+)#\d+$/.exec(prRef)?.[1]?.toLowerCase()
    if (repo && input.repoProducts.has(repo)) return input.repoProducts.get(repo)!
  }
  return null
}

function itemDecisions(q: RawItem['question']): Decision[] {
  return (q?.decisions ?? []).map((d) => ({
    prompt: d.question ?? '',
    options: (d.replies ?? []).map((r) => `${r.label ?? ''}${r.recommended ? ' (recommended)' : ''}`)
  }))
}

/** taskId -> product and dispatchId -> product, from the workspace each worker runs in. */
function workerProducts(workers: RawWorker[], products: Map<string, string>) {
  const byTask = new Map<string, string>()
  const byDispatch = new Map<string, string>()
  for (const w of workers) {
    const name = products.get(repoIdOf(w.workspace))
    if (!name) continue
    if (w.taskId) byTask.set(w.taskId, name)
    if (w.dispatchId) byDispatch.set(w.dispatchId, name)
  }
  return { byTask, byDispatch }
}

export function buildQueue(input: QueueInput): { needsYou: NeedRow[]; open: Group<TaskRow>[] } {
  const { products } = input
  const needsYou: NeedRow[] = []
  const open: (TaskRow & { product: string })[] = []
  const { byTask, byDispatch } = workerProducts(input.workers, products)

  // Bot items are the owner's queue.
  const itemDispatches = new Set<string>()
  const agents = new Map(input.office.flatMap((g) => g.items.map((a) => [a.address, a] as const)))
  for (const { bot, items } of input.items) {
    const mapped = items.map((i) => itemProduct(i, input, byDispatch))
    // An item that links nothing belongs to the product the bot's other items work in.
    const botProduct = mostCommon(mapped.filter((p): p is string => !!p)) ?? OTHER
    items.forEach((item, at) => {
      for (const l of item.links ?? []) {
        if (l.kind === 'dispatch') [l.ref, l.latest].forEach((r) => r && itemDispatches.add(r))
      }
      const status = (item.status ?? '').toLowerCase()
      if (CLOSED.has(status)) return
      const product = mapped[at] ?? botProduct
      const title = item.title || `#${item.number ?? item.uid}`
      if (status === 'needs_you') {
        const q = item.question
        // The bot's chat, when Orca shows it as an agent: "Open <bot>" falls back to its workspace (a chat itself can't be focused).
        const chat = item.chat?.id ? agents.get(`orca_session_id:${item.chat.id}`) : undefined
        needsYou.push({
          key: `item:${item.uid}`,
          kind: 'item',
          product,
          title,
          from: bot,
          question: firstLine(q?.gist || q?.text, 300),
          decisions: itemDecisions(q),
          since: item.lastActivityAt ?? item.updatedAt ?? null,
          worktreeId: chat?.worktreeId ?? null,
          address: chat?.address ?? null,
          chat: item.chat?.title ?? null,
          home: input.homes?.get(bot) ?? null
        })
      } else {
        open.push({ key: `item:${item.uid}`, product, title, status: STATUS_WORD[status] ?? status, via: bot })
      }
    })
  }

  // Orchestration Runs add decision gates, and tasks no bot item already tracks.
  for (const { run, tasks, gates } of input.runs) {
    const runProduct = mostCommon(tasks.map((t) => byTask.get(t.id)).filter((p): p is string => !!p))
    const productOf = (taskId?: string) => (taskId && byTask.get(taskId)) || runProduct || OTHER
    const titles = new Map(tasks.map((t) => [t.id, t.title ?? t.id]))
    for (const g of gates) {
      if (CLOSED_GATE.has((g.status ?? '').toLowerCase())) continue
      const options = Array.isArray(g.options) ? g.options.map(String) : []
      needsYou.push({
        key: `gate:${g.id}`,
        kind: 'gate',
        product: productOf(g.taskId),
        title: (g.taskId && titles.get(g.taskId)) || run.objective || 'Decision',
        from: null,
        question: g.question ?? '',
        decisions: options.length ? [{ prompt: '', options }] : [],
        since: g.createdAt ?? null,
        worktreeId: null,
        address: null
      })
    }
    for (const t of tasks) {
      const status = (t.status ?? '').toLowerCase()
      if (CLOSED.has(status) || (t.dispatchId && itemDispatches.has(t.dispatchId))) continue
      open.push({ key: `task:${t.id}`, product: productOf(t.id), title: t.title ?? t.id, status, via: run.objective ?? run.id })
    }
  }

  for (const g of input.office) {
    for (const a of g.items) {
      if (a.state !== 'waiting') continue
      needsYou.push({
        key: `agent:${a.key}`,
        kind: 'agent',
        product: g.product,
        title: a.title,
        from: null,
        question: a.detail || 'Waiting for your answer',
        decisions: [],
        since: a.since,
        worktreeId: a.worktreeId,
        address: a.address
      })
    }
  }
  needsYou.sort((x, y) => (x.since ?? 0) - (y.since ?? 0))
  return {
    needsYou,
    open: groupBy(open, (t) => t.product).map((g) => ({
      product: g.product,
      items: g.items.map(({ product: _p, ...row }) => row)
    }))
  }
}

// ---- Answering a decision gate from the panel ----
export const MAX_RESOLUTION = 2_000

/**
 * Why a `gate.resolve` request must not be sent, or null when it may: the setting allows it, the gate
 * is one the owner sees as waiting right now, and the answer is non-empty text of sane length.
 */
export function resolveRefusal(needsYou: NeedRow[], allowed: boolean, gateId: unknown, resolution: unknown): string | null {
  if (!allowed) return 'Answering from the panel is turned off in Settings.'
  if (typeof gateId !== 'string' || !needsYou.some((n) => n.kind === 'gate' && n.key === `gate:${gateId}`))
    return 'That decision is no longer waiting on you.'
  if (typeof resolution !== 'string' || !resolution.trim()) return 'Write an answer first.'
  if (resolution.length > MAX_RESOLUTION) return `Keep the answer under ${MAX_RESOLUTION} characters.`
  return null
}

// ---- Flows: recent inter-agent messages ----
const ASKS = new Set(['question', 'escalation'])
const dispatchOf = (handle?: string) => (handle?.startsWith('dispatch:') ? handle.slice('dispatch:'.length) : undefined)

/** Recent messages, newest first (the inbox's own order), grouped by the product their task works in. */
export function buildFlows(
  messages: RawMessage[],
  workers: RawWorker[],
  products: Map<string, string>,
  taskTitles: Map<string, string>
): Group<FlowRow>[] {
  const { byTask, byDispatch } = workerProducts(workers, products)
  const byTerminal = new Map(workers.filter((w) => w.terminal).map((w) => [w.terminal!, w]))
  const byDispatchWorker = new Map(workers.filter((w) => w.dispatchId).map((w) => [w.dispatchId!, w]))
  const workerOf = (handle?: string) =>
    (handle && byTerminal.get(handle)) || byDispatchWorker.get(dispatchOf(handle) ?? '') || undefined
  const label = (handle?: string) => {
    const h = handle ?? ''
    const w = workerOf(h)
    if (w) return (w.taskId && taskTitles.get(w.taskId)) || 'worker'
    if (h.startsWith('run:')) return 'coordinator'
    if (h.startsWith('dispatch:') || h.startsWith('structworker_')) return 'worker'
    if (h.startsWith('orca_session_id:bot-')) return 'bot'
    return h ? 'agent' : '?'
  }
  const rows = messages.map((m) => {
    const p = m.payload ?? {}
    const dispatch = p.dispatchId ?? dispatchOf(m.to)
    const target = workerOf(m.from) ?? workerOf(m.to) ?? (dispatch ? byDispatchWorker.get(dispatch) : undefined)
    const type = m.type ?? 'message'
    return {
      key: m.id,
      product:
        (dispatch && byDispatch.get(dispatch)) ||
        (p.taskId && byTask.get(p.taskId)) ||
        (target && products.get(repoIdOf(target.workspace))) ||
        OTHER,
      from: label(m.from),
      to: label(m.to),
      type,
      subject: firstLine(m.subject, 120),
      line: firstLine(m.body, 120),
      waiting: ASKS.has(type) && !m.handled,
      at: Date.parse(m.createdAt ?? '') || 0,
      worktreeId: target?.workspace ?? null,
      address: target?.terminal ?? null
    }
  })
  return groupBy(rows, (r) => r.product).map((g) => ({
    product: g.product,
    items: g.items.map(({ product: _p, ...row }) => row)
  }))
}

/** A full inbox row in the concise shape the rest reads; only the body's first line is ever kept downstream. */
export function fromFullInbox(m: RawFullMessage): RawMessage {
  let payload: RawMessage['payload'] = null
  try {
    const p = typeof m.payload === 'string' ? JSON.parse(m.payload) : m.payload
    if (p && typeof p === 'object') payload = { taskId: p.taskId, dispatchId: p.dispatchId }
  } catch {
    // An unreadable payload only loses the product a message is grouped under.
  }
  return { id: m.id, type: m.type, from: m.from_handle, to: m.to_handle, subject: m.subject, handled: !!m.read, body: m.body, payload, createdAt: m.created_at }
}

/** How long a message stays in a collapsed Flows group. */
export const FLOW_RECENT_MS = 15 * 60_000
const ACTIVE_TASK = new Set(['in progress', 'in_progress', 'dispatched', 'blocked', 'running'])

/** What a collapsed group still shows: rows that are running, waiting on you or failing, and cleared failures. */
export const running = {
  agent: (a: Pick<AgentRow, 'state' | 'failedAt'>) => a.state !== 'idle' || !!a.failedAt,
  task: (t: Pick<TaskRow, 'status'>) => ACTIVE_TASK.has(t.status.toLowerCase()),
  pr: (p: Pick<PrRow, 'checks' | 'review'>) => p.checks === 'pending' || p.checks === 'fail' || p.review === 'changes',
  run: (r: ShipRow['latestRun']) => r?.result === 'fail' || r?.result === 'running',
  site: (r: { state: string }) => r.state !== 'up',
  flow: (f: Pick<FlowRow, 'waiting' | 'at'>, now: number) => f.waiting || (f.at > 0 && now - f.at < FLOW_RECENT_MS),
  worker: (w: { state: string; failedAt?: number }) => w.state === 'waiting' || w.state === 'errored' || !!w.failedAt,
  // buildOverview says 'Nothing open' when a bot has nothing in progress and nothing waiting on you.
  doing: (b: { doing: string }) => !!b.doing && b.doing !== 'Nothing open'
}

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR'])

const failedCheck = (c: RawCheck) => FAILED.has((c.conclusion ?? c.state ?? '').toUpperCase())

export function checksState(rollup: RawCheck[] | null | undefined): Checks {
  if (!rollup?.length) return 'none'
  let pending = false
  for (const c of rollup) {
    if (failedCheck(c)) return 'fail'
    const done = c.status ? c.status.toUpperCase() === 'COMPLETED' : !['PENDING', 'EXPECTED'].includes((c.state ?? '').toUpperCase())
    if (!done) pending = true
  }
  return pending ? 'pending' : 'pass'
}

export function reviewState(decision: string | null | undefined): Review {
  switch ((decision ?? '').toUpperCase()) {
    case 'APPROVED':
      return 'approved'
    case 'CHANGES_REQUESTED':
      return 'changes'
    case 'REVIEW_REQUIRED':
      return 'required'
    default:
      return 'none'
  }
}

export function buildShipRow(
  product: string,
  repo: string,
  prs: RawPr[] | null,
  runs: RawWorkflowRun[] | null,
  error: string | null
): ShipRow {
  const failure = (r: RawWorkflowRun) => {
    const id = runFailure(repo, r)
    return id ? { failure: id } : {}
  }
  const failures = (p: RawPr) => {
    const ids = checkFailures(repo, p)
    return ids.length && ids.every((id) => id) ? { failures: known(ids) } : {}
  }
  // A skipped or cancelled run says nothing about the code: the last real one does.
  const run = runs?.find((r) => r.status !== 'completed' || !['skipped', 'cancelled'].includes(r.conclusion ?? ''))
  return {
    product,
    repo,
    error,
    ...(runs?.length && !run ? { noneRan: runs.length } : {}),
    prs: (prs ?? []).map((p) => ({
      number: p.number,
      title: p.title,
      url: p.url,
      draft: !!p.isDraft,
      checks: checksState(p.statusCheckRollup),
      review: reviewState(p.reviewDecision),
      ...failures(p)
    })),
    latestRun: run
      ? {
          name: run.workflowName || run.name || 'Workflow',
          result: run.status !== 'completed' ? 'running' : run.conclusion === 'success' ? 'pass' : 'fail',
          url: run.url ?? '',
          at: run.createdAt ? Date.parse(run.createdAt) : 0,
          ...failure(run)
        }
      : null
  }
}

// ---- Stuck-agent alarm ----
/** `quiet`: a failure a newer run or the owner has cleared, never announced; its key only stays remembered if it was. */
export type Alarm = { key: string; text: string; quiet?: boolean }

/** Every agent that is stuck right now; `key` names the event so it is announced once. */
export function stuckAlarms(office: Group<AgentRow>[], now: number, thresholdMinutes: number): Alarm[] {
  const limit = thresholdMinutes * 60_000
  const out: Alarm[] = []
  for (const g of office) {
    for (const a of g.items) {
      const long = a.since > 0 && now - a.since >= limit
      const label = `${a.title} (${g.product})`
      // A cleared failure keeps its key: not announced, now or again, nor as idle.
      if (a.state === 'errored' || a.failedAt || a.cleared) out.push({ key: `${a.key}:errored:${a.since}`, text: `${label} errored`, ...(a.failedAt || a.cleared ? { quiet: true } : {}) })
      else if (a.state === 'waiting' && long) out.push({ key: `${a.key}:waiting:${a.since}`, text: `${label} is waiting on you` })
      else if (a.state === 'idle' && long) out.push({ key: `${a.key}:idle:${a.since}`, text: `${label} is idle` })
    }
  }
  return out
}

/** Alarms not announced before, and the keys to remember (only current ones, so storage stays small). */
export function freshAlarms(current: Alarm[], seen: readonly string[]): { fresh: Alarm[]; remember: string[] } {
  const known = new Set(seen)
  return { fresh: current.filter((a) => !a.quiet && !known.has(a.key)), remember: current.filter((a) => !a.quiet || known.has(a.key)).map((a) => a.key) }
}

export function alarmNotice(fresh: Alarm[]): { title: string; body: string } | null {
  if (!fresh.length) return null
  if (fresh.length === 1) return { title: 'Agent needs a look', body: fresh[0].text }
  const shown = fresh.slice(0, 4).map((a) => a.text)
  if (fresh.length > 4) shown.push(`and ${fresh.length - 4} more`)
  return { title: `${fresh.length} agents need a look`, body: shown.join('\n') }
}

// ---- helpers ----
function groupBy<T>(rows: T[], key: (row: T) => string): Group<T>[] {
  const map = new Map<string, T[]>()
  for (const r of rows) {
    const k = key(r)
    map.set(k, [...(map.get(k) ?? []), r])
  }
  return [...map].map(([product, items]) => ({ product, items })).sort((a, b) => a.product.localeCompare(b.product))
}

function mostCommon(values: string[]): string | null {
  const counts = new Map<string, number>()
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1)
  let best: string | null = null
  for (const [v, n] of counts) if (best === null || n > (counts.get(best) ?? 0)) best = v
  return best
}
