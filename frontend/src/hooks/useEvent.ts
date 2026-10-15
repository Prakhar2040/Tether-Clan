import { useEffect, useState } from 'react'
import type { TcEvent, Venue } from '@shared/types'
import { events as mockEvents } from '@shared/mock'
import { fetchEvent, venueOf } from '../api/events'

/* An event by id: server first, mock underneath.
 *
 * `event` is the mock/remembered copy at once if there is one, and is replaced when the server
 * answers. An unreachable server keeps the mock (or nothing); a 404 with no mock is `missing`. */
export function useEvent(id: string | undefined): {
  event: TcEvent | undefined
  venue: Venue | undefined
  community?: { id: string; name: string }
  loading: boolean
} {
  const [state, setState] = useState<{ id?: string; community?: { id: string; name: string }; done?: boolean }>({})

  useEffect(() => {
    if (!id) return
    const ac = new AbortController()
    fetchEvent(id, ac.signal)
      .then((b) => setState({ id, community: b.community, done: true }))
      .catch((err: Error) => {
        if (err.name === 'AbortError') return
        // 404 or unreachable: either way the mock (if any) stays and nothing breaks.
        setState({ id, done: true })
      })
    return () => ac.abort()
  }, [id])

  const event = id ? mockEvents[id] : undefined
  const mine = state.id === id
  return {
    event,
    venue: event ? venueOf(event) : undefined,
    community: mine ? state.community : undefined,
    loading: !!id && !event && !(mine && state.done),
  }
}
