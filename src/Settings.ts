import type {Clock} from "./Clock.ts";
import type {MiddlewareInterface} from "./Middleware.ts";

/**
 * Used when no tick interval is configured.
 */
export const DEFAULT_TICK_INTERVAL_MS = 20;

/**
 * Settings that can be changed while the engine runs,
 * either with "Engine.updateSettings()" or through "context.newSettings" in a middleware.
 */
export type RuntimeSettings = {
    // Time between two automatic ticks, in milliseconds.
    // "0" disables automatic ticks: the engine then ticks only on manual actions (start, input, pause, resume).
    // Defaults to DEFAULT_TICK_INTERVAL_MS.
    tickInterval: number,
};

export type Settings = Partial<RuntimeSettings> & {
    // Initial content of "context.stateData". It is copied, the engine never changes the given object.
    startState?: null|Record<string, unknown>,

    // Receives the errors thrown by automatic ticks, as nobody awaits them.
    // Defaults to logging them with "console.error".
    onError?: (error: unknown) => void,

    // Source of "context.time" and "context.deltaTime", and trigger of the automatic ticks.
    // Defaults to the runtime's monotonic clock and timers.
    // Automated tests can give a "MockClock" to control time entirely.
    clock?: Clock,

    middlewares?: {
        // First and only launch of the game. If no current scene is available, it'll usually render one.
        start?: Array<MiddlewareInterface>,

        // When receiving input from any kind of client connected to the game.
        // Will usually contain middlewares like this: "validate input", "interact".
        input?: Array<MiddlewareInterface>,

        // Executed at every tick, and usually contains "render" middlewares.
        // A tick happens at every "tickInterval", and also right after "start", "input", "pause" and "resume".
        tick?: Array<MiddlewareInterface>,
    },
};

export function assertValidTickInterval(value: unknown): asserts value is number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new Error('Tick interval must be a finite number of milliseconds greater than or equal to zero, got: '+String(value));
    }
}
