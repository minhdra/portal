export class FetchError extends Error {
  constructor(code: string, detail?: string);
  code: string;
}
