import type {MockClock, StateContext} from '../index.ts';

export function createContext(overrides: Partial<StateContext> = {}): StateContext {
    return {
        runningState: 'running',
        lastInput: null,
        stateData: {},
        newSettings: {},
        time: 0,
        deltaTime: 0,
        ...overrides,
    };
}

/**
 * Moves the clock forward step by step, waiting after each step for the ticks it triggered to finish.
 */
export async function advance(clock: MockClock, target: {idle(): Promise<void>}, stepInMs: number, steps: number = 1): Promise<void> {
    for (let step = 0; step < steps; step++) {
        clock.advance(stepInMs);
        await target.idle();
    }
}

/**
 * Lets the other pending asynchronous work run. No time passes.
 * In a middleware, it stands for asynchronous work: anything that is not properly awaited gets a chance to overtake it.
 */
export async function yieldToOthers(turns: number = 10): Promise<void> {
    for (let turn = 0; turn < turns; turn++) {
        await Promise.resolve();
    }
}

/**
 * A promise settled from the outside, to hold asynchronous work until the test decides to release it.
 */
export function deferred(): {promise: Promise<void>, resolve: () => void} {
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>(resolver => {
        resolve = resolver;
    });

    return {promise, resolve};
}
