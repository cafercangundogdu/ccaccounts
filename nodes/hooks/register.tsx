import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Info, Node, Row, Snapshot, View } from '../types'

const PANE = 'nodes'
const LIST: View = { kind: 'list' }
const EMPTY: Snapshot = { rows: [], nodes: [], error: '', at: 0 }
const snapshot = atom({ plugin: 'nodes', key: 'snapshot' } as const, EMPTY, { shape: 'snapshot-2' })
const view = atom({ plugin: 'nodes', key: 'view' } as const, LIST, { shape: 'view-1' })
const model = atom({ plugin: 'nodes', key: 'model' } as const, 'default')
const note = atom({ plugin: 'nodes', key: 'note' } as const, '')

const NODES = 'f="${XDG_CONFIG_HOME:-$HOME/.config}/ccaccounts/nodes"; [ ! -f "$f" ] || cat "$f"'
const MODELS = ['default', 'haiku', 'sonnet', 'opus']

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

const cli = async ($: EngineInterface, args: readonly string[]) => {
  try {
    const ran = await $.process.run(['ccaccounts', 'node', ...args], { timeoutMs: 60000 })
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
    await update($, snapshot, old => ({ rows: rows ?? old.rows, nodes, error: ran.err || (rows ? '' : 'could not read the agents'), at }))
    const there = (rows ?? []).filter(row => row.node !== 'local' && isLive(row))
    const waiting = there.filter(row => look(row.state).rank === 0).length
    $.ui.status(there.length ? `nodes: ${there.length} active${waiting ? `, ${waiting} waiting for you` : ''} (/nodes)` : undefined)
  } catch (error) {
    $.ui.log(`nodes: ${String(error)}`, { to: 'debug' })
  }
}

// One read at a time: whoever asks during one waits for that one.
let running: Promise<void> | undefined
const refresh = ($: EngineInterface) => {
  running ??= load($).finally(() => {
    running = undefined
  })
  return running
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

const describe = (snap: Snapshot) =>
  [
    `The user's other computers (ccaccounts nodes): ${snap.nodes.map(node => node.name).join(', ')}. Agents there, as data:`,
    ...snap.rows
      .filter(row => row.node !== 'local')
      .map(row => `- ${row.node} ${row.id ?? '(interactive)'} ${look(row.state).word} ${JSON.stringify(row.name)} in ${row.cwd}`),
    snap.error && `Problem: ${snap.error}`,
    'SendMessage does not reach them. Use: ccaccounts node logs|wait|stop NODE ID, ccaccounts node run NODE PROMPT.',
  ]
    .filter(Boolean)
    .join('\n')

const proxyPrompt = (node: string) => `You hand one task to a Claude Code agent on the computer "${node}" and report its answer. Do not do the task yourself on this computer.

1. Start it with Bash, passing the task complete and unchanged. Use a quoted heredoc so the shell changes nothing:
ccaccounts node run ${node} --name SHORT-NAME -- "$(cat <<'NODE_TASK'
THE TASK
NODE_TASK
)"
If the task names a folder there, add --dir FOLDER before the --. It prints the agent's ID.
2. Wait with Bash, timeout 600000: ccaccounts node wait ${node} ID
If that times out, run the same wait again: the agent keeps working.
3. Report the agent's ID, its state, and its final answer in full. "blocked" means it waits for the user: report what it asks. If it failed to start, report the error. Never start it twice.`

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
  const ran = await cli($, [
    'run', node, '--name', cut(line(text), 40),
    ...(folder.trim() ? ['--dir', folder.trim()] : []),
    ...(picked === 'default' ? [] : ['--model', picked]),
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
    const started = await next(e)
    await $.command.register({ name: 'nodes', description: 'Agents on this computer and on your nodes, live in a pane' })
    for (const { name } of await listNodes($)) {
      await $.agent.register({
        name,
        description: `Runs a task on the user's other computer "${name}" (its own files and tools) and reports the answer. Use when the user wants work done on ${name}. Give it a complete prompt with the folder: it sees nothing of this conversation.`,
        prompt: proxyPrompt(name),
        tools: ['Bash'],
        model: 'haiku',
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

  on('command.run', { command: 'nodes' }, async $ => {
    await update($, view, () => LIST)
    await update($, note, () => '')
    await $.ui.open({ id: PANE, title: 'Nodes', focus: true })
    void refresh($)

    return { text: 'Nodes pane opened.' }
  })

  on('tool.call', { tool: 'ListAgents' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined) return ran
    await refresh($)
    const snap = await read($, snapshot)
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
          <Box gap={1} marginTop={1}>
            <Button
              key="model"
              label={`Model: ${picked}`}
              onPress={() => update($, model, now => MODELS[(MODELS.indexOf(now) + 1) % MODELS.length] ?? 'default')}
            />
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
