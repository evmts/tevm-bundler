# RequireJS release capsules

Keep tevm-sol! imports while serving precompiled contract namespaces as static AMD
assets. The build groups contracts used together under a 24 KiB decoded JSON
budget, with oversize records alone. RequireJS can cache shards; the app's
createContract factory runs only for requested resources. No runtime compiler,
Node filesystem, or fromText in the AMD client.

From this directory, using Node only:

    node run.mjs test
    node run.mjs demo
    node run.mjs bench

Emit assets with node build.mjs artifacts.json out-dir r42. Input is precompiled
JSON, not Solidity. A minimal input is:

    [{"id":"contracts/Counter.sol","group":"home","contracts":[["Counter",{"name":"Counter","humanReadableAbi":["function count() view returns (uint256)"]}]]}]

Use normalized resource IDs and exact [export name, createContract config] pairs;
optional artifacts supplies the corresponding module export. In RequireJS point
baseUrl or paths at the emitted files and provide an AMD @tevm/contract module.
Then require(['tevm-sol!contracts/Counter.sol'], ({ Counter }) => console.log(Counter.abi)).
Choose a fresh release label whenever an asset changes. Pin the boot script and
keep old shards available to old documents. Compiler export and runtime packaging
are not implemented here.

Single is the per-resource AOT control. Eager is a one-bundle AOT control.
Measured timings include local disk and AMD evaluation in fresh Node realms with
warm OS caches (11 warmups, then 30 samples/cell). Payloads are synthetic, runtime
is a stub, and the AMD host is not RequireJS or a browser. Counts include boot but
exclude the common contract runtime. The network model is not a timing: RTT *
(1 + ceil(artifact scripts / slots)) + gzip bytes / rate. The high-latency and
multiplexed scenarios use 150 ms/6 slots/125 B/ms and 30 ms/100 slots/1250 B/ms.
