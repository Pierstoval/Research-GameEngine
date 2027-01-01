Usage:

* Run `pnpm install`
* Execute the demo with `node ./demo.ts`, `bun ./demo.ts` or `deno run ./demo.ts`
* When running, press the <kbd>+</kbd> or <kbd>-</kbd> keys to see interaction changing the engine's settings
* Press <kbd>Ctrl</kbd>+<kbd>C</kbd> to stop the engine and exit

Development:

* `pnpm check` type-checks the project
* `pnpm test` runs the tests

How it works:

* The engine executes "runs", one at a time: a start, an input or a tick. Runs never overlap.
* Each run gets its own context. Only `context.stateData` is kept between runs.
* A middleware returning `false` halts its stack. A middleware that throws aborts the whole run.
* A tick happens at every `tickInterval`, and also right after `start`, `input`, `pause` and `resume`.
  Set `tickInterval` to `0` to tick only on these manual actions.
* `context.time`, `context.deltaTime` and the automatic ticks all come from the `clock` setting, which defaults to
  the runtime's clock and timers. In automated tests, give a `MockClock`, move time with `clock.advance()`,
  then `await engine.idle()` to let the ticks it triggered finish.
* From inside a middleware, never `await` `engine.input()`, `engine.pause()` or `engine.resume()`:
  they wait for the current run to finish. Call them without `await`.
