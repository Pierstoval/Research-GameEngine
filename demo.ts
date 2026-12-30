import process from 'node:process';
import {CallbackMiddleware, Engine} from './index.ts';

const TICK_INTERVAL_STEP_MS = 100;
const CTRL_C = '\u0003';

const engine = new Engine({
    tickInterval: 1000,
    middlewares: {
        input: [
            new CallbackMiddleware(async (context, engine) => {
                console.info('⌨ Received input:', JSON.stringify(context.lastInput));

                const input = context.lastInput;
                if (input === null || typeof input === 'string') {
                    return;
                }

                const key = input['key'];
                if (key === '+') {
                    context.newSettings.tickInterval = engine.tickInterval + TICK_INTERVAL_STEP_MS;
                } else if (key === '-') {
                    // Zero disables automatic ticks: the engine then ticks only on input.
                    context.newSettings.tickInterval = Math.max(0, engine.tickInterval - TICK_INTERVAL_STEP_MS);
                } else if (key === CTRL_C) {
                    await engine.stop();
                }
            }),
        ],
        tick: [
            new CallbackMiddleware((context, engine) => {
                const pace = engine.tickInterval > 0 ? 'every '+engine.tickInterval+'ms' : 'on input only';
                console.info('⏲  Ticking '+pace+' ('+Math.round(context.deltaTime)+'ms since the previous tick)');
            }),
        ],
    },
});

await engine.start();

const stdin = process.stdin;
stdin.setRawMode(true);
stdin.resume();
stdin.setEncoding('utf8');

stdin.on('data', (key: string) => {
    if (engine.state === 'stopped') {
        return;
    }

    engine.input({key})
        .catch((error: unknown) => console.error(error))
        .finally(() => {
            if (engine.state === 'stopped') {
                // Release the terminal so that the process can exit.
                stdin.setRawMode(false);
                stdin.pause();
            }
        });
});
