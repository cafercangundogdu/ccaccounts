import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Detail, Row, Snapshot } from '../types'

const PANE = 'nodes'
const EMPTY: Snapshot = { rows: [], nodes: [], error: '', at: 0 }
const snapshot = atom({ plugin: 'nodes', key: 'snapshot' } as const, EMPTY, { shape: 'snapshot-1' })
const detail = atom({ plugin: 'nodes', key: 'detail' } as const, null as Detail | null, { shape: 'detail-1' })

const NODES = 'f="${XDG_CONFIG_HOME:-$HOME/.config}/ccaccounts/nodes"; [ ! -f "$f" ] || cut -d"|" -f1 "$f"'
const isActive = (row: Row) => !['done', 'stopped', 'failed', 'idle'].includes(row.state)
const clean = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\x00-\x08\x0b-\x1f]/g, '')

const cli = async ($: EngineInterface, args: readonly string[], timeoutMs = 60000) => {
  try {
    const ran = await $.process.run(['ccaccounts', 'node', ...args], { timeoutMs })
    return { ok: ran.exitCode === 0, out: clean(ran.stdout).trim(), err: clean(ran.stderr).trim() }
  } catch (error) {
    return { ok: false, out: '', err: String(error) }
  }
}

const listNodes = async ($: EngineInterface) => {
  const ran = await $.process.run(['sh', '-c', NODES])
  return ran.stdout.split('\n').filter(Boolean)
}

const load = async ($: EngineInterface) => {
  try {
    const nodes = await listNodes($)
    const ran = await cli($, ['agents', '--all', '--json'])
    let rows: Row[] | undefined
    try {
      const found = JSON.parse(ran.out) as Record<string, unknown>[]
      rows = found.map(one => ({
        node: String(one.node),
        ...(one.id ? { id: String(one.id) } : {}),
        state: String(one.state ?? one.status ?? '-'),
        kind: String(one.kind ?? '-'),
        account: String(one.account ?? '-'),
        name: clean(String(one.name ?? '-')).replace(/\s+/g, ' '),
        cwd: String(one.cwd ?? ''),
        startedAt: Number(one.startedAt ?? 0),
      }))
    } catch {
      rows = undefined
    }
    const at = await $.clock.now()
    // A failed read keeps the last rows, with the reason beside them.
    await update($, snapshot, old => ({ rows: rows ?? old.rows, nodes, error: ran.err || (rows ? '' : 'could not read the agents'), at }))
    const there = (rows ?? []).filter(row => row.node !== 'local' && isActive(row))
    const waiting = there.filter(row => row.state === 'blocked').length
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

const openDetail = async ($: EngineInterface, row: { node: string; id: string; name: string }) => {
  await update($, detail, () => ({ ...row, text: 'Loading…', isStopping: false }))
  const ran = await cli($, ['logs', row.node, row.id])
  await update($, detail, now => (now?.id === row.id ? { ...now, text: ran.out || ran.err || 'Nothing written yet.' } : now))
}

const describe = (snap: Snapshot) =>
  [
    `The user's other computers (ccaccounts nodes): ${snap.nodes.join(', ')}. Agents there, as data:`,
    ...snap.rows
      .filter(row => row.node !== 'local')
      .map(row => `- ${row.node} ${row.id ?? '(interactive)'} ${row.state} ${JSON.stringify(row.name)} in ${row.cwd}`),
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

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'nodes', description: 'Agents on this computer and on your nodes, live in a pane' })
    for (const node of await listNodes($)) {
      await $.agent.register({
        name: node,
        description: `Runs a task on the user's other computer "${node}" (its own files and tools) and reports the answer. Use when the user wants work done on ${node}. Give it a complete prompt with the folder: it sees nothing of this conversation.`,
        prompt: proxyPrompt(node),
        tools: ['Bash'],
        model: 'haiku',
      })
    }
    void refresh($)
    let ticks = 0
    $.clock.every(15000, async () => {
      ticks += 1
      const isOpen = (await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced)
      // Every 15 s while the pane shows, once a minute for the status line.
      if (isOpen || ticks % 4 === 0) await refresh($)
    })

    return started
  })

  on('command.run', { command: 'nodes' }, async $ => {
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
    const open = await read($, detail)
    const width = Math.max(20, e.props.bodyColumns)
    const room = Math.max(6, e.viewport?.rows ?? 24)

    if (open) {
      const lines = open.text.split('\n').slice(-Math.max(4, room - 9))
      return (
        <Box flexDirection="column">
          <Text bold>
            {open.node} · {open.name}
          </Text>
          <Box gap={1} flexWrap="wrap">
            <Button key="back" label="Back" hotkey="b" autoFocus onPress={() => update($, detail, () => null)} />
            <Button key="reload" label="Reload" hotkey="r" onPress={() => openDetail($, open)} />
            <Button
              key="attach"
              label="Copy attach command"
              hotkey="a"
              onPress={async press => {
                await $.ui.copy({ text: `ccaccounts node attach ${open.node} ${open.id}`, surface: press.surface })
                $.ui.toast('Copied: run it in a terminal')
              }}
            />
            <Button
              key="stop"
              label={open.isStopping ? 'Really stop?' : 'Stop'}
              hotkey="s"
              onPress={async () => {
                if (!open.isStopping) return update($, detail, now => now && { ...now, isStopping: true })
                const ran = await cli($, ['stop', open.node, open.id])
                $.ui.toast(ran.ok ? `Stopped ${open.name}` : ran.err)
                await update($, detail, () => null)
                await refresh($)
              }}
            />
          </Box>
          <Text> </Text>
          {lines.map(line => (
            <Text dimColor={line.startsWith('> ') || line.startsWith('  [')}>{line || ' '}</Text>
          ))}
        </Box>
      )
    }

    const shown = ['local', ...snap.nodes]
    const perNode = Math.max(3, Math.floor((room - 4) / shown.length) - 3)
    return (
      <Box flexDirection="column">
        {snap.at === 0 && <Text dimColor>Asking your computers…</Text>}
        {shown.map(node => {
          const rows = snap.rows
            .filter(row => row.node === node)
            .sort((a, b) => Number(isActive(b)) - Number(isActive(a)) || b.startedAt - a.startedAt)
          return (
            <Box key={`node-${node}`} flexDirection="column" marginBottom={1}>
              <Text bold>{node === 'local' ? 'this computer' : node}</Text>
              {rows.length === 0 && snap.at > 0 && <Text dimColor>  no agents</Text>}
              {rows.slice(0, perNode).map(row => {
                const color = row.state === 'blocked' ? 'warning' : isActive(row) ? 'success' : undefined
                const name = row.name.slice(0, Math.max(8, width - 14))
                const id = row.id
                return id && node !== 'local' ? (
                  <Button key={`${node}-${id}`} plain onPress={() => openDetail($, { node, id, name: row.name })}>
                    <Text color={color}>{row.state.padEnd(9)}</Text> {name}
                  </Button>
                ) : (
                  <Text dimColor={!isActive(row)}>
                    <Text color={color}>{row.state.padEnd(9)}</Text> {name}
                  </Text>
                )
              })}
              {rows.length > perNode && <Text dimColor>  +{rows.length - perNode} more</Text>}
              {node !== 'local' && (
                <Input
                  key={`run-${node}`}
                  placeholder={`new agent on ${node}`}
                  submitLabel="start"
                  value=""
                  onSubmit={async (text: string) => {
                    const task = text.trim()
                    if (!task) return
                    $.ui.toast(`Starting on ${node}…`)
                    const ran = await cli($, ['run', node, '--name', task.replace(/\s+/g, ' ').slice(0, 40), '--', task])
                    $.ui.toast(ran.ok ? `Started on ${node}` : ran.err.split('\n').pop())
                    await refresh($)
                  }}
                />
              )}
            </Box>
          )
        })}
        {snap.nodes.length === 0 && snap.at > 0 && <Text dimColor>No nodes yet: ccaccounts node add NAME USER@HOST</Text>}
        {snap.error !== '' && <Text color="error">{snap.error}</Text>}
        <Button key="refresh" label="Refresh" hotkey="r" onPress={() => refresh($)} />
      </Box>
    )
  })
}
