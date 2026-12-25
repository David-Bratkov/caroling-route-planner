// "Read link" step of the carol_leader workflow: where one short map link points to.
// The "Follow link" step before it asks Google once and never follows a redirect by itself, so the
// only addresses ever fetched are the two short-link hosts allowed in carol-leader.js.
function linkReply(r) {
  const headers = (r && r.headers) || {};
  const to = String(headers.location || headers.Location || '').slice(0, 3000);
  if (/^https:\/\/(maps\.app\.goo\.gl\/|goo\.gl\/maps\/)[A-Za-z0-9_-]{4,64}(\?[^\s#]*)?$/.test(to)) return { ok: true, state: 'approved', next: to.split('?')[0] };
  if (/^https:\/\/((www|maps)\.)?google\.com\/maps[/?]/.test(to) || /^https:\/\/maps\.google\.com\/(maps)?\?/.test(to)) return { ok: true, state: 'approved', url: to };
  return { ok: false, error: 'bad link' };
}
// n8n part
return [{ json: linkReply($input.first().json) }];
