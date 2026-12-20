import { createServer } from 'node:http';
import { config } from './config.js';
import { attachWebSocketServer } from './websocketHandler.js';

const httpServer = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/health') {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  response.end('Not found');
});

const websocketServer = attachWebSocketServer(httpServer);
httpServer.listen(config.port, config.host, () => {
  console.log(`WinterChat backend listening on ${config.host}:${config.port}`);
  if (config.authMode === 'offline') {
    console.warn('WinterChat is using open offline authentication; usernames are not verified.');
  }
});

const shutdown = () => {
  void websocketServer.close();
  httpServer.close(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
