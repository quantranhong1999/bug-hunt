# Correctness bug taxonomy

What a researcher owns in its component. A finding is a defect that makes shipped code produce a wrong result, lose or corrupt data, hang, crash, leak, or break a contract under a realistic trigger. Use the category key in the `category` field.

Out of scope: security vulnerabilities (another tool covers them; put one you meet under leads, prefixed `security:`), style, naming, refactoring ideas, "missing test" on its own, and performance that is merely not optimal.

## logic — wrong result
- Inverted or incomplete conditions, wrong operator, early return that skips work, a branch that can never run.
- Boundaries: off-by-one, empty / single / maximum input, first and last page, limit 0, negative values.
- Null / None / undefined, empty and optional-value handling: an absent value read as "allowed" or as a default that changes meaning.
- Equality, hashing and ordering contracts (`equals`/`hashCode`/`compareTo`, `__eq__`/`__hash__`, comparators), sorting stability, keys of maps and sets that change.
- Text: case folding (and the default locale), Unicode normalization, charset and encoding round-trips, escaping and quoting, a value that does not parse back after it is stored.
- Time: time zones, DST, clock skew, instants vs local dates, expirations computed in the wrong unit.
- Numbers: overflow, unit mix-ups (bytes vs KiB, seconds vs millis), rounding, integer division.

## integrity — data loss or corruption
- A multi-step write without atomicity: a failure or crash between steps leaves state that nothing repairs.
- Retries that are not idempotent (duplicates), at-least-once events handled as exactly-once, ordering assumed but not guaranteed.
- Projections, indexes, counters and caches that drift from their source, or are never invalidated.
- Stored data and upgrades: old rows no longer readable, a renamed or re-cased key, a new field without a default, a migration that skips some rows, a rolling upgrade with two versions writing.
- Deletion that leaves orphans, or removes what another owner still references.

## concurrency
- Check-then-act, lost updates, read-modify-write without a version or a lock.
- Shared mutable state without synchronization, unsafe lazy initialization, iteration over a collection another thread changes.
- Async and reactive code: blocking calls on an event-loop thread (Netty, Node.js, asyncio), a cold publisher or a retried future subscribed twice (side effects run twice), a promise or coroutine never awaited, error operators or catch-alls that hide a failure (`onErrorResume`, a bare `except`, `.catch(() => {})`), a timeout that does not cancel the work, eager evaluation where laziness was meant (`Mono.just(expr)`), a subscription or task never disposed, missing back-pressure.
- Listener or callback order assumed between independent components.

## resources
- Streams, files, temp files, connections and channels not closed on every path, the error paths included.
- Unbounded collections, caches, queues and maps keyed by user input; whole blobs loaded in memory.
- Thread pools, schedulers and timers never shut down; listeners never unregistered.

## errors — error handling
- Exceptions swallowed or logged and forgotten, so the caller reports success.
- Fail-open defaults when a dependency errors; a partial batch failure reported as total success.
- The wrong error reaches the client (server error for bad input, success for a failure), or the protocol stream is left in a broken state after an error.
- Interrupt or cancellation lost (`InterruptedException`, `CancelledError`, a context cancellation ignored); retries without a limit or back-off.

## contract — contracts and interoperability
- Divergence from a spec the code claims to implement (RFC, protocol, file format).
- An implementation that breaks its interface's documented contract, or sibling implementations of one contract (in-memory and database backends, platform variants, ...) that answer differently.
- Backward compatibility of an API: removed or renamed fields, changed defaults, changed error codes.
- Configuration: a documented key ignored, a default that differs from the documentation, values not validated so a typo silently changes behaviour.

## performance — performance cliffs only
- Work that grows quadratically or worse with input a user controls, N+1 round trips in a loop, a full scan where an index or a page is expected, unbounded fan-out. Report only when ordinary data reaches the cliff.

## lifecycle
- Start-up order, health checks that report healthy while broken, shutdown that loses in-flight work, scheduled jobs that overlap or never run again after one failure.
