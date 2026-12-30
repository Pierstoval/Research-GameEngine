import type {StateContext} from '../index.ts';

export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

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
