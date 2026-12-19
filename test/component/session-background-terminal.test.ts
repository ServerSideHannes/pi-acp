import test from 'node:test'
import assert from 'node:assert/strict'
import { PiAcpSession } from '../../src/acp/session.js'
import { TERMINAL_WIDGET_KEY } from '../../src/pi-rpc/terminal-relay-extension.js'
import { FakeAgentSideConnection, FakePiRpcProcess, asAgentConn } from '../helpers/fakes.js'

const tick = () => new Promise(resolve => setTimeout(resolve, 20))

function setup() {
  const proc = new FakePiRpcProcess()
  const conn = new FakeAgentSideConnection()
  new PiAcpSession({
    sessionId: 's1',
    cwd: process.cwd(),
    mcpServers: [],
    proc: proc as any,
    conn: asAgentConn(conn),
    fileCommands: []
  })
  const relay = (...events: unknown[]) =>
    proc.emit({
      type: 'extension_ui_request',
      id: 'w',
      method: 'setWidget',
      widgetKey: TERMINAL_WIDGET_KEY,
      widgetLines: events.map(e => JSON.stringify(e))
    })
  const start = () =>
    proc.emit({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: { command: 'sleep 60' } })
  const handoff = () =>
    proc.emit({
      type: 'tool_execution_end',
      toolCallId: 't1',
      isError: false,
      result: {
        content: [{ type: 'text', text: 'so far\n\n[moved to background process proc_1]' }],
        details: { _backgroundTerminal: true }
      }
    })
  const meta = () =>
    conn.updates
      .map(u => (u as any).update)
      .filter(u => u.toolCallId === 't1' && u.sessionUpdate === 'tool_call_update')
      .map(u => ({ status: u.status, ...u._meta }))
  return { proc, relay, start, handoff, meta }
}

test('background terminal: the card stays running, streams the job output and closes on its exit', async () => {
  const { relay, start, handoff, meta } = setup()
  start()
  handoff()
  await tick()
  const atHandoff = meta().at(-1)
  assert.equal(atHandoff?.status, 'completed')
  assert.equal(atHandoff?.terminal_exit, undefined)
  assert.equal(atHandoff?.terminal_output, undefined, 'the agent-facing notice stays out of the terminal')

  relay({ toolCallId: 't1', data: 'later\n' })
  relay({ toolCallId: 't1', exit: { code: null, signal: 'SIGTERM' } })
  relay({ toolCallId: 't1', data: 'after exit\n' })
  await tick()
  const after = meta().slice(-2)
  assert.deepEqual(after[0].terminal_output, { terminal_id: 't1', data: 'later\n' })
  assert.deepEqual(after[1].terminal_exit, { terminal_id: 't1', exit_code: null, signal: 'SIGTERM' })
})

test('background terminal: an exit relayed before the tool call ends closes the card once it ends', async () => {
  const { relay, start, handoff, meta } = setup()
  start()
  relay({ toolCallId: 't1', exit: { code: 0, signal: null } })
  await tick()
  assert.equal(
    meta().some(m => m.terminal_exit),
    false
  )
  handoff()
  await tick()
  assert.deepEqual(meta().at(-1)?.terminal_exit, { terminal_id: 't1', exit_code: 0, signal: null })
})

test('background terminal: pi exiting closes open terminals', async () => {
  const { proc, start, handoff, meta } = setup()
  start()
  handoff()
  proc.emitExit(1)
  await tick()
  assert.deepEqual(meta().at(-1)?.terminal_exit, { terminal_id: 't1', exit_code: null, signal: 'SIGHUP' })
})

test('background terminal: events for unknown tool calls and other widgets are ignored', async () => {
  const { proc, relay, meta } = setup()
  relay({ toolCallId: 't1', data: 'x' })
  proc.emit({ type: 'extension_ui_request', id: 'w', method: 'setWidget', widgetKey: 'other', widgetLines: ['{}'] })
  proc.emit({
    type: 'extension_ui_request',
    id: 'w',
    method: 'setWidget',
    widgetKey: TERMINAL_WIDGET_KEY,
    widgetLines: ['not json']
  })
  await tick()
  assert.deepEqual(meta(), [])
})
