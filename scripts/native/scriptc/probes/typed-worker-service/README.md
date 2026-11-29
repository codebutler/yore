# Typed worker ownership probe

Compiles the actual `sdk/platform/host-worker.ts` service and a mapped protocol
factory table. The runtime chooses both ids; each closure keeps its Worker URL
literal. The child answers through a real worker_threads parentPort. Releasing
the service waits for termination and aborts the owning signal.

```
SCRIPTC=/path/to/pinned/scriptc-cli
"$SCRIPTC" build scripts/native/scriptc/probes/typed-worker-service/main.ts -o /tmp/typed-workers
/tmp/typed-workers
```

Compare stdout to `expected.txt`. This tests transport/ownership and the factory
shape, not the Wren wasm runtime, painter module loading, or compiled desktop.
The desktop slice does not bind a scriptc worker implementation yet.
