import { expect, test } from 'claude-code/testing'

declare const setTimeout: (run: () => void, ms: number) => unknown

const PANE = {
  plugin: 'nodes', component: 'Pane', requestId: 'nodes',
  props: { title: 'Nodes', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const
const ROWS = [
  { node: 'local', name: 'here', status: 'busy', kind: 'interactive', account: 'shared', cwd: '/h', startedAt: 1, sessionId: 'local-1', info: { tool: 'Bash run the tests', model: 'claude-fable-5-2' } },
  { node: 'office', id: 'abc12345', name: 'tests', state: 'blocked', kind: 'background', account: 'work', cwd: '/w', startedAt: 2, sessionId: 'abc12345-x', info: { text: 'Which branch?' } },
]

test('lists, opens, starts and stops agents', async ($, on) => {
  const ran: { argv: string[]; isTerminal: boolean }[] = []
  const did = (...args: string[]) => ran.some(one => args.every(arg => one.argv.includes(arg)))
  const agents: string[] = []
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    ran.push({ argv, isTerminal: e.init?.terminal === true })
    const stdout = argv[0] === 'sh' ? 'office|me@box|work|~/code\n' : argv[2] === 'agents' ? JSON.stringify(ROWS) : argv[2] === 'logs' ? '> hi\nall done' : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('command.register', () => ({ value: { command: 'nodes' } }))
  on('agent.register', (_, e) => { agents.push(e.name); return { value: { agent: `nodes:${e.name}` } } })
  on('clock.every', () => ({ deny: 'no timers in this test' }))
  on('clock.now', () => ({ value: 5 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: { listing: 'peers' } }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(agents).toEqual(['office'])
  const listed = await $.tool.call({ tool: 'ListAgents' })
  expect(listed.context?.join('\n')).toContain('office abc12345 waiting for you')

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Bash run the tests/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /waiting for you: Which branch/ })).toBeDefined()

  // A new agent, here and on the node; an empty task says so.
  await ui.press({ key: 'new-local' })
  await ui.press({ key: 'start' })
  expect(await ui.find({ type: 'Text', text: /Write the task first/ })).toBeDefined()
  await ui.press({ key: 'cancel' })
  await ui.press({ key: 'new-office' })
  await ui.press({ key: 'model' })
  await ui.press({ key: 'effort' })
  await ui.input({ key: 'task', text: 'fix -- the "tests"' })
  expect(did('run', 'office', '--model', 'haiku', '--effort', 'low', '--', 'fix -- the "tests"')).toBe(true)

  // Background agent: its conversation, open in this terminal, stop on the second press.
  await ui.press({ key: 'office-abc12345-x' })
  expect(await ui.find({ type: 'Text', text: /all done/ })).toBeDefined()
  await ui.press({ key: 'open' })
  expect(ran.some(one => one.isTerminal && one.argv[2] === 'attach' && one.argv[4] === 'abc12345')).toBe(true)
  await ui.press({ key: 'stop' })
  expect(did('stop')).toBe(false)
  await ui.press({ key: 'stop' })
  expect(did('stop', 'office', 'abc12345')).toBe(true)

  // A session open elsewhere: a copy, or sent to a node.
  await ui.press({ key: 'local-local-1' })
  expect(await ui.find({ key: 'stop' })).toBeUndefined()
  await ui.press({ key: 'open' })
  expect(did('open', 'local', '--resume', 'local-1', '--copy')).toBe(true)
  await ui.press({ key: 'send-office' })
  expect(did('send', 'office', 'local-1')).toBe(true)
  await ui.unmount()
})

test('a nodes:NAME subagent is answered by the agent on the node', async ($, on) => {
  const ran: string[][] = []
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    ran.push(argv)
    const noFolder = argv[2] === 'run' && argv.includes('/here')
    const stdout = argv[2] === 'agents' ? JSON.stringify(ROWS)
      : argv[2] === 'logs' ? 'Which branch?'
      : argv[2] === 'run' || argv[2] === 'continue' ? 'Started on office: agent abc12345 (account work)' : ''
    return { value: { exitCode: noFolder ? 1 : 0, stdout: noFolder ? '' : stdout, stderr: noFolder ? 'no folder /here on this computer' : '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('clock.now', () => ({ value: 5 }))
  on('ui.status', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [{ id: 'a1', description: 'fix it', type: 'nodes:office', status: 'running', kind: 'local_agent', taskStatus: 'running', label: '', startTime: 1, cwd: '/here', tokenCount: 0 }] }) as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))

  const step = async (turnId: string, text: string) => {
    await $.turn.start({ turnId, text, agentId: 'a1' })
    const stream = $.turn.step({ turnId, index: 0, model: 'm', messageCount: 1, agentId: 'a1' })
    let answer = ''
    for await (const chunk of stream) if (chunk.kind === 'text') answer += chunk.text
    return answer
  }
  const answer = await step('t1', 'model: opus\neffort: high\nFix it')
  expect(answer).toContain('Which branch?')
  expect(answer).toContain('waiting for you')
  const runs = ran.filter(argv => argv[2] === 'run')
  // The folder of this computer first, then the node's own.
  expect(runs.length).toBe(2)
  expect(runs[1]).toEqual(['ccaccounts', 'node', 'run', 'office', '--name', 'Fix it', '--model', 'opus', '--effort', 'high', '--', 'Fix it'])

  await step('t2', 'The main one')
  expect(ran.some(argv => argv[2] === 'continue' && argv[4] === 'abc12345' && argv[6] === 'The main one')).toBe(true)
})

test('SendMessage reaches agents on a node by their ID, and nobody else', async ($, on) => {
  const ran: string[][] = []
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    ran.push(argv)
    const isBad = argv.includes('refuse this')
    const stdout = argv[2] === 'agents' ? JSON.stringify(ROWS) : ''
    return { value: { exitCode: isBad ? 1 : 0, stdout, stderr: isBad ? 'it is gone' : '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('clock.now', () => ({ value: 5 }))
  on('ui.status', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [] }))
  on('tool.run', () => ({ result: { success: false, message: 'from the engine' } }) as never)
  const send = async (to: string, message: string) => JSON.stringify(await $.tool.call({ tool: 'SendMessage', to, message } as never))
  const sent = () => ran.filter(argv => argv[2] === 'continue').length

  expect(await send('abc12345', 'The main one')).toContain('Delivered to agent abc12345 on office')
  expect(ran.some(argv => argv.join(' ') === 'ccaccounts node continue office abc12345 -- The main one')).toBe(true)
  expect(await send('abc12345', 'refuse this')).toContain('Not delivered')
  expect(sent()).toBe(2)
  expect(await send('someone', 'hello')).toContain('from the engine')
  expect(await send('abcdef99', 'hello')).toContain('from the engine')
  expect(sent()).toBe(2)
})

// A hook's own time is limited, and awaiting another hook's read spends it: each has to wait in a call of its own.
test('subagents that wait for the same read wait in calls', { timeoutMs: 30000 }, async ($, on) => {
  let reads = 0
  let naps = 0
  let started = 0
  on('process.run', async (_, e) => {
    const argv = [...e.argv]
    if (argv[0] === 'sleep') naps += argv[1] === '0.5' ? 1 : 0
    if (argv[0] === 'sleep' || argv[2] === 'agents') await new Promise<void>(resolve => setTimeout(resolve, 50))
    if (argv[2] === 'agents') reads += 1
    const rows = reads === 3 ? [] : [1, 2, 3].map(i => ({ node: 'office', id: `abc${i}`, name: 'x', state: reads > 25 ? 'done' : 'working', cwd: '/w', sessionId: `s${i}` }))
    const stdout = argv[0] === 'sh' ? 'office|me@box|work|~/code\n' : argv[2] === 'agents' ? JSON.stringify(rows) : argv[2] === 'logs' ? 'REPORT' : argv[2] === 'run' ? `agent abc${++started}` : ''
    return { value: { exitCode: 0, stdout, stderr: argv[2] === 'agents' && !rows.length ? '! office: no route' : '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('clock.now', () => ({ value: 5 }))
  on('ui.status', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [1, 2, 3].map(i => ({ id: `a${i}`, description: 'x', type: 'nodes:office', status: 'running', kind: 'local_agent', taskStatus: 'running', label: '', startTime: 1, cwd: '/here', tokenCount: 0 })) }) as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  const answers = await Promise.all([1, 2, 3].map(async i => {
    await $.turn.start({ turnId: `t${i}`, text: `task ${i}`, agentId: `a${i}` })
    let answer = ''
    for await (const chunk of $.turn.step({ turnId: `t${i}`, index: 0, model: 'm', messageCount: 1, agentId: `a${i}` })) if (chunk.kind === 'text') answer += chunk.text
    return answer
  }))
  for (const answer of answers) expect(answer).toContain('REPORT')
  for (const answer of answers) expect(answer).toContain(': done')
  expect(naps > 0).toBe(true)
})

test('a subagent whose agent cannot start on the node is refused', async ($, on) => {
  const ran: string[][] = []
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    ran.push(argv)
    const isBad = argv[2] === 'run' && argv.includes('/untrusted')
    const stdout = argv[2] === 'agents' ? JSON.stringify(ROWS) : argv[2] === 'logs' ? 'Which branch?' : argv[2] === 'run' ? 'Started on office: agent abc12345 (account work)' : ''
    return { value: { exitCode: isBad ? 1 : 0, stdout: isBad ? '' : stdout, stderr: isBad ? 'Workspace not trusted' : '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('clock.now', () => ({ value: 5 }))
  on('ui.status', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [{ id: 'a1', description: 'fix it', type: 'nodes:office', status: 'running', kind: 'local_agent', taskStatus: 'running', label: '', startTime: 1, cwd: '/here', tokenCount: 0 }] }) as never)
  on('agent.spawn', () => ({ model: 'm', agentId: 'a1' }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  const spawn = (prompt: string) => $.agent.spawn({ subagentType: 'nodes:office', prompt, description: 'fix it', parentModel: 'm', background: true, fork: false, cwd: '/here' } as never)

  const refused = await spawn('dir: /untrusted\nFix it')
  expect(refused.deny).toContain('Nothing started on office: Workspace not trusted')

  const started = await spawn('Fix it')
  expect(started.agentId).toBe('a1')
  expect(ran.filter(argv => argv[2] === 'run').at(-1)).toEqual(['ccaccounts', 'node', 'run', 'office', '--name', 'fix it', '--dir', '/here', '--', 'Fix it'])
  const runs = ran.filter(argv => argv[2] === 'run').length
  await $.turn.start({ turnId: 't1', text: 'Fix it', agentId: 'a1' })
  let answer = ''
  for await (const chunk of $.turn.step({ turnId: 't1', index: 0, model: 'm', messageCount: 1, agentId: 'a1' })) if (chunk.kind === 'text') answer += chunk.text
  expect(answer).toContain('Which branch?')
  // The agent that started with the subagent answers: no second one.
  expect(ran.filter(argv => argv[2] === 'run').length).toBe(runs)
})
