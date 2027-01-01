import type {Clock} from "./Clock.ts";
import {NativeClock} from "./Clock.ts";
import type {StateContext} from "./Middleware.ts";
import {StackMiddleware, UpdateSettingsMiddleware} from "./Middleware.ts";
import type {RuntimeSettings, Settings} from "./Settings.ts";
import {assertValidTickInterval, DEFAULT_TICK_INTERVAL_MS} from "./Settings.ts";
import {TickLoop} from "./TickLoop.ts";

export type RunningState = 'running'|'paused'|'stopped'|'uninitialized';

export type IncomingInput = Record<string, unknown>|string|null;

/**
 * Runs (start, input, tick) are executed one at a time, in the order they were requested.
 *
 * Consequence: from inside a middleware, never await "engine.input()", "engine.pause()", "engine.resume()" or "engine.idle()".
 * They wait for the current run to finish, which itself would be waiting for them.
 * Call them without "await" there. "engine.stop()" and "engine.updateSettings()" are immediate and safe to use anywhere.
 */
export class Engine {
    private runningState: RunningState = 'uninitialized';

    private readonly _stateData: Record<string, unknown>;

    private readonly tickLoop: TickLoop;

    private readonly clock: Clock;

    private readonly startMiddlewares: StackMiddleware;
    private readonly inputMiddlewares: StackMiddleware;
    private readonly tickMiddlewares: StackMiddleware;
    private readonly settingsMiddleware = new UpdateSettingsMiddleware();

    private queue: Promise<unknown> = Promise.resolve();
    private lastTickTime: number|null = null;

    constructor(settings: Settings = {}) {
        const tickInterval = settings.tickInterval ?? DEFAULT_TICK_INTERVAL_MS;
        assertValidTickInterval(tickInterval);

        this._stateData = {...(settings.startState ?? {})};
        this.clock = settings.clock ?? new NativeClock();

        this.startMiddlewares = new StackMiddleware(settings.middlewares?.start ?? []);
        this.inputMiddlewares = new StackMiddleware(settings.middlewares?.input ?? []);
        this.tickMiddlewares = new StackMiddleware(settings.middlewares?.tick ?? []);

        this.tickLoop = new TickLoop(
            () => this.enqueue(() => this.runTick()),
            settings.onError ?? ((error: unknown) => console.error('Engine tick failed:', error)),
            tickInterval,
            this.clock,
        );
    }

    get state(): RunningState {
        return this.runningState;
    }

    get stateData(): Record<string, unknown> {
        return this._stateData;
    }

    get tickInterval(): number {
        return this.tickLoop.intervalInMs;
    }

    /**
     * Runs the input middlewares, then a tick.
     */
    public async input(input: IncomingInput): Promise<void> {
        if (this.runningState !== 'running' && this.runningState !== 'paused') {
            throw new Error('Engine only accepts input when running or paused. Current state is: '+this.runningState);
        }

        await this.enqueue(async () => {
            if (!this.isActive()) {
                // Stopped while the input was waiting for its turn.
                return;
            }

            const context = this.createContext(input);

            await this.inputMiddlewares.handle(context, this);
            await this.runTickStack(context);
        });
    }

    /**
     * Runs the start middlewares, starts the tick loop, then ticks once.
     * If a start middleware fails, the engine goes back to "uninitialized" and can be started again.
     */
    public async start(): Promise<void> {
        if (this.runningState !== 'uninitialized') {
            throw new Error('Cannot start an engine more than once. Current state is: '+this.runningState);
        }

        this.runningState = 'running';

        await this.enqueue(async () => {
            const context = this.createContext(null);

            try {
                await this.startMiddlewares.handle(context, this);
            } catch (error) {
                if (this.runningState !== 'stopped') {
                    this.runningState = 'uninitialized';
                }

                throw error;
            }

            if (!this.isActive()) {
                // Stopped by a start middleware.
                return;
            }

            await this.settingsMiddleware.handle(context, this);
            this.tickLoop.start();
            await this.runTickStack(context);
        });
    }

    /**
     * During a "pause", the tick continues, and input can also be sent:
     * middlewares decide what to do by reading "context.runningState".
     */
    public async pause(): Promise<void> {
        if (this.runningState !== 'running') {
            throw new Error('Engine can only be paused if it is running. Current state is: '+this.runningState);
        }

        this.runningState = 'paused';

        await this.enqueue(() => this.runTick());
    }

    public async resume(): Promise<void> {
        if (this.runningState !== 'paused') {
            throw new Error('Engine can only be resumed if it has been paused. Current state is: '+this.runningState);
        }

        this.runningState = 'running';

        await this.enqueue(() => this.runTick());
    }

    /**
     * Takes effect immediately: the stack in progress finishes, then nothing else runs.
     */
    public async stop(): Promise<void> {
        if (this.runningState === 'stopped') {
            throw new Error('Engine is already stopped.');
        }

        this.runningState = 'stopped';

        this.tickLoop.stop();
    }

    public updateSettings(newSettings: Partial<RuntimeSettings>): void {
        const tickInterval = newSettings.tickInterval;

        if (tickInterval === undefined) {
            return;
        }

        assertValidTickInterval(tickInterval);

        if (tickInterval !== this.tickLoop.intervalInMs) {
            this.tickLoop.updateInterval(tickInterval);
        }
    }

    /**
     * Resolves once every requested run is finished, automatic ticks included.
     * Like the methods that request a run, it must not be awaited from inside a middleware.
     */
    public async idle(): Promise<void> {
        let queue: Promise<unknown>;

        do {
            queue = this.queue;

            await this.tickLoop.idle();
            await queue;
        } while (queue !== this.queue);
    }

    private isActive(): boolean {
        return this.runningState === 'running' || this.runningState === 'paused';
    }

    private async runTick(): Promise<void> {
        if (!this.isActive()) {
            return;
        }

        await this.runTickStack(this.createContext(null));
    }

    private async runTickStack(context: StateContext): Promise<void> {
        if (!this.isActive()) {
            // Stopped earlier in the same run.
            return;
        }

        this.lastTickTime = context.time;

        // Settings are applied before the tick, so that tick middlewares see the ones requested by an input,
        // and after it, for the ones requested by the tick middlewares themselves.
        await this.settingsMiddleware.handle(context, this);
        await this.tickMiddlewares.handle(context, this);
        await this.settingsMiddleware.handle(context, this);
    }

    private createContext(input: IncomingInput): StateContext {
        const currentState = (): RunningState => this.runningState;
        const time = this.clock.now();

        return {
            get runningState(): RunningState {
                return currentState();
            },
            lastInput: input,
            stateData: this._stateData,
            newSettings: {},
            time,
            deltaTime: this.lastTickTime === null ? 0 : time - this.lastTickTime,
        };
    }

    private enqueue<T>(job: () => Promise<T>): Promise<T> {
        const result = this.queue.then(job);

        this.queue = result.catch(() => undefined);

        return result;
    }
}
