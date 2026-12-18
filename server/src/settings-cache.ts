// In-memory cache for the admin portal's runtime switches. Kept from the Go
// implementation: five seconds of staleness is short enough that an event-mode
// flip reaches every instance, while keeping the per-launch read off the DB.

const SETTINGS_CACHE_TTL_MS = 5_000;

export class SettingsCache {
  private forced = false;
  private loadedAt = 0;

  read(now = Date.now()): { value: boolean; fresh: boolean } {
    if (this.loadedAt === 0 || now - this.loadedAt > SETTINGS_CACHE_TTL_MS) {
      return { value: this.forced, fresh: false };
    }
    return { value: this.forced, fresh: true };
  }

  value(): boolean {
    return this.forced;
  }

  store(forced: boolean): void {
    this.forced = forced;
    this.loadedAt = Date.now();
  }
}
