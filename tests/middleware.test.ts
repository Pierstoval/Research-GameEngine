import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {MiddlewareInterface} from '../index.ts';
import {CallbackMiddleware, Engine, StackMiddleware, UpdateSettingsMiddleware} from '../index.ts';
import {createContext, deferred, yieldToOthers} from './helpers.ts';

const engine = new Engine({tickInterval: 0});

test('stack runs its middlewares in order and waits for each of them', async () => {
    const calls: string[] = [];
    const gate = deferred();
    const stack = new StackMiddleware([
        new CallbackMiddleware(async () => {
            await gate.promise;
            calls.push('slow');
        }),
        new CallbackMiddleware(() => { calls.push('fast'); }),
    ]);

    const handled = stack.handle(createContext(), engine);
    await yieldToOthers();
    assert.deepEqual(calls, []);

    gate.resolve();
    assert.equal(await handled, undefined);
    assert.deepEqual(calls, ['slow', 'fast']);
});

test('stack gives the same context and engine to every middleware', async () => {
    const context = createContext();
    const received: unknown[] = [];
    const record = new CallbackMiddleware((context, engine) => { received.push(context, engine); });

    await new StackMiddleware([record, record]).handle(context, engine);

    assert.equal(received.length, 4);
    assert.ok(received.every((value, index) => value === (index % 2 === 0 ? context : engine)));
});

test('stack accepts a single middleware, null or nothing', async () => {
    let calls = 0;
    const single = new CallbackMiddleware(() => { calls++; });

    await new StackMiddleware(single).handle(createContext(), engine);
    await new StackMiddleware(null).handle(createContext(), engine);
    await new StackMiddleware().handle(createContext(), engine);

    assert.equal(calls, 1);
});

test('stack is not affected by later changes to the given array', async () => {
    let calls = 0;
    const middlewares: MiddlewareInterface[] = [new CallbackMiddleware(() => { calls++; })];
    const stack = new StackMiddleware(middlewares);

    middlewares.push(new CallbackMiddleware(() => { calls += 10; }));
    middlewares.length = 0;
    await stack.handle(createContext(), engine);

    assert.equal(calls, 1);
});

test('stack halts when a middleware returns false, and reports it', async () => {
    const calls: string[] = [];
    const stack = new StackMiddleware([
        new CallbackMiddleware(() => { calls.push('first'); }),
        new CallbackMiddleware(() => {
            calls.push('second');

            return false;
        }),
        new CallbackMiddleware(() => { calls.push('third'); }),
    ]);

    assert.equal(await stack.handle(createContext(), engine), false);
    assert.deepEqual(calls, ['first', 'second']);
});

test('a halted nested stack halts its parent', async () => {
    const calls: string[] = [];
    const stack = new StackMiddleware([
        new StackMiddleware([
            new CallbackMiddleware(() => false),
            new CallbackMiddleware(() => { calls.push('nested'); }),
        ]),
        new CallbackMiddleware(() => { calls.push('parent'); }),
    ]);

    assert.equal(await stack.handle(createContext(), engine), false);
    assert.deepEqual(calls, []);
});

test('stack stops at the first middleware that throws', async () => {
    const calls: string[] = [];
    const stack = new StackMiddleware([
        new CallbackMiddleware(() => { throw new Error('broken'); }),
        new CallbackMiddleware(() => { calls.push('after'); }),
    ]);

    await assert.rejects(stack.handle(createContext(), engine), /broken/);
    assert.deepEqual(calls, []);
});

test('callback only halts on a strict false', async () => {
    for (const value of [undefined, null, 0, '', true, 'false', Promise.resolve(0)]) {
        assert.equal(await new CallbackMiddleware(() => value).handle(createContext(), engine), undefined);
    }

    assert.equal(await new CallbackMiddleware(() => false).handle(createContext(), engine), false);
    assert.equal(await new CallbackMiddleware(async () => false).handle(createContext(), engine), false);
});

test('callback turns synchronous and asynchronous failures into rejections', async () => {
    const synchronous = new CallbackMiddleware(() => { throw new Error('sync failure'); });
    const asynchronous = new CallbackMiddleware(async () => { throw new Error('async failure'); });

    let promise: Promise<unknown>|undefined;
    assert.doesNotThrow(() => { promise = synchronous.handle(createContext(), engine); });
    await assert.rejects(promise as Promise<unknown>, /sync failure/);
    await assert.rejects(asynchronous.handle(createContext(), engine), /async failure/);
});

test('update settings middleware applies the new settings of the context', async () => {
    const engine = new Engine({tickInterval: 0});
    const middleware = new UpdateSettingsMiddleware();

    await middleware.handle(createContext(), engine);
    assert.equal(engine.tickInterval, 0);

    await middleware.handle(createContext({newSettings: {tickInterval: 250}}), engine);
    assert.equal(engine.tickInterval, 250);

    await assert.rejects(middleware.handle(createContext({newSettings: {tickInterval: -1}}), engine), /Tick interval/);
    assert.equal(engine.tickInterval, 250);
});
