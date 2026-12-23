// Sends COUNT events with fixed ids. Repeating a send is safe: the relay stores each id once.
const count = Number(process.env.COUNT);
const send = async (id) => {
  const res = await fetch(process.env.RELAY_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.API_TOKEN}`, 'x-event-id': id },
    body: JSON.stringify({ id }),
    signal: AbortSignal.timeout(3_000),
  });
  if (res.status !== 202) throw new Error(`HTTP ${res.status}`);
};

let repeated = 0;
for (let n = 1; n <= count; n += 1) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await send(`${process.env.PREFIX}-${n}`);
      break;
    } catch (err) {
      if (attempt === 20) throw err;
      repeated += 1;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}
console.log(`sent ${count}, repeated sends ${repeated}`);
