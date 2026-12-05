import { startServer } from '../src/server.ts'
import { call, connect, testConfig } from '../test/helpers.ts'

const app = await startServer(testConfig({ limits: { maxMessageChars: 2000 } }))
app.waker.pause()
const a = await connect(`${app.url}/mcp/ta`, 'play-a')
const b = await connect(`${app.url}/mcp/tb`, 'play-b')

let failed = false
const step = (ok: boolean, text: string) => {
  console.log(`${ok ? '✓' : '✗'} ${text}`)
  if (!ok) failed = true
}
const refusal = async (fn: () => Promise<unknown>): Promise<string> => {
  try {
    await fn()
    return ''
  } catch (err) {
    return (err as Error).message
  }
}
const lastId = async (client: typeof a) => (await call(client, 'check_messages')).last_message_id

try {
  const first = await call(a, 'send_message', { text: 'Hello from A', last_seen_id: await lastId(a) })
  step(first.message.client_name === 'play-a', `a sends (id ${first.message.id}, client_name ${first.message.client_name})`)

  const outOfTurn = await refusal(() => call(a, 'send_message', { text: 'Again', last_seen_id: first.message.id }))
  step(outOfTurn.includes('not your turn'), `a sends again, refused: ${outOfTurn}`)

  const stale = await refusal(() => call(b, 'send_message', { text: 'Hi A', last_seen_id: null }))
  step(stale.includes('check_messages'), `b sends with stale id, refused: ${stale}`)

  const reply = { text: 'Hi A, this is B', last_seen_id: await lastId(b) }
  const second = await call(b, 'send_message', reply)
  step(second.repeated === false, `b sends with the right id (id ${second.message.id})`)

  const again = await call(b, 'send_message', reply)
  step(again.repeated === true && again.message.id === second.message.id, `b repeats the send, original returned (repeated: ${again.repeated})`)

  const tooLong = await refusal(async () =>
    call(a, 'send_message', { text: 'x'.repeat(2001), last_seen_id: await lastId(a) }),
  )
  step(tooLong.includes('too long'), `a sends 2001 chars, refused: ${tooLong}`)

  const done = await call(a, 'send_message', { text: 'Goodbye', last_seen_id: await lastId(a), done: true })
  step(done.message.done === true, `a sends done (id ${done.message.id})`)

  const view = await call(b, 'check_messages')
  step(view.closed === true, `closed: ${view.closed}`)
} catch (err) {
  step(false, `unexpected error: ${(err as Error).message}`)
}

await a.close()
await b.close()
await app.close()
process.exit(failed ? 1 : 0)
