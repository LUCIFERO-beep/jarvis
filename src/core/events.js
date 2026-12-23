/** Tiny in-process pub/sub bus used by the API's SSE stream. */
class Bus {
  constructor() { this.clients = new Set(); this.history = []; }
  subscribe(fn) {
    this.clients.add(fn);
    return () => this.clients.delete(fn);
  }
  emit(type, payload = {}) {
    const event = { type, at: Date.now(), ...payload };
    this.history.push(event);
    if (this.history.length > 500) this.history.shift();
    for (const fn of this.clients) {
      try { fn(event); } catch { /* a dead client must not break the bus */ }
    }
    return event;
  }
  recent(n = 50) { return this.history.slice(-n); }
}

export const bus = new Bus();
