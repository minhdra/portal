/**
 * Giới hạn tần suất cửa sổ trượt, giữ trong bộ nhớ theo khoá (vd. id người dùng). Một tiến trình portal duy nhất,
 * mất khi khởi động lại: đủ để chặn lạm dụng tính năng tốn tài nguyên (không dùng làm bảo mật đăng nhập, xem ADR 0002).
 */
export class RateWindow {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Ghi một lượt; trả null nếu được phép, hoặc số giây phải chờ nếu đã quá hạn mức. */
  hit(key: string): number | null {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return Math.max(1, Math.ceil((recent[0]! + this.windowMs - t) / 1000));
    }
    recent.push(t);
    this.hits.set(key, recent);
    if (this.hits.size > 5000) this.sweep(t);
    return null;
  }

  private sweep(t: number): void {
    for (const [k, v] of this.hits) if (v.every((x) => t - x >= this.windowMs)) this.hits.delete(k);
  }
}
