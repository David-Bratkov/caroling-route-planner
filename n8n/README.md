`carol-leader.js` is the code node of the n8n workflow `carol_leader` (table `carol_leader`). `test/leader.test.mjs` runs the same file. The owner key is in `data/leader-key.txt`; the workflow only holds its sha256.

carol_leader also signs passes for the live service: Decide (op `sign`) -> `Sign?` -> `Sign pass` (Crypto node, RSA-SHA256)
-> Reply. The private key is in that node and in `data/live-key.pem`; `live/public-key.pem` is its other half.
