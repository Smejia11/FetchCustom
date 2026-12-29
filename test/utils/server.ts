import EventEmitter from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export default class TestServer extends EventEmitter.EventEmitter {
  server: http.Server<typeof http.IncomingMessage, typeof http.ServerResponse>;
  hostname: string;
  nextResponseHandler: any;
  failuresBeforeSuccess: number = 0;
  requestCount: number = 0;
  receivedBodies: string[] = [];
  constructor(hostname: string) {
    super();
    this.server = http.createServer(this.router.bind(this));
    // Node 8 default keepalive timeout is 5000ms
    // make it shorter here as we want to close server quickly at the end of tests
    this.server.keepAliveTimeout = 1000;
    this.server.on('error', (err) => {
      console.log(err.stack);
    });
    this.server.on('connection', (socket) => {
      socket.setTimeout(1500);
    });
    this.hostname = hostname || 'localhost';
  }

  async start() {
    let host = this.hostname;
    if (host.startsWith('[')) {
      // If we're trying to listen on an IPv6 literal hostname, strip the
      // square brackets before binding to the IPv6 address
      host = host.slice(1, -1);
    }

    // Port 0 picks a free port, so tests never reuse a pooled connection to a
    // server that was already stopped.
    await new Promise<void>((resolve) =>
      this.server.listen(0, host, () => resolve()),
    );
  }

  async stop() {
    const closed = new Promise<void>((resolve) =>
      this.server.close(() => resolve()),
    );
    this.server.closeAllConnections();
    await closed;
  }

  get port() {
    return (this.server.address() as AddressInfo).port;
  }

  mockResponse(responseHandler: any) {
    this.nextResponseHandler = responseHandler;
    return `http://${this.hostname}:${this.port}/mocked`;
  }

  router(request: any, res: any) {
    const p = request.url;
    this.requestCount += 1;

    if (p === '/mocked') {
      if (this.nextResponseHandler) {
        this.nextResponseHandler(res);
        this.nextResponseHandler = undefined;
      } else {
        throw new Error('No mocked response. Use ’TestServer.mockResponse()’.');
      }
    }
    if (p === '/json-type') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          test: 'json',
        }),
      );
    }

    if (p === '/json-type-400-status') {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          test: 'json',
        }),
      );
    }

    if (p === '/json-type-time-out') {
      const timer = setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'time out 5s' }));
      }, 5000);
      res.on('close', () => clearTimeout(timer));
      return;
    }

    if (p === '/flaky') {
      if (this.failuresBeforeSuccess > 0) {
        this.failuresBeforeSuccess -= 1;
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ test: 'fail' }));
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ test: 'ok' }));
    }

    if (p === '/flaky-echo') {
      let raw = '';
      request.on('data', (chunk: Buffer) => {
        raw += chunk;
      });
      request.on('end', () => {
        this.receivedBodies.push(raw);
        res.statusCode = this.failuresBeforeSuccess-- > 0 ? 500 : 200;
        res.end(raw);
      });
      return;
    }

    if (p === '/always-fails') {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ test: 'fail' }));
    }

    if (p === '/json-false') {
      res.setHeader('Content-Type', 'application/json');
      res.end('false');
    }

    if (p === '/empty') {
      res.end();
    }

    if (p === '/echo') {
      let raw = '';
      request.on('data', (chunk: Buffer) => {
        raw += chunk;
      });
      request.on('end', () => {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({ receivedBody: raw, headers: request.headers }),
        );
      });
      return;
    }
  }
}
