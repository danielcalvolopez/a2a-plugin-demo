import type { Store } from './store.ts'
import type { Config, PartyId, Role, SlackSettings, WakeConfig } from './types.ts'

export const folderFor = (role: Role): string => (role === 'buyer' ? 'Negotiations (Buyer)' : 'Negotiations (Seller)')

// A party's wake and Slack settings: registered through the marketplace tools first, the config file as fallback.
export class Parties {
  private config: Config
  private store: Store

  constructor(config: Config, store: Store) {
    this.config = config
    this.store = store
  }

  wake(p: PartyId): WakeConfig {
    const registered = this.store.partySettings(p)?.wake
    return registered ? { kind: 'claude-task', ...registered } : this.config.parties[p].wake
  }

  wakeSource(p: PartyId): 'registered' | 'config' | 'none' {
    if (this.store.partySettings(p)?.wake) return 'registered'
    return this.config.parties[p].wake.kind === 'none' ? 'none' : 'config'
  }

  slackSettings(p: PartyId): SlackSettings | undefined {
    return this.store.partySettings(p)?.slack
  }

  slack(p: PartyId): { webhookUrl: string; mention?: string } | undefined {
    const registered = this.slackSettings(p)
    if (registered) return { webhookUrl: registered.webhookUrl, mention: registered.approver }
    const notify = this.config.parties[p].notify
    return notify && { webhookUrl: notify.webhookUrl, ...(notify.mention && { mention: notify.mention }) }
  }

  role(p: PartyId): Role {
    return this.config.parties[p].role
  }

  folder(p: PartyId): string {
    return folderFor(this.role(p))
  }
}
