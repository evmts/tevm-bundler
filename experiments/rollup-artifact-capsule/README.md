# Portable Rollup artifact capsule (experiment)

**Goal:** keep named Solidity imports in application source while a detached
JS build sees no Solidity tree or compiler. For example:

    import { Probe } from '../contracts/Probe.s.sol';

An explicit producer exports one complete, pinned capsule. A small consumer
plugin maps project-relative .sol imports to ESM wrapping createContract.
A build reads one capsule generation, not a potentially mixed set of files.
This is a first-build spike, not a production plugin or a replacement for tevm-gen.

## Try it

From this directory, with Node 24 or newer (tested on Node 24):

    node run.mjs test
    node run.mjs demo
    node run.mjs bench

These commands write original fixtures under a fresh OS temp directory. No
installs or external services. The demo executes unchanged .sol specifiers in
a source-free consumer using Node loader hooks invoking the same plugin methods.
The ABI and bytecode are hand-authored fixture values; the createContract
fixture exposes the inputs as a frozen object. There is no Solidity execution.

The prospective Rollup wiring (not run in this experiment) is:

    import { artifactCapsule } from './capsule.mjs';
    // In Rollup's plugins, with paths for the consumer project:
    artifactCapsule({
        root: '/path/to/consumer',
        file: '/path/to/consumer/artifacts.json',
        pin: { revision: 'catalog-1', compiler: 'fixture-1' },
    });

A real producer would pass the existing TEVM output (formatted ABI and optional
creation/runtime bytes) into seal(pin, entries). Entries are pairs of a
project-relative .sol path and its named exports, where each export is a
pair of the name and { humanReadableAbi, bytecode?, deployedBytecode? }.
Publish a complete capsule as one atomic file replacement and pin the compiler
settings identifier and producer revision in consumer configuration; these
labels identify a revision, not its content. The application still needs the
normal @tevm/contract runtime. The prototype does not implement the producer
integration, declarations, remappings, linked bytecode, bare package imports,
CJS, or Rollup watch/cache semantics.

## Comparison

- **Current design:** the public Rollup adapter delegates to @tevm/unplugin.
  Its buildStart configures a resolver and solc; a .sol load uses the shared
  per-entry artifact cache or compiler. A warm cache does not remove the
  compiler dependency.
- **Best current-stack delivery:** generate executable sidecars ahead of time.
  The existing tevm-gen writes adjacent TS modules; the experiment gives that
  route the benefit of already-built ESM sidecars and an extension alias, with
  no Solidity source or compiler.
- **Capsule:** no change to application import strings, one payload file,
  deterministic module names after relocation, and one snapshot per build.
  Trade-off: reads and parses every artifact even when the app imports only a few.

The benchmark times original hook setup plus ES module import and evaluation
in fresh Node processes, excluding process startup, fixture setup and parity
assertions. It compares the very same consumer program and artifact values
at each width; OS filesystem caches are not flushed. The live fixture reads
original .sol markers and substitutes precomputed artifacts with no fake
compilation delay; it is not a timing of TEVM. The sidecar path loads
pre-generated ESM, and the capsule path reads JSON and renders on request.
Payload reads/bytes count the authored hooks, not process-wide syscalls.
Tree sizes include the app and original fixture inputs only, not Node, Rollup,
producer, runtime or npm installations. Real Rollup and TEVM were not run.
