import { describe, expect, it } from 'vitest'
import { priceRupees, toBundle, toPaise, toTcEvent, toVenue, UNKNOWN_VENUE, venueOf } from './events'

const wire = {
  id: 'bot-ev-1',
  title: 'Sunday Sketch',
  description: 'Bring a pencil.',
  community: { id: 'c1', name: 'Sketchers' },
  venue: { id: 'v1', name: 'The Loft', areaName: 'Indiranagar', address: '12 Main Rd', lat: 12.97, lng: 77.64 },
  startsAt: '2026-10-18T11:00:00.000Z',
  dayLabel: 'Sun',
  timeLabel: '4:30 PM',
  pricePaise: 49950,
  status: 'on_sale' as const,
  levelLabel: 'All levels',
  category: 'creative',
  categoryLabel: 'Creative',
  tags: ['Social'],
  beginnerFriendly: true,
}

describe('toTcEvent', () => {
  it('maps a server event with no mock entry', () => {
    const e = toTcEvent(wire)
    expect(e).toMatchObject({ id: 'bot-ev-1', title: 'Sunday Sketch', price: 499.5, dayLabel: 'Sun', timeLabel: '4:30 PM', venueId: 'v1', categoryLabel: 'Creative', whatToExpect: 'Bring a pencil.' })
    expect(e.capacity - e.going).toBeGreaterThan(0)
    expect(e.attendees).toEqual([])
  })
  it('treats missing or zero price as free', () => {
    expect(toTcEvent({ ...wire, pricePaise: 0 }).price).toBe(0)
    expect(toTcEvent({ ...wire, pricePaise: null }).price).toBe(0)
    expect(priceRupees(undefined)).toBe(0)
    expect(priceRupees(-5)).toBe(0)
  })
  it('sold_out reads as full', () => {
    const e = toTcEvent({ ...wire, status: 'sold_out' })
    expect(e.capacity - e.going).toBe(0)
  })
  it('survives missing optional fields', () => {
    const e = toTcEvent({ id: 'x', title: 'Bare' })
    expect(e.tags).toEqual([])
    expect(e.price).toBe(0)
    expect(e.venueId).toBe('')
  })
  it('lets the server win over a mock entry but keeps the mock extras', () => {
    const base = toTcEvent({ id: 'bot-ev-1', title: 'Old' })
    const mock = { ...base, hostId: 'h1', capacity: 10, going: 4, price: 100 }
    const e = toTcEvent(wire, mock)
    expect(e.title).toBe('Sunday Sketch')
    expect(e.price).toBe(499.5)
    expect(e.hostId).toBe('h1')
    expect(e.going).toBe(4)
    expect(toTcEvent({ ...wire, status: 'sold_out' }, mock).going).toBe(10)
  })
})

describe('money and venues', () => {
  it('round-trips paise without float dust', () => {
    expect(toPaise(499.5)).toBe(49950)
    expect(toPaise(0.29)).toBe(29)
    expect(toPaise(0)).toBe(0)
  })
  it('maps and defaults the venue', () => {
    expect(toVenue(wire.venue)).toMatchObject({ id: 'v1', name: 'The Loft', areaName: 'Indiranagar', area: '12 Main Rd', lat: 12.97 })
    expect(toVenue(null)).toBe(UNKNOWN_VENUE)
    expect(toBundle({ id: 'a', title: 'b' }).venue).toBe(UNKNOWN_VENUE)
    expect(venueOf({ venueId: 'nope' })).toBe(UNKNOWN_VENUE)
  })
})
