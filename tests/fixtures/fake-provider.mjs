import http from 'node:http';

/** Minimal OpenAI-compatible server used by the test suite. */
export async function startFakeProvider({ reply = 'Ready, Sir.', toolOnce = false } = {}) {
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'fake-1' }] }));
    }
    if (req.url === '/v1/chat/completions') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      calls++;
      const lastUser = [...body.messages].reverse().find(m => m.role === 'user')?.content || '';
      let text = reply;
      if (toolOnce && lastUser.includes('check the machine')) {
        text = lastUser.includes('TOOL RESULT')
          ? 'Tool said: ' + lastUser.replace(/\s+/g, ' ').slice(0, 60)
          : 'Working on it.\n```tool\n{"tool":"system_info","args":{}}\n```';
      } else if (toolOnce && lastUser.includes('TOOL RESULT')) {
        text = 'Tool said: ' + lastUser.slice(0, 40);
      }
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const word of text.split(/(\s+)/)) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: word } }] })}\n\n`);
        }
        res.write('data: [DONE]\n\n');
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ model: body.model, choices: [{ message: { content: text } }], usage: { total_tokens: 7 } }));
    }
    res.writeHead(404).end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { server, url: `http://127.0.0.1:${port}/v1`, close: () => new Promise(r => server.close(r)), calls: () => calls };
}
