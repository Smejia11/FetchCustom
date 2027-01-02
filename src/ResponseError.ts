export class ResponseError extends Error {
  response: Response;
  status: number;
  statusText: string;
  url: string;
  headers: Record<string, string>;
  body?: any;
  timestamp: string;
  /**
   * What went wrong, as the `error.type` of OpenTelemetry: the HTTP status
   * (`'404'`) or, when there was no response, `NetworkError`, `TimeoutError`,
   * `AbortError`, `SecurityError`, `DOMException` or `RequestError`.
   */
  type: string;
  constructor(
    message: string,
    res: Response,
    options?: { type?: string; cause?: unknown },
  ) {
    super(
      message,
      options && 'cause' in options ? { cause: options.cause } : {},
    );
    this.type = options?.type ?? String(res.status);
    this.name = 'ResponseError';
    this.response = res;
    this.status = res.status ?? 500;
    this.statusText = res.statusText ?? 'Unknown_ERROR';
    this.url = res.url ?? 'Unknown_URL';
    this.headers = ResponseError.serializeHeaders(res.headers);
    this.body = res.body;
    this.timestamp = new Date().toISOString();
  }
  static serializeHeaders(headers: Headers): Record<string, string> {
    const obj: Record<string, string> = {};
    headers.forEach((value, key) => {
      obj[key] = value;
    });
    return obj;
  }

  toStringResponseError(): string {
    // The body of a response is an unread stream, which has no useful text form.
    const hasPrintableBody =
      this.body != null && !(this.body instanceof ReadableStream);
    const bodyLine = hasPrintableBody
      ? `
            Body: ${JSON.stringify(this.body)}`
      : '';
    return `${this.name}: ${this.message}
            Status: ${this.status} ${this.statusText}
            URL: ${this.url}
            Headers: ${JSON.stringify(this.headers)}${bodyLine}
            Timestamp: ${this.timestamp}`;
  }
}
