import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertValidTickInterval, TickLoop} from '../index.ts';
import {sleep} from './helpers.ts';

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
    let ticks = 0;
    const loop = new TickLoop(async () => { ticks++; }, ignore, 5);

    assert.equal(loop.isStarted, false);
    await sleep(30);
    assert.equal(ticks, 0);

    loop.start();
    assert.equal(loop.isStarted, true);
    await sleep(40);
    loop.stop();
    assert.equal(loop.isStarted, false);

    const ticksWhenStopped = ticks;
    assert.ok(ticksWhenStopped > 1);
    await sleep(30);
    assert.equal(ticks, ticksWhenStopped);
});

test('loop can be stopped several times and started again', async () => {
    let ticks = 0;
    const loop = new TickLoop(async () => { ticks++; }, ignore, 5);

    loop.stop();
    loop.start();
    loop.stop();
    loop.stop();
    loop.start();
    await sleep(30);
    loop.stop();

    assert.ok(ticks > 0);
});

test('a started loop with no interval never ticks, until it gets one', async () => {
    let ticks = 0;
    const loop = new TickLoop(async () => { ticks++; }, ignore, 0);

    loop.start();
    assert.equal(loop.isStarted, true);
    assert.throws(() => loop.start(), /already started/);
    await sleep(30);
    assert.equal(ticks, 0);

    loop.updateInterval(5);
    await sleep(30);
    assert.ok(ticks > 0);

    loop.updateInterval(0);
    const ticksWhenDisabled = ticks;
    await sleep(30);
    loop.stop();
    assert.equal(ticks, ticksWhenDisabled);
});

test('changing the interval of a started loop changes its pace', async () => {
    let ticks = 0;
    const loop = new TickLoop(async () => { ticks++; }, ignore, 1000);

    loop.start();
    await sleep(40);
    assert.equal(ticks, 0);

    loop.updateInterval(5);
    await sleep(60);
    loop.stop();
    assert.ok(ticks > 3, 'expected several ticks, got '+ticks);
});

test('a tick that is still running makes the next ones skipped', async () => {
    let started = 0;
    let active = 0;
    let max = 0;
    const loop = new TickLoop(async () => {
        started++;
        active++;
        max = Math.max(max, active);
        await sleep(50);
        active--;
    }, ignore, 5);

    loop.start();
    await sleep(130);
    loop.stop();
    await sleep(60);

    assert.equal(max, 1);
    assert.ok(started >= 2 && started <= 3, 'expected 2 or 3 ticks, got '+started);
});

test('loop reports failures and keeps ticking', async () => {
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
    );

    loop.start();
    await sleep(60);
    loop.stop();

    assert.deepEqual(errors.map(error => (error as Error).message), ['synchronous', 'asynchronous']);
    assert.ok(ticks > 2);
});
