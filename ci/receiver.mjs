// Test receiver: slow, answers 503 to every third call, refuses one event with 400 the first time it sees it,
// and remembers which events it accepted.
import { createServer } from 'node:http';

const accepted = new Map();
const REFUSED_ONCE = 'crash-7';
let refused = false;
let calls = 0;
let rejected = 0;

createServer(async (req, res) => {
  if (req.url === '/stats') {
    const repeats = [...accepted.values()].reduce((sum, times) => sum + times - 1, 0);
    return res.end(JSON.stringify({ calls, rejected, unique: accepted.size, repeats }));
  }
  calls += 1;
  const reject = calls % 3 === 0;
  await new Promise((resolve) => setTimeout(resolve, 200));
  if (reject) {
    rejected += 1;
    return res.writeHead(503).end();
  }
  const id = req.headers['x-webhook-id'];
  if (id === REFUSED_ONCE && !refused) {
    refused = true;
    return res.writeHead(400).end();
  }
  accepted.set(id, (accepted.get(id) ?? 0) + 1);
  res.end('ok');
}).listen(8080);
