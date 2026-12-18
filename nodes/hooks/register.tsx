import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Info, Job, Node, Row, Snapshot, View } from '../types'

const PANE = 'nodes'
const LIST: View = { kind: 'list' }
const EMPTY: Snapshot = { rows: [], nodes: [], error: '', at: 0 }
const snapshot = atom({ plugin: 'nodes', key: 'snapshot' } as const, EMPTY, { shape: 'snapshot-2' })
const view = atom({ plugin: 'nodes', key: 'view' } as const, LIST, { shape: 'view-1' })
const model = atom({ plugin: 'nodes', key: 'model' } as const, 'default')
const effort = atom({ plugin: 'nodes', key: 'effort' } as const, 'default')
// Written with `lasts`, so that after a restart a message still finds the agent it is for.
const jobs = atom({ plugin: 'nodes', key: 'jobs' } as const, {} as Record<string, Job>, { shape: 'jobs-1' })
const note = atom({ plugin: 'nodes', key: 'note' } as const, '')

const NODES = 'f="${XDG_CONFIG_HOME:-$HOME/.config}/ccaccounts/nodes"; [ ! -f "$f" ] || cat "$f"'
const MODELS = ['default', 'haiku', 'sonnet', 'opus']
const EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh', 'max']
const after = (all: string[], now: string) => all[(all.indexOf(now) + 1) % all.length] ?? 'default'

type Look = { glyph: string; word: string; color?: string; rank: number }
const LOOKS: Record<string, Look> = {
  waiting: { glyph: '◐', word: 'waiting for you', color: 'warning', rank: 0 },
  working: { glyph: '●', word: 'working', color: 'success', rank: 1 },
  idle: { glyph: '○', word: 'idle', rank: 2 },
  done: { glyph: '✓', word: 'done', rank: 3 },
  stopped: { glyph: '■', word: 'stopped', rank: 4 },
  failed: { glyph: '✗', word: 'failed', color: 'error', rank: 3 },
}
const ALIASES: Record<string, string> = { busy: 'working', blocked: 'waiting' }
const look = (state: string): Look =>
  LOOKS[ALIASES[state] ?? state] ?? { glyph: '·', word: state, rank: 3 }
const isLive = (row: Row) => look(row.state).rank < 2

const clean = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\x00-\x08\x0b-\x1f]/g, '')
const line = (text: string) => clean(text).replace(/\s+/g, ' ').trim()
const cut = (text: string, width: number) => {
  const all = [...text]
  return all.length > width ? `${all.slice(0, Math.max(1, width - 1)).join('')}…` : text
}
const ago = (from: number, now: number) => {
  const minutes = Math.max(0, Math.floor((now - from) / 60000))
  return minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`
}
const lastSeen = (row: Row) => (row.info.at ? Date.parse(row.info.at) : 0) || row.startedAt
const title = (node: string) => (node === 'local' ? 'this computer' : node)
// claude-fable-5-2 -> fable 5.2
const modelName = (id: string) => id.replace(/^claude-/, '').replace(/-(\d+)-(\d+).*$/, ' $1.$2').replace(/-(\d+)$/, ' $1')
const meta = (info: Info) =>
  [
    info.model && modelName(info.model),
    info.tokens && `${Math.round(info.tokens / 1000)}k context`,
    info.branch && info.branch !== 'HEAD' && info.branch,
  ]
    .filter(Boolean)
    .join(' · ')
const doing = (row: Row) => line((isLive(row) && row.info.tool) || row.info.text || row.info.prompt || '')

const cli = async ($: EngineInterface, args: readonly string[], timeoutMs = 60000) => {
  try {
    const ran = await $.process.run(['ccaccounts', 'node', ...args], { timeoutMs })
    return { ok: ran.exitCode === 0, out: clean(ran.stdout).trim(), err: clean(ran.stderr).trim() }
  } catch (error) {
    return { ok: false, out: '', err: String(error) }
  }
}
const why = (ran: { err: string }) => ran.err.split('\n').pop() || 'it did not work'

const listNodes = async ($: EngineInterface): Promise<Node[]> => {
  const ran = await $.process.run(['sh', '-c', NODES])
  return ran.stdout
    .split('\n')
    .filter(Boolean)
    .map(one => one.split('|'))
    .map(([name = '', , account = '', dir = '']) => ({ name, account, dir }))
}

// The last read, for hooks that wait: all their reads of $.state see the moment they began.
let latest: Snapshot | undefined
const load = async ($: EngineInterface) => {
  try {
    const nodes = await listNodes($)
    const ran = await cli($, ['agents', '--all', '--details'])
    let rows: Row[] | undefined
    try {
      const found = JSON.parse(ran.out) as Record<string, unknown>[]
      rows = found.map(one => ({
        node: String(one.node),
        ...(one.id ? { id: String(one.id) } : {}),
        session: String(one.sessionId ?? ''),
        state: String(one.state ?? one.status ?? '-'),
        kind: String(one.kind ?? '-'),
        account: String(one.account ?? '-'),
        name: line(String(one.name ?? 'unnamed')),
        cwd: String(one.cwd ?? ''),
        startedAt: Number(one.startedAt ?? 0),
        info: (one.info ?? {}) as Info,
      }))
    } catch {
      rows = undefined
    }
    const at = await $.clock.now()
    // A failed read keeps the last rows, with the reason beside them.
    // So does a node that did not answer: its agents go on.
    const lost = nodes.filter(node => ran.err.includes(`${node.name}: `)).map(node => node.name)
    const old = (latest ?? (await read($, snapshot))).rows
    const now: Snapshot = { rows: rows ? [...rows, ...old.filter(row => lost.includes(row.node))] : old, nodes, error: ran.err || (rows ? '' : 'could not read the agents'), at }
    latest = now
    await update($, snapshot, () => now)
    const there = (rows ?? []).filter(row => row.node !== 'local' && isLive(row))
    const waiting = there.filter(row => look(row.state).rank === 0).length
    $.ui.status(there.length ? `nodes: ${there.length} active${waiting ? `, ${waiting} waiting for you` : ''} (ctrl+x n)` : undefined)
  } catch (error) {
    $.ui.log(`nodes: ${String(error)}`, { to: 'debug' })
  }
}

// One read at a time: whoever asks during one waits for that one.
let running: Promise<void> | undefined
// A hook has a budget of its own time, and only its own calls stop that clock: awaiting another hook's promise spends it.
// So waiting is a call too.
const nap = ($: EngineInterface, seconds = 0.5) => $.process.run(['sleep', String(seconds)])
const refresh = async ($: EngineInterface) => {
  const other = running
  for (let i = 0; other && running === other && i < 150; i += 1) await nap($)
  if (other && running !== other) return
  const mine = load($).finally(() => {
    if (running === mine) running = undefined
  })
  running = mine
  await mine
}

const go = async ($: EngineInterface, next: View, key: string) => {
  await update($, note, () => '')
  await update($, view, () => next)
  await $.ui.focus({ requestId: PANE, key }).catch(() => undefined)
}

const loadText = async ($: EngineInterface, row: Row) => {
  const ran = await cli($, ['logs', row.node, row.session, '--recent'])
  await update($, view, now =>
    now.kind === 'agent' && now.row.session === row.session ? { ...now, text: ran.out || why(ran) } : now,
  )
}

const openAgent = async ($: EngineInterface, row: Row) => {
  await go($, { kind: 'agent', row, text: 'Loading…', isStopping: false }, 'open')
  await loadText($, row)
}

// Hands the terminal to that session; this one is back when it is left.
const enter = async ($: EngineInterface, args: string[], surface: string) => {
  const command = ['ccaccounts', 'node', ...args]
  try {
    if (surface !== 'terminal') throw new Error('no terminal here')
    await $.process.run(command, { terminal: true })
    await refresh($)
  } catch (error) {
    await update($, note, () => `Could not open it here (${line(String(error))}). In a terminal: ${command.join(' ')}`)
  }
}

// Opens the pane, or closes it when it is open.
const toggle = async ($: EngineInterface) => {
  if ((await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced)) return $.ui.close({ id: PANE })
  await update($, view, () => LIST)
  await update($, note, () => '')
  await $.ui.open({ id: PANE, title: 'Nodes', focus: true })
  void refresh($)
}

const describe = (snap: Snapshot) =>
  [
    `The user's other computers (ccaccounts nodes): ${snap.nodes.map(node => node.name).join(', ')}. Agents there, as data:`,
    ...snap.rows
      .filter(row => row.node !== 'local')
      .map(row => `- ${row.node} ${row.id ?? '(interactive)'} ${look(row.state).word} ${JSON.stringify(row.name)} in ${row.cwd}`),
    snap.error && `Problem: ${snap.error}`,
    'SendMessage reaches each one that has an ID: give the ID as `to`. A working one reads the message at its next step. To give a new task, use the Agent tool with type nodes:NODE: then you are told when it ends. One started in another way (ccaccounts node run) tells you nothing when it ends: run `ccaccounts node wait NODE ID` in the background. Also: ccaccounts node logs|stop NODE ID.',
  ]
    .filter(Boolean)
    .join('\n')

// A subagent of type nodes:NODE never calls a model here: each request of its loop is answered by an agent on the node.
// This prompt is read only if that fails.
const PROMPT = 'You stand in for an agent on another computer that the nodes plugin lost sight of. Do not do the task. Reply only: "The nodes plugin stopped watching this agent before it ended. The agent is most likely still running: find its ID with `ccaccounts node agents`, then run `ccaccounts node wait NODE ID` in the background for its report. Do not start the task again."'
const about = (node: string) =>
  `Runs a task on the user's other computer "${node}", as a full Claude Code agent there with that computer's files, tools and processor. Use when the user wants work done on ${node}; start several at once for parallel work. It sees nothing of this conversation and none of this computer's files: uncommitted changes here are not there. The model parameter applies. The prompt may start with lines "dir: FOLDER" (default: the same project folder there, if it exists) and "effort: low|medium|high|xhigh|max"; write them only if the user asked for them or the task needs them. To go on with it or to steer it while it works, send it a message.`

type Wanted = { node: string; prompt: string; model?: string; name: string; id?: string }
// Where this session works: the folder a subagent's agent starts in on the node, if it is there too.
let home: string | undefined
const wanted: Wanted[] = []
const texts = new Map<string, string>()
// Subagents stopped here; one may still be starting its agent there.
const stopped = new Set<string>()
// Messages on their way to a subagent's working agent: its turn here must not end before they are in.
const steering = new Map<string, number>()
const steered = new Set<string>()
const known = new Map<string, string>()

const nodeOf = async ($: EngineInterface, agentId: string) => {
  const had = known.get(agentId)
  if (had !== undefined) return had
  const type = (await $.agent.list()).find(one => one.id === agentId)?.type
  // A workflow's agents are in no list: tell those by their prompt.
  const node = type === undefined
    ? (wanted.find(one => one.prompt === texts.get(agentId))?.node ?? '')
    : type.startsWith('nodes:') ? type.slice(6) : ''
  known.set(agentId, node)
  return node
}

// A few SSH connections at a time: sshd drops some when many open at once.
let open = 0
const ssh = async ($: EngineInterface, args: readonly string[]) => {
  while (open >= 5) await nap($)
  open += 1
  try {
    return await cli($, args)
  } finally {
    open -= 1
  }
}

const HEAD = /^(dir|model|effort):[ \t]*(\S[^\n]*)(?:\n|$)/i
const parse = (prompt: string) => {
  const set: Record<string, string> = {}
  let rest = prompt.trimStart()
  for (let found = HEAD.exec(rest); found; found = HEAD.exec(rest)) {
    set[(found[1] ?? '').toLowerCase()] = (found[2] ?? '').trim()
    rest = rest.slice(found[0].length).trimStart()
  }
  return { dir: set.dir, model: set.model, effort: set.effort?.toLowerCase(), task: rest }
}

// Starts an agent on the node for a task.
const begin = async ($: EngineInterface, want: Wanted, here: string | undefined): Promise<{ id: string } | { problem: string }> => {
  const { dir, model: named, effort: level, task: text } = parse(want.prompt)
  const chosen = want.model ?? named
  if (level && !EFFORTS.slice(1).includes(level)) return { problem: `no effort "${level}" (${EFFORTS.slice(1).join(', ')})` }
  const run = (folder?: string) =>
    ssh($, [
      'run', want.node, '--name', cut(line(want.name || text), 40),
      ...(folder ? ['--dir', folder] : []),
      ...(chosen ? ['--model', chosen] : []),
      ...(level ? ['--effort', level] : []),
      '--', text,
    ])
  let ran = await run(dir ?? here)
  // The same folder is only a guess: without it there, the node's own folder.
  if (!ran.ok && !dir && here && /no folder|trust/.test(ran.err)) ran = await run()
  const id = /agent ([A-Za-z0-9]+)/.exec(ran.out)?.[1]
  return ran.ok && id ? { id } : { problem: line(ran.err) || 'it did not start' }
}

// The agent on the node for this subagent: the one started with it, the one it has (with its next task), or a new one.
const hand = async ($: EngineInterface, agentId: string, node: string, prompt: string): Promise<{ id: string } | { problem: string }> => {
  const job = (await read($, jobs))[agentId]
  const at = wanted.findIndex(one => one.node === node && one.prompt === prompt)
  const want = at < 0 ? undefined : wanted.splice(at, 1)[0]
  let got: { id: string } | { problem: string }
  if (want?.id) got = { id: want.id }
  else if (job) {
    const ran = await ssh($, ['continue', node, job.id, '--', prompt])
    const id = /agent ([A-Za-z0-9]+)/.exec(ran.out)?.[1]
    got = ran.ok && id ? { id } : { problem: line(ran.err) || 'it did not start' }
  } else got = await begin($, want ?? { node, prompt, name: '' }, (await $.agent.list()).find(one => one.id === agentId)?.cwd)
  if ('problem' in got) return got
  const { id } = got
  if (stopped.has(agentId)) {
    await ssh($, ['stop', node, id])
    return { problem: 'stopped' }
  }
  await update($, jobs, all => ({ ...all, [agentId]: { node, id, isRunning: true } }), { lasts: 'transcript' })
  return { id }
}

// Takes a message for an agent on a node there; undefined if it is for someone else.
const steer = async ($: EngineInterface, to: string, message: string): Promise<{ text: string; isSent: boolean } | undefined> => {
  const name = to.replace(/ \[[^\]]*\]$/, '').trim()
  const own = (await $.agent.list()).find(one => one.id === name || one.name === name)
  if (own) {
    const job = (await read($, jobs))[own.id]
    // One that rests is woken by the message as any subagent is.
    if (!own.type.startsWith('nodes:') || !job?.isRunning || own.status !== 'running') return undefined
    steering.set(own.id, (steering.get(own.id) ?? 0) + 1)
    try {
      const ran = await ssh($, ['continue', job.node, job.id, '--', message])
      return ran.ok
        ? { isSent: true, text: `Delivered to the agent on ${job.node}, which reads it at its next step. You are told when it ends.` }
        : { isSent: false, text: `Not delivered: ${line(ran.err)}` }
    } finally {
      steered.add(own.id)
      steering.set(own.id, (steering.get(own.id) ?? 1) - 1)
    }
  }
  if (!/^[0-9a-f]{8}$/.test(name)) return undefined
  const find = async () => (latest ?? (await read($, snapshot))).rows.find(row => row.node !== 'local' && row.id === name)
  let row = await find()
  // Twice: the first may be a read that began before this agent did.
  for (let tries = 0; !row && tries < 2; tries += 1) {
    await refresh($)
    row = await find()
  }
  if (!row) return undefined
  const ran = await ssh($, ['continue', row.node, name, '--', message])
  return ran.ok
    ? { isSent: true, text: `Delivered to agent ${name} on ${row.node}. Its answer does not come by itself: run \`ccaccounts node wait ${row.node} ${name}\` in the background.` }
    : { isSent: false, text: `Not delivered: ${line(ran.err)}` }
}

// What is typed in the new-agent form; kept here so a keystroke draws nothing again.
let task = ''
let folder = ''

const start = async ($: EngineInterface, node: string) => {
  const text = task.trim()
  if (!text) {
    await update($, note, () => 'Write the task first.')
    await $.ui.focus({ requestId: PANE, key: 'task' }).catch(() => undefined)
    return
  }
  await update($, note, () => `Starting on ${title(node)}…`)
  const picked = await read($, model)
  const level = await read($, effort)
  const ran = await cli($, [
    'run', node, '--name', cut(line(text), 40),
    ...(folder.trim() ? ['--dir', folder.trim()] : []),
    ...(picked === 'default' ? [] : ['--model', picked]),
    ...(level === 'default' ? [] : ['--effort', level]),
    '--', text,
  ])
  if (!ran.ok) {
    await update($, note, () => why(ran))
    return
  }
  task = ''
  await refresh($)
  await go($, LIST, `new-${node}`)
  $.ui.toast(`Started on ${title(node)}`)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    home = e.cwd
    const started = await next(e)
    await $.command.register({ name: 'nodes', description: 'Agents on this computer and on your nodes, live in a pane (ctrl+x n)', immediate: true })
    for (const { name } of await listNodes($)) {
      await $.agent.register({
        name,
        description: about(name),
        prompt: PROMPT,
        tools: [],
        model: 'inherit',
      })
    }
    void refresh($)
    let ticks = 0
    $.clock.every(10000, async () => {
      ticks += 1
      const isOpen = (await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced)
      // Every 10 s while the pane shows, once a minute for the status line.
      if (!isOpen && ticks % 6 !== 0) return
      await refresh($)
      const now = await read($, view)
      if (isOpen && now.kind === 'agent') await loadText($, now.row)
    })

    return started
  })

  // The agent on the node starts before the subagent here does: one that cannot start is refused, not reported as ended.
  on('agent.spawn', async ($, e, next) => {
    if (!e.subagentType.startsWith('nodes:') || e.resume) return next(e)
    const want: Wanted = { node: e.subagentType.slice(6), prompt: e.prompt, name: e.description, ...(e.model ? { model: e.model } : {}) }
    const began = await begin($, want, e.cwd ?? home)
    if ('problem' in began) return { deny: `Nothing started on ${want.node}: ${began.problem}` }
    want.id = began.id
    wanted.push(want)
    const drop = () => {
      const at = wanted.indexOf(want)
      if (at < 0) return
      wanted.splice(at, 1)
      void ssh($, ['stop', want.node, began.id])
    }
    try {
      const started = await next(e)
      if (started.deny !== undefined) drop()
      return started
    } catch (error) {
      drop()
      throw error
    }
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId !== undefined) {
      texts.set(e.agentId, e.text)
      stopped.delete(e.agentId)
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const agentId = e.agentId
    const node = agentId === undefined ? '' : await nodeOf($, agentId)
    if (agentId === undefined || !node) return yield* next(e)

    const prompt = texts.get(agentId) ?? ''
    let answer = ''
    const started = prompt ? await hand($, agentId, node, prompt) : { problem: 'no task came with this turn' }
    if ('problem' in started) {
      answer = `Nothing ran on ${node}: ${started.problem}`
    } else {
      const { id } = started
      yield { kind: 'thinking', index: 0, text: `Agent ${id} on ${node}\n` }
      // A read that began before the start may miss it, so let that one end first.
      await refresh($)
      let shown = ''
      let missed = 0
      let row: Row | undefined
      while (!next.signal.aborted) {
        await refresh($)
        row = latest?.rows.find(one => one.node === node && one.id === id)
        missed = row ? 0 : missed + 1
        if (steering.get(agentId)) missed = 0
        // A message that came in as it ended starts it again: look once more.
        else if (steered.delete(agentId)) missed = 0
        else if (row ? look(row.state).rank !== 1 : missed > 20) break
        const now = row ? doing(row) : ''
        if (now && now !== shown) {
          shown = now
          yield { kind: 'thinking', index: 0, text: `${now}\n` }
        }
        // Reading the list costs a little of this hook's budget each time. Past half of it, one long call does the waiting.
        if (next.budget.remainingMs > next.budget.ms / 2) await nap($, 4)
        else if (!(await cli($, ['wait', node, id], 590000)).ok) await nap($, 30)
      }
      if (next.signal.aborted) return
      const said = await ssh($, ['logs', node, id, '--answer'])
      const state = row ? look(row.state).word : `out of reach; it may still be running. Read it later: ccaccounts node logs ${node} ${id}`
      answer = `${said.out || (said.ok ? '(no answer)' : why(said))}\n\n[${node} agent ${id}: ${state}${row ? `, in ${row.cwd}` : ''}]`
      await update($, jobs, all => ({ ...all, [agentId]: { node, id, isRunning: false } }), { lasts: 'transcript' })
    }
    yield { kind: 'text', index: 1, text: answer }
    yield { kind: 'stop', stopReason: 'end_turn', usage: null }
    return { turnId: e.turnId, index: e.index, answer, toolUses: [], stopReason: 'end_turn', usage: null }
  })

  // Stopping the subagent here stops its agent there.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      texts.delete(e.agentId)
      if (e.isAborted) stopped.add(e.agentId)
      const job = e.isAborted ? (await read($, jobs))[e.agentId] : undefined
      if (job?.isRunning) void ssh($, ['stop', job.node, job.id]).then(() => refresh($))
    }
    return next(e)
  })

  on('command.run', { command: 'nodes' }, async $ => {
    await toggle($)
    return {}
  })

  for (const component of ['Prompt', 'Pane'] as const) {
    on('ui.key', { component, key: 'ctrl+x n' }, $ => {
      void toggle($)
      return {}
    })
  }

  // Once the call is allowed. A question without a message (notify_when_idle alone) is not for us.
  on('tool.run', { tool: 'SendMessage' }, async ($, e, next) => {
    const { to, message } = e as unknown as { to?: unknown; message?: unknown }
    const took = typeof to === 'string' && typeof message === 'string' && message.trim() ? await steer($, to, message) : undefined
    return took ? { result: { success: took.isSent, message: took.text } } : next(e)
  })

  on('tool.call', { tool: 'ListAgents' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined) return ran
    await refresh($)
    const snap = latest ?? (await read($, snapshot))
    if (snap.nodes.length === 0) return ran

    return { ...ran, context: [...(ran.context ?? []), describe(snap)] }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Input, Text } = $.ui.resolve(e)
    const snap = await read($, snapshot)
    const at = await read($, view)
    const said = await read($, note)
    const width = Math.max(24, e.props.bodyColumns)
    const room = Math.max(10, e.viewport?.rows ?? 24)
    const rule = '─'.repeat(width - 1)
    const message = said !== '' && <Text color="warning">{said}</Text>

    if (at.kind === 'new') {
      const picked = await read($, model)
      const level = await read($, effort)
      const home = at.node === 'local' ? "this session's folder" : (snap.nodes.find(node => node.name === at.node)?.dir ?? '')
      return (
        <Box flexDirection="column">
          <Text bold>New agent on {title(at.node)}</Text>
          <Text dimColor>{rule}</Text>
          <Text>Task</Text>
          <Box borderStyle="round" borderColor="suggestion" paddingX={1}>
            <Input
              key="task"
              rows={4}
              autoFocus
              value={task}
              placeholder="What should it do? Enter starts it."
              submitLabel="start"
              onInput={value => {
                task = value
              }}
              onSubmit={value => {
                task = value
                void start($, at.node)
              }}
            />
          </Box>
          <Text>
            Folder <Text dimColor>(empty: {home})</Text>
          </Text>
          <Box borderStyle="round" borderDimColor paddingX={1}>
            <Input
              key="folder"
              value={folder}
              placeholder={home}
              submitLabel="start"
              onInput={value => {
                folder = value
              }}
              onSubmit={value => {
                folder = value
                void start($, at.node)
              }}
            />
          </Box>
          <Box gap={1} flexWrap="wrap" marginTop={1}>
            <Button key="model" label={`Model: ${picked}`} onPress={() => update($, model, now => after(MODELS, now))} />
            <Button key="effort" label={`Effort: ${level}`} onPress={() => update($, effort, now => after(EFFORTS, now))} />
            <Button key="start" label="Start" variant="primary" onPress={() => start($, at.node)} />
            <Button key="cancel" label="Cancel" onPress={() => go($, LIST, `new-${at.node}`)} />
          </Box>
          {message}
        </Box>
      )
    }

    if (at.kind === 'agent') {
      const row = snap.rows.find(one => one.session === at.row.session && one.node === at.row.node) ?? at.row
      const state = look(row.state)
      const others = row.node === 'local' ? snap.nodes : []
      const lines = at.text.split('\n').slice(-Math.max(4, room - 14))
      const back = `${row.node}-${row.session}`
      return (
        <Box flexDirection="column">
          <Text bold>{cut(row.name, width - 1)}</Text>
          <Text>
            <Text color={state.color}>
              {state.glyph} {state.word}
            </Text>
            <Text dimColor> · {title(row.node)} · {ago(lastSeen(row), snap.at)}</Text>
          </Text>
          <Text dimColor>{cut([meta(row.info), row.cwd].filter(Boolean).join(' · '), width - 1)}</Text>
          <Box gap={1} flexWrap="wrap" marginTop={1}>
            <Button
              key="open"
              variant="primary"
              hotkey="o"
              label={row.id ? 'Open' : 'Open a copy'}
              onPress={press =>
                enter(
                  $,
                  row.id
                    ? ['attach', row.node, row.id]
                    : ['open', row.node, '--dir', row.cwd, ...(row.account === 'shared' ? [] : ['--account', row.account]), '--resume', row.session, '--copy'],
                  press.surface,
                )
              }
            />
            {others.map(node => (
              <Button
                key={`send-${node.name}`}
                label={`Send to ${node.name}`}
                onPress={async () => {
                  await update($, note, () => `Sending to ${node.name}…`)
                  const ran = await cli($, ['send', node.name, row.session])
                  await update($, note, () => (ran.ok ? `Copied. To go on with it there: ${ran.out.split('Continue there: ').pop()}` : why(ran)))
                }}
              />
            ))}
            {row.id && isLive(row) && (
              <Button
                key="stop"
                hotkey="s"
                label={at.isStopping ? 'Really stop?' : 'Stop'}
                onPress={async () => {
                  if (!at.isStopping) {
                    await update($, view, now => (now.kind === 'agent' ? { ...now, isStopping: true } : now))
                    return
                  }
                  const ran = await cli($, ['stop', row.node, row.id ?? ''])
                  await refresh($)
                  await go($, LIST, back)
                  $.ui.toast(ran.ok ? `Stopped ${row.name}` : why(ran))
                }}
              />
            )}
            <Button key="back" hotkey="b" label="Back" onPress={() => go($, LIST, back)} />
          </Box>
          <Text dimColor>
            {row.id
              ? 'Open takes over this terminal. ctrl+z brings you back, and the agent keeps running.'
              : 'It belongs to another terminal, so you open a copy of it here. /exit brings you back.'}
          </Text>
          {message}
          <Text dimColor>{rule}</Text>
          {lines.map(one => (
            <Text dimColor={one.startsWith('  [')} color={one.startsWith('> ') ? 'suggestion' : undefined}>
              {one || ' '}
            </Text>
          ))}
        </Box>
      )
    }

    const all: Node[] = [{ name: 'local', account: '', dir: '' }, ...snap.nodes]
    const live = snap.rows.filter(isLive)
    const waiting = live.filter(row => look(row.state).rank === 0).length
    const perNode = Math.max(2, Math.floor((room - 6) / all.length / 2) - 2)
    return (
      <Box flexDirection="column">
        <Text>
          <Text color="success">● {live.length - waiting} working</Text>
          <Text dimColor>  </Text>
          <Text color={waiting ? 'warning' : undefined} dimColor={!waiting}>◐ {waiting} waiting for you</Text>
        </Text>
        {message}
        {all.map(node => {
          const rows = snap.rows
            .filter(row => row.node === node.name)
            .sort((a, b) => look(a.state).rank - look(b.state).rank || lastSeen(b) - lastSeen(a))
          return (
            <Box key={`node-${node.name}`} flexDirection="column" marginTop={1}>
              <Text>
                <Text bold>{title(node.name)}</Text>
                <Text dimColor>{node.account ? `  ${node.account} · ${node.dir}` : ''}</Text>
              </Text>
              <Text dimColor>{rule}</Text>
              {rows.length === 0 && <Text dimColor>{snap.at > 0 ? 'No agents.' : 'Looking…'}</Text>}
              {rows.slice(0, perNode).map(row => {
                const state = look(row.state)
                const age = ago(lastSeen(row), snap.at)
                const name = cut(row.name, width - 8 - age.length)
                const below = [state.rank === 0 ? state.word : '', doing(row)].filter(Boolean).join(': ') || state.word
                return (
                  <Button key={`${row.node}-${row.session}`} label={`${state.word}: ${row.name}`} plain onPress={() => openAgent($, row)}>
                    <Box flexDirection="column">
                      <Box justifyContent="space-between" width={width - 3}>
                        <Text>
                          <Text color={state.color}>{state.glyph}</Text> <Text bold={isLive(row)}>{name}</Text>
                        </Text>
                        <Text dimColor>{age}</Text>
                      </Box>
                      <Text dimColor>  {cut(below, width - 6)}</Text>
                    </Box>
                  </Button>
                )
              })}
              {rows.length > perNode && <Text dimColor>+{rows.length - perNode} more</Text>}
              <Button key={`new-${node.name}`} label="+ New agent" onPress={() => go($, { kind: 'new', node: node.name }, 'task')} />
            </Box>
          )
        })}
        {snap.nodes.length === 0 && snap.at > 0 && <Text dimColor>Add another computer: ccaccounts node add NAME USER@HOST</Text>}
        {snap.error !== '' && <Text color="error">{snap.error}</Text>}
        <Box marginTop={1}>
          <Text dimColor>Arrows or Tab move, Enter opens, Esc returns to the prompt</Text>
        </Box>
      </Box>
    )
  })
}
