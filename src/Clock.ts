/**
 * Source of the time given to the middlewares in "context.time" and "context.deltaTime",
 * and trigger of the automatic ticks.
 */
export interface Clock {
    // Current time in milliseconds. Only differences between two values are meaningful.
    now(): number;

    // Calls the callback at every interval, in milliseconds, until the returned function is called.
    setInterval(intervalInMs: number, callback: () => void): () => void;
}

/**
 * Monotonic clock and timers of the runtime (Node.js, Bun, Deno, browsers).
 * The clock is not affected by system time changes.
 */
export class NativeClock implements Clock {
    now(): number {
        return performance.now();
    }

    setInterval(intervalInMs: number, callback: () => void): () => void {
        assertValidInterval(intervalInMs);

        const timer = setInterval(callback, intervalInMs);

        return () => clearInterval(timer);
    }
}

type MockTimer = {
    readonly intervalInMs: number,
    readonly callback: () => void,
    dueAt: number,
};

/**
 * Clock for automated tests: time only changes when told to,
 * and scheduled callbacks are called synchronously while time moves forward.
 */
export class MockClock implements Clock {
    private current: number;
    private readonly timers: Set<MockTimer> = new Set();

    constructor(now: number = 0) {
        assertValidTime(now);

        this.current = now;
    }

    now(): number {
        return this.current;
    }

    // Number of callbacks currently scheduled.
    get timerCount(): number {
        return this.timers.size;
    }

    setInterval(intervalInMs: number, callback: () => void): () => void {
        assertValidInterval(intervalInMs);

        const timer: MockTimer = {intervalInMs, callback, dueAt: this.current + intervalInMs};
        this.timers.add(timer);

        return () => {
            this.timers.delete(timer);
        };
    }

    /**
     * Moves time forward, calling every scheduled callback that becomes due, in order.
     * During a callback, "now()" is the time the callback was due at.
     */
    advance(milliseconds: number): void {
        assertValidTime(milliseconds);

        if (milliseconds < 0) {
            throw new Error('Clock cannot be advanced by a negative duration, got: '+String(milliseconds));
        }

        const target = this.current + milliseconds;

        for (let timer = this.nextDueTimer(target); timer !== null; timer = this.nextDueTimer(target)) {
            this.current = timer.dueAt;
            timer.dueAt += timer.intervalInMs;
            timer.callback();
        }

        this.current = target;
    }

    /**
     * Jumps to the given time without calling any scheduled callback:
     * each of them stays due in as much time as before the jump.
     */
    set(now: number): void {
        assertValidTime(now);

        const shift = now - this.current;

        for (const timer of this.timers) {
            timer.dueAt += shift;
        }

        this.current = now;
    }

    private nextDueTimer(until: number): MockTimer|null {
        let next: MockTimer|null = null;

        // Timers are visited in the order they were scheduled, which settles ties.
        for (const timer of this.timers) {
            if (timer.dueAt <= until && (next === null || timer.dueAt < next.dueAt)) {
                next = timer;
            }
        }

        return next;
    }
}

function assertValidTime(value: number): void {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error('Clock time must be a finite number of milliseconds, got: '+String(value));
    }
}

function assertValidInterval(value: number): void {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new Error('Clock interval must be a finite number of milliseconds greater than zero, got: '+String(value));
    }
}
