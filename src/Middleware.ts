import type {Engine, IncomingInput, RunningState} from "./Engine.ts";
import type {RuntimeSettings} from "./Settings.ts";

/**
 * Returning "false" halts the stack: the middlewares that follow in the same stack are skipped.
 * Throwing aborts the whole run instead (for an input, the tick that follows is skipped too).
 */
export type MiddlewareResult = void | false;

export interface MiddlewareInterface {
    handle(context: StateContext, engine: Engine): Promise<MiddlewareResult>;
}

/**
 * A context lives for one run only (a start, an input or a tick), except "stateData" which is kept for the engine's whole life.
 * Runs never overlap, so a middleware can rely on the context not changing under it.
 */
export type StateContext = {
    // Always the engine's current state, even when it changes during the run.
    readonly runningState: RunningState;

    // The input that triggered the run, or "null" when the run is not an input.
    readonly lastInput: IncomingInput;

    readonly stateData: Record<string, unknown>;

    // Settings to apply during the run, around its tick. They are dropped if the run fails before that.
    readonly newSettings: Partial<RuntimeSettings>;

    // Time of the run, in milliseconds, as given by the engine's clock.
    readonly time: number;

    // Milliseconds elapsed since the previous tick, "0" when there was none.
    readonly deltaTime: number;
}

export class StackMiddleware implements MiddlewareInterface {
    private readonly middlewares: ReadonlyArray<MiddlewareInterface>;

    constructor(stack: ReadonlyArray<MiddlewareInterface>|MiddlewareInterface|null = null) {
        if (Array.isArray(stack)) {
            this.middlewares = [...stack];
        } else if (stack) {
            this.middlewares = [stack as MiddlewareInterface];
        } else {
            this.middlewares = [];
        }
    }

    async handle(context: StateContext, engine: Engine): Promise<MiddlewareResult> {
        for (const middleware of this.middlewares) {
            if ((await middleware.handle(context, engine)) === false) {
                return false;
            }
        }
    }
}

export type MiddlewareCallback = (context: StateContext, engine: Engine) => unknown;

export class CallbackMiddleware implements MiddlewareInterface {
    private readonly callback: MiddlewareCallback;

    constructor(callback: MiddlewareCallback) {
        this.callback = callback;
    }

    async handle(context: StateContext, engine: Engine): Promise<MiddlewareResult> {
        if ((await this.callback(context, engine)) === false) {
            return false;
        }
    }
}

/**
 * Applies "context.newSettings". The engine runs it before and after the tick middlewares of every run.
 */
export class UpdateSettingsMiddleware implements MiddlewareInterface {
    async handle(context: StateContext, engine: Engine): Promise<MiddlewareResult> {
        engine.updateSettings(context.newSettings);
    }
}
