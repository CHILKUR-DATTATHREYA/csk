'use strict';

let sseClients = [];

function registerClient(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*'
  });
  res.write('\n');
  sseClients.push(res);

  req.on('close', () => {
    sseClients = sseClients.filter((client) => client !== res);
  });
}

function broadcast(type, message, details = {}) {
  const payload = JSON.stringify({
    type,
    message,
    details,
    timestamp: new Date().toISOString()
  });

  sseClients = sseClients.filter((client) => {
    try {
      client.write(`data: ${payload}\n\n`);
      return true;
    } catch (_) {
      return false;
    }
  });
}

module.exports = { registerClient, broadcast };
