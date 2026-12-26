// Shares the run between the leader's planner (David's phone) and the run helper's phone (Tim):
// both write the run progress (marks, times, the chosen next house and the newest Undo steps) to
// the n8n carol_leader workflow's "lead" row. The newest change wins; the reply says when the
// server took it. Live status for families still goes out through js/live.js on both phones.
import { call } from './access.js';

const MAX_TRACK = 52000; // n8n takes a progress call up to 60000 characters
const KEEP_HISTORY = 20;

/** A copy of the run small enough to send, with the newest Undo steps that fit. */
export function shareTrack(track) {
  if (!track || typeof track !== 'object') return track;
  const out = { ...track };
  if (Array.isArray(track.history)) {
    out.history = track.history.slice(-KEEP_HISTORY);
    const size = () => JSON.stringify(out).length;
    while (out.history.length > 1 && size() > MAX_TRACK) out.history.shift();
    if (size() > MAX_TRACK) out.history = [];
  }
  return out;
}

/** One phone's link to the shared run on the server. */
export function createRunShared({ secret, channelId, send = call, onEnded = () => {} }) {
  let chain = Promise.resolve();
  const api = async (body, opts) => {
    const d = await send({ ...body, secret }, opts);
    if (d && d.ok === true && d.state === 'removed') { onEnded(); throw new Error('removed'); }
    if (!d || d.ok !== true || d.state !== 'approved') throw new Error((d && (d.error || d.state)) || 'refused');
    return d;
  };
  return {
    /** Send this phone's run. Resolves { accepted, at }; accepted false means a newer change is on the server. */
    push(track, changedAt) {
      const job = chain.then(async () => {
        const d = await api({ a: 'progress', channelId, track: shareTrack(track), changedAgoMs: Math.max(0, Date.now() - changedAt) }, { signal: AbortSignal.timeout(8000) });
        return { accepted: d.accepted === true, at: Number(d.at) || 0 };
      });
      chain = job.catch(() => {});
      return job;
    },
    /** The newest saved list and this channel's run progress. Resolves { at, track, latest, now }. */
    pull() {
      const job = chain.then(async () => {
        const d = await api({ a: 'get' }, { signal: AbortSignal.timeout(8000) });
        const p = d.progress && d.progress[channelId];
        return { ...(p ? { at: Number(p.at) || 0, track: p.track } : {}), latest: d.latest || null, now: Number(d.now) || 0 };
      });
      chain = job.catch(() => {});
      return job;
    },
  };
}
