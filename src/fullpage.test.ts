// "Open full page" opens the Dashboard as a tab of the workspace you are in: it puts one .crdeck file in that
// workspace (git ignores *.crdeck for the owner) and asks Orca to open it there. No hint, no workspace switch.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { clearText, headerHtml, showClear, showRule, start, STYLE, wireClear, wireFull, wireRule } from './dashboard'
import { openDashboard } from './fullpage'
import { shownFailures } from './deck'
import type { RawAgent } from './model'
import { emptySnapshot, type Snapshot } from './protocol'
import activate, { deactivate, run } from './worker'

const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'))

test('the + menu and the command palette still offer "Control Room dashboard", a .crdeck our editor opens', () => {
  const entry = manifest.contributes.newFiles?.find((f: { title: string }) => f.title === 'Control Room dashboard')
  assert.ok(entry, 'a newFiles entry titled "Control Room dashboard"')
  assert.equal(entry.extension, '.crdeck')
  assert.ok(manifest.contributes.customEditors.some((e: { id: string; extensions: string[] }) => e.id === 'dashboard' && e.extensions.includes('.crdeck')))
})

test('the old "Control Room: Open dashboard" command, which switched the window to the plugin folder workspace, is gone', () => {
  assert.ok(!manifest.contributes.commands?.some((c: { id: string }) => c.id === 'dashboard.open'))
})

// A stand-in for orca.host.call: one local workspace at `dir`, focused unless `focused` says otherwise.
function fakeHost(dir: string, opts: { focused?: string | null; hostId?: string | null } = {}) {
  const opened: { workspaceId: string; path: string }[] = []
  const call = async (method: string, params?: unknown): Promise<unknown> => {
    if (method === 'workspace.readContext') return opts.focused === null ? null : { workspaceId: opts.focused ?? 'ws1', branch: 'b', displayName: 'w', terminals: [] }
    if (method === 'workspace.list') return { workspaces: [{ id: 'ws1', kind: 'worktree', name: 'w', path: dir, branch: 'b', hostId: opts.hostId === undefined ? 'local' : opts.hostId }], truncated: false }
    if (method === 'editor.open') return opened.push(params as { workspaceId: string; path: string }), { opened: true }
    throw new Error(`unexpected ${method}`)
  }
  return { call, opened }
}

const workspace = () => mkdtempSync(join(tmpdir(), 'cr-ws-'))
const filesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? filesUnder(join(dir, n)).map((f) => `${n}/${f}`) : [n]))

test('one click puts a single *.crdeck file inside the focused workspace and opens it there as a tab', async () => {
  const dir = workspace()
  const host = fakeHost(dir)
  assert.deepEqual(await openDashboard(host.call), { ok: true })
  const files = filesUnder(dir)
  assert.equal(files.length, 1, 'nothing else is written into the workspace')
  assert.match(files[0], /^[^/]+\/[^/]+\.crdeck$|^[^/]+\.crdeck$/)
  assert.deepEqual(host.opened, [{ workspaceId: 'ws1', path: files[0] }], 'opened by a relative path inside that workspace')
  assert.ok(!/^\/|^[a-z]:|\.\./i.test(host.opened[0].path))
})

test('a second click reuses the file: same path, no second file, content untouched', async () => {
  const dir = workspace()
  const host = fakeHost(dir)
  await openDashboard(host.call)
  const [file] = filesUnder(dir)
  writeFileSync(join(dir, file), 'kept')
  assert.deepEqual(await openDashboard(host.call), { ok: true })
  assert.deepEqual(filesUnder(dir), [file])
  assert.equal(readFileSync(join(dir, file), 'utf8'), 'kept')
  assert.deepEqual(host.opened.map((o) => o.path), [file, file])
})

test('a workspace it cannot write to: a short message, nothing opened, no throw', async () => {
  const blocker = join(workspace(), 'not-a-folder')
  writeFileSync(blocker, '')
  const host = fakeHost(blocker)
  const r = await openDashboard(host.call)
  assert.equal(r.ok, false)
  assert.match(r.error ?? '', /^Could not open the full page in this workspace/)
  assert.deepEqual(host.opened, [])
})

test('no focused workspace, or one on another host: the same short message, nothing written', async () => {
  const dir = workspace()
  for (const host of [fakeHost(dir, { focused: null }), fakeHost(dir, { hostId: 'ssh:box' }), fakeHost(dir, { focused: 'gone' })]) {
    const r = await openDashboard(host.call)
    assert.equal(r.ok, false)
    assert.match(r.error ?? '', /^Could not open the full page/)
    assert.deepEqual(host.opened, [])
  }
  assert.deepEqual(filesUnder(dir), [])
})

test('a workspace folder that is gone is refused, never recreated', async () => {
  const gone = join(workspace(), 'deleted')
  const host = fakeHost(gone)
  const r = await openDashboard(host.call)
  assert.equal(r.ok, false)
  assert.match(r.error ?? '', /^Could not open the full page/)
  assert.deepEqual(host.opened, [])
  assert.equal(existsSync(gone), false)
})

// A cloned repository can commit .control-room as a link to a folder outside the checkout ('junction' needs no admin on Windows).
test('a .control-room that links out of the workspace is refused: nothing written through it', async () => {
  const dir = workspace()
  const outside = workspace()
  symlinkSync(outside, join(dir, '.control-room'), 'junction')
  const host = fakeHost(dir)
  const r = await openDashboard(host.call)
  assert.equal(r.ok, false)
  assert.match(r.error ?? '', /^Could not open the full page/)
  assert.deepEqual(host.opened, [])
  assert.deepEqual(readdirSync(outside), [])
})

test('a dashboard.crdeck that is a dangling link is never written through', async () => {
  const dir = workspace()
  const outside = join(workspace(), 'target.crdeck')
  mkdirSync(join(dir, '.control-room'))
  try {
    symlinkSync(outside, join(dir, '.control-room', 'dashboard.crdeck'), 'file')
  } catch {
    return // shortcut: Windows without Developer Mode cannot make file links; Linux CI runs this case.
  }
  const r = await openDashboard(fakeHost(dir).call)
  assert.equal(r.ok, false)
  assert.equal(existsSync(outside), false)
})

test('the hint is gone: "Open full page" is a plain button, no disclosure and no + menu directions', () => {
  const html = headerHtml(true)
  assert.match(html, /<button[^>]*id="full"/)
  assert.ok(!/full-hint|aria-expanded|aria-controls|Control Room dashboard/.test(html))
  assert.ok(!/full-hint/.test(STYLE))
})

test('the full-page editor has no "Open full page"', () => {
  assert.ok(!/id="full"/.test(headerHtml(false)))
})

test('the could-not-open line is a live region always in the page, outside the sticky header row', () => {
  const html = headerHtml(true)
  const msg = html.match(/<p[^>]*id="full-msg"[^>]*>/)
  assert.ok(msg, 'a full-msg element')
  assert.match(msg[0], /role="status"/)
  assert.match(html, /<\/header><p[^>]*id="full-msg"/, 'below the header, so an empty line takes no room in its row')
  assert.ok(!/\bhidden\b/.test(msg[0]), 'never hidden: a region that appears with its text is often not read out')
})

// A stand-in for the two elements wireFull touches; `said` lists each text the live region took.
function fakeHeader() {
  const said: string[] = []
  let text = ''
  const msg = { get textContent() { return text }, set textContent(v: string) { text = v; said.push(v) } }
  const full: { click?: () => void; addEventListener(t: string, f: () => void): void } = { addEventListener(t, f) { if (t === 'click') this.click = f } }
  const els: Record<string, unknown> = { full, 'full-msg': msg }
  return { doc: { getElementById: (id: string) => els[id] ?? null } as unknown as Document, press: () => full.click?.(), said, text: () => text }
}

const settle = () => new Promise((r) => setTimeout(r, 300))
const REFUSAL = { ok: false, error: 'Could not open the full page in this workspace.' }

test('a refusal is cleared, then said, in separate turns, so a reader announces it; the same refusal again is said again', async () => {
  const h = fakeHeader()
  const answers = [REFUSAL, REFUSAL, { ok: true }]
  let asked = 0
  wireFull(h.doc, async () => answers[asked++])
  h.press()
  assert.equal(h.text(), '', 'cleared at once on the press')
  await settle()
  assert.equal(asked, 1)
  assert.equal(h.text(), REFUSAL.error)
  h.press()
  assert.equal(h.text(), '', 'cleared again, so the same words count as new')
  await settle()
  assert.equal(h.text(), REFUSAL.error)
  assert.deepEqual(h.said.filter(Boolean), [REFUSAL.error, REFUSAL.error])
  h.press()
  await settle()
  assert.equal(h.text(), '', 'a success leaves the line empty')
})

test('a refusal still waiting to be said is dropped when a press within 150 ms succeeds', async () => {
  const h = fakeHeader()
  const answers = [REFUSAL, { ok: true }]
  let asked = 0
  wireFull(h.doc, async () => answers[asked++])
  h.press()
  await new Promise((r) => setTimeout(r, 0))
  h.press()
  await settle()
  assert.equal(asked, 2)
  assert.equal(h.text(), '', 'no stale refusal after the success')
})

// ---- The status button: "Last real run" or "Every failed chat" ----
test('the status choice is two real buttons that say which is pressed, in the sidebar and on the full page', () => {
  for (const panel of [true, false]) {
    const html = headerHtml(panel)
    // A native, focusable <button>: Tab reaches it, Enter and Space press it, a reader says "pressed".
    assert.match(html, /role="group" aria-label="Status from"/)
    assert.match(html, /<button class="btn" id="rule-last" aria-pressed="true"[^>]*>Last real run<\/button>/)
    assert.match(html, /<button class="btn" id="rule-every" aria-pressed="false"[^>]*>Every failed chat<\/button>/)
    assert.ok(!/id="rule-[^>]*(tabindex|disabled)/.test(html))
    assert.match(html, /id="full-msg" role="status"/)
  }
})

test('pressing a status button asks the worker; the pressed state follows its snapshot, and a refusal is said', async () => {
  const el = () => ({ attrs: {} as Record<string, string>, press: () => {}, textContent: '', setAttribute(k: string, v: string) { this.attrs[k] = v }, addEventListener(_t: string, f: () => void) { this.press = f } })
  const els: Record<string, ReturnType<typeof el>> = { 'rule-last': el(), 'rule-every': el(), 'full-msg': el() }
  const doc = { getElementById: (id: string) => els[id] ?? null } as unknown as Document
  const asked: string[] = []
  let ok = true
  wireRule(doc, async (rule) => (asked.push(rule), { ok }))
  els['rule-every'].press()
  showRule(doc, 'every')
  assert.deepEqual([asked, els['rule-last'].attrs['aria-pressed'], els['rule-every'].attrs['aria-pressed']], [['every'], 'false', 'true'])
  ok = false
  els['rule-last'].press()
  await settle()
  assert.match(els['full-msg'].textContent, /not saved/)
  assert.equal(els['rule-every'].attrs['aria-pressed'], 'true')
})

test('the choice survives a restart: saved, then read back by a fresh start of the worker', async () => {
  const disk = new Map<string, string>()
  // Settings never answer, so no reading round starts and no real command runs.
  const boot = () => {
    const on: Record<string, (input?: unknown) => Promise<unknown>> = {}
    const posted: { statusRule: string }[] = []
    activate({
      settings: { get: () => new Promise(() => undefined), onDidChange: () => undefined },
      storage: { get: async (k: string) => (disk.has(k) ? JSON.parse(disk.get(k)!) : undefined), set: async (k: string, v: unknown) => void disk.set(k, JSON.stringify(v)) },
      events: { on: () => undefined },
      panels: { handle: (name: string, fn: (input?: unknown) => Promise<unknown>) => (on[name] = fn), post: (_n: string, s: { statusRule: string }) => posted.push(s) },
      host: { call: async () => null },
      log: () => undefined
    } as unknown as Parameters<typeof activate>[0])
    return { on, posted, rule: async () => ((await on['snapshot.get']()) as { statusRule: string }).statusRule }
  }
  try {
    const first = boot()
    assert.equal(await first.rule(), 'last')
    assert.deepEqual(await first.on['status.rule']({ rule: 'nonsense' }), { ok: false })
    assert.deepEqual(await first.on['status.rule']({ rule: 'every' }), { ok: true })
    assert.equal(first.posted.at(-1)?.statusRule, 'every', 'every open panel hears it')
    deactivate()
    assert.equal(await boot().rule(), 'every')
  } finally {
    deactivate()
  }
})

test('the worker clears a failure from what its events and readings saw, keeps that across a restart, and reads past 29 skipped CI runs', async () => {
  const disk = new Map<string, string>()
  const failedAt = Date.now() - 60_000
  const chat = (paneKey: string, state: string, at: number, outcome?: string): RawAgent => ({ paneKey, address: `orca_session_id:${paneKey}`, state, stateStartedAt: at, mainAgent: { state, stateStartedAt: at, outcome } })
  const old = chat('old', 'done', failedAt, 'failure')
  // 'b' has been going since before the failure.
  let agents = [old, chat('b', 'working', failedAt - 60_000)]
  const answers: Record<string, () => unknown> = {
    'repo list': () => ({ repos: [{ id: 'r1', displayName: 'Bots', gitRemoteIdentity: { canonicalKey: 'github.com/acme/bots' } }] }),
    'worktree ps': () => ({ worktrees: [{ worktreeId: 'r1::/w', repoId: 'r1', agents }] })
  }
  const ci = [...Array.from({ length: 29 }, () => ({ status: 'completed', conclusion: 'skipped' })), { status: 'completed', conclusion: 'failure' }]
  const io = {
    resolveTool: () => 'stub',
    orcaRead: async (_bin: string, command: string) => answers[command]?.() ?? {},
    ghRead: async (_bin: string, command: string, _repo: string, extra: string[]) => (command === 'run list' ? ci.slice(0, Number(extra[extra.indexOf('--limit') + 1])) : [])
  } as unknown as Parameters<typeof run>[1]
  const boot = () => {
    const heard: Record<string, ((e: unknown) => void)[]> = {}
    let last: Snapshot | undefined
    run({
      settings: { get: async () => ({}), onDidChange: () => undefined },
      storage: { get: async (k: string) => (disk.has(k) ? JSON.parse(disk.get(k)!) : undefined), set: async (k: string, v: unknown) => void disk.set(k, JSON.stringify(v)) },
      events: { on: (name: string, fn: (e: unknown) => void) => (heard[name] ??= []).push(fn) },
      panels: { handle: () => undefined, post: (_n: string, s: Snapshot) => (last = s) },
      host: { call: async () => null },
      log: () => undefined
    } as unknown as Parameters<typeof run>[0], io)
    return {
      emit: (state: string, at: number, outcome?: string) => heard['agent.status.changed'].forEach((fn) => fn({ paneKey: 'b', workspaceId: 'r1::/w', state, receivedAt: at, mainAgent: { state, stateStartedAt: at, outcome } })),
      until: async (what: string, ok: (s: Snapshot) => boolean) => {
        for (const end = Date.now() + 2000; !(last && ok(last)); await new Promise((r) => setTimeout(r, 5))) assert.ok(Date.now() < end, what)
      }
    }
  }
  const oldIs = (state: string) => (s: Snapshot) => s.office[0]?.items.find((a) => a.key === 'old')?.state === state
  try {
    const first = boot()
    await first.until('errored: that run began before the failure', oldIs('errored'))
    await first.until('the 30th run, a real one, is the CI result', (s) => s.ship[0]?.latestRun?.result === 'fail')
    // Its turn ends and a new one starts, between two readings: only the events tell.
    const at = Date.now()
    agents = [old, chat('b', 'working', at)]
    first.emit('done', at - 1, 'success')
    first.emit('working', at)
    await first.until('cleared by the new run', oldIs('idle'))
    deactivate()
    // A fresh start sees only a chat that is working; the saved log knows since when.
    await boot().until('still cleared after a restart', (s) => s.orcaAt > 0 && oldIs('idle')(s))
  } finally {
    deactivate()
  }
})

// ---- Clear failures and Undo ----
test('Clear failures and Undo are real buttons in both views, hidden until there is something to do', () => {
  for (const panel of [true, false]) {
    const html = headerHtml(panel)
    assert.match(html, /<button class="btn" id="clear" hidden title="[^"]*[Dd]eletes nothing[^"]*">/)
    assert.match(html, /<button class="btn" id="undo" hidden/)
    assert.ok(!/id="(clear|undo)"[^>]*tabindex/.test(html))
  }
})

test('the button names what it clears by kind', () => {
  const f = (...kinds: ('chat' | 'ci' | 'pr')[]) => clearText(kinds.map((kind) => ({ kind, ids: [] })))
  assert.equal(f('chat', 'ci'), 'Clear 2 failures: 1 chat, 1 CI')
  assert.equal(f('chat', 'chat', 'ci', 'ci', 'pr', 'pr'), 'Clear 6 failures: 2 chats, 2 CI, 2 PRs')
  assert.equal(f('pr'), 'Clear 1 failure: 1 PR')
})

test('the button sends only what was drawn, says what was really cleared, and focus moves to Undo in its place', async () => {
  const doc = { activeElement: null as unknown, getElementById: (id: string) => els[id] ?? null }
  const el = () => ({ hidden: true, textContent: '', press: () => {}, focus() { doc.activeElement = this }, setAttribute() {}, addEventListener(_t: string, f: () => void) { this.press = f } })
  const els: Record<string, ReturnType<typeof el>> = { clear: el(), undo: el(), 'full-msg': el(), 'rule-last': el() }
  const d = doc as unknown as Document
  const sent: unknown[] = []
  const two = [{ kind: 'chat' as const, ids: ['a'] }, { kind: 'pr' as const, ids: ['b', 'c'] }]
  let answer: { ok: boolean; changed?: string[] } = { ok: true, changed: ['a', 'b', 'c'] }
  wireClear(d, async (ids, undo) => (sent.push([ids, undo]), answer))
  showClear(d, two, [])
  assert.deepEqual([els.clear.hidden, els.clear.textContent, els.undo.hidden], [false, 'Clear 2 failures: 1 chat, 1 PR', true])
  els.clear.focus()
  // 'late' has arrived at the worker, but this page has not drawn it.
  els.clear.press()
  await settle()
  assert.deepEqual(sent, [[['a', 'b', 'c'], false]])
  assert.match(els['full-msg'].textContent, /Cleared 2 failures/)
  showClear(d, [], ['a', 'b', 'c'])
  assert.deepEqual([els.clear.hidden, els.undo.hidden, doc.activeElement === els.undo], [true, false, true])
  els.undo.press()
  await settle()
  assert.deepEqual(sent[1], [['a', 'b', 'c'], true])
  showClear(d, two, [])
  assert.ok(doc.activeElement === els.clear)
  const said = async (button: 'clear' | 'undo', a: typeof answer) => {
    answer = a
    els[button].press()
    await settle()
    return els['full-msg'].textContent
  }
  assert.match(await said('clear', { ok: true, changed: [] }), /^None of the 2 failures was cleared/)
  assert.match(await said('clear', { ok: true, changed: ['a'] }), /^Cleared 1 of 2 failures/)
  assert.match(await said('clear', { ok: true, changed: ['a', 'b'] }), /^Cleared 1 of 2 failures/, 'a pull request counts once all its checks are cleared')
  assert.match(await said('clear', { ok: false }), /not saved/)
  assert.match(await said('undo', { ok: true, changed: [] }), /^Nothing was brought back/)
})

test('the worker clears a chat and a CI run it showed, on every panel, across a restart; later failures stay red; undo brings them back', async () => {
  const disk = new Map<string, string>()
  const t0 = Date.now() - 60_000
  const bad = (paneKey: string, at: number): RawAgent => ({ paneKey, address: `orca_session_id:${paneKey}`, state: 'done', stateStartedAt: at, updatedAt: at, mainAgent: { state: 'done', stateStartedAt: at, outcome: 'failure' } })
  let agents = [bad('a', t0)]
  let attempt = 1
  const answers: Record<string, () => unknown> = {
    'repo list': () => ({ repos: [{ id: 'r1', displayName: 'Bots', gitRemoteIdentity: { canonicalKey: 'github.com/acme/bots' } }] }),
    'worktree ps': () => ({ worktrees: [{ worktreeId: 'r1::/w', repoId: 'r1', agents }] })
  }
  const io = {
    resolveTool: () => 'stub',
    orcaRead: async (_b: string, command: string) => answers[command]?.() ?? {},
    // As gh does: only the fields asked for.
    ghRead: async (_b: string, command: string, _r: string, extra: string[]) => (command === 'run list' ? [Object.fromEntries(Object.entries({ databaseId: 9, attempt, status: 'completed', conclusion: 'failure' }).filter(([k]) => extra.at(-1)!.split(',').includes(k)))] : [])
  } as unknown as Parameters<typeof run>[1]
  const boot = () => {
    const heard: Record<string, ((e?: unknown) => void)[]> = {}
    const on: Record<string, (i: unknown) => Promise<{ ok: boolean }>> = {}
    const notices: string[] = []
    let settings = () => {}
    let last = {} as Snapshot
    run({
      settings: { get: async () => ({}), onDidChange: (f: () => void) => (settings = f) },
      storage: { get: async (k: string) => (disk.has(k) ? JSON.parse(disk.get(k)!) : undefined), set: async (k: string, v: unknown) => void disk.set(k, JSON.stringify(v)) },
      events: { on: (name: string, fn: (e?: unknown) => void) => (heard[name] ??= []).push(fn) },
      panels: { handle: (n: string, f: (i: unknown) => Promise<{ ok: boolean }>) => (on[n] = f), post: (_n: string, s: Snapshot) => (last = s) },
      host: { call: async (m: string, p: { body: string }) => (m === 'notifications.show' && notices.push(p.body), null) },
      log: () => undefined
    } as unknown as Parameters<typeof run>[0], io)
    const chats = () => Object.fromEntries((last.office?.[0]?.items ?? []).map((a) => [a.key, a.state]))
    return {
      last: () => last, notices, chats, ci: () => last.ship?.[0]?.latestRun?.result, readAll: () => settings(), readOrca: () => heard['workspace.created'].forEach((f) => f()),
      clear: (ids: unknown, undo = false) => on['failures.clear']({ ids, undo }),
      until: async (what: string, ok: () => boolean) => { for (const end = Date.now() + 2000; !ok(); await new Promise((r) => setTimeout(r, 5))) assert.ok(Date.now() < end, what) }
    }
  }
  try {
    const w = boot()
    await w.until('both red', () => w.chats().a === 'errored' && w.ci() === 'fail')
    const ids = shownFailures(w.last()).flatMap((f) => f.ids)
    assert.equal(ids.length, 2)
    // A second chat fails after that page was drawn.
    agents = [bad('a', t0), bad('late', t0 + 1)]
    w.readOrca()
    await w.until('late is read', () => w.chats().late === 'errored')
    assert.deepEqual(await w.clear([...ids, 'chat|made-up|1|1', 7]), { ok: true, changed: ids })
    assert.deepEqual(await w.clear(ids), { ok: true, changed: [] }, 'cleared already')
    assert.deepEqual([w.chats(), w.ci(), w.last().undo], [{ a: 'idle', late: 'errored' }, 'cleared', ids])
    assert.deepEqual(await w.clear('nonsense'), { ok: false })
    deactivate()

    const again = boot()
    await again.until('still cleared after a restart', () => again.chats().a === 'idle' && again.ci() === 'cleared')
    assert.equal(again.chats().late, 'errored')
    assert.deepEqual(await again.clear(ids, true), { ok: true, changed: ids })
    assert.deepEqual(await again.clear(ids, true), { ok: true, changed: [] })
    assert.deepEqual([again.chats().a, again.ci(), again.last().undo], ['errored', 'fail', []])
    await again.clear(ids)
    // The same chat fails again and the same run fails its re-run.
    agents = [bad('a', t0 + 2), bad('late', t0 + 1)]
    attempt = 2
    const before = again.notices.length
    again.readAll()
    await again.until('the later failures are red', () => again.chats().a === 'errored' && again.ci() === 'fail')
    await again.until('and announced', () => again.notices.length > before)
    await again.until('the entries that no longer matter are gone from storage', () => disk.get('failures.cleared') === '{}')
  } finally {
    deactivate()
  }
})

test('after a restart, clearing CI before GitHub is read again clears nothing and says so', async () => {
  const on: Record<string, (i: unknown) => Promise<unknown>> = {}
  const saved: string[] = []
  // Settings never answer, so nothing is read.
  run({
    settings: { get: () => new Promise(() => undefined), onDidChange: () => undefined },
    storage: { get: async () => undefined, set: async (k: string) => void saved.push(k) },
    events: { on: () => undefined },
    panels: { handle: (n: string, f: (i: unknown) => Promise<unknown>) => (on[n] = f), post: () => undefined },
    host: { call: async () => null },
    log: () => undefined
  } as unknown as Parameters<typeof run>[0], {} as Parameters<typeof run>[1])
  try {
    assert.deepEqual(await on['failures.clear']({ ids: ['ci|acme/bots|run|9|1'], undo: false }), { ok: true, changed: [] })
  } finally {
    deactivate()
  }
})

/** Enough of a page for `start`: an element per id, each keeping what it was told. */
function fakePage(stored: unknown, snapshot: Snapshot) {
  const page = { activeElement: null as unknown }
  const el = () => {
    const parts: Record<string, unknown> = {}
    const heard: Record<string, () => void> = {}
    return {
      hidden: true, textContent: '', innerHTML: '', dataset: {}, tagName: 'DIV', style: {},
      classList: { toggle() {}, add() {}, remove() {} },
      setAttribute() {}, focus() {}, scrollIntoView() {}, append() {},
      contains: (x: unknown) => !!x && x === page.activeElement,
      querySelector: (s: string) => (parts[s] ??= el()), querySelectorAll: () => [],
      addEventListener: (t: string, f: () => void) => void (heard[t] = f), press: () => heard.click?.()
    }
  }
  const els: Record<string, ReturnType<typeof el>> = {}
  const asked: { ids: string[]; undo: boolean }[] = []
  let post: (s: Snapshot) => void = () => undefined
  const document = Object.assign(page, { head: el(), body: el(), createElement: el, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], getElementById: (id: string) => (els[id] ??= el()) })
  const orca = {
    storage: { get: async () => stored, set: async () => undefined },
    plugin: { on: (_n: string, f: typeof post) => (post = f), request: async (m: string, i: { ids: string[]; undo: boolean }) => (m === 'snapshot.get' ? snapshot : (m === 'failures.clear' && asked.push(i), { ok: true, changed: i?.ids })) }
  }
  return { globals: { document, orca, window: { addEventListener() {} }, setInterval: () => 0 }, els, asked, post: (s: Snapshot) => post(s), type: () => (page.activeElement = { tagName: 'INPUT', dataset: {} }) }
}

test('the page itself shows the button and connects it: sidebar Dashboard, full page and Details', async () => {
  const chat = (key: string) => ({ key, title: key, agent: 'claude', workspace: 'w', state: 'errored' as const, since: 1, detail: '', worktreeId: 'w', address: key, failure: `chat|${key}|1|1` })
  const base: Snapshot = { ...emptySnapshot(), orcaAt: 1, ghAt: 1, projects: ['Quiet'], activeDays: 15 }
  const ship = [{ product: 'Loose', repo: 'a/b', error: null, prs: [], latestRun: { name: 'CI', result: 'fail' as const, url: '', at: 1, failure: 'ci|a/b|run|1|1' } }]
  const views: [string, boolean, unknown, Snapshot, string, string[]][] = [
    ['sidebar Dashboard', true, null, { ...base, office: [{ product: 'Loose', items: [chat('one')] }] }, 'Clear 1 failure: 1 chat', ['chat|one|1|1']],
    ['full page', false, null, { ...base, ship }, 'Clear 1 failure: 1 CI', ['ci|a/b|run|1|1']],
    // The inactive project is listed in Details only, so this text cannot come from the Dashboard's own drawing.
    ['Details', true, { view: 'details', tab: 'office' }, { ...base, ship, office: [{ product: 'Quiet', items: [chat('hid')] }] }, 'Clear 2 failures: 1 chat, 1 CI', ['chat|hid|1|1', 'ci|a/b|run|1|1']]
  ]
  const g = globalThis as unknown as Record<string, unknown>
  const before = ['document', 'orca', 'window', 'setInterval'].map((k) => [k, g[k]] as const)
  try {
    for (const [name, panel, stored, s, text, ids] of views) {
      const page = fakePage(stored, s)
      Object.assign(g, page.globals)
      start(panel)
      await new Promise((r) => setTimeout(r, 5))
      assert.deepEqual([page.els.clear.hidden, page.els.clear.textContent], [false, text], name)
      if (name === 'Details') {
        // Someone is typing an answer, so the page is not drawn again: the text, and what a press sends, stay too.
        page.type()
        page.post({ ...s, office: [{ product: 'Quiet', items: [chat('hid'), chat('late')] }] })
        assert.equal(page.els.clear.textContent, text)
      }
      page.els.clear.press()
      assert.deepEqual(page.asked, [{ ids, undo: false }], name)
    }
  } finally {
    for (const [k, v] of before) g[k] = v
  }
})
