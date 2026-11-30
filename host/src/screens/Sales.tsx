import { useEffect, useState } from 'react'
import { useHostCommunity } from '../state/host'
import { salesFor } from '../lib/sales'
import type { Sale } from '../lib/sales'
import { ChartIcon } from '../components/icons'
import { DoorDenied, fetchDoor, hostUserId } from '../api/door'
import type { DoorTicket } from '../api/door'

interface Buyer {
  personId: string
  name: string
  tickets: number
  scanned: number
}

/* One line per person, from the server's tickets: how many they bought and how many
 * went through the door. Host-only on the server, like the door itself. */
function buyersFrom(tickets: DoorTicket[]): Buyer[] {
  const by = new Map<string, Buyer>()
  for (const t of tickets) {
    const b = by.get(t.personId) ?? { personId: t.personId, name: t.name, tickets: 0, scanned: 0 }
    b.tickets += 1
    if (t.scannedAt) b.scanned += 1
    by.set(t.personId, b)
  }
  return [...by.values()].sort((a, b) => b.tickets - a.tickets || a.name.localeCompare(b.name))
}

type Load =
  | { kind: 'loading' }
  | { kind: 'ok'; buyers: Buyer[]; tickets: number }
  | { kind: 'error'; message: string }

/* A buyer list is never faked: if the server cannot answer, the row says so. */
function Buyers({ eventId, as, run }: { eventId: string; as: string | undefined; run: boolean }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' })

  useEffect(() => {
    const ctl = new AbortController()
    setLoad({ kind: 'loading' })
    fetchDoor(eventId, as, ctl.signal)
      .then((v) => setLoad({ kind: 'ok', buyers: buyersFrom(v.tickets), tickets: v.tickets.length }))
      .catch((e) => {
        if (ctl.signal.aborted) return
        setLoad({
          kind: 'error',
          message:
            e instanceof DoorDenied
              ? e.message
              : 'The server could not be reached, so the buyers cannot be shown.',
        })
      })
    return () => ctl.abort()
  }, [eventId, as])

  if (load.kind !== 'ok' || load.buyers.length === 0) {
    const note =
      load.kind === 'loading' ? 'Loading buyers…' : load.kind === 'error' ? load.message : 'No tickets sold.'
    return (
      <div className="s-buyers">
        <span className="s-buyers-note">{note}</span>
      </div>
    )
  }

  return (
    <div className="s-buyers">
      <span className="s-buyers-head">
        {load.buyers.length} buyer{load.buyers.length === 1 ? '' : 's'} · {load.tickets} ticket
        {load.tickets === 1 ? '' : 's'}
      </span>
      <ul className="s-buyers-list">
        {load.buyers.map((b) => (
          <li key={b.personId}>
            <span className="s-buyer-name">{b.name}</span>
            <span className="s-buyer-n">
              {b.tickets} ticket{b.tickets === 1 ? '' : 's'}
            </span>
            <span className={b.scanned > 0 ? 's-buyer-door in' : 's-buyer-door'}>
              {b.scanned > 0
                ? b.tickets > 1
                  ? `${b.scanned} of ${b.tickets} came`
                  : 'came'
                : run
                  ? 'not scanned'
                  : ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Night({
  p,
  currency,
  open,
  onToggle,
  as,
}: {
  p: Sale
  currency: (n: number) => string
  open: boolean
  onToggle: () => void
  as: string | undefined
}) {
  return (
    <>
    <div
      className={open ? 's-row s-row-btn open' : 's-row s-row-btn'}
      role="button"
      tabIndex={0}
      aria-expanded={open}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onToggle()
        }
      }}
    >
      <span className="row-stub">
        <span className="row-dow">{p.dow}</span>
        <span className="row-day">{p.day}</span>
        <span className="row-mon">{p.mon}</span>
      </span>

      <span className="row-text">
        <span className="row-title">{p.title}</span>
        <span className="row-meta">
          {p.venue} · {p.price === 0 ? 'Free' : `${currency(p.price)} a place`}
        </span>
      </span>

      {/* One bar, where the unfilled part is the story. */}
      <span className="s-bar-wrap">
        <span className="s-bar">
          <span
            className={p.soldOut ? 's-sold full' : 's-sold'}
            style={{ width: `${Math.round(p.fill * 100)}%` }}
          />
        </span>
        <span className="s-bar-l">
          {p.sold} of {p.capacity}
          {p.unsold > 0 ? ` · ${p.unsold} unsold` : ' · sold out'}
        </span>
      </span>

      <span className="s-money">
        <span className="s-money-n">{p.revenue === 0 ? '—' : currency(p.revenue)}</span>
        {p.forgone > 0 ? (
          <span className="s-money-l">{currency(p.forgone)} unsold</span>
        ) : p.soldOut ? (
          <span className="s-money-l good">sold out</span>
        ) : null}
      </span>
    </div>
    {open ? <Buyers eventId={p.id} as={as} run={p.run} /> : null}
    </>
  )
}

export default function Sales() {
  const { community, owner } = useHostCommunity()
  const s = salesFor(community.id)
  const as = hostUserId(owner?.id)
  const [openId, setOpenId] = useState<string | null>(null)
  const toggle = (id: string) => setOpenId((cur) => (cur === id ? null : id))
  const night = (p: Sale) => (
    <Night
      key={p.id}
      p={p}
      currency={s.currency}
      open={openId === p.id}
      onToggle={() => toggle(p.id)}
      as={as}
    />
  )

  return (
    <div className="page">
      <div className="s-head">
        <section className="s-hero">
          <span className="s-hero-h">{s.monthLabel.split(' ')[0]} revenue</span>

          <span className="s-big">{s.currency(s.monthRevenue)}</span>

          {/* What the figure is made of, in four equal columns. */}
          <div className="s-made">
            <span>
              <b>{s.monthEvents}</b> event{s.monthEvents === 1 ? '' : 's'}
            </span>
            <span>
              <b>{s.monthTickets}</b> ticket{s.monthTickets === 1 ? '' : 's'} sold
            </span>
            <span>
              <b>
                {s.monthPriceLow === s.monthPriceHigh
                  ? s.currency(s.monthPriceLow)
                  : `${s.currency(s.monthPriceLow)}–${s.monthPriceHigh}`}
              </b>
              a ticket
              {s.monthPriceLow === s.monthPriceHigh ? '' : ` (${s.currency(s.monthPerTicket)} avg)`}
            </span>
            <span>
              <b>{Math.round(s.monthFill * 100)}%</b> average fill this month
            </span>
          </div>
        </section>

      </div>

      {/* ---- Still selling ---- */}
      {s.onSale.length > 0 ? (
        <>
          <div className="section-head">
            <span className="section-title">On sale now</span>
            <span className="section-link">
              {s.onSale.reduce((n, p) => n + p.unsold, 0)} places still going
            </span>
          </div>
          <div className="panel">
            {s.onSale.map(night)}
          </div>
        </>
      ) : null}

      {/* ---- Past, as a statement ---- */}
      <div className="section-head">
        <span className="section-title">Past events</span>
        <span className="section-link">Newest first</span>
      </div>

      {s.months.length === 0 ? (
        <div className="panel">
          <div className="s-row">
            <span className="row-meta">Nothing has run yet.</span>
          </div>
        </div>
      ) : (
        s.months.map((g) => (
          <div className="s-month" key={g.key}>
            {/* A heading a month, with its total — the way a statement reads. */}
            <div className="s-month-head">
              <span className="s-month-l">{g.label}</span>
              <span className="s-month-r">
                <b>{g.revenue === 0 ? '—' : s.currency(g.revenue)}</b>
                {g.tickets} ticket{g.tickets === 1 ? '' : 's'} · {g.plans.length} night
                {g.plans.length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="panel">
              {g.plans.map(night)}
            </div>
          </div>
        ))
      )}

      <p className="roster-foot">
        <ChartIcon size={13} strokeWidth={2.2} /> Counted from the places and prices each plan
        carries. Nothing here is estimated, and nothing is deducted — what a night costs to put
        on lands with Money.
      </p>
    </div>
  )
}
