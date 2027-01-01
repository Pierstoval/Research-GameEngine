import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MockClock, NativeClock} from '../index.ts';
import {deferred} from './helpers.ts';

test('native clock follows the runtime clock and never goes backwards', () => {
    const clock = new NativeClock();

    const before = performance.now();
    const first = clock.now();
    const second = clock.now();
    const after = performance.now();

    assert.ok(before <= first && first <= second && second <= after);
});

test('native clock calls a scheduled callback repeatedly until cancelled', async () => {
    const clock = new NativeClock();
    const calledTwice = deferred();
    let calls = 0;

    const cancel = clock.setInterval(1, () => {
        calls++;
        if (calls === 2) {
            calledTwice.resolve();
        }
    });
    await calledTwice.promise;
    cancel();

    assert.equal(calls, 2);
});

test('mock clock starts at zero or at the given time', () => {
    assert.equal(new MockClock().now(), 0);
    assert.equal(new MockClock(1500).now(), 1500);
});

test('mock clock only changes when told to', () => {
    const clock = new MockClock(100);

    assert.equal(clock.now(), 100);

    clock.advance(50);
    assert.equal(clock.now(), 150);

    clock.advance(0.5);
    assert.equal(clock.now(), 150.5);

    clock.advance(0);
    assert.equal(clock.now(), 150.5);

    clock.set(20);
    assert.equal(clock.now(), 20);
});

test('mock clock refuses values that are not a finite number', () => {
    const clock = new MockClock(10);

    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        assert.throws(() => new MockClock(invalid), /Clock time/);
        assert.throws(() => clock.set(invalid), /Clock time/);
        assert.throws(() => clock.advance(invalid), /Clock time/);
    }

    assert.throws(() => clock.advance(-1), /negative duration/);
    assert.equal(clock.now(), 10);
});

test('clocks refuse intervals that are not a positive finite number', () => {
    for (const clock of [new MockClock(), new NativeClock()]) {
        for (const invalid of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
            assert.throws(() => clock.setInterval(invalid, () => undefined), /Clock interval/);
        }
    }
});

test('mock clock calls a scheduled callback once per elapsed interval', () => {
    const clock = new MockClock(100);
    const calledAt: number[] = [];
    clock.setInterval(10, () => calledAt.push(clock.now()));

    clock.advance(9);
    assert.deepEqual(calledAt, []);

    clock.advance(1);
    assert.deepEqual(calledAt, [110]);

    clock.advance(35);
    assert.deepEqual(calledAt, [110, 120, 130, 140]);
    assert.equal(clock.now(), 145);

    clock.advance(5);
    assert.deepEqual(calledAt, [110, 120, 130, 140, 150]);
});

test('mock clock calls scheduled callbacks in the order they are due', () => {
    const clock = new MockClock();
    const calls: string[] = [];
    clock.setInterval(10, () => calls.push('slow at '+clock.now()));
    clock.setInterval(4, () => calls.push('fast at '+clock.now()));
    clock.setInterval(10, () => calls.push('second slow at '+clock.now()));

    clock.advance(12);

    assert.deepEqual(calls, ['fast at 4', 'fast at 8', 'slow at 10', 'second slow at 10', 'fast at 12']);
});

test('mock clock stops calling a cancelled callback', () => {
    const clock = new MockClock();
    let calls = 0;
    const cancel = clock.setInterval(5, () => { calls++; });
    assert.equal(clock.timerCount, 1);

    clock.advance(10);
    cancel();
    cancel();
    clock.advance(50);

    assert.equal(calls, 2);
    assert.equal(clock.timerCount, 0);
});

test('mock clock supports scheduling and cancelling from inside a callback', () => {
    const clock = new MockClock();
    const calls: string[] = [];
    const cancel = clock.setInterval(5, () => {
        calls.push('once at '+clock.now());
        cancel();
        clock.setInterval(2, () => calls.push('nested at '+clock.now()));
    });

    clock.advance(10);

    assert.deepEqual(calls, ['once at 5', 'nested at 7', 'nested at 9']);
    assert.equal(clock.timerCount, 1);
});

test('mock clock jumps to a given time without calling scheduled callbacks', () => {
    const clock = new MockClock();
    const calledAt: number[] = [];
    clock.setInterval(10, () => calledAt.push(clock.now()));

    clock.advance(4);
    clock.set(1000);
    assert.deepEqual(calledAt, []);

    // Still due 6ms later, as before the jump.
    clock.advance(6);
    assert.deepEqual(calledAt, [1006]);

    clock.set(0);
    clock.advance(10);
    assert.deepEqual(calledAt, [1006, 10]);
});
