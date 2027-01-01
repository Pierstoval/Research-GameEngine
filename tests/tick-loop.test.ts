import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertValidTickInterval, MockClock, TickLoop} from '../index.ts';
import {advance, deferred} from './helpers.ts';

const ignore = () => undefined;

test('tick interval validation', () => {
    for (const valid of [0, 0.5, 1, 1000]) {
        assert.doesNotThrow(() => assertValidTickInterval(valid));
    }

    for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '10', null, undefined, true, []]) {
        assert.throws(() => assertValidTickInterval(invalid), /Tick interval/, 'accepted '+String(invalid));
    }
});

test('loop refuses invalid intervals', () => {
    assert.throws(() => new TickLoop(async () => undefined, ignore, -5), /Tick interval/);

    const loop = new TickLoop(async () => undefined, ignore, 10);
    assert.throws(() => loop.updateInterval(Number.NaN), /Tick interval/);
    assert.equal(loop.intervalInMs, 10);
});

test('loop does not tick before it is started nor after it is stopped', async () => {
    const clock = new MockClock();
    let ticks = 0;
    const loop = new TickLoop(async () => { ticks++; }, ignore, 5, clock);

    assert.equal(loop.isStarted, false);
    await advance(clock, loop, 5, 3);
    assert.equal(ticks, 0);
    assert.equal(clock.timerCount, 0);

    loop.start();
    assert.equal(loop.isStarted, true);
    await advance(clock, loop, 5, 3);
    loop.stop();
    assert.equal(loop.isStarted, false);
    assert.equal(ticks, 3);
    assert.equal(clock.timerCount, 0);

    await advance(clock, loop, 5, 3);
    assert.equal(ticks, 3);
});

test('loop can be stopped several times and started again', async () => {
    const clock = new MockClock();
    let ticks = 0;
    const loop = new TickLoop(async () => { ticks++; }, ignore, 5, clock);

    loop.stop();
    loop.start();
    loop.stop();
    loop.stop();
    loop.start();
    assert.equal(clock.timerCount, 1);
    await advance(clock, loop, 5, 2);
    loop.stop();

    assert.equal(ticks, 2);
});

test('a started loop with no interval never ticks, until it gets one', async () => {
    const clock = new MockClock();
    let ticks = 0;
    const loop = new TickLoop(async () => { ticks++; }, ignore, 0, clock);

    loop.start();
    assert.equal(loop.isStarted, true);
    assert.throws(() => loop.start(), /already started/);
    assert.equal(clock.timerCount, 0);
    await advance(clock, loop, 1000);
    assert.equal(ticks, 0);

    loop.updateInterval(5);
    await advance(clock, loop, 5, 2);
    assert.equal(ticks, 2);

    loop.updateInterval(0);
    assert.equal(clock.timerCount, 0);
    await advance(clock, loop, 5, 2);
    loop.stop();
    assert.equal(ticks, 2);
});

test('changing the interval of a started loop changes its pace', async () => {
    const clock = new MockClock();
    const tickedAt: number[] = [];
    const loop = new TickLoop(async () => { tickedAt.push(clock.now()); }, ignore, 1000, clock);

    loop.start();
    await advance(clock, loop, 40);
    assert.deepEqual(tickedAt, []);

    // The new interval is counted from the change.
    loop.updateInterval(5);
    await advance(clock, loop, 5, 3);
    loop.stop();

    assert.deepEqual(tickedAt, [45, 50, 55]);
    assert.equal(clock.timerCount, 0);
});

test('changing the interval of a stopped loop does not start it', async () => {
    const clock = new MockClock();
    let ticks = 0;
    const loop = new TickLoop(async () => { ticks++; }, ignore, 10, clock);

    loop.updateInterval(5);
    await advance(clock, loop, 5, 3);
    assert.equal(ticks, 0);
    assert.equal(loop.intervalInMs, 5);

    loop.start();
    await advance(clock, loop, 5, 3);
    loop.stop();
    assert.equal(ticks, 3);
});

test('a tick that is still running makes the next ones skipped', async () => {
    const clock = new MockClock();
    const gate = deferred();
    let started = 0;
    let finished = 0;
    const loop = new TickLoop(async () => {
        started++;
        await gate.promise;
        finished++;
    }, ignore, 5, clock);

    loop.start();
    clock.advance(5);
    clock.advance(5);
    clock.advance(5);
    assert.equal(started, 1);
    assert.equal(finished, 0);

    gate.resolve();
    await loop.idle();
    assert.equal(finished, 1);

    await advance(clock, loop, 5);
    loop.stop();
    assert.equal(started, 2);
    assert.equal(finished, 2);
});

test('several intervals elapsed at once give a single tick', async () => {
    const clock = new MockClock();
    let ticks = 0;
    const loop = new TickLoop(async () => { ticks++; }, ignore, 5, clock);

    loop.start();
    await advance(clock, loop, 50);
    loop.stop();

    assert.equal(ticks, 1);
});

test('loop reports failures and keeps ticking', async () => {
    const clock = new MockClock();
    const errors: unknown[] = [];
    let ticks = 0;
    const loop = new TickLoop(
        () => {
            ticks++;
            if (ticks === 1) {
                // Not even a promise: the callback fails before returning one.
                throw new Error('synchronous');
            }

            return ticks === 2 ? Promise.reject(new Error('asynchronous')) : Promise.resolve();
        },
        error => errors.push(error),
        5,
        clock,
    );

    loop.start();
    await advance(clock, loop, 5, 3);
    loop.stop();

    assert.deepEqual(errors.map(error => (error as Error).message), ['synchronous', 'asynchronous']);
    assert.equal(ticks, 3);
});

test('idle resolves when no tick is running', async () => {
    const clock = new MockClock();
    const loop = new TickLoop(async () => undefined, ignore, 5, clock);

    await loop.idle();
    loop.start();
    await loop.idle();
    loop.stop();
    await loop.idle();
});

test('loop uses the timers of the runtime by default', async () => {
    const tickedTwice = deferred();
    let ticks = 0;
    const loop = new TickLoop(async () => {
        ticks++;
        if (ticks === 2) {
            tickedTwice.resolve();
        }
    }, ignore, 1);

    loop.start();
    await tickedTwice.promise;
    loop.stop();
    await loop.idle();

    assert.equal(ticks, 2);
});
