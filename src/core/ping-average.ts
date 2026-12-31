// Running mean and variance of our round trips (Welford). Murmur does not measure a client's
// ping: it hands on what the client reports in its own Ping messages.
export class PingAverage {
  count = 0;
  mean = 0;
  private squares = 0;

  add(ms: number): void {
    // The system clock moved between the ping and its answer
    if (ms < 0) return;
    this.count++;
    const off = ms - this.mean;
    this.mean += off / this.count;
    this.squares += off * (ms - this.mean);
  }

  get variance(): number {
    return this.count ? this.squares / this.count : 0;
  }
}
