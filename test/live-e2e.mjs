// Real round trip against ntfy.sh: publish one status to a random test topic,
// then read it back with ?poll=1&since=latest. Two or three HTTP requests total.
// Run: node test/live-e2e.mjs
import assert from 'node:assert/strict';
import { newChannelId, buildStatus, publishStatus, topicFor } from '../js/live.js';

const base = process.env.NTFY_BASE || 'https://ntfy.sh';
const channelId = 'e2etest' + newChannelId();
const stops = [
  { token: 'aaaaaaaaaa', publicLabel: 'The Smiths', address: 'SHOULD NOT LEAK' },
  { token: 'bbbbbbbbbb', publicLabel: 'The Lees', address: 'SHOULD NOT LEAK' },
];
const status = buildStatus({ routeName: 'E2E test', stops, currentIndex: 0, state: 'at-stop', etaNextMs: 180000 });

const res = await publishStatus(channelId, status, { base, retries: 1 });
assert.equal(res.ok, true, 'publish failed: ' + JSON.stringify(res));
console.log('published', topicFor(channelId), 'id', res.id);

// ntfy.sh batches cache writes, so a read right after publish can come back
// empty. Wait a moment, and allow one retry (3 requests max in total).
let lines = [];
for (let i = 0; i < 2 && lines.length === 0; i++) {
  await new Promise((r) => setTimeout(r, 2500 * (i + 1)));
  const r = await fetch(`${base}/${topicFor(channelId)}/json?poll=1&since=latest`);
  assert.equal(r.status, 200);
  lines = (await r.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
assert.equal(lines.length, 1, 'expected exactly the latest message');
const msg = lines[0];
assert.equal(msg.event, 'message');
assert.equal(msg.id, res.id);
assert.ok(!msg.attachment, 'message must not be turned into an attachment');
const back = JSON.parse(msg.message);
assert.deepEqual(back, status);
assert.ok(!msg.message.includes('SHOULD NOT LEAK'));
console.log('read back OK; expires', msg.expires ? new Date(msg.expires * 1000).toISOString() : 'n/a',
  `(${msg.expires ? ((msg.expires - msg.time) / 3600).toFixed(1) + 'h cache' : ''})`);
