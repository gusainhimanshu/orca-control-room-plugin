// Pure data -> view model, with invented data.
import { assert, test } from 'orca/testing'
import {
  lastActivity,
  alarmNotice,
  asCleared,
  chatFailures,
  dropOld,
  shipFailures,
  UNDO_MS,
  undoable,
  withCleared,
  asRunLog,
  buildFlows,
  buildOffice,
  buildQueue,
  buildShipRow,
  checksState,
  FLOW_RECENT_MS,
  freshAlarms,
  fromFullInbox,
  githubRepos,
  productNames,
  resolveRefusal,
  emptyRunLog,
  seeEvent,
  seeReading,
  reviewState,
  running,
  stuckAlarms,
  type RawAgent,
  type RawWorktree,
  type RunLog
} from './model'

const repos = [
  { id: 'r1', displayName: 'Alpha', gitRemoteIdentity: { canonicalKey: 'github.com/acme/alpha' } },
  { id: 'r2', displayName: 'Beta', gitRemoteIdentity: { canonicalKey: 'gitlab.com/acme/beta' } },
  { id: 'r3', displayName: 'Gamma', gitRemoteIdentity: null }
]
const products = productNames(repos)

const worktrees: RawWorktree[] = [
  {
    worktreeId: 'r1::/w/alpha',
    repoId: 'r1',
    displayName: 'main',
    agents: [
      { paneKey: 'p1', address: 'term_1', state: 'working', agentType: 'claude', stateStartedAt: 1000, conversationName: 'Fix login' },
      { paneKey: 'p2', address: 'term_2', state: 'blocked', agentType: 'codex', stateStartedAt: 500, toolName: 'Bash' },
      { paneKey: 'p3', state: 'done', stateStartedAt: 1 } // no address: remembered only
    ]
  },
  {
    worktreeId: 'r2::/w/beta',
    repoId: 'r2',
    displayName: 'feature',
    agents: [
      { paneKey: 'p4', address: 'orca_session_id:s4', state: 'done', stateStartedAt: 200, taskTitle: 'Write docs', mainAgent: { outcome: 'failure' } },
      { paneKey: 'p5', address: 'term_5', state: 'done', stateStartedAt: 300, lastAssistantMessage: 'All done.\nMore text' }
    ]
  },
  { worktreeId: 'x::/w/loose', repoId: 'unknown', repo: 'loose-folder', agents: [{ paneKey: 'p6', address: 'term_6', state: 'waiting', stateStartedAt: 50 }] }
]

test('githubRepos keeps only github.com remotes', () => {
  assert.deepEqual(githubRepos(repos), [{ product: 'Alpha', repo: 'acme/alpha' }])
})

test('office groups addressed agents by product, waiting first', () => {
  const office = buildOffice(worktrees, products)
  assert.deepEqual(
    office.map((g) => [g.product, g.items.map((a) => `${a.key}:${a.state}`)]),
    [
      ['Alpha', ['p2:waiting', 'p1:working']],
      ['Beta', ['p4:errored', 'p5:idle']],
      ['loose-folder', ['p6:waiting']]
    ]
  )
  const alpha = office[0].items
  assert.equal(alpha[0].detail, 'Wants to use Bash')
  assert.equal(alpha[1].title, 'Fix login')
  assert.equal(office[1].items[1].detail, 'All done.')
})

test('queue: bot items first; Runs add gates and untracked tasks; waiting agents need you', () => {
  const office = buildOffice(worktrees, products)
  const q = buildQueue({
    products,
    repoProducts: new Map([['acme/alpha', 'Alpha']]),
    office,
    workers: [
      { taskId: 't1', dispatchId: 'ctx_t1', workspace: 'r1::/w/alpha' },
      { taskId: 't7', dispatchId: 'ctx_old', workspace: 'r2::/w/beta' }
    ],
    // As `orca bot item list --bot <name> --json` prints them (invented).
    items: [
      {
        bot: 'Helper',
        items: [
          {
            uid: 'i1',
            number: 3,
            title: 'Pick a database',
            status: 'needs_you',
            lastActivityAt: 5,
            question: {
              text: 'Which one?\nmore words',
              gist: 'Which database should we use?',
              decisions: [
                { question: 'Which database?', replies: [{ label: 'Postgres', recommended: true }, { label: 'SQLite', recommended: false }] },
                { question: 'Migrate now?', replies: [{ label: 'Yes' }, { label: 'Later' }] }
              ]
            },
            links: [{ kind: 'pr', ref: 'acme/alpha#12', pr: { ref: 'acme/alpha#12' } }]
          },
          // Linked to Beta through a Dispatch whose latest worker ran there.
          { uid: 'i2', title: 'Write docs', status: 'in_progress', links: [{ kind: 'dispatch', ref: 'ctx_first', latest: 'ctx_old' }] },
          // Links nothing: takes the product the bot's other items work in (one Alpha, one Beta: first wins).
          { uid: 'i3', title: 'Plan release', status: 'planned' },
          { uid: 'i4', title: 'Shipped', status: 'done' }
        ]
      },
      { bot: 'Quiet', items: [{ uid: 'i5', title: 'Lonely', status: 'needs_you', updatedAt: 1 }] }
    ],
    runs: [
      {
        run: { id: 'run1', objective: 'Ship alpha' },
        tasks: [
          { id: 't1', status: 'dispatched', title: 'Build it', dispatchId: 'ctx_t1' },
          { id: 't2', status: 'pending', title: 'Review it' },
          { id: 't3', status: 'completed', title: 'Plan it' },
          // Already tracked by bot item i2 (same Dispatch): not repeated.
          { id: 't7', status: 'dispatched', title: 'Docs worker', dispatchId: 'ctx_old' }
        ],
        gates: [
          { id: 'g1', taskId: 't2', question: 'Merge now?', options: ['yes', 'no'], status: 'pending', createdAt: 10 },
          { id: 'g2', taskId: 't1', question: 'Old', status: 'resolved' }
        ]
      },
      { run: { id: 'run2', objective: 'Loose' }, tasks: [{ id: 't9', status: 'ready', title: 'Orphan' }], gates: [] }
    ]
  })
  assert.deepEqual(
    q.needsYou.map((n) => [n.kind, n.from, n.product, n.title, n.question]),
    [
      ['item', 'Quiet', 'Other', 'Lonely', ''],
      ['item', 'Helper', 'Alpha', 'Pick a database', 'Which database should we use?'],
      ['gate', null, 'Alpha', 'Review it', 'Merge now?'],
      ['agent', null, 'loose-folder', 'Agent', 'Waiting for your answer'],
      ['agent', null, 'Alpha', 'codex', 'Wants to use Bash']
    ]
  )
  assert.deepEqual(q.needsYou[1].decisions, [
    { prompt: 'Which database?', options: ['Postgres (recommended)', 'SQLite'] },
    { prompt: 'Migrate now?', options: ['Yes', 'Later'] }
  ])
  assert.deepEqual(q.needsYou[2].decisions, [{ prompt: '', options: ['yes', 'no'] }])
  assert.deepEqual(
    q.open.map((g) => [g.product, g.items.map((t) => `${t.title} (${t.status}, ${t.via})`)]),
    [
      ['Alpha', ['Plan release (planned, Helper)', 'Build it (dispatched, Ship alpha)', 'Review it (pending, Ship alpha)']],
      ['Beta', ['Write docs (in progress, Helper)']],
      ['Other', ['Orphan (ready, Loose)']]
    ]
  )
})

test("a needs-you item gets its bot chat's workspace when Orca shows that chat as an agent", () => {
  const office = buildOffice(
    [{ worktreeId: 'f::/bots', repoId: 'f', agents: [{ paneKey: 'b1', address: 'orca_session_id:bot-chat-1', state: 'waiting' }] }],
    products
  )
  const q = buildQueue({
    products,
    repoProducts: new Map(),
    office,
    workers: [],
    runs: [],
    homes: new Map([['Helper', 'folder:home-h']]),
    items: [
      {
        bot: 'Helper',
        items: [
          { uid: 'i1', status: 'needs_you', chat: { id: 'bot-chat-1', title: 'Planning' } },
          { uid: 'i2', status: 'needs_you', chat: { id: 'bot-chat-gone' } }
        ]
      }
    ]
  })
  const byKey = new Map(q.needsYou.map((n) => [n.key, n]))
  assert.deepEqual([byKey.get('item:i1')?.worktreeId, byKey.get('item:i1')?.address], ['f::/bots', 'orca_session_id:bot-chat-1'])
  assert.deepEqual([byKey.get('item:i2')?.worktreeId, byKey.get('item:i2')?.address], [null, null])
  assert.deepEqual([byKey.get('item:i1')?.chat, byKey.get('item:i2')?.chat], ['Planning', null])
  // The asking bot's home rides along: "Open <bot>" prefers it.
  assert.deepEqual([byKey.get('item:i1')?.home, byKey.get('item:i2')?.home], ['folder:home-h', 'folder:home-h'])
})

test('a gate answer is refused unless allowed, still waiting, and sane text', () => {
  const gate = { key: 'gate:g1', kind: 'gate' as const, product: 'A', title: 'T', from: null, question: 'Q', decisions: [], since: null, worktreeId: null, address: null }
  const item = { ...gate, key: 'item:g2', kind: 'item' as const }
  assert.equal(resolveRefusal([gate], true, 'g1', 'yes'), null)
  assert.match(resolveRefusal([gate], false, 'g1', 'yes') ?? '', /turned off/)
  assert.match(resolveRefusal([gate], true, 'g9', 'yes') ?? '', /no longer waiting/)
  // An item's uid is never treated as a gate.
  assert.match(resolveRefusal([item], true, 'g2', 'yes') ?? '', /no longer waiting/)
  assert.match(resolveRefusal([gate], true, 'g1', '   ') ?? '', /Write an answer/)
  assert.match(resolveRefusal([gate], true, 'g1', 42) ?? '', /Write an answer/)
  assert.match(resolveRefusal([gate], true, 'g1', 'x'.repeat(2_001)) ?? '', /under 2000/)
})

test('checks and review states', () => {
  assert.equal(checksState(null), 'none')
  assert.equal(checksState([{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { state: 'SUCCESS' }]), 'pass')
  assert.equal(checksState([{ status: 'IN_PROGRESS' }, { status: 'COMPLETED', conclusion: 'SUCCESS' }]), 'pending')
  assert.equal(checksState([{ status: 'IN_PROGRESS' }, { status: 'COMPLETED', conclusion: 'FAILURE' }]), 'fail')
  assert.equal(checksState([{ state: 'PENDING' }]), 'pending')
  assert.equal(checksState([{ state: 'ERROR' }]), 'fail')
  assert.equal(reviewState('APPROVED'), 'approved')
  assert.equal(reviewState('CHANGES_REQUESTED'), 'changes')
  assert.equal(reviewState('REVIEW_REQUIRED'), 'required')
  assert.equal(reviewState(''), 'none')
})

test('ship row reads PRs and the latest run', () => {
  const row = buildShipRow(
    'Alpha',
    'acme/alpha',
    [{ number: 7, title: 'Add thing', url: 'u', isDraft: true, reviewDecision: 'APPROVED', statusCheckRollup: [] }],
    [{ status: 'completed', conclusion: 'failure', workflowName: 'CI', url: 'r', createdAt: '2026-01-01T00:00:00Z' }],
    null
  )
  assert.deepEqual(row.prs, [{ number: 7, title: 'Add thing', url: 'u', draft: true, checks: 'none', review: 'approved' }])
  assert.deepEqual(row.latestRun, { name: 'CI', result: 'fail', url: 'r', at: Date.parse('2026-01-01T00:00:00Z') })
  assert.equal(buildShipRow('A', 'a/b', null, [{ status: 'in_progress' }], null).latestRun?.result, 'running')
  assert.equal(buildShipRow('A', 'a/b', null, null, 'gh failed').error, 'gh failed')
})

test('stuck alarms fire once per event', () => {
  const office = buildOffice(worktrees, products)
  const min = 60_000
  // now - 500 >= 1 minute for every agent here; the working one never alarms.
  const all = stuckAlarms(office, 500 + min, 1)
  assert.deepEqual(all.map((a) => a.key).sort(), ['p2:waiting:500', 'p4:errored:200', 'p5:idle:300', 'p6:waiting:50'])
  // Below threshold only the errored agent alarms.
  assert.deepEqual(stuckAlarms(office, 600, 15).map((a) => a.key), ['p4:errored:200'])

  const first = freshAlarms(all, [])
  assert.equal(first.fresh.length, 4)
  const second = freshAlarms(all, first.remember)
  assert.equal(second.fresh.length, 0)
  // An agent that moved on drops out of memory; a new state is a new event.
  const later = freshAlarms([{ key: 'p2:waiting:900', text: 'x' }], second.remember)
  assert.deepEqual(later.fresh.map((a) => a.key), ['p2:waiting:900'])
  assert.deepEqual(later.remember, ['p2:waiting:900'])
})

test('alarm notice summarises many', () => {
  assert.equal(alarmNotice([]), null)
  assert.deepEqual(alarmNotice([{ key: 'a', text: 'A is idle' }]), { title: 'Agent needs a look', body: 'A is idle' })
  const many = Array.from({ length: 6 }, (_, i) => ({ key: `${i}`, text: `T${i}` }))
  assert.deepEqual(alarmNotice(many), { title: '6 agents need a look', body: 'T0\nT1\nT2\nT3\nand 2 more' })
})

test('flows: newest first by product, first body line only, open asks wait on you, workers navigate', () => {
  const workers = [
    { taskId: 'task_a', dispatchId: 'ctx_a', workspace: 'r1::/w/alpha', terminal: 'structworker_aaa' },
    { taskId: 'task_b', dispatchId: 'ctx_b', workspace: 'r2::/w/beta' }
  ]
  const long = 'x'.repeat(300)
  const flows = buildFlows(
    [
      { id: 'm1', type: 'question', from: 'structworker_aaa', to: 'run:run_1', subject: 'Which colour?', handled: false, body: 'Red or blue?\nSecret second line', payload: { taskId: 'task_a', dispatchId: 'ctx_a' }, createdAt: '2026-01-02T03:04:05Z' },
      { id: 'm2', type: 'status', from: 'orca_session_id:bot-group-member-1', to: 'dispatch:ctx_b', subject: 'Go ahead', handled: true, body: long },
      { id: 'm3', type: 'escalation', from: 'orca_session_id:abc', to: 'run:run_9', subject: 'Stuck', handled: true, body: 'Done\r\nnow' },
      { id: 'm4', type: 'worker_done', from: 'structworker_aaa', to: 'run:run_1', subject: 'Finished', handled: false, body: '' }
    ],
    workers,
    products,
    new Map([['task_a', 'Paint the door']])
  )
  assert.deepEqual(
    flows.map((g) => [g.product, g.items.map((f) => f.key)]),
    [
      ['Alpha', ['m1', 'm4']],
      ['Beta', ['m2']],
      ['Other', ['m3']]
    ]
  )
  const [m1, m4] = flows[0].items
  assert.deepEqual(m1, {
    key: 'm1',
    from: 'Paint the door',
    to: 'coordinator',
    type: 'question',
    subject: 'Which colour?',
    line: 'Red or blue?',
    waiting: true,
    at: Date.UTC(2026, 0, 2, 3, 4, 5),
    worktreeId: 'r1::/w/alpha',
    address: 'structworker_aaa'
  })
  assert.equal(m4.at, 0) // no send time known
  assert.equal(m4.waiting, false) // only questions and escalations wait on you
  const m2 = flows[1].items[0]
  assert.deepEqual([m2.from, m2.to, m2.worktreeId, m2.address, m2.line.length], ['bot', 'worker', 'r2::/w/beta', null, 120])
  const m3 = flows[2].items[0]
  assert.deepEqual([m3.from, m3.waiting, m3.line, m3.worktreeId], ['agent', false, 'Done', null])
})

test('a full inbox row reads as the concise one, with its send time; a broken payload is dropped', () => {
  const row = { id: 'm1', type: 'question', from_handle: 'structworker_a', to_handle: 'run:run_1', subject: 'Hm?', body: 'b', read: 0, payload: '{"taskId":"t1","dispatchId":"ctx_1","reportPath":"/x"}', created_at: '2026-01-02T03:04:05Z' }
  assert.deepEqual(fromFullInbox(row), {
    id: 'm1',
    type: 'question',
    from: 'structworker_a',
    to: 'run:run_1',
    subject: 'Hm?',
    handled: false,
    body: 'b',
    payload: { taskId: 't1', dispatchId: 'ctx_1' },
    createdAt: '2026-01-02T03:04:05Z'
  })
  assert.deepEqual([fromFullInbox({ ...row, read: 1 }).handled, fromFullInbox({ ...row, payload: '{oops' }).payload], [true, null])
})

test('running: what a collapsed group still shows', () => {
  assert.deepEqual((['working', 'waiting', 'errored', 'idle'] as const).map((state) => running.agent({ state })), [true, true, true, false])
  assert.deepEqual(['in progress', 'dispatched', 'blocked', 'planned', 'pending', 'ready', 'idle'].map((status) => running.task({ status })), [true, true, true, false, false, false, false])
  assert.equal(running.pr({ checks: 'pending', review: 'approved' }), true)
  assert.equal(running.pr({ checks: 'fail', review: 'none' }), true)
  assert.equal(running.pr({ checks: 'pass', review: 'changes' }), true)
  assert.equal(running.pr({ checks: 'pass', review: 'required' }), false)
  const run = { name: 'CI', url: 'u', at: 1 }
  assert.deepEqual([running.run(null), running.run({ ...run, result: 'pass' }), running.run({ ...run, result: 'running' }), running.run({ ...run, result: 'fail' })], [false, false, true, true])
  assert.deepEqual(['up', 'degraded', 'down'].map((state) => running.site({ state })), [false, true, true])
  const now = 10 * FLOW_RECENT_MS
  assert.equal(running.flow({ waiting: true, at: 0 }, now), true)
  assert.equal(running.flow({ waiting: false, at: now - FLOW_RECENT_MS + 1 }, now), true)
  assert.equal(running.flow({ waiting: false, at: now - FLOW_RECENT_MS }, now), false)
  assert.equal(running.flow({ waiting: false, at: 0 }, now), false)
  assert.deepEqual(['working', 'waiting', 'errored', 'idle', 'done'].map((state) => running.worker({ state })), [false, true, true, false, false])
  assert.deepEqual(['Build login', 'Nothing open', ''].map((doing) => running.doing({ doing })), [true, false, false])
})

test('lastActivity: the newest workspace activity per product', () => {
  const products = new Map([['r1', 'Alpha']])
  assert.deepEqual(
    lastActivity([{ worktreeId: 'a', repoId: 'r1', lastActivityAt: 5 }, { worktreeId: 'b', repoId: 'r1', lastActivityAt: 9 }, { worktreeId: 'c', repo: 'Loose' }], products),
    { Alpha: 9 }
  )
})

// ---- The last real run ----
const MIN = 60_000
const T = 1_000 * MIN // when chat 'old' failed
const chat = (paneKey: string, state: string, at: number, outcome?: string): RawAgent => ({ paneKey, address: `orca_session_id:${paneKey}`, state, stateStartedAt: at, conversationName: paneKey, mainAgent: { state, stateStartedAt: at, outcome } })
const failed = chat('old', 'done', T, 'failure')
const ws = (...agents: RawAgent[]): RawWorktree[] => [{ worktreeId: 'folder:bot', repo: 'Bots', displayName: 'Bot', agents }]
/** Readings in order, as [when, agents]; what the office shows after the last one, under both rules. */
function after(...readings: [number, RawAgent[]][]) {
  const log = readings.reduce<RunLog>((l, [at, agents]) => seeReading(l, ws(...agents), at), emptyRunLog())
  const last = ws(...readings[readings.length - 1][1])
  const row = (l?: RunLog) => {
    const a = buildOffice(last, new Map(), l)[0].items.find((x) => x.key === 'old')!
    return a.failedAt ? `${a.state}, failed ${a.failedAt}` : a.state
  }
  return { last: row(log), every: row(), log }
}
const idleB = chat('b', 'done', T - 10 * MIN, 'success')
const CLEARED = { last: `idle, failed ${T}`, every: 'errored' }
const RED = { last: 'errored', every: 'errored' }
const both = ({ last, every }: { last: string; every: string }) => ({ last, every })

test('a good run that started after the failure clears it; Every failed chat still shows red', () => {
  const r = after([T + 1, [failed, idleB]], [T + MIN, [failed, chat('b', 'working', T + MIN - 1)]], [T + 3 * MIN, [failed, chat('b', 'done', T + 2 * MIN, 'success')]])
  assert.deepEqual(both(r), CLEARED)
})

test('a good run that started and ended between two readings clears it: the chat was seen idle after the failure', () => {
  assert.deepEqual(both(after([T + 1, [failed, idleB]], [T + 9 * MIN, [failed, chat('b', 'done', T + 2 * MIN, 'success')]])), CLEARED)
})

test('a run that started after the failure and runs now clears it, also while it waits on you', () => {
  assert.deepEqual(both(after([T + 1, [failed, idleB]], [T + MIN, [failed, chat('b', 'working', T + MIN - 1)]])), CLEARED)
  assert.deepEqual(both(after([T + 1, [failed]], [T + 5000, [failed, chat('new', 'working', T + 4000)]])), CLEARED)
  assert.deepEqual(both(after([T + 1, [failed, idleB]], [T + MIN, [failed, chat('b', 'working', T + MIN - 1)]], [T + 2 * MIN, [failed, chat('b', 'waiting', T + 2 * MIN - 1)]])), CLEARED)
})

test('a run that started before the failure does not clear it, however late it ends or resumes', () => {
  const old = chat('old', 'working', T - 5 * MIN)
  const before: [number, RawAgent[]][] = [[T - 6 * MIN, [chat('old', 'done', 1, 'success'), idleB]], [T - 4 * MIN, [old, chat('b', 'working', T - 4 * MIN - 1)]]]
  assert.deepEqual(both(after(...before, [T + MIN, [failed, chat('b', 'working', T - 4 * MIN - 1)]])), RED)
  assert.deepEqual(both(after(...before, [T + MIN, [failed, chat('b', 'done', T + 1000, 'success')]])), RED)
  // Waiting on a permission across the failure, then working again: Orca's "working since" is the resume, not the start.
  assert.deepEqual(both(after(...before, [T - MIN, [old, chat('b', 'blocked', T - MIN - 1)]], [T + MIN, [failed, chat('b', 'working', T + MIN - 1)]])), RED)
})

test('a run whose start nobody saw does not clear it', () => {
  assert.deepEqual(both(after([T + 9 * MIN, [failed, chat('b', 'done', T + 5 * MIN, 'success')]])), RED)
  assert.deepEqual(both(after([T + 9 * MIN, [failed, chat('b', 'working', T + 5 * MIN)]])), RED)
  // Seen idle before the failure, then not again until long after: it may have started on either side.
  assert.deepEqual(both(after([T - MIN, [chat('old', 'working', T - 2 * MIN), idleB]], [T + 60 * MIN, [failed, chat('b', 'done', T + 5 * MIN, 'success')]])), RED)
})

test('a later failed or cancelled run does not clear it, and cannot take back a good one', () => {
  for (const outcome of ['failure', 'cancellation', undefined]) {
    assert.deepEqual(both(after([T + 1, [failed, idleB]], [T + MIN, [failed, chat('b', 'done', T + MIN - 1, outcome)]])), RED)
  }
  const good: [number, RawAgent[]][] = [[T + 1, [failed, idleB]], [T + MIN, [failed, chat('b', 'done', T + MIN - 1, 'success')]]]
  assert.deepEqual(both(after(...good, [T + 2 * MIN, [failed, chat('b', 'done', T + 2 * MIN - 1, 'failure')]])), CLEARED)
  // The chat that did the good run was closed.
  assert.deepEqual(both(after(...good, [T + 2 * MIN, [failed]])), CLEARED)
})

test('a run in another workspace never clears it', () => {
  const other = (agents: RawAgent[]): RawWorktree => ({ worktreeId: 'folder:other', repo: 'Bots', agents })
  let log = seeReading(emptyRunLog(), [...ws(failed), other([idleB])], T + 1)
  const now = [...ws(failed), other([chat('b', 'done', T + MIN, 'success')])]
  log = seeReading(log, now, T + 2 * MIN)
  assert.equal(buildOffice(now, new Map(), log)[0].items.find((a) => a.key === 'old')?.state, 'errored')
})

test('runs that did not run (a skipped automation starts no chat): failed then nothing, or good then failed, stays errored; failed then running is working', () => {
  assert.deepEqual(both(after([T + 1, [failed]], [T + 60 * MIN, [failed]])), RED)
  assert.deepEqual(both(after([T - MIN, [chat('old', 'done', T - 2 * MIN, 'success')]], [T + 1, [failed]])), RED)
  assert.deepEqual(both(after([T + 1, [failed]], [T + MIN, [chat('old', 'working', T + MIN - 1)]])), { last: 'working', every: 'working' })
})

test('status events catch a turn that ends and another that starts between readings', () => {
  const ev = (state: 'working' | 'done', at: number, outcome?: 'success') => ({ paneKey: 'b', workspaceId: 'folder:bot', state, receivedAt: at, mainAgent: { state, stateStartedAt: at, outcome } })
  let log = seeReading(emptyRunLog(), ws(chat('old', 'working', T - 5 * MIN), idleB), T - 5 * MIN)
  log = seeReading(log, ws(chat('old', 'working', T - 5 * MIN), chat('b', 'working', T - 4 * MIN)), T - 4 * MIN)
  log = seeEvent(log, ev('done', T + 1000, 'success'))
  assert.equal(buildOffice(ws(failed), new Map(), log)[0].items[0].state, 'errored', 'that run began before the failure')
  log = seeEvent(log, ev('working', T + 1001))
  // A reading that began before those events brings older news of 'b': ignored.
  log = seeReading(log, ws(failed, chat('b', 'working', T - 4 * MIN)), T + 900, T + 1500)
  const now = ws(failed, chat('b', 'working', T + 1001))
  assert.equal(buildOffice(now, new Map(), seeReading(log, now, T + 5000))[0].items.find((a) => a.key === 'old')?.state, 'idle')
})

test('a chat working through its child workers is working, not errored, although its main turn failed', () => {
  const lead: RawAgent = { ...failed, state: 'working' }
  assert.deepEqual(both(after([T + 1, [lead]])), { last: 'working', every: 'working' })
  // It is still the failed run, so it does not clear another chat's failure.
  const r = after([T + 1, [failed, idleB]], [T + MIN, [failed, { ...chat('b', 'done', T + MIN - 1, 'failure'), state: 'working' }]])
  assert.deepEqual(both(r), RED)
})

test('a cleared failure alarms under the key it had when red, so it is not announced twice or as idle', () => {
  const r = after([T + 1, [failed, idleB]], [T + MIN, [failed, chat('b', 'working', T + MIN - 1)]])
  const office = buildOffice(ws(failed, chat('b', 'working', T + MIN - 1)), new Map(), r.log)
  assert.deepEqual(stuckAlarms(office, T + 60 * MIN, 15).map((a) => a.key), [`old:errored:${T}`])
})

test('CI: skipped and cancelled runs are passed over to the last real one', () => {
  const run = (conclusion: string | undefined, status = 'completed') => ({ status, conclusion, workflowName: 'CI', url: conclusion, createdAt: '2026-01-01T00:00:00Z' })
  const latest = (...runs: ReturnType<typeof run>[]) => buildShipRow('A', 'a/b', [], runs, null).latestRun?.result ?? null
  assert.equal(latest(run('skipped'), run('success')), 'pass')
  assert.equal(latest(run('cancelled'), run('success')), 'pass')
  assert.equal(latest(run('skipped'), run('cancelled'), run('failure'), run('success')), 'fail')
  assert.equal(latest(run('failure'), run('skipped'), run('success')), 'fail')
  assert.equal(latest(run(undefined, 'in_progress'), run('failure')), 'running')
  assert.equal(latest(run('skipped')), null)
})

test('a chat missing from a reading was not seen idle: what ran before the failure does not clear it when the chat shows up', () => {
  const ended = chat('b', 'done', T - 20 * MIN, 'success')
  const going = chat('b', 'working', T - 20 * MIN)
  for (const b of [ended, going]) {
    assert.deepEqual(both(after([T + MIN, [failed]], [T + 2 * MIN, [failed, b]])), RED, 'its row first appears after the failure')
    assert.deepEqual(both(after([T + 1, [failed, b]], [T + MIN, []], [T + 2 * MIN, [failed, b]])), RED, 'one empty reading in between')
  }
  // It ended after the failure, but may have started before it.
  assert.deepEqual(both(after([T + MIN, [failed]], [T + 9 * MIN, [failed, chat('b', 'done', T + 8 * MIN, 'success')]])), RED)
  // Its whole workspace was missing: "working since" may be a resume.
  let log = seeReading(emptyRunLog(), [], T + MIN)
  const now = ws(failed, chat('b', 'working', T + MIN + 1000))
  log = seeReading(log, now, T + MIN + 5000)
  assert.equal(buildOffice(now, new Map(), log)[0].items.find((a) => a.key === 'old')?.state, 'errored')
})

test('a start noted while the clock ran fast never clears anything once the clock is right', () => {
  const FAST = 330 * MIN
  const state = (log: RunLog, w: RawWorktree[]) => buildOffice(w, new Map(), log)[0].items.find((a) => a.key === 'old')?.state
  // Readings and Orca's own times all ran fast, then the clock was corrected and 'old' failed at T.
  const early = chat('old', 'done', T - 60 * MIN, 'success')
  let log = seeReading(emptyRunLog(), ws(early, idleB), T - 2 * MIN + FAST)
  const b = chat('b', 'done', T - MIN + FAST, 'success')
  log = seeReading(log, ws(early, b), T - MIN + FAST + 1)
  for (const at of [T + 1000, T + 60 * MIN, T + FAST + 60 * MIN]) {
    log = seeReading(log, ws(failed, b), at)
    assert.equal(state(log, ws(failed, b)), 'errored', `${(at - T) / MIN} minutes after the failure`)
  }
  // Only an event came with a fast clock; the readings around it were right.
  log = seeReading(emptyRunLog(), ws(chat('old', 'working', T - 5 * MIN), idleB), T - MIN)
  log = seeEvent(log, { paneKey: 'b', workspaceId: 'folder:bot', state: 'done', receivedAt: T + FAST, mainAgent: { state: 'done', outcome: 'success', stateStartedAt: T + FAST } })
  log = seeEvent(log, { paneKey: 'b', workspaceId: 'folder:bot', state: 'working', receivedAt: T + FAST + 1, mainAgent: { state: 'working', stateStartedAt: T + FAST + 1 } })
  const now = ws(failed, chat('b', 'working', T + FAST + 1))
  for (const at of [T + 1000, T + FAST + 60 * MIN]) {
    log = seeReading(log, now, at)
    assert.equal(state(log, now), 'errored')
  }
})

test('damaged entries of a saved run log are skipped; the good ones still count', () => {
  const whole = { readAt: T + 1, chats: { b: { running: true, at: T + 1, start: T + 1 } }, good: { 'folder:bot': T + 1 }, workspaces: ['folder:bot'] }
  assert.deepEqual(asRunLog(JSON.parse(JSON.stringify(whole))), whole)
  const damaged = { ...whole, chats: { ...whole.chats, k: null, l: 'x', m: { running: true, at: 'soon', start: 1 }, n: { at: 1, start: 1 } }, good: { ...whole.good, w: null, x: 'later' }, workspaces: ['folder:bot', 7] }
  const log = asRunLog(damaged)
  assert.deepEqual(log, whole)
  assert.equal(seeReading(asRunLog({ readAt: 1, chats: { k: null }, good: {} }), ws(failed), T + 2).readAt, T + 2)
  for (const v of [null, undefined, 'x', [], { readAt: 'now' }, { readAt: 1 }, { readAt: 1, chats: 3, good: null }]) assert.deepEqual(asRunLog(v).chats, {})
})

test('a failure already cleared is never announced; if it turns red later it is', () => {
  const r = after([T + 1, [failed, idleB]], [T + MIN, [failed, chat('b', 'working', T + MIN - 1)]])
  const now = ws(failed, chat('b', 'working', T + MIN - 1))
  const grey = stuckAlarms(buildOffice(now, new Map(), r.log), T + 60 * MIN, 15)
  const red = stuckAlarms(buildOffice(now, new Map()), T + 60 * MIN, 15)
  const key = `old:errored:${T}`
  const first = freshAlarms(grey, [])
  assert.deepEqual(first.fresh, [])
  assert.deepEqual(freshAlarms(red, first.remember).fresh.map((a) => a.key), [key], 'nobody heard of it yet')
  // Announced while red, then cleared, then red again: once is enough.
  const heard = freshAlarms(grey, [key])
  assert.deepEqual([heard.fresh, freshAlarms(red, heard.remember).fresh], [[], []])
})

// ---- Clear failures ----
const bad = (key: string, at: number, updatedAt: number | undefined = at): RawAgent => ({ ...chat(key, 'done', at, 'failure'), updatedAt })
const officeRow = (a: RawAgent, cleared: Record<string, number>, log?: RunLog) => buildOffice(ws(a), new Map(), log, cleared)[0].items[0]
const mark = (ids: (string | undefined)[], at = T) => Object.fromEntries(ids.map((id) => [id!, at]))

test('a cleared chat failure is plainly idle under both rules; a new failure in the same chat is red and announced', () => {
  const id = officeRow(bad('old', T), {}).failure
  const cleared = mark([id])
  for (const log of [undefined, emptyRunLog()]) {
    const row = officeRow(bad('old', T), cleared, log)
    assert.deepEqual([row.state, row.failedAt, row.failure], ['idle', undefined, undefined])
    assert.equal(running.agent(row), false, 'no failure mark keeps it listed on its own')
    // Neither announced as errored, nor as idle later.
    const alarms = freshAlarms(stuckAlarms(buildOffice(ws(bad('old', T)), new Map(), log, cleared), T + 60 * MIN, 15), [])
    assert.deepEqual(alarms.fresh, [])
    const again = buildOffice(ws(bad('old', T + MIN)), new Map(), log, cleared)
    assert.equal(again[0].items[0].state, 'errored')
    assert.deepEqual(freshAlarms(stuckAlarms(again, T + MIN, 15), alarms.remember).fresh.map((a) => a.key), [`old:errored:${T + MIN}`])
  }
  // Orca can keep the "since" of the last failure when it missed the turn's start: its last update still differs.
  assert.equal(officeRow(bad('old', T, T + MIN), cleared).state, 'errored')
})

test('a grey "last run failed" row clears too, and a failure that cannot be told apart is never clearable', () => {
  const agents = [bad('old', T), chat('b', 'working', T + MIN - 1)]
  const log = seeReading(seeReading(emptyRunLog(), ws(bad('old', T), idleB), T + 1), ws(...agents), T + MIN)
  const grey = buildOffice(ws(...agents), new Map(), log)[0].items.find((a) => a.key === 'old')!
  assert.ok(grey.failedAt && grey.failure)
  assert.equal(buildOffice(ws(...agents), new Map(), log, mark([grey.failure]))[0].items.find((a) => a.key === 'old')!.failedAt, undefined)
  assert.equal(officeRow(failed, {}).failure, undefined, 'no last update')
  assert.equal(officeRow({ ...bad('old', 0), updatedAt: T }, {}).failure, undefined, 'no time')
})

const ciRun = (databaseId: number | undefined, attempt: number | undefined, conclusion: string | undefined = 'failure', status = 'completed') => ({ databaseId, attempt, status, conclusion, workflowName: 'CI' })
const check = (job: number, conclusion = 'FAILURE', completedAt = '2026-01-01T00:00:00Z') => ({ name: 'build', workflowName: 'CI', status: 'COMPLETED', conclusion, detailsUrl: `https://ci.example.com/job/${job}`, completedAt })
const pull = (...statusCheckRollup: object[]) => [{ number: 7, title: 'Add', url: 'u', statusCheckRollup }]

test('a cleared CI run is not failed; a re-run of it that fails again, or a newer failed run, is', () => {
  const row = (...runs: ReturnType<typeof ciRun>[]) => buildShipRow('A', 'a/b', [], runs, null)
  const cleared = mark([row(ciRun(1, 1)).latestRun?.failure])
  const result = (...runs: ReturnType<typeof ciRun>[]) => withCleared(row(...runs), cleared).latestRun?.result
  assert.equal(result(ciRun(1, 1)), 'cleared')
  assert.equal(running.run(withCleared(row(ciRun(1, 1)), cleared).latestRun), false)
  assert.equal(result(ciRun(1, 2)), 'fail')
  assert.equal(result(ciRun(2, 1), ciRun(1, 1)), 'fail')
  assert.equal(result(ciRun(1, 2, undefined, 'in_progress')), 'running')
  assert.equal(result(ciRun(1, 2, 'success')), 'pass')
  assert.equal(row(ciRun(1, undefined)).latestRun?.failure, undefined)
  assert.equal(row(ciRun(undefined, 1)).latestRun?.failure, undefined)
})

test('cleared pull request checks: any other failed check, or the same one failing again, is red', () => {
  const row = (...checks: object[]) => buildShipRow('A', 'a/b', pull(...checks), [], null)
  const cleared = mark(row(check(1)).prs[0].failures!)
  const state = (...checks: object[]) => withCleared(row(...checks), cleared).prs[0].checks
  assert.equal(state(check(1), check(5, 'SUCCESS')), 'cleared')
  assert.equal(state(check(2)), 'fail')
  assert.equal(state(check(1), check(2)), 'fail')
  assert.equal(state(check(1, 'FAILURE', '2026-01-02T00:00:00Z')), 'fail')
  // GitHub prints year 1 for "no time": that check cannot be told apart, so its pull request is not clearable.
  assert.equal(row(check(1), check(2, 'FAILURE', '0001-01-01T00:00:00Z')).prs[0].failures, undefined)
  // A commit status has a context and a start instead.
  assert.equal(row({ context: 'lint', state: 'FAILURE', startedAt: '2026-01-01T00:00:00Z' }).prs[0].failures?.length, 1)
  assert.equal(row({ context: 'lint', state: 'FAILURE' }).prs[0].failures, undefined)
})

test('stored entries go once their failure is gone, or a week after nobody could look; damaged ones are skipped', () => {
  const DAY = 86_400_000
  const old = officeRow(bad('old', T), {}).failure!
  const chats = (agents: RawAgent[], now: number, c = mark([old])) => Object.keys(dropOld(c, 'chat', chatFailures(ws(...agents)), now))
  assert.deepEqual(chats([bad('old', T)], T + 90 * DAY), [old], 'still failed: still cleared, however old')
  assert.deepEqual(chats([chat('old', 'working', T + 1)], T + 1), [])
  assert.deepEqual(chats([bad('old', T + 1)], T + 1), [])
  assert.deepEqual(chats([], T + 6 * DAY), [old], 'missing from a reading says nothing')
  assert.deepEqual(chats([], T + 8 * DAY), [])
  const run = buildShipRow('A', 'a/b', [], [ciRun(1, 1)], null).latestRun!.failure!
  const c = mark([old, run])
  // A newer run may be cancelled, which makes the old one the last real run again.
  assert.deepEqual(Object.keys(dropOld(c, 'ci', shipFailures('a/b', [], [ciRun(2, 1, undefined, 'in_progress'), ciRun(1, 1)]), T)), [old, run])
  assert.deepEqual(Object.keys(dropOld(c, 'ci', shipFailures('a/b', [], [ciRun(2, 1, 'success')]), T)), [old])
  assert.deepEqual(Object.keys(dropOld(c, 'ci', shipFailures('c/d', [], []), T)), [old, run], 'another repo')
  assert.deepEqual(asCleared({ [old]: T, [run]: 'x', 'chat|b|1|1': null, nonsense: T, 'ci|a/b|run|2|1': -1 }), { [old]: T })
  for (const v of [null, 'x', 3, [T]]) assert.deepEqual(asCleared(v), {})
})

test('undo offers the last clearing only, for a while', () => {
  const c = { 'chat|a|1|1': T, 'chat|b|1|1': T + 5, 'ci|a/b|run|1|1': T + 5 }
  assert.deepEqual(undoable(c, T + 6), ['chat|b|1|1', 'ci|a/b|run|1|1'])
  assert.deepEqual(undoable(c, T + 5 + UNDO_MS), [])
  assert.deepEqual(undoable({}, T), [])
})
