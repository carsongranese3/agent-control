import { useEffect, useState } from 'react'
import type { Chat, Usage, UsageLimit } from '../shared/types'
import { ContextMeter } from './Context'
import { dayText, modelRows, resetText, sum, tokenText, updatedText } from './usageData'
import { useNow } from './util'

const api = window.agentControl
const PERIODS = [1, 7, 30] as const

/** The Usage page (rail, above Settings): plan limits, tokens by model, and every open chat's context, fullest first. */
export function UsagePage({ chats, onOpen }: { chats: Chat[]; onOpen(chatId: string): void }) {
  const [usage, setUsage] = useState<Usage | null>(null)
  const now = useNow()
  useEffect(() => {
    const load = () => { void api.getUsage().then(setUsage) }
    load()
    window.addEventListener('focus', load)
    const off = api.onUsageChanged(load)
    return () => { window.removeEventListener('focus', load); off() }
  }, [])
  const rows = [...chats].sort((a, b) => (b.context ?? -1) - (a.context ?? -1))
  const limits = usage?.limits
  const updated = limits?.asOf && (limits.fiveHour || limits.sevenDay) ? updatedText(limits.asOf, now) : null
  return (
    <>
      <header className="boardhead">
        <h1 id="board-h1" tabIndex={-1}>Usage</h1>
      </header>
      {!usage ? <div className="lims" aria-busy="true"><div className="card skel" /><div className="card skel" /></div> : (
        <>
          <section className="lane" aria-label="Plan limits">
            <div className="lims">
              <Limit name="5-hour limit" limit={limits?.fiveHour} now={now} />
              <Limit name="This week" limit={limits?.sevenDay} now={now} />
            </div>
            {updated && <p className="muted small num note">{updated}</p>}
          </section>
          <Tokens usage={usage} />
        </>
      )}
      <section className="lane">
        <h2>Open chats</h2>
        {rows.length === 0 ? <p className="muted note">No open chats.</p> : (
          <div className="box">
            <table className="tb chats-tb" aria-label="Open chats">
              <thead><tr><th>Chat</th><th>Project</th><th>Model</th><th>Context</th></tr></thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <th scope="row"><button className="rowopen" aria-label={`Open ${c.title}`} onClick={() => onOpen(c.id)}>{c.title}</button></th>
                    <td>{c.repo}</td>
                    <td className="mono small">{c.model ?? <span className="muted">Not known yet</span>}</td>
                    <td>{c.context !== undefined ? <ContextMeter value={c.context} /> : <span className="muted small">Not known yet</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  )
}

function Limit({ name, limit, now }: { name: string; limit?: UsageLimit; now: number }) {
  const l = limit && limit.resetsAt * 1000 > now ? limit : undefined // it may pass while the page is open
  const used = l && Math.round(l.used)
  return (
    <div className="box lim" data-level={used === undefined ? undefined : used >= 85 ? 'full' : used >= 70 ? 'high' : undefined}>
      <div className="limtop"><span className="muted">{name}</span>{l && <span className="muted small num">{resetText(l.resetsAt, now)}</span>}</div>
      {used === undefined ? <div className="limnum unknown muted">Not known yet</div> : (
        <div className="limnum num" role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={used} aria-valuetext={`${used}% used`}>
          {used}%<small>used</small>
        </div>
      )}
      <div className="bar" aria-hidden="true"><i style={{ width: `${used ?? 0}%` }} /></div>
    </div>
  )
}

function Tokens({ usage: { days, through } }: { usage: Usage }) {
  const [period, setPeriod] = useState<(typeof PERIODS)[number]>(30)
  const [model, setModel] = useState('') // '' = all
  const models = modelRows(days)
  const picked = models.some((m) => m.name === model) ? model : ''
  const shown = picked ? models.filter((m) => m.name === picked) : models
  const inPeriod = (list: number[]) => sum(list.slice(-period))
  const periodSum = sum(models.map((m) => inPeriod(m.days)))
  const max = Math.max(1, ...models.map((m) => inPeriod(m.days)))
  const total = sum(shown.map((m) => inPeriod(m.days)))
  const perDay = days.map((_, i) => sum(shown.map((m) => m.days[i])))
  const top = Math.max(1, ...perDay)
  const first = days.length - Math.max(period, 7) // Today still shows a week of bars
  const isToday = through === new Date().toLocaleDateString('en-CA') // YYYY-MM-DD, local
  const span = period !== 1 ? `in the last ${period} days` : isToday || !through ? 'today' : `on ${dayText(through)}`
  return (
    <section className="lane">
      <div className="tokhead">
        <h2>Tokens by model</h2>
        {models.length > 0 && (
          <>
            <span className="muted small"><span className="mono num total">{tokenText(total)}</span>{span}</span>
            <select className="field" aria-label="Model" value={picked} onChange={(e) => setModel(e.target.value)}>
              <option value="">All models</option>
              {models.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
            </select>
            <div className="seg" role="group" aria-label="Period">
              {PERIODS.map((p) => <button key={p} aria-pressed={period === p} onClick={() => setPeriod(p)}>{p === 1 ? (isToday ? 'Today' : 'Last day') : `${p} days`}</button>)}
            </div>
          </>
        )}
      </div>
      {!models.length ? <p className="muted note">No usage recorded yet.</p> : (
        <div className="split">
          <div className="box">
            <table className="models" aria-label="Tokens by model">
              <thead className="sr"><tr><th>Model</th><th>Share</th><th>Tokens</th><th>Percent</th></tr></thead>
              <tbody>
                {models.map((m) => (
                  <tr key={m.name} className={picked && picked !== m.name ? 'off' : undefined}>
                    <th scope="row"><span className="sw" style={{ background: m.color }} aria-hidden="true" />{m.name}</th>
                    <td className="share" aria-hidden="true"><div className="bar"><i style={{ width: `${inPeriod(m.days) / max * 100}%` }} /></div></td>
                    <td className="mono num">{tokenText(inPeriod(m.days))}</td>
                    <td className="mono num muted small">{periodSum ? Math.round(inPeriod(m.days) / periodSum * 100) : 0}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="box chartbox">
            <div className="chart" role="img" aria-label={`Tokens per day, ${picked || 'all models'}, ${dayText(days[Math.max(0, first)].date)} to ${dayText(days[days.length - 1].date)}`}>
              {days.map((d, i) => (
                <div key={d.date} className={i < first ? 'day old' : 'day'} title={`${dayText(d.date)}: ${tokenText(perDay[i])}`}>
                  <div className="stack" style={{ height: `${perDay[i] / top * 100}%` }}>
                    {models.map((m) => <i key={m.name} style={{ flexGrow: picked && picked !== m.name ? 0 : m.days[i], background: m.color }} />)}
                  </div>
                </div>
              ))}
            </div>
            <div className="axis mono num"><span>{dayText(days[Math.max(0, first)].date)}</span><span>{dayText(days[days.length - 1].date)}</span></div>
          </div>
        </div>
      )}
      {through && <p className="muted small note">Counted through {dayText(through)}.</p>}
    </section>
  )
}
