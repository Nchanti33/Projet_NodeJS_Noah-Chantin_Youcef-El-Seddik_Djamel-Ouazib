// Déclarations minimales pour le module ws — @types/ws n'est pas dans les dépendances autorisées
declare module 'ws' {
  import type { IncomingMessage } from 'node:http';
  import type { Server } from 'node:http';

  export class WebSocket {
    static readonly OPEN: number;
    readyState: number;
    send(data: string): void;
    close(code?: number, reason?: string): void;
    on(event: 'message', listener: (data: Buffer | string) => void): this;
    on(event: 'close', listener: () => void): this;
  }

  export class WebSocketServer {
    constructor(options: { server: Server; path?: string });
    on(event: 'connection', listener: (ws: WebSocket, req: IncomingMessage) => void): this;
  }
}
