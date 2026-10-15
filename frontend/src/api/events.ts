import type { ActivityCategory, TcEvent, Venue } from '@shared/types'
import { events as mockEvents, venues as mockVenues } from '@shared/mock'
import { apiGet } from './client'

/* One event from the server: GET /api/events/:id.
 *
 * The mock only knows the sample events. Anything created through the API (by a
 * host, or by a simulated user) has no mock entry, so the detail, buy and ticket
 * screens read the server's row and turn it into the TcEvent they already render.
 * The server sends no seat counts and no guest list, and this client does not
 * invent any: `going` and `capacity` are only stand-ins that make the "full"
 * state follow the server's `status`.
 */

export interface WireEvent {
  id: string
  title: string
  description?: string | null
  community?: { id: string; name: string } | null
  venue?: {
    id: string
    name: string
    areaName?: string | null
    address?: string | null
    lat?: number | null
    lng?: number | null
  } | null
  startsAt?: string | null
  endsAt?: string | null
  dayLabel?: string | null
  timeLabel?: string | null
  dateLabel?: string | null
  startsInLabel?: string | null
  liveNow?: boolean | null
  pricePaise?: number | null
  currency?: 'INR'
  status?: 'on_sale' | 'sold_out' | null
  levelLabel?: string | null
  category?: string | null
  categoryLabel?: string | null
  tags?: string[] | null
  beginnerFriendly?: boolean | null
}

export interface EventBundle {
  event: TcEvent
  venue: Venue
  /** The community that runs it, when the server says so. */
  community?: { id: string; name: string }
}

/** Shown when an event has no venue (or none we know): never a crash, never invented. */
export const UNKNOWN_VENUE: Venue = {
  id: '',
  name: 'Venue to be announced',
  area: '',
  areaName: '',
  lat: 0,
  lng: 0,
  entranceNote: '',
  distanceKm: 0,
  travel: { autoMin: 0 },
}

/** The venue for an event, whatever the source: never undefined. */
export function venueOf(e: Pick<TcEvent, 'venueId'>): Venue {
  return mockVenues[e.venueId] ?? UNKNOWN_VENUE
}

export function toVenue(w: WireEvent['venue'], base?: Venue): Venue {
  if (!w) return base ?? UNKNOWN_VENUE
  const area = w.areaName ?? base?.areaName ?? ''
  return {
    ...(base ?? UNKNOWN_VENUE),
    id: w.id,
    name: w.name,
    area: w.address ?? base?.area ?? area,
    areaName: area,
    lat: w.lat ?? base?.lat ?? 0,
    lng: w.lng ?? base?.lng ?? 0,
  }
}

/** Rupees from paise; a missing or negative price reads as free. */
export const priceRupees = (paise?: number | null): number =>
  typeof paise === 'number' && paise > 0 ? paise / 100 : 0

/** Paise for a TcEvent price in rupees (rounded: no float dust). */
export const toPaise = (rupeesPrice: number): number => Math.round(rupeesPrice * 100)

/** Server row -> the TcEvent the screens use. `base` is the mock entry for the same id, if any;
 *  server fields win, the mock only fills what the server does not send. */
export function toTcEvent(w: WireEvent, base?: TcEvent): TcEvent {
  const soldOut = w.status === 'sold_out'
  const b: TcEvent = base ?? {
    id: w.id,
    title: w.title,
    category: 'social' as ActivityCategory,
    categoryLabel: 'Event',
    dayLabel: '',
    timeLabel: '',
    price: 0,
    // No seat counts cross the API; these only make `seatsLeft` agree with `status`.
    capacity: 1,
    going: soldOut ? 1 : 0,
    venueId: '',
    hostId: '',
    attendees: [],
    firstTimers: 0,
  }
  // With a mock underneath, sold_out must still read as full.
  const going = base && soldOut ? Math.max(b.going, b.capacity) : b.going
  return {
    ...b,
    going,
    id: w.id,
    title: w.title,
    category: (w.category as ActivityCategory | null | undefined) ?? b.category,
    categoryLabel: w.categoryLabel ?? b.categoryLabel,
    dayLabel: w.dayLabel ?? b.dayLabel,
    timeLabel: w.timeLabel ?? b.timeLabel,
    startsInLabel: w.startsInLabel ?? b.startsInLabel,
    liveNow: w.liveNow ?? b.liveNow,
    dateLabel: w.dateLabel ?? b.dateLabel,
    price: w.pricePaise == null ? b.price : priceRupees(w.pricePaise),
    beginnerFriendly: w.beginnerFriendly ?? b.beginnerFriendly,
    levelLabel: w.levelLabel ?? b.levelLabel,
    venueId: w.venue?.id ?? b.venueId,
    startsAt: w.startsAt ?? b.startsAt,
    endsAt: w.endsAt ?? b.endsAt,
    tags: w.tags ?? b.tags ?? [],
    whatToExpect: w.description ?? b.whatToExpect,
  }
}

export function toBundle(w: WireEvent, base?: TcEvent, baseVenue?: Venue): EventBundle {
  return {
    event: toTcEvent(w, base),
    venue: toVenue(w.venue, baseVenue),
    community: w.community ?? undefined,
  }
}

/* The screens that are not given an event (a ticket, a plan) read the shared
 * `events`/`venues` tables. A server event is written into them once seen, so
 * every screen that follows a link finds it without its own fetch. Server data
 * overlays a mock entry rather than replacing it. */
export function remember(b: EventBundle): void {
  mockEvents[b.event.id] = b.event
  if (b.venue.id) mockVenues[b.venue.id] = b.venue
}

/** An order's own summary of its event is enough to draw a ticket row for an event we never fetched. */
export function rememberFromOrder(o: {
  id: string
  title: string
  startsAt?: string
  dayLabel?: string
  timeLabel?: string
  dateLabel?: string
}): void {
  if (mockEvents[o.id]) return
  mockEvents[o.id] = toTcEvent({
    id: o.id,
    title: o.title,
    startsAt: o.startsAt,
    dayLabel: o.dayLabel,
    timeLabel: o.timeLabel,
    dateLabel: o.dateLabel,
  })
}

export async function fetchEvent(id: string, signal?: AbortSignal): Promise<EventBundle> {
  const w = await apiGet<WireEvent>(`/api/events/${encodeURIComponent(id)}`, signal)
  const b = toBundle(w, mockEvents[id], w.venue ? mockVenues[w.venue.id] : undefined)
  remember(b)
  return b
}
