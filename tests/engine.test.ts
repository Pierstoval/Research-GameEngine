import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {MiddlewareInterface, RunningState, StateContext} from '../index.ts';
import {CallbackMiddleware, DEFAULT_TICK_INTERVAL_MS, Engine, MockClock, StackMiddleware} from '../index.ts';
import {advance, deferred, yieldToOthers} from './helpers.ts';

test('start state is copied into the state data', async () => {
    const startState = {hp: 10};
    let seen: unknown;
    const engine = new Engine({
        tickInterval: 0,
        startState,
        middlewares: {start: [new CallbackMiddleware(context => {
            seen = context.stateData['hp'];
            context.stateData['hp'] = 5;
        })]},
    });

    await engine.start();
    await engine.stop();

    assert.equal(seen, 10);
    assert.equal(startState.hp, 10);
    assert.equal(engine.state, "stopped");
    assert.equal(engine.stateData.hp, 5);
});

test('default tick interval is applied, zero disables automatic ticks', async () => {
    const clock = new MockClock();
    let ticks = 0;
    const counting = {clock, middlewares: {tick: [new CallbackMiddleware(() => { ticks++; })]}};

    const automatic = new Engine(counting);
    await automatic.start();
    ticks = 0;
    await advance(clock, automatic, DEFAULT_TICK_INTERVAL_MS, 4);
    await automatic.stop();
    assert.equal(ticks, 4);

    ticks = 0;
    const manual = new Engine({...counting, tickInterval: 0});
    await manual.start();
    await advance(clock, manual, 1000);
    await manual.stop();
    assert.equal(ticks, 1);
    assert.equal(clock.timerCount, 0);
});

test('the given middleware arrays are left untouched', () => {
    const tick: MiddlewareInterface[] = [];
    const settings = {middlewares: {tick}};

    new Engine(settings);
    new Engine(settings);

    assert.equal(tick.length, 0);
});

test('invalid tick intervals are rejected', async () => {
    for (const invalid of [-100, Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.throws(() => new Engine({tickInterval: invalid}), /Tick interval/);
    }

    const engine = new Engine({
        tickInterval: 0,
        middlewares: {input: [new CallbackMiddleware(context => { context.newSettings.tickInterval = -100; })]},
    });
    await engine.start();
    await assert.rejects(engine.input('x'), /Tick interval/);
    assert.equal(engine.tickInterval, 0);
    await engine.stop();
});

test('new settings are applied before the tick of the run', async () => {
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {
            input: [new CallbackMiddleware(context => { context.newSettings.tickInterval = 50; })],
            tick: [new CallbackMiddleware((context, engine) => {
                seen.push(engine.tickInterval);
                if (context.lastInput === 'x') {
                    context.newSettings.tickInterval = 70;
                }
            })],
        },
    });
    const seen: number[] = [];

    await engine.start();
    await engine.input('x');
    assert.deepEqual(seen, [0, 50]);
    assert.equal(engine.tickInterval, 70);
    await engine.stop();
});

test('ticks never overlap', async () => {
    const clock = new MockClock();
    const gate = deferred();
    let started = 0;
    let active = 0;
    let max = 0;
    const engine = new Engine({
        tickInterval: 5,
        clock,
        middlewares: {tick: [new CallbackMiddleware(async () => {
            started++;
            active++;
            max = Math.max(max, active);
            if (started === 2) {
                await gate.promise;
            }
            active--;
        })]},
    });

    await engine.start();
    clock.advance(5);
    clock.advance(5);
    clock.advance(5);
    await yieldToOthers();
    assert.equal(started, 2);
    assert.equal(active, 1);

    gate.resolve();
    await engine.idle();
    await advance(clock, engine, 5);
    await engine.stop();

    assert.equal(started, 3);
    assert.equal(max, 1);
});

test('a failing automatic tick is reported and does not stop the loop', async () => {
    const clock = new MockClock();
    const errors: unknown[] = [];
    let ticks = 0;
    const engine = new Engine({
        tickInterval: 10,
        clock,
        onError: error => errors.push(error),
        middlewares: {tick: [new CallbackMiddleware(() => {
            ticks++;
            if (ticks === 2) {
                throw new Error('boom');
            }
        })]},
    });

    await engine.start();
    await advance(clock, engine, 10, 3);
    await engine.stop();

    assert.deepEqual(errors.map(error => (error as Error).message), ['boom']);
    assert.equal(ticks, 4);
});

test('concurrent inputs are each handled with their own context', async () => {
    const seen: unknown[] = [];
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {
            input: [new CallbackMiddleware(async context => {
                const before = context.lastInput;
                await yieldToOthers();
                seen.push([before, context.lastInput]);
            })],
            tick: [new CallbackMiddleware(context => { seen.push(context.lastInput); })],
        },
    });

    await engine.start();
    seen.length = 0;
    await Promise.all([engine.input('A'), engine.input('B')]);
    await engine.stop();

    assert.deepEqual(seen, [['A', 'A'], 'A', ['B', 'B'], 'B']);
});

test('a failing input leaves nothing behind', async () => {
    const seen: unknown[] = [];
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {
            input: [new CallbackMiddleware(context => {
                context.newSettings.tickInterval = 50;
                throw new Error('invalid');
            })],
            tick: [new CallbackMiddleware(context => { seen.push([context.lastInput, {...context.newSettings}]); })],
        },
    });

    await engine.start();
    seen.length = 0;
    await assert.rejects(engine.input('bad'), /invalid/);
    await engine.pause();
    await engine.stop();

    assert.deepEqual(seen, [[null, {}]]);
    assert.equal(engine.tickInterval, 0);
});

test('returning false halts the stack but not the tick', async () => {
    const calls: string[] = [];
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {
            input: [
                new StackMiddleware([new CallbackMiddleware(() => { calls.push('validate'); return false; })]),
                new CallbackMiddleware(() => { calls.push('interact'); }),
            ],
            tick: [new CallbackMiddleware(() => { calls.push('tick'); })],
        },
    });

    await engine.start();
    calls.length = 0;
    await engine.input('x');
    await engine.stop();

    assert.deepEqual(calls, ['validate', 'tick']);
});

test('context always exposes the current running state', async () => {
    const states: RunningState[] = [];
    const record = new CallbackMiddleware(context => { states.push(context.runningState); });
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {
            start: [record],
            input: [new CallbackMiddleware(async (context, engine) => {
                await engine.stop();
                states.push(context.runningState);
            })],
            tick: [record],
        },
    });

    await engine.start();
    await engine.pause();
    await engine.resume();
    await engine.input('stop');

    // No tick follows the input, as the engine was stopped by it.
    assert.deepEqual(states, ['running', 'running', 'paused', 'running', 'stopped']);
});

test('lifecycle is enforced', async () => {
    let starts = 0;
    let fail = true;
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {start: [new CallbackMiddleware(() => {
            starts++;
            if (fail) {
                throw new Error('start failed');
            }
        })]},
    });

    await assert.rejects(engine.input('early'), /only accepts input/);
    await assert.rejects(engine.pause(), /only be paused/);
    await assert.rejects(engine.resume(), /only be resumed/);

    await assert.rejects(engine.start(), /start failed/);
    assert.equal(engine.state, 'uninitialized');

    fail = false;
    await engine.start();
    assert.equal(starts, 2);
    await assert.rejects(engine.start(), /more than once/);

    await engine.pause();
    await assert.rejects(engine.pause(), /only be paused/);
    await engine.resume();

    await engine.stop();
    await assert.rejects(engine.stop(), /already stopped/);
    await assert.rejects(engine.input('late'), /only accepts input/);
});

test('a stopped engine cannot be made to tick again', async () => {
    const clock = new MockClock();
    let ticks = 0;
    const engine = new Engine({tickInterval: 0, clock, middlewares: {tick: [new CallbackMiddleware(() => { ticks++; })]}});

    await engine.start();
    await engine.stop();
    ticks = 0;
    engine.updateSettings({tickInterval: 10});
    await advance(clock, engine, 10, 6);

    assert.equal(ticks, 0);
    assert.equal(clock.timerCount, 0);
});

test('time information is given to the middlewares', async () => {
    const clock = new MockClock(1000);
    const seen: Array<[number, number]> = [];
    const engine = new Engine({
        tickInterval: 0,
        clock,
        middlewares: {tick: [new CallbackMiddleware(context => { seen.push([context.time, context.deltaTime]); })]},
    });

    await engine.start();
    clock.advance(30);
    await engine.input('x');
    await engine.stop();

    assert.deepEqual(seen, [[1000, 0], [1030, 30]]);
});

test('engine can be created without any setting', async () => {
    const engine = new Engine();

    assert.equal(engine.state, 'uninitialized');
    assert.equal(engine.tickInterval, DEFAULT_TICK_INTERVAL_MS);

    await engine.start();
    assert.equal(engine.state, 'running');
    await engine.input('anything');
    await engine.pause();
    assert.equal(engine.state, 'paused');
    await engine.resume();
    assert.equal(engine.state, 'running');
    await engine.stop();
    assert.equal(engine.state, 'stopped');
});

test('a null start state gives empty state data', async () => {
    let seen: unknown;
    const engine = new Engine({
        tickInterval: 0,
        startState: null,
        middlewares: {start: [new CallbackMiddleware(context => { seen = context.stateData; })]},
    });

    await engine.start();
    await engine.stop();

    assert.deepEqual(seen, {});
});

test('state data is kept between runs, the rest of the context is not', async () => {
    const contexts: StateContext[] = [];
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {
            input: [new CallbackMiddleware(context => {
                context.stateData['count'] = ((context.stateData['count'] as number|undefined) ?? 0) + 1;
            })],
            tick: [new CallbackMiddleware(context => { contexts.push(context); })],
        },
    });

    await engine.start();
    await engine.input('a');
    await engine.input('b');
    await engine.stop();

    const [first, second, third] = contexts as [StateContext, StateContext, StateContext];
    assert.equal(third.stateData['count'], 2);
    assert.equal(first.stateData, third.stateData);
    assert.notEqual(second, third);
    assert.notEqual(second.newSettings, third.newSettings);
    assert.deepEqual([first.lastInput, second.lastInput, third.lastInput], [null, 'a', 'b']);
});

test('start runs start middlewares once, then one tick, with the same context', async () => {
    const calls: Array<[string, StateContext]> = [];
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {
            start: [new CallbackMiddleware(context => { calls.push(['start', context]); })],
            input: [new CallbackMiddleware(context => { calls.push(['input', context]); })],
            tick: [new CallbackMiddleware(context => { calls.push(['tick', context]); })],
        },
    });

    await engine.start();
    await engine.stop();

    assert.deepEqual(calls.map(([name]) => name), ['start', 'tick']);
    assert.equal(calls[0]?.[1], calls[1]?.[1]);
});

test('settings requested by a start middleware are applied before the loop starts', async () => {
    const clock = new MockClock();
    let ticks = 0;
    const engine = new Engine({
        tickInterval: 1000,
        clock,
        middlewares: {
            start: [new CallbackMiddleware(context => { context.newSettings.tickInterval = 5; })],
            tick: [new CallbackMiddleware(() => { ticks++; })],
        },
    });

    await engine.start();
    ticks = 0;
    await advance(clock, engine, 5, 4);
    await engine.stop();

    assert.equal(engine.tickInterval, 5);
    assert.equal(ticks, 4);
});

test('an engine stopped by a start middleware never ticks', async () => {
    const clock = new MockClock();
    let ticks = 0;
    const engine = new Engine({
        tickInterval: 5,
        clock,
        middlewares: {
            start: [new CallbackMiddleware(async (_context, engine) => { await engine.stop(); })],
            tick: [new CallbackMiddleware(() => { ticks++; })],
        },
    });

    await engine.start();
    await advance(clock, engine, 5, 6);

    assert.equal(engine.state, 'stopped');
    assert.equal(ticks, 0);
    assert.equal(clock.timerCount, 0);
});

test('an engine stopped before being started cannot be started', async () => {
    const engine = new Engine({tickInterval: 0});

    await engine.stop();

    await assert.rejects(engine.start(), /more than once/);
    assert.equal(engine.state, 'stopped');
});

test('a failing first tick still leaves the engine started', async () => {
    let fail = true;
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {tick: [new CallbackMiddleware(() => {
            if (fail) {
                throw new Error('first tick failed');
            }
        })]},
    });

    await assert.rejects(engine.start(), /first tick failed/);
    assert.equal(engine.state, 'running');

    fail = false;
    await engine.input('still works');
    await engine.stop();
});

test('input accepts strings, records and null', async () => {
    const seen: unknown[] = [];
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {input: [new CallbackMiddleware(context => { seen.push(context.lastInput); })]},
    });
    const record = {key: '+', nested: {value: 1}};

    await engine.start();
    await engine.input('text');
    await engine.input(record);
    await engine.input(null);
    await engine.stop();

    assert.deepEqual(seen, ['text', record, null]);
    assert.equal(seen[1], record);
});

test('inputs are accepted while paused', async () => {
    const seen: unknown[] = [];
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {input: [new CallbackMiddleware(context => { seen.push([context.lastInput, context.runningState]); })]},
    });

    await engine.start();
    await engine.pause();
    await engine.input('while paused');
    await engine.stop();

    assert.deepEqual(seen, [['while paused', 'paused']]);
});

test('automatic ticks continue while paused', async () => {
    const clock = new MockClock();
    const states: RunningState[] = [];
    const engine = new Engine({
        tickInterval: 5,
        clock,
        middlewares: {tick: [new CallbackMiddleware(context => { states.push(context.runningState); })]},
    });

    await engine.start();
    await engine.pause();
    states.length = 0;
    await advance(clock, engine, 5, 3);
    await engine.stop();

    assert.deepEqual(states, ['paused', 'paused', 'paused']);
});

test('an input sent during the start waits for it to finish', async () => {
    const calls: string[] = [];
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {
            start: [new CallbackMiddleware(async () => {
                await yieldToOthers();
                calls.push('start');
            })],
            input: [new CallbackMiddleware(() => { calls.push('input'); })],
            tick: [new CallbackMiddleware(() => { calls.push('tick'); })],
        },
    });

    const started = engine.start();
    const sent = engine.input('early');
    await Promise.all([started, sent]);
    await engine.stop();

    assert.deepEqual(calls, ['start', 'tick', 'input', 'tick']);
});

test('inputs waiting when the engine stops are dropped', async () => {
    const seen: unknown[] = [];
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {input: [new CallbackMiddleware(async (context, engine) => {
            seen.push(context.lastInput);
            await yieldToOthers();
            if (context.lastInput === 'stop') {
                await engine.stop();
            }
        })]},
    });

    await engine.start();
    await Promise.all([engine.input('first'), engine.input('stop'), engine.input('dropped'), engine.input('dropped too')]);

    assert.deepEqual(seen, ['first', 'stop']);
});

test('a failing input does not block the ones that follow', async () => {
    const seen: unknown[] = [];
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {input: [new CallbackMiddleware(context => {
            if (context.lastInput === 'bad') {
                throw new Error('rejected input');
            }

            seen.push(context.lastInput);
        })]},
    });

    await engine.start();
    const results = await Promise.allSettled([engine.input('a'), engine.input('bad'), engine.input('b')]);
    await engine.stop();

    assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected', 'fulfilled']);
    assert.deepEqual(seen, ['a', 'b']);
});

test('inputs and automatic ticks never run at the same time', async () => {
    const clock = new MockClock();
    const runs: string[] = [];
    let active = 0;
    let max = 0;
    const busy = (name: string) => new CallbackMiddleware(async () => {
        runs.push(name);
        active++;
        max = Math.max(max, active);
        await yieldToOthers();
        active--;
    });
    const engine = new Engine({tickInterval: 5, clock, middlewares: {input: [busy('input')], tick: [busy('tick')]}});

    await engine.start();
    runs.length = 0;

    // Everything is requested at once: three inputs, and the automatic tick that becomes due meanwhile.
    const inputs = [engine.input('first'), engine.input('second')];
    clock.advance(5);
    inputs.push(engine.input('third'));
    await Promise.all(inputs);
    await engine.idle();
    await engine.stop();

    assert.equal(max, 1);
    assert.deepEqual(runs, ['input', 'tick', 'input', 'tick', 'tick', 'input', 'tick']);
});

test('a middleware can send an input without awaiting it', async () => {
    const seen: unknown[] = [];
    let followUp: Promise<void>|undefined;
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {input: [new CallbackMiddleware((context, engine) => {
            seen.push(context.lastInput);
            if (context.lastInput === 'first') {
                followUp = engine.input('follow-up');
            }
        })]},
    });

    await engine.start();
    await engine.input('first');
    await followUp;
    await engine.stop();

    assert.deepEqual(seen, ['first', 'follow-up']);
});

test('a middleware can pause the engine without awaiting it', async () => {
    const states: RunningState[] = [];
    let paused: Promise<void>|undefined;
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {
            input: [new CallbackMiddleware((_context, engine) => { paused = engine.pause(); })],
            tick: [new CallbackMiddleware(context => { states.push(context.runningState); })],
        },
    });

    await engine.start();
    states.length = 0;
    await engine.input('pause');
    await paused;
    await engine.stop();

    // The tick of the input run, then the tick requested by the pause.
    assert.deepEqual(states, ['paused', 'paused']);
});

test('a halted tick stack still gets its settings applied', async () => {
    const calls: string[] = [];
    const engine = new Engine({
        tickInterval: 0,
        middlewares: {tick: [
            new CallbackMiddleware(context => {
                calls.push('first');
                context.newSettings.tickInterval = 300;

                return false;
            }),
            new CallbackMiddleware(() => { calls.push('second'); }),
        ]},
    });

    await engine.start();
    await engine.stop();

    assert.deepEqual(calls, ['first']);
    assert.equal(engine.tickInterval, 300);
});

test('update settings changes the pace of a running engine', async () => {
    const clock = new MockClock();
    let ticks = 0;
    const engine = new Engine({tickInterval: 0, clock, middlewares: {tick: [new CallbackMiddleware(() => { ticks++; })]}});

    await engine.start();
    ticks = 0;

    engine.updateSettings({});
    assert.equal(engine.tickInterval, 0);

    engine.updateSettings({tickInterval: 5});
    await advance(clock, engine, 5, 3);
    assert.equal(ticks, 3);

    engine.updateSettings({tickInterval: 0});
    await advance(clock, engine, 5, 3);
    assert.equal(ticks, 3);

    assert.throws(() => engine.updateSettings({tickInterval: Number.NaN}), /Tick interval/);
    assert.equal(engine.tickInterval, 0);
    await engine.stop();
});

test('update settings before the start only records the interval', async () => {
    const clock = new MockClock();
    let ticks = 0;
    const engine = new Engine({tickInterval: 0, clock, middlewares: {tick: [new CallbackMiddleware(() => { ticks++; })]}});

    engine.updateSettings({tickInterval: 5});
    await advance(clock, engine, 5, 3);
    assert.equal(ticks, 0);
    assert.equal(clock.timerCount, 0);

    await engine.start();
    ticks = 0;
    await advance(clock, engine, 5, 3);
    await engine.stop();
    assert.equal(ticks, 3);
});

test('failing automatic ticks are logged by default', async (t) => {
    const clock = new MockClock();
    const logged = t.mock.method(console, 'error', () => undefined);
    let ticks = 0;
    const engine = new Engine({
        tickInterval: 5,
        clock,
        middlewares: {tick: [new CallbackMiddleware(() => {
            ticks++;
            if (ticks === 2) {
                throw new Error('logged failure');
            }
        })]},
    });

    await engine.start();
    await advance(clock, engine, 5, 3);
    await engine.stop();

    assert.equal(ticks, 4);
    assert.equal(logged.mock.callCount(), 1);
    assert.match(String(logged.mock.calls[0]?.arguments[1]), /logged failure/);
});

test('manual ticks report their failure to the caller, not to the error handler', async () => {
    const errors: unknown[] = [];
    let fail = false;
    const engine = new Engine({
        tickInterval: 0,
        onError: error => errors.push(error),
        middlewares: {tick: [new CallbackMiddleware(() => {
            if (fail) {
                throw new Error('tick failed');
            }
        })]},
    });

    await engine.start();
    fail = true;
    await assert.rejects(engine.input('x'), /tick failed/);
    await assert.rejects(engine.pause(), /tick failed/);
    assert.equal(engine.state, 'paused');
    await assert.rejects(engine.resume(), /tick failed/);
    await engine.stop();

    assert.deepEqual(errors, []);
});

test('delta time is measured from the previous tick, whatever triggered it', async () => {
    const clock = new MockClock();
    const deltas: Array<[string, number]> = [];
    const engine = new Engine({
        tickInterval: 0,
        clock,
        middlewares: {
            input: [new CallbackMiddleware(context => { deltas.push(['input', context.deltaTime]); })],
            tick: [new CallbackMiddleware(context => { deltas.push(['tick', context.deltaTime]); })],
        },
    });

    await engine.start();
    clock.advance(20);
    await engine.pause();
    clock.advance(40);
    await engine.input('x');
    await engine.stop();

    assert.deepEqual(deltas, [['tick', 0], ['tick', 20], ['input', 40], ['tick', 40]]);
});

test('time of a run does not change while the run is in progress', async () => {
    const clock = new MockClock();
    const seen: Array<[number, number]> = [];
    const engine = new Engine({
        tickInterval: 0,
        clock,
        middlewares: {
            input: [new CallbackMiddleware(context => {
                clock.advance(500);
                seen.push([context.time, context.deltaTime]);
            })],
            tick: [new CallbackMiddleware(context => { seen.push([context.time, context.deltaTime]); })],
        },
    });

    await engine.start();
    seen.length = 0;
    clock.advance(10);
    await engine.input('x');
    await engine.input('y');
    await engine.stop();

    assert.deepEqual(seen, [[10, 10], [10, 10], [510, 500], [510, 500]]);
});

test('the native clock is used by default', async () => {
    const times: number[] = [];
    const engine = new Engine({tickInterval: 0, middlewares: {tick: [new CallbackMiddleware(context => { times.push(context.time); })]}});

    const before = performance.now();
    await engine.start();
    await engine.stop();

    assert.ok((times[0] ?? -1) >= before && (times[0] ?? Infinity) <= performance.now());
});

test('automatic ticks get the time and the delta of the clock', async () => {
    const clock = new MockClock(100);
    const seen: Array<[number, number]> = [];
    const engine = new Engine({
        tickInterval: 5,
        clock,
        middlewares: {tick: [new CallbackMiddleware(context => { seen.push([context.time, context.deltaTime]); })]},
    });

    await engine.start();
    await advance(clock, engine, 5, 2);
    await advance(clock, engine, 12);
    await engine.stop();

    // The last step covers two intervals: they give a single tick, whose delta covers the whole step.
    assert.deepEqual(seen, [[100, 0], [105, 5], [110, 5], [122, 12]]);
});

test('idle waits for every requested run', async () => {
    const clock = new MockClock();
    const runs: unknown[] = [];
    const engine = new Engine({
        tickInterval: 5,
        clock,
        middlewares: {
            input: [new CallbackMiddleware(async (context, engine) => {
                await yieldToOthers();
                runs.push(context.lastInput);
                if (context.lastInput === 'first') {
                    void engine.input('requested meanwhile');
                }
            })],
            tick: [new CallbackMiddleware(async () => {
                await yieldToOthers();
                runs.push('tick');
            })],
        },
    });

    await engine.idle();
    await engine.start();
    runs.length = 0;

    void engine.input('first');
    clock.advance(5);
    await engine.idle();
    await engine.stop();
    await engine.idle();

    assert.deepEqual(runs, ['first', 'tick', 'tick', 'requested meanwhile', 'tick']);
});

test('the timers of the runtime are used by default', async () => {
    const tickedThreeTimes = deferred();
    let ticks = 0;
    const engine = new Engine({
        tickInterval: 1,
        middlewares: {tick: [new CallbackMiddleware(() => {
            ticks++;
            if (ticks === 3) {
                tickedThreeTimes.resolve();
            }
        })]},
    });

    await engine.start();
    await tickedThreeTimes.promise;
    await engine.stop();
    await engine.idle();

    assert.equal(ticks, 3);
});
