# Tests

Run from the project root (no dependencies needed):

```bash
node --test
# or
node --test 'test/*.test.mjs'
```

Note: on Node 22, `node --test test/` fails because a bare directory is treated as a file.

- `optimize.test.mjs`: route optimizer (`js/optimize.js`): exact vs brute force, heuristic quality and speed, time windows, unreachable legs, matrix helpers.
- `planner-save.test.mjs`: saved lists and history (`serve.py` /api/planner with `js/sync.js`), run against a copy of serve.py in a temporary folder.
- `leader.test.mjs`: leader access (n8n decision code with a fake n8n, serve.py approvals, list merge). `order.test.mjs`: reorder rules.
