# Tests

Run from the project root (no dependencies needed):

```bash
node --test
# or
node --test 'test/*.test.mjs'
```

Note: on Node 22, `node --test test/` fails because a bare directory is treated as a file.

- `optimize.test.mjs`: route optimizer (`js/optimize.js`): exact vs brute force, heuristic quality and speed, time windows, unreachable legs, matrix helpers.
- `planner-save.test.mjs`: saved lists and history (`js/sync.js` with `js/access.js` against the real `n8n/carol-leader.js` rules and a table in memory).
- `phone.test.mjs`: phone numbers (form, server cleaning, leader lookup, and where a number must never appear).
- `run-carry-on.test.mjs`: the run screen (`js/run.js`) after Finish, when houses are added.
- `leader.test.mjs`: leader and run helper access (n8n decision code with a fake n8n, serve.py approvals, handing over houses, in a temporary folder). `run-helper.test.mjs`: the run helper's run screen and shared run sync. `order.test.mjs`: reorder rules.
