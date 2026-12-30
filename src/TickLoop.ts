import {assertValidTickInterval} from "./Settings.ts";

export type TickCallback = () => Promise<void>;
export type TickErrorHandler = (error: unknown) => void;

/**
 * Calls a callback at a fixed interval.
 * A tick that is still running when the next one is due makes that next one skipped: ticks never overlap.
 */
export class TickLoop {
    private timer: ReturnType<typeof setInterval>|null = null;
    private started: boolean = false;
    private ticking: boolean = false;
    private _intervalInMs: number;
    private readonly onTick: TickCallback;
    private readonly onError: TickErrorHandler;

    public constructor(onTick: TickCallback, onError: TickErrorHandler, intervalInMs: number) {
        assertValidTickInterval(intervalInMs);

        this.onTick = onTick;
        this.onError = onError;
        this._intervalInMs = intervalInMs;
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

    private arm(): void {
        if (this._intervalInMs === 0) {
            // No timer if there is no interval.
            // This allows users to create a game loop that ticks only on manual actions (like "input").
            return;
        }

        this.timer = setInterval(() => this.fire(), this._intervalInMs);
    }

    private disarm(): void {
        if (this.timer !== null) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    private fire(): void {
        if (this.ticking) {
            return;
        }

        this.ticking = true;

        Promise.resolve()
            .then(() => this.onTick())
            .catch((error: unknown) => this.onError(error))
            .finally(() => {
                this.ticking = false;
            });
    }
}
