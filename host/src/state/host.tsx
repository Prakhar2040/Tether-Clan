import { createContext, useContext, useMemo } from 'react'
import type { ReactNode } from 'react'
import { communities } from '@app/data/community'
import { people } from '@shared/mock'
import type { Community, Person } from '@shared/types'

// Who is signed in, and which room they are looking at. The console is kept to
// one community on purpose: Dice District Regulars, run as its owner (Robin).
// The other communities still exist for the member app; the console never
// shows them.

interface HostValue {
  community: Community
  owner: Person | undefined
}

const HostContext = createContext<HostValue | null>(null)

const HOST_COMMUNITY_ID = 'dice-district-regulars'

export function HostProvider({ children }: { children: ReactNode }) {
  const value = useMemo<HostValue>(() => {
    const community = communities[HOST_COMMUNITY_ID]
    return { community, owner: people[community.ownerIds[0]] }
  }, [])

  return <HostContext.Provider value={value}>{children}</HostContext.Provider>
}

export function useHostCommunity(): HostValue {
  const ctx = useContext(HostContext)
  if (!ctx) throw new Error('useHostCommunity must be used inside HostProvider')
  return ctx
}
