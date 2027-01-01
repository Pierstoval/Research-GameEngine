import type {Clock} from "./Clock.ts";
import {NativeClock} from "./Clock.ts";
import {assertValidTickInterval} from "./Settings.ts";

export type TickCallback = () => Promise<void>;
export type TickErrorHandler = (error: unknown) => void;

/**
 * Calls a callback at a fixed interval.
 * A tick that is still running when the next one is due makes that next one skipped: ticks never overlap.
 */
export class TickLoop {
    private cancelTimer: (() => void)|null = null;
    private started: boolean = false;
    private currentTick: Promise<void>|null = null;
    private _intervalInMs: number;
    private readonly onTick: TickCallback;
    private readonly onError: TickErrorHandler;
    private readonly clock: Clock;

    public constructor(onTick: TickCallback, onError: TickErrorHandler, intervalInMs: number, clock: Clock = new NativeClock()) {
        assertValidTickInterval(intervalInMs);

        this.onTick = onTick;
        this.onError = onError;
        this._intervalInMs = intervalInMs;
        this.clock = clock;
    }

    get intervalInMs(): number {
        return this._intervalInMs;
    }

    get isStarted(): boolean {
        return this.started;
    }

    start(): void {
        if (this.started) {
            throw new Error('Tick loop was already started');
        }

        this.started = true;
        this.arm();
    }

    stop(): void {
        this.started = false;
        this.disarm();
    }

    /**
     * Changes the interval. A stopped loop stays stopped.
     */
    updateInterval(newIntervalInMs: number): void {
        assertValidTickInterval(newIntervalInMs);

        this._intervalInMs = newIntervalInMs;

        if (this.started) {
            this.disarm();
            this.arm();
        }
    }

    /**
     * Resolves once no tick is running.
     */
    async idle(): Promise<void> {
        while (this.currentTick !== null) {
            await this.currentTick;
        }
    }

    private arm(): void {
        if (this._intervalInMs === 0) {
            // No timer if there is no interval.
            // This allows users to create a game loop that ticks only on manual actions (like "input").
            return;
        }

        this.cancelTimer = this.clock.setInterval(this._intervalInMs, () => this.fire());
    }

    private disarm(): void {
        if (this.cancelTimer !== null) {
            this.cancelTimer();
            this.cancelTimer = null;
        }
    }

    private fire(): void {
        if (this.currentTick !== null) {
            return;
        }

        let tick: Promise<void>;

        try {
            tick = Promise.resolve(this.onTick());
        } catch (error) {
            tick = Promise.reject(error);
        }

        this.currentTick = tick
            .catch((error: unknown) => this.onError(error))
            .finally(() => {
                this.currentTick = null;
            });
    }
}
