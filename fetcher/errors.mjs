/** Lỗi có mã ổn định để portal dịch sang thông báo tiếng Việt. */
export class FetchError extends Error {
  /** @param {string} code @param {string} [detail] */
  constructor(code, detail = "") {
    super(detail || code);
    this.code = code;
  }
}
