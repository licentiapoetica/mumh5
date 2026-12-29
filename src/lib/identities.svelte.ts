import { native, type IdentitySummary } from './native.ts';

// Client certificates kept by the desktop app's main process
class Identities {
  list = $state<IdentitySummary[]>([]);
  setupDone = $state(true);
  loaded = $state(false);
  // Why the stored identities could not be read; nothing connects by itself until they are
  error = $state('');

  async refresh(): Promise<void> {
    if (!native) return;
    let r;
    try {
      r = await native.identities.list();
    } catch (e) {
      this.error = (e as Error).message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
      throw e;
    }
    this.error = '';
    this.list = r.identities;
    this.setupDone = r.setupDone;
    this.loaded = true;
  }

  get default(): IdentitySummary | undefined {
    return this.list.find(i => i.isDefault) ?? this.list[0];
  }

  byId(id: string | undefined): IdentitySummary | undefined {
    return this.list.find(i => i.id === id) ?? this.default;
  }
}

export const identities = new Identities();
identities.refresh().catch(() => { /* shown on the start screen */ });
