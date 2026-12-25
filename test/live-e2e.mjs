// Real round trip through a public MQTT broker: publish one retained status to
// a random test channel, then open a fresh subscriber and receive it, then
// clear the retained message.
// Needs mqtt.js (not a project dependency). Run with:
//   MQTT_MODULE=/path/to/node_modules/mqtt/build/index.js node test/live-e2e.mjs
// Optional: BROKER=wss://broker.emqx.io:8084/mqtt
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { newChannelId, buildStatus, publishStatus, subscribe, closePublisher, channelFor, DEFAULT_BROKERS } from '../js/live.js';

const modPath = process.env.MQTT_MODULE || 'mqtt';
const mod = await import(modPath.startsWith('/') ? pathToFileURL(modPath).href : modPath);
const mqttImpl = typeof mod.connect === 'function' ? mod : mod.default;
const brokers = process.env.BROKER ? [process.env.BROKER] : DEFAULT_BROKERS;

const channelId = 'e2etest' + newChannelId();
const stops = [
  { token: 'aaaaaaaaaa', publicLabel: 'The Smiths', address: '1 Test St' },
  { token: 'bbbbbbbbbb', publicLabel: 'The Lees', address: '2 Test St' },
  { token: 'cccccccccc', publicLabel: 'The Third', address: 'SHOULD NOT LEAK' },
];
const status = buildStatus({ routeName: 'E2E test', stops, currentIndex: 0, state: 'traveling', etaNextMs: 180000 });

const t0 = Date.now();
const res = await publishStatus(channelId, status, { mqttImpl, brokers, retries: 1 });
assert.equal(res.ok, true, 'publish failed: ' + JSON.stringify(res));
console.log(`published retained to ${(await channelFor(channelId)).topic} via ${brokers[0]} in ${Date.now() - t0}ms`);

// A brand new subscriber (separate connection) must get it from the retained store.
const t1 = Date.now();
const states = [];
const got = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => { unsub(); reject(new Error('no retained message within 15s; states ' + states)); }, 15000);
  const unsub = subscribe(channelId, (s) => { clearTimeout(timer); unsub(); resolve(s); }, { mqttImpl, brokers, onState: (s) => states.push(s) });
});
assert.deepEqual(got, status);
assert.ok(!JSON.stringify(got).includes('SHOULD NOT LEAK'));
console.log(`fresh subscriber received retained status in ${Date.now() - t1}ms; states ${states.join(' > ')}`);

// Clean up: an empty retained payload deletes the retained message.
const { topic } = await channelFor(channelId);
const c = mqttImpl.connect(brokers[0], { reconnectPeriod: 0, connectTimeout: 8000 });
await new Promise((resolve) => {
  c.on('connect', () => c.publish(topic, '', { qos: 1, retain: true }, () => resolve()));
  c.on('error', () => resolve());
  setTimeout(resolve, 8000);
});
c.end(true);
closePublisher();
console.log('OK');
process.exit(0);
