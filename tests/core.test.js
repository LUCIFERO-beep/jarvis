import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-core-'));
process.env.JARVIS_DATA_DIR = dir;
process.env.JARVIS_QUIET = '1';

const { sessions, memories, agents, audit } = await import('../src/memory/store.js');
const { parseToolCall } = await import('../src/core/orchestrator.js');

test('sessions persist messages and title themselves', () => {
  const s = sessions.create('New session', 'main');
  sessions.maybeTitle(s.id, 'Plan my week around the launch on Friday');
  sessions.addMessage(s.id, 'user', 'hello');
  sessions.addMessage(s.id, 'assistant', 'hi');
  const msgs = sessions.messages(s.id);
  assert.equal(msgs.length, 2);
  assert.match(sessions.get(s.id).title, /Plan my week/);
  sessions.remove(s.id);
  assert.equal(sessions.get(s.id), null);
});

test('semantic memory ranks the relevant note first', () => {
  memories.add({ text: 'The user films videos on Sundays with a Sony camera' });
  memories.add({ text: 'Deployment uses GitHub Actions and Fly.io' });
  memories.add({ text: 'Preferred language for replies is English' });
  const hits = memories.search('when do I film videos', 3);
  assert.ok(hits.length > 0);
  assert.match(hits[0].text, /film/);
});

test('built-in agents exist and custom agents can be removed', () => {
  const list = agents.list();
  assert.ok(list.length >= 9);
  assert.ok(list.some(a => a.id === 'coding'));
  const a = agents.create({ name: 'Tester', role: 'QA', system: 'test' });
  assert.ok(agents.update(a.id, { name: 'Tester 2' }).name === 'Tester 2');
  assert.equal(agents.remove(a.id), true);
  assert.equal(agents.remove('main'), false);
});

test('audit log records events', () => {
  const before = audit.count();
  audit.log('test.event', { ok: true });
  assert.equal(audit.count(), before + 1);
});

test('tool calls are parsed from fenced and bare blocks', () => {
  const fenced = 'Here you go.\n```tool\n{"tool":"shell","args":{"command":"dir"}}\n```';
  assert.deepEqual(parseToolCall(fenced).call, { tool: 'shell', args: { command: 'dir' } });
  const bare = '{"tool":"fs_read","args":{"path":"C:/x.txt"}}';
  assert.equal(parseToolCall(bare).call.tool, 'fs_read');
  assert.equal(parseToolCall('just prose'), null);
  assert.equal(parseToolCall('{"not":"a tool"}'), null);
});
